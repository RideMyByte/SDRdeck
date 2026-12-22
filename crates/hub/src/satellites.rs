//! Satellite passes over the station.
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Satellite {
    /// NORAD catalogue number.
    pub id: u32,
    pub name: String,
    pub freq: f64,
    pub mode: String,
    /// "audio" or the id of a decoder.
    pub record: String,
    /// One of many that send only data; listed separately.
    #[serde(default)]
    pub small: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Pass {
    /// Milliseconds since 1970.
    pub start: i64,
    pub end: i64,
    pub top: i64,
    /// Highest elevation in degrees.
    pub elevation: f64,
    /// Compass directions at start, highest point and end in degrees.
    pub azimuth: [f64; 3],
}

const EARTH: f64 = 6378.137;
const FLAT: f64 = 1.0 / 298.257223563;

/// Greenwich mean sidereal time in radians.
fn sidereal(ms: i64) -> f64 {
    let d = ms as f64 / 86_400_000.0 - 10_957.5; // days since J2000
    (280.46061837 + 360.98564736629 * d).rem_euclid(360.0).to_radians()
}

pub struct Orbit {
    constants: sgp4::Constants,
    epoch_ms: i64,
}
impl Orbit {
    pub fn new(line1: &str, line2: &str) -> Result<Self> {
        let e = sgp4::Elements::from_tle(None, line1.as_bytes(), line2.as_bytes()).map_err(|e| anyhow::anyhow!("orbital data: {e}"))?;
        let constants = sgp4::Constants::from_elements(&e).map_err(|e| anyhow::anyhow!("orbital data: {e}"))?;
        Ok(Self { constants, epoch_ms: e.datetime.and_utc().timestamp_millis() })
    }
    pub fn epoch(&self) -> i64 {
        self.epoch_ms
    }
    /// Elevation and azimuth in degrees.
    pub fn look(&self, station: (f64, f64), ms: i64) -> Option<(f64, f64)> {
        let (east, north, up) = self.position(station, ms)?;
        Some((up.atan2(east.hypot(north)).to_degrees(), east.atan2(north).to_degrees().rem_euclid(360.0)))
    }
    /// Kilometres to the east, north and up.
    fn position(&self, (lat, lon): (f64, f64), ms: i64) -> Option<(f64, f64, f64)> {
        let p = self.constants.propagate(sgp4::MinutesSinceEpoch((ms - self.epoch_ms) as f64 / 60_000.0)).ok()?.position;
        let (s, c) = sidereal(ms).sin_cos();
        let sat = [p[0] * c + p[1] * s, p[1] * c - p[0] * s, p[2]];
        let (sl, cl) = lat.to_radians().sin_cos();
        let (so, co) = lon.to_radians().sin_cos();
        let e2 = FLAT * (2.0 - FLAT);
        let n = EARTH / (1.0 - e2 * sl * sl).sqrt();
        let d = [sat[0] - n * cl * co, sat[1] - n * cl * so, sat[2] - n * (1.0 - e2) * sl];
        let east = -so * d[0] + co * d[1];
        let north = -sl * co * d[0] - sl * so * d[1] + cl * d[2];
        let up = cl * co * d[0] + cl * so * d[1] + sl * d[2];
        Some((east, north, up))
    }
    /// Factor by which the received frequency differs from the transmitted one.
    pub fn doppler(&self, station: (f64, f64), ms: i64) -> f64 {
        const C: f64 = 299_792.458;
        let range = |t: i64| self.position(station, t).map(|(e, n, u)| (e * e + n * n + u * u).sqrt());
        range(ms - 500).zip(range(ms + 500)).map_or(1.0, |(a, b)| 1.0 - (b - a) / C)
    }
    pub fn passes(&self, station: (f64, f64), from: i64, until: i64) -> Vec<Pass> {
        const STEP: i64 = 30_000;
        let el = |t| self.look(station, t).map_or(-90.0, |v| v.0);
        let az = |t| self.look(station, t).map_or(0.0, |v| v.1.round());
        // Time between a and b at which the horizon is crossed.
        let cross = |mut a: i64, mut b: i64| {
            let rising = el(b) > 0.0;
            while b - a > 500 {
                let m = (a + b) / 2;
                if (el(m) > 0.0) == rising { b = m } else { a = m }
            }
            b
        };
        let mut out = vec![];
        let (mut t, mut up, mut best) = (from, None, (0, -90.0));
        let mut last = el(from);
        if last > 0.0 {
            up = Some(from);
        }
        while t < until || up.is_some() && t < until + 3_600_000 {
            t += STEP;
            let e = el(t);
            if last <= 0.0 && e > 0.0 {
                up = Some(cross(t - STEP, t));
                best = (t, e);
            }
            if e > best.1 {
                best = (t, e);
            }
            if last > 0.0 && e <= 0.0 {
                if let Some(start) = up.take() {
                    let end = cross(t - STEP, t);
                    let top = (best.0 - STEP..=best.0 + STEP).step_by(1000).max_by(|a, b| el(*a).total_cmp(&el(*b))).unwrap_or(best.0);
                    out.push(Pass { start, end, top, elevation: (el(top) * 10.0).round() / 10.0, azimuth: [az(start), az(top), az(end)] });
                }
                best = (t, -90.0);
            }
            last = e;
        }
        out
    }
}

/// Find a satellite in a file with name, line 1 and line 2.
pub fn find(tle: &str, id: u32) -> Option<Orbit> {
    let l: Vec<&str> = tle.lines().map(str::trim_end).collect();
    let i = l.iter().position(|s| s.starts_with("1 ") && s.get(2..7).and_then(|n| n.trim().parse().ok()) == Some(id))?;
    Orbit::new(l[i], l.get(i + 1)?).ok()
}

pub fn list(plugins: &Path) -> Result<Vec<Satellite>> {
    let p = plugins.join("satellites.json");
    if !p.exists() {
        return Ok(vec![]);
    }
    serde_json::from_str(&std::fs::read_to_string(&p)?).with_context(|| p.display().to_string())
}

const DAY: u64 = 86_400;
/// Orbital data, refreshed at most once a day. Old data is used if there is no connection.
pub async fn orbital_data(dir: &Path, online: bool) -> String {
    let mut all = String::new();
    for group in ["stations", "weather", "amateur"] {
        let file = dir.join(format!("{group}.tle"));
        let age = std::fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|d| d.as_secs());
        if online && age.is_none_or(|a| a > DAY) {
            let url = format!("https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=tle");
            let r = tokio::process::Command::new("curl").args(["-fsS", "--max-time", "30", &url]).output().await;
            match r {
                Ok(o) if o.status.success() && o.stdout.starts_with(b"1 ") | o.stdout.windows(3).any(|w| w == b"\n1 ") => {
                    let _ = std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&file, &o.stdout));
                }
                Ok(o) => tracing::warn!("orbital data '{group}': {}", String::from_utf8_lossy(&o.stderr).trim()),
                Err(e) => tracing::warn!("orbital data needs curl: {e}"),
            }
        }
        all += &std::fs::read_to_string(&file).unwrap_or_default();
        all.push('\n');
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    // Reference values computed with Skyfield for 52 N, 5 E.
    const TLE: &str = "ISS (ZARYA)\n1 25544U 98067A   26349.19297222  .00005459  00000+0  10397-3 0  9993\n2 25544  51.6314 124.2510 0007076 130.5829 229.5777 15.49880384599816\nMETEOR-M2 4\n1 59051U 24039A   26349.31297513  .00000003  00000+0  21172-4 0  9992\n2 59051  98.7290 306.5633 0007363  14.5713 345.5676 14.22446250145010\n";

    #[test]
    fn passes_match_skyfield() {
        let (from, until) = (1_797_422_400_000, 1_797_508_800_000);
        for (id, want) in [
            (25544, [[1797422623, 1797423015, 46, 267, 191], [1797477255, 1797477647, 45, 168, 93], [1797482892, 1797483506, 250, 219, 78]]),
            (59051, [[1797423707, 1797424551, 269, 125, 351], [1797429652, 1797430570, 615, 173, 343], [1797435831, 1797436526, 103, 228, 328]]),
        ] {
            let p = find(TLE, id).unwrap().passes((52.0, 5.0), from, until);
            for (p, w) in p.iter().zip(want) {
                let near = |a: f64, b: i64, e: f64| assert!((a - b as f64).abs() <= e, "{id}: {p:?} {w:?}");
                near(p.start as f64 / 1e3, w[0], 3.0);
                near(p.end as f64 / 1e3, w[1], 3.0);
                near(p.elevation * 10.0, w[2], 3.0);
                near(p.azimuth[0], w[3], 1.0);
                near(p.azimuth[2], w[4], 1.0);
            }
            assert!(p.len() >= 3);
        }
    }
    #[test]
    fn frequency_falls_during_a_pass() {
        let o = find(TLE, 59051).unwrap();
        let from = o.epoch();
        let p = o.passes((52.0, 5.0), from, from + 86_400_000).into_iter().max_by(|a, b| a.elevation.total_cmp(&b.elevation)).unwrap();
        let hz = |t| 137.9e6 * (o.doppler((52.0, 5.0), t) - 1.0);
        // A satellite at 820 km moves 3 kHz at this frequency, and is on its own one when it is closest.
        assert!((2800.0..3500.0).contains(&hz(p.start)), "{}", hz(p.start));
        assert!((-3500.0..-2800.0).contains(&hz(p.end)) && hz(p.top).abs() < 60.0, "{} {}", hz(p.end), hz(p.top));
    }
    #[test]
    fn unknown_or_broken_data() {
        assert!(find(TLE, 1).is_none());
        assert!(find("1 25544U 98067A\n2 25544", 25544).is_none());
    }
}
