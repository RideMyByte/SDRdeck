//! DAB and DAB+ radio. `plugins/helpers/dab.py` does the decoding and reports names and texts.
use crate::{db::Db, decoder::manifest::Manifest, edge::{ChannelMsg, EdgeLink}, now_ms};
use sdrdeck_proto::{DeviceState, Tuning};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

pub const RATE: u32 = 2_048_000;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Service {
    pub sid: u32,
    pub name: String,
    pub kind: Option<String>,
}
/// What the helper knows about the ensemble.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct State {
    pub ensemble: Option<String>,
    pub services: Vec<Service>,
    pub playing: Option<u32>,
    pub format: Option<String>,
    pub text: Option<String>,
}
/// An ensemble that was received here, so that its stations can be chosen later.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Ensemble {
    pub freq: f64,
    pub name: String,
    pub services: Vec<Service>,
    pub last: i64,
}
pub fn known(db: &Db) -> Vec<Ensemble> {
    db.get("dab").unwrap_or_default()
}
fn merge(v: &mut Vec<Ensemble>, freq: f64, s: &State, now: i64) -> bool {
    if s.services.is_empty() {
        return false;
    }
    let old = v.iter().position(|e| e.freq == freq).map(|i| v.remove(i));
    // Names arrive one after the other, so a shorter list right after a longer one is incomplete.
    let services = old.as_ref().filter(|o| o.services.len() > s.services.len() && now - o.last < 60_000).map_or(&s.services, |o| &o.services).clone();
    let name = s.ensemble.clone().or(old.as_ref().map(|o| o.name.clone())).unwrap_or_default();
    let changed = old.as_ref().is_none_or(|o| o.services != services || o.name != name || now - o.last > 3_600_000);
    v.push(Ensemble { freq, name, services, last: now });
    v.sort_by(|a, b| a.freq.total_cmp(&b.freq));
    changed
}
pub fn remember(db: &Db, freq: f64, s: &State) {
    let mut v = known(db);
    if merge(&mut v, freq, s, now_ms()) {
        if let Err(e) = db.set("dab", &v) {
            tracing::warn!("storing DAB stations: {e:#}");
        }
    }
}

/// Sample rate before the receiver was switched to the wider one for DAB, 0 for none.
static USUAL: AtomicU32 = AtomicU32::new(0);
static WIDE: AtomicU32 = AtomicU32::new(0);
/// The receiver keeps its rate when the hub restarts, so the ordinary one is stored.
pub fn load_rates(db: &Db) {
    if let Some((u, w)) = db.get::<(u32, u32)>("dab_rates") {
        USUAL.store(u, Ordering::Relaxed);
        WIDE.store(w, Ordering::Relaxed);
    }
}
pub fn save_rates(db: &Db) {
    let r = (USUAL.load(Ordering::Relaxed), WIDE.load(Ordering::Relaxed));
    if r.0 != 0 && db.get::<(u32, u32)>("dab_rates") != Some(r) {
        if let Err(e) = db.set("dab_rates", &r) {
            tracing::warn!("storing the sample rate: {e:#}");
        }
    }
}
/// The rate to go back to when the receiver leaves DAB.
pub fn usual_rate(current: Option<u32>) -> Option<u32> {
    let (u, w) = (USUAL.load(Ordering::Relaxed), WIDE.load(Ordering::Relaxed));
    (u != 0 && current == Some(w)).then_some(u)
}
/// How to receive the block at `freq`, starting from the rule for its band. None if the receiver is too slow.
pub fn tuning(rule: Tuning, d: &DeviceState, freq: f64) -> Option<Tuning> {
    let wide = |r: &u32| *r >= RATE;
    let rate = rule.rate.filter(wide).or(d.tuning.rate.filter(wide)).or_else(|| d.info.rates.iter().copied().filter(wide).min())?;
    if let Some(r) = d.tuning.rate.filter(|r| *r != rate) {
        USUAL.store(r, Ordering::Relaxed);
        WIDE.store(rate, Ordering::Relaxed);
    }
    // The middle carrier is unused, so the offset of the receiver does no harm there.
    Some(Tuning { center: Some(freq), rate: Some(rate), ..rule })
}

pub enum Out {
    /// 48 kHz stereo.
    Pcm(Vec<f32>),
    State(State),
    /// dBFS.
    Level(f32),
    Status { active: bool, reason: Option<String> },
}
/// A running helper for one listener.
pub struct Dab {
    to: mpsc::Sender<u32>,
    pub from: mpsc::Receiver<Out>,
    pub freq: f64,
    /// "dab", "drm" or "rade"
    pub kind: String,
    /// 2.048 MHz for DAB, less for the others.
    pub rate: u32,
    pub encoder: Option<opus::Encoder>,
    pub pcm: Vec<f32>,
    pub level: f32,
    pub meter: std::time::Instant,
}
fn frame(kind: u8, parts: &[&[u8]]) -> Vec<u8> {
    let n: usize = parts.iter().map(|p| p.len()).sum();
    let mut b = Vec::with_capacity(n + 5);
    b.push(kind);
    b.extend((n as u32).to_le_bytes());
    parts.iter().for_each(|p| b.extend(*p));
    b
}

impl Dab {
    pub fn start(m: &Manifest, edge: &EdgeLink, freq: f64, service: Option<u32>, encoder: Option<opus::Encoder>, rate: u32) -> std::io::Result<Self> {
        let mut c = tokio::process::Command::new(&m.command[0]);
        c.args(m.command[1..].iter().map(|a| a.replace("{freq}", &format!("{freq:.0}")))).args(service.map(|s| format!("{s:X}")));
        let mut child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()?;
        let (mut stdin, mut stdout) = (child.stdin.take().expect("piped"), child.stdout.take().expect("piped"));
        let mut ch = edge.channel(freq, rate, m.input.low, m.input.high);
        let (to, mut orders) = mpsc::channel::<u32>(8);
        let (tx, from) = mpsc::channel(200);
        tokio::spawn(async move {
            let read = async {
                loop {
                    let kind = stdout.read_u8().await?;
                    let n = stdout.read_u32_le().await?;
                    if n > 1 << 20 {
                        return Err(std::io::Error::other("bad frame"));
                    }
                    let mut b = vec![0; n as usize];
                    stdout.read_exact(&mut b).await?;
                    let o = if kind == 1 { Out::Pcm(b.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32_768.0).collect()) } else { Out::State(serde_json::from_slice(&b).map_err(std::io::Error::other)?) };
                    if tx.send(o).await.is_err() {
                        return Ok(());
                    }
                }
            };
            let write = async {
                let mut n = 0u32;
                loop {
                    tokio::select! {
                        o = orders.recv() => match o {
                            Some(sid) => stdin.write_all(&frame(2, &[format!("{sid:X}").as_bytes()])).await?,
                            // The listener is gone.
                            None => return Ok(()),
                        },
                        m = ch.rx.recv() => match m {
                            Some(ChannelMsg::Iq(q)) => {
                                n = n.wrapping_add(1);
                                if n % 8 == 0 || rate < RATE {
                                    let (s, k) = q.data.chunks_exact(2).step_by(if rate < RATE { 1 } else { 16 }).fold((0.0f32, 0u32), |a, c| (a.0 + (c[0] as f32 * q.scale).powi(2) + (c[1] as f32 * q.scale).powi(2), a.1 + 1));
                                    let _ = tx.try_send(Out::Level(sdrdeck_dsp::db(s / k.max(1) as f32 + 1e-15)));
                                }
                                let data: Vec<u8> = q.data.iter().flat_map(|v| v.to_le_bytes()).collect();
                                stdin.write_all(&frame(1, &[&q.scale.to_le_bytes(), &data])).await?;
                            }
                            Some(ChannelMsg::Status { active, reason }) => { let _ = tx.try_send(Out::Status { active, reason }); }
                            None => return Ok(()),
                        }
                    }
                }
            };
            let r: std::io::Result<()> = tokio::select! { r = read => r, r = write => r };
            if let Err(e) = r {
                tracing::warn!("DAB helper: {e}");
            }
            // Closing its input lets the helper end the player as well; killing it would leave that behind.
            drop(stdin);
            let _ = tokio::time::timeout(std::time::Duration::from_secs(3), child.wait()).await;
        });
        Ok(Self { to, from, freq, kind: m.id.clone(), rate, encoder, pcm: vec![], level: -150.0, meter: std::time::Instant::now() })
    }
    pub fn select(&self, sid: u32) {
        let _ = self.to.try_send(sid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sdrdeck_proto::DeviceInfo;

    #[test]
    fn rates() {
        let d = DeviceState { info: DeviceInfo { rates: vec![1_000_000, 2_000_000, 2_400_000, 3_000_000], ..Default::default() }, tuning: Tuning { rate: Some(2_000_000), ..Default::default() }, ..Default::default() };
        let t = tuning(Tuning::default(), &d, 178.352e6).unwrap();
        assert_eq!((t.rate, t.center), (Some(2_400_000), Some(178.352e6)));
        assert_eq!((usual_rate(Some(2_400_000)), usual_rate(Some(2_000_000))), (Some(2_000_000), None));
        let db = Db::memory().unwrap();
        save_rates(&db);
        USUAL.store(0, Ordering::Relaxed);
        load_rates(&db);
        assert_eq!(usual_rate(Some(2_400_000)), Some(2_000_000), "survives a restart");
        let slow = DeviceState { info: DeviceInfo { rates: vec![1_000_000], ..Default::default() }, ..Default::default() };
        assert!(tuning(Tuning::default(), &slow, 178.352e6).is_none());
    }
    #[test]
    fn stations_are_remembered() {
        let s = |n: u32| State { ensemble: Some("Test".into()), services: (0..n).map(|i| Service { sid: i, name: format!("Station {i}"), kind: None }).collect(), ..Default::default() };
        let mut v = vec![];
        assert!(!merge(&mut v, 2.0, &s(0), 0) && merge(&mut v, 2.0, &s(3), 0) && merge(&mut v, 1.0, &s(1), 0));
        assert_eq!((v[0].freq, v[1].services.len()), (1.0, 3));
        // Just after tuning in, not all names are known again.
        assert!(!merge(&mut v, 2.0, &s(2), 10_000) && v[1].services.len() == 3);
        // Later a shorter list means that stations were closed.
        assert!(merge(&mut v, 2.0, &s(2), 10_000_000) && v[1].services.len() == 2);
    }
}
