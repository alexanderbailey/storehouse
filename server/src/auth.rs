//! Sign-in by emailed code. The first person in becomes the owner; everyone
//! else needs an invite link.
use axum::{
    Json,
    extract::{FromRequestParts, Path, State},
    http::{HeaderMap, header, request::Parts},
    response::{AppendHeaders, IntoResponse},
};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::FromRow;

use crate::{
    App,
    error::{Error, Result},
    now,
};

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;
const CODE_LIFE: i64 = 10 * MINUTE;
const INVITE_LIFE: i64 = 7 * DAY;
/// Codes are kept for an hour, to limit how many can be asked for.
pub const CODE_KEEP: i64 = 60 * MINUTE;
const SESSION_LIFE: i64 = 365 * DAY;
const COOKIE: &str = "storehouse";

#[derive(Clone, Serialize, FromRow)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    pub role: String,
}

impl User {
    pub fn owner_only(&self) -> Result<()> {
        if self.role == "owner" { Ok(()) } else { Err(Error::Forbidden) }
    }
}

pub fn hash(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn token() -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rand::rng().random::<[u8; 24]>())
}

fn session_cookie(h: &HeaderMap) -> Option<&str> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(COOKIE)?.strip_prefix('='))
}

impl FromRequestParts<App> for User {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        let token = hash(session_cookie(&parts.headers).ok_or(Error::Unauthorized)?);
        let t = now();
        let user = sqlx::query_as::<_, User>(
            "SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.last_seen > ?",
        )
        .bind(&token)
        .bind(t - SESSION_LIFE)
        .fetch_optional(&app.db)
        .await?
        .ok_or(Error::Unauthorized)?;
        sqlx::query("UPDATE sessions SET last_seen = ? WHERE token_hash = ? AND last_seen < ?")
            .bind(t)
            .bind(&token)
            .bind(t - DAY)
            .execute(&app.db)
            .await?;
        Ok(user)
    }
}

async fn invite_valid(app: &App, invite: Option<&str>) -> Result<bool> {
    let Some(invite) = invite else { return Ok(false) };
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM invites WHERE token_hash = ? AND expires_at > ?")
        .bind(hash(invite))
        .bind(now())
        .fetch_one(&app.db)
        .await?;
    Ok(n > 0)
}

/// The role this address would sign in with, or `None` if it isn't welcome.
async fn role_for(app: &App, email: &str, invite: Option<&str>) -> Result<Option<&'static str>> {
    let (known, total): (i64, i64) = sqlx::query_as("SELECT COALESCE(SUM(email = ?), 0), COUNT(*) FROM users").bind(email).fetch_one(&app.db).await?;
    Ok(if known > 0 {
        Some("known")
    } else if total == 0 {
        app.cfg.owner_email.as_deref().is_none_or(|o| o == email).then_some("owner")
    } else {
        invite_valid(app, invite).await?.then_some("member")
    })
}

fn clean_email(e: &str) -> Result<String> {
    let e = e.trim().to_lowercase();
    if e.len() > 254 || e.parse::<lettre::Address>().is_err() {
        return Err(Error::Bad("That email address doesn't look right"));
    }
    Ok(e)
}

#[derive(Deserialize)]
pub struct Start {
    email: String,
    invite: Option<String>,
}

pub async fn start(State(app): State<App>, Json(b): Json<Start>) -> Result<Json<Value>> {
    let email = clean_email(&b.email)?;
    let t = now();
    // Same answer either way, so strangers can't find out who lives here.
    let done = Json(json!({ "ok": true }));
    if role_for(&app, &email, b.invite.as_deref()).await?.is_none() {
        tracing::info!("Ignored a sign-in request from an address that isn't in the household");
        return Ok(done);
    }
    let (recent, hour): (i64, i64) =
        sqlx::query_as("SELECT COALESCE(SUM(created_at > ?), 0), COUNT(*) FROM login_codes WHERE email = ? AND created_at > ?")
            .bind(t - MINUTE / 2)
            .bind(&email)
            .bind(t - 60 * MINUTE)
            .fetch_one(&app.db)
            .await?;
    if recent > 0 {
        return Err(Error::TooMany("We've just sent a code. Give it a moment to arrive."));
    }
    if hour >= 10 {
        return Err(Error::TooMany("Too many codes requested. Try again in an hour."));
    }
    let code = format!("{:06}", rand::rng().random_range(0..1_000_000));
    sqlx::query("INSERT INTO login_codes (email, code_hash, created_at) VALUES (?, ?, ?)")
        .bind(&email)
        .bind(hash(&format!("{email}:{code}")))
        .bind(t)
        .execute(&app.db)
        .await?;
    if let Some(smtp) = &app.cfg.smtp {
        let msg = Message::builder()
            .from(smtp.from.parse()?)
            .to(email.parse()?)
            .subject(format!("{code} is your Storehouse code"))
            .body(format!("Your sign-in code is {code}\n\nIt works for 10 minutes. If you didn't ask for this, you can ignore it.\n"))?;
        AsyncSmtpTransport::<Tokio1Executor>::from_url(&smtp.url)?.build().send(msg).await.map_err(|e| {
            tracing::error!("Couldn't send the sign-in email: {e}");
            Error::Upstream("We couldn't send the email. Check the server's email settings.")
        })?;
    } else {
        tracing::warn!("Sign-in code for {email}: {code}");
    }
    Ok(done)
}

#[derive(Deserialize)]
pub struct Verify {
    email: String,
    code: String,
    invite: Option<String>,
}

pub async fn verify(State(app): State<App>, headers: HeaderMap, Json(b): Json<Verify>) -> Result<impl IntoResponse> {
    const WRONG: Error = Error::Bad("That code isn't right, or it has run out");
    let email = clean_email(&b.email)?;
    let t = now();
    // Count the attempt before checking it, so parallel guesses can't slip through.
    let row: Option<(i64, String)> = sqlx::query_as(
        "UPDATE login_codes SET attempts = attempts + 1
         WHERE id = (SELECT id FROM login_codes WHERE email = ? ORDER BY id DESC LIMIT 1) AND attempts < 5 AND created_at > ?
         RETURNING id, code_hash",
    )
    .bind(&email)
    .bind(t - CODE_LIFE)
    .fetch_optional(&app.db)
    .await?;
    let (id, want) = row.ok_or(WRONG)?;
    if hash(&format!("{email}:{}", b.code.trim())) != want {
        return Err(WRONG);
    }
    sqlx::query("UPDATE login_codes SET attempts = 99 WHERE id = ?").bind(id).execute(&app.db).await?;
    let role = role_for(&app, &email, b.invite.as_deref()).await?.ok_or(Error::Bad("That invite link has run out"))?;
    if role != "known" {
        // `WHERE` stops two people both becoming the owner of a new install.
        sqlx::query("INSERT INTO users (id, email, role, created_at) SELECT ?, ?, ?, ? WHERE ? = 'member' OR NOT EXISTS (SELECT 1 FROM users)")
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(&email)
            .bind(role)
            .bind(t)
            .bind(role)
            .execute(&app.db)
            .await?;
    }
    let user: User = sqlx::query_as("SELECT id, email, name, role FROM users WHERE email = ?")
        .bind(&email)
        .fetch_optional(&app.db)
        .await?
        .ok_or(WRONG)?;
    let token = token();
    sqlx::query("INSERT INTO sessions VALUES (?, ?, ?)").bind(hash(&token)).bind(&user.id).bind(t).execute(&app.db).await?;
    let secure = if headers.get("x-forwarded-proto").is_some_and(|p| p.as_bytes().starts_with(b"https")) { "; Secure" } else { "" };
    let cookie = format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{secure}", SESSION_LIFE / 1000);
    Ok((AppendHeaders([(header::SET_COOKIE, cookie)]), Json(json!({ "user": user }))))
}

pub async fn sign_out(State(app): State<App>, headers: HeaderMap) -> Result<impl IntoResponse> {
    if let Some(t) = session_cookie(&headers) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?").bind(hash(t)).execute(&app.db).await?;
    }
    Ok((AppendHeaders([(header::SET_COOKIE, format!("{COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"))]), Json(json!({ "ok": true }))))
}

pub async fn me(State(app): State<App>, user: User) -> Result<Json<Value>> {
    let members: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, name, role FROM users ORDER BY created_at").fetch_all(&app.db).await?;
    let members: Vec<_> = members.into_iter().map(|(id, name, role)| json!({ "id": id, "name": name, "role": role })).collect();
    Ok(Json(json!({ "user": user, "members": members, "ai": app.cfg.ai.is_some(), "push_key": crate::alerts::public_key(&app) })))
}

#[derive(Deserialize)]
pub struct Rename {
    name: String,
}

pub async fn rename(State(app): State<App>, user: User, Json(b): Json<Rename>) -> Result<Json<Value>> {
    let name = b.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(Error::Bad("Enter a name of up to 60 letters"));
    }
    sqlx::query("UPDATE users SET name = ? WHERE id = ?").bind(name).bind(&user.id).execute(&app.db).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn remove_member(State(app): State<App>, user: User, Path(id): Path<String>) -> Result<Json<Value>> {
    user.owner_only()?;
    if id == user.id {
        return Err(Error::Bad("You can't remove yourself"));
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("DELETE FROM users WHERE id = ?").bind(id).execute(&mut *tx).await?;
    // Otherwise they could come straight back with the link they joined by.
    sqlx::query("DELETE FROM invites").execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn invite(State(app): State<App>, user: User) -> Result<Json<Value>> {
    user.owner_only()?;
    let (token, expires) = (token(), now() + INVITE_LIFE);
    sqlx::query("DELETE FROM invites WHERE expires_at < ?").bind(now()).execute(&app.db).await?;
    sqlx::query("INSERT INTO invites VALUES (?, ?, ?)").bind(hash(&token)).bind(&user.name).bind(expires).execute(&app.db).await?;
    Ok(Json(json!({ "token": token, "expires_at": expires })))
}

/// What someone sees before joining. The link itself is what lets them look.
pub async fn peek_invite(State(app): State<App>, Path(token): Path<String>) -> Result<Json<Value>> {
    let by: String = sqlx::query_scalar("SELECT invited_by FROM invites WHERE token_hash = ? AND expires_at > ?")
        .bind(hash(&token))
        .bind(now())
        .fetch_optional(&app.db)
        .await?
        .ok_or(Error::NotFound)?;
    let names: Vec<String> = sqlx::query_scalar("SELECT name FROM users WHERE name != '' ORDER BY created_at").fetch_all(&app.db).await?;
    let items: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM batches WHERE qty > 0").fetch_one(&app.db).await?;
    Ok(Json(json!({ "invited_by": by, "people": names, "items": items })))
}
