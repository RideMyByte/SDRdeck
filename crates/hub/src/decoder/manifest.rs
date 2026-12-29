//! Plugin manifests (TOML).
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Class {
    /// Meant for the general public.
    Public,
    Amateur,
    /// Anything else. Disabled until the administrator enables it.
    Other,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Iq,
    /// FM discriminator output.
    Fm,
    /// Upper sideband audio.
    Usb,
    /// Magnitude, for AM data.
    Am,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    F32,
    S16,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub kind: Kind,
    pub rate: u32,
    pub format: Format,
    pub low: f64,
    pub high: f64,
    /// FM only: the deviation in Hz that gives full scale.
    #[serde(default = "narrow")]
    pub deviation: f64,
}
fn narrow() -> f64 {
    5000.0
}
/// How to tell whether a recorded signal was any good.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signal {
    /// The signal certainly fills the channel up to this distance from its centre in Hz.
    pub inside: f64,
    /// Distance at which there is only noise.
    pub outside: (f64, f64),
    /// The modulation leaves no carrier, so a strong line in its place means that no data is sent.
    #[serde(default)]
    pub suppressed: bool,
    /// The signal comes in short packets with pauses; an average over seconds would hide them.
    #[serde(default)]
    pub packets: bool,
    /// A file that only grows while the decoder is locked, and by how many bytes per second.
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub file_rate: f64,
}
/// Where a decoder without a fixed frequency looks for signals by itself.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Hunt {
    pub ranges: Vec<(f64, f64)>,
    /// Smallest and largest width of a signal in Hz.
    pub width: (f64, f64),
    /// So many signals at the same time.
    pub most: usize,
    /// Closer than this in Hz it is the same sender.
    #[serde(default = "apart")]
    pub apart: f64,
    /// Seconds that a signal gets before its first message.
    #[serde(default = "patience")]
    pub patience: u32,
}
fn apart() -> f64 {
    8000.0
}
fn patience() -> u32 {
    180
}
impl Hunt {
    pub fn fits(&self, f: f64, width: f64) -> bool {
        self.ranges.iter().any(|r| (r.0..=r.1).contains(&f)) && (self.width.0..=self.width.1).contains(&width)
    }
    /// Is a part of it received?
    pub fn within(&self, low: f64, high: f64) -> bool {
        self.ranges.iter().any(|r| r.0 < high && r.1 > low)
    }
}
/// Minute of the day.
pub fn minute(s: &str) -> Option<u32> {
    let (h, m) = s.split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}
/// Another way to decode the stored signal.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Again {
    pub name: String,
    /// Placeholders: {raw}, the signal as 16 bit IQ data, and {out}.
    pub command: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub category: String,
    pub class: Class,
    pub input: Input,
    /// Placeholders: {freq} in Hz, {khz}, {mhz}, {lat}, {lon}; with `slot` also {file} and {dir},
    /// for planned recordings {out}, the folder for results, and {satellite}, the catalogue number.
    pub command: Vec<String>,
    pub parser: String,
    /// Run the command on a WAV file for every time slot of this many seconds instead of streaming.
    #[serde(default)]
    pub slot: Option<f64>,
    #[serde(default)]
    pub frequencies: Vec<f64>,
    /// When something is sent, as pairs of "HH:MM" in UTC; empty for services without fixed times.
    #[serde(default)]
    pub hours: Vec<(String, String)>,
    /// Searches its whole passband for signals. Started by hand, the passband is centred on the
    /// chosen frequency instead of treating that as the dial.
    #[serde(default)]
    pub wide: bool,
    /// Runs wherever somebody listens in this mode.
    #[serde(default)]
    pub follow: Option<String>,
    /// Limits for `follow` in Hz.
    #[serde(default)]
    pub within: Option<(f64, f64)>,
    #[serde(default)]
    pub hunt: Option<Hunt>,
    /// Files or folders that must exist besides the program.
    #[serde(default)]
    pub needs: Vec<String>,
    /// Planned recordings only: follow the frequency of a moving satellite.
    #[serde(default)]
    pub doppler: bool,
    /// Planned recordings only.
    #[serde(default)]
    pub signal: Option<Signal>,
    /// The signal is stored for some days when there is something in this list.
    #[serde(default)]
    pub again: Vec<Again>,
}

pub fn parse(s: &str) -> Result<Manifest> {
    let m: Manifest = toml::from_str(s)?;
    ensure!(!m.command.is_empty(), "no command");
    ensure!(m.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && !m.id.is_empty(), "invalid id");
    ensure!(sdrdeck_dsp::channelizer::rate_supported(m.input.rate), "the rate must be a multiple of 200 Hz");
    ensure!(m.input.low < m.input.high, "empty passband");
    ensure!(m.input.deviation > 0.0, "no deviation");
    ensure!(m.signal.as_ref().is_none_or(|s| 0.0 < s.inside && s.inside < s.outside.0 && s.outside.0 < s.outside.1 && s.outside.1 <= m.input.rate as f64 / 2.0), "signal: the ranges do not fit");
    ensure!(m.again.iter().all(|a| !a.command.is_empty()), "again: no command");
    ensure!(m.hours.iter().all(|(a, b)| minute(a).is_some() && minute(b).is_some()), "hours: times look like \"22:45\"");
    ensure!(m.hunt.as_ref().is_none_or(|h| !h.ranges.is_empty() && h.ranges.iter().all(|r| r.0 < r.1) && h.width.0 < h.width.1 && h.most > 0 && h.apart > 0.0 && h.patience > 0), "hunt: nothing to find");
    ensure!(m.slot.is_none_or(|s| s >= 1.0), "slot too short");
    ensure!(super::parse::PARSERS.contains(&m.parser.as_str()), "unknown parser '{}'", m.parser);
    Ok(m)
}

/// Broken manifests are reported and skipped, they must not stop the receiver.
pub fn load_dir(dir: &Path) -> Result<Vec<Manifest>> {
    load_from(dir, dir, vec![])
}
/// Adds the decoders of the station itself, which are not shipped: `{plugins}` still means the shipped helpers.
pub fn load_own(own: &Path, shipped: &Path, v: Vec<Manifest>) -> Result<Vec<Manifest>> {
    if !own.is_dir() {
        return Ok(v);
    }
    load_from(own, shipped, v)
}
fn load_from(dir: &Path, helpers: &Path, mut v: Vec<Manifest>) -> Result<Vec<Manifest>> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        tracing::warn!("no plugin directory at {}", dir.display());
        return Ok(v);
    };
    let mut files: Vec<_> = entries.filter_map(|e| Some(e.ok()?.path())).filter(|p| p.extension().is_some_and(|e| e == "toml")).collect();
    files.sort();
    for f in files {
        match std::fs::read_to_string(&f).context("reading").and_then(|s| parse(&s)) {
            Ok(m) if v.iter().any(|o| o.id == m.id) => tracing::warn!("{}: duplicate id '{}'", f.display(), m.id),
            Ok(mut m) => {
                // {plugins} points to helper files next to the manifest.
                let here = std::path::absolute(helpers)?.to_string_lossy().into_owned();
                m.command.iter_mut().chain(m.again.iter_mut().flat_map(|a| a.command.iter_mut())).for_each(|a| *a = a.replace("{plugins}", &here));
                v.push(m)
            }
            Err(e) => tracing::warn!("{}: {e:#}", f.display()),
        }
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    #[test]
    fn bundled_manifests_are_valid() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let mut n = 0;
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.extension().is_some_and(|e| e == "toml") {
                super::parse(&std::fs::read_to_string(&p).unwrap()).unwrap_or_else(|e| panic!("{}: {e:#}", p.display()));
                n += 1;
            }
        }
        assert!(n > 5);
    }
    #[test]
    fn own_decoders_use_the_shipped_helpers() {
        let shipped = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let own = std::env::temp_dir().join(format!("sdrdeck-own-{}", std::process::id()));
        std::fs::create_dir_all(&own).unwrap();
        let pager = std::fs::read_to_string(shipped.join("pager.toml")).unwrap();
        std::fs::write(own.join("mine.toml"), pager.replace("id = \"pager\"", "id = \"mine\"").replace("\"multimon-ng\"", "\"{plugins}/x\"")).unwrap();
        // The same id as a shipped decoder is refused.
        std::fs::write(own.join("again.toml"), &pager).unwrap();
        let v = super::load_own(&own, &shipped, super::load_dir(&shipped).unwrap()).unwrap();
        std::fs::remove_dir_all(&own).unwrap();
        let mine = v.iter().find(|m| m.id == "mine").unwrap();
        assert!(mine.command[0].ends_with("plugins/x") && !mine.command[0].contains("sdrdeck-own"), "{}", mine.command[0]);
        assert_eq!(v.iter().filter(|m| m.id == "pager").count(), 1);
        assert!(super::load_own("/nonexistent".as_ref(), &shipped, vec![]).unwrap().is_empty());
    }
}
