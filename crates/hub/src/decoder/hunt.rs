//! Decoders that search: they have no fixed frequency but run on the signals found in their range.
use super::manifest::Hunt;
use crate::signals::Signal;

/// One that was readable and no longer is gets this long before others have their turn. For the first message see `Hunt`.
const PATIENCE_MS: i64 = 180_000;
/// After that it is left alone for a while.
const REST_MS: i64 = 600_000;
/// Balloons rise behind houses and repeaters pause between two talks.
const GONE_MS: i64 = 90_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub freq: i64,
    since: i64,
    /// When the signal was there, or a message arrived.
    seen: i64,
    /// Last message.
    good: Option<i64>,
}
/// The places of one decoder.
#[derive(Default)]
pub struct Places {
    pub now: Vec<Place>,
    rest: Vec<(i64, i64)>,
}
impl Places {
    /// The antenna has changed: what could not be read may be readable now.
    pub fn retry(&mut self) {
        self.rest.clear();
        self.now.retain(|p| p.good.is_some());
    }
    /// `news` tells when the decoder had its last message on a frequency, `taken` where others of its
    /// kind are already successful. Returns whether something changed.
    pub fn update(&mut self, h: &Hunt, signals: &[Signal], taken: &[f64], news: impl Fn(i64) -> Option<i64>, now: i64) -> bool {
        let near = |a: i64, b: f64| (a as f64 - b).abs() < h.apart;
        let before: Vec<i64> = self.now.iter().map(|p| p.freq).collect();
        for p in &mut self.now {
            if let Some(t) = news(p.freq) {
                p.good = p.good.max(Some(t));
                p.seen = p.seen.max(t);
            }
            if signals.iter().any(|s| s.active && near(p.freq, s.center)) {
                p.seen = now;
            }
        }
        self.rest.retain(|r| r.1 > now);
        let rest = &mut self.rest;
        self.now.retain(|p| {
            let tired = now - p.good.unwrap_or(p.since).max(p.since) > if p.good.is_some() { PATIENCE_MS } else { h.patience as i64 * 1000 };
            if tired {
                rest.push((p.freq, now + REST_MS));
            }
            !tired && now - p.seen < GONE_MS && !taken.iter().any(|t| near(p.freq, *t))
        });
        let mut new: Vec<&Signal> = signals.iter().filter(|s| s.active && h.fits(s.center, s.high - s.low)).collect();
        // Lines of interference come last.
        new.sort_by(|a, b| a.noise.cmp(&b.noise).then(b.snr.total_cmp(&a.snr)));
        for s in new {
            if self.now.len() >= h.most {
                break;
            }
            let known = self.now.iter().map(|p| p.freq).chain(self.rest.iter().map(|r| r.0)).any(|f| near(f, s.center)) || taken.iter().any(|t| (t - s.center).abs() < h.apart);
            if !known {
                self.now.push(Place { freq: (s.center / 100.0).round() as i64 * 100, since: now, seen: now, good: None });
            }
        }
        before != self.now.iter().map(|p| p.freq).collect::<Vec<_>>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn signal(center: f64, width: f64, snr: f32) -> Signal {
        Signal { id: 0, active: true, noise: false, seen: 9, low: center - width / 2.0, high: center + width / 2.0, peak: center, center, snr, since: 0, last: 0 }
    }
    fn hunt() -> Hunt {
        Hunt { ranges: vec![(400.05e6, 406e6)], width: (1500.0, 30e3), most: 2, apart: 8000.0, patience: 180 }
    }
    fn at(p: &Places) -> Vec<i64> {
        p.now.iter().map(|p| p.freq).collect()
    }
    #[test]
    fn strongest_first_and_only_what_fits() {
        let (mut p, h) = (Places::default(), hunt());
        let v = [signal(402.7e6, 5e3, 10.0), signal(405.3e6, 5e3, 30.0), signal(403.9e6, 5e3, 20.0), signal(404.5e6, 500.0, 40.0), signal(399e6, 5e3, 50.0)];
        assert!(p.update(&h, &v, &[], |_| None, 0));
        assert_eq!(at(&p), [405_300_000, 403_900_000]);
        // A drift does not start the decoder again.
        assert!(!p.update(&h, &[signal(405.3021e6, 5e3, 30.0), v[2].clone()], &[], |_| None, 1000));
        // Somebody else reads it already.
        assert!(p.update(&h, &v, &[405.3e6], |_| None, 2000));
        assert_eq!(at(&p), [403_900_000, 402_700_000]);
    }
    #[test]
    fn teletype_gets_its_turn_between_the_others_of_a_busy_band() {
        #[derive(serde::Deserialize)]
        struct File { hunt: Hunt }
        let h = toml::from_str::<File>(include_str!("../../../../plugins/rtty-hunt.toml")).unwrap().hunt;
        let mut p = Places::default();
        // JS8, FT4 and WSPR work next door.
        let taken = [14_078_000.0, 14_080_000.0, 14_095_600.0];
        let v = [signal(14.0815e6, 2.5e3, 30.0), signal(14.0862e6, 250.0, 25.0), signal(14.0885e6, 250.0, 20.0), Signal { noise: true, ..signal(14.0935e6, 250.0, 40.0) }, signal(14.0901e6, 500.0, 12.0)];
        p.update(&h, &v, &taken, |_| None, 0);
        assert_eq!(at(&p), [14_086_200, 14_088_500]);
        p.update(&h, &v, &taken, |_| None, 61_000);
        assert_eq!(at(&p)[0], 14_090_100);
        p.update(&h, &v, &taken, |f| (f == 14_090_100).then_some(100_000), 130_000);
        assert!(at(&p).contains(&14_090_100), "what can be read stays");
        for (dial, width) in [(7_047_500.0, 3e3), (7_040_000.0, 200.0), (14_080_000.0, 3e3), (14_097_000.0, 200.0), (3_578_000.0, 3e3), (21_078_000.0, 3e3), (21_096_000.0, 200.0), (28_078_000.0, 3e3)] {
            assert!(!h.within(dial + 1.0, dial + width), "{dial} belongs to FT4, JS8 or WSPR");
        }
    }
    #[test]
    fn another_antenna_is_a_new_chance() {
        let (mut p, h) = (Places::default(), Hunt { most: 1, ..hunt() });
        let v = [signal(402.0e6, 5e3, 30.0)];
        p.update(&h, &v, &[], |_| None, 0);
        p.update(&h, &v, &[], |_| None, PATIENCE_MS + 1);
        assert!(!p.update(&h, &v, &[], |_| None, PATIENCE_MS + 2), "left alone for a while");
        p.retry();
        assert!(p.update(&h, &v, &[], |_| None, PATIENCE_MS + 3));
        assert_eq!(at(&p), [402_000_000]);
    }
    #[test]
    fn unreadable_signals_make_room_and_readable_ones_stay() {
        let (mut p, h) = (Places::default(), Hunt { most: 1, ..hunt() });
        let v = [signal(402.0e6, 5e3, 30.0), signal(405.3e6, 5e3, 10.0)];
        p.update(&h, &v, &[], |_| None, 0);
        assert_eq!(at(&p), [402_000_000]);
        assert!(p.update(&h, &v, &[], |_| None, PATIENCE_MS + 1));
        assert_eq!(at(&p), [405_300_000]);
        for t in (PATIENCE_MS + 1..PATIENCE_MS * 4).step_by(60_000) {
            p.update(&h, &v, &[], |_| Some(t - 1000), t);
            assert_eq!(at(&p), [405_300_000]);
        }
        // Still readable, although it no longer stands out.
        let t = PATIENCE_MS * 4;
        assert!(!p.update(&h, &[], &[], |_| Some(t - 1000), t));
        assert!(p.update(&h, &[], &[], |_| None, t + GONE_MS));
        assert!(p.now.is_empty());
    }
}
