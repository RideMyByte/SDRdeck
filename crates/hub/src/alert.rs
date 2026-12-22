//! Passing on what was received: alerts by rules of the administrator and an MQTT broker. Nothing leaves this
//! station unless the administrator entered where to.
use crate::{db::Db, events::Event, station::Settings};
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::broadcast::{error::RecvError, Receiver};

/// All conditions that are given have to be met.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Rule {
    pub name: String,
    pub category: Option<String>,
    /// Part of the text, the name or the call sign.
    pub text: Option<String>,
    /// Only messages of people.
    pub chat: bool,
    pub within_km: Option<f64>,
}
impl Rule {
    pub fn matches(&self, e: &Event, home: Option<(f64, f64)>) -> bool {
        let empty = self.category.is_none() && self.text.as_ref().is_none_or(|t| t.trim().is_empty()) && !self.chat && self.within_km.is_none();
        let text = |t: &String| {
            let t = t.trim().to_lowercase();
            [Some(&e.text), e.source.as_ref(), e.name.as_ref()].into_iter().flatten().any(|s| s.to_lowercase().contains(&t))
        };
        let near = |km: f64| matches!((home, e.lat, e.lon), (Some(h), Some(lat), Some(lon)) if crate::decoder::parse::distance(h, (lat, lon)) <= km);
        !empty && self.category.as_ref().is_none_or(|c| *c == e.category) && self.text.as_ref().is_none_or(text) && (!self.chat || e.data["message"].is_string()) && self.within_km.is_none_or(near)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Broker {
    /// Empty: switched off.
    pub host: String,
    pub port: Option<u16>,
    pub user: String,
    pub password: String,
    /// Start of all topics.
    pub topic: String,
    /// Send everything, not only alerts.
    pub all: bool,
}

fn packet(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut b = vec![kind];
    let mut n = body.len();
    loop {
        let more = n > 127;
        b.push((n % 128) as u8 | if more { 128 } else { 0 });
        n /= 128;
        if !more {
            break;
        }
    }
    b.extend(body);
    b
}
fn string(b: &mut Vec<u8>, s: &str) {
    b.extend((s.len() as u16).to_be_bytes());
    b.extend(s.as_bytes());
}
fn connect(b: &Broker, client: &str) -> Vec<u8> {
    let mut v = vec![];
    string(&mut v, "MQTT");
    let flags = 2 | if b.user.is_empty() { 0 } else { 0x80 } | if b.user.is_empty() || b.password.is_empty() { 0 } else { 0x40 };
    v.extend([4, flags, 0, 60]);
    string(&mut v, client);
    if !b.user.is_empty() {
        string(&mut v, &b.user);
        if !b.password.is_empty() {
            string(&mut v, &b.password);
        }
    }
    packet(0x10, &v)
}
/// Quality of service 0: what is lost while the broker is away stays lost, but it is still in the log here.
fn publish(topic: &str, payload: &[u8]) -> Vec<u8> {
    let mut v = vec![];
    string(&mut v, topic);
    v.extend(payload);
    packet(0x30, &v)
}
/// `+`, `#` and `/` have a meaning in topics.
fn level(s: &str) -> String {
    s.chars().map(|c| if c.is_alphanumeric() || "-_.".contains(c) { c } else { '_' }).collect()
}

async fn talk(b: &Broker, db: &Db, rx: &mut Receiver<Event>) -> Result<()> {
    let wait = Duration::from_secs(10);
    let mut s = tokio::time::timeout(wait, TcpStream::connect((b.host.as_str(), b.port.unwrap_or(1883)))).await.context("no answer")??;
    s.write_all(&connect(b, &format!("sdrdeck-{:08x}", rand::random::<u32>()))).await?;
    let mut a = [0; 4];
    tokio::time::timeout(wait, s.read_exact(&mut a)).await.context("no answer")??;
    ensure!(a[0] == 0x20 && a[3] == 0, "the broker refused (code {})", a[3]);
    tracing::info!("connected to the MQTT broker");
    let topic = if b.topic.trim().is_empty() { "sdrdeck" } else { b.topic.trim().trim_matches('/') };
    let (mut read, mut write) = s.split();
    let mut tick = tokio::time::interval(Duration::from_secs(25));
    let mut buf = [0; 256];
    loop {
        tokio::select! {
            e = rx.recv() => match e {
                Ok(e) => {
                    let j = serde_json::to_vec(&e)?;
                    if b.all {
                        write.write_all(&publish(&format!("{topic}/{}/{}", level(&e.category), level(&e.decoder)), &j)).await?;
                    }
                    if e.data["alert"].is_string() {
                        write.write_all(&publish(&format!("{topic}/alert"), &j)).await?;
                    }
                }
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => bail!("shutting down"),
            },
            _ = tick.tick() => {
                if Settings::load(db).mqtt != *b {
                    return Ok(());
                }
                write.write_all(&packet(0xC0, &[])).await?;
            }
            n = read.read(&mut buf) => ensure!(n? > 0, "the broker closed the connection"),
        }
    }
}

pub fn start(app: crate::Shared) {
    let mut rx = app.events.subscribe();
    let db = app.db.clone();
    tokio::spawn(async move {
        let mut told = String::new();
        loop {
            let b = Settings::load(&db).mqtt;
            if b.host.trim().is_empty() {
                // Nobody reads the events meanwhile.
                rx = rx.resubscribe();
                tokio::time::sleep(Duration::from_secs(15)).await;
                continue;
            }
            let error = talk(&b, &db, &mut rx).await.err().map(|e| format!("{e:#}")).unwrap_or_default();
            if error != told && !error.is_empty() {
                tracing::warn!("MQTT: {error}");
            }
            *app.mqtt_error.lock().unwrap() = (!error.is_empty()).then(|| error.clone());
            told = error;
            tokio::time::sleep(Duration::from_secs(if told.is_empty() { 1 } else { 30 })).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rules_need_all_conditions() {
        let e = Event { category: "mesh".into(), text: "[Public] Anna: Hello".into(), lat: Some(51.0), lon: Some(7.0), data: json!({"message": "Hello"}), ..Default::default() };
        let home = Some((51.0, 7.1));
        let r = |f: fn(&mut Rule)| { let mut r = Rule::default(); f(&mut r); r };
        assert!(!Rule::default().matches(&e, home), "an empty rule would match everything");
        assert!(r(|r| r.chat = true).matches(&e, home) && r(|r| r.text = Some("anna".into())).matches(&e, home));
        assert!(r(|r| r.within_km = Some(10.0)).matches(&e, home) && !r(|r| r.within_km = Some(5.0)).matches(&e, home) && !r(|r| r.within_km = Some(10.0)).matches(&e, None));
        assert!(!r(|r| { r.chat = true; r.category = Some("aprs".into()) }).matches(&e, home));
    }

    #[tokio::test]
    async fn events_reach_a_broker() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let b = Broker { host: "127.0.0.1".into(), port: Some(l.local_addr().unwrap().port()), user: "u".into(), password: "p".into(), all: true, ..Default::default() };
        let db = Db::memory().unwrap();
        Settings { mqtt: b.clone(), ..Default::default() }.save(&db).unwrap();
        let (tx, mut rx) = tokio::sync::broadcast::channel(8);
        let client = tokio::spawn(async move { talk(&b, &db, &mut rx).await });
        let (mut s, _) = l.accept().await.unwrap();
        let mut h = [0; 2];
        s.read_exact(&mut h).await.unwrap();
        assert_eq!(h[0], 0x10);
        let mut c = vec![0; h[1] as usize];
        s.read_exact(&mut c).await.unwrap();
        assert!(c.starts_with(b"\0\x04MQTT\x04\xc2") && c.ends_with(b"\0\x01u\0\x01p"));
        s.write_all(&[0x20, 2, 0, 0]).await.unwrap();
        tx.send(Event { category: "mesh".into(), decoder: "a/b".into(), text: "x".repeat(300), data: json!({"alert": "Test"}), ..Default::default() }).unwrap();
        let mut got = vec![0; 400];
        let mut n = 0;
        while !String::from_utf8_lossy(&got[..n]).contains("sdrdeck/alert") {
            got.resize(n + 1000, 0);
            n += tokio::time::timeout(Duration::from_secs(5), s.read(&mut got[n..])).await.unwrap().unwrap();
        }
        assert!(String::from_utf8_lossy(&got[..n]).contains("sdrdeck/mesh/a_b{"));
        client.abort();
    }
}
