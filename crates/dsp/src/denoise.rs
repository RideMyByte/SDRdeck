//! Noise reduction for speech. Steady hiss is removed by following the noise in every part of the
//! spectrum, which costs little. The strong setting uses RNNoise, a small recurrent network that also
//! copes with changing noise, but needs about half a core of a Raspberry Pi 4.
use crate::filter::{lowpass, Decimator};
use crate::C32;
use rustfft::{Fft, FftPlanner};
use std::sync::Arc;
use nnnoiseless::DenoiseState;
use std::collections::VecDeque;

const RATE: u32 = 48_000;
const FRAME: usize = DenoiseState::FRAME_SIZE;

pub struct Denoiser {
    rate: u32,
    kind: Method,
}
enum Method {
    Network(Network),
    Spectral(Spectral),
}
impl Denoiser {
    /// `rate` must divide 48 kHz. `strength` from 0 to 1; the network takes over near 1.
    pub fn new(rate: u32, strength: f32) -> Self {
        let s = strength.clamp(0.0, 1.0);
        Self { rate, kind: if s > 0.95 { Method::Network(Network::new(rate, s)) } else { Method::Spectral(Spectral::new(rate, s)) } }
    }
    pub fn set_strength(&mut self, s: f32) {
        match &mut self.kind {
            Method::Network(n) if s > 0.95 => n.strength = s.min(1.0),
            Method::Spectral(x) if s <= 0.95 => x.set_strength(s.max(0.0)),
            _ => *self = Self::new(self.rate, s),
        }
    }
    /// Mono audio, -1 to 1.
    pub fn process(&mut self, x: &[f32], out: &mut Vec<f32>) {
        match &mut self.kind {
            Method::Network(n) => n.process(x, out),
            Method::Spectral(s) => s.process(x, out),
        }
    }
}

/// Wiener filter with a decision directed estimate (Ephraim and Malah) and noise from running minima.
struct Spectral {
    len: usize,
    window: Vec<f32>,
    forward: Arc<dyn Fft<f32>>,
    back: Arc<dyn Fft<f32>>,
    input: Vec<f32>,
    tail: Vec<f32>,
    power: Vec<f32>,
    /// Minima of the last pieces of about 0.2 s, newest last.
    minima: VecDeque<Vec<f32>>,
    count: usize,
    /// Speech to noise ratio of the last frame after filtering.
    before: Vec<f32>,
    floor: f32,
}
impl Spectral {
    const PIECES: usize = 8;
    /// Minima lie below the mean noise.
    const ABOVE_MINIMUM: f32 = 2.5;
    fn new(rate: u32, strength: f32) -> Self {
        let len = (rate as usize / 47).next_power_of_two();
        let mut p = FftPlanner::new();
        let mut s = Self {
            len, window: (0..len).map(|i| (std::f32::consts::PI * (i as f32 + 0.5) / len as f32).sin()).collect(), forward: p.plan_fft_forward(len), back: p.plan_fft_inverse(len),
            input: vec![0.0; len / 2], tail: vec![0.0; len / 2], power: vec![], minima: VecDeque::new(), count: 0, before: vec![1.0; len / 2 + 1], floor: 1.0,
        };
        s.set_strength(strength);
        s
    }
    fn set_strength(&mut self, s: f32) {
        // Some noise stays, otherwise single tones ring out of the silence.
        self.floor = 10f32.powf(-24.0 * s / 20.0);
    }
    fn process(&mut self, x: &[f32], out: &mut Vec<f32>) {
        self.input.extend(x);
        let (n, half) = (self.len, self.len / 2);
        // 0.2 s at any rate, because the frames are always about 20 ms long.
        let piece = 18;
        while self.input.len() >= n {
            let mut f: Vec<C32> = self.input[..n].iter().zip(&self.window).map(|(a, w)| C32::new(a * w, 0.0)).collect();
            self.input.drain(..half);
            self.forward.process(&mut f);
            let now: Vec<f32> = f[..=half].iter().map(|v| v.norm_sqr()).collect();
            if self.power.is_empty() {
                self.power = now.clone();
            }
            self.power.iter_mut().zip(&now).for_each(|(p, v)| *p = 0.8 * *p + 0.2 * v);
            if self.count % piece == 0 {
                self.minima.push_back(self.power.clone());
                if self.minima.len() > Self::PIECES {
                    self.minima.pop_front();
                }
            }
            self.count += 1;
            if let Some(m) = self.minima.back_mut() {
                m.iter_mut().zip(&self.power).for_each(|(m, p)| *m = m.min(*p));
            }
            for i in 0..=half {
                let noise = self.minima.iter().map(|m| m[i]).fold(f32::MAX, f32::min) * Self::ABOVE_MINIMUM + 1e-12;
                let post = now[i] / noise;
                let prior = 0.92 * self.before[i] + 0.08 * (post - 1.0).max(0.0);
                let g = if self.floor >= 1.0 { 1.0 } else { (prior / (1.0 + prior)).max(self.floor) };
                self.before[i] = (g * g * post).min(1e6);
                f[i] *= g;
                if i > 0 && i < half {
                    f[n - i] = f[i].conj();
                }
            }
            self.back.process(&mut f);
            let k = 1.0 / n as f32;
            out.extend((0..half).map(|i| f[i].re * k * self.window[i] + self.tail[i]));
            self.tail.iter_mut().enumerate().for_each(|(i, t)| *t = f[half + i].re * k * self.window[half + i]);
        }
    }
}

struct Network {
    net: Box<DenoiseState<'static>>,
    factor: usize,
    up: Decimator,
    down: Decimator,
    wide: Vec<f32>,
    /// The network answers one frame late, so the original is delayed as well before mixing.
    dry: VecDeque<f32>,
    strength: f32,
    gain: f32,
}
impl Network {
    fn new(rate: u32, strength: f32) -> Self {
        let factor = (RATE / rate) as usize;
        let lp = |f| Decimator::new(lowpass(RATE as f64, rate as f64 * 0.45, 32 * factor + 1, 6.0), f);
        Self { net: DenoiseState::new(), factor, up: lp(1), down: lp(factor), wide: vec![], dry: VecDeque::from(vec![0.0; FRAME]), strength: strength.clamp(0.0, 1.0), gain: 1.0 }
    }
    /// Output comes in pieces of 10 ms.
    fn process(&mut self, x: &[f32], out: &mut Vec<f32>) {
        let mut z = Vec::with_capacity(x.len() * self.factor);
        for v in x {
            z.push(v * self.factor as f32);
            z.resize(z.len() + self.factor - 1, 0.0);
        }
        self.up.process(&z, &mut self.wide);
        let mut clean = [0f32; FRAME];
        while self.wide.len() >= FRAME {
            let frame: Vec<f32> = self.wide.drain(..FRAME).collect();
            self.dry.extend(&frame);
            // The network was trained with the numbers of 16 bit samples.
            let scaled: Vec<f32> = frame.iter().map(|v| v * 32_768.0).collect();
            let speech = self.net.process_frame(&mut clean, &scaled);
            // Between words nothing but remains of noise is left; turn those down gently.
            let target = 1.0 - self.strength * 0.6 * (1.0 - (speech * 3.0).min(1.0));
            let mut mixed = [0f32; FRAME];
            for (m, c) in mixed.iter_mut().zip(&clean) {
                self.gain += (target - self.gain) * if target > self.gain { 4e-3 } else { 2e-4 };
                let d = self.dry.pop_front().unwrap_or(0.0);
                *m = ((c / 32_768.0) * self.strength + d * (1.0 - self.strength)) * self.gain;
            }
            self.down.process(&mixed, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Measures the benefit on real speech: SPEECH=file with 32 bit floats at 12 kHz.
    #[test]
    #[ignore]
    fn speech_in_noise() {
        let b = std::fs::read(std::env::var("SPEECH").unwrap()).unwrap();
        let x: Vec<f32> = b.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
        let mut seed = 5u32;
        let mut r = || { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 8) as f32 / (1 << 24) as f32 - 0.5 };
        let mut lp = Decimator::new(lowpass(12_000.0, 2800.0, 101, 6.0), 1);
        let (mut noise, mut raw) = (vec![], vec![]);
        (0..x.len()).for_each(|_| raw.push(r()));
        lp.process(&raw, &mut noise);
        let rms = |v: &[f32]| (v.iter().map(|a| a * a).sum::<f32>() / v.len() as f32).sqrt();
        for snr in [0.0f32, 5.0, 10.0, 20.0] {
            let k = rms(&x) / rms(&noise) / 10f32.powf(snr / 20.0);
            let y: Vec<f32> = x.iter().zip(&noise).map(|(a, n)| a + n * k).collect();
            for s in [0.0, 0.5, 0.7, 1.0] {
                let (mut d, mut out) = (Denoiser::new(12_000, s), vec![]);
                let t = std::time::Instant::now();
                y.chunks(240).for_each(|c| d.process(c, &mut out));
                let cpu = t.elapsed().as_secs_f32() / (x.len() as f32 / 12_000.0) * 100.0;
                // Best alignment and gain, then the share that is not speech.
                let score = |lag: usize| { let (a, b) = (&x[..out.len() - lag], &out[lag..]); let (ab, aa, bb) = a.iter().zip(b).fold((0.0f64, 0.0f64, 0.0f64), |t, (p, q)| (t.0 + (p * q) as f64, t.1 + (p * p) as f64, t.2 + (q * q) as f64)); let c = ab * ab / (aa * bb); (10.0 * (c / (1.0 - c)).log10(), lag) };
                let best = (0..400).map(score).max_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
                println!("SNR {snr} strength {s}: {:.1} dB (delay {} ms), {cpu:.1} % of a core", best.0, best.1 / 12);
            }
        }
    }
    #[test]
    fn noise_goes_and_timing_fits() {
        let mut seed = 1u32;
        let x: Vec<f32> = (0..12_000 * 4).map(|_| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (seed >> 8) as f32 / (1 << 24) as f32 - 0.5 }).map(|v| v * 0.4).collect();
        let power = |y: &[f32]| crate::db(y.iter().map(|v| v * v).sum::<f32>() / y.len() as f32);
        let run = |s: f32| {
            let (mut d, mut y) = (Denoiser::new(12_000, s), vec![]);
            x.chunks(240).for_each(|c| d.process(c, &mut y));
            y
        };
        let (off, light, on) = (run(0.0), run(0.7), run(1.0));
        assert!((off.len() as i64 - x.len() as i64).abs() <= 240);
        assert!((power(&off[24_000..]) - power(&x[24_000..])).abs() < 1.5, "{} {}", power(&off[24_000..]), power(&x[24_000..]));
        assert!(power(&light[24_000..]) < power(&x[24_000..]) - 10.0, "{}", power(&light[24_000..]));
        assert!(power(&on[24_000..]) < power(&x[24_000..]) - 12.0, "{} {}", power(&on[24_000..]), power(&x[24_000..]));
    }
}
