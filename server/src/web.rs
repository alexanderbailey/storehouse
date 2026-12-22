//! Serves the phone app, which is built into the program.
use axum::{
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};

#[derive(rust_embed::RustEmbed)]
#[folder = "../web/dist"]
#[allow_missing = true]
struct Files;

pub async fn serve(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    // Clients such as Claude look here for OAuth settings. There are none (connected apps use a key),
    // so say so plainly instead of answering with the app's page.
    if path.starts_with(".well-known/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (name, file) = match Files::get(path) {
        Some(f) if !path.is_empty() => (path, f),
        // Files with an extension are real files. Anything else is a screen in the app.
        _ if path.rsplit('/').next().is_some_and(|p| p.contains('.')) => return StatusCode::NOT_FOUND.into_response(),
        _ => match Files::get("index.html") {
            Some(f) => ("index.html", f),
            None => return (StatusCode::NOT_FOUND, "The app hasn't been built. Run `npm run build` in web/.").into_response(),
        },
    };
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    ([(header::CONTENT_TYPE, mime.as_ref()), (header::CACHE_CONTROL, cache)], file.data).into_response()
}
