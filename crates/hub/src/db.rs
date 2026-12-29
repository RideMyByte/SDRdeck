//! SQLite storage.
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

/// One connection behind a mutex. Statements are short; long exports page through the data.
#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

/// Append only: never change a migration that has been released.
const MIGRATIONS: &[&str] = &["
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL, password TEXT NOT NULL);
CREATE TABLE sessions (token TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE events (
  id INTEGER PRIMARY KEY, time INTEGER NOT NULL, category TEXT NOT NULL, decoder TEXT NOT NULL,
  freq REAL, source TEXT, name TEXT, lat REAL, lon REAL, alt REAL, snr REAL,
  valid INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX events_time ON events(time);
CREATE INDEX events_source ON events(source, time);
CREATE TABLE bookmarks (id INTEGER PRIMARY KEY, name TEXT NOT NULL, freq REAL NOT NULL, mode TEXT NOT NULL, note TEXT NOT NULL DEFAULT '');
", "
CREATE TABLE plans (id INTEGER PRIMARY KEY, name TEXT NOT NULL, freq REAL NOT NULL, mode TEXT NOT NULL, start INTEGER NOT NULL, minutes INTEGER NOT NULL, repeat TEXT NOT NULL);
CREATE TABLE recordings (id INTEGER PRIMARY KEY, name TEXT NOT NULL, freq REAL NOT NULL, mode TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, status TEXT NOT NULL);
", "
CREATE TABLE calls (
  call TEXT PRIMARY KEY, first INTEGER NOT NULL, last INTEGER NOT NULL, count INTEGER NOT NULL, freq REAL, mode TEXT, locator TEXT,
  peer TEXT, peer_time INTEGER, name TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '');
CREATE INDEX calls_last ON calls(last);
CREATE TABLE call_activity (
  call TEXT NOT NULL REFERENCES calls(call) ON DELETE CASCADE, khz INTEGER NOT NULL, mode TEXT NOT NULL,
  first INTEGER NOT NULL, last INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (call, khz, mode)) WITHOUT ROWID;
CREATE INDEX call_activity_khz ON call_activity(khz);
", "
-- Position received from the station itself. What directories say stays apart in `people`.
ALTER TABLE calls ADD COLUMN lat REAL;
ALTER TABLE calls ADD COLUMN lon REAL;
CREATE TABLE people (id INTEGER PRIMARY KEY, call TEXT NOT NULL, name TEXT NOT NULL, city TEXT NOT NULL, region TEXT NOT NULL, country TEXT NOT NULL, lat REAL, lon REAL);
CREATE INDEX people_call ON people(call);
CREATE TABLE schedule (khz REAL NOT NULL, start INTEGER NOT NULL, stop INTEGER NOT NULL, days TEXT NOT NULL, country TEXT NOT NULL, station TEXT NOT NULL, language TEXT NOT NULL, target TEXT NOT NULL, remarks TEXT NOT NULL);
CREATE INDEX schedule_khz ON schedule(khz);
CREATE TABLE radio (khz INTEGER PRIMARY KEY, pi TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL);
", "
CREATE TABLE stations (source TEXT NOT NULL, freq REAL NOT NULL, name TEXT NOT NULL, system TEXT NOT NULL, place TEXT NOT NULL, access TEXT NOT NULL, input REAL, lat REAL NOT NULL, lon REAL NOT NULL);
CREATE INDEX stations_freq ON stations(freq);
", "
CREATE TABLE nodes (net TEXT NOT NULL, id TEXT NOT NULL, name TEXT, short TEXT, role TEXT, lat REAL, lon REAL, alt REAL, info TEXT, hops INTEGER, snr REAL, freq REAL, first INTEGER NOT NULL, last INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (net, id));
CREATE INDEX events_message ON events(id) WHERE json_extract(data,'$.message') IS NOT NULL;
", "
CREATE TABLE receptions (id INTEGER PRIMARY KEY, recording INTEGER NOT NULL, satellite INTEGER NOT NULL, name TEXT NOT NULL, start INTEGER NOT NULL, antenna TEXT, elevation REAL NOT NULL, best REAL NOT NULL, locked INTEGER NOT NULL, picture INTEGER NOT NULL, curve TEXT NOT NULL);
CREATE INDEX receptions_start ON receptions(start);
", "
-- Whether a decoder ever received something. No contents, so it also covers what is not stored.
CREATE TABLE decoder_use (decoder TEXT PRIMARY KEY, first INTEGER, last INTEGER, count INTEGER NOT NULL DEFAULT 0, freq REAL, minutes INTEGER NOT NULL DEFAULT 0, quiet INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
INSERT INTO decoder_use(decoder,first,last,count) SELECT decoder,min(time),max(time),count(*) FROM events WHERE valid=1 GROUP BY decoder;
", "
-- Power in kW (ERP), height of the mast and of the ground in metres, RDS code, remarks and where they come from.
ALTER TABLE stations ADD COLUMN power REAL;
ALTER TABLE stations ADD COLUMN height REAL;
ALTER TABLE stations ADD COLUMN ground REAL;
ALTER TABLE stations ADD COLUMN pi TEXT NOT NULL DEFAULT '';
ALTER TABLE stations ADD COLUMN info TEXT NOT NULL DEFAULT '';
ALTER TABLE stations ADD COLUMN link TEXT NOT NULL DEFAULT '';
", "
-- Never deleted automatically.
ALTER TABLE recordings ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
", "
-- When an account last signed in and last had the page open, for the administrators.
ALTER TABLE users ADD COLUMN signed_in INTEGER;
ALTER TABLE users ADD COLUMN seen INTEGER;
UPDATE users SET signed_in=(SELECT max(expires)-5184000000 FROM sessions WHERE sessions.user=users.id);
", "
-- Minutes between the runs of a plan that comes back all day.
ALTER TABLE plans ADD COLUMN every INTEGER NOT NULL DEFAULT 0;
", "
-- Where aircraft and ships were, for the timeline of the map, when their messages are not stored.
CREATE TABLE trails (time INTEGER NOT NULL, category TEXT NOT NULL, decoder TEXT NOT NULL, freq REAL, source TEXT NOT NULL, name TEXT, lat REAL NOT NULL, lon REAL NOT NULL, alt REAL, course REAL, speed REAL);
CREATE INDEX trails_time ON trails(time);
", "
-- The satellite sent a carrier instead of data.
ALTER TABLE receptions ADD COLUMN carrier INTEGER NOT NULL DEFAULT 0;
", "
-- What an account has learned for the amateur radio exam: questions, steps of lessons, exercises with the receiver.
CREATE TABLE learned (user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, item TEXT NOT NULL, state TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (user, item)) WITHOUT ROWID;
", "
-- The weather by sensors around the station, one line per sensor and ten minutes. Stays when the log is cleared.
CREATE TABLE measured (time INTEGER NOT NULL, source TEXT NOT NULL, decoder TEXT NOT NULL, freq REAL NOT NULL, n INTEGER NOT NULL, bad INTEGER NOT NULL, temp REAL, hum REAL, wind REAL, gust REAL, dir REAL, rain REAL, press REAL, light REAL, uv REAL, low_battery INTEGER NOT NULL, lat REAL, lon REAL, PRIMARY KEY (time, source)) WITHOUT ROWID;
"];

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let c = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        // WAL with NORMAL keeps the number of SD card writes low and survives power loss.
        c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        Self::init(c)
    }
    pub fn memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }
    fn init(mut c: Connection) -> Result<Self> {
        c.pragma_update(None, "foreign_keys", true)?;
        let have: usize = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        anyhow::ensure!(have <= MIGRATIONS.len(), "the database was written by a newer version");
        for (i, m) in MIGRATIONS.iter().enumerate().skip(have) {
            let t = c.transaction()?;
            t.execute_batch(m)?;
            t.pragma_update(None, "user_version", i + 1)?;
            t.commit()?;
        }
        Ok(Self(Arc::new(Mutex::new(c))))
    }
    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn get<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        let s: Option<String> =
            self.conn().query_row("SELECT value FROM settings WHERE key=?", [key], |r| r.get(0)).optional().ok()?;
        serde_json::from_str(&s?).ok()
    }
    pub fn set<T: Serialize>(&self, key: &str, v: &T) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2",
            params![key, serde_json::to_string(v)?],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_round_trip() {
        let d = Db::memory().unwrap();
        assert_eq!(d.get::<u32>("x"), None);
        d.set("x", &1u32).unwrap();
        d.set("x", &2u32).unwrap();
        assert_eq!(d.get::<u32>("x"), Some(2));
    }
}
