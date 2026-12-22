//! How busy a machine is, read from Linux. In a container the figures of the machine come from
//! /proc, and the share of the container itself from its control group.
use serde::{Deserialize, Serialize};
use std::fs::read_to_string;
use std::time::Instant;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Host {
    /// The same for all containers of one machine, new after every start.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub boot: String,
    pub cores: u32,
    /// Percent of all cores together.
    pub cpu: f32,
    /// Waiting and running programs, averaged over one minute.
    pub load: f32,
    /// MiB
    pub memory: u32,
    pub memory_total: u32,
    /// °C
    pub temperature: Option<f32>,
    /// Share of this service or container in percent of all cores, and its memory in MiB.
    pub own_cpu: Option<f32>,
    pub own_memory: Option<u32>,
}

/// Keeps the last counters, because processor load is a difference.
#[derive(Default)]
pub struct Meter {
    last: Option<(u64, u64)>,
    own: Option<(u64, Instant)>,
}
/// Busy and total time of all processors from /proc/stat.
fn times(stat: &str) -> Option<(u64, u64)> {
    let v: Vec<u64> = stat.lines().next()?.split_whitespace().skip(1).take(8).filter_map(|x| x.parse().ok()).collect();
    let total: u64 = v.iter().sum();
    // Idle and waiting for disks.
    (v.len() == 8).then(|| (total - v[3] - v[4], total))
}
/// Used and total memory in MiB from /proc/meminfo; caches count as free.
fn memory(info: &str) -> Option<(u32, u32)> {
    let get = |k: &str| info.lines().find_map(|l| l.strip_prefix(k)?.split_whitespace().next()?.parse::<u64>().ok());
    let (total, free) = (get("MemTotal:")?, get("MemAvailable:")?);
    Some(((total.saturating_sub(free) / 1024) as u32, (total / 1024) as u32))
}
fn group() -> Option<String> {
    let s = read_to_string("/proc/self/cgroup").ok()?;
    let p = s.lines().find_map(|l| l.strip_prefix("0::"))?;
    Some(format!("/sys/fs/cgroup{}", p.trim_end_matches('/')))
}
fn own_memory(group: &str) -> Option<u32> {
    if let Some(v) = read_to_string(format!("{group}/memory.current")).ok().and_then(|s| s.trim().parse::<u64>().ok()) {
        // File caches of the group are given back when needed.
        let cache = read_to_string(format!("{group}/memory.stat")).ok().and_then(|s| s.lines().find_map(|l| l.strip_prefix("inactive_file ")?.parse::<u64>().ok())).unwrap_or(0);
        return Some((v.saturating_sub(cache) >> 20) as u32);
    }
    // Raspberry Pi OS does not count memory per group, so the processes are added up.
    let rss = |p: &str| read_to_string(format!("/proc/{p}/status")).ok()?.lines().find_map(|l| l.strip_prefix("VmRSS:")?.split_whitespace().next()?.parse::<u64>().ok());
    let sum: u64 = read_to_string(format!("{group}/cgroup.procs")).ok()?.lines().filter_map(rss).sum();
    (sum > 0).then_some((sum / 1024) as u32)
}
/// The processor's sensor; names differ between machines.
fn temperature() -> Option<f32> {
    let value = |p: &std::path::Path| read_to_string(p).ok()?.trim().parse::<f32>().ok().map(|v| v / 1000.0).filter(|v| (1.0..150.0).contains(v));
    let mut best: Option<(u8, f32)> = None;
    let mut offer = |rank: u8, v: Option<f32>| if let Some(v) = v { if best.is_none_or(|b| rank < b.0) { best = Some((rank, v)) } };
    for e in std::fs::read_dir("/sys/class/hwmon").into_iter().flatten().flatten() {
        let name = read_to_string(e.path().join("name")).unwrap_or_default();
        if matches!(name.trim(), "coretemp" | "k10temp" | "zenpower" | "cpu_thermal") {
            offer(0, value(&e.path().join("temp1_input")));
        }
    }
    for e in std::fs::read_dir("/sys/class/thermal").into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("thermal_zone")) {
        let kind = read_to_string(e.path().join("type")).unwrap_or_default().to_lowercase();
        offer(if kind.contains("cpu") || kind.contains("x86_pkg") { 1 } else { 2 }, value(&e.path().join("temp")));
    }
    best.map(|b| b.1)
}
impl Meter {
    pub fn read(&mut self) -> Host {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as u32;
        let now = read_to_string("/proc/stat").ok().and_then(|s| times(&s));
        let cpu = match (self.last, now) {
            (Some(a), Some(b)) if b.1 > a.1 => 100.0 * b.0.saturating_sub(a.0) as f32 / (b.1 - a.1) as f32,
            _ => 0.0,
        };
        self.last = now.or(self.last);
        let g = group();
        let used = g.as_ref().and_then(|g| read_to_string(format!("{g}/cpu.stat")).ok()?.lines().find_map(|l| l.strip_prefix("usage_usec ")?.parse::<u64>().ok())).map(|v| (v, Instant::now()));
        let own_cpu = self.own.zip(used).map(|(a, b)| b.0.saturating_sub(a.0) as f32 / (b.1 - a.1).as_micros().max(1) as f32 * 100.0 / cores as f32);
        self.own = used;
        let (memory, memory_total) = read_to_string("/proc/meminfo").ok().and_then(|s| memory(&s)).unwrap_or_default();
        Host {
            boot: read_to_string("/proc/sys/kernel/random/boot_id").unwrap_or_default().trim().into(),
            cores, cpu, memory, memory_total, own_cpu,
            load: read_to_string("/proc/loadavg").ok().and_then(|s| s.split(' ').next()?.parse().ok()).unwrap_or(0.0),
            temperature: temperature(),
            own_memory: g.and_then(|g| own_memory(&g)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_linux_files() {
        assert_eq!(times("cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1"), Some((150, 1000)));
        assert_eq!(memory("MemTotal:        4096000 kB\nMemFree: 1 kB\nMemAvailable:    1024000 kB\n"), Some((3000, 4000)));
        assert_eq!(times(""), None);
    }
}
