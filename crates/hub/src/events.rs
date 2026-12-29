//! Everything the decoders find, in one common form.
use crate::{db::Db, now_ms, station::Settings};
use anyhow::Result;
use rusqlite::{params, params_from_iter, types::Value as Sql};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Event {
    /// Row id, or a negative number for events that are not stored.
    pub id: i64,
    /// Milliseconds since 1970, UTC.
    pub time: i64,
    /// aircraft, ship, aprs, spot, sonde, sensor, mesh, pager, time, satellite, weather, other
    pub category: String,
    pub decoder: String,
    pub freq: Option<f64>,
    /// Stable identifier of the sender, e.g. a call sign or ICAO address.
    pub source: Option<String>,
    pub name: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// Metres.
    pub alt: Option<f64>,
    pub snr: Option<f64>,
    /// The decoder verified a checksum.
    pub valid: bool,
    pub text: String,
    pub data: Value,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub since: Option<i64>,
    pub until: Option<i64>,
    /// Only rows with a smaller id; used for paging.
    pub before: Option<i64>,
    /// Comma separated.
    pub category: Option<String>,
    pub decoder: Option<String>,
    pub source: Option<String>,
    pub q: Option<String>,
    pub unverified: bool,
    /// Only messages that people wrote.
    pub chat: bool,
    /// Only messages of this network, together with `chat`.
    pub net: Option<String>,
    /// Only what a rule of the administrator asked for.
    #[serde(skip)]
    pub alerts: bool,
    pub limit: Option<u32>,
}

impl Event {
    /// Something a person wrote, in the network `net` if one is named.
    pub fn is_chat(&self, net: Option<&str>) -> bool {
        matches!(self.category.as_str(), "mesh" | "aprs") && self.data["message"].is_string() && net.is_none_or(|n| self.data["net"].as_str().unwrap_or("aprs") == n)
    }
    /// Guests do not learn what the administrator looks for.
    pub fn without_alert(mut self) -> Self {
        if let Some(d) = self.data.as_object_mut() {
            d.remove("alert");
        }
        self
    }
}

/// Reports keep their lines; other control characters have no place in a text.
fn clean(text: &str) -> String {
    text.chars().filter(|c| *c == '\n' || !c.is_control()).take(4000).collect::<String>().trim_end().to_string()
}

/// Minimum distance between stored positions of the same sender.
const POSITION_INTERVAL_MS: i64 = 10_000;
const DUPLICATE_MS: i64 = 15_000;
/// Messages that are not stored are kept in memory, this many of each category: a sky full of aircraft
/// must not push out the few messages of another kind.
const RECENT: usize = 2000;
const TRAIL_MS: i64 = 60_000;
/// How long aircraft stay on the map.
const AIRCRAFT_MS: i64 = 3_600_000;

#[derive(Default)]
struct Memory {
    last_text: HashMap<(String, String), i64>,
    last_position: HashMap<(String, String), i64>,
    /// The same for what is kept for the timeline of the map.
    last_trail: HashMap<(String, String), i64>,
    /// Rule and sender of the last alerts.
    alerted: HashMap<(String, String), i64>,
    /// By category, newest first.
    recent: HashMap<String, VecDeque<Event>>,
    unsaved: i64,
}
#[derive(Clone)]
pub struct Events {
    pub(crate) db: Db,
    tx: broadcast::Sender<Event>,
    mem: Arc<Mutex<Memory>>,
    pub check: Arc<crate::check::Check>,
}

impl Events {
    pub fn new(db: Db) -> Self {
        Self { db, tx: broadcast::channel(512).0, mem: Default::default(), check: Default::default() }
    }
    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.tx.subscribe()
    }

    /// Drop duplicates, store if wanted and tell all listeners. Returns whether it was new.
    pub fn add(&self, mut e: Event) -> Result<bool> {
        if e.time == 0 {
            e.time = now_ms();
        }
        self.check.note(&e);
        e.text = clean(&e.text);
        if e.category == "voice" {
            self.name_talker(&mut e);
        }
        if e.category == "mesh" {
            crate::mesh::note(&self.db, &mut e)?;
        }
        let src = e.source.clone().unwrap_or_default();
        {
            let mut m = self.mem.lock().unwrap();
            let key = (e.category.clone(), format!("{src}|{}", e.text));
            if m.last_text.get(&key).is_some_and(|t| (e.time - t).abs() < DUPLICATE_MS) {
                return Ok(false);
            }
            if e.lat.is_some() && !src.is_empty() {
                let key = (e.category.clone(), src);
                if m.last_position.get(&key).is_some_and(|t| (e.time - t).abs() < POSITION_INTERVAL_MS) {
                    return Ok(false);
                }
                m.last_position.insert(key, e.time);
            }
            m.last_text.insert(key, e.time);
            if m.last_text.len() > 5000 {
                let t = e.time;
                m.last_text.retain(|_, v| t - *v < DUPLICATE_MS);
                m.last_position.retain(|_, v| t - *v < POSITION_INTERVAL_MS);
            }
        }
        let settings = Settings::load(&self.db);
        self.check(&settings, &mut e);
        if settings.keep_days(&e.category) > 0 {
            let c = self.db.conn();
            c.prepare_cached(
                "INSERT INTO events(time,category,decoder,freq,source,name,lat,lon,alt,snr,valid,text,data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            )?
            .execute(params![e.time, e.category, e.decoder, e.freq, e.source, e.name, e.lat, e.lon, e.alt, e.snr, e.valid, e.text, e.data.to_string()])?;
            e.id = c.last_insert_rowid();
        } else {
            self.trail(&settings, &e)?;
            let mut m = self.mem.lock().unwrap();
            m.unsaved -= 1;
            e.id = m.unsaved;
            let l = m.recent.entry(e.category.clone()).or_default();
            l.push_front(e.clone());
            l.truncate(RECENT);
        }
        crate::calls::note(&self.db, &e)?;
        if e.category == "radio" {
            note_radio(&self.db, &e)?;
        }
        let _ = self.tx.send(e);
        Ok(true)
    }

    /// One position a minute of aircraft and ships, if the administrator wants that.
    fn trail(&self, s: &Settings, e: &Event) -> Result<()> {
        let (Some(source), Some(lat), Some(lon)) = (&e.source, e.lat, e.lon) else { return Ok(()) };
        if s.trail_days == 0 || !e.valid || !matches!(e.category.as_str(), "aircraft" | "ship") {
            return Ok(());
        }
        {
            let mut m = self.mem.lock().unwrap();
            let key = (e.category.clone(), source.clone());
            if m.last_trail.get(&key).is_some_and(|t| (e.time - t).abs() < TRAIL_MS) {
                return Ok(());
            }
            m.last_trail.retain(|_, t| e.time - *t < TRAIL_MS);
            m.last_trail.insert(key, e.time);
        }
        let course = e.data["course"].as_f64().or(e.data["track"].as_f64());
        self.db.conn().prepare_cached("INSERT INTO trails(time,category,decoder,freq,source,name,lat,lon,alt,course,speed) VALUES (?,?,?,?,?,?,?,?,?,?,?)")?
            .execute(params![e.time, e.category, e.decoder, e.freq, source, e.name, lat, lon, e.alt, course, e.data["speed"].as_f64()])?;
        Ok(())
    }
    /// Hour, kind and number of positions; LoRa networks as "mesh:name".
    pub fn position_hours(&self, since: i64, hidden: &[String]) -> Result<Vec<(i64, String, i64)>> {
        let c = self.db.conn();
        let mut s = c.prepare_cached(
            "SELECT time/3600000*3600000 AS hour, CASE WHEN category='mesh' AND net IS NOT NULL THEN 'mesh:'||net ELSE category END AS kind, count(*) FROM (
               SELECT time,category,decoder,json_extract(data,'$.net') AS net FROM events WHERE time>=?1 AND lat IS NOT NULL AND lon IS NOT NULL AND source IS NOT NULL AND valid=1
               UNION ALL SELECT time,category,decoder,NULL FROM trails WHERE time>=?1)
             WHERE decoder NOT IN (SELECT value FROM json_each(?2)) GROUP BY hour,kind ORDER BY hour",
        )?;
        let v = s.query_map(params![since, serde_json::to_string(hidden)?], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
        Ok(v)
    }

    /// Digital radios often send only their number.
    fn name_talker(&self, e: &mut Event) {
        let Some(id) = e.data["id"].as_i64().filter(|_| e.data["from"].is_null() && e.freq.is_some_and(crate::digital::amateur)) else { return };
        if let Some(p) = crate::reference::by_id(&self.db.conn(), id) {
            e.text = e.text.replacen(&id.to_string(), &p.call, 1);
            e.data["from"] = p.call.clone().into();
            (e.source, e.name) = (Some(p.call), Some(p.name));
        }
    }

    /// Newest first.
    /// Mark what a rule of the administrator asks for. One aircraft or station gives one alert an hour, messages one each.
    fn check(&self, s: &Settings, e: &mut Event) {
        if !e.valid || s.alerts.is_empty() {
            return;
        }
        let Some(r) = s.alerts.iter().find(|r| r.matches(e, s.lat.zip(s.lon))) else { return };
        if !e.data["message"].is_string() {
            let key = (r.name.clone(), e.source.clone().unwrap_or_else(|| e.text.clone()));
            let mut m = self.mem.lock().unwrap();
            m.alerted.retain(|_, t| e.time - *t < 3_600_000);
            if m.alerted.contains_key(&key) {
                return;
            }
            m.alerted.insert(key, e.time);
        }
        if e.data.is_null() {
            e.data = serde_json::json!({});
        }
        if e.data.is_object() {
            e.data["alert"] = r.name.clone().into();
        }
    }
    /// What happened since a point in time: numbers per category and everything worth a look.
    pub fn summary(&self, since: i64, hidden: &[String]) -> Result<Value> {
        let hide = serde_json::to_string(hidden)?;
        let mut counts: HashMap<String, (i64, i64)> = HashMap::new();
        {
            let c = self.db.conn();
            let mut s = c.prepare_cached("SELECT category,count(*),count(DISTINCT source) FROM events WHERE time>=?1 AND valid=1 AND decoder NOT IN (SELECT value FROM json_each(?2)) GROUP BY category")?;
            for r in s.query_map(params![since, hide], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?))))? {
                let (k, v) = r?;
                counts.insert(k, v);
            }
        }
        // Categories without storage are counted as long as they are remembered.
        let mut seen: HashMap<String, std::collections::HashSet<String>> = HashMap::new();
        for e in self.unsaved().into_iter().filter(|e| e.time >= since && e.valid && !hidden.contains(&e.decoder)) {
            counts.entry(e.category.clone()).or_default().0 += 1;
            seen.entry(e.category).or_default().insert(e.source.unwrap_or_default());
        }
        for (k, v) in seen {
            counts.entry(k).or_default().1 += v.len() as i64;
        }
        let pick = |q: Query| -> Result<Vec<Event>> { Ok(self.query(&Query { since: Some(since), ..q })?.into_iter().filter(|e| !hidden.contains(&e.decoder)).collect()) };
        let mut v: Vec<_> = counts.into_iter().map(|(c, (n, s))| serde_json::json!({"category": c, "events": n, "sources": s})).collect();
        v.sort_by_key(|x| -x["events"].as_i64().unwrap_or(0));
        let mut alerts = pick(Query { alerts: true, limit: Some(20), ..Default::default() })?;
        alerts.extend(self.unsaved().into_iter().filter(|e| e.time >= since && e.data["alert"].is_string() && !hidden.contains(&e.decoder)));
        alerts.sort_by_key(|e| -e.time);
        alerts.truncate(20);
        Ok(serde_json::json!({
            "counts": v, "alerts": alerts,
            "chat": pick(Query { chat: true, limit: Some(5), ..Default::default() })?,
            "media": pick(Query { category: Some("picture,weather".into()), limit: Some(6), ..Default::default() })?,
        }))
    }
    pub fn query(&self, q: &Query) -> Result<Vec<Event>> {
        let (mut sql, mut p): (String, Vec<Sql>) = ("SELECT id,time,category,decoder,freq,source,name,lat,lon,alt,snr,valid,text,data FROM events WHERE 1".into(), vec![]);
        let mut add = |s: &str, v: Sql| {
            sql.push_str(s);
            p.push(v);
        };
        if let Some(v) = q.since { add(" AND time>=?", v.into()) }
        if let Some(v) = q.until { add(" AND time<?", v.into()) }
        if let Some(v) = q.before { add(" AND id<?", v.into()) }
        if let Some(v) = &q.decoder { add(" AND decoder=?", v.clone().into()) }
        if let Some(v) = &q.source { add(" AND source=?", v.clone().into()) }
        if let Some(v) = q.q.as_ref().filter(|v| !v.is_empty()) {
            let v = format!("%{}%", v.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
            for (i, f) in ["text", "source", "name"].iter().enumerate() {
                add(&format!(" {} {f} LIKE ? ESCAPE '\\'", if i == 0 { "AND (" } else { "OR" }), v.clone().into());
            }
            sql.push(')');
        }
        if let Some(v) = q.category.as_ref().filter(|v| !v.is_empty()) {
            let l: Vec<_> = v.split(',').collect();
            sql.push_str(&format!(" AND category IN ({})", vec!["?"; l.len()].join(",")));
            p.extend(l.into_iter().map(|s| Sql::from(s.to_string())));
        }
        if q.chat {
            if let Some(n) = &q.net {
                sql.push_str(" AND coalesce(json_extract(data,'$.net'),'aprs')=?");
                p.push(n.clone().into());
            }
            sql.push_str(" AND json_extract(data,'$.message') IS NOT NULL AND category IN ('mesh','aprs')");
        }
        if q.alerts {
            sql.push_str(" AND json_extract(data,'$.alert') IS NOT NULL");
        }
        if !q.unverified {
            sql.push_str(" AND valid=1");
        }
        sql.push_str(&format!(" ORDER BY id DESC LIMIT {}", q.limit.unwrap_or(200).min(5000)));
        let c = self.db.conn();
        let mut s = c.prepare(&sql)?;
        let v = s
            .query_map(params_from_iter(p), |r| {
                Ok(Event {
                    id: r.get(0)?, time: r.get(1)?, category: r.get(2)?, decoder: r.get(3)?, freq: r.get(4)?, source: r.get(5)?, name: r.get(6)?,
                    lat: r.get(7)?, lon: r.get(8)?, alt: r.get(9)?, snr: r.get(10)?, valid: r.get(11)?, text: r.get(12)?,
                    data: serde_json::from_str(&r.get::<_, String>(13)?).unwrap_or_default(),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    /// Recent events that are deliberately not stored, newest first.
    pub fn unsaved(&self) -> Vec<Event> {
        let mut v: Vec<Event> = self.mem.lock().unwrap().recent.values().flatten().cloned().collect();
        // The later of two at the same moment has the lower number.
        v.sort_by_key(|e| (-e.time, e.id));
        v
    }

    /// Latest position of every sender between two times, with a track of places and times.
    /// The latest place and the track of everything. Aircraft of days would cover the whole map and say little, so
    /// only those of the last hour are there.
    pub fn positions(&self, since: i64, until: i64) -> Result<Vec<Value>> {
        let air = since.max(now_ms() - AIRCRAFT_MS);
        let mut all: Vec<Event> = self.unsaved().into_iter().filter(|e| e.time >= if e.category == "aircraft" { air } else { since } && e.time < until && e.valid && e.lat.is_some() && e.lon.is_some() && e.source.is_some()).collect();
        let c = self.db.conn();
        let mut s = c.prepare_cached(
            "SELECT category,source,name,lat,lon,alt,time,freq,text,decoder,json_extract(data,'$.locator'),
                    coalesce(json_extract(data,'$.course'),json_extract(data,'$.track')),json_extract(data,'$.speed'),json_extract(data,'$.symbol'),json_extract(data,'$.net') FROM events
             WHERE time>=?1 AND time<?2 AND lat IS NOT NULL AND lon IS NOT NULL AND source IS NOT NULL AND valid=1 AND (category!='aircraft' OR time>=?3)
             UNION ALL SELECT category,source,name,lat,lon,alt,time,freq,coalesce(name,source),decoder,NULL,course,speed,NULL,NULL FROM trails WHERE time>=?1 AND time<?2 AND (category!='aircraft' OR time>=?3)
             ORDER BY 7 DESC LIMIT 100000",
        )?;
        let stored = s.query_map([since, until, air], |r| {
            Ok(Event {
                category: r.get(0)?, source: r.get(1)?, name: r.get(2)?, lat: r.get(3)?, lon: r.get(4)?, alt: r.get(5)?, time: r.get(6)?,
                freq: r.get(7)?, text: r.get(8)?, decoder: r.get(9)?,
                data: serde_json::json!({"locator": r.get::<_, Option<String>>(10)?, "course": r.get::<_, Option<f64>>(11)?, "speed": r.get::<_, Option<f64>>(12)?, "symbol": r.get::<_, Option<String>>(13)?, "net": r.get::<_, Option<String>>(14)?}), ..Default::default()
            })
        })?;
        for e in stored {
            all.push(e?);
        }
        all.sort_by_key(|e| -e.time);
        let mut order: Vec<(String, String)> = vec![];
        let mut map: HashMap<(String, String), Value> = HashMap::new();
        for e in all {
            let key = (e.category.clone(), e.source.clone().unwrap_or_default());
            if let Some(v) = map.get_mut(&key) {
                // A balloon is followed for hours, everything else for a moment.
                let most = if e.category == "sonde" { 2000 } else { 500 };
                if let Some(t) = v["track"].as_array_mut().filter(|t| t.len() < most) {
                    t.push(serde_json::json!([e.lat, e.lon, e.time]));
                }
                continue;
            }
            let course = if e.data["course"].is_null() { &e.data["track"] } else { &e.data["course"] };
            map.insert(key.clone(), serde_json::json!({
                "category": e.category, "source": e.source, "name": e.name, "lat": e.lat, "lon": e.lon, "alt": e.alt,
                "time": e.time, "freq": e.freq, "text": e.text, "decoder": e.decoder, "locator": e.data["locator"], "course": course, "speed": e.data["speed"], "symbol": e.data["symbol"], "net": e.data["net"], "track": [[e.lat, e.lon, e.time]],
            }));
            order.push(key);
        }
        Ok(order.into_iter().filter_map(|k| map.remove(&k)).collect())
    }

    /// Sensors that do not say where they are, each with what it said last and how often it was heard. Newest first.
    pub fn placeless(&self, since: i64, until: i64, hidden: &[String]) -> Result<Vec<Value>> {
        let mut map: HashMap<String, (Event, i64)> = HashMap::new();
        let mut note = |e: Event, n: i64| {
            let Some(source) = e.source.clone().filter(|_| !hidden.contains(&e.decoder)) else { return };
            match map.get_mut(&source) {
                Some(x) if x.0.time >= e.time => x.1 += n,
                Some(x) => *x = (e, x.1 + n),
                None => _ = map.insert(source, (e, n)),
            }
        };
        self.unsaved().into_iter().filter(|e| e.category == "sensor" && e.valid && e.lat.is_none() && (since..until).contains(&e.time)).for_each(|e| note(e, 1));
        let c = self.db.conn();
        // With max(), the other columns are those of the newest row.
        let mut s = c.prepare_cached(
            "SELECT max(time),decoder,freq,source,name,snr,text,data,count(*) FROM events
             WHERE time>=? AND time<? AND category='sensor' AND lat IS NULL AND valid=1 AND source IS NOT NULL GROUP BY source,decoder ORDER BY 1 DESC LIMIT 500",
        )?;
        let stored = s.query_map([since, until], |r| {
            let e = Event {
                time: r.get(0)?, category: "sensor".into(), decoder: r.get(1)?, freq: r.get(2)?, source: r.get(3)?, name: r.get(4)?, snr: r.get(5)?, valid: true, text: r.get(6)?,
                data: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default(), ..Default::default()
            };
            Ok((e, r.get(8)?))
        })?;
        for x in stored {
            let (e, n) = x?;
            note(e, n);
        }
        let mut v: Vec<_> = map.into_values().collect();
        v.sort_by_key(|(e, _)| -e.time);
        Ok(v.into_iter().map(|(e, n)| serde_json::json!({"source": e.source, "decoder": e.decoder, "time": e.time, "freq": e.freq, "text": e.text, "data": e.data, "count": n})).collect())
    }

    /// Every weather balloon once: what it said last and what its flight was like.
    pub fn sondes(&self, since: i64) -> Result<Vec<Value>> {
        struct Flight {
            first: i64,
            count: u32,
            top: (f64, i64),
            last: Event,
            curve: Vec<(i64, f64)>,
        }
        let c = self.db.conn();
        let mut s = c.prepare_cached("SELECT source,time,lat,lon,alt,freq,data FROM events WHERE category='sonde' AND valid=1 AND time>=? AND source IS NOT NULL AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY time")?;
        let all = s.query_map([since], |r| {
            Ok(Event { source: r.get(0)?, time: r.get(1)?, lat: r.get(2)?, lon: r.get(3)?, alt: r.get(4)?, freq: r.get(5)?, data: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(), ..Default::default() })
        })?;
        let mut m: HashMap<String, Flight> = HashMap::new();
        for e in all {
            let e = e?;
            let (id, alt) = (e.source.clone().unwrap_or_default(), e.alt.unwrap_or(0.0));
            let f = m.entry(id).or_insert_with(|| Flight { first: e.time, count: 0, top: (alt, e.time), last: e.clone(), curve: vec![] });
            f.count += 1;
            if alt > f.top.0 {
                f.top = (alt, e.time);
            }
            // One point per minute is enough for a drawing.
            if f.curve.last().is_none_or(|p| e.time - p.0 >= 60_000) {
                f.curve.push((e.time, alt));
            }
            f.last = e;
        }
        let mut v: Vec<Flight> = m.into_values().collect();
        v.sort_by_key(|f| -f.last.time);
        Ok(v.into_iter().map(|f| {
            let d = &f.last.data;
            serde_json::json!({
                "id": f.last.source, "type": if d["subtype"].is_null() { &d["type"] } else { &d["subtype"] }, "freq": f.last.freq, "first": f.first, "last": f.last.time, "count": f.count,
                "lat": f.last.lat, "lon": f.last.lon, "alt": f.last.alt, "top": f.top.0, "top_time": f.top.1, "climb": d["vel_v"], "speed": d["vel_h"], "heading": d["heading"],
                "temp": d["temp"], "humidity": d["humidity"], "pressure": d["pressure"], "curve": f.curve,
            })
        }).collect())
    }

    /// Delete a received picture. Only files that an event names can be removed.
    pub fn forget_picture(&self, file: &str) -> Result<bool> {
        let n = self.db.conn().execute("DELETE FROM events WHERE category='picture' AND json_extract(data,'$.image')=?", [file])?;
        if n > 0 && !file.contains(['/', '\\']) {
            if let Some(d) = crate::decoder::runner::PICTURES.get() {
                let _ = std::fs::remove_file(d.join(file));
            }
        }
        Ok(n > 0)
    }
    /// Delete what is older than the configured retention.
    pub fn cleanup(&self) -> Result<usize> {
        let s = Settings::load(&self.db);
        let c = self.db.conn();
        let cats: Vec<String> = c.prepare("SELECT DISTINCT category FROM events")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        let mut n = 0;
        for k in cats {
            n += c.execute("DELETE FROM events WHERE category=? AND time<?", params![k, now_ms() - s.keep_days(&k) as i64 * 86_400_000])?;
        }
        n += c.execute("DELETE FROM trails WHERE time<?", [now_ms() - s.trail_days as i64 * 86_400_000])?;
        drop(c);
        if let Some(dir) = crate::decoder::runner::PICTURES.get() {
            let keep = std::time::Duration::from_secs(s.keep_days("picture") as u64 * 86_400);
            for f in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                if f.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|a| a > keep)) {
                    let _ = std::fs::remove_file(f.path());
                }
            }
        }
        Ok(n)
    }
}

/// One CSV line. Cells that a spreadsheet would run as a formula are neutralised, because the
/// content comes from strangers on the air.
pub fn csv_line(cells: &[String]) -> String {
    let v: Vec<_> = cells
        .iter()
        .map(|c| {
            let numeric = c.parse::<f64>().is_ok();
            let risky = !numeric && c.starts_with(['=', '+', '-', '@', '\t', '\r']);
            format!("\"{}{}\"", if risky { "'" } else { "" }, c.replace('"', "\"\""))
        })
        .collect();
    v.join(";") + "\r\n"
}

/// Names of broadcast stations by frequency.
#[derive(Debug, Serialize)]
pub struct Radio {
    pub freq: f64,
    pub pi: String,
    pub name: String,
    pub kind: String,
    pub text: String,
    pub last: i64,
}
fn note_radio(db: &Db, e: &Event) -> Result<()> {
    let Some(f) = e.freq else { return Ok(()) };
    let d = |k: &str| e.data[k].as_str().unwrap_or_default().to_string();
    db.conn().execute(
        "INSERT INTO radio VALUES (?1,?2,?3,?4,?5,?6,?6) ON CONFLICT(khz) DO UPDATE SET
         name=CASE WHEN ?3='' AND pi=?2 THEN name ELSE ?3 END, kind=CASE WHEN ?4='' AND pi=?2 THEN kind ELSE ?4 END, text=CASE WHEN ?5='' AND pi=?2 THEN text ELSE ?5 END, pi=?2, last=?6",
        params![(f / 1000.0).round() as i64, e.source, e.name.clone().unwrap_or_default(), d("kind"), d("text"), e.time],
    )?;
    Ok(())
}
pub fn radio(db: &Db) -> Result<Vec<Radio>> {
    let c = db.conn();
    let mut s = c.prepare_cached("SELECT khz,pi,name,kind,text,last FROM radio ORDER BY khz")?;
    let v = s.query_map([], |r| Ok(Radio { freq: r.get::<_, i64>(0)? as f64 * 1000.0, pi: r.get(1)?, name: r.get(2)?, kind: r.get(3)?, text: r.get(4)?, last: r.get(5)? }))?.collect::<Result<Vec<_>, _>>()?;
    Ok(share_names(v))
}
/// A programme has the same code on all its transmitters, and the code gets through where the name does not.
fn share_names(mut v: Vec<Radio>) -> Vec<Radio> {
    let names: std::collections::HashMap<String, String> = v.iter().filter(|r| !r.name.is_empty()).map(|r| (r.pi.clone(), r.name.clone())).collect();
    for r in v.iter_mut().filter(|r| r.name.is_empty() && !r.pi.is_empty()) {
        r.name = names.get(&r.pi).cloned().unwrap_or_default();
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ev(time: i64, source: &str, text: &str, pos: Option<(f64, f64)>) -> Event {
        Event { time, category: "aprs".into(), decoder: "test".into(), source: Some(source.into()), text: text.into(), lat: pos.map(|p| p.0), lon: pos.map(|p| p.1), valid: true, ..Default::default() }
    }

    #[test]
    fn balloons_are_summed_up() {
        let v = Events::new(Db::memory().unwrap());
        let now = now_ms();
        for (i, alt) in [100.0, 20_000.0, 31_000.0, 9_000.0].into_iter().enumerate() {
            let data = serde_json::json!({"type": "RS41", "subtype": "RS41-SGP", "vel_v": if i < 3 { 5.0 } else { -12.0 }});
            v.add(Event { category: "sonde".into(), alt: Some(alt), freq: Some(405.3e6), data, ..ev(now + i as i64 * 30_000, "X1", &format!("{alt}"), Some((51.0 + i as f64 / 10.0, 7.0))) }).unwrap();
        }
        v.add(ev(now, "N0CALL", "no balloon", Some((51.0, 7.0)))).unwrap();
        let s = v.sondes(now - 1000).unwrap();
        assert_eq!(s.len(), 1);
        assert_eq!((s[0]["type"].as_str(), s[0]["count"].as_i64(), s[0]["top"].as_f64(), s[0]["alt"].as_f64(), s[0]["climb"].as_f64()), (Some("RS41-SGP"), Some(4), Some(31_000.0), Some(9_000.0), Some(-12.0)));
        assert_eq!(s[0]["curve"].as_array().unwrap().len(), 2, "one point per minute");
        assert!(v.sondes(now + 3_600_000).unwrap().is_empty());
    }
    #[test]
    fn sensors_without_a_place_are_summed_up() {
        let v = Events::new(Db::memory().unwrap());
        let now = now_ms();
        let e = |ago: i64, source: &str, t: f64, pos| Event { category: "sensor".into(), data: serde_json::json!({"temperature_C": t}), ..ev(now - ago, source, &format!("{t}"), pos) };
        for x in [e(300_000, "A", 1.0, None), e(1_000, "A", 3.0, None), e(200_000, "A", 2.0, None), e(9_000, "B", 5.0, None), e(9_000, "C", 6.0, Some((51.0, 7.0))), ev(now, "D", "no sensor", None)] {
            v.add(x).unwrap();
        }
        let short = |since, hidden: &[String]| -> Vec<_> { v.placeless(since, i64::MAX, hidden).unwrap().iter().map(|s| (s["source"].as_str().unwrap().to_string(), s["data"]["temperature_C"].as_f64().unwrap(), s["count"].as_i64().unwrap())).collect() };
        assert_eq!(short(0, &[]), [("A".into(), 3.0, 3), ("B".into(), 5.0, 1)]);
        assert_eq!(short(now - 250_000, &[])[0].2, 2);
        assert!(short(0, &["test".into()]).is_empty());
    }
    #[test]
    fn alerts_are_marked_and_limited() {
        let db = Db::memory().unwrap();
        let rule = crate::alert::Rule { name: "Test".into(), category: Some("mesh".into()), ..Default::default() };
        Settings { alerts: vec![rule], ..Default::default() }.save(&db).unwrap();
        let v = Events::new(db.clone());
        let e = |time, text: &str, data: Value| Event { category: "mesh".into(), data, ..ev(time, "A", text, None) };
        let now = now_ms();
        for (i, (text, data)) in [("one", Value::Null), ("two", Value::Null), ("three", serde_json::json!({"message": "Hi"})), ("four", serde_json::json!({"message": "Ho"}))].into_iter().enumerate() {
            assert!(v.add(e(now + i as i64, text, data)).unwrap());
        }
        v.add(ev(now, "B", "other kind", None)).unwrap();
        let s = v.summary(now - 1000, &[]).unwrap();
        let texts: Vec<_> = s["alerts"].as_array().unwrap().iter().map(|e| e["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["four", "three", "one"], "one alert an hour for signs of life, one for every message");
        assert_eq!((s["counts"][0]["events"].as_i64(), s["counts"][0]["sources"].as_i64(), s["chat"].as_array().unwrap().len()), (Some(4), Some(1), 2));
        assert!(crate::calls::news(&db, 0).unwrap()["count"].is_i64());
        let chat = |net: &str| v.query(&Query { chat: true, net: Some(net.into()), ..Default::default() }).unwrap().len();
        assert_eq!((chat("aprs"), chat("meshcore")), (2, 0));
        let m = |category: &str, data| Event { category: category.into(), data, ..Default::default() };
        assert!(m("mesh", serde_json::json!({"message": "x", "net": "meshcom"})).is_chat(Some("meshcom")) && !m("aircraft", serde_json::json!({"message": "x"})).is_chat(None));
        assert!(!m("mesh", Value::Null).is_chat(None) && !m("mesh", serde_json::json!({"message": 4})).is_chat(None));
        let hidden = v.summary(now - 1000, &["test".into()]).unwrap();
        assert!(hidden["counts"].as_array().unwrap().is_empty() && hidden["alerts"].as_array().unwrap().is_empty());
    }
    #[test]
    fn trails_for_the_timeline() {
        let db = Db::memory().unwrap();
        let v = Events::new(db.clone());
        let e = |time, lat: f64| Event { category: "aircraft".into(), data: serde_json::json!({"track": 90.0}), ..ev(time, "3C1234", &format!("at {lat}"), Some((lat, 7.0))) };
        let now = now_ms();
        let save = |days| Settings { trail_days: days, keep: [("aircraft".to_string(), 0)].into(), ..Default::default() }.save(&db).unwrap();
        let stored = || db.conn().query_row("SELECT count(*) FROM trails", [], |r| r.get::<_, i64>(0)).unwrap();
        save(0);
        v.add(e(now - 9 * 60_000, 50.0)).unwrap();
        assert_eq!(stored(), 0, "only on request");
        save(7);
        for (ago, lat) in [(8, 51.0), (5, 52.0), (1, 53.0)] {
            v.add(e(now - ago * 60_000, lat)).unwrap();
            v.add(e(now - ago * 60_000 + 20_000, lat + 0.1)).unwrap();
        }
        assert_eq!(stored(), 3, "one a minute");
        // As after a restart, when nothing is remembered.
        let v = Events::new(db.clone());
        let p = v.positions(now - 6 * 60_000, now).unwrap();
        assert_eq!((p.len(), p[0]["lat"].as_f64(), p[0]["track"].as_array().unwrap().len(), p[0]["course"].as_f64()), (1, Some(53.0), 2, Some(90.0)));
        assert_eq!(v.positions(0, now - 7 * 60_000).unwrap()[0]["lat"].as_f64(), Some(51.0));
        v.add(Event { source: Some("3C9999".into()), ..e(now - 2 * 3_600_000, 48.0) }).unwrap();
        v.add(Event { category: "ship".into(), source: Some("211".into()), ..e(now - 2 * 3_600_000, 54.0) }).unwrap();
        let old: Vec<_> = v.positions(0, now).unwrap().iter().map(|p| p["source"].as_str().unwrap().to_string()).collect();
        assert_eq!(old, ["3C1234", "211"], "aircraft leave the map after an hour, ships do not");
        assert_eq!(v.position_hours(0, &[]).unwrap().iter().map(|h| h.2).sum::<i64>(), 5);
        assert!(v.position_hours(0, &["test".into()]).unwrap().is_empty());
        save(0);
        v.cleanup().unwrap();
        assert_eq!(stored(), 0);
    }
    #[test]
    fn reports_keep_lines() {
        assert_eq!(clean("GALE\r\nWARNING\u{7}\n"), "GALE\nWARNING");
        assert_eq!(clean(&"x".repeat(5000)).len(), 4000);
    }
    #[test]
    fn names_of_the_same_programme() {
        let r = |freq: f64, pi: &str, name: &str| Radio { freq, pi: pi.into(), name: name.into(), kind: String::new(), text: String::new(), last: 0 };
        let v = share_names(vec![r(90e6, "0xD301", "ALPHA"), r(95e6, "0xD301", ""), r(99e6, "0xD302", "")]);
        assert_eq!(v.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["ALPHA", "ALPHA", ""]);
    }
    #[test]
    fn duplicates_and_fast_positions_are_dropped() {
        let e = Events::new(Db::memory().unwrap());
        let t = now_ms();
        assert!(e.add(ev(t, "A", "hello", None)).unwrap());
        assert!(!e.add(ev(t + 1000, "A", "hello", None)).unwrap());
        assert!(e.add(ev(t + 1000, "B", "hello", None)).unwrap());
        assert!(e.add(ev(t, "C", "p1", Some((51.0, 7.0)))).unwrap());
        assert!(!e.add(ev(t + 1000, "C", "p2", Some((51.0, 7.1)))).unwrap());
        assert!(e.add(ev(t + 11_000, "C", "p3", Some((51.0, 7.2)))).unwrap());
        let p = e.positions(0, i64::MAX).unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!(p[0]["lon"], 7.2);
        assert_eq!(p[0]["track"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn query_filters_and_escapes() {
        let e = Events::new(Db::memory().unwrap());
        let t = now_ms();
        e.add(ev(t, "A", "100% sure", None)).unwrap();
        e.add(ev(t, "B", "100 times", None)).unwrap();
        e.add(Event { valid: false, ..ev(t, "X", "noise", None) }).unwrap();
        let n = |q: Query| e.query(&q).unwrap().len();
        assert_eq!(n(Query::default()), 2);
        assert_eq!(n(Query { unverified: true, ..Default::default() }), 3);
        assert_eq!(n(Query { q: Some("100%".into()), ..Default::default() }), 1);
        assert_eq!(n(Query { q: Some("b".into()), ..Default::default() }), 1);
        assert_eq!(n(Query { category: Some("ship,aprs".into()), ..Default::default() }), 2);
        assert_eq!(n(Query { category: Some("ship".into()), ..Default::default() }), 0);
    }

    #[test]
    fn storage_can_be_disabled_per_category() {
        let db = Db::memory().unwrap();
        Settings { keep: [("aprs".to_string(), 0)].into(), ..Default::default() }.save(&db).unwrap();
        let e = Events::new(db);
        let mut rx = e.subscribe();
        e.add(ev(now_ms(), "A", "secret", None)).unwrap();
        assert!(rx.try_recv().is_ok(), "live view still works");
        assert!(e.query(&Query::default()).unwrap().is_empty());
        assert_eq!(e.unsaved().len(), 1);
        e.add(Event { category: "ship".into(), ..ev(now_ms(), "S", "boat", Some((51.0, 7.0))) }).unwrap();
        assert!(e.query(&Query::default()).unwrap().is_empty(), "ships are not stored by default");
        assert_eq!(e.positions(0, i64::MAX).unwrap().len(), 1, "but they are on the map");
    }

    #[test]
    fn many_aircraft_leave_other_messages_alone() {
        let e = Events::new(Db::memory().unwrap());
        let t = now_ms();
        let of = |c: &str, i: usize| Event { category: c.into(), ..ev(t + i as i64, &format!("{c}{i}"), "text", None) };
        e.add(of("pager", 0)).unwrap();
        for i in 1..=RECENT + 50 {
            e.add(of("aircraft", i)).unwrap();
        }
        let v = e.unsaved();
        assert_eq!(v.iter().filter(|x| x.category == "aircraft").count(), RECENT);
        assert_eq!(v.last().unwrap().category, "pager", "still there, and the newest come first");
        assert_eq!(v[0].time, t + (RECENT + 50) as i64);
        assert!(e.query(&Query::default()).unwrap().is_empty(), "nothing of it is stored");
    }

    #[test]
    fn csv_is_safe_for_spreadsheets() {
        assert_eq!(csv_line(&["=1+1".into(), "-7.5".into(), "a\"b".into()]), "\"'=1+1\";\"-7.5\";\"a\"\"b\"\r\n");
    }
}
