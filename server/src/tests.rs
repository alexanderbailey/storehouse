use axum::{
    body::Body,
    http::{HeaderMap, Request, StatusCode, header},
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
async fn moving_some_to_another_place() {
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    let t = now();
    sync(&app, &me, 0, beans(t)).await;
    // Two of the six go to the larder, as one sync: off the old entry, onto a new one.
    let moved = sync(&app, &me, 0, vec![
        change("m1", t, json!({ "kind": "batch_qty", "target": "b1", "delta": -2, "reason": "moved" })),
        change("m2", t, json!({ "kind": "batch_add", "batch": { "id": "b2", "product_id": "p1", "location": "Larder", "qty": 2, "expiry": "2027-03-14", "expiry_type": "best_before", "date_state": "set", "date_photo_id": null, "sticker": null } })),
    ])
    .await;
    assert_eq!(moved["rejected"], json!([]));
    let by_id = |id: &str| moved["batches"].as_array().unwrap().iter().find(|b| b["id"] == id).unwrap().clone();
    assert_eq!((by_id("b1")["qty"].clone(), by_id("b1")["last_reason"].clone(), by_id("b1")["location"].clone()), (json!(4), json!("moved"), json!("Garage")));
    assert_eq!((by_id("b2")["qty"].clone(), by_id("b2")["location"].clone()), (json!(2), json!("Larder")));
    let logged: (i64, String) = sqlx::query_as("SELECT delta, reason FROM stock_events WHERE id = 'm1'").fetch_one(&app.db).await.unwrap();
    assert_eq!(logged, (-2, "moved".into()));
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

/// A request from outside the app, as Claude or ChatGPT would send it.
async fn raw(app: &App, method: &str, path: &str, headers: &[(&str, &str)], body: String) -> (StatusCode, HeaderMap, String) {
    let mut req = Request::builder().method(method).uri(path).header(header::HOST, "stock.example.org").header("x-forwarded-proto", "https");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let res = router(app.clone()).oneshot(req.body(Body::from(body)).unwrap()).await.unwrap();
    let (status, head) = (res.status(), res.headers().clone());
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (status, head, String::from_utf8_lossy(&bytes).into_owned())
}

#[tokio::test]
async fn other_apps_connect_by_asking_and_can_read_stock() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::{Digest, Sha256};
    let app = app().await;
    let (_, me) = sign_in(&app, "a@example.com", None).await;
    sync(&app, &me, 0, beans(now())).await;
    let mcp = async |token: &str, body: Value| {
        let auth = format!("Bearer {token}");
        raw(&app, "POST", "/mcp", &[("content-type", "application/json"), ("accept", "application/json, text/event-stream"), ("mcp-protocol-version", "2025-06-18"), ("authorization", &auth)], body.to_string()).await
    };
    let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } } });
    let list = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "list_stock", "arguments": { "category": "tins" } } });

    // Without a token, the app is told where to find out how to sign in.
    let (s, head, _) = mcp("nonsense", hello.clone()).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let pointer = head[header::WWW_AUTHENTICATE].to_str().unwrap();
    assert!(pointer.contains(r#"resource_metadata="https://stock.example.org/.well-known/oauth-protected-resource/mcp""#), "{pointer}");
    let (_, _, body) = raw(&app, "GET", "/.well-known/oauth-protected-resource/mcp", &[], String::new()).await;
    let resource: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((resource["resource"].clone(), resource["authorization_servers"][0].clone()), (json!("https://stock.example.org/mcp"), json!("https://stock.example.org")));
    let (_, _, body) = raw(&app, "GET", "/.well-known/oauth-authorization-server", &[], String::new()).await;
    let meta: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((meta["code_challenge_methods_supported"].clone(), meta["token_endpoint"].clone()), (json!(["S256"]), json!("https://stock.example.org/oauth/token")));

    // It registers itself. Only https, or http back to the same computer.
    let (s, _, _) = raw(&app, "POST", "/oauth/register", &[("content-type", "application/json")], json!({ "redirect_uris": ["http://evil.example/cb"] }).to_string()).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, body) = raw(&app, "POST", "/oauth/register", &[("content-type", "application/json")], json!({ "client_name": "Claude", "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"] }).to_string()).await;
    assert_eq!(s, StatusCode::CREATED, "{body}");
    let client = serde_json::from_str::<Value>(&body).unwrap()["client_id"].as_str().unwrap().to_owned();

    // A person in the household sees who is asking, and allows it.
    let verifier = "a-long-random-verifier-that-is-at-least-43-characters";
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let ask = |redirect: &str| {
        format!("?response_type=code&client_id={client}&redirect_uri={redirect}&code_challenge={challenge}&code_challenge_method=S256&state=xyz&resource=https%3A%2F%2Fstock.example.org%2Fmcp")
    };
    let good = ask("https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback");
    let (s, head, _) = raw(&app, "GET", &format!("/oauth/authorize{good}"), &[], String::new()).await;
    assert!(s.is_redirection() && head[header::LOCATION].to_str().unwrap().starts_with("/connect?"), "{s}");
    let call_q = async |method: &str, path: String, body: Value| {
        raw(&app, method, &path, &[("content-type", "application/json"), ("cookie", &me)], body.to_string()).await
    };
    let (s, _, body) = call_q("GET", format!("/api/oauth/request{good}"), json!(null)).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap(), json!({ "client_name": "Claude", "redirect_host": "claude.ai" }));
    let (s, _, _) = call_q("GET", format!("/api/oauth/request{}", ask("https%3A%2F%2Fevil.example%2Fcb")), json!(null)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "an address it didn't register");
    let approve = async || {
        let (_, _, body) = call_q("POST", format!("/api/oauth/approve{good}"), json!({ "allow": true })).await;
        let back = serde_json::from_str::<Value>(&body).unwrap()["redirect"].as_str().unwrap().to_owned();
        assert!(back.starts_with("https://claude.ai/api/mcp/auth_callback?"), "{back}");
        let q = crate::oauth::query_of(&back);
        assert_eq!((q["state"].as_str(), q["iss"].as_str()), ("xyz", "https://stock.example.org"));
        q["code"].clone()
    };
    let (_, _, body) = call_q("POST", format!("/api/oauth/approve{good}"), json!({ "allow": false })).await;
    assert!(body.contains("error=access_denied"), "{body}");

    // The code becomes tokens only with the matching verifier, and only once.
    let exchange = async |form: String| {
        let (s, _, body) = raw(&app, "POST", "/oauth/token", &[("content-type", "application/x-www-form-urlencoded")], form).await;
        (s, serde_json::from_str::<Value>(&body).unwrap())
    };
    let code = approve().await;
    let by_code = |code: &str, verifier: &str| format!("grant_type=authorization_code&code={code}&client_id={client}&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&code_verifier={verifier}");
    let (s, v) = exchange(by_code(&code, "the-wrong-verifier-the-wrong-verifier-the-wrong")).await;
    assert_eq!((s, v["error"].clone()), (StatusCode::BAD_REQUEST, json!("invalid_grant")));
    assert_eq!(exchange(by_code(&code, verifier)).await.1["error"], "invalid_grant", "a code works once, even after a wrong try");
    let code = approve().await;
    let (s, tokens) = exchange(by_code(&code, verifier)).await;
    assert_eq!(s, StatusCode::OK, "{tokens}");
    let access = tokens["access_token"].as_str().unwrap().to_owned();
    let (s, _, body) = mcp(&access, hello.clone()).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    // Claude shows the connector's icon only from a small inline PNG.
    assert!(body.contains(r#""title":"Storehouse""#) && body.contains("data:image/png;base64,iVBOR"), "{body}");
    let (_, _, body) = mcp(&access, list.clone()).await;
    assert!(body.contains("Beans") && body.contains("2027-03-14"), "{body}");

    // Refresh tokens change every time. Using an old one again ends the connection.
    let refresh = |t: &str| format!("grant_type=refresh_token&refresh_token={t}&client_id={client}");
    let first = tokens["refresh_token"].as_str().unwrap().to_owned();
    let (s, next) = exchange(refresh(&first)).await;
    assert_eq!(s, StatusCode::OK, "{next}");
    let access2 = next["access_token"].as_str().unwrap().to_owned();
    assert_eq!(mcp(&access2, list.clone()).await.0, StatusCode::OK);
    assert_eq!(exchange(refresh(&first)).await.1["error"], "invalid_grant");
    assert_eq!(mcp(&access2, list.clone()).await.0, StatusCode::UNAUTHORIZED, "reuse cut it off");

    // Connected apps are listed, and disconnecting stops them.
    let code = approve().await;
    let access3 = exchange(by_code(&code, verifier)).await.1["access_token"].as_str().unwrap().to_owned();
    let (_, listed, _) = call(&app, "GET", "/connections", &me, json!(null)).await;
    assert_eq!((listed[0]["name"].clone(), listed[0]["host"].clone(), listed.as_array().unwrap().len()), (json!("Claude"), json!("claude.ai"), 1));
    let id = listed[0]["id"].as_str().unwrap().to_owned();
    call(&app, "DELETE", &format!("/connections/{id}"), &me, json!(null)).await;
    assert_eq!(mcp(&access3, list).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn other_discovery_addresses_are_not_the_app() {
    // Clients probe these. The app's page with a 200 would look like broken settings.
    let app = app().await;
    for path in ["/.well-known/openid-configuration", "/.well-known/oauth-protected-resource/other"] {
        let res = router(app.clone()).oneshot(Request::builder().uri(path).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path}");
    }
}
