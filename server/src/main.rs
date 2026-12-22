mod ai;
mod alerts;
mod auth;
mod config;
mod error;
mod lookup;
mod mcp;
mod oauth;
mod photos;
mod sync;
#[cfg(test)]
mod tests;
mod web;
mod worker;

use std::{sync::Arc, time::Duration};

use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::{HeaderValue, header},
    routing::{delete, get, post, put},
};
use sqlx::{SqlitePool, sqlite::*};
use tower_http::{compression::CompressionLayer, set_header::SetResponseHeaderLayer, trace::TraceLayer};

pub use config::Config;

pub struct Inner {
    pub db: SqlitePool,
    pub cfg: Config,
    pub http: reqwest::Client,
    /// Proves to push services that alerts come from this server.
    pub push_key: web_push_native::jwt_simple::algorithms::ES256KeyPair,
    /// Wakes the worker when there may be a photo to read.
    pub work: tokio::sync::Notify,
}
pub type App = Arc<Inner>;

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub async fn build(cfg: Config) -> anyhow::Result<App> {
    std::fs::create_dir_all(cfg.data_dir.join("photos").join("thumbs"))?;
    let opts = SqliteConnectOptions::new()
        .filename(cfg.data_dir.join("storehouse.db"))
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Full)
        .busy_timeout(Duration::from_secs(10));
    let db = SqlitePoolOptions::new().max_connections(5).connect_with(opts).await?;
    sqlx::migrate!().run(&db).await?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("Storehouse/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let push_key = alerts::load_key(&db).await?;
    Ok(Arc::new(Inner { db, cfg, http, push_key, work: Default::default() }))
}

pub fn router(app: App) -> Router {
    let api = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/auth/start", post(auth::start))
        .route("/auth/verify", post(auth::verify))
        .route("/auth/sign-out", post(auth::sign_out))
        .route("/me", get(auth::me).patch(auth::rename))
        .route("/members/{id}", delete(auth::remove_member))
        .route("/invites", post(auth::invite))
        .route("/invites/{token}", get(auth::peek_invite))
        .route("/sync", post(sync::handler))
        .route("/lookup/{barcode}", get(lookup::handler))
        .route("/photos/{id}", put(photos::upload).get(photos::download))
        .route("/photos/{id}/read", post(photos::read))
        .route("/push", post(alerts::subscribe).delete(alerts::unsubscribe))
        .route("/oauth/request", get(oauth::request))
        .route("/oauth/approve", post(oauth::approve))
        .route("/connections", get(oauth::connections))
        .route("/connections/{id}", delete(oauth::disconnect))
        .fallback(|| async { error::Error::NotFound })
        .layer(DefaultBodyLimit::max(photos::MAX_BYTES))
        .layer(SetResponseHeaderLayer::if_not_present(header::CACHE_CONTROL, HeaderValue::from_static("no-store")));
    let head = |k: &'static str, v: &'static str| {
        SetResponseHeaderLayer::overriding(header::HeaderName::from_static(k), HeaderValue::from_static(v))
    };
    let mcp = Router::new().fallback_service(mcp::service(app.clone())).layer(axum::middleware::from_fn_with_state(app.clone(), oauth::check_token));
    Router::new()
        .nest("/api", api)
        .nest("/mcp", mcp)
        .route("/.well-known/oauth-protected-resource", get(oauth::resource_metadata))
        .route("/.well-known/oauth-protected-resource/mcp", get(oauth::resource_metadata))
        .route("/.well-known/oauth-authorization-server", get(oauth::server_metadata))
        .route("/oauth/authorize", get(oauth::authorize))
        .route("/oauth/register", post(oauth::register))
        .route("/oauth/token", post(oauth::token))
        .fallback(web::serve)
        .layer(head("x-content-type-options", "nosniff"))
        .layer(head("referrer-policy", "no-referrer"))
        .layer(head("x-frame-options", "DENY"))
        .layer(head(
            "content-security-policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; \
             img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'",
        ))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(app)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // `storehouse health` lets Docker check the server without needing curl.
    if std::env::args().nth(1).as_deref() == Some("health") {
        let port = std::env::var("PORT").unwrap_or_else(|_| "8080".into());
        reqwest::get(format!("http://127.0.0.1:{port}/api/health")).await?.error_for_status()?;
        return Ok(());
    }
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
    let cfg = Config::from_env()?;
    cfg.log_summary();
    let port = cfg.port;
    let app = build(cfg).await?;
    tokio::spawn(worker::run(app.clone()));
    tokio::spawn(photos::backfill(app.clone()));
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!("Storehouse is running on port {port}");
    axum::serve(listener, router(app)).with_graceful_shutdown(shutdown()).await?;
    Ok(())
}

async fn shutdown() {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
}
