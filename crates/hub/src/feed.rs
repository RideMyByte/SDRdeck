//! Hands aircraft messages to feeder programs of other services on this computer, such as Flightradar24.
//!
//! They read the "Beast" format from a TCP port, as dump1090 offers it. Here the port stays open while the
//! receiver is busy elsewhere, so that a feeder keeps its connection.
use crate::{now_ms, station::Settings, Shared};
use serde::Serialize;
use std::sync::atomic::{AtomicI64, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::{io::AsyncWriteExt, net::{TcpListener, TcpStream}, sync::broadcast, task::JoinSet};

static ADDRESS: OnceLock<String> = OnceLock::new();
static ERROR: Mutex<Option<String>> = Mutex::new(None);
static MESSAGES: AtomicU64 = AtomicU64::new(0);
static LAST: AtomicI64 = AtomicI64::new(0);
static CLIENTS: AtomicUsize = AtomicUsize::new(0);
type Frame = Arc<[u8]>;
fn channel() -> &'static broadcast::Sender<Frame> {
    static C: OnceLock<broadcast::Sender<Frame>> = OnceLock::new();
    C.get_or_init(|| broadcast::channel(4096).0)
}

#[derive(Serialize)]
pub struct State {
    pub address: String,
    pub error: Option<String>,
    pub clients: usize,
    /// Since the start of the hub.
    pub messages: u64,
    pub last: Option<i64>,
}
pub fn state() -> State {
    State {
        address: ADDRESS.get().cloned().unwrap_or_default(), error: ERROR.lock().unwrap().clone(),
        clients: CLIENTS.load(Relaxed), messages: MESSAGES.load(Relaxed), last: Some(LAST.load(Relaxed)).filter(|t| *t > 0),
    }
}

/// Escape character, kind, 6 bytes of time, signal level, message. The escape character is doubled inside.
fn beast(kind: u8, ticks: u64, level: u8, message: &[u8]) -> Vec<u8> {
    let mut v = vec![0x1a, kind];
    for b in ticks.to_be_bytes()[2..].iter().chain([&level]).chain(message) {
        v.push(*b);
        if *b == 0x1a {
            v.push(0x1a);
        }
    }
    v
}
/// A line of dump1090 like `*8D4840D6202CC371C32CE0576098;`.
fn frame(line: &str, now: i64) -> Option<Vec<u8>> {
    let h = line.trim().strip_prefix('*')?.strip_suffix(';')?;
    let kind = match h.len() { 14 => b'2', 28 => b'3', _ => return None };
    let m: Vec<u8> = (0..h.len()).step_by(2).map(|i| u8::from_str_radix(h.get(i..i + 2)?, 16).ok()).collect::<Option<_>>()?;
    // Counts at 12 MHz. Only as exact as the arrival here, so it is no use for locating by run time (MLAT).
    Some(beast(kind, now as u64 * 12_000, 0x80, &m))
}
/// Every line of the ADS-B decoder passes here.
pub fn line(l: &str) {
    let now = now_ms();
    if let Some(f) = frame(l, now) {
        MESSAGES.fetch_add(1, Relaxed);
        LAST.store(now, Relaxed);
        let _ = channel().send(f.into());
    }
}

struct Client;
impl Drop for Client {
    fn drop(&mut self) {
        CLIENTS.fetch_sub(1, Relaxed);
    }
}
async fn client(mut s: TcpStream) {
    CLIENTS.fetch_add(1, Relaxed);
    let _here = Client;
    let mut rx = channel().subscribe();
    let mut beat = tokio::time::interval(Duration::from_secs(30));
    loop {
        let r = tokio::select! {
            f = rx.recv() => match f {
                Ok(f) => s.write_all(&f).await,
                Err(broadcast::error::RecvError::Lagged(_)) => Ok(()),
                Err(_) => return,
            },
            // An empty message, as dump1090 sends it to keep a connection open.
            _ = beat.tick() => s.write_all(&beast(b'1', 0, 0, &[0, 0])).await,
        };
        if r.is_err() {
            return;
        }
    }
}
async fn serve(address: &str) -> std::io::Result<()> {
    let l = TcpListener::bind(address).await?;
    *ERROR.lock().unwrap() = None;
    let mut all = JoinSet::new();
    loop {
        tokio::select! {
            a = l.accept() => if let Ok((s, _)) = a {
                if all.len() < 16 { all.spawn(client(s)); }
            },
            _ = all.join_next(), if !all.is_empty() => {}
        }
    }
}
pub fn start(app: Shared, address: String) {
    let _ = ADDRESS.set(address.clone());
    tokio::spawn(async move {
        let wanted = || Settings::load(&app.db).share_aircraft;
        loop {
            if wanted() {
                let off = async { while wanted() { tokio::time::sleep(Duration::from_secs(2)).await } };
                tokio::select! {
                    r = serve(&address) => if let Err(e) = r {
                        let new = Some(e.to_string());
                        let mut old = ERROR.lock().unwrap();
                        if *old != new {
                            tracing::warn!("aircraft messages on {address}: {e}");
                            *old = new;
                        }
                    },
                    _ = off => {}
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[test]
    fn lines_become_frames() {
        let f = frame("*8D4840D6202CC371C32CE0576098;\n", 1).unwrap();
        assert_eq!(f, [0x1a, b'3', 0, 0, 0, 0, 0x2e, 0xe0, 0x80, 0x8D, 0x48, 0x40, 0xD6, 0x20, 0x2C, 0xC3, 0x71, 0xC3, 0x2C, 0xE0, 0x57, 0x60, 0x98]);
        assert_eq!(frame("*1A000000000000;", 0).unwrap()[9..12], [0x1a, 0x1a, 0]);
        for l in ["", "*;", "*8D48;", "8D4840D6202CC371C32CE0576098", "*8D4840D6202CC371C32CE05760ZZ;", "*€€€€€€€€€;"] {
            assert!(frame(l, 0).is_none(), "{l}");
        }
    }
    #[tokio::test]
    async fn a_feeder_receives_messages() {
        let address = { let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); l.local_addr().unwrap().to_string() };
        let a = address.clone();
        let t = tokio::spawn(async move { serve(&a).await });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let mut c = TcpStream::connect(&address).await.unwrap();
        let mut b = [0u8; 11];
        c.read_exact(&mut b).await.unwrap();
        assert_eq!(b[..2], [0x1a, b'1'], "a sign of life first");
        line("*5D4840D6123456;");
        let mut b = [0u8; 16];
        c.read_exact(&mut b).await.unwrap();
        assert_eq!((b[0], b[1], &b[9..]), (0x1a, b'2', &[0x5D, 0x48, 0x40, 0xD6, 0x12, 0x34, 0x56][..]));
        t.abort();
    }
}
