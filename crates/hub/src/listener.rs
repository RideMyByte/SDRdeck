//! One WebSocket per browser: waterfall, audio, meter and live events.
use crate::{dab::{self, Dab}, digital::{self, Digital, Talk}, reference, scanner::{Action, Range, Scanner}, auth::{Role, User}, edge::{Channel, ChannelMsg, View}, now_ms, station::{self, Settings}, web, Shared};
use axum::extract::ws::{Message, WebSocket};
use sdrdeck_dsp::{demod::{Demodulator, Mode, Squelch}, denoise::Denoiser, C32};
use sdrdeck_proto::Tuning;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::broadcast::error::RecvError;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Command {
    View { center: f64, span: f64, bins: u32, fps: f32 },
    CloseView,
    /// The page is out of sight, since `for_ms`, or on screen again.
    Background { hidden: bool, #[serde(default)] for_ms: u64 },
    /// Yes, the running recording with this key may end for what comes next.
    Interrupt { key: String },
    /// Answer to the question whether others may have the receiver.
    Share { keep: bool },
    /// No longer wait for the receiver.
    Waive,
    /// Put the middle of the received span there, for wandering along the bands.
    Pan { center: f64 },
    /// Show a frequency without listening to it.
    Look { freq: f64 },
    /// Start listening or change the settings. The receiver is retuned if that is needed and allowed.
    Listen { freq: f64, mode: String, low: Option<f64>, high: Option<f64>, squelch: Option<f32>,
        /// Squelch that finds its level by itself.
        #[serde(default)] auto_squelch: bool,
        /// Noise reduction, 0 to 1.
        #[serde(default)] denoise: f32, #[serde(default)] opus: bool,
        /// Noise blanker and automatic notch.
        #[serde(default)] blanker: bool, #[serde(default)] notch: bool,
        /// Digital voice only, like a radio set to DMR: never the analogue sound of the channel.
        #[serde(default)] digital_only: bool,
        /// DAB only: number of the station.
        #[serde(default)] service: Option<u32> },
    Stop,
    /// Look for conversations in these ranges. `locked` channels are passed over.
    Scan { ranges: Vec<Range>, hang: f64, #[serde(default)] locked: Vec<f64>, #[serde(default)] denoise: f32, #[serde(default)] opus: bool },
    /// Leave the current channel, with `lock` for the rest of the scan.
    ScanSkip { #[serde(default)] lock: bool },
    ScanStop,
    /// Direct control of the device, administrators only.
    Tune { tuning: Tuning },
}

/// Binary messages to the browser start with one of these.
const SPECTRUM: u8 = 1;
const AUDIO: u8 = 2;

struct Audio {
    ch: Channel,
    demod: Demodulator,
    encoder: Option<opus::Encoder>,
    pcm: Vec<f32>,
    freq: f64,
    meter: Instant,
    speech: Speech,
    digital: Option<Digital>,
    /// Never play the analogue sound while a digital voice decoder runs.
    digital_only: bool,
    auto: bool,
    /// Expected in the passband without a signal, dBFS.
    noise: Option<f32>,
    passband: (f64, f64),
    denoiser: Option<Denoiser>,
}
/// How the listener wants it to sound.
#[derive(Clone, Copy, Default)]
struct Sound {
    squelch: Option<f32>,
    auto: bool,
    denoise: f32,
    opus: bool,
    blanker: bool,
    notch: bool,
    digital_only: bool,
}

/// Tells speech from data, noise and empty carriers: speech is loud and quiet in turns. Measured on
/// air, the loudness of 100 ms pieces spreads over 7 to 20 dB for speech and about 1 dB for the rest.
#[derive(Default)]
struct Speech {
    levels: std::collections::VecDeque<f32>,
    sum: f32,
    n: usize,
}
impl Speech {
    const WINDOW: usize = 60;
    const SPREAD_DB: f32 = 3.0;
    fn add(&mut self, pcm: &[f32], block: usize) {
        for v in pcm {
            self.sum += v * v;
            self.n += 1;
            if self.n >= block {
                self.levels.push_back(sdrdeck_dsp::db(self.sum / self.n as f32 + 1e-9));
                (self.sum, self.n) = (0.0, 0);
                if self.levels.len() > Self::WINDOW {
                    self.levels.pop_front();
                }
            }
        }
    }
    /// Certain after six seconds without any change in loudness.
    fn absent(&self) -> bool {
        let mut v: Vec<f32> = self.levels.iter().copied().collect();
        v.sort_by(f32::total_cmp);
        v.len() == Self::WINDOW && v[Self::WINDOW * 9 / 10] - v[Self::WINDOW / 10] < Self::SPREAD_DB
    }
}

static SCANS: AtomicUsize = AtomicUsize::new(0);
/// Is somebody searching at the moment?
pub fn searching() -> bool {
    SCANS.load(Ordering::Relaxed) > 0
}
struct Searching;
impl Searching {
    fn begin() -> Self {
        SCANS.fetch_add(1, Ordering::Relaxed);
        Self
    }
}
impl Drop for Searching {
    fn drop(&mut self) {
        SCANS.fetch_sub(1, Ordering::Relaxed);
    }
}
struct Scan {
    _on: Searching,
    core: Scanner,
    view: View,
    sound: Sound,
    /// When the receiver was last asked to move.
    moved: Instant,
    settled: Option<Instant>,
}
/// Time after a retune until the spectrum shows the new place only.
const SETTLE: Duration = Duration::from_millis(350);

struct Presence(Shared, Role, i64, String, u64);
/// Pages open per signed-in account, by name.
static ONLINE: Mutex<BTreeMap<String, usize>> = Mutex::new(BTreeMap::new());
pub fn online() -> BTreeMap<String, usize> {
    ONLINE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}
impl Presence {
    fn new(a: Shared, u: &User, id: u64) -> Self {
        let role = u.role;
        a.listeners.fetch_add(1, Ordering::Relaxed);
        if role > Role::Guest {
            *ONLINE.lock().unwrap_or_else(|e| e.into_inner()).entry(u.name.clone()).or_default() += 1;
            a.auth.seen(u.id);
        }
        if role > Role::Guest {
            members().insert(id, Member { role, used: Instant::now(), sound: false, gave: false });
        }
        Self(a, role, u.id, u.name.clone(), id)
    }
}
impl Drop for Presence {
    fn drop(&mut self) {
        self.0.listeners.fetch_sub(1, Ordering::Relaxed);
        if self.1 > Role::Guest {
            let mut on = ONLINE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(n) = on.get_mut(&self.3) {
                *n -= 1;
                if *n == 0 {
                    on.remove(&self.3);
                }
            }
            drop(on);
            self.0.auth.seen(self.2);
        }
        members().remove(&self.4);
    }
}

/// Measurements of the hub itself. Nobody is asked about these; they end by themselves.
static HOLDS: AtomicUsize = AtomicUsize::new(0);
/// Keeps visitors off the receiver while the hub itself measures.
pub struct Hold;
pub fn hold() -> Hold {
    HOLDS.fetch_add(1, Ordering::Relaxed);
    Hold
}
impl Drop for Hold {
    fn drop(&mut self) {
        HOLDS.fetch_sub(1, Ordering::Relaxed);
    }
}

/// A connected account. It keeps the receiver from those below it while it uses it.
struct Member {
    role: Role,
    /// Last time it chose something, or came.
    used: Instant,
    /// It is listening or searching.
    sound: bool,
    /// It let others have the receiver, until it moves the receiver again.
    gave: bool,
}
impl Member {
    fn keeps(&self, from: Role) -> bool {
        self.role > from && !self.gave && (self.sound || self.used.elapsed() < UNUSED)
    }
}
static MEMBERS: Mutex<BTreeMap<u64, Member>> = Mutex::new(BTreeMap::new());
fn members() -> std::sync::MutexGuard<'static, BTreeMap<u64, Member>> {
    MEMBERS.lock().unwrap_or_else(|e| e.into_inner())
}
/// An open page without sound that nobody touched for this long is not in use.
const UNUSED: Duration = Duration::from_secs(10 * 60);
/// Somebody else wants the receiver. Those who keep it are asked once; no answer means yes.
#[derive(Clone, Copy)]
struct Request {
    /// The one who asked. Accounts above this role are asked.
    from: Role,
    until: Instant,
}
#[derive(Default)]
struct Requests {
    open: Option<Request>,
    /// Connections that wait for the answer. If all of them leave, the question is dropped.
    waiting: BTreeSet<u64>,
    /// This connection chose to keep the receiver; until then, or until it leaves, nobody is asked again.
    quiet: Option<(u64, Instant)>,
}
static REQUESTS: Mutex<Requests> = Mutex::new(Requests { open: None, waiting: BTreeSet::new(), quiet: None });
fn requests() -> std::sync::MutexGuard<'static, Requests> {
    REQUESTS.lock().unwrap_or_else(|e| e.into_inner())
}
/// Time to answer.
pub static ANSWER_MS: AtomicU64 = AtomicU64::new(45_000);
const QUIET: Duration = Duration::from_secs(15 * 60);
/// The open request, after its time is up everybody who was asked has let go.
fn request() -> Option<Request> {
    let mut q = requests();
    let r = q.open?;
    let mut m = members();
    if q.waiting.is_empty() {
        q.open = None;
    } else if r.until <= Instant::now() {
        m.values_mut().filter(|m| m.role > r.from).for_each(|m| m.gave = true);
    }
    if !m.values().any(|m| m.keeps(r.from)) {
        q.open = None;
        q.waiting.clear();
    }
    q.open
}

/// Visitors that are listening.
struct Seat {
    /// When they last chose something and got it.
    chosen: Instant,
    /// Needs a helper program, which costs far more than plain demodulation.
    heavy: bool,
}
static SEATS: Mutex<BTreeMap<u64, Seat>> = Mutex::new(BTreeMap::new());
static VISITORS: AtomicUsize = AtomicUsize::new(0);
static TURNED: Mutex<Option<Instant>> = Mutex::new(None);
const MAX_SEATS: usize = 6;
const MAX_HEAVY: usize = 2;
/// One visitor keeps the receiver this long after the last choice; then others may move it.
const TURN: Duration = Duration::from_secs(15 * 60);
/// Shortest time between two moves by visitors.
const PACE: Duration = Duration::from_millis(1000);
/// One connection through the public entrance.
pub struct Share;
impl Share {
    pub fn enter(max: usize) -> Option<Self> {
        VISITORS.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| (n < max).then_some(n + 1)).ok().map(|_| Self)
    }
}
impl Drop for Share {
    fn drop(&mut self) {
        VISITORS.fetch_sub(1, Ordering::Relaxed);
    }
}
/// The state of the receiver without anything about the house it stands in.
fn outline(s: &crate::edge::EdgeStatus) -> crate::edge::EdgeStatus {
    let d = &s.device;
    crate::edge::EdgeStatus {
        connected: s.connected,
        device: sdrdeck_proto::DeviceState {
            info: sdrdeck_proto::DeviceInfo { freq_min: d.info.freq_min, freq_max: d.info.freq_max, ..Default::default() },
            tuning: Tuning { center: d.tuning.center, rate: d.tuning.rate, ..Default::default() },
            running: d.running,
            usable_bandwidth: d.usable_bandwidth,
            ..Default::default()
        },
        ..Default::default()
    }
}

/// A page nobody looks at loses its connection after this time, with or without sound: a forgotten tab must
/// not keep the receiver. The hub counts itself, because telephones stop the scripts of such pages while the
/// browser goes on answering pings.
pub static BACKGROUND_MS: AtomicU64 = AtomicU64::new(5 * 60_000);
/// When a page has to go. Saying again that it is out of sight never gives it more time.
fn leave_at(now: Instant, before: Option<Instant>, hidden: bool, for_ms: u64) -> Option<Instant> {
    let left = BACKGROUND_MS.load(Ordering::Relaxed).saturating_sub(for_ms);
    hidden.then(|| before.unwrap_or(now + Duration::from_millis(left)))
}

struct Session {
    app: Shared,
    user: User,
    view: Option<View>,
    audio: Option<Audio>,
    dab: Option<Dab>,
    scan: Option<Scan>,
    /// Set while the page is out of sight.
    leave: Option<Instant>,
    /// This page shows the question whether others may have the receiver.
    asked: bool,
    /// This one waits for the answer to that question.
    waits: bool,
    /// The recording that this person agreed to cut short, and when. Later parts of it are asked about again.
    leaves: Option<(String, Instant)>,
    /// Number for decoders that follow the listener.
    id: u64,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.app.decoders.follow(self.id, None);
        SEATS.lock().unwrap().remove(&self.id);
        requests().waiting.remove(&self.id);
    }
}

async fn next_scan(s: &mut Option<Scan>) -> Option<sdrdeck_proto::SpectrumFrame> {
    match s { Some(s) => s.view.rx.recv().await, None => std::future::pending().await }
}
async fn next_spectrum(v: &mut Option<View>) -> Option<sdrdeck_proto::SpectrumFrame> {
    match v { Some(v) => v.rx.recv().await, None => std::future::pending().await }
}
async fn next_iq(a: &mut Option<Audio>) -> Option<ChannelMsg> {
    match a { Some(a) => a.ch.rx.recv().await, None => std::future::pending().await }
}
async fn next_dab(d: &mut Option<Dab>) -> Option<dab::Out> {
    match d { Some(d) => d.from.recv().await, None => std::future::pending().await }
}
async fn next_signals(r: &mut Option<tokio::sync::watch::Receiver<crate::signals::Report>>) -> Option<crate::signals::Report> {
    match r {
        Some(x) => {
            x.changed().await.ok()?;
            Some(x.borrow_and_update().clone())
        }
        None => std::future::pending().await,
    }
}
fn text(v: Value) -> Message {
    Message::Text(v.to_string().into())
}
/// Whole seconds until then.
fn left(t: Instant) -> u64 {
    t.saturating_duration_since(Instant::now()).as_millis().div_ceil(1000) as u64
}
fn notice(code: &str, detail: &str) -> Message {
    text(json!({"type": "notice", "code": code, "detail": detail}))
}

pub async fn run(app: Shared, user: User, token: Option<String>, mut ws: WebSocket) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let _here = Presence::new(app.clone(), &user, id);
    let public = user.role == Role::Public;
    let hidden = web::hidden(&app, &user);
    let (mut status, mut errors, mut events) = (app.edge.status(), app.edge.errors(), app.events.subscribe());
    let (mut plans, mut passes) = (app.planner.notices(), crate::meshlog::passes());
    status.mark_changed();
    let mut signals = app.signals.get().cloned();
    let mut tick = tokio::time::interval(Duration::from_secs(20));
    let mut last_status = Instant::now() - Duration::from_secs(1);
    let mut s = Session { app: app.clone(), user, view: None, audio: None, dab: None, scan: None, leave: None, asked: false, waits: false, leaves: None, id };
    loop {
        if s.leave.is_some_and(|t| t <= Instant::now()) {
            let _ = tokio::time::timeout(Duration::from_secs(2), ws.send(notice("background", ""))).await;
            return;
        }
        s.app.decoders.follow(s.id, s.audio.as_ref().map(|a| (a.demod.mode().name().to_string(), a.freq)).or(s.dab.as_ref().map(|d| (d.kind.clone(), d.freq))));
        let out: Vec<Message> = tokio::select! {
            m = ws.recv() => match m {
                Some(Ok(Message::Text(t))) => match serde_json::from_str(&t) {
                    Ok(c) if public => s.visitor(c),
                    Ok(c) => s.command(c),
                    Err(e) => vec![notice("bad_request", &e.to_string())],
                },
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                _ => vec![],
            },
            Some(f) = next_spectrum(&mut s.view) => {
                let mut b = Vec::with_capacity(32 + f.bins.len());
                b.extend([SPECTRUM, 0, 0, 0, 0, 0, 0, 0]);
                b.extend(f.center.to_le_bytes());
                b.extend(f.span.to_le_bytes());
                b.extend((f.time_ms as f64).to_le_bytes());
                b.extend(f.bins);
                vec![Message::Binary(b.into())]
            }
            Some(f) = next_scan(&mut s.scan) => s.scanned(f),
            Some(m) = next_iq(&mut s.audio) => match m {
                ChannelMsg::Iq(q) => {
                    let guest = s.user.role <= Role::Guest;
                    let mut out = s.audio.as_mut().map(|a| a.process(&q, &app, guest)).unwrap_or_default();
                    out.extend(s.drop_dull());
                    out
                }
                ChannelMsg::Status { active, reason } => vec![text(json!({"type": "channel", "active": active, "reason": reason}))],
            },
            o = next_dab(&mut s.dab) => s.dab_out(o),
            // Level updates arrive often; pass on at most a few per second.
            Ok(()) = status.changed(), if last_status.elapsed() > Duration::from_millis(200) => {
                last_status = Instant::now();
                let mut st = status.borrow_and_update().clone();
                if public {
                    let until = app.planner.holding().map(|j| json!({"name": "", "freq": 0, "end": j.end}));
                    vec![text(json!({"type": "status", "edge": outline(&st), "host": null, "same_host": false, "recording": until, "listeners": 0}))]
                } else {
                let mut own = reference::host();
                // The browser only needs to know whether both are the same machine.
                let same = st.host.as_ref().zip(own.as_ref()).is_some_and(|(a, b)| !a.boot.is_empty() && a.boot == b.boot);
                st.host.iter_mut().chain(own.iter_mut()).for_each(|h| h.boot.clear());
                vec![text(json!({"type": "status", "edge": st, "host": own, "same_host": same, "clock": crate::clock::current(), "recording": app.planner.busy.borrow().as_ref().map(|j| json!({"key": j.key, "name": j.name, "freq": j.freq, "end": j.end, "soft": j.soft, "decode": j.record == crate::planner::DECODE})), "listeners": app.listeners.load(Ordering::Relaxed), "online": if s.user.role > Role::Guest { json!(online().into_keys().collect::<Vec<_>>()) } else { Value::Null }}))]
                }
            }
            Some(v) = next_signals(&mut signals) => {
                s.follow_noise();
                let mut v = v;
                if public {
                    v.signals.retain(|x| !x.noise && web::public::open(x.center));
                    v.ripple = None;
                }
                vec![text(json!({"type": "signals", "signals": v.signals, "ripple": v.ripple, "fm": v.fm, "fm_left": app.survey_left.load(Ordering::Relaxed)}))]
            }
            Ok(n) = plans.recv() => if public {
                vec![text(json!({"type": "planned", "phase": n.phase, "job": {"key": "", "name": "", "freq": 0, "end": n.job.end}, "retune": n.retune}))]
            } else {
                vec![text(json!({"type": "planned", "phase": n.phase, "job": n.job, "retune": n.retune}))]
            },
            Ok(v) = passes.recv() => if s.user.role > Role::Guest { vec![text(v)] } else { vec![] },
            Ok(e) = errors.recv() => if public { vec![] } else { vec![notice("device", &e)] },
            e = events.recv() => match e {
                // Visitors only learn the names of radio stations.
                Ok(e) if public && (e.category != "radio" || !e.freq.is_some_and(web::public::open)) => vec![],
                Ok(e) if !hidden.contains(&e.decoder) => {
                    let e = if s.user.role <= Role::Guest { e.without_alert() } else { e };
                    vec![text(json!({"type": "event", "event": e}))]
                }
                Ok(_) | Err(RecvError::Lagged(_)) => vec![],
                Err(RecvError::Closed) => return,
            },
            _ = tick.tick() => {
                // Signing out or removing an account also ends running connections.
                if !public && app.auth.check(token.as_deref()).is_none_or(|u| u.id != s.user.id) {
                    let _ = ws.send(notice("signed_out", "")).await;
                    return;
                }
                vec![Message::Ping(Default::default())]
            }
            _ = tokio::time::sleep(Duration::from_millis(250)) => vec![],
        };
        for m in out.into_iter().chain(s.share()) {
            // A dead connection must not keep a channel busy.
            match tokio::time::timeout(Duration::from_secs(10), ws.send(m)).await {
                Ok(Ok(())) => {}
                _ => return,
            }
        }
    }
}

impl Session {
    /// What visitors may ask for: listening to what is meant for everybody, and nothing else.
    fn visitor(&mut self, c: Command) -> Vec<Message> {
        let mut wish = None;
        let c = match c {
            Command::Listen { freq, mode, squelch, auto_squelch, denoise, opus, service, .. } => {
                if !web::public::allowed(freq, &mode) {
                    return vec![notice("not_public", "")];
                }
                let heavy = matches!(mode.as_str(), "dab" | "drm");
                {
                    let mut s = SEATS.lock().unwrap();
                    let others = || s.iter().filter(|x| *x.0 != self.id);
                    if others().count() >= MAX_SEATS || heavy && others().filter(|x| x.1.heavy).count() >= MAX_HEAVY {
                        return vec![notice("full", "")];
                    }
                    let before = s.get(&self.id).map(|x| (x.chosen, x.heavy));
                    s.insert(self.id, Seat { chosen: before.map_or_else(Instant::now, |b| b.0), heavy });
                    wish = Some((freq, before));
                }
                // The usual filter of the mode: a wider one could reach beyond the band.
                Command::Listen { freq, mode, low: None, high: None, squelch, auto_squelch, denoise, opus, blanker: false, notch: false, digital_only: false, service }
            }
            Command::Stop | Command::Background { .. } | Command::Waive => c,
            Command::Look { freq } if web::public::open(freq) => c,
            // Sent by every browser, but there is no picture of the spectrum here.
            Command::View { .. } | Command::CloseView => return vec![],
            _ => return vec![notice("not_public", "")],
        };
        let now = |s: &Self| s.audio.as_ref().map(|a| a.freq).or(s.dab.as_ref().map(|d| d.freq));
        let was = now(self);
        let out = self.command(c);
        let is = now(self);
        let mut seats = SEATS.lock().unwrap();
        match (is, wish, seats.get_mut(&self.id)) {
            (None, _, _) => drop(seats.remove(&self.id)),
            // Sound settings do not prolong the turn, nor does a wish that was refused.
            (Some(f), Some((freq, _)), Some(s)) if f == freq && was != is => s.chosen = Instant::now(),
            (Some(f), Some((freq, Some(b))), Some(s)) if f != freq => s.heavy = b.1,
            _ => {}
        }
        drop(seats);
        out
    }
    fn command(&mut self, c: Command) -> Vec<Message> {
        // Whoever chooses again waits only for what was chosen last.
        let chosen = matches!(c, Command::Listen { .. } | Command::Look { .. } | Command::Pan { .. } | Command::Scan { .. } | Command::Tune { .. });
        if chosen {
            self.waits = false;
        }
        let out = self.obey(c);
        if chosen && !self.waits {
            requests().waiting.remove(&self.id);
        }
        out
    }
    fn obey(&mut self, c: Command) -> Vec<Message> {
        if matches!(c, Command::Listen { .. } | Command::Look { .. } | Command::Pan { .. } | Command::Scan { .. } | Command::ScanSkip { .. } | Command::Tune { .. }) {
            if let Some(m) = members().get_mut(&self.id) {
                m.used = Instant::now();
            }
        }
        match c {
            Command::View { center, span, bins, fps } => {
                if !center.is_finite() || !span.is_finite() || span <= 0.0 || !fps.is_finite() {
                    return vec![notice("bad_request", "view")];
                }
                let (bins, fps) = (bins.clamp(64, 4096), fps.clamp(1.0, 25.0));
                match &self.view {
                    Some(v) => v.set(center, span, bins, fps),
                    None => self.view = Some(self.app.edge.view(center, span, bins, fps)),
                }
                vec![]
            }
            Command::CloseView => {
                self.view = None;
                vec![]
            }
            Command::Share { keep } => {
                if let (Some(r), true) = (request(), self.user.role > Role::Guest) {
                    let mut q = requests();
                    let mut m = members();
                    if let Some(m) = m.get_mut(&self.id).filter(|m| m.role > r.from) {
                        (m.gave, m.used) = (!keep, Instant::now());
                        if keep {
                            *q = Requests { quiet: Some((self.id, Instant::now() + QUIET)), ..Default::default() };
                        }
                    }
                }
                vec![]
            }
            Command::Interrupt { key } => {
                if let Some(j) = self.app.planner.holding().filter(|j| j.key == key && self.may_end(j)) {
                    // What ranks below people ends by itself once the receiver leaves, and may go on later.
                    if !j.soft {
                        self.app.planner.give_up(&key);
                    }
                    self.leaves = Some((key, Instant::now()));
                }
                vec![]
            }
            Command::Waive => {
                self.waits = false;
                requests().waiting.remove(&self.id);
                vec![]
            }
            Command::Background { hidden, for_ms } => {
                self.leave = leave_at(Instant::now(), self.leave, hidden, for_ms);
                vec![]
            }
            Command::Stop => {
                self.scan = None;
                self.audio = None;
                self.dab = None;
                vec![]
            }
            Command::Tune { tuning } => {
                if self.user.role < Role::Admin {
                    return vec![notice("not_allowed", "")];
                }
                if let Some(m) = self.reserved() {
                    return vec![m];
                }
                self.claim();
                self.app.edge.tune(tuning);
                vec![]
            }
            Command::Look { freq } if freq.is_finite() && freq >= 0.0 => self.reach(freq, 10e3, false).unwrap_or_else(|m| vec![m]),
            Command::Pan { center } if center.is_finite() && center >= 0.0 => self.pan(center),
            Command::Pan { .. } => vec![notice("bad_request", "frequency")],
            Command::Look { .. } => vec![notice("bad_request", "frequency")],
            Command::Scan { ranges, hang, locked, denoise, opus } => self.scan(ranges, hang, locked, Sound { auto: true, denoise, opus, ..Default::default() }),
            Command::ScanSkip { lock } => match self.scan.as_mut().and_then(|s| s.core.skip(lock, now_ms())) {
                Some(a) => self.act(a),
                None => vec![],
            },
            Command::ScanStop => self.end_scan("stopped"),
            Command::Listen { freq, mode, low, high, squelch, auto_squelch, denoise, opus, blanker, notch, digital_only, service } => {
                self.scan = None;
                if matches!(mode.as_str(), "dab" | "drm" | "rade") {
                    return self.listen_helper(&mode, freq, service, opus);
                }
                self.dab = None;
                self.listen(freq, &mode, low, high, Sound { squelch, auto: auto_squelch, denoise, opus, blanker, notch, digital_only })
            }
        }
    }

    fn may_end(&self, j: &crate::planner::Job) -> bool {
        self.user.role == Role::Admin || j.soft && self.user.role == Role::Listener
    }
    /// A running recording keeps the receiver, until somebody who may end it was asked and agreed.
    fn reserved(&self) -> Option<Message> {
        let j = self.app.planner.holding().filter(|j| !self.leaves.as_ref().is_some_and(|(k, t)| *k == j.key && t.elapsed() < Duration::from_secs(60)))?;
        let ask = self.may_end(&j).then_some(&j.key);
        Some(text(json!({"type": "notice", "code": "recording", "detail": if self.user.role == Role::Public { "" } else { &j.name }, "until": j.end, "ask": ask})))
    }

    /// Whoever moves the receiver has it from now on.
    fn claim(&self) {
        if let Some(m) = members().get_mut(&self.id) {
            m.gave = false;
        }
    }
    /// Those above who use the receiver are asked, if `ask`. Tells what to say to the one who has to wait.
    fn kept_by_others(&mut self, ask: bool) -> Option<Message> {
        let from = self.user.role;
        request();
        let mut q = requests();
        if !members().values().any(|m| m.keeps(from)) {
            return None;
        }
        if !ask {
            self.waits = q.waiting.contains(&self.id);
            return Some(notice("operator", ""));
        }
        if q.quiet.is_some_and(|(id, t)| t > Instant::now() && members().contains_key(&id)) {
            return Some(notice("operator", ""));
        }
        let until = Instant::now() + Duration::from_millis(ANSWER_MS.load(Ordering::Relaxed));
        // A visitor needs everybody's consent, an account only that of the administrators.
        let r = q.open.get_or_insert(Request { from, until });
        r.from = r.from.min(from);
        let seconds = left(r.until);
        q.waiting.insert(self.id);
        self.waits = true;
        Some(text(json!({"type": "notice", "code": "asked", "detail": "", "seconds": seconds})))
    }
    /// Pass on questions and answers about sharing the receiver.
    fn share(&mut self) -> Vec<Message> {
        let r = request();
        let mut out = vec![];
        let (keeps, gave) = {
            let mut m = members();
            match m.get_mut(&self.id) {
                Some(m) => {
                    m.sound = self.audio.is_some() || self.dab.is_some() || self.scan.is_some();
                    (r.is_some_and(|r| m.keeps(r.from)), m.gave)
                }
                None => (false, false),
            }
        };
        if keeps != self.asked {
            self.asked = keeps;
            out.push(text(json!({"type": "wanted", "seconds": r.filter(|_| keeps).map(|r| left(r.until)), "gave": gave})));
        }
        // A search would take the receiver back at its next step.
        if gave && self.scan.is_some() {
            out.extend(self.end_scan("taken"));
        }
        if self.waits && r.is_none() {
            self.waits = false;
            let from = self.user.role;
            out.push(if members().values().any(|m| m.keeps(from)) { notice("operator", "") } else { text(json!({"type": "free"})) });
        }
        out
    }
    /// Why this person may not move the receiver now. Administrators have priority over accounts, those over visitors.
    fn barred(&mut self, ask: bool) -> Option<Message> {
        let no = match self.user.role {
            Role::Admin => None,
            Role::Listener => self.kept_by_others(ask),
            Role::Guest => Some(notice("out_of_range", "")),
            Role::Public => {
                if HOLDS.load(Ordering::Relaxed) > 0 {
                    return Some(notice("operator", ""));
                }
                if let Some(m) = self.kept_by_others(ask) {
                    return Some(m);
                }
                if SEATS.lock().unwrap().iter().any(|(id, s)| *id != self.id && s.chosen.elapsed() < TURN) {
                    return Some(notice("shared", ""));
                }
                let mut t = TURNED.lock().unwrap();
                if t.is_some_and(|t| t.elapsed() < PACE) {
                    return Some(notice("hurry", ""));
                }
                *t = Some(Instant::now());
                None
            }
        };
        if no.is_none() {
            self.claim();
        }
        no
    }

    fn scan(&mut self, ranges: Vec<Range>, hang: f64, locked: Vec<f64>, sound: Sound) -> Vec<Message> {
        let d = self.app.edge.status().borrow().device.clone();
        if let Some(m) = self.reserved() {
            return vec![m];
        }
        let core = match Scanner::new(ranges, hang, locked, d.usable_bandwidth) {
            Ok(c) => c,
            Err(e) => return vec![notice("bad_request", e)],
        };
        self.audio = None;
        self.dab = None;
        let c = core.center();
        // A view needs a place from the start; `hop` moves it.
        let view = self.app.edge.view(c, d.usable_bandwidth, 512, 8.0);
        self.scan = Some(Scan { _on: Searching::begin(), core, view, sound, moved: Instant::now(), settled: None });
        self.hop(c)
    }
    fn end_scan(&mut self, reason: &str) -> Vec<Message> {
        if self.scan.take().is_none() {
            return vec![];
        }
        self.audio = None;
        vec![text(json!({"type": "scan", "state": "off", "reason": reason}))]
    }
    fn hop(&mut self, c: f64) -> Vec<Message> {
        let d = self.app.edge.status().borrow().device.clone();
        if d.tuning.center != Some(c) {
            if let Some(m) = self.barred(true) {
                let mut out = self.end_scan("not_allowed");
                out.push(m);
                return out;
            }
            let t = Tuning { center: Some(c), ..station::plan(&Settings::load(&self.app.db), &d, c) };
            self.app.edge.tune(t);
        }
        let Some(s) = &mut self.scan else { return vec![] };
        s.moved = Instant::now();
        s.settled = None;
        s.core.reset();
        vec![text(json!({"type": "scan", "state": "search", "windows": s.core.windows()}))]
    }
    fn act(&mut self, a: Action) -> Vec<Message> {
        match a {
            Action::Hop(c) => self.hop(c),
            Action::Search => {
                self.audio = None;
                vec![text(json!({"type": "scan", "state": "search"}))]
            }
            Action::Hold { freq, mode } => {
                let sound = self.scan.as_ref().map(|s| s.sound).unwrap_or_default();
                let mut out = vec![text(json!({"type": "scan", "state": "hold", "freq": freq, "mode": mode}))];
                out.extend(self.listen(freq, &mode, None, None, sound));
                out
            }
        }
    }
    /// Leave a channel on which nobody speaks.
    fn drop_dull(&mut self) -> Vec<Message> {
        let Some(s) = self.scan.as_mut().filter(|_| self.audio.as_ref().is_some_and(|a| a.speech.absent())) else { return vec![] };
        let Some((freq, a)) = s.core.no_speech(now_ms()) else { return vec![] };
        let mut out = vec![text(json!({"type": "scan", "state": "no_speech", "freq": freq}))];
        out.extend(self.act(a));
        out
    }
    fn scanned(&mut self, f: sdrdeck_proto::SpectrumFrame) -> Vec<Message> {
        if let Some(m) = self.reserved() {
            let mut out = self.end_scan("recording");
            out.push(m);
            return out;
        }
        let st = self.app.edge.status().borrow().clone();
        let (d, Some(s)) = (st.device, &mut self.scan) else { return vec![] };
        let (c, span) = (s.core.center(), d.usable_bandwidth);
        if !st.connected || !d.running || d.tuning.center != Some(c) {
            // Somebody else moved the receiver, or it failed.
            return if s.moved.elapsed() > Duration::from_secs(8) { self.end_scan("taken") } else { vec![] };
        }
        let since = *s.settled.get_or_insert_with(Instant::now);
        let bins = (span / 250.0).clamp(512.0, 8192.0) as u32;
        if f.center != c || f.span != span || f.bins.len() != bins as usize {
            s.view.set(c, span, bins, 8.0);
            return vec![];
        }
        if since.elapsed() < SETTLE {
            return vec![];
        }
        if s.core.resize(span) {
            let c = s.core.center();
            return self.hop(c);
        }
        let db: Vec<f32> = f.bins.iter().map(|b| sdrdeck_proto::u8_to_db(*b)).collect();
        match s.core.frame(&db, c, span, now_ms()) {
            Some(a) => self.act(a),
            None => vec![],
        }
    }

    /// Antenna and gain come from the new place. The width stays, since it was chosen for looking around.
    fn pan(&mut self, center: f64) -> Vec<Message> {
        if let Some(m) = self.reserved() {
            return vec![m];
        }
        if let Some(m) = self.barred(true) {
            return vec![m];
        }
        let out = self.end_scan("taken");
        let d = self.app.edge.status().borrow().device.clone();
        let mut t = station::plan(&Settings::load(&self.app.db), &d, center);
        t.rate = dab::usual_rate(d.tuning.rate).or(d.tuning.rate).or(t.rate);
        let c = (center / 1e3).round() * 1e3;
        t.center = Some(if d.info.freq_max > d.info.freq_min { c.clamp(d.info.freq_min, d.info.freq_max) } else { c });
        self.app.edge.tune(t);
        out
    }
    /// Bring a frequency into the received range, retuning the receiver if that is needed and allowed.
    fn reach(&mut self, freq: f64, margin: f64, ask: bool) -> Result<Vec<Message>, Message> {
        let mut out = vec![];
        let st = self.app.edge.status().borrow().clone();
        let centre = st.device.tuning.center.unwrap_or(0.0);
        let inside = (freq - centre).abs() + margin <= st.device.usable_bandwidth / 2.0;
        if st.connected && !inside {
            if let Some(m) = self.reserved() {
                return Err(m);
            }
            if let Some(m) = self.barred(ask) {
                return Err(m);
            }
            let t = station::plan(&Settings::load(&self.app.db), &st.device, freq);
            out.push(text(json!({"type": "retuned", "center": t.center})));
            self.app.edge.tune(t);
        }
        Ok(out)
    }

    /// Keep the automatic squelch just above the noise.
    fn follow_noise(&mut self) {
        let Some(a) = &mut self.audio else { return };
        let (l, h) = a.passband;
        a.noise = self.app.signals.get().and_then(|s| s.borrow().floor.power(a.freq + l, a.freq + h));
        if a.auto {
            a.demod.set_squelch(Squelch::Auto(a.noise));
        }
    }

    /// DAB, DRM and FreeDV RADE: a helper makes the sound.
    fn listen_helper(&mut self, kind: &str, freq: f64, service: Option<u32>, opus: bool) -> Vec<Message> {
        self.audio = None;
        if !freq.is_finite() || freq <= 0.0 {
            return vec![notice("bad_request", "frequency")];
        }
        let (wide, missing) = (kind == "dab", format!("{kind}_missing"));
        if let Some(d) = self.dab.as_ref().filter(|d| d.freq == freq && d.kind == kind && d.encoder.is_some() == opus && !d.from.is_closed()) {
            service.filter(|_| wide).inspect(|s| d.select(*s));
            return vec![];
        }
        self.dab = None;
        let Some(m) = self.app.decoders.manifest(kind).filter(|m| self.app.decoders.is_enabled(m)) else { return vec![notice(&missing, "")] };
        let mut out = vec![];
        if wide {
            let d = self.app.edge.status().borrow().device.clone();
            if d.tuning.center != Some(freq) || d.tuning.rate.is_none_or(|r| r < dab::RATE) {
                if let Some(m) = self.reserved() {
                    return vec![m];
                }
                if let Some(m) = self.barred(true) {
                    return vec![m];
                }
                let Some(t) = dab::tuning(station::plan(&Settings::load(&self.app.db), &d, freq), &d, freq) else { return vec![notice("dab_rate", "")] };
                out.push(text(json!({"type": "retuned", "center": freq})));
                dab::save_rates(&self.app.db);
                self.app.edge.tune(t);
            }
        } else {
            match self.reach(freq, m.input.high, true) {
                Ok(v) => out = v,
                Err(m) => return vec![m],
            }
        }
        let started = opus.then(|| encoder(Mode::Wfm)).transpose().map_err(|e| e.to_string()).and_then(|e| Dab::start(&m, &self.app.edge, freq, service.filter(|_| wide), e, if wide { dab::RATE } else { m.input.rate }).map_err(|e| e.to_string()));
        match started {
            Ok(d) => self.dab = Some(d),
            Err(e) => out.push(notice("audio", &e)),
        }
        out
    }
    fn dab_out(&mut self, o: Option<dab::Out>) -> Vec<Message> {
        let Some(d) = &mut self.dab else { return vec![] };
        match o {
            None => {
                let missing = format!("{}_missing", d.kind);
                self.dab = None;
                vec![notice(&missing, "")]
            }
            Some(dab::Out::State(s)) => {
                if d.rate == dab::RATE {
                    dab::remember(&self.app.db, d.freq, &s);
                }
                vec![text(json!({"type": "dab", "freq": d.freq, "state": s}))]
            }
            Some(dab::Out::Status { active, reason }) => vec![text(json!({"type": "channel", "active": active, "reason": reason}))],
            Some(dab::Out::Level(v)) => {
                if d.meter.elapsed() < Duration::from_millis(150) {
                    return vec![];
                }
                d.meter = Instant::now();
                vec![text(json!({"type": "meter", "level": v, "noise": null, "open": true, "ctcss": null, "stereo": false, "freq": d.freq}))]
            }
            Some(dab::Out::Pcm(x)) => {
                d.pcm.extend(x);
                let mut out = vec![];
                while d.pcm.len() >= 1920 {
                    let x: Vec<f32> = d.pcm.drain(..1920).collect();
                    out.extend(sound(&x, 48_000, 2, &mut d.encoder));
                }
                out
            }
        }
    }

    fn listen(&mut self, freq: f64, mode: &str, low: Option<f64>, high: Option<f64>, sound: Sound) -> Vec<Message> {
        let Some(mode) = Mode::parse(mode).filter(|_| freq.is_finite() && freq >= 0.0) else { return vec![notice("bad_request", "mode")] };
        let half = mode.iq_rate() as f64 / 2.0;
        let d = mode.passband();
        let (low, high) = (low.unwrap_or(d.0).clamp(-half, half - 50.0), high.unwrap_or(d.1).clamp(-half + 50.0, half));
        if !(low.is_finite() && high.is_finite() && low < high) {
            return vec![notice("bad_request", "passband")];
        }
        let out = match self.reach(freq, high.abs().max(low.abs()).min(half), true) {
            Ok(m) => m,
            Err(m) => return vec![m],
        };
        // The channel centre differs from the dial for CW; the edge wants the passband relative to it.
        let o = mode.offset();
        let at = freq + o;
        // Clicks are only short in a wide channel; the narrow filter comes after the blanker.
        let (wide_low, wide_high) = if sound.blanker && mode.iq_rate() == 12_000 { (-5500.0, 5500.0) } else { (low - o, high - o) };
        match self.audio.as_mut().filter(|a| a.demod.mode() == mode && a.encoder.is_some() == sound.opus) {
            Some(a) => {
                a.ch.set(at, wide_low, wide_high);
                a.demod.set_passband(low, high);
                a.freq = freq;
            }
            None => {
                let encoder = match sound.opus.then(|| encoder(mode)).transpose() {
                    Ok(e) => e,
                    Err(e) => return vec![notice("audio", &e.to_string())],
                };
                // Close the old channel first so that the edge never carries both.
                self.audio = None;
                self.audio = Some(Audio {
                    ch: self.app.edge.channel(at, mode.iq_rate(), wide_low, wide_high),
                    demod: Demodulator::new(mode, low, high),
                    encoder,
                    pcm: vec![],
                    freq,
                    meter: Instant::now(),
                    speech: Speech::default(),
                    digital: None,
                    digital_only: false,
                    auto: false,
                    noise: None,
                    passband: (low, high),
                    denoiser: None,
                });
            }
        }
        if let Some(a) = &mut self.audio {
            match &mut a.digital {
                Some(d) if mode == Mode::Nfm && digital::expected(freq) => d.set(freq),
                d => {
                    *d = self.app.decoders.manifest("dv").filter(|_| mode == Mode::Nfm && digital::expected(freq)).filter(|m| self.app.decoders.is_enabled(m)).and_then(|m| Digital::start(&m, &self.app.edge, freq).map_err(|e| tracing::warn!("digital voice: {e}")).ok());
                }
            }
        }
        if let Some(a) = &mut self.audio {
            a.passband = (low, high);
            a.auto = sound.auto;
            a.digital_only = sound.digital_only;
            a.demod.set_cleaning(sound.blanker, sound.notch);
            if !a.auto {
                a.demod.set_squelch(sound.squelch.filter(|v| v.is_finite()).map_or(Squelch::Off, Squelch::Level));
            }
            let want = if sound.denoise.is_finite() && mode != Mode::Wfm { sound.denoise.clamp(0.0, 1.0) } else { 0.0 };
            match &mut a.denoiser {
                Some(d) if want > 0.0 => d.set_strength(want),
                d => *d = (want > 0.0).then(|| Denoiser::new(mode.audio_rate(), want)),
            }
        }
        self.follow_noise();
        out
    }
}

/// Names and towns come from a directory of people, so guests only get what was received.
fn describe(app: &Shared, t: &Talk, freq: f64, guest: bool) -> Value {
    let mut v = serde_json::to_value(t).unwrap_or_default();
    if guest || !digital::amateur(freq) {
        return v;
    }
    let c = app.db.conn();
    if let Some(p) = t.id.and_then(|i| reference::by_id(&c, i)).or_else(|| reference::by_call(&c, t.call.as_deref()?)) {
        if t.call.is_none() {
            v["call"] = p.call.clone().into();
        }
        v["person"] = serde_json::to_value(p).unwrap_or_default();
    }
    v
}

/// 20 ms of sound for the browser.
fn sound(x: &[f32], rate: u32, channels: usize, encoder: &mut Option<opus::Encoder>) -> Option<Message> {
    let mut b = vec![AUDIO, encoder.is_some() as u8, channels as u8, 0];
    b.extend(rate.to_le_bytes());
    match encoder {
        Some(e) => match e.encode_vec_float(x, 1500) {
            Ok(p) => b.extend(p),
            Err(e) => {
                tracing::warn!("opus: {e}");
                return None;
            }
        },
        None => b.extend(x.iter().flat_map(|v| ((v * 32_767.0) as i16).to_le_bytes())),
    }
    Some(Message::Binary(b.into()))
}
pub fn encoder(m: Mode) -> opus::Result<opus::Encoder> {
    let (ch, rate) = match m {
        Mode::Wfm => (opus::Channels::Stereo, 96_000),
        Mode::Am | Mode::Sam => (opus::Channels::Mono, 24_000),
        _ => (opus::Channels::Mono, 20_000),
    };
    let mut e = opus::Encoder::new(m.audio_rate(), ch, opus::Application::Audio)?;
    e.set_bitrate(opus::Bitrate::Bits(rate))?;
    // The default complexity costs a lot of processor time on a Raspberry Pi.
    e.set_complexity(4)?;
    Ok(e)
}

impl Audio {
    fn process(&mut self, q: &sdrdeck_proto::IqFrame, app: &Shared, guest: bool) -> Vec<Message> {
        let iq: Vec<C32> = q.data.chunks_exact(2).map(|c| C32::new(c[0] as f32, c[1] as f32) * q.scale).collect();
        let old = self.pcm.len();
        self.demod.process(&iq, &mut self.pcm);
        let mode = self.demod.mode();
        let (rate, ch) = (mode.audio_rate(), mode.channels());
        let mut out = vec![];
        let mut digital = false;
        if let Some(d) = &mut self.digital {
            let mut voice = vec![];
            for e in d.pump(&mut voice) {
                if let Err(e) = app.events.add(e) {
                    tracing::warn!("storing an event: {e:#}");
                }
            }
            let f = d.freq;
            out.extend(d.news(|t| describe(app, t, f, guest)).map(text));
            digital = d.holding() || self.digital_only;
            if digital {
                // The analogue demodulator only yields buzzing here.
                let n = self.pcm.len() - old;
                self.pcm.truncate(old);
                self.speech.add(if voice.is_empty() && !d.speaking() { &[0.0; 4096][..n.min(4096)] } else { &voice }, rate as usize / 10);
                self.pcm.extend(voice);
            }
        }
        if !digital {
            // Silence of a closed squelch says nothing about the kind of signal.
            if self.demod.is_open() {
                self.speech.add(&self.pcm[old..], rate as usize * ch / 10);
            }
            if let Some(d) = &mut self.denoiser {
                let x: Vec<f32> = self.pcm.drain(old..).collect();
                d.process(&x, &mut self.pcm);
            }
        }
        let frame = rate as usize / 50 * ch;
        while self.pcm.len() >= frame {
            let x: Vec<f32> = self.pcm.drain(..frame).map(|v| v.clamp(-1.0, 1.0)).collect();
            // Nothing is sent while the squelch is closed.
            if !self.demod.is_open() && !digital {
                continue;
            }
            out.extend(sound(&x, rate, ch, &mut self.encoder));
        }
        if self.meter.elapsed() > Duration::from_millis(150) {
            self.meter = Instant::now();
            out.push(text(json!({
                "type": "meter", "level": self.demod.level(), "noise": self.noise, "open": self.demod.is_open(), "ctcss": self.demod.ctcss(), "stereo": self.demod.stereo(), "freq": self.freq,
            })));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, SeedableRng};

    #[test]
    fn pages_out_of_sight_have_to_go() {
        let (t, min) = (Instant::now(), Duration::from_secs(60));
        let first = leave_at(t, None, true, 0);
        assert_eq!(first, Some(t + 5 * min));
        assert_eq!(leave_at(t + min, first, true, 0), first, "no more time by asking again");
        assert_eq!(leave_at(t, None, true, 240_000), Some(t + min), "time before a new connection counts");
        assert_eq!(leave_at(t, None, true, u64::MAX), Some(t));
        assert_eq!(leave_at(t, first, false, 0), None);
    }

    #[test]
    fn speech_is_told_from_noise() {
        let mut r = rand::rngs::StdRng::seed_from_u64(1);
        let mut test = |gain: fn(usize) -> f32| {
            let mut s = Speech::default();
            let x: Vec<f32> = (0..24_000 * 7).map(|i| r.gen_range(-0.3..0.3) * gain(i)).collect();
            s.add(&x[..24_000 * 5], 2400);
            assert!(!s.absent(), "too early");
            s.add(&x[24_000 * 5..], 2400);
            s.absent()
        };
        assert!(test(|_| 1.0) && test(|_| 0.0));
        // Syllables and pauses, and a single sentence within the window.
        assert!(!test(|i| if i / 6000 % 3 == 0 { 0.1 } else { 1.0 }));
        assert!(!test(|i| if (100_000..130_000).contains(&i) { 1.0 } else { 0.05 }));
    }
}
