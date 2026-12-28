//! Passes received MeshCore packets on to an analyzer that others run, if the administrator wants that.
use crate::{events::Event, now_ms, station::Settings, App, Shared};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicI64, Ordering::Relaxed};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::Command, sync::broadcast};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Share {
    pub on: bool,
    /// Server for messages, "wss://host/mqtt".
    pub url: String,
    /// Three-letter code of an airport nearby; it tells others roughly where this is.
    pub region: String,
    /// How the station is called there.
    pub name: String,
    /// Also what is encrypted for single persons: requests, answers, private messages.
    pub private: bool,
    /// Without a user name the station signs in with its own key.
    pub user: String,
    pub password: String,
    /// For whom the signed login is meant, if it is not the name of the server.
    pub audience: String,
}
impl Default for Share {
    fn default() -> Self {
        // The analyzer of the Mesh Rheinland community.
        Self { on: false, url: "wss://mqtt.meshrheinland.de/mqtt".into(), region: String::new(), name: "SDRdeck".into(), private: false, user: String::new(), password: String::new(), audience: String::new() }
    }
}
impl Share {
    pub fn check(&self) -> Result<()> {
        ensure!(self.name.chars().count() <= 40 && !self.name.chars().chain(self.url.chars()).any(char::is_control), "sharing: unexpected characters in the name or address");
        ensure!(!self.on || self.region.len() == 3 && self.region.bytes().all(|c| c.is_ascii_uppercase()), "sharing: the region is the three-letter code of an airport nearby");
        ensure!(!self.on || ["wss://", "ws://", "mqtts://", "mqtt://"].iter().any(|p| self.url.starts_with(p)), "sharing: the address looks like wss://mqtt.example.org/mqtt");
        Ok(())
    }
}
/// What anybody may read or what names nobody. The rest is meant for one person or station.
fn open_kind(kind: &str) -> bool {
    matches!(kind, "advert" | "channel" | "data" | "ack" | "trace" | "control")
}

static HELPER: OnceLock<(PathBuf, PathBuf)> = OnceLock::new();
static STATE: Mutex<Option<Value>> = Mutex::new(None);
/// When the decoder last got samples.
static HEARING: AtomicI64 = AtomicI64::new(0);
fn channel() -> &'static broadcast::Sender<(String, bool)> {
    static C: OnceLock<broadcast::Sender<(String, bool)>> = OnceLock::new();
    C.get_or_init(|| broadcast::channel(256).0)
}
/// Every intact MeshCore packet passes here once.
pub fn packet(e: &Event) {
    let d = &e.data;
    if channel().receiver_count() == 0 || d["ok"] != true || !d["raw"].is_string() || d["kind"] == "unidentified" {
        return;
    }
    let line = json!({"raw": d["raw"], "time": if e.time > 0 { e.time } else { now_ms() }, "snr": e.snr, "ms": d["ms"], "kind": d["kind"], "packet": d["packet"]});
    let _ = channel().send((line.to_string(), open_kind(d["kind"].as_str().unwrap_or_default())));
}
pub fn hearing() {
    HEARING.store(now_ms(), Relaxed);
}
fn listening() -> bool {
    now_ms() - HEARING.load(Relaxed) < 120_000
}
pub fn state() -> Value {
    STATE.lock().unwrap().clone().unwrap_or(Value::Null)
}
fn note(line: &str) {
    if let Ok(Value::Object(n)) = serde_json::from_str(line) {
        let mut s = STATE.lock().unwrap();
        let s = s.get_or_insert_with(|| json!({}));
        for (k, v) in n {
            s[k] = v;
        }
    }
}
fn helper(more: &[&str]) -> Result<tokio::process::Child> {
    let (script, key) = HELPER.get().context("no helper")?;
    Command::new("python3").arg(script).arg(key).args(more).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn().context("starting python3")
}
/// Sign in once and leave again, without sending anything.
pub async fn attempt(app: &App) -> Result<Value> {
    let s = Settings::load(&app.db).mesh_share;
    Share { on: true, ..s.clone() }.check()?;
    let mut c = helper(&["--try"])?;
    c.stdin.take().context("no input")?.write_all(format!("{}\n", serde_json::to_string(&s)?).as_bytes()).await?;
    let out = tokio::time::timeout(Duration::from_secs(40), c.wait_with_output()).await.context("no answer from the server")??;
    let mut v = json!({});
    for l in String::from_utf8_lossy(&out.stdout).lines() {
        if let Ok(Value::Object(n)) = serde_json::from_str(l) {
            n.into_iter().for_each(|(k, x)| v[k] = x);
        }
    }
    ensure!(v["state"].is_string(), "the helper failed; is python3-paho-mqtt installed?");
    Ok(v)
}
async fn run(s: &Share) -> Result<()> {
    let mut rx = channel().subscribe();
    let mut c = helper(&[])?;
    let mut to = c.stdin.take().context("no input")?;
    let mut lines = BufReader::new(c.stdout.take().context("no output")?).lines();
    to.write_all(format!("{}\n", serde_json::to_string(s)?).as_bytes()).await?;
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    loop {
        tokio::select! {
            l = lines.next_line() => match l? {
                Some(l) => note(&l),
                None => anyhow::bail!("{}", state()["error"].as_str().unwrap_or("the helper ended; is python3-paho-mqtt installed?")),
            },
            p = rx.recv() => match p {
                Ok((line, open)) if open || s.private => to.write_all(format!("{line}\n").as_bytes()).await?,
                Err(broadcast::error::RecvError::Closed) => return Ok(()),
                _ => {}
            },
            _ = tick.tick() => to.write_all(format!("{}\n", json!({"listening": listening()})).as_bytes()).await?,
        }
    }
}
pub fn start(app: Shared, data: PathBuf, plugins: PathBuf) {
    let _ = HELPER.set((plugins.join("helpers/mesh_share.py"), data.join("mesh-share.key")));
    tokio::spawn(async move {
        loop {
            let s = Settings::load(&app.db).mesh_share;
            if s.on {
                *STATE.lock().unwrap() = None;
                let same = async { while Settings::load(&app.db).mesh_share == s { tokio::time::sleep(Duration::from_secs(2)).await } };
                let r = tokio::select! { r = run(&s) => r, _ = same => Ok(()) };
                *STATE.lock().unwrap() = None;
                if let Err(e) = r {
                    tracing::warn!("sharing MeshCore packets: {e:#}");
                    *STATE.lock().unwrap() = Some(json!({"state": "error", "error": format!("{e:#}")}));
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_open_packets_go_out() {
        let mut rx = channel().subscribe();
        let e = |kind: &str, ok: bool| Event { time: 5, data: json!({"net": "meshcore", "ok": ok, "kind": kind, "raw": "15", "frame": "x"}), ..Default::default() };
        for (kind, ok) in [("channel", true), ("direct", true), ("damaged", false), ("unidentified", true)] {
            packet(&e(kind, ok));
        }
        let v: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        assert_eq!(v.iter().map(|x| x.1).collect::<Vec<_>>(), [true, false], "a private one is marked, broken ones stay here");
        assert!(v[0].0.contains("\"raw\":\"15\""));
    }
    #[test]
    fn settings_are_checked() {
        assert!(!Share::default().on && !Share::default().private);
        assert!(Share::default().check().is_ok());
        let on = Share { on: true, region: "DUS".into(), ..Default::default() };
        assert!(on.check().is_ok());
        for s in [Share { region: "dus".into(), ..on.clone() }, Share { region: String::new(), ..on.clone() }, Share { url: "https://x".into(), ..on.clone() }, Share { name: "a\nb".into(), ..on }] {
            assert!(s.check().is_err(), "{s:?}");
        }
    }
}
