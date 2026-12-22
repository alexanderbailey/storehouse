use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{App, Config, auth, build, now, router};

async fn app() -> App {
    let dir = std::env::temp_dir().join(format!("storehouse-{}", uuid::Uuid::new_v4()));
    build(Config { port: 0, data_dir: dir, owner_email: None, ai: None, smtp: None, lookup_url: "http://127.0.0.1:9".into(), push_contact: "mailto:test@example.com".into() }).await.unwrap()
}

async fn call(app: &App, method: &str, path: &str, cookie: &str, body: Value) -> (StatusCode, Value, String) {
    let req = Request::builder()
        .method(method)
        .uri(format!("/api{path}"))
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie)
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = router(app.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let cookie = res.headers().get(header::SET_COOKIE).map(|c| c.to_str().unwrap().split(';').next().unwrap().to_owned()).unwrap_or_default();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_default(), cookie)
}

/// Plants a known code, as the real one only exists in the email.
async fn sign_in(app: &App, email: &str, invite: Option<&str>) -> (StatusCode, String) {
    call(app, "POST", "/auth/start", "", json!({ "email": email, "invite": invite })).await;
    sqlx::query("UPDATE login_codes SET code_hash = ? WHERE email = ?").bind(auth::hash(&format!("{email}:123456"))).bind(email).execute(&app.db).await.unwrap();
    let (s, _, cookie) = call(app, "POST", "/auth/verify", "", json!({ "email": email, "code": "123456", "invite": invite })).await;
    (s, cookie)
}

fn change(id: &str, at: i64, v: Value) -> Value {
    let mut v = v;
    v["id"] = json!(id);
    v["at"] = json!(at);
    v
}

fn beans(t: i64) -> Vec<Value> {
    vec![
        change("c1", t, json!({ "kind": "product_add", "product": { "id": "p1", "barcode": "5000157024671", "name": "Beans", "size": "415 g", "category": "Tins", "photo_id": null, "label_state": "set" } })),
        change("c2", t, json!({ "kind": "batch_add", "batch": { "id": "b1", "product_id": "p1", "location": "Garage", "qty": 6, "expiry": "2027-03-14", "expiry_type": "best_before", "date_state": "set", "date_photo_id": null, "sticker": null } })),
    ]
}

async fn sync(app: &App, cookie: &str, cursor: i64, changes: Vec<Value>) -> Value {
    let (s, v, _) = call(app, "POST", "/sync", cookie, json!({ "cursor": cursor, "changes": changes })).await;
    assert_eq!(s, StatusCode::OK);
    v
}

#[tokio::test]
async fn only_invited_people_get_in() {
    let app = app().await;
    assert_eq!(call(&app, "GET", "/me", "", json!({})).await.0, StatusCode::UNAUTHORIZED);
    let (s, owner) = sign_in(&app, "a@example.com", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(call(&app, "GET", "/me", &owner, json!({})).await.1["user"]["role"], "owner");

    // A stranger never gets a code, though the answer looks the same.
    assert_eq!(call(&app, "POST", "/auth/start", "", json!({ "email": "x@example.com" })).await.0, StatusCode::OK);
    let codes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM login_codes WHERE email = 'x@example.com'").fetch_one(&app.db).await.unwrap();
    assert_eq!(codes, 0);
    assert_eq!(sign_in(&app, "x@example.com", Some("made-up")).await.0, StatusCode::BAD_REQUEST);

    let invite = call(&app, "POST", "/invites", &owner, json!({})).await.1["token"].as_str().unwrap().to_owned();
    assert_eq!(call(&app, "GET", &format!("/invites/{invite}"), "", json!({})).await.0, StatusCode::OK);
    let (s, member) = sign_in(&app, "b@example.com", Some(&invite)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(call(&app, "POST", "/invites", &member, json!({})).await.0, StatusCode::FORBIDDEN);

    // Removing someone signs them out.
    let id = call(&app, "GET", "/me", &member, json!({})).await.1["user"]["id"].as_str().unwrap().to_owned();
    assert_eq!(call(&app, "DELETE", &format!("/members/{id}"), &member, json!({})).await.0, StatusCode::FORBIDDEN);
    assert_eq!(call(&app, "DELETE", &format!("/members/{id}"), &owner, json!({})).await.0, StatusCode::OK);
    assert_eq!(call(&app, "GET", "/me", &member, json!({})).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(sign_in(&app, "b@example.com", Some(&invite)).await.0, StatusCode::BAD_REQUEST, "the old link can't bring them back");
}

#[tokio::test]
async fn codes_run_out_after_five_guesses() {
    let app = app().await;
    call(&app, "POST", "/auth/start", "", json!({ "email": "a@example.com" })).await;
    sqlx::query("UPDATE login_codes SET code_hash = ?").bind(auth::hash("a@example.com:123456")).execute(&app.db).await.unwrap();
    for _ in 0..5 {
        assert_eq!(call(&app, "POST", "/auth/verify", "", json!({ "email": "a@example.com", "code": "000000" })).await.0, StatusCode::BAD_REQUEST);
    }
    assert_eq!(call(&app, "POST", "/auth/verify", "", json!({ "email": "a@example.com", "code": "123456" })).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn resending_never_counts_twice_and_quantities_add_up() {
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    let t = now();
    let first = sync(&app, &me, 0, beans(t)).await;
    assert_eq!(first["batches"][0]["qty"], 6);
    assert_eq!(first["rejected"], json!([]));
    sync(&app, &me, 0, beans(t)).await;
    let used = |id: &str| change(id, t, json!({ "kind": "batch_qty", "target": "b1", "delta": -1, "reason": "used" }));
    // Two phones each use one while offline, and one of them sends twice.
    sync(&app, &me, 0, vec![used("u1")]).await;
    sync(&app, &me, 0, vec![used("u2")]).await;
    let last = sync(&app, &me, 0, vec![used("u1")]).await;
    assert_eq!(last["batches"][0]["qty"], 4);
    // Nothing new since then.
    let none = sync(&app, &me, last["cursor"].as_i64().unwrap(), vec![]).await;
    assert_eq!((none["batches"].clone(), none["products"].clone()), (json!([]), json!([])));
    // Never below zero.
    let gone = sync(&app, &me, 0, vec![change("u3", t, json!({ "kind": "batch_qty", "target": "b1", "delta": -50, "reason": "thrown" }))]).await;
    assert_eq!((gone["batches"][0]["qty"].clone(), gone["batches"][0]["last_reason"].clone()), (json!(0), json!("thrown")));
}

#[tokio::test]
async fn latest_edit_wins_whatever_order_it_arrives() {
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    let t = now() - 10_000;
    sync(&app, &me, 0, beans(t)).await;
    let mv = |id: &str, at, to: &str| change(id, at, json!({ "kind": "batch_edit", "target": "b1", "fields": { "location": to } }));
    sync(&app, &me, 0, vec![mv("e2", t + 2000, "Pantry")]).await;
    let v = sync(&app, &me, 0, vec![mv("e1", t + 1000, "Shed"), change("e3", t + 500, json!({ "kind": "batch_edit", "target": "b1", "fields": { "expiry": "2028-01-01" } }))]).await;
    assert_eq!((v["batches"][0]["location"].clone(), v["batches"][0]["expiry"].clone()), (json!("Pantry"), json!("2028-01-01")));
    // A phone with its clock years ahead can't block later edits.
    sync(&app, &me, 0, vec![mv("e4", t + 9_999_999_999, "Loft")]).await;
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let v = sync(&app, &me, 0, vec![mv("e5", now(), "Cellar")]).await;
    assert_eq!(v["batches"][0]["location"], "Cellar");
}

#[tokio::test]
async fn a_bad_change_does_not_block_the_rest() {
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    let t = now();
    let mut all = vec![
        json!({ "id": "x1", "nonsense": true }),
        change("x2", t, json!({ "kind": "batch_qty", "target": "nope", "delta": 1, "reason": "added" })),
        change("x3", t, json!({ "kind": "setting", "key": "stickers", "value": { "on": true, "config": { "start": "2027-01-01", "colours": [] } } })),
    ];
    all.extend(beans(t));
    let v = sync(&app, &me, 0, all).await;
    assert_eq!((v["rejected"].as_array().unwrap().len(), v["batches"].as_array().unwrap().len()), (3, 1));
}

#[tokio::test]
async fn members_cannot_change_stickers() {
    let app = app().await;
    let (_, owner) = sign_in(&app, "a@example.com", None).await;
    let invite = call(&app, "POST", "/invites", &owner, json!({})).await.1["token"].as_str().unwrap().to_owned();
    let (_, member) = sign_in(&app, "b@example.com", Some(&invite)).await;
    let config = storehouse_rules::StickerConfig::default_for("2026-12-22".parse().unwrap());
    let set = |id: &str| change(id, now(), json!({ "kind": "setting", "key": "stickers", "value": { "on": true, "config": config } }));
    assert_eq!(sync(&app, &member, 0, vec![set("s1")]).await["rejected"].as_array().unwrap().len(), 1);
    assert_eq!(sync(&app, &owner, 0, vec![set("s2")]).await["settings"]["stickers"]["on"], true);
}

#[tokio::test]
async fn waiting_dates_are_handed_to_a_person_when_there_is_no_ai() {
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    let photo = uuid::Uuid::new_v4().to_string();
    let mut changes = beans(now());
    changes[1]["batch"]["date_state"] = json!("waiting");
    changes[1]["batch"]["expiry"] = json!(null);
    changes[1]["batch"]["date_photo_id"] = json!(photo);
    sync(&app, &me, 0, changes).await;
    crate::worker::tick(&app).await.unwrap();
    assert_eq!(sync(&app, &me, 0, vec![]).await["batches"][0]["date_state"], "waiting", "the photo hasn't arrived yet");
    crate::photos::store(&app, &photo, &[0xff, 0xd8, 0xff, 0]).await.unwrap();
    crate::worker::tick(&app).await.unwrap();
    assert_eq!(sync(&app, &me, 0, vec![]).await["batches"][0]["date_state"], "check");
}

#[tokio::test]
async fn photo_ids_cannot_escape_the_folder() {
    let app = app().await;
    for id in ["../storehouse.db", "x", ""] {
        assert!(crate::photos::store(&app, id, &[0xff, 0xd8, 0xff, 0]).await.is_err());
    }
}

#[tokio::test]
async fn one_alert_per_item_in_plain_words() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
    use std::sync::{Arc, Mutex};
    use web_push_native::{decrypt, p256};

    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    let mut all = beans(now());
    let batch = |id: &str, expiry: &str, kind: &str| {
        let mut b = all[1].clone();
        b["id"] = json!(format!("c-{id}"));
        b["batch"]["id"] = json!(id);
        b["batch"]["expiry"] = json!(expiry);
        b["batch"]["expiry_type"] = json!(kind);
        b
    };
    let extra = [batch("b2", "2027-03-01", "use_by"), batch("b3", "2027-03-20", "use_by"), batch("b4", "2027-02-01", "best_before")];
    all.extend(extra);
    sync(&app, &me, 0, all).await;

    // A pretend phone, which unlocks messages as a real one would.
    let got = Arc::new(Mutex::new(Vec::new()));
    let sink = got.clone();
    let push = axum::Router::new().route(
        "/{id}",
        axum::routing::post(move |axum::extract::Path(id): axum::extract::Path<String>, h: axum::http::HeaderMap, b: axum::body::Bytes| async move {
            assert!(h["authorization"].to_str().unwrap().starts_with("vapid"));
            if id == "gone" {
                return StatusCode::GONE;
            }
            sink.lock().unwrap().push(b.to_vec());
            StatusCode::CREATED
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, push).await });
    let secret = p256::SecretKey::from_slice(&[7; 32]).unwrap();
    let auth = [9u8; 16];
    let user: String = sqlx::query_scalar("SELECT id FROM users").fetch_one(&app.db).await.unwrap();
    for id in ["phone", "gone"] {
        sqlx::query("INSERT INTO push_subscriptions VALUES (?, ?, ?, ?)")
            .bind(format!("{base}/{id}"))
            .bind(&user)
            .bind(B64.encode(secret.public_key().to_sec1_bytes()))
            .bind(B64.encode(auth))
            .execute(&app.db)
            .await
            .unwrap();
    }
    let setting = json!({ "use_by": 3, "best_before": 30 });
    let run = async |day: &str| {
        crate::alerts::run(&app, day.parse().unwrap(), &setting).await.unwrap();
        std::mem::take(&mut *got.lock().unwrap())
            .into_iter()
            .map(|m| serde_json::from_slice::<Value>(&decrypt(m, &secret, &auth).unwrap()).unwrap())
            .collect::<Vec<_>>()
    };
    let first = run("2027-02-27").await;
    assert_eq!(first, [json!({ "title": "2 things to use soon", "body": "Beans: use by Mon 1 Mar\nBeans: best before Sun 14 Mar", "url": "/expiring" })]);
    assert!(run("2027-02-27").await.is_empty(), "once a day");
    assert!(run("2027-02-28").await.is_empty(), "nothing new");
    assert_eq!(run("2027-03-19").await[0]["title"], "Beans: use by tomorrow");
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM push_subscriptions").fetch_one(&app.db).await.unwrap();
    assert_eq!(left, 1, "phones that unsubscribed are forgotten");
}

#[tokio::test]
async fn other_apps_can_read_stock_with_a_key() {
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    sync(&app, &me, 0, beans(now())).await;
    let ask = async |key: &str, body: Value| {
        let req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header(header::HOST, "stock.example.org")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-06-18")
            .header(header::AUTHORIZATION, format!("Bearer {key}"))
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = router(app.clone()).oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    };
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } } });
    assert_eq!(ask("wrong", hello.clone()).await.0, StatusCode::UNAUTHORIZED);
    let key = call(&app, "POST", "/keys", &me, json!({ "name": "Meals" })).await.1["key"].as_str().unwrap().to_owned();
    let (s, body) = ask(&key, hello).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(body.contains("storehouse"), "{body}");
    let list = |args: Value| json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "list_stock", "arguments": args } });
    let (_, body) = ask(&key, list(json!({ "category": "tins" }))).await;
    assert!(body.contains("Beans") && body.contains("2027-03-14"), "{body}");
    let (_, body) = ask(&key, list(json!({ "search": "jam" }))).await;
    assert!(!body.contains("Beans"), "{body}");
    let id = call(&app, "GET", "/keys", &me, json!({})).await.1[0]["id"].as_str().unwrap().to_owned();
    call(&app, "DELETE", &format!("/keys/{id}"), &me, json!({})).await;
    assert_eq!(ask(&key, list(json!({}))).await.0, StatusCode::UNAUTHORIZED);
}
