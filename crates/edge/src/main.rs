use anyhow::{bail, Result};
use clap::Parser;
use sdrdeck_edge::{engine, server, source};
use sdrdeck_proto::Tuning;

/// SDRdeck edge: owns the SDR and serves spectra and channels to the hub.
#[derive(Parser)]
#[command(version)]
struct Args {
    /// Address to listen on.
    #[arg(long, env = "SDRDECK_EDGE_LISTEN", default_value = "127.0.0.1:7373")]
    listen: String,
    /// Shared secret; the hub must use the same one.
    #[arg(long, env = "SDRDECK_EDGE_SECRET", hide_env_values = true)]
    secret: Option<String>,
    /// Name shown in the hub.
    #[arg(long, env = "SDRDECK_EDGE_NAME", default_value = "edge")]
    name: String,
    /// `sim`, `file:PATH?rate=250000&center=7100000&format=cf32|cs16` or `soapy:driver=...`.
    #[arg(long, env = "SDRDECK_SOURCE", default_value = "sim")]
    source: String,
    #[arg(long, env = "SDRDECK_CENTER", default_value_t = 98_000_000.0)]
    center: f64,
    #[arg(long, env = "SDRDECK_RATE", default_value_t = 2_000_000)]
    rate: u32,
    /// List SoapySDR devices and exit.
    #[arg(long)]
    list: bool,
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let a = Args::parse();
    if a.list {
        for d in source::list()? {
            println!("{d}");
        }
        return Ok(());
    }
    let Some(secret) = a.secret.filter(|s| s.len() >= 16) else {
        bail!("set SDRDECK_EDGE_SECRET to a random string of at least 16 characters");
    };
    let tuning = Tuning { center: Some(a.center), rate: Some(a.rate), ..Default::default() };
    let engine = engine::start(a.source, tuning);
    server::run(&a.listen, &a.name, &secret, engine)
}
