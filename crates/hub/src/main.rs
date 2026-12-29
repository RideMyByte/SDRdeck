use anyhow::{Context, Result};
use clap::Parser;
use sdrdeck_hub::{auth, db, decoder, edge, events, planner, reference, signals, web, App};
use std::path::PathBuf;
use std::sync::Arc;

/// SDRdeck hub: demodulation, decoding, storage and the web interface.
#[derive(Parser)]
#[command(version)]
struct Args {
    #[arg(long, env = "SDRDECK_LISTEN", default_value = "127.0.0.1:8080")]
    listen: String,
    /// Where feeder programs (Flightradar24 and others) fetch aircraft messages, once this is switched on.
    #[arg(long, env = "SDRDECK_BEAST_LISTEN", default_value = "127.0.0.1:30005")]
    beast_listen: String,
    /// Directory for the database and recordings.
    #[arg(long, env = "SDRDECK_DATA", default_value = "data")]
    data: PathBuf,
    /// Directory with the built web interface.
    #[arg(long, env = "SDRDECK_WEB", default_value = "web/dist")]
    web: PathBuf,
    /// Directory with decoder manifests.
    #[arg(long, env = "SDRDECK_PLUGINS", default_value = "plugins")]
    plugins: PathBuf,
    /// Second address, for everybody: the simple view without any account. Off unless set.
    #[arg(long, env = "SDRDECK_PUBLIC_LISTEN")]
    public_listen: Option<String>,
    /// Name shown there instead of the name of the station.
    #[arg(long, env = "SDRDECK_PUBLIC_NAME")]
    public_name: Option<String>,
    /// Address of the edge service.
    #[arg(long, env = "SDRDECK_EDGE", default_value = "127.0.0.1:7373")]
    edge: String,
    /// Shared secret of the edge.
    #[arg(long, env = "SDRDECK_EDGE_SECRET", hide_env_values = true)]
    secret: String,
    /// The edge that is started for additional receivers at this computer; usually it lies next to this program.
    #[arg(long, env = "SDRDECK_EDGE_PROGRAM")]
    edge_program: Option<PathBuf>,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
    let a = Args::parse();
    std::fs::create_dir_all(&a.data).with_context(|| format!("creating {}", a.data.display()))?;
    let db = db::Db::open(&a.data.join("sdrdeck.db"))?;
    sdrdeck_hub::calls::backfill(&db)?;
    let _ = decoder::runner::PICTURES.set(std::path::absolute(a.data.join("pictures"))?);
    let _ = sdrdeck_hub::mesh::KEYS.set(std::path::absolute(a.data.join("mesh.keys"))?);
    sdrdeck_hub::mesh::write_keys(&sdrdeck_hub::station::Settings::load(&db).mesh_channels)?;
    if let Err(e) = sdrdeck_hub::meshlog::open(&a.data.join("mesh.db")) {
        tracing::warn!("no statistics of the LoRa networks: {e:#}");
    }
    let events = events::Events::new(db.clone());
    let receivers = sdrdeck_hub::receivers::Receivers::new(a.secret.clone(), a.edge_program.or_else(sdrdeck_hub::receivers::program));
    receivers.apply(&sdrdeck_hub::station::Settings::load(&db));
    let edge = edge::EdgeLink::start(a.edge, a.secret, db.clone());
    let auth = auth::Auth::new(db.clone())?;
    let decoders = decoder::Decoders::start(&a.plugins, &a.data.join("plugins"), edge.clone(), receivers.clone(), events.clone(), db.clone())?;
    // A recording that was cut off by a restart or power failure.
    db.conn().execute("UPDATE recordings SET status='interrupted' WHERE status='running'", [])?;
    let planner = planner::Planner::new(&a.data, &a.plugins, db.clone())?;
    let app = Arc::new(App { planner, compare: Default::default(), balloons: Default::default(), probe: Default::default(), db, edge, receivers, events, auth, decoders, signals: Default::default(), listeners: Default::default(), reference: Default::default(), mqtt_error: Default::default(), survey_left: Default::default() });
    planner::start(app.clone());
    sdrdeck_hub::alert::start(app.clone());
    sdrdeck_hub::check::start(app.clone());
    sdrdeck_hub::backup::start(app.clone(), a.data.join("backups"));
    sdrdeck_hub::clock::start(app.clone());
    reference::start(app.clone(), a.web.clone(), a.plugins.clone());
    let _ = app.signals.set(signals::start(app.clone()));
    sdrdeck_hub::survey::start(app.clone());
    sdrdeck_hub::satmap::start(app.clone());
    sdrdeck_hub::outdoor::start(app.clone());
    sdrdeck_hub::infos::start(&app);
    sdrdeck_hub::rounds::start(app.clone());
    sdrdeck_hub::meshshare::start(app.clone(), std::path::absolute(&a.data)?, a.plugins.clone());
    sdrdeck_hub::feed::start(app.clone(), a.beast_listen, std::path::absolute(&a.data)?, a.plugins.clone());
    let l = tokio::net::TcpListener::bind(&a.listen).await.with_context(|| format!("listening on {}", a.listen))?;
    tracing::info!("web interface on http://{}", l.local_addr()?);
    if let Some(code) = app.auth.setup_code() {
        tracing::info!("first start: open the web interface and enter setup code {code}");
    }
    if let Some(at) = a.public_listen.filter(|v| !v.is_empty()) {
        let l = tokio::net::TcpListener::bind(&at).await.with_context(|| format!("listening on {at}"))?;
        tracing::info!("public entrance on http://{}", l.local_addr()?);
        let r = web::public::router(app.clone(), &a.web, a.public_name.filter(|v| !v.is_empty()));
        tokio::spawn(async move { axum::serve(l, r).await });
    }
    axum::serve(l, web::router(app, &a.web).into_make_service_with_connect_info::<std::net::SocketAddr>())
        .with_graceful_shutdown(async {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal handler");
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
            // Open WebSockets would delay a graceful stop for ever.
            tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                std::process::exit(0);
            });
        })
        .await?;
    Ok(())
}
