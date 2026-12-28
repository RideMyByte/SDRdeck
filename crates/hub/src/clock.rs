//! Where the time comes from. The Raspberry Pi has no battery clock, so without internet it needs GPS or
//! the time signal DCF77; chrony combines them (see docs/hardware.md). When no source is left, the
//! receiver goes to 77.5 kHz for a few minutes while nobody uses it, so that DCF77 can set the clock.
use crate::{now_ms, station::{self, Settings}, Shared};
use serde::Serialize;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Clock {
    /// internet, gps, dcf77, other or none.
    pub source: String,
    pub synced: bool,
    /// Estimated error in seconds, as chrony sees it.
    pub error: f64,
    /// When the receiver last went to DCF77 by itself, in ms.
    pub visit: Option<i64>,
    /// When every kind of source was last heard, in ms.
    #[serde(flatten)]
    pub heard: Heard,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Heard {
    pub internet: Option<i64>,
    pub gps: Option<i64>,
    pub dcf77: Option<i64>,
}

static NOW: Mutex<Option<Clock>> = Mutex::new(None);
static WANTED: tokio::sync::Notify = tokio::sync::Notify::const_new();
pub const DCF77: f64 = 77_500.0;
/// Two whole minutes in a row are needed; the decoder starts a little after the receiver arrives.
const STAY_MS: i64 = 4 * 60_000;
const AGAIN_MS: i64 = 30 * 60_000;
const UNSURE_MS: i64 = 5 * 60_000;

/// What chrony reports, or nothing when chrony is not installed.
pub fn current() -> Option<Clock> {
    NOW.lock().unwrap().clone()
}
/// Go to DCF77 now, also when somebody is listening.
pub fn set_now() {
    WANTED.notify_one();
}

/// Reads `chronyc -c tracking`: the name of the source and the leap status.
pub fn parse(tracking: &str) -> Option<(String, bool, f64)> {
    let f: Vec<&str> = tracking.trim().split(',').collect();
    if f.len() < 14 {
        return None;
    }
    let synced = f[13] != "Not synchronised";
    let source = match f[1] {
        _ if !synced => "none",
        "GPS" => "gps",
        "DCF" => "dcf77",
        n if n.parse::<std::net::IpAddr>().is_ok() || n.contains('.') => "internet",
        _ => "other",
    };
    // Fields: reference, name, stratum, reference time, system time offset, last offset, RMS offset, frequency,
    // residual frequency, skew, root delay, root dispersion, update interval, leap status.
    // Offset plus root dispersion and half the root delay is chrony's own bound of the error.
    let num = |i: usize| f[i].parse::<f64>().unwrap_or(0.0).abs();
    Some((source.into(), synced, num(4) + num(11) + num(10) / 2.0))
}

/// Reads `chronyc -c sources`: mode, state, name, stratum, poll, reach, seconds since the last sample, ...
pub fn heard(sources: &str, now: i64) -> Heard {
    let mut h = Heard::default();
    for f in sources.lines().map(|l| l.split(',').collect::<Vec<_>>()).filter(|f| f.len() > 6) {
        // Never heard is the largest number there is.
        let Some(at) = f[6].parse::<i64>().ok().filter(|s| *s < u32::MAX as i64).map(|s| now - s * 1000) else { continue };
        let place = match (f[0], f[2]) {
            ("#", "GPS") => &mut h.gps,
            ("#", "DCF") => &mut h.dcf77,
            ("#", _) => continue,
            _ => &mut h.internet,
        };
        *place = (*place).max(Some(at));
    }
    h
}
async fn sources(app: &Shared) -> Heard {
    let out = tokio::process::Command::new("chronyc").args(["-n", "-c", "sources"]).output().await;
    let mut h = out.map(|o| heard(&String::from_utf8_lossy(&o.stdout), now_ms())).unwrap_or_default();
    // chrony forgets at a restart, and does not know the time signal if it was not set up for it.
    let stored = app.db.conn().query_row("SELECT max(time) FROM events WHERE category='time' AND decoder='dcf77'", [], |r| r.get(0)).unwrap_or(None);
    h.dcf77 = h.dcf77.max(stored);
    h
}

async fn ask() -> Option<(String, bool, f64)> {
    let out = tokio::process::Command::new("chronyc").args(["-n", "-c", "tracking"]).output().await.ok()?;
    parse(&String::from_utf8_lossy(&out.stdout))
}

pub fn start(app: Shared) {
    tokio::spawn(async move {
        let (mut unsure_since, mut visit): (Option<i64>, Option<i64>) = (None, None);
        loop {
            let asked = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(30)) => false,
                _ = WANTED.notified() => true,
            };
            let Some((source, synced, error)) = ask().await else {
                *NOW.lock().unwrap() = None;
                continue;
            };
            let heard = sources(&app).await;
            let now = now_ms();
            unsure_since = if synced { None } else { unsure_since.or(Some(now)) };
            *NOW.lock().unwrap() = Some(Clock { source, synced, error, visit, heard });
            let long = unsure_since.is_some_and(|t| now - t > UNSURE_MS) && visit.is_none_or(|v| now - v > AGAIN_MS);
            let free = app.planner.busy.borrow().is_none() && app.listeners.load(std::sync::atomic::Ordering::Relaxed) == 0 && !app.decoders.anybody();
            if !(asked && !app.planner.occupied() || long && free) {
                continue;
            }
            visit = Some(now);
            go(&app).await;
        }
    });
}

/// Stay on 77.5 kHz for a few minutes, then go back unless somebody has tuned elsewhere meanwhile.
async fn go(app: &Shared) {
    let st = app.edge.status().borrow().clone();
    if !st.connected || !st.device.running {
        return;
    }
    let before = st.device.tuning.clone();
    let t = station::plan(&Settings::load(&app.db), &st.device, DCF77);
    let ours = t.center;
    tracing::info!("clock: no time source, listening to DCF77");
    app.edge.tune(t);
    let until = now_ms() + STAY_MS;
    while now_ms() < until {
        tokio::time::sleep(Duration::from_secs(10)).await;
        if app.edge.status().borrow().device.tuning.center != ours || app.planner.busy.borrow().is_some() {
            return;
        }
        if ask().await.is_some_and(|c| c.1 && c.0 == "dcf77") && now_ms() > until - STAY_MS / 2 {
            break;
        }
    }
    if app.edge.status().borrow().device.tuning.center == ours {
        app.edge.tune(sdrdeck_proto::Tuning { options: None, ..before });
    }
}

#[cfg(test)]
mod tests {
    use super::{heard, parse, Heard};

    #[test]
    fn when_every_source_was_heard() {
        let s = "#,?,GPS,0,4,0,4294967295,0.0,0.0,0.0\n#,-,DCF,0,6,0,8243,0.17,0.17,0.2\n^,+,185.74.224.117,2,10,377,385,0.0,0.0,0.0\n^,*,46.224.67.68,2,7,377,100,0.0,0.0,0.0\n";
        assert_eq!(heard(s, 10_000_000), Heard { internet: Some(9_900_000), gps: None, dcf77: Some(1_757_000) });
        assert_eq!(heard("506 Cannot talk to daemon", 1), Heard::default());
    }

    #[test]
    fn chrony_tells_where_the_time_comes_from() {
        let net = "83BC03DC,131.188.3.220,2,1797932758.274546711,-0.000045939,0.000113355,0.000113355,5.820,-6.657,0.120,0.010474848,0.000790751,64.2,Normal";
        let (s, ok, e) = parse(net).unwrap();
        assert_eq!((s.as_str(), ok), ("internet", true));
        assert!(e > 0.004 && e < 0.01, "{e}");
        assert_eq!(parse(&net.replace("131.188.3.220", "DCF")).unwrap().0, "dcf77");
        assert_eq!(parse(&net.replace("131.188.3.220", "GPS")).unwrap().0, "gps");
        let lost = "00000000,,0,0.000000000,0.000000000,0.000000000,0.000000000,0.000,0.000,0.000,1.000000000,1.000000000,0.0,Not synchronised";
        assert_eq!(parse(lost).unwrap().0, "none");
        assert!(parse("").is_none());
    }
}
