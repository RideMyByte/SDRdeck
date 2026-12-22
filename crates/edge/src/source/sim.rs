//! Simulated radio world. Lets everyone try and develop the software without hardware.
use super::{Pacer, Source};
use anyhow::{ensure, Result};
use sdrdeck_dsp::{channelizer::rate_supported, C32};
use sdrdeck_proto::{DeviceInfo, Tuning};
use rand::{rngs::SmallRng, Rng, SeedableRng};
use std::f64::consts::TAU;

enum Kind {
    Am,
    Fm { deviation: f64, ctcss: f64 },
    Usb,
    Cw(Vec<bool>),
}
struct Station {
    freq: f64,
    level: f32,
    kind: Kind,
    phase: f64,
}

pub struct Sim {
    rate: u32,
    center: f64,
    stations: Vec<Station>,
    antenna: usize,
    lna: f64,
    noise: Vec<C32>,
    rng: SmallRng,
    /// Samples since start; the content is a function of time so that retuning does not restart it.
    n: u64,
    pacer: Pacer,
}

/// The second one is worse, so that a comparison has something to find.
const ANTENNAS: [(&str, f32); 2] = [("SIM", 0.0), ("SIM indoor", -10.0)];
/// Amplifier in front of a receiver with its own noise. Above this setting strong signals overload it.
const LNA: (f64, f64) = (0.0, 30.0);
const LNA_USUAL: f64 = 20.0;

const UNIT: f64 = 0.06; // seconds per dit, 20 words per minute

fn morse(text: &str) -> Vec<bool> {
    let code = |c| match c {
        'C' => "-.-.", 'Q' => "--.-", 'D' => "-..", 'E' => ".", 'T' => "-", 'S' => "...",
        'O' => "---", 'P' => ".--.", 'N' => "-.", 'H' => "....", 'A' => ".-", 'K' => "-.-", _ => "",
    };
    let mut v = vec![];
    for c in text.chars() {
        if c == ' ' {
            v.extend([false; 4]);
            continue;
        }
        for s in code(c).chars() {
            v.extend(if s == '-' { vec![true; 3] } else { vec![true] });
            v.push(false);
        }
        v.extend([false; 2]);
    }
    v.extend([false; 20]);
    v
}

/// A small endless melody in -1..1.
fn melody(t: f64) -> f64 {
    const NOTES: [f64; 8] = [440.0, 554.37, 659.26, 880.0, 659.26, 554.37, 493.88, 392.0];
    let i = (t * 3.0) as usize;
    let f = NOTES[i % NOTES.len()];
    let decay = (-(t * 3.0).fract() * 2.5).exp();
    ((TAU * f * t).sin() * 0.7 + (TAU * 2.0 * f * t).sin() * 0.2) * decay
}

impl Sim {
    pub fn new() -> Self {
        let mut rng = SmallRng::seed_from_u64(1);
        let mut gauss = || {
            let (a, b): (f32, f32) = (rng.gen_range(1e-9..1.0), rng.gen());
            C32::from_polar((-2.0 * a.ln()).sqrt(), b * std::f32::consts::TAU)
        };
        let noise = (0..1 << 16).map(|_| gauss()).collect();
        let st = |freq, db: f32, kind| Station { freq, level: 10f32.powf(db / 20.0), kind, phase: 0.0 };
        Self {
            rate: 2_000_000,
            center: 98e6,
            antenna: 0,
            lna: LNA_USUAL,
            stations: vec![
                st(1.0e6, -35.0, Kind::Am),
                st(6.07e6, -40.0, Kind::Am),
                st(7.03e6, -50.0, Kind::Cw(morse("CQ CQ DE SDRDECK K"))),
                st(14.2e6, -50.0, Kind::Usb),
                st(97.6e6, -40.0, Kind::Fm { deviation: 60e3, ctcss: 0.0 }),
                st(98.4e6, -50.0, Kind::Fm { deviation: 60e3, ctcss: 0.0 }),
                st(145.5e6, -55.0, Kind::Fm { deviation: 3e3, ctcss: 88.5 }),
                st(446.00625e6, -60.0, Kind::Fm { deviation: 2e3, ctcss: 0.0 }),
            ],
            noise,
            rng: SmallRng::seed_from_u64(2),
            n: 0,
            pacer: Pacer::new(),
        }
    }
}

impl Source for Sim {
    fn info(&self) -> DeviceInfo {
        DeviceInfo {
            id: "sim".into(),
            label: "Simulator".into(),
            driver: "sim".into(),
            rates: vec![250_000, 500_000, 1_000_000, 2_000_000, 2_400_000],
            antennas: ANTENNAS.map(|a| a.0.into()).to_vec(),
            gains: vec![sdrdeck_proto::GainElement { name: "LNA".into(), min: LNA.0, max: LNA.1, step: 1.0 }],
            freq_min: 1e4,
            freq_max: 2e9,
            ..Default::default()
        }
    }
    fn apply(&mut self, t: &Tuning) -> Result<Tuning> {
        if let Some(r) = t.rate {
            ensure!(rate_supported(r) && r <= 10_000_000, "unsupported sample rate {r}");
            self.rate = r;
            self.pacer = Pacer::new();
            self.n = 0;
        }
        self.center = t.center.unwrap_or(self.center);
        if let Some(a) = &t.antenna {
            self.antenna = ANTENNAS.iter().position(|x| x.0 == a).unwrap_or(0);
        }
        if let Some(g) = t.gains.iter().flatten().find(|g| g.0 == "LNA") {
            self.lna = g.1.clamp(LNA.0, LNA.1);
        }
        Ok(Tuning {
            center: Some(self.center),
            rate: Some(self.rate),
            antenna: Some(ANTENNAS[self.antenna].0.into()),
            gains: Some(vec![("LNA".into(), self.lna)]),
            agc: Some(false),
            ..Default::default()
        })
    }
    fn usable_bandwidth(&self) -> f64 {
        self.rate as f64
    }
    fn read(&mut self, buf: &mut [C32]) -> Result<usize> {
        let rate = self.rate as f64;
        // About -110 dBFS per 40 Hz bin at 2 MS/s.
        let level = 10f32.powf(-63.0 / 20.0) / std::f32::consts::SQRT_2;
        let mut pos = self.rng.gen_range(0..self.noise.len());
        for b in buf.iter_mut() {
            *b = self.noise[pos & 0xffff] * level;
            pos += 1;
        }
        let gain = 10f32.powf((ANTENNAS[self.antenna].1 + (self.lna - LNA_USUAL) as f32) / 20.0);
        for s in &mut self.stations {
            let off = s.freq - self.center;
            if off.abs() > rate * 0.49 {
                continue;
            }
            // Message content changes slowly; evaluate it every few samples only.
            let hold = ((self.rate / 96_000).max(1)) as usize;
            for (j, c) in buf.chunks_mut(hold).enumerate() {
                let t = (self.n + (j * hold) as u64) as f64 / rate;
                let m = melody(t);
                let (mut hz, mut amp) = (off, 1.0f64);
                match &s.kind {
                    Kind::Am => amp = 0.5 * (1.0 + 0.8 * m),
                    Kind::Fm { deviation, ctcss } => {
                        hz += deviation * m;
                        if *ctcss > 0.0 {
                            hz += 500.0 * (TAU * ctcss * t).sin();
                        }
                    }
                    Kind::Usb => hz += if (t * 2.0) as u64 % 2 == 0 { 1000.0 } else { 1500.0 },
                    Kind::Cw(k) => amp = k[(t / UNIT) as usize % k.len()] as u8 as f64,
                }
                let step = C32::from_polar(1.0, (TAU * hz / rate) as f32);
                let mut p = C32::from_polar(s.level * gain * amp as f32, s.phase as f32);
                for v in c.iter_mut() {
                    *v += p;
                    p *= step;
                }
                s.phase = (s.phase + TAU * hz / rate * c.len() as f64) % TAU;
            }
        }
        self.n += buf.len() as u64;
        self.pacer.wait(buf.len(), self.rate);
        Ok(buf.len())
    }
}
