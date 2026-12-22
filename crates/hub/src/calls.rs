//! A permanent book of every amateur call sign heard, independent of how long events are kept.
use crate::{db::Db, decoder::parse::{distance, locator}, events::Event, now_ms, reference::{self, Person}};
use anyhow::{ensure, Result};
use rusqlite::{params, Row};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Serialize)]
pub struct Call {
    pub call: String,
    pub country: Option<String>,
    pub first: i64,
    pub last: i64,
    pub count: i64,
    /// Where and how it was heard last.
    pub freq: Option<f64>,
    pub mode: Option<String>,
    pub locator: Option<String>,
    /// The station it was last in contact with.
    pub peer: Option<String>,
    pub peer_time: Option<i64>,
    pub name: String,
    pub note: String,
    /// Best known position and where it comes from: position, locator, directory, square or country.
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub place: Option<&'static str>,
    /// Entry in the public directory, if that is switched on.
    pub person: Option<Person>,
}
#[derive(Debug, Serialize)]
pub struct Activity {
    pub freq: f64,
    pub mode: String,
    pub first: i64,
    pub last: i64,
    pub count: i64,
}
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub q: String,
    /// Only stations heard in the last minutes.
    pub active: Option<i64>,
    /// Only stations that were heard close to this frequency at any time.
    pub near: Option<f64>,
    pub width: Option<f64>,
    /// For paging: only entries last heard before this time.
    pub before: Option<i64>,
    pub limit: Option<u32>,
}

/// The call sign without SSID and additions for portable operation, if it can be one.
pub fn base(s: &str) -> Option<String> {
    let s = s.trim().trim_matches(['<', '>']).to_ascii_uppercase();
    let s = s.split('-').next()?;
    let ok = |p: &&str| {
        let digit = p.bytes().rposition(|c| c.is_ascii_digit());
        (4..=8).contains(&p.len())
            && p.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            && p.ends_with(|c: char| c.is_ascii_uppercase())
            // Prefix of one to three characters, a digit, then one to four letters.
            && digit.is_some_and(|d| (1..=3).contains(&d) && p.len() - d <= 5)
            && p[..digit.unwrap_or(0)].bytes().any(|c| c.is_ascii_uppercase())
    };
    s.split('/').filter(ok).max_by_key(|p| p.len()).map(String::from)
}

/// Country by the longest known prefix, from the list of AD1C that Debian ships as hamradio-files.
pub fn country(call: &str) -> Option<String> {
    land(call).map(|l| l.0.clone())
}
type Land = (String, Option<(f64, f64)>);
fn land(call: &str) -> Option<&'static Land> {
    static LIST: OnceLock<std::collections::HashMap<String, Land>> = OnceLock::new();
    let list = LIST.get_or_init(|| {
        ["/usr/share/hamradio-files/cty.dat", "/usr/share/wsjtx/cty.dat"].iter().find_map(|p| std::fs::read(p).ok()).map(|b| parse_countries(&String::from_utf8_lossy(&b))).unwrap_or_default()
    });
    list.get(&format!("={call}")).or_else(|| (1..=call.len()).rev().find_map(|n| list.get(call.get(..n)?)))
}
fn parse_countries(s: &str) -> std::collections::HashMap<String, Land> {
    let mut m = std::collections::HashMap::new();
    for entry in s.split(';') {
        let Some((name, rest)) = entry.trim().split_once(':') else { continue };
        let Some((_, prefixes)) = rest.rsplit_once(':') else { continue };
        // Zones, continent, latitude, longitude counted to the west.
        let f: Vec<&str> = rest.split(':').map(str::trim).collect();
        let at = f.get(3).and_then(|v| v.parse::<f64>().ok()).zip(f.get(4).and_then(|v| v.parse::<f64>().ok())).map(|(a, b)| (a, -b));
        for p in prefixes.split(',') {
            // Deviating zones follow in brackets.
            let p = p.trim().split(['(', '[', '<', '{', '~']).next().unwrap_or_default();
            if !p.is_empty() {
                m.insert(p.to_string(), (name.trim().to_string(), at));
            }
        }
    }
    m
}

struct Heard {
    call: String,
    freq: f64,
    mode: String,
    time: i64,
    locator: Option<String>,
    peer: Option<String>,
    at: Option<(f64, f64)>,
}
fn from_event(e: &Event) -> Option<Heard> {
    if !e.valid || !matches!(e.category.as_str(), "spot" | "aprs" | "voice") {
        return None;
    }
    // APRS objects have names of their own; the station is the one that transmitted.
    let call = base(e.data["from"].as_str().or(e.source.as_deref())?)?;
    let mode = e.data["mode"].as_str().map_or_else(|| e.decoder.to_uppercase(), String::from);
    let words: Vec<&str> = e.text.split(' ').collect();
    let peer = match e.category.as_str() {
        "spot" if mode.starts_with("FT") => words.first().and_then(|w| base(w)),
        "spot" => words.iter().position(|w| *w == "DE").filter(|i| *i > 0).and_then(|i| base(words[i - 1])),
        _ => None,
    };
    // Spots only carry the centre of their locator, and objects are somewhere else than their sender.
    let own = e.category != "spot" && e.source.as_deref().and_then(base).as_deref() == Some(&call);
    Some(Heard { at: e.lat.zip(e.lon).filter(|_| own), freq: e.freq?, mode, time: e.time, locator: e.data["locator"].as_str().map(String::from), peer: peer.filter(|p| *p != call), call })
}
fn store(c: &rusqlite::Connection, h: &Heard) -> Result<()> {
    c.prepare_cached(
        "INSERT INTO calls(call,first,last,count,freq,mode,locator,peer,peer_time,lat,lon) VALUES (?1,?2,?2,1,?3,?4,?5,?6,CASE WHEN ?6 IS NULL THEN NULL ELSE ?2 END,?7,?8)
         ON CONFLICT(call) DO UPDATE SET first=min(first,?2), last=max(last,?2), count=count+1, freq=?3, mode=?4, locator=coalesce(?5,locator), lat=coalesce(?7,lat), lon=coalesce(?8,lon),
         peer=coalesce(?6,peer), peer_time=CASE WHEN ?6 IS NULL THEN peer_time ELSE ?2 END",
    )?
    .execute(params![h.call, h.time, h.freq, h.mode, h.locator, h.peer, h.at.map(|a| a.0), h.at.map(|a| a.1)])?;
    c.prepare_cached(
        "INSERT INTO call_activity(call,khz,mode,first,last,count) VALUES (?1,?2,?3,?4,?4,1)
         ON CONFLICT(call,khz,mode) DO UPDATE SET last=max(last,?4), count=count+1",
    )?
    .execute(params![h.call, (h.freq / 1000.0).round() as i64, h.mode, h.time])?;
    Ok(())
}

/// Called for every new event.
pub fn note(db: &Db, e: &Event) -> Result<()> {
    if let Some(h) = from_event(e) {
        store(&db.conn(), &h)?;
    }
    Ok(())
}
/// An entry by hand, for example after hearing a call sign spoken.
pub fn add(db: &Db, call: &str, freq: f64, mode: &str) -> Result<String> {
    let call = base(call).ok_or_else(|| anyhow::anyhow!("this does not look like a call sign"))?;
    ensure!(freq.is_finite() && freq > 0.0, "no frequency");
    store(&db.conn(), &Heard { call: call.clone(), freq, mode: mode.chars().take(10).collect(), time: now_ms(), locator: None, peer: None, at: None })?;
    Ok(call)
}
/// Fill the book once from events that were stored before it existed.
pub fn backfill(db: &Db) -> Result<()> {
    if db.get::<bool>("calls_filled").unwrap_or(false) {
        return Ok(());
    }
    let mut c = db.conn();
    let t = c.transaction()?;
    let old: Vec<Event> = t
        .prepare("SELECT time,category,decoder,freq,source,text,data FROM events WHERE valid=1 AND category IN ('spot','aprs') ORDER BY time")?
        .query_map([], |r| {
            Ok(Event {
                time: r.get(0)?, category: r.get(1)?, decoder: r.get(2)?, freq: r.get(3)?, source: r.get(4)?, text: r.get(5)?, valid: true,
                data: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(), ..Default::default()
            })
        })?
        .collect::<Result<_, _>>()?;
    for h in old.iter().filter_map(from_event) {
        store(&t, &h)?;
    }
    t.commit()?;
    drop(c);
    db.set("calls_filled", &true)
}

const COLUMNS: &str = "call,first,last,count,freq,mode,locator,peer,peer_time,name,note,lat,lon";
fn row(r: &Row) -> rusqlite::Result<Call> {
    let call: String = r.get(0)?;
    Ok(Call {
        country: country(&call), call, place: None, person: None, lat: r.get(11)?, lon: r.get(12)?, first: r.get(1)?, last: r.get(2)?, count: r.get(3)?, freq: r.get(4)?, mode: r.get(5)?, locator: r.get(6)?, peer: r.get(7)?, peer_time: r.get(8)?,
        name: r.get(9)?, note: r.get(10)?,
    })
}
/// What was received counts more than what a directory says, unless the directory is more exact
/// and agrees.
fn locate(c: &mut Call) {
    if c.lat.is_some() && c.lon.is_some() {
        c.place = Some("position");
        return;
    }
    let grid = c.locator.as_deref().and_then(locator);
    let home = c.person.as_ref().and_then(|p| p.lat.zip(p.lon)).filter(|h| grid.is_none_or(|g| distance(g, *h) < 150.0));
    let (at, place) = match (grid, home) {
        (Some(g), _) if c.locator.as_ref().is_some_and(|l| l.len() == 6) => (Some(g), "locator"),
        (_, Some(h)) => (Some(h), "directory"),
        (Some(g), None) => (Some(g), "square"),
        _ => (land(&c.call).and_then(|l| l.1), "country"),
    };
    (c.lat, c.lon, c.place) = (at.map(|a| a.0), at.map(|a| a.1), at.map(|_| place));
}
/// Last heard first.
pub fn query(db: &Db, q: &Query) -> Result<Vec<Call>> {
    let like = format!("%{}%", q.q.trim().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let since = q.active.map_or(0, |m| now_ms() - m.clamp(1, 1_000_000) * 60_000);
    let (near, width) = (q.near.map(|f| f / 1000.0), q.width.unwrap_or(3000.0).clamp(0.0, 1e6) / 1000.0);
    let c = db.conn();
    let mut s = c.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM calls WHERE (call LIKE ?1 ESCAPE '\\' OR name LIKE ?1 ESCAPE '\\' OR note LIKE ?1 ESCAPE '\\' OR locator LIKE ?1 ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM people p WHERE p.call=calls.call AND (p.name LIKE ?1 ESCAPE '\\' OR p.city LIKE ?1 ESCAPE '\\'))) AND last>=?2 AND last<?3
         AND (?4 IS NULL OR call IN (SELECT call FROM call_activity WHERE khz BETWEEN ?4-?5 AND ?4+?5)) ORDER BY last DESC LIMIT ?6"
    ))?;
    let mut v: Vec<Call> = s.query_map(params![like, since, q.before.unwrap_or(i64::MAX), near, width, q.limit.unwrap_or(100).min(100_000)], row)?.collect::<Result<_, _>>()?;
    v.iter_mut().for_each(|e| {
        e.person = reference::by_call(&c, &e.call);
        locate(e);
    });
    Ok(v)
}
pub fn activity(db: &Db, call: &str) -> Result<Vec<Activity>> {
    let c = db.conn();
    let mut s = c.prepare_cached("SELECT khz,mode,first,last,count FROM call_activity WHERE call=? ORDER BY last DESC LIMIT 200")?;
    let v = s.query_map([call], |r| Ok(Activity { freq: r.get::<_, i64>(0)? as f64 * 1000.0, mode: r.get(1)?, first: r.get(2)?, last: r.get(3)?, count: r.get(4)? }))?.collect::<Result<_, _>>()?;
    Ok(v)
}
pub fn describe(db: &Db, call: &str, name: &str, note: &str) -> Result<()> {
    let cut = |s: &str| s.trim().chars().take(500).collect::<String>();
    let n = db.conn().execute("UPDATE calls SET name=?, note=? WHERE call=?", params![cut(name), cut(note), call])?;
    ensure!(n == 1, "unknown call sign");
    Ok(())
}
pub fn remove(db: &Db, call: &str) -> Result<()> {
    db.conn().execute("DELETE FROM calls WHERE call=?", [call])?;
    Ok(())
}

/// Call signs heard for the first time since then, with their number.
pub fn news(db: &Db, since: i64) -> Result<serde_json::Value> {
    let c = db.conn();
    let n: i64 = c.query_row("SELECT count(*) FROM calls WHERE first>=?", [since], |r| r.get(0))?;
    let mut s = c.prepare_cached("SELECT call FROM calls WHERE first>=? ORDER BY first DESC LIMIT 12")?;
    let v: Vec<String> = s.query_map([since], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
    Ok(serde_json::json!({"count": n, "latest": v}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn call_signs() {
        for (s, want) in [("DL1XYZ", Some("DL1XYZ")), ("<K1ABC>", Some("K1ABC")), ("N0CALL-9", Some("N0CALL")), ("F/DL1XYZ/P", Some("DL1XYZ")), ("3DA0RS", Some("3DA0RS")), ("RR73", None), ("CQ", None), ("TEST", None), ("73", None), ("5NN5", None)] {
            assert_eq!(base(s).as_deref(), want, "{s}");
        }
    }
    #[test]
    fn countries() {
        let l = parse_countries("Fed. Rep. of Germany:     14:  28:  EU:   51.00:   -10.00:    -1.0:  DL:\n    DA,DB,DL(14)[28],\n    =DL0XX;\nUnited States: 05: 08: NA: 37.53: 91.67: 5.0: K:\n  K,W,N;");
        assert_eq!((l["DL"].0.as_str(), l["=DL0XX"].0.as_str(), l["K"].0.as_str()), ("Fed. Rep. of Germany", "Fed. Rep. of Germany", "United States"));
        assert_eq!(l["DL"].1, Some((51.0, 10.0)));
    }
    #[test]
    fn places() {
        let db = Db::memory().unwrap();
        db.conn().execute("INSERT INTO people VALUES (1,'DL1XYZ','Max','Essen','','Germany',51.45,7.01)", []).unwrap();
        let put = |call: &str, cat: &str, data: serde_json::Value, at: Option<(f64, f64)>| note(&db, &Event { time: now_ms(), category: cat.into(), freq: Some(1e6), source: Some(call.into()), valid: true, lat: at.map(|a| a.0), lon: at.map(|a| a.1), data, ..Default::default() }).unwrap();
        let get = |q: &str| query(&db, &Query { q: q.into(), ..Default::default() }).unwrap().remove(0);
        put("DL1XYZ", "spot", json!({"mode": "FT8", "locator": "JO31"}), Some((51.5, 7.0)));
        let c = get("essen");
        assert_eq!((c.call.as_str(), c.place, c.lat, c.name.as_str()), ("DL1XYZ", Some("directory"), Some(51.45), ""));
        // On holiday: the received square wins over the registered town.
        put("DL1XYZ", "spot", json!({"mode": "FT8", "locator": "JM19"}), None);
        assert_eq!(get("DL1XYZ").place, Some("square"));
        put("DL1XYZ-9", "aprs", json!({}), Some((50.0, 8.0)));
        assert_eq!((get("DL1XYZ").place, get("DL1XYZ").lat), (Some("position"), Some(50.0)));
        // An object far away does not move its sender.
        put("EVENT", "aprs", json!({"from": "DL2ABC"}), Some((10.0, 10.0)));
        assert_ne!(get("DL2ABC").place, Some("position"));
    }
    #[test]
    fn book() {
        let db = Db::memory().unwrap();
        let ev = |t: &str, src: &str, time| Event { time, category: "spot".into(), decoder: "ft8".into(), freq: Some(7.074e6), source: Some(src.into()), valid: true, text: t.into(), data: json!({"mode": "FT8", "locator": "FN42"}), ..Default::default() };
        let now = now_ms();
        note(&db, &ev("CQ K1ABC FN42", "K1ABC", now - 3_600_000)).unwrap();
        note(&db, &ev("W1AW K1ABC -10", "K1ABC", now)).unwrap();
        note(&db, &ev("CQ DL1XYZ JO31", "DL1XYZ", now - 7_200_000)).unwrap();
        note(&db, &Event { valid: false, ..ev("CQ G4ZZZ IO91", "G4ZZZ", now) }).unwrap();
        let v = query(&db, &Query::default()).unwrap();
        assert_eq!((v.len(), v[0].call.as_str(), v[0].count, v[0].peer.as_deref(), v[0].first), (2, "K1ABC", 2, Some("W1AW"), now - 3_600_000));
        assert_eq!(query(&db, &Query { active: Some(5), ..Default::default() }).unwrap().len(), 1);
        assert_eq!(add(&db, "dl1xyz/p", 145.5e6, "nfm").unwrap(), "DL1XYZ");
        assert!(add(&db, "hello", 1e6, "am").is_err());
        assert_eq!(query(&db, &Query { near: Some(145.501e6), ..Default::default() }).unwrap()[0].call, "DL1XYZ");
        assert_eq!(activity(&db, "DL1XYZ").unwrap().len(), 2);
        describe(&db, "DL1XYZ", "Max", "runs the local net").unwrap();
        assert_eq!(query(&db, &Query { q: "local".into(), ..Default::default() }).unwrap()[0].name, "Max");
        remove(&db, "DL1XYZ").unwrap();
        assert!(activity(&db, "DL1XYZ").unwrap().is_empty());
    }
}
