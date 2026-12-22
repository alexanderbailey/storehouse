use std::path::PathBuf;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::header,
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    App, ai,
    auth::User,
    error::{Error, Result},
    now,
};

pub const MAX_BYTES: usize = 8 * 1024 * 1024;

fn path(app: &App, id: &str) -> PathBuf {
    app.cfg.data_dir.join("photos").join(id)
}

fn sniff(b: &[u8]) -> Option<&'static str> {
    match b {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// Saves a photo. Sending the same one twice is harmless.
pub async fn store(app: &App, id: &str, bytes: &[u8]) -> Result<()> {
    if uuid::Uuid::parse_str(id).map(|u| u.to_string()).ok().as_deref() != Some(id) {
        return Err(Error::Bad("Bad photo ID"));
    }
    let kind = sniff(bytes).ok_or(Error::Bad("That isn't a photo we can use"))?;
    let known: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM photos WHERE id = ?").bind(id).fetch_one(&app.db).await?;
    if known > 0 {
        return Ok(());
    }
    // Written under another name first, so a crash never leaves half a photo.
    let tmp = path(app, &format!("{id}.{}", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp, bytes).await?;
    tokio::fs::rename(&tmp, path(app, id)).await?;
    sqlx::query("INSERT OR IGNORE INTO photos (id, content_type, created_at) VALUES (?, ?, ?)")
        .bind(id)
        .bind(kind)
        .bind(now())
        .execute(&app.db)
        .await?;
    app.work.notify_one();
    Ok(())
}

pub async fn load(app: &App, id: &str) -> Result<(String, Vec<u8>)> {
    let kind: String = sqlx::query_scalar("SELECT content_type FROM photos WHERE id = ?")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or(Error::NotFound)?;
    Ok((kind, tokio::fs::read(path(app, id)).await?))
}

pub async fn upload(State(app): State<App>, _: User, Path(id): Path<String>, body: Bytes) -> Result<Json<Value>> {
    store(&app, &id, &body).await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn download(State(app): State<App>, _: User, Path(id): Path<String>) -> Result<impl IntoResponse> {
    let (kind, bytes) = load(&app, &id).await?;
    Ok(([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "private, max-age=31536000, immutable".into())], bytes))
}

#[derive(Deserialize)]
pub struct Read {
    kind: ai::Kind,
    /// Such as `en-GB`, to tell 03/04 from 04/03.
    #[serde(default)]
    locale: String,
}

pub async fn read(State(app): State<App>, _: User, Path(id): Path<String>, Json(b): Json<Read>) -> Result<Json<Value>> {
    let (mime, bytes) = load(&app, &id).await?;
    ai::read(&app, b.kind, &mime, &bytes, &b.locale).await.map(Json)
}
