//! Every transmission heard in the LoRa networks, copies and damaged ones included: how busy a network is, whom this
//! station hears, which ways the packets take and how reliable the stations are.
//!
//! It lies in a database of its own, so that long evaluations hold up nobody and the daily copies stay small. No
//! contents are stored and nothing about who writes to whom.
use crate::{db::Db, events::Event, now_ms};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::broadcast;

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
  route TEXT, scope TEXT, hops INTEGER, way TEXT, links TEXT, size INTEGER NOT NULL, ms REAL NOT NULL, snr REAL, sf INTEGER);
CREATE INDEX IF NOT EXISTS packets_time ON packets(net, time);
CREATE TABLE IF NOT EXISTS hours (hour INTEGER NOT NULL, net TEXT NOT NULL, mhz INTEGER NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, copies INTEGER NOT NULL, ms REAL NOT NULL, PRIMARY KEY (net, hour, mhz, kind)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS listened (hour INTEGER NOT NULL, net TEXT NOT NULL, mhz INTEGER NOT NULL, secs REAL NOT NULL, busy REAL NOT NULL DEFAULT 0, PRIMARY KEY (net, hour, mhz)) WITHOUT ROWID;
";

type Seconds = HashMap<(i64, String, i64), (f64, f64)>;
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
    /// Hour, network and MHz: seconds listened to, and those in which somebody transmitted.
    secs: Seconds,
    /// Until when the channel was in use; what overlaps counts once.
    busy: HashMap<(String, i64), i64>,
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
pub fn take(e: &Event, db: &Db) -> bool {
    if e.category != CATEGORY {
        return false;
    }
    if let Some(l) = LOG.get() {
        let new = l.add(e, now_ms());
        if new && e.data["net"] == "meshcore" {
            crate::meshshare::packet(e);
        }
        if new && live().receiver_count() > 0 {
            match pass(db, &e.data) {
                Ok(Some(v)) => drop(live().send(v)),
                Ok(None) => {}
                Err(e) => tracing::warn!("the way of a packet: {e:#}"),
            }
        }
    }
    true
}
fn live() -> &'static broadcast::Sender<Value> {
    static C: OnceLock<broadcast::Sender<Value>> = OnceLock::new();
    C.get_or_init(|| broadcast::channel(64).0)
}
/// Packets as they arrive, for the map.
pub fn passes() -> broadcast::Receiver<Value> {
    live().subscribe()
}
/// The stations a packet came through, the one that wrote it first: name and place, null for one that is not known for
/// certain or has no place. Nothing if that is so for all.
fn pass(db: &Db, d: &Value) -> Result<Option<Value>> {
    let Some(net) = d["net"].as_str().filter(|_| d["ok"] == true) else { return Ok(None) };
    let nodes = members(db, net)?;
    let mut book = Book { net, nodes: &nodes, found: HashMap::new(), numbers: HashMap::new(), marks: vec![] };
    let path: Vec<&str> = d["path"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let source = d["source"].as_str();
    // Not every network says through whom a packet came.
    let hidden = path.is_empty() && source.is_some() && d["relay"].as_str() != source;
    let mut way: Vec<Option<&Node>> = source.into_iter().chain(path).map(|m| match book.find(m) {
        Who::One { node, sure: true } if node.place.is_some() => Some(node),
        _ => None,
    }).collect();
    way.dedup_by(|a, b| a.is_some() && a == b);
    way.extend(hidden.then_some(None));
    let way: Vec<Value> = way.into_iter().skip_while(Option::is_none).map(|n| n.and_then(|n| n.place.map(|p| json!([n.id, p.0, p.1]))).unwrap_or(Value::Null)).collect();
    Ok((!way.is_empty()).then(|| json!({"type": "pass", "net": net, "way": way})))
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
        // Files of the first day do not have this column.
        if c.prepare("SELECT busy FROM listened").is_err() {
            c.execute_batch("ALTER TABLE listened ADD COLUMN busy REAL NOT NULL DEFAULT 0; UPDATE listened SET busy=min(secs, coalesce((SELECT sum(ms)/1000 FROM hours h WHERE h.net=listened.net AND h.hour=listened.hour AND h.mhz=listened.mhz), 0))")?;
        }
        if c.prepare("SELECT sf FROM packets").is_err() {
            c.execute_batch("ALTER TABLE packets ADD COLUMN sf INTEGER")?;
        }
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
        // The line comes when the transmission is over.
        let at = mhz(e.freq.unwrap_or(0.0));
        let until = w.busy.entry((net.into(), at)).or_insert(0);
        let from = (now - d["ms"].as_f64().unwrap_or(0.0) as i64).max(*until);
        *until = now.max(*until);
        w.secs.entry((now / HOUR * HOUR, net.into(), at)).or_default().1 += (now - from).max(0) as f64 / 1000.0;
        w.rows.push(Row { time: now, net: net.into(), mhz: at, copy, snr: e.snr, data: d.clone() });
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
        w.secs.entry((now / HOUR * HOUR, net.into(), mhz(freq))).or_default().0 += secs;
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
    fn write(&self, rows: &[Row], secs: &Seconds) -> Result<()> {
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
            t.prepare_cached("INSERT INTO packets(time,net,mhz,kind,ok,copy,packet,source,relay,route,scope,hops,way,links,size,ms,snr,sf) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?.execute(params![
                r.time, r.net, r.mhz, kind, d["ok"] == true, r.copy, text("packet"), text("source"), text("relay"), text("route"), text("scope"), d["hops"].as_i64(), list("path", ","), list("links", ","), d["size"].as_i64().unwrap_or(0), ms, r.snr, d["sf"].as_i64()
            ])?;
            t.prepare_cached("INSERT INTO hours VALUES (?,?,?,?,1,?,?) ON CONFLICT DO UPDATE SET count=count+1, copies=copies+excluded.copies, ms=ms+excluded.ms")?.execute(params![r.time / HOUR * HOUR, r.net, r.mhz, kind, r.copy as i64, ms])?;
        }
        for ((hour, net, mhz), (s, busy)) in secs {
            t.prepare_cached("INSERT INTO listened(hour,net,mhz,secs,busy) VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET secs=secs+excluded.secs, busy=busy+excluded.busy")?.execute(params![hour, net, mhz, s, busy])?;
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
    numbers: HashMap<String, Mark>,
    marks: Vec<String>,
}
#[derive(Clone, Copy)]
struct Mark {
    mark: usize,
    station: usize,
    several: bool,
    unknown: bool,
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
    /// Numbers for a mark and for the station behind it. A mark of one byte stays on its own: most repeaters around are
    /// not known here, so the only known one that fits is often the wrong one.
    fn number(&mut self, mark: &str) -> Mark {
        if let Some(m) = self.numbers.get(mark) {
            return *m;
        }
        let whole = match self.find(mark) {
            Who::One { node, sure: true } if node.id != mark => Some(node.id.clone()),
            _ => None,
        };
        let me = self.marks.len();
        self.marks.push(mark.into());
        let (several, unknown) = (matches!(self.find(mark), Who::Several(_)), self.find(mark) == Who::Unknown);
        // The number of the station is the one of its full name.
        let station = whole.map_or(me, |id| self.number(&id).station);
        let m = Mark { mark: me, station, several, unknown };
        self.numbers.insert(mark.into(), m);
        m
    }
    /// The longer one says more reliably who it is.
    fn better(&self, a: usize, b: usize) -> usize {
        if self.marks[b].len() > self.marks[a].len() { b } else { a }
    }
}

/// Packets are read one after the other with all their copies, so comparing with the last one is enough.
#[derive(Default)]
struct Distinct {
    last: usize,
    count: i64,
}
impl Distinct {
    /// Whether this packet, numbered from 1, is new here.
    fn add(&mut self, packet: usize) -> bool {
        let new = self.last != packet;
        self.last = packet;
        self.count += new as i64;
        new
    }
}

#[derive(Default)]
struct Heard {
    mark: usize,
    count: i64,
    ms: f64,
    snr: Vec<f32>,
    first: i64,
    last: i64,
    /// Milliseconds on the air by the hour.
    hours: BTreeMap<i64, f64>,
}
#[derive(Default)]
struct Own {
    packets: Distinct,
    kinds: BTreeMap<String, i64>,
    ms: f64,
    least: Option<i64>,
}
#[derive(Default)]
struct Link {
    marks: (usize, usize),
    packets: Distinct,
    seen: i64,
}
fn median(v: &mut [f32]) -> Option<f32> {
    v.sort_by(f32::total_cmp);
    v.get(v.len() / 2).copied()
}
/// Direction from the station in degrees.
fn bearing(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la, lb, d) = (a.0.to_radians(), b.0.to_radians(), (b.1 - a.1).to_radians());
    (d.sin() * lb.cos()).atan2(la.cos() * lb.sin() - la.sin() * lb.cos() * d.cos()).to_degrees().rem_euclid(360.0)
}

/// How packets get here from every station that is known for certain and has a place: its most frequent ways to this
/// station, as they were received, and the stations it takes packets from. In `way` a number stands for a station of this
/// list, null for one without a known place. Sorted so that the next station of the most frequent way always comes
/// before: whatever takes a way also takes the rest of it, so the rest is at least as frequent, and it is shorter.
fn flow(book: &mut Book, ways: &HashMap<Box<[u32]>, (Box<str>, i64)>, whole: &HashMap<Box<[u32]>, i64>, share: impl Fn(usize) -> f64) -> Vec<Value> {
    const STATIONS: usize = 400;
    let mut placed = HashMap::<u32, bool>::new();
    for n in ways.keys().chain(whole.keys()).flat_map(|w| w.iter()) {
        placed.entry(*n).or_insert_with(|| {
            let mark = book.marks[*n as usize].clone();
            matches!(book.find(&mark), Who::One { node, sure: true } if node.place.is_some())
        });
    }
    let (mut rest, mut from) = (HashMap::<&[u32], i64>::new(), HashMap::<u32, HashMap<u32, i64>>::new());
    for (w, n) in ways.iter().map(|(w, x)| (w, x.1)) {
        for i in (0..w.len()).filter(|i| placed[&w[*i]]) {
            *rest.entry(&w[i..]).or_default() += n;
        }
        for p in w.windows(2).filter(|p| p[0] != p[1] && placed[&p[0]] && placed[&p[1]]) {
            *from.entry(p[1]).or_default().entry(p[0]).or_default() += n;
        }
    }
    for (w, n) in whole.iter().filter(|(w, _)| placed[&w[0]]) {
        *rest.entry(w).or_default() += n;
        if let Some(b) = w.get(1).filter(|b| placed[b]) {
            *from.entry(*b).or_default().entry(w[0]).or_default() += n;
        }
    }
    let mut stations = HashMap::<u32, (i64, Vec<(&[u32], i64)>)>::new();
    for (w, n) in rest {
        let s = stations.entry(w[0]).or_default();
        s.0 += n;
        s.1.push((w, n));
    }
    let rank = |x: &(&[u32], i64)| (std::cmp::Reverse(x.1), x.0.len());
    let mut v: Vec<_> = stations.into_iter().collect();
    for (_, (_, w)) in &mut v {
        w.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.0.cmp(b.0)));
        w.truncate(3);
    }
    v.sort_by(|a, b| rank(&a.1.1[0]).cmp(&rank(&b.1.1[0])).then(a.0.cmp(&b.0)));
    v.truncate(STATIONS);
    let at: HashMap<u32, usize> = v.iter().enumerate().map(|(i, x)| (x.0, i)).collect();
    v.iter().map(|(n, (count, w))| {
        let mark = book.marks[*n as usize].clone();
        let mut x = book.describe(&mark);
        let mut near: Vec<(usize, i64)> = from.get(n).into_iter().flatten().filter_map(|(a, c)| Some((*at.get(a)?, *c))).collect();
        near.sort_by_key(|(a, c)| (std::cmp::Reverse(*c), *a));
        near.truncate(12);
        x["count"] = json!(count);
        x["share"] = json!(share(*n as usize));
        x["ways"] = w.iter().map(|(w, c)| json!({"way": w[1..].iter().map(|m| at.get(m)).collect::<Vec<_>>(), "count": c})).collect();
        x["from"] = json!(near);
        x
    }).collect()
}

/// Why packets arrived damaged, as far as it can be told from here.
#[derive(Debug, Default, PartialEq, Serialize)]
struct Broken {
    /// Another transmission of the network was on the air at the same time.
    overlap: i64,
    /// Alone, but close to the weakest signal that can be read.
    weak: i64,
    other: i64,
}
/// Overlaps shorter than this may come from the times, which are those of the arrival of the line.
const TOUCH_MS: f64 = 20.0;
/// Two receivers rarely damage a transmission in the same way. So close together and of the same size, it is one.
const TWIN_MS: f64 = 150.0;
/// Up to this many dB above the limit, packets that were alone on the air often break as well (measured here).
const MARGIN_DB: f64 = 4.0;
fn broken(c: &Connection, net: &str, since: i64) -> Result<Broken> {
    struct Sent {
        mhz: i64,
        end: f64,
        size: i64,
        ok: bool,
        weak: bool,
        hit: bool,
    }
    fn close(b: &mut Broken, s: &Sent) {
        match s {
            Sent { ok: true, .. } => {}
            Sent { hit: true, .. } => b.overlap += 1,
            Sent { weak: true, .. } => b.weak += 1,
            _ => b.other += 1,
        }
    }
    let usual = if net == "meshcore" || net == "reticulum" { 8 } else { 11 };
    let (mut out, mut air) = (Broken::default(), Vec::<Sent>::new());
    let mut s = c.prepare("SELECT mhz,time-ms AS start,time,size,ok,snr,sf FROM packets WHERE net=? AND time>=? ORDER BY mhz,start")?;
    let mut rows = s.query(params![net, since])?;
    while let Some(r) = rows.next()? {
        let (start, sf): (f64, Option<i64>) = (r.get(1)?, r.get(6)?);
        // The weakest signal that can be read, from the data sheets: -7.5 dB at SF7 and 2.5 dB less for each step.
        let limit = 10.0 - 2.5 * sf.unwrap_or(usual) as f64;
        let mut new = Sent { mhz: r.get(0)?, end: r.get::<_, i64>(2)? as f64, size: r.get(3)?, ok: r.get(4)?, weak: r.get::<_, Option<f64>>(5)?.is_some_and(|x| x < limit + MARGIN_DB), hit: false };
        air.retain(|a| {
            let on = a.mhz == new.mhz && a.end - TOUCH_MS > start;
            if !on {
                close(&mut out, a);
            }
            on
        });
        for a in &mut air {
            let twin = !(a.ok && new.ok) && a.size == new.size && (a.end - new.end).abs() < TWIN_MS;
            if !twin {
                (a.hit, new.hit) = (true, true);
            }
        }
        air.push(new);
    }
    air.iter().for_each(|a| close(&mut out, a));
    Ok(out)
}

/// Everything the page shows about one network since `since`. Reads with a connection of its own.
fn report(l: &Log, db: &Db, net: &str, since: i64, home: Option<(f64, f64)>, now: i64) -> Result<Value> {
    l.flush()?;
    let nodes = members(db, net)?;
    let mut book = Book { net, nodes: &nodes, found: HashMap::new(), numbers: HashMap::new(), marks: vec![] };
    let c = Connection::open_with_flags(&l.path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let from = since / HOUR * HOUR;

    let mut hours: BTreeMap<i64, Value> = BTreeMap::new();
    let mut bands: BTreeMap<i64, (f64, f64, i64)> = BTreeMap::new();
    let mut enough: BTreeSet<i64> = BTreeSet::new();
    let mut s = c.prepare("SELECT hour,mhz,secs,busy FROM listened WHERE net=? AND hour>=?")?;
    for r in s.query_map(params![net, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?)))? {
        let (hour, mhz, secs, busy) = r?;
        let b = bands.entry(mhz).or_default();
        b.0 += secs;
        b.1 += busy;
        if secs >= ENOUGH_S {
            enough.insert(hour);
        }
        let h = hours.entry(hour).or_insert_with(|| json!({"hour": hour, "secs": 0.0, "busy": 0.0, "ms": 0.0, "count": 0, "copies": 0, "damaged": 0}));
        for (k, v) in [("secs", secs), ("busy", busy)] {
            h[k] = json!(h[k].as_f64().unwrap_or(0.0) + v);
        }
    }
    let mut kinds: BTreeMap<String, (i64, i64, f64)> = BTreeMap::new();
    let mut s = c.prepare("SELECT hour,mhz,kind,count,copies,ms FROM hours WHERE net=? AND hour>=?")?;
    for r in s.query_map(params![net, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?, r.get::<_, f64>(5)?)))? {
        let (hour, mhz, kind, count, copies, ms) = r?;
        let b = bands.entry(mhz).or_default();
        b.2 += count;
        let h = hours.entry(hour).or_insert_with(|| json!({"hour": hour, "secs": 0.0, "busy": 0.0, "ms": 0.0, "count": 0, "copies": 0, "damaged": 0}));
        h["ms"] = json!(h["ms"].as_f64().unwrap_or(0.0) + ms);
        for (k, v) in [("count", count), ("copies", copies), ("damaged", if kind == "damaged" { count } else { 0 })] {
            h[k] = json!(h[k].as_i64().unwrap_or(0) + v);
        }
        let k = kinds.entry(kind).or_default();
        *k = (k.0 + count, k.1 + copies, k.2 + ms);
    }

    let (mut heard, mut own, mut links) = (BTreeMap::<usize, Heard>::new(), BTreeMap::<usize, Own>::new(), BTreeMap::<(usize, usize), Link>::new());
    // The longest mark a relay was named by, and its packets; ways by the numbers of their stations.
    let (mut relays, mut ways) = (BTreeMap::<usize, (usize, Distinct)>::new(), HashMap::<Box<[u32]>, (Box<str>, i64)>::new());
    // The same ways with the station that wrote the packet in front, where it is named.
    let mut whole = HashMap::<Box<[u32]>, i64>::new();
    let (mut hops, mut marks, mut routes, mut scoped) = (BTreeMap::<i64, i64>::new(), BTreeMap::<usize, i64>::new(), BTreeMap::<String, i64>::new(), 0);
    let (mut travelled, mut steps, mut unclear, mut unknown) = (Distinct::default(), 0i64, 0i64, 0i64);
    let mut s = c.prepare("SELECT time,kind,packet,source,relay,route,scope IS NOT NULL,hops,way,links,ms,snr FROM packets WHERE net=? AND time>=? AND ok=1 ORDER BY packet")?;
    let mut rows = s.query(params![net, since])?;
    let (mut before, mut packet, mut way, mut pairs) = (String::new(), 0, Vec::<Mark>::new(), Vec::<(Mark, Mark)>::new());
    while let Some(r) = rows.next()? {
        let text = |i: usize| r.get_ref(i).ok().and_then(|v| v.as_str().ok());
        let (time, hop, ms, snr): (i64, Option<i64>, f64, Option<f32>) = (r.get(0)?, r.get(7)?, r.get(10)?, r.get(11)?);
        match text(2) {
            Some(p) if p == before => {}
            p => {
                packet += 1;
                before.clear();
                before.push_str(p.unwrap_or_default());
            }
        }
        scoped += r.get::<_, i64>(6)?;
        if let Some(r) = text(5) {
            match routes.get_mut(r) {
                Some(n) => *n += 1,
                None => drop(routes.insert(r.into(), 1)),
            }
        }
        if let Some(h) = hop {
            *hops.entry(h).or_default() += 1;
        }
        if let Some(m) = text(4) {
            let m = book.number(m);
            let h = heard.entry(m.station).or_insert_with(|| Heard { mark: m.mark, first: time, ..Default::default() });
            h.mark = book.better(h.mark, m.mark);
            h.count += 1;
            h.ms += ms;
            h.snr.extend(snr);
            h.first = h.first.min(time);
            h.last = h.last.max(time);
            *h.hours.entry(time / HOUR * HOUR).or_default() += ms;
        }
        if let Some(s) = text(3) {
            let o = own.entry(book.number(s).station).or_default();
            o.ms += ms;
            o.least = o.least.into_iter().chain(hop).min();
            if o.packets.add(packet) {
                *o.kinds.entry(text(1).unwrap_or_default().into()).or_default() += 1;
            }
        }
        let told = text(8).filter(|w| !w.is_empty());
        way.clear();
        way.extend(told.into_iter().flat_map(|w| w.split(',')).map(|m| book.number(m)));
        pairs.clear();
        pairs.extend(way.windows(2).map(|w| (w[0], w[1])));
        for (a, b) in text(9).into_iter().flat_map(|t| t.split(',')).filter_map(|p| p.split_once('>')) {
            pairs.push((book.number(a), book.number(b)));
        }
        if let Some(m) = way.first() {
            *marks.entry(book.marks[m.mark].len() / 2).or_default() += 1;
            travelled.add(packet);
        }
        for m in &way {
            steps += 1;
            unclear += m.several as i64;
            unknown += m.unknown as i64;
            let x = relays.entry(m.station).or_insert_with(|| (m.mark, Distinct::default()));
            x.0 = book.better(x.0, m.mark);
            x.1.add(packet);
        }
        if let Some(s) = text(3).filter(|_| told.is_some() || hop == Some(0)) {
            let s = book.number(s).station;
            if way.first().is_none_or(|m| m.station != s) {
                *whole.entry(std::iter::once(s).chain(way.iter().map(|m| m.station)).map(|n| n as u32).collect()).or_default() += 1;
            }
        }
        if let Some(t) = told {
            ways.entry(way.iter().map(|m| m.station as u32).collect()).or_insert_with(|| (t.into(), 0)).1 += 1;
        }
        for (a, b) in &pairs {
            if a.station == b.station {
                continue;
            }
            let (a, b) = if a.station > b.station { (b, a) } else { (a, b) };
            let x = links.entry((a.station, b.station)).or_insert_with(|| Link { marks: (a.mark, b.mark), ..Default::default() });
            x.marks = (book.better(x.marks.0, a.mark), book.better(x.marks.1, b.mark));
            x.packets.add(packet);
            x.seen += 1;
        }
    }
    // Only what is shown gets its names; there may be a hundred thousand different ways.
    fn most<T>(v: impl Iterator<Item = T>, n: usize, by: impl Fn(&T) -> i64) -> Vec<T> {
        let mut v: Vec<T> = v.collect();
        v.sort_by_key(|x| std::cmp::Reverse(by(x)));
        v.truncate(n);
        v
    }
    let name = |b: &Book, i: usize| b.marks[i].clone();

    let flow = flow(&mut book, &ways, &whole, |n| relays.get(&n).map_or(0.0, |x| x.1.count as f64 / travelled.count.max(1) as f64));
    ways.retain(|w, _| w.len() > 1);
    let far = |p: Option<(f64, f64)>| home.zip(p).map(|(h, p)| (crate::decoder::parse::distance(h, p), bearing(h, p)));
    let stations: Vec<Value> = most(heard.into_iter(), 200, |(_, h)| h.count).into_iter().map(|(key, mut h)| {
        let (key, mark) = (name(&book, key), name(&book, h.mark));
        let mut v = book.describe(&mark);
        let place = match book.find(&key) { Who::One { node, sure: true } => node.place, _ => None };
        let (km, course) = far(place).unzip();
        // Of the hours in which it could have been heard since it first was.
        let could = enough.range(h.first / HOUR * HOUR..).count();
        let was = h.hours.keys().filter(|t| enough.contains(t)).count();
        // Part of the time in which this one station was heard transmitting: on average, and in its busiest hour.
        let secs = |t: &i64| hours.get(t).and_then(|x| x["secs"].as_f64()).unwrap_or(0.0);
        let time: f64 = enough.range(h.first / HOUR * HOUR..).map(secs).sum();
        let sure = matches!(book.find(&key), Who::One { sure: true, .. });
        let duty = (sure && time > 0.0).then(|| h.hours.iter().filter(|(t, _)| enough.contains(t)).map(|(_, ms)| ms).sum::<f64>() / 1000.0 / time);
        let peak = h.hours.iter().filter(|(t, _)| sure && enough.contains(t)).map(|(t, ms)| ms / 1000.0 / secs(t)).reduce(f64::max);
        let best = h.snr.iter().copied().reduce(f32::max);
        for (k, x) in [("key", json!(key)), ("count", json!(h.count)), ("ms", json!(h.ms.round())), ("snr", json!(median(&mut h.snr))), ("best", json!(best)), ("first", json!(h.first)), ("last", json!(h.last)), ("km", json!(km)), ("course", json!(course)), ("could", json!(could)), ("was", json!(was)), ("duty", json!(duty)), ("peak", json!(peak))] {
            v[k] = x;
        }
        v
    }).collect();
    let senders: Vec<Value> = most(own.into_iter(), 60, |(_, o)| o.ms as i64).into_iter().map(|(id, o)| {
        let id = name(&book, id);
        let mut v = book.describe(&id);
        let place = match book.find(&id) { Who::One { node, .. } => node.place, _ => None };
        for (k, x) in [("packets", json!(o.packets.count)), ("ms", json!(o.ms.round())), ("kinds", json!(o.kinds)), ("least", json!(o.least)), ("km", json!(far(place).map(|f| f.0)))] {
            v[k] = x;
        }
        v
    }).collect();
    let important: Vec<Value> = most(relays.into_iter(), 60, |(_, x)| x.1.count).into_iter().map(|(key, (mark, p))| {
        let mut v = book.describe(&name(&book, mark));
        v["key"] = json!(book.marks[key]);
        v["packets"] = json!(p.count);
        v["share"] = json!(p.count as f64 / travelled.count.max(1) as f64);
        v
    }).collect();
    let edges: Vec<Value> = most(links.into_values(), 400, |x| x.packets.count << 24 | x.seen).into_iter().map(|x| json!({"a": book.describe(&name(&book, x.marks.0)), "b": book.describe(&name(&book, x.marks.1)), "packets": x.packets.count, "seen": x.seen})).collect();
    let often: Vec<Value> = most(ways.into_values(), 30, |w| w.1).into_iter().map(|(w, n)| json!({"way": w.split(',').map(|m| book.describe(m)).collect::<Vec<_>>(), "count": n})).collect();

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
        "bands": bands.iter().map(|(m, b)| json!({"mhz": m, "secs": b.0, "busy": b.1, "count": b.2})).collect::<Vec<_>>(),
        "hours": hours.into_values().collect::<Vec<_>>(),
        "broken": broken(&c, net, since)?,
        "kinds": kinds.into_iter().map(|(k, v)| json!({"kind": k, "count": v.0, "copies": v.1, "ms": v.2})).collect::<Vec<_>>(),
        "hops": hops, "marks": marks, "routes": routes, "scoped": scoped, "stations": stations, "senders": senders, "important": important, "travelled": travelled.count,
        "links": edges, "flow": flow, "ways": often, "unclear": unclear as f64 / steps.max(1) as f64, "unknown": unknown as f64 / steps.max(1) as f64, "same": same,
        "fresh": fresh.iter().take(40).map(|n| short(n)).collect::<Vec<_>>(), "silent": silent.iter().take(40).map(|n| short(n)).collect::<Vec<_>>(), "members": nodes.len(),
    }))
}

type Kept = Mutex<HashMap<(String, i64), (i64, Arc<Value>)>>;
/// The report of the last `minutes`. A day is computed at most once a minute, two weeks every quarter of an hour.
pub fn read(db: &Db, net: &str, minutes: i64, home: Option<(f64, f64)>) -> Result<Arc<Value>> {
    static KEPT: OnceLock<Kept> = OnceLock::new();
    let kept = KEPT.get_or_init(Default::default);
    let (now, key) = (now_ms(), (net.to_string(), minutes));
    let fresh = |minutes: i64| (minutes * 60_000 / 1_440).max(60_000);
    let k = kept.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, v)) = k.get(&key).filter(|(t, _)| now - t < fresh(minutes)) {
        return Ok(v.clone());
    }
    drop(k);
    // One after the other, so that several visitors do not compute the same; what is ready can be read meanwhile.
    static BUSY: Mutex<()> = Mutex::new(());
    let _busy = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, v)) = kept.lock().unwrap_or_else(|e| e.into_inner()).get(&key).filter(|(t, _)| now_ms() - t < fresh(minutes)) {
        return Ok(v.clone());
    }
    let now = now_ms();
    let v = Arc::new(report(LOG.get().context("the statistics are not available")?, db, net, now - minutes * 60_000, home, now)?);
    let mut k = kept.lock().unwrap_or_else(|e| e.into_inner());
    k.retain(|(_, m), (t, _)| now - *t < fresh(*m));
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
        assert!(l.add(&sent(json!({"frame": "b", "packet": "1", "hops": 1, "path": ["aabb"], "relay": "aabb", "route": "flood"})), t + 400), "a repeater");
        assert!(l.add(&sent(json!({"frame": "c", "kind": "damaged", "ok": false})), t + 5_000));
        // A tenth of a second of the repeater lay under the first one.
        let busy: f64 = l.waiting.lock().unwrap().secs.values().map(|s| s.1).sum::<f64>() + l.conn.lock().unwrap().query_row("SELECT coalesce(sum(busy),0) FROM listened", [], |r| r.get::<_, f64>(0)).unwrap();
        assert!((busy - 1.4).abs() < 1e-9, "{busy}");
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
    fn why_packets_are_damaged() {
        let (l, p) = log();
        let t = 1_000 * HOUR;
        let mut n = 0;
        let mut add = |at: i64, ok: bool, size: i64, snr: f64, sf: i64| {
            n += 1;
            let mut e = sent(json!({"frame": format!("{n}"), "ok": ok, "kind": if ok { "channel" } else { "damaged" }, "size": size, "sf": sf}));
            e.snr = Some(snr);
            assert!(l.add(&e, t + at));
        };
        // Each lasts half a second and ends at the time given.
        add(1_000, true, 40, 5.0, 8);
        add(1_300, false, 60, 5.0, 8);
        add(5_000, false, 40, -8.0, 8);
        add(9_000, false, 40, -8.0, 7);
        add(13_000, false, 40, 3.0, 8);
        add(17_000, false, 40, -8.0, 11);
        // One after the other, and one transmission from two receivers.
        add(21_000, true, 40, 3.0, 8);
        add(21_495, false, 41, 3.0, 8);
        add(25_000, true, 40, 3.0, 8);
        add(25_050, false, 40, 3.0, 8);
        let v = report(&l, &Db::memory().unwrap(), "meshcore", t, None, t + HOUR).unwrap();
        assert_eq!(v["broken"], json!({"overlap": 1, "weak": 2, "other": 4}));
        let _ = std::fs::remove_file(p);
    }
    #[test]
    fn older_files_get_the_new_column() {
        let (l, p) = log();
        l.conn.lock().unwrap().execute_batch("ALTER TABLE packets DROP COLUMN sf; INSERT INTO packets(time,net,mhz,kind,ok,copy,size,ms,snr) VALUES (3600000,'meshcore',870,'damaged',0,0,40,500,-9)").unwrap();
        drop(l);
        let l = Log::new(&p).unwrap();
        assert_eq!(broken(&l.conn.lock().unwrap(), "meshcore", 0).unwrap(), Broken { weak: 1, ..Default::default() });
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
        let north = v["important"].as_array().unwrap().iter().find(|x| x["name"] == "North" && x["sure"] == true).unwrap();
        assert_eq!(north["packets"].as_i64(), Some(4), "one byte is not enough to count for it");
        let several = v["important"].as_array().unwrap().iter().find(|x| x["mark"] == "bb").unwrap();
        assert!(v["important"].as_array().unwrap().iter().any(|x| x["mark"] == "aa" && x["sure"] == false && x["packets"] == 1), "it stands on its own");
        assert_eq!(several["several"].as_i64(), Some(2), "nobody guesses which of the two");
        assert!(v["important"].as_array().unwrap().iter().any(|x| x["mark"] == "cc" && x["id"].is_null()), "a phone passes nothing on");
        let south = v["stations"].as_array().unwrap().iter().find(|x| x["name"] == "South").unwrap();
        assert!((south["km"].as_f64().unwrap() - 22.2).abs() < 0.5 && south["course"].as_f64().unwrap() < 0.1, "{south}");
        assert_eq!((v["routes"]["direct"].as_i64(), v["travelled"].as_i64()), (Some(1), Some(6)));
        assert_eq!((v["same"][0]["mark"].as_str(), v["same"][0]["long"].as_bool()), (Some("bb"), Some(false)));
        assert_eq!(v["ways"][0]["count"].as_i64(), Some(4));
        assert!(v["ways"].as_array().unwrap().iter().all(|w| w["way"].as_array().unwrap().len() > 1));
        let _ = std::fs::remove_file(p);
    }
    #[test]
    fn ways_from_a_station_to_here() {
        let (l, p) = log();
        let db = Db::memory().unwrap();
        for (id, name, role, lat) in [("aa11", "North", "Repeater", 52.0), ("bb22", "Mid", "Repeater", 51.5), ("dd55", "South", "Repeater", 51.2), ("cc4444", "Phone", "Client", 52.1)] {
            node(&db, id, name, role, lat);
        }
        let t = 1_000 * HOUR;
        let ways: [(&[&str], Option<&str>, i64); 7] = [
            (&["aa11", "bb22", "dd55"], Some("cc4444"), 3), (&["aa11", "ee99", "dd55"], None, 1), (&["bb22", "aa11"], None, 2), (&["dd55"], Some("dd55"), 1),
            // One byte is not enough.
            (&["aa", "dd55"], None, 9), (&[], Some("bb22"), 1), (&["ee99"], None, 5),
        ];
        for (i, (way, source, n)) in ways.iter().enumerate() {
            for k in 0..*n {
                assert!(l.add(&sent(json!({"frame": format!("{i}-{k}"), "packet": format!("{i}-{k}"), "source": source, "route": "flood", "hops": way.len(), "path": way, "relay": way.last()})), t + i as i64 * 10_000 + k));
            }
        }
        let v = report(&l, &db, "meshcore", t, None, t + HOUR).unwrap();
        let f = v["flow"].as_array().unwrap();
        let at = |name: &str| f.iter().position(|x| x["name"] == name).unwrap();
        let (north, mid, south, phone) = (at("North"), at("Mid"), at("South"), at("Phone"));
        assert_eq!(f.len(), 4);
        assert_eq!(f[south]["ways"], json!([{"way": [], "count": 14}]), "heard here directly, its own packet counted once");
        assert_eq!(f[north]["ways"][0], json!({"way": [mid, south], "count": 3}));
        assert_eq!(f[north]["ways"][2], json!({"way": [null, south], "count": 1}), "a station without a place leaves a gap");
        assert_eq!(f[phone]["ways"][0], json!({"way": [north, mid, south], "count": 3}), "the one that wrote it stands in front");
        assert_eq!((f[mid]["count"].as_i64(), &f[mid]["from"]), (Some(6), &json!([[north, 3]])));
        assert_eq!(f[north]["from"], json!([[phone, 3], [mid, 2]]));
        for (i, x) in f.iter().enumerate() {
            assert!(x["ways"][0]["way"].as_array().unwrap().iter().flat_map(Value::as_u64).all(|n| (n as usize) < i), "no circles");
        }
        let _ = std::fs::remove_file(p);
    }
    #[test]
    fn a_packet_as_it_arrives() {
        let db = Db::memory().unwrap();
        for (id, name, role, lat) in [("aa11", "North", "Repeater", 52.0), ("bb22", "Mid", "Repeater", 51.5), ("cc4444", "Phone", "Client", 52.1)] {
            node(&db, id, name, role, lat);
        }
        let way = |d: Value| pass(&db, &sent(d).data).unwrap().map(|v| v["way"].clone());
        assert_eq!(way(json!({"source": "cc4444", "path": ["aa11", "ee99", "bb22"], "relay": "bb22"})), Some(json!([["cc4444", 52.1, 7.0], ["aa11", 52.0, 7.0], null, ["bb22", 51.5, 7.0]])));
        assert_eq!(way(json!({"path": ["ee99", "aa", "bb22"], "relay": "bb22"})), Some(json!([["bb22", 51.5, 7.0]])), "one byte is not enough, and nothing starts nowhere");
        assert_eq!(way(json!({"source": "bb22", "relay": "bb22", "hops": 0})), Some(json!([["bb22", 51.5, 7.0]])));
        assert_eq!(way(json!({"source": "bb22", "relay": "17", "hops": 2})), Some(json!([["bb22", 51.5, 7.0], null])), "somebody handed it on");
        assert_eq!(way(json!({"route": "direct"})), None);
        assert_eq!(way(json!({"ok": false, "source": "bb22", "relay": "bb22"})), None);
    }
    #[test]
    fn share_of_one_station() {
        let (l, p) = log();
        let db = Db::memory().unwrap();
        node(&db, "aa11", "North", "Repeater", 52.0);
        let t = 1_000 * HOUR;
        // Two hours of listening, 72 and 36 seconds on the air.
        for (hour, n) in [(0, 144), (1, 72)] {
            for i in 0..60 {
                l.listen("meshcore", 869_618_000.0, 60_000.0, t + hour * HOUR + (i + 1) * 60_000 - 1);
            }
            for i in 0..n {
                assert!(l.add(&sent(json!({"frame": format!("{hour}-{i}"), "packet": format!("{hour}-{i}"), "hops": 1, "path": ["aa11"], "relay": "aa11"})), t + hour * HOUR + i * 20_000));
            }
        }
        let v = report(&l, &db, "meshcore", t, None, t + 2 * HOUR).unwrap();
        let s = &v["stations"][0];
        assert!((s["duty"].as_f64().unwrap() - 0.015).abs() < 1e-4 && (s["peak"].as_f64().unwrap() - 0.02).abs() < 1e-4, "{s}");
        let _ = std::fs::remove_file(p);
    }
    #[test]
    fn one_byte_is_not_certain() {
        let (l, p) = log();
        let db = Db::memory().unwrap();
        node(&db, "aa11", "North", "Repeater", 52.0);
        node(&db, "bb22", "Mid", "Repeater", 51.5);
        let t = 1_000 * HOUR;
        l.add(&sent(json!({"frame": "1", "packet": "1", "hops": 2, "path": ["aa", "bb22"], "relay": "bb22"})), t);
        let v = report(&l, &db, "meshcore", t, None, t + HOUR).unwrap();
        for end in ["a", "b"] {
            let x = &v["links"][0][end];
            assert_eq!(x["sure"] == true, x["name"] == "Mid", "{x}");
        }
        assert_eq!(v["important"].as_array().unwrap().iter().filter(|x| x["sure"] == false).count(), 1);
        let _ = std::fs::remove_file(p);
    }
}
