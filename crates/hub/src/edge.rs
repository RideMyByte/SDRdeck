//! Connection to an edge. Reconnects on its own and restores all views and channels.
use crate::db::Db;
use anyhow::{bail, ensure, Result};
use sdrdeck_proto::*;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{broadcast, mpsc, watch};
use tracing::{info, warn};

#[derive(Clone, Debug, Default, Serialize)]
pub struct EdgeStatus {
    pub connected: bool,
    pub name: String,
    pub device: DeviceState,
    pub host: Option<host::Host>,
    pub error: Option<String>,
}

#[derive(Debug)]
pub enum ChannelMsg {
    Iq(IqFrame),
    Status { active: bool, reason: Option<String> },
}

#[derive(Default)]
struct Subs {
    channels: HashMap<u32, (ToEdge, mpsc::Sender<ChannelMsg>)>,
    views: HashMap<u32, (ToEdge, mpsc::Sender<SpectrumFrame>)>,
}
struct Inner {
    cmd: mpsc::UnboundedSender<ToEdge>,
    status: watch::Sender<EdgeStatus>,
    errors: broadcast::Sender<String>,
    subs: Mutex<Subs>,
    next: AtomicU32,
    wanted: Mutex<Tuning>,
    /// Where the settings are remembered; additional receivers have theirs from the administrator.
    db: Option<Db>,
}
#[derive(Clone)]
pub struct EdgeLink(Arc<Inner>);

/// A narrow IQ stream. Closed on drop.
pub struct Channel {
    id: u32,
    rate: u32,
    link: EdgeLink,
    pub rx: mpsc::Receiver<ChannelMsg>,
}
impl Channel {
    pub fn set(&self, freq: f64, low: f64, high: f64) {
        let m = ToEdge::SetChannel { id: self.id, freq, rate: self.rate, low, high };
        if let Some(c) = self.link.0.subs.lock().unwrap().channels.get_mut(&self.id) {
            c.0 = m.clone();
        }
        self.link.send(m);
    }
}
impl Drop for Channel {
    fn drop(&mut self) {
        self.link.0.subs.lock().unwrap().channels.remove(&self.id);
        self.link.send(ToEdge::CloseChannel { id: self.id });
    }
}

/// A spectrum stream. Closed on drop.
pub struct View {
    id: u32,
    link: EdgeLink,
    pub rx: mpsc::Receiver<SpectrumFrame>,
}
impl View {
    pub fn set(&self, center: f64, span: f64, bins: u32, fps: f32) {
        let m = ToEdge::SetView { id: self.id, center, span, bins, fps };
        if let Some(v) = self.link.0.subs.lock().unwrap().views.get_mut(&self.id) {
            v.0 = m.clone();
        }
        self.link.send(m);
    }
}
impl Drop for View {
    fn drop(&mut self) {
        self.link.0.subs.lock().unwrap().views.remove(&self.id);
        self.link.send(ToEdge::CloseView { id: self.id });
    }
}

impl EdgeLink {
    pub fn start(addr: String, secret: String, db: Db) -> Self {
        let wanted = db.get("tuning").unwrap_or_default();
        Self::open(addr, secret, wanted, Some(db)).0
    }
    /// A receiver that always has these settings. It ends with the task.
    pub fn fixed(addr: String, secret: String, tuning: Tuning) -> (Self, tokio::task::JoinHandle<()>) {
        Self::open(addr, secret, tuning, None)
    }
    fn open(addr: String, secret: String, wanted: Tuning, db: Option<Db>) -> (Self, tokio::task::JoinHandle<()>) {
        let (cmd, cmd_rx) = mpsc::unbounded_channel();
        let l = Self(Arc::new(Inner {
            cmd,
            status: watch::channel(EdgeStatus::default()).0,
            errors: broadcast::channel(16).0,
            subs: Default::default(),
            next: AtomicU32::new(1),
            wanted: Mutex::new(wanted),
            db,
        }));
        let run = tokio::spawn(l.clone().run(addr, secret, cmd_rx));
        (l, run)
    }
    /// Is it the same connection?
    pub fn same(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
    fn send(&self, m: ToEdge) {
        let _ = self.0.cmd.send(m);
    }
    pub fn status(&self) -> watch::Receiver<EdgeStatus> {
        self.0.status.subscribe()
    }
    pub fn errors(&self) -> broadcast::Receiver<String> {
        self.0.errors.subscribe()
    }
    /// Change device settings. They are remembered and restored after a restart.
    pub fn tune(&self, t: Tuning) {
        let all = {
            let mut w = self.0.wanted.lock().unwrap();
            w.merge(&t);
            w.clone()
        };
        if let Some(Err(e)) = self.0.db.as_ref().map(|d| d.set("tuning", &all)) {
            warn!("storing the tuning: {e:#}");
        }
        self.send(ToEdge::Tune { tuning: t });
    }
    pub fn channel(&self, freq: f64, rate: u32, low: f64, high: f64) -> Channel {
        let id = self.0.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel(100);
        let m = ToEdge::SetChannel { id, freq, rate, low, high };
        self.0.subs.lock().unwrap().channels.insert(id, (m.clone(), tx));
        self.send(m);
        Channel { id, rate, link: self.clone(), rx }
    }
    pub fn view(&self, center: f64, span: f64, bins: u32, fps: f32) -> View {
        let id = self.0.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel(8);
        let m = ToEdge::SetView { id, center, span, bins, fps };
        self.0.subs.lock().unwrap().views.insert(id, (m.clone(), tx));
        self.send(m);
        View { id, link: self.clone(), rx }
    }

    async fn run(self, addr: String, secret: String, mut cmds: mpsc::UnboundedReceiver<ToEdge>) {
        loop {
            let e = match self.session(&addr, &secret, &mut cmds).await {
                Ok(()) => return,
                Err(e) => format!("{e:#}"),
            };
            self.0.status.send_modify(|s| {
                if s.error.as_deref() != Some(&e) {
                    warn!("edge {addr}: {e}");
                }
                s.connected = false;
                s.device.running = false;
                s.error = Some(e);
            });
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }

    async fn session(&self, addr: &str, secret: &str, cmds: &mut mpsc::UnboundedReceiver<ToEdge>) -> Result<()> {
        let s = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(addr)).await??;
        s.set_nodelay(true)?;
        let (mut r, mut w) = s.into_split();
        let Some(FromEdge::Hello { version, name, nonce }) = control(&read(&mut r).await?)? else { bail!("unexpected greeting") };
        ensure!(version == PROTOCOL_VERSION, "protocol {version} is not supported, update edge and hub together");
        let auth = ToEdge::Auth { version: PROTOCOL_VERSION, mac: auth_mac(secret, &nonce) };
        w.write_all(&Frame::control(&auth).encode()).await?;
        match control(&read(&mut r).await?)? {
            Some(FromEdge::Ready) => {}
            Some(FromEdge::Error { message }) => bail!(message),
            _ => bail!("unexpected answer"),
        }
        info!("connected to edge '{name}' at {addr}");
        // Commands queued while offline are covered by the state restored below.
        while cmds.try_recv().is_ok() {}
        let mut restore = vec![];
        {
            let t = self.0.wanted.lock().unwrap().clone();
            if t != Tuning::default() {
                restore.push(ToEdge::Tune { tuning: t });
            }
            let s = self.0.subs.lock().unwrap();
            restore.extend(s.views.values().map(|v| v.0.clone()));
            restore.extend(s.channels.values().map(|c| c.0.clone()));
        }
        for m in restore {
            w.write_all(&Frame::control(&m).encode()).await?;
        }
        self.0.status.send_modify(|s| {
            s.connected = true;
            s.name = name;
            s.error = None;
        });
        // Reading is not cancellation safe, so it gets its own task.
        let me = self.clone();
        let mut reader = tokio::spawn(async move {
            loop {
                let f = read(&mut r).await?;
                me.dispatch(f)?;
            }
            #[allow(unreachable_code)]
            Ok::<(), anyhow::Error>(())
        });
        let mut ping = tokio::time::interval(Duration::from_secs(5));
        let end = loop {
            tokio::select! {
                e = &mut reader => break match e { Ok(Err(e)) => e, _ => anyhow::anyhow!("reader stopped") },
                m = cmds.recv() => match m {
                    Some(m) => if let Err(e) = w.write_all(&Frame::control(&m).encode()).await { break e.into() },
                    None => { reader.abort(); return Ok(()); }
                },
                _ = ping.tick() => {
                    let m = ToEdge::Ping { t: crate::now_ms() as u64 };
                    if let Err(e) = w.write_all(&Frame::control(&m).encode()).await { break e.into() }
                }
            }
        };
        reader.abort();
        Err(end)
    }

    fn dispatch(&self, f: Frame) -> Result<()> {
        match f {
            // Full queues mean a slow consumer; dropping is better than stalling everyone.
            Frame::Iq(q) => {
                if let Some(c) = self.0.subs.lock().unwrap().channels.get(&q.channel) {
                    let _ = c.1.try_send(ChannelMsg::Iq(q));
                }
            }
            Frame::Spectrum(s) => {
                if let Some(v) = self.0.subs.lock().unwrap().views.get(&s.view) {
                    let _ = v.1.try_send(s);
                }
            }
            c => match control(&c)? {
                Some(FromEdge::State { state }) => self.0.status.send_modify(|s| s.device = state),
                Some(FromEdge::Pong { host, .. }) => self.0.status.send_modify(|s| s.host = host),
                Some(FromEdge::ChannelStatus { id, active, reason }) => {
                    if let Some(c) = self.0.subs.lock().unwrap().channels.get(&id) {
                        let _ = c.1.try_send(ChannelMsg::Status { active, reason });
                    }
                }
                Some(FromEdge::Error { message }) => {
                    warn!("edge: {message}");
                    let _ = self.0.errors.send(message);
                }
                _ => {}
            },
        }
        Ok(())
    }
}

async fn read(r: &mut (impl AsyncReadExt + Unpin)) -> Result<Frame> {
    tokio::time::timeout(Duration::from_secs(20), async {
        let n = r.read_u32_le().await? as usize;
        ensure!((1..=MAX_FRAME).contains(&n), "frame of {n} bytes refused");
        let mut b = vec![0; n];
        r.read_exact(&mut b).await?;
        Ok(Frame::decode(&b)?)
    })
    .await?
}
fn control(f: &Frame) -> Result<Option<FromEdge>> {
    Ok(match f {
        Frame::Control(j) => Some(serde_json::from_slice(j)?),
        _ => None,
    })
}
