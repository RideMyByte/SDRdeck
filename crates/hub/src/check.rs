//! Does every decoder still receive something? A decoder that fails silently looks just like a quiet band.
use crate::{decoder::manifest::Class, events::Event, now_ms, App, Shared};
use anyhow::Result;
use rusqlite::params;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

/// Above this the receiver is close to its limit, in dBFS.
const HOT: f32 = -1.0;

/// Number of messages, time of the first and the last one, frequency of the last.
type Fresh = (i64, i64, i64, Option<f64>);
#[derive(Default)]
pub struct Check {
    /// What came in since the last time it was stored.
    fresh: Mutex<HashMap<String, Fresh>>,
    hot: Mutex<VecDeque<Hot>>,
}
/// A time during which the receiver was overloaded.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Hot {
    pub from: i64,
    pub to: i64,
    pub center: f64,
    pub antenna: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Row {
    pub id: String,
    pub name: String,
    pub class: Class,
    pub state: State,
    pub first: Option<i64>,
    pub last: Option<i64>,
    pub count: i64,
    /// Frequency of the last message.
    pub freq: Option<f64>,
    /// Minutes of listening in total and since the last message.
    pub minutes: i64,
    pub quiet: i64,
    /// Error message or name of what is missing.
    pub note: Option<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Error,
    /// The program writes something, but nothing of it becomes a message.
    Garbled,
    /// Has worked before, but not for a long time of listening.
    Silent,
    Never,
    /// Nobody has listened on its frequencies yet.
    Unused,
    Works,
    Off,
    Missing,
}

impl Check {
    pub fn note(&self, e: &Event) {
        if !e.valid {
            return;
        }
        let mut m = self.fresh.lock().unwrap();
        let f = m.entry(e.decoder.clone()).or_insert((0, e.time, e.time, None));
        *f = (f.0 + 1, f.1, e.time, e.freq);
    }
    fn heat(&self, now: i64, center: f64, antenna: Option<String>) {
        let mut h = self.hot.lock().unwrap();
        match h.front_mut() {
            Some(l) if now - l.to < 60_000 && l.center == center && l.antenna == antenna => l.to = now,
            _ => h.push_front(Hot { from: now, to: now, center, antenna }),
        }
        h.truncate(30);
    }
}

fn store(app: &App, minute: bool) -> Result<()> {
    let fresh = std::mem::take(&mut *app.events.check.fresh.lock().unwrap());
    let running: std::collections::HashSet<String> = if minute { app.decoders.active().into_iter().filter(|a| a.health.running).map(|a| a.decoder).collect() } else { Default::default() };
    let mut c = app.db.conn();
    let t = c.transaction()?;
    for d in running {
        t.execute("INSERT INTO decoder_use(decoder,minutes,quiet) VALUES (?1,1,1) ON CONFLICT(decoder) DO UPDATE SET minutes=minutes+1, quiet=quiet+1", [d])?;
    }
    for (d, (n, first, last, freq)) in fresh {
        t.execute(
            "INSERT INTO decoder_use(decoder,first,last,count,freq) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(decoder) DO UPDATE SET first=coalesce(first,?2), last=?3, count=count+?4, freq=coalesce(?5,freq), quiet=0",
            params![d, first, last, n, freq],
        )?;
    }
    Ok(t.commit()?)
}

struct Facts {
    available: bool,
    enabled: bool,
    error: bool,
    lines: u64,
    events: u64,
    count: i64,
    minutes: i64,
    quiet: i64,
    slot: bool,
}
fn judge(f: &Facts) -> State {
    /// Some services only send every few hours.
    const PATIENCE: i64 = 12 * 60;
    match f {
        Facts { available: false, .. } => State::Missing,
        Facts { enabled: false, .. } => State::Off,
        Facts { error: true, .. } => State::Error,
        // Programs that work in time slots also report empty ones.
        Facts { lines: 50.., events: 0, slot: false, .. } => State::Garbled,
        Facts { count: 0, minutes: 0, .. } => State::Unused,
        Facts { count: 0, .. } => State::Never,
        Facts { quiet, .. } if *quiet > PATIENCE => State::Silent,
        _ => State::Works,
    }
}

pub fn rows(app: &App) -> Result<Vec<Row>> {
    type Use = (Option<i64>, Option<i64>, i64, Option<f64>, i64, i64);
    store(app, false)?;
    let used: HashMap<String, Use> = {
        let c = app.db.conn();
        let mut s = c.prepare("SELECT decoder,first,last,count,freq,minutes,quiet FROM decoder_use")?;
        let v: Result<_, _> = s.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))))?.collect();
        v?
    };
    let active = app.decoders.active();
    // Decoders for planned recordings have a history of their own.
    let mut v: Vec<Row> = app.decoders.list().into_iter().filter(|i| i.manifest.parser != "none").map(|i| {
        let m = i.manifest;
        let (first, last, count, freq, minutes, quiet) = used.get(&m.id).cloned().unwrap_or_default();
        let mine: Vec<_> = active.iter().filter(|a| a.decoder == m.id).collect();
        let error = mine.iter().find_map(|a| a.health.error.clone());
        let state = judge(&Facts {
            available: i.available, enabled: i.enabled, error: error.is_some(), count, minutes, quiet, slot: m.slot.is_some(),
            lines: mine.iter().map(|a| a.health.lines).sum(), events: mine.iter().map(|a| a.health.events).sum(),
        });
        let note = if i.available { error } else { std::iter::once(&m.command[0]).chain(&m.needs).find(|p| !crate::decoder::present(p)).cloned() };
        Row { id: m.id, name: m.name, class: m.class, state, first, last, count, freq, minutes, quiet, note }
    }).collect();
    v.sort_by(|a, b| (a.state as u8).cmp(&(b.state as u8)).then(b.last.cmp(&a.last)).then(a.name.cmp(&b.name)));
    Ok(v)
}
pub fn hot(app: &App) -> Vec<Hot> {
    app.events.check.hot.lock().unwrap().iter().cloned().collect()
}

pub fn start(app: Shared) {
    tokio::spawn(async move {
        let mut n = 0u32;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let d = app.edge.status().borrow().device.clone();
            if d.running && d.peak_dbfs > HOT {
                app.events.check.heat(now_ms(), d.tuning.center.unwrap_or(0.0), d.tuning.antenna);
            }
            n += 1;
            if n % 12 == 0 {
                let a = app.clone();
                if let Ok(Err(e)) = tokio::task::spawn_blocking(move || store(&a, true)).await {
                    tracing::warn!("reception check: {e:#}");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verdicts() {
        let f = || Facts { available: true, enabled: true, error: false, lines: 0, events: 0, count: 5, minutes: 100, quiet: 10, slot: false };
        assert_eq!(judge(&f()), State::Works);
        assert_eq!(judge(&Facts { quiet: 1000, ..f() }), State::Silent);
        assert_eq!(judge(&Facts { count: 0, ..f() }), State::Never);
        assert_eq!(judge(&Facts { count: 0, minutes: 0, ..f() }), State::Unused);
        assert_eq!(judge(&Facts { lines: 80, ..f() }), State::Garbled);
        assert_eq!(judge(&Facts { lines: 80, slot: true, ..f() }), State::Works);
        assert_eq!(judge(&Facts { available: false, error: true, ..f() }), State::Missing);
    }
    #[test]
    fn overload_is_one_entry_as_long_as_it_lasts() {
        let c = Check::default();
        for (t, f) in [(0, 1.0), (5000, 1.0), (10_000, 1.0), (15_000, 2.0), (200_000, 2.0)] {
            c.heat(t, f, None);
        }
        let h = c.hot.lock().unwrap();
        assert_eq!(h.iter().map(|h| (h.from, h.to, h.center)).collect::<Vec<_>>(), [(200_000, 200_000, 2.0), (15_000, 15_000, 2.0), (0, 10_000, 1.0)]);
    }
}
