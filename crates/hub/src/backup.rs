//! Daily copies of the database. To go back to one: stop the hub, put the copy in the place of
//! `sdrdeck.db`, remove `sdrdeck.db-wal` and `sdrdeck.db-shm`, start it.
use crate::{db::Db, now_ms, station::Settings, Shared};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

static DIR: OnceLock<PathBuf> = OnceLock::new();
const DAY_MS: i64 = 86_400_000;

fn files(dir: &Path) -> Vec<(String, u64)> {
    let mut v: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|f| Some((f.file_name().into_string().ok()?, f.metadata().ok()?.len())))
        .filter(|(n, _)| n.strip_prefix("sdrdeck-").and_then(|n| n.strip_suffix(".db")).is_some_and(|n| n.parse::<i64>().is_ok()))
        .collect();
    v.sort();
    v.reverse();
    v
}
fn time(name: &str) -> i64 {
    name.trim_start_matches("sdrdeck-").trim_end_matches(".db").parse().unwrap_or(0)
}
pub fn list() -> Vec<Value> {
    DIR.get().map(|d| files(d)).unwrap_or_default().into_iter().map(|(n, b)| json!({"name": n, "time": time(&n), "bytes": b})).collect()
}
fn write(db: &Db, dir: &Path, now: i64, keep: usize) -> Result<String> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    let name = format!("sdrdeck-{now}.db");
    let tmp = dir.join("unfinished");
    let _ = std::fs::remove_file(&tmp);
    // Into a new file without free pages; readers and writers only wait while it runs.
    db.conn().execute("VACUUM INTO ?", [tmp.to_str().context("the path is not valid text")?])?;
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    std::fs::rename(&tmp, dir.join(&name))?;
    for (old, _) in files(dir).into_iter().skip(keep.max(1)) {
        std::fs::remove_file(dir.join(old))?;
    }
    Ok(name)
}
pub fn make(db: &Db) -> Result<String> {
    write(db, DIR.get().context("no place for copies")?, now_ms(), Settings::load(db).backups as usize)
}
pub fn start(app: Shared, dir: PathBuf) {
    let _ = DIR.set(dir);
    tokio::spawn(async move {
        loop {
            // Not in the first minutes, when everything starts.
            tokio::time::sleep(Duration::from_secs(900)).await;
            let last = DIR.get().and_then(|d| files(d).first().map(|f| time(&f.0))).unwrap_or(0);
            if Settings::load(&app.db).backups == 0 || now_ms() - last < DAY_MS {
                continue;
            }
            let db = app.db.clone();
            match tokio::task::spawn_blocking(move || make(&db)).await {
                Ok(Err(e)) => tracing::warn!("copy of the database: {e:#}"),
                Err(e) => tracing::warn!("copy of the database: {e}"),
                _ => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_are_complete_and_limited() {
        let dir = std::env::temp_dir().join(format!("sdrdeck-backup-{}", std::process::id()));
        let db = Db::memory().unwrap();
        db.set("x", &42).unwrap();
        for t in 1..=4 {
            write(&db, &dir, t, 2).unwrap();
        }
        assert_eq!(files(&dir).iter().map(|f| time(&f.0)).collect::<Vec<_>>(), [4, 3]);
        assert_eq!(Db::open(&dir.join("sdrdeck-4.db")).unwrap().get::<i32>("x"), Some(42));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
