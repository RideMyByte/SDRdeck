//! HTTP API and static files.
pub mod public;

use crate::{auth::{Role, User}, calls, decoder::manifest::Class, events, listener, now_ms, station::Settings, App, Shared};
use axum::{
    body::Body,
    extract::{ConnectInfo, Path, Query, Request, State, WebSocketUpgrade},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use tower_http::{compression::CompressionLayer, services::{ServeDir, ServeFile}};

pub struct ApiError(StatusCode, String);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}
impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        Self(StatusCode::BAD_REQUEST, format!("{e:#}"))
    }
}
impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        tracing::error!("database: {e}");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "database error".into())
    }
}
type Result<T = Json<Value>> = std::result::Result<T, ApiError>;

const COOKIE: &str = "sdrdeck";
pub fn token(h: &HeaderMap) -> Option<&str> {
    h.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|c| c.trim().strip_prefix(COOKIE)?.strip_prefix('='))
}
fn user(app: &App, h: &HeaderMap, least: Role) -> Result<User> {
    let u = app.auth.check(token(h)).ok_or(ApiError(StatusCode::UNAUTHORIZED, "please sign in".into()))?;
    if u.role < least {
        return Err(ApiError(StatusCode::FORBIDDEN, "not allowed".into()));
    }
    Ok(u)
}
/// Decoders whose results only administrators see, because passing them on may be illegal.
pub fn hidden(app: &App, u: &User) -> Vec<String> {
    if u.role == Role::Admin {
        return vec![];
    }
    let own = (u.role <= Role::Guest).then(|| crate::mesh::PRIVATE.to_string());
    app.decoders.list().into_iter().filter(|d| d.manifest.class == Class::Other).map(|d| d.manifest.id).chain(own).collect()
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> Result<T> {
    Ok(tokio::task::spawn_blocking(f).await.map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??)
}

pub fn router(app: Shared, web: &std::path::Path) -> Router {
    let api = Router::new()
        .route("/state", get(state))
        .route("/health", get(health))
        .route("/setup", post(setup))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/password", post(password))
        .route("/settings", get(get_settings).put(put_settings))
        .route("/clock/dcf77", post(clock_dcf77))
        .route("/users", get(users).post(add_user))
        .route("/users/{id}", delete(remove_user))
        .route("/decoders", get(decoders))
        .route("/check", get(check))
        .route("/compare", get(comparison).post(compare))
        .route("/probe", get(probe_state).post(probe_start).delete(probe_stop))
        .route("/coverage", get(coverage))
        .route("/preset", get(preset))
        .route("/interference", get(interference).delete(forget_interference))
        .route("/decoders/run", post(run_decoder))
        .route("/decoders/stop", post(stop_decoder))
        .route("/events", get(query))
        .route("/events.csv", get(csv))
        .route("/events.jsonl", get(jsonl))
        .route("/today", get(today))
        .route("/situation", get(situation))
        .route("/points", get(points))
        .route("/backups", get(backups).post(make_backup))
        .route("/mesh", get(mesh_nodes))
        .route("/mesh/report", get(mesh_report))
        .route("/mesh/share", get(mesh_share).post(try_mesh_share))
        .route("/sondes", get(sondes))
        .route("/sondes/search", get(balloon_state).post(balloon_start).delete(balloon_stop))
        .route("/positions", get(positions))
        .route("/positions/hours", get(position_hours))
        .route("/sensors", get(sensors))
        .route("/outdoor", get(outdoor))
        .route("/outdoor/map", get(outdoor_map))
        .route("/bookmarks", get(bookmarks).post(add_bookmark))
        .route("/bookmarks/{id}", delete(remove_bookmark))
        .route("/learned", get(learned).post(learn))
        .route("/calls", get(list_calls).post(add_call))
        .route("/calls.csv", get(calls_csv))
        .route("/calls/{call}", get(call_activity).put(describe_call).delete(remove_call))
        .route("/lookup/{call}", get(lookup))
        .route("/places", get(places))
        .route("/radio", get(radio))
        .route("/stations", get(stations).post(add_station))
        .route("/stations/at", get(stations_at))
        .route("/clubs", get(clubs))
        .route("/stations/{id}", delete(remove_station))
        .route("/dab", get(dab))
        .route("/schedule", get(schedule))
        .route("/propagation", get(propagation))
        .route("/planner", get(planner).post(add_plan))
        .route("/planner/{id}", delete(remove_plan).put(change_plan))
        .route("/planner/order", post(order_plans))
        .route("/feed", get(feed))
        .route("/feed/signup", post(feed_signup))
        .route("/planner/skip", post(skip_job))
        .route("/recordings/{id}", delete(remove_recording).post(decode_again).put(keep_recording))
        .route("/receptions", get(receptions))
        .route("/receivers", get(receivers))
        .route("/machine", get(machine))
        .route("/basemap", get(basemap).post(get_basemap).delete(remove_basemap))
        .route("/basemap/map.pmtiles", get(basemap_file))
        .route("/infos", get(infos).post(save_page).put(upload_info))
        .route("/infos/{id}", put(describe_info).post(renew_info).delete(remove_info))
        .route("/infos/{id}/file", get(info_file))
        .route("/satmaps", get(satmaps))
        .route("/satmaps/europe/{layer}", get(satmap_europe))
        .route("/satmaps/{id}/{layer}", get(satmap))
        .route("/recordings/{id}/{*file}", get(recording))
        .route("/pictures/{file}", get(picture).delete(remove_picture))
        .route("/ws", get(ws))
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "not found".into()) })
        .with_state(app);
    serve(api, web)
}
/// The API together with the files of the web interface.
fn serve(api: Router, web: &std::path::Path) -> Router {
    Router::new()
        .nest("/api", api)
        .fallback_service(ServeDir::new(web).fallback(ServeFile::new(web.join("index.html"))))
        .layer(CompressionLayer::new())
        .layer(middleware::from_fn(headers))
}

async fn headers(r: Request, next: Next) -> Response {
    let path = r.uri().path().to_string();
    let mut res = next.run(r).await;
    // Large pictures; their address changes with their content.
    let res_ok = res.status().is_success();
    let h = res.headers_mut();
    // Map tiles need a referrer, so it is limited to the origin instead of removed.
    h.insert("referrer-policy", HeaderValue::from_static("strict-origin-when-cross-origin"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    // Saved pages bring stricter rules of their own.
    h.entry("content-security-policy").or_insert(
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; \
             connect-src 'self' ws: wss:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
        ),
    );
    // File names below /assets contain a hash, everything else must be revalidated after an update.
    let cache = if path.starts_with("/assets/") { "public, max-age=31536000, immutable" } else if (path.starts_with("/api/satmaps/") || path == "/api/basemap/map.pmtiles") && res_ok { "private, max-age=604800" } else if path.starts_with("/api/") { "no-store" } else { "no-cache" };
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    res
}

async fn state(State(a): State<Shared>, h: HeaderMap) -> Json<Value> {
    let u = a.auth.check(token(&h));
    let s = Settings::load(&a.db);
    let pos = u.as_ref().map(|_| json!({"lat": s.lat, "lon": s.lon}));
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"), "name": s.name, "setup": a.auth.setup_code().is_some(), "guests": s.guests,
        "user": u, "position": pos, "time": now_ms(),
    }))
}
async fn health(State(a): State<Shared>) -> Json<Value> {
    Json(json!({"ok": true, "edge": a.edge.status().borrow().connected}))
}

fn with_cookie(h: &HeaderMap, value: &str, age: i64) -> Result<Response> {
    let secure = if h.get("x-forwarded-proto").is_some_and(|v| v == "https") { "; Secure" } else { "" };
    let c = format!("{COOKIE}={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Strict{secure}");
    Ok(([(header::SET_COOKIE, c)], Json(json!({"ok": true}))).into_response())
}
#[derive(Deserialize)]
struct Login {
    #[serde(default)]
    code: String,
    name: String,
    password: String,
}
async fn setup(State(a): State<Shared>, ConnectInfo(ip): ConnectInfo<SocketAddr>, h: HeaderMap, Json(l): Json<Login>) -> Result<Response> {
    let t = blocking(move || a.auth.setup(ip.ip(), &l.code, &l.name, &l.password)).await?;
    with_cookie(&h, &t, 60 * 86400)
}
async fn login(State(a): State<Shared>, ConnectInfo(ip): ConnectInfo<SocketAddr>, h: HeaderMap, Json(l): Json<Login>) -> Result<Response> {
    let t = blocking(move || a.auth.login(ip.ip(), &l.name, &l.password)).await?;
    with_cookie(&h, &t, 60 * 86400)
}
async fn logout(State(a): State<Shared>, h: HeaderMap) -> Result<Response> {
    if let Some(t) = token(&h) {
        a.auth.logout(t);
    }
    with_cookie(&h, "", 0)
}

#[derive(Deserialize)]
struct NewPassword {
    old: String,
    new: String,
}
async fn password(State(a): State<Shared>, ConnectInfo(ip): ConnectInfo<SocketAddr>, h: HeaderMap, Json(p): Json<NewPassword>) -> Result {
    let u = user(&a, &h, Role::Listener)?;
    let t = token(&h).unwrap_or_default().to_string();
    blocking(move || a.auth.change_password(ip.ip(), &u, &t, &p.old, &p.new)).await?;
    Ok(Json(json!({"ok": true})))
}

async fn get_settings(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Settings>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(Settings::load(&a.db)))
}
async fn put_settings(State(a): State<Shared>, h: HeaderMap, Json(s): Json<Settings>) -> Result {
    user(&a, &h, Role::Admin)?;
    s.save(&a.db)?;
    a.receivers.apply(&s);
    a.decoders.refresh();
    a.reference.notify_one();
    Ok(Json(json!({"ok": true})))
}
/// Go to DCF77 now and set the clock by it.
async fn clock_dcf77(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    if a.planner.occupied() {
        return Err(ApiError(StatusCode::CONFLICT, "a recording is running".into()));
    }
    crate::clock::set_now();
    Ok(Json(json!({"ok": true})))
}
async fn users(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<crate::auth::Account>>> {
    user(&a, &h, Role::Admin)?;
    let mut v = a.auth.accounts()?;
    let on = listener::online();
    v.iter_mut().for_each(|x| x.online = on.get(&x.user.name).copied().unwrap_or(0));
    Ok(Json(v))
}
#[derive(Deserialize)]
struct NewUser {
    name: String,
    password: String,
    role: Role,
}
async fn add_user(State(a): State<Shared>, h: HeaderMap, Json(u): Json<NewUser>) -> Result {
    user(&a, &h, Role::Admin)?;
    let id = blocking(move || a.auth.add(&u.name, &u.password, u.role)).await?;
    Ok(Json(json!({"id": id})))
}
async fn remove_user(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.auth.remove(id)?;
    Ok(Json(json!({"ok": true})))
}
async fn probe_state(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::probe::Progress>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(a.probe.get(&a)))
}
#[derive(Deserialize)]
struct ProbeWish {
    /// Only what is not verified yet.
    #[serde(default)]
    open: bool,
}
async fn probe_start(State(a): State<Shared>, h: HeaderMap, Json(w): Json<ProbeWish>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::probe::start(&a, w.open).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}
async fn probe_stop(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    a.probe.stop();
    Ok(Json(json!({"ok": true})))
}
async fn coverage(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<crate::probe::Segment>>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::probe::coverage(&a)))
}
#[derive(Deserialize)]
struct Dial {
    freq: f64,
}
/// What is stored for a frequency: the settings, and the rules they come from, the one in force first.
async fn preset(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Dial>) -> Result {
    user(&a, &h, Role::Admin)?;
    if !q.freq.is_finite() || q.freq < 0.0 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "a frequency is required".into()));
    }
    let (s, d) = (Settings::load(&a.db), a.edge.status().borrow().device.clone());
    let t = sdrdeck_proto::Tuning { center: None, ..crate::station::plan(&s, &d, q.freq) };
    let rules: Vec<Value> = s.rules_at(q.freq).iter().rev().map(|r| json!({"name": r.name, "from": r.from, "to": r.to})).collect();
    Ok(Json(json!({"tuning": t, "rules": rules})))
}
async fn interference(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<crate::interference::Source>>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::interference::known(&a.db)))
}
async fn forget_interference(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::interference::forget(&a.db)?;
    Ok(Json(json!({"ok": true})))
}
async fn comparison(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::compare::Run>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(a.compare.get()))
}
async fn compare(State(a): State<Shared>, h: HeaderMap, Json(w): Json<crate::compare::Wish>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::compare::start(&a, w).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}
async fn check(State(a): State<Shared>, h: HeaderMap) -> Result {
    let hide = hidden(&a, &user(&a, &h, Role::Listener)?);
    let b = a.clone();
    let mut rows = blocking(move || crate::check::rows(&b)).await?;
    rows.retain(|r| !hide.contains(&r.id));
    let d = a.edge.status().borrow().device.clone();
    Ok(Json(json!({"decoders": rows, "hot": crate::check::hot(&a), "messages": d.messages, "error": d.error, "overruns": d.overruns, "peak": d.peak_dbfs, "running": d.running, "rounds": crate::rounds::list(&a.db).into_iter().map(|mut s| { s.decoders.retain(|f| !hide.contains(&f.id)); s }).collect::<Vec<_>>()})))
}
async fn decoders(State(a): State<Shared>, h: HeaderMap) -> Result {
    let hide = hidden(&a, &user(&a, &h, Role::Guest)?);
    let (mut list, mut active) = (a.decoders.list(), a.decoders.active());
    list.retain(|d| !hide.contains(&d.manifest.id));
    // Those on additional receivers can neither be paused nor heard here; they are shown with their receiver.
    active.retain(|d| d.receiver.is_none() && !hide.contains(&d.decoder));
    Ok(Json(json!({"decoders": list, "active": active})))
}
#[derive(Deserialize)]
struct Place {
    id: String,
    freq: f64,
}
async fn run_decoder(State(a): State<Shared>, h: HeaderMap, Json(p): Json<Place>) -> Result {
    let u = user(&a, &h, Role::Listener)?;
    if hidden(&a, &u).contains(&p.id) {
        return Err(ApiError(StatusCode::FORBIDDEN, "not allowed".into()));
    }
    a.decoders.run(&p.id, p.freq).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}
async fn stop_decoder(State(a): State<Shared>, h: HeaderMap, Json(p): Json<Place>) -> Result {
    // Automatic decoders fill the log for everybody, so only administrators may pause them.
    user(&a, &h, if a.decoders.is_manual(&p.id, p.freq) { Role::Listener } else { Role::Admin })?;
    a.decoders.stop(&p.id, p.freq);
    Ok(Json(json!({"ok": true})))
}

async fn load(a: Shared, u: User, q: events::Query) -> Result<Vec<events::Event>> {
    let (hide, guest) = (hidden(&a, &u), u.role == Role::Guest);
    blocking(move || {
        let mut v = a.events.query(&q)?;
        v.retain(|e| !hide.contains(&e.decoder));
        Ok(if guest { v.into_iter().map(events::Event::without_alert).collect() } else { v })
    })
    .await
}
async fn query(State(a): State<Shared>, h: HeaderMap, Query(q): Query<events::Query>) -> Result<Json<Vec<events::Event>>> {
    let u = user(&a, &h, Role::Guest)?;
    let live = q.before.is_none() && q.q.is_none() && q.source.is_none() && q.since.is_none() && q.until.is_none();
    let (cats, unverified, hide) = (q.category.clone().filter(|c| !c.is_empty()), q.unverified, hidden(&a, &u));
    let (guest, chat, net) = (u.role == Role::Guest, q.chat, q.net.clone());
    // Without a chosen category there is only a part of each, or every page would load thousands of aircraft.
    let most = if cats.is_some() { usize::MAX } else { q.limit.unwrap_or(200) as usize };
    let mut v = load(a.clone(), u, q).await?;
    if live {
        let mut shown = std::collections::HashMap::<String, usize>::new();
        // Categories that are not stored are still shown while the hub runs.
        v.extend(a.events.unsaved().into_iter().filter(|e| {
            cats.as_ref().is_none_or(|c| c.split(',').any(|c| c == e.category)) && (unverified || e.valid) && !hide.contains(&e.decoder) && (!chat || e.is_chat(net.as_deref()))
        }).filter(|e| {
            let n = shown.entry(e.category.clone()).or_default();
            *n += 1;
            *n <= most
        }));
        v.sort_by_key(|e| -e.time);
        if guest {
            v = v.into_iter().map(events::Event::without_alert).collect();
        }
    }
    Ok(Json(v))
}
#[derive(Deserialize)]
struct Since {
    minutes: Option<i64>,
}
async fn today(State(a): State<Shared>, h: HeaderMap, Query(s): Query<Since>) -> Result {
    let u = user(&a, &h, Role::Guest)?;
    let (hide, guest) = (hidden(&a, &u), u.role == Role::Guest);
    let since = now_ms() - s.minutes.unwrap_or(1440).clamp(1, 44_640) * 60_000;
    Ok(Json(blocking(move || {
        let mut v = a.events.summary(since, &hide)?;
        if guest {
            for k in ["alerts", "chat", "media"] {
                for e in v[k].as_array_mut().into_iter().flatten() {
                    if let Some(d) = e["data"].as_object_mut() {
                        d.remove("alert");
                    }
                }
            }
            v["alerts"] = json!([]);
        } else {
            v["calls"] = crate::calls::news(&a.db, since)?;
        }
        Ok(v)
    })
    .await?))
}
#[derive(Deserialize)]
struct Window {
    /// Calls, broadcasts and services of this many minutes; default a day.
    minutes: Option<i64>,
    /// Open bands from this many minutes; default an hour.
    reach: Option<i64>,
}
/// Who was on the air, what arrives and which bands are open: the page for when the internet is gone.
async fn situation(State(a): State<Shared>, h: HeaderMap, Query(w): Query<Window>) -> Result {
    let u = user(&a, &h, Role::Listener)?;
    let hide = hidden(&a, &u);
    let s = Settings::load(&a.db);
    let now = now_ms();
    let since = now - w.minutes.unwrap_or(1440).clamp(5, 44_640) * 60_000;
    let reach = now - w.reach.unwrap_or(60).clamp(5, 1440) * 60_000;
    Ok(Json(blocking(move || crate::situation::build(&a.db, s.lat.zip(s.lon), since, reach, &hide)).await?))
}
/// Emergency information points: downloaded ones and those entered by hand.
async fn points(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Guest)?;
    let s = Settings::load(&a.db);
    let got = crate::points::stored(&a.db);
    let own = s.points.into_iter().map(|p| crate::points::Point { source: "own".into(), ..p });
    let all: Vec<_> = own.chain(got.points).collect();
    Ok(Json(json!({"points": all, "time": got.time, "errors": got.errors})))
}
async fn backups(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    Ok(Json(json!({"backups": crate::backup::list(), "mqtt_error": *a.mqtt_error.lock().unwrap()})))
}
async fn make_backup(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    let name = blocking(move || crate::backup::make(&a.db)).await?;
    Ok(Json(json!({"name": name})))
}
/// Members of LoRa networks heard within the last days.
async fn mesh_nodes(State(a): State<Shared>, h: HeaderMap, Query(s): Query<Since>) -> Result<Json<Vec<Value>>> {
    user(&a, &h, Role::Listener)?;
    let since = now_ms() - s.minutes.unwrap_or(10_080).clamp(1, 1_051_200) * 60_000;
    Ok(Json(blocking(move || crate::mesh::nodes(&a.db, since)).await?))
}
#[derive(Deserialize)]
struct Network {
    net: String,
    minutes: Option<i64>,
}
/// How busy a LoRa network is, whom this station hears and which ways the packets take.
async fn mesh_report(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Network>) -> Result<Json<Value>> {
    user(&a, &h, Role::Listener)?;
    if !crate::meshlog::is_network(&q.net) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "unknown network".into()));
    }
    let minutes = q.minutes.unwrap_or(1440).clamp(60, crate::meshlog::DAYS * 1440);
    Ok(Json(blocking(move || {
        let s = Settings::load(&a.db);
        crate::meshlog::read(&a.db, &q.net, minutes, s.lat.zip(s.lon)).map(|v| (*v).clone())
    }).await?))
}
/// How passing packets on is going.
async fn mesh_share(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::meshshare::state()))
}
async fn try_mesh_share(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::meshshare::attempt(&a).await?))
}
/// Weather balloons of the last days, the latest first.
async fn sondes(State(a): State<Shared>, h: HeaderMap, Query(s): Query<Since>) -> Result<Json<Vec<Value>>> {
    user(&a, &h, Role::Guest)?;
    let since = now_ms() - s.minutes.unwrap_or(10_080).clamp(1, 1_051_200) * 60_000;
    Ok(Json(blocking(move || a.events.sondes(since)).await?))
}
/// The search for balloons over all antennas.
async fn balloon_state(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::balloons::Search>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(a.balloons.get()))
}
async fn balloon_start(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::balloons::start(&a).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}
async fn balloon_stop(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    a.balloons.stop();
    Ok(Json(json!({"ok": true})))
}
#[derive(Deserialize)]
struct Period {
    minutes: Option<i64>,
    /// End in milliseconds since 1970; missing means now.
    until: Option<i64>,
}
/// How many positions of each kind came in every hour of the last week.
async fn position_hours(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<(i64, String, i64)>>> {
    let u = user(&a, &h, Role::Guest)?;
    let hide = hidden(&a, &u);
    Ok(Json(blocking(move || a.events.position_hours(now_ms() - 7 * 86_400_000, &hide)).await?))
}
async fn positions(State(a): State<Shared>, h: HeaderMap, Query(s): Query<Period>) -> Result<Json<Vec<Value>>> {
    let u = user(&a, &h, Role::Guest)?;
    let hide = hidden(&a, &u);
    let until = s.until.unwrap_or(i64::MAX);
    let since = until.min(now_ms()).saturating_sub(s.minutes.unwrap_or(60).clamp(1, 10_080) * 60_000);
    let v = blocking(move || a.events.positions(since, until)).await?;
    Ok(Json(v.into_iter().filter(|e| !hide.iter().any(|d| e["decoder"] == **d)).collect()))
}

/// Sensors without a place, for the station itself on the map.
async fn sensors(State(a): State<Shared>, h: HeaderMap, Query(s): Query<Period>) -> Result<Json<Vec<Value>>> {
    let u = user(&a, &h, Role::Guest)?;
    let hide = hidden(&a, &u);
    let until = s.until.unwrap_or(i64::MAX);
    let since = until.min(now_ms()).saturating_sub(s.minutes.unwrap_or(60).clamp(1, 10_080) * 60_000);
    Ok(Json(blocking(move || a.events.placeless(since, until, &hide)).await?))
}

#[derive(Deserialize)]
struct Hours {
    hours: Option<i64>,
    until: Option<i64>,
}
/// The weather by sensors around the station.
async fn outdoor(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Hours>) -> Result {
    let u = user(&a, &h, Role::Guest)?;
    let hide = hidden(&a, &u);
    Ok(Json(blocking(move || crate::outdoor::report(&a.db, q.hours.unwrap_or(24).clamp(1, 60 * 24), now_ms(), &hide)).await?))
}
/// What weather stations with a known place measured last.
async fn outdoor_map(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Hours>) -> Result {
    let u = user(&a, &h, Role::Guest)?;
    let hide = hidden(&a, &u);
    Ok(Json(json!(blocking(move || crate::outdoor::placed(&a.db, q.until.unwrap_or(i64::MAX).min(now_ms()), &hide)).await?)))
}

/// Stream all matching events page by page so that large exports need little memory.
fn export(a: Shared, u: User, q: events::Query, head: String, name: &str, mime: &'static str, line: fn(&events::Event) -> String) -> Response {
    let (tx, rx) = tokio::sync::mpsc::channel::<std::result::Result<String, std::io::Error>>(4);
    let hide = hidden(&a, &u);
    tokio::task::spawn_blocking(move || {
        if tx.blocking_send(Ok(head)).is_err() {
            return;
        }
        let mut q = events::Query { limit: Some(1000), ..q };
        while let Ok(v) = a.events.query(&q) {
            let Some(last) = v.last() else { break };
            q.before = Some(last.id);
            let s: String = v.iter().filter(|e| !hide.contains(&e.decoder)).map(line).collect();
            if tx.blocking_send(Ok(s)).is_err() {
                break;
            }
        }
    });
    let body = Body::from_stream(futures_util::stream::unfold(rx, |mut rx| async { rx.recv().await.map(|v| (v, rx)) }));
    ([(header::CONTENT_TYPE, mime.to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\""))], body).into_response()
}
async fn csv(State(a): State<Shared>, h: HeaderMap, Query(q): Query<events::Query>) -> Result<Response> {
    let u = user(&a, &h, Role::Guest)?;
    let head = "\u{feff}time_ms;category;decoder;frequency_hz;source;name;latitude;longitude;altitude_m;snr_db;verified;text\r\n".to_string();
    Ok(export(a, u, q, head, "sdrdeck-events.csv", "text/csv; charset=utf-8", |e| {
        let n = |v: Option<f64>| v.map_or(String::new(), |v| v.to_string());
        events::csv_line(&[
            e.time.to_string(), e.category.clone(), e.decoder.clone(), n(e.freq), e.source.clone().unwrap_or_default(), e.name.clone().unwrap_or_default(),
            n(e.lat), n(e.lon), n(e.alt), n(e.snr), e.valid.to_string(), e.text.clone(),
        ])
    }))
}
async fn jsonl(State(a): State<Shared>, h: HeaderMap, Query(q): Query<events::Query>) -> Result<Response> {
    let u = user(&a, &h, Role::Guest)?;
    Ok(export(a, u, q, String::new(), "sdrdeck-events.jsonl", "application/x-ndjson", |e| serde_json::to_string(e).unwrap_or_default() + "\n"))
}

#[derive(Serialize, Deserialize)]
struct Bookmark {
    #[serde(default)]
    id: i64,
    name: String,
    freq: f64,
    mode: String,
    #[serde(default)]
    note: String,
}
/// Progress in the exam course, one entry per question, step or exercise: a short state only the web interface
/// understands, and when it was reached.
type Learned = std::collections::BTreeMap<String, (Vec<f64>, i64)>;
async fn learned(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Learned>> {
    let u = user(&a, &h, Role::Listener)?;
    let c = a.db.conn();
    let mut s = c.prepare("SELECT item,state,time FROM learned WHERE user=?")?;
    let v = s.query_map([u.id], |r| Ok((r.get::<_, String>(0)?, (serde_json::from_str(&r.get::<_, String>(1)?).unwrap_or_default(), r.get(2)?))))?.collect::<std::result::Result<_, _>>()?;
    Ok(Json(v))
}
/// Several devices may learn at the same time; for every entry the newer state wins.
async fn learn(State(a): State<Shared>, h: HeaderMap, Json(v): Json<Learned>) -> Result {
    let u = user(&a, &h, Role::Listener)?;
    let fits = |k: &str| !k.is_empty() && k.len() <= 40 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_:.".contains(&b));
    if v.len() > 4000 || v.iter().any(|(k, (s, _))| !fits(k) || s.len() > 6) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "not a learning state".into()));
    }
    let mut c = a.db.conn();
    let t = c.transaction()?;
    for (k, (s, time)) in &v {
        // A clock that runs ahead must not block later changes for good.
        t.execute("INSERT INTO learned(user,item,state,time) VALUES (?1,?2,?3,?4) ON CONFLICT(user,item) DO UPDATE SET state=excluded.state,time=excluded.time WHERE excluded.time>=time", params![u.id, k, json!(s).to_string(), (*time).min(now_ms())])?;
    }
    t.commit()?;
    Ok(Json(json!({"ok": true})))
}
async fn bookmarks(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<Bookmark>>> {
    user(&a, &h, Role::Guest)?;
    let c = a.db.conn();
    let mut s = c.prepare("SELECT id,name,freq,mode,note FROM bookmarks ORDER BY freq")?;
    let v = s.query_map([], |r| Ok(Bookmark { id: r.get(0)?, name: r.get(1)?, freq: r.get(2)?, mode: r.get(3)?, note: r.get(4)? }))?.collect::<std::result::Result<_, _>>()?;
    Ok(Json(v))
}
async fn add_bookmark(State(a): State<Shared>, h: HeaderMap, Json(b): Json<Bookmark>) -> Result {
    user(&a, &h, Role::Listener)?;
    if b.name.trim().is_empty() || !b.freq.is_finite() || b.freq < 0.0 || (!matches!(b.mode.as_str(), "dab" | "drm" | "rade") && sdrdeck_dsp::demod::Mode::parse(&b.mode).is_none()) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "name, frequency and mode are required".into()));
    }
    let c = a.db.conn();
    c.execute("INSERT INTO bookmarks(name,freq,mode,note) VALUES (?,?,?,?)", params![b.name.trim(), b.freq, b.mode, b.note])?;
    Ok(Json(json!({"id": c.last_insert_rowid()})))
}
async fn remove_bookmark(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Listener)?;
    a.db.conn().execute("DELETE FROM bookmarks WHERE id=?", [id])?;
    Ok(Json(json!({"ok": true})))
}

// The book may hold private notes, so guests do not see it.
async fn list_calls(State(a): State<Shared>, h: HeaderMap, Query(q): Query<calls::Query>) -> Result<Json<Vec<calls::Call>>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(blocking(move || calls::query(&a.db, &q)).await?))
}
#[derive(Deserialize)]
struct NewCall {
    call: String,
    freq: f64,
    mode: String,
}
async fn add_call(State(a): State<Shared>, h: HeaderMap, Json(n): Json<NewCall>) -> Result {
    user(&a, &h, Role::Listener)?;
    let call = calls::add(&a.db, &n.call, n.freq, &n.mode).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({"call": call})))
}
async fn call_activity(State(a): State<Shared>, h: HeaderMap, Path(call): Path<String>) -> Result<Json<Vec<calls::Activity>>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(calls::activity(&a.db, &call)?))
}
#[derive(Deserialize)]
struct About {
    name: String,
    note: String,
}
async fn describe_call(State(a): State<Shared>, h: HeaderMap, Path(call): Path<String>, Json(b): Json<About>) -> Result {
    user(&a, &h, Role::Listener)?;
    calls::describe(&a.db, &call, &b.name, &b.note).map_err(|e| ApiError(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}
async fn remove_call(State(a): State<Shared>, h: HeaderMap, Path(call): Path<String>) -> Result {
    user(&a, &h, Role::Admin)?;
    calls::remove(&a.db, &call)?;
    Ok(Json(json!({"ok": true})))
}
async fn calls_csv(State(a): State<Shared>, h: HeaderMap) -> Result<Response> {
    user(&a, &h, Role::Listener)?;
    let v = blocking(move || calls::query(&a.db, &calls::Query { limit: Some(100_000), ..Default::default() })).await?;
    let mut s = "\u{feff}call;country;first_ms;last_ms;count;frequency_hz;mode;locator;last_contact;name;note;operator;town;region;latitude;longitude;position_from\r\n".to_string();
    for c in v {
        s += &events::csv_line(&[
            c.call, c.country.unwrap_or_default(), c.first.to_string(), c.last.to_string(), c.count.to_string(), c.freq.map_or(String::new(), |f| f.to_string()), c.mode.unwrap_or_default(),
            c.locator.unwrap_or_default(), c.peer.unwrap_or_default(), c.name, c.note, c.person.as_ref().map(|p| p.name.clone()).unwrap_or_default(), c.person.as_ref().map(|p| p.city.clone()).unwrap_or_default(),
            c.person.map(|p| p.region).unwrap_or_default(), c.lat.map_or(String::new(), |v| format!("{v:.3}")), c.lon.map_or(String::new(), |v| format!("{v:.3}")), c.place.unwrap_or_default().into(),
        ]);
    }
    Ok(([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=\"sdrdeck-calls.csv\"")], s).into_response())
}

/// What is known about any call sign, heard or not.
async fn lookup(State(a): State<Shared>, h: HeaderMap, Path(call): Path<String>) -> Result {
    user(&a, &h, Role::Listener)?;
    let call = calls::base(&call).ok_or(ApiError(StatusCode::BAD_REQUEST, "this does not look like a call sign".into()))?;
    let p = crate::reference::by_call(&a.db.conn(), &call);
    Ok(Json(json!({"country": calls::country(&call), "call": call, "person": p})))
}
#[derive(Deserialize)]
struct Bounds {
    south: f64,
    north: f64,
    west: f64,
    east: f64,
}
/// The largest places in a part of the map, for use without internet.
async fn places(State(a): State<Shared>, h: HeaderMap, Query(b): Query<Bounds>) -> Result<Json<Vec<crate::reference::Town>>> {
    user(&a, &h, Role::Guest)?;
    let inside = |p: &&crate::reference::Town| (b.south..=b.north).contains(&(p.1 as f64)) && (b.west..=b.east).contains(&(p.2 as f64));
    Ok(Json(crate::reference::TOWNS.get().map(|v| v.iter().filter(inside).take(250).cloned().collect()).unwrap_or_default()))
}
/// Digital radio stations received here before.
async fn dab(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Value>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(dab_list(&a)))
}
fn dab_list(a: &App) -> Value {
    let available = a.decoders.manifest("dab").is_some_and(|m| a.decoders.is_enabled(&m));
    json!({"available": available, "ensembles": crate::dab::known(&a.db)})
}
async fn radio(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<events::Radio>>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(events::radio(&a.db)?))
}
#[derive(Deserialize)]
struct Span {
    low: f64,
    high: f64,
    since: Option<i64>,
    until: Option<i64>,
    /// Only broadcasts of less than an hour.
    short: Option<bool>,
}
async fn schedule(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Span>) -> Result<Json<Vec<crate::reference::OnAir>>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(on_air(&a, q).await?))
}
async fn on_air(a: &Shared, q: Span) -> Result<Vec<crate::reference::OnAir>> {
    let a = a.clone();
    let since = q.since.unwrap_or_else(now_ms);
    let until = q.until.unwrap_or(since + 60_000).clamp(since, since + 2 * 86_400_000);
    if q.short == Some(true) {
        return blocking(move || crate::reference::short(&a.db, since, until)).await;
    }
    blocking(move || crate::reference::on_air(&a.db, q.low, q.high, since, until)).await
}
/// Repeaters and beacons within reach.
async fn stations(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Span>) -> Result<Json<Vec<crate::stations::Station>>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(blocking(move || crate::stations::near(&a.db, q.low, q.high, false)).await?))
}
/// Local clubs of radio amateurs. The list lies in the data directory; without it there are none.
async fn clubs(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<crate::stations::Club>>> {
    user(&a, &h, Role::Guest)?;
    let file = a.planner.dir.join("clubs.tsv");
    Ok(Json(blocking(move || Ok(crate::stations::parse_clubs(&std::fs::read_to_string(file).unwrap_or_default()))).await?))
}
#[derive(Deserialize)]
struct Frequencies {
    /// In Hz, separated by commas.
    freq: String,
}
/// Who can be heard on each of the frequencies, with power, height and distance.
async fn stations_at(State(a): State<Shared>, h: HeaderMap, Query(q): Query<Frequencies>) -> Result<Json<Vec<Vec<crate::stations::Station>>>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(places_of(a, q, false).await?))
}
async fn places_of(a: Shared, q: Frequencies, coarse: bool) -> Result<Vec<Vec<crate::stations::Station>>> {
    let f: Vec<f64> = q.freq.split(',').filter_map(|f| f.parse().ok()).filter(|f: &f64| f.is_finite()).take(200).collect();
    blocking(move || f.into_iter().map(|f| crate::stations::at(&a.db, f, coarse)).collect()).await
}
async fn add_station(State(a): State<Shared>, h: HeaderMap, Json(s): Json<crate::stations::Station>) -> Result {
    user(&a, &h, Role::Admin)?;
    let id = crate::stations::add(&a.db, &s).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({"id": id})))
}
async fn remove_station(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::stations::remove(&a.db, id)?;
    Ok(Json(json!({"ok": true})))
}
async fn propagation(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Option<crate::reference::Propagation>>> {
    user(&a, &h, Role::Guest)?;
    Ok(Json(a.db.get("propagation")))
}

async fn planner(State(a): State<Shared>, h: HeaderMap) -> Result {
    let u = user(&a, &h, Role::Guest)?;
    // Recordings may contain more than guests are allowed to hear.
    let rec = if u.role > Role::Guest { a.planner.recordings(&a)? } else { vec![] };
    let busy = a.planner.busy.borrow().clone();
    Ok(Json(json!({"upcoming": a.planner.upcoming(&a)?, "plans": a.planner.plans(&a)?, "busy": busy, "order": a.planner.order(&a)?, "recordings": rec, "orbits": a.planner.epoch()})))
}
async fn add_plan(State(a): State<Shared>, h: HeaderMap, Json(p): Json<crate::planner::Plan>) -> Result {
    user(&a, &h, Role::Admin)?;
    Ok(Json(json!({"id": a.planner.add(&a, &p)?})))
}
async fn change_plan(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>, Json(p): Json<crate::planner::Plan>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.planner.change(&a, id, &p)?;
    Ok(Json(json!({"ok": true})))
}
async fn order_plans(State(a): State<Shared>, h: HeaderMap, Json(keys): Json<Vec<String>>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.planner.set_order(&a, &keys)?;
    Ok(Json(json!({"ok": true})))
}
async fn feed(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::feed::State>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::feed::state()))
}
async fn feed_signup(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    Ok(Json(json!({"radar": crate::feed::signup(&a).await?})))
}
async fn remove_plan(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.db.conn().execute("DELETE FROM plans WHERE id=?", [id])?;
    Ok(Json(json!({"ok": true})))
}
#[derive(Deserialize)]
struct Skip {
    key: String,
}
async fn skip_job(State(a): State<Shared>, h: HeaderMap, Json(s): Json<Skip>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.planner.skip(&s.key);
    Ok(Json(json!({"ok": true})))
}
async fn remove_recording(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.planner.delete(&a, id)?;
    Ok(Json(json!({"ok": true})))
}
#[derive(Deserialize)]
struct Keep {
    keep: bool,
}
async fn keep_recording(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>, Json(k): Json<Keep>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.planner.keep(&a, id, k.keep)?;
    Ok(Json(json!({"ok": true})))
}
async fn decode_again(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    a.planner.again(&a, id)?;
    Ok(Json(json!({"ok": true})))
}
async fn receptions(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<crate::reception::Reception>>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(crate::reception::list(&a)?))
}
/// How the additional receivers are doing, and what is plugged in.
async fn receivers(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    let running: Vec<Value> = a.receivers.list().iter().map(|s| {
        let st = s.link.status();
        let st = st.borrow();
        let d = &st.device;
        let error = s.error.lock().unwrap().clone().or_else(|| d.error.clone()).or_else(|| st.error.clone().filter(|_| !st.connected));
        json!({"id": s.config.id, "connected": st.connected, "running": d.running, "error": error, "device": d.info, "tuning": d.tuning, "usable": d.usable_bandwidth, "peak": d.peak_dbfs, "overruns": d.overruns})
    }).collect();
    let active: Vec<_> = a.decoders.active().into_iter().filter(|x| x.receiver.is_some()).collect();
    let devices = blocking(|| Ok(crate::receivers::devices(std::path::Path::new("/sys/bus/usb/devices")))).await?;
    Ok(Json(json!({"running": running, "active": active, "devices": devices, "program": a.receivers.has_program()})))
}
async fn machine(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::machine::Machine>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(blocking(move || Ok(crate::machine::look(&a))).await?))
}
/// The middle of the map is the place of the station, so guests do not get it.
async fn basemap(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::basemap::Status>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(crate::basemap::status(&a)))
}
#[derive(Deserialize)]
struct Radius {
    km: u32,
}
async fn get_basemap(State(a): State<Shared>, h: HeaderMap, Json(r): Json<Radius>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::basemap::get(&a, r.km).map_err(refused)?;
    Ok(Json(json!({"ok": true})))
}
async fn remove_basemap(State(a): State<Shared>, h: HeaderMap) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::basemap::remove(&a)?;
    Ok(Json(json!({"ok": true})))
}
/// Browsers ask for the parts they need.
async fn basemap_file(State(a): State<Shared>, h: HeaderMap, r: Request) -> Result<Response> {
    user(&a, &h, Role::Listener)?;
    Ok(tower::ServiceExt::oneshot(ServeFile::new(crate::basemap::file(&a)), r).await.into_response())
}

async fn infos(State(a): State<Shared>, h: HeaderMap) -> Result<Json<Vec<crate::infos::Info>>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(blocking(move || Ok(crate::infos::list(&a))).await?))
}
fn refused(e: anyhow::Error) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, format!("{e:#}"))
}
#[derive(Deserialize)]
struct Address {
    url: String,
}
async fn save_page(State(a): State<Shared>, h: HeaderMap, Json(p): Json<Address>) -> Result<Json<crate::infos::Info>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::infos::save_page(&a, &p.url).map_err(refused)?))
}
#[derive(Deserialize)]
struct FileName {
    name: String,
}
/// The file itself is the body.
async fn upload_info(State(a): State<Shared>, h: HeaderMap, Query(q): Query<FileName>, r: Request) -> Result<Json<crate::infos::Info>> {
    user(&a, &h, Role::Admin)?;
    Ok(Json(crate::infos::upload(&a, &q.name, r.into_body()).await.map_err(refused)?))
}
#[derive(Deserialize)]
struct Description {
    title: String,
    #[serde(default)]
    note: String,
}
async fn describe_info(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>, Json(d): Json<Description>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::infos::describe(&a, id, &d.title, &d.note).map_err(refused)?;
    Ok(Json(json!({"ok": true})))
}
async fn renew_info(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::infos::renew(&a, id).map_err(refused)?;
    Ok(Json(json!({"ok": true})))
}
async fn remove_info(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>) -> Result {
    user(&a, &h, Role::Admin)?;
    crate::infos::remove(&a, id).map_err(refused)?;
    Ok(Json(json!({"ok": true})))
}
async fn info_file(State(a): State<Shared>, h: HeaderMap, Path(id): Path<i64>, r: Request) -> Result<Response> {
    user(&a, &h, Role::Listener)?;
    let (i, p) = crate::infos::file(&a, id).ok_or(ApiError(StatusCode::NOT_FOUND, "not found".into()))?;
    let mut res = tower::ServiceExt::oneshot(ServeFile::new(p), r).await.into_response();
    let o = res.headers_mut();
    o.insert(header::CONTENT_TYPE, HeaderValue::from_str(&i.mime).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    if let Ok(v) = HeaderValue::from_str(&crate::infos::disposition(&i)) {
        o.insert(header::CONTENT_DISPOSITION, v);
    }
    o.insert("content-security-policy", HeaderValue::from_static(match i.kind {
        // A page from elsewhere runs nothing, loads nothing and does not count as part of this one.
        crate::infos::Kind::Page => "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
        // Anything stricter keeps the viewer of some browsers from showing a PDF.
        _ => "frame-ancestors 'self'",
    }));
    Ok(res)
}
async fn satmaps(State(a): State<Shared>, h: HeaderMap) -> Result<Json<crate::satmap::Maps>> {
    user(&a, &h, Role::Listener)?;
    Ok(Json(blocking(move || crate::satmap::list(&a)).await?))
}
async fn satmap_file(a: &Shared, id: Option<i64>, layer: &str, r: Request) -> Result<Response> {
    let p = crate::satmap::file(a, id, layer).ok_or(ApiError(StatusCode::NOT_FOUND, "not found".into()))?;
    Ok(tower::ServiceExt::oneshot(ServeFile::new(p), r).await.into_response())
}
async fn satmap(State(a): State<Shared>, h: HeaderMap, Path((id, layer)): Path<(i64, String)>, r: Request) -> Result<Response> {
    user(&a, &h, Role::Listener)?;
    satmap_file(&a, Some(id), &layer, r).await
}
async fn satmap_europe(State(a): State<Shared>, h: HeaderMap, Path(layer): Path<String>, r: Request) -> Result<Response> {
    user(&a, &h, Role::Listener)?;
    satmap_file(&a, None, &layer, r).await
}
async fn recording(State(a): State<Shared>, h: HeaderMap, Path((id, file)): Path<(i64, String)>, r: Request) -> Result<Response> {
    user(&a, &h, Role::Listener)?;
    let p = a.planner.file(id, &file).ok_or(ApiError(StatusCode::NOT_FOUND, "not found".into()))?;
    // Players need range requests to seek.
    Ok(tower::ServiceExt::oneshot(ServeFile::new(p), r).await.into_response())
}

async fn picture(State(a): State<Shared>, h: HeaderMap, Path(file): Path<String>, r: Request) -> Result<Response> {
    user(&a, &h, Role::Guest)?;
    let ok = file.ends_with(".jpg") && file.bytes().all(|c| c.is_ascii_alphanumeric() || b"-.".contains(&c));
    let p = crate::decoder::runner::PICTURES.get().filter(|_| ok).ok_or(ApiError(StatusCode::NOT_FOUND, "not found".into()))?;
    Ok(tower::ServiceExt::oneshot(ServeFile::new(p.join(file)), r).await.into_response())
}

async fn remove_picture(State(a): State<Shared>, h: HeaderMap, Path(file): Path<String>) -> Result {
    user(&a, &h, Role::Admin)?;
    if !a.events.forget_picture(&file)? {
        return Err(ApiError(StatusCode::NOT_FOUND, "not found".into()));
    }
    Ok(Json(json!({"ok": true})))
}

/// Browsers send cookies with WebSocket requests from any page, so the origin has to match.
fn same_origin(h: &HeaderMap) -> bool {
    let Some(o) = h.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else { return true };
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default();
    o.split_once("://").is_some_and(|(_, o)| o.eq_ignore_ascii_case(host))
}
async fn ws(State(a): State<Shared>, h: HeaderMap, up: WebSocketUpgrade) -> Result<Response> {
    let u = user(&a, &h, Role::Guest)?;
    if !same_origin(&h) {
        return Err(ApiError(StatusCode::FORBIDDEN, "wrong origin; a reverse proxy must pass the Host header".into()));
    }
    let t = token(&h).map(str::to_string);
    Ok(up.max_message_size(64 * 1024).on_upgrade(move |s| listener::run(a, u, t, s)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cookies_and_origin() {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, "a=b; sdrdeck=abc; sdrdeckx=1".parse().unwrap());
        assert_eq!(token(&h), Some("abc"));
        h.insert(header::HOST, "pi:8080".parse().unwrap());
        assert!(same_origin(&h));
        h.insert(header::ORIGIN, "http://pi:8080".parse().unwrap());
        assert!(same_origin(&h));
        h.insert(header::ORIGIN, "http://evil.example".parse().unwrap());
        assert!(!same_origin(&h));
    }
}
