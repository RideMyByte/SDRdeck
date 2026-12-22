//! Signal processing shared by the edge and the hub.
pub mod channelizer;
pub mod demod;
pub mod denoise;
pub mod filter;
pub mod spectrum;

pub use num_complex::Complex32 as C32;

pub fn db(power: f32) -> f32 {
    10.0 * power.max(1e-20).log10()
}
