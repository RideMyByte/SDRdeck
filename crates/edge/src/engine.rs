//! Real-time part: reads the source, channelises, and fans results out to the clients.
use crate::source::{self, Source};
use sdrdeck_dsp::{
    channelizer::{rate_supported, Analyzer, Channel, BLOCKS_PER_SECOND},
    spectrum, C32,
};
use sdrdeck_proto::*;
use std::collections::{BTreeMap, HashMap};
use std::sync::mpsc::{channel, sync_channel, Receiver, RecvTimeoutError, Sender, SyncSender, TryRecvError, TrySendError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tracing::{info, warn};

pub type ClientId = u64;
pub type Outbox = SyncSender<Vec<u8>>;

pub enum Command {
    Connect(ClientId, Outbox),
    Disconnect(ClientId),
    Message(ClientId, ToEdge),
}

struct Block {
    samples: Vec<C32>,
    center: f64,
    rate: u32,
}
#[allow(clippy::large_enum_variant)] // a state arrives once a second, blocks all the time
enum FromSource {
    Block(Block),
    State(DeviceState),
    Failed(String),
}

/// Spectra are averaged over this many blocks before the views are drawn, i.e. at most 25 per second.
const TICK_BLOCKS: u32 = 2;
const TICKS_PER_SECOND: f32 = BLOCKS_PER_SECOND as f32 / TICK_BLOCKS as f32;
const MAX_VIEWS: usize = 64;
const MAX_CHANNELS: usize = 256;

struct View {
    center: f64,
    span: f64,
    bins: usize,
    every: u32,
    ticks: u32,
    acc: Vec<f32>,
}
struct Tap {
    freq: f64,
    rate: u32,
    low: f64,
    high: f64,
    seq: u64,
    chan: Option<Channel>,
    out: Vec<C32>,
    reported: Option<bool>,
}
struct Client {
    tx: Outbox,
    views: HashMap<u32, View>,
    taps: BTreeMap<u32, Tap>,
    dropped: u64,
}
impl Client {
    /// Never block the real-time thread: a slow client loses frames instead.
    fn send(&mut self, f: &Frame) {
        if let Err(TrySendError::Full(_)) = self.tx.try_send(f.encode()) {
            self.dropped += 1;
            if self.dropped.is_power_of_two() {
                warn!(dropped = self.dropped, "client too slow, dropping frames");
            }
        }
    }
    fn tell(&mut self, m: &FromEdge) {
        self.send(&Frame::control(m));
    }
}

pub fn start(spec: String, initial: Tuning) -> Sender<Command> {
    let (cmd_tx, cmd_rx) = channel();
    let (tune_tx, tune_rx) = channel();
    let (data_tx, data_rx) = sync_channel(64);
    std::thread::Builder::new()
        .name("source".into())
        .spawn(move || source_thread(spec, initial, tune_rx, data_tx))
        .expect("spawn");
    std::thread::Builder::new()
        .name("dsp".into())
        .spawn(move || Engine::default().run(cmd_rx, data_rx, tune_tx))
        .expect("spawn");
    cmd_tx
}

fn source_thread(spec: String, mut wanted: Tuning, tune: Receiver<Tuning>, out: SyncSender<FromSource>) {
    let mut backoff = 1;
    loop {
        let (mut src, mut cur) = match source::open(&spec, &wanted) {
            Ok(x) => x,
            Err(e) => {
                warn!("cannot open {spec}: {e:#}");
                source::notes::add(true, &format!("{e:#}"));
                if out.send(FromSource::State(DeviceState { error: Some(format!("{e:#}")), messages: source::notes::list(), ..Default::default() })).is_err() {
                    return;
                }
                let until = Instant::now() + Duration::from_secs(backoff);
                backoff = (backoff * 2).min(30);
                while let Some(left) = until.checked_duration_since(Instant::now()) {
                    match tune.recv_timeout(left) {
                        Ok(t) => wanted.merge(&t),
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                continue;
            }
        };
        backoff = 1;
        info!(source = %spec, center = cur.center, rate = cur.rate, "source running");
        match stream(src.as_mut(), &mut cur, &mut wanted, &tune, &out) {
            Ok(()) => return,
            Err(e) => {
                warn!("source failed: {e:#}");
                source::notes::add(true, &format!("{e:#}"));
                let _ = out.send(FromSource::State(DeviceState {
                    info: src.info(),
                    tuning: cur,
                    error: Some(format!("{e:#}")),
                    messages: source::notes::list(),
                    ..Default::default()
                }));
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }
}

/// Runs until the engine is gone (`Ok`) or the source fails (`Err`).
fn stream(src: &mut dyn Source, cur: &mut Tuning, wanted: &mut Tuning, tune: &Receiver<Tuning>, out: &SyncSender<FromSource>) -> anyhow::Result<()> {
    let info = src.info();
    let state = |src: &dyn Source, cur: &Tuning, peak: f32, lost: u64| {
        FromSource::State(DeviceState {
            info: info.clone(),
            tuning: cur.clone(),
            running: true,
            usable_bandwidth: src.usable_bandwidth(),
            error: None,
            overruns: src.overruns() + lost,
            peak_dbfs: sdrdeck_dsp::db(peak * peak),
            messages: source::notes::list(),
        })
    };
    if out.send(state(src, cur, 0.0, 0)).is_err() {
        return Ok(());
    }
    let (mut peak, mut lost) = (0f32, 0u64);
    let mut report = Instant::now();
    let mut data = Instant::now();
    let mut settle = 0usize;
    loop {
        // Only the last of several queued requests matters, but all fields must be honoured.
        let mut req: Option<Tuning> = None;
        loop {
            match tune.try_recv() {
                Ok(t) => req.get_or_insert_with(Tuning::default).merge(&t),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return Ok(()),
            }
        }
        if let Some(t) = req {
            match src.apply(&t) {
                Ok(n) => {
                    if n.center != cur.center || n.rate != cur.rate {
                        // Samples of the old frequency are still in the driver's queue.
                        settle = n.rate.unwrap_or(0) as usize / 20;
                    }
                    wanted.merge(&t);
                    *cur = n;
                }
                Err(e) => {
                    if out.send(FromSource::Failed(format!("{e:#}"))).is_err() {
                        return Ok(());
                    }
                }
            }
            data = Instant::now();
            if out.send(state(src, cur, peak, lost)).is_err() {
                return Ok(());
            }
        }
        let rate = cur.rate.unwrap_or(1);
        let mut samples = vec![C32::default(); (rate as usize / 100).clamp(1024, 65_536)];
        let n = src.read(&mut samples)?;
        if n == 0 {
            anyhow::ensure!(data.elapsed() < Duration::from_secs(5), "no samples for 5 seconds");
            continue;
        }
        data = Instant::now();
        samples.truncate(n);
        if settle > 0 {
            settle = settle.saturating_sub(n);
            continue;
        }
        peak = samples.iter().fold(peak, |p, s| p.max(s.re.abs()).max(s.im.abs()));
        let b = Block { samples, center: cur.center.unwrap_or(0.0), rate };
        match out.try_send(FromSource::Block(b)) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => lost += 1,
            Err(TrySendError::Disconnected(_)) => return Ok(()),
        }
        if report.elapsed() >= Duration::from_secs(1) {
            report = Instant::now();
            if let Err(TrySendError::Disconnected(_)) = out.try_send(state(src, cur, peak, lost)) {
                return Ok(());
            }
            peak = 0.0;
        }
    }
}

#[derive(Default)]
struct Engine {
    clients: HashMap<ClientId, Client>,
    state: DeviceState,
    center: f64,
    rate: u32,
    meter: sdrdeck_proto::host::Meter,
}

impl Engine {
    fn run(mut self, cmds: Receiver<Command>, data: Receiver<FromSource>, tune: Sender<Tuning>) {
        let mut analyzer: Option<Analyzer> = None;
        let mut avg = spectrum::Averager::new(0);
        let mut power = Vec::new();
        loop {
            loop {
                match cmds.try_recv() {
                    Ok(c) => self.command(c, &tune),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => return,
                }
            }
            match data.recv_timeout(Duration::from_millis(50)) {
                Ok(FromSource::Block(b)) => {
                    if analyzer.is_none() || b.center != self.center || b.rate != self.rate {
                        self.center = b.center;
                        self.rate = b.rate;
                        let a = Analyzer::new(b.rate);
                        avg = spectrum::Averager::new(a.size());
                        analyzer = Some(a);
                        for c in self.clients.values_mut() {
                            for v in c.views.values_mut() {
                                v.acc.clear();
                                v.ticks = 0;
                            }
                            for id in c.taps.keys().copied().collect::<Vec<_>>() {
                                Self::place(b.center, b.rate, c, id);
                            }
                        }
                    }
                    let Some(a) = analyzer.as_mut() else { continue };
                    let clients = &mut self.clients;
                    let (center, rate) = (self.center, self.rate);
                    let watched = clients.values().any(|c| !c.views.is_empty());
                    a.push(&b.samples, |s, i| {
                        if watched {
                            avg.add(s);
                        }
                        if avg.count() == TICK_BLOCKS {
                            avg.take(&mut power);
                            for c in clients.values_mut() {
                                Self::draw(c, &power, center, rate);
                            }
                        }
                        for c in clients.values_mut() {
                            Self::feed(c, s, i);
                        }
                    });
                }
                Ok(FromSource::State(s)) => {
                    self.state = s;
                    let m = FromEdge::State { state: self.state.clone() };
                    self.clients.values_mut().for_each(|c| c.tell(&m));
                }
                Ok(FromSource::Failed(message)) => {
                    let m = FromEdge::Error { message };
                    self.clients.values_mut().for_each(|c| c.tell(&m));
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    fn command(&mut self, c: Command, tune: &Sender<Tuning>) {
        match c {
            Command::Connect(id, tx) => {
                let mut c = Client { tx, views: HashMap::new(), taps: BTreeMap::new(), dropped: 0 };
                c.tell(&FromEdge::Ready);
                c.tell(&FromEdge::State { state: self.state.clone() });
                self.clients.insert(id, c);
            }
            Command::Disconnect(id) => {
                self.clients.remove(&id);
            }
            Command::Message(id, m) => {
                let (center, rate) = (self.center, self.rate);
                let Some(c) = self.clients.get_mut(&id) else { return };
                match m {
                    ToEdge::Auth { .. } => {}
                    ToEdge::Tune { tuning } => {
                        let _ = tune.send(tuning);
                    }
                    ToEdge::SetView { id, center, span, bins, fps } => {
                        if !(center.is_finite() && span > 0.0 && (16..=16_384).contains(&bins) && fps > 0.0)
                            || (c.views.len() >= MAX_VIEWS && !c.views.contains_key(&id))
                        {
                            return c.tell(&FromEdge::Error { message: "invalid view".into() });
                        }
                        let every = (TICKS_PER_SECOND / fps).round().clamp(1.0, 1500.0) as u32;
                        c.views.insert(id, View { center, span, bins: bins as usize, every, ticks: 0, acc: vec![] });
                    }
                    ToEdge::CloseView { id } => {
                        c.views.remove(&id);
                    }
                    ToEdge::SetChannel { id, freq, rate: r, low, high } => {
                        if !(freq.is_finite() && low < high && rate_supported(r))
                            || (c.taps.len() >= MAX_CHANNELS && !c.taps.contains_key(&id))
                        {
                            return c.tell(&FromEdge::Error { message: "invalid channel".into() });
                        }
                        let new = Tap { freq, rate: r, low, high, seq: 0, chan: None, out: vec![], reported: None };
                        match c.taps.get_mut(&id) {
                            // Keep the stream going while the user turns the dial.
                            Some(t) if t.rate == r && t.chan.is_some() && (freq - center).abs() < rate as f64 / 2.0 => {
                                if let Some(ch) = t.chan.as_mut() {
                                    ch.set_offset(freq - center, r);
                                    if t.low != low || t.high != high {
                                        ch.set_filter(r, low, high);
                                    }
                                }
                                (t.freq, t.low, t.high) = (freq, low, high);
                            }
                            _ => {
                                c.taps.insert(id, new);
                                Self::place(center, rate, c, id);
                            }
                        }
                    }
                    ToEdge::CloseChannel { id } => {
                        c.taps.remove(&id);
                    }
                    ToEdge::Ping { t } => {
                        let host = Some(self.meter.read());
                        c.tell(&FromEdge::Pong { t, host });
                    }
                }
            }
        }
    }

    /// (Re)build the channel for the current span and tell the client if its status changed.
    fn place(center: f64, rate: u32, c: &mut Client, id: u32) {
        let Some(t) = c.taps.get_mut(&id) else { return };
        let off = t.freq - center;
        let reason = if rate == 0 {
            Some("no signal from the receiver yet")
        } else if t.rate > rate {
            Some("the channel is wider than the received span")
        } else if off.abs() >= rate as f64 / 2.0 {
            Some("outside the received span")
        } else {
            None
        };
        t.out.clear();
        t.chan = reason.is_none().then(|| Channel::new(rate, off, t.rate, t.low, t.high));
        if t.reported != Some(reason.is_none()) {
            t.reported = Some(reason.is_none());
            c.tell(&FromEdge::ChannelStatus { id, active: reason.is_none(), reason: reason.map(Into::into) });
        }
    }

    fn draw(c: &mut Client, power: &[f32], center: f64, rate: u32) {
        let mut frames = vec![];
        for (&id, v) in c.views.iter_mut() {
            v.ticks += 1;
            if v.every > 1 {
                v.acc.resize(power.len(), 0.0);
                v.acc.iter_mut().zip(power).for_each(|(a, p)| *a += p);
                if v.ticks < v.every {
                    continue;
                }
                let k = 1.0 / v.ticks as f32;
                v.acc.iter_mut().for_each(|a| *a *= k);
            }
            let src = if v.every > 1 { &v.acc[..] } else { power };
            let db = spectrum::render(src, rate as f64, v.center - center, v.span, v.bins, DB_MIN);
            frames.push(Frame::Spectrum(SpectrumFrame {
                view: id,
                time_ms: now_ms(),
                center: v.center,
                span: v.span,
                bins: db.into_iter().map(db_to_u8).collect(),
            }));
            v.ticks = 0;
            v.acc.fill(0.0);
        }
        frames.iter().for_each(|f| c.send(f));
    }

    fn feed(c: &mut Client, s: &[C32], index: u64) {
        let mut frames = vec![];
        for (&id, t) in c.taps.iter_mut() {
            let Some(ch) = t.chan.as_mut() else { continue };
            t.out.clear();
            ch.process(s, index, &mut t.out);
            let peak = t.out.iter().fold(1e-9f32, |p, v| p.max(v.re.abs()).max(v.im.abs()));
            let k = 32_767.0 / peak;
            let data = t.out.iter().flat_map(|v| [(v.re * k) as i16, (v.im * k) as i16]).collect();
            frames.push(Frame::Iq(IqFrame { channel: id, seq: t.seq, rate: t.rate, scale: 1.0 / k, data }));
            t.seq += 1;
        }
        frames.iter().for_each(|f| c.send(f));
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

