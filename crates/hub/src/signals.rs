//! Finds signals above the noise in the received span.
use crate::{now_ms, App};
use sdrdeck_proto::u8_to_db;
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Signal {
    /// Stays the same as long as the signal is followed.
    pub id: u64,
    /// Heard at this moment; otherwise in a pause or gone for a short while.
    pub active: bool,
    /// Only a line of interference from electronics nearby.
    pub noise: bool,
    /// Number of measurements that contained it.
    #[serde(skip)]
    pub seen: u32,
    /// Hz
    pub low: f64,
    pub high: f64,
    /// Strongest point, the carrier for AM.
    pub peak: f64,
    /// Centre of power, the dial frequency for FM.
    pub center: f64,
    /// dB above the noise around it.
    pub snr: f32,
    /// Milliseconds since 1970.
    pub since: i64,
    pub last: i64,
}

/// Noise per spectrum line.
#[derive(Clone, Debug, Default)]
pub struct Floor {
    low: f64,
    step: f64,
    db: Vec<f32>,
}
impl Floor {
    /// Lowest and highest frequency.
    pub fn range(&self) -> (f64, f64) {
        (self.low, self.low + self.step * self.db.len() as f64)
    }
    /// Points are drawn from lines of this width.
    const LINE_HZ: f64 = 40.0;
    /// Window (-1.8 dB), drawing (about -1 dB) and the low percentile (about +1 dB) together.
    const BIAS_DB: f32 = -2.0;
    /// Noise power in a passband in dBFS.
    pub fn power(&self, low: f64, high: f64) -> Option<f32> {
        let i = ((low + high) / 2.0 - self.low) / self.step;
        let d = *self.db.get(if i >= 0.0 { i as usize } else { return None })?;
        Some(d + Self::BIAS_DB + 10.0 * ((high - low) / Self::LINE_HZ).log10() as f32)
    }
}

const THRESHOLD: f32 = 9.0;
const MERGE_HZ: f64 = 1000.0;
/// Shown as gone after this time, forgotten after the longer one.
const PAUSE_MS: i64 = 6000;
const FORGET_MS: i64 = 90_000;
/// Short crackles never appear: that many measurements (one per second) are needed first.
const CONFIRM: u32 = 4;
const MAX: usize = 60;

/// Local noise level: a low percentile in each of several sections, interpolated in between.
fn noise(db: &[f32]) -> Vec<f32> {
    let sections = 24.min(db.len() / 16).max(1);
    let n = db.len() / sections;
    let v: Vec<f32> = (0..sections)
        .map(|s| {
            let mut x = db[s * n..if s + 1 == sections { db.len() } else { (s + 1) * n }].to_vec();
            let k = x.len() / 5;
            *x.select_nth_unstable_by(k, f32::total_cmp).1
        })
        .collect();
    // Sections filled by one wide signal stand out from the rest; there the search goes further.
    let mut sorted = v.clone();
    sorted.sort_by(f32::total_cmp);
    let quiet = sorted[sections / 5];
    let low: Vec<f32> = (0..sections)
        .map(|i| {
            let reach = if v[i] > quiet + 12.0 { 4 } else { 1 };
            v[i.saturating_sub(reach)..(i + reach + 1).min(sections)].iter().copied().fold(f32::MAX, f32::min)
        })
        .collect();
    (0..db.len())
        .map(|i| {
            let p = (i as f32 / n as f32 - 0.5).clamp(0.0, sections as f32 - 1.0);
            let (a, t) = (p as usize, p.fract());
            low[a] * (1.0 - t) + low[(a + 1).min(sections - 1)] * t
        })
        .collect()
}

/// What one measurement of the span says.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Report {
    pub signals: Vec<Signal>,
    pub ripple: Option<Ripple>,
    /// Broadcast stations in the FM band: frequency and dB above the noise.
    pub fm: Vec<(f64, f32)>,
    #[serde(skip)]
    pub floor: Floor,
}
/// A noise level that goes up and down over the span. Real noise is level; humps come from electronics nearby.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Ripple {
    /// Difference between the noisy and the quiet parts in dB.
    pub db: f32,
    /// Distance of the humps in Hz, if they are regular.
    pub every: Option<f64>,
}
/// Ordinary spans measure below 2 dB, a disturbed antenna 5 dB and more.
const RIPPLE_DB: f32 = 4.0;

/// The low percentile ignores signals as long as they do not fill most of a section.
fn floors(db: &[f32], sections: usize) -> Vec<f32> {
    let n = db.len() / sections;
    (0..sections)
        .map(|s| {
            let mut x = db[s * n..(s + 1) * n].to_vec();
            let k = n / 5;
            *x.select_nth_unstable_by(k, f32::total_cmp).1
        })
        .collect()
}
/// Removes the mean and an even slope, which antennas and filters cause.
fn level(mut v: Vec<f32>) -> Vec<f32> {
    // Sections filled by a strong station must not tilt the line.
    let mut sorted = v.clone();
    sorted.sort_by(f32::total_cmp);
    let most = sorted[sorted.len() / 2] + 10.0;
    v.iter_mut().for_each(|x| *x = x.min(most));
    let (n, mid) = (v.len() as f32, (v.len() as f32 - 1.0) / 2.0);
    let mean = v.iter().sum::<f32>() / n;
    let (mut xy, mut xx) = (0.0, 0.0);
    for (i, y) in v.iter().enumerate() {
        let x = i as f32 - mid;
        xy += x * y;
        xx += x * x;
    }
    v.iter_mut().enumerate().for_each(|(i, y)| *y -= mean + xy / xx * (i as f32 - mid));
    v
}
fn ripple(db: &[f32], span: f64) -> Option<Ripple> {
    const FINE: usize = 120;
    if db.len() < FINE * 20 {
        return None;
    }
    let mut v = level(floors(db, 24));
    v.sort_by(f32::total_cmp);
    let size = v[21] - v[2];
    let f = level(floors(db, FINE));
    let ac = |l: usize| f.iter().zip(&f[l..]).map(|(a, b)| a * b).sum::<f32>() / (FINE - l) as f32;
    let all: Vec<f32> = (0..=FINE / 2).map(ac).collect();
    // The first clear repetition; later ones are its multiples.
    let top = all[6..].iter().copied().fold(0.0, f32::max);
    let every = (6..FINE / 2).find(|&l| all[l] > all[0] * 0.35 && all[l] > top * 0.8 && all[l] >= all[l - 1] && all[l] >= all[l + 1]);
    Some(Ripple { db: size, every: every.map(|l| l as f64 * span / FINE as f64) })
}
/// Short wave and FM radio are full of wide signals, so their floor says nothing about interference.
fn level_floor_expected(center: f64) -> bool {
    center > 30e6 && !(86e6..110e6).contains(&center)
}

/// `db` covers `span` Hz around `center`.
pub fn detect(db: &[f32], center: f64, span: f64, now: i64) -> Vec<Signal> {
    if db.len() < 16 {
        return vec![];
    }
    let floor = noise(db);
    let hz = span / db.len() as f64;
    let at = |i: f64| center - span / 2.0 + (i + 0.5) * hz;
    let gap = (MERGE_HZ / hz).ceil().max(1.0) as usize;
    let mut out: Vec<Signal> = vec![];
    let mut run: Option<(usize, usize)> = None;
    let mut close = |r: (usize, usize)| {
        let (mut sum, mut pos, mut best) = (0.0, 0.0, r.0);
        for i in r.0..=r.1 {
            let p = 10f64.powf(db[i] as f64 / 10.0);
            sum += p;
            pos += p * i as f64;
            if db[i] > db[best] {
                best = i;
            }
        }
        let (peak, width) = (at(best as f64), (r.1 - r.0 + 1) as f64 * hz);
        // Direct-conversion receivers have a spur exactly in the middle.
        if (peak - center).abs() < 2.0 * hz.max(500.0) && width < 4.0 * hz.max(1000.0) {
            return;
        }
        out.push(Signal { id: 0, active: true, noise: false, seen: 1, low: at(r.0 as f64) - hz / 2.0, high: at(r.1 as f64) + hz / 2.0, peak, center: at(pos / sum), snr: db[best] - floor[best], since: now, last: now });
    };
    for i in 0..db.len() {
        if db[i] - floor[i] < THRESHOLD {
            continue;
        }
        run = match run {
            Some((a, b)) if i - b <= gap => Some((a, i)),
            Some(r) => {
                close(r);
                Some((i, i))
            }
            None => Some((i, i)),
        };
    }
    if let Some(r) = run {
        close(r);
    }
    out.sort_by(|a, b| b.snr.total_cmp(&a.snr));
    out.truncate(MAX);
    out
}

/// Follow signals over time, so that a list of them stays calm: each keeps its identity through
/// pauses, its limits move slowly, and new ones have to last for a moment.
#[derive(Default)]
struct Tracker {
    known: Vec<Signal>,
    next: u64,
}
impl Tracker {
    fn update(&mut self, new: Vec<Signal>, now: i64) {
        let mut parts: Vec<Option<Signal>> = vec![None; self.known.len()];
        let mut fresh = vec![];
        for n in new {
            // The closest known signal that overlaps. Several pieces of one transmission join again.
            let hit = (0..self.known.len())
                .filter(|&i| {
                    let (o, gap) = (&self.known[i], MERGE_HZ / 2.0);
                    o.low - gap <= n.high && n.low - gap <= o.high
                })
                .min_by(|&a, &b| (self.known[a].center - n.center).abs().total_cmp(&(self.known[b].center - n.center).abs()));
            match hit {
                Some(i) => {
                    parts[i] = Some(match parts[i].take() {
                        Some(p) => {
                            let best = if p.snr >= n.snr { &p } else { &n };
                            Signal { low: p.low.min(n.low), high: p.high.max(n.high), ..best.clone() }
                        }
                        None => n,
                    })
                }
                None => fresh.push(n),
            }
        }
        for (o, p) in self.known.iter_mut().zip(parts) {
            if let Some(p) = p {
                let k = if o.seen < CONFIRM { 0.5 } else { 0.1 };
                for (a, b) in [(&mut o.low, p.low), (&mut o.high, p.high), (&mut o.peak, p.peak), (&mut o.center, p.center)] {
                    *a += (b - *a) * k;
                }
                o.snr += (p.snr - o.snr) * 0.3;
                o.seen += 1;
                o.last = now;
            }
            o.active = now - o.last < PAUSE_MS;
        }
        self.known.retain(|o| now - o.last < if o.seen < CONFIRM { PAUSE_MS / 2 } else { FORGET_MS });
        for mut f in fresh {
            self.next += 1;
            f.id = self.next;
            self.known.push(f);
        }
    }
    fn confirmed(&self) -> Vec<Signal> {
        self.known.iter().filter(|s| s.seen >= CONFIRM).cloned().collect()
    }
}

pub fn start(app: Arc<App>) -> watch::Receiver<Report> {
    let (tx, rx) = watch::channel(Report::default());
    tokio::spawn(async move {
        loop {
            // Without listeners or decoders that search nobody looks at the result, so save the processor time.
            let st = app.edge.status().borrow().clone();
            let (c, span) = (st.device.tuning.center.unwrap_or(0.0), st.device.usable_bandwidth);
            let wanted = || app.listeners.load(Ordering::Relaxed) > 0 || app.decoders.hunting(c - span / 2.0, c + span / 2.0);
            if !st.connected || !st.device.running || span <= 0.0 || !wanted() {
                tx.send_if_modified(|v| !std::mem::take(v).signals.is_empty());
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            let bins = (span / 250.0).clamp(512.0, 8192.0) as u32;
            let mut view = app.edge.view(c, span, bins, 4.0);
            let (mut mean, mut n) = (Vec::<f32>::new(), 0);
            let mut humps: Option<Ripple> = None;
            let mut watch = crate::interference::Watch::default();
            let mut tracker = Tracker { next: now_ms() as u64, ..Default::default() };
            while let Ok(Some(f)) = tokio::time::timeout(Duration::from_secs(3), view.rx.recv()).await {
                let d = app.edge.status().borrow().device.clone();
                if d.tuning.center != Some(c) || d.usable_bandwidth != span || d.tuning.antenna != st.device.tuning.antenna {
                    break;
                }
                if f.center != c || f.bins.len() != bins as usize {
                    continue;
                }
                if mean.is_empty() {
                    mean = f.bins.iter().map(|b| u8_to_db(*b)).collect();
                } else {
                    for (m, b) in mean.iter_mut().zip(&f.bins) {
                        *m += (u8_to_db(*b) - *m) * 0.3;
                    }
                }
                n += 1;
                if n % 4 == 0 && n >= 8 {
                    if !wanted() {
                        break;
                    }
                    let now = now_ms();
                    tracker.update(detect(&mean, c, span, now), now);
                    if let Some(r) = ripple(&mean, span).filter(|_| level_floor_expected(c)) {
                        let db = humps.as_ref().map_or(r.db, |h| h.db + (r.db - h.db) * 0.3);
                        humps = Some(Ripple { db, ..r });
                    }
                    let ripple = humps.clone().filter(|h| h.db >= RIPPLE_DB);
                    let mut signals = tracker.confirmed();
                    if let Some(comb) = watch.look(&mean, c, span, ripple.as_ref()) {
                        signals.iter_mut().for_each(|s| s.noise = comb.covers(s.center));
                    }
                    watch.save(&app.db, d.tuning.antenna.clone(), c, span);
                    app.decoders.found(&signals.iter().filter(|s| !s.noise).cloned().collect::<Vec<_>>(), now);
                    let level = noise(&mean);
                    let fm = crate::survey::stations(&mean, &level, c, span);
                    let floor = Floor { low: c - span / 2.0, step: span / bins as f64, db: level };
                    tx.send_replace(Report { floor, fm, signals, ripple });
                }
            }
            tx.send_replace(Report::default());
        }
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, SeedableRng};

    fn spectrum(signals: &[(usize, usize, f32)]) -> Vec<f32> {
        let mut r = rand::rngs::StdRng::seed_from_u64(3);
        let mut v: Vec<f32> = (0..6000).map(|i| -100.0 + i as f32 / 1000.0 + r.gen_range(-2.0..2.0)).collect();
        for &(a, b, l) in signals {
            v[a..=b].iter_mut().for_each(|x| *x = l + r.gen_range(-1.0..1.0));
        }
        v
    }
    // 6000 bins of 250 Hz
    const SPAN: f64 = 1.5e6;

    #[test]
    fn noise_alone_gives_nothing() {
        assert!(detect(&spectrum(&[]), 7e6, SPAN, 0).is_empty());
    }
    #[test]
    fn narrow_wide_and_centre() {
        // A carrier, an FM broadcast station filling several sections, and the centre spur.
        let s = detect(&spectrum(&[(1000, 1000, -60.0), (4000, 4800, -40.0), (3000, 3000, -30.0)]), 98e6, SPAN, 0);
        assert_eq!(s.len(), 2, "{s:?}");
        assert!((s[0].center - (98e6 - 750e3 + 4400.5 * 250.0)).abs() < 5e3 && (s[0].high - s[0].low - 200e3).abs() < 2e3, "{:?}", s[0]);
        assert!((s[1].peak - (98e6 - 750e3 + 1000.5 * 250.0)).abs() < 1.0 && s[1].snr > 30.0);
    }
    #[test]
    fn humps_in_the_noise() {
        let flat = ripple(&spectrum(&[(1000, 1400, -40.0), (4000, 4040, -50.0)]), SPAN).unwrap();
        assert!(flat.db < 2.5 && flat.every.is_none(), "{flat:?}");
        // Every 320 kHz, as measured at a station next to a ventilation plant.
        let mut v = spectrum(&[(2000, 2030, -50.0)]);
        v.iter_mut().enumerate().for_each(|(i, x)| *x += 4.0 * (1.0 + (i as f32 / 1280.0 * std::f32::consts::TAU).cos()));
        let r = ripple(&v, SPAN).unwrap();
        assert!(r.db > RIPPLE_DB && (r.every.unwrap() - 320e3).abs() < 15e3, "{r:?}");
        assert!(level_floor_expected(145e6) && !level_floor_expected(98e6) && !level_floor_expected(7e6));
    }
    #[test]
    fn list_stays_calm() {
        let mut t = Tracker::default();
        let at = |i: usize| detect(&spectrum(&[(i, i + 10, -60.0)]), 7e6, SPAN, 0);
        // A crackle is never shown.
        t.update(at(3500), 0);
        assert!(t.confirmed().is_empty());
        for s in 1..=6 {
            t.update(at(1000 + s % 3), s as i64 * 1000);
        }
        let a = t.confirmed();
        assert_eq!((a.len(), a[0].active), (1, true));
        // A pause keeps the entry and its identity.
        for s in 7..=20 {
            t.update(vec![], s * 1000);
        }
        let b = t.confirmed();
        assert_eq!((b.len(), b[0].id, b[0].active), (1, a[0].id, false));
        t.update(at(1001), 21_000);
        assert_eq!((t.confirmed()[0].id, t.confirmed()[0].active), (a[0].id, true));
        t.update(vec![], 200_000);
        assert!(t.confirmed().is_empty());
    }
}
