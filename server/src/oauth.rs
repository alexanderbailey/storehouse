//! Lets other apps, such as Claude or ChatGPT, connect over MCP by asking a person in the household,
//! instead of with a copied key. This is OAuth 2.1 as MCP clients expect it: discovery documents,
//! dynamic client registration, the authorization code flow with PKCE (S256), and refresh tokens
//! that change on every use. There is one scope, reading the stock.
//!
//! `/oauth/authorize` hands over to the app's Connect screen, where the person signs in if needed
//! and allows or refuses. That screen calls `/api/oauth/request` and `/api/oauth/approve`.
use axum::{
    Form, Json,
    extract::{Path, Query, RawQuery, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    App,
    auth::{self, User},
    error::{Error, Result},
    now,
};

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;
const CODE_LIFE: i64 = 5 * MINUTE;
const ACCESS_LIFE: i64 = 60 * MINUTE;
/// A connection that isn't used for this long has to be allowed again.
const REFRESH_LIFE: i64 = 90 * DAY;
const MAX_CLIENTS: i64 = 500;
pub const SCOPE: &str = "stock:read";

/// This server's address as the connecting app sees it, such as `https://storehouse.example.com`.
pub fn base(h: &HeaderMap) -> String {
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("localhost");
    let https = h.get("x-forwarded-proto").is_some_and(|p| p.as_bytes().starts_with(b"https"));
    format!("{}://{host}", if https { "https" } else { "http" })
}

fn oauth_error(code: &str, description: &str) -> Response {
    let status = if code == "invalid_client" { StatusCode::UNAUTHORIZED } else { StatusCode::BAD_REQUEST };
    (status, [(header::CACHE_CONTROL, "no-store")], Json(json!({ "error": code, "error_description": description }))).into_response()
}

pub async fn resource_metadata(h: HeaderMap) -> Json<Value> {
    let b = base(&h);
    Json(json!({
        "resource": format!("{b}/mcp"),
        "authorization_servers": [b],
        "scopes_supported": [SCOPE],
        "bearer_methods_supported": ["header"],
        "resource_name": "Storehouse",
    }))
}

pub async fn server_metadata(h: HeaderMap) -> Json<Value> {
    let b = base(&h);
    Json(json!({
        "issuer": b,
        "authorization_endpoint": format!("{b}/oauth/authorize"),
        "token_endpoint": format!("{b}/oauth/token"),
        "registration_endpoint": format!("{b}/oauth/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": [SCOPE],
    }))
}

/// https anywhere, or plain http only back to the same computer (for apps like Claude Code).
fn redirect_allowed(u: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(u) else { return false };
    u.len() <= 500
        && url.fragment().is_none()
        && match url.scheme() {
            "https" => url.host_str().is_some(),
            "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
            _ => false,
        }
}

/// Loopback redirects may use any port, as apps pick a free one each time (RFC 8252).
fn redirect_matches(registered: &str, asked: &str) -> bool {
    if registered == asked {
        return true;
    }
    let (Ok(mut a), Ok(mut b)) = (reqwest::Url::parse(registered), reqwest::Url::parse(asked)) else { return false };
    let loopback = a.scheme() == "http" && matches!(a.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    loopback && a.set_port(None).is_ok() && b.set_port(None).is_ok() && a == b
}

#[derive(Deserialize)]
pub struct Registration {
    #[serde(default)]
    redirect_uris: Vec<String>,
    client_name: Option<String>,
}

pub async fn register(State(app): State<App>, Json(r): Json<Registration>) -> Result<Response> {
    if r.redirect_uris.is_empty() || r.redirect_uris.len() > 10 || !r.redirect_uris.iter().all(|u| redirect_allowed(u)) {
        return Ok(oauth_error("invalid_redirect_uri", "Redirect URIs must use https, or http to localhost"));
    }
    let name: String = r.client_name.as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("An app").chars().take(60).collect();
    let t = now();
    // Anyone can register, so forget registrations that nobody allowed.
    sqlx::query("DELETE FROM oauth_clients WHERE created_at < ? AND id NOT IN (SELECT client_id FROM oauth_grants)").bind(t - DAY).execute(&app.db).await?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM oauth_clients").fetch_one(&app.db).await?;
    if count >= MAX_CLIENTS {
        return Err(Error::TooMany("Too many apps are waiting to connect. Try again tomorrow."));
    }
    let id = auth::token();
    sqlx::query("INSERT INTO oauth_clients VALUES (?, ?, ?, ?)").bind(&id).bind(&name).bind(serde_json::to_string(&r.redirect_uris)?).bind(t).execute(&app.db).await?;
    let body = json!({
        "client_id": id,
        "client_id_issued_at": t / 1000,
        "client_name": name,
        "redirect_uris": r.redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    Ok((StatusCode::CREATED, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

/// Hands over to the app, which signs the person in and asks them.
pub async fn authorize(RawQuery(q): RawQuery) -> Redirect {
    Redirect::to(&format!("/connect?{}", q.unwrap_or_default()))
}

#[derive(Deserialize)]
pub struct AuthRequest {
    #[serde(default)]
    response_type: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
    state: Option<String>,
    resource: Option<String>,
}

struct Asked {
    client_name: String,
    redirect_uri: String,
}

/// Problems here are shown to the person rather than sent back, as the app may not be who it says.
async fn check(app: &App, h: &HeaderMap, r: &AuthRequest) -> Result<Asked> {
    const BROKEN: Error = Error::Bad("This connection link doesn't work. Go back to the app and try connecting again.");
    let client: Option<(String, String)> =
        sqlx::query_as("SELECT name, redirect_uris FROM oauth_clients WHERE id = ?").bind(&r.client_id).fetch_optional(&app.db).await?;
    let (client_name, uris) = client.ok_or(BROKEN)?;
    let uris: Vec<String> = serde_json::from_str(&uris)?;
    if !uris.iter().any(|u| redirect_matches(u, &r.redirect_uri)) || r.response_type != "code" {
        return Err(BROKEN);
    }
    if r.code_challenge_method != "S256" || !(43..=128).contains(&r.code_challenge.len()) {
        return Err(BROKEN);
    }
    let ours = format!("{}/mcp", base(h));
    if r.resource.as_deref().is_some_and(|res| res.trim_end_matches('/') != ours) {
        return Err(BROKEN);
    }
    Ok(Asked { client_name, redirect_uri: r.redirect_uri.clone() })
}

/// What the Connect screen shows: who is asking, and where the answer goes.
pub async fn request(State(app): State<App>, h: HeaderMap, _: User, Query(r): Query<AuthRequest>) -> Result<Json<Value>> {
    let asked = check(&app, &h, &r).await?;
    let host = reqwest::Url::parse(&asked.redirect_uri)?.host_str().unwrap_or_default().to_owned();
    Ok(Json(json!({ "client_name": asked.client_name, "redirect_host": host })))
}

#[derive(Deserialize)]
pub struct Answer {
    allow: bool,
}

/// Records the person's answer and gives the Connect screen the address to send them back to.
pub async fn approve(State(app): State<App>, h: HeaderMap, user: User, Query(r): Query<AuthRequest>, Json(a): Json<Answer>) -> Result<Json<Value>> {
    let asked = check(&app, &h, &r).await?;
    let code = if a.allow {
        let code = auth::token();
        let t = now();
        sqlx::query("DELETE FROM oauth_codes WHERE expires_at < ?").bind(t).execute(&app.db).await?;
        sqlx::query("INSERT INTO oauth_codes VALUES (?, ?, ?, ?, ?, ?)")
            .bind(auth::hash(&code))
            .bind(&r.client_id)
            .bind(&user.id)
            .bind(&asked.redirect_uri)
            .bind(&r.code_challenge)
            .bind(t + CODE_LIFE)
            .execute(&app.db)
            .await?;
        Some(code)
    } else {
        None
    };
    let mut back = reqwest::Url::parse(&asked.redirect_uri)?;
    {
        let mut q = back.query_pairs_mut();
        match &code {
            Some(c) => q.append_pair("code", c),
            None => q.append_pair("error", "access_denied"),
        };
        if let Some(s) = &r.state {
            q.append_pair("state", s);
        }
        q.append_pair("iss", &base(&h));
    }
    Ok(Json(json!({ "redirect": back.to_string() })))
}

#[derive(Deserialize)]
pub struct TokenRequest {
    grant_type: String,
    code: Option<String>,
    redirect_uri: Option<String>,
    client_id: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
}

pub async fn token(State(app): State<App>, Form(f): Form<TokenRequest>) -> Result<Response> {
    let client = f.client_id.unwrap_or_default();
    match f.grant_type.as_str() {
        "authorization_code" => {
            let (Some(code), Some(verifier)) = (f.code, f.code_verifier) else {
                return Ok(oauth_error("invalid_request", "code and code_verifier are required"));
            };
            // Taken out first, so a code only ever works once, even after a wrong guess.
            let row: Option<(String, String, String, String, i64)> = sqlx::query_as(
                "DELETE FROM oauth_codes WHERE code_hash = ? RETURNING client_id, user_id, redirect_uri, challenge, expires_at",
            )
            .bind(auth::hash(&code))
            .fetch_optional(&app.db)
            .await?;
            let Some((client_id, user_id, redirect_uri, challenge, expires)) = row else {
                return Ok(oauth_error("invalid_grant", "Unknown or used code"));
            };
            let proof = B64.encode(Sha256::digest(verifier.as_bytes()));
            let ok = expires > now()
                && client_id == client
                && f.redirect_uri.as_deref().is_none_or(|u| u == redirect_uri)
                && (43..=128).contains(&verifier.len())
                && proof == challenge;
            if !ok {
                return Ok(oauth_error("invalid_grant", "The code doesn't match this request"));
            }
            let grant = uuid::Uuid::new_v4().to_string();
            sqlx::query("INSERT INTO oauth_grants VALUES (?, ?, ?, ?, NULL)").bind(&grant).bind(&client_id).bind(&user_id).bind(now()).execute(&app.db).await?;
            issue(&app, &grant).await
        }
        "refresh_token" => {
            let Some(refresh) = f.refresh_token else { return Ok(oauth_error("invalid_request", "refresh_token is required")) };
            let row: Option<(String, String, i64, i64)> = sqlx::query_as(
                "SELECT t.grant_id, g.client_id, t.expires_at, t.used FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
                 WHERE t.token_hash = ? AND t.kind = 'refresh'",
            )
            .bind(auth::hash(&refresh))
            .fetch_optional(&app.db)
            .await?;
            let Some((grant, client_id, expires, used)) = row else { return Ok(oauth_error("invalid_grant", "Unknown refresh token")) };
            if used != 0 {
                // An old refresh token came back, so someone may have copied it. End the connection.
                sqlx::query("DELETE FROM oauth_grants WHERE id = ?").bind(&grant).execute(&app.db).await?;
                return Ok(oauth_error("invalid_grant", "This refresh token was already used"));
            }
            if expires < now() || client_id != client {
                return Ok(oauth_error("invalid_grant", "This refresh token isn't valid"));
            }
            let fresh = sqlx::query("UPDATE oauth_tokens SET used = 1 WHERE token_hash = ? AND used = 0").bind(auth::hash(&refresh)).execute(&app.db).await?;
            if fresh.rows_affected() != 1 {
                return Ok(oauth_error("invalid_grant", "This refresh token was already used"));
            }
            issue(&app, &grant).await
        }
        _ => Ok(oauth_error("unsupported_grant_type", "Use authorization_code or refresh_token")),
    }
}

async fn issue(app: &App, grant: &str) -> Result<Response> {
    let (access, refresh, t) = (auth::token(), auth::token(), now());
    let mut tx = app.db.begin().await?;
    sqlx::query("DELETE FROM oauth_tokens WHERE expires_at < ?").bind(t).execute(&mut *tx).await?;
    for (token, kind, life) in [(&access, "access", ACCESS_LIFE), (&refresh, "refresh", REFRESH_LIFE)] {
        sqlx::query("INSERT INTO oauth_tokens VALUES (?, ?, ?, ?, 0)").bind(auth::hash(token)).bind(grant).bind(kind).bind(t + life).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?").bind(t).bind(grant).execute(&mut *tx).await?;
    tx.commit().await?;
    let body = json!({ "access_token": access, "token_type": "Bearer", "expires_in": ACCESS_LIFE / 1000, "refresh_token": refresh, "scope": SCOPE });
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

/// Guards `/mcp`. Without a valid token, points the app at how to get one.
pub async fn check_token(State(app): State<App>, req: Request, next: Next) -> Response {
    let token = req.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
    let grant = match token {
        Some(t) => {
            sqlx::query_scalar::<_, String>("SELECT grant_id FROM oauth_tokens WHERE token_hash = ? AND kind = 'access' AND expires_at > ?")
                .bind(auth::hash(t.trim()))
                .bind(now())
                .fetch_optional(&app.db)
                .await
        }
        None => Ok(None),
    };
    match grant {
        Ok(Some(_)) => next.run(req).await,
        Ok(None) => {
            let pointer = format!(r#"Bearer resource_metadata="{}/.well-known/oauth-protected-resource/mcp", scope="{SCOPE}""#, base(req.headers()));
            (StatusCode::UNAUTHORIZED, [(header::WWW_AUTHENTICATE, pointer)], Json(json!({ "error": "invalid_token" }))).into_response()
        }
        Err(e) => Error::from(e).into_response(),
    }
}

/// The owner sees every connection; anyone else sees the ones they allowed.
pub async fn connections(State(app): State<App>, user: User) -> Result<Json<Value>> {
    let rows: Vec<(String, String, String, String, i64, Option<i64>)> = sqlx::query_as(
        "SELECT g.id, c.name, c.redirect_uris, u.name, g.created_at, g.last_used_at FROM oauth_grants g
         JOIN oauth_clients c ON c.id = g.client_id JOIN users u ON u.id = g.user_id
         WHERE ? = 'owner' OR g.user_id = ? ORDER BY g.created_at",
    )
    .bind(&user.role)
    .bind(&user.id)
    .fetch_all(&app.db)
    .await?;
    let list = rows
        .into_iter()
        .map(|(id, name, uris, by, at, used)| {
            let uris: Vec<String> = serde_json::from_str(&uris).unwrap_or_default();
            let host = uris.first().and_then(|u| reqwest::Url::parse(u).ok()).and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
            json!({ "id": id, "name": name, "host": host, "by": by, "created_at": at, "last_used_at": used })
        })
        .collect::<Vec<_>>();
    Ok(Json(json!(list)))
}

pub async fn disconnect(State(app): State<App>, user: User, Path(id): Path<String>) -> Result<Json<Value>> {
    sqlx::query("DELETE FROM oauth_grants WHERE id = ? AND (? = 'owner' OR user_id = ?)").bind(id).bind(&user.role).bind(&user.id).execute(&app.db).await?;
    Ok(Json(json!({ "ok": true })))
}

/// For tests: the parts of a redirect's query.
#[cfg(test)]
pub fn query_of(url: &str) -> std::collections::HashMap<String, String> {
    reqwest::Url::parse(url).unwrap().query_pairs().into_owned().collect()
}
