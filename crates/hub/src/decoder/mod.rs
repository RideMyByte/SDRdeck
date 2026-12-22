//! Decoder plugins: manifests, process supervision and output parsing.
pub mod adsb;
pub mod ais;
pub mod aprs;
pub mod hunt;
pub mod manifest;
pub mod parse;
pub mod runner;

use crate::{db::Db, edge::EdgeLink, events::Events, station::Settings};
use anyhow::{ensure, Context, Result};
use manifest::{Class, Manifest};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

#[derive(Clone, Debug, Default, Serialize)]
pub struct Health {
    pub running: bool,
    pub restarts: u32,
    pub lines: u64,
    pub events: u64,
    pub last_event: Option<i64>,
    pub last_text: Option<String>,
    /// Power in the channel in dBFS.
    pub level: Option<f32>,
    pub error: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Active {
    pub decoder: String,
    pub name: String,
    pub freq: f64,
    /// Limits of the decoded range in Hz.
    pub low: f64,
    pub high: f64,
    /// Started by a listener instead of automatically.
    pub manual: bool,
    /// Switched off by an administrator until the hub restarts.
    pub paused: bool,
    #[serde(flatten)]
    pub health: Health,
}
#[derive(Clone, Debug, Serialize)]
pub struct Info {
    #[serde(flatten)]
    pub manifest: Manifest,
    /// The program is installed.
    pub available: bool,
    pub enabled: bool,
}

type Key = (String, i64);
struct Task {
    handle: tokio::task::JoinHandle<()>,
    health: Arc<Mutex<Health>>,
}
impl Drop for Task {
    fn drop(&mut self) {
        // The child process is killed when the task is dropped.
        self.handle.abort();
    }
}
/// More processes than this would only slow each other down on small computers.
const MAX_TASKS: usize = 32;
const MAX_MANUAL: usize = 6;
const CALM: Duration = Duration::from_millis(2500);

/// Changes made by hand on top of the automatic choice. They end with the hub.
#[derive(Default)]
struct Wishes {
    manual: Vec<Key>,
    paused: HashSet<Key>,
    /// What each listener hears: mode and frequency.
    heard: HashMap<u64, (String, i64)>,
    /// Short visits to find out names.
    survey: Vec<Key>,
    /// Signals that decoders found by themselves.
    hunts: HashMap<String, hunt::Places>,
}

struct Inner {
    manifests: Vec<Arc<Manifest>>,
    tasks: Mutex<HashMap<Key, Task>>,
    wishes: Mutex<Wishes>,
    changed: Notify,
    edge: EdgeLink,
    events: Events,
    db: Db,
}
#[derive(Clone)]
pub struct Decoders(Arc<Inner>);

fn installed(program: &str) -> bool {
    program.contains('/') && Path::new(program).exists()
        || std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(program).is_file()))
}
/// A program or file that a decoder needs.
pub fn present(p: &str) -> bool {
    installed(p) || Path::new(p).exists()
}
fn available(m: &Manifest) -> bool {
    installed(&m.command[0]) && m.needs.iter().all(|p| Path::new(p).exists())
}
fn enabled(m: &Manifest, s: &Settings) -> bool {
    match m.class {
        Class::Public | Class::Amateur => !s.disabled.contains(&m.id),
        // Reception may be restricted by law, so this needs an explicit decision.
        Class::Other => s.enabled_other.contains(&m.id),
    }
}

fn fits(m: &Manifest, f: f64, center: f64, usable: f64) -> bool {
    [m.input.low, m.input.high].iter().all(|e| (f + e - center).abs() <= usable / 2.0)
}

impl Decoders {
    /// `own` holds the station's own decoders next to the shipped ones in `dir`.
    pub fn start(dir: &Path, own: &Path, edge: EdgeLink, events: Events, db: Db) -> Result<Self> {
        let d = Self(Arc::new(Inner {
            manifests: manifest::load_own(own, dir, manifest::load_dir(dir)?)?.into_iter().map(Arc::new).collect(),
            tasks: Default::default(),
            wishes: Default::default(),
            changed: Notify::new(),
            edge,
            events,
            db,
        }));
        tokio::spawn(d.clone().supervise());
        Ok(d)
    }
    /// An installed decoder by its id.
    pub fn manifest(&self, id: &str) -> Option<Arc<Manifest>> {
        self.0.manifests.iter().find(|m| m.id == id && available(m)).cloned()
    }
    pub fn is_enabled(&self, m: &Manifest) -> bool {
        enabled(m, &Settings::load(&self.0.db))
    }
    /// Re-evaluate after settings were changed.
    pub fn refresh(&self) {
        self.0.changed.notify_one();
    }
    pub fn list(&self) -> Vec<Info> {
        let s = Settings::load(&self.0.db);
        self.0.manifests.iter().map(|m| Info { available: available(m), enabled: enabled(m, &s), manifest: (**m).clone() }).collect()
    }
    pub fn active(&self) -> Vec<Active> {
        let w = self.0.wishes.lock().unwrap();
        let entry = |k: &Key, health: Health, paused: bool| {
            let m = self.0.manifests.iter().find(|m| m.id == k.0)?;
            let f = k.1 as f64;
            Some(Active { decoder: k.0.clone(), name: m.name.clone(), freq: f, low: f + m.input.low, high: f + m.input.high, manual: w.manual.contains(k), paused, health })
        };
        let t = self.0.tasks.lock().unwrap();
        let mut v: Vec<_> = t.iter().filter_map(|(k, t)| entry(k, t.health.lock().unwrap().clone(), false)).collect();
        v.extend(w.paused.iter().filter(|k| !t.contains_key(k)).filter_map(|k| entry(k, Health::default(), true)));
        v.sort_by(|a, b| a.freq.total_cmp(&b.freq).then(a.decoder.cmp(&b.decoder)));
        v
    }
    /// Run a decoder on any frequency inside the received span.
    pub fn run(&self, id: &str, freq: f64) -> Result<()> {
        let m = self.manifest(id).context("this decoder is not installed")?;
        ensure!(enabled(&m, &Settings::load(&self.0.db)), "this decoder is switched off in the settings");
        ensure!(m.parser != "none", "this decoder only works for planned recordings");
        let f = if m.wide { freq - (m.input.low + m.input.high) / 2.0 } else { freq };
        let d = self.0.edge.status().borrow().device.clone();
        ensure!(m.input.rate <= d.tuning.rate.unwrap_or(0) && fits(&m, f, d.tuning.center.unwrap_or(0.0), d.usable_bandwidth), "outside the received range");
        let k = (m.id.clone(), f.round() as i64);
        {
            let mut w = self.0.wishes.lock().unwrap();
            let resumed = w.paused.remove(&k) && Settings::load(&self.0.db).auto_decode && m.frequencies.contains(&(k.1 as f64));
            if !resumed && !w.manual.contains(&k) && !self.0.tasks.lock().unwrap().contains_key(&k) {
                ensure!(w.manual.len() < MAX_MANUAL, "too many decoders were started by hand");
                w.manual.push(k);
            }
        }
        self.refresh();
        Ok(())
    }
    /// Tell which mode and frequency a listener hears, for decoders that follow them.
    pub fn follow(&self, listener: u64, heard: Option<(String, f64)>) {
        let heard = heard.map(|(m, f)| (m, f.round() as i64));
        let mut w = self.0.wishes.lock().unwrap();
        let old = match &heard {
            Some(h) => w.heard.insert(listener, h.clone()),
            None => w.heard.remove(&listener),
        };
        drop(w);
        if old != heard {
            self.refresh();
        }
    }
    /// Does anybody listen to something?
    pub fn anybody(&self) -> bool {
        !self.0.wishes.lock().unwrap().heard.is_empty()
    }
    /// Run a decoder on exactly these frequencies for a while, next to everything else.
    pub fn survey(&self, id: &str, freqs: Vec<i64>) {
        self.0.wishes.lock().unwrap().survey = freqs.into_iter().map(|f| (id.to_string(), f)).collect();
        self.refresh();
    }
    /// Does a decoder look for signals between these frequencies?
    pub fn hunting(&self, low: f64, high: f64) -> bool {
        let s = Settings::load(&self.0.db);
        s.auto_decode && self.0.manifests.iter().any(|m| m.hunt.as_ref().is_some_and(|h| h.within(low, high)) && enabled(m, &s) && available(m))
    }
    /// The signals that are there now, once per second.
    pub fn found(&self, signals: &[crate::signals::Signal], now: i64) {
        const LIVELY_MS: i64 = 120_000;
        let last: HashMap<Key, Option<i64>> = self.0.tasks.lock().unwrap().iter().map(|(k, t)| (k.clone(), t.health.lock().unwrap().last_event)).collect();
        let kind = |id: &str| self.0.manifests.iter().find(|m| m.id == id).map(|m| m.category.as_str());
        let mut changed = false;
        {
            let mut w = self.0.wishes.lock().unwrap();
            for m in &self.0.manifests {
                let Some(h) = &m.hunt else { continue };
                let taken: Vec<f64> = last.iter().filter(|(k, t)| k.0 != m.id && kind(&k.0) == Some(&m.category) && t.is_some_and(|t| now - t < LIVELY_MS)).map(|(k, _)| k.1 as f64).collect();
                changed |= w.hunts.entry(m.id.clone()).or_default().update(h, signals, &taken, |f| last.get(&(m.id.clone(), f)).copied().flatten(), now);
            }
        }
        if changed {
            self.refresh();
        }
    }
    /// Is this one running because somebody started it?
    pub fn is_manual(&self, id: &str, freq: f64) -> bool {
        self.0.wishes.lock().unwrap().manual.contains(&(id.into(), freq.round() as i64))
    }
    /// End a decoder that was started by hand, or pause an automatic one.
    pub fn stop(&self, id: &str, freq: f64) {
        let k = (id.to_string(), freq.round() as i64);
        {
            let mut w = self.0.wishes.lock().unwrap();
            let n = w.manual.len();
            w.manual.retain(|x| *x != k);
            if w.manual.len() == n && self.0.tasks.lock().unwrap().contains_key(&k) {
                w.paused.insert(k);
            }
        }
        self.refresh();
    }

    async fn supervise(self) {
        let mut status = self.0.edge.status();
        let mut cleanup = tokio::time::interval(Duration::from_secs(3600));
        let mut span = (0.0, 0.0, 0);
        // New decoders start once the receiver has stayed for a moment; a scan would only start and kill them.
        let (mut calm, mut waiting) = (tokio::time::Instant::now(), false);
        loop {
            tokio::select! {
                r = status.changed() => {
                    if r.is_err() { return }
                    let s = status.borrow_and_update();
                    let d = &s.device;
                    let now = if s.connected && d.running {
                        (d.tuning.center.unwrap_or(0.0), d.usable_bandwidth, d.tuning.rate.unwrap_or(0))
                    } else { (0.0, 0.0, 0) };
                    if now == span { continue }
                    span = now;
                    calm = tokio::time::Instant::now() + CALM;
                }
                _ = self.0.changed.notified() => {}
                _ = tokio::time::sleep_until(calm), if waiting => {}
                _ = cleanup.tick() => {
                    let e = self.0.events.clone();
                    let _ = tokio::task::spawn_blocking(move || e.cleanup()).await;
                }
            }
            waiting = tokio::time::Instant::now() < calm;
            self.reconcile(span, !waiting);
        }
    }

    fn reconcile(&self, (center, usable, rate): (f64, f64, u32), start: bool) {
        let s = Settings::load(&self.0.db);
        let mut want: HashMap<Key, (Arc<Manifest>, f64)> = HashMap::new();
        let mut w = self.0.wishes.lock().unwrap();
        if rate > 0 {
            let usable_now = |m: &Manifest, f: f64| enabled(m, &s) && available(m) && m.input.rate <= rate && fits(m, f, center, usable);
            // After a change of the band the choice made for the old one is over.
            w.manual.retain(|k| self.0.manifests.iter().any(|m| m.id == k.0 && usable_now(m, k.1 as f64)));
            w.paused.retain(|k| self.0.manifests.iter().any(|m| m.id == k.0 && fits(m, k.1 as f64, center, usable)));
            for k in &w.manual {
                if let Some(m) = self.0.manifests.iter().find(|m| m.id == k.0) {
                    want.insert(k.clone(), (m.clone(), k.1 as f64));
                }
            }
            for k in &w.survey {
                if let Some(m) = self.0.manifests.iter().find(|m| m.id == k.0 && usable_now(m, k.1 as f64)) {
                    want.insert(k.clone(), (m.clone(), k.1 as f64));
                }
            }
            for m in self.0.manifests.iter().filter(|m| s.auto_decode && m.hunt.is_some()) {
                for p in w.hunts.get(&m.id).iter().flat_map(|h| &h.now) {
                    let k = (m.id.clone(), p.freq);
                    if usable_now(m, p.freq as f64) && !w.paused.contains(&k) {
                        want.insert(k, (m.clone(), p.freq as f64));
                    }
                }
            }
            for (mode, f) in w.heard.values() {
                for m in self.0.manifests.iter().filter(|m| m.follow.as_ref() == Some(mode) && m.within.is_none_or(|(a, b)| (a..=b).contains(&(*f as f64))) && usable_now(m, *f as f64)) {
                    want.insert((m.id.clone(), *f), (m.clone(), *f as f64));
                }
            }
            for m in self.0.manifests.iter().filter(|_| s.auto_decode) {
                for &f in &m.frequencies {
                    let k = (m.id.clone(), f.round() as i64);
                    if usable_now(m, f) && !w.paused.contains(&k) && want.len() < MAX_TASKS {
                        want.insert(k, (m.clone(), f));
                    }
                }
            }
        }
        drop(w);
        let mut t = self.0.tasks.lock().unwrap();
        t.retain(|k, t| want.contains_key(k) && !t.handle.is_finished());
        for (k, (m, f)) in want.into_iter().filter(|_| start) {
            if t.contains_key(&k) {
                continue;
            }
            let health = Arc::new(Mutex::new(Health::default()));
            let station = s.lat.zip(s.lon);
            let handle = tokio::spawn(runner::run(m, f, station, self.0.edge.clone(), self.0.events.clone(), health.clone()));
            t.insert(k, Task { handle, health });
        }
    }
}
