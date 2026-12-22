//! Which antenna and gain receive a frequency best? Tries them one after the other and puts everything back.
use crate::{now_ms, App, Shared};
use anyhow::{bail, ensure, Context, Result};
use sdrdeck_proto::{DeviceState, Tuning};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Wish {
    pub freq: f64,
    /// Limits of the signal relative to `freq`.
    pub low: f64,
    pub high: f64,
    /// Seconds to look at each setting; longer catches signals that come and go.
    #[serde(default)]
    pub seconds: Option<f64>,
    /// The signal comes in bursts (packets, speech): judge by its strongest moment, not its mean.
    #[serde(default)]
    pub bursty: bool,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Reading {
    pub antenna: String,
    /// Setting of the gain element that was varied.
    pub gain: Option<(String, f64)>,
    /// The chosen signal above the noise in dB.
    pub snr: f64,
    /// Mean of the ten strongest places in the received range above the noise in dB.
    pub others: f64,
    pub noise: f64,
    pub overload: bool,
    /// Strongest moment of the signal above the noise in dB.
    pub burst: f64,
    /// Spread of the noise floor across the range in dB: a wavy floor hides weak signals.
    pub wavy: f64,
    /// Highest level at the converter, dBFS; near 0 the receiver overloads.
    pub peak: f64,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Run {
    pub running: bool,
    pub done: usize,
    pub steps: usize,
    pub freq: f64,
    pub time: i64,
    /// Best setting of every antenna, best antenna first.
    pub results: Vec<Reading>,
    /// Every measurement, in the order they were made.
    pub all: Vec<Reading>,
    pub bursty: bool,
    /// The edges of the signal relative to `freq`, to store a channel.
    pub low: f64,
    pub high: f64,
    /// No signal was found on the frequency. The rest of the range orders the list, but names no winner:
    /// interference looks like many strong signals.
    pub by_others: bool,
    /// The first two are too close together to tell them apart.
    pub tie: bool,
    pub error: Option<String>,
    /// What to set to use the winner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tuning: Option<Tuning>,
}
#[derive(Default)]
pub struct Compare(Mutex<Run>);
/// Only one measurement at a time drives the receiver.
pub static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
impl Compare {
    pub fn get(&self) -> Run {
        self.0.lock().unwrap().clone()
    }
}

/// Signals weaker than this may be noise.
const CLEAR: f64 = 6.0;
const BINS: u32 = 2048;

/// Evaluate a spectrum in dB: signal above noise, the rest of the range above noise, noise.
fn rate(db: &[f32], center: f64, span: f64, w: &Wish) -> (f64, f64, f64) {
    let hz = span / db.len() as f64;
    let index = |f: f64| (((f - center + span / 2.0) / hz).max(0.0) as usize).min(db.len());
    let (a, b) = (index(w.freq + w.low), (index(w.freq + w.high)).max(index(w.freq + w.low) + 1).min(db.len()));
    let mut s: Vec<f32> = db.to_vec();
    s.sort_by(f32::total_cmp);
    // Most of a band is empty; the lower third is noise even where it is not.
    let noise = s[s.len() / 3] as f64;
    let signal = 10.0 * (db[a..b].iter().map(|v| 10f64.powf(*v as f64 / 10.0)).sum::<f64>() / (b - a).max(1) as f64).log10();
    // The strongest place in each of 64 parts, without the spur in the centre.
    let part = db.len() / 64;
    let mut peaks: Vec<f32> = db.chunks(part.max(1)).enumerate().filter(|(i, _)| !(31..=32).contains(i)).map(|(_, c)| c.iter().copied().fold(f32::MIN, f32::max)).collect();
    peaks.sort_by(|a, b| b.total_cmp(a));
    let n = peaks.len().min(10);
    let others = peaks[..n].iter().map(|v| *v as f64).sum::<f64>() / n as f64 - noise;
    (signal - noise, others, noise)
}

/// Strongest moment inside the signal above `noise`, from the highest value of every bin.
fn burst(max: &[f32], center: f64, span: f64, w: &Wish, noise: f64) -> f64 {
    let hz = span / max.len() as f64;
    let index = |f: f64| (((f - center + span / 2.0) / hz).max(0.0) as usize).min(max.len());
    let (a, b) = (index(w.freq + w.low), index(w.freq + w.high).max(index(w.freq + w.low) + 1).min(max.len()));
    max[a..b].iter().copied().fold(f32::MIN, f32::max) as f64 - noise
}
/// The floor in 32 parts, each by its quiet fifth; their spread tells how wavy it is.
pub fn wavy(db: &[f32]) -> f64 {
    let parts: Vec<f64> = db
        .chunks((db.len() / 32).max(1))
        .map(|c| {
            let mut v = c.to_vec();
            v.sort_by(f32::total_cmp);
            v[v.len() / 5] as f64
        })
        .collect();
    let mean = parts.iter().sum::<f64>() / parts.len() as f64;
    (parts.iter().map(|p| (p - mean).powi(2)).sum::<f64>() / parts.len() as f64).sqrt()
}

/// Values worth trying for the first stage: closer together at high gain, where overload begins.
pub fn values(d: &DeviceState) -> Option<(String, Vec<f64>)> {
    let g = d.info.gains.iter().find(|g| g.name == "RFGR").or_else(|| d.info.gains.iter().find(|g| ["LNA", "TUNER"].contains(&g.name.as_str()))).or(d.info.gains.first())?;
    let (from, to) = if g.name == "RFGR" { (g.min, g.max) } else { (g.max, g.min) };
    let step = if g.step > 0.0 { g.step } else { 1.0 };
    let mut v: Vec<f64> = [0.0, 0.1, 0.2, 0.3, 0.45, 0.65].iter().map(|p| ((from + (to - from) * p) / step).round() * step).collect();
    v.dedup();
    Some((g.name.clone(), v))
}

struct Measured { snr: f64, others: f64, noise: f64, burst: f64, wavy: f64, peak: f64 }
/// What the receiver saw with one setting: mean and highest level of every bin in dB.
pub struct Capture {
    pub db: Vec<f32>,
    pub max: Vec<f32>,
    pub center: f64,
    pub span: f64,
    /// Highest level at the converter, dBFS.
    pub peak: f64,
}
/// Set `t`, wait until it is in force and look at the spectrum for `seconds`.
pub async fn capture(app: &App, t: &Tuning, seconds: f64) -> Result<Capture> {
    let mut status = app.edge.status();
    app.edge.tune(t.clone());
    let applied = |d: &DeviceState| {
        let same = |g: &Vec<(String, f64)>| t.gains.iter().flatten().all(|(n, v)| g.iter().any(|(m, u)| m == n && (u - v).abs() < 0.6));
        d.running && d.tuning.antenna == t.antenna && d.tuning.center.zip(t.center).is_none_or(|(a, b)| (a - b).abs() < 1e3) && (t.agc == Some(true) || d.tuning.gains.as_ref().is_some_and(same))
    };
    // Some drivers refuse a value; what is in force then counts.
    let _ = tokio::time::timeout(Duration::from_secs(3), async {
        while !applied(&status.borrow_and_update().device) {
            if status.changed().await.is_err() {
                break;
            }
        }
    }).await;
    // Automatic gain needs a moment longer to find its level.
    tokio::time::sleep(Duration::from_millis(if t.agc == Some(true) { 1200 } else { 700 })).await;
    ensure!(app.planner.busy.borrow().is_none(), "a recording has started");
    let d = status.borrow().device.clone();
    let (center, span) = (d.tuning.center.context("the receiver does not run")?, d.usable_bandwidth);
    // Somebody else has changed the band.
    ensure!(t.center.is_none_or(|c| (c - center).abs() < 1e3) && d.tuning.antenna == t.antenna, "the receiver was changed meanwhile");
    let mut view = app.edge.view(center, span, BINS, 10.0);
    let (mut sum, mut max, mut n, mut peak) = (vec![0f64; BINS as usize], vec![f32::MIN; BINS as usize], 0, f64::MIN);
    let end = tokio::time::Instant::now() + Duration::from_secs_f64(seconds.clamp(1.0, 20.0));
    while let Ok(Some(f)) = tokio::time::timeout_at(end, view.rx.recv()).await {
        if f.bins.len() == sum.len() {
            for ((b, s), m) in f.bins.iter().zip(&mut sum).zip(&mut max) {
                let db = sdrdeck_proto::u8_to_db(*b);
                *s += 10f64.powf(db as f64 / 10.0);
                *m = m.max(db);
            }
            n += 1;
            peak = peak.max(status.borrow().device.peak_dbfs as f64);
        }
    }
    ensure!(n > 3, "no data from the receiver");
    let db: Vec<f32> = sum.iter().map(|s| (10.0 * (s / n as f64).log10()) as f32).collect();
    Ok(Capture { db, max, center, span, peak })
}
async fn measure(app: &App, w: &Wish, t: &Tuning) -> Result<Measured> {
    let c = capture(app, t, w.seconds.unwrap_or(1.5)).await?;
    let (snr, others, noise) = rate(&c.db, c.center, c.span, w);
    Ok(Measured { snr, others, noise, burst: burst(&c.max, c.center, c.span, w, noise), wavy: wavy(&c.db), peak: c.peak })
}

/// Higher is better; an overloaded receiver hears things that do not exist.
/// A little headroom is worth a little signal: strong neighbours come and go.
fn score(r: &Reading, by_others: bool, bursty: bool) -> f64 {
    let v = if by_others { r.others } else if bursty { r.burst } else { r.snr };
    v - if r.overload { 100.0 } else if r.peak > -6.0 { 3.0 } else { 0.0 }
}
fn reading(antenna: &str, gain: (String, f64), m: Measured) -> Reading {
    Reading { antenna: antenna.into(), gain: Some(gain), snr: m.snr, others: m.others, noise: m.noise, overload: m.peak > -1.0, burst: m.burst, wavy: m.wavy, peak: m.peak }
}

pub fn start(app: &Shared, w: Wish) -> Result<()> {
    let d = app.edge.status().borrow().device.clone();
    ensure!(d.running, "the receiver does not run");
    ensure!(app.planner.busy.borrow().is_none(), "a recording is running");
    ensure!(app.planner.upcoming(app)?.iter().find(|j| j.auto).is_none_or(|j| j.start - now_ms() > 180_000), "a recording starts soon");
    let center = d.tuning.center.unwrap_or(0.0);
    ensure!(w.low < w.high && (w.freq + w.low - center).abs().max((w.freq + w.high - center).abs()) < d.usable_bandwidth / 2.0, "outside the received range");
    let (gain, values) = values(&d).context("this receiver has no gain setting")?;
    let antennas = if d.info.antennas.is_empty() { d.tuning.antenna.iter().cloned().collect() } else { d.info.antennas.clone() };
    ensure!(!antennas.is_empty(), "this receiver has no antenna inputs to choose from");
    {
        let mut r = app.compare.0.lock().unwrap();
        ensure!(!r.running, "a comparison is already running");
        ensure!(!BUSY.swap(true, std::sync::atomic::Ordering::SeqCst), "another measurement is running");
        // Every value once, then the best of each antenna again.
        *r = Run { running: true, steps: antennas.len() * (values.len() + 1), freq: w.freq, time: now_ms(), bursty: w.bursty, low: w.low, high: w.high, ..Default::default() };
    }
    let app = app.clone();
    tokio::spawn(async move {
        let before = d.tuning.clone();
        let r = run(&app, w, &before, &gain, &values, &antennas).await;
        // A recording or another user is in charge now and keeps what it has set.
        let taken = r.as_ref().is_err_and(|e| e.to_string().contains("meanwhile") || e.to_string().contains("recording"));
        if !taken {
            app.edge.tune(Tuning { options: None, ..before });
        }
        let mut c = app.compare.0.lock().unwrap();
        c.running = false;
        BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
        if let Err(e) = r {
            c.error = Some(format!("{e:#}"));
        }
    });
    Ok(())
}

async fn run(app: &App, w: Wish, before: &Tuning, gain: &str, values: &[f64], antennas: &[String]) -> Result<()> {
    let setting = |a: &str, v: f64| {
        let mut gains = before.gains.clone().unwrap_or_default();
        match gains.iter_mut().find(|g| g.0 == gain) {
            Some(g) => g.1 = v,
            None => gains.push((gain.into(), v)),
        }
        Tuning { antenna: Some(a.into()), gains: Some(gains), agc: Some(false), center: before.center, ..Default::default() }
    };
    let step = || app.compare.0.lock().unwrap().done += 1;
    let mut all: Vec<Reading> = vec![];
    for a in antennas {
        for v in values {
            let r = reading(a, (gain.into(), *v), measure(app, &w, &setting(a, *v)).await?);
            all.push(r.clone());
            app.compare.0.lock().unwrap().all.push(r);
            step();
        }
    }
    if all.is_empty() {
        bail!("nothing was measured");
    }
    let by_others = all.iter().filter(|r| !r.overload).map(|r| if w.bursty { r.burst } else { r.snr }).fold(f64::MIN, f64::max) < CLEAR;
    let sc = |r: &Reading| score(r, by_others, w.bursty);
    let mut best = vec![];
    for a in antennas {
        let Some(b) = all.iter().filter(|r| r.antenna == *a).max_by(|x, y| sc(x).total_cmp(&sc(y))).cloned() else { continue };
        // Signals come and go; a second look at another time keeps luck out of it.
        let v = b.gain.as_ref().map_or(0.0, |g| g.1);
        let m = measure(app, &w, &setting(a, v)).await?;
        best.push(Reading { snr: (b.snr + m.snr) / 2.0, others: (b.others + m.others) / 2.0, noise: (b.noise + m.noise) / 2.0, burst: b.burst.max(m.burst), wavy: (b.wavy + m.wavy) / 2.0, overload: b.overload || m.peak > -1.0, peak: b.peak.max(m.peak), ..b });
        step();
    }
    best.sort_by(|x, y| sc(y).total_cmp(&sc(x)));
    let mut c = app.compare.0.lock().unwrap();
    c.by_others = by_others;
    c.tie = best.len() > 1 && sc(&best[0]) - sc(&best[1]) < 1.5;
    c.tuning = best.first().filter(|_| !by_others).map(|b| Tuning { center: None, ..setting(&b.antenna, b.gain.as_ref().map_or(0.0, |g| g.1)) });
    for r in best.iter_mut().chain(c.all.iter_mut()) {
        for v in [&mut r.snr, &mut r.others, &mut r.noise, &mut r.burst, &mut r.wavy, &mut r.peak] {
            *v = (*v * 10.0).round() / 10.0;
        }
    }
    c.results = best;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sdrdeck_proto::{DeviceInfo, GainElement};
    #[test]
    fn signal_and_neighbours_above_noise() {
        let mut db = vec![-100f32; 2048];
        // 2 MHz around 100 MHz: the signal at 100.3 MHz, a stronger one elsewhere.
        for (f, v) in [(100.3e6, -80.0), (99.5e6, -60.0)] {
            let i = ((f - 99e6) / (2e6 / 2048.0)) as usize;
            db[i - 12..i + 12].fill(v);
        }
        let w = |f| Wish { freq: f, low: -5e3, high: 5e3, seconds: None, bursty: false };
        let (snr, others, noise) = rate(&db, 100e6, 2e6, &w(100.3e6));
        assert!((snr - 20.0).abs() < 0.5 && noise == -100.0 && (5.0..13.0).contains(&others), "{snr} {others} {noise}");
        assert!(rate(&db, 100e6, 2e6, &w(100.7e6)).0.abs() < 0.5);
        // A packet seen once counts with its strongest moment.
        let mut max = vec![-100f32; 2048];
        max[1200] = -70.0;
        let f = 99e6 + 1200.0 * 2e6 / 2048.0;
        assert_eq!(burst(&max, 100e6, 2e6, &w(f), -100.0), 30.0);
        assert!(wavy(&db) < 0.1, "a flat floor with a few signals is not wavy");
        let slope: Vec<f32> = (0..2048).map(|i| -100.0 + (i as f32 / 2048.0 * std::f32::consts::TAU).sin() * 5.0).collect();
        assert!(wavy(&slope) > 3.0);
    }
    #[test]
    fn more_gain_first() {
        let d = |name: &str, max| DeviceState { info: DeviceInfo { gains: vec![GainElement { name: "IFGR".into(), min: 20.0, max: 59.0, step: 1.0 }, GainElement { name: name.into(), min: 0.0, max, step: 1.0 }], ..Default::default() }, ..Default::default() };
        assert_eq!(values(&d("RFGR", 27.0)).unwrap(), ("RFGR".into(), vec![0.0, 3.0, 5.0, 8.0, 12.0, 18.0]));
        assert_eq!(values(&d("LNA", 40.0)).unwrap().1[0], 40.0);
    }
    #[test]
    fn overload_loses() {
        let r = |snr, overload, peak| Reading { snr, burst: snr, overload, peak, ..Default::default() };
        assert!(score(&r(10.0, false, -20.0), false, false) > score(&r(40.0, true, 0.0), false, false));
        assert!(score(&r(10.0, false, -20.0), false, true) > score(&r(12.0, false, -3.0), false, true), "headroom is worth a little signal");
    }
}
