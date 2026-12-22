//! Sample sources: real hardware, recordings and a simulator.
mod file;
pub mod notes;
mod sim;
#[cfg(feature = "soapy")]
mod soapy;

use anyhow::{bail, Result};
use sdrdeck_dsp::C32;
use sdrdeck_proto::{DeviceInfo, Tuning};

pub trait Source: Send {
    fn info(&self) -> DeviceInfo;
    /// Apply the settings that are present and return the complete resulting state.
    fn apply(&mut self, t: &Tuning) -> Result<Tuning>;
    /// Width of the analog filter for the current settings.
    fn usable_bandwidth(&self) -> f64;
    /// Block until samples arrive. Returns the number of samples written; 0 means a timeout.
    fn read(&mut self, buf: &mut [C32]) -> Result<usize>;
    /// Samples lost since opening.
    fn overruns(&self) -> u64 {
        0
    }
}

pub fn open(spec: &str, t: &Tuning) -> Result<(Box<dyn Source>, Tuning)> {
    let mut s: Box<dyn Source> = if spec == "sim" {
        Box::new(sim::Sim::new())
    } else if let Some(p) = spec.strip_prefix("file:") {
        Box::new(file::IqFile::open(p)?)
    } else if let Some(a) = spec.strip_prefix("soapy:") {
        #[cfg(feature = "soapy")]
        {
            Box::new(soapy::Soapy::open(a)?)
        }
        #[cfg(not(feature = "soapy"))]
        {
            let _ = a;
            bail!("this build has no SoapySDR support")
        }
    } else {
        bail!("unknown source '{spec}'")
    };
    let t = s.apply(t)?;
    Ok((s, t))
}

pub fn list() -> Result<Vec<String>> {
    #[cfg(feature = "soapy")]
    return soapy::list();
    #[cfg(not(feature = "soapy"))]
    Ok(vec![])
}

/// Limits delivery to real time for sources that have no clock of their own.
pub(crate) struct Pacer {
    start: std::time::Instant,
    samples: u64,
}
impl Pacer {
    pub fn new() -> Self {
        Self { start: std::time::Instant::now(), samples: 0 }
    }
    pub fn wait(&mut self, n: usize, rate: u32) {
        self.samples += n as u64;
        let due = std::time::Duration::from_secs_f64(self.samples as f64 / rate as f64);
        match due.checked_sub(self.start.elapsed()) {
            Some(d) => std::thread::sleep(d),
            // Far behind, e.g. after suspend: do not try to catch up.
            None if self.start.elapsed() > due + std::time::Duration::from_secs(1) => *self = Self::new(),
            None => {}
        }
    }
}
