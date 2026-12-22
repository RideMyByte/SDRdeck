//! What is known about the members of LoRa networks. Names and places are sent rarely, messages carry only a number.
use crate::db::Db;
use crate::events::Event;
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Shown as the decoder of messages from channels that are not public.
pub const PRIVATE: &str = "mesh-private";
/// A channel whose key the administrator knows.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Channel {
    pub name: String,
    #[serde(default)]
    pub key: String,
}
pub static KEYS: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
/// The decoders read the keys from a file, so that a change works at once and no process list shows them.
pub fn write_keys(v: &[Channel]) -> Result<()> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let Some(path) = KEYS.get() else { return Ok(()) };
    let tmp = path.with_extension("new");
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
    for c in v {
        writeln!(f, "{}={}", c.name.replace(['\n', '='], " "), c.key.replace('\n', ""))?;
    }
    drop(f);
    std::fs::rename(tmp, path)?;
    Ok(())
}

/// Remember the sender and give it the name it told earlier.
pub fn note(db: &Db, e: &mut Event) -> Result<()> {
    let (Some(id), Some(net)) = (e.source.clone(), e.data["net"].as_str().map(String::from)) else { return Ok(()) };
    let c = db.conn();
    // MeshCore signs messages with a name only, which belongs to a node with a key.
    let by_name = net == "meshcore" && e.data["kind"] == "chat";
    let text = |k: &str| e.data[k].as_str().map(String::from);
    if !by_name {
        let values = e.data["values"].as_object().filter(|v| !v.is_empty()).map(|_| e.data["values"].to_string());
        c.prepare_cached(
            "INSERT INTO nodes(net,id,name,short,role,lat,lon,alt,info,hops,snr,freq,first,last,count) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13,1)
             ON CONFLICT(net,id) DO UPDATE SET name=coalesce(?3,name), short=coalesce(?4,short), role=coalesce(?5,role), lat=coalesce(?6,lat), lon=coalesce(?7,lon), alt=coalesce(?8,alt),
             info=coalesce(?9,info), hops=coalesce(?10,hops), snr=coalesce(?11,snr), freq=?12, last=max(last,?13), count=count+1",
        )?
        .execute(params![net, id, e.name, text("short"), text("role"), e.lat, e.lon, e.alt, values, e.data["hops"].as_i64(), e.snr, e.freq, e.time])?;
    }
    if e.name.is_none() {
        e.name = c.prepare_cached("SELECT name FROM nodes WHERE net=? AND id=?")?.query_row([&net, &id], |r| r.get(0)).optional()?.flatten();
        if let Some(n) = &e.name {
            e.text = e.text.replacen(&id, n, 1);
        }
    }
    Ok(())
}

/// All members heard since `since`, the latest first.
pub fn nodes(db: &Db, since: i64) -> Result<Vec<Value>> {
    let c = db.conn();
    let mut s = c.prepare_cached("SELECT net,id,name,short,role,lat,lon,alt,info,hops,snr,freq,first,last,count FROM nodes WHERE last>=? ORDER BY last DESC LIMIT 2000")?;
    let v = s.query_map([since], |r| {
        let info: Option<String> = r.get(8)?;
        Ok(json!({
            "net": r.get::<_, String>(0)?, "id": r.get::<_, String>(1)?, "name": r.get::<_, Option<String>>(2)?, "short": r.get::<_, Option<String>>(3)?, "role": r.get::<_, Option<String>>(4)?,
            "lat": r.get::<_, Option<f64>>(5)?, "lon": r.get::<_, Option<f64>>(6)?, "alt": r.get::<_, Option<f64>>(7)?, "values": info.and_then(|i| serde_json::from_str::<Value>(&i).ok()),
            "hops": r.get::<_, Option<i64>>(9)?, "snr": r.get::<_, Option<f64>>(10)?, "freq": r.get::<_, Option<f64>>(11)?, "first": r.get::<_, i64>(12)?, "last": r.get::<_, i64>(13)?, "count": r.get::<_, i64>(14)?,
        }))
    })?;
    Ok(v.collect::<Result<_, _>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_remembered() {
        let db = Db::memory().unwrap();
        let ev = |name: Option<&str>, data: Value, text: &str| Event { time: 1000, category: "mesh".into(), source: Some("!1".into()), name: name.map(Into::into), text: text.into(), data, ..Default::default() };
        note(&db, &mut ev(Some("Hill"), json!({"net": "meshtastic", "kind": "node", "role": "Router"}), "")).unwrap();
        let mut e = ev(None, json!({"net": "meshtastic", "kind": "chat", "message": "hi"}), "[LongFast] !1: hi");
        note(&db, &mut e).unwrap();
        assert_eq!((e.name.as_deref(), e.text.as_str()), (Some("Hill"), "[LongFast] Hill: hi"));
        let mut other = ev(None, json!({"net": "meshcom", "kind": "chat"}), "!1");
        note(&db, &mut other).unwrap();
        assert_eq!(other.name, None, "another network");
        let n = nodes(&db, 0).unwrap();
        assert_eq!((n.len(), n.iter().find(|n| n["net"] == "meshtastic").unwrap()["count"].as_i64()), (2, Some(2)));
        assert!(nodes(&db, 2000).unwrap().is_empty());
    }
}
