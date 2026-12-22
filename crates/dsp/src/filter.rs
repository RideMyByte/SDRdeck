//! FIR design and streaming filters.
use crate::C32;
use std::f64::consts::PI;

fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
    while term > sum * 1e-12 {
        term *= (x / (2.0 * k)).powi(2);
        sum += term;
        k += 1.0;
    }
    sum
}

/// Complex band-pass, Kaiser windowed. `low` and `high` are in Hz and may be negative.
pub fn bandpass(rate: f64, low: f64, high: f64, taps: usize, beta: f64) -> Vec<C32> {
    let taps = taps.max(1);
    let mid = (taps - 1) as f64 / 2.0;
    let half = ((high - low) / 2.0).max(1.0) / rate;
    let centre = (high + low) / 2.0 / rate;
    let norm = bessel_i0(beta);
    (0..taps)
        .map(|i| {
            let t = i as f64 - mid;
            let sinc = if t.abs() < 1e-9 { 2.0 * half } else { (2.0 * PI * half * t).sin() / (PI * t) };
            let w = if mid > 0.0 { bessel_i0(beta * (1.0 - (t / mid).powi(2)).max(0.0).sqrt()) / norm } else { 1.0 };
            let a = 2.0 * PI * centre * t;
            C32::new((sinc * w * a.cos()) as f32, (sinc * w * a.sin()) as f32)
        })
        .collect()
}

pub fn lowpass(rate: f64, cutoff: f64, taps: usize, beta: f64) -> Vec<f32> {
    bandpass(rate, -cutoff, cutoff, taps, beta).into_iter().map(|c| c.re).collect()
}

/// Streaming complex FIR.
pub struct ComplexFir {
    taps: Vec<C32>,
    hist: Vec<C32>,
}
impl ComplexFir {
    pub fn new(mut taps: Vec<C32>) -> Self {
        taps.reverse();
        let n = taps.len() - 1;
        Self { taps, hist: vec![C32::default(); n] }
    }
    /// Replace the response without a gap in the signal.
    pub fn set_taps(&mut self, mut taps: Vec<C32>) {
        taps.reverse();
        let n = taps.len() - 1;
        let keep = self.hist.len().min(n);
        let mut h = vec![C32::default(); n];
        h[n - keep..].copy_from_slice(&self.hist[self.hist.len() - keep..]);
        self.hist = h;
        self.taps = taps;
    }
    pub fn process(&mut self, x: &mut [C32]) {
        let n = self.hist.len();
        let mut buf = std::mem::take(&mut self.hist);
        buf.extend_from_slice(x);
        for (i, y) in x.iter_mut().enumerate() {
            let (mut re, mut im) = (0.0f32, 0.0f32);
            for (a, b) in buf[i..i + n + 1].iter().zip(&self.taps) {
                re += a.re * b.re - a.im * b.im;
                im += a.re * b.im + a.im * b.re;
            }
            *y = C32::new(re, im);
        }
        buf.drain(..buf.len() - n);
        self.hist = buf;
    }
}

/// Streaming real FIR with integer decimation.
pub struct Decimator {
    taps: Vec<f32>,
    hist: Vec<f32>,
    factor: usize,
    skip: usize,
}
impl Decimator {
    pub fn new(mut taps: Vec<f32>, factor: usize) -> Self {
        taps.reverse();
        let n = taps.len() - 1;
        Self { taps, hist: vec![0.0; n], factor: factor.max(1), skip: 0 }
    }
    pub fn process(&mut self, x: &[f32], out: &mut Vec<f32>) {
        let n = self.taps.len();
        self.hist.extend_from_slice(x);
        let mut i = self.skip;
        while i + n <= self.hist.len() {
            out.push(self.hist[i..i + n].iter().zip(&self.taps).map(|(a, b)| a * b).sum());
            i += self.factor;
        }
        let consumed = i.min(self.hist.len() + 1 - n);
        self.skip = i - consumed;
        self.hist.drain(..consumed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gain_at(taps: &[C32], rate: f64, f: f64) -> f64 {
        let mut s = num_complex::Complex64::default();
        for (i, t) in taps.iter().enumerate() {
            let a = -2.0 * PI * f / rate * i as f64;
            s += num_complex::Complex64::new(t.re as f64, t.im as f64) * num_complex::Complex64::new(a.cos(), a.sin());
        }
        20.0 * s.norm().log10()
    }

    #[test]
    fn bandpass_passes_and_rejects() {
        let t = bandpass(12000.0, 300.0, 2700.0, 301, 7.0);
        assert!(gain_at(&t, 12000.0, 1500.0).abs() < 0.1);
        assert!(gain_at(&t, 12000.0, -1500.0) < -60.0);
        assert!(gain_at(&t, 12000.0, 3100.0) < -60.0);
    }

    #[test]
    fn decimator_is_independent_of_block_size() {
        let x: Vec<f32> = (0..1000).map(|i| (i as f32 * 0.05).sin()).collect();
        let t = lowpass(1.0, 0.08, 41, 6.0);
        let (mut a, mut b) = (Vec::new(), Vec::new());
        Decimator::new(t.clone(), 5).process(&x, &mut a);
        let mut d = Decimator::new(t, 5);
        for c in x.chunks(7) {
            d.process(c, &mut b);
        }
        assert_eq!(a.len(), 200);
        assert_eq!(a, b);
    }

    #[test]
    fn complex_fir_is_independent_of_block_size() {
        let x: Vec<C32> = (0..500).map(|i| C32::from_polar(1.0, i as f32 * 0.3)).collect();
        let t = bandpass(1.0, -0.1, 0.2, 63, 6.0);
        let mut a = x.clone();
        ComplexFir::new(t.clone()).process(&mut a);
        let mut f = ComplexFir::new(t);
        let mut b = Vec::new();
        for c in x.chunks(13) {
            let mut v = c.to_vec();
            f.process(&mut v);
            b.extend(v);
        }
        for (p, q) in a.iter().zip(&b) {
            assert!((p - q).norm() < 1e-6);
        }
    }
}
