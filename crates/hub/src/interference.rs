//! Recognises interference from electronics by its pattern.
//!
//! Switching power supplies disturb every multiple of their working frequency: a comb of lines, a few
//! kHz wide, that wander together. Fast Ethernet (100 Mbit/s) repeats its idle pattern every 2047 bits
//! and leaves thin, steady lines 30.5 kHz apart. Real stations keep neither pattern over a whole span.
use crate::{db::Db, now_ms, signals::Ripple};
use serde::{Deserialize, Serialize};

/// Lines at equal distances in one spectrum.
#[derive(Clone, Debug)]
pub struct Comb {
    /// Distance of the lines and the lowest of them in Hz.
    pub every: f64,
    pub first: f64,
    /// Usual strength of a line: average over its width, and its highest point, dB above the noise.
    level: f32,
    peak: f32,
    over: Vec<f32>,
    low: f64,
    hz: f64,
}
/// Half the width of a line, with its wandering.
const REACH: f64 = 4000.0;
/// Fewer lines could be chance.
const TEETH: usize = 5;
const CLOSEST: f64 = 30e3;
/// Average over 3 kHz, dB above the noise.
const FAINT: f32 = 2.5;

/// Level above the noise around it. Sections are short, so that wide signals count as noise.
fn above(db: &[f32]) -> Vec<f32> {
    let s = 48.min(db.len() / 32).max(1);
    let n = db.len() / s;
    let mid: Vec<f32> = (0..s)
        .map(|k| {
            let mut v = db[k * n..(k + 1) * n].to_vec();
            *v.select_nth_unstable_by(n * 2 / 5, f32::total_cmp).1
        })
        .collect();
    db.iter()
        .enumerate()
        .map(|(i, d)| {
            let p = (i as f32 / n as f32 - 0.5).clamp(0.0, s as f32 - 1.0);
            let a = p as usize;
            d - mid[a] - (mid[(a + 1).min(s - 1)] - mid[a]) * p.fract()
        })
        .collect()
}
fn mean(v: &[f32]) -> f32 {
    v.iter().sum::<f32>() / v.len().max(1) as f32
}
fn median(mut v: Vec<f32>) -> f32 {
    v.sort_by(f32::total_cmp);
    v.get(v.len() / 2).copied().unwrap_or(0.0)
}

impl Comb {
    fn part(&self, f: f64, reach: f64) -> &[f32] {
        let at = |v: f64| (((v - self.low) / self.hz).max(0.0) as usize).min(self.over.len());
        &self.over[at(f - reach)..at(f + reach)]
    }
    /// The strongest 3 kHz near `f`, and the highest point.
    fn strength(&self, f: f64) -> (f32, f32) {
        let p = self.part(f, REACH);
        let w = ((3000.0 / self.hz) as usize).clamp(1, p.len().max(1));
        (p.windows(w).map(mean).fold(0.0, f32::max), p.iter().copied().fold(0.0, f32::max))
    }
    /// Is a signal at `f` nothing but a line of this comb? A station on the same place is stronger.
    pub fn covers(&self, f: f64) -> bool {
        let k = ((f - self.first) / self.every).round();
        if (f - self.first - k * self.every).abs() > REACH {
            return false;
        }
        let (level, peak) = self.strength(f);
        level < self.level + 6.0 && peak < self.peak + 10.0
    }
}

/// Look for a comb of lines in `db`, which covers `span` Hz around `center`.
pub fn comb(db: &[f32], center: f64, span: f64) -> Option<Comb> {
    let (hz, low) = (span / db.len().max(1) as f64, center - span / 2.0);
    // FM stations keep to a raster of 100 kHz and are always there.
    if db.len() < 1024 || hz > 1000.0 || (low < 108e6 && low + span > 87.5e6) {
        return None;
    }
    let over = above(db);
    // One value per kHz: the best average over 3 kHz close by, so that lines may be a little off.
    let w = ((3000.0 / hz) as usize).max(1);
    let smooth: Vec<f32> = over.iter().map(|v| v.clamp(-6.0, 12.0)).collect::<Vec<_>>().windows(w).map(mean).collect();
    let cells = (span / 1e3) as usize;
    let cell: Vec<f32> = (0..cells)
        .map(|c| {
            let at = |k: f64| (((c as f64 + k) * 1e3 / hz - w as f64 / 2.0).max(0.0) as usize).min(smooth.len() - 1);
            smooth[at(-0.5)..=at(1.5)].iter().copied().fold(-9.0, f32::max)
        })
        .collect();
    let edge = 6.0;
    let room = cells as f64 - 2.0 * edge;
    // (distance, first, weakest line) in kHz
    let mut best: Vec<(f64, f64, f32)> = vec![];
    let mut d = CLOSEST / 1e3;
    while room / d >= TEETH as f64 {
        let lines = room / d;
        let mut top = (d, 0.0, FAINT);
        for a in 0..d as usize {
            let (mut worst, mut missing, mut p) = (f32::MAX, 0, edge + a as f64);
            // Many lines may lose one to a station next to them.
            while p < cells as f64 - edge {
                let v = cell[p as usize];
                if v > top.2 { worst = worst.min(v) } else { missing += 1 }
                if missing > (lines / 8.0) as usize {
                    break;
                }
                p += d;
            }
            if p >= cells as f64 - edge && worst > top.2 && worst < f32::MAX {
                top = (d, edge + a as f64, worst);
            }
        }
        if top.2 > FAINT {
            best.push(top);
        }
        d += 2.0 / lines;
    }
    let most = best.iter().map(|b| b.2).fold(0.0, f32::max);
    // Every second line of a comb is a comb as well; the closest distance is the true one.
    let near = best.iter().find(|b| b.2 > most * 0.75)?.0;
    let (d, a, _) = *best.iter().filter(|b| (b.0 - near).abs() < near * 0.02).max_by(|a, b| a.2.total_cmp(&b.2))?;
    // The exact place of every line, then a straight line through them.
    let at: Vec<(f64, f64)> = (0..)
        .map(|k| (k as f64, a + k as f64 * d))
        .take_while(|p| p.1 < cells as f64 - edge)
        .map(|(k, p)| {
            // Centre of power, moved until the window sits on the line.
            let (mut x, r) = ((p + 0.5) * 1e3 / hz, REACH / hz);
            for _ in 0..6 {
                let (mut s, mut m) = (0.0, 0.0);
                for (j, v) in over.iter().enumerate().take((x + r) as usize).skip((x - r).max(0.0) as usize) {
                    let v = (v - 3.0).clamp(0.0, 9.0) as f64;
                    s += v;
                    m += v * (j as f64 + 0.5);
                }
                if s > 0.0 {
                    x = m / s;
                }
            }
            (k, low + x * hz)
        })
        .collect();
    let n = at.len() as f64;
    let (mk, mf) = (at.iter().map(|p| p.0).sum::<f64>() / n, at.iter().map(|p| p.1).sum::<f64>() / n);
    let every = at.iter().map(|p| (p.0 - mk) * (p.1 - mf)).sum::<f64>() / at.iter().map(|p| (p.0 - mk).powi(2)).sum::<f64>();
    let first = mf - mk * every;
    // Services keep to their raster, electronics do not know it.
    let on = |raster: f64| at.iter().all(|p| { let f = first + p.0 * every; (f - (f / raster).round() * raster).abs() < 300.0 });
    if on(5e3) || on(6.25e3) {
        return None;
    }
    let mut c = Comb { every, first, level: 0.0, peak: 0.0, over, low, hz };
    let s: Vec<(f32, f32)> = at.iter().map(|p| c.strength(first + p.0 * every)).collect();
    // Between the lines it has to be quiet, otherwise this is just a busy band.
    let between = median(at.iter().map(|p| mean(c.part(first + (p.0 + 0.5) * every, 3000.0))).collect());
    (c.level, c.peak) = (median(s.iter().map(|v| v.0).collect()), median(s.iter().map(|v| v.1).collect()));
    (between < c.level / 2.0).then_some(c)
}

/// 100BASE-TX sends 125 million symbols per second, scrambled with a sequence of 2047; its idle pattern
/// leaves every second multiple of a quarter of 125 MHz / 2047.
pub const ETHERNET: f64 = 125e6 / 2047.0 / 2.0;
/// The number of thin lines that fit to idle Fast Ethernet.
pub fn ethernet(db: &[f32], center: f64, span: f64) -> Option<usize> {
    let (hz, low) = (span / db.len().max(1) as f64, center - span / 2.0);
    if db.len() < 1024 || hz > 500.0 {
        return None;
    }
    let r = above(db);
    let lines: Vec<f64> = (2..r.len() - 2)
        .filter(|&i| r[i] > 6.0 && r[i] >= r[i - 1] && r[i] > r[i + 1] && r[i] - r[i - 2].max(r[i + 2]) > 3.0)
        .map(|i| low + (i as f64 + 0.5) * hz)
        .filter(|f| (f - center).abs() > 1000.0)
        .collect();
    // The clocks of receiver and network are a little off, by the same amount for all lines.
    let fits = lines
        .iter()
        .map(|a| lines.iter().filter(|b| { let d = (*b - a) / ETHERNET; (d - d.round()).abs() * ETHERNET < 300.0 }).count())
        .max()?;
    (fits >= 6 && fits * 5 >= lines.len() * 2).then_some(fits)
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Wide lines at equal distances: a switching power supply or converter.
    Switching,
    /// The idle pattern of a network cable.
    Ethernet,
    /// The noise itself goes up and down.
    Humps,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Place {
    pub from: f64,
    pub to: f64,
    pub db: f32,
    pub last: i64,
}
/// Something that disturbs the reception, as it was found over time.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Source {
    pub kind: Kind,
    pub antenna: Option<String>,
    /// Distance of the lines in Hz.
    pub every: Option<f64>,
    /// The lines move: their source has no crystal.
    pub wanders: bool,
    pub first: i64,
    pub last: i64,
    pub places: Vec<Place>,
}
const KEY: &str = "interference";
const KEEP_MS: i64 = 30 * 86_400_000;

pub fn known(db: &Db) -> Vec<Source> {
    let mut v: Vec<Source> = db.get(KEY).unwrap_or_default();
    v.retain(|s| now_ms() - s.last < KEEP_MS);
    v
}
pub fn forget(db: &Db) -> anyhow::Result<()> {
    db.set(KEY, &Vec::<Source>::new())
}
fn learn(v: &mut Vec<Source>, n: Source) {
    let same = |s: &&mut Source| s.kind == n.kind && s.antenna == n.antenna && match (s.every, n.every) {
        (Some(a), Some(b)) => (a - b).abs() < a * if n.kind == Kind::Humps { 0.15 } else { 0.015 },
        (a, b) => a.is_none() == b.is_none(),
    };
    let Some(s) = v.iter_mut().find(same) else {
        v.push(n);
        v.sort_by_key(|s| -s.last);
        return v.truncate(30);
    };
    (s.last, s.every) = (n.last, n.every);
    s.wanders |= n.wanders;
    for p in n.places {
        // The same view again, or one that is mostly the same.
        match s.places.iter_mut().find(|o| (o.from + o.to - p.from - p.to).abs() < p.to - p.from) {
            Some(o) => *o = p,
            None => s.places.push(p),
        }
    }
    s.places.sort_by_key(|p| -p.last);
    s.places.truncate(12);
    s.places.sort_by(|a, b| a.from.total_cmp(&b.from));
}

/// Watches one position of the receiver. Only what stays is interference.
#[derive(Default)]
pub struct Watch {
    looks: u32,
    combs: Vec<(f64, f64)>,
    ethernet: u32,
    lines: u32,
    humps: u32,
    ripple: Option<Ripple>,
    level: f32,
    comb: Option<(Comb, u32)>,
    saved: Option<u32>,
}
/// Measurements, one per second, before something is written down.
const SURE: u32 = 20;
const SAVE_EVERY: u32 = 60;
impl Watch {
    /// Feed one measurement; says which comb is there at the moment.
    pub fn look(&mut self, db: &[f32], center: f64, span: f64, ripple: Option<&Ripple>) -> Option<&Comb> {
        self.looks += 1;
        if let Some(c) = comb(db, center, span) {
            // A comb with another distance starts anew.
            if self.combs.last().is_some_and(|l| (l.0 - c.every).abs() > c.every * 0.015) {
                self.combs.clear();
            }
            self.combs.push((c.every, (c.first / c.every).fract() * c.every));
            if self.combs.len() > 200 {
                self.combs.drain(..100);
            }
            self.level = c.level;
            self.comb = Some((c, self.looks));
        }
        if let Some(n) = ethernet(db, center, span) {
            self.ethernet += 1;
            self.lines = n as u32;
        }
        if let Some(r) = ripple {
            self.humps += 1;
            self.ripple = Some(r.clone());
        }
        let now = self.looks;
        self.comb.as_ref().filter(|c| now - c.1 < 5 && self.combs.len() >= 4).map(|c| &c.0)
    }
    /// What is certain by now, about once a minute.
    fn found(&self, antenna: Option<String>, from: f64, to: f64, now: i64) -> Vec<Source> {
        let half = |n: u32| n >= SURE && n * 2 >= self.looks;
        let make = |kind, every, wanders, db| Source { kind, antenna: antenna.clone(), every, wanders, first: now, last: now, places: vec![Place { from, to, db, last: now }] };
        let mut out = vec![];
        if self.combs.len() as u32 >= SURE && (self.combs.len() >= 100 || half(self.combs.len() as u32)) {
            let mut d: Vec<f64> = self.combs.iter().map(|c| c.0).collect();
            d.sort_by(f64::total_cmp);
            let mut p: Vec<f64> = self.combs.iter().map(|c| c.1).collect();
            p.sort_by(f64::total_cmp);
            out.push(make(Kind::Switching, Some(d[d.len() / 2]), p[p.len() * 9 / 10] - p[p.len() / 10] > 300.0, self.level));
        }
        if half(self.ethernet) {
            out.push(make(Kind::Ethernet, Some(ETHERNET), false, self.lines as f32));
        }
        // Without a regular distance it may as well be busy traffic or the edge of a filter.
        if let Some(r) = self.ripple.as_ref().filter(|r| r.every.is_some() && half(self.humps)) {
            out.push(make(Kind::Humps, r.every, false, r.db));
        }
        out
    }
    pub fn save(&mut self, db: &Db, antenna: Option<String>, center: f64, span: f64) {
        if self.looks < SURE || self.saved.is_some_and(|s| self.looks - s < SAVE_EVERY) {
            return;
        }
        let new = self.found(antenna, center - span / 2.0, center + span / 2.0, now_ms());
        if new.is_empty() {
            return;
        }
        self.saved = Some(self.looks);
        let mut v = known(db);
        new.into_iter().for_each(|n| learn(&mut v, n));
        if let Err(e) = db.set(KEY, &v) {
            tracing::warn!("interference: {e:#}");
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use rand::{Rng, SeedableRng};

    const SPAN: f64 = 1.536e6;
    const MID: f64 = 26.99e6;
    /// Noise with (place, width, level above it).
    pub fn spectrum(seed: u64, center: f64, lines: &[(f64, f64, f32)]) -> Vec<f32> {
        let mut r = rand::rngs::StdRng::seed_from_u64(seed);
        (0..6144)
            .map(|i| {
                let f = center - SPAN / 2.0 + (i as f64 + 0.5) * 250.0;
                let top = lines.iter().filter(|l| (l.0 - f).abs() <= (l.1 / 2.0).max(125.0)).map(|l| l.2).fold(0.0, f32::max);
                -110.0 + top + r.gen_range(-2.5..2.5)
            })
            .collect()
    }
    pub fn supply(shift: f64) -> Vec<(f64, f64, f32)> {
        (106..=111).map(|k| (k as f64 * (249.2e3 + shift / 108.0), 5000.0, 10.0)).collect()
    }

    #[test]
    fn a_switching_supply_is_found_while_it_wanders() {
        let mut w = Watch::default();
        for i in 0..30 {
            let db = spectrum(i, MID, &supply((i as f64 / 5.0).sin() * 1500.0));
            let c = comb(&db, MID, SPAN).expect("comb");
            assert!((c.every - 249.2e3).abs() < 600.0, "{}", c.every);
            assert!(c.covers(106.0 * 249.2e3) && !c.covers(27.0e6));
            w.look(&db, MID, SPAN, None);
        }
        let s = w.found(None, 0.0, 1.0, 0);
        assert_eq!((s.len(), s[0].kind, s[0].wanders), (1, Kind::Switching, true), "{s:?}");
    }
    #[test]
    fn a_station_on_a_line_is_heard() {
        let mut l = supply(0.0);
        l.push((27.16e6, 7000.0, 20.0));
        let c = comb(&spectrum(1, MID, &l), MID, SPAN).unwrap();
        assert!(!c.covers(27.16e6) && c.covers(107.0 * 249.2e3));
    }
    #[test]
    fn stations_and_noise_are_no_comb() {
        for seed in 0..60 {
            assert!(comb(&spectrum(seed, MID, &[]), MID, SPAN).is_none());
            let mut r = rand::rngs::StdRng::seed_from_u64(seed);
            // Conversations on the channels of 10 kHz, and stations spread over an air band.
            let cb: Vec<_> = (0..12).map(|_| (26.565e6 + r.gen_range(0..84) as f64 * 1e4, 7000.0, 15.0)).collect();
            assert!(comb(&spectrum(seed, MID, &cb), MID, SPAN).is_none(), "{cb:?}");
            let air: Vec<_> = (0..12).map(|_| (120e6 + r.gen_range(-60..60) as f64 * 12.5e3, 7000.0, 15.0)).collect();
            assert!(comb(&spectrum(seed, 120e6, &air), 120e6, SPAN).is_none(), "{air:?}");
        }
        let every: Vec<_> = (-7..=7).map(|k| (120e6 + k as f64 * 1e5, 7000.0, 15.0)).collect();
        assert!(comb(&spectrum(1, 120e6, &every), 120e6, SPAN).is_none(), "a raster of services");
    }
    #[test]
    fn idle_network_is_found() {
        // Many places stay empty, clocks are 45 ppm off.
        let l: Vec<_> = [1723, 1735, 1739, 1743, 1747, 1759, 1777, 1779, 1783, 1791, 1795, 1815].iter().map(|n| (*n as f64 * ETHERNET / 2.0 * (1.0 - 45e-6), 0.0, 14.0)).collect();
        assert_eq!(ethernet(&spectrum(1, MID, &l), MID, SPAN), Some(12));
        let mut r = rand::rngs::StdRng::seed_from_u64(1);
        for seed in 0..60 {
            let l: Vec<_> = (0..15).map(|_| (MID + r.gen_range(-700e3..700e3), 0.0, 14.0)).collect();
            assert_eq!(ethernet(&spectrum(seed, MID, &l), MID, SPAN), None);
        }
    }
    #[test]
    fn findings_come_together() {
        let s = |every: f64, from: f64, last: i64| Source { kind: Kind::Switching, antenna: Some("A".into()), every: Some(every), wanders: true, first: last, last, places: vec![Place { from, to: from + 1.5e6, db: 9.0, last }] };
        let mut v = vec![];
        learn(&mut v, s(249.2e3, 26e6, 1));
        learn(&mut v, s(249.9e3, 26.1e6, 2));
        learn(&mut v, s(249.0e3, 7e6, 3));
        learn(&mut v, s(320e3, 7e6, 4));
        assert_eq!((v.len(), v.iter().map(|s| s.places.len()).max()), (2, Some(2)), "{v:?}");
        assert_eq!(v.iter().find(|s| s.places.len() == 2).unwrap().first, 1);
    }
}
