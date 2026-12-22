//! Simulated receiver, edge, hub and a browser-like client, connected through real sockets.
use futures_util::{SinkExt, StreamExt};
use sdrdeck_edge::{engine, server};
use sdrdeck_hub::*;
use sdrdeck_proto::Tuning;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

const SECRET: &str = "test-secret-0123456789";
/// Who is connected is counted per process, so only one test may have connections.
static ALONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn start() -> (SocketAddr, String, Shared) {
    let e = engine::start("sim".into(), Tuning { center: Some(98e6), rate: Some(1_000_000), ..Default::default() });
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let edge_addr = l.local_addr().unwrap().to_string();
    std::thread::spawn(move || server::serve(l, "test", SECRET, e));
    let db = db::Db::memory().unwrap();
    let events = events::Events::new(db.clone());
    let edge = edge::EdgeLink::start(edge_addr, SECRET.into(), db.clone());
    let auth = auth::Auth::new(db.clone()).unwrap();
    let code = auth.setup_code().unwrap();
    let decoders = decoder::Decoders::start("/nonexistent".as_ref(), "/nonexistent".as_ref(), edge.clone(), events.clone(), db.clone()).unwrap();
    let planner = planner::Planner::new(&std::env::temp_dir().join(format!("sdrdeck-system-{}", std::process::id())), "/nonexistent".as_ref(), db.clone()).unwrap();
    let app = Arc::new(App { planner, compare: Default::default(), probe: Default::default(), db, edge, events, auth, decoders, signals: Default::default(), listeners: Default::default(), reference: Default::default(), mqtt_error: Default::default(), survey_left: Default::default() });
    planner::start(app.clone());
    let _ = app.signals.set(signals::start(app.clone()));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let a = l.local_addr().unwrap();
    let r = web::router(app.clone(), "/nonexistent".as_ref());
    tokio::spawn(async move { axum::serve(l, r.into_make_service_with_connect_info::<SocketAddr>()).await });
    let mut st = app.edge.status();
    tokio::time::timeout(Duration::from_secs(10), st.wait_for(|s| s.connected && s.device.running)).await.unwrap().unwrap();
    (a, code, app)
}

/// Returns status code, session cookie and body.
async fn http(a: SocketAddr, method: &str, path: &str, cookie: &str, body: Value) -> (u16, String, String) {
    let mut s = tokio::net::TcpStream::connect(a).await.unwrap();
    let b = if body.is_null() { String::new() } else { body.to_string() };
    let r = format!("{method} /api{path} HTTP/1.1\r\nHost: {a}\r\nConnection: close\r\nCookie: {cookie}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{b}", b.len());
    s.write_all(r.as_bytes()).await.unwrap();
    let mut t = String::new();
    s.read_to_string(&mut t).await.unwrap();
    let cookie = t.lines().find_map(|l| l.strip_prefix("set-cookie: ")).and_then(|c| c.split(';').next()).unwrap_or_default().to_string();
    (t[9..12].parse().unwrap(), cookie, t.split_once("\r\n\r\n").unwrap().1.to_string())
}

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
async fn ws(a: SocketAddr, cookie: &str, origin: &str) -> Result<Ws, tokio_tungstenite::tungstenite::Error> {
    let mut r = format!("ws://{a}/api/ws").into_client_request().unwrap();
    r.headers_mut().insert("cookie", cookie.parse().unwrap());
    r.headers_mut().insert("origin", origin.parse().unwrap());
    tokio_tungstenite::connect_async(r).await.map(|r| r.0)
}
async fn send(w: &mut Ws, v: Value) {
    w.send(Message::text(v.to_string())).await.unwrap();
}
/// Reads until `f` returns something.
async fn until<T>(w: &mut Ws, what: &str, mut f: impl FnMut(&Message, &Value) -> Option<T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let m = w.next().await.expect("open").expect("valid");
            let v = m.to_text().ok().and_then(|t| serde_json::from_str(t).ok()).unwrap_or(Value::Null);
            if let Some(t) = f(&m, &v) {
                return t;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {what}"))
}
/// Power of one tone in 16 bit audio.
fn tone(x: &[f32], rate: f32, f: f32) -> f32 {
    let (mut a, mut b) = (0.0, 0.0);
    for (i, v) in x.iter().enumerate() {
        let p = std::f32::consts::TAU * f * i as f32 / rate;
        a += v * p.cos();
        b += v * p.sin();
    }
    a.hypot(b) / x.len() as f32
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn accounts_listening_and_events() {
    let _alone = ALONE.lock().await;
    let (a, code, app) = start().await;
    let origin = format!("http://{a}");

    // Nothing works without an account, and setup needs the code from the log.
    assert_eq!(http(a, "GET", "/events", "", Value::Null).await.0, 401);
    assert!(ws(a, "", &origin).await.is_err());
    let acc = |code: &str| json!({"code": code, "name": "op", "password": "correct horse"});
    assert_eq!(http(a, "POST", "/setup", "", acc("x")).await.0, 400);
    let (s, admin, _) = http(a, "POST", "/setup", "", acc(&code)).await;
    assert_eq!(s, 200);
    assert_eq!(http(a, "POST", "/users", &admin, json!({"name": "ann", "password": "battery staple", "role": "listener"})).await.0, 200);
    let (_, listener, _) = http(a, "POST", "/login", "", json!({"name": "ann", "password": "battery staple"})).await;
    assert_eq!(http(a, "GET", "/settings", &listener, Value::Null).await.0, 403);
    assert!(ws(a, &admin, "http://evil.example").await.is_err(), "foreign pages must not connect");

    // Waterfall and audio.
    let mut w = ws(a, &admin, &origin).await.unwrap();
    send(&mut w, json!({"type": "view", "center": 98e6, "span": 1e6, "bins": 500, "fps": 10})).await;
    let n = until(&mut w, "spectrum", |m, _| m.is_binary().then(|| m.clone().into_data()).filter(|d| d[0] == 1)).await.len();
    assert_eq!(n, 32 + 500);
    send(&mut w, json!({"type": "listen", "freq": 97.6e6, "mode": "wfm", "opus": true})).await;
    let d = until(&mut w, "opus", |m, _| m.is_binary().then(|| m.clone().into_data()).filter(|d| d[0] == 2)).await;
    assert_eq!((d[1], d[2], u32::from_le_bytes(d[4..8].try_into().unwrap())), (1, 2, 48_000));
    assert!(opus::packet::get_nb_samples(&d[8..], 48_000).unwrap() == 960);

    // The simulated stations are found without any help.
    let s = until(&mut w, "signals", |_, v| (v["type"] == "signals" && v["signals"].as_array().unwrap().len() >= 2).then(|| v["signals"].clone())).await;
    for f in [97.6e6, 98.4e6] {
        assert!(s.as_array().unwrap().iter().any(|x| (x["center"].as_f64().unwrap() - f).abs() < 15e3), "{f} missing in {s}");
    }

    // A frequency outside the span retunes the device; CW gives a 700 Hz tone.
    send(&mut w, json!({"type": "listen", "freq": 7.03e6, "mode": "cw"})).await;
    until(&mut w, "retune", |_, v| (v["type"] == "retuned").then_some(())).await;
    let (mut pcm, mut skip) = (vec![], 50);
    until(&mut w, "tone", |m, _| {
        let d = m.is_binary().then(|| m.clone().into_data()).filter(|d| d[0] == 2 && d[1] == 0)?;
        if skip > 0 {
            skip -= 1;
            return None;
        }
        pcm.extend(d[8..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32_768.0));
        (pcm.len() > 24_000).then_some(())
    })
    .await;
    let (on, off) = (tone(&pcm, 12_000.0, 700.0), tone(&pcm, 12_000.0, 1100.0));
    // The tone is keyed, so the average depends on the letters that were caught.
    assert!(on > 0.02 && on > off * 20.0, "{on} {off}");

    // A listener cannot pull the receiver away while an administrator is connected.
    let mut l = ws(a, &listener, &origin).await.unwrap();
    send(&mut l, json!({"type": "tune", "tuning": {"center": 1e6}})).await;
    until(&mut l, "refusal", |_, v| (v["code"] == "not_allowed").then_some(())).await;
    send(&mut l, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut l, "refusal", |_, v| (v["code"] == "out_of_range").then_some(())).await;
    drop(w);
    tokio::time::sleep(Duration::from_millis(800)).await;
    send(&mut l, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut l, "access tone", |_, v| v["ctcss"].as_f64().filter(|t| (t - 88.5).abs() < 0.1)).await;

    // The scanner moves between two ranges, skips on request and gives way to a chosen frequency.
    let r = |from: f64, to: f64, base: f64| json!({"from": from, "to": to, "step": 12.5e3, "base": base, "mode": "nfm"});
    send(&mut l, json!({"type": "scan", "hang": 1.0, "ranges": [r(145.4e6, 145.6e6, 0.0), r(446.00625e6, 446.19375e6, 446.00625e6)]})).await;
    let hold = |f: f64| move |_: &Message, v: &Value| (v["type"] == "scan" && v["state"] == "hold").then(|| assert_eq!(v["freq"], json!(f)));
    until(&mut l, "first conversation", hold(145.5e6)).await;
    until(&mut l, "sound while scanning", |_, v| v["ctcss"].as_f64().filter(|t| (t - 88.5).abs() < 0.1)).await;
    send(&mut l, json!({"type": "scan_skip", "lock": true})).await;
    until(&mut l, "second conversation", hold(446.00625e6)).await;
    send(&mut l, json!({"type": "scan_stop"})).await;
    until(&mut l, "end of the scan", |_, v| (v["type"] == "scan" && v["state"] == "off").then_some(())).await;
    send(&mut l, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut l, "access tone", |_, v| v["ctcss"].as_f64().filter(|t| (t - 88.5).abs() < 0.1)).await;

    // Events reach the browser and the database.
    app.events.add(events::Event { category: "aprs".into(), decoder: "t".into(), source: Some("N0CALL".into()), text: "hello".into(), valid: true, ..Default::default() }).unwrap();
    until(&mut l, "event", |_, v| (v["event"]["text"] == "hello").then_some(())).await;
    let (_, _, csv) = http(a, "GET", "/events.csv", &listener, Value::Null).await;
    assert!(csv.contains("\"N0CALL\"") && csv.contains("\"hello\""), "{csv}");
    // A planned recording takes the receiver, keeps it, and gives it back.
    let start = now_ms() + 1500;
    let plan = json!({"name": "Test", "freq": 14.2e6, "mode": "usb", "start": start, "minutes": 1});
    assert_eq!(http(a, "POST", "/planner", &listener, plan.clone()).await.0, 403);
    assert_eq!(http(a, "POST", "/planner", &admin, plan).await.0, 200);
    until(&mut l, "warning", |_, v| (v["phase"] == "soon" && v["retune"] == true).then_some(())).await;
    let key = until(&mut l, "start", |_, v| (v["phase"] == "start").then(|| v["job"]["key"].clone())).await;
    until(&mut l, "tuning", |_, v| v["edge"]["device"]["tuning"]["center"].as_f64().filter(|c| (c - 14.2e6).abs() < 1e6)).await;
    send(&mut l, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut l, "refusal", |_, v| (v["code"] == "recording").then_some(())).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(http(a, "POST", "/planner/skip", &admin, json!({"key": key})).await.0, 200);
    until(&mut l, "end", |_, v| (v["phase"] == "end").then_some(())).await;
    until(&mut l, "old tuning", |_, v| v["edge"]["device"]["tuning"]["center"].as_f64().filter(|c| (c - 145.5e6).abs() < 1e6)).await;
    let (_, _, p) = http(a, "GET", "/planner", &listener, Value::Null).await;
    assert!(p.contains("\"status\":\"stopped\"") && p.contains("audio.ogg"), "{p}");
    assert_eq!(http(a, "GET", "/recordings/1/..%2F..%2Fsdrdeck.db", &listener, Value::Null).await.0, 404);

    let (s, _, _) = http(a, "POST", "/logout", &listener, Value::Null).await;
    assert_eq!(s, 200);
    assert_eq!(http(a, "GET", "/events", &listener, Value::Null).await.0, 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_public_entrance_only_lets_people_listen() {
    let _alone = ALONE.lock().await;
    let (a, code, app) = start().await;
    let mut s = station::Settings::load(&app.db);
    (s.name, s.lat, s.lon) = ("Private name".into(), Some(51.23456), Some(7.34567));
    s.save(&app.db).unwrap();
    let (_, admin, _) = http(a, "POST", "/setup", "", json!({"code": code, "name": "op", "password": "correct horse"})).await;
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let p = l.local_addr().unwrap();
    let r = web::public::router(app.clone(), "/nonexistent".as_ref(), Some("Open ears".into()));
    tokio::spawn(async move { axum::serve(l, r).await });

    // Nothing but the simple view, not even with the cookie of the administrator.
    let (s, _, t) = http(p, "GET", "/state", &admin, Value::Null).await;
    assert!(s == 200 && t.contains("Open ears") && t.contains("\"role\":\"public\"") && !t.contains("Private") && !t.contains("51."), "{t}");
    for path in ["/settings", "/users", "/events", "/events.csv", "/today", "/positions", "/decoders", "/check", "/planner", "/receptions", "/recordings/1/audio.ogg", "/bookmarks", "/calls", "/backups", "/compare", "/places", "/pictures/a.jpg", "/health"] {
        assert_eq!(http(p, "GET", path, &admin, Value::Null).await.0, 404, "{path}");
    }
    for path in ["/login", "/setup", "/settings", "/planner", "/decoders/run"] {
        assert_eq!(http(p, "POST", path, &admin, json!({"name": "op", "password": "correct horse"})).await.0, 404, "{path}");
    }
    for path in ["/radio", "/dab", "/schedule?low=0&high=30000000", "/stations?low=0&high=2000000000", "/stations/at?freq=98000000"] {
        assert_eq!(http(p, "GET", path, "", Value::Null).await.0, 200, "{path}");
    }

    let origin = format!("http://{p}");
    assert!(ws(p, "", "http://evil.example").await.is_err());
    let refused = |code: &'static str| move |_: &Message, v: &Value| (v["type"] == "notice").then(|| assert_eq!(v["code"], code));
    let mut v = ws(p, &admin, &origin).await.unwrap();
    let st = until(&mut v, "status", |_, v| (v["type"] == "status").then(|| v.clone())).await;
    assert!(st["host"].is_null() && st["edge"]["name"] == "" && st["edge"]["device"]["info"]["label"] == "", "{st}");
    for m in [json!({"type": "tune", "tuning": {"center": 1e6}}), json!({"type": "listen", "freq": 121.5e6, "mode": "am"}), json!({"type": "look", "freq": 156.8e6}), json!({"type": "scan", "hang": 1.0, "ranges": []})] {
        send(&mut v, m).await;
        until(&mut v, "refusal", refused("not_public")).await;
    }
    // The first visitor may move the receiver; the second one listens along but does not take it away.
    send(&mut v, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm", "low": -20e3, "high": 20e3})).await;
    until(&mut v, "access tone", |_, v| v["ctcss"].as_f64().filter(|t| (t - 88.5).abs() < 0.1)).await;
    let mut w = ws(p, "", &origin).await.unwrap();
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "refusal", refused("shared")).await;
    send(&mut w, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut w, "access tone", |_, v| v["ctcss"].as_f64().filter(|t| (t - 88.5).abs() < 0.1)).await;
    drop(v);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    // Messages, other than names of radio stations, stay inside.
    app.events.add(events::Event { category: "aprs".into(), decoder: "t".into(), text: "secret".into(), valid: true, ..Default::default() }).unwrap();
    app.events.add(events::Event { category: "radio".into(), decoder: "t".into(), source: Some("D3C2".into()), name: Some("Radio".into()), freq: Some(98e6), valid: true, ..Default::default() }).unwrap();
    until(&mut w, "name of a station", |_, v| (v["type"] == "event").then(|| assert_eq!(v["event"]["name"], "Radio"))).await;
    // Neither the name nor the place of a recording is for visitors.
    let plan = json!({"name": "Private plan", "freq": 14.2e6, "mode": "usb", "start": now_ms() + 1500, "minutes": 1});
    assert_eq!(http(a, "POST", "/planner", &admin, plan).await.0, 200);
    let quiet = |v: &Value| assert!(!v.to_string().contains("Private"), "{v}");
    until(&mut w, "start", |_, v| { quiet(v); (v["phase"] == "start").then_some(()) }).await;
    until(&mut w, "tuning", |_, v| { quiet(v); v["edge"]["device"]["tuning"]["center"].as_f64().filter(|c| (c - 14.2e6).abs() < 1e6) }).await;
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "refusal", |_, v| { quiet(v); (v["code"] == "recording").then_some(()) }).await;
    let key = app.planner.busy.borrow().as_ref().unwrap().key.clone();
    assert_eq!(http(a, "POST", "/planner/skip", &admin, json!({"key": key})).await.0, 200);
    until(&mut w, "end", |_, v| { quiet(v); (v["phase"] == "end").then_some(()) }).await;
    // Somebody with an account has priority.
    let o = ws(a, &admin, &format!("http://{a}")).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "refusal", refused("operator")).await;
    drop(o);
    tokio::time::sleep(Duration::from_millis(800)).await;
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "tuning", |_, v| v["edge"]["device"]["tuning"]["center"].as_f64().filter(|c| (c - 98.4e6).abs() < 1e6)).await;
}
