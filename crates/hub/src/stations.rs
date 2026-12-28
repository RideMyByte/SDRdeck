//! Fixed stations near the receiver: amateur repeaters, radio beacons, FM and DAB transmitters, and those entered
//! by hand. The lists are loaded as a whole and filtered here, so the position of the receiver never leaves the house.
use crate::{db::Db, decoder::parse::distance, station::Settings};
use anyhow::{ensure, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Station {
    pub id: i64,
    /// "repeater", "beacon", "fm", "dab" or "own"
    pub source: String,
    /// What can be received, in Hz.
    pub freq: f64,
    pub name: String,
    /// Emission: FM, DMR, ...
    pub system: String,
    pub place: String,
    /// Tone or colour code to open a repeater.
    pub access: String,
    /// Where the repeater listens.
    pub input: Option<f64>,
    pub lat: f64,
    pub lon: f64,
    pub km: f64,
    /// Compass direction from here in degrees.
    pub azimuth: f64,
    /// Effective radiated power in kW.
    pub power: Option<f64>,
    /// Height of the mast and of the ground it stands on, in metres.
    pub height: Option<f64>,
    pub ground: Option<f64>,
    /// RDS code of an FM station.
    pub pi: String,
    pub info: String,
    /// Page with more about it.
    pub link: String,
    /// The station itself said who it is; otherwise the likeliest transmitter is named.
    pub sure: bool,
}

/// Distances beyond which a station is not worth a label.
fn reach(s: &Station) -> f64 {
    match s.source.as_str() {
        "beacon" if s.system != "VOR" => 1000.0,
        "beacon" | "dab" => 150.0,
        "fm" => 250.0,
        "own" => f64::MAX,
        _ => 120.0,
    }
}
fn azimuth(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (p, q, d) = (a.0.to_radians(), b.0.to_radians(), (b.1 - a.1).to_radians());
    (d.sin() * q.cos()).atan2(p.cos() * q.sin() - p.sin() * q.cos() * d.cos()).to_degrees().rem_euclid(360.0)
}
/// Centre of a DAB block such as 5C (EN 50248).
fn block(name: &str) -> Option<f64> {
    let (n, l) = name.split_at_checked(name.len().checked_sub(1)?)?;
    let i = l.bytes().next()?.checked_sub(b'A')? as usize;
    Some(1e3 * match n.parse::<u32>().ok()? {
        c @ 5..=12 if i < 4 => 174_928.0 + 7000.0 * (c - 5) as f64 + if c % 2 == 0 { 8.0 } else { 0.0 } + 1712.0 * i as f64,
        13 => *[230_784.0, 232_496.0, 234_208.0, 235_776.0, 237_488.0, 239_200.0].get(i)?,
        _ => return None,
    })
}

/// FM and DAB transmitters, made by scripts/make-transmitters.py.
pub fn parse_transmitters(tsv: &str) -> Vec<Station> {
    tsv.lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            let num = |i: usize| f.get(i).and_then(|v| v.parse::<f64>().ok());
            let title = *f.get(7)?;
            Some(Station {
                source: f[0].into(),
                freq: if f[0] == "dab" { block(f[1])? } else { (num(1)? * 1e6).round() },
                name: f[2].into(),
                system: f[0].to_uppercase(),
                place: title.split(" (").next()?.into(),
                pi: f[3].into(),
                power: num(4),
                lat: num(8)?,
                lon: num(9)?,
                height: num(10),
                ground: num(11),
                link: format!("https://de.wikipedia.org/wiki/{}", title.replace(' ', "_")),
                ..Default::default()
            })
        })
        .collect()
}

/// The list of HearHam: hobbyists enter signs of the shift in different ways.
pub fn parse_repeaters(json: &[u8]) -> Result<Vec<Station>> {
    let all: Vec<serde_json::Value> = serde_json::from_slice(json)?;
    let num = |v: &serde_json::Value| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok());
    let mut out: Vec<Station> = all
        .iter()
        .filter_map(|v| {
            let s = |k: &str| v[k].as_str().unwrap_or_default().trim();
            let (freq, name) = (num(&v["frequency"])?, s("callsign").to_uppercase());
            let (lat, lon) = (num(&v["latitude"])?, num(&v["longitude"])?);
            if num(&v["operational"]) == Some(0.0) || name.is_empty() || name.len() > 12 || !(28e6..1.4e9).contains(&freq) || (lat, lon) == (0.0, 0.0) {
                return None;
            }
            let shift = num(&v["offset"]).unwrap_or(0.0);
            // In region 1 repeaters on 2 m and 70 cm transmit above their input. Some entries
            // have the wrong sign.
            let europe = (34.0..72.0).contains(&lat) && (-25.0..45.0).contains(&lon);
            let shift = if europe && ((438e6..440e6).contains(&freq) || (145e6..146e6).contains(&freq)) { -shift.abs() } else { shift };
            let input = Some(freq + shift).filter(|f| shift != 0.0 && ![(144e6, 148e6), (430e6, 450e6)].iter().any(|b| (b.0..=b.1).contains(&freq) && !(b.0..=b.1).contains(f)));
            let tone = |t: &str| match t {
                "" | "0" | "None" | "none" => String::new(),
                t if t.parse::<f64>().is_ok() => format!("{t} Hz"),
                t => t.into(),
            };
            let mut place = s("city").split(',').next().unwrap_or_default().trim().to_string();
            place.truncate(place.char_indices().nth(40).map_or(place.len(), |c| c.0));
            Some(Station { source: "repeater".into(), freq, name, system: s("mode").chars().take(12).collect(), place, access: tone(s("encode")).chars().take(12).collect(), input, lat, lon, ..Default::default() })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name).then(a.freq.total_cmp(&b.freq)).then(a.system.cmp(&b.system)));
    out.dedup_by(|a, b| a.name == b.name && a.freq == b.freq && a.system == b.system);
    Ok(out)
}

/// Lines of ident, kHz, latitude, longitude, country, name and kind (NDB if it is missing).
pub fn parse_beacons(tsv: &str) -> Vec<Station> {
    tsv.lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            Some(Station {
                source: "beacon".into(),
                freq: f.get(1)?.parse::<f64>().ok()? * 1000.0,
                name: f[0].into(),
                system: f.get(6).copied().unwrap_or("NDB").into(),
                place: f.get(5)?.to_string(),
                lat: f[2].parse().ok()?,
                lon: f[3].parse().ok()?,
                ..Default::default()
            })
        })
        .collect()
}

/// A local club of radio amateurs.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Club {
    /// Local club code (DOK), such as X01.
    pub code: String,
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    /// Simplex channels where its members meet, in Hz.
    pub freqs: Vec<f64>,
    /// Year of the source if it is an old one.
    pub since: Option<i32>,
    pub link: String,
}
/// Lines made by scripts/make-clubs.py. Clubs whose place is not known cannot be on a map.
pub fn parse_clubs(tsv: &str) -> Vec<Club> {
    tsv.lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            let link = f.get(6)?.trim();
            let (lat, lon) = (f[2].parse().ok()?, f[3].parse().ok()?);
            Some(Club {
                code: f[0].into(),
                name: f[1].into(),
                lat: Some(lat).filter(|v| (-90.0..=90.0).contains(v))?,
                lon: Some(lon).filter(|v| (-180.0..=180.0).contains(v))?,
                freqs: f[4].split_whitespace().filter_map(|k| k.parse::<f64>().ok()).filter(|k| k.is_finite() && *k > 0.0).map(|k| (k * 1e3).round()).collect(),
                since: f[5].parse().ok(),
                // It becomes a link on the page.
                link: if link.starts_with("https://") || link.starts_with("http://") { link.into() } else { String::new() },
            })
        })
        .collect()
}

pub fn import(db: &Db, source: &str, v: &[Station]) -> Result<()> {
    ensure!(v.len() > 100, "the list of stations is empty");
    let mut c = db.conn();
    let t = c.transaction()?;
    t.execute("DELETE FROM stations WHERE source=?", [source])?;
    for s in v {
        insert(&t, source, s)?;
    }
    t.commit()?;
    Ok(())
}
fn insert(c: &rusqlite::Connection, source: &str, s: &Station) -> Result<()> {
    c.prepare_cached("INSERT INTO stations(source,freq,name,system,place,access,input,lat,lon,power,height,ground,pi,info,link) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?
        .execute(params![source, s.freq, s.name, s.system, s.place, s.access, s.input, s.lat, s.lon, s.power, s.height, s.ground, s.pi, s.info, s.link])?;
    Ok(())
}
/// Enter a station by hand. It replaces what public lists say about the same name.
pub fn add(db: &Db, s: &Station) -> Result<i64> {
    let long = [&s.name, &s.system, &s.place, &s.access].iter().any(|v| v.chars().count() > 80) || s.info.chars().count() > 1000;
    ensure!(!s.name.trim().is_empty() && !long, "a name is required, and no text may be too long");
    ensure!(s.freq.is_finite() && s.freq > 0.0 && s.input.is_none_or(|f| f.is_finite() && f > 0.0), "a frequency is required");
    ensure!((-90.0..=90.0).contains(&s.lat) && (-180.0..=180.0).contains(&s.lon), "the position is out of range");
    ensure!([s.power, s.height, s.ground].iter().flatten().all(|v| v.is_finite()), "power and heights must be numbers");
    ensure!(s.link.is_empty() || s.link.starts_with("https://") || s.link.starts_with("http://"), "the link must be a web address");
    let c = db.conn();
    insert(&c, "own", &Station { name: s.name.trim().into(), ..s.clone() })?;
    Ok(c.last_insert_rowid())
}
pub fn remove(db: &Db, id: i64) -> Result<()> {
    db.conn().execute("DELETE FROM stations WHERE rowid=? AND source='own'", [id])?;
    Ok(())
}

/// Everything between two frequencies that can be received here, nearest first. Without a position nothing is known to be near.
fn all(db: &Db, low: f64, high: f64, coarse: bool) -> Result<Vec<Station>> {
    let s = Settings::load(db);
    let Some(here) = s.lat.zip(s.lon) else { return Ok(vec![]) };
    // Distances to several known transmitters would give away the place of the receiver.
    let here = if coarse { ((here.0 * 10.0).round() / 10.0, (here.1 * 10.0).round() / 10.0) } else { here };
    let c = db.conn();
    let mut q = c.prepare_cached("SELECT rowid,source,freq,name,system,place,access,input,lat,lon,power,height,ground,pi,info,link FROM stations WHERE freq BETWEEN ? AND ?")?;
    let mut v: Vec<Station> = q
        .query_map([low, high], |r| {
            Ok(Station {
                id: r.get(0)?, source: r.get(1)?, freq: r.get(2)?, name: r.get(3)?, system: r.get(4)?, place: r.get(5)?, access: r.get(6)?, input: r.get(7)?, lat: r.get(8)?, lon: r.get(9)?,
                power: r.get(10)?, height: r.get(11)?, ground: r.get(12)?, pi: r.get(13)?, info: r.get(14)?, link: r.get(15)?, ..Default::default()
            })
        })?
        .collect::<Result<_, _>>()?;
    let own: Vec<String> = c.prepare_cached("SELECT name FROM stations WHERE source='own'")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    for x in &mut v {
        x.km = distance(here, (x.lat, x.lon)).round();
        x.azimuth = azimuth(here, (x.lat, x.lon)).round();
        if coarse && x.source == "own" {
            x.info.clear();
        }
    }
    v.retain(|x| x.km <= reach(x) && (x.source != "repeater" || s.repeaters && !own.iter().any(|n| n.eq_ignore_ascii_case(&x.name))));
    v.sort_by(|a, b| a.km.total_cmp(&b.km).then(a.freq.total_cmp(&b.freq)));
    Ok(v)
}
/// Stations worth a label. FM and DAB stations name themselves.
pub fn near(db: &Db, low: f64, high: f64, coarse: bool) -> Result<Vec<Station>> {
    let mut v = all(db, low, high, coarse)?;
    v.retain(|x| x.source != "fm" && x.source != "dab");
    v.truncate(400);
    Ok(v)
}
/// The same programme has one code; only its second digit differs between regions.
fn same_programme(a: &str, b: &str) -> bool {
    a.len() == 4 && b.len() == 4 && a.is_ascii() && b.is_ascii() && a[..1].eq_ignore_ascii_case(&b[..1]) && a[2..].eq_ignore_ascii_case(&b[2..])
}
/// Who can be heard on a frequency, the likeliest first.
pub fn at(db: &Db, freq: f64, coarse: bool) -> Result<Vec<Station>> {
    let width = match freq {
        87.5e6..=108e6 => 40e3,
        174e6..=240e6 => 1e3,
        f if f < 30e6 => 600.0,
        _ => 3e3,
    };
    let mut v = all(db, freq - width, freq + width, coarse)?;
    if (87.5e6..=108e6).contains(&freq) {
        let pi: Option<String> = db.conn().query_row("SELECT pi FROM radio WHERE khz=?", [(freq / 1e3).round() as i64], |r| r.get(0)).optional()?;
        if let Some(pi) = pi.as_deref().map(|p| p.trim_start_matches("0x")) {
            v.iter_mut().for_each(|s| s.sure = same_programme(&s.pi, pi));
            // The code was received, so a transmitter with another one is not what is heard.
            v.retain(|s| s.sure || s.pi.is_empty());
        }
    }
    // Stronger and nearer ones first; without a known power only the distance counts.
    let level = |s: &Station| s.power.unwrap_or(0.01) / s.km.max(1.0).powi(2);
    v.sort_by(|a, b| (b.source == "own").cmp(&(a.source == "own")).then(b.sure.cmp(&a.sure)).then(level(b).total_cmp(&level(a))));
    v.truncate(4);
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clubs_from_a_list() {
        let v = parse_clubs("# DOK\tname\nX01\tTown\t50.500\t10.250\t144700 430212.5\t\thttps://example.org/x01/\nX02\tNowhere\t\t\t145250\t\thttps://example.org/\nX03\tOld\t51\t9\t\t2010\tjavascript:alert(1)\nX04\tshort\n");
        assert_eq!(v.iter().map(|c| c.code.as_str()).collect::<Vec<_>>(), ["X01", "X03"]);
        assert_eq!((v[0].freqs.clone(), v[0].since, v[0].link.as_str()), (vec![144.7e6, 430.2125e6], None, "https://example.org/x01/"));
        assert_eq!((v[1].freqs.len(), v[1].since, v[1].link.as_str()), (0, Some(2010), ""));
    }
    #[test]
    fn repeaters_near_the_receiver() {
        let one = |call: &str, f: f64, offset: f64, on: i32, lat: f64| serde_json::json!({"callsign": call, "latitude": lat, "longitude": 10.0, "city": "Town, Germany", "mode": "DMR", "encode": "CC1", "frequency": f, "offset": offset, "operational": on});
        let mut v = vec![one("XX0AA", 439.9375e6, 9.4e6, 1, 50.1), one("XX0AA", 439.9375e6, 9.4e6, 1, 50.1), one("XX0BB", 438.5e6, -7.6e6, 0, 50.1), one("XX0CC", 438.6e6, -7.6e6, 1, 50.5), one("XX0DD", 438.7e6, -7.6e6, 1, 60.0)];
        (0..120).for_each(|i| v.push(one(&format!("XX1{i}"), 145e6 + i as f64, -600e3, 1, -30.0)));
        let v = parse_repeaters(serde_json::to_string(&v).unwrap().as_bytes()).unwrap();
        assert_eq!(v.len(), 123);
        let db = Db::memory().unwrap();
        import(&db, "repeater", &v).unwrap();
        assert!(near(&db, 430e6, 440e6, false).unwrap().is_empty());
        Settings { lat: Some(50.0), lon: Some(10.0), repeaters: true, ..Default::default() }.save(&db).unwrap();
        let n = near(&db, 430e6, 440e6, false).unwrap();
        assert_eq!(n.iter().map(|s| (s.name.as_str(), s.km, s.input)).collect::<Vec<_>>(), [("XX0AA", 11.0, Some(430.5375e6)), ("XX0CC", 56.0, Some(431e6))]);
        assert_eq!((n[0].place.as_str(), n[0].access.as_str()), ("Town", "CC1"));
    }
    #[test]
    fn transmitters_and_own_stations() {
        assert_eq!([block("5C"), block("11D"), block("13F"), block("5E"), block("X")], [Some(178.352e6), Some(222.064e6), Some(239.2e6), None, None]);
        let db = Db::memory().unwrap();
        let line = |pi: &str, kw: &str, place: &str, lat: &str| format!("fm\t99.2\tRadio\t{pi}\t{kw}\tND\tH\t{place}\t{lat}\t10.0\t301\t242\n");
        let mut tsv = format!("# comment\n{}{}{}dab\t5C\tMux\t\t10\tND\tV\tTower (Town)\t50.2\t10.0\t\t\n", line("D392", "100", "Far", "50.5"), line("D3FF", "100", "Other", "50.1"), line("D392", "0.1", "Small", "50.4"));
        (0..120).for_each(|i| tsv += &format!("fm\t{}\tX\t\t1\t\t\tY\t-30\t10\t\t\n", 90.0 + i as f64 / 10.0));
        import(&db, "fm", &parse_transmitters(&tsv)).unwrap();
        assert!(at(&db, 99.2e6, false).unwrap().is_empty(), "no position");
        Settings { lat: Some(50.0), lon: Some(10.0), repeaters: true, ..Default::default() }.save(&db).unwrap();
        let names = |f: f64| at(&db, f, false).unwrap().into_iter().map(|s| (s.place, s.sure)).collect::<Vec<_>>();
        assert_eq!(names(99.2e6)[0], ("Other".into(), false), "the strongest one is likely");
        db.conn().execute("INSERT INTO radio VALUES (99200,'0xD792','Radio','','',0,0)", []).unwrap();
        assert_eq!(names(99.2e6), [("Far".into(), true), ("Small".into(), true)]);
        let s = &at(&db, 99.2e6, false).unwrap()[0];
        assert_eq!((s.km, s.azimuth, s.power, s.height, s.ground), (56.0, 0.0, Some(100.0), Some(301.0), Some(242.0)));
        // Visitors get the same answer from anywhere within a tenth of a degree.
        let seen = |lat: f64| {
            Settings { lat: Some(lat), lon: Some(10.02), repeaters: true, ..Default::default() }.save(&db).unwrap();
            [true, false].map(|coarse| at(&db, 99.2e6, coarse).unwrap().iter().map(|s| (s.km, s.azimuth)).collect::<Vec<_>>())
        };
        let (a, b) = (seen(49.96), seen(50.04));
        assert!(a[0] == b[0] && a[1] != b[1], "{a:?} {b:?}");
        Settings { lat: Some(50.0), lon: Some(10.0), repeaters: true, ..Default::default() }.save(&db).unwrap();
        assert!(near(&db, 80e6, 110e6, false).unwrap().is_empty(), "no labels for transmitters");

        let mut v: Vec<Station> = (0..120).map(|i| Station { freq: 145e6 + i as f64, name: format!("XX1{i}"), lat: -30.0, ..Default::default() }).collect();
        v.push(Station { freq: 439e6, name: "XX0AA".into(), lat: 50.1, lon: 10.0, ..Default::default() });
        import(&db, "repeater", &v).unwrap();
        assert_eq!(near(&db, 430e6, 440e6, false).unwrap().len(), 1);
        let own = Station { freq: 438e6, name: "XX0AA".into(), lat: 50.1, lon: 10.1, power: Some(0.01), ..Default::default() };
        let id = add(&db, &own).unwrap();
        assert_eq!(near(&db, 430e6, 440e6, false).unwrap().iter().map(|s| (s.freq, s.id)).collect::<Vec<_>>(), [(438e6, id)], "own entries replace the list");
        assert!(add(&db, &Station { name: String::new(), ..own.clone() }).is_err() && add(&db, &Station { link: "javascript:x".into(), ..own }).is_err());
        remove(&db, id).unwrap();
        assert_eq!(near(&db, 430e6, 440e6, false).unwrap()[0].freq, 439e6);
    }
    #[test]
    fn beacons() {
        let v = parse_beacons("# ident\nABC\t406.5\t51.5\t7.0\tDE\tSomewhere\nbad line\n");
        assert_eq!((v.len(), v[0].freq, v[0].place.as_str()), (1, 406_500.0, "Somewhere"));
    }
}
