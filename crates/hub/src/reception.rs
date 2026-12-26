//! What a satellite pass was like: signal strength over time, and the received signal itself, so that a
//! weak pass can be decoded again. The figures stay when the recording is deleted.
use crate::{decoder::manifest::Signal, satellites::Orbit, App};
use anyhow::Result;
use sdrdeck_dsp::{spectrum::Power, C32};
use rusqlite::params;
use serde::Serialize;
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::sync::mpsc::{sync_channel, SyncSender};

pub const RAW: &str = "signal.cs16";
/// Raw data of a pass is large; nobody decodes it again after this time.
const RAW_DAYS: u64 = 2;
/// Leave this much space for everything else.
const SPARE: u64 = 5_000_000_000;
/// One point of the curve in seconds.
const POINT: f64 = 10.0;
/// Packets are looked for in steps of this many seconds. The strongest step of plain noise is this much
/// above the average one in dB.
const STEP: f64 = 0.2;
const CHANCE: f32 = 0.9;

/// Strength of a signal compared with the free edges of its channel.
pub struct Meter {
    power: Power,
    signal: Signal,
    rate: f64,
    seen: f64,
    /// Strength of every step of the point that is being measured.
    steps: Vec<f32>,
    /// Milliseconds since 1970 and dB.
    pub points: Vec<(i64, f32)>,
    /// Spectrum of every point, as its excess over the noise.
    spectra: Vec<Vec<f32>>,
    sum: Vec<f32>,
}
impl Meter {
    const BINS: usize = 1024;
    pub fn new(rate: u32, signal: Signal) -> Self {
        Self { power: Power::new(Self::BINS), signal, rate: rate as f64, seen: 0.0, steps: vec![], points: vec![], spectra: vec![], sum: vec![0.0; Self::BINS] }
    }
    pub fn feed(&mut self, x: &[C32], now: i64) {
        self.power.feed(x);
        self.seen += x.len() as f64;
        let packets = self.signal.packets;
        if self.seen < self.rate * if packets { STEP } else { POINT } {
            return;
        }
        self.seen = 0.0;
        let p = self.power.take();
        let (inside, (a, b)) = (self.signal.inside, self.signal.outside);
        // The median ignores narrow disturbances.
        let level = |range: &dyn Fn(f64) -> bool| {
            let mut v: Vec<f32> = p.iter().enumerate().filter(|(i, _)| range((*i as f64 - Self::BINS as f64 / 2.0) * self.rate / Self::BINS as f64)).map(|(_, v)| *v).collect();
            v.sort_by(f32::total_cmp);
            v.get(v.len() / 2).copied().unwrap_or(0.0) + 1e-20
        };
        // Electronics nearby makes broad humps that drift through the channel. A real signal falls off on
        // both sides, so the worse side counts.
        let side = |s: f64| 10.0 * (level(&|f| (inside * 0.4..inside).contains(&(f * s))) / level(&|f| (a..=b).contains(&(f * s)))).log10();
        let mut db = side(1.0).min(side(-1.0));
        self.sum.iter_mut().zip(&p).for_each(|(s, v)| *s += v);
        if packets {
            self.steps.push(db);
            if self.steps.len() < (POINT / STEP) as usize {
                return;
            }
            let mut v = std::mem::take(&mut self.steps);
            v.sort_by(f32::total_cmp);
            db = v[v.len() / 2].max(v[v.len() - 1] - CHANCE);
        }
        let mut sum = std::mem::replace(&mut self.sum, vec![0.0; Self::BINS]);
        let mut v = sum.clone();
        v.sort_by(f32::total_cmp);
        let floor = v[v.len() / 2] + 1e-20;
        sum.iter_mut().for_each(|s| *s = (*s / floor - 1.0).max(0.0));
        self.spectra.push(sum);
        self.points.push((now, (db * 10.0).round() / 10.0));
    }
    /// Which points owe their strength to a transmitter on the ground. The channel follows the satellite,
    /// `shift` says by how many Hz at a time, so a signal from the ground wanders through it in the opposite
    /// way. A point counts as such when its spectrum is found again in the points around it where a fixed
    /// transmitter would be, better than where the satellite would be.
    pub fn ground(&self, shift: &dyn Fn(i64) -> f64) -> Vec<bool> {
        let hz = self.rate / Self::BINS as f64;
        let n = self.points.len().min(self.spectra.len());
        let mid = Self::BINS as isize / 2;
        let alike = |x: &[f32], y: &[f32], d: isize| -> f64 {
            (0..Self::BINS as isize)
                .filter(|k| (k - mid).abs() > 4 && (0..Self::BINS as isize).contains(&(k + d)))
                .map(|k| x[k as usize] as f64 * y[(k + d) as usize] as f64)
                .sum()
        };
        (0..n)
            .map(|i| {
                if self.points[i].1 < 2.0 {
                    return false;
                }
                let (mut sky, mut ground) = (0.0, 0.0);
                for j in i.saturating_sub(6)..(i + 7).min(n) {
                    let d = ((shift(self.points[i].0) - shift(self.points[j].0)) / hz).round() as isize;
                    // Too little movement says nothing.
                    if d.abs() < 4 {
                        continue;
                    }
                    sky += alike(&self.spectra[i], &self.spectra[j], 0);
                    ground += alike(&self.spectra[i], &self.spectra[j], d);
                }
                // A wide signal overlaps itself in both places, so a small lead already decides.
                ground > 1.05 * sky && ground > 0.0
            })
            .collect()
    }
    /// Whether the satellite sent a carrier where its modulation leaves none. A narrow line far above its
    /// surroundings has to stay in its place for a minute while the channel follows the satellite; one from
    /// the ground or from the receiver itself would wander.
    pub fn carrier(&self, shift: &dyn Fn(i64) -> f64) -> bool {
        const ABOVE: f32 = 16.0; // 12 dB
        const POINTS: usize = 6;
        if !self.signal.suppressed {
            return false;
        }
        let hz = self.rate / Self::BINS as f64;
        let mid = Self::BINS / 2;
        let reach = ((self.signal.outside.0 / hz) as usize).min(mid - 32);
        let lines: Vec<(i64, usize)> = self
            .points
            .iter()
            .zip(&self.spectra)
            .filter_map(|(p, s)| {
                let top = (mid - reach..=mid + reach).max_by(|a, b| s[*a].total_cmp(&s[*b]))?;
                let mut near: Vec<f32> = (top - 30..top - 3).chain(top + 4..top + 31).map(|i| s[i] + 1.0).collect();
                near.sort_by(f32::total_cmp);
                (s[top] + 1.0 > ABOVE * near[near.len() / 2]).then_some((p.0, top))
            })
            .collect();
        lines.iter().any(|(_, place)| {
            let v: Vec<f64> = lines.iter().filter(|(_, l)| l.abs_diff(*place) <= 2).map(|(t, _)| shift(*t)).collect();
            let (low, high) = v.iter().fold((f64::MAX, f64::MIN), |m, x| (m.0.min(*x), m.1.max(*x)));
            v.len() >= POINTS && high - low > 10.0 * hz
        })
    }
}

/// Writes the signal from a thread of its own: a slow SD card must never hold up reception.
pub struct Raw {
    to: Option<SyncSender<Vec<u8>>>,
    gain: Option<f32>,
}
impl Raw {
    pub fn new(path: &Path) -> Result<Self> {
        let mut f = std::io::BufWriter::with_capacity(1 << 20, std::fs::File::create(path)?);
        let (to, from) = sync_channel::<Vec<u8>>(256);
        let path = path.to_path_buf();
        std::thread::Builder::new().name("raw".into()).spawn(move || {
            let r = from.iter().try_for_each(|b| f.write_all(&b)).and_then(|_| f.flush());
            if let Err(e) = r {
                tracing::warn!("raw data: {e}");
                let _ = std::fs::remove_file(path);
            }
        })?;
        Ok(Self { to: Some(to), gain: None })
    }
    pub fn feed(&mut self, x: &[C32]) {
        let Some(to) = &self.to else { return };
        // One gain for the whole pass, with room for a signal far above the noise at the start.
        let k = *self.gain.get_or_insert_with(|| 32_767.0 / 16.0 / x.iter().fold(1e-7f32, |p, v| p.max(v.re.abs()).max(v.im.abs())));
        let b = x.iter().flat_map(|v| [v.re, v.im]).flat_map(|v| ((v * k).clamp(-32_768.0, 32_767.0) as i16).to_le_bytes()).collect();
        if to.try_send(b).is_err() {
            tracing::warn!("raw data: the disk is too slow, the rest is left out");
            self.to = None;
        }
    }
}

/// Everything that listens in while a decoder records.
#[derive(Default)]
pub struct Tap {
    pub meter: Option<Meter>,
    pub raw: Option<Raw>,
}
impl Tap {
    pub fn feed(&mut self, x: &[C32]) {
        if let Some(m) = &mut self.meter {
            m.feed(x, crate::now_ms());
        }
        if let Some(r) = &mut self.raw {
            r.feed(x);
        }
    }
}

pub fn free_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let p = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: a valid path and a structure that the call fills in.
    unsafe {
        let mut s: libc::statvfs = std::mem::zeroed();
        (libc::statvfs(p.as_ptr(), &mut s) == 0).then(|| s.f_bavail * s.f_frsize)
    }
}
/// Raw data of earlier passes goes after some days, and at once when space is short.
pub fn make_room(recordings: &Path, bytes: u64) -> bool {
    let mut v: Vec<_> = std::fs::read_dir(recordings)
        .into_iter()
        .flatten()
        .flatten()
        .map(|d| d.path().join(RAW))
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p)))
        .collect();
    v.sort();
    let enough = || free_space(recordings).is_none_or(|f| f > SPARE + bytes);
    for (t, p) in v {
        if t.elapsed().is_ok_and(|a| a.as_secs() > RAW_DAYS * 86_400) || !enough() {
            let _ = std::fs::remove_file(p);
        }
    }
    enough()
}

#[derive(Clone, Debug, Serialize)]
pub struct Reception {
    /// The recording, as long as it exists.
    pub recording: i64,
    pub satellite: u32,
    pub name: String,
    pub start: i64,
    pub antenna: Option<String>,
    /// Highest elevation in degrees.
    pub elevation: f64,
    /// Best strength in dB that lasted for half a minute, or that three packets had; transmitters on the ground do not count.
    pub best: f64,
    /// Seconds in which the decoder was locked to the signal.
    pub locked: i64,
    /// Something was received: a picture or data.
    pub picture: bool,
    /// The satellite sent a carrier instead of data.
    pub carrier: bool,
    /// The decoder; only filled when reading.
    pub record: Option<String>,
    /// Seconds since the start, dB, elevation, azimuth.
    pub curve: Value,
}

/// The best value that lasted for three points; a single one may be a disturbance. Packets need not come
/// in every point, so any three count there.
pub fn best(points: &[(i64, f32)], packets: bool) -> f64 {
    if packets {
        let mut v: Vec<f32> = points.iter().map(|p| p.1).collect();
        v.sort_by(f32::total_cmp);
        return v.iter().rev().nth(2).map_or(0.0, |v| *v as f64);
    }
    points.windows(3).map(|w| w.iter().fold(f32::MAX, |m, p| m.min(p.1)) as f64).max_by(f64::total_cmp).unwrap_or(0.0)
}
/// The fifth value says that a transmitter on the ground made the strength.
pub fn curve(points: &[(i64, f32)], ground: &[bool], start: i64, orbit: Option<&Orbit>, station: Option<(f64, f64)>) -> Value {
    points
        .iter()
        .enumerate()
        .map(|(i, (t, db))| {
            let l = orbit.zip(station).and_then(|(o, s)| o.look(s, *t));
            json!([(t - start) / 1000, (*db as f64 * 10.0).round() / 10.0, l.map(|l| l.0.round()), l.map(|l| l.1.round()), ground.get(i).copied().unwrap_or(false)])
        })
        .collect()
}
pub fn save(app: &App, r: &Reception) -> Result<()> {
    app.db.conn().execute(
        "INSERT INTO receptions(recording,satellite,name,start,antenna,elevation,best,locked,picture,curve,carrier) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        params![r.recording, r.satellite, r.name, r.start, r.antenna, r.elevation, r.best, r.locked, r.picture, r.curve.to_string(), r.carrier],
    )?;
    Ok(())
}
pub fn list(app: &App) -> Result<Vec<Reception>> {
    let c = app.db.conn();
    let mut s = c.prepare("SELECT recording,satellite,name,start,antenna,elevation,best,locked,picture,curve,carrier FROM receptions ORDER BY start DESC LIMIT 300")?;
    let v = s
        .query_map([], |r| {
            Ok(Reception {
                recording: r.get(0)?, satellite: r.get(1)?, name: r.get(2)?, start: r.get(3)?, antenna: r.get(4)?, elevation: r.get(5)?,
                best: r.get(6)?, locked: r.get(7)?, picture: r.get(8)?, carrier: r.get(10)?, record: None, curve: serde_json::from_str(&r.get::<_, String>(9)?).unwrap_or_default(),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(v.into_iter().map(|r: Reception| Reception { record: app.planner.records(r.satellite), ..r }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn noise(n: usize, seed: &mut u32) -> Vec<C32> {
        let mut r = || {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *seed as f32 / u32::MAX as f32 - 0.5
        };
        (0..n).map(|_| C32::new(r(), r())).collect()
    }
    #[test]
    fn strength_of_a_wide_signal() {
        let mut m = Meter::new(150_000, Signal { inside: 30_000.0, outside: (60_000.0, 68_000.0), packets: false, suppressed: false, file: None, file_rate: 0.0 });
        let mut seed = 1;
        m.feed(&noise(1_500_000, &mut seed), 1000);
        // Random phase steps every second sample fill the middle of the channel.
        let mut x = noise(1_500_000, &mut seed);
        let s = noise(750_000, &mut seed);
        x.iter_mut().enumerate().for_each(|(i, v)| *v += s[i / 2] * 3.0);
        m.feed(&x, 2000);
        assert!(m.points[0].1.abs() < 0.5, "{:?}", m.points);
        assert!((6.0..15.0).contains(&m.points[1].1), "{:?}", m.points);
    }
    #[test]
    fn a_transmitter_on_the_ground_is_told_apart() {
        // The channel follows a satellite whose Doppler shift falls by 300 Hz every 10 s.
        let shift = |t: i64| 6000.0 - 300.0 * (t / 10_000) as f64;
        let signal = Signal { inside: 1000.0, outside: (14_000.0, 19_000.0), packets: false, suppressed: false, file: None, file_rate: 0.0 };
        let mut seed = 7;
        for (ground, width) in [(false, 1500.0), (true, 1500.0), (true, 9000.0), (false, 9000.0)] {
            let mut m = Meter::new(48_000, signal.clone());
            for point in 0..30i64 {
                let t = point * 10_000;
                // In the channel a fixed transmitter sits at minus the shift, the satellite stays in the middle.
                let at = if ground { 1500.0 - shift(t) } else { 0.0 } as f32;
                // A flat band of the given width with sharp edges: tones 300 Hz apart with random phases.
                let mut tones: Vec<(C32, C32)> = (0..=(width / 300.0) as usize)
                    .map(|k| {
                        let f = at - width as f32 / 2.0 + k as f32 * 300.0;
                        (C32::from_polar(1.0, noise(1, &mut seed)[0].re * 6.3), C32::from_polar(1.0, 2.0 * std::f32::consts::PI * f / 48_000.0))
                    })
                    .collect();
                let gain = 3.0 / (tones.len() as f32).sqrt();
                let mut x = noise(480_000, &mut seed);
                for v in x.iter_mut() {
                    for (z, w) in tones.iter_mut() {
                        *v += *z * gain;
                        *z *= *w;
                    }
                }
                for c in x.chunks(4800) {
                    m.feed(c, t);
                }
            }
            let g = m.ground(&shift);
            let strong: Vec<bool> = m.points.iter().zip(&g).filter(|(p, _)| p.1 >= 2.0).map(|(_, g)| *g).collect();
            assert!(!strong.is_empty(), "{ground} {width}: nothing strong {:?}", m.points);
            let share = strong.iter().filter(|g| **g).count() as f64 / strong.len() as f64;
            assert!(if ground { share >= 0.75 } else { share < 0.1 }, "{ground} {width}: {share} {:?}", m.points);
        }
    }
    #[test]
    fn a_carrier_without_data_is_noticed() {
        let shift = |t: i64| 3000.0 - 300.0 * (t / 10_000) as f64;
        let mut seed = 3;
        // Line from the satellite, line from the ground, wide signal without a line, line where one belongs.
        for (line, ground, wide, suppressed) in [(0.4, false, 1.0, true), (0.4, true, 1.0, true), (0.0, false, 3.0, true), (0.4, false, 1.0, false)] {
            let mut m = Meter::new(48_000, Signal { inside: 10_000.0, outside: (18_000.0, 22_000.0), packets: false, suppressed, file: None, file_rate: 0.0 });
            for point in 0..20i64 {
                let t = point * 10_000;
                let f = if ground { -shift(t) } else { -800.0 } as f32;
                let (mut z, w) = (C32::new(line, 0.0), C32::from_polar(1.0, 2.0 * std::f32::consts::PI * f / 48_000.0));
                let (mut x, s) = (noise(480_000, &mut seed), noise(240_000, &mut seed));
                for (i, v) in x.iter_mut().enumerate() {
                    *v += z + s[i / 2] * wide;
                    z *= w;
                }
                x.chunks(4800).for_each(|c| m.feed(c, t));
            }
            assert_eq!(m.carrier(&shift), suppressed && line > 0.0 && !ground, "{line} {ground} {wide} {suppressed}");
        }
    }
    /// The same for a stored Meteor pass: SDRDECK_SIGNAL=signal.cs16 cargo test stored_carrier -- --ignored --nocapture
    #[test]
    #[ignore]
    fn stored_carrier() {
        let mut f = std::io::BufReader::new(std::fs::File::open(std::env::var("SDRDECK_SIGNAL").unwrap()).unwrap());
        let mut m = Meter::new(150_000, Signal { inside: 30_000.0, outside: (61_000.0, 68_000.0), packets: false, suppressed: true, file: None, file_rate: 0.0 });
        let (mut b, mut t) = (vec![0u8; 60_000], 0);
        while std::io::Read::read_exact(&mut f, &mut b).is_ok() {
            let x: Vec<C32> = b.chunks_exact(4).map(|v| C32::new(i16::from_le_bytes([v[0], v[1]]) as f32, i16::from_le_bytes([v[2], v[3]]) as f32)).collect();
            m.feed(&x, t);
            t += 100;
        }
        // Roughly the Doppler shift of a high pass.
        println!("carrier {}", m.carrier(&|t| 3000.0 - 6.5 * t as f64 / 1000.0));
    }
    #[test]
    fn a_short_peak_is_not_the_best() {
        let p = |v: &[f32]| v.iter().map(|d| (0, *d)).collect::<Vec<_>>();
        assert_eq!(best(&p(&[0.0, 9.0, 0.0, 2.0, 3.0, 2.5, 0.0]), false), 2.0);
        assert_eq!(best(&[], false), 0.0);
        assert_eq!(best(&p(&[0.0, 9.0, 0.0, 8.0, 0.0, 7.0, 0.0]), true), 7.0);
        assert_eq!(best(&p(&[9.0, 8.0]), true), 0.0);
    }
    #[test]
    fn short_packets_are_seen() {
        let signal = |packets| Signal { inside: 1000.0, outside: (14_000.0, 19_000.0), packets, suppressed: false, file: None, file_rate: 0.0 };
        let (mut long, mut short, mut seed) = (Meter::new(48_000, signal(false)), Meter::new(48_000, signal(true)), 1);
        for point in 0..3 {
            let mut x = noise(480_000, &mut seed);
            // Nothing, then one packet of 0.3 s, then a signal all the time.
            let on = [0, 14_400, 480_000][point];
            let s = noise(120_000, &mut seed);
            x.iter_mut().skip(if point == 1 { 100_000 } else { 0 }).take(on).enumerate().for_each(|(i, v)| *v += s[i / 4] * 2.0);
            for c in x.chunks(960) {
                long.feed(c, point as i64);
                short.feed(c, point as i64);
            }
        }
        let (l, s): (Vec<f32>, Vec<f32>) = (long.points.iter().map(|p| p.1).collect(), short.points.iter().map(|p| p.1).collect());
        assert!(s.len() == 3 && s[0].abs() < 2.0 && s[1] > 5.0 && l[1] < 3.0, "{l:?} {s:?}");
        assert!((s[2] - l[2]).abs() < 2.5, "{l:?} {s:?}");
    }
    /// Shows the curve of a stored signal: SDRDECK_SIGNAL=signal.cs16 cargo test stored_signal -- --ignored --nocapture
    #[test]
    #[ignore]
    fn stored_signal() {
        let b = std::fs::read(std::env::var("SDRDECK_SIGNAL").unwrap()).unwrap();
        let x: Vec<C32> = b.chunks_exact(4).map(|v| C32::new(i16::from_le_bytes([v[0], v[1]]) as f32, i16::from_le_bytes([v[2], v[3]]) as f32)).collect();
        let mut m = Meter::new(48_000, Signal { inside: 1000.0, outside: (14_000.0, 19_000.0), packets: true, suppressed: false, file: None, file_rate: 0.0 });
        // Optional: SDRDECK_PASS="norad start-ms lat lon orbits.tle" to look for transmitters on the ground.
        let pass = std::env::var("SDRDECK_PASS").ok();
        let p: Vec<&str> = pass.as_deref().map(|p| p.split(' ').collect()).unwrap_or_default();
        let start: i64 = p.get(1).map_or(0, |s| s.parse().unwrap());
        x.chunks(960).enumerate().for_each(|(i, c)| m.feed(c, start + i as i64 * 20));
        println!("best {} {:?}", best(&m.points, true), m.points.iter().map(|p| p.1).collect::<Vec<_>>());
        if p.len() == 5 {
            let o = crate::satellites::find(&std::fs::read_to_string(p[4]).unwrap(), p[0].parse().unwrap()).unwrap();
            let (station, freq) = ((p[2].parse().unwrap(), p[3].parse().unwrap()), 435_725_000.0);
            let g = m.ground(&|t| freq * o.doppler(station, t) - freq);
            let kept: Vec<(i64, f32)> = m.points.iter().zip(&g).filter(|(_, g)| !**g).map(|(p, _)| *p).collect();
            println!("ground {:?}", m.points.iter().zip(&g).filter(|(_, g)| **g).map(|(p, _)| ((p.0 - start) / 1000, p.1)).collect::<Vec<_>>());
            println!("best without them {}", best(&kept, true));
        }
    }
    #[test]
    fn raw_data_arrives_complete_and_old_data_goes() {
        let d = std::env::temp_dir().join(format!("sdrdeck-raw-{}", std::process::id()));
        std::fs::create_dir_all(d.join("1")).unwrap();
        let p = d.join("1").join(RAW);
        let mut r = Raw::new(&p).unwrap();
        r.feed(&[C32::new(0.5, -0.5); 100]);
        r.feed(&[C32::new(1.0, 0.0); 100]);
        drop(r);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let b = std::fs::read(&p).unwrap();
        assert_eq!(b.len(), 800);
        let v = |i: usize| i16::from_le_bytes([b[i], b[i + 1]]);
        assert!((v(0) - 2047).abs() < 2 && (v(400) - 4095).abs() < 2, "{} {}", v(0), v(400));
        make_room(&d, 0);
        assert!(p.exists() || free_space(&d).unwrap() < SPARE);
        std::fs::File::options().write(true).create(true).truncate(false).open(&p).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 86_400)).unwrap();
        make_room(&d, 0);
        assert!(!p.exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
