//! Digital voice on FM channels: DMR, D-Star, YSF and NXDN are recognised while somebody listens.
//! Decoding is done by `plugins/helpers/digivoice.py`; without it or without a voice codec, FM
//! listening still works and only the affected part is missing.
use crate::{calls, decoder::manifest::Manifest, edge::{Channel, ChannelMsg, EdgeLink}, events::Event, now_ms};
use sdrdeck_dsp::filter::{lowpass, Decimator};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

/// Amateur bands with digital voice. Radio numbers are only looked up here, because other
/// services use the same systems with numbers of their own.
pub fn amateur(f: f64) -> bool {
    [(28e6, 29.7e6), (50e6, 54e6), (144e6, 148e6), (420e6, 450e6), (1240e6, 1300e6)].iter().any(|b| (b.0..=b.1).contains(&f)) && !PMR.contains(&f)
}
/// Licence-free radios in Europe; inside the American 70 cm band.
const PMR: std::ops::RangeInclusive<f64> = 446e6..=446.2e6;
/// Where recognising digital voice is worth the effort.
pub fn expected(f: f64) -> bool {
    amateur(f) || PMR.contains(&f) || (149.0e6..=149.12e6).contains(&f)
}

/// Who talks to whom, as far as it was received.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Talk {
    pub system: String,
    /// DMR only: 1 or 2.
    pub slot: Option<u8>,
    pub call: Option<String>,
    /// Radio number.
    pub id: Option<i64>,
    pub alias: Option<String>,
    pub target: Option<String>,
    pub group: bool,
    pub message: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    #[serde(skip)]
    started: i64,
    #[serde(skip)]
    last: i64,
}
impl Talk {
    fn event(&self) -> Option<Event> {
        let who = self.call.clone().or(self.id.map(|i| i.to_string()))?;
        let seconds = ((self.last - self.started) as f64 / 1000.0).round();
        let to = self.target.as_ref().map(|t| format!(" → {}{t}", if self.group && self.system == "DMR" { "TG " } else { "" })).unwrap_or_default();
        Some(Event {
            time: self.started, category: "voice".into(), source: Some(who.clone()), name: self.alias.clone(), lat: self.lat, lon: self.lon, valid: true,
            text: format!("{} {who}{to}{}", self.system, self.message.as_ref().map(|m| format!(": {m}")).unwrap_or_default()),
            data: json!({"mode": self.system, "from": self.call, "id": self.id, "target": self.target, "group": self.group, "slot": self.slot, "seconds": seconds}), ..Default::default()
        })
    }
}

/// Collects the pieces of information of each transmission.
#[derive(Default)]
pub struct Tracker {
    talks: BTreeMap<(String, u8), Talk>,
    /// Last sign of life of a system, also without speech.
    pub seen: Option<(String, i64)>,
    candidate: (String, u32, i64),
}
impl Tracker {
    const END_MS: i64 = 2500;
    /// Returns finished transmissions.
    pub fn line(&mut self, l: &str, now: i64) -> Vec<Event> {
        let mut done = self.expire(now);
        let Ok(m) = serde_json::from_str::<Value>(l) else { return done };
        let s = |k: &str| m[k].as_str().map(str::trim).filter(|v| !v.is_empty()).map(String::from);
        let Some(system) = s("system") else { return done };
        let key = (system.clone(), s("slot").and_then(|v| v.parse().ok()).unwrap_or(0));
        let Some(sync) = s("sync") else {
            // The decoder lost the signal or the transmission ended.
            done.extend(self.talks.remove(&key).and_then(|t| t.event()));
            return done;
        };
        // Noise sometimes looks like a single frame of one of the systems.
        if self.candidate.0 == system && now - self.candidate.2 < 4000 { self.candidate.1 += 1 } else { self.candidate = (system.clone(), 1, now) }
        self.candidate.2 = now;
        let call = s("ourcall").or_else(|| s("source").filter(|v| v.parse::<i64>().is_err())).or_else(|| s("talkeralias")).and_then(|v| calls::base(v.split([' ', '/', ',', '_']).next()?));
        let id = s("source").and_then(|v| v.parse::<i64>().ok()).filter(|v| *v > 0);
        if self.candidate.1 >= 2 || call.is_some() || id.is_some() {
            self.seen = Some((system.clone(), now));
        }
        if sync == "data" {
            done.extend(self.talks.remove(&key).and_then(|t| t.event()));
            return done;
        }
        if let Some(t) = self.talks.get(&key) {
            let other = t.id.zip(id).is_some_and(|(a, b)| a != b) || id.is_none() && t.call.as_ref().zip(call.as_ref()).is_some_and(|(a, b)| a != b);
            if other {
                done.extend(self.talks.remove(&key).and_then(|t| t.event()));
            }
        }
        let t = self.talks.entry(key.clone()).or_insert_with(|| Talk { system, slot: (key.0 == "DMR").then_some(key.1 + 1), started: now, ..Default::default() });
        t.last = now;
        let keep = |o: &mut Option<String>, v: Option<String>| if v.is_some() { *o = v };
        keep(&mut t.call, call);
        keep(&mut t.alias, s("talkeralias"));
        keep(&mut t.target, s("target").or_else(|| s("yourcall")).or_else(|| s("destination")));
        keep(&mut t.message, s("message"));
        t.id = id.or(t.id);
        t.group |= m["type"] == "group" || m["type"] == "conference";
        let n = |k: &str| m[k].as_f64().or_else(|| m[k].as_str()?.parse().ok());
        if let (Some(a), Some(b)) = (n("lat"), n("lon")) {
            (t.lat, t.lon) = (Some(a), Some(b));
        }
        done
    }
    /// Decoders report only changes, so a running transmission is kept alive by its sound.
    pub fn alive(&mut self, now: i64) {
        if let Some(s) = &mut self.seen {
            s.1 = now;
        }
        self.talks.values_mut().for_each(|t| t.last = now);
    }
    fn expire(&mut self, now: i64) -> Vec<Event> {
        let old: Vec<_> = self.talks.iter().filter(|(_, t)| now - t.last > 20_000).map(|(k, _)| k.clone()).collect();
        old.iter().filter_map(|k| self.talks.remove(k)?.event()).collect()
    }
    pub fn talks(&self) -> Vec<Talk> {
        self.talks.values().cloned().collect()
    }
    /// The system on this channel at the moment.
    pub fn live(&self, now: i64) -> Option<&str> {
        self.seen.as_ref().filter(|s| now - s.1 < Self::END_MS).map(|s| s.0.as_str())
    }
}

enum Out {
    Pcm(Vec<f32>),
    Line(String),
}
/// A running helper for one listener.
pub struct Digital {
    ch: Channel,
    to: mpsc::Sender<Vec<u8>>,
    from: mpsc::Receiver<Out>,
    pub tracker: Tracker,
    up: Decimator,
    pub freq: f64,
    sent: Option<Value>,
    last_pcm: Option<Instant>,
    /// Last time a digital system was certain on this channel.
    known: Option<Instant>,
}
const RATE: u32 = 48_000;
const WIDTH: f64 = 7_000.0;

impl Digital {
    /// `m` is the manifest of the decoder `dv`.
    pub fn start(m: &Manifest, edge: &EdgeLink, freq: f64) -> std::io::Result<Self> {
        let args: Vec<&String> = m.command.iter().filter(|a| *a != "--json").collect();
        let mut child = tokio::process::Command::new(args[0]).args(&args[1..]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()?;
        let (mut stdin, mut stdout) = (child.stdin.take().expect("piped"), child.stdout.take().expect("piped"));
        let (to, mut rx) = mpsc::channel::<Vec<u8>>(50);
        let (tx, from) = mpsc::channel(200);
        tokio::spawn(async move {
            let _child = child;
            let read = async {
                loop {
                    let kind = stdout.read_u8().await?;
                    let n = stdout.read_u32_le().await?;
                    if n > 1 << 20 {
                        return Err(std::io::Error::other("bad frame"));
                    }
                    let mut b = vec![0; n as usize];
                    stdout.read_exact(&mut b).await?;
                    let o = if kind == 1 { Out::Pcm(b.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32_768.0).collect()) } else { Out::Line(String::from_utf8_lossy(&b).into()) };
                    if tx.send(o).await.is_err() {
                        return Ok(());
                    }
                }
            };
            let write = async {
                // Ends when the listener is gone.
                while let Some(b) = rx.recv().await {
                    stdin.write_all(&b).await?;
                }
                Ok(())
            };
            let r: std::io::Result<()> = tokio::select! { r = read => r, r = write => r };
            if let Err(e) = r {
                tracing::warn!("digital voice helper: {e}");
            }
        });
        Ok(Self { ch: edge.channel(freq, RATE, -WIDTH, WIDTH), to, from, tracker: Tracker::default(), up: Decimator::new(lowpass(24_000.0, 3600.0, 91, 6.0), 1), freq, sent: None, last_pcm: None, known: None })
    }
    pub fn set(&mut self, freq: f64) {
        if freq != self.freq {
            self.ch.set(freq, -WIDTH, WIDTH);
            self.freq = freq;
            self.tracker = Tracker::default();
            self.known = None;
        }
    }
    /// Move data in both directions without waiting. Speech is appended at 24 kHz.
    pub fn pump(&mut self, pcm: &mut Vec<f32>) -> Vec<Event> {
        while let Ok(m) = self.ch.rx.try_recv() {
            if let ChannelMsg::Iq(q) = m {
                // A slow helper loses samples instead of delaying the listener.
                let _ = self.to.try_send(q.data.iter().flat_map(|v| (*v as f32 * q.scale).to_le_bytes()).collect());
            }
        }
        let (mut events, now) = (vec![], now_ms());
        while let Ok(o) = self.from.try_recv() {
            match o {
                Out::Pcm(x) => {
                    self.last_pcm = Some(Instant::now());
                    self.tracker.alive(now);
                    let x: Vec<f32> = x.iter().flat_map(|v| [v * 3.0, 0.0, 0.0]).collect();
                    self.up.process(&x, pcm);
                }
                Out::Line(l) => events.extend(self.tracker.line(&l, now)),
            }
        }
        events.iter_mut().for_each(|e| {
            e.freq = Some(self.freq);
            e.decoder = "dv".into();
        });
        events
    }
    /// A repeater with digital voice keeps sending between and around the talks, and the decoder loses
    /// it now and then. Its analogue sound is only a loud buzz, so it stays muted for a while.
    pub fn holding(&mut self) -> bool {
        const HOLD: Duration = Duration::from_secs(20);
        if self.tracker.live(now_ms()).is_some() || self.speaking() {
            self.known = Some(Instant::now());
        }
        self.known.is_some_and(|t| t.elapsed() < HOLD)
    }
    pub fn speaking(&self) -> bool {
        self.last_pcm.is_some_and(|t| t.elapsed() < Duration::from_millis(500))
    }
    /// What the browser should show, if that changed.
    pub fn news(&mut self, describe: impl Fn(&Talk) -> Value) -> Option<Value> {
        let v = match self.tracker.live(now_ms()) {
            Some(s) => json!({"type": "digital", "system": s, "freq": self.freq, "talks": self.tracker.talks().iter().filter(|t| t.system == s).map(describe).collect::<Vec<_>>()}),
            None => json!({"type": "digital", "system": null, "freq": self.freq, "talks": []}),
        };
        (self.sent.as_ref() != Some(&v)).then(|| {
            self.sent = Some(v.clone());
            v
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transmissions() {
        let mut t = Tracker::default();
        let l = |s: &str| format!("{{\"system\":\"DMR\",\"slot\":\"0\",{s}}}");
        assert!(t.line(&l("\"sync\":\"voice\""), 0).is_empty());
        assert_eq!(t.live(10), None, "one frame may be noise");
        t.line(&l("\"sync\":\"voice\",\"source\":\"2621234\",\"target\":\"262\",\"type\":\"group\""), 100);
        assert_eq!(t.live(200), Some("DMR"));
        t.line(&l("\"sync\":\"voice\",\"source\":\"2621234\",\"target\":\"262\",\"talkeralias\":\"DL1XYZ Max\""), 900);
        assert_eq!((t.talks()[0].slot, t.talks()[0].call.as_deref()), (Some(1), Some("DL1XYZ")));
        t.alive(5000);
        // The next station on the same slot ends the first one.
        let e = t.line(&l("\"sync\":\"voice\",\"source\":\"2629999\",\"target\":\"262\""), 5100);
        assert_eq!((e.len(), e[0].text.as_str(), e[0].data["seconds"].as_f64()), (1, "DMR DL1XYZ → TG 262", Some(5.0)));
        let e = t.line("{\"system\":\"DMR\",\"slot\":\"0\"}", 6000);
        assert_eq!(e[0].source.as_deref(), Some("2629999"));
        assert!(t.talks().is_empty() && t.live(9000).is_none());
        // D-Star and YSF carry call signs.
        t.line("{\"system\":\"D-Star\",\"sync\":\"voice\",\"ourcall\":\"DL1XYZ  /5100\",\"yourcall\":\"CQCQCQ\",\"message\":\"73 de Max\"}", 20_000);
        assert_eq!((t.talks()[0].call.as_deref(), t.talks()[0].target.as_deref(), t.talks()[0].slot), (Some("DL1XYZ"), Some("CQCQCQ"), None));
    }
    #[test]
    fn numbers_only_in_amateur_bands() {
        assert!(amateur(439.475e6) && !amateur(446.1e6) && !amateur(160e6) && expected(446.1e6));
    }
}
