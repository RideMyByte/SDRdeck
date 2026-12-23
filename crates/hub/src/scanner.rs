//! Looks for conversations on the channels of one or more ranges.
//!
//! The whole received span is watched at once, so a band that fits into it needs no retuning at all.
//! This file only decides; the session in `listener.rs` moves the receiver and plays the sound.
use crate::{interference::{comb, Comb}, signals::{detect, Signal}};
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
pub struct Range {
    pub from: f64,
    pub to: f64,
    /// Channel spacing and a frequency that lies on a channel.
    pub step: f64,
    #[serde(default)]
    pub base: f64,
    pub mode: String,
}
impl Range {
    fn channel(&self, f: f64) -> f64 {
        self.base + ((f - self.base) / self.step).round() * self.step
    }
}

#[derive(Debug, PartialEq)]
pub enum Action {
    /// Move the centre of the receiver.
    Hop(f64),
    Hold { freq: f64, mode: String },
    Search,
}

#[derive(Debug)]
enum State {
    Search,
    Hold { freq: f64, last: i64 },
}

/// Thinner lines are carriers without speech or interference from electronics.
const MIN_WIDTH: f64 = 1500.0;
/// Frames averaged for one look, and looks per window before moving on.
const FRAMES: u32 = 3;
const LOOKS: u32 = 2;
const SNOOZE_MS: i64 = 15_000;
/// Lines of electronics are remembered for a moment, because they are not recognised in every look.
const COMB_MS: i64 = 6000;

pub struct Scanner {
    ranges: Vec<Range>,
    hang_ms: i64,
    locked: Vec<f64>,
    snoozed: Vec<(f64, i64)>,
    /// Channels with a signal but no speech, and how often that happened.
    dull: Vec<(f64, u32)>,
    usable: f64,
    /// Centres that together cover all ranges.
    windows: Vec<f64>,
    at: usize,
    state: State,
    /// The search continues above the last conversation, so that a busy channel does not hide others.
    after: f64,
    mean: Vec<f32>,
    frames: u32,
    looks: u32,
    /// Interference in the window received now, and when it was recognised.
    comb: Option<(Comb, i64)>,
}

/// Cover all ranges with as few positions of the receiver as a simple sweep finds.
fn windows(ranges: &[Range], usable: f64) -> Vec<f64> {
    let room = usable * 0.9;
    let mut out = vec![];
    let mut rest: Vec<(f64, f64, f64, f64)> = ranges.iter().map(|r| (r.from, r.to, r.step, r.base)).collect();
    rest.sort_by(|a, b| a.0.total_cmp(&b.0));
    while let Some(&(start, _, step, base)) = rest.first() {
        let end = rest.iter().filter(|r| r.0 < start + room).map(|r| r.1.min(start + room)).fold(start, f64::max);
        // Between two channels, because of the spur that many receivers have in the middle.
        out.push(base + (((start + end) / 2.0 - base) / step).floor() * step + step / 2.0);
        rest = rest.into_iter().filter(|r| r.1 > end).map(|r| (r.0.max(end), r.1, r.2, r.3)).collect();
        rest.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    out
}

impl Scanner {
    pub fn new(mut ranges: Vec<Range>, hang_s: f64, locked: Vec<f64>, usable: f64) -> Result<Self, &'static str> {
        let ok = |r: &Range| [r.from, r.to, r.step, r.base].iter().all(|v| v.is_finite()) && r.from >= 0.0 && r.from < r.to && r.step >= 5e3;
        if ranges.is_empty() || ranges.len() > 20 || !ranges.iter().all(ok) || usable < 100e3 {
            return Err("ranges");
        }
        ranges.sort_by(|a, b| a.from.total_cmp(&b.from));
        let w = windows(&ranges, usable);
        if w.len() > 200 {
            return Err("ranges");
        }
        let hang_ms = (hang_s.clamp(0.5, 30.0) * 1000.0) as i64;
        Ok(Self { ranges, hang_ms, locked, snoozed: vec![], dull: vec![], usable, windows: w, at: 0, state: State::Search, after: 0.0, mean: vec![], frames: 0, looks: 0, comb: None })
    }
    pub fn center(&self) -> f64 {
        self.windows[self.at]
    }
    pub fn windows(&self) -> usize {
        self.windows.len()
    }
    /// Another sample rate may leave less room. It only ever shrinks, so this comes to an end.
    pub fn resize(&mut self, usable: f64) -> bool {
        if usable >= self.usable || usable < 100e3 {
            return false;
        }
        let c = self.center();
        self.usable = usable;
        self.windows = windows(&self.ranges, usable);
        self.at = (0..self.windows.len()).min_by(|&a, &b| (self.windows[a] - c).abs().total_cmp(&(self.windows[b] - c).abs())).unwrap_or(0);
        self.reset();
        true
    }
    /// Forget what was measured, after the receiver moved.
    pub fn reset(&mut self) {
        self.mean.clear();
        self.comb = None;
        self.frames = 0;
        self.looks = 0;
    }
    /// Leave the current channel, for a while or for the whole scan.
    pub fn skip(&mut self, lock: bool, now: i64) -> Option<Action> {
        let State::Hold { freq, .. } = self.state else { return None };
        if lock { self.locked.push(freq) } else { self.snoozed.push((freq, now + SNOOZE_MS)) }
        Some(self.search(freq))
    }
    /// The current channel carries data, noise or an empty carrier. Come back later, each time after a longer pause.
    pub fn no_speech(&mut self, now: i64) -> Option<(f64, Action)> {
        let State::Hold { freq, .. } = self.state else { return None };
        let i = self.dull.iter().position(|d| d.0 == freq).unwrap_or_else(|| {
            self.dull.push((freq, 0));
            self.dull.len() - 1
        });
        let n = self.dull[i].1;
        self.dull[i].1 = (n + 1).min(2);
        self.snoozed.push((freq, now + (60_000 << (2 * n))));
        Some((freq, self.search(freq)))
    }
    fn search(&mut self, after: f64) -> Action {
        self.state = State::Search;
        self.after = after;
        self.frames = 0;
        self.looks = 0;
        Action::Search
    }
    /// Lines of a power supply are as wide as speech and wander from channel to channel.
    fn electronics(&mut self, center: f64, span: f64, now: i64) {
        match comb(&self.mean, center, span) {
            Some(c) => self.comb = Some((c, now)),
            None => self.comb = self.comb.take().filter(|c| now - c.1 < COMB_MS),
        }
    }
    fn covered(&self, f: f64) -> bool {
        self.comb.as_ref().is_some_and(|c| c.0.covers(f))
    }
    fn candidate(&self, s: &Signal) -> Option<(f64, &str)> {
        let r = self.ranges.iter().find(|r| s.center >= r.from - r.step / 2.0 && s.center <= r.to + r.step / 2.0)?;
        let (f, w) = (r.channel(s.center), s.high - s.low);
        let free = |v: f64| (v - f).abs() > r.step / 4.0;
        (w >= MIN_WIDTH && w <= r.step * 2.0 && f >= r.from && f <= r.to && self.locked.iter().all(|&l| free(l)) && self.snoozed.iter().all(|&(l, _)| free(l))).then_some((f, r.mode.as_str()))
    }

    /// Feed one spectrum of the span around `center`.
    pub fn frame(&mut self, db: &[f32], center: f64, span: f64, now: i64) -> Option<Action> {
        self.snoozed.retain(|s| s.1 > now);
        if self.mean.len() != db.len() {
            self.mean = db.to_vec();
        } else {
            self.mean.iter_mut().zip(db).for_each(|(m, v)| *m += (v - *m) * 0.5);
        }
        self.frames += 1;
        if self.frames % FRAMES == 0 {
            self.electronics(center, span, now);
        }
        match &mut self.state {
            State::Hold { freq, last } => {
                let f = *freq;
                // Pauses between words make the signal thin, but it is still there.
                if detect(&self.mean, center, span, now).iter().any(|s| s.low < f + 4e3 && s.high > f - 4e3) && !self.comb.as_ref().is_some_and(|c| c.0.covers(f)) {
                    *last = now;
                }
                (now - *last > self.hang_ms).then(|| self.search(f))
            }
            State::Search => {
                if self.frames < FRAMES {
                    return None;
                }
                self.frames = 0;
                let mut found: Vec<(f64, String)> = detect(&self.mean, center, span, now).iter().filter(|s| !self.covered(s.center)).filter_map(|s| self.candidate(s)).map(|(f, m)| (f, m.to_string())).collect();
                found.sort_by(|a, b| a.0.total_cmp(&b.0));
                if let Some((freq, mode)) = found.iter().find(|f| f.0 > self.after + 1.0).or(found.first()).cloned() {
                    self.state = State::Hold { freq, last: now };
                    return Some(Action::Hold { freq, mode });
                }
                self.looks += 1;
                if self.looks < LOOKS || self.windows.len() < 2 {
                    return None;
                }
                self.at = (self.at + 1) % self.windows.len();
                self.after = 0.0;
                self.reset();
                Some(Action::Hop(self.center()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPAN: f64 = 1.5e6;
    fn range(from: f64, to: f64) -> Range {
        Range { from, to, step: 12.5e3, base: 0.0, mode: "nfm".into() }
    }
    /// Noise with FM channels of 8 kHz and thin lines.
    fn spectrum(center: f64, voice: &[f64], lines: &[f64]) -> Vec<f32> {
        (0..6000)
            .map(|i| {
                let f = center - SPAN / 2.0 + (i as f64 + 0.5) * 250.0;
                let n = -100.0 + ((i * 7919) % 41) as f32 / 10.0;
                if voice.iter().any(|v| (v - f).abs() < 4e3) || lines.iter().any(|v| (v - f).abs() < 130.0) { -60.0 } else { n }
            })
            .collect()
    }
    /// Runs until something happens.
    fn run(s: &mut Scanner, voice: &[f64], lines: &[f64], t: &mut i64) -> Option<Action> {
        (0..200).find_map(|_| {
            *t += 125;
            let c = s.center();
            s.frame(&spectrum(c, voice, lines), c, SPAN, *t)
        })
    }

    #[test]
    fn covers_all_ranges() {
        assert_eq!(windows(&[range(145e6, 145.8e6)], SPAN).len(), 1);
        let r = [range(438e6, 440e6), range(145e6, 145.8e6), range(144.4e6, 144.9e6)];
        let w = windows(&r, SPAN);
        assert_eq!(w.len(), 4, "{w:?}");
        for r in &r {
            for k in 0..=((r.to - r.from) / r.step) as usize {
                let f = r.from + k as f64 * r.step;
                assert!(w.iter().any(|c| (c - f).abs() < SPAN / 2.0 - 10e3), "{f} {w:?}");
                assert!(w.iter().all(|c| (c - f).abs() > 5e3), "centre on a channel");
            }
        }
    }
    #[test]
    fn stops_at_speech_and_goes_on() {
        let mut t = 0;
        let mut s = Scanner::new(vec![range(145e6, 145.8e6)], 2.0, vec![], SPAN).unwrap();
        // Interference lines alone never stop it.
        assert_eq!(run(&mut s, &[], &[145.1e6, 145.2005e6], &mut t), None);
        let hold = |f: f64| Some(Action::Hold { freq: f, mode: "nfm".into() });
        assert_eq!(run(&mut s, &[145.3003e6, 145.6e6], &[145.1e6], &mut t), hold(145.3e6));
        // A silent carrier keeps the channel; its end plus the waiting time releases it.
        assert_eq!(run(&mut s, &[], &[145.3e6], &mut t), None);
        let t0 = t;
        assert_eq!(run(&mut s, &[145.6e6], &[], &mut t), Some(Action::Search));
        assert!((2000..4000).contains(&(t - t0)), "{}", t - t0);
        assert_eq!(run(&mut s, &[145.3e6, 145.6e6], &[], &mut t), hold(145.6e6));
        // Skipped for a moment, then locked out.
        assert_eq!(s.skip(false, t), Some(Action::Search));
        assert_eq!(run(&mut s, &[145.3e6, 145.6e6], &[], &mut t), hold(145.3e6));
        s.skip(true, t);
        t += 20_000;
        assert_eq!(run(&mut s, &[145.3e6, 145.6e6], &[], &mut t), hold(145.6e6));
        s.skip(true, t);
        assert_eq!(run(&mut s, &[145.3e6, 145.6e6], &[], &mut t), None);
    }
    #[test]
    fn channels_without_speech_wait_longer_each_time() {
        let mut t = 0;
        let mut s = Scanner::new(vec![range(145e6, 145.8e6)], 2.0, vec![], SPAN).unwrap();
        assert_eq!(s.no_speech(t), None);
        for pause in [60_000, 240_000, 960_000, 960_000] {
            assert!(matches!(run(&mut s, &[145.3e6], &[], &mut t), Some(Action::Hold { .. })));
            assert_eq!(s.no_speech(t), Some((145.3e6, Action::Search)));
            t += pause - 30_000;
            assert_eq!(run(&mut s, &[145.3e6], &[], &mut t), None, "{pause}");
            t += 30_000;
        }
    }
    #[test]
    fn passes_over_the_lines_of_a_power_supply() {
        use crate::interference::tests::{spectrum, supply};
        let cb = Range { from: 26.565e6, to: 27.405e6, step: 1e4, base: 26.565e6, mode: "nfm".into() };
        let mut s = Scanner::new(vec![cb], 2.0, vec![], 1.536e6).unwrap();
        let (c, mut t) = (s.center(), 0);
        let mut run = |s: &mut Scanner, voice: Option<f64>, n: u64| {
            (0..n).find_map(|_| {
                t += 125;
                let mut l = supply((t as f64 / 5000.0).sin() * 1000.0);
                l.extend(voice.map(|f| (f, 7000.0, 22.0)));
                s.frame(&spectrum(t as u64, c, &l), c, 1.536e6, t)
            })
        };
        assert_eq!(run(&mut s, None, 100), None);
        // Somebody speaks right on a line, then only the line is left.
        assert!(matches!(run(&mut s, Some(27.165e6), 20), Some(Action::Hold { freq, .. }) if (freq - 27.165e6).abs() < 1.0));
        assert_eq!(run(&mut s, Some(27.165e6), 40), None);
        assert_eq!(run(&mut s, None, 40), Some(Action::Search));
        assert_eq!(run(&mut s, None, 60), None);
    }
    #[test]
    fn hops_between_windows() {
        let mut t = 0;
        let mut s = Scanner::new(vec![range(145e6, 145.8e6), range(438.6e6, 439.4e6)], 2.0, vec![], SPAN).unwrap();
        assert_eq!(s.windows(), 2);
        let first = s.center();
        assert!(matches!(run(&mut s, &[], &[], &mut t), Some(Action::Hop(c)) if c > 400e6));
        assert!(matches!(run(&mut s, &[439.1e6], &[], &mut t), Some(Action::Hold { freq, .. }) if freq == 439.1e6));
        s.skip(true, t);
        assert_eq!(run(&mut s, &[439.1e6], &[], &mut t), Some(Action::Hop(first)));
        // A narrower span needs more windows and stays near the place.
        assert!(s.resize(600e3) && s.windows() > 2 && !s.resize(600e3));
        assert!((s.center() - first).abs() < 500e3);
    }
    #[test]
    fn refuses_nonsense() {
        for r in [vec![], vec![range(2e6, 1e6)], vec![range(f64::NAN, 1e6)], vec![Range { step: 1.0, ..range(1e6, 2e6) }], vec![range(0.0, 2e9)]] {
            assert!(Scanner::new(r, 2.0, vec![], SPAN).is_err());
        }
    }
}
