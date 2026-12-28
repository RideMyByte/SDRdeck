//! Every transmission heard in the LoRa networks, copies and damaged ones included: how busy a network is, whom this
//! station hears, which ways the packets take and how reliable the stations are.
//!
//! It lies in a database of its own, so that long evaluations hold up nobody and the daily copies stay small. No
//! contents are stored and nothing about who writes to whom.
use crate::{db::Db, events::Event, now_ms};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// Category of the lines of the decoder that end here instead of in the log.
pub const CATEGORY: &str = "transmission";
const HOUR: i64 = 3_600_000;
/// Single transmissions are kept for this long, sums by the hour for two years.
pub const DAYS: i64 = 14;
const HOURS_KEPT: i64 = 730 * 24;
/// The same frame twice within this time comes from two receivers.
const TWICE_MS: i64 = 2_000;
const FLUSH_MS: i64 = 20_000;
/// An hour counts for the reliability of a station when at least this much of it was listened to.
const ENOUGH_S: f64 = 1_200.0;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS packets (
  time INTEGER NOT NULL, net TEXT NOT NULL, mhz INTEGER NOT NULL, kind TEXT NOT NULL, ok INTEGER NOT NULL, copy INTEGER NOT NULL, packet TEXT, source TEXT, relay TEXT,
  route TEXT, scope TEXT, hops INTEGER, way TEXT, links TEXT, size INTEGER NOT NULL, ms REAL NOT NULL, snr REAL);
CREATE INDEX IF NOT EXISTS packets_time ON packets(net, time);
CREATE TABLE IF NOT EXISTS hours (hour INTEGER NOT NULL, net TEXT NOT NULL, mhz INTEGER NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, copies INTEGER NOT NULL, ms REAL NOT NULL, PRIMARY KEY (net, hour, mhz, kind)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS listened (hour INTEGER NOT NULL, net TEXT NOT NULL, mhz INTEGER NOT NULL, secs REAL NOT NULL, PRIMARY KEY (net, hour, mhz)) WITHOUT ROWID;
";

struct Row {
    time: i64,
    net: String,
    mhz: i64,
    copy: bool,
    snr: Option<f64>,
    data: Value,
}
#[derive(Default)]
struct Waiting {
    rows: Vec<Row>,
    /// Hour, network and MHz.
    secs: HashMap<(i64, String, i64), f64>,
    /// Until when a frequency was listened to; two receivers on it count once.
    until: HashMap<(String, i64), i64>,
    frames: HashMap<String, i64>,
    /// Packets heard lately, to tell copies.
    known: HashMap<String, i64>,
    flushed: i64,
}
pub struct Log {
    path: PathBuf,
    conn: Mutex<Connection>,
    waiting: Mutex<Waiting>,
}
static LOG: OnceLock<Log> = OnceLock::new();
pub fn open(path: &Path) -> Result<()> {
    let _ = LOG.set(Log::new(path)?);
    Ok(())
}
/// Takes what is meant for this log; says whether it was.
pub fn take(e: &Event) -> bool {
    if e.category != CATEGORY {
        return false;
    }
    if let Some(l) = LOG.get() {
        let new = l.add(e, now_ms());
        if new && e.data["net"] == "meshcore" {
            crate::meshshare::packet(e);
        }
    }
    true
}
/// The decoder of a network got samples of this length from around `freq`.
pub fn listened(net: &str, freq: f64, ms: f64) {
    if net == "meshcore" {
        crate::meshshare::hearing();
    }
    if let Some(l) = LOG.get() {
        l.listen(net, freq, ms, now_ms());
    }
}
pub fn is_network(decoder: &str) -> bool {
    matches!(decoder, "meshcore" | "meshtastic" | "meshcom" | "reticulum")
}
fn mhz(f: f64) -> i64 {
    (f / 1e6).round() as i64
}

impl Log {
    pub fn new(path: &Path) -> Result<Self> {
        let c = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        c.execute_batch(SCHEMA)?;
        Ok(Self { path: path.into(), conn: Mutex::new(c), waiting: Default::default() })
    }
    /// Returns whether it was new, and not the same transmission from a second receiver.
    fn add(&self, e: &Event, now: i64) -> bool {
        let d = &e.data;
        let (Some(net), Some(frame)) = (d["net"].as_str(), d["frame"].as_str()) else { return false };
        let mut w = self.waiting.lock().unwrap();
        if w.frames.insert(format!("{net}{frame}"), now).is_some_and(|t| now - t < TWICE_MS) {
            return false;
        }
        let copy = d["packet"].as_str().is_some_and(|p| w.known.insert(format!("{net}{p}"), now).is_some_and(|t| now - t < HOUR / 4));
        w.rows.push(Row { time: now, net: net.into(), mhz: mhz(e.freq.unwrap_or(0.0)), copy, snr: e.snr, data: d.clone() });
        self.settle(w, now);
        true
    }
    fn listen(&self, net: &str, freq: f64, ms: f64, now: i64) {
        let mut w = self.waiting.lock().unwrap();
        let until = w.until.entry((net.into(), mhz(freq))).or_insert(0);
        // Samples arrive a little unevenly; what was counted already is not counted again.
        let from = (now - ms as i64).max(*until);
        *until = now.max(*until);
        let secs = (now - from).max(0) as f64 / 1000.0;
        *w.secs.entry((now / HOUR * HOUR, net.into(), mhz(freq))).or_default() += secs;
        self.settle(w, now);
    }
    /// Writes now and then, not with every packet.
    fn settle(&self, mut w: std::sync::MutexGuard<'_, Waiting>, now: i64) {
        if now - w.flushed < FLUSH_MS {
            return;
        }
        w.flushed = now;
        w.frames.retain(|_, t| now - *t < TWICE_MS);
        w.known.retain(|_, t| now - *t < HOUR / 4);
        let (rows, secs) = (std::mem::take(&mut w.rows), std::mem::take(&mut w.secs));
        drop(w);
        if let Err(e) = self.write(&rows, &secs) {
            tracing::warn!("statistics of the LoRa networks: {e:#}");
        }
    }
    pub fn flush(&self) -> Result<()> {
        let (rows, secs) = { let mut w = self.waiting.lock().unwrap(); (std::mem::take(&mut w.rows), std::mem::take(&mut w.secs)) };
        self.write(&rows, &secs)
    }
    fn write(&self, rows: &[Row], secs: &HashMap<(i64, String, i64), f64>) -> Result<()> {
        if rows.is_empty() && secs.is_empty() {
            return Ok(());
        }
        let mut c = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let t = c.transaction()?;
        for r in rows {
            let d = &r.data;
            let text = |k: &str| d[k].as_str();
            let list = |k: &str, sep: &str| d[k].as_array().map(|v| v.iter().map(|x| x.as_str().map_or_else(|| x.as_array().map(|p| p.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(">")).unwrap_or_default(), String::from)).collect::<Vec<_>>().join(sep));
            let (kind, ms) = (text("kind").unwrap_or("unidentified"), d["ms"].as_f64().unwrap_or(0.0));
            t.prepare_cached("INSERT INTO packets(time,net,mhz,kind,ok,copy,packet,source,relay,route,scope,hops,way,links,size,ms,snr) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?.execute(params![
                r.time, r.net, r.mhz, kind, d["ok"] == true, r.copy, text("packet"), text("source"), text("relay"), text("route"), text("scope"), d["hops"].as_i64(), list("path", ","), list("links", ","), d["size"].as_i64().unwrap_or(0), ms, r.snr
            ])?;
            t.prepare_cached("INSERT INTO hours VALUES (?,?,?,?,1,?,?) ON CONFLICT DO UPDATE SET count=count+1, copies=copies+excluded.copies, ms=ms+excluded.ms")?.execute(params![r.time / HOUR * HOUR, r.net, r.mhz, kind, r.copy as i64, ms])?;
        }
        for ((hour, net, mhz), s) in secs {
            t.prepare_cached("INSERT INTO listened VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET secs=secs+excluded.secs")?.execute(params![hour, net, mhz, s])?;
        }
        t.commit()?;
        Ok(())
    }
    pub fn cleanup(&self, now: i64) -> Result<()> {
        let c = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        c.execute("DELETE FROM packets WHERE time<?", [now - DAYS * 24 * HOUR])?;
        for t in ["hours", "listened"] {
            c.execute(&format!("DELETE FROM {t} WHERE hour<?"), [now - HOURS_KEPT * HOUR])?;
        }
        Ok(())
    }
}
pub fn cleanup() {
    if let Some(Err(e)) = LOG.get().map(|l| l.cleanup(now_ms())) {
        tracing::warn!("statistics of the LoRa networks: {e:#}");
    }
}

/// A member of a network as it is known from what it told about itself.
struct Node {
    id: String,
    name: Option<String>,
    role: Option<String>,
    place: Option<(f64, f64)>,
    first: i64,
    last: i64,
    count: i64,
}
fn members(db: &Db, net: &str) -> Result<Vec<Node>> {
    let c = db.conn();
    let mut s = c.prepare_cached("SELECT id,name,role,lat,lon,first,last,count FROM nodes WHERE net=?")?;
    let v = s.query_map([net], |r| Ok(Node { id: r.get(0)?, name: r.get(1)?, role: r.get(2)?, place: r.get::<_, Option<f64>>(3)?.zip(r.get(4)?), first: r.get(5)?, last: r.get(6)?, count: r.get(7)? }))?;
    Ok(v.collect::<Result<_, _>>()?)
}

/// Who is meant by the short mark in a path.
#[derive(Clone, Copy, PartialEq)]
enum Who<'a> {
    /// `sure` is false when the mark is so short that a station nobody has heard of may share it.
    One { node: &'a Node, sure: bool },
    Several(usize),
    Unknown,
}
impl PartialEq for Node {
    fn eq(&self, o: &Self) -> bool {
        self.id == o.id
    }
}
struct Book<'a> {
    net: &'a str,
    nodes: &'a [Node],
    found: HashMap<String, Who<'a>>,
}
impl<'a> Book<'a> {
    fn find(&mut self, mark: &str) -> Who<'a> {
        if let Some(w) = self.found.get(mark) {
            return *w;
        }
        let whole = self.nodes.iter().find(|n| n.id == mark);
        let w = if let Some(node) = whole { Who::One { node, sure: true } } else {
            // Only stations that pass packets on can stand in a path.
            let fits: Vec<&Node> = self.nodes.iter().filter(|n| match self.net {
                "meshcore" => n.id.starts_with(mark) && matches!(n.role.as_deref(), Some("Repeater" | "Room server")),
                "meshtastic" => mark.len() == 2 && n.id.ends_with(mark) && n.role.as_deref() != Some("Client mute"),
                _ => false,
            }).collect();
            match fits[..] {
                [] => Who::Unknown,
                [node] => Who::One { node, sure: mark.len() > 2 },
                _ => Who::Several(fits.len()),
            }
        };
        self.found.insert(mark.into(), w);
        w
    }
    fn describe(&mut self, mark: &str) -> Value {
        match self.find(mark) {
            Who::One { node, sure } => json!({"mark": mark, "id": node.id, "name": node.name, "role": node.role, "lat": node.place.map(|p| p.0), "lon": node.place.map(|p| p.1), "sure": sure}),
            Who::Several(n) => json!({"mark": mark, "several": n}),
            Who::Unknown => json!({"mark": mark}),
        }
    }
    /// One name for a station, whether the mark in the path was short or long.
    fn key(&mut self, mark: &str) -> String {
        match self.find(mark) {
            Who::One { node, .. } => node.id.clone(),
            _ => mark.into(),
        }
    }
}

#[derive(Default)]
struct Heard {
    mark: String,
    count: i64,
    ms: f64,
    snr: Vec<f64>,
    first: i64,
    last: i64,
    hours: BTreeSet<i64>,
}
#[derive(Default)]
struct Own {
    packets: HashSet<String>,
    kinds: BTreeMap<String, i64>,
    ms: f64,
    hops: Vec<i64>,
}
#[derive(Default)]
struct Link {
    marks: (String, String),
    packets: HashSet<String>,
    seen: i64,
}
fn median(v: &mut [f64]) -> Option<f64> {
    v.sort_by(f64::total_cmp);
    v.get(v.len() / 2).copied()
}
/// Direction from the station in degrees.
fn bearing(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la, lb, d) = (a.0.to_radians(), b.0.to_radians(), (b.1 - a.1).to_radians());
    (d.sin() * lb.cos()).atan2(la.cos() * lb.sin() - la.sin() * lb.cos() * d.cos()).to_degrees().rem_euclid(360.0)
}

/// Everything the page shows about one network since `since`. Reads with a connection of its own.
fn report(l: &Log, db: &Db, net: &str, since: i64, home: Option<(f64, f64)>, now: i64) -> Result<Value> {
    l.flush()?;
    let nodes = members(db, net)?;
    let mut book = Book { net, nodes: &nodes, found: HashMap::new() };
    let c = Connection::open_with_flags(&l.path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let from = since / HOUR * HOUR;

    let mut hours: BTreeMap<i64, Value> = BTreeMap::new();
    let mut bands: BTreeMap<i64, (f64, f64, i64)> = BTreeMap::new();
    let mut enough: BTreeSet<i64> = BTreeSet::new();
    let mut s = c.prepare("SELECT hour,mhz,secs FROM listened WHERE net=? AND hour>=?")?;
    for r in s.query_map(params![net, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, f64>(2)?)))? {
        let (hour, mhz, secs) = r?;
        bands.entry(mhz).or_default().0 += secs;
        if secs >= ENOUGH_S {
            enough.insert(hour);
        }
        let h = hours.entry(hour).or_insert_with(|| json!({"hour": hour, "secs": 0.0, "ms": 0.0, "count": 0, "copies": 0, "damaged": 0}));
        h["secs"] = json!(h["secs"].as_f64().unwrap_or(0.0) + secs);
    }
    let mut kinds: BTreeMap<String, (i64, i64, f64)> = BTreeMap::new();
    let mut s = c.prepare("SELECT hour,mhz,kind,count,copies,ms FROM hours WHERE net=? AND hour>=?")?;
    for r in s.query_map(params![net, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?, r.get::<_, f64>(5)?)))? {
        let (hour, mhz, kind, count, copies, ms) = r?;
        let b = bands.entry(mhz).or_default();
        b.1 += ms;
        b.2 += count;
        let h = hours.entry(hour).or_insert_with(|| json!({"hour": hour, "secs": 0.0, "ms": 0.0, "count": 0, "copies": 0, "damaged": 0}));
        h["ms"] = json!(h["ms"].as_f64().unwrap_or(0.0) + ms);
        for (k, v) in [("count", count), ("copies", copies), ("damaged", if kind == "damaged" { count } else { 0 })] {
            h[k] = json!(h[k].as_i64().unwrap_or(0) + v);
        }
        let k = kinds.entry(kind).or_default();
        *k = (k.0 + count, k.1 + copies, k.2 + ms);
    }

    let (mut heard, mut own, mut links, mut relays, mut ways) = (HashMap::<String, Heard>::new(), HashMap::<String, Own>::new(), HashMap::<(String, String), Link>::new(), HashMap::<String, HashSet<String>>::new(), HashMap::<Vec<String>, (Vec<String>, i64)>::new());
    let (mut hops, mut marks, mut routes, mut scoped) = (BTreeMap::<i64, i64>::new(), BTreeMap::<usize, i64>::new(), BTreeMap::<String, i64>::new(), 0);
    let (mut travelled, mut steps, mut unclear) = (HashSet::<String>::new(), 0i64, 0i64);
    let mut s = c.prepare("SELECT time,kind,packet,source,relay,route,scope,hops,way,links,ms,snr FROM packets WHERE net=? AND time>=? AND ok=1 ORDER BY time")?;
    let mut rows = s.query(params![net, since])?;
    while let Some(r) = rows.next()? {
        let (time, kind, packet): (i64, String, Option<String>) = (r.get(0)?, r.get(1)?, r.get(2)?);
        let (source, relay, route): (Option<String>, Option<String>, Option<String>) = (r.get(3)?, r.get(4)?, r.get(5)?);
        let (scope, hop, way, told): (Option<String>, Option<i64>, Option<String>, Option<String>) = (r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?);
        let (ms, snr): (f64, Option<f64>) = (r.get(10)?, r.get(11)?);
        let packet = packet.unwrap_or_else(|| time.to_string());
        scoped += scope.is_some() as i64;
        if let Some(r) = route {
            *routes.entry(r).or_default() += 1;
        }
        if let Some(h) = hop {
            *hops.entry(h).or_default() += 1;
        }
        if let Some(m) = relay {
            let h = heard.entry(book.key(&m)).or_insert_with(|| Heard { mark: m.clone(), first: time, ..Default::default() });
            // The longest mark says most reliably who it is.
            if m.len() > h.mark.len() {
                h.mark = m;
            }
            h.count += 1;
            h.ms += ms;
            h.snr.extend(snr);
            h.last = time;
            h.hours.insert(time / HOUR * HOUR);
        }
        if let Some(s) = source {
            let o = own.entry(s).or_default();
            o.ms += ms;
            if o.packets.insert(packet.clone()) {
                *o.kinds.entry(kind).or_default() += 1;
                o.hops.extend(hop);
            }
        }
        let way: Vec<String> = way.filter(|w| !w.is_empty()).map(|w| w.split(',').map(String::from).collect()).unwrap_or_default();
        let mut pairs: Vec<(String, String)> = way.windows(2).map(|w| (w[0].clone(), w[1].clone())).collect();
        pairs.extend(told.iter().flat_map(|t| t.split(',')).filter_map(|p| p.split_once('>')).map(|(a, b)| (a.to_string(), b.to_string())));
        if let Some(m) = way.first() {
            *marks.entry(m.len() / 2).or_default() += 1;
            travelled.insert(packet.clone());
        }
        for m in &way {
            steps += 1;
            unclear += matches!(book.find(m), Who::Several(_)) as i64;
            relays.entry(book.key(m)).or_default().insert(packet.clone());
        }
        if way.len() > 1 {
            let names: Vec<String> = way.iter().map(|m| book.key(m)).collect();
            ways.entry(names).or_insert_with(|| (way.clone(), 0)).1 += 1;
        }
        for (a, b) in pairs {
            let (ka, kb) = (book.key(&a), book.key(&b));
            if ka == kb {
                continue;
            }
            let turned = ka > kb;
            let x = links.entry(if turned { (kb, ka) } else { (ka, kb) }).or_insert_with(|| Link { marks: if turned { (b, a) } else { (a, b) }, ..Default::default() });
            x.packets.insert(packet.clone());
            x.seen += 1;
        }
    }

    let far = |p: Option<(f64, f64)>| home.zip(p).map(|(h, p)| (crate::decoder::parse::distance(h, p), bearing(h, p)));
    let mut stations: Vec<Value> = heard.into_iter().map(|(key, mut h)| {
        let mut v = book.describe(&h.mark);
        let place = match book.find(&key) { Who::One { node, .. } => node.place, _ => None };
        let (km, course) = far(place).unzip();
        // Of the hours in which it could have been heard since it first was.
        let could = enough.range(h.first / HOUR * HOUR..).count();
        let was = h.hours.intersection(&enough).count();
        let best = h.snr.iter().copied().fold(None, |m: Option<f64>, x| Some(m.map_or(x, |m| m.max(x))));
        for (k, x) in [("key", json!(key)), ("count", json!(h.count)), ("ms", json!(h.ms.round())), ("snr", json!(median(&mut h.snr))), ("best", json!(best)), ("first", json!(h.first)), ("last", json!(h.last)), ("km", json!(km)), ("course", json!(course)), ("could", json!(could)), ("was", json!(was))] {
            v[k] = x;
        }
        v
    }).collect();
    let by = |v: &mut Vec<Value>, k: &str, n: usize| { v.sort_by(|a, b| b[k].as_f64().unwrap_or(0.0).total_cmp(&a[k].as_f64().unwrap_or(0.0))); v.truncate(n); };
    by(&mut stations, "count", 200);
    let mut senders: Vec<Value> = own.into_iter().map(|(id, o)| {
        let mut v = book.describe(&id);
        let place = match book.find(&id) { Who::One { node, .. } => node.place, _ => None };
        v["packets"] = json!(o.packets.len());
        v["ms"] = json!(o.ms.round());
        v["kinds"] = json!(o.kinds);
        v["least"] = json!(o.hops.iter().min());
        v["km"] = json!(far(place).map(|f| f.0));
        v
    }).collect();
    by(&mut senders, "ms", 60);
    let mut important: Vec<Value> = relays.into_iter().map(|(key, p)| {
        let mut v = book.describe(&key);
        v["key"] = json!(key);
        v["packets"] = json!(p.len());
        v["share"] = json!(p.len() as f64 / travelled.len().max(1) as f64);
        v
    }).collect();
    by(&mut important, "packets", 60);
    let mut edges: Vec<Value> = links.into_values().map(|x| json!({"a": book.describe(&x.marks.0), "b": book.describe(&x.marks.1), "packets": x.packets.len(), "seen": x.seen})).collect();
    // Equal ones stay in the same order from call to call.
    edges.sort_by_cached_key(|e| (std::cmp::Reverse(e["seen"].as_i64()), e["a"]["mark"].to_string(), e["b"]["mark"].to_string()));
    by(&mut edges, "packets", 400);
    let mut often: Vec<Value> = ways.into_values().map(|(w, n)| json!({"way": w.iter().map(|m| book.describe(m)).collect::<Vec<_>>(), "count": n})).collect();
    by(&mut often, "count", 30);

    // Repeaters that share the first byte, which many paths still use.
    let mut same: BTreeMap<&str, Vec<&Node>> = BTreeMap::new();
    if net == "meshcore" {
        for n in nodes.iter().filter(|n| matches!(n.role.as_deref(), Some("Repeater" | "Room server")) && now - n.last < 30 * 24 * HOUR) {
            if let Some(k) = n.id.get(..2) {
                same.entry(k).or_default().push(n);
            }
        }
    }
    let same: Vec<Value> = same.into_iter().filter(|(_, v)| v.len() > 1).map(|(k, v)| json!({"mark": k, "names": v.iter().map(|n| n.name.as_deref().unwrap_or(&n.id)).collect::<Vec<_>>(), "long": v.iter().map(|n| n.id.get(..4)).collect::<HashSet<_>>().len() < v.len()})).collect();
    let short = |n: &Node| json!({"id": n.id, "name": n.name, "role": n.role, "first": n.first, "last": n.last, "lat": n.place.map(|p| p.0), "lon": n.place.map(|p| p.1), "km": far(n.place).map(|f| f.0)});
    let mut fresh: Vec<&Node> = nodes.iter().filter(|n| n.first >= since).collect();
    fresh.sort_by_key(|n| -n.first);
    let listened: f64 = bands.values().map(|b| b.0).sum();
    // Silence means something only while somebody listens.
    let recent = enough.range(now - 48 * HOUR..).count() >= 6;
    let mut silent: Vec<&Node> = nodes.iter().filter(|n| recent && n.count >= 5 && now - n.last > 48 * HOUR && now - n.last < 30 * 24 * HOUR).collect();
    silent.sort_by_key(|n| -n.last);
    Ok(json!({
        "net": net, "since": since, "listened": listened, "enough": enough.len(),
        "bands": bands.iter().map(|(m, b)| json!({"mhz": m, "secs": b.0, "ms": b.1, "count": b.2})).collect::<Vec<_>>(),
        "hours": hours.into_values().collect::<Vec<_>>(),
        "kinds": kinds.into_iter().map(|(k, v)| json!({"kind": k, "count": v.0, "copies": v.1, "ms": v.2})).collect::<Vec<_>>(),
        "hops": hops, "marks": marks, "routes": routes, "scoped": scoped, "stations": stations, "senders": senders, "important": important, "travelled": travelled.len(),
        "links": edges, "ways": often, "unclear": if steps > 0 { unclear as f64 / steps as f64 } else { 0.0 }, "same": same,
        "fresh": fresh.iter().take(40).map(|n| short(n)).collect::<Vec<_>>(), "silent": silent.iter().take(40).map(|n| short(n)).collect::<Vec<_>>(), "members": nodes.len(),
    }))
}

type Kept = Mutex<HashMap<(String, i64), (i64, Arc<Value>)>>;
/// The report of the last `minutes`, computed at most once a minute.
pub fn read(db: &Db, net: &str, minutes: i64, home: Option<(f64, f64)>) -> Result<Arc<Value>> {
    static KEPT: OnceLock<Kept> = OnceLock::new();
    let kept = KEPT.get_or_init(Default::default);
    let (now, key) = (now_ms(), (net.to_string(), minutes));
    let mut k = kept.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, v)) = k.get(&key).filter(|(t, _)| now - t < 60_000) {
        return Ok(v.clone());
    }
    // Held meanwhile, so that several visitors do not compute the same.
    let v = Arc::new(report(LOG.get().context("the statistics are not available")?, db, net, now - minutes * 60_000, home, now)?);
    k.retain(|_, (t, _)| now - *t < 60_000);
    k.insert(key, (now, v.clone()));
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log() -> (Log, PathBuf) {
        let p = std::env::temp_dir().join(format!("sdrdeck-meshlog-{}-{}.db", std::process::id(), rand::random::<u32>()));
        (Log::new(&p).unwrap(), p)
    }
    fn sent(data: Value) -> Event {
        let mut d = json!({"net": "meshcore", "ok": true, "kind": "channel", "size": 40, "ms": 500.0});
        for (k, v) in data.as_object().unwrap() {
            d[k] = v.clone();
        }
        Event { category: CATEGORY.into(), freq: Some(869_618_000.0), snr: Some(5.0), data: d, ..Default::default() }
    }
    fn node(db: &Db, id: &str, name: &str, role: &str, lat: f64) {
        db.conn().execute("INSERT INTO nodes(net,id,name,role,lat,lon,first,last,count) VALUES ('meshcore',?,?,?,?,7.0,1,?,1)", params![id, name, role, lat, 1_000 * HOUR]).unwrap();
    }

    #[test]
    fn copies_receivers_and_listening() {
        let (l, p) = log();
        let t = 1_000 * HOUR;
        assert!(l.add(&sent(json!({"frame": "a", "packet": "1", "hops": 0})), t));
        assert!(!l.add(&sent(json!({"frame": "a", "packet": "1", "hops": 0})), t + 500), "the second receiver");
        assert!(l.add(&sent(json!({"frame": "b", "packet": "1", "hops": 1, "path": ["aabb"], "relay": "aabb", "route": "flood"})), t + 900), "a repeater");
        assert!(l.add(&sent(json!({"frame": "c", "kind": "damaged", "ok": false})), t + 5_000));
        // Two receivers side by side for ten seconds.
        for i in 1..=100 {
            l.listen("meshcore", 869_618_000.0, 100.0, t + i * 100);
            l.listen("meshcore", 869_618_000.0, 100.0, t + i * 100);
        }
        let v = report(&l, &Db::memory().unwrap(), "meshcore", t, None, t + HOUR).unwrap();
        assert!((v["listened"].as_f64().unwrap() - 10.0).abs() < 0.2, "{}", v["listened"]);
        let h = &v["hours"][0];
        assert_eq!((h["count"].as_i64(), h["copies"].as_i64(), h["damaged"].as_i64(), h["ms"].as_f64()), (Some(3), Some(1), Some(1), Some(1500.0)));
        l.cleanup(t + (DAYS + 1) * 24 * HOUR).unwrap();
        assert_eq!(l.conn.lock().unwrap().query_row("SELECT (SELECT count(*) FROM packets), (SELECT sum(count) FROM hours)", [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).unwrap(), (0, 3), "sums stay longer");
        let _ = std::fs::remove_file(p);
    }
    #[test]
    fn ways_and_important_stations() {
        let (l, p) = log();
        let db = Db::memory().unwrap();
        for (id, name, role, lat) in [("aa11", "North", "Repeater", 52.0), ("bb22", "Mid", "Repeater", 51.5), ("bb33", "Other", "Repeater", 51.4), ("cc44", "Phone", "Client", 51.3), ("dd55", "South", "Room server", 51.2)] {
            node(&db, id, name, role, lat);
        }
        let t = 1_000 * HOUR;
        for i in 0..4 {
            assert!(l.add(&sent(json!({"frame": format!("x{i}"), "packet": format!("{i}"), "route": "flood", "hops": 3, "path": ["aa11", "bb22", "dd55"], "relay": "dd55"})), t + i * 1000));
        }
        // The same packet once more on the same way counts once for a link.
        l.add(&sent(json!({"frame": "again", "packet": "0", "route": "flood", "hops": 2, "path": ["aa11", "bb22"], "relay": "bb22"})), t + 9_000);
        l.add(&sent(json!({"frame": "short", "packet": "9", "route": "flood", "hops": 2, "path": ["aa", "bb"], "relay": "bb"})), t + 10_000);
        l.add(&sent(json!({"frame": "direct", "packet": "10", "route": "direct", "kind": "ack"})), t + 11_000);
        l.add(&sent(json!({"frame": "client", "packet": "11", "route": "flood", "hops": 1, "path": ["cc"], "relay": "cc"})), t + 12_000);
        let v = report(&l, &db, "meshcore", t, Some((51.0, 7.0)), t + HOUR).unwrap();
        let link = &v["links"][0];
        assert_eq!((link["a"]["name"].as_str(), link["b"]["name"].as_str(), link["packets"].as_i64(), link["seen"].as_i64()), (Some("North"), Some("Mid"), Some(4), Some(5)));
        assert_eq!((v["important"][0]["name"].as_str(), v["important"][0]["packets"].as_i64()), (Some("North"), Some(5)), "found by the short mark as well");
        let several = v["important"].as_array().unwrap().iter().find(|x| x["mark"] == "bb").unwrap();
        assert_eq!(several["several"].as_i64(), Some(2), "nobody guesses which of the two");
        assert!(v["important"].as_array().unwrap().iter().any(|x| x["mark"] == "cc" && x["id"].is_null()), "a phone passes nothing on");
        let south = v["stations"].as_array().unwrap().iter().find(|x| x["name"] == "South").unwrap();
        assert!((south["km"].as_f64().unwrap() - 22.2).abs() < 0.5 && south["course"].as_f64().unwrap() < 0.1, "{south}");
        assert_eq!((v["routes"]["direct"].as_i64(), v["travelled"].as_i64()), (Some(1), Some(6)));
        assert_eq!((v["same"][0]["mark"].as_str(), v["same"][0]["long"].as_bool()), (Some("bb"), Some(false)));
        assert_eq!(v["ways"][0]["count"].as_i64(), Some(4));
        let _ = std::fs::remove_file(p);
    }
}
