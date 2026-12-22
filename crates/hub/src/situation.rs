//! The situation at a glance: who was on the air, which broadcasts arrive, what the decoders hear and
//! which amateur bands are open. Meant for the time when there is no internet to ask.
use crate::db::Db;
use anyhow::Result;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

/// Amateur bands in kHz, as the situation page groups them.
pub const BANDS: &[(&str, f64, f64)] = &[
    ("160 m", 1810.0, 2000.0), ("80 m", 3500.0, 3800.0), ("60 m", 5351.5, 5366.5), ("40 m", 7000.0, 7200.0),
    ("30 m", 10100.0, 10150.0), ("20 m", 14000.0, 14350.0), ("17 m", 18068.0, 18168.0), ("15 m", 21000.0, 21450.0),
    ("12 m", 24890.0, 24990.0), ("10 m", 28000.0, 29700.0), ("6 m", 50000.0, 52000.0), ("4 m", 70000.0, 70500.0),
    ("2 m", 144000.0, 146000.0), ("70 cm", 430000.0, 440000.0), ("23 cm", 1240000.0, 1300000.0),
];
pub fn band(khz: f64) -> Option<&'static str> {
    BANDS.iter().find(|b| khz >= b.1 && khz <= b.2).map(|b| b.0)
}
/// Decoders whose stations send their locator, so that their distance tells how far a band reaches.
const REACH: &[&str] = &["ft8", "ft4", "wspr", "fst4", "fst4w-120", "fst4w-300", "jt9", "jt65", "q65", "js8"];

pub fn km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la1, lo1, la2, lo2) = (a.0.to_radians(), a.1.to_radians(), b.0.to_radians(), b.1.to_radians());
    let h = ((la2 - la1) / 2.0).sin().powi(2) + la1.cos() * la2.cos() * ((lo2 - lo1) / 2.0).sin().powi(2);
    6371.0 * 2.0 * h.sqrt().min(1.0).asin()
}
/// Compass direction from `a` to `b` in eight parts, 0 = north, clockwise.
pub fn sector(a: (f64, f64), b: (f64, f64)) -> usize {
    let (la1, la2, d) = (a.0.to_radians(), b.0.to_radians(), (b.1 - a.1).to_radians());
    let deg = (d.sin() * la2.cos()).atan2(la1.cos() * la2.sin() - la1.sin() * la2.cos() * d.cos()).to_degrees();
    (((deg + 360.0 + 22.5) % 360.0) / 45.0) as usize % 8
}

/// `since` for calls, broadcasts and services, `reach_since` for the open bands; `hidden` decoders are left out.
pub fn build(db: &Db, home: Option<(f64, f64)>, since: i64, reach_since: i64, hidden: &[String]) -> Result<Value> {
    // Read before the connection is held: it takes the same lock.
    let dab: Vec<_> = crate::dab::known(db).into_iter().filter(|e| e.last >= since).collect();
    let c = db.conn();
    let dist = |lat: Option<f64>, lon: Option<f64>| home.zip(lat.zip(lon)).map(|(h, p)| km(h, p).round());

    // Who was heard, newest first, with the band and how far away when the place is known.
    let mut q = c.prepare_cached(
        "SELECT a.call, a.khz, a.mode, a.last, a.count, c.lat, c.lon, c.locator, c.name FROM call_activity a
         LEFT JOIN calls c ON c.call = a.call WHERE a.last >= ? ORDER BY a.last DESC LIMIT 400",
    )?;
    let calls: Vec<Value> = q
        .query_map([since], |r| {
            let khz: f64 = r.get(1)?;
            Ok(json!({"call": r.get::<_, String>(0)?, "khz": khz, "band": band(khz), "mode": r.get::<_, String>(2)?, "last": r.get::<_, i64>(3)?,
                "count": r.get::<_, i64>(4)?, "km": dist(r.get(5)?, r.get(6)?), "locator": r.get::<_, Option<String>>(7)?, "name": r.get::<_, Option<String>>(8)?}))
        })?
        .collect::<std::result::Result<_, _>>()?;

    let mut q = c.prepare_cached("SELECT khz, name, kind, last FROM radio WHERE last >= ? ORDER BY khz")?;
    let radio: Vec<Value> = q
        .query_map([since], |r| Ok(json!({"freq": r.get::<_, f64>(0)? * 1e3, "name": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?, "last": r.get::<_, i64>(3)?})))?
        .collect::<std::result::Result<_, _>>()?;

    let mut q = c.prepare_cached("SELECT decoder, category, count(*), max(time) FROM events WHERE time >= ? GROUP BY decoder ORDER BY max(time) DESC")?;
    let services: Vec<Value> = q
        .query_map([since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?
        .filter_map(|r| r.ok())
        .filter(|r| !hidden.contains(&r.0))
        .map(|(d, cat, n, last)| json!({"decoder": d, "category": cat, "events": n, "last": last}))
        .collect();

    let mut q = c.prepare_cached("SELECT net, count(*), max(last) FROM nodes WHERE last >= ? GROUP BY net")?;
    let mesh: Vec<Value> = q
        .query_map([since], |r| Ok(json!({"net": r.get::<_, String>(0)?, "nodes": r.get::<_, i64>(1)?, "last": r.get::<_, i64>(2)?})))?
        .collect::<std::result::Result<_, _>>()?;

    // Open bands: every station with a locator heard in the window, per band.
    #[derive(Default)]
    struct Reach { stations: HashSet<String>, far: f64, farthest: String, sectors: [usize; 8], last: i64 }
    let mut bands: BTreeMap<usize, Reach> = BTreeMap::new();
    let list = REACH.iter().map(|d| format!("'{d}'")).collect::<Vec<_>>().join(",");
    let mut q = c.prepare(&format!("SELECT freq, name, lat, lon, time FROM events WHERE decoder IN ({list}) AND time >= ? AND lat IS NOT NULL AND freq IS NOT NULL"))?;
    let rows = q.query_map([reach_since], |r| Ok((r.get::<_, f64>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?, r.get::<_, i64>(4)?)))?;
    for (freq, name, lat, lon, t) in rows.filter_map(|r| r.ok()) {
        let Some(i) = BANDS.iter().position(|b| freq / 1e3 >= b.1 && freq / 1e3 <= b.2) else { continue };
        let b = bands.entry(i).or_default();
        b.last = b.last.max(t);
        if !b.stations.insert(name.clone()) {
            continue;
        }
        if let Some(h) = home {
            let d = km(h, (lat, lon));
            b.sectors[sector(h, (lat, lon))] += 1;
            if d > b.far {
                (b.far, b.farthest) = (d, name);
            }
        }
    }
    // When each band was last heard at all, so that "nothing" can be told from "not listened".
    let mut q = c.prepare(&format!("SELECT freq, max(time) FROM events WHERE decoder IN ({list}) AND freq IS NOT NULL GROUP BY CAST(freq / 1000 AS INTEGER)"))?;
    let mut ever: BTreeMap<usize, i64> = BTreeMap::new();
    for (freq, t) in q.query_map([], |r| Ok((r.get::<_, f64>(0)?, r.get::<_, i64>(1)?)))?.filter_map(|r| r.ok()) {
        if let Some(i) = BANDS.iter().position(|b| freq / 1e3 >= b.1 && freq / 1e3 <= b.2) {
            let e = ever.entry(i).or_default();
            *e = (*e).max(t);
        }
    }
    let bands: Vec<Value> = ever
        .iter()
        .map(|(i, heard)| {
            let r = bands.remove(i).unwrap_or_default();
            json!({"band": BANDS[*i].0, "stations": r.stations.len(), "km": r.far.round(), "farthest": r.farthest, "sectors": r.sectors, "last": r.last.max(0), "heard": heard})
        })
        .collect();

    Ok(json!({"calls": calls, "radio": radio, "dab": dab, "services": services, "mesh": mesh, "bands": bands, "clock": crate::clock::current()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directions_and_distances() {
        let home = (51.31, 9.48); // Kassel
        assert_eq!(sector(home, (60.0, 9.48)), 0);
        assert_eq!(sector(home, (51.31, 15.0)), 2);
        assert_eq!(sector(home, (40.4, -3.7)), 5, "Madrid lies south-west");
        let d = km(home, (40.4, -3.7));
        assert!((1500.0..1700.0).contains(&d), "{d}");
        assert_eq!(band(7074.0), Some("40 m"));
        assert_eq!(band(14074.0), Some("20 m"));
        assert_eq!(band(100_000.0), None);
    }
}
