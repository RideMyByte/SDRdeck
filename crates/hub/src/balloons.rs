//! Search for weather balloons. Which antenna hears them changes with the place of the balloon and with
//! interference, so every suitable one gets a turn, and the one on which most balloons can be read stays.
//! Strength says little: interference looks like many strong signals.
use crate::{compare::BUSY, now_ms, station::{self, Settings}, App, Shared};
use anyhow::{bail, ensure, Result};
use sdrdeck_proto::{DeviceState, Tuning};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{atomic::Ordering, Mutex};
use std::time::Duration;

const BAND: std::ops::RangeInclusive<f64> = 400.05e6..=406e6;
/// With this centre and 5 MS/s everything from 402 to 406 MHz is inside, whatever was set before.
const CENTER: f64 = 403.7e6;
const WIDE: u32 = 5_000_000;
/// Balloons send every second, but a decoder first has to find the signal and its kind.
const LOOK_S: i64 = 40;
/// What still comes from the antenna before.
const SETTLE_S: u64 = 4;
/// Nothing heard for so long: look again.
const SILENT_MS: i64 = 4 * 60_000;
/// Other balloons may be up that only another antenna hears.
const AGAIN_MS: i64 = 15 * 60_000;
/// A search by hand ends when nothing was heard for so long, and at the latest after a whole flight.
const LOST_MS: i64 = 12 * 60_000;
const LONGEST_MS: i64 = 3 * 3_600_000;
/// Closer than this it is the same balloon.
const SAME_HZ: f64 = 8_000.0;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Heard {
    pub freq: f64,
    pub count: u64,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Look {
    pub antenna: String,
    pub heard: Vec<Heard>,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Search {
    /// The antennas are being tried.
    pub running: bool,
    /// The receiver stays with the balloons.
    pub following: bool,
    /// Started by a person and not by a plan.
    pub manual: bool,
    /// The antenna that is listened to now, and since when.
    pub antenna: Option<String>,
    pub since: i64,
    pub steps: usize,
    pub seconds: i64,
    pub looks: Vec<Look>,
    /// Where most was heard.
    pub best: Option<String>,
    /// When the last search ended.
    pub time: i64,
    /// Why it ended early: "taken" or "stopped".
    pub error: Option<String>,
}
#[derive(Default)]
pub struct Balloons(Mutex<Search>);
impl Balloons {
    pub fn get(&self) -> Search {
        self.0.lock().unwrap().clone()
    }
    fn with<T>(&self, f: impl FnOnce(&mut Search) -> T) -> T {
        f(&mut self.0.lock().unwrap())
    }
    /// Somebody wants to end a search by hand.
    pub fn stop(&self) {
        self.with(|s| if s.manual { s.error = Some("stopped".into()) });
    }
    /// The receiver is needed here, although nobody listens.
    pub fn busy(&self) -> bool {
        self.with(|s| s.manual)
    }
}

/// Is this a visit to the balloons?
pub fn concerns(freq: f64) -> bool {
    BAND.contains(&freq)
}
/// The settings of the band, with a centre that does not depend on what was set before.
fn tuning(s: &Settings, d: &DeviceState) -> Tuning {
    let t = station::plan(s, d, CENTER);
    if t.rate.or(d.tuning.rate).unwrap_or(0) >= WIDE { Tuning { center: Some(CENTER), ..t } } else { t }
}
/// Antennas worth a try, the one chosen in the settings first. One without a range may be anything.
fn antennas(s: &Settings, d: &DeviceState, first: Option<String>) -> Vec<String> {
    let mut v: Vec<String> = first.into_iter().collect();
    for port in &d.info.antennas {
        let mut own = s.antennas.iter().filter(|a| a.port == *port && a.to > a.from).peekable();
        if !v.contains(port) && (own.peek().is_none() || own.any(|a| (a.from..=a.to).contains(&CENTER))) {
            v.push(port.clone());
        }
    }
    v
}
/// The look with most balloons, then with most messages; the first one when they are equal.
fn choose(looks: &[Look]) -> Option<usize> {
    let value = |l: &Look| (l.heard.len(), l.heard.iter().map(|h| h.count).sum::<u64>());
    (0..looks.len()).filter(|i| !looks[*i].heard.is_empty()).max_by(|a, b| value(&looks[*a]).cmp(&value(&looks[*b])).then(b.cmp(a)))
}
/// Two decoders may read the same balloon.
fn merge(counts: &HashMap<(String, i64), u64>) -> Vec<Heard> {
    let mut all: Vec<_> = counts.iter().filter(|c| *c.1 > 0).map(|(k, n)| Heard { freq: k.1 as f64, count: *n }).collect();
    all.sort_by(|a, b| b.count.cmp(&a.count).then(a.freq.total_cmp(&b.freq)));
    let mut v: Vec<Heard> = vec![];
    for h in all {
        if !v.iter().any(|x| (x.freq - h.freq).abs() < SAME_HZ) {
            v.push(h);
        }
    }
    v
}

/// The counters of all balloon decoders of the main receiver.
fn counters(app: &App) -> Vec<((String, i64), u64, Option<i64>)> {
    let of = |id: &str| app.decoders.manifest(id).is_some_and(|m| m.category == "sonde");
    app.decoders.active().into_iter().filter(|a| a.receiver.is_none() && of(&a.decoder)).map(|a| ((a.decoder, a.freq as i64), a.health.events, a.health.last_event)).collect()
}
fn last_heard(app: &App) -> i64 {
    counters(app).into_iter().filter_map(|c| c.2).max().unwrap_or(0)
}
/// Is the receiver still where the search has put it, and ours?
fn ours(app: &App, t: &Tuning, key: &Option<String>) -> Result<()> {
    let d = app.edge.status().borrow().device.tuning.clone();
    let there = d.center.zip(t.center).is_some_and(|(a, b)| (a - b).abs() < 1e3) && (t.antenna.is_none() || d.antenna == t.antenna);
    ensure!(there && app.planner.busy.borrow().as_ref().map(|j| j.key.clone()) == *key, "taken");
    ensure!(app.balloons.get().error.is_none(), "stopped");
    Ok(())
}
async fn set(app: &App, t: &Tuning, key: &Option<String>) -> Result<()> {
    app.edge.tune(t.clone());
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if ours(app, t, key).is_ok() {
            return Ok(());
        }
    }
    ours(app, t, key)
}
async fn look(app: &App, t: &Tuning, key: &Option<String>) -> Result<Look> {
    set(app, t, key).await?;
    tokio::time::sleep(Duration::from_secs(SETTLE_S)).await;
    // What could not be read on the other antenna gets a new chance.
    app.decoders.retry();
    let mut old: HashMap<_, u64> = counters(app).into_iter().map(|c| (c.0, c.1)).collect();
    let mut counts = HashMap::new();
    let end = now_ms() + LOOK_S * 1000;
    while now_ms() < end {
        tokio::time::sleep(Duration::from_secs(1)).await;
        ours(app, t, key)?;
        for (k, n, _) in counters(app) {
            // A decoder that was started again counts from zero.
            let before = old.insert(k.clone(), n).filter(|o| *o <= n).unwrap_or(0);
            *counts.entry(k).or_insert(0) += n - before;
        }
    }
    Ok(Look { antenna: t.antenna.clone().unwrap_or_default(), heard: merge(&counts) })
}
struct Busy;
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}
/// Try every antenna and stay with the best. Tells whether a balloon was heard, and what is set now.
async fn search(app: &App, key: &Option<String>) -> Result<(bool, Tuning)> {
    ensure!(!BUSY.swap(true, Ordering::SeqCst), "busy");
    let _busy = Busy;
    let (s, d) = (Settings::load(&app.db), app.edge.status().borrow().device.clone());
    let base = tuning(&s, &d);
    let all = antennas(&s, &d, base.antenna.clone().or(d.tuning.antenna.clone()));
    app.balloons.with(|b| { b.looks.clear(); (b.running, b.steps, b.seconds, b.best) = (true, all.len(), LOOK_S + SETTLE_S as i64, None) });
    let with = |a: &str| Tuning { antenna: Some(a.into()), ..base.clone() };
    let mut looks = vec![];
    for a in &all {
        app.balloons.with(|b| (b.antenna, b.since) = (Some(a.clone()), now_ms()));
        let l = look(app, &with(a), key).await?;
        app.balloons.with(|b| b.looks.push(l.clone()));
        looks.push(l);
    }
    let best = choose(&looks);
    let t = best.or((!all.is_empty()).then_some(0)).map_or(base.clone(), |i| with(&all[i]));
    set(app, &t, key).await?;
    app.decoders.retry();
    let text = looks.iter().map(|l| format!("{}: {}", l.antenna, if l.heard.is_empty() { "nothing".into() } else { l.heard.iter().map(|h| format!("{:.3} MHz ({})", h.freq / 1e6, h.count)).collect::<Vec<_>>().join(", ") })).collect::<Vec<_>>().join("; ");
    tracing::info!("balloons: {text}");
    app.balloons.with(|b| (b.running, b.best, b.antenna, b.time) = (false, best.map(|i| all[i].clone()), t.antenna.clone(), now_ms()));
    Ok((best.is_some(), t))
}
/// Search, stay with what was found and search again when it is lost. Ends only when the receiver is needed
/// for something else or, for a search by hand, when there is nothing any more.
async fn follow(app: &App, key: &Option<String>, manual: bool) -> Result<()> {
    let (begin, mut heard) = (now_ms(), 0);
    loop {
        let (found, t) = search(app, key).await?;
        if found {
            heard = now_ms();
        } else if manual && now_ms() - heard > LOST_MS {
            return Ok(());
        }
        app.balloons.with(|b| b.following = true);
        let done = now_ms();
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            ours(app, &t, key)?;
            let now = now_ms();
            if manual && now - begin > LONGEST_MS {
                return Ok(());
            }
            // The counters of a decoder end with it.
            heard = heard.max(last_heard(app));
            let silent = now - heard.max(done) > SILENT_MS;
            if silent || now - done > AGAIN_MS && !app.decoders.anybody() {
                break;
            }
        }
    }
}
fn end(app: &App, r: &Result<()>) {
    app.balloons.with(|b| {
        (b.running, b.following, b.manual, b.antenna) = (false, false, false, None);
        b.error = r.as_ref().err().map(|e| e.to_string());
        b.time = now_ms();
    });
}
/// During a planned visit; ends with it.
pub async fn accompany(app: &App, key: &str) {
    // A search by hand notices the visit and makes room.
    while app.balloons.get().manual {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    app.balloons.with(|b| *b = Search::default());
    // The visit may end at any moment and drops this then.
    struct Leave<'a>(&'a App);
    impl Drop for Leave<'_> {
        fn drop(&mut self) {
            self.0.balloons.with(|b| (b.running, b.following, b.antenna) = (false, false, None));
        }
    }
    let _leave = Leave(app);
    let r = follow(app, &Some(key.into()), false).await;
    end(app, &r);
    // Somebody has changed the settings and shall keep them; the planner notices when the band is left.
    std::future::pending().await
}
/// By hand.
pub fn start(app: &Shared) -> Result<()> {
    let d = app.edge.status().borrow().device.clone();
    ensure!(d.running, "the receiver does not run");
    let visit = app.planner.busy.borrow().clone();
    if visit.as_ref().is_some_and(|j| j.record != crate::planner::DECODE) {
        bail!("recording");
    }
    if app.balloons.get().running || BUSY.load(Ordering::SeqCst) {
        bail!("busy");
    }
    ensure!(visit.is_none(), "visit");
    ensure!(app.planner.upcoming(app)?.iter().find(|j| j.auto && !j.soft).is_none_or(|j| j.start - now_ms() > 180_000), "soon");
    app.balloons.with(|b| *b = Search { manual: true, running: true, since: now_ms(), ..Default::default() });
    let app = app.clone();
    tokio::spawn(async move {
        let r = follow(&app, &None, true).await;
        end(&app, &r);
        // Whoever has taken the receiver keeps it.
        if r.is_ok() || r.is_err_and(|e| e.to_string() == "stopped") {
            app.edge.tune(Tuning { options: None, ..d.tuning });
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::station::{Antenna, BandRule};
    use sdrdeck_proto::DeviceInfo;
    fn look(antenna: &str, heard: &[(f64, u64)]) -> Look {
        Look { antenna: antenna.into(), heard: heard.iter().map(|&(freq, count)| Heard { freq, count }).collect() }
    }
    #[test]
    fn the_antenna_that_reads_most_wins() {
        assert_eq!(choose(&[look("A", &[(403.998e6, 3)]), look("B", &[(405.3e6, 30)])]), Some(1));
        assert_eq!(choose(&[look("A", &[(403.998e6, 3), (405.3e6, 1)]), look("B", &[(405.3e6, 30)])]), Some(0), "two balloons are worth more than one");
        assert_eq!(choose(&[look("A", &[(405.3e6, 4)]), look("B", &[(405.3e6, 4)])]), Some(0), "the usual one when they are equal");
        assert_eq!(choose(&[look("A", &[]), look("B", &[])]), None);
    }
    #[test]
    fn one_balloon_counts_once() {
        let m = HashMap::from([(("rs41".to_string(), 405_300_000), 9), (("sonde".to_string(), 405_301_200), 2), (("sonde".to_string(), 403_998_100), 3), (("rs41".to_string(), 402_700_000), 0)]);
        assert_eq!(merge(&m), [Heard { freq: 405.3e6, count: 9 }, Heard { freq: 403_998_100.0, count: 3 }]);
    }
    #[test]
    fn the_whole_band_is_inside_whatever_was_set_before() {
        let s = Settings { rules: vec![BandRule { from: 400e6, to: 406.1e6, tuning: Tuning { rate: Some(WIDE), ..Default::default() }, ..Default::default() }], ..Default::default() };
        for (rate, usable) in [(2_000_000, 1.536e6), (WIDE, 5e6)] {
            let d = DeviceState { info: DeviceInfo { freq_min: 1e3, freq_max: 2e9, ..Default::default() }, tuning: Tuning { rate: Some(rate), ..Default::default() }, usable_bandwidth: usable, ..Default::default() };
            let c = tuning(&s, &d).center.unwrap();
            assert!(c - 2.5e6 < 402e6 && c + 2.5e6 > 406e6, "{c}");
        }
    }
    #[test]
    fn only_antennas_that_may_hear_them() {
        let a = |port: &str, from, to| Antenna { port: port.into(), from, to, ..Default::default() };
        let s = Settings { antennas: vec![a("C", 0.0, 30e6), a("A", 30e6, 2e9), a("B", 0.0, 0.0)], ..Default::default() };
        let d = DeviceState { info: DeviceInfo { antennas: ["A", "B", "C", "D"].map(String::from).to_vec(), ..Default::default() }, ..Default::default() };
        assert_eq!(antennas(&s, &d, Some("B".into())), ["B", "A", "D"]);
    }
}
