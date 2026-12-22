//! Wire protocol between the edge (SDR side) and the hub.
//!
//! Every frame is `u32 LE length | u8 kind | payload`; the length counts kind + payload.
//! Control frames are JSON. Spectrum and IQ frames are compact binary.

pub mod host;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

pub const PROTOCOL_VERSION: u32 = 1;
/// Upper bound for a single frame. Protects both sides against garbage lengths.
pub const MAX_FRAME: usize = 4 * 1024 * 1024;

pub const KIND_CONTROL: u8 = 0;
pub const KIND_SPECTRUM: u8 = 1;
pub const KIND_IQ: u8 = 2;

/// Spectrum levels are quantised to one byte: `dB = DB_MIN + value * DB_STEP`.
pub const DB_MIN: f32 = -150.0;
pub const DB_STEP: f32 = 0.6;

pub fn db_to_u8(db: f32) -> u8 {
    ((db - DB_MIN) / DB_STEP).round().clamp(0.0, 255.0) as u8
}
pub fn u8_to_db(v: u8) -> f32 {
    DB_MIN + v as f32 * DB_STEP
}

/// Device settings. `None` in a request means "leave unchanged".
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Tuning {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub center: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub antenna: Option<String>,
    /// Automatic gain where the device supports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agc: Option<bool>,
    /// Named gain elements in dB (or driver specific steps).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gains: Option<Vec<(String, f64)>>,
    /// Driver specific settings, for example notch filters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<(String, String)>>,
}

impl Tuning {
    /// Overlay `other` on top of `self`.
    pub fn merge(&mut self, other: &Tuning) {
        macro_rules! take { ($($f:ident),*) => { $( if other.$f.is_some() { self.$f = other.$f.clone(); } )* } }
        take!(center, rate, antenna, agc, gains, options);
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct GainElement {
    pub name: String,
    pub min: f64,
    pub max: f64,
    pub step: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceInfo {
    pub id: String,
    pub label: String,
    pub driver: String,
    pub rates: Vec<u32>,
    pub antennas: Vec<String>,
    pub gains: Vec<GainElement>,
    pub has_agc: bool,
    pub freq_min: f64,
    pub freq_max: f64,
}

/// A warning or error of the hardware driver. The same text again only raises the count.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DriverMessage {
    /// Milliseconds since 1970, the last time.
    pub time: i64,
    pub error: bool,
    pub text: String,
    pub count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceState {
    pub info: DeviceInfo,
    pub tuning: Tuning,
    pub running: bool,
    /// Width of the analog filter in Hz. Signals beyond it are attenuated even if sampled.
    pub usable_bandwidth: f64,
    pub error: Option<String>,
    /// Number of sample overruns since the device was started.
    pub overruns: u64,
    /// Peak sample magnitude in dBFS over the last second.
    pub peak_dbfs: f32,
    /// Newest first, only the last few.
    pub messages: Vec<DriverMessage>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToEdge {
    /// Answer to the challenge in `FromEdge::Hello`.
    Auth { version: u32, mac: String },
    Tune { tuning: Tuning },
    /// Create or change a spectrum view. `bins` is the number of output points.
    SetView { id: u32, center: f64, span: f64, bins: u32, fps: f32 },
    CloseView { id: u32 },
    /// Create or change a narrow IQ channel. `low`/`high` are relative to `freq`.
    SetChannel { id: u32, freq: f64, rate: u32, low: f64, high: f64 },
    CloseChannel { id: u32 },
    Ping { t: u64 },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)] // short-lived, never stored in bulk
pub enum FromEdge {
    Hello { version: u32, name: String, nonce: String },
    Ready,
    State { state: DeviceState },
    /// The channel cannot be served right now, e.g. it lies outside the received span.
    ChannelStatus { id: u32, active: bool, reason: Option<String> },
    Error { message: String },
    /// `host` is missing in answers of older versions.
    Pong { t: u64, #[serde(default)] host: Option<host::Host> },
}

#[derive(Clone, Debug, PartialEq)]
pub struct SpectrumFrame {
    pub view: u32,
    pub time_ms: u64,
    pub center: f64,
    pub span: f64,
    pub bins: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IqFrame {
    pub channel: u32,
    pub seq: u64,
    pub rate: u32,
    /// Multiply the integers by this to get full-scale-relative samples.
    pub scale: f32,
    /// Interleaved I/Q.
    pub data: Vec<i16>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Frame {
    Control(Vec<u8>),
    Spectrum(SpectrumFrame),
    Iq(IqFrame),
}

#[derive(Debug, PartialEq, Eq)]
pub enum DecodeError {
    Short,
    UnknownKind(u8),
}
impl std::fmt::Display for DecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DecodeError::Short => write!(f, "truncated frame"),
            DecodeError::UnknownKind(k) => write!(f, "unknown frame kind {k}"),
        }
    }
}
impl std::error::Error for DecodeError {}

impl Frame {
    pub fn control<T: Serialize>(msg: &T) -> Frame {
        Frame::Control(serde_json::to_vec(msg).expect("control messages serialise"))
    }

    /// Serialise including the length prefix.
    pub fn encode(&self) -> Vec<u8> {
        let mut b = vec![0u8; 4];
        match self {
            Frame::Control(j) => {
                b.push(KIND_CONTROL);
                b.extend_from_slice(j);
            }
            Frame::Spectrum(s) => {
                b.reserve(32 + s.bins.len());
                b.push(KIND_SPECTRUM);
                b.extend_from_slice(&s.view.to_le_bytes());
                b.extend_from_slice(&s.time_ms.to_le_bytes());
                b.extend_from_slice(&s.center.to_le_bytes());
                b.extend_from_slice(&s.span.to_le_bytes());
                b.extend_from_slice(&s.bins);
            }
            Frame::Iq(q) => {
                b.reserve(24 + q.data.len() * 2);
                b.push(KIND_IQ);
                b.extend_from_slice(&q.channel.to_le_bytes());
                b.extend_from_slice(&q.seq.to_le_bytes());
                b.extend_from_slice(&q.rate.to_le_bytes());
                b.extend_from_slice(&q.scale.to_le_bytes());
                for v in &q.data {
                    b.extend_from_slice(&v.to_le_bytes());
                }
            }
        }
        let len = (b.len() - 4) as u32;
        b[..4].copy_from_slice(&len.to_le_bytes());
        b
    }

    /// Parse kind + payload (without the length prefix).
    pub fn decode(b: &[u8]) -> Result<Frame, DecodeError> {
        let (&kind, p) = b.split_first().ok_or(DecodeError::Short)?;
        let need = |n: usize| if p.len() < n { Err(DecodeError::Short) } else { Ok(()) };
        let u32_at = |i: usize| u32::from_le_bytes(p[i..i + 4].try_into().unwrap());
        let u64_at = |i: usize| u64::from_le_bytes(p[i..i + 8].try_into().unwrap());
        match kind {
            KIND_CONTROL => Ok(Frame::Control(p.to_vec())),
            KIND_SPECTRUM => {
                need(28)?;
                Ok(Frame::Spectrum(SpectrumFrame {
                    view: u32_at(0),
                    time_ms: u64_at(4),
                    center: f64::from_bits(u64_at(12)),
                    span: f64::from_bits(u64_at(20)),
                    bins: p[28..].to_vec(),
                }))
            }
            KIND_IQ => {
                need(20)?;
                Ok(Frame::Iq(IqFrame {
                    channel: u32_at(0),
                    seq: u64_at(4),
                    rate: u32_at(12),
                    scale: f32::from_bits(u32_at(16)),
                    data: p[20..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect(),
                }))
            }
            k => Err(DecodeError::UnknownKind(k)),
        }
    }
}

/// Proof of knowing the shared secret without sending it.
pub fn auth_mac(secret: &str, nonce: &str) -> String {
    let mut m = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("any key length works");
    m.update(b"sdrdeck-edge-v1:");
    m.update(nonce.as_bytes());
    m.finalize().into_bytes().iter().fold(String::new(), |s, b| s + &format!("{b:02x}"))
}

/// Constant-time check of a MAC produced by [`auth_mac`].
pub fn verify_mac(secret: &str, nonce: &str, mac: &str) -> bool {
    let want = auth_mac(secret, nonce);
    want.len() == mac.len() && want.bytes().zip(mac.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let frames = [
            Frame::control(&ToEdge::SetChannel { id: 3, freq: 7.1e6, rate: 12000, low: 100.0, high: 2800.0 }),
            Frame::Spectrum(SpectrumFrame { view: 1, time_ms: 99, center: 1e6, span: 2e6, bins: vec![1, 2, 3] }),
            Frame::Iq(IqFrame { channel: 7, seq: 5, rate: 48000, scale: 0.5, data: vec![-1, 2, 3, -4] }),
        ];
        for f in frames {
            let b = f.encode();
            assert_eq!(u32::from_le_bytes(b[..4].try_into().unwrap()) as usize, b.len() - 4);
            assert_eq!(Frame::decode(&b[4..]).unwrap(), f);
        }
    }

    #[test]
    fn malformed_frames_are_rejected() {
        assert_eq!(Frame::decode(&[]), Err(DecodeError::Short));
        assert_eq!(Frame::decode(&[KIND_IQ, 1, 2]), Err(DecodeError::Short));
        assert_eq!(Frame::decode(&[77]), Err(DecodeError::UnknownKind(77)));
    }

    #[test]
    fn mac_depends_on_secret_and_nonce() {
        let m = auth_mac("secret", "abc");
        assert!(verify_mac("secret", "abc", &m));
        assert!(!verify_mac("other", "abc", &m));
        assert!(!verify_mac("secret", "abd", &m));
        assert!(!verify_mac("secret", "abc", ""));
    }

    #[test]
    fn levels_quantise_within_half_a_step() {
        for db in [-140.0f32, -90.3, -20.0, 0.0] {
            assert!((u8_to_db(db_to_u8(db)) - db).abs() <= DB_STEP / 2.0 + 1e-3);
        }
    }
}
