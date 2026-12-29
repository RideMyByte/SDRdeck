//! Planned recordings. They have priority over listeners, but announce themselves first.
use crate::{decoder::runner, edge::ChannelMsg, listener, now_ms, reception::{self, Reception}, satellites::{self, Pass, Satellite}, station::{self, Settings}, db::Db, App};
use anyhow::{bail, ensure, Context, Result};
use sdrdeck_dsp::{demod::{Demodulator, Mode}, C32};
use sdrdeck_proto::Tuning;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, watch};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    #[default]
    Once,
    Daily,
    Weekly,
    /// Every so many minutes.
    Interval,
}
/// Instead of a mode: only bring the receiver there, so that the decoders work. Nothing is recorded.
pub const DECODE: &str = "decode";
/// A recording at a fixed time.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Plan {
    #[serde(default)]
    pub id: i64,
    pub name: String,
    pub freq: f64,
    pub mode: String,
    /// Milliseconds since 1970 of the first run.
    pub start: i64,
    pub minutes: i64,
    #[serde(default)]
    pub repeat: Repeat,
    /// Minutes from one run to the next, for `Interval`.
    #[serde(default)]
    pub every: i64,
}
/// One concrete run of a plan or satellite pass.
#[derive(Clone, Debug, Serialize)]
pub struct Job {
    pub key: String,
    pub name: String,
    pub freq: f64,
    pub mode: String,
    pub start: i64,
    pub end: i64,
    /// "audio", "decode" or a decoder id.
    pub record: String,
    pub pass: Option<Pass>,
    pub satellite: Option<u32>,
    /// A small satellite that only sends data.
    pub small: bool,
    pub plan: Option<i64>,
    /// Will be recorded without further action.
    pub auto: bool,
    /// What this one is left out for.
    pub yields: Option<String>,
    /// Only while nobody uses the receiver; whoever wants it gets it at once.
    pub soft: bool,
    /// The end without anything more important.
    pub whole: i64,
}
#[derive(Clone, Debug, Serialize)]
pub struct Recording {
    pub id: i64,
    pub name: String,
    pub freq: f64,
    pub mode: String,
    pub start: i64,
    pub end: i64,
    pub status: String,
    pub files: Vec<String>,
    /// The signal is still there and can be decoded again.
    pub raw: bool,
    /// That is happening right now.
    pub working: bool,
    /// Files that only show noise.
    pub noise: Vec<String>,
    /// Never deleted automatically.
    pub keep: bool,
    /// When it is deleted because there is no result.
    pub expires: Option<i64>,
}
impl Job {
    fn holds(&self) -> bool {
        !self.soft || self.record != DECODE
    }
}
#[derive(Clone, Debug, Serialize)]
pub struct Notice {
    /// "soon", "start" or "end"
    pub phase: &'static str,
    pub job: Job,
    /// The receiver will be or was retuned.
    pub retune: bool,
}

const WARN_MS: i64 = 90_000;
const DAY_MS: i64 = 86_400_000;

pub struct Planner {
    pub dir: PathBuf,
    pub plugins: PathBuf,
    db: Db,
    satellites: Vec<Satellite>,
    pub busy: watch::Sender<Option<Job>>,
    notices: broadcast::Sender<Notice>,
    /// Runs to leave out and when that was decided. Stored, so that a restart does not bring them back.
    skipped: Mutex<HashMap<String, i64>>,
    passes: Mutex<Vec<(Satellite, Pass)>>,
    /// Age of the orbital data.
    epoch: Mutex<Option<i64>>,
    /// The recording that is being decoded again.
    working: Mutex<Option<i64>>,
    /// The run that somebody ended to have the receiver.
    taken: Mutex<Option<String>>,
}

impl Plan {
    /// First run that has not ended at `now`.
    fn next(&self, now: i64) -> Option<(i64, i64)> {
        let len = self.minutes * 60_000;
        let every = match self.repeat {
            Repeat::Once => return (self.start + len > now).then_some((self.start, self.start + len)),
            Repeat::Daily => DAY_MS,
            Repeat::Weekly => 7 * DAY_MS,
            Repeat::Interval => self.every.max(self.minutes).max(1) * 60_000,
        };
        let n = ((now - len - self.start).div_euclid(every) + 1).max(0);
        let s = self.start + n * every;
        Some((s, s + len))
    }
    fn key(&self) -> String {
        format!("plan-{}", self.id)
    }
    fn check(&self) -> Result<()> {
        ensure!(!self.name.trim().is_empty() && self.name.chars().count() <= 80, "a name is required");
        ensure!(self.freq.is_finite() && self.freq > 0.0 && (self.mode == DECODE || Mode::parse(&self.mode).is_some()), "frequency and mode are required");
        ensure!((1..=720).contains(&self.minutes), "the length must be 1 to 720 minutes");
        ensure!(self.repeat != Repeat::Interval || (self.minutes.max(5)..=1440).contains(&self.every), "the interval must be 5 to 1440 minutes and not shorter than one run");
        ensure!(self.next(now_ms()).is_some(), "the time is in the past");
        Ok(())
    }
    /// When a plan needs the receiver between `from` and `to`. Runs that are left out do not count.
    fn runs(&self, from: i64, to: i64, skipped: &HashMap<String, i64>) -> Vec<(i64, i64)> {
        let (mut v, mut at) = (vec![], from);
        while let Some((s, e)) = self.next(at).filter(|r| r.0 < to) {
            v.extend(used(&format!("plan-{}-{s}", self.id), s, e, skipped).filter(|u| u.1 > from));
            at = e;
        }
        v
    }
}
/// The time something really takes. What is over is in the list of what is left out as well, but after its start.
fn used(key: &str, start: i64, end: i64, skipped: &HashMap<String, i64>) -> Option<(i64, i64)> {
    match skipped.get(key) {
        None => Some((start, end)),
        Some(t) => (*t > start).then_some((start, end.min(*t))),
    }
}
/// What more important things leave of a pass. It has to be most of it, with the highest point.
fn enough(p: &Pass, taken: &[(i64, i64, String)]) -> Option<(i64, i64)> {
    let (mut a, mut b) = (p.start, p.end);
    for t in taken.iter().filter(|t| t.0 < p.end && t.1 > p.start) {
        if t.1 <= p.top { a = a.max(t.1) } else if t.0 > p.top { b = b.min(t.0) } else { return None }
    }
    ((b - a) * 4 >= (p.end - p.start) * 3).then_some((a, b))
}
/// A line of the order for some satellites from a height on: "sat:meteor:55", "sat:small:70" or "sat:59051:40".
fn sky_line(key: &str) -> Option<(&str, u8)> {
    let (who, from) = key.strip_prefix("sat:")?.split_once(':')?;
    let known = matches!(who, "meteor" | "small") || who.parse::<u32>().is_ok_and(|n| n.to_string() == who);
    let deg = from.parse::<u8>().ok().filter(|d| *d <= 90 && d.to_string() == from)?;
    known.then_some((who, deg))
}
/// Does a pass belong to this line? All other satellites that are recorded share one line.
fn fits(key: &str, sat: &Satellite, elevation: f64, min: f64) -> bool {
    if key == SATELLITES {
        return elevation >= min;
    }
    sky_line(key).is_some_and(|(who, from)| {
        elevation >= from as f64 && match who { "meteor" => sat.name.starts_with("Meteor"), "small" => sat.small, id => id == sat.id.to_string() }
    })
}

pub const SATELLITES: &str = "satellites";
pub const LISTENERS: &str = "listeners";
/// Shorter than this is not worth moving the receiver.
const SHORTEST_MS: i64 = 120_000;
/// How long nobody may have touched the receiver before something soft takes it.
const CALM_MS: i64 = 60_000;

/// The usual place: what has a fixed time, then satellites, people, and at last what comes back all day.
fn usual(key: &str, plans: &[Plan]) -> u8 {
    match plans.iter().find(|p| p.key() == key).map(|p| p.repeat) {
        Some(Repeat::Once) => 0,
        Some(Repeat::Daily | Repeat::Weekly) => 1,
        None if key == SATELLITES || sky_line(key).is_some() => 2,
        None => 3,
        Some(Repeat::Interval) => 4,
    }
}
/// The stored order without what is gone, with what is new at its usual place.
fn ranking(stored: &[String], plans: &[Plan]) -> Vec<String> {
    let mut all: Vec<String> = plans.iter().map(Plan::key).chain([SATELLITES.into(), LISTENERS.into()]).collect();
    let mut v: Vec<String> = vec![];
    stored.iter().filter(|k| all.contains(k) || sky_line(k).is_some()).for_each(|k| if !v.contains(k) { v.push(k.clone()) });
    all.retain(|k| !v.contains(k));
    all.sort_by_key(|k| usual(k, plans));
    for k in all {
        let at = v.iter().position(|o| usual(o, plans) > usual(&k, plans)).unwrap_or(v.len());
        v.insert(at, k);
    }
    v
}
/// The first part of `from` to `to` that is long enough and free of `taken`.
fn gap(from: i64, to: i64, taken: &[(i64, i64)]) -> Option<(i64, i64)> {
    let mut t: Vec<_> = taken.iter().filter(|x| x.0 < to && x.1 > from).copied().collect();
    t.sort();
    let mut at = from;
    for (a, b) in t {
        if a - at >= SHORTEST_MS.min(to - from) {
            return Some((at, a));
        }
        at = at.max(b);
    }
    (to - at >= SHORTEST_MS.min(to - from) && to > at).then_some((at, to))
}

/// One line of the list of priorities.
#[derive(Serialize)]
pub struct Rank {
    pub key: String,
    /// Empty for groups of satellites and listeners.
    pub name: String,
    /// Which satellites, and from which height in degrees.
    pub who: Option<String>,
    pub from: Option<f64>,
}

impl Planner {
    /// What nobody may cut short by accident: every recording, and visits of decoders that rank above people.
    pub fn holding(&self) -> Option<Job> {
        self.busy.borrow().clone().filter(Job::holds)
    }
    pub fn occupied(&self) -> bool {
        self.busy.borrow().as_ref().is_some_and(Job::holds)
    }
    /// Somebody wants the receiver for something else and said so: end this run, and leave the receiver to them.
    pub fn give_up(&self, key: &str) {
        *self.taken.lock().unwrap() = Some(key.into());
        self.skip(key);
    }
    /// Most important first.
    pub fn order(&self, app: &App) -> Result<Vec<Rank>> {
        let plans = self.plans(app)?;
        let plans: Vec<Plan> = plans.into_iter().filter(|p| p.next(now_ms()).is_some()).collect();
        let name = |k: &str| plans.iter().find(|p| p.key() == k).map(|p| p.name.clone()).unwrap_or_default();
        Ok(ranking(&self.db.get::<Vec<String>>("priorities").unwrap_or_default(), &plans).into_iter().map(|key| {
            let line = sky_line(&key).map(|(w, d)| (w.to_string(), d as f64));
            let sat = line.as_ref().and_then(|(w, _)| self.satellites.iter().find(|s| s.id.to_string() == *w)).map(|s| s.name.clone());
            let from = if key == SATELLITES { Some(Settings::load(&app.db).min_elevation) } else { line.as_ref().map(|l| l.1) };
            Rank { name: sat.unwrap_or_else(|| name(&key)), who: line.map(|l| l.0), from, key }
        }).collect())
    }
    pub fn set_order(&self, app: &App, keys: &[String]) -> Result<()> {
        ensure!(keys.len() <= 1000, "too many entries");
        self.db.set("priorities", &ranking(keys, &self.plans(app)?))
    }
    pub fn new(data: &Path, plugins: &Path, db: Db) -> Result<Self> {
        Ok(Self {
            dir: data.to_path_buf(),
            plugins: plugins.to_path_buf(),
            satellites: satellites::list(plugins)?,
            busy: watch::channel(None).0,
            notices: broadcast::channel(16).0,
            skipped: Mutex::new(db.get("skipped").unwrap_or_default()),
            db,
            passes: Default::default(),
            epoch: Default::default(),
            working: Default::default(),
            taken: Default::default(),
        })
    }
    pub fn notices(&self) -> broadcast::Receiver<Notice> {
        self.notices.subscribe()
    }
    pub fn epoch(&self) -> Option<i64> {
        *self.epoch.lock().unwrap()
    }
    /// Leave out one run, also while it is recording.
    pub fn skip(&self, key: &str) {
        {
            let mut s = self.skipped.lock().unwrap();
            let now = now_ms();
            s.insert(key.into(), now);
            // Passes are known two days ahead, weekly recordings seven.
            s.retain(|_, t| now - *t < 15 * DAY_MS);
            if let Err(e) = self.db.set("skipped", &*s) {
                tracing::warn!("planner: {e:#}");
            }
        }
        self.busy.send_if_modified(|b| b.as_ref().is_some_and(|j| j.key == key).then(|| *b = None).is_some());
    }
    pub fn add(&self, app: &App, p: &Plan) -> Result<i64> {
        p.check()?;
        let c = app.db.conn();
        c.execute(
            "INSERT INTO plans(name,freq,mode,start,minutes,repeat,every) VALUES (?,?,?,?,?,?,?)",
            params![p.name.trim(), p.freq, p.mode, p.start, p.minutes, serde_json::to_value(p.repeat)?.as_str(), p.every],
        )?;
        Ok(c.last_insert_rowid())
    }
    pub fn change(&self, app: &App, id: i64, p: &Plan) -> Result<()> {
        p.check()?;
        let n = app.db.conn().execute(
            "UPDATE plans SET name=?, freq=?, mode=?, start=?, minutes=?, repeat=?, every=? WHERE id=?",
            params![p.name.trim(), p.freq, p.mode, p.start, p.minutes, serde_json::to_value(p.repeat)?.as_str(), p.every, id],
        )?;
        ensure!(n == 1, "there is no such plan");
        Ok(())
    }
    pub fn plans(&self, app: &App) -> Result<Vec<Plan>> {
        let c = app.db.conn();
        let mut s = c.prepare("SELECT id,name,freq,mode,start,minutes,repeat,every FROM plans ORDER BY start")?;
        let v = s
            .query_map([], |r| {
                Ok(Plan {
                    id: r.get(0)?, name: r.get(1)?, freq: r.get(2)?, mode: r.get(3)?, start: r.get(4)?, minutes: r.get(5)?,
                    repeat: serde_json::from_value(r.get::<_, String>(6)?.into()).unwrap_or_default(), every: r.get(7)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(v)
    }
    /// Everything in the coming days, in order.
    pub fn upcoming(&self, app: &App) -> Result<Vec<Job>> {
        let now = now_ms();
        let s = Settings::load(&app.db);
        let skipped = self.skipped.lock().unwrap().clone();
        let plans = self.plans(app)?;
        let order = ranking(&self.db.get::<Vec<String>>("priorities").unwrap_or_default(), &plans);
        let rank = |k: &str| order.iter().position(|o| o == k).unwrap_or(usize::MAX);
        let people = rank(LISTENERS);
        // Every job with its place in the order.
        let mut v: Vec<(usize, Job)> = plans
            .iter()
            .filter_map(|p| {
                let (mut start, mut end) = p.next(now)?;
                // A skipped run of a repeating plan must not hide the next one.
                if skipped.contains_key(&format!("plan-{}-{start}", p.id)) {
                    (start, end) = p.next(end)?;
                }
                let (key, level) = (format!("plan-{}-{start}", p.id), rank(&p.key()));
                let record = if p.mode == DECODE { DECODE } else { "audio" }.into();
                Some((level, Job { key, name: p.name.clone(), freq: p.freq, mode: p.mode.clone(), start, end, record, pass: None, satellite: None, small: false, plan: Some(p.id), auto: true, yields: None, soft: level > people, whole: end }))
            })
            .filter(|(_, j)| !skipped.contains_key(&j.key))
            .collect();
        // Passes: the first line of the order that fits counts, and within a line the higher one.
        let mut sky: Vec<(usize, String, Satellite, Pass)> = self.passes.lock().unwrap().iter().map(|(sat, p)| {
            let level = if s.auto_satellites.contains(&sat.id) { order.iter().position(|k| fits(k, sat, p.elevation, s.min_elevation)) } else { None };
            (level.unwrap_or(usize::MAX), format!("pass-{}-{}-{:.0}", sat.id, p.start / 60_000, sat.freq / 1e3), sat.clone(), p.clone())
        }).collect();
        sky.sort_by(|a, b| a.0.cmp(&b.0).then(b.3.elevation.total_cmp(&a.3.elevation)).then(a.3.start.cmp(&b.3.start)));
        let mut taken: Vec<(i64, i64, String)> = vec![];
        for (level, key, sat, p) in sky {
            // Also passes that are over by now took their time from others.
            let used = if level == usize::MAX { None } else { used(&key, p.start, p.end, &skipped) };
            let mut above = taken.clone();
            if used.is_some() {
                for r in plans.iter().filter(|r| rank(&r.key()) < level) {
                    above.extend(r.runs(p.start, p.end, &skipped).into_iter().map(|(a, b)| (a, b, r.name.clone())));
                }
            }
            above.retain(|t| t.0 < p.end && t.1 > p.start);
            let part = used.and_then(|_| enough(&p, &above));
            let yields = (used.is_some() && part.is_none()).then(|| above.first().map(|t| t.2.clone())).flatten();
            if let (Some((a, b)), Some(u)) = (part, used) {
                taken.push((a, b.min(u.1), sat.name.clone()));
            }
            if p.end > now {
                let (start, end) = part.unwrap_or((p.start, p.end));
                let auto = part.is_some() && end > now && !skipped.contains_key(&key);
                v.push((level, Job {
                    key, name: sat.name, freq: sat.freq, mode: sat.mode, start, end, record: sat.record, satellite: Some(sat.id), small: sat.small,
                    plan: None, auto, yields, soft: level != usize::MAX && level > people, whole: end, pass: Some(p),
                }));
            }
        }
        // Plans use what more important ones leave free, also in several parts.
        let running = self.busy.borrow().as_ref().map(|j| j.key.clone());
        let mut turns: Vec<usize> = (0..v.len()).filter(|&i| v[i].1.plan.is_some()).collect();
        turns.sort_by_key(|&i| v[i].0);
        for i in turns {
            let (level, j) = &v[i];
            if running.as_ref() == Some(&j.key) {
                continue;
            }
            let above: Vec<&Job> = v.iter().filter(|(l, o)| o.auto && l < level && o.start < j.end && o.end > j.start).map(|o| &o.1).collect();
            let free = gap(j.start.max(now.min(j.end - 1)), j.end, &above.iter().map(|o| (o.start, o.end)).collect::<Vec<_>>());
            let by = above.first().map(|o| o.name.clone());
            let j = &mut v[i].1;
            match free {
                Some((a, b)) if by.is_some() => (j.start, j.end) = (a, b),
                Some(_) => {}
                None => (j.auto, j.yields) = (false, by),
            }
        }
        let mut v: Vec<Job> = v.into_iter().map(|j| j.1).collect();
        v.sort_by_key(|j| j.start);
        Ok(v)
    }
    pub fn recordings(&self, app: &App) -> Result<Vec<Recording>> {
        let c = app.db.conn();
        let mut s = c.prepare("SELECT id,name,freq,mode,start,end,status,keep FROM recordings WHERE keep=1 OR id IN (SELECT id FROM recordings ORDER BY id DESC LIMIT 200) ORDER BY id DESC")?;
        let v: Vec<Recording> = s
            .query_map([], |r| Ok(Recording { id: r.get(0)?, name: r.get(1)?, freq: r.get(2)?, mode: r.get(3)?, start: r.get(4)?, end: r.get(5)?, status: r.get(6)?, files: vec![], raw: false, working: false, noise: vec![], keep: r.get(7)?, expires: None }))?
            .collect::<Result<_, _>>()?;
        let working = *self.working.lock().unwrap();
        drop(s);
        drop(c);
        let days = Settings::load(&app.db).empty_days as i64;
        Ok(v.into_iter()
            .map(|r| {
                let dir = self.folder(r.id);
                let expires = (days > 0 && !r.keep && r.status != "running" && !useful(&r.status, &dir)).then_some(r.end + days * DAY_MS);
                Recording { files: files(&dir), raw: r.status != "running" && dir.join(reception::RAW).exists(), working: working == Some(r.id), noise: noise(&dir), expires, ..r }
            })
            .collect())
    }
    /// Keep a recording for good, or no longer.
    pub fn keep(&self, app: &App, id: i64, keep: bool) -> Result<()> {
        ensure!(app.db.conn().execute("UPDATE recordings SET keep=?2 WHERE id=?1", params![id, keep])? == 1, "there is no such recording");
        Ok(())
    }
    /// Delete what brought nothing and is old enough.
    fn clean(&self, app: &App, now: i64) -> Result<usize> {
        let old: Vec<i64> = self.recordings(app)?.iter().filter(|r| !r.working && r.expires.is_some_and(|t| t <= now)).map(|r| r.id).collect();
        for id in &old {
            self.delete(app, *id)?;
        }
        Ok(old.len())
    }
    pub fn folder(&self, id: i64) -> PathBuf {
        self.dir.join("recordings").join(id.to_string())
    }
    /// Path of a file inside a recording; nothing outside its folder can be reached.
    pub fn file(&self, id: i64, name: &str) -> Option<PathBuf> {
        let dir = self.folder(id);
        files(&dir).iter().any(|f| f == name).then(|| dir.join(name))
    }
    pub fn delete(&self, app: &App, id: i64) -> Result<()> {
        {
            let c = app.db.conn();
            let kept = c.query_row("SELECT keep FROM recordings WHERE id=?", [id], |r| r.get::<_, bool>(0)).optional()?;
            ensure!(kept != Some(true), "this recording is kept for good");
            c.execute("DELETE FROM recordings WHERE id=?", [id])?;
        }
        let d = self.folder(id);
        if d.exists() {
            std::fs::remove_dir_all(d)?;
        }
        Ok(())
    }

    /// Which decoder records a satellite.
    pub fn records(&self, satellite: u32) -> Option<String> {
        self.satellites.iter().find(|s| s.id == satellite).map(|s| s.record.clone())
    }
    /// Decode a stored signal again, in the background.
    pub fn again(&self, app: &Arc<App>, id: i64) -> Result<()> {
        let dir = self.folder(id);
        ensure!(dir.join(reception::RAW).exists(), "the signal is no longer stored");
        let freq: f64 = app.db.conn().query_row("SELECT freq FROM recordings WHERE id=? AND status<>'running'", [id], |r| r.get(0))?;
        let record = self.satellites.iter().find(|s| s.freq == freq && s.record != "audio").context("no decoder for this recording")?;
        let m = app.decoders.manifest(&record.record).context("the decoder is not installed")?;
        {
            let mut w = self.working.lock().unwrap();
            ensure!(w.is_none(), "another recording is being decoded again");
            *w = Some(id);
        }
        let app = app.clone();
        tokio::spawn(async move {
            if let Err(e) = runner::decode_again(&m, &dir).await {
                tracing::warn!("recording {id}: {e:#}");
            }
            examine(&app.planner.plugins, &dir).await;
            if pictures(&dir) {
                let c = app.db.conn();
                let _ = c.execute("UPDATE recordings SET status='done' WHERE id=?", [id]);
                let _ = c.execute("UPDATE receptions SET picture=1 WHERE recording=?1 AND start=(SELECT start FROM recordings WHERE id=?1)", [id]);
            }
            *app.planner.working.lock().unwrap() = None;
        });
        Ok(())
    }
    /// For other programs on this computer that want to stay out of the way.
    fn announce(&self, next: Option<(i64, i64)>) {
        let text = next.map(|(a, b)| format!("{a} {b}\n")).unwrap_or_default();
        if let Err(e) = std::fs::write(self.dir.join("next-recording"), text) {
            tracing::warn!("next-recording: {e}");
        }
    }

    async fn predict(&self, app: &App) {
        let s = Settings::load(&app.db);
        let mut v = vec![];
        if let Some(station) = s.lat.zip(s.lon) {
            let tle = satellites::orbital_data(&self.dir.join("orbits"), s.satellites).await;
            let now = now_ms();
            let mut epoch = None;
            for sat in &self.satellites {
                if let Some(o) = satellites::find(&tle, sat.id) {
                    epoch = epoch.max(Some(o.epoch()));
                    v.extend(o.passes(station, now - 20 * 60_000, now + 2 * DAY_MS).into_iter().filter(|p| p.elevation >= 5.0).map(|p| (sat.clone(), p)));
                }
            }
            *self.epoch.lock().unwrap() = epoch;
        }
        *self.passes.lock().unwrap() = v;
    }
}

/// Pictures that show nothing, as found out by the helper.
fn noise(dir: &Path) -> Vec<String> {
    std::fs::read(dir.join("pictures.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}
/// Find out which pictures show something. Without the helper all of them count.
async fn examine(plugins: &Path, dir: &Path) {
    if !files(dir).iter().any(|f| f.ends_with(".png")) {
        return;
    }
    let run = tokio::process::Command::new("python3").arg(plugins.join("helpers/pictures.py")).arg(dir).kill_on_drop(true).output();
    match tokio::time::timeout(Duration::from_secs(300), run).await {
        Ok(Ok(o)) if o.status.success() => {}
        Ok(Ok(o)) => tracing::warn!("pictures of {}: {}", dir.display(), String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or_default()),
        Ok(Err(e)) => tracing::warn!("pictures of {}: {e}", dir.display()),
        Err(_) => tracing::warn!("pictures of {}: took too long", dir.display()),
    }
}
/// Recordings from before there was a check.
async fn examine_old(app: &App) {
    let ids: Vec<i64> = app.planner.recordings(app).unwrap_or_default().iter().filter(|r| r.status != "running").map(|r| r.id).collect();
    for id in ids {
        let dir = app.planner.folder(id);
        if dir.join("pictures.json").exists() {
            continue;
        }
        examine(&app.planner.plugins, &dir).await;
        if !noise(&dir).is_empty() && !pictures(&dir) {
            let c = app.db.conn();
            let _ = c.execute("UPDATE recordings SET status='noise' WHERE id=? AND status='done'", [id]);
            let _ = c.execute("UPDATE receptions SET picture=0 WHERE recording=?1 AND start=(SELECT start FROM recordings WHERE id=?1)", [id]);
        }
    }
}
fn pictures(dir: &Path) -> bool {
    let noise = noise(dir);
    files(dir).iter().filter(|f| !noise.contains(f)).any(|f| (f.ends_with(".png") || f.ends_with(".jpg")) && dir.join(f).metadata().is_ok_and(|m| m.len() > 0))
}
/// Was there a result somebody may want to see or hear?
fn useful(status: &str, dir: &Path) -> bool {
    let full = |f: &String| dir.join(f).metadata().is_ok_and(|m| m.len() > 0);
    !matches!(status, "empty" | "noise") && files(dir).iter().any(|f| (f.ends_with(".png") || f.ends_with(".jpg") || f.ends_with(".ogg") || f.ends_with("telemetry.txt")) && full(f))
}
/// Useful results in a recording folder, best first.
fn files(dir: &Path) -> Vec<String> {
    fn walk(base: &Path, dir: &Path, depth: u32, out: &mut Vec<(u64, String)>) {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let (p, Ok(m)) = (e.path(), e.metadata()) else { continue };
            if m.is_dir() && depth < 4 {
                walk(base, &p, depth + 1, out);
            } else if m.is_file() && p.extension().and_then(|e| e.to_str()).is_some_and(|e| ["png", "jpg", "ogg", "cadu", "txt"].contains(&e)) {
                if let Ok(r) = p.strip_prefix(base) {
                    out.push((m.len(), r.to_string_lossy().into_owned()));
                }
            }
        }
    }
    let mut v = vec![];
    walk(dir, dir, 0, &mut v);
    v.sort_by(|a, b| b.0.cmp(&a.0));
    v.truncate(40);
    v.into_iter().map(|f| f.1).collect()
}

pub fn start(app: Arc<App>) {
    let old = app.clone();
    tokio::spawn(async move { examine_old(&old).await });
    tokio::spawn(async move {
        let mut warned: HashSet<String> = HashSet::new();
        let (mut predicted, mut basis) = (0, (None, None, false));
        let (mut announced, mut cleaned) = (None, 0);
        // Where the receiver was, and when somebody last used it.
        let (mut center, mut used) = (None, 0);
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let now = now_ms();
            if now - cleaned > 3_600_000 {
                cleaned = now;
                match app.planner.clean(&app, now) {
                    Ok(0) => {}
                    Ok(n) => tracing::info!("{n} recordings without a result deleted"),
                    Err(e) => tracing::warn!("cleaning recordings: {e:#}"),
                }
            }
            let s = Settings::load(&app.db);
            if now - predicted > 3_600_000 || basis != (s.lat, s.lon, s.satellites) {
                predicted = now;
                basis = (s.lat, s.lon, s.satellites);
                app.planner.predict(&app).await;
            }
            let jobs = match app.planner.upcoming(&app) {
                Ok(v) => v,
                Err(e) => {
                    tracing::warn!("planner: {e:#}");
                    continue;
                }
            };
            let here = app.edge.status().borrow().device.tuning.center;
            if here != center || app.decoders.anybody() || listener::searching() || crate::compare::BUSY.load(std::sync::atomic::Ordering::Relaxed) || app.balloons.busy() {
                (center, used) = (here, now);
            }
            let next = jobs.iter().find(|j| j.auto && !j.soft).map(|j| (j.start, j.end));
            if announced != Some(next) {
                app.planner.announce(next);
                announced = Some(next);
            }
            for j in jobs.into_iter().filter(|j| j.auto && j.start - now < WARN_MS) {
                let retune = !inside(&app, &j);
                if j.soft && (j.start > now || j.end - now < SHORTEST_MS.min(j.whole - j.start) || now - used < CALM_MS) {
                    continue;
                }
                if j.start > now {
                    if warned.insert(j.key.clone()) {
                        let _ = app.planner.notices.send(Notice { phase: "soon", job: j, retune });
                    }
                    continue;
                }
                let moved = if j.record == DECODE { visit(&app, j, retune).await } else { run(&app, j, retune).await };
                // Somebody took the receiver, maybe back to where it was before, which would look as if nobody had touched it.
                if moved {
                    used = now_ms();
                }
                // Whatever overlapped is looked at again with a fresh clock.
                break;
            }
        }
    });
}

fn inside(app: &App, j: &Job) -> bool {
    let st = app.edge.status().borrow().clone();
    let half = if j.record == DECODE { 50_000.0 } else if j.record == "audio" { Mode::parse(&j.mode).map_or(0.0, |m| m.passband().1.abs().max(m.passband().0.abs())) } else { 75_000.0 };
    (j.freq - st.device.tuning.center.unwrap_or(0.0)).abs() + half <= st.device.usable_bandwidth / 2.0
}

/// Tells whether somebody has moved the receiver away, see `finish`.
async fn run(app: &Arc<App>, j: Job, retune: bool) -> bool {
    tracing::info!("recording '{}' on {} Hz", j.name, j.freq);
    let before = app.edge.status().borrow().device.tuning.clone();
    let id = {
        let c = app.db.conn();
        let r = c.execute("INSERT INTO recordings(name,freq,mode,start,end,status) VALUES (?,?,?,?,?,'running')", params![j.name, j.freq, j.mode, now_ms(), j.end]);
        if let Err(e) = r {
            tracing::error!("planner: {e}");
            app.planner.skip(&j.key);
            return false;
        }
        c.last_insert_rowid()
    };
    app.planner.busy.send_replace(Some(j.clone()));
    if !j.soft {
        let _ = app.planner.notices.send(Notice { phase: "start", job: j.clone(), retune });
    }
    if retune {
        let st = app.edge.status().borrow().device.clone();
        app.edge.tune(station::plan(&Settings::load(&app.db), &st, j.freq));
    }
    let dir = app.planner.folder(id);
    let (mut found, mut again) = (false, false);
    let r = async {
        std::fs::create_dir_all(&dir)?;
        if j.record == "audio" { audio(app, &j, &dir).await.map(|_| found = true) } else { (found, again) = decoder(app, &j, id, &dir).await?; Ok(()) }
    }
    .await;
    // The entry is cleared early when somebody stops the recording.
    let stopped = app.planner.busy.send_replace(None).is_none();
    let status = match &r {
        Err(e) => {
            tracing::warn!("recording '{}': {e:#}", j.name);
            format!("failed: {e:#}")
        }
        Ok(()) if stopped => "stopped".into(),
        Ok(()) if !found && !noise(&dir).is_empty() => "noise".into(),
        Ok(()) if !found => "empty".into(),
        Ok(()) => "done".into(),
    };
    let _ = app.db.conn().execute("UPDATE recordings SET status=?, end=? WHERE id=?", params![status, now_ms(), id]);
    if again {
        if let Err(e) = app.planner.again(app, id) {
            tracing::warn!("recording '{}': {e:#}", j.name);
        }
    }
    finish(app, j, retune, before, stopped || r.is_err())
}

/// Bring the receiver to a frequency for a while, so that its decoders work.
async fn visit(app: &Arc<App>, j: Job, retune: bool) -> bool {
    tracing::info!("decoding '{}' on {} Hz", j.name, j.freq);
    let before = app.edge.status().borrow().device.tuning.clone();
    app.planner.busy.send_replace(Some(j.clone()));
    if !j.soft {
        let _ = app.planner.notices.send(Notice { phase: "start", job: j.clone(), retune });
    }
    if retune {
        let st = app.edge.status().borrow().device.clone();
        app.edge.tune(station::plan(&Settings::load(&app.db), &st, j.freq));
    }
    if crate::balloons::concerns(j.freq) {
        tokio::select! { _ = over(app, &j) => {}, _ = crate::balloons::accompany(app, &j.key) => {} }
    } else {
        over(app, &j).await;
    }
    let stopped = app.planner.busy.send_replace(None).is_none();
    finish(app, j, retune, before, stopped)
}
/// Give the receiver back the way it was, unless a person has it by now. Tells whether something soft was moved away.
fn finish(app: &App, j: Job, retune: bool, before: Tuning, done: bool) -> bool {
    let moved = j.soft && !inside(app, &j);
    // What more important things interrupt goes on afterwards.
    if done || now_ms() > j.whole - SHORTEST_MS {
        app.planner.skip(&j.key);
    }
    let taken = app.planner.taken.lock().unwrap().take().is_some_and(|k| k == j.key);
    if retune && !taken && !(j.soft && (app.decoders.anybody() || listener::searching() || moved)) {
        app.edge.tune(Tuning { options: None, ..before });
    }
    if !j.soft {
        let _ = app.planner.notices.send(Notice { phase: "end", job: j, retune });
    }
    moved
}
/// For soft jobs: resolves when somebody has moved the receiver away.
async fn displaced(app: &App, j: &Job) {
    if !j.soft {
        return std::future::pending().await;
    }
    let (mut there, mut waited) = (false, 0);
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let here = inside(app, j);
        waited += 1;
        if !here && (there || waited > 20) {
            return;
        }
        there |= here;
    }
}

/// Resolves when the recording time is over or somebody stopped it.
async fn over(app: &App, j: &Job) {
    let mut b = app.planner.busy.subscribe();
    let left = Duration::from_millis((j.end - now_ms()).max(0) as u64);
    tokio::select! {
        _ = tokio::time::sleep(left) => {}
        _ = b.wait_for(|b| b.is_none()) => {}
        _ = displaced(app, j) => {}
    }
}

type Moving = Box<dyn Fn(i64) -> f64 + Send + Sync>;
/// The frequency of a satellite as it is heard here: up to 10 kHz off and changing during the pass.
async fn moving(app: &App, j: &Job) -> Option<Moving> {
    let s = Settings::load(&app.db);
    let (id, station, freq) = (j.satellite?, s.lat.zip(s.lon)?, j.freq);
    let o = satellites::find(&satellites::orbital_data(&app.planner.dir.join("orbits"), false).await, id)?;
    Some(Box::new(move |t| freq * o.doppler(station, t)))
}

async fn audio(app: &App, j: &Job, dir: &Path) -> Result<()> {
    let mode = Mode::parse(&j.mode).context("unknown mode")?;
    let ((low, high), o) = (mode.passband(), mode.offset());
    let mut ch = app.edge.channel(j.freq + o, mode.iq_rate(), low - o, high - o);
    let moving = moving(app, j).await;
    let mut step = tokio::time::interval(Duration::from_secs(1));
    let mut demod = Demodulator::new(mode, low, high);
    let mut out = OggOpus::new(&dir.join("audio.ogg"), mode)?;
    let mut pcm = vec![];
    let end = over(app, j);
    tokio::pin!(end);
    loop {
        tokio::select! {
            _ = &mut end => break,
            _ = step.tick(), if moving.is_some() => if let Some(f) = &moving {
                ch.set(f(now_ms()) + o, low - o, high - o);
            },
            m = ch.rx.recv() => match m {
                Some(ChannelMsg::Iq(q)) => {
                    let iq: Vec<C32> = runner::to_complex(&q);
                    demod.process(&iq, &mut pcm);
                    out.write(&mut pcm)?;
                }
                Some(_) => {}
                None => bail!("the channel was closed"),
            }
        }
    }
    let n = out.finish()?;
    ensure!(n > 0, "no samples arrived");
    Ok(())
}

/// Returns whether something was received and whether the stored signal deserves another attempt.
async fn decoder(app: &App, j: &Job, id: i64, dir: &Path) -> Result<(bool, bool)> {
    /// Below this there is nothing to be found in the noise.
    const WORTH_DB: f64 = 2.0;
    let m = app.decoders.manifest(&j.record).with_context(|| format!("decoder '{}' is not installed", j.record))?;
    let mut tap = reception::Tap { meter: m.signal.clone().map(|s| reception::Meter::new(m.input.rate, s)), raw: None };
    if !m.again.is_empty() {
        let bytes = (j.end - now_ms()).max(0) as u64 / 1000 * m.input.rate as u64 * 4;
        if reception::make_room(&app.planner.dir.join("recordings"), bytes) {
            tap.raw = reception::Raw::new(&dir.join(reception::RAW)).inspect_err(|e| tracing::warn!("raw data: {e:#}")).ok();
        } else {
            tracing::warn!("too little space, the signal of '{}' is not stored", j.name);
        }
    }
    let start = now_ms();
    let moving = if m.doppler { moving(app, j).await } else { None };
    let to = runner::Target { freq: j.freq, satellite: j.satellite, moving: moving.as_deref() };
    let raw = tap.raw.is_some();
    let r = tokio::time::timeout(Duration::from_secs(3600), runner::record(&m, to, dir, &app.edge, &app.events, &mut tap, over(app, j))).await.context("processing took too long").and_then(|r| r);
    let mut again = false;
    if let (Some(meter), Some(signal), Some(pass), Some(satellite)) = (&tap.meter, &m.signal, &j.pass, j.satellite) {
        let s = Settings::load(&app.db);
        let tle = satellites::orbital_data(&app.planner.dir.join("orbits"), false).await;
        // Strength that came from the ground is shown, but not counted.
        let ground = moving.as_ref().map(|f| meter.ground(&|t| f(t) - j.freq)).unwrap_or_default();
        let sky: Vec<(i64, f32)> = meter.points.iter().enumerate().map(|(i, p)| if ground.get(i) == Some(&true) { (p.0, p.1.min(0.0)) } else { *p }).collect();
        let best = reception::best(&sky, signal.packets);
        let carrier = moving.as_ref().is_some_and(|f| meter.carrier(&|t| f(t) - j.freq));
        let bytes = signal.file.as_ref().and_then(|f| dir.join(f).metadata().ok()).map_or(0, |f| f.len());
        examine(&app.planner.plugins, dir).await;
        let picture = pictures(dir) || r.as_ref().is_ok_and(|n| *n > 0);
        // The same start as in the list of recordings connects the two.
        let begin = app.db.conn().query_row("SELECT start FROM recordings WHERE id=?", [id], |r| r.get(0)).unwrap_or(start);
        let v = Reception {
            recording: id, satellite, name: j.name.clone(), start: begin, antenna: app.edge.status().borrow().device.tuning.antenna.clone(), elevation: pass.elevation, best,
            locked: if signal.file_rate > 0.0 { (bytes as f64 / signal.file_rate) as i64 } else { 0 },
            picture, carrier, record: None, curve: reception::curve(&meter.points, &ground, begin, satellites::find(&tle, satellite).as_ref(), s.lat.zip(s.lon)),
        };
        if let Err(e) = reception::save(app, &v) {
            tracing::warn!("{e:#}");
        }
        // Another attempt finds nothing in a carrier.
        again = raw && !picture && !carrier && best >= WORTH_DB;
    }
    r.map(|n| (n > 0 || pictures(dir), again))
}

/// Minimal Ogg Opus writer.
struct OggOpus {
    w: ogg::PacketWriter<'static, std::io::BufWriter<std::fs::File>>,
    enc: opus::Encoder,
    frame: usize,
    granule: u64,
    held: Option<Vec<u8>>,
}
impl OggOpus {
    const SERIAL: u32 = 1;
    fn new(path: &Path, mode: Mode) -> Result<Self> {
        let mut enc = listener::encoder(mode)?;
        let skip = enc.get_lookahead()? as u64 * 48_000 / mode.audio_rate() as u64;
        let mut w = ogg::PacketWriter::new(std::io::BufWriter::new(std::fs::File::create(path)?));
        let mut head = b"OpusHead\x01".to_vec();
        head.push(mode.channels() as u8);
        head.extend((skip as u16).to_le_bytes());
        head.extend(mode.audio_rate().to_le_bytes());
        head.extend([0, 0, 0]);
        w.write_packet(head, Self::SERIAL, ogg::PacketWriteEndInfo::EndPage, 0)?;
        let mut tags = b"OpusTags".to_vec();
        tags.extend(9u32.to_le_bytes());
        tags.extend(b"SDRdeck");
        tags.extend(0u32.to_le_bytes());
        w.write_packet(tags, Self::SERIAL, ogg::PacketWriteEndInfo::EndPage, 0)?;
        Ok(Self { w, enc, frame: mode.audio_rate() as usize / 50 * mode.channels(), granule: skip, held: None })
    }
    fn write(&mut self, pcm: &mut Vec<f32>) -> Result<()> {
        while pcm.len() >= self.frame {
            let x: Vec<f32> = pcm.drain(..self.frame).map(|v| v.clamp(-1.0, 1.0)).collect();
            let p = self.enc.encode_vec_float(&x, 1500)?;
            // The last packet has to carry the end mark, so one packet is always held back.
            if let Some(h) = self.held.replace(p) {
                let page = if self.granule / 960 % 50 == 0 { ogg::PacketWriteEndInfo::EndPage } else { ogg::PacketWriteEndInfo::NormalPacket };
                self.w.write_packet(h, Self::SERIAL, page, self.granule)?;
            }
            self.granule += 960;
        }
        Ok(())
    }
    fn finish(mut self) -> Result<u64> {
        if let Some(h) = self.held.take() {
            self.w.write_packet(h, Self::SERIAL, ogg::PacketWriteEndInfo::EndStream, self.granule)?;
        }
        std::io::Write::flush(self.w.inner_mut())?;
        Ok(self.granule / 960)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan(repeat: Repeat) -> Plan {
        Plan { id: 1, name: "x".into(), freq: 1e6, mode: "am".into(), start: 1_000_000, minutes: 10, repeat, every: 0 }
    }
    #[test]
    fn next_run() {
        let len = 600_000;
        assert_eq!(plan(Repeat::Once).next(1_000_000 + len), None);
        assert_eq!(plan(Repeat::Once).next(1_100_000), Some((1_000_000, 1_600_000)));
        let d = plan(Repeat::Daily);
        assert_eq!(d.next(0).unwrap().0, 1_000_000, "never before the first run");
        assert_eq!(d.next(1_100_000).unwrap().0, 1_000_000, "still running");
        assert_eq!(d.next(1_000_000 + len).unwrap().0, 1_000_000 + DAY_MS);
        assert_eq!(plan(Repeat::Weekly).next(1_000_000 + DAY_MS).unwrap().0, 1_000_000 + 7 * DAY_MS);
    }
    #[test]
    fn time_a_plan_takes() {
        let (len, none) = (600_000, HashMap::new());
        let d = plan(Repeat::Daily);
        for day in 0..3 {
            let s = 1_000_000 + day * DAY_MS;
            assert_eq!(d.runs(s - 60_000, s + 1, &none), [(s, s + len)], "the end of the pass overlaps");
            assert_eq!(d.runs(s + len - 1, s + len + 60_000, &none), [(s, s + len)], "the beginning of the pass overlaps");
            assert!(d.runs(s - 60_000, s, &none).is_empty() && d.runs(s + len, s + len + 60_000, &none).is_empty(), "only touching");
        }
        let s = 1_000_000 + DAY_MS;
        let left_out = HashMap::from([(format!("plan-1-{s}"), 0)]);
        assert!(d.runs(s, s + len, &left_out).is_empty() && !d.runs(1_000_000, 1_000_000 + len, &left_out).is_empty());
        let stopped = HashMap::from([(format!("plan-1-{s}"), s + 60_000)]);
        assert_eq!(d.runs(s, s + len, &stopped), [(s, s + 60_000)], "what ran counts until it ended");
        let p = Plan { every: 20, ..plan(Repeat::Interval) };
        assert_eq!(p.runs(1_000_000, 1_000_000 + 3 * len, &none).len(), 2);
    }
    #[test]
    fn lines_for_satellites() {
        let sat = |id, name: &str, small| Satellite { id, name: name.into(), freq: 1e8, mode: "nfm".into(), record: "audio".into(), small };
        let (m, c) = (sat(59051, "Meteor-M2-4", false), sat(43880, "UWE-4", true));
        assert!(fits("sat:meteor:55", &m, 55.0, 20.0) && !fits("sat:meteor:55", &m, 54.9, 20.0) && !fits("sat:meteor:55", &c, 80.0, 20.0));
        assert!(fits("sat:small:70", &c, 71.0, 20.0) && fits("sat:43880:10", &c, 11.0, 20.0) && !fits("sat:43880:10", &m, 11.0, 20.0));
        assert!(fits(SATELLITES, &c, 20.0, 20.0) && !fits(SATELLITES, &c, 19.0, 20.0));
        for bad in ["sat:meteor:91", "sat:meteor:-1", "sat:x:5", "sat:meteor", "sat:meteor:05", "sat:+5:5"] {
            assert_eq!(sky_line(bad), None, "{bad}");
        }
        let r = ranking(&["sat:meteor:55".into(), "sat:x:1".into(), LISTENERS.into(), "sat:small:20".into()], &[]);
        assert_eq!(r, ["sat:meteor:55", SATELLITES, LISTENERS, "sat:small:20"]);
    }
    #[test]
    fn most_of_a_pass() {
        let p = Pass { start: 0, end: 1000, top: 500, elevation: 50.0, azimuth: [0.0; 3] };
        let t = |v: &[(i64, i64)]| enough(&p, &v.iter().map(|x| (x.0, x.1, String::new())).collect::<Vec<_>>());
        assert_eq!(t(&[]), Some((0, 1000)));
        assert_eq!(t(&[(-500, 100), (900, 1500)]), Some((100, 900)));
        assert_eq!(t(&[(-500, 300)]), None, "too little is left");
        assert_eq!(t(&[(450, 550)]), None, "the highest point is missing");
        assert_eq!(t(&[(1000, 2000), (-5, 0)]), Some((0, 1000)), "only touching");
    }
    #[test]
    fn plans_all_day_long() {
        let p = Plan { every: 60, ..plan(Repeat::Interval) };
        assert_eq!(p.next(1_000_000 + 600_000), Some((4_600_000, 5_200_000)));
        assert!(p.check().is_ok() && Plan { mode: DECODE.into(), ..p.clone() }.check().is_ok());
        assert!(Plan { every: 5, ..p.clone() }.check().is_err() && Plan { every: 0, ..p }.check().is_err());
    }
    #[test]
    fn order_of_importance() {
        let mk = |id, repeat| Plan { id, every: 60, ..plan(repeat) };
        let plans = [mk(1, Repeat::Interval), mk(2, Repeat::Daily), mk(3, Repeat::Once)];
        let r = |v: &[&str]| ranking(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>(), &plans);
        assert_eq!(r(&[]), ["plan-3", "plan-2", SATELLITES, LISTENERS, "plan-1"]);
        // The chosen order stays; new entries come to their usual place, deleted ones go.
        assert_eq!(r(&["plan-1", LISTENERS, "plan-9", "plan-1", "plan-2"]), ["plan-3", SATELLITES, "plan-1", LISTENERS, "plan-2"]);
    }
    #[test]
    fn room_between_more_important_things() {
        let m = 60_000;
        assert_eq!(gap(0, 30 * m, &[]), Some((0, 30 * m)));
        assert_eq!(gap(0, 30 * m, &[(10 * m, 20 * m)]), Some((0, 10 * m)));
        assert_eq!(gap(0, 30 * m, &[(m, 20 * m), (5 * m, 21 * m)]), Some((21 * m, 30 * m)), "one minute is too short");
        assert_eq!(gap(0, 30 * m, &[(-m, 29 * m)]), None);
        assert_eq!(gap(0, m, &[]), Some((0, m)), "short ones by themselves are fine");
    }
    #[test]
    fn what_counts_as_a_result() {
        let d = std::env::temp_dir().join(format!("sdrdeck-useful-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("log.txt"), "x").unwrap();
        std::fs::write(d.join("telemetry.txt"), "").unwrap();
        assert!(!useful("done", &d), "a log and an empty file are no result");
        std::fs::write(d.join("telemetry.txt"), "x").unwrap();
        assert!(useful("done", &d) && useful("stopped", &d) && !useful("noise", &d) && !useful("empty", &d));
        std::fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn recording_is_a_valid_ogg_file() {
        let d = std::env::temp_dir().join(format!("sdrdeck-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut o = OggOpus::new(&d.join("a.ogg"), Mode::Nfm).unwrap();
        o.write(&mut vec![0.1; 24_000 * 3]).unwrap();
        o.finish().unwrap();
        let mut r = ogg::PacketReader::new(std::fs::File::open(d.join("a.ogg")).unwrap());
        let (mut n, mut last) = (0, 0);
        while let Some(p) = r.read_packet().unwrap() {
            n += 1;
            last = p.absgp_page();
            assert_eq!(p.last_in_stream(), n == 152);
        }
        assert_eq!(n, 152, "two headers and 3 seconds of 20 ms packets");
        assert!((144_000..145_000).contains(&last), "{last}");
        assert_eq!(files(&d), ["a.ogg"]);
        std::fs::remove_dir_all(d).unwrap();
    }
}
