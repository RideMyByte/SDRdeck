//! Feeds one decoder process and turns its output into events.
use super::{manifest::*, parse, Health};
use crate::{edge::{ChannelMsg, EdgeLink}, events::Events, now_ms};
use anyhow::{bail, Context, Result};
use sdrdeck_dsp::{demod::Discriminator, filter, C32};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};

/// Folder for received pictures.
pub static PICTURES: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

type SharedHealth = Arc<Mutex<Health>>;

/// Converts channel IQ to the sample format the program expects.
struct Converter {
    kind: Kind,
    format: Format,
    fm: Discriminator,
    ssb: filter::ComplexFir,
    audio: Vec<f32>,
    /// Recent peak, to use the full range of 16 bits for IQ data.
    peak: f32,
}
impl Converter {
    fn new(i: &Input) -> Self {
        let taps = filter::bandpass(i.rate as f64, i.low, i.high, 401, 6.0);
        Self { kind: i.kind, format: i.format, fm: Discriminator::new(i.rate as f32, i.deviation as f32), ssb: filter::ComplexFir::new(taps), audio: vec![], peak: 0.0 }
    }
    fn samples(&mut self, mut x: Vec<C32>) -> &[f32] {
        self.audio.clear();
        match self.kind {
            Kind::Iq => self.audio.extend(x.iter().flat_map(|v| [v.re, v.im])),
            Kind::Fm => self.fm.process(&x, &mut self.audio),
            Kind::Usb => {
                self.ssb.process(&mut x);
                self.audio.extend(x.iter().map(|v| v.re));
            }
            Kind::Am => self.audio.extend(x.iter().map(|v| v.norm())),
        }
        &self.audio
    }
    fn bytes(&mut self, x: Vec<C32>) -> Vec<u8> {
        let (format, fm) = (self.format, self.kind == Kind::Fm);
        let gain = if self.kind == Kind::Iq && format == Format::S16 {
            let now = x.iter().fold(0f32, |p, v| p.max(v.re.abs()).max(v.im.abs()));
            self.peak = now.max(self.peak * 0.998).max(1e-7);
            0.7 / self.peak
        } else {
            1.0
        };
        let s = self.samples(x);
        match format {
            Format::F32 => s.iter().flat_map(|v| v.to_le_bytes()).collect(),
            Format::S16 => {
                let k = if fm { 16_000.0 } else { 32_767.0 * gain };
                s.iter().flat_map(|v| ((v * k).clamp(-32_768.0, 32_767.0) as i16).to_le_bytes()).collect()
            }
        }
    }
}

pub async fn run(m: Arc<Manifest>, freq: f64, station: Option<(f64, f64)>, edge: EdgeLink, events: Events, health: SharedHealth) {
    let mut delay = 2;
    loop {
        let started = Instant::now();
        let r = match m.slot {
            Some(s) => slots(&m, s, freq, station, &edge, &events, &health).await,
            None => stream(&m, freq, station, &edge, &events, &health).await,
        };
        {
            let mut h = health.lock().unwrap();
            h.running = false;
            h.restarts += 1;
            h.error = Some(r.err().map_or("the program ended".into(), |e| format!("{e:#}")));
            tracing::warn!("decoder {} on {freq} Hz: {}", m.id, h.error.as_deref().unwrap_or_default());
        }
        if started.elapsed() > Duration::from_secs(120) {
            delay = 2;
        }
        tokio::time::sleep(Duration::from_secs(delay)).await;
        delay = (delay * 2).min(300);
    }
}

fn fill(a: &str, freq: f64, station: Option<(f64, f64)>) -> String {
    let (lat, lon) = station.unwrap_or_default();
    a.replace("{freq}", &format!("{freq:.0}"))
        .replace("{khz}", &format!("{:.3}", freq / 1e3))
        .replace("{mhz}", &format!("{:.6}", freq / 1e6))
        .replace("{lat}", &lat.to_string())
        .replace("{lon}", &lon.to_string())
        .replace("{pictures}", &PICTURES.get().map_or("/tmp".into(), |p| p.to_string_lossy()))
}
fn spawn(args: &[String], input: bool) -> Result<Child> {
    // No shell is involved, so nothing in a manifest or frequency can inject commands.
    Command::new(&args[0])
        .args(&args[1..])
        .envs(crate::mesh::KEYS.get().map(|p| ("SDRDECK_MESH_KEYS", p)))
        .stdin(if input { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("starting {}", args[0]))
}

fn publish(m: &Manifest, freq: f64, p: &mut parse::Parser, line: &str, events: &Events, health: &SharedHealth) {
    tracing::debug!(decoder = m.id, freq, line, "output");
    if m.parser == "adsb" {
        crate::feed::line(line);
    }
    let found = p.line(line);
    let mut h = health.lock().unwrap();
    h.lines += 1;
    for mut e in found {
        if e.category != crate::meshlog::CATEGORY {
            h.last_text = Some(e.text.clone());
        }
        // Channels with a key of the administrator are nothing for guests.
        e.decoder = if e.data["own"] == true { crate::mesh::PRIVATE.into() } else { m.id.clone() };
        if e.category.is_empty() {
            e.category = m.category.clone();
        }
        e.freq = e.freq.or(Some(freq));
        // Every single transmission of the LoRa networks, for their statistics.
        if crate::meshlog::take(&e, &events.db) {
            continue;
        }
        match events.add(e) {
            Ok(true) => {
                h.events += 1;
                h.last_event = Some(now_ms());
            }
            Ok(false) => {}
            Err(e) => tracing::warn!("storing an event: {e:#}"),
        }
    }
}

pub fn to_complex(q: &sdrdeck_proto::IqFrame) -> Vec<C32> {
    q.data.chunks_exact(2).map(|c| C32::new(c[0] as f32, c[1] as f32) * q.scale).collect()
}
fn note_level(x: &[C32], h: &SharedHealth) {
    let p = sdrdeck_dsp::db(x.iter().map(|v| v.norm_sqr()).sum::<f32>() / x.len().max(1) as f32);
    let mut h = h.lock().unwrap();
    h.level = Some(h.level.map_or(p, |l| l + (p - l) * 0.05));
}

async fn stream(m: &Manifest, freq: f64, station: Option<(f64, f64)>, edge: &EdgeLink, events: &Events, health: &SharedHealth) -> Result<()> {
    let args: Vec<String> = m.command.iter().map(|a| fill(a, freq, station)).collect();
    let mut child = spawn(&args, true)?;
    let mut stdin = child.stdin.take().context("no stdin")?;
    let mut lines = BufReader::new(child.stdout.take().context("no stdout")?).split(b'\n');
    let mut ch = edge.channel(freq, m.input.rate, m.input.low, m.input.high);
    let mut conv = Converter::new(&m.input);
    let mut parser = parse::Parser::new(&m.parser, station);
    parser.dial = freq;
    health.lock().unwrap().running = true;
    health.lock().unwrap().error = None;
    // The program may block on output while we block on its input, so both run independently.
    let h = health.clone();
    let network = crate::meshlog::is_network(&m.id);
    let feed = async move {
        while let Some(msg) = ch.rx.recv().await {
            if let ChannelMsg::Iq(q) = msg {
                let x = to_complex(&q);
                note_level(&x, &h);
                if network {
                    crate::meshlog::listened(&m.id, freq, x.len() as f64 * 1000.0 / m.input.rate as f64);
                }
                stdin.write_all(&conv.bytes(x)).await?;
            }
        }
        bail!("the channel was closed")
    };
    let read = async {
        while let Some(l) = lines.next_segment().await? {
            publish(m, freq, &mut parser, &String::from_utf8_lossy(&l), events, health);
        }
        Ok(())
    };
    tokio::select! { r = feed => r, r = read => r }
}

/// Feed a decoder until `end`, then let it finish its work. It writes its results to `dir`.
pub struct Target<'a> {
    pub freq: f64,
    pub satellite: Option<u32>,
    /// Frequency at a point in time, if it moves.
    pub moving: Option<&'a (dyn Fn(i64) -> f64 + Send + Sync)>,
}
/// Returns the number of messages, if the decoder writes any.
pub async fn record(m: &Manifest, to: Target<'_>, dir: &std::path::Path, edge: &EdgeLink, events: &Events, tap: &mut crate::reception::Tap, end: impl std::future::Future<Output = ()>) -> Result<u64> {
    let freq = to.freq;
    let out = dir.to_string_lossy();
    let args: Vec<String> = m.command.iter().map(|a| fill(a, freq, None).replace("{out}", &out).replace("{satellite}", &to.satellite.unwrap_or(0).to_string())).collect();
    let live = m.parser != "none";
    let log = std::fs::File::create(dir.join("log.txt"))?;
    let mut child = Command::new(&args[0])
        .args(&args[1..])
        // Some programs need a writable home directory and end without a word if there is none.
        .env("HOME", std::env::var_os("HOME").filter(|h| std::path::Path::new(h).is_dir()).unwrap_or_else(|| dir.into()))
        .stdin(Stdio::piped())
        .stdout(if live { Stdio::piped() } else { log.try_clone()?.into() })
        .stderr(log)
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("starting {}", args[0]))?;
    let mut stdin = child.stdin.take().context("no stdin")?;
    let mut ch = edge.channel(freq, m.input.rate, m.input.low, m.input.high);
    let mut conv = Converter::new(&m.input);
    let health = SharedHealth::default();
    let reader = child.stdout.take().map(|o| {
        let (m, events, health) = (m.clone(), events.clone(), health.clone());
        tokio::spawn(async move {
            let (mut lines, mut parser) = (BufReader::new(o).split(b'\n'), parse::Parser::new(&m.parser, None));
            parser.dial = freq;
            while let Ok(Some(l)) = lines.next_segment().await {
                publish(&m, freq, &mut parser, &String::from_utf8_lossy(&l), &events, &health);
            }
        })
    });
    let mut step = tokio::time::interval(Duration::from_secs(1));
    tokio::pin!(end);
    loop {
        tokio::select! {
            _ = &mut end => break,
            _ = step.tick(), if to.moving.is_some() => if let Some(f) = to.moving {
                ch.set(f(now_ms()), m.input.low, m.input.high);
            },
            s = child.wait() => bail!("the program ended early ({})", s?),
            q = ch.rx.recv() => match q {
                Some(ChannelMsg::Iq(q)) => {
                    let iq = to_complex(&q);
                    tap.feed(&iq);
                    stdin.write_all(&conv.bytes(iq)).await?
                }
                Some(_) => {}
                None => bail!("the channel was closed"),
            }
        }
    }
    drop((stdin, ch));
    // Closes the file with the raw data.
    tap.raw = None;
    // Some programs, SatDump among them, do not notice the end of their input. Asked to stop, they
    // still finish their work properly.
    let s = match tokio::time::timeout(Duration::from_secs(10), child.wait()).await {
        Ok(s) => s?,
        Err(_) => {
            if let Some(pid) = child.id() {
                // SAFETY: plain system call; the child has not been waited for, so its id is still valid.
                unsafe { libc::kill(pid as i32, libc::SIGTERM) };
            }
            child.wait().await?
        }
    };
    if let Some(r) = reader {
        let _ = tokio::time::timeout(Duration::from_secs(5), r).await;
    }
    anyhow::ensure!(s.success(), "the program ended with {s}");
    let n = health.lock().unwrap().events;
    Ok(n)
}

/// Try again with the stored signal. Every attempt gets a folder of its own.
pub async fn decode_again(m: &Manifest, dir: &std::path::Path) -> Result<()> {
    for (i, a) in m.again.iter().enumerate() {
        let out = dir.join(format!("again-{}", i + 1));
        let _ = std::fs::remove_dir_all(&out);
        std::fs::create_dir_all(&out)?;
        let raw = dir.join(crate::reception::RAW);
        let args: Vec<String> = a.command.iter().map(|s| s.replace("{raw}", &raw.to_string_lossy()).replace("{out}", &out.to_string_lossy())).collect();
        let log = std::fs::File::create(out.join("log.txt"))?;
        let mut child = Command::new("nice")
            .args(["-n", "10"])
            .args(&args)
            .env("HOME", std::env::var_os("HOME").filter(|h| std::path::Path::new(h).is_dir()).unwrap_or_else(|| dir.into()))
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            .kill_on_drop(true)
            .spawn()?;
        let s = tokio::time::timeout(Duration::from_secs(1800), child.wait()).await.context("decoding again took too long")??;
        tracing::info!("decoded again as {}: {s}", a.name);
    }
    Ok(())
}

/// Scratch directory, removed when the decoder stops.
struct Scratch(std::path::PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn slots(m: &Manifest, slot: f64, freq: f64, station: Option<(f64, f64)>, edge: &EdgeLink, events: &Events, health: &SharedHealth) -> Result<()> {
    let dir = std::env::temp_dir().join(format!("sdrdeck-{}-{}-{freq:.0}", std::process::id(), m.id));
    std::fs::create_dir_all(&dir)?;
    let _scratch = Scratch(dir.clone());
    let mut ch = edge.channel(freq, m.input.rate, m.input.low, m.input.high);
    let mut conv = Converter::new(&m.input);
    let mut buf: Vec<f32> = vec![];
    let slot_of = || ((now_ms() as f64 / 1000.0 - 0.15) / slot).floor();
    let mut current = slot_of();
    health.lock().unwrap().running = true;
    health.lock().unwrap().error = None;
    let mut job: Option<tokio::task::JoinHandle<Result<()>>> = None;
    while let Some(msg) = ch.rx.recv().await {
        let ChannelMsg::Iq(q) = msg else { continue };
        if slot_of() != current {
            let complete = buf.len() as f64 > slot * m.input.rate as f64 * 0.8;
            // Skip a slot rather than piling up work when the computer is too slow.
            if complete && job.as_ref().is_none_or(|j| j.is_finished()) {
                if let Some(j) = job.take() {
                    j.await??;
                }
                // Programs of the WSJT-X family read the time from the file name.
                let minute = (current * slot / 60.0) as i64 % 1440;
                let file = dir.join(format!("000101_{:02}{:02}.wav", minute / 60, minute % 60));
                for old in std::fs::read_dir(&dir)?.flatten().filter(|f| f.path().extension().is_some_and(|e| e == "wav")) {
                    let _ = std::fs::remove_file(old.path());
                }
                std::fs::write(&file, wav(&buf, m.input.rate))?;
                let args: Vec<String> = m
                    .command
                    .iter()
                    .map(|a| fill(a, freq, station).replace("{file}", &file.to_string_lossy()).replace("{dir}", &dir.to_string_lossy()))
                    .collect();
                let (m, events, health, time) = (m.clone(), events.clone(), health.clone(), (current * slot * 1000.0) as i64);
                job = Some(tokio::spawn(async move {
                    let out = tokio::time::timeout(Duration::from_secs_f64(slot.max(15.0) * 2.0), spawn(&args, false)?.wait_with_output()).await??;
                    let mut p = parse::Parser::new(&m.parser, station);
                    p.time = time;
                    for l in String::from_utf8_lossy(&out.stdout).lines() {
                        publish(&m, freq, &mut p, l, &events, &health);
                    }
                    Ok(())
                }));
            }
            buf.clear();
            current = slot_of();
        }
        let x = to_complex(&q);
        note_level(&x, health);
        buf.extend_from_slice(conv.samples(x));
    }
    bail!("the channel was closed")
}

/// 16 bit mono WAV, normalised.
pub fn wav(x: &[f32], rate: u32) -> Vec<u8> {
    let peak = x.iter().fold(1e-9f32, |p, v| p.max(v.abs()));
    let n = (x.len() * 2) as u32;
    let mut b = Vec::with_capacity(44 + n as usize);
    b.extend(b"RIFF");
    b.extend((36 + n).to_le_bytes());
    b.extend(b"WAVEfmt ");
    b.extend(16u32.to_le_bytes());
    for v in [1u16, 1] {
        b.extend(v.to_le_bytes());
    }
    b.extend(rate.to_le_bytes());
    b.extend((rate * 2).to_le_bytes());
    for v in [2u16, 16] {
        b.extend(v.to_le_bytes());
    }
    b.extend(b"data");
    b.extend(n.to_le_bytes());
    b.extend(x.iter().flat_map(|v| ((v / peak * 24_000.0) as i16).to_le_bytes()));
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn program_that_ignores_the_end_of_input_is_asked_to_stop() {
        let script = "trap 'echo image > \"$0/a.txt\"; exit 0' TERM; cat > /dev/null; while :; do sleep 0.1; done";
        let m = Manifest {
            id: "x".into(), name: "x".into(), category: "satellite".into(), class: Class::Public,
            input: Input { kind: Kind::Iq, rate: 12_000, format: Format::F32, low: -100.0, high: 100.0, deviation: 5000.0 },
            command: ["sh", "-c", script, "{out}"].map(String::from).to_vec(),
            parser: "none".into(), slot: None, frequencies: vec![], hours: vec![], wide: false, follow: None, within: None, needs: vec![], signal: None, again: vec![], doppler: false, hunt: None,
        };
        let dir = std::env::temp_dir().join(format!("sdrdeck-record-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // No edge is needed: the channel simply stays silent.
        let edge = EdgeLink::start("127.0.0.1:1".into(), "unused".into(), crate::db::Db::memory().unwrap());
        let events = Events::new(crate::db::Db::memory().unwrap());
        record(&m, Target { freq: 1e6, satellite: None, moving: None }, &dir, &edge, &events, &mut Default::default(), tokio::time::sleep(Duration::from_millis(300))).await.unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "image\n");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
