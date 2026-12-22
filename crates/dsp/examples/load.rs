//! Processor time per second of signal, to judge what a computer can handle.
use sdrdeck_dsp::{channelizer::{Analyzer, Channel}, spectrum::Averager, C32};
use std::time::Instant;

fn main() {
    for rate in [2_000_000u32, 5_000_000, 8_000_000, 10_000_000] {
        let x: Vec<C32> = (0..rate / 100).map(|i| C32::from_polar(0.1, (i * i % 1000) as f32)).collect();
        let mut a = Analyzer::new(rate);
        let t = Instant::now();
        (0..200).for_each(|_| a.push(&x, |_, _| {}));
        let fft = t.elapsed().as_secs_f32() / 2.0;
        let mut avg = Averager::new(a.size());
        let t = Instant::now();
        (0..200).for_each(|_| a.push(&x, |s, _| avg.add(s)));
        let power = t.elapsed().as_secs_f32() / 2.0 - fft;
        let mut wide = Channel::new(rate, 0.0, 2_400_000.min(rate / 2), -0.4e6, 0.4e6);
        let mut out = vec![];
        let t = Instant::now();
        (0..200).for_each(|_| a.push(&x, |s, i| { out.clear(); wide.process(s, i, &mut out) }));
        let w = t.elapsed().as_secs_f32() / 2.0 - fft;
        println!("{:>5.1} MS/s: FFT {:>4.0} %  spectrum {:>4.0} %  wide channel {:>4.0} %", rate as f32 / 1e6, fft * 100.0, power * 100.0, w * 100.0);
    }
}
