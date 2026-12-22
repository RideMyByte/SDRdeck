//! Demodulators that turn a narrow IQ channel into audio.
use crate::filter::{bandpass, lowpass, ComplexFir, Decimator};
use crate::C32;
use std::f32::consts::{PI, TAU};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Am,
    /// AM with a carrier made here, so that fading of the received one does not distort the sound.
    Sam,
    Nfm,
    Wfm,
    Usb,
    Lsb,
    Cw,
}

/// The received tone when the dial is exactly on a CW carrier.
pub const CW_PITCH: f64 = 700.0;

impl Mode {
    pub fn parse(s: &str) -> Option<Mode> {
        Some(match s {
            "am" => Mode::Am,
            "sam" => Mode::Sam,
            "nfm" => Mode::Nfm,
            "wfm" => Mode::Wfm,
            "usb" => Mode::Usb,
            "lsb" => Mode::Lsb,
            "cw" => Mode::Cw,
            _ => return None,
        })
    }
    pub fn name(self) -> &'static str {
        match self {
            Mode::Am => "am",
            Mode::Sam => "sam",
            Mode::Nfm => "nfm",
            Mode::Wfm => "wfm",
            Mode::Usb => "usb",
            Mode::Lsb => "lsb",
            Mode::Cw => "cw",
        }
    }
    /// IQ sample rate the demodulator expects.
    pub fn iq_rate(self) -> u32 {
        match self {
            Mode::Am | Mode::Sam | Mode::Usb | Mode::Lsb | Mode::Cw => 12_000,
            Mode::Nfm => 24_000,
            Mode::Wfm => 240_000,
        }
    }
    pub fn audio_rate(self) -> u32 {
        match self {
            Mode::Wfm => 48_000,
            m => m.iq_rate(),
        }
    }
    pub fn channels(self) -> usize {
        if self == Mode::Wfm { 2 } else { 1 }
    }
    /// Default passband relative to the dial frequency.
    pub fn passband(self) -> (f64, f64) {
        match self {
            Mode::Am | Mode::Sam => (-4500.0, 4500.0),
            Mode::Nfm => (-6250.0, 6250.0),
            Mode::Wfm => (-100_000.0, 100_000.0),
            Mode::Usb => (150.0, 2800.0),
            Mode::Lsb => (-2800.0, -150.0),
            Mode::Cw => (-250.0, 250.0),
        }
    }
    /// Channel centre relative to the dial.
    pub fn offset(self) -> f64 {
        if self == Mode::Cw { -CW_PITCH } else { 0.0 }
    }
}

/// Removes short clicks of switches, ignition and fences before they reach the filters and the gain control.
struct Blanker {
    average: f32,
    mute: usize,
    delay: std::collections::VecDeque<C32>,
}
impl Blanker {
    const BEFORE: usize = 3;
    const AFTER: usize = 5;
    fn process(&mut self, x: &mut [C32]) {
        for v in x.iter_mut() {
            let m = v.norm();
            if self.average > 0.0 && m > self.average * 4.0 {
                // A signal that stays strong is no click.
                self.average += self.average * 0.02;
                self.delay.iter_mut().for_each(|d| *d = C32::default());
                self.mute = Self::AFTER;
            } else if self.average == 0.0 {
                self.average = m;
            } else {
                self.average += (m - self.average) * 0.002;
            }
            let now = if self.mute > 0 { self.mute -= 1; C32::default() } else { *v };
            self.delay.push_back(now);
            *v = if self.delay.len() > Self::BEFORE { self.delay.pop_front().unwrap_or_default() } else { C32::default() };
        }
    }
}

/// Removes whistles: what can be predicted from sound a few milliseconds old is a steady tone, speech is not.
struct AutoNotch {
    w: [f32; Self::N],
    past: std::collections::VecDeque<f32>,
}
impl AutoNotch {
    const N: usize = 64;
    const DELAY: usize = 60;
    fn process(&mut self, x: &mut [f32]) {
        for v in x.iter_mut() {
            self.past.push_front(*v);
            self.past.truncate(Self::N + Self::DELAY);
            if self.past.len() < Self::N + Self::DELAY {
                continue;
            }
            let old = self.past.iter().skip(Self::DELAY);
            let (mut y, mut power) = (0.0, 1e-6);
            for (w, p) in self.w.iter().zip(old.clone()) {
                y += w * p;
                power += p * p;
            }
            let e = *v - y;
            let k = 0.004 * e / power;
            for (w, p) in self.w.iter_mut().zip(old) {
                *w = *w * 0.99999 + k * p;
            }
            *v = e;
        }
    }
}

/// Feed-forward gain control: fast attack, short hang, slow release. Works sample by sample, so
/// the result does not depend on how the stream is cut into blocks.
struct Agc {
    env: f32,
    hang: u32,
    hang_len: u32,
    attack: f32,
    release: f32,
}
impl Agc {
    const TARGET: f32 = 0.25;
    const MAX_GAIN: f32 = 1e5;
    fn new(rate: f32) -> Self {
        Self {
            env: 0.0,
            hang: 0,
            hang_len: (rate * 0.25) as u32,
            attack: 1.0 - (-1.0 / (rate * 0.002)).exp(),
            release: 1.0 - (-1.0 / (rate * 0.4)).exp(),
        }
    }
    fn gain(&mut self, mag: f32) -> f32 {
        if mag > self.env {
            self.env += (mag - self.env) * self.attack;
            self.hang = self.hang_len;
        } else if self.hang > 0 {
            self.hang -= 1;
        } else {
            self.env += (mag - self.env) * self.release;
        }
        Self::TARGET / self.env.max(Self::TARGET / Self::MAX_GAIN)
    }
}

pub const CTCSS_TONES: [f32; 38] = [
    67.0, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3,
    131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 162.2, 167.9, 173.8, 179.9, 186.2, 192.8, 203.5, 210.7, 218.1, 225.7, 233.6, 241.8,
    250.3,
];

/// Finds the sub-audible access tone of FM stations.
struct Ctcss {
    dec: Decimator,
    buf: Vec<f32>,
    tone: Option<f32>,
}
impl Ctcss {
    const RATE: f32 = 1000.0;
    const WINDOW: usize = 600;
    fn new() -> Self {
        Self { dec: Decimator::new(lowpass(24_000.0, 300.0, 241, 6.0), 24), buf: vec![], tone: None }
    }
    fn process(&mut self, x: &[f32]) {
        self.dec.process(x, &mut self.buf);
        while self.buf.len() >= Self::WINDOW {
            let w = &self.buf[..Self::WINDOW];
            let mean = w.iter().sum::<f32>() / w.len() as f32;
            let total: f32 = w.iter().map(|v| (v - mean).powi(2)).sum();
            let power = |f: f32| {
                let s: C32 = w.iter().enumerate().map(|(i, v)| C32::from_polar(v - mean, -TAU * f / Self::RATE * i as f32)).sum();
                // 1.0 means that all the energy is in this tone.
                s.norm_sqr() * 2.0 / (Self::WINDOW as f32 * total.max(1e-12))
            };
            let best = CTCSS_TONES.iter().map(|&f| (f, power(f))).max_by(|a, b| a.1.total_cmp(&b.1));
            self.tone = best.filter(|b| b.1 > 0.5).map(|b| b.0);
            self.buf.drain(..Self::WINDOW);
        }
    }
}

/// Stereo decoder for broadcast FM: locks to the 19 kHz pilot and demodulates the 38 kHz part.
struct Stereo {
    phase: f32,
    freq: f32,
    pilot: C32,
    level: f32,
    sum: Decimator,
    diff: Decimator,
    buf: (Vec<f32>, Vec<f32>),
    deemph: [f32; 2],
}
impl Stereo {
    const RATE: f32 = 240_000.0;
    fn new() -> Self {
        let lp = || Decimator::new(lowpass(Self::RATE as f64, 15_000.0, 181, 6.0), 5);
        Self { phase: 0.0, freq: TAU * 19_000.0 / Self::RATE, pilot: C32::default(), level: 0.0, sum: lp(), diff: lp(), buf: (vec![], vec![]), deemph: [0.0; 2] }
    }
    fn locked(&self) -> bool {
        // Broadcast pilots use 8-10 % of 75 kHz, i.e. 0.08-0.1 of full deviation.
        self.pilot.re > 0.02 && self.pilot.re > 0.7 * self.level
    }
    fn process(&mut self, mpx: &[f32], out: &mut Vec<f32>) {
        let mut diff = Vec::with_capacity(mpx.len());
        let nominal = TAU * 19_000.0 / Self::RATE;
        for &x in mpx {
            let (s, c) = self.phase.sin_cos();
            let e = C32::new(x * c, -x * s) * 2.0;
            self.pilot += (e - self.pilot) * 4e-4;
            self.level += (self.pilot.norm() - self.level) * 4e-4;
            let err = if self.level > 1e-4 { self.pilot.im / self.level } else { 0.0 };
            self.freq = (self.freq + err * 2e-9).clamp(nominal * 0.999, nominal * 1.001);
            self.phase += self.freq + err * 1e-4;
            if self.phase > PI {
                self.phase -= TAU;
            }
            // The loop settles a quarter turn behind the pilot sin(wt), so sin(2wt) = -sin(2 * phase).
            diff.push(-2.0 * x * (2.0 * self.phase).sin());
        }
        self.buf.0.clear();
        self.buf.1.clear();
        self.sum.process(mpx, &mut self.buf.0);
        self.diff.process(&diff, &mut self.buf.1);
        let stereo = self.locked();
        // 50 microseconds de-emphasis (Europe).
        let a = 1.0 - (-1.0f32 / (48_000.0 * 50e-6)).exp();
        for (m, d) in self.buf.0.iter().zip(&self.buf.1) {
            let d = if stereo { *d } else { 0.0 };
            for (z, v) in self.deemph.iter_mut().zip([m + d, m - d]) {
                *z += (v - *z) * a;
                out.push(*z * 0.6);
            }
        }
    }
}

/// Plain FM discriminator without audio filtering, for data decoders.
pub struct Discriminator {
    last: C32,
    scale: f32,
}
impl Discriminator {
    /// `deviation` in Hz maps to an output of 1.0.
    pub fn new(rate: f32, deviation: f32) -> Self {
        Self { last: C32::default(), scale: rate / (TAU * deviation) }
    }
    pub fn process(&mut self, x: &[C32], out: &mut Vec<f32>) {
        for &v in x {
            let d = v * self.last.conj();
            self.last = v;
            out.push(d.im.atan2(d.re) * self.scale);
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Squelch {
    #[default]
    Off,
    /// Mute below this level in dBFS.
    Level(f32),
    /// Adjusts itself. FM needs no help; other modes compare with the noise expected in the passband in dBFS.
    Auto(Option<f32>),
}
/// Output of `hiss_filter` without a signal.
const HISS: f32 = 0.42;

pub struct Demodulator {
    mode: Mode,
    filter: ComplexFir,
    agc: Agc,
    last: C32,
    /// Slow average for DC removal.
    dc: f32,
    voice: Decimator,
    ctcss: Ctcss,
    stereo: Option<Stereo>,
    squelch: Squelch,
    /// Noise above speech in the FM discriminator, 0 for a strong signal and about 1 for none.
    hiss: f32,
    hiss_filter: Decimator,
    open: bool,
    level: f32,
    gate: f32,
    tmp: Vec<f32>,
    blanker: Option<Blanker>,
    notch: Option<AutoNotch>,
    /// Phase and speed of the carrier in synchronous AM, radians per sample.
    carrier: (f32, f32),
}

impl Demodulator {
    pub fn new(mode: Mode, low: f64, high: f64) -> Self {
        let mut d = Self {
            mode,
            filter: ComplexFir::new(vec![C32::new(1.0, 0.0)]),
            agc: Agc::new(mode.iq_rate() as f32),
            last: C32::default(),
            dc: 0.0,
            voice: Decimator::new(vec![1.0], 1),
            ctcss: Ctcss::new(),
            stereo: (mode == Mode::Wfm).then(Stereo::new),
            squelch: Squelch::Off,
            hiss: 0.0,
            hiss_filter: Decimator::new(vec![1.0], 1),
            open: true,
            level: -150.0,
            gate: 0.0,
            tmp: vec![],
            blanker: None,
            notch: None,
            carrier: (0.0, 0.0),
        };
        if mode == Mode::Nfm {
            // Speech band 280-3400 Hz: removes the access tone and the hiss above speech.
            let (hi, lo) = (lowpass(24_000.0, 3400.0, 255, 6.0), lowpass(24_000.0, 280.0, 255, 6.0));
            // 4.5 to 7.5 kHz: neither speech nor its harmonics reach it.
            let (top, low) = (lowpass(24_000.0, 7500.0, 63, 6.0), lowpass(24_000.0, 4500.0, 63, 6.0));
            d.hiss_filter = Decimator::new(top.iter().zip(&low).map(|(a, b)| a - b).collect(), 1);
            d.voice = Decimator::new(hi.iter().zip(&lo).map(|(a, b)| a - b).collect(), 1);
        }
        d.set_passband(low, high);
        d
    }
    pub fn mode(&self) -> Mode {
        self.mode
    }
    /// Passband relative to the dial frequency.
    pub fn set_passband(&mut self, low: f64, high: f64) {
        let o = self.mode.offset();
        // The channeliser already limits wide FM; a second sharp filter is only needed for narrow modes.
        if self.mode != Mode::Wfm {
            let taps = if self.mode == Mode::Nfm { 101 } else { 401 };
            self.filter.set_taps(bandpass(self.mode.iq_rate() as f64, low - o, high - o, taps, 6.0));
        }
    }
    /// Noise blanker and automatic notch; both only make sense for narrow modes without FM.
    pub fn set_cleaning(&mut self, blanker: bool, notch: bool) {
        let linear = !matches!(self.mode, Mode::Nfm | Mode::Wfm);
        if (blanker && linear) != self.blanker.is_some() {
            self.blanker = (blanker && linear).then(|| Blanker { average: 0.0, mute: 0, delay: Default::default() });
        }
        // Morse is a tone itself.
        let notch = notch && linear && self.mode != Mode::Cw;
        if notch != self.notch.is_some() {
            self.notch = notch.then(|| AutoNotch { w: [0.0; AutoNotch::N], past: Default::default() });
        }
    }
    pub fn set_squelch(&mut self, s: Squelch) {
        self.squelch = s;
    }
    /// Power inside the passband in dBFS.
    pub fn level(&self) -> f32 {
        self.level
    }
    pub fn is_open(&self) -> bool {
        self.open
    }
    pub fn ctcss(&self) -> Option<f32> {
        self.ctcss.tone.filter(|_| self.open && self.mode == Mode::Nfm)
    }
    pub fn stereo(&self) -> bool {
        self.stereo.as_ref().is_some_and(|s| s.locked())
    }

    /// Demodulate a block; audio is appended to `out` (interleaved for two channels).
    pub fn process(&mut self, iq: &[C32], out: &mut Vec<f32>) {
        if iq.is_empty() {
            return;
        }
        let mut x = iq.to_vec();
        if let Some(b) = &mut self.blanker {
            b.process(&mut x);
        }
        if self.mode != Mode::Wfm {
            self.filter.process(&mut x);
        }
        let p = crate::db(x.iter().map(|v| v.norm_sqr()).sum::<f32>() / x.len() as f32);
        // Fast up, slower down.
        self.level = if p > self.level { p } else { self.level + (p - self.level) * 0.3 };
        // 3 dB hysteresis avoids chattering.
        self.open = match self.squelch {
            Squelch::Off => true,
            Squelch::Level(s) => self.level > if self.open { s - 3.0 } else { s },
            // FM shows by itself whether there is a signal, whatever the noise level is.
            Squelch::Auto(_) if self.mode == Mode::Nfm => {
                self.discriminate(&x, 24_000.0 / (TAU * 5_000.0));
                let mut h = vec![];
                self.hiss_filter.process(&self.tmp, &mut h);
                let r = (h.iter().map(|v| v * v).sum::<f32>() / h.len().max(1) as f32).sqrt();
                // About 60 ms, so that single clicks do not open it.
                self.hiss += (r - self.hiss) * (1.0 - (-(x.len() as f32) / 1440.0).exp());
                self.hiss < if self.open { HISS * 0.75 } else { HISS * 0.5 }
            }
            Squelch::Auto(None) => true,
            Squelch::Auto(Some(noise)) => self.level > noise + if self.open { 3.5 } else { 6.0 },
        };
        let start = out.len();
        match self.mode {
            Mode::Usb | Mode::Lsb | Mode::Cw => {
                for v in &x {
                    out.push(v.re * self.agc.gain(v.norm()) * 1.4);
                }
            }
            Mode::Am => {
                for v in &x {
                    let m = v.norm();
                    self.dc += (m - self.dc) * 0.002;
                    // The carrier controls the gain, so speech keeps its dynamics.
                    out.push((m - self.dc) * self.agc.gain(self.dc.max(1e-6)) * 2.0);
                }
            }
            Mode::Sam => {
                // Loop of about 30 Hz; the carrier is looked for within 1 kHz of the dial.
                const ALPHA: f32 = 0.022;
                const BETA: f32 = 0.00024;
                const LIMIT: f32 = TAU * 1000.0 / 12_000.0;
                for v in &x {
                    let s = v * C32::from_polar(1.0, -self.carrier.0);
                    let e = s.im.atan2(s.re);
                    self.carrier.1 = (self.carrier.1 + BETA * e).clamp(-LIMIT, LIMIT);
                    self.carrier.0 = (self.carrier.0 + self.carrier.1 + ALPHA * e) % TAU;
                    self.dc += (s.re - self.dc) * 0.002;
                    // Speech decides about the gain together with the carrier, because that may be gone for a moment.
                    out.push((s.re - self.dc) * self.agc.gain(self.dc.abs().max(s.norm() * 0.5).max(1e-6)) * 2.0);
                }
            }
            Mode::Nfm => {
                if !matches!(self.squelch, Squelch::Auto(_)) {
                    self.discriminate(&x, 24_000.0 / (TAU * 5_000.0));
                }
                let t = std::mem::take(&mut self.tmp);
                self.ctcss.process(&t);
                self.voice.process(&t, out);
                self.tmp = t;
            }
            Mode::Wfm => {
                self.discriminate(&x, 240_000.0 / (TAU * 75_000.0));
                let t = std::mem::take(&mut self.tmp);
                if let Some(s) = self.stereo.as_mut() {
                    s.process(&t, out);
                }
                self.tmp = t;
            }
        }
        if let Some(n) = &mut self.notch {
            n.process(&mut out[start..]);
        }
        // Ramp the gate over a few milliseconds to avoid clicks.
        let target = if self.open { 1.0 } else { 0.0 };
        let ch = self.mode.channels();
        let k = 1.0 - (-1.0 / (self.mode.audio_rate() as f32 * 0.003)).exp();
        for f in out[start..].chunks_mut(ch) {
            self.gate += (target - self.gate) * k;
            f.iter_mut().for_each(|s| *s = (*s * self.gate).clamp(-1.0, 1.0));
        }
    }

    fn discriminate(&mut self, x: &[C32], scale: f32) {
        self.tmp.clear();
        for &v in x {
            let d = v * self.last.conj();
            self.last = v;
            self.tmp.push(d.im.atan2(d.re) * scale);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Share of the energy at `f`, 0..1.
    fn purity(y: &[f32], rate: f32, f: f32) -> f32 {
        let m = y.iter().sum::<f32>() / y.len() as f32;
        let s: num_complex::Complex64 = y
            .iter()
            .enumerate()
            .map(|(i, v)| num_complex::Complex64::from_polar((v - m) as f64, -std::f64::consts::TAU * f as f64 / rate as f64 * i as f64))
            .sum();
        let e: f64 = y.iter().map(|v| ((v - m) as f64).powi(2)).sum();
        (s.norm_sqr() * 2.0 / (y.len() as f64 * e)) as f32
    }
    fn fm(rate: f32, n: usize, dev: f32, m: impl Fn(f32) -> f32) -> Vec<C32> {
        let mut p = 0f64;
        (0..n)
            .map(|i| {
                p += std::f64::consts::TAU * (dev * m(i as f32 / rate)) as f64 / rate as f64;
                C32::from_polar(0.1, (p % std::f64::consts::TAU) as f32)
            })
            .collect()
    }
    fn run(mode: Mode, x: &[C32]) -> (Demodulator, Vec<f32>) {
        let (l, h) = mode.passband();
        let mut d = Demodulator::new(mode, l, h);
        let mut y = vec![];
        for c in x.chunks(mode.iq_rate() as usize / 50) {
            d.process(c, &mut y);
        }
        (d, y)
    }

    #[test]
    fn ssb_selects_the_sideband() {
        let x: Vec<C32> = (0..24_000).map(|i| C32::from_polar(0.001, (TAU * 1000.0 / 12_000.0 * i as f32) % TAU)).collect();
        let (u, y) = run(Mode::Usb, &x);
        assert!(purity(&y[6000..], 12_000.0, 1000.0) > 0.99);
        assert!((u.level() + 60.0).abs() < 0.5, "{}", u.level());
        let (l, _) = run(Mode::Lsb, &x);
        assert!(l.level() < -110.0, "{}", l.level());
    }

    #[test]
    fn cw_carrier_on_the_dial_gives_the_pitch() {
        // The channel is centred 700 Hz below the dial, so the carrier shows up at +700 Hz.
        let x: Vec<C32> = (0..24_000).map(|i| C32::from_polar(0.01, (TAU * 700.0 / 12_000.0 * i as f32) % TAU)).collect();
        let (_, y) = run(Mode::Cw, &x);
        assert!(purity(&y[6000..], 12_000.0, 700.0) > 0.99);
    }

    #[test]
    fn am_recovers_the_modulation() {
        let x: Vec<C32> = (0..36_000).map(|i| C32::new(0.01 * (1.0 + 0.5 * (TAU * 400.0 / 12_000.0 * i as f32).sin()), 0.0)).collect();
        let (_, y) = run(Mode::Am, &x);
        assert!(purity(&y[12_000..], 12_000.0, 400.0) > 0.98);
    }

    #[test]
    fn synchronous_am_survives_a_lost_carrier() {
        // 60 Hz beside the dial, and the carrier fades to 5 % while the sidebands stay.
        let x: Vec<C32> = (0..48_000)
            .map(|i| {
                let t = i as f32 / 12_000.0;
                let c = if t > 2.0 { 0.3 } else { 1.0 };
                C32::from_polar(0.01 * (c + 0.5 * (TAU * 400.0 * t).sin()), 0.0) * C32::from_polar(1.0, (TAU * 60.0 * t) % TAU)
            })
            .collect();
        let (_, sync) = run(Mode::Sam, &x);
        let (_, plain) = run(Mode::Am, &x);
        let (s, p) = (purity(&sync[36_000..], 12_000.0, 400.0), purity(&plain[36_000..], 12_000.0, 400.0));
        assert!(s > 0.95 && s > p + 0.05, "{s} {p}");
    }

    #[test]
    fn blanker_and_notch_clean_up() {
        let mut seed = 5u32;
        let mut r = || { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 8) as f32 / (1 << 24) as f32 - 0.5 };
        // A voice-like noise band with a whistle at 1500 Hz.
        let x: Vec<C32> = (0..96_000).map(|i| C32::new(r(), r()) * 0.004 + C32::from_polar(0.01, (TAU * 1500.0 / 12_000.0 * i as f32) % TAU)).collect();
        let tone = |notch| {
            let mut d = Demodulator::new(Mode::Usb, 150.0, 2800.0);
            d.set_cleaning(false, notch);
            let mut y = vec![];
            x.chunks(240).for_each(|c| d.process(c, &mut y));
            purity(&y[72_000..], 12_000.0, 1500.0)
        };
        assert!(tone(false) > 0.8 && tone(true) < 0.1, "{} {}", tone(false), tone(true));
        // Clicks 40 dB above a quiet signal, 50 a second.
        let x: Vec<C32> = (0..48_000).map(|i| C32::from_polar(0.001, (TAU * 1000.0 / 12_000.0 * i as f32) % TAU) + if i % 240 < 2 { C32::new(0.1, 0.0) } else { C32::default() }).collect();
        let clean = |on| {
            let mut d = Demodulator::new(Mode::Usb, 150.0, 2800.0);
            d.set_cleaning(on, false);
            let mut y = vec![];
            x.chunks(240).for_each(|c| d.process(c, &mut y));
            purity(&y[24_000..], 12_000.0, 1000.0)
        };
        assert!(clean(false) < 0.3 && clean(true) > 0.85, "{} {}", clean(false), clean(true));
    }

    #[test]
    fn nfm_recovers_voice_and_access_tone() {
        let x = fm(24_000.0, 72_000, 1.0, |t| 2500.0 * (TAU * 1000.0 * t).sin() + 500.0 * (TAU * 88.5 * t).sin());
        let (d, y) = run(Mode::Nfm, &x);
        assert_eq!(d.ctcss(), Some(88.5));
        assert!(purity(&y[12_000..], 24_000.0, 1000.0) > 0.98, "the access tone must be inaudible");
    }

    #[test]
    fn no_access_tone_is_reported_for_noise() {
        let mut s = 1u32;
        let mut r = || {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (s >> 8) as f32 / (1 << 24) as f32 - 0.5
        };
        let x: Vec<C32> = (0..72_000).map(|_| C32::new(r(), r()) * 0.01).collect();
        assert_eq!(run(Mode::Nfm, &x).0.ctcss(), None);
    }

    #[test]
    fn automatic_squelch_for_fm() {
        let mut seed = 7u32;
        let mut r = || { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); ((seed >> 8) as f32 / (1 << 24) as f32 - 0.5) * 0.04 };
        let noise: Vec<C32> = (0..48_000).map(|_| C32::new(r(), r())).collect();
        let mut d = Demodulator::new(Mode::Nfm, -6250.0, 6250.0);
        d.set_squelch(Squelch::Auto(None));
        let open = |d: &mut Demodulator, x: &[C32]| x.chunks(480).map(|c| { d.process(c, &mut vec![]); d.is_open() as usize }).sum::<usize>();
        assert!(open(&mut d, &noise[..4800]) < 10 && open(&mut d, &noise) == 0, "noise stays silent");
        println!("hiss {}", d.hiss);
        // 13 dB above the noise in the passband, loud speech.
        let x = fm(24_000.0, 48_000, 1.0, |t| 3000.0 * (TAU * 900.0 * t).sin());
        let weak: Vec<C32> = x.iter().zip(&noise).map(|(s, n)| s * 0.5 + n).collect();
        assert!(open(&mut d, &weak) > 90, "{}", d.hiss);
        println!("hiss with signal {}", d.hiss);
        open(&mut d, &noise[..9600]);
        assert!(!d.is_open(), "and it closes again");
    }
    #[test]
    fn squelch_mutes() {
        let x: Vec<C32> = (0..24_000).map(|i| C32::from_polar(0.0001, i as f32 * 0.3)).collect();
        let mut d = Demodulator::new(Mode::Usb, 150.0, 2800.0);
        d.set_squelch(Squelch::Level(-60.0));
        let mut y = vec![];
        for c in x.chunks(240) {
            d.process(c, &mut y);
        }
        assert!(!d.is_open());
        assert!(y[6000..].iter().all(|v| v.abs() < 1e-3));
    }

    #[test]
    fn wfm_separates_left_and_right() {
        let (l, r) = (|t: f32| (TAU * 1000.0 * t).sin(), |t: f32| (TAU * 400.0 * t).sin());
        let x = fm(240_000.0, 240_000, 75_000.0, |t| {
            let w = TAU * ((19_000.0f64 * t as f64) % 1.0) as f32;
            0.45 * ((l(t) + r(t)) / 2.0 + (l(t) - r(t)) / 2.0 * (2.0 * w).sin()) + 0.09 * w.sin()
        });
        let (d, y) = run(Mode::Wfm, &x);
        assert!(d.stereo());
        let tail = &y[y.len() / 2..];
        let left: Vec<f32> = tail.iter().step_by(2).copied().collect();
        let right: Vec<f32> = tail.iter().skip(1).step_by(2).copied().collect();
        assert!(purity(&left, 48_000.0, 1000.0) > 0.98, "left {}", purity(&left, 48_000.0, 1000.0));
        assert!(purity(&right, 48_000.0, 400.0) > 0.98, "right {}", purity(&right, 48_000.0, 400.0));
    }
}
