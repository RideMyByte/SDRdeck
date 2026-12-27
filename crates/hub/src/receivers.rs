//! Receivers besides the main one. Each stays on its frequency and only feeds decoders, so that a network can be
//! followed day and night while the main receiver goes elsewhere. One on this computer gets an edge of its own,
//! started from here; others are reached over the network.
use crate::{edge::EdgeLink, station::Settings};
use anyhow::{ensure, Context, Result};
use sdrdeck_proto::Tuning;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MOST: usize = 4;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Receiver {
    /// Never changes, so that the name may.
    pub id: String,
    pub name: String,
    pub on: bool,
    /// A device at this computer as SoapySDR names it, "soapy:driver=rtlsdr,serial=1"; empty for one in the network.
    pub source: String,
    /// "host:port" of an edge in the network.
    pub address: String,
    pub tuning: Tuning,
    /// Decoders that run here; empty for all that find their frequency.
    pub decoders: Vec<String>,
}
impl Default for Receiver {
    fn default() -> Self {
        Self { id: String::new(), name: String::new(), on: true, source: String::new(), address: String::new(), tuning: Tuning::default(), decoders: vec![] }
    }
}
/// Refuses what cannot work before it is stored.
pub fn check(v: &[Receiver]) -> Result<()> {
    ensure!(v.len() <= MOST, "more than {MOST} additional receivers");
    let mut ids = HashSet::new();
    let mut devices = HashSet::new();
    for r in v {
        let n = &r.name;
        ensure!(!r.id.is_empty() && r.id.len() <= 32 && r.id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'), "receiver '{n}': invalid id");
        ensure!(ids.insert(&r.id), "receiver '{n}': the id exists twice");
        ensure!(!n.trim().is_empty(), "a receiver needs a name");
        ensure!(r.source.is_empty() != r.address.is_empty(), "receiver '{n}': choose a device or an address");
        // Other sources could read any file.
        ensure!(r.source.is_empty() || r.source == "sim" || r.source.starts_with("soapy:driver="), "receiver '{n}': unknown device");
        ensure!(!r.source.chars().any(char::is_control) && !r.address.chars().any(|c| c.is_control() || c.is_whitespace()), "receiver '{n}': unexpected characters");
        ensure!(r.address.is_empty() || r.address.rsplit_once(':').is_some_and(|(h, p)| !h.is_empty() && p.parse::<u16>().is_ok()), "receiver '{n}': an address looks like 192.168.1.20:7373");
        ensure!(!r.on || devices.insert(if r.source.is_empty() { &r.address } else { &r.source }) || r.source == "sim", "receiver '{n}': the device is used twice");
        ensure!(r.tuning.center.is_some_and(|c| c.is_finite() && c > 0.0) && r.tuning.rate.is_some_and(|r| r >= 125_000), "receiver '{n}': frequency and width are missing");
    }
    Ok(())
}

/// One that is switched on.
pub struct Station {
    pub config: Receiver,
    pub link: EdgeLink,
    /// Why the program for it does not run.
    pub error: Arc<Mutex<Option<String>>>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}
impl Drop for Station {
    fn drop(&mut self) {
        // The edge started for it is killed with its task.
        self.tasks.iter().for_each(|t| t.abort());
    }
}
impl Station {
    /// Centre, usable width and sample rate, once samples arrive.
    pub fn span(&self) -> Option<(f64, f64, u32)> {
        let s = self.link.status();
        let s = s.borrow();
        let d = &s.device;
        (s.connected && d.running).then(|| (d.tuning.center.unwrap_or(0.0), d.usable_bandwidth, d.tuning.rate.unwrap_or(0)))
    }
}

struct Inner {
    secret: String,
    program: Option<PathBuf>,
    stations: Mutex<Vec<Arc<Station>>>,
    /// Told when one of them starts, stops or moves.
    changed: tokio::sync::Notify,
}
#[derive(Clone)]
pub struct Receivers(Arc<Inner>);

impl Receivers {
    /// `program` is the edge that is started for devices at this computer.
    pub fn new(secret: String, program: Option<PathBuf>) -> Self {
        Self(Arc::new(Inner { secret, program, stations: Default::default(), changed: Default::default() }))
    }
    /// Start and stop receivers so that they match the settings. What did not change goes on without a break.
    pub fn apply(&self, s: &Settings) {
        let mut v = self.0.stations.lock().unwrap();
        v.retain(|x| s.receivers.iter().any(|r| r.on && *r == x.config));
        for r in s.receivers.iter().filter(|r| r.on) {
            if !v.iter().any(|x| x.config == *r) {
                v.push(Arc::new(self.open(r.clone())));
            }
        }
        drop(v);
        self.0.changed.notify_one();
    }
    /// Can devices at this computer be used?
    pub fn has_program(&self) -> bool {
        self.0.program.is_some()
    }
    pub fn list(&self) -> Vec<Arc<Station>> {
        self.0.stations.lock().unwrap().clone()
    }
    pub async fn changed(&self) {
        self.0.changed.notified().await
    }
    fn open(&self, config: Receiver) -> Station {
        let error = Arc::new(Mutex::new(None));
        let mut tasks = vec![];
        let address = if config.source.is_empty() { config.address.clone() } else {
            match free_port() {
                Ok(p) => {
                    let a = format!("127.0.0.1:{p}");
                    tasks.push(tokio::spawn(keep_running(self.0.program.clone(), self.0.secret.clone(), a.clone(), config.clone(), error.clone())));
                    a
                }
                Err(e) => {
                    *error.lock().unwrap() = Some(format!("{e:#}"));
                    "127.0.0.1:9".into()
                }
            }
        };
        let (link, run) = EdgeLink::fixed(address, self.0.secret.clone(), config.tuning.clone());
        tasks.push(run);
        let (me, mut status) = (self.0.clone(), link.status());
        tasks.push(tokio::spawn(async move {
            let mut old = None;
            while status.changed().await.is_ok() {
                let s = status.borrow_and_update();
                let now = (s.connected && s.device.running, s.device.tuning.center, s.device.tuning.rate, s.device.usable_bandwidth.to_bits());
                drop(s);
                if old != Some(now) {
                    old = Some(now);
                    me.changed.notify_one();
                }
            }
        }));
        Station { config, link, error, tasks }
    }
}

fn free_port() -> Result<u16> {
    Ok(std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}
/// The edge next to this program, as they are installed.
pub fn program() -> Option<PathBuf> {
    let p = std::env::current_exe().ok()?.parent()?.join("sdrdeck-edge");
    p.is_file().then_some(p)
}
async fn keep_running(program: Option<PathBuf>, secret: String, address: String, r: Receiver, error: Arc<Mutex<Option<String>>>) {
    let set = |e: Option<String>| *error.lock().unwrap() = e;
    let Some(program) = program else {
        return set(Some("the program sdrdeck-edge is not on this computer".into()));
    };
    let mut delay = 2;
    loop {
        let begin = std::time::Instant::now();
        // No shell is involved. The secret goes through the environment, where other users cannot read it.
        let run = async {
            let mut c = tokio::process::Command::new(&program)
                // In one piece, because a name may begin with a hyphen.
                .args([format!("--listen={address}"), format!("--name={}", r.name), format!("--source={}", r.source)])
                .args([format!("--center={}", r.tuning.center.unwrap_or(0.0)), format!("--rate={}", r.tuning.rate.unwrap_or(0))])
                .env("SDRDECK_EDGE_SECRET", &secret)
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .with_context(|| format!("starting {}", program.display()))?;
            set(None);
            anyhow::Ok(c.wait().await?)
        };
        let e = match run.await {
            Ok(s) => format!("the program ended ({s})"),
            Err(e) => format!("{e:#}"),
        };
        tracing::warn!("receiver '{}': {e}", r.name);
        set(Some(e));
        if begin.elapsed() > Duration::from_secs(120) {
            delay = 2;
        }
        tokio::time::sleep(Duration::from_secs(delay)).await;
        delay = (delay * 2).min(120);
    }
}

/// A device at a USB port that can serve as an additional receiver.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Device {
    pub label: String,
    pub source: String,
    /// Another one has the same number, so they may be mixed up after a restart.
    pub same: bool,
}
/// Looks at what the system knows about its USB ports. Asking the drivers could disturb a device in use.
pub fn devices(usb: &Path) -> Vec<Device> {
    const KNOWN: [(&str, &str, &str, &str); 6] = [
        ("0bda", "2832", "rtlsdr", "RTL-SDR"), ("0bda", "2838", "rtlsdr", "RTL-SDR"), ("1d50", "60a1", "airspy", "Airspy"),
        ("03eb", "800c", "airspyhf", "Airspy HF+"), ("1d50", "6089", "hackrf", "HackRF"), ("1d50", "604b", "hackrf", "HackRF"),
    ];
    let mut v: Vec<(PathBuf, String, &str, String)> = vec![];
    for d in std::fs::read_dir(usb).into_iter().flatten().flatten().map(|e| e.path()) {
        let read = |f: &str| std::fs::read_to_string(d.join(f)).map(|s| s.trim().to_string()).unwrap_or_default();
        let (vendor, product) = (read("idVendor"), read("idProduct"));
        if let Some(k) = KNOWN.iter().find(|k| k.0 == vendor && k.1 == product) {
            let name = [read("manufacturer"), read("product")].join(" ");
            v.push((d.clone(), read("serial"), k.2, format!("{} ({})", k.3, name.trim())));
        }
    }
    v.sort();
    let mut n = 0;
    v.iter().map(|(_, serial, driver, label)| {
        let same = v.iter().filter(|x| x.2 == *driver && x.1 == *serial).count() > 1;
        // RTL-SDR sticks can also be told apart by their order.
        let index = n;
        n += (*driver == "rtlsdr") as usize;
        let plain = !serial.is_empty() && serial.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
        let which = if *driver == "rtlsdr" && (same || !plain) { format!(",rtl={index}") } else if plain { format!(",serial={serial}") } else { String::new() };
        Device { label: if plain { format!("{label}, {serial}") } else { label.clone() }, source: format!("soapy:driver={driver}{which}"), same }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn one() -> Receiver {
        Receiver { id: "a".into(), name: "LoRa".into(), source: "soapy:driver=rtlsdr,serial=1".into(), tuning: Tuning { center: Some(868.9e6), rate: Some(2_000_000), ..Default::default() }, ..Default::default() }
    }
    #[test]
    fn settings_are_checked() {
        assert!(check(&[one()]).is_ok());
        assert!(check(&[one(), Receiver { id: "b".into(), ..one() }]).is_err(), "the same device twice");
        assert!(check(&[one(), Receiver { id: "b".into(), on: false, ..one() }]).is_ok(), "one of them is off");
        for bad in [
            Receiver { source: "file:/etc/passwd".into(), ..one() },
            Receiver { address: "10.0.0.1:7373".into(), ..one() },
            Receiver { source: String::new(), ..one() },
            Receiver { source: String::new(), address: "10.0.0.1".into(), ..one() },
            Receiver { tuning: Tuning::default(), ..one() },
            Receiver { id: "../x".into(), ..one() },
            Receiver { name: " ".into(), ..one() },
        ] {
            assert!(check(std::slice::from_ref(&bad)).is_err(), "{bad:?}");
        }
        assert!(check(&[Receiver { source: String::new(), address: "[fd00::1]:7373".into(), ..one() }]).is_ok());
    }
    #[test]
    fn sticks_are_found_without_asking_the_driver() {
        let d = std::env::temp_dir().join(format!("sdrdeck-usb-{}", std::process::id()));
        for (port, vendor, product, serial) in [("1-1", "0bda", "2838", "00000001"), ("1-2", "0bda", "2838", "00000001"), ("1-3", "0bda", "2838", "LORA"), ("1-4", "1df7", "3060", "X"), ("1-5", "1d50", "60a1", "")] {
            std::fs::create_dir_all(d.join(port)).unwrap();
            for (f, v) in [("idVendor", vendor), ("idProduct", product), ("serial", serial), ("product", "Stick")] {
                std::fs::write(d.join(port).join(f), format!("{v}\n")).unwrap();
            }
        }
        let v = devices(&d);
        std::fs::remove_dir_all(&d).unwrap();
        assert_eq!(v.iter().map(|d| (d.source.as_str(), d.same)).collect::<Vec<_>>(), [
            ("soapy:driver=rtlsdr,rtl=0", true), ("soapy:driver=rtlsdr,rtl=1", true), ("soapy:driver=rtlsdr,serial=LORA", false), ("soapy:driver=airspy", false),
        ], "the main receiver is not offered");
    }
}
