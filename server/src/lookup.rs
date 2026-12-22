//! Finds a product by barcode in Open Food Facts.
use std::time::Duration;

use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::{Value, json};

use crate::{
    App,
    auth::User,
    error::{Error, Result},
    photos,
};

pub async fn handler(State(app): State<App>, _: User, Path(barcode): Path<String>) -> Result<Json<Value>> {
    Ok(Json(json!({ "product": find(&app, &barcode).await? })))
}

pub fn valid(barcode: &str) -> bool {
    (6..=14).contains(&barcode.len()) && barcode.bytes().all(|b| b.is_ascii_digit())
}

/// `None` means we asked and it isn't known. An error means we couldn't ask.
pub async fn find(app: &App, barcode: &str) -> Result<Option<Value>> {
    if !valid(barcode) {
        return Ok(None);
    }
    let failed = |e: reqwest::Error| {
        tracing::warn!("Product lookup failed: {e}");
        Error::Upstream("The product database isn't answering")
    };
    let res = app
        .http
        .get(format!("{}/api/v2/product/{barcode}.json", app.cfg.lookup_url))
        .query(&[("fields", "product_name,product_name_en,brands,quantity,image_front_url,categories_tags")])
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(failed)?;
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let v: Value = res.error_for_status().map_err(failed)?.json().await.map_err(failed)?;
    let p = &v["product"];
    let text = |k: &str| p[k].as_str().map(str::trim).filter(|s| !s.is_empty());
    let Some(name) = text("product_name_en").or(text("product_name")) else { return Ok(None) };
    let brand = text("brands").and_then(|b| b.split(',').next()).map(str::trim).unwrap_or_default();
    let name = if brand.is_empty() || name.to_lowercase().contains(&brand.to_lowercase()) { name.to_owned() } else { format!("{brand} {name}") };
    let tags: Vec<&str> = p["categories_tags"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let photo = match text("image_front_url") {
        Some(url) => fetch_photo(app, url).await,
        None => None,
    };
    Ok(Some(json!({
        "name": name.chars().take(120).collect::<String>(),
        "size": tidy_size(text("quantity").unwrap_or_default()),
        "category": category(&tags),
        "photo_id": photo,
    })))
}

/// Keeps our own copy, so the photo works offline. A missing photo isn't a failure.
async fn fetch_photo(app: &App, url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url).ok()?;
    let ours = url.scheme() == "https" && url.host_str().is_some_and(|h| h.ends_with(".openfoodfacts.org"));
    if !ours {
        return None;
    }
    let res = app.http.get(url).timeout(Duration::from_secs(5)).send().await.ok()?.error_for_status().ok()?;
    if res.content_length().is_some_and(|n| n > photos::MAX_BYTES as u64) {
        return None;
    }
    let bytes = res.bytes().await.ok()?;
    let id = uuid::Uuid::new_v4().to_string();
    photos::store(app, &id, &bytes).await.ok().map(|_| id)
}

/// "415g" to "415 g"
fn tidy_size(s: &str) -> String {
    let mut out = String::new();
    let mut last = ' ';
    for c in s.trim().chars().take(40) {
        if c.is_alphabetic() && last.is_ascii_digit() && !matches!(c, 'x' | 'X') {
            out.push(' ');
        }
        out.push(c);
        last = c;
    }
    out
}

fn category(tags: &[&str]) -> &'static str {
    let has = |words: &[&str]| tags.iter().any(|t| words.iter().any(|w| t.contains(w)));
    if has(&["canned", "tinned"]) {
        "Tins"
    } else if has(&["spreads", "jams", "honeys", "nut-butters"]) {
        "Spreads"
    } else if has(&["en:beverages", "waters", "en:milks", "milk-substitutes", "plant-based-milk", "juices", "teas", "coffees"]) {
        "Drinks"
    } else if has(&["refrigerated", "fresh-", "meats", "cheeses", "yogurts", "chilled", "frozen"]) {
        "Chilled"
    } else if has(&["pastas", "rices", "cereals", "flours", "dried", "biscuits", "snacks", "legumes", "sugars", "condiments", "sauces"]) {
        "Dry goods"
    } else {
        ""
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn sizes_and_categories() {
        assert_eq!(super::tidy_size("415g"), "415 g");
        assert_eq!(super::tidy_size("4x400g"), "4x400 g");
        assert_eq!(super::category(&["en:canned-foods", "en:legumes"]), "Tins");
        assert_eq!(super::category(&["en:unheard-of"]), "");
    }
}
