//! A shelf for what should be at hand without internet: saved web pages, pictures and manuals. Everybody with an
//! account may read it, administrators fill it. Every entry has a folder of its own with its description.
use crate::{now_ms, App, Shared};
use anyhow::{bail, ensure, Context, Result};
use axum::body::Body;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

/// One file, and everything together.
const MOST: u64 = 100 << 20;
const ALL: u64 = 4 << 30;
/// Only one page is fetched at a time.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Page,
    Picture,
    Pdf,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Info {
    pub id: i64,
    pub kind: Kind,
    pub title: String,
    #[serde(default)]
    pub note: String,
    /// Where a page was saved from.
    pub url: Option<String>,
    /// When the content was stored.
    pub time: i64,
    pub bytes: u64,
    /// Media type of the file.
    pub mime: String,
    /// Being fetched.
    #[serde(default)]
    pub working: bool,
    /// Why it could not be fetched. What was there before is kept.
    #[serde(default)]
    pub error: Option<String>,
    /// Pictures and styles of a page that could not be had.
    #[serde(default)]
    pub missing: u32,
}

fn shelf(app: &App) -> PathBuf {
    app.planner.dir.join("infos")
}
fn load(dir: &Path) -> Option<Info> {
    serde_json::from_slice(&std::fs::read(dir.join("info.json")).ok()?).ok()
}
fn store(shelf: &Path, i: &Info) -> Result<()> {
    let d = shelf.join(i.id.to_string());
    // An entry that was deleted in the meantime stays deleted.
    let tmp = d.join("info.tmp");
    std::fs::write(&tmp, serde_json::to_vec(i)?)?;
    Ok(std::fs::rename(tmp, d.join("info.json"))?)
}
fn all(shelf: &Path) -> Vec<Info> {
    let mut v: Vec<Info> = std::fs::read_dir(shelf).into_iter().flatten().flatten().filter_map(|e| load(&e.path())).collect();
    v.sort_by_key(|i| -i.id);
    v
}
pub fn list(app: &App) -> Vec<Info> {
    all(&shelf(app))
}
/// The file of an entry, if it has one by now.
pub fn file(app: &App, id: i64) -> Option<(Info, PathBuf)> {
    let d = shelf(app).join(id.to_string());
    let f = d.join("file");
    f.is_file().then(|| load(&d)).flatten().map(|i| (i, f))
}
fn tidy(s: &str, most: usize) -> String {
    s.chars().filter(|c| !c.is_control() || *c == '\n').take(most).collect::<String>().trim().to_string()
}
/// A new folder; the time is the number, so that the newest is the highest.
fn new_folder(shelf: &Path) -> Result<(i64, PathBuf)> {
    std::fs::create_dir_all(shelf)?;
    let mut id = now_ms();
    loop {
        let d = shelf.join(id.to_string());
        match std::fs::create_dir(&d) {
            Ok(()) => return Ok((id, d)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => id += 1,
            Err(e) => return Err(e.into()),
        }
    }
}
/// What a file is by its first bytes; its name says nothing certain. Everything else could be anything and is refused.
fn recognise(start: &[u8]) -> Option<(Kind, &'static str)> {
    let text = String::from_utf8_lossy(&start[..start.len().min(1024)]).trim_start_matches('\u{feff}').trim_start().to_ascii_lowercase();
    Some(match start {
        s if s.starts_with(b"%PDF-") => (Kind::Pdf, "application/pdf"),
        s if s.starts_with(b"\x89PNG\r\n") => (Kind::Picture, "image/png"),
        s if s.starts_with(b"\xff\xd8\xff") => (Kind::Picture, "image/jpeg"),
        s if s.starts_with(b"GIF8") => (Kind::Picture, "image/gif"),
        s if s.len() > 12 && s.starts_with(b"RIFF") && &s[8..12] == b"WEBP" => (Kind::Picture, "image/webp"),
        _ if text.starts_with("<!doctype html") || text.starts_with("<html") || text.starts_with("<!--") && text.contains("<html") => (Kind::Page, "text/html; charset=utf-8"),
        _ => return None,
    })
}

/// Shown in the browser, and saved under its title.
pub fn disposition(i: &Info) -> String {
    let end = match i.mime.split(';').next().unwrap_or_default() {
        "application/pdf" => "pdf",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "html",
    };
    let name: String = i.title.replace(['/', '\\', '\n'], "-").bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    format!("inline; filename*=UTF-8''{name}.{end}")
}

/// Takes a file as it arrives, without holding it in memory.
pub async fn upload(app: &App, name: &str, body: Body) -> Result<Info> {
    let shelf = shelf(app);
    let used: u64 = all(&shelf).iter().map(|i| i.bytes).sum();
    let (id, dir) = new_folder(&shelf)?;
    let r = async {
        let mut f = tokio::fs::File::create(dir.join("file")).await?;
        let (mut bytes, mut start, mut s) = (0u64, Vec::new(), body.into_data_stream());
        while let Some(b) = s.next().await {
            let b = b.context("the upload was interrupted")?;
            bytes += b.len() as u64;
            ensure!(bytes <= MOST, "the file is larger than {} MB", MOST >> 20);
            ensure!(used + bytes <= ALL, "there is no more room; delete something first");
            if start.len() < 1024 {
                start.extend_from_slice(&b[..b.len().min(1024)]);
            }
            f.write_all(&b).await?;
        }
        f.flush().await?;
        let Some((kind, mime)) = recognise(&start) else { bail!("only PDF, PNG, JPEG, WebP, GIF and HTML files can be stored") };
        let title = tidy(name.rsplit_once('.').map_or(name, |n| n.0), 200);
        let i = Info { id, kind, title: if title.is_empty() { "?".into() } else { title }, note: String::new(), url: None, time: now_ms(), bytes, mime: mime.into(), working: false, error: None, missing: 0 };
        store(&shelf, &i)?;
        Ok(i)
    };
    let r = r.await;
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    r
}

#[derive(Deserialize)]
struct Saved {
    kind: Kind,
    title: String,
    url: String,
    missing: u32,
}
/// Saves a page in the background; the entry is there at once.
pub fn save_page(app: &Shared, url: &str) -> Result<Info> {
    let url = url.trim();
    let url = if url.contains("://") { url.to_string() } else { format!("https://{url}") };
    ensure!(url.len() < 2000 && (url.starts_with("https://") || url.starts_with("http://")) && !url.chars().any(|c| c.is_control() || c.is_whitespace()), "this is not the address of a web page");
    let shelf = shelf(app);
    ensure!(all(&shelf).iter().map(|i| i.bytes).sum::<u64>() < ALL, "there is no more room; delete something first");
    let (id, _) = new_folder(&shelf)?;
    let i = Info { id, kind: Kind::Page, title: url.split_once("://").map_or("", |u| u.1).trim_end_matches('/').into(), note: String::new(), url: Some(url), time: now_ms(), bytes: 0, mime: "text/html; charset=utf-8".into(), working: true, error: None, missing: 0 };
    store(&shelf, &i)?;
    fetch(app.clone(), i.clone(), true);
    Ok(i)
}
/// Fetches a page again. The old copy stays until the new one is complete.
pub fn renew(app: &Shared, id: i64) -> Result<()> {
    let mut i = load(&shelf(app).join(id.to_string())).context("not found")?;
    ensure!(i.url.is_some(), "only saved web pages can be renewed");
    if !i.working {
        (i.working, i.error) = (true, None);
        store(&shelf(app), &i)?;
        // The title may have been changed by hand.
        fetch(app.clone(), i.clone(), i.bytes == 0);
    }
    Ok(())
}
fn fetch(app: Shared, i: Info, title: bool) {
    tokio::spawn(async move {
        let _one = ONE.lock().await;
        let (shelf, helper) = (shelf(&app), app.planner.plugins.join("helpers/savepage.py"));
        let dir = shelf.join(i.id.to_string());
        let tmp = dir.join("file.tmp");
        let run = async {
            // The address is an argument of its own and begins with http, so it cannot be taken for an option.
            let c = tokio::process::Command::new("nice").args(["-n", "10", "python3"]).arg(helper).arg(i.url.as_deref().unwrap_or_default()).arg(&tmp).kill_on_drop(true).output();
            let o = tokio::time::timeout(Duration::from_secs(240), c).await.context("the page took too long")??;
            ensure!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("the page could not be saved"));
            let s: Saved = serde_json::from_slice(&o.stdout)?;
            let bytes = std::fs::metadata(&tmp)?.len();
            std::fs::rename(&tmp, dir.join("file"))?;
            anyhow::Ok((s, bytes))
        };
        let r = run.await;
        let _ = std::fs::remove_file(&tmp);
        // Read again, because it may have been renamed or deleted meanwhile.
        let Some(mut now) = load(&dir) else { return };
        now.working = false;
        match r {
            Ok((s, bytes)) => {
                let named = tidy(&s.title, 200);
                if title && !named.is_empty() && now.title == i.title {
                    now.title = named;
                }
                (now.kind, now.url, now.bytes, now.missing, now.time, now.error) = (s.kind, Some(s.url), bytes, s.missing, now_ms(), None);
                now.mime = if s.kind == Kind::Pdf { "application/pdf" } else { "text/html; charset=utf-8" }.into();
            }
            Err(e) => now.error = Some(tidy(&format!("{e:#}"), 300)),
        }
        if let Err(e) = store(&shelf, &now) {
            tracing::warn!("saved page: {e:#}");
        }
    });
}
pub fn describe(app: &App, id: i64, title: &str, note: &str) -> Result<()> {
    let mut i = load(&shelf(app).join(id.to_string())).context("not found")?;
    let title = tidy(title, 200);
    ensure!(!title.is_empty(), "a title is needed");
    (i.title, i.note) = (title, tidy(note, 2000));
    store(&shelf(app), &i)
}
pub fn remove(app: &App, id: i64) -> Result<()> {
    let d = shelf(app).join(id.to_string());
    ensure!(d.join("info.json").is_file(), "not found");
    Ok(std::fs::remove_dir_all(d)?)
}
/// What was being fetched when the hub stopped will not come any more, and an upload without a description broke off.
pub fn start(app: &App) {
    let shelf = shelf(app);
    for e in std::fs::read_dir(&shelf).into_iter().flatten().flatten() {
        match load(&e.path()) {
            Some(mut i) if i.working => {
                (i.working, i.error) = (false, Some("interrupted".into()));
                let _ = store(&shelf, &i);
            }
            None if e.file_name().to_string_lossy().parse::<i64>().is_ok() => drop(std::fs::remove_dir_all(e.path())),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn files_are_known_by_their_content() {
        let k = |s: &[u8]| recognise(s).map(|r| r.0);
        assert_eq!(k(b"%PDF-1.7 ..."), Some(Kind::Pdf));
        assert_eq!(k(b"\x89PNG\r\n\x1a\n"), Some(Kind::Picture));
        assert_eq!(k(b"RIFF\0\0\0\0WEBPVP8 "), Some(Kind::Picture));
        assert_eq!(k("\u{feff}\n <!DOCTYPE HTML><p>".as_bytes()), Some(Kind::Page));
        assert_eq!(k(b"<!-- saved from url --> <html>"), Some(Kind::Page));
        for bad in [&b"MZ\x90"[..], b"#!/bin/sh", b"<svg onload=x>", b"PK\x03\x04", b"", b"RIFF"] {
            assert_eq!(k(bad), None);
        }
    }
}
