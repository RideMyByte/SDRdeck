//! Mode S extended squitter (ADS-B, downlink format 17/18).
use std::collections::HashMap;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Aircraft {
    pub callsign: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// Feet, as transmitted.
    pub altitude: Option<i32>,
    /// Knots.
    pub speed: Option<f64>,
    pub track: Option<f64>,
    /// Feet per minute.
    pub climb: Option<i32>,
    even: Option<(f64, f64, i64)>,
    odd: Option<(f64, f64, i64)>,
    seen: i64,
}
#[derive(Default)]
pub struct Tracker {
    pub aircraft: HashMap<u32, Aircraft>,
}

fn crc(m: &[u8]) -> u32 {
    let mut c = 0u32;
    for &b in m {
        c ^= (b as u32) << 16;
        for _ in 0..8 {
            c = if c & 0x80_0000 != 0 { (c << 1) ^ 0xFF_F409 } else { c << 1 };
        }
    }
    c & 0xFF_FFFF
}
/// `n` bits starting at bit `i` (0 = most significant).
fn bits(m: &[u8], i: usize, n: usize) -> u32 {
    (i..i + n).fold(0, |v, k| v << 1 | (m[k / 8] >> (7 - k % 8) & 1) as u32)
}
/// Number of longitude zones at a latitude.
fn nl(lat: f64) -> f64 {
    let l = lat.abs();
    if l < 1e-9 {
        return 59.0;
    }
    if l >= 87.0 {
        return if l > 87.0 { 1.0 } else { 2.0 };
    }
    use std::f64::consts::PI;
    let a = 1.0 - (1.0 - (PI / 30.0).cos()) / (PI / 180.0 * l).cos().powi(2);
    (2.0 * PI / a.acos()).floor()
}
fn cpr(e: (f64, f64), o: (f64, f64), odd_is_newer: bool) -> Option<(f64, f64)> {
    let j = (59.0 * e.0 - 60.0 * o.0 + 0.5).floor();
    let fix = |v: f64| if v >= 270.0 { v - 360.0 } else { v };
    let lat_e = fix(6.0 * (j.rem_euclid(60.0) + e.0));
    let lat_o = fix(360.0 / 59.0 * (j.rem_euclid(59.0) + o.0));
    if nl(lat_e) != nl(lat_o) {
        return None;
    }
    let (lat, lon_cpr, odd) = if odd_is_newer { (lat_o, o.1, 1.0) } else { (lat_e, e.1, 0.0) };
    let zones = nl(lat);
    let n = (zones - odd).max(1.0);
    let m = (e.1 * (zones - 1.0) - o.1 * zones + 0.5).floor();
    let lon = 360.0 / n * (m.rem_euclid(n) + lon_cpr);
    Some((lat, if lon >= 180.0 { lon - 360.0 } else { lon }))
}

impl Tracker {
    /// Process one frame. Returns the address if it carried new information.
    pub fn frame(&mut self, m: &[u8], now: i64) -> Option<u32> {
        if m.len() != 14 || !matches!(m[0] >> 3, 17 | 18) || crc(m) != 0 {
            return None;
        }
        let icao = bits(m, 8, 24);
        if self.aircraft.len() > 2000 {
            self.aircraft.retain(|_, a| now - a.seen < 300_000);
        }
        let a = self.aircraft.entry(icao).or_default();
        a.seen = now;
        match bits(m, 32, 5) {
            1..=4 => {
                let s: String = (0..8)
                    .map(|i| match bits(m, 40 + i * 6, 6) {
                        c @ 1..=26 => (b'A' + c as u8 - 1) as char,
                        c @ 48..=57 => (b'0' + c as u8 - 48) as char,
                        _ => ' ',
                    })
                    .collect();
                a.callsign = Some(s.trim().to_string()).filter(|s| !s.is_empty());
            }
            9..=18 => {
                let alt = bits(m, 40, 12);
                if alt & 0x10 != 0 {
                    a.altitude = Some((((alt & 0xFE0) >> 1 | alt & 0xF) * 25) as i32 - 1000);
                }
                let p = (bits(m, 54, 17) as f64 / 131_072.0, bits(m, 71, 17) as f64 / 131_072.0, now);
                let odd = bits(m, 53, 1) == 1;
                if odd { a.odd = Some(p) } else { a.even = Some(p) }
                let (e, o) = (a.even?, a.odd?);
                if (e.2 - o.2).abs() > 10_000 {
                    return None;
                }
                let (lat, lon) = cpr((e.0, e.1), (o.0, o.1), odd)?;
                (a.lat, a.lon) = (Some(lat), Some(lon));
            }
            19 if matches!(bits(m, 37, 3), 1 | 2) => {
                let part = |s, v| {
                    let x = bits(m, v, 10) as f64 - 1.0;
                    if bits(m, s, 1) == 1 { -x } else { x }
                };
                if bits(m, 46, 10) != 0 && bits(m, 57, 10) != 0 {
                    let k = if bits(m, 37, 3) == 2 { 4.0 } else { 1.0 };
                    let (vx, vy) = (part(45, 46) * k, part(56, 57) * k);
                    a.speed = Some(vx.hypot(vy));
                    a.track = Some(vx.atan2(vy).to_degrees().rem_euclid(360.0));
                }
                let r = bits(m, 69, 9) as i32;
                if r != 0 {
                    a.climb = Some((r - 1) * 64 * if bits(m, 68, 1) == 1 { -1 } else { 1 });
                }
            }
            _ => return None,
        }
        Some(icao)
    }
}

pub fn hex(s: &str) -> Option<Vec<u8>> {
    (s.len() % 2 == 0 && s.is_ascii()).then(|| (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect())?
}

#[cfg(test)]
mod tests {
    use super::*;
    // Published examples from "The 1090 Megahertz Riddle".
    #[test]
    fn callsign() {
        let mut t = Tracker::default();
        let i = t.frame(&hex("8D4840D6202CC371C32CE0576098").unwrap(), 0).unwrap();
        assert_eq!(i, 0x4840D6);
        assert_eq!(t.aircraft[&i].callsign.as_deref(), Some("KLM1023"));
    }
    #[test]
    fn position() {
        let mut t = Tracker::default();
        assert_eq!(t.frame(&hex("8D40621D58C386435CC412692AD6").unwrap(), 0), None);
        let i = t.frame(&hex("8D40621D58C382D690C8AC2863A7").unwrap(), 1000).unwrap();
        let a = &t.aircraft[&i];
        assert!((a.lat.unwrap() - 52.2572).abs() < 1e-3 && (a.lon.unwrap() - 3.91937).abs() < 1e-3, "{a:?}");
        assert_eq!(a.altitude, Some(38_000));
    }
    #[test]
    fn velocity() {
        let mut t = Tracker::default();
        let i = t.frame(&hex("8D485020994409940838175B284F").unwrap(), 0).unwrap();
        let a = &t.aircraft[&i];
        assert!((a.speed.unwrap() - 159.2).abs() < 0.1 && (a.track.unwrap() - 182.88).abs() < 0.01, "{a:?}");
        assert_eq!(a.climb, Some(-832));
    }
    #[test]
    fn damaged_frames_are_ignored() {
        let mut t = Tracker::default();
        assert_eq!(t.frame(&hex("8D4840D6202CC371C32CE0576099").unwrap(), 0), None);
        assert_eq!(t.frame(&[0; 7], 0), None);
        assert_eq!(hex("8Dä"), None);
    }
}
