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
    now, sync,
};

pub const MAX_BYTES: usize = 8 * 1024 * 1024;

fn path(app: &App, id: &str) -> PathBuf {
    app.cfg.data_dir.join("photos").join(id)
}

/// A smaller copy of each photo, made once when it's saved, for other apps to look at.
fn thumb_path(app: &App, id: &str) -> PathBuf {
    app.cfg.data_dir.join("photos").join("thumbs").join(format!("{id}.jpg"))
}

/// Big enough to read a label, small enough to send to another app many times over.
pub const THUMB_EDGE: u32 = 640;

/// Written under another name first, so a crash never leaves half a file.
async fn write_whole(to: PathBuf, bytes: &[u8]) -> Result<()> {
    let tmp = to.with_file_name(format!("{}.{}", to.file_name().unwrap_or_default().to_string_lossy(), uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp, bytes).await?;
    tokio::fs::rename(&tmp, to).await?;
    Ok(())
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
    write_whole(path(app, id), bytes).await?;
    sqlx::query("INSERT OR IGNORE INTO photos (id, content_type, created_at) VALUES (?, ?, ?)")
        .bind(id)
        .bind(kind)
        .bind(now())
        .execute(&app.db)
        .await?;
    app.work.notify_one();
    make_thumb(app, id, bytes.to_vec()).await;
    Ok(())
}

/// A photo that can't be shrunk is still kept: it just has no small copy.
async fn make_thumb(app: &App, id: &str, bytes: Vec<u8>) -> bool {
    let made = match tokio::task::spawn_blocking(move || shrink(&bytes)).await {
        Ok(Ok(jpeg)) => write_whole(thumb_path(app, id), &jpeg).await.map_err(|e| anyhow::anyhow!("{e:?}")),
        Ok(Err(e)) => Err(e),
        Err(e) => Err(e.into()),
    };
    if let Err(e) = &made {
        tracing::warn!("no small copy of photo {id}: {e:#}");
    }
    made.is_ok()
}

fn shrink(bytes: &[u8]) -> anyhow::Result<Vec<u8>> {
    use image::{ImageReader, Limits, Rgb, RgbImage, codecs::jpeg::JpegEncoder, imageops::FilterType};
    let mut reader = ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()?;
    // A small file can still claim to be enormous.
    let mut limits = Limits::default();
    limits.max_image_width = Some(12_000);
    limits.max_image_height = Some(12_000);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let mut img = reader.decode()?;
    if img.width().max(img.height()) > THUMB_EDGE {
        img = img.resize(THUMB_EDGE, THUMB_EDGE, FilterType::Triangle);
    }
    // JPEG has no see-through parts, so they go white rather than black.
    let rgba = img.to_rgba8();
    let mut rgb = RgbImage::new(rgba.width(), rgba.height());
    for (out, p) in rgb.pixels_mut().zip(rgba.pixels()) {
        let a = u32::from(p[3]);
        *out = Rgb([0, 1, 2].map(|i| ((u32::from(p[i]) * a + 255 * (255 - a)) / 255) as u8));
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 80).encode_image(&rgb)?;
    Ok(jpeg)
}

/// The small copy, if there is one.
pub async fn load_thumb(app: &App, id: &str) -> Result<Option<Vec<u8>>> {
    match tokio::fs::read(thumb_path(app, id)).await {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Makes any small copies that are missing: photos saved before there were any, or while the server was stopping.
pub async fn backfill(app: App) {
    let ids: Vec<String> = match sqlx::query_scalar("SELECT id FROM photos ORDER BY created_at").fetch_all(&app.db).await {
        Ok(ids) => ids,
        Err(e) => return tracing::error!("couldn't list photos: {e}"),
    };
    let (mut made, mut failed) = (0, 0);
    for id in ids {
        if tokio::fs::try_exists(thumb_path(&app, &id)).await.unwrap_or(false) {
            continue;
        }
        let ok = match tokio::fs::read(path(&app, &id)).await {
            Ok(bytes) => make_thumb(&app, &id, bytes).await,
            Err(e) => {
                tracing::warn!("couldn't read photo {id}: {e}");
                false
            }
        };
        if ok { made += 1 } else { failed += 1 }
    }
    if made + failed > 0 {
        tracing::info!("made {made} small photo copies, {failed} couldn't be made");
    }
}

/// How long a photo is kept once nothing needs it. Long enough to undo a mistake, and for a phone
/// that sent a photo and then lost its connection to say which item it belongs to.
const KEEP_UNUSED: i64 = 30 * 24 * 60 * 60_000;

/// Deletes photos nothing needs any more: the dates of used-up entries, product photos that were
/// replaced, and any taken for items that were never saved. A product's own photo stays, because
/// History shows it and it's used again the next time the product is added.
pub async fn tidy(app: &App) -> Result<()> {
    let cutoff = now() - KEEP_UNUSED;
    // Nothing can start using a photo while this is open.
    let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
    // When only some of an entry is moved, both parts share a photo, so every entry has to be finished with it.
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM photos WHERE created_at < ?
         AND id NOT IN (SELECT photo_id FROM products WHERE photo_id IS NOT NULL)
         AND id NOT IN (SELECT date_photo_id FROM batches WHERE date_photo_id IS NOT NULL AND (qty > 0 OR last_at >= ?))
         LIMIT 500",
    )
    .bind(cutoff)
    .bind(cutoff)
    .fetch_all(&mut *tx)
    .await?;
    if ids.is_empty() {
        return Ok(());
    }
    let rev = sync::next_rev(&mut tx).await?;
    for id in &ids {
        // Files go first: if this is interrupted, the photo is still listed and gets another try.
        for file in [path(app, id), thumb_path(app, id)] {
            match tokio::fs::remove_file(file).await {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        sqlx::query("UPDATE batches SET date_photo_id = NULL, rev = ? WHERE date_photo_id = ?").bind(rev).bind(id).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM photos WHERE id = ?").bind(id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    tracing::info!("Deleted {} photos that aren't needed any more", ids.len());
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
