//! Power spectra for the waterfall, derived from the channeliser's FFT.
use crate::C32;

/// Averages Hann-windowed power over several blocks, in natural (low to high) frequency order.
pub struct Averager {
    acc: Vec<f32>,
    count: u32,
}
impl Averager {
    pub fn new(size: usize) -> Self {
        Self { acc: vec![0.0; size], count: 0 }
    }
    pub fn count(&self) -> u32 {
        self.count
    }
    /// The spectrum is of an unwindowed block. Multiplying by a Hann window in time equals the
    /// three-point kernel [-1/4, 1/2, -1/4] in frequency.
    pub fn add(&mut self, s: &[C32]) {
        let n = s.len();
        debug_assert_eq!(n, self.acc.len());
        let half = n / 2;
        // Coherent gain of the window is 1/2; undo it so a full-scale tone reads 0 dBFS.
        let k = 1.0 / n as f32;
        let mut put = |dst: usize, l: C32, c: C32, r: C32| {
            let v = (c - (l + r) * 0.5) * k;
            self.acc[dst] += v.norm_sqr();
        };
        for i in 1..n - 1 {
            let dst = if i < n - half { i + half } else { i - (n - half) };
            put(dst, s[i - 1], s[i], s[i + 1]);
        }
        put(half, s[n - 1], s[0], s[1]);
        put(half - 1, s[n - 2], s[n - 1], s[0]);
        self.count += 1;
    }
    /// Mean power per bin; clears the accumulator.
    pub fn take(&mut self, out: &mut Vec<f32>) {
        let k = 1.0 / self.count.max(1) as f32;
        out.clear();
        out.extend(self.acc.iter().map(|v| v * k));
        self.acc.fill(0.0);
        self.count = 0;
    }
}

/// Mean spectrum of a stream, whatever the size of its pieces.
pub struct Power {
    fft: std::sync::Arc<dyn rustfft::Fft<f32>>,
    buf: Vec<C32>,
    avg: Averager,
}
impl Power {
    pub fn new(size: usize) -> Self {
        Self { fft: rustfft::FftPlanner::new().plan_fft_forward(size), buf: Vec::with_capacity(size), avg: Averager::new(size) }
    }
    pub fn feed(&mut self, mut x: &[C32]) {
        let n = self.fft.len();
        while !x.is_empty() {
            let k = (n - self.buf.len()).min(x.len());
            self.buf.extend_from_slice(&x[..k]);
            x = &x[k..];
            if self.buf.len() == n {
                self.fft.process(&mut self.buf);
                self.avg.add(&self.buf);
                self.buf.clear();
            }
        }
    }
    pub fn take(&mut self) -> Vec<f32> {
        let mut v = vec![];
        self.avg.take(&mut v);
        v
    }
}

/// Reduce a part of the spectrum to `bins` points in dB. Points outside the data are `floor`.
/// Uses a mix of peak and mean so that narrow signals stay visible when zoomed out.
pub fn render(power: &[f32], rate: f64, offset: f64, span: f64, bins: usize, floor: f32) -> Vec<f32> {
    let n = power.len() as f64;
    let hz = rate / n;
    let first = (offset - span / 2.0 + rate / 2.0) / hz;
    let step = span / hz / bins as f64;
    (0..bins)
        .map(|b| {
            let a = first + b as f64 * step;
            let e = a + step;
            if e <= 0.0 || a >= n {
                return floor;
            }
            if step <= 1.0 {
                // Zoomed in beyond the FFT resolution: interpolate.
                let x = (a + step / 2.0 - 0.5).clamp(0.0, n - 1.0);
                let i = x as usize;
                let t = (x - i as f64) as f32;
                let j = (i + 1).min(power.len() - 1);
                return crate::db(power[i]) * (1.0 - t) + crate::db(power[j]) * t;
            }
            let (i, j) = (a.max(0.0) as usize, (e.ceil().min(n)) as usize);
            let s = &power[i..j.max(i + 1)];
            let (mut m, mut p) = (0.0f32, 0.0f32);
            for &v in s {
                m += v;
                p = p.max(v);
            }
            0.5 * (crate::db(p) + crate::db(m / s.len() as f32))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channelizer::Analyzer;

    fn spectrum_of(rate: u32, f: f64) -> Vec<f32> {
        let x: Vec<C32> = (0..rate as usize / 4)
            .map(|i| {
                let a = 2.0 * std::f64::consts::PI * ((f / rate as f64 * i as f64) % 1.0);
                C32::new(a.cos() as f32, a.sin() as f32)
            })
            .collect();
        let mut an = Analyzer::new(rate);
        let mut av = Averager::new(an.size());
        let mut first = true;
        // The very first block contains the zero history.
        an.push(&x, |s, _| if std::mem::take(&mut first) {} else { av.add(s) });
        let mut p = Vec::new();
        av.take(&mut p);
        p
    }

    #[test]
    fn tone_lands_in_the_right_bin_at_full_scale() {
        for f in [-100_000.0, -40.0, 0.0, 40.0, 77_000.0] {
            let p = spectrum_of(250_000, f);
            let (i, v) = p.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap();
            assert_eq!(i as f64 * 40.0 - 125_000.0, f);
            assert!(crate::db(*v).abs() < 0.1, "{}", crate::db(*v));
        }
    }

    #[test]
    fn odd_fft_size_keeps_the_frequency_axis() {
        let p = spectrum_of(125_000, 20_000.0);
        assert_eq!(p.len(), 3125);
        let i = p.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap().0;
        assert_eq!(i - 1562, 500);
    }

    #[test]
    fn render_marks_missing_parts_and_finds_the_peak() {
        let p = spectrum_of(250_000, 50_000.0);
        let v = render(&p, 250_000.0, 50_000.0, 400_000.0, 400, -150.0);
        assert_eq!(v[399], -150.0);
        let i = v.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap().0;
        assert!((199..=200).contains(&i), "{i}");
    }
}
