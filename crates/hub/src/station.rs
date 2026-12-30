//! Station-wide settings.
use crate::db::Db;
use sdrdeck_proto::Tuning;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Receiver settings used automatically for a frequency range.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct BandRule {
    /// What the range is for, for example a satellite or a weak service.
    pub name: String,
    pub from: f64,
    pub to: f64,
    /// Antenna, gain, options and sample rate; the centre is chosen by the hub.
    pub tuning: Tuning,
}

/// What is connected to one input of the receiver, and where it is the first choice.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Antenna {
    /// The input as the driver names it, for example "Antenna A".
    pub port: String,
    pub name: String,
    /// How it is built and mounted.
    pub setup: String,
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub name: String,
    /// Name shown at the public entrance; empty means the name of the station.
    pub public_name: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// Allow listening without an account.
    pub guests: bool,
    /// Run decoders for known frequencies inside the received span.
    pub auto_decode: bool,
    /// Days to keep events per category; 0 disables storage. Missing categories use `keep_default`.
    pub keep: BTreeMap<String, u32>,
    pub keep_default: u32,
    pub rules: Vec<BandRule>,
    /// Chooses the antenna by coarse ranges; rules set gain and the rest, and may choose another antenna.
    pub antennas: Vec<Antenna>,
    /// Decoders the administrator has switched off.
    pub disabled: Vec<String>,
    /// Decoders outside the public and amateur classes that were explicitly enabled.
    pub enabled_other: Vec<String>,
    /// Offer aircraft messages to feeder programs on this computer.
    pub share_aircraft: bool,
    /// Days to keep one position a minute of aircraft and ships that are not stored otherwise; 0 keeps none.
    pub trail_days: u32,
    pub fr24: crate::feed::Fr24,
    /// Fetch orbital data from CelesTrak to predict satellite passes.
    pub satellites: bool,
    /// Fetch the public directory of radio numbers (RadioID.net) to name stations and their towns.
    pub lookup: bool,
    /// Fetch the broadcast schedule of EiBi.
    pub schedules: bool,
    /// Fetch the list of amateur repeaters of HearHam.
    pub repeaters: bool,
    /// When to tell somebody.
    pub alerts: Vec<crate::alert::Rule>,
    pub mqtt: crate::alert::Broker,
    /// Daily copies of the database to keep; 0 for none.
    pub backups: u32,
    /// Own channels of LoRa networks.
    pub mesh_channels: Vec<crate::mesh::Channel>,
    /// Fetch solar and ionospheric data.
    pub propagation: bool,
    /// Fetch emergency information points from OpenStreetMap around the station.
    pub points_osm: bool,
    /// How far around the station, in km.
    pub points_km: f64,
    /// Official GeoJSON files with emergency information points.
    pub point_sources: Vec<crate::points::Source>,
    /// Points entered by hand, with where they are announced.
    pub points: Vec<crate::points::Point>,
    /// Satellites whose passes are recorded without asking.
    pub auto_satellites: Vec<u32>,
    /// Lowest maximum elevation in degrees for that.
    pub min_elevation: f64,
    /// Days after which recordings without any result are deleted; 0 keeps them.
    pub empty_days: u32,
    /// Visit decoders without any reception at night, between these hours of local time.
    pub rounds: bool,
    pub rounds_from: u32,
    pub rounds_to: u32,
    /// Pass MeshCore packets on to an analyzer.
    pub mesh_share: crate::meshshare::Share,
    /// Additional receivers that only decode.
    pub receivers: Vec<crate::receivers::Receiver>,
}
const LONG_DAYS: u32 = 730;
const NOT_STORED: [&str; 6] = ["aircraft", "ship", "sensor", "pager", "other", "radio"];
impl Default for Settings {
    fn default() -> Self {
        Self {
            name: "SDRdeck".into(),
            public_name: String::new(),
            lat: None,
            lon: None,
            guests: false,
            auto_decode: true,
            keep: BTreeMap::new(),
            keep_default: 7,
            rules: vec![],
            antennas: vec![],
            disabled: vec![],
            enabled_other: vec![],
            share_aircraft: false,
            trail_days: 0,
            fr24: Default::default(),
            satellites: false,
            lookup: false,
            schedules: false,
            repeaters: false,
            propagation: false,
            points_osm: false,
            points_km: 25.0,
            point_sources: vec![],
            points: vec![],
            mesh_channels: vec![],
            alerts: vec![],
            mqtt: Default::default(),
            backups: 5,
            auto_satellites: vec![],
            min_elevation: 20.0,
            empty_days: 7,
            rounds: false,
            rounds_from: 23,
            rounds_to: 6,
            mesh_share: Default::default(),
            receivers: vec![],
        }
    }
}
impl Settings {
    pub fn load(db: &Db) -> Self {
        db.get("station").unwrap_or_default()
    }
    pub fn save(&self, db: &Db) -> anyhow::Result<()> {
        anyhow::ensure!(self.lat.is_none_or(|v| (-90.0..=90.0).contains(&v)), "latitude out of range");
        anyhow::ensure!(self.lon.is_none_or(|v| (-180.0..=180.0).contains(&v)), "longitude out of range");
        anyhow::ensure!(self.rules.iter().all(|r| r.from < r.to), "a band rule has an empty range");
        anyhow::ensure!(self.rounds_from < 24 && self.rounds_to < 24, "an hour is between 0 and 23");
        crate::receivers::check(&self.receivers)?;
        self.mesh_share.check()?;
        crate::mesh::write_keys(&self.mesh_channels)?;
        db.set("station", self)
    }
    /// The rule for a frequency. A narrow range inside a wide one is the exception and goes first.
    /// The antenna meant for a frequency; the narrowest range wins.
    pub fn antenna(&self, freq: f64) -> Option<&Antenna> {
        self.antennas.iter().filter(|a| !a.port.is_empty() && (a.from..=a.to).contains(&freq)).min_by(|a, b| (a.to - a.from).total_cmp(&(b.to - b.from)))
    }
    pub fn rule(&self, freq: f64) -> Option<&BandRule> {
        self.rules.iter().filter(|r| (r.from..=r.to).contains(&freq)).min_by(|a, b| (a.to - a.from).total_cmp(&(b.to - b.from)))
    }
    /// All rules for a frequency, from the widest to the narrowest.
    pub fn rules_at(&self, freq: f64) -> Vec<&BandRule> {
        let mut v: Vec<&BandRule> = self.rules.iter().filter(|r| (r.from..=r.to).contains(&freq)).collect();
        v.sort_by(|a, b| (b.to - b.from).total_cmp(&(a.to - a.from)));
        v
    }
    pub fn keep_days(&self, category: &str) -> u32 {
        // Categories that mostly contain services not meant for the public are only stored on request.
        // Pictures and weather reports are few and worth looking at again.
        let default = if NOT_STORED.contains(&category) { 0 } else { self.keep_default.max(if matches!(category, "picture" | "weather" | "mesh") { LONG_DAYS } else { 0 }) };
        self.keep.get(category).copied().unwrap_or(default)
    }
}

/// Choose device settings so that `freq` is received well: inside the clean part of the filter and
/// away from the centre, where direct-conversion receivers have a spur.
pub fn plan(s: &Settings, state: &sdrdeck_proto::DeviceState, freq: f64) -> Tuning {
    // From coarse to fine: the antenna for the range, then every rule from the widest to the narrowest,
    // each of them changing only what it names. A channel can so ask for more gain inside its band.
    let mut t = Tuning { antenna: s.antenna(freq).map(|a| a.port.clone()), ..Default::default() };
    s.rules_at(freq).iter().for_each(|r| t.merge(&r.tuning));
    let cur = &state.tuning;
    // Where no rule says anything about the gain, the setting of the last band would stay; automatic
    // gain suits an unknown band better.
    if t.agc.is_none() && t.gains.is_none() {
        t.agc = Some(true);
    }
    // The notch filters of the last band would mute this one, so a rule without them means off.
    if s.rule(freq).is_some() {
        let o = t.options.get_or_insert_default();
        for (k, _) in cur.options.iter().flatten().filter(|(k, _)| k.contains("notch")) {
            if !o.iter().any(|x| &x.0 == k) {
                o.push((k.clone(), "false".into()));
            }
        }
    }
    // A notch filter must never sit on the frequency itself. Ranges of the SDRplay filters, from the RSPdx datasheet.
    let mut off = |key: &str| {
        let o = t.options.get_or_insert_default();
        match o.iter_mut().find(|x| x.0 == key) {
            Some(x) => x.1 = "false".into(),
            None => o.push((key.into(), "false".into())),
        }
    };
    if (400e3..=1.65e6).contains(&freq) || (77e6..=115e6).contains(&freq) {
        off("rfnotch_ctrl");
    }
    if (155e6..=235e6).contains(&freq) {
        off("dabnotch_ctrl");
    }
    // After DAB the receiver returns to its ordinary rate.
    t.rate = t.rate.or(crate::dab::usual_rate(cur.rate));
    let rate = t.rate.or(cur.rate).unwrap_or(2_000_000);
    let usable = if Some(rate) == cur.rate && state.usable_bandwidth > 0.0 { state.usable_bandwidth } else { rate as f64 * 0.6 };
    let wanted = freq - usable * 0.2;
    // A round centre is easier to read; 50 kHz steps are fine for all but the narrowest spans.
    let step = if usable > 400e3 { 50e3 } else { 5e3 };
    let centre = (wanted / step).round() * step;
    let i = &state.info;
    t.center = Some(if i.freq_max > i.freq_min { centre.clamp(i.freq_min, i.freq_max) } else { centre });
    t
}

#[cfg(test)]
mod tests {
    use super::*;
    use sdrdeck_proto::{DeviceInfo, DeviceState};

    #[test]
    fn plan_keeps_the_signal_off_centre_and_inside_the_filter() {
        let st = DeviceState {
            info: DeviceInfo { freq_min: 1e3, freq_max: 2e9, ..Default::default() },
            tuning: Tuning { rate: Some(2_000_000), ..Default::default() },
            usable_bandwidth: 1.536e6,
            ..Default::default()
        };
        for f in [145.5e6, 7.1e6, 1090e6] {
            let c = plan(&Settings::default(), &st, f).center.unwrap();
            assert!((f - c).abs() > 50e3 && (f - c).abs() < 1.536e6 / 2.0 - 100e3, "{f} {c}");
        }
    }

    #[test]
    fn antenna_band_and_channel_build_on_each_other() {
        let gain = |v: f64| Some(vec![("IFGR".to_string(), v)]);
        let mut s = Settings { antennas: vec![
            Antenna { port: "Antenna C".into(), name: "Loop".into(), from: 0.0, to: 30e6, ..Default::default() },
            Antenna { port: "Antenna A".into(), name: "Discone".into(), from: 30e6, to: 2e9, ..Default::default() },
            Antenna { port: "Antenna B".into(), name: "V-Dipol".into(), from: 137e6, to: 138e6, ..Default::default() },
        ], ..Default::default() };
        s.rules.push(BandRule { from: 108e6, to: 174e6, tuning: Tuning { agc: Some(true), gains: gain(20.0), ..Default::default() }, ..Default::default() });
        s.rules.push(BandRule { name: "Meteor".into(), from: 137.85e6, to: 137.95e6, tuning: Tuning { agc: Some(false), gains: gain(40.0), ..Default::default() } });
        let st = DeviceState::default();
        let p = |s: &Settings, f: f64| plan(s, &st, f);
        assert_eq!((p(&s, 7e6).antenna.as_deref(), p(&s, 7e6).agc), (Some("Antenna C"), Some(true)), "without a rule the gain is automatic");
        assert_eq!((p(&s, 145e6).antenna.as_deref(), p(&s, 145e6).agc, p(&s, 145e6).gains), (Some("Antenna A"), Some(true), gain(20.0)));
        assert_eq!((p(&s, 137.5e6).antenna.as_deref(), p(&s, 137.5e6).agc), (Some("Antenna B"), Some(true)), "the narrower antenna range wins");
        assert_eq!((p(&s, 137.9e6).antenna.as_deref(), p(&s, 137.9e6).agc, p(&s, 137.9e6).gains), (Some("Antenna B"), Some(false), gain(40.0)), "the channel adds to its band");
        s.rules.push(BandRule { from: 144e6, to: 146e6, tuning: Tuning { antenna: Some("Antenna C".into()), ..Default::default() }, ..Default::default() });
        assert_eq!((p(&s, 145e6).antenna.as_deref(), p(&s, 145e6).gains), (Some("Antenna C"), gain(20.0)), "a rule may choose another antenna");
    }
    #[test]
    fn rules_apply_to_their_range() {
        let mut s = Settings::default();
        s.rules.push(BandRule { from: 0.0, to: 30e6, tuning: Tuning { antenna: Some("Antenna C".into()), ..Default::default() }, ..Default::default() });
        let st = DeviceState::default();
        assert_eq!(plan(&s, &st, 7.1e6).antenna.as_deref(), Some("Antenna C"));
        assert_eq!(plan(&s, &st, 145e6).antenna, None);
        let notch = |v: &str| Some(vec![("rfnotch_ctrl".to_string(), v.to_string())]);
        let st = DeviceState { tuning: Tuning { options: notch("true"), ..Default::default() }, ..Default::default() };
        assert_eq!(plan(&s, &st, 7.1e6).options, notch("false"));
        assert_eq!(plan(&s, &st, 145e6).options, None);
        let dab = |v: &str| Some(vec![("dabnotch_ctrl".to_string(), v.to_string())]);
        s.rules.push(BandRule { from: 108e6, to: 174e6, tuning: Tuning { options: dab("true"), ..Default::default() }, ..Default::default() });
        assert_eq!(plan(&s, &st, 162e6).options.unwrap().iter().find(|o| o.0 == "dabnotch_ctrl").unwrap().1, "false", "the notch must not sit on AIS");
        assert_eq!(plan(&s, &st, 145e6).options.unwrap().iter().find(|o| o.0 == "dabnotch_ctrl").unwrap().1, "true");
        s.rules.pop();
        s.rules.push(BandRule { from: 7e6, to: 8e6, tuning: Tuning { antenna: Some("Antenna B".into()), ..Default::default() }, ..Default::default() });
        assert_eq!(s.rule(7.1e6).unwrap().tuning.antenna.as_deref(), Some("Antenna B"), "the narrow range wins");
        s.rules.pop();
        s.rules[0].tuning.options = notch("true");
        assert_eq!(plan(&s, &st, 7.1e6).options, notch("true"));
    }
}
