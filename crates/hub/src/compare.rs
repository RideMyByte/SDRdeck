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

/// Values worth trying for the first stage: closer together at high gain, where overload begins.
fn values(d: &DeviceState) -> Option<(String, Vec<f64>)> {
    let g = d.info.gains.iter().find(|g| g.name == "RFGR").or_else(|| d.info.gains.iter().find(|g| ["LNA", "TUNER"].contains(&g.name.as_str()))).or(d.info.gains.first())?;
    let (from, to) = if g.name == "RFGR" { (g.min, g.max) } else { (g.max, g.min) };
    let step = if g.step > 0.0 { g.step } else { 1.0 };
    let mut v: Vec<f64> = [0.0, 0.1, 0.2, 0.3, 0.45, 0.65].iter().map(|p| ((from + (to - from) * p) / step).round() * step).collect();
    v.dedup();
    Some((g.name.clone(), v))
}

async fn measure(app: &App, w: &Wish, t: &Tuning) -> Result<(f64, f64, f64, bool)> {
    let mut status = app.edge.status();
    app.edge.tune(t.clone());
    let applied = |d: &DeviceState| {
        let same = |g: &Vec<(String, f64)>| t.gains.iter().flatten().all(|(n, v)| g.iter().any(|(m, u)| m == n && (u - v).abs() < 0.6));
        d.running && d.tuning.antenna == t.antenna && d.tuning.center.zip(t.center).is_none_or(|(a, b)| (a - b).abs() < 1e3) && d.tuning.gains.as_ref().is_some_and(same)
    };
    // Some drivers refuse a value; what is in force then counts.
    let _ = tokio::time::timeout(Duration::from_secs(3), async {
        while !applied(&status.borrow_and_update().device) {
            if status.changed().await.is_err() {
                break;
            }
        }
    }).await;
    tokio::time::sleep(Duration::from_millis(700)).await;
    ensure!(app.planner.busy.borrow().is_none(), "a recording has started");
    let d = status.borrow().device.clone();
    let (center, span) = (d.tuning.center.context("the receiver does not run")?, d.usable_bandwidth);
    // Somebody else has changed the band.
    ensure!(t.center.is_none_or(|c| (c - center).abs() < 1e3) && d.tuning.antenna == t.antenna, "the receiver was changed meanwhile");
    let mut view = app.edge.view(center, span, BINS, 10.0);
    let (mut sum, mut n) = (vec![0f64; BINS as usize], 0);
    let end = tokio::time::Instant::now() + Duration::from_millis(1500);
    while let Ok(Some(f)) = tokio::time::timeout_at(end, view.rx.recv()).await {
        if f.bins.len() == sum.len() {
            f.bins.iter().zip(&mut sum).for_each(|(b, s)| *s += 10f64.powf(sdrdeck_proto::u8_to_db(*b) as f64 / 10.0));
            n += 1;
        }
    }
    ensure!(n > 3, "no data from the receiver");
    let db: Vec<f32> = sum.iter().map(|s| (10.0 * (s / n as f64).log10()) as f32).collect();
    let (snr, others, noise) = rate(&db, center, span, w);
    let overload = status.borrow().device.peak_dbfs > -1.0;
    Ok((snr, others, noise, overload))
}

/// Higher is better; an overloaded receiver hears things that do not exist.
fn score(r: &Reading, by_others: bool) -> f64 {
    (if by_others { r.others } else { r.snr }) - if r.overload { 100.0 } else { 0.0 }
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
        // Every value once, then the best of each antenna again.
        *r = Run { running: true, steps: antennas.len() * (values.len() + 1), freq: w.freq, time: now_ms(), ..Default::default() };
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
            let (snr, others, noise, overload) = measure(app, &w, &setting(a, *v)).await?;
            all.push(Reading { antenna: a.clone(), gain: Some((gain.into(), *v)), snr, others, noise, overload });
            step();
        }
    }
    if all.is_empty() {
        bail!("nothing was measured");
    }
    let by_others = all.iter().filter(|r| !r.overload).map(|r| r.snr).fold(f64::MIN, f64::max) < CLEAR;
    let mut best = vec![];
    for a in antennas {
        let Some(b) = all.iter().filter(|r| r.antenna == *a).max_by(|x, y| score(x, by_others).total_cmp(&score(y, by_others))).cloned() else { continue };
        // Signals come and go; a second look at another time keeps luck out of it.
        let v = b.gain.as_ref().map_or(0.0, |g| g.1);
        let (snr, others, noise, overload) = measure(app, &w, &setting(a, v)).await?;
        best.push(Reading { snr: (b.snr + snr) / 2.0, others: (b.others + others) / 2.0, noise: (b.noise + noise) / 2.0, overload: b.overload || overload, ..b });
        step();
    }
    best.sort_by(|x, y| score(y, by_others).total_cmp(&score(x, by_others)));
    let mut c = app.compare.0.lock().unwrap();
    c.by_others = by_others;
    c.tie = best.len() > 1 && score(&best[0], by_others) - score(&best[1], by_others) < 1.5;
    c.tuning = best.first().filter(|_| !by_others).map(|b| Tuning { center: None, ..setting(&b.antenna, b.gain.as_ref().map_or(0.0, |g| g.1)) });
    for r in &mut best {
        for v in [&mut r.snr, &mut r.others, &mut r.noise] {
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
        let w = |f| Wish { freq: f, low: -5e3, high: 5e3 };
        let (snr, others, noise) = rate(&db, 100e6, 2e6, &w(100.3e6));
        assert!((snr - 20.0).abs() < 0.5 && noise == -100.0 && (5.0..13.0).contains(&others), "{snr} {others} {noise}");
        assert!(rate(&db, 100e6, 2e6, &w(100.7e6)).0.abs() < 0.5);
    }
    #[test]
    fn more_gain_first() {
        let d = |name: &str, max| DeviceState { info: DeviceInfo { gains: vec![GainElement { name: "IFGR".into(), min: 20.0, max: 59.0, step: 1.0 }, GainElement { name: name.into(), min: 0.0, max, step: 1.0 }], ..Default::default() }, ..Default::default() };
        assert_eq!(values(&d("RFGR", 27.0)).unwrap(), ("RFGR".into(), vec![0.0, 3.0, 5.0, 8.0, 12.0, 18.0]));
        assert_eq!(values(&d("LNA", 40.0)).unwrap().1[0], 40.0);
    }
    #[test]
    fn overload_loses() {
        let r = |snr, overload| Reading { snr, overload, ..Default::default() };
        assert!(score(&r(10.0, false), false) > score(&r(40.0, true), false));
    }
}
