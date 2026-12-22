//! TCP server for hubs. One reader and one writer thread per connection.
use crate::engine::{ClientId, Command};
use anyhow::{bail, ensure, Context, Result};
use sdrdeck_proto::*;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{sync_channel, Sender};
use std::time::Duration;
use tracing::{info, warn};

pub fn run(addr: &str, name: &str, secret: &str, engine: Sender<Command>) -> Result<()> {
    let l = TcpListener::bind(addr).with_context(|| format!("listening on {addr}"))?;
    info!("listening on {}", l.local_addr()?);
    serve(l, name, secret, engine)
}

pub fn serve(l: TcpListener, name: &str, secret: &str, engine: Sender<Command>) -> Result<()> {
    for (id, s) in (1u64..).zip(l.incoming()) {
        let s = match s {
            Ok(s) => s,
            Err(e) => {
                warn!("accept: {e}");
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
        };
        let (name, secret, engine) = (name.to_string(), secret.to_string(), engine.clone());
        std::thread::spawn(move || {
            let peer = s.peer_addr().map(|a| a.to_string()).unwrap_or_default();
            if let Err(e) = client(s, id, &name, &secret, &engine) {
                info!(%peer, "hub disconnected: {e:#}");
            }
            let _ = engine.send(Command::Disconnect(id));
        });
    }
    Ok(())
}

pub fn read_frame(s: &mut impl Read, limit: usize) -> Result<Frame> {
    let mut l = [0u8; 4];
    s.read_exact(&mut l)?;
    let n = u32::from_le_bytes(l) as usize;
    ensure!((1..=limit).contains(&n), "frame of {n} bytes refused");
    let mut b = vec![0; n];
    s.read_exact(&mut b)?;
    Ok(Frame::decode(&b)?)
}

fn client(mut s: TcpStream, id: ClientId, name: &str, secret: &str, engine: &Sender<Command>) -> Result<()> {
    s.set_nodelay(true)?;
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    let nonce = format!("{:032x}", rand::random::<u128>());
    s.write_all(&Frame::control(&FromEdge::Hello { version: PROTOCOL_VERSION, name: name.into(), nonce: nonce.clone() }).encode())?;
    // Before authentication only a tiny frame is acceptable.
    let Frame::Control(j) = read_frame(&mut s, 1024)? else { bail!("expected authentication") };
    let ToEdge::Auth { version, mac } = serde_json::from_slice(&j)? else { bail!("expected authentication") };
    let refuse = |s: &mut TcpStream, m: &str| {
        let _ = s.write_all(&Frame::control(&FromEdge::Error { message: m.into() }).encode());
    };
    if !verify_mac(secret, &nonce, &mac) {
        refuse(&mut s, "wrong secret");
        std::thread::sleep(Duration::from_secs(1));
        bail!("wrong secret");
    }
    if version != PROTOCOL_VERSION {
        refuse(&mut s, "protocol version mismatch");
        bail!("protocol version {version}");
    }
    info!(peer = %s.peer_addr()?, "hub connected");
    // The hub pings every few seconds.
    s.set_read_timeout(Some(Duration::from_secs(30)))?;
    let (tx, rx) = sync_channel::<Vec<u8>>(512);
    let mut w = s.try_clone()?;
    w.set_write_timeout(Some(Duration::from_secs(10)))?;
    std::thread::spawn(move || {
        for b in rx {
            if w.write_all(&b).is_err() {
                break;
            }
        }
        let _ = w.shutdown(std::net::Shutdown::Both);
    });
    engine.send(Command::Connect(id, tx))?;
    loop {
        if let Frame::Control(j) = read_frame(&mut s, 64 * 1024)? {
            match serde_json::from_slice(&j) {
                Ok(m) => engine.send(Command::Message(id, m))?,
                Err(e) => warn!("ignoring message: {e}"),
            }
        }
    }
}
