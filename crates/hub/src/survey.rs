//! Learns the names of FM stations inside the received range from RDS, a few at a time, while someone uses
//! the receiver. It never tunes by itself.
use crate::{now_ms, station::Settings, App};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

const BAND: std::ops::RangeInclusive<f64> = 87.5e6..=108e6;
/// Stations at once. Each needs its own channel and decoder.
const PARALLEL: usize = 3;
/// A good signal gives its name within three seconds.
const PATIENCE_MS: i64 = 12_000;
/// Names rarely change, and most weak stations stay weak.
const AGAIN_MS: i64 = 24 * 3_600_000;
const RETRY_MS: i64 = 15 * 60_000;

/// Broadcast stations on the 100 kHz grid: frequency and dB above the noise.
pub fn stations(db: &[f32], noise: &[f32], center: f64, span: f64) -> Vec<(f64, f32)> {
    const GRID: f64 = 100e3;
    let (low, high, hz) = (center - span / 2.0, center + span / 2.0, span / db.len().max(1) as f64);
    if hz > 10e3 || high < *BAND.start() || low > *BAND.end() {
        return vec![];
    }
    // Power and noise within 30 kHz of a frequency.
    let power = |f: f64| {
        let (a, b) = (((f - 30e3 - low) / hz).round(), ((f + 30e3 - low) / hz).round());
        if a < 0.0 || b > db.len() as f64 {
            return None;
        }
        let mean = |v: &[f32]| 10.0 * (v.iter().map(|x| 10f32.powf(x / 10.0)).sum::<f32>() / v.len() as f32).log10();
        Some((mean(&db[a as usize..b as usize]), mean(&noise[a as usize..b as usize])))
    };
    let first = (low.max(*BAND.start()) / GRID).ceil() as i64;
    let last = (high.min(*BAND.end()) / GRID).floor() as i64;
    (first..=last)
        .filter_map(|i| {
            let f = i as f64 * GRID;
            let (p, n) = power(f)?;
            // The edge of a strong station is as strong as a weak one, but it falls to one side. Neighbours
            // out of range count as unknown.
            let side = |d: f64| power(f + d).map_or(f32::MIN, |x| x.0);
            (p - n > 12.0 && p > side(-GRID) + 1.5 && p > side(GRID) + 1.5).then_some((f, p - n))
        })
        .collect()
}

/// Which stations to listen to next, strongest first.
fn next(found: &[(f64, f32)], running: &HashMap<i64, i64>, tried: &HashMap<i64, i64>, known: &HashMap<i64, i64>, now: i64) -> Vec<i64> {
    let mut v: Vec<_> = found
        .iter()
        .map(|(f, snr)| ((f / 1e3).round() as i64, *snr))
        .filter(|(k, _)| !running.contains_key(k) && tried.get(k).is_none_or(|t| now - t > RETRY_MS) && known.get(k).is_none_or(|t| now - t > AGAIN_MS))
        .collect();
    v.sort_by(|a, b| b.1.total_cmp(&a.1));
    v.into_iter().map(|x| x.0).take(PARALLEL - running.len().min(PARALLEL)).collect()
}

/// Go on with a station until its name is there. Weak ones drop out of single measurements, which is no reason to give up.
fn keep(khz: i64, since: i64, named: Option<i64>, range: (f64, f64), now: i64) -> bool {
    now - since < PATIENCE_MS && named.is_none_or(|t| t < since) && (range.0..=range.1).contains(&(khz as f64 * 1e3))
}

pub fn start(app: Arc<App>) {
    tokio::spawn(async move {
        // Start times by kHz.
        let (mut running, mut tried) = (HashMap::<i64, i64>::new(), HashMap::<i64, i64>::new());
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let (found, range) = app.signals.get().map(|r| r.borrow()).map_or_else(Default::default, |r| (r.fm.clone(), r.floor.range()));
            if found.is_empty() && running.is_empty() {
                continue;
            }
            let now = now_ms();
            // Only entries with a name count.
            let known: HashMap<i64, i64> = crate::events::radio(&app.db).unwrap_or_default().into_iter().filter(|r| !r.name.is_empty()).map(|r| ((r.freq / 1e3).round() as i64, r.last)).collect();
            let before = running.len();
            running.retain(|k, t| keep(*k, *t, known.get(k).copied(), range, now));
            let mut changed = running.len() != before;
            if Settings::load(&app.db).auto_decode {
                for k in next(&found, &running, &tried, &known, now) {
                    running.insert(k, now);
                    tried.insert(k, now);
                    changed = true;
                }
            }
            if changed {
                app.decoders.survey("rds", running.keys().map(|k| k * 1000).collect());
            }
            let left = running.len() + found.iter().map(|f| (f.0 / 1e3).round() as i64).filter(|k| !running.contains_key(k) && !tried.contains_key(k) && known.get(k).is_none_or(|t| now - t > AGAIN_MS)).count();
            app.survey_left.store(left, std::sync::atomic::Ordering::Relaxed);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_stations_on_the_grid() {
        // 2 MHz in steps of 250 Hz around 98 MHz: a strong one, its weaker neighbour 300 kHz away, a weak one and a thin carrier.
        let (c, span, n) = (98e6, 2e6, 8000);
        let mut db = vec![-100f32; n];
        for (f, level, half) in [(97.5e6, -40.0, 90e3), (97.8e6, -55.0, 90e3), (98.6e6, -80.0, 70e3), (98.2e6, -70.0, 300.0)] {
            for (i, x) in db.iter_mut().enumerate() {
                let d = ((c - span / 2.0 + i as f64 * 250.0 - f) / half).abs() as f32;
                if d < 1.0 {
                    *x = x.max(level - 25.0 * d * d);
                }
            }
        }
        let v: Vec<f64> = stations(&db, &vec![-100.0; n], c, span).iter().map(|x| x.0).filter(|f| *f != 98.2e6).collect();
        assert_eq!(v, [97.5e6, 97.8e6, 98.6e6]);
        assert!(stations(&db, &vec![-100.0; n], 145e6, span).is_empty());
    }
    #[test]
    fn stays_until_there_is_a_name() {
        let range = (95e6, 97e6);
        assert!(keep(96_500, 1000, None, range, 9000) && keep(96_500, 1000, Some(500), range, 9000));
        assert!(!keep(96_500, 1000, Some(5000), range, 9000) && !keep(96_500, 1000, None, range, 1000 + PATIENCE_MS) && !keep(98_500, 1000, None, range, 9000));
    }
    #[test]
    fn takes_turns() {
        let found = [(90e6, 10.0), (91e6, 40.0), (92e6, 30.0), (93e6, 20.0), (94e6, 50.0)];
        let h = |v: &[(i64, i64)]| v.iter().copied().collect::<HashMap<_, _>>();
        let now = 10 * AGAIN_MS;
        assert_eq!(next(&found, &h(&[]), &h(&[]), &h(&[(94_000, now - 1000)]), now), [91_000, 92_000, 93_000]);
        assert_eq!(next(&found, &h(&[(91_000, now)]), &h(&[(91_000, now), (92_000, now - 60_000)]), &h(&[(94_000, now - 2 * AGAIN_MS)]), now), [94_000, 93_000]);
    }
}
