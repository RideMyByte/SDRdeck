//! Hardware access through the SoapySDR C API (ABI 0.8).
use super::Source;
use anyhow::{anyhow, bail, ensure, Result};
use sdrdeck_dsp::{channelizer::rate_supported, C32};
use sdrdeck_proto::{DeviceInfo, GainElement, Tuning};
use std::ffi::{c_char, c_double, c_int, c_long, c_longlong, c_void, CStr, CString};
use std::ptr::null_mut;

const RX: c_int = 1;
const TIMEOUT: c_int = -1;
const OVERFLOW: c_int = -4;

#[repr(C)]
struct Kwargs {
    size: usize,
    keys: *mut *mut c_char,
    vals: *mut *mut c_char,
}
#[repr(C)]
#[derive(Clone, Copy)]
struct Range {
    min: c_double,
    max: c_double,
    step: c_double,
}
type Dev = *mut c_void;
type Stream = *mut c_void;

extern "C" {
    fn SoapySDR_registerLogHandler(handler: extern "C" fn(level: c_int, text: *const c_char));
    fn SoapySDRDevice_enumerateStrArgs(args: *const c_char, len: *mut usize) -> *mut Kwargs;
    fn SoapySDRKwargsList_clear(args: *mut Kwargs, len: usize);
    fn SoapySDRKwargs_toString(args: *const Kwargs) -> *mut c_char;
    fn SoapySDR_free(p: *mut c_void);
    fn SoapySDRStrings_clear(s: *mut *mut *mut c_char, len: usize);
    fn SoapySDRDevice_lastError() -> *const c_char;
    fn SoapySDRDevice_makeStrArgs(args: *const c_char) -> Dev;
    fn SoapySDRDevice_unmake(d: Dev) -> c_int;
    fn SoapySDRDevice_getDriverKey(d: Dev) -> *mut c_char;
    fn SoapySDRDevice_getHardwareKey(d: Dev) -> *mut c_char;
    fn SoapySDRDevice_listAntennas(d: Dev, dir: c_int, ch: usize, len: *mut usize) -> *mut *mut c_char;
    fn SoapySDRDevice_setAntenna(d: Dev, dir: c_int, ch: usize, name: *const c_char) -> c_int;
    fn SoapySDRDevice_getAntenna(d: Dev, dir: c_int, ch: usize) -> *mut c_char;
    fn SoapySDRDevice_listGains(d: Dev, dir: c_int, ch: usize, len: *mut usize) -> *mut *mut c_char;
    fn SoapySDRDevice_hasGainMode(d: Dev, dir: c_int, ch: usize) -> bool;
    fn SoapySDRDevice_setGainMode(d: Dev, dir: c_int, ch: usize, auto: bool) -> c_int;
    fn SoapySDRDevice_getGainMode(d: Dev, dir: c_int, ch: usize) -> bool;
    fn SoapySDRDevice_getGainElementRange(d: Dev, dir: c_int, ch: usize, name: *const c_char) -> Range;
    fn SoapySDRDevice_setGainElement(d: Dev, dir: c_int, ch: usize, name: *const c_char, v: c_double) -> c_int;
    fn SoapySDRDevice_getGainElement(d: Dev, dir: c_int, ch: usize, name: *const c_char) -> c_double;
    fn SoapySDRDevice_getFrequencyRange(d: Dev, dir: c_int, ch: usize, len: *mut usize) -> *mut Range;
    fn SoapySDRDevice_setFrequency(d: Dev, dir: c_int, ch: usize, f: c_double, args: *const Kwargs) -> c_int;
    fn SoapySDRDevice_getFrequency(d: Dev, dir: c_int, ch: usize) -> c_double;
    fn SoapySDRDevice_getSampleRateRange(d: Dev, dir: c_int, ch: usize, len: *mut usize) -> *mut Range;
    fn SoapySDRDevice_setSampleRate(d: Dev, dir: c_int, ch: usize, r: c_double) -> c_int;
    fn SoapySDRDevice_getSampleRate(d: Dev, dir: c_int, ch: usize) -> c_double;
    fn SoapySDRDevice_getBandwidthRange(d: Dev, dir: c_int, ch: usize, len: *mut usize) -> *mut Range;
    fn SoapySDRDevice_setBandwidth(d: Dev, dir: c_int, ch: usize, bw: c_double) -> c_int;
    fn SoapySDRDevice_readSetting(d: Dev, k: *const c_char) -> *mut c_char;
    fn SoapySDRDevice_writeSetting(d: Dev, k: *const c_char, v: *const c_char) -> c_int;
    fn SoapySDRDevice_setupStream(d: Dev, dir: c_int, fmt: *const c_char, ch: *const usize, n: usize, args: *const Kwargs) -> Stream;
    fn SoapySDRDevice_activateStream(d: Dev, s: Stream, flags: c_int, t: c_longlong, n: usize) -> c_int;
    fn SoapySDRDevice_deactivateStream(d: Dev, s: Stream, flags: c_int, t: c_longlong) -> c_int;
    fn SoapySDRDevice_closeStream(d: Dev, s: Stream) -> c_int;
    fn SoapySDRDevice_readStream(d: Dev, s: Stream, bufs: *const *mut c_void, n: usize, flags: *mut c_int, t: *mut c_longlong, timeout_us: c_long) -> c_int;
}

/// Everything the driver has to say goes to our own log; warnings and errors also to the hub.
extern "C" fn on_log(level: c_int, text: *const c_char) {
    const ERROR: c_int = 3;
    const WARNING: c_int = 4;
    const INFO: c_int = 6;
    if text.is_null() || level > INFO {
        return;
    }
    // SAFETY: the library passes a terminated string that is valid during the call.
    let t = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    if level <= WARNING {
        tracing::warn!("driver: {t}");
        super::notes::add(level <= ERROR, &t);
    } else {
        tracing::debug!("driver: {t}");
    }
}

fn last_error() -> String {
    unsafe {
        let p = SoapySDRDevice_lastError();
        if p.is_null() { "unknown error".into() } else { CStr::from_ptr(p).to_string_lossy().into_owned() }
    }
}
fn check(r: c_int, what: &str) -> Result<()> {
    if r == 0 { Ok(()) } else { Err(anyhow!("{what}: {}", last_error())) }
}
/// Take ownership of a string allocated by the library.
unsafe fn owned(p: *mut c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = CStr::from_ptr(p).to_string_lossy().into_owned();
    SoapySDR_free(p.cast());
    s
}
unsafe fn strings(mut p: *mut *mut c_char, n: usize) -> Vec<String> {
    if p.is_null() {
        return vec![];
    }
    let v = (0..n).map(|i| CStr::from_ptr(*p.add(i)).to_string_lossy().into_owned()).collect();
    SoapySDRStrings_clear(&mut p, n);
    v
}
unsafe fn ranges(p: *mut Range, n: usize) -> Vec<Range> {
    if p.is_null() {
        return vec![];
    }
    let v = std::slice::from_raw_parts(p, n).to_vec();
    SoapySDR_free(p.cast());
    v
}

pub fn list() -> Result<Vec<String>> {
    unsafe {
        let mut n = 0;
        let l = SoapySDRDevice_enumerateStrArgs(c"".as_ptr(), &mut n);
        let v = (0..n).map(|i| owned(SoapySDRKwargs_toString(l.add(i)))).collect();
        if !l.is_null() {
            SoapySDRKwargsList_clear(l, n);
        }
        Ok(v)
    }
}

/// Filters narrower than the sample rate attenuate the edges, wider ones let aliases fold back.
/// Pick the filter with the widest clean span. Returns (filter, clean span).
fn best_filter(filters: &[f64], rate: f64) -> Option<(f64, f64)> {
    filters
        .iter()
        .map(|&b| (b, if b <= rate { b } else { 2.0 * rate - b }))
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .filter(|x| x.1 > 0.0)
}

pub struct Soapy {
    dev: Dev,
    stream: Stream,
    info: DeviceInfo,
    filters: Vec<f64>,
    usable: f64,
    overruns: u64,
    options: Vec<(String, String)>,
}
// The device is only ever used from the source thread that owns it.
unsafe impl Send for Soapy {}

impl Soapy {
    pub fn open(args: &str) -> Result<Self> {
        let c = CString::new(args)?;
        unsafe {
            SoapySDR_registerLogHandler(on_log);
            let dev = SoapySDRDevice_makeStrArgs(c.as_ptr());
            ensure!(!dev.is_null(), "opening '{args}': {}", last_error());
            let mut s = Self {
                dev,
                stream: null_mut(),
                info: DeviceInfo::default(),
                filters: vec![],
                usable: 0.0,
                overruns: 0,
                options: vec![],
            };
            let mut n = 0;
            let driver = owned(SoapySDRDevice_getDriverKey(dev));
            let label = owned(SoapySDRDevice_getHardwareKey(dev));
            let p = SoapySDRDevice_listAntennas(dev, RX, 0, &mut n);
            let antennas = strings(p, n);
            let p = SoapySDRDevice_listGains(dev, RX, 0, &mut n);
            let mut gains = vec![];
            for name in strings(p, n) {
                let cn = CString::new(name.as_str())?;
                let r = SoapySDRDevice_getGainElementRange(dev, RX, 0, cn.as_ptr());
                gains.push(GainElement { name, min: r.min, max: r.max, step: r.step });
            }
            let p = SoapySDRDevice_getFrequencyRange(dev, RX, 0, &mut n);
            let f = ranges(p, n);
            let p = SoapySDRDevice_getSampleRateRange(dev, RX, 0, &mut n);
            let rr = ranges(p, n);
            let mut rates: Vec<u32> = rr.iter().flat_map(|r| [r.min, r.max]).map(|r| r as u32).collect();
            rates.extend([250_000, 1_000_000, 2_000_000, 2_400_000, 3_000_000, 5_000_000, 6_000_000, 8_000_000, 10_000_000]);
            rates.retain(|&r| rate_supported(r) && r >= 125_000 && rr.iter().any(|x| x.min <= r as f64 && r as f64 <= x.max));
            rates.sort();
            rates.dedup();
            let p = SoapySDRDevice_getBandwidthRange(dev, RX, 0, &mut n);
            // Only discrete filters are useful here; a continuous range can follow the sample rate.
            s.filters = ranges(p, n).iter().filter(|r| r.min == r.max && r.min > 0.0).map(|r| r.min).collect();
            s.info = DeviceInfo {
                id: args.into(),
                label: if label.is_empty() { driver.clone() } else { label },
                driver,
                rates,
                antennas,
                gains,
                has_agc: SoapySDRDevice_hasGainMode(dev, RX, 0),
                freq_min: f.iter().map(|r| r.min).fold(f64::INFINITY, f64::min),
                freq_max: f.iter().map(|r| r.max).fold(0.0, f64::max),
            };
            Ok(s)
        }
    }

    fn stop(&mut self) {
        if !self.stream.is_null() {
            unsafe {
                SoapySDRDevice_deactivateStream(self.dev, self.stream, 0, 0);
                SoapySDRDevice_closeStream(self.dev, self.stream);
            }
            self.stream = null_mut();
        }
    }
    fn start(&mut self) -> Result<()> {
        if self.stream.is_null() {
            let ch = [0usize];
            unsafe {
                self.stream = SoapySDRDevice_setupStream(self.dev, RX, c"CF32".as_ptr(), ch.as_ptr(), 1, std::ptr::null());
                ensure!(!self.stream.is_null(), "setting up the stream: {}", last_error());
                check(SoapySDRDevice_activateStream(self.dev, self.stream, 0, 0, 0), "starting the stream")?;
            }
        }
        Ok(())
    }
}

impl Source for Soapy {
    fn info(&self) -> DeviceInfo {
        self.info.clone()
    }
    fn apply(&mut self, t: &Tuning) -> Result<Tuning> {
        let d = self.dev;
        unsafe {
            if let Some(r) = t.rate.filter(|&r| r as f64 != SoapySDRDevice_getSampleRate(d, RX, 0) || self.usable == 0.0) {
                ensure!(self.info.rates.contains(&r), "the device does not support {r} samples/s");
                self.stop();
                check(SoapySDRDevice_setSampleRate(d, RX, 0, r as f64), "sample rate")?;
                self.usable = match best_filter(&self.filters, r as f64) {
                    Some((f, clean)) => {
                        check(SoapySDRDevice_setBandwidth(d, RX, 0, f), "filter bandwidth")?;
                        clean
                    }
                    None => r as f64,
                };
            }
            if let Some(a) = &t.antenna {
                ensure!(self.info.antennas.contains(a), "unknown antenna '{a}'");
                check(SoapySDRDevice_setAntenna(d, RX, 0, CString::new(a.as_str())?.as_ptr()), "antenna")?;
            }
            if let Some(c) = t.center {
                ensure!((self.info.freq_min..=self.info.freq_max).contains(&c), "{c} Hz is outside the tuning range");
                check(SoapySDRDevice_setFrequency(d, RX, 0, c, std::ptr::null()), "frequency")?;
            }
            if let Some(a) = t.agc.filter(|_| self.info.has_agc) {
                check(SoapySDRDevice_setGainMode(d, RX, 0, a), "gain mode")?;
            }
            for (k, v) in t.gains.iter().flatten() {
                let Some(g) = self.info.gains.iter().find(|g| &g.name == k) else { bail!("unknown gain '{k}'") };
                let v = v.clamp(g.min, g.max);
                check(SoapySDRDevice_setGainElement(d, RX, 0, CString::new(k.as_str())?.as_ptr(), v), "gain")?;
            }
            // Filters and switches that are worth knowing about, with their state at the start.
            if self.options.is_empty() && self.info.driver.eq_ignore_ascii_case("sdrplay") {
                for k in [c"rfnotch_ctrl", c"dabnotch_ctrl", c"biasT_ctrl"] {
                    let v = owned(SoapySDRDevice_readSetting(d, k.as_ptr()));
                    if v == "true" || v == "false" {
                        self.options.push((k.to_string_lossy().into_owned(), v));
                    }
                }
            }
            for (k, v) in t.options.iter().flatten() {
                check(SoapySDRDevice_writeSetting(d, CString::new(k.as_str())?.as_ptr(), CString::new(v.as_str())?.as_ptr()), k)?;
                self.options.retain(|o| &o.0 != k);
                self.options.push((k.clone(), v.clone()));
            }
            self.start()?;
            Ok(Tuning {
                center: Some(SoapySDRDevice_getFrequency(d, RX, 0)),
                rate: Some(SoapySDRDevice_getSampleRate(d, RX, 0) as u32),
                antenna: Some(owned(SoapySDRDevice_getAntenna(d, RX, 0))),
                agc: Some(self.info.has_agc && SoapySDRDevice_getGainMode(d, RX, 0)),
                gains: Some(
                    self.info
                        .gains
                        .iter()
                        .map(|g| {
                            let c = CString::new(g.name.as_str()).unwrap_or_default();
                            (g.name.clone(), SoapySDRDevice_getGainElement(d, RX, 0, c.as_ptr()))
                        })
                        .collect(),
                ),
                options: Some(self.options.clone()),
            })
        }
    }
    fn usable_bandwidth(&self) -> f64 {
        self.usable
    }
    fn overruns(&self) -> u64 {
        self.overruns
    }
    fn read(&mut self, buf: &mut [C32]) -> Result<usize> {
        let bufs = [buf.as_mut_ptr().cast::<c_void>()];
        let (mut flags, mut t) = (0, 0);
        // SAFETY: CF32 and Complex32 have the same layout and the length is given in samples.
        let n = unsafe { SoapySDRDevice_readStream(self.dev, self.stream, bufs.as_ptr(), buf.len(), &mut flags, &mut t, 200_000) };
        match n {
            TIMEOUT => Ok(0),
            OVERFLOW => {
                self.overruns += 1;
                Ok(0)
            }
            n if n < 0 => bail!("reading samples failed with code {n}"),
            n => Ok(n as usize),
        }
    }
}
impl Drop for Soapy {
    fn drop(&mut self) {
        self.stop();
        unsafe { SoapySDRDevice_unmake(self.dev) };
    }
}

#[cfg(test)]
mod tests {
    use super::best_filter;

    #[test]
    fn sdrplay_filter_choice() {
        let f = [2e5, 3e5, 6e5, 1.536e6, 5e6, 6e6, 7e6, 8e6];
        assert_eq!(best_filter(&f, 2e6), Some((1.536e6, 1.536e6)));
        // The driver default would be 1.536 MHz here; the 5 MHz filter leaves 3 MHz clean.
        assert_eq!(best_filter(&f, 4e6), Some((5e6, 3e6)));
        assert_eq!(best_filter(&f, 5e6), Some((5e6, 5e6)));
        assert_eq!(best_filter(&[], 2e6), None);
    }
}
