//! Parsers that turn decoder output lines into events.
use super::{adsb, ais, aprs};
use crate::{events::Event, now_ms};
use serde_json::{json, Value};

pub const PARSERS: &[&str] = &["json", "adsb", "ais", "aprs", "wsjt", "wspr", "sonde", "rtl_433", "aircraft", "skimmer", "rds", "dv", "multimon", "none"];

pub struct Parser {
    kind: String,
    station: Option<(f64, f64)>,
    /// Start of the slot for slot based modes.
    pub time: i64,
    /// Frequency the decoder runs on.
    pub dial: f64,
    skimmer: Vec<Morse>,
    adsb: adsb::Tracker,
    ais: ais::Assembler,
    rds: Rds,
    voice: crate::digital::Tracker,
}

/// Centre of a Maidenhead square.
pub fn locator(s: &str) -> Option<(f64, f64)> {
    let b = s.as_bytes();
    if !matches!(b.len(), 4 | 6) || !b[..2].iter().all(|c| (b'A'..=b'R').contains(c)) || !b[2..4].iter().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let v = |i: usize, z: u8| (b[i] - z) as f64;
    let mut lon = v(0, b'A') * 20.0 + v(2, b'0') * 2.0 - 180.0;
    let mut lat = v(1, b'A') * 10.0 + v(3, b'0') - 90.0;
    if b.len() == 6 {
        let l = [b[4].to_ascii_lowercase(), b[5].to_ascii_lowercase()];
        if !l.iter().all(|c| (b'a'..=b'x').contains(c)) {
            return None;
        }
        lon += (l[0] - b'a') as f64 / 12.0 + 1.0 / 24.0;
        lat += (l[1] - b'a') as f64 / 24.0 + 1.0 / 48.0;
    } else {
        lon += 1.0;
        lat += 0.5;
    }
    Some((lat, lon))
}
/// Kilometres.
pub fn distance(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (p, q) = (a.0.to_radians(), b.0.to_radians());
    let h = ((q - p) / 2.0).sin().powi(2) + p.cos() * q.cos() * ((b.1 - a.1).to_radians() / 2.0).sin().powi(2);
    12_742.0 * h.sqrt().asin()
}
fn looks_like_call(s: &str) -> bool {
    (3..=11).contains(&s.len()) && s.bytes().any(|c| c.is_ascii_digit()) && s.bytes().any(|c| c.is_ascii_uppercase()) && s.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'/')
}

impl Parser {
    pub fn new(kind: &str, station: Option<(f64, f64)>) -> Self {
        Self { kind: kind.into(), station, time: 0, dial: 0.0, skimmer: vec![], adsb: Default::default(), ais: Default::default(), rds: Default::default(), voice: Default::default() }
    }
    pub fn line(&mut self, l: &str) -> Vec<Event> {
        if self.kind == "skimmer" {
            // Spaces at the end separate words.
            return self.skimmer(l.trim_end_matches(['\r', '\n']), now_ms());
        }
        let l = l.trim();
        if l.is_empty() {
            return vec![];
        }
        if self.kind == "dv" {
            return self.voice.line(l, now_ms());
        }
        let e = match self.kind.as_str() {
            "json" => serde_json::from_str(l).ok(),
            "adsb" => self.adsb(l),
            "ais" => self.ais(l),
            "aprs" => aprs_event(l),
            "wsjt" => self.wsjt(l),
            "wspr" => self.wspr(l),
            "sonde" => sonde(l),
            "rtl_433" => rtl_433(l),
            "aircraft" => aircraft(l),
            "rds" => self.rds.line(l),
            "multimon" => multimon(l),
            _ => None,
        };
        e.into_iter().collect()
    }

    fn adsb(&mut self, l: &str) -> Option<Event> {
        let m = adsb::hex(l.strip_prefix('*')?.split(';').next()?)?;
        let icao = self.adsb.frame(&m, now_ms())?;
        let a = &self.adsb.aircraft[&icao];
        // One event per position; everything else is merged into it.
        if !(9..=18).contains(&(m[4] >> 3)) {
            return None;
        }
        let id = format!("{icao:06X}");
        let mut t = a.callsign.clone().unwrap_or_else(|| id.clone());
        if let Some(v) = a.altitude { t += &format!(", {v} ft") }
        if let Some(v) = a.speed { t += &format!(", {v:.0} kt") }
        if let Some(v) = a.track { t += &format!(", {v:.0}°") }
        Some(Event {
            source: Some(id), name: a.callsign.clone(), lat: a.lat, lon: a.lon, alt: a.altitude.map(|v| (v as f64 * 0.3048).round()),
            valid: true, text: t, data: json!({"speed": a.speed, "track": a.track, "climb": a.climb}), ..Default::default()
        })
    }
    fn ais(&mut self, l: &str) -> Option<Event> {
        let r = self.ais.sentence(l)?;
        let id = r.mmsi.to_string();
        let mut t = r.name.clone().unwrap_or_else(|| id.clone());
        if let Some(v) = r.speed { t += &format!(", {v:.1} kt") }
        if let Some(v) = &r.destination { t += &format!(" → {v}") }
        Some(Event { source: Some(id), name: r.name, lat: r.lat, lon: r.lon, valid: true, text: t, data: json!({"course": r.course, "speed": r.speed, "callsign": r.callsign, "type": r.kind}), ..Default::default() })
    }
    fn spot(&self, mode: &str, call: Option<String>, grid: Option<String>, snr: f64, audio: f64, text: String) -> Event {
        let pos = grid.as_deref().and_then(locator);
        let km = pos.zip(self.station).map(|(a, b)| distance(a, b).round());
        Event {
            time: self.time, source: call.clone(), name: call, lat: pos.map(|p| p.0), lon: pos.map(|p| p.1), snr: Some(snr), valid: true, text,
            data: json!({"mode": mode, "audio": audio, "locator": grid, "km": km}), ..Default::default()
        }
    }
    /// `HHMMSS SNR DT FREQ ~ MESSAGE`
    fn wsjt(&self, l: &str) -> Option<Event> {
        let mut f = l.split_whitespace();
        f.next()?.parse::<u32>().ok()?;
        let snr: f64 = f.next()?.parse().ok()?;
        let dt: f64 = f.next()?.parse().ok()?;
        let hz: f64 = f.next()?.parse().ok()?;
        let mark = f.next()?;
        let mode = match mark { "~" => "FT8", "#" => "JT65", "@" => "JT9", "+" => "FT4", "`" => "FST4", ":" => "Q65", "&" => "MSK144", _ => return None };
        // Meteor scatter reports the moment within the slot instead.
        if mode != "MSK144" && !(-10.0..=10.0).contains(&dt) {
            return None;
        }
        // A trailing "?" or "a1" marks a guess made with prior knowledge.
        let words: Vec<&str> = f.filter(|w| !(w.len() == 2 && w.starts_with('a') && w.as_bytes()[1].is_ascii_digit()) && *w != "?").collect();
        // FST4W sends what WSPR does: "CALL GRID DBM".
        if let ("FST4", [call, grid, dbm]) = (mode, &words[..]) {
            if let (Some(_), Ok(dbm)) = (locator(grid), dbm.parse::<i32>()) {
                let call = call.trim_matches(['<', '>']);
                let mut e = self.spot("FST4W", looks_like_call(call).then(|| call.to_string()), Some(grid.to_string()), snr, hz, format!("{call} {grid} ({dbm} dBm)"));
                e.data["dbm"] = json!(dbm);
                return Some(e);
            }
        }
        let grid = words.last().filter(|w| w.len() == 4 && **w != "RR73" && locator(w).is_some()).map(|s| s.to_string());
        // "CQ [DX] CALL GRID" or "TO FROM ..."
        let call = if words.first() == Some(&"CQ") { words[1..].iter().find(|w| looks_like_call(w)) } else { words.get(1).filter(|w| looks_like_call(w)) };
        Some(self.spot(mode, call.map(|s| s.to_string()), grid, snr, hz, words.join(" ")))
    }
    /// `OFFSET:SNR:TEXT` of csdr-cwskimmer and csdr-rttyskimmer, a few characters at a time. A strong
    /// signal also shows up in the neighbouring channels; only the strongest of them is followed.
    fn skimmer(&mut self, l: &str, now: i64) -> Vec<Event> {
        let mut f = l.splitn(3, ':');
        let (Some(Ok(at)), Some(Ok(snr)), Some(text)) = (f.next().map(str::parse::<f64>), f.next().map(str::parse::<f64>), f.next()) else { return vec![] };
        let mut done = vec![];
        self.skimmer.retain_mut(|m| {
            if now - m.last > 8000 {
                done.push(std::mem::take(m));
                return false;
            }
            true
        });
        match self.skimmer.iter_mut().find(|m| (m.at - at).abs() <= 250.0) {
            Some(m) if m.at == at => {
                m.text.push_str(text);
                m.snr += (snr - m.snr) * 0.3;
                m.last = now;
                if m.text.len() >= 40 && m.text.ends_with(' ') || m.text.len() >= 80 {
                    done.push(Morse { text: std::mem::take(&mut m.text), ..*m });
                }
            }
            Some(m) if snr > m.snr + 3.0 => *m = Morse { at, snr, last: now, text: text.into() },
            Some(_) => {}
            None => self.skimmer.push(Morse { at, snr, last: now, text: text.into() }),
        }
        done.into_iter().filter_map(|m| m.event(self.dial)).collect()
    }
    /// `HHMM SNR DT MHZ DRIFT CALL GRID DBM`
    fn wspr(&self, l: &str) -> Option<Event> {
        let f: Vec<&str> = l.split_whitespace().collect();
        if f.len() < 7 {
            return None;
        }
        f[0].parse::<u32>().ok()?;
        let snr: f64 = f[1].parse().ok()?;
        let mhz: f64 = f[3].parse().ok()?;
        let call = f[5].trim_matches(['<', '>']);
        let grid = f.get(6).filter(|g| locator(g).is_some()).map(|s| s.to_string());
        let dbm = f.last()?;
        let mut e = self.spot("WSPR", looks_like_call(call).then(|| call.to_string()), grid, snr, 0.0, format!("{} ({dbm} dBm)", f[5..].join(" ")));
        e.freq = Some(mhz * 1e6).filter(|v| *v > 1e5);
        Some(e)
    }
}

/// Collects what a broadcast station says about itself (redsea's JSON) and reports changes.
#[derive(Default)]
struct Rds {
    pi: String,
    /// Reception errors can produce a wrong station number once.
    new: (String, u32),
    name: String,
    kind: String,
    text: String,
    names: std::collections::HashMap<String, u32>,
}
impl Rds {
    fn line(&mut self, l: &str) -> Option<Event> {
        let v: Value = serde_json::from_str(l).ok()?;
        let pi = v["pi"].as_str()?;
        if pi != self.pi {
            if self.new.0 == pi { self.new.1 += 1 } else { self.new = (pi.into(), 1) }
            if self.new.1 < 3 {
                return None;
            }
            *self = Self { pi: pi.into(), ..Default::default() };
        }
        self.new.1 = 0;
        let s = |k: &str| v[k].as_str().map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty());
        let before = (self.name.clone(), self.kind.clone(), self.text.clone());
        if let Some(n) = s("ps") {
            // Some stations scroll text through the name field; the name is what appears most often.
            *self.names.entry(n).or_default() += 1;
            self.name = self.names.iter().max_by_key(|(n, c)| (**c, **n == self.name)).map(|(n, _)| n.clone()).unwrap_or_default();
            if self.names.len() > 50 {
                self.names.clear();
            }
        }
        if let Some(k) = s("prog_type").filter(|k| k != "None" && k != "No PTY") { self.kind = k }
        if let Some(t) = s("radiotext") { self.text = t }
        if before == (self.name.clone(), self.kind.clone(), self.text.clone()) {
            return None;
        }
        let text = [&self.name, &self.text].into_iter().filter(|t| !t.is_empty()).cloned().collect::<Vec<_>>().join(": ");
        Some(Event { source: Some(self.pi.clone()), name: Some(self.name.clone()).filter(|n| !n.is_empty()), valid: true, text, data: json!({"kind": self.kind, "text": self.text}), ..Default::default() })
    }
}

#[derive(Clone, Debug, Default)]
struct Morse {
    at: f64,
    snr: f64,
    last: i64,
    text: String,
}
impl Morse {
    fn event(self, dial: f64) -> Option<Event> {
        let text = self.text.split_whitespace().collect::<Vec<_>>().join(" ");
        let letters = text.chars().filter(|c| c.is_alphanumeric()).count();
        // Noise turns into short characters and gaps.
        let noise = text.chars().filter(|c| matches!(c, 'E' | 'T' | 'I' | '_' | '?' | '*')).count();
        if letters < 6 || noise * 3 > letters * 2 {
            return None;
        }
        let words: Vec<&str> = text.split(' ').collect();
        // Interference also yields letters. Real contacts contain things that operators send all the time.
        const COMMON: [&str; 35] = [
            "CQ", "DE", "K", "KN", "SK", "AR", "R", "TU", "73", "=", "UR", "RST", "599", "5NN", "579", "559", "NAME", "OP", "QTH", "QSO", "QRZ", "QRL", "QSL", "QSB", "QRM",
            "TEST", "TNX", "TKS", "FB", "PSE", "GM", "GA", "GE", "BEST", "HW",
        ];
        let known = words.iter().filter(|w| COMMON.contains(w) || w.len() >= 4 && looks_like_call(w)).collect::<std::collections::HashSet<_>>().len();
        if known < 2 {
            return None;
        }
        let call = |w: &&&str| looks_like_call(w) && w.len() >= 4 && w.ends_with(|c: char| c.is_ascii_uppercase()) && w[..w.len().min(3)].bytes().any(|c| c.is_ascii_digit());
        // The sender follows DE; otherwise a call sign has to be repeated to be believed.
        let source = words.iter().position(|w| *w == "DE").and_then(|i| words.get(i + 1)).filter(call)
            .or_else(|| words.iter().filter(call).find(|w| words.iter().filter(|o| o == w).count() > 1))
            .map(|s| s.to_string());
        Some(Event {
            freq: Some(dial + self.at), valid: source.is_some(), name: source.clone(), source, snr: Some(self.snr.round()), text, data: json!({"offset": self.at}), ..Default::default()
        })
    }
}

fn aprs_event(l: &str) -> Option<Event> {
    // Direwolf prefixes the channel: "[0.3] CALL>..."; its explanations have no such prefix.
    let l = if let Some(r) = l.strip_prefix('[') { r.split_once("] ")?.1 } else { return None };
    // Line ends inside the packet are shown as codes.
    let l = l.trim_end_matches("<0x0a>").trim_end_matches("<0x0d>").trim_end();
    let p = aprs::parse(l)?;
    let text = if p.comment.is_empty() { p.subject.clone() } else { format!("{}: {}", p.subject, p.comment) };
    let mut data = json!({"kind": p.kind, "from": p.source, "path": p.path, "symbol": p.symbol, "speed": p.speed, "course": p.course, "raw": l});
    if let Some((to, m)) = p.comment.strip_prefix("→ ").filter(|_| p.kind == "message").and_then(|c| c.split_once(": ")) {
        // Receipts and descriptions of measured values are also sent as messages.
        let m = m.rsplit_once('{').filter(|(_, n)| n.len() <= 6).map_or(m, |(m, _)| m).trim();
        if to != p.subject && !["ack", "rej", "PARM.", "UNIT.", "EQNS.", "BITS."].iter().any(|x| m.starts_with(x)) && !m.is_empty() {
            data["message"] = m.into();
            data[if to.starts_with("BLN") { "channel" } else { "to" }] = to.into();
            data["net"] = "aprs".into();
        }
    }
    Some(Event {
        source: Some(p.subject), lat: p.lat, lon: p.lon, alt: p.alt, valid: true, text, data, ..Default::default()
    })
}

fn sonde(l: &str) -> Option<Event> {
    let v: Value = serde_json::from_str(l).ok()?;
    let id = v["id"].as_str()?.to_string();
    let n = |k: &str| v[k].as_f64();
    let (lat, lon) = (n("lat")?, n("lon")?);
    if lat == 0.0 && lon == 0.0 {
        return None;
    }
    let mut t = format!("{id} ({})", v["subtype"].as_str().or(v["type"].as_str()).unwrap_or("?"));
    if let Some(a) = n("alt") { t += &format!(", {a:.0} m") }
    if let Some(a) = n("vel_v") { t += &format!(", {} {:.1} m/s", if a >= 0.0 { "↑" } else { "↓" }, a.abs()) }
    if let Some(a) = n("vel_h") { t += &format!(", {:.0} km/h", a * 3.6) }
    if let Some(a) = n("temp") { t += &format!(", {a:.1} °C") }
    if let Some(a) = n("humidity") { t += &format!(", {a:.0} %") }
    if let Some(a) = n("pressure") { t += &format!(", {a:.0} hPa") }
    Some(Event { source: Some(id.clone()), name: Some(id), lat: Some(lat), lon: Some(lon), alt: n("alt"), valid: true, text: t, data: v, ..Default::default() })
}

fn rtl_433(l: &str) -> Option<Event> {
    let v: Value = serde_json::from_str(l).ok()?;
    let model = v["model"].as_str()?;
    let id = match &v["id"] { Value::Null => None, Value::String(s) => Some(s.clone()), x => Some(x.to_string()) };
    const HIDE: [&str; 11] = ["time", "model", "id", "mic", "mod", "freq", "freq1", "freq2", "rssi", "snr", "noise"];
    let fields: Vec<String> = v.as_object()?.iter().filter(|(k, _)| !HIDE.contains(&k.as_str())).map(|(k, x)| {
        let x = x.as_str().map_or_else(|| x.to_string(), |s| s.to_string());
        match k.rsplit_once('_') {
            Some((n, "C")) => format!("{n} {x} °C"),
            _ => format!("{} {x}", k.replace('_', " ")),
        }
    }).collect();
    let src = id.map_or(model.to_string(), |i| format!("{model} {i}"));
    Some(Event {
        text: format!("{src}: {}", fields.join(", ")), source: Some(src), name: Some(model.into()), snr: v["snr"].as_f64(),
        // Without an integrity check many remote controls are just matching noise. A short checksum fits noise as well now and then,
        // mostly with all bits zero, and that is a temperature nobody measures outside.
        valid: v["mic"].is_string() && !v["temperature_C"].as_f64().is_some_and(|t| t < -50.0), data: v, ..Default::default()
    })
}

/// JSON of acarsdec, dumpvdl2 and dumphfdl.
/// Pagers come as JSON, tone calls as `DTMF: 5` or `ZVEI1: 12345`.
fn multimon(l: &str) -> Option<Event> {
    if let Ok(v) = serde_json::from_str::<Value>(l) {
        let text = ["alpha", "numeric", "skyper", "message", "digit"].iter().find_map(|k| v[k].as_str()).map(str::trim).filter(|t| !t.is_empty())?;
        let id = v["address"].as_i64().or(v["capcode"].as_i64()).map(|a| a.to_string());
        return Some(Event { text: id.iter().cloned().chain([text.to_string()]).collect::<Vec<_>>().join(": "), source: id, valid: true, data: v, ..Default::default() });
    }
    let (kind, code) = l.split_once(": ")?;
    (code.len() < 40 && ["DTMF", "ZVEI", "EEA", "CCIR"].iter().any(|k| kind.starts_with(k))).then(|| Event { text: format!("{kind} {}", code.trim()), valid: code.trim().len() > 3 || kind == "DTMF", data: json!({"kind": kind, "code": code.trim()}), ..Default::default() })
}
fn aircraft(l: &str) -> Option<Event> {
    let v: Value = serde_json::from_str(l).ok()?;
    let s = |x: &Value| x.as_str().map(|s| s.trim().trim_start_matches('.').to_string()).filter(|s| !s.is_empty());
    let hfdl = &v["hfdl"];
    let (a, addr) = if v["vdl2"].is_object() {
        (&v["vdl2"]["avlc"]["acars"], s(&v["vdl2"]["avlc"]["src"]["addr"]))
    } else if hfdl.is_object() {
        (&hfdl["lpdu"]["hfnpdu"]["acars"], s(&hfdl["lpdu"]["src"]["ac_info"]["icao"]))
    } else {
        (&v, None)
    };
    let pos = &hfdl["lpdu"]["hfnpdu"]["pos"];
    let reg = s(&a["reg"]).or(s(&a["tail"]));
    let flight = s(&a["flight"]).or(s(&hfdl["lpdu"]["hfnpdu"]["flight_id"]));
    let body = s(&a["msg_text"]).or(s(&a["text"]));
    if body.is_none() && pos.is_null() && flight.is_none() {
        return None;
    }
    let src = reg.clone().or(addr)?;
    let label = s(&a["label"]).map_or(String::new(), |l| format!(" [{l}]"));
    Some(Event {
        text: format!("{}{label} {}", flight.as_deref().unwrap_or(&src), body.unwrap_or_default()).trim().to_string(),
        source: Some(src), name: flight.or(reg), lat: pos["lat"].as_f64(), lon: pos["lon"].as_f64(), valid: true, data: v, ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pager_and_tones() {
        let e = multimon(r#"{"demod_name":"POCSAG1200","address":1234,"function":3,"alpha":"Test call"}"#).unwrap();
        assert_eq!((e.text.as_str(), e.source.as_deref()), ("1234: Test call", Some("1234")));
        assert!(multimon("ZVEI1: 12345").unwrap().valid && multimon("hello").is_none());
    }
    #[test]
    fn radio_station() {
        let mut p = Parser::new("rds", None);
        let l = |s: &str| format!("{{\"pi\":\"0xD392\"{s}}}");
        assert!(p.line(&l("")).is_empty() && p.line(&l("")).is_empty() && p.line(&l("")).is_empty());
        let e = p.line(&l(",\"ps\":\"RADIO 2 \",\"prog_type\":\"Pop music\"")).remove(0);
        assert_eq!((e.name.as_deref(), e.source.as_deref(), e.data["kind"].as_str()), (Some("RADIO 2"), Some("0xD392"), Some("Pop music")));
        assert!(p.line(&l(",\"ps\":\"RADIO 2\"")).is_empty(), "nothing new");
        // One wrong block does not switch the station.
        assert!(p.line("{\"pi\":\"0x1111\",\"ps\":\"WRONG\"}").is_empty());
        assert_eq!(p.line(&l(",\"radiotext\":\"Now:  a song\"")).remove(0).text, "RADIO 2: Now: a song");
    }
    fn one(kind: &str, l: &str) -> Event {
        let mut p = Parser::new(kind, Some((51.5, 7.0)));
        let mut v = p.line(l);
        assert_eq!(v.len(), 1, "{l}");
        v.remove(0)
    }
    #[test]
    fn locators() {
        let p = locator("JO31mn").unwrap();
        assert!((p.0 - 51.5625).abs() < 0.001 && (p.1 - 7.0417).abs() < 0.001, "{p:?}");
        assert_eq!(locator("JO31"), Some((51.5, 7.0)));
        assert_eq!(locator("ZZ99"), None);
        assert!((distance((51.5, 7.0), (52.5, 7.0)) - 111.2).abs() < 0.2);
    }
    #[test]
    fn ft8() {
        let e = one("wsjt", "000000 -12  0.2 1234 ~  CQ DX K1ABC FN42");
        assert_eq!((e.source.as_deref(), e.snr), (Some("K1ABC"), Some(-12.0)));
        assert_eq!(e.data["km"], json!(distance((42.5, -71.0), (51.5, 7.0)).round()));
        let e = one("wsjt", "000000  -3  0.1  800 ~  K1ABC DL1XYZ RR73");
        assert_eq!((e.source.as_deref(), e.lat), (Some("DL1XYZ"), None), "RR73 is not a locator");
        assert!(Parser::new("wsjt", None).line("<DecodeFinished>   0   1").is_empty());
    }
    #[test]
    fn fst4w() {
        let e = one("wsjt", "0001 -26  0.1 1500 `  Q1ABC FN42 37                                   ");
        assert_eq!((e.source.as_deref(), e.snr, e.text.as_str()), (Some("Q1ABC"), Some(-26.0), "Q1ABC FN42 (37 dBm)"));
        assert_eq!((&e.data["mode"], &e.data["dbm"], e.lat), (&json!("FST4W"), &json!(37), Some(42.5)));
        assert_eq!(one("wsjt", "0001 -3 0.1 800 `  CQ K1ABC FN42").data["mode"], json!("FST4"));
    }
    #[test]
    fn morse_is_joined_and_neighbours_are_ignored() {
        let mut p = Parser::new("skimmer", None);
        p.dial = 7_000_000.0;
        let mut out = vec![];
        for (i, l) in ["1500:20:CQ C", "1400:14:CQ C", "1500:21:Q DE ", "1600:14:Q DE ", "1500:20:K1AB", "1500:20:C K1", "1500:22:ABC ", "3000:9:E TI", "3000:9:E E ", "3000:8:T EE"].iter().enumerate() {
            out.extend(p.skimmer(l, i as i64 * 500));
        }
        assert!(out.is_empty());
        out.extend(p.skimmer("9000:9:X", 60_000));
        assert_eq!(out.len(), 1, "{out:?}");
        assert_eq!((out[0].text.as_str(), out[0].source.as_deref(), out[0].freq, out[0].valid), ("CQ CQ DE K1ABC K1ABC", Some("K1ABC"), Some(7_001_500.0), true));
    }
    #[test]
    fn morse_from_interference_is_dropped() {
        let e = |t: &str| Morse { text: t.into(), ..Default::default() }.event(7e6);
        // Both groups were received on 40 m.
        for t in ["K U N EME N MT", "NH EEAE D K", "IG NE ANEK N A Q 5 O BT", "N TOTTAE O MT", "NT CT ADE FNIGW H N G CQ"] {
            assert!(e(t).is_none(), "{t}");
        }
        for t in ["CQ__E K1ABC K1ABC _FTPSE K", "K _ CK CODE K1ABC CQ CQ C_E", "= BESM H BEST 7 3 73 = W A U M"] {
            assert!(e(t).is_some(), "{t}");
        }
    }
    #[test]
    fn meteor_scatter() {
        let e = one("wsjt", "000002   4 14.1 1500 &  CQ K1ABC FN42");
        assert_eq!((e.source.as_deref(), &e.data["mode"], &e.data["locator"]), (Some("K1ABC"), &json!("MSK144"), &json!("FN42")));
    }
    #[test]
    fn wspr() {
        let e = one("wspr", "0000 -21  0.3  14.0970550  0  K1ABC FN42 37");
        assert_eq!((e.source.as_deref(), e.freq), (Some("K1ABC"), Some(14_097_055.0)));
    }
    #[test]
    fn sensors_without_checksum_are_unverified() {
        let e = one("rtl_433", r#"{"time":"1","model":"LaCrosse-TX","id":12,"temperature_C":4.5,"mic":"CHECKSUM"}"#);
        assert_eq!((e.text.as_str(), e.valid), ("LaCrosse-TX 12: temperature 4.5 °C", true));
        assert!(!one("rtl_433", r#"{"model":"Generic-Remote","id":1,"cmd":2}"#).valid);
        assert!(!one("rtl_433", r#"{"model":"WEC-2103","id":0,"humidity":0,"temperature_C":-67.8,"mic":"CRC"}"#).valid);
    }
    #[test]
    fn sonde_json() {
        let e = one("sonde", r#"{"type":"RS41","frame":1787,"id":"X1234567","lat":51.4,"lon":6.9,"alt":1041.2,"vel_h":12.2,"vel_v":5.1,"temp":4.0}"#);
        assert_eq!(e.text, "X1234567 (RS41), 1041 m, ↑ 5.1 m/s, 44 km/h, 4.0 °C");
    }
    #[test]
    fn direwolf_lines() {
        assert_eq!(one("aprs", "[0.3] N0CALL-7>APRS:>Hi<0x0d><0x0a>").text, "N0CALL-7: Hi");
        assert_eq!(one("aprs", "[0.3] N0CALL-9>APRS:!5130.50N/00703.25E>test").source.as_deref(), Some("N0CALL-9"));
        assert!(Parser::new("aprs", None).line("Digipeater WIDE1 audio level = 50(13/12)").is_empty());
    }
}
