//! A street map of the surroundings on the own disk, so that the map works without internet. A helper cuts it out
//! of the free world map of Protomaps, whose data come from OpenStreetMap; the browser draws it.
use crate::{now_ms, station::Settings, App, Shared};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

/// What can be chosen, in kilometres.
pub const RADII: [u32; 5] = [25, 50, 100, 200, 400];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub km: u32,
    pub lat: f64,
    pub lon: f64,
    /// Finest level inside the area.
    pub detail: u8,
    pub bytes: u64,
    /// Date of the map data, year, month and day without separators.
    pub day: String,
    pub time: i64,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Status {
    pub area: Option<Area>,
    /// Bytes fetched and bytes in all; the total is 0 while it is not known.
    pub progress: Option<(u64, u64)>,
    pub error: Option<String>,
}
#[derive(Default)]
struct Work {
    progress: Option<(u64, u64)>,
    error: Option<String>,
    task: Option<tokio::task::AbortHandle>,
}
static WORK: Mutex<Work> = Mutex::new(Work { progress: None, error: None, task: None });

fn folder(app: &App) -> PathBuf {
    app.planner.dir.join("basemap")
}
pub fn file(app: &App) -> PathBuf {
    folder(app).join("map.pmtiles")
}
pub fn status(app: &App) -> Status {
    let area = std::fs::read(folder(app).join("map.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).filter(|_| file(app).is_file());
    let w = WORK.lock().unwrap();
    Status { area, progress: w.progress, error: w.error.clone() }
}
/// Fetches the area anew; the old map stays until the new one is complete.
pub fn get(app: &Shared, km: u32) -> Result<()> {
    ensure!(RADII.contains(&km), "this radius cannot be chosen");
    let s = Settings::load(&app.db);
    let (lat, lon) = s.lat.zip(s.lon).context("the position of the station is not set")?;
    let mut w = WORK.lock().unwrap();
    ensure!(w.progress.is_none(), "the map is being fetched already");
    (w.progress, w.error) = (Some((0, 0)), None);
    let app = app.clone();
    w.task = Some(tokio::spawn(async move {
        let r = run(&app, km, lat, lon).await;
        let _ = std::fs::remove_file(folder(&app).join("new.pmtiles"));
        let mut w = WORK.lock().unwrap();
        (w.progress, w.error, w.task) = (None, r.err().map(|e| format!("{e:#}")), None);
    }).abort_handle());
    Ok(())
}
async fn run(app: &App, km: u32, lat: f64, lon: f64) -> Result<()> {
    #[derive(Deserialize)]
    struct Line {
        done: Option<u64>,
        total: Option<u64>,
        detail: Option<u8>,
        bytes: Option<u64>,
        day: Option<String>,
    }
    let dir = folder(app);
    std::fs::create_dir_all(&dir)?;
    let new = dir.join("new.pmtiles");
    let mut c = tokio::process::Command::new("nice").args(["-n", "15", "python3"]).arg(app.planner.plugins.join("helpers/basemap.py"))
        .args([lat.to_string(), lon.to_string(), km.to_string()]).arg(&new)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true).spawn()?;
    let (mut lines, mut err) = (BufReader::new(c.stdout.take().context("no output")?).lines(), c.stderr.take().context("no output")?);
    let mut area = None;
    while let Some(l) = lines.next_line().await? {
        let l: Line = serde_json::from_str(&l)?;
        if let (Some(d), Some(t)) = (l.done, l.total) {
            WORK.lock().unwrap().progress = Some((d, t));
        }
        if let (Some(detail), Some(bytes), Some(day)) = (l.detail, l.bytes, l.day) {
            area = Some(Area { km, lat, lon, detail, bytes, day, time: now_ms() });
        }
    }
    let mut said = String::new();
    err.read_to_string(&mut said).await?;
    ensure!(c.wait().await?.success(), "{}", said.lines().last().unwrap_or("the map could not be fetched"));
    let area = area.context("the map is incomplete")?;
    std::fs::rename(&new, file(app))?;
    std::fs::write(dir.join("map.json"), serde_json::to_vec(&area)?)?;
    Ok(())
}
/// Stops fetching, or removes the map if nothing is being fetched.
pub fn remove(app: &App) -> Result<()> {
    let mut w = WORK.lock().unwrap();
    let dir = folder(app);
    if let Some(t) = w.task.take() {
        t.abort();
        w.progress = None;
        for f in ["new.pmtiles", "new.data"] {
            let _ = std::fs::remove_file(dir.join(f));
        }
        return Ok(());
    }
    w.error = None;
    for f in ["map.json", "map.pmtiles"] {
        match std::fs::remove_file(dir.join(f)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }
    Ok(())
}
