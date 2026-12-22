//! Loops an IQ recording in real time.
use super::{Pacer, Source};
use anyhow::{bail, ensure, Context, Result};
use sdrdeck_dsp::{channelizer::rate_supported, C32};
use sdrdeck_proto::{DeviceInfo, Tuning};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

pub struct IqFile {
    file: File,
    path: String,
    rate: u32,
    center: f64,
    /// Bytes per component: 4 for cf32, 2 for cs16.
    width: usize,
    raw: Vec<u8>,
    pacer: Pacer,
}
impl IqFile {
    pub fn open(spec: &str) -> Result<Self> {
        let (path, query) = spec.split_once('?').unwrap_or((spec, ""));
        let (mut rate, mut center, mut width) = (0, 0.0, 4);
        for kv in query.split('&').filter(|s| !s.is_empty()) {
            match kv.split_once('=') {
                Some(("rate", v)) => rate = v.parse().context("rate")?,
                Some(("center", v)) => center = v.parse().context("center")?,
                Some(("format", "cf32")) => width = 4,
                Some(("format", "cs16")) => width = 2,
                _ => bail!("unknown file option '{kv}'"),
            }
        }
        ensure!(rate_supported(rate), "give a rate that is a multiple of 200, e.g. ?rate=48000");
        let file = File::open(path).with_context(|| format!("opening {path}"))?;
        ensure!(file.metadata()?.len() >= 8192, "{path} is too short");
        Ok(Self { file, path: path.into(), rate, center, width, raw: vec![], pacer: Pacer::new() })
    }
}
impl Source for IqFile {
    fn info(&self) -> DeviceInfo {
        DeviceInfo {
            id: format!("file:{}", self.path),
            label: self.path.rsplit('/').next().unwrap_or("file").into(),
            driver: "file".into(),
            rates: vec![self.rate],
            freq_min: self.center,
            freq_max: self.center,
            ..Default::default()
        }
    }
    fn apply(&mut self, _: &Tuning) -> Result<Tuning> {
        // A recording cannot be retuned.
        Ok(Tuning { center: Some(self.center), rate: Some(self.rate), ..Default::default() })
    }
    fn usable_bandwidth(&self) -> f64 {
        self.rate as f64
    }
    fn read(&mut self, buf: &mut [C32]) -> Result<usize> {
        let frame = self.width * 2;
        self.raw.resize(buf.len() * frame, 0);
        let mut got = 0;
        while got < self.raw.len() {
            let n = self.file.read(&mut self.raw[got..])?;
            got += n;
            if n == 0 {
                self.file.seek(SeekFrom::Start(0))?;
                break;
            }
        }
        let n = got / frame;
        for (b, r) in buf.iter_mut().zip(self.raw[..n * frame].chunks_exact(frame)) {
            *b = if self.width == 4 {
                C32::new(f32::from_le_bytes(r[..4].try_into()?), f32::from_le_bytes(r[4..].try_into()?))
            } else {
                let v = |i: usize| i16::from_le_bytes([r[i], r[i + 1]]) as f32 / 32768.0;
                C32::new(v(0), v(2))
            };
        }
        self.pacer.wait(n, self.rate);
        Ok(n)
    }
}
