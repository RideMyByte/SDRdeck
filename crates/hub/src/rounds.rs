//! Rounds at night: while nobody listens, the receiver visits the frequencies of decoders that have not
//! received anything yet. Afterwards the reception check tells which of them really work here.
use crate::{check::{self, State}, db::Db, decoder::manifest::minute, now_ms, station::{self, Settings}, App, Shared};
use sdrdeck_proto::Tuning;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

const STAY_MS: i64 = 20 * 60_000;
/// So long nobody must have used the receiver.
const CALM_MS: i64 = 10 * 60_000;
const KEEP: usize = 60;

/// One visit.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Stop {
    pub from: i64,
    pub to: i64,
    pub center: f64,
    pub decoders: Vec<Found>,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Found {
    pub id: String,
    pub freq: f64,
    pub count: u64,
}
pub fn list(db: &Db) -> Vec<Stop> {
    db.get("rounds").unwrap_or_default()
}

/// A decoder on one of its frequencies and how much it needs a visit.
struct Goal {
    id: String,
    freq: f64,
    low: f64,
    high: f64,
    rate: u32,
    need: f64,
    /// When something is sent, in minutes of the day (UTC).
    hours: Vec<(u32, u32)>,
}
fn need(s: State) -> f64 {
    match s {
        State::Unused => 6.0,
        State::Never => 4.0,
        State::Silent | State::Garbled => 3.0,
        State::Works => 0.1,
        State::Error | State::Off | State::Missing => 0.0,
    }
}
/// The upper short wave bands are mostly closed at night.
fn open(freq: f64, hour: u32) -> f64 {
    if (12e6..30e6).contains(&freq) && !(8..20).contains(&hour) { 0.25 } else { 1.0 }
}
/// Services with fixed times are worth a visit when something is sent for most of the stay, and hardly otherwise.
fn on_air(hours: &[(u32, u32)], minute: u32) -> f64 {
    const DAY: u32 = 1440;
    let stay = (STAY_MS / 60_000) as u32;
    if hours.is_empty() {
        return 1.0;
    }
    let sent = (0..stay).filter(|m| hours.iter().any(|(a, b)| (minute + m + DAY - a) % DAY < (b + DAY - a) % DAY)).count() as u32;
    if sent * 2 >= stay { 3.0 } else { 0.1 }
}
fn is_night(hour: u32, from: u32, to: u32) -> bool {
    if from <= to { (from..to).contains(&hour) } else { hour >= from || hour < to }
}
/// Value, tuning and what is inside.
type Place = (f64, Tuning, Vec<(String, f64)>);
/// The tuning that helps most. `visits` counts how often each goal had its turn.
fn choose(goals: &[Goal], visits: &HashMap<(String, i64), u32>, hour: u32, minute: u32, plan: impl Fn(f64) -> (Tuning, f64)) -> Option<(Tuning, Vec<(String, f64)>)> {
    let mut best: Option<Place> = None;
    for g in goals {
        let (t, usable) = plan(g.freq);
        let (center, rate) = (t.center?, t.rate.unwrap_or(0));
        let inside: Vec<&Goal> = goals.iter().filter(|x| x.rate <= rate && [x.low, x.high].iter().all(|e| (x.freq + e - center).abs() <= usable / 2.0)).collect();
        let score: f64 = inside.iter().map(|x| x.need * open(x.freq, hour) * on_air(&x.hours, minute) / (1.0 + 3.0 * *visits.get(&(x.id.clone(), x.freq as i64)).unwrap_or(&0) as f64)).sum();
        if score > best.as_ref().map_or(0.0, |b| b.0) {
            best = Some((score, t, inside.iter().map(|x| (x.id.clone(), x.freq)).collect()));
        }
    }
    best.map(|b| (b.1, b.2))
}
fn goals(app: &App) -> anyhow::Result<Vec<Goal>> {
    let state: HashMap<String, State> = check::rows(app)?.into_iter().map(|r| (r.id, r.state)).collect();
    // What an additional receiver listens to all the time needs no visit.
    let covered = |id: &str, f: f64| app.decoders.covered(id, f).is_some();
    Ok(app.decoders.list().into_iter().filter_map(|i| Some((need(*state.get(&i.manifest.id)?), i.manifest))).filter(|(n, _)| *n > 0.0)
        .flat_map(|(need, m)| m.frequencies.iter().filter(|f| !covered(&m.id, **f)).map(|&freq| Goal { id: m.id.clone(), freq, low: m.input.low, high: m.input.high, rate: m.input.rate, need, hours: m.hours.iter().filter_map(|(a, b)| minute(a).zip(minute(b))).collect() }).collect::<Vec<_>>())
        .collect())
}
pub fn hour() -> u32 {
    // SAFETY: both pointers are valid for the call, and localtime_r keeps no reference to them.
    unsafe {
        let (t, mut tm) = (libc::time(std::ptr::null_mut()), std::mem::zeroed::<libc::tm>());
        libc::localtime_r(&t, &mut tm);
        tm.tm_hour as u32
    }
}

struct Round {
    until: i64,
    stop: Stop,
    /// Highest counters seen; a decoder starts again from zero after an error.
    last: HashMap<(String, i64), u64>,
}
fn watch(app: &App, r: &mut Round) {
    for a in app.decoders.active().into_iter().filter(|a| a.receiver.is_none()) {
        let k = (a.decoder.clone(), a.freq as i64);
        let Some(f) = r.stop.decoders.iter_mut().find(|f| f.id == a.decoder && f.freq == a.freq) else { continue };
        let old = r.last.insert(k, a.health.events).unwrap_or(0);
        f.count += if a.health.events >= old { a.health.events - old } else { a.health.events };
    }
}
fn store(app: &App, mut s: Stop, now: i64) {
    s.to = now;
    if s.to - s.from < 30_000 {
        return;
    }
    let mut v = list(&app.db);
    v.insert(0, s);
    v.truncate(KEEP);
    if let Err(e) = app.db.set("rounds", &v) {
        tracing::warn!("rounds: {e:#}");
    }
}
/// Go back to where the receiver was before the rounds, unless somebody has tuned it since.
fn home(app: &App, center: Option<f64>) {
    let Some((ours, before)) = app.db.get::<Option<(f64, Tuning)>>("rounds_home").flatten() else { return };
    if center == Some(ours) {
        app.edge.tune(Tuning { options: None, ..before });
    }
    let _ = app.db.set("rounds_home", &None::<(f64, Tuning)>);
}

pub fn start(app: Shared) {
    tokio::spawn(async move {
        // For tests: both times in seconds.
        let short = std::env::var("SDRDECK_ROUND_SECONDS").ok().and_then(|v| v.parse::<i64>().ok()).map(|s| s * 1000);
        let (stay, quiet) = (short.unwrap_or(STAY_MS), short.unwrap_or(CALM_MS));
        let mut round: Option<Round> = None;
        let (mut calm, mut center, mut ours, mut settled) = (now_ms(), None, None, 0);
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let (now, st, s) = (now_ms(), app.edge.status().borrow().clone(), Settings::load(&app.db));
            if !st.connected || !st.device.running {
                continue;
            }
            // The planner takes the receiver and gives it back the way it was.
            if app.planner.busy.borrow().is_some() {
                settled = now + 20_000;
                continue;
            }
            let here = st.device.tuning.center;
            if now < settled {
                continue;
            }
            let (heard, night) = (app.decoders.anybody() || app.balloons.busy(), s.rounds && is_night(hour(), s.rounds_from, s.rounds_to));
            if let Some(r) = &mut round {
                watch(&app, r);
                if here != ours || heard {
                    // Somebody wants the receiver and keeps it.
                    store(&app, round.take().unwrap().stop, now);
                    let _ = app.db.set("rounds_home", &None::<(f64, Tuning)>);
                    calm = now;
                } else if night && now < r.until {
                    continue;
                } else {
                    store(&app, round.take().unwrap().stop, now);
                    if !night {
                        home(&app, here);
                        (calm, settled) = (now, now + 10_000);
                    }
                }
            } else if !night {
                // After a restart in the middle of a round.
                home(&app, here);
            }
            if here != center && here != ours || heard {
                calm = now;
            }
            center = here;
            if !night || heard || now - calm < quiet {
                continue;
            }
            let mut visits = HashMap::new();
            for f in list(&app.db).into_iter().filter(|v| now - v.from < 3 * 86_400_000).flat_map(|v| v.decoders) {
                *visits.entry((f.id, f.freq as i64)).or_insert(0) += 1;
            }
            let goals = match goals(&app) {
                Ok(v) => v,
                Err(e) => {
                    tracing::warn!("rounds: {e:#}");
                    settled = now + 600_000;
                    continue;
                }
            };
            let d = &st.device;
            let found = choose(&goals, &visits, hour(), (now / 60_000 % 1440) as u32, |f| {
                let t = station::plan(&s, d, f);
                let rate = t.rate.or(d.tuning.rate).unwrap_or(0);
                let usable = if Some(rate) == d.tuning.rate && d.usable_bandwidth > 0.0 { d.usable_bandwidth } else { rate as f64 * 0.6 };
                (Tuning { rate: Some(rate), ..t }, usable)
            });
            let Some((t, inside)) = found else { continue };
            if app.db.get::<Option<(f64, Tuning)>>("rounds_home").flatten().is_none_or(|h| Some(h.0) != here) {
                let _ = app.db.set("rounds_home", &Some((t.center.unwrap_or(0.0), d.tuning.clone())));
            } else if let Some((_, before)) = app.db.get::<Option<(f64, Tuning)>>("rounds_home").flatten() {
                let _ = app.db.set("rounds_home", &Some((t.center.unwrap_or(0.0), before)));
            }
            tracing::info!("round: {:.3} MHz for {}", t.center.unwrap_or(0.0) / 1e6, inside.iter().map(|i| i.0.as_str()).collect::<Vec<_>>().join(", "));
            ours = t.center;
            round = Some(Round {
                until: now + stay, last: HashMap::new(),
                stop: Stop { from: now, to: now, center: t.center.unwrap_or(0.0), decoders: inside.into_iter().map(|(id, freq)| Found { id, freq, count: 0 }).collect() },
            });
            settled = now + 10_000;
            app.edge.tune(t);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn goal(id: &str, freq: f64, need: f64) -> Goal {
        Goal { id: id.into(), freq, low: 0.0, high: 3000.0, rate: 12_000, need, hours: vec![] }
    }
    fn plan(f: f64) -> (Tuning, f64) {
        (Tuning { center: Some(f - 300e3), rate: Some(2_000_000), ..Default::default() }, 1.5e6)
    }
    #[test]
    fn the_most_useful_place_first_and_everybody_gets_a_turn() {
        let v = [goal("a", 7.0e6, 4.0), goal("b", 7.2e6, 4.0), goal("c", 3.6e6, 6.0), goal("d", 144.36e6, 0.1)];
        let mut visits = HashMap::new();
        let mut order = vec![];
        for _ in 0..3 {
            let (_, inside) = choose(&v, &visits, 2, 0, plan).unwrap();
            order.push(inside.iter().map(|i| i.0.clone()).collect::<String>());
            inside.into_iter().for_each(|(i, f)| *visits.entry((i, f as i64)).or_insert(0) += 1);
        }
        assert_eq!(order, ["ab", "c", "ab"]);
        assert!(choose(&[], &visits, 2, 0, plan).is_none());
    }
    #[test]
    fn a_channel_wider_than_the_receiver_is_no_goal() {
        assert!(choose(&[Goal { rate: 2_400_000, ..goal("x", 1090e6, 6.0) }], &HashMap::new(), 2, 0, plan).is_none());
    }
    #[test]
    fn services_with_fixed_times_wait_for_them() {
        let sonde = [(22 * 60 + 50, 30), (10 * 60 + 50, 12 * 60 + 30)];
        assert_eq!([22 * 60 + 41, 23 * 60 + 30, 5, 11 * 60].map(|m| on_air(&sonde, m)), [3.0; 4]);
        assert_eq!([22 * 60 + 30, 25, 3 * 60, 12 * 60 + 25].map(|m| on_air(&sonde, m)), [0.1; 4]);
        assert_eq!(on_air(&[], 5), 1.0);
        let v = [Goal { hours: sonde.to_vec(), ..goal("sonde", 405.3e6, 4.0) }, goal("other", 7e6, 4.0)];
        let first = |minute| choose(&v, &HashMap::new(), 2, minute, plan).unwrap().1[0].0.clone();
        assert_eq!((first(23 * 60), first(3 * 60)), ("sonde".to_string(), "other".to_string()));
    }
    #[test]
    fn nights_go_past_midnight() {
        assert_eq!([22, 23, 0, 5, 6, 12].map(|h| is_night(h, 23, 6)), [false, true, true, true, false, false]);
        assert_eq!([0, 1, 4, 5].map(|h| is_night(h, 1, 5)), [false, true, true, false]);
        assert!(!is_night(3, 3, 3) && open(14.1e6, 2) < open(14.1e6, 12) && open(7.1e6, 2) == 1.0 && hour() < 24);
    }
}
