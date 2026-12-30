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
    start_with("/nonexistent".as_ref()).await
}
async fn start_with(plugins: &std::path::Path) -> (SocketAddr, String, Shared) {
    let e = engine::start("sim".into(), Tuning { center: Some(98e6), rate: Some(1_000_000), ..Default::default() });
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let edge_addr = l.local_addr().unwrap().to_string();
    std::thread::spawn(move || server::serve(l, "test", SECRET, e));
    let db = db::Db::memory().unwrap();
    let events = events::Events::new(db.clone());
    let edge = edge::EdgeLink::start(edge_addr, SECRET.into(), db.clone());
    let receivers = sdrdeck_hub::receivers::Receivers::new(SECRET.into(), None);
    let auth = auth::Auth::new(db.clone()).unwrap();
    let code = auth.setup_code().unwrap();
    let decoders = decoder::Decoders::start(plugins, "/nonexistent".as_ref(), edge.clone(), receivers.clone(), events.clone(), db.clone()).unwrap();
    let planner = planner::Planner::new(&std::env::temp_dir().join(format!("sdrdeck-system-{}", std::process::id())), "/nonexistent".as_ref(), db.clone()).unwrap();
    let app = Arc::new(App { planner, compare: Default::default(), balloons: Default::default(), probe: Default::default(), db, edge, receivers, events, auth, decoders, signals: Default::default(), listeners: Default::default(), reference: Default::default(), mqtt_error: Default::default(), survey_left: Default::default() });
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
    // The administrator is asked. "Keep" is final for a while, without another question.
    send(&mut l, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut l, "question", |_, v| (v["code"] == "asked" && v["seconds"].as_u64() > Some(30)).then_some(())).await;
    until(&mut w, "question", |_, v| (v["type"] == "wanted" && v["seconds"].as_u64() > Some(30)).then_some(())).await;
    send(&mut w, json!({"type": "share", "keep": true})).await;
    until(&mut l, "answer", |_, v| (v["code"] == "operator").then_some(())).await;
    send(&mut l, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut l, "refusal", |_, v| { assert_ne!(v["code"], "asked"); (v["code"] == "operator").then_some(()) }).await;
    drop(w);
    tokio::time::sleep(Duration::from_millis(800)).await;
    send(&mut l, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut l, "access tone", |_, v| v["ctcss"].as_f64().filter(|t| (t - 88.5).abs() < 0.1)).await;

    // Dragging the waterfall puts the middle exactly there and takes the settings of the new place, but not its width.
    let mut s = station::Settings::load(&app.db);
    s.rules = vec![station::BandRule { from: 430e6, to: 440e6, tuning: Tuning { rate: Some(2_000_000), agc: Some(false), ..Default::default() }, ..Default::default() }];
    s.save(&app.db).unwrap();
    send(&mut l, json!({"type": "pan", "center": 433.3214e6})).await;
    until(&mut l, "new middle", |_, v| {
        let t = &v["edge"]["device"]["tuning"];
        (t["center"] == json!(433.321e6)).then(|| assert_eq!((&t["agc"], &t["rate"]), (&json!(false), &json!(1_000_000))))
    })
    .await;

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
    for path in ["/settings", "/users", "/events", "/events.csv", "/today", "/positions", "/decoders", "/check", "/planner", "/receptions", "/recordings/1/audio.ogg", "/bookmarks", "/learned", "/calls", "/backups", "/compare", "/sondes/search", "/places", "/pictures/a.jpg", "/health"] {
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
    let mut o = o;
    let center = |c: f64| move |_: &Message, v: &Value| v["edge"]["device"]["tuning"]["center"].as_f64().filter(|x| (x - c).abs() < 1e6);
    until(&mut w, "question", refused("asked")).await;
    until(&mut o, "question", |_, v| { assert!(!v.to_string().contains("127.0.0.1")); (v["type"] == "wanted" && v["seconds"].is_u64()).then_some(()) }).await;
    // The one who asked gives up: the question goes away and nothing is taken.
    send(&mut w, json!({"type": "waive"})).await;
    until(&mut o, "end of the question", |_, v| (v["type"] == "wanted" && v["seconds"].is_null() && v["gave"] == false).then_some(())).await;
    // No answer lets the other one have it, even during a search. The search does not take it back.
    listener::ANSWER_MS.store(1500, std::sync::atomic::Ordering::Relaxed);
    let r = |from: f64, to: f64| json!({"from": from, "to": to, "step": 12.5e3, "base": 0.0, "mode": "nfm"});
    send(&mut o, json!({"type": "scan", "hang": 1.0, "ranges": [r(150.4e6, 150.6e6), r(160.4e6, 160.6e6)]})).await;
    until(&mut o, "search", |_, v| (v["type"] == "scan" && v["state"] == "search").then_some(())).await;
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "question", refused("asked")).await;
    until(&mut o, "end of the search", |_, v| (v["reason"] == "taken").then_some(())).await;
    until(&mut w, "free", |_, v| (v["type"] == "free").then_some(())).await;
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "tuning", center(98.4e6)).await;
    // The account takes it back by moving it, and may hand it over at once.
    send(&mut o, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    until(&mut o, "tuning", center(145.5e6)).await;
    listener::ANSWER_MS.store(45_000, std::sync::atomic::Ordering::Relaxed);
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "question", refused("asked")).await;
    until(&mut o, "question", |_, v| (v["type"] == "wanted" && v["seconds"].is_u64()).then_some(())).await;
    send(&mut o, json!({"type": "share", "keep": false})).await;
    until(&mut w, "free", |_, v| (v["type"] == "free").then_some(())).await;
    // Visitors have no waterfall to drag.
    send(&mut w, json!({"type": "pan", "center": 433e6})).await;
    until(&mut w, "refusal", refused("not_public")).await;
    // A measurement of the hub is never interrupted, and nobody is asked about it.
    let hold = listener::hold();
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "refusal", refused("operator")).await;
    drop(hold);
    // A page out of sight that comes back in time stays connected, a forgotten one loses its connection even
    // though it still answers and says again that it is there. Then the receiver is free.
    listener::BACKGROUND_MS.store(1500, std::sync::atomic::Ordering::Relaxed);
    send(&mut o, json!({"type": "listen", "freq": 145.5e6, "mode": "nfm"})).await;
    send(&mut o, json!({"type": "background", "hidden": true})).await;
    tokio::time::sleep(Duration::from_millis(700)).await;
    send(&mut o, json!({"type": "background", "hidden": false})).await;
    let t = std::time::Instant::now();
    until(&mut o, "sound after the time", |m, _| (m.is_binary() && t.elapsed() > Duration::from_millis(1800)).then_some(())).await;
    send(&mut o, json!({"type": "background", "hidden": true})).await;
    tokio::time::sleep(Duration::from_millis(900)).await;
    send(&mut o, json!({"type": "background", "hidden": true})).await;
    let t = std::time::Instant::now();
    until(&mut o, "goodbye", |_, v| (v["code"] == "background").then_some(())).await;
    assert!(t.elapsed() < Duration::from_millis(1200), "asking again gives no more time");
    // Visitors as well.
    let mut x = ws(p, "", &origin).await.unwrap();
    send(&mut x, json!({"type": "background", "hidden": true, "for_ms": 1400})).await;
    until(&mut x, "goodbye", |_, v| { assert_ne!(v["code"], "not_public"); (v["code"] == "background").then_some(()) }).await;
    listener::BACKGROUND_MS.store(300_000, std::sync::atomic::Ordering::Relaxed);
    tokio::time::sleep(Duration::from_millis(800)).await;
    send(&mut w, json!({"type": "listen", "freq": 98.4e6, "mode": "wfm"})).await;
    until(&mut w, "tuning", |_, v| v["edge"]["device"]["tuning"]["center"].as_f64().filter(|c| (c - 98.4e6).abs() < 1e6)).await;
}

/// Results of decoders outside the public and amateur classes are for administrators alone, on every way out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restricted_results_stay_with_administrators() {
    const MARK: &str = "DB0SECRET";
    let _alone = ALONE.lock().await;
    // The shipped decoders of that class; they are not switched on, so none of them starts.
    let dir = std::env::temp_dir().join(format!("sdrdeck-restricted-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let shipped = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let mut all = vec![];
    for f in std::fs::read_dir(shipped).unwrap().map(|f| f.unwrap().path()).filter(|f| f.extension().is_some_and(|e| e == "toml")) {
        let t: toml::Table = std::fs::read_to_string(&f).unwrap().parse().unwrap();
        if t["class"].as_str() == Some("other") {
            std::fs::copy(&f, dir.join(f.file_name().unwrap())).unwrap();
            all.push((t["id"].as_str().unwrap().to_string(), t["category"].as_str().unwrap().to_string()));
        }
    }
    assert!(all.len() >= 11 && all.iter().any(|d| d.0 == "pager"), "{all:?}");
    let (a, code, app) = start_with(&dir).await;
    let (_, admin, _) = http(a, "POST", "/setup", "", json!({"code": code, "name": "op", "password": "correct horse"})).await;
    assert_eq!(http(a, "POST", "/users", &admin, json!({"name": "ann", "password": "battery staple", "role": "listener"})).await.0, 200);
    let (_, ann, _) = http(a, "POST", "/login", "", json!({"name": "ann", "password": "battery staple"})).await;
    let mut s = station::Settings::load(&app.db);
    (s.guests, s.trail_days) = (true, 1);
    s.save(&app.db).unwrap();
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let p = l.local_addr().unwrap();
    let r = web::public::router(app.clone(), "/nonexistent".as_ref(), None);
    tokio::spawn(async move { axum::serve(l, r.into_make_service_with_connect_info::<SocketAddr>()).await });

    let mut live = vec![ws(a, &ann, &format!("http://{a}")).await.unwrap(), ws(a, "", &format!("http://{a}")).await.unwrap(), ws(p, "", &format!("http://{p}")).await.unwrap()];
    let mut own = ws(a, &admin, &format!("http://{a}")).await.unwrap();
    // One round is stored, the other one only kept in memory.
    for keep in [0, 7] {
        let mut s = station::Settings::load(&app.db);
        s.keep = all.iter().map(|d| (d.1.clone(), keep)).collect();
        s.save(&app.db).unwrap();
        for (i, (id, category)) in all.iter().enumerate() {
            let e = events::Event {
                category: category.clone(), decoder: id.clone(), freq: Some(466.075e6), source: Some(format!("{MARK}{i}{keep}")), name: Some(MARK.into()), lat: Some(51.0 + i as f64), lon: Some(7.0),
                valid: true, text: format!("{MARK} {id} {keep}"), data: json!({"alert": MARK, "from": MARK}), ..Default::default()
            };
            app.events.add(e).unwrap();
        }
    }
    until(&mut own, "own result", |_, v| v.to_string().contains(MARK).then_some(())).await;
    let paths = [
        "/state", "/health", "/settings", "/users", "/decoders", "/check", "/compare", "/probe", "/coverage", "/preset?freq=7100000", "/interference", "/events", "/events?limit=100", "/events?q=DB0SECRET", "/events?category=pager", "/events?unverified=true",
        "/events.csv", "/events.jsonl", "/today", "/situation", "/points", "/backups", "/mesh", "/sondes", "/sondes/search", "/positions", "/positions/hours", "/bookmarks", "/calls", "/calls.csv", "/calls/DB0SECRET",
        "/places", "/radio", "/stations?low=466000000&high=467000000", "/stations/at?freq=466075000", "/dab", "/schedule", "/propagation", "/planner", "/feed", "/receptions", "/receivers", "/satmaps", "/infos", "/basemap", "/machine",
    ];
    let (_, _, seen) = http(a, "GET", "/events?limit=100", &admin, Value::Null).await;
    assert!(all.iter().all(|d| seen.contains(&format!("{MARK} {} 7", d.0)) && seen.contains(&format!("{MARK} {} 0", d.0))), "{seen}");
    assert!(http(a, "GET", "/positions", &admin, Value::Null).await.2.contains(MARK));
    for (who, at, cookie) in [("account", a, ann.as_str()), ("guest", a, ""), ("visitor", p, "")] {
        for path in paths {
            let (_, _, body) = http(at, "GET", path, cookie, Value::Null).await;
            assert!(!body.contains(MARK), "{who} sees it at {path}: {body}");
        }
        for (id, _) in &all {
            assert_ne!(http(at, "POST", "/decoders/run", cookie, json!({"id": id, "freq": 466.075e6})).await.0, 200, "{who} may run {id}");
        }
    }
    // An unsuspicious result comes through and nothing else before it.
    app.events.add(events::Event { category: "aprs".into(), decoder: "t".into(), source: Some("N0CALL".into()), text: "after".into(), valid: true, ..Default::default() }).unwrap();
    for w in &mut live[..2] {
        until(w, "later result", |_, v| { assert!(!v.to_string().contains(MARK), "{v}"); (v["event"]["text"] == "after").then_some(()) }).await;
    }
    while let Ok(Some(Ok(m))) = tokio::time::timeout(Duration::from_millis(500), futures_util::StreamExt::next(&mut live[2])).await {
        assert!(!m.to_text().unwrap_or_default().contains(MARK));
        if m.to_text().is_ok_and(|t| t.contains("\"status\"")) { break; }
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// An additional receiver decodes by itself, keeps its frequency and goes when it is switched off.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_additional_receiver_works_beside_the_main_one() {
    let _alone = ALONE.lock().await;
    let dir = std::env::temp_dir().join(format!("sdrdeck-extra-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // One frequency only the additional receiver has, one that both have.
    let toml = "id = \"dummy\"\nname = \"Dummy\"\ncategory = \"other\"\nclass = \"public\"\ncommand = [\"cat\"]\nparser = \"json\"\nfrequencies = [145000000, 98100000]\n[input]\nkind = \"fm\"\nrate = 24000\nformat = \"s16\"\nlow = -8000\nhigh = 8000\n";
    std::fs::write(dir.join("dummy.toml"), toml).unwrap();
    let (a, code, app) = start_with(&dir).await;
    let (_, admin, _) = http(a, "POST", "/setup", "", json!({"code": code, "name": "op", "password": "correct horse"})).await;
    let extra = |port: u16, center: f64| {
        let e = engine::start("sim".into(), Tuning { center: Some(center), rate: Some(1_000_000), ..Default::default() });
        let l = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        let at = l.local_addr().unwrap().to_string();
        std::thread::spawn(move || server::serve(l, "extra", SECRET, e));
        at
    };
    let (one, two) = (extra(0, 90e6), extra(0, 90e6));
    let mut s: Value = serde_json::from_str(&http(a, "GET", "/settings", &admin, Value::Null).await.2).unwrap();
    s["auto_decode"] = json!(true);
    s["receivers"] = json!([
        {"id": "r1", "name": "Two metres", "on": true, "address": one, "tuning": {"center": 145.1e6, "rate": 1_000_000}, "decoders": ["dummy"]},
        {"id": "r2", "name": "Same", "on": true, "address": two, "tuning": {"center": 98.3e6, "rate": 1_000_000}, "decoders": []},
    ]);
    assert_eq!(http(a, "PUT", "/settings", &admin, s.clone()).await.0, 200);
    let active = |app: &Shared| app.decoders.active().into_iter().map(|x| (x.freq.round() as i64, x.receiver)).collect::<Vec<_>>();
    let wait = |want: Vec<(i64, Option<String>)>| {
        let app = app.clone();
        async move {
            for _ in 0..100 {
                if active(&app) == want {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            panic!("{:?} instead of {want:?}", active(&app));
        }
    };
    wait(vec![(98_100_000, Some("Same".into())), (145_000_000, Some("Two metres".into()))]).await;
    assert!(app.decoders.covered("dummy", 98.1e6).is_some());
    assert_ne!(http(a, "POST", "/decoders/run", &admin, json!({"id": "dummy", "freq": 98.1e6})).await.0, 200, "it runs there already");
    // Tuning the main receiver does not touch the others, and theirs is not remembered as its own.
    let st = app.receivers.list()[0].link.status();
    assert_eq!(st.borrow().device.tuning.center, Some(145.1e6));
    assert_eq!(app.edge.status().borrow().device.tuning.center, Some(98e6));
    assert!(http(a, "GET", "/receivers", &admin, Value::Null).await.2.contains("Two metres"));
    assert!(!http(a, "GET", "/decoders", &admin, Value::Null).await.2.contains("Two metres"), "nothing to pause there");
    // Switched off: the main receiver takes over what it can.
    s["receivers"][1]["on"] = json!(false);
    assert_eq!(http(a, "PUT", "/settings", &admin, s.clone()).await.0, 200);
    wait(vec![(98_100_000, None), (145_000_000, Some("Two metres".into()))]).await;
    s["receivers"][0]["address"] = json!("nonsense");
    assert_ne!(http(a, "PUT", "/settings", &admin, s).await.0, 200, "refused");
    std::fs::remove_dir_all(dir).unwrap();
}

/// Saved pages and manuals: accounts read them, administrators change them, nobody else sees them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn infos_are_for_accounts_only() {
    let _alone = ALONE.lock().await;
    let (a, code, app) = start().await;
    let (_, admin, _) = http(a, "POST", "/setup", "", json!({"code": code, "name": "op", "password": "correct horse"})).await;
    assert_eq!(http(a, "POST", "/users", &admin, json!({"name": "ann", "password": "battery staple", "role": "listener"})).await.0, 200);
    let (_, ann, _) = http(a, "POST", "/login", "", json!({"name": "ann", "password": "battery staple"})).await;
    let mut s = station::Settings::load(&app.db);
    s.guests = true;
    s.save(&app.db).unwrap();
    // The body is sent as JSON text by this helper, so it begins with a quote and is refused.
    assert_eq!(http(a, "PUT", "/infos?name=x.pdf", &admin, json!("nothing known")).await.0, 400);
    let page = axum::body::Body::from("<!DOCTYPE html><script>alert(1)</script><p>Manual");
    let i = sdrdeck_hub::infos::upload(&app, "Manual one.html", page).await.unwrap();
    assert_eq!((i.title.as_str(), i.bytes), ("Manual one", 49));
    let file = format!("/infos/{}/file", i.id);
    for (who, cookie, code) in [("administrator", admin.as_str(), 200), ("account", ann.as_str(), 200), ("guest", "", 403)] {
        assert_eq!(http(a, "GET", "/infos", cookie, Value::Null).await.0, code, "{who}");
        assert_eq!(http(a, "GET", &file, cookie, Value::Null).await.0, code, "{who}");
    }
    for (method, path, body) in [("PUT", "/infos?name=a", json!(1)), ("POST", "/infos", json!({"url": "https://example.org"})), ("DELETE", &format!("/infos/{}", i.id), Value::Null), ("PUT", &format!("/infos/{}", i.id), json!({"title": "x"}))] {
        assert_eq!(http(a, method, path, &ann, body).await.0, 403, "{method} {path}");
    }
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let p = l.local_addr().unwrap();
    let r = web::public::router(app.clone(), "/nonexistent".as_ref(), None);
    tokio::spawn(async move { axum::serve(l, r.into_make_service_with_connect_info::<SocketAddr>()).await });
    assert_eq!(http(p, "GET", &file, &admin, Value::Null).await.0, 404, "not at the public entrance, not even with a session");
    // Saved pages must not run anything with the rights of the reader.
    let pdf = sdrdeck_hub::infos::upload(&app, "Gerät 1/2.pdf", axum::body::Body::from("%PDF-1.4\n%%EOF")).await.unwrap();
    let pdf = format!("/infos/{}/file", pdf.id);
    let mut raw = vec![];
    for file in [&file, &pdf] {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut c = tokio::net::TcpStream::connect(a).await.unwrap();
        c.write_all(format!("GET /api{file} HTTP/1.1\r\nHost: x\r\nCookie: {ann}\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
        let mut s = String::new();
        c.read_to_string(&mut s).await.unwrap();
        raw.push(s.to_lowercase());
    }
    let (raw, pdf) = (&raw[0], &raw[1]);
    // The viewer of the browser needs a page without a sandbox.
    assert!(pdf.contains("content-security-policy: frame-ancestors 'self'\r\n") && pdf.contains("content-type: application/pdf") && pdf.contains("filename*=utf-8''ger%c3%a4t%201-2.pdf"), "{pdf}");
    assert!(raw.contains("content-security-policy: sandbox allow-popups") && !raw.contains("allow-scripts") && raw.matches("content-security-policy").count() == 1, "{raw}");
    assert!(raw.contains("content-type: text/html"));
    assert_eq!(http(a, "PUT", &format!("/infos/{}", i.id), &admin, json!({"title": "Better", "note": "Page 3"})).await.0, 200);
    assert!(http(a, "GET", "/infos", &ann, Value::Null).await.2.contains("Better"));
    assert_eq!(http(a, "POST", "/infos", &admin, json!({"url": "file:///etc/passwd"})).await.0, 400);
    assert_eq!(http(a, "DELETE", &format!("/infos/{}", i.id), &admin, Value::Null).await.0, 200);
    // The offline map shows where the station is.
    for (who, cookie, code) in [("account", ann.as_str(), 404), ("guest", "", 403)] {
        assert_eq!(http(a, "GET", "/basemap/map.pmtiles", cookie, Value::Null).await.0, code, "{who}");
    }
    assert_eq!(http(a, "POST", "/basemap", &ann, json!({"km": 50})).await.0, 403);
    assert_eq!(http(a, "POST", "/basemap", &admin, json!({"km": 51})).await.0, 400);
    assert_eq!(http(p, "GET", "/basemap", &admin, Value::Null).await.0, 404);
    assert_eq!(http(a, "GET", &file, &ann, Value::Null).await.0, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn everybody_has_their_own_progress_in_the_course() {
    let _alone = ALONE.lock().await;
    let (a, code, _app) = start().await;
    let (_, admin, _) = http(a, "POST", "/setup", "", json!({"code": code, "name": "op", "password": "correct horse"})).await;
    assert_eq!(http(a, "POST", "/users", &admin, json!({"name": "ann", "password": "battery staple", "role": "listener"})).await.0, 200);
    let (_, ann, _) = http(a, "POST", "/login", "", json!({"name": "ann", "password": "battery staple"})).await;
    let get = |c: String| async move { serde_json::from_str::<Value>(&http(a, "GET", "/learned", &c, Value::Null).await.2).unwrap() };
    assert_eq!(http(a, "POST", "/learned", &ann, json!({"NE203": [[1, 5000, 0], 2000], "s:ssb.1": [[1], 1000]})).await.0, 200);
    // A device that was offline sends an older state for one entry and a new one.
    assert_eq!(http(a, "POST", "/learned", &ann, json!({"NE203": [[0], 1000], "NE204": [[2], 1500]})).await.0, 200);
    let v = get(ann.clone()).await;
    assert_eq!((v["NE203"][0][0].as_f64(), v["NE203"][1].as_i64(), v["NE204"][0][0].as_f64()), (Some(1.0), Some(2000), Some(2.0)), "{v}");
    assert_eq!(get(admin.clone()).await, json!({}));
    assert_eq!(http(a, "POST", "/learned", &ann, json!({"<b>": [[1], 1]})).await.0, 400);
    assert_eq!(http(a, "GET", "/learned", "", Value::Null).await.0, 401);
}
