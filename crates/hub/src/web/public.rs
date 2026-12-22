//! The public entrance: a second address for everybody, with the simple view only. It has its own short list of
//! routes, so signing in, settings, the log, recordings and decoders cannot be reached through it at all.
use super::*;
use crate::{listener::Share, reference::OnAir, stations::Station};

/// Only what is meant for the public may be passed on: broadcasts, time signals, weather and amateur radio. Hz, both ends included.
const BROADCAST: [(f64, f64); 14] = [
    (148.5e3, 283.5e3), (526.5e3, 1606.5e3), (3.9e6, 4.0e6), (4.75e6, 5.06e6), (5.9e6, 6.2e6), (7.2e6, 7.45e6), (9.4e6, 9.9e6),
    (11.6e6, 12.1e6), (13.57e6, 13.87e6), (15.1e6, 15.8e6), (17.48e6, 17.9e6), (18.9e6, 19.02e6), (21.45e6, 21.85e6), (25.67e6, 26.1e6),
];
const AMATEUR: [(f64, f64); 15] = [
    (135.7e3, 137.8e3), (472e3, 479e3), (1.81e6, 2.0e6), (3.5e6, 3.8e6), (5.3515e6, 5.3665e6), (7.0e6, 7.2e6), (10.1e6, 10.15e6),
    (14.0e6, 14.35e6), (18.068e6, 18.168e6), (21.0e6, 21.45e6), (24.89e6, 24.99e6), (28.0e6, 29.7e6), (50.0e6, 52.0e6), (144.0e6, 146.0e6), (430.0e6, 440.0e6),
];
/// DCF77 and the German weather service on long wave.
const TIME_WEATHER: [(f64, f64); 2] = [(77.4e3, 77.6e3), (146.8e3, 147.8e3)];
const FM: (f64, f64) = (87.5e6, 108e6);
const DAB: (f64, f64) = (174.9e6, 239.3e6);

fn within(list: &[(f64, f64)], f: f64) -> bool {
    list.iter().any(|b| (b.0..=b.1).contains(&f))
}
/// Whether visitors may hear this. A wide mode would let them hear the neighbours of a narrow band, so it belongs to FM only.
pub fn allowed(freq: f64, mode: &str) -> bool {
    match mode {
        "wfm" => within(&[FM], freq),
        "dab" => within(&[DAB], freq),
        "drm" => within(&BROADCAST, freq),
        "am" | "sam" | "nfm" | "usb" | "lsb" | "cw" => within(&BROADCAST, freq) || within(&AMATEUR, freq) || within(&TIME_WEATHER, freq),
        _ => false,
    }
}
/// The same without regard to the mode, for lists.
pub fn open(freq: f64) -> bool {
    within(&[FM, DAB], freq) || within(&BROADCAST, freq) || within(&AMATEUR, freq) || within(&TIME_WEATHER, freq)
}

/// Connections at the same time, listening or not.
const MAX_OPEN: usize = 60;

#[derive(Clone)]
struct Public {
    app: Shared,
    name: Option<String>,
}
fn visitor() -> User {
    User { id: 0, name: "guest".into(), role: Role::Public }
}

pub fn router(app: Shared, web: &std::path::Path, name: Option<String>) -> Router {
    let api = Router::new()
        .route("/state", get(state))
        .route("/radio", get(|State(p): State<Public>| async move { Ok::<_, ApiError>(Json(events::radio(&p.app.db)?)) }))
        .route("/dab", get(dab))
        .route("/schedule", get(schedule))
        .route("/stations", get(stations))
        .route("/stations/at", get(stations_at))
        .route("/ws", get(ws))
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "not found".into()) })
        .with_state(Public { app, name });
    serve(api, web)
}

async fn state(State(p): State<Public>) -> Json<Value> {
    // The setting of the admin goes first, then the name given at the start of the program.
    let s = Settings::load(&p.app.db);
    let name = Some(s.public_name.trim().to_string()).filter(|n| !n.is_empty()).or(p.name).unwrap_or(s.name);
    Json(json!({"version": env!("CARGO_PKG_VERSION"), "name": name, "setup": false, "guests": true, "user": visitor(), "position": null, "time": now_ms()}))
}
async fn dab(State(p): State<Public>) -> Json<Value> {
    Json(dab_list(&p.app))
}
async fn schedule(State(p): State<Public>, Query(q): Query<Span>) -> Result<Json<Vec<OnAir>>> {
    let mut v = on_air(&p.app, Span { short: None, ..q }).await?;
    v.retain(|x| open(x.program.khz * 1e3));
    Ok(Json(v))
}
async fn stations(State(p): State<Public>, Query(q): Query<Span>) -> Result<Json<Vec<Station>>> {
    let mut v = blocking(move || crate::stations::near(&p.app.db, q.low, q.high, true)).await?;
    v.retain(|s| open(s.freq));
    Ok(Json(v))
}
async fn stations_at(State(p): State<Public>, Query(q): Query<Frequencies>) -> Result<Json<Vec<Vec<Station>>>> {
    Ok(Json(places_of(p.app, q, true).await?))
}
async fn ws(State(p): State<Public>, h: HeaderMap, up: WebSocketUpgrade) -> Result<Response> {
    if !same_origin(&h) {
        return Err(ApiError(StatusCode::FORBIDDEN, "wrong origin; a reverse proxy must pass the Host header".into()));
    }
    let seat = Share::enter(MAX_OPEN).ok_or(ApiError(StatusCode::SERVICE_UNAVAILABLE, "too many visitors".into()))?;
    Ok(up.max_message_size(4096).on_upgrade(move |s| async move {
        let _seat = seat;
        listener::run(p.app, visitor(), None, s).await
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visitors_hear_broadcasts_and_amateurs_only() {
        for (f, m) in [(98e6, "wfm"), (178.352e6, "dab"), (6.07e6, "am"), (7.13e6, "lsb"), (145.5e6, "nfm"), (433.5e6, "nfm"), (3.955e6, "drm"), (77.5e3, "cw"), (147.3e3, "usb")] {
            assert!(allowed(f, m) && open(f), "{f} {m}");
        }
        // Aircraft, marine, licence-free radio, the neighbours of a band, and modes that need more than listening.
        for (f, m) in [(121.5e6, "am"), (156.8e6, "nfm"), (446.00625e6, "nfm"), (149.025e6, "nfm"), (27.065e6, "nfm"), (4.625e6, "usb"), (146.0e6, "wfm"), (145.5e6, "wfm"), (98e6, "nfm"), (7.13e6, "rade"), (f64::NAN, "am")] {
            assert!(!allowed(f, m), "{f} {m}");
        }
    }
}
