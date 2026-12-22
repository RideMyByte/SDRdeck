//! Fast-convolution channeliser.
//!
//! One forward FFT of the wide signal is shared by all channels. Each channel picks the bins it
//! needs, multiplies them with its filter and runs a small inverse FFT. The cost of an additional
//! narrow channel is therefore tiny compared with a separate mixer and decimator.
//!
//! Blocks are 20 ms long with 5 ms of overlap, which gives 40 Hz bins. All rates must be a
//! multiple of 200 Hz.
use crate::{filter, C32};
use rustfft::{Fft, FftPlanner};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;

pub const BIN_HZ: f64 = 40.0;
pub const BLOCKS_PER_SECOND: u32 = 50;

pub fn rate_supported(rate: u32) -> bool {
    rate >= 1000 && rate % 200 == 0
}

/// Turns the sample stream into overlapping spectra. High rates are spread over several threads.
pub struct Analyzer {
    hop: usize,
    size: usize,
    buf: Vec<C32>,
    index: u64,
    transform: Transform,
}

struct Local {
    fft: Arc<dyn Fft<f32>>,
    scratch: Vec<C32>,
}
impl Local {
    fn new(fft: Arc<dyn Fft<f32>>) -> Self {
        Self { scratch: vec![C32::default(); fft.get_inplace_scratch_len()], fft }
    }
    fn run(&mut self, x: &mut [C32]) {
        self.fft.process_with_scratch(x, &mut self.scratch);
    }
}

/// Where to send blocks and where finished ones come back.
type Worker = (Sender<Vec<C32>>, Receiver<Vec<C32>>);

enum Transform {
    Here(Local, Vec<C32>),
    /// Blocks go to the workers in turn and are collected in the same order.
    Pool { workers: Vec<Worker>, sent: u64, spare: Vec<Vec<C32>> },
}

/// Above this rate one core of a small computer is not enough.
const POOL_RATE: u32 = 3_000_000;

impl Analyzer {
    pub fn new(rate: u32) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        Self::with_threads(rate, if rate > POOL_RATE { (cores - 1).clamp(1, 3) } else { 1 })
    }
    pub fn with_threads(rate: u32, threads: usize) -> Self {
        assert!(rate_supported(rate), "unsupported sample rate {rate}");
        let hop = (rate / BLOCKS_PER_SECOND) as usize;
        let size = (rate as f64 / BIN_HZ) as usize;
        let fft = FftPlanner::new().plan_fft_forward(size);
        let transform = if threads < 2 {
            Transform::Here(Local::new(fft), vec![C32::default(); size])
        } else {
            let worker = |_| {
                let (tx, jobs) = channel::<Vec<C32>>();
                let (done, rx) = channel();
                let mut l = Local::new(fft.clone());
                // The thread ends when the analyser and with it the sender is dropped.
                std::thread::spawn(move || {
                    for mut x in jobs {
                        l.run(&mut x);
                        if done.send(x).is_err() {
                            break;
                        }
                    }
                });
                (tx, rx)
            };
            Transform::Pool { workers: (0..threads).map(worker).collect(), sent: 0, spare: vec![] }
        };
        Self { hop, size, buf: vec![C32::default(); size - hop], index: 0, transform }
    }
    pub fn size(&self) -> usize {
        self.size
    }
    /// Feed samples; `f` is called with each spectrum (unnormalised FFT order) and its index.
    /// With several threads the results arrive a few blocks later, but always in order.
    pub fn push(&mut self, x: &[C32], mut f: impl FnMut(&[C32], u64)) {
        self.buf.extend_from_slice(x);
        let mut start = 0;
        while self.buf.len() - start >= self.size {
            let block = &self.buf[start..start + self.size];
            start += self.hop;
            match &mut self.transform {
                Transform::Here(l, s) => {
                    s.copy_from_slice(block);
                    l.run(s);
                    f(s, self.index);
                    self.index += 1;
                }
                Transform::Pool { workers, sent, spare } => {
                    let n = workers.len() as u64;
                    if *sent - self.index >= n {
                        let s = workers[(self.index % n) as usize].1.recv().expect("transform thread");
                        f(&s, self.index);
                        self.index += 1;
                        spare.push(s);
                    }
                    let mut s = spare.pop().unwrap_or_default();
                    s.clear();
                    s.extend_from_slice(block);
                    workers[(*sent % n) as usize].0.send(s).expect("transform thread");
                    *sent += 1;
                }
            }
        }
        self.buf.drain(..start);
    }
}

/// One narrow output channel.
pub struct Channel {
    size: usize,
    wide: i64,
    shift: i64,
    response: Vec<C32>,
    ifft: Arc<dyn Fft<f32>>,
    work: Vec<C32>,
    scratch: Vec<C32>,
    /// Residual shift below one bin, per output sample.
    step: C32,
    phase: C32,
}

impl Channel {
    /// `offset`: channel centre relative to the centre of the wide signal.
    pub fn new(wide_rate: u32, offset: f64, rate: u32, low: f64, high: f64) -> Self {
        assert!(rate_supported(rate) && rate <= wide_rate, "unsupported channel rate {rate}");
        let size = (rate as f64 / BIN_HZ) as usize;
        let mut p = FftPlanner::new();
        let ifft = p.plan_fft_inverse(size);
        let wide = (wide_rate as f64 / BIN_HZ) as i64;
        let mut c = Self {
            size,
            wide,
            shift: 0,
            response: Vec::new(),
            work: vec![C32::default(); size],
            scratch: vec![C32::default(); ifft.get_inplace_scratch_len()],
            ifft,
            step: C32::new(1.0, 0.0),
            phase: C32::new(1.0, 0.0),
        };
        c.set_offset(offset, rate);
        c.set_filter(rate, low, high);
        c
    }
    pub fn set_offset(&mut self, offset: f64, rate: u32) {
        self.shift = (offset / BIN_HZ).round() as i64;
        let residual = offset - self.shift as f64 * BIN_HZ;
        let a = -2.0 * std::f64::consts::PI * residual / rate as f64;
        self.step = C32::new(a.cos() as f32, a.sin() as f32);
    }
    pub fn set_filter(&mut self, rate: u32, low: f64, high: f64) {
        let nyquist = rate as f64 / 2.0;
        let (low, high) = (low.max(-nyquist), high.min(nyquist));
        let mut h = filter::bandpass(rate as f64, low, high, self.size / 5 + 1, 7.0);
        h.resize(self.size, C32::default());
        FftPlanner::new().plan_fft_forward(self.size).process(&mut h);
        let scale = 1.0 / self.wide as f32;
        self.response = h.into_iter().map(|c| c * scale).collect();
    }
    /// Append 20 ms of output.
    pub fn process(&mut self, spectrum: &[C32], index: u64, out: &mut Vec<C32>) {
        let (n, wide) = (self.size as i64, self.wide);
        let half = n / 2;
        for k in -half..n - half {
            let src = self.shift + k;
            let dst = k.rem_euclid(n) as usize;
            self.work[dst] = if src >= -wide / 2 && src < wide - wide / 2 {
                spectrum[src.rem_euclid(wide) as usize] * self.response[dst]
            } else {
                C32::default()
            };
        }
        self.ifft.process_with_scratch(&mut self.work, &mut self.scratch);
        // Moving by whole bins restarts the mixer phase in every block; hop/size = 4/5 of a turn per bin.
        let turns = (self.shift.rem_euclid(5) * 4 * (index % 5) as i64).rem_euclid(5) as f32 / 5.0;
        let fix = C32::from_polar(1.0, -2.0 * std::f32::consts::PI * turns);
        out.reserve(self.size * 4 / 5);
        for s in &self.work[self.size / 5..] {
            out.push(s * fix * self.phase);
            self.phase *= self.step;
        }
        self.phase /= self.phase.norm();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    fn tone(rate: u32, f: f64, n: usize) -> Vec<C32> {
        (0..n)
            .map(|i| {
                let a = 2.0 * PI * ((f / rate as f64 * i as f64) % 1.0);
                C32::new(a.cos() as f32, a.sin() as f32)
            })
            .collect()
    }

    /// Residual power after removing the expected tone, in dB relative to it.
    fn error_db(y: &[C32], rate: u32, f: f64) -> f64 {
        let mut acc = num_complex::Complex64::default();
        let rot: Vec<_> = (0..y.len())
            .map(|i| {
                let a = -2.0 * PI * f / rate as f64 * i as f64;
                num_complex::Complex64::new(y[i].re as f64, y[i].im as f64) * num_complex::Complex64::new(a.cos(), a.sin())
            })
            .collect();
        for r in &rot {
            acc += r;
        }
        acc /= y.len() as f64;
        let err: f64 = rot.iter().map(|r| (r - acc).norm_sqr()).sum::<f64>() / y.len() as f64;
        assert!((acc.norm() - 1.0).abs() < 0.02, "gain {}", acc.norm());
        10.0 * (err / acc.norm_sqr()).log10()
    }

    #[test]
    fn tone_is_shifted_cleanly_without_block_artifacts() {
        for (rate, offset, out_rate) in [
            (250_000u32, 33_333.0, 12_000u32),
            (2_400_000, -512_345.6, 48_000),
            (125_000, 1_017.0, 24_000),
            (5_000_000, 1_550_000.0, 240_000),
        ] {
            let x = tone(rate, offset + 1000.0, rate as usize / 2);
            let mut an = Analyzer::new(rate);
            let mut ch = Channel::new(rate, offset, out_rate, -4000.0, 4000.0);
            let mut y = Vec::new();
            for c in x.chunks(16_384) {
                an.push(c, |s, i| ch.process(s, i, &mut y));
            }
            let skip = out_rate as usize / 20;
            let e = error_db(&y[skip..], out_rate, 1000.0);
            assert!(e < -60.0, "{rate} {offset}: {e:.1} dB");
        }
    }

    #[test]
    fn neighbours_are_suppressed() {
        let x = tone(1_000_000, 130_000.0, 400_000);
        let mut an = Analyzer::new(1_000_000);
        let mut ch = Channel::new(1_000_000, 100_000.0, 48_000, -6000.0, 6000.0);
        let mut y = Vec::new();
        an.push(&x, |s, i| ch.process(s, i, &mut y));
        let p = y[5000..].iter().map(|c| c.norm_sqr()).sum::<f32>() / (y.len() - 5000) as f32;
        assert!(crate::db(p) < -65.0, "{}", crate::db(p));
    }

    #[test]
    fn channel_beyond_the_edge_is_silent_not_aliased() {
        let x = tone(250_000, -124_000.0, 100_000);
        let mut an = Analyzer::new(250_000);
        let mut ch = Channel::new(250_000, 126_000.0, 12_000, -5000.0, 5000.0);
        let mut y = Vec::new();
        an.push(&x, |s, i| ch.process(s, i, &mut y));
        let p = y[1000..].iter().map(|c| c.norm_sqr()).sum::<f32>() / (y.len() - 1000) as f32;
        assert!(crate::db(p) < -45.0, "{}", crate::db(p));
    }

    #[test]
    fn threads_do_not_change_the_result() {
        let x = tone(200_000, 12_345.0, 100_000);
        let run = |threads| {
            let mut a = Analyzer::with_threads(200_000, threads);
            let mut out = vec![];
            // Irregular pieces, as devices deliver them.
            for p in x.chunks(3777) {
                a.push(p, |s, i| out.push((i, s.to_vec())));
            }
            out
        };
        let (one, three) = (run(1), run(3));
        assert_eq!(one.len(), 25);
        assert_eq!(three.len(), 22, "three blocks are still on their way");
        assert!(one.iter().zip(&three).all(|(a, b)| a == b));
    }
}
