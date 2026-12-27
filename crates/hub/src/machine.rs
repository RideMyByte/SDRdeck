//! What the computer of the hub is made of and how full its disks are; asked for only while somebody looks at it.
use crate::App;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Debug, Serialize)]
pub struct Disk {
    /// sd, usb or disk.
    pub kind: &'static str,
    pub device: String,
    pub path: String,
    pub size: u64,
    pub used: u64,
    pub free: u64,
    /// The data of the hub are on it.
    pub data: bool,
    /// Bytes since the start of the computer.
    pub read: u64,
    pub written: u64,
    /// Bytes per second since the last time somebody asked.
    pub reading: Option<f64>,
    pub writing: Option<f64>,
}
#[derive(Debug, Serialize)]
pub struct Machine {
    pub model: Option<String>,
    pub uptime: u64,
    pub mhz: Option<u32>,
    pub swap: (u64, u64),
    /// The supply voltage is too low right now; only the Raspberry Pi knows.
    pub low_voltage: Option<bool>,
    pub disks: Vec<Disk>,
    pub usb: Vec<String>,
    /// Largest parts of the data folder.
    pub parts: Vec<(String, u64)>,
}
type Counts = HashMap<String, (u64, u64)>;
static LAST: Mutex<Option<(Instant, Counts)>> = Mutex::new(None);

fn text(p: impl AsRef<Path>) -> Option<String> {
    std::fs::read_to_string(p).ok().map(|s| s.trim_matches(['\0', '\n', ' ']).to_string())
}
fn output(program: &str, args: &[&str]) -> String {
    std::process::Command::new(program).args(args).env("LC_ALL", "C").output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}
/// Bytes read and written of every device; a sector has 512 bytes here, whatever the disk says.
fn counts(diskstats: &str) -> Counts {
    diskstats.lines().filter_map(|l| {
        let f: Vec<&str> = l.split_whitespace().collect();
        Some((f.get(2)?.to_string(), (f.get(5)?.parse::<u64>().ok()? * 512, f.get(9)?.parse::<u64>().ok()? * 512)))
    }).collect()
}
/// Device, size, used, free, place. Containers show the same disk again and temporary ones are memory.
fn mounted(df: &str) -> Vec<(String, u64, u64, u64, String)> {
    let mut v: Vec<(String, u64, u64, u64, String)> = vec![];
    for l in df.lines().skip(1) {
        let f: Vec<&str> = l.split_whitespace().collect();
        let (Some(dev), Some(size), Some(used), Some(free)) = (f.first().and_then(|d| d.strip_prefix("/dev/")), f.get(1).and_then(|n| n.parse().ok()), f.get(2).and_then(|n| n.parse().ok()), f.get(3).and_then(|n| n.parse().ok())) else { continue };
        let path = f[4..].join(" ");
        if !path.starts_with("/boot") && !v.iter().any(|d| d.0 == dev) {
            v.push((dev.into(), size, used, free, path));
        }
    }
    v
}
fn size(p: &Path) -> u64 {
    let Ok(m) = std::fs::symlink_metadata(p) else { return 0 };
    if m.is_dir() {
        std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| size(&e.path())).sum()
    } else {
        m.len()
    }
}
fn swap(meminfo: &str) -> (u64, u64) {
    let get = |k: &str| meminfo.lines().find_map(|l| l.strip_prefix(k)?.split_whitespace().next()?.parse::<u64>().ok()).unwrap_or(0) * 1024;
    let total = get("SwapTotal:");
    (total - get("SwapFree:").min(total), total)
}

pub fn look(app: &App) -> Machine {
    let dir = &app.planner.dir;
    let now = counts(&text("/proc/diskstats").unwrap_or_default());
    // A very short time between two people asking says little about the rate.
    let before = {
        let mut l = LAST.lock().unwrap();
        let old = l.take();
        let keep = old.as_ref().is_some_and(|o| o.0.elapsed().as_secs_f64() < 1.0);
        let v = old.clone().map(|o| (o.0.elapsed().as_secs_f64(), o.1)).filter(|o| (1.0..120.0).contains(&o.0));
        *l = if keep { old } else { Some((Instant::now(), now.clone())) };
        v
    };
    let home = output("df", &["--output=source", &dir.to_string_lossy()]);
    let disks = mounted(&output("df", &["-B1", "--output=source,size,used,avail,target"])).into_iter().map(|(device, size, used, free, path)| {
        let real = std::fs::canonicalize(format!("/sys/class/block/{device}")).unwrap_or_default().to_string_lossy().into_owned();
        let (read, written) = now.get(&device).copied().unwrap_or_default();
        let rate = |new: u64, pick: fn(&(u64, u64)) -> u64| before.as_ref().and_then(|(s, c)| Some(new.saturating_sub(pick(c.get(&device)?)) as f64 / s));
        Disk {
            kind: if real.contains("/usb") { "usb" } else if device.starts_with("mmcblk") { "sd" } else { "disk" },
            data: home.lines().any(|l| l.trim() == format!("/dev/{device}")),
            reading: rate(read, |c| c.0), writing: rate(written, |c| c.1),
            device, path, size, used, free, read, written,
        }
    }).collect();
    let mut parts: Vec<(String, u64)> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        let part = match name.as_str() {
            n if e.path().is_dir() => n.to_string(),
            n if n.starts_with("sdrdeck.db") => "database".into(),
            _ => "other".into(),
        };
        (part, size(&e.path()))
    }).fold(HashMap::new(), |mut m: HashMap<String, u64>, (k, n)| { *m.entry(k).or_default() += n; m }).into_iter().filter(|p| p.1 >= 1 << 20).collect();
    parts.sort_by_key(|p| std::cmp::Reverse(p.1));
    parts.truncate(7);
    let volt = std::fs::read_dir("/sys/class/hwmon").into_iter().flatten().flatten().find(|e| text(e.path().join("name")).as_deref() == Some("rpi_volt"));
    Machine {
        model: text("/proc/device-tree/model").or_else(|| text("/sys/class/dmi/id/product_name")),
        uptime: text("/proc/uptime").and_then(|s| s.split('.').next()?.parse().ok()).unwrap_or(0),
        mhz: text("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq").and_then(|s| s.parse::<u32>().ok()).map(|k| k / 1000),
        swap: swap(&text("/proc/meminfo").unwrap_or_default()),
        low_voltage: volt.and_then(|e| text(e.path().join("in0_lcrit_alarm"))).map(|s| s == "1"),
        disks,
        // "Bus 001 Device 004: ID 1df7:3060 Name"; hubs are of no interest.
        usb: output("lsusb", &[]).lines().filter_map(|l| l.split_once(" ID ").map(|x| x.1)).map(|l| l.split_once(' ').filter(|n| !n.1.trim().is_empty()).map_or(l, |n| n.1).trim().to_string()).filter(|n| !n.to_lowercase().contains("hub")).collect(),
        parts,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disks_are_counted_once() {
        let df = "Filesystem 1B-blocks Used Avail Mounted on\n/dev/mmcblk0p2 100 60 40 /\nudev 5 0 5 /dev\noverlay 100 60 40 /var/lib/docker/x\n/dev/mmcblk0p1 10 1 9 /boot/firmware\n/dev/sda1 200 50 150 /media/my stick\n/dev/sda1 200 50 150 /again\n";
        let v = mounted(df);
        assert_eq!(v.iter().map(|d| (d.0.as_str(), d.4.as_str())).collect::<Vec<_>>(), [("mmcblk0p2", "/"), ("sda1", "/media/my stick")]);
        assert_eq!(counts(" 179 2 mmcblk0p2 1 2 10 4 5 6 20 8 0")["mmcblk0p2"], (5120, 10240));
        assert_eq!(swap("SwapTotal: 100 kB\nSwapFree: 40 kB\n"), (61440, 102400));
    }
}
