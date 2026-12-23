//! Reads photos that were taken offline, once they reach the server.
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::{
    App, ai, alerts, auth,
    error::{Error, Result},
    lookup, now, photos, sync,
};

const MAX_TRIES: i64 = 6;
const TIDY_EVERY: Duration = Duration::from_secs(60 * 60);

pub async fn run(app: App) {
    let mut tidied: Option<Instant> = None;
    loop {
        if tidied.is_none_or(|t| t.elapsed() >= TIDY_EVERY) {
            tidied = Some(Instant::now());
            if let Err(e) = photos::tidy(&app).await {
                tracing::error!("Couldn't delete old photos: {e:?}");
            }
        }
        if let Err(e) = tick(&app).await {
            tracing::error!("Background work failed: {e:?}");
        }
        if let Err(e) = alerts::tick(&app).await {
            tracing::error!("Alerts failed: {e:?}");
        }
        tokio::select! {
            _ = app.work.notified() => {}
            _ = tokio::time::sleep(Duration::from_secs(60)) => {}
        }
    }
}

pub async fn tick(app: &App) -> Result<()> {
    let dates: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT b.id, p.id, COALESCE((SELECT value FROM settings WHERE key = 'locale'), '\"\"'), p.tries FROM batches b JOIN photos p ON p.id = b.date_photo_id
         WHERE b.date_state = 'waiting' AND b.qty > 0 AND p.next_try <= ?",
    )
    .bind(now())
    .fetch_all(&app.db)
    .await?;
    for (batch, photo, locale, tries) in dates {
        let locale: String = serde_json::from_str(&locale).unwrap_or_default();
        let reading = match read_photo(app, &photo, ai::Kind::Date, &locale).await {
            Ok(v) => v,
            Err(_) if app.cfg.ai.is_some() && tries + 1 < MAX_TRIES => {
                postpone(app, &photo, tries).await?;
                continue;
            }
            // Can't be read, so ask a person instead.
            Err(_) => Value::Null,
        };
        let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
        let rev = sync::next_rev(&mut tx).await?;
        // Only if it's still waiting: someone may have typed the date meanwhile.
        sqlx::query("UPDATE batches SET date_state = 'check', date_reading = ?, rev = ? WHERE id = ? AND date_state = 'waiting' AND date_photo_id = ?")
            .bind(reading.to_string())
            .bind(rev)
            .bind(&batch)
            .bind(&photo)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }

    let labels: Vec<(String, Option<String>, Option<String>, i64)> = sqlx::query_as(
        "SELECT d.id, d.barcode, p.id, COALESCE(p.tries, 0) FROM products d LEFT JOIN photos p ON p.id = d.photo_id
         WHERE d.label_state = 'waiting' AND COALESCE(p.next_try, 0) <= ? AND (d.photo_id IS NULL OR p.id IS NOT NULL)",
    )
    .bind(now())
    .fetch_all(&app.db)
    .await?;
    for (product, barcode, photo, tries) in labels {
        let found = match barcode {
            Some(b) => lookup::find(app, &b).await,
            None => Ok(None),
        };
        let read = match (found, &photo) {
            (Ok(Some(v)), _) => Ok(v),
            (_, Some(p)) => read_photo(app, p, ai::Kind::Label, "").await,
            (Ok(None), None) => Ok(json!({})),
            (Err(e), None) => Err(e),
        };
        let v = match (read, &photo) {
            (Ok(v), _) => v,
            (Err(_), Some(p)) if app.cfg.ai.is_some() && tries + 1 < MAX_TRIES => {
                postpone(app, p, tries).await?;
                continue;
            }
            (Err(_), None) => continue,
            (Err(_), Some(_)) => json!({}),
        };
        let text = |k: &str| v[k].as_str().unwrap_or_default().to_owned();
        let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
        let rev = sync::next_rev(&mut tx).await?;
        // Fills gaps only, so it never overwrites what someone typed.
        sqlx::query(
            "UPDATE products SET label_state = 'set', name = CASE name WHEN '' THEN ? ELSE name END, size = CASE size WHEN '' THEN ? ELSE size END,
             category = CASE category WHEN '' THEN ? ELSE category END, photo_id = COALESCE(photo_id, ?), rev = ? WHERE id = ? AND label_state = 'waiting'",
        )
        .bind(text("name"))
        .bind(text("size"))
        .bind(text("category"))
        .bind(v["photo_id"].as_str())
        .bind(rev)
        .bind(&product)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    sqlx::query("DELETE FROM login_codes WHERE created_at < ?").bind(now() - auth::CODE_KEEP).execute(&app.db).await?;
    Ok(())
}

async fn read_photo(app: &App, id: &str, kind: ai::Kind, locale: &str) -> Result<Value> {
    if app.cfg.ai.is_none() {
        return Err(Error::NotFound);
    }
    let (mime, bytes) = photos::load(app, id).await?;
    ai::read(app, kind, &mime, &bytes, locale).await
}

/// Tries again after 1, 2, 4, 8, then 16 minutes.
async fn postpone(app: &App, photo: &str, tries: i64) -> Result<()> {
    sqlx::query("UPDATE photos SET tries = tries + 1, next_try = ? WHERE id = ?")
        .bind(now() + (60_000 << tries))
        .bind(photo)
        .execute(&app.db)
        .await?;
    Ok(())
}
