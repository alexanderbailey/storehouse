//! One endpoint for phones to send their changes and collect everyone else's.
//!
//! Changes are applied in order and remembered by ID, so resending is safe.
//! Quantity changes add up. For other fields, the latest edit wins.
use std::collections::BTreeMap;

use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, SqliteConnection};

use crate::{App, auth::User, error::Result, now};

#[derive(Deserialize)]
pub struct Request {
    #[serde(default)]
    cursor: i64,
    /// Where the phone's copy of the history is up to, from -1. Versions of the app from before it had one leave this out.
    #[serde(default)]
    history: Option<i64>,
    #[serde(default)]
    changes: Vec<Value>,
}

#[derive(Deserialize)]
struct Change {
    id: String,
    /// When the person made it, by their phone's clock.
    at: i64,
    #[serde(flatten)]
    what: What,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum What {
    ProductAdd { product: Product },
    ProductEdit { target: String, fields: BTreeMap<String, Value> },
    BatchAdd {
        batch: Batch,
        /// `moved` when it's part of an entry taken somewhere else, so it isn't counted as new stock.
        #[serde(default)]
        reason: Option<Reason>,
    },
    BatchQty { target: String, delta: i64, reason: Reason },
    BatchEdit { target: String, fields: BTreeMap<String, Value> },
    Setting { key: String, value: Value },
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Reason {
    Added,
    Used,
    Thrown,
    Removed,
    Corrected,
    Undone,
    /// Some or all of an entry went to another place, or one of it was opened.
    Moved,
}
impl Reason {
    fn name(self) -> &'static str {
        match self {
            Reason::Added => "added",
            Reason::Used => "used",
            Reason::Thrown => "thrown",
            Reason::Removed => "removed",
            Reason::Corrected => "corrected",
            Reason::Undone => "undone",
            Reason::Moved => "moved",
        }
    }
}

/// Something leaving the stock, or put back by an undo. The ID is that of the change that did it.
#[derive(Serialize, FromRow)]
struct Event {
    id: String,
    batch_id: String,
    delta: i64,
    reason: String,
    at: i64,
    by: String,
}

#[derive(Serialize, Deserialize, FromRow)]
struct Product {
    id: String,
    barcode: Option<String>,
    name: String,
    size: String,
    category: String,
    photo_id: Option<String>,
    label_state: String,
    /// Days it keeps once opened. 0 is until the printed date, `None` is not known yet.
    #[serde(default)]
    use_within: Option<i64>,
}

#[derive(Serialize, Deserialize, FromRow)]
struct Batch {
    id: String,
    product_id: String,
    location: String,
    qty: i64,
    expiry: Option<String>,
    expiry_type: String,
    date_state: String,
    date_photo_id: Option<String>,
    #[serde(default)]
    date_reading: Option<String>,
    /// A `Sticker` as JSON, exactly as it was when the entry was made.
    sticker: Option<String>,
    /// Roughly how much is left of an open pack: most, half or little. `None` is sealed.
    #[serde(default)]
    open: Option<String>,
    #[serde(default)]
    opened_on: Option<String>,
    /// The date it had before it was opened, frozen or defrosted: `{"expiry", "type"}` as JSON.
    #[serde(default)]
    printed: Option<String>,
    #[serde(default)]
    frozen_on: Option<String>,
    /// The day it was canned at home.
    sealed_on: Option<String>,
    #[serde(default)]
    thawed_on: Option<String>,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    last_reason: String,
    #[serde(default)]
    last_by: String,
    #[serde(default)]
    last_at: i64,
}

pub async fn next_rev(c: &mut SqliteConnection) -> Result<i64> {
    Ok(sqlx::query_scalar("UPDATE meta SET rev = rev + 1 RETURNING rev").fetch_one(c).await?)
}

pub async fn handler(State(app): State<App>, user: User, Json(req): Json<Request>) -> Result<Json<Value>> {
    let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
    let mut rejected = vec![];
    if !req.changes.is_empty() {
        let rev = next_rev(&mut tx).await?;
        for raw in req.changes {
            let id = raw["id"].as_str().unwrap_or_default().to_owned();
            let seen: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM changes WHERE id = ?").bind(&id).fetch_one(&mut *tx).await?;
            if seen > 0 {
                continue;
            }
            let outcome = match serde_json::from_value::<Change>(raw) {
                Ok(c) => apply(&mut tx, &user, c, rev).await?,
                Err(e) => Err(e.to_string()),
            };
            // A bad change is skipped, so it can't block the ones behind it.
            let error = outcome.err();
            if let Some(e) = &error {
                tracing::warn!("Skipped change {id}: {e}");
                rejected.push(json!({ "id": id, "error": e }));
            }
            sqlx::query("INSERT INTO changes (id, user_id, at, error) VALUES (?, ?, ?, ?)")
                .bind(&id)
                .bind(&user.id)
                .bind(now())
                .bind(error)
                .execute(&mut *tx)
                .await?;
        }
    }
    let cursor: i64 = sqlx::query_scalar("SELECT rev FROM meta").fetch_one(&mut *tx).await?;
    let products: Vec<Product> =
        sqlx::query_as("SELECT id, barcode, name, size, category, photo_id, label_state, use_within FROM products WHERE rev > ?").bind(req.cursor).fetch_all(&mut *tx).await?;
    let batches: Vec<Batch> = sqlx::query_as(
        "SELECT id, product_id, location, qty, expiry, expiry_type, date_state, date_photo_id, date_reading, sticker, open, opened_on, printed, frozen_on, thawed_on, sealed_on,
                created_at, last_reason, last_by, last_at
         FROM batches WHERE rev > ?",
    )
    .bind(req.cursor)
    .fetch_all(&mut *tx)
    .await?;
    let settings: Vec<(String, String)> =
        sqlx::query_as("SELECT key, value FROM settings WHERE rev > ?").bind(req.cursor).fetch_all(&mut *tx).await?;
    let events: Vec<Event> = match req.history {
        None => vec![],
        Some(from) => {
            sqlx::query_as(
                "SELECT e.id, e.batch_id, e.delta, e.reason, e.at, COALESCE(u.name, '') AS \"by\"
                 FROM stock_events e LEFT JOIN users u ON u.id = e.user_id
                 WHERE e.rev > ? AND e.reason IN ('used', 'thrown', 'removed', 'undone')",
            )
            .bind(from)
            .fetch_all(&mut *tx)
            .await?
        }
    };
    tx.commit().await?;
    app.work.notify_one();
    let settings: serde_json::Map<String, Value> =
        settings.into_iter().map(|(k, v)| (k, serde_json::from_str(&v).unwrap_or_default())).collect();
    Ok(Json(json!({ "cursor": cursor, "products": products, "batches": batches, "settings": settings, "events": events, "rejected": rejected })))
}

type Applied = std::result::Result<(), String>;

async fn apply(c: &mut SqliteConnection, user: &User, change: Change, rev: i64) -> Result<Applied> {
    // A phone with a fast clock mustn't win every edit from now on.
    let at = change.at.min(now());
    match change.what {
        What::ProductAdd { product: p } => {
            if let Err(e) = check_text(&[&p.id, &p.name, &p.size, &p.category]).and_then(|_| check_field("use_within", &json!(p.use_within))) {
                return Ok(Err(e));
            }
            sqlx::query("INSERT OR IGNORE INTO products (id, barcode, name, size, category, photo_id, label_state, use_within, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
                .bind(p.id)
                .bind(p.barcode)
                .bind(p.name.trim())
                .bind(p.size.trim())
                .bind(p.category)
                .bind(p.photo_id)
                .bind(if p.label_state == "waiting" { "waiting" } else { "set" })
                .bind(p.use_within)
                .bind(rev)
                .execute(c)
                .await?;
            Ok(Ok(()))
        }
        What::BatchAdd { batch: b, reason } => {
            let reason = match reason {
                None | Some(Reason::Added) => Reason::Added,
                Some(Reason::Moved) => Reason::Moved,
                Some(_) => return Ok(Err("bad reason".into())),
            };
            if b.qty < 1 || b.qty > 100_000 {
                return Ok(Err("bad quantity".into()));
            }
            let checked = check_text(&[&b.id, &b.location])
                .and_then(|_| check_field("expiry", &json!(b.expiry)))
                .and_then(|_| check_field("expiry_type", &json!(b.expiry_type)))
                .and_then(|_| check_field("date_state", &json!(b.date_state)))
                .and_then(|_| check_field("sticker", &json!(b.sticker)))
                .and_then(|_| check_field("open", &json!(b.open)))
                .and_then(|_| check_field("opened_on", &json!(b.opened_on)))
                .and_then(|_| check_field("printed", &json!(b.printed)))
                .and_then(|_| check_field("frozen_on", &json!(b.frozen_on)))
                .and_then(|_| check_field("thawed_on", &json!(b.thawed_on)))
                .and_then(|_| check_field("sealed_on", &json!(b.sealed_on)));
            if let Err(e) = checked {
                return Ok(Err(e));
            }
            if !exists(c, "products", &b.product_id).await? {
                return Ok(Err("unknown product".into()));
            }
            sqlx::query(
                "INSERT OR IGNORE INTO batches (id, product_id, location, qty, expiry, expiry_type, date_state, date_photo_id, sticker, open, opened_on, printed, frozen_on, thawed_on, sealed_on, created_at, last_reason, last_by, last_at, rev)
                 VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&b.id)
            .bind(b.product_id)
            .bind(b.location.trim())
            .bind(b.expiry)
            .bind(b.expiry_type)
            .bind(b.date_state)
            .bind(b.date_photo_id)
            .bind(b.sticker)
            .bind(b.open)
            .bind(b.opened_on)
            .bind(b.printed)
            .bind(b.frozen_on)
            .bind(b.thawed_on)
            .bind(b.sealed_on)
            .bind(at)
            .bind(reason.name())
            .bind(&user.name)
            .bind(at)
            .bind(rev)
            .execute(&mut *c)
            .await?;
            adjust(c, user, &change.id, &b.id, b.qty, reason, at, rev).await
        }
        What::BatchQty { target, delta, reason } => {
            if delta.abs() > 100_000 {
                return Ok(Err("bad quantity".into()));
            }
            adjust(c, user, &change.id, &target, delta, reason, at, rev).await
        }
        What::ProductEdit { target, fields } => edit(c, "products", &target, fields, at, rev).await,
        What::BatchEdit { target, fields } => edit(c, "batches", &target, fields, at, rev).await,
        What::Setting { key, value } => {
            if key != "alerts" && user.role != "owner" {
                return Ok(Err("only the owner can change that".into()));
            }
            if let Err(e) = check_setting(&key, &value) {
                return Ok(Err(e));
            }
            sqlx::query("INSERT INTO settings VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at, rev = excluded.rev WHERE excluded.at >= at")
                .bind(key)
                .bind(value.to_string())
                .bind(at)
                .bind(rev)
                .execute(c)
                .await?;
            Ok(Ok(()))
        }
    }
}

async fn exists(c: &mut SqliteConnection, table: &str, id: &str) -> Result<bool> {
    let sql = if table == "products" { "SELECT COUNT(*) FROM products WHERE id = ?" } else { "SELECT COUNT(*) FROM batches WHERE id = ?" };
    Ok(sqlx::query_scalar::<_, i64>(sql).bind(id).fetch_one(c).await? > 0)
}

#[allow(clippy::too_many_arguments)]
async fn adjust(c: &mut SqliteConnection, user: &User, event: &str, batch: &str, delta: i64, reason: Reason, at: i64, rev: i64) -> Result<Applied> {
    let done = sqlx::query("UPDATE batches SET qty = MAX(0, qty + ?), last_reason = ?, last_by = ?, last_at = ?, rev = ? WHERE id = ?")
        .bind(delta)
        .bind(reason.name())
        .bind(&user.name)
        .bind(at)
        .bind(rev)
        .bind(batch)
        .execute(&mut *c)
        .await?;
    if done.rows_affected() == 0 {
        return Ok(Err("unknown entry".into()));
    }
    sqlx::query("INSERT INTO stock_events (id, batch_id, delta, reason, user_id, at, rev) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(event)
        .bind(batch)
        .bind(delta)
        .bind(reason.name())
        .bind(&user.id)
        .bind(at)
        .bind(rev)
        .execute(c)
        .await?;
    Ok(Ok(()))
}

async fn edit(c: &mut SqliteConnection, table: &'static str, id: &str, fields: BTreeMap<String, Value>, at: i64, rev: i64) -> Result<Applied> {
    for (k, v) in &fields {
        if let Err(e) = check_field(k, v) {
            return Ok(Err(e));
        }
        if update_sql(table, k).is_none() {
            return Ok(Err(format!("can't change {k}")));
        }
        if k == "product_id" && !exists(c, "products", v.as_str().unwrap_or_default()).await? {
            return Ok(Err("unknown product".into()));
        }
    }
    let read = if table == "products" { "SELECT times FROM products WHERE id = ?" } else { "SELECT times FROM batches WHERE id = ?" };
    let Some(times) = sqlx::query_scalar::<_, String>(read).bind(id).fetch_optional(&mut *c).await? else {
        return Ok(Err("unknown entry".into()));
    };
    let mut times: BTreeMap<String, i64> = serde_json::from_str(&times)?;
    for (k, v) in fields {
        if times.get(&k).is_some_and(|&t| t > at) {
            continue;
        }
        times.insert(k.clone(), at);
        // The one number, use_within, is turned back into one by its column.
        let text = v.as_str().map(str::trim).map(str::to_owned).or_else(|| v.as_i64().map(|n| n.to_string()));
        sqlx::query(update_sql(table, &k).unwrap_or_default()).bind(text).bind(id).execute(&mut *c).await?;
    }
    let write = if table == "products" { "UPDATE products SET times = ?, rev = ? WHERE id = ?" } else { "UPDATE batches SET times = ?, rev = ? WHERE id = ?" };
    sqlx::query(write).bind(serde_json::to_string(&times)?).bind(rev).bind(id).execute(c).await?;
    Ok(Ok(()))
}

fn update_sql(table: &str, field: &str) -> Option<&'static str> {
    Some(match (table, field) {
        ("products", "name") => "UPDATE products SET name = ? WHERE id = ?",
        ("products", "size") => "UPDATE products SET size = ? WHERE id = ?",
        ("products", "category") => "UPDATE products SET category = ? WHERE id = ?",
        ("products", "photo_id") => "UPDATE products SET photo_id = ? WHERE id = ?",
        ("products", "label_state") => "UPDATE products SET label_state = ? WHERE id = ?",
        ("batches", "product_id") => "UPDATE batches SET product_id = ? WHERE id = ?",
        ("batches", "location") => "UPDATE batches SET location = ? WHERE id = ?",
        ("batches", "expiry") => "UPDATE batches SET expiry = ? WHERE id = ?",
        ("batches", "expiry_type") => "UPDATE batches SET expiry_type = ? WHERE id = ?",
        ("batches", "date_state") => "UPDATE batches SET date_state = ? WHERE id = ?",
        ("batches", "date_photo_id") => "UPDATE batches SET date_photo_id = ? WHERE id = ?",
        ("batches", "sticker") => "UPDATE batches SET sticker = ? WHERE id = ?",
        ("batches", "open") => "UPDATE batches SET open = ? WHERE id = ?",
        ("batches", "opened_on") => "UPDATE batches SET opened_on = ? WHERE id = ?",
        ("products", "use_within") => "UPDATE products SET use_within = ? WHERE id = ?",
        ("batches", "printed") => "UPDATE batches SET printed = ? WHERE id = ?",
        ("batches", "sealed_on") => "UPDATE batches SET sealed_on = ? WHERE id = ?",
        ("batches", "frozen_on") => "UPDATE batches SET frozen_on = ? WHERE id = ?",
        ("batches", "thawed_on") => "UPDATE batches SET thawed_on = ? WHERE id = ?",
        _ => return None,
    })
}

fn check_text(values: &[&str]) -> Applied {
    if values.iter().any(|v| v.chars().count() > 200) { Err("too long".into()) } else { Ok(()) }
}

fn check_field(field: &str, v: &Value) -> Applied {
    let one_of = |all: &[&str]| v.as_str().is_some_and(|s| all.contains(&s));
    let ok = match field {
        "open" => v.is_null() || one_of(&["most", "half", "little"]),
        "use_within" => v.is_null() || v.as_i64().is_some_and(|n| (0..=365).contains(&n)),
        "printed" => {
            v.is_null()
                || v.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok()).is_some_and(|p| {
                    p.as_object().is_some_and(|o| o.len() == 2) && check_field("expiry", &p["expiry"]).is_ok() && check_field("expiry_type", &p["type"]).is_ok()
                })
        }
        "expiry" | "opened_on" | "frozen_on" | "thawed_on" | "sealed_on" => v.is_null() || v.as_str().is_some_and(|s| s.len() == 10 && s.parse::<chrono::NaiveDate>().is_ok()),
        "expiry_type" => one_of(&["best_before", "use_by"]),
        "date_state" => one_of(&["set", "none", "waiting", "check"]),
        "label_state" => one_of(&["set", "waiting"]),
        "sticker" => v.is_null() || v.as_str().is_some_and(|s| s.len() < 1000 && serde_json::from_str::<storehouse_rules::Sticker>(s).is_ok()),
        "photo_id" | "date_photo_id" => v.is_null() || v.as_str().is_some_and(|s| s.len() == 36),
        _ => v.as_str().is_some_and(|s| s.chars().count() <= 200),
    };
    if ok { Ok(()) } else { Err(format!("bad {field}")) }
}

fn check_setting(key: &str, v: &Value) -> Applied {
    match key {
        "stickers" => {
            if !v["on"].is_boolean() {
                return Err("bad sticker setting".into());
            }
            serde_json::from_value::<storehouse_rules::StickerConfig>(v["config"].clone()).map_err(|e| e.to_string())?.validate()
        }
        "alerts" => {
            let days = |k: &str| v[k].as_i64().is_some_and(|n| (1..=365).contains(&n));
            let zone = v["zone"].as_str().is_some_and(|z| z.parse::<chrono_tz::Tz>().is_ok());
            if days("use_by") && days("best_before") && zone { Ok(()) } else { Err("bad alert setting".into()) }
        }
        "locale" if v.as_str().is_some_and(|s| s.len() < 36) => Ok(()),
        _ => Err("unknown setting".into()),
    }
}
