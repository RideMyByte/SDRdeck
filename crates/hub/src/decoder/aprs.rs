//! APRS packets in TNC2 text form.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Packet {
    pub source: String,
    pub path: String,
    /// Station, or object/item name if the packet describes one.
    pub subject: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// Metres.
    pub alt: Option<f64>,
    /// km/h and degrees.
    pub speed: Option<f64>,
    pub course: Option<f64>,
    pub symbol: Option<String>,
    pub comment: String,
    pub kind: &'static str,
}

fn is_call(s: &str) -> bool {
    let (c, ssid) = s.split_once('-').unwrap_or((s, "0"));
    (1..=6).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric()) && (1..=2).contains(&ssid.len()) && ssid.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn ddmm(s: &str, deg: usize) -> Option<f64> {
    // Position ambiguity replaces digits by spaces.
    let d: f64 = s.get(..deg)?.parse().ok()?;
    let m: f64 = s.get(deg..)?.replace(' ', "0").parse().ok()?;
    (m < 60.0).then_some(d + m / 60.0)
}

fn plain(p: &mut Packet, s: &str) -> Option<()> {
    let b = s.as_bytes();
    if b.first()?.is_ascii_digit() || b[0] == b' ' {
        // DDMM.hhN/DDDMM.hhW$
        if !s.is_char_boundary(19.min(s.len())) || s.len() < 19 {
            return None;
        }
        let lat = ddmm(s.get(..7)?, 2)?;
        let lon = ddmm(s.get(9..17)?, 3)?;
        p.lat = Some(match b[7] { b'N' | b'n' => lat, b'S' | b's' => -lat, _ => return None });
        p.lon = Some(match b[17] { b'E' | b'e' => lon, b'W' | b'w' => -lon, _ => return None });
        p.symbol = Some(format!("{}{}", b[8] as char, b[18] as char));
        extras(p, s.get(19..)?);
    } else {
        // Compressed: table, 4 x lat, 4 x lon (base 91), symbol, course/speed, type
        let c = b.get(..13)?;
        if !c.iter().all(|v| (32..=126).contains(v)) {
            return None;
        }
        let n = |s: &[u8]| s.iter().fold(0.0, |a, v| a * 91.0 + (*v as f64 - 33.0));
        p.lat = Some(90.0 - n(&c[1..5]) / 380_926.0);
        p.lon = Some(-180.0 + n(&c[5..9]) / 190_463.0);
        p.symbol = Some(format!("{}{}", c[0] as char, c[9] as char));
        if (33..=122).contains(&c[10]) {
            p.course = Some((c[10] - 33) as f64 * 4.0);
            p.speed = Some((1.08f64.powi(c[11] as i32 - 33) - 1.0) * 1.852);
        }
        extras(p, s.get(13..)?);
    }
    Some(())
}

/// Course/speed extension, altitude and comment.
fn extras(p: &mut Packet, s: &str) {
    let mut s = s.to_string();
    if let (Some(c), Some("/"), Some(v)) = (s.get(..3).and_then(|v| v.parse::<f64>().ok()), s.get(3..4), s.get(4..7).and_then(|v| v.parse::<f64>().ok())) {
        // For weather stations these fields are the wind.
        if p.symbol.as_deref().is_none_or(|y| !y.ends_with('_')) {
            (p.course, p.speed) = (Some(c), Some(v * 1.852));
            s.drain(..7);
        } else {
            p.kind = "weather";
        }
    }
    if let Some(i) = s.find("/A=") {
        if let Some(a) = s.get(i + 3..i + 9).and_then(|v| v.parse::<f64>().ok()) {
            p.alt = Some((a * 0.3048).round());
            s.drain(i..i + 9);
        }
    }
    p.comment = s.trim().to_string();
}

fn mic_e(p: &mut Packet, dest: &str, info: &[u8]) -> Option<()> {
    let d: Vec<u8> = dest.bytes().take(6).collect();
    if d.len() < 6 || info.len() < 9 {
        return None;
    }
    let digit = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'A'..=b'J' => Some(c - b'A'),
        b'P'..=b'Y' => Some(c - b'P'),
        b'K' | b'L' | b'Z' => Some(0),
        _ => None,
    };
    let v: Vec<f64> = d.iter().map(|&c| digit(c).map(|x| x as f64)).collect::<Option<_>>()?;
    let high = |i: usize| d[i] >= b'P';
    let lat = v[0] * 10.0 + v[1] + (v[2] * 10.0 + v[3] + (v[4] * 10.0 + v[5]) / 100.0) / 60.0;
    let x = |i: usize| info[i] as i32 - 28;
    let mut deg = x(1) + if high(4) { 100 } else { 0 };
    if (180..=189).contains(&deg) { deg -= 80 } else if (190..=199).contains(&deg) { deg -= 190 }
    let min = x(2) % 60;
    let lon = deg as f64 + (min as f64 + x(3) as f64 / 100.0) / 60.0;
    if !(0.0..=180.0).contains(&lon) || lat > 90.0 {
        return None;
    }
    p.lat = Some(if high(3) { lat } else { -lat });
    p.lon = Some(if high(5) { -lon } else { lon });
    let mut speed = x(4) * 10 + x(5) / 10;
    let mut course = (x(5) % 10) * 100 + x(6);
    if speed >= 800 { speed -= 800 }
    if course >= 400 { course -= 400 }
    (p.speed, p.course) = (Some(speed as f64 * 1.852), Some(course as f64));
    p.symbol = Some(format!("{}{}", info[8] as char, info[7] as char));
    let rest = &info[9..];
    if let Some(i) = rest.iter().position(|&c| c == b'}').filter(|&i| i >= 3) {
        let a = rest[i - 3..i].iter().fold(0.0, |a, c| a * 91.0 + (*c as f64 - 33.0)) - 10_000.0;
        if (-500.0..30_000.0).contains(&a) {
            p.alt = Some(a);
        }
        p.comment = String::from_utf8_lossy(&rest[i + 1..]).trim().to_string();
    } else {
        p.comment = String::from_utf8_lossy(rest).trim().to_string();
    }
    Some(())
}

/// Parse `SRC>DEST,PATH:info`.
pub fn parse(line: &str) -> Option<Packet> {
    let (head, info) = line.split_once(':')?;
    let (src, rest) = head.split_once('>')?;
    let src = src.trim();
    let dest = rest.split(',').next()?;
    if !is_call(src) || dest.is_empty() || info.is_empty() {
        return None;
    }
    let mut p = Packet { source: src.into(), subject: src.into(), path: rest.into(), kind: "status", comment: info.into(), ..Default::default() };
    let ok = match info.as_bytes()[0] {
        b'!' | b'=' => info.get(1..).and_then(|s| plain(&mut p, s)),
        b'/' | b'@' => info.get(8..).and_then(|s| plain(&mut p, s)),
        b'`' | b'\'' => mic_e(&mut p, dest.split('-').next()?, info.as_bytes()),
        b';' => info.get(1..10).and_then(|n| {
            p.subject = n.trim().into();
            plain(&mut p, info.get(18..)?)
        }),
        b')' => info.find(['!', '_']).and_then(|i| {
            p.subject = info.get(1..i)?.trim().into();
            plain(&mut p, info.get(i + 1..)?)
        }),
        b':' => {
            p.kind = "message";
            let to = info.get(1..10).unwrap_or_default().trim();
            p.comment = format!("→ {to}: {}", info.get(11..).unwrap_or_default());
            None
        }
        b'>' => {
            p.comment = info[1..].into();
            None
        }
        _ => None,
    };
    if ok.is_some() && p.kind == "status" {
        p.kind = "position";
    }
    if p.lat.is_some_and(|v| v.abs() > 90.0) || p.lon.is_some_and(|v| v.abs() > 180.0) {
        (p.lat, p.lon) = (None, None);
    }
    Some(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn near(a: Option<f64>, b: f64, e: f64) -> bool {
        a.is_some_and(|a| (a - b).abs() < e)
    }
    #[test]
    fn uncompressed_with_altitude() {
        let p = parse("N0CALL-9>APRS,WIDE1-1:!5130.50N/00703.25E>088/036/A=001234 on the road").unwrap();
        assert!(near(p.lat, 51.50833, 1e-4) && near(p.lon, 7.05417, 1e-4));
        assert!(near(p.alt, 376.0, 0.5) && near(p.speed, 66.7, 0.1) && near(p.course, 88.0, 0.1));
        assert_eq!((p.comment.as_str(), p.kind), ("on the road", "position"));
    }
    #[test]
    fn compressed_example_of_the_specification() {
        let p = parse("N0CALL>APRS:=/5L!!<*e7>7P[").unwrap();
        assert!(near(p.lat, 49.5, 1e-3) && near(p.lon, -72.75, 1e-3), "{p:?}");
        assert!(near(p.course, 88.0, 0.1) && near(p.speed, 67.1, 0.2));
    }
    #[test]
    fn mic_e_example_of_the_specification() {
        let p = parse("N0CALL>S32UVT:`(_fn\"Oj/").unwrap();
        assert!(near(p.lat, 33.42733, 1e-4) && near(p.lon, -112.129, 1e-3), "{p:?}");
        assert!(near(p.course, 251.0, 0.1) && near(p.speed, 37.04, 0.1));
    }
    #[test]
    fn objects_and_messages() {
        let p = parse("N0CALL>APRS:;LEADER   *092345z4903.50N/07201.75W>").unwrap();
        assert_eq!(p.subject, "LEADER");
        assert!(near(p.lat, 49.05833, 1e-4));
        let m = parse("N0CALL>APRS::DL0XX-1  :Hello{1").unwrap();
        assert_eq!((m.kind, m.comment.as_str()), ("message", "→ DL0XX-1: Hello{1"));
    }
    #[test]
    fn garbage_does_not_panic() {
        for s in ["", ":", "A>B:", "A>B:!", "A>B:!ä", "A>B:`ää", "N0CALL>APRS:;ääääääääääää", "N0CALL>APRS:)ab", "N0CALL>S32U6T:`\u{1}\u{2}", "N0CALL>APRS:/ääää"] {
            let _ = parse(s);
        }
    }
}
