//! Which antenna hears each band best? Visits the frequencies of the decoders and of the bands people
//! listen to, compares every antenna with automatic gain and remembers what it found. Where nothing was
//! on the air, the frequency is kept for a later try; a result counts as verified once a signal was
//! seen several times and the same antenna won each time.
use crate::{compare, now_ms, station::{self, Settings}, App, Shared};
use anyhow::{ensure, Result};
use sdrdeck_proto::{DeviceState, Tuning};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// Bands that are listened to by ear and have no decoder of their own.
const BANDS: &[(&str, f64, f64)] = &[
    ("CB", 26.965e6, 27.405e6),
    ("10 m FM", 29.52e6, 29.7e6),
    ("4 m", 70.0e6, 70.5e6),
    ("UKW-Rundfunk", 87.6e6, 88.4e6),
    ("Flugfunk", 118.0e6, 118.8e6),
    ("Flugfunk", 124.0e6, 124.8e6),
    ("2 m FM", 145.0e6, 145.8e6),
    ("Freenet", 149.0e6, 149.12e6),
    ("Seefunk", 156.3e6, 157.45e6),
    ("70 cm Relais", 438.6e6, 439.4e6),
    ("PMR446", 446.0e6, 446.2e6),
    ("23 cm FM", 1297.0e6, 1298.0e6),
];
/// Seconds per antenna and look; three looks each.
const LOOK: f64 = 2.5;
const LOOKS: usize = 3;
/// A winner needs this much more than the next antenna.
const MARGIN: f64 = 3.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    Untested,
    /// Nothing was on the air; try again later.
    Later,
    /// A signal was there, but not often or not clearly enough to name the antenna.
    Unsure,
    Verified,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Level {
    pub antenna: String,
    /// Strongest signal in the range above the noise, dB, for every look.
    pub looks: Vec<f64>,
    pub noise: f64,
    pub wavy: f64,
    /// Highest level at the converter, dBFS.
    pub peak: f64,
}
impl Level {
    fn best(&self) -> f64 {
        self.looks.iter().copied().fold(f64::MIN, f64::max) - if self.peak > -1.0 { 100.0 } else { 0.0 }
    }
    /// Weaker signals could be the floor: interference makes humps of several dB.
    fn threshold(&self) -> f64 {
        (6.0 + 2.0 * self.wavy).max(10.0)
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Found {
    pub name: String,
    pub from: f64,
    pub to: f64,
    pub state: State,
    pub time: i64,
    pub tries: u32,
    pub best: Option<String>,
    /// Two antennas are equally good.
    pub tie: bool,
    pub levels: Vec<Level>,
}
impl Found {
    fn key(&self) -> (i64, i64) {
        (self.from.round() as i64, self.to.round() as i64)
    }
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Progress {
    pub running: bool,
    pub done: usize,
    pub steps: usize,
    pub current: String,
    pub skipped: usize,
    pub error: Option<String>,
    pub results: Vec<Found>,
}
#[derive(Default)]
pub struct Probe {
    p: Mutex<Progress>,
    stop: AtomicBool,
}
impl Probe {
    pub fn get(&self, app: &App) -> Progress {
        let mut p = self.p.lock().unwrap().clone();
        p.results = stored(app);
        p
    }
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}
const KEY: &str = "probe";
fn stored(app: &App) -> Vec<Found> {
    app.db.get(KEY).unwrap_or_default()
}
fn keep(app: &App, f: &Found) {
    let mut all = stored(app);
    all.retain(|x| x.key() != f.key());
    all.push(f.clone());
    all.sort_by(|a, b| a.from.total_cmp(&b.from));
    if let Err(e) = app.db.set(KEY, &all) {
        tracing::warn!("storing the antenna test: {e:#}");
    }
}

/// Everything worth testing: decoder frequencies with their passband, and the bands above.
fn targets(app: &App) -> Vec<Found> {
    let mut v: Vec<Found> = BANDS.iter().map(|(n, a, b)| Found { name: n.to_string(), from: *a, to: *b, ..Default::default() }).collect();
    for d in app.decoders.list().into_iter().filter(|d| d.enabled && d.available) {
        let m = &d.manifest;
        let (lo, hi) = if m.input.high > m.input.low { (m.input.low.max(-50e3), m.input.high.min(50e3)) } else { (-5e3, 5e3) };
        for f in &m.frequencies {
            v.push(Found { name: m.name.clone(), from: f + lo, to: f + hi, ..Default::default() });
        }
    }
    v.sort_by(|a, b| a.from.total_cmp(&b.from));
    v.dedup_by(|b, a| a.key() == b.key());
    v
}

/// Ranges that fit into one look of the receiver, away from its centre.
fn clusters(v: Vec<Found>, width: f64) -> Vec<Vec<Found>> {
    let mut out: Vec<Vec<Found>> = vec![];
    for f in v {
        // A wide band is looked at in parts.
        let parts: Vec<Found> = if f.to - f.from > width {
            let n = ((f.to - f.from) / width).ceil() as usize;
            let w = (f.to - f.from) / n as f64;
            (0..n).map(|i| Found { from: f.from + w * i as f64, to: f.from + w * (i + 1) as f64, ..f.clone() }).collect()
        } else {
            vec![f]
        };
        for p in parts {
            match out.last_mut() {
                Some(c) if p.to - c[0].from <= width => c.push(p),
                _ => out.push(vec![p]),
            }
        }
    }
    out
}
/// A centre that keeps every range inside the clean part and off the spur in the middle.
fn centre(c: &[Found], usable: f64) -> f64 {
    let (lo, hi) = (c.iter().map(|f| f.from).fold(f64::MAX, f64::min), c.iter().map(|f| f.to).fold(f64::MIN, f64::max));
    let mid = (lo + hi) / 2.0;
    let fits = |m: f64| lo >= m - usable / 2.0 + 30e3 && hi <= m + usable / 2.0 - 30e3 && c.iter().all(|f| f.to < m - 15e3 || f.from > m + 15e3);
    [0.0, 150e3, -150e3, 300e3, -300e3, 450e3, -450e3].iter().map(|d| ((mid + d) / 5e3).round() * 5e3).find(|m| fits(*m)).unwrap_or(mid)
}
/// Ports that can receive `freq`. The third input of the RSPdx ends at 200 MHz.
fn ports(d: &DeviceState, freq: f64) -> Vec<String> {
    let sdrplay = d.info.driver.to_lowercase().contains("sdrplay");
    d.info.antennas.iter().filter(|a| !(sdrplay && a.as_str() == "Antenna C" && freq > 200e6)).cloned().collect()
}

/// The strongest place in `f` above the noise of the whole look.
fn level(c: &compare::Capture, f: &Found) -> (f64, f64) {
    let mut s = c.db.clone();
    s.sort_by(f32::total_cmp);
    let noise = s[s.len() / 3] as f64;
    let hz = c.span / c.max.len() as f64;
    let index = |x: f64| (((x - c.center + c.span / 2.0) / hz).max(0.0) as usize).min(c.max.len());
    let mid = c.max.len() / 2;
    let top = (index(f.from)..index(f.to).max(index(f.from) + 1).min(c.max.len()))
        .filter(|i| i.abs_diff(mid) > 2)
        .map(|i| c.max[i] as f64)
        .fold(f64::MIN, f64::max);
    (if top == f64::MIN { 0.0 } else { top - noise }, noise)
}

/// Name the winner from all looks.
fn judge(f: &mut Found) {
    f.levels.sort_by(|a, b| b.best().total_cmp(&a.best()));
    let heard: Vec<&Level> = f.levels.iter().filter(|l| l.best() >= l.threshold()).collect();
    f.best = None;
    f.tie = false;
    if heard.is_empty() {
        f.state = State::Later;
        return;
    }
    let first = &f.levels[0];
    let second = f.levels.get(1).map_or(f64::MIN, |l| l.best());
    // In which looks the signal was there, and whether the same antenna won each of them.
    let looks = first.looks.len();
    let mut seen = 0;
    let mut same = true;
    for i in 0..looks {
        let at = |l: &Level| l.looks.get(i).copied().unwrap_or(f64::MIN);
        if f.levels.iter().any(|l| at(l) >= l.threshold()) {
            seen += 1;
            let w = f.levels.iter().max_by(|a, b| at(a).total_cmp(&at(b))).unwrap();
            same &= w.antenna == first.antenna || at(w) - at(first) < MARGIN;
        }
    }
    f.best = Some(first.antenna.clone());
    f.tie = first.best() - second < MARGIN;
    f.state = if seen >= 2 && same { State::Verified } else { State::Unsure };
}

pub fn start(app: &Shared, open_only: bool) -> Result<()> {
    let d = app.edge.status().borrow().device.clone();
    ensure!(d.running, "the receiver does not run");
    ensure!(d.info.antennas.len() > 1, "this receiver has only one antenna input");
    ensure!(app.planner.busy.borrow().is_none(), "a recording is running");
    let old = stored(app);
    let mut list = targets(app);
    if open_only {
        list.retain(|t| old.iter().find(|o| o.key() == t.key()).is_none_or(|o| o.state != State::Verified));
    }
    ensure!(!list.is_empty(), "nothing left to test");
    ensure!(!compare::BUSY.swap(true, Ordering::SeqCst), "another measurement is running");
    let rate = 2_000_000u32;
    let usable = if d.tuning.rate == Some(rate) && d.usable_bandwidth > 0.0 { d.usable_bandwidth } else { rate as f64 * 0.75 };
    let groups = clusters(list, usable * 0.6);
    let steps: usize = groups.iter().map(|g| ports(&d, g[0].from).len() * LOOKS).sum();
    app.probe.stop.store(false, Ordering::SeqCst);
    *app.probe.p.lock().unwrap() = Progress { running: true, steps, ..Default::default() };
    let app = app.clone();
    tokio::spawn(async move {
        let _hold = crate::listener::Hold::new();
        let before = d.tuning.clone();
        let r = run(&app, groups, usable, rate).await;
        if !r.as_ref().is_err_and(|e| e.to_string().contains("recording")) {
            app.edge.tune(Tuning { options: None, ..before });
        }
        let mut p = app.probe.p.lock().unwrap();
        p.running = false;
        p.current.clear();
        p.error = r.err().map(|e| format!("{e:#}"));
        compare::BUSY.store(false, Ordering::SeqCst);
    });
    Ok(())
}

async fn run(app: &App, groups: Vec<Vec<Found>>, usable: f64, rate: u32) -> Result<()> {
    let mut changed = 0;
    for g in groups {
        ensure!(!app.probe.stop.load(Ordering::SeqCst), "stopped");
        ensure!(app.planner.busy.borrow().is_none(), "a recording has started");
        ensure!(app.planner.upcoming(app)?.iter().find(|j| j.auto).is_none_or(|j| j.start - now_ms() > 120_000), "a recording starts soon");
        let center = centre(&g, usable);
        let s = Settings::load(&app.db);
        let d = app.edge.status().borrow().device.clone();
        // Gain of the first stage and the filters as the band would have them; the rest by itself.
        let plan = station::plan(&s, &d, (g[0].from + g[g.len() - 1].to) / 2.0);
        let rf = plan.gains.iter().flatten().find(|g| g.0 == "RFGR" || g.0 == "LNA").cloned().or_else(|| compare::values(&d).map(|(n, v)| (n, v[2])));
        let ports = ports(&d, g[0].from);
        app.probe.p.lock().unwrap().current = format!("{} – {} MHz", fmt(g[0].from), fmt(g[g.len() - 1].to));
        let mut levels: Vec<Vec<Level>> = g.iter().map(|_| ports.iter().map(|p| Level { antenna: p.clone(), ..Default::default() }).collect()).collect();
        let mut broken = false;
        'looks: for _ in 0..LOOKS {
            for (k, p) in ports.iter().enumerate() {
                ensure!(!app.probe.stop.load(Ordering::SeqCst), "stopped");
                let t = Tuning { center: Some(center), rate: Some(rate), antenna: Some(p.clone()), agc: Some(true), gains: rf.clone().map(|g| vec![g]), options: plan.options.clone() };
                match compare::capture(app, &t, LOOK).await {
                    Ok(c) => {
                        let wavy = compare::wavy(&c.db);
                        for (i, f) in g.iter().enumerate() {
                            let (l, noise) = level(&c, f);
                            let x = &mut levels[i][k];
                            x.looks.push((l * 10.0).round() / 10.0);
                            x.noise = (noise * 10.0).round() / 10.0;
                            x.wavy = (wavy * 10.0).round() / 10.0;
                            let peak = (c.peak * 10.0).round() / 10.0;
                            x.peak = if x.looks.len() == 1 { peak } else { x.peak.max(peak) };
                        }
                        changed = 0;
                    }
                    Err(e) if e.to_string().contains("meanwhile") => {
                        changed += 1;
                        ensure!(changed < 3, "somebody else is using the receiver");
                        broken = true;
                        break 'looks;
                    }
                    Err(e) => return Err(e),
                }
                app.probe.p.lock().unwrap().done += 1;
            }
        }
        if broken {
            app.probe.p.lock().unwrap().skipped += 1;
            continue;
        }
        let old = stored(app);
        for (mut f, l) in g.into_iter().zip(levels) {
            f.tries = old.iter().find(|o| o.key() == f.key()).map_or(0, |o| o.tries) + 1;
            f.time = now_ms();
            f.levels = l;
            judge(&mut f);
            // A verified result is not thrown away because the band is quiet now.
            if let Some(o) = old.iter().find(|o| o.key() == f.key() && o.state == State::Verified) {
                if f.state != State::Verified {
                    keep(app, &Found { tries: f.tries, ..o.clone() });
                    continue;
                }
            }
            keep(app, &f);
        }
    }
    Ok(())
}
fn fmt(hz: f64) -> String {
    format!("{:.3}", hz / 1e6)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn l(a: &str, looks: &[f64]) -> Level {
        Level { antenna: a.into(), looks: looks.to_vec(), peak: -20.0, ..Default::default() }
    }
    #[test]
    fn verdicts() {
        let mut f = Found { levels: vec![l("B", &[4.0, 5.0, 3.0]), l("A", &[3.0, 4.0, 5.0])], ..Default::default() };
        judge(&mut f);
        assert_eq!((f.state, f.best.as_deref()), (State::Later, None), "only noise");
        let mut f = Found { levels: vec![l("B", &[12.0, 4.0, 13.0]), l("A", &[25.0, 4.0, 22.0]), l("C", &[3.0, 3.0, 3.0])], ..Default::default() };
        judge(&mut f);
        assert_eq!((f.state, f.best.as_deref(), f.tie), (State::Verified, Some("A"), false));
        let mut f = Found { levels: vec![l("B", &[30.0, 4.0, 4.0]), l("A", &[4.0, 4.0, 4.0])], ..Default::default() };
        judge(&mut f);
        assert_eq!(f.state, State::Unsure, "one burst while B was on is luck");
        let mut f = Found { levels: vec![l("A", &[20.0, 21.0, 20.0]), Level { peak: 0.0, ..l("B", &[40.0, 40.0, 40.0]) }], ..Default::default() };
        judge(&mut f);
        assert_eq!(f.best.as_deref(), Some("A"), "overload loses");
    }
    #[test]
    fn ranges_share_looks_and_avoid_the_centre() {
        let t = |a: f64, b: f64| Found { from: a, to: b, ..Default::default() };
        let c = clusters(vec![t(144.79e6, 144.81e6), t(145.0e6, 145.8e6), t(146.0e6, 146.01e6), t(430e6, 430.01e6)], 900e3);
        assert_eq!(c.iter().map(|g| g.len()).collect::<Vec<_>>(), vec![1, 1, 1, 1]);
        let c = clusters(vec![t(144.79e6, 144.81e6), t(144.99e6, 145.01e6), t(145.5e6, 145.51e6)], 900e3);
        assert_eq!(c.len(), 1);
        let m = centre(&c[0], 1.5e6);
        assert!(c[0].iter().all(|f| f.to < m - 15e3 || f.from > m + 15e3) && m - 0.75e6 < 144.79e6 && m + 0.75e6 > 145.51e6, "{m}");
    }
}

/// One stretch of the frequency range with the settings the receiver would use there.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Segment {
    pub from: f64,
    pub to: f64,
    pub antenna: Option<String>,
    pub agc: Option<bool>,
    pub gains: Vec<(String, f64)>,
    /// Notch filters that are on.
    pub notches: Vec<String>,
    /// No rule covers it: automatic gain.
    pub gap: bool,
    /// Ranges of the rules that apply, narrowest last.
    pub rules: Vec<(f64, f64, String)>,
}
/// The whole range of the receiver as the hub would set it, from the same planning it tunes with.
pub fn coverage(app: &App) -> Vec<Segment> {
    let s = Settings::load(&app.db);
    let d = app.edge.status().borrow().device.clone();
    let top = if d.info.freq_max > 0.0 { d.info.freq_max } else { 2e9 };
    let mut cuts: Vec<f64> = vec![0.0, top];
    cuts.extend(s.rules.iter().flat_map(|r| [r.from, r.to]));
    cuts.extend(s.antennas.iter().filter(|a| a.to > a.from).flat_map(|a| [a.from, a.to]));
    cuts.retain(|c| (0.0..=top).contains(c));
    cuts.sort_by(f64::total_cmp);
    cuts.dedup_by(|a, b| (*a - *b).abs() < 1.0);
    let mut out: Vec<Segment> = vec![];
    for w in cuts.windows(2) {
        let mid = (w[0] + w[1]) / 2.0;
        let p = station::plan(&s, &d, mid);
        let mut rules: Vec<&station::BandRule> = s.rules.iter().filter(|r| r.from <= mid && r.to >= mid).collect();
        rules.sort_by(|a, b| (b.to - b.from).total_cmp(&(a.to - a.from)));
        let seg = Segment {
            from: w[0],
            to: w[1],
            antenna: p.antenna,
            agc: p.agc,
            gains: p.gains.unwrap_or_default(),
            notches: p.options.unwrap_or_default().into_iter().filter(|o| o.0.contains("notch") && o.1 == "true").map(|o| o.0).collect(),
            gap: rules.is_empty(),
            rules: rules.iter().map(|r| (r.from, r.to, r.name.clone())).collect(),
        };
        match out.last_mut() {
            Some(l) if l.antenna == seg.antenna && l.agc == seg.agc && l.gains == seg.gains && l.notches == seg.notches && l.gap == seg.gap && l.rules == seg.rules => l.to = seg.to,
            _ => out.push(seg),
        }
    }
    out
}
