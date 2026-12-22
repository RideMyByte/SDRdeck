//! Runs the simulator behind a real socket, the way the hub uses it.
use sdrdeck_edge::{engine, server};
use sdrdeck_proto::*;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

const SECRET: &str = "test-secret-0123456789";

fn connect(secret: &str) -> TcpStream {
    let t = Tuning { center: Some(98e6), rate: Some(1_000_000), ..Default::default() };
    let e = engine::start("sim".into(), t);
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let a = l.local_addr().unwrap();
    std::thread::spawn(move || server::serve(l, "test", SECRET, e));
    let mut s = TcpStream::connect(a).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let FromEdge::Hello { nonce, .. } = control(&mut s) else { panic!() };
    send(&mut s, &ToEdge::Auth { version: PROTOCOL_VERSION, mac: auth_mac(secret, &nonce) });
    s
}
fn send(s: &mut TcpStream, m: &ToEdge) {
    s.write_all(&Frame::control(m).encode()).unwrap();
}
fn control(s: &mut TcpStream) -> FromEdge {
    loop {
        if let Frame::Control(j) = server::read_frame(s, MAX_FRAME).unwrap() {
            return serde_json::from_slice(&j).unwrap();
        }
    }
}

#[test]
fn wrong_secret_is_refused() {
    let mut s = connect("not-the-secret-at-all");
    assert!(matches!(control(&mut s), FromEdge::Error { .. }));
}

#[test]
fn spectrum_channels_and_retuning() {
    let mut s = connect(SECRET);
    assert_eq!(control(&mut s), FromEdge::Ready);
    send(&mut s, &ToEdge::SetView { id: 1, center: 98e6, span: 1e6, bins: 500, fps: 10.0 });
    send(&mut s, &ToEdge::SetChannel { id: 2, freq: 97.6e6, rate: 240_000, low: -100e3, high: 100e3 });
    send(&mut s, &ToEdge::SetChannel { id: 3, freq: 145.5e6, rate: 24_000, low: -6e3, high: 6e3 });
    let start = Instant::now();
    let (mut spectra, mut iq, mut next) = (0, 0usize, 0);
    let (mut tuned, mut outside, mut arrived) = (false, false, false);
    while start.elapsed() < Duration::from_secs(8) && !arrived {
        match server::read_frame(&mut s, MAX_FRAME).unwrap() {
            Frame::Spectrum(f) if !tuned => {
                spectra += 1;
                if spectra == 10 {
                    // Station at 97.6 MHz, i.e. 50 bins from the left; nothing at 97.96 MHz.
                    let peak = *f.bins[..250].iter().max().unwrap();
                    let at = f.bins[..250].iter().position(|&b| b == peak).unwrap();
                    assert!((15..85).contains(&at), "peak at {at}");
                    assert!(u8_to_db(peak) > u8_to_db(f.bins[230]) + 25.0);
                }
            }
            Frame::Iq(q) if q.channel == 2 && !tuned => {
                assert_eq!(q.seq, next);
                next += 1;
                assert_eq!(q.data.len(), 240_000 / 50 * 2);
                iq += q.data.len() / 2;
                if iq >= 240_000 && spectra >= 10 {
                    // Real time: one second of signal takes about one second.
                    assert!(start.elapsed() > Duration::from_millis(700));
                    assert!(outside, "channel 3 was not reported as outside");
                    tuned = true;
                    send(&mut s, &ToEdge::Tune { tuning: Tuning { center: Some(145.6e6), ..Default::default() } });
                }
            }
            Frame::Iq(q) if q.channel == 3 => arrived = true,
            Frame::Control(j) => {
                if let FromEdge::ChannelStatus { id: 3, active: false, .. } = serde_json::from_slice(&j).unwrap() {
                    outside = true;
                }
            }
            _ => {}
        }
    }
    assert!(arrived, "no data after retuning (spectra {spectra}, iq {iq})");
}
