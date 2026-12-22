//! Ship reports (AIVDM sentences).
use std::collections::HashMap;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub mmsi: u32,
    pub kind: u8,
    pub name: Option<String>,
    pub callsign: Option<String>,
    pub destination: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// Knots.
    pub speed: Option<f64>,
    pub course: Option<f64>,
}
/// Joins multi-part messages.
#[derive(Default)]
pub struct Assembler {
    parts: HashMap<(String, String), Vec<String>>,
}

struct Bits(Vec<u8>);
impl Bits {
    fn u(&self, i: usize, n: usize) -> u32 {
        (i..i + n).fold(0, |v, k| v << 1 | self.0.get(k).copied().unwrap_or(0) as u32)
    }
    fn i(&self, i: usize, n: usize) -> i32 {
        let v = self.u(i, n) as i32;
        if v >> (n - 1) & 1 == 1 { v - (1 << n) } else { v }
    }
    fn text(&self, i: usize, chars: usize) -> Option<String> {
        let s: String = (0..chars)
            .map(|c| self.u(i + c * 6, 6) as u8)
            .take_while(|&c| c != 0)
            .map(|c| if c < 32 { (c + 64) as char } else { c as char })
            .collect();
        Some(s.trim().to_string()).filter(|s| !s.is_empty())
    }
}

impl Assembler {
    /// Accepts a line that contains an AIVDM sentence anywhere.
    pub fn sentence(&mut self, line: &str) -> Option<Report> {
        let s = &line[line.find("!AIVDM,")?..];
        let (body, sum) = s[1..].split_once('*')?;
        let want = u8::from_str_radix(sum.get(..2)?, 16).ok()?;
        if body.bytes().fold(0, |a, b| a ^ b) != want {
            return None;
        }
        let f: Vec<&str> = body.split(',').collect();
        let (total, part): (usize, usize) = (f.get(1)?.parse().ok()?, f.get(2)?.parse().ok()?);
        let payload = f.get(5)?.to_string();
        if total <= 1 {
            return decode(&payload);
        }
        if total > 5 || part == 0 || part > total {
            return None;
        }
        if self.parts.len() > 50 {
            self.parts.clear();
        }
        let key = (f[3].to_string(), f[4].to_string());
        let v = self.parts.entry(key.clone()).or_default();
        if part == 1 {
            v.clear();
        }
        if v.len() != part - 1 {
            self.parts.remove(&key);
            return None;
        }
        v.push(payload);
        (v.len() == total).then(|| self.parts.remove(&key))?.and_then(|v| decode(&v.concat()))
    }
}

fn decode(p: &str) -> Option<Report> {
    let mut b = Vec::with_capacity(p.len() * 6);
    for c in p.bytes() {
        let v = match c {
            48..=87 => c - 48,
            96..=119 => c - 56,
            _ => return None,
        };
        b.extend((0..6).rev().map(|i| v >> i & 1));
    }
    let b = Bits(b);
    let kind = b.u(0, 6) as u8;
    let need = match kind { 1..=3 | 18 => 168, 4 => 168, 5 => 420, 19 => 300, 24 => 156, _ => return None };
    if b.0.len() < need {
        return None;
    }
    let mut r = Report { kind, mmsi: b.u(8, 30), ..Default::default() };
    let mut position = |x: usize, motion: Option<(usize, usize)>| {
        let (lon, lat) = (b.i(x, 28) as f64 / 600_000.0, b.i(x + 28, 27) as f64 / 600_000.0);
        // 181/91 mean "not available".
        if lon.abs() <= 180.0 && lat.abs() <= 90.0 {
            (r.lat, r.lon) = (Some(lat), Some(lon));
        }
        if let Some((s, c)) = motion {
            r.speed = Some(b.u(s, 10)).filter(|v| *v != 1023).map(|v| v as f64 / 10.0);
            r.course = Some(b.u(c, 12)).filter(|v| *v < 3600).map(|v| v as f64 / 10.0);
        }
    };
    match kind {
        1..=3 => position(61, Some((50, 116))),
        4 => position(79, None),
        18 => position(57, Some((46, 112))),
        19 => {
            position(57, Some((46, 112)));
            r.name = b.text(143, 20);
        }
        5 => {
            r.callsign = b.text(70, 7);
            r.name = b.text(112, 20);
            r.destination = b.text(302, 20);
        }
        24 if b.u(38, 2) == 0 => r.name = b.text(40, 20),
        24 => r.callsign = b.text(90, 7),
        _ => {}
    }
    Some(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn position_report() {
        let r = Assembler::default().sentence("[0] !AIVDM,1,1,,B,177KQJ5000G?tO`K>RA1wUbN0TKH,0*5C").unwrap();
        assert_eq!((r.mmsi, r.kind), (477553000, 1));
        assert!((r.lat.unwrap() - 47.58283).abs() < 1e-4 && (r.lon.unwrap() + 122.34583).abs() < 1e-4);
        assert_eq!(r.speed, Some(0.0));
    }
    #[test]
    fn two_part_static_data() {
        let mut a = Assembler::default();
        assert!(a.sentence("!AIVDM,2,1,1,A,55?MbV02;H;s<HtKR20EHE:0@T4@Dn2222222216L961O5Gf0NSQEp6ClRp8,0*1C").is_none());
        let r = a.sentence("!AIVDM,2,2,1,A,88888888880,2*25").unwrap();
        assert_eq!(r.mmsi, 351759000);
        assert_eq!(r.name.as_deref(), Some("EVER DIADEM"));
        assert_eq!(r.destination.as_deref(), Some("NEW YORK"));
    }
    #[test]
    fn bad_checksum() {
        assert!(Assembler::default().sentence("!AIVDM,1,1,,B,177KQJ5000G?tO`K>RA1wUbN0TKH,0*5D").is_none());
    }
}
