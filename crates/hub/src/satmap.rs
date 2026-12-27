//! Pictures of weather satellites on the map. The helper works out where on Earth they belong; here it is
//! started for new recordings, and the last passes are put together to one picture of Europe.
use crate::{now_ms, App, Shared};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The picture of Europe shows the passes of one day.
const DAY_MS: i64 = 86_400_000;
const LAYERS: [&str; 2] = ["color", "clouds"];

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Layer {
    file: String,
    /// South-west and north-east corner.
    bounds: [[f64; 2]; 2],
}
/// Written by the helper into the folder of a recording.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Map {
    time: i64,
    layers: BTreeMap<String, Layer>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Pass {
    pub recording: i64,
    pub name: String,
    /// The middle of the picture.
    pub time: i64,
    /// Corners of every picture there is.
    pub layers: BTreeMap<String, [[f64; 2]; 2]>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Part {
    /// When the pictures it consists of were taken, the oldest first.
    pub times: Vec<i64>,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct Maps {
    /// Newest first.
    pub passes: Vec<Pass>,
    pub europe: BTreeMap<String, Part>,
}

/// The first and every further attempt to decode have folders of their own.
fn source(dir: &Path) -> Option<PathBuf> {
    [dir.to_path_buf(), dir.join("again-1"), dir.join("again-2")].into_iter().find(|d| d.join("MSU-MR/product.cbor").is_file())
}
fn map(dir: &Path) -> Option<(PathBuf, Map)> {
    let d = source(dir)?;
    let m: Map = serde_json::from_slice(&std::fs::read(d.join("map.json")).ok()?).ok()?;
    Some((d, m))
}
fn folder(app: &App) -> PathBuf {
    app.planner.dir.join("satmap")
}
fn recordings(app: &App) -> Result<Vec<(i64, String)>> {
    let c = app.db.conn();
    let mut s = c.prepare("SELECT id,name FROM recordings WHERE status!='running' ORDER BY start DESC")?;
    let v = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    Ok(v)
}

pub fn list(app: &App) -> Result<Maps> {
    let mut passes: Vec<Pass> = recordings(app)?.into_iter().filter_map(|(id, name)| {
        let (_, m) = map(&app.planner.folder(id))?;
        (!m.layers.is_empty()).then(|| Pass { recording: id, name, time: m.time, layers: m.layers.into_iter().map(|(k, l)| (k, l.bounds)).collect() })
    }).collect();
    passes.sort_by_key(|p| -p.time);
    let europe = std::fs::read(folder(app).join("europe.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    Ok(Maps { passes, europe })
}
/// The picture of a pass, or of Europe without a recording.
pub fn file(app: &App, recording: Option<i64>, layer: &str) -> Option<PathBuf> {
    let layer = LAYERS.iter().find(|l| **l == layer)?;
    let p = match recording {
        Some(id) => source(&app.planner.folder(id))?.join(format!("map-{layer}.webp")),
        None => folder(app).join(format!("europe-{layer}.jpg")),
    };
    p.is_file().then_some(p)
}

/// Runs at the lowest priority: it takes half a minute of computing, and nobody is waiting for it.
async fn helper(app: &App, args: Vec<PathBuf>, europe: bool) -> Result<()> {
    let mut c = tokio::process::Command::new("nice");
    c.args(["-n", "15", "python3"]).arg(app.planner.plugins.join("helpers/satmap.py"));
    if europe {
        c.arg("--europe");
    }
    let o = tokio::time::timeout(Duration::from_secs(900), c.args(args).kill_on_drop(true).output()).await.context("took too long")??;
    if !o.status.success() {
        bail!("{}", String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("the helper failed"));
    }
    Ok(())
}
/// Passes for the picture of Europe: everything from the day before the newest.
fn recent(passes: &[Pass]) -> Vec<&Pass> {
    let newest = passes.iter().map(|p| p.time).max().unwrap_or(0);
    passes.iter().filter(|p| newest - p.time < DAY_MS).collect()
}

/// What failed since the start. The helper itself notes pictures that cannot be used; what is remembered here had
/// other reasons, such as a missing library or too little memory, and gets another chance after a restart.
#[derive(Default)]
struct Failed {
    recordings: HashSet<i64>,
    europe: Vec<i64>,
}

async fn update(app: &App, failed: &mut Failed) -> Result<()> {
    for (id, name) in recordings(app)? {
        let Some(d) = source(&app.planner.folder(id)) else { continue };
        // SatDump may still be writing.
        let fresh = d.join("MSU-MR/product.cbor").metadata()?.modified()?.elapsed().is_ok_and(|t| t < Duration::from_secs(60));
        if fresh || failed.recordings.contains(&id) || d.join("map.json").exists() {
            continue;
        }
        if let Err(e) = helper(app, vec![d.clone()], false).await {
            tracing::warn!("map of '{name}': {e:#}");
            failed.recordings.insert(id);
        }
    }
    let passes = list(app)?.passes;
    let v = recent(&passes);
    if v.is_empty() {
        return Ok(());
    }
    let (to, ids) = (folder(app), v.iter().map(|p| p.recording).collect::<Vec<_>>());
    let state = to.join("used.json");
    if std::fs::read(&state).ok().and_then(|b| serde_json::from_slice::<Vec<i64>>(&b).ok()).is_some_and(|old| old == ids) || failed.europe == ids {
        return Ok(());
    }
    std::fs::create_dir_all(&to)?;
    let args = std::iter::once(to.clone()).chain(ids.iter().filter_map(|id| source(&app.planner.folder(*id)))).collect();
    if let Err(e) = helper(app, args, true).await {
        failed.europe = ids;
        return Err(e);
    }
    std::fs::write(&state, serde_json::to_vec(&ids)?)?;
    Ok(())
}

pub fn start(app: Shared) {
    tokio::spawn(async move {
        let mut failed = Failed::default();
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let begin = now_ms();
            if let Err(e) = update(&app, &mut failed).await {
                tracing::warn!("satellite pictures on the map: {e:#}");
            } else if now_ms() - begin > 5000 {
                tracing::info!("satellite pictures put on the map");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn europe_shows_one_day() {
        let p = |recording, time| Pass { recording, name: String::new(), time, layers: Default::default() };
        let v = [p(3, 2 * DAY_MS), p(2, DAY_MS + 1), p(1, DAY_MS)];
        assert_eq!(recent(&v).iter().map(|p| p.recording).collect::<Vec<_>>(), [3, 2]);
        assert!(recent(&[]).is_empty());
    }
    #[test]
    fn later_attempts_are_found() {
        let d = std::env::temp_dir().join(format!("sdrdeck-satmap-{}", std::process::id()));
        std::fs::create_dir_all(d.join("again-1/MSU-MR")).unwrap();
        assert!(source(&d).is_none());
        std::fs::write(d.join("again-1/MSU-MR/product.cbor"), "x").unwrap();
        assert_eq!(source(&d), Some(d.join("again-1")));
        assert!(map(&d).is_none(), "not on the map yet");
        std::fs::write(d.join("again-1/map.json"), r#"{"version":1,"time":5,"layers":{"clouds":{"file":"map-clouds.webp","bounds":[[40.0,-5.0],[60.0,20.0]]}}}"#).unwrap();
        assert_eq!(map(&d).unwrap().1.layers["clouds"].bounds[1], [60.0, 20.0]);
        std::fs::write(d.join("again-1/map.json"), "{}").unwrap();
        assert!(map(&d).unwrap().1.layers.is_empty(), "a failed one is not tried again");
        std::fs::remove_dir_all(d).unwrap();
    }
}
