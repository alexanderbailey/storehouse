use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};

#[derive(Debug)]
pub enum Error {
    Unauthorized,
    Forbidden,
    NotFound,
    Bad(&'static str),
    TooMany(&'static str),
    /// Another service we rely on failed. Trying again may work.
    Upstream(&'static str),
    Internal(anyhow::Error),
}
pub type Result<T> = std::result::Result<T, Error>;

impl<E: Into<anyhow::Error>> From<E> for Error {
    fn from(e: E) -> Self {
        Error::Internal(e.into())
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (code, msg) = match self {
            Error::Unauthorized => (StatusCode::UNAUTHORIZED, "Please sign in"),
            Error::Forbidden => (StatusCode::FORBIDDEN, "Only the owner can do that"),
            Error::NotFound => (StatusCode::NOT_FOUND, "Not found"),
            Error::Bad(m) => (StatusCode::BAD_REQUEST, m),
            Error::TooMany(m) => (StatusCode::TOO_MANY_REQUESTS, m),
            Error::Upstream(m) => (StatusCode::BAD_GATEWAY, m),
            Error::Internal(e) => {
                tracing::error!("{e:#}");
                (StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong")
            }
        };
        (code, Json(serde_json::json!({ "error": msg }))).into_response()
    }
}
