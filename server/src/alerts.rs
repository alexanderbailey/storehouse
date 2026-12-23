//! One push message each morning, covering whatever has just come close to expiring.
use anyhow::{Context, anyhow};
use axum::{Json, extract::State};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use chrono::{NaiveDate, Timelike};
use serde::Deserialize;
use serde_json::{Value, json};
use web_push_native::{WebPushBuilder, jwt_simple::algorithms::*, p256::PublicKey};

use crate::{
    App,
    auth::User,
    error::{Error, Result},
    now,
};

const HOURS: std::ops::Range<u32> = 9..21;

pub async fn load_key(db: &sqlx::SqlitePool) -> anyhow::Result<ES256KeyPair> {
    let fresh = B64.encode(ES256KeyPair::generate().to_bytes());
    sqlx::query("INSERT OR IGNORE INTO internal VALUES ('push_key', ?)").bind(fresh).execute(db).await?;
    let saved: String = sqlx::query_scalar("SELECT value FROM internal WHERE key = 'push_key'").fetch_one(db).await?;
    ES256KeyPair::from_bytes(&B64.decode(saved)?).map_err(|e| anyhow!("bad push key: {e}"))
}

/// What phones need to subscribe.
pub fn public_key(app: &App) -> String {
    B64.encode(app.push_key.public_key().public_key().to_bytes_uncompressed())
}

#[derive(Deserialize)]
pub struct Subscription {
    endpoint: String,
    keys: Keys,
}
#[derive(Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

pub async fn subscribe(State(app): State<App>, user: User, Json(s): Json<Subscription>) -> Result<Json<Value>> {
    let url = reqwest::Url::parse(&s.endpoint).map_err(|_| Error::Bad("Bad subscription"))?;
    if url.scheme() != "https" || url.domain().is_none() || s.endpoint.len() > 2000 || prepare(&s.endpoint, &s.keys.p256dh, &s.keys.auth).is_err() {
        return Err(Error::Bad("Bad subscription"));
    }
    sqlx::query("INSERT OR REPLACE INTO push_subscriptions VALUES (?, ?, ?, ?)")
        .bind(&s.endpoint)
        .bind(&user.id)
        .bind(&s.keys.p256dh)
        .bind(&s.keys.auth)
        .execute(&app.db)
        .await?;
    // Shows straight away that alerts really do arrive on this phone.
    let hello = json!({ "title": "Alerts are on", "body": "We’ll tell you when something is close to expiring.", "url": "/expiring" });
    match send(&app, &s.endpoint, &s.keys.p256dh, &s.keys.auth, &hello).await {
        Ok(true) => Ok(Json(json!({ "ok": true }))),
        Ok(false) => Err(Error::Upstream("Your phone's alert service refused. Try turning alerts off and on.")),
        Err(e) => {
            tracing::warn!("Couldn't send the first alert: {e:#}");
            Err(Error::Upstream("Couldn't reach your phone's alert service"))
        }
    }
}

#[derive(Deserialize)]
pub struct Unsubscribe {
    endpoint: String,
}

pub async fn unsubscribe(State(app): State<App>, user: User, Json(s): Json<Unsubscribe>) -> Result<Json<Value>> {
    sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(s.endpoint).bind(user.id).execute(&app.db).await?;
    Ok(Json(json!({ "ok": true })))
}

fn prepare(endpoint: &str, p256dh: &str, auth: &str) -> anyhow::Result<WebPushBuilder> {
    // Browsers differ on whether they pad these.
    let decode = |s: &str| B64.decode(s.trim_end_matches('='));
    let auth: [u8; 16] = decode(auth)?.try_into().map_err(|_| anyhow!("bad auth length"))?;
    Ok(WebPushBuilder::new(endpoint.parse()?, PublicKey::from_sec1_bytes(&decode(p256dh)?)?, auth))
}

/// `false` means this phone has unsubscribed, and has been forgotten.
async fn send(app: &App, endpoint: &str, p256dh: &str, auth: &str, message: &Value) -> anyhow::Result<bool> {
    let req = prepare(endpoint, p256dh, auth)?.with_vapid(&app.push_key, &app.cfg.push_contact).build(message.to_string()).map_err(|e| anyhow!("{e}"))?;
    let (head, body) = req.into_parts();
    let res = app.http.post(endpoint).headers(head.headers).body(body).send().await.context("sending")?;
    let status = res.status();
    if matches!(status.as_u16(), 404 | 410) {
        sqlx::query("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).execute(&app.db).await?;
        return Ok(false);
    }
    if !status.is_success() {
        return Err(anyhow!("push service answered {status}: {}", res.text().await.unwrap_or_default().chars().take(200).collect::<String>()));
    }
    Ok(true)
}

struct Due {
    id: String,
    /// What this alert is remembered by, so it's only sent once.
    key: String,
    expiry: NaiveDate,
    use_by: bool,
    name: String,
    location: String,
    qty: i64,
}

pub async fn tick(app: &App) -> Result<()> {
    let setting: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'alerts'").fetch_optional(&app.db).await?;
    let setting: Value = setting.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let zone: chrono_tz::Tz = setting["zone"].as_str().and_then(|z| z.parse().ok()).unwrap_or(chrono_tz::UTC);
    let local = chrono::DateTime::from_timestamp_millis(now()).unwrap_or_default().with_timezone(&zone);
    if HOURS.contains(&local.hour()) { run(app, local.date_naive(), &setting).await } else { Ok(()) }
}

pub async fn run(app: &App, today: NaiveDate, setting: &Value) -> Result<()> {
    let done: Option<String> = sqlx::query_scalar("SELECT value FROM internal WHERE key = 'alerts_done'").fetch_optional(&app.db).await?;
    if done.as_deref() == Some(&today.to_string()) {
        return Ok(());
    }
    let subs: Vec<(String, String, String)> = sqlx::query_as("SELECT endpoint, p256dh, auth FROM push_subscriptions").fetch_all(&app.db).await?;
    if subs.is_empty() {
        return Ok(());
    }
    let days = |k: &str, or: i64| setting[k].as_i64().unwrap_or(or);
    // Something opened or defrosted only keeps for days, so it's mentioned the day before and again on the day.
    // Something frozen is given a rough date months away, so a week's notice is plenty.
    let rows: Vec<(String, String, String, String, String, String, i64)> = sqlx::query_as(
        "SELECT b.id, b.key, b.expiry, b.expiry_type, p.name, b.location, b.qty
         FROM (SELECT *, CASE WHEN printed IS NOT NULL AND frozen_on IS NULL AND expiry = ?1 THEN expiry || ' today' ELSE expiry END AS key FROM batches) b
         JOIN products p ON p.id = b.product_id
         WHERE b.qty > 0 AND b.expiry >= ?1
         AND b.expiry <= CASE WHEN b.frozen_on IS NOT NULL THEN ?2 WHEN b.printed IS NOT NULL THEN ?3 WHEN b.expiry_type = 'use_by' THEN ?4 ELSE ?5 END
         AND NOT EXISTS (SELECT 1 FROM alerted a WHERE a.batch_id = b.id AND a.expiry = b.key)
         ORDER BY b.expiry_type = 'use_by' DESC, b.expiry",
    )
    .bind(today.to_string())
    .bind((today + chrono::Duration::days(days("best_before", 30).min(7))).to_string())
    .bind((today + chrono::Duration::days(1)).to_string())
    .bind((today + chrono::Duration::days(days("use_by", 3))).to_string())
    .bind((today + chrono::Duration::days(days("best_before", 30))).to_string())
    .fetch_all(&app.db)
    .await?;
    let due: Vec<Due> = rows
        .into_iter()
        .filter_map(|(id, key, expiry, kind, name, location, qty)| {
            let name = if name.is_empty() { "Unnamed item".into() } else { name };
            Some(Due { id, key, expiry: expiry.parse().ok()?, use_by: kind == "use_by", name, location, qty })
        })
        .collect();
    if !due.is_empty() {
        let locale: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'locale'").fetch_optional(&app.db).await?;
        let text = message(&due, today, locale.as_deref() == Some("\"en-US\""));
        let mut sent = false;
        for (endpoint, p256dh, auth) in &subs {
            match send(app, endpoint, p256dh, auth, &text).await {
                Ok(ok) => sent |= ok,
                Err(e) => tracing::warn!("Couldn't send an alert: {e:#}"),
            }
        }
        if !sent {
            // Nobody got it, so leave it for the next try.
            return Ok(());
        }
    }
    let mut tx = app.db.begin().await?;
    for d in &due {
        sqlx::query("INSERT OR IGNORE INTO alerted VALUES (?, ?)").bind(&d.id).bind(&d.key).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT OR REPLACE INTO internal VALUES ('alerts_done', ?)").bind(today.to_string()).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

fn message(due: &[Due], today: NaiveDate, american: bool) -> Value {
    let when = |d: &Due| match (d.expiry - today).num_days() {
        0 => "today".to_owned(),
        1 => "tomorrow".to_owned(),
        _ => d.expiry.format(if american { "%a, %b %-d" } else { "%a %-d %b" }).to_string(),
    };
    let label = |d: &Due| if d.use_by { "Use by" } else { "Best before" };
    let (title, body) = match due {
        [d] => (format!("{}: {} {}", d.name, label(d).to_lowercase(), when(d)), format!("{} in {}", d.qty, d.location)),
        _ => {
            let mut lines: Vec<_> = due.iter().take(4).map(|d| format!("{}: {} {}", d.name, label(d).to_lowercase(), when(d))).collect();
            if due.len() > 4 {
                lines.push(format!("and {} more", due.len() - 4));
            }
            (format!("{} things to use soon", due.len()), lines.join("\n"))
        }
    };
    json!({ "title": title, "body": body, "url": "/expiring" })
}
