//! Places to go when phones and power fail: emergency information points ("Notfall-Infopunkte",
//! "Katastrophenschutz-Leuchttürme"). They come from OpenStreetMap, from official GeoJSON files that the
//! administrator names, and from own entries. Every point keeps where it came from; nothing is guessed.
use crate::{db::Db, now_ms};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Point {
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    pub address: String,
    pub note: String,
    /// osm, official or own.
    pub source: String,
    /// Name of the official source, or the OpenStreetMap object.
    pub origin: String,
    /// Where to check it.
    pub link: String,
}
/// An official file of points: GeoJSON, or an OGC API Features address that answers with GeoJSON.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Source {
    pub name: String,
    pub url: String,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Stored {
    pub points: Vec<Point>,
    pub time: i64,
    /// Problems of the last update, one per source.
    pub errors: Vec<String>,
}
pub fn stored(db: &Db) -> Stored {
    db.get("points").unwrap_or_default()
}

/// The area asked from OpenStreetMap: whole tenths of a degree around the station, widened by `km`, so that
/// the request does not tell the exact position.
pub fn area(lat: f64, lon: f64, km: f64) -> (f64, f64, f64, f64) {
    let dl = km / 111.0;
    let dn = km / (111.0 * lat.to_radians().cos().max(0.1));
    let f = |v: f64| (v * 10.0).floor() / 10.0;
    let c = |v: f64| (v * 10.0).ceil() / 10.0;
    (f(lat - dl), f(lon - dn), c(lat + dl), c(lon + dn))
}
pub fn overpass_query(a: (f64, f64, f64, f64)) -> String {
    format!("[out:json][timeout:60];nwr[\"emergency\"=\"disaster_help_point\"]({:.1},{:.1},{:.1},{:.1});out center tags;", a.0, a.1, a.2, a.3)
}

pub fn parse_osm(v: &Value) -> Vec<Point> {
    let mut out = vec![];
    for e in v["elements"].as_array().into_iter().flatten() {
        let t = &e["tags"];
        let s = |k: &str| t[k].as_str().unwrap_or_default().to_string();
        let (lat, lon) = match (e["lat"].as_f64(), e["lon"].as_f64()) {
            (Some(a), Some(b)) => (a, b),
            _ => match (e["center"]["lat"].as_f64(), e["center"]["lon"].as_f64()) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            },
        };
        let street = [s("addr:street"), s("contact:street")].into_iter().find(|x| !x.is_empty()).unwrap_or_default();
        let number = [s("addr:housenumber"), s("contact:housenumber")].into_iter().find(|x| !x.is_empty()).unwrap_or_default();
        let city = [s("addr:city"), s("contact:city")].into_iter().find(|x| !x.is_empty()).unwrap_or_default();
        let address = [format!("{street} {number}").trim().to_string(), city].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(", ");
        let name = [s("name"), s("official_name"), s("loc_name"), s("description")].into_iter().find(|x| !x.is_empty()).unwrap_or_else(|| "Notfall-Infopunkt".into());
        let note = [s("operator"), s("opening_hours"), s("activation").replace(';', ", ")].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
        let kind = e["type"].as_str().unwrap_or("node");
        let id = e["id"].as_i64().unwrap_or(0);
        out.push(Point { name, lat, lon, address, note, source: "osm".into(), origin: format!("{kind}/{id}"), link: format!("https://www.openstreetmap.org/{kind}/{id}") });
    }
    out
}

/// Points of a GeoJSON file. Property names differ between towns, so the usual ones are tried.
pub fn parse_geojson(v: &Value, source: &Source) -> Vec<Point> {
    let pick = |p: &Value, keys: &[&str]| keys.iter().find_map(|k| p[*k].as_str().filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string())).unwrap_or_default();
    let mut out = vec![];
    for f in v["features"].as_array().into_iter().flatten() {
        let g = &f["geometry"];
        let c = match g["type"].as_str() {
            Some("Point") => &g["coordinates"],
            Some("MultiPoint") => &g["coordinates"][0],
            _ => continue,
        };
        let (Some(lon), Some(lat)) = (c[0].as_f64(), c[1].as_f64()) else { continue };
        let p = &f["properties"];
        let street = pick(p, &["Strasse", "strasse", "STRASSE", "Straße", "street", "addr:street", "Adresse", "adresse", "address"]);
        let number = pick(p, &["Hausnummer", "hausnummer", "housenumber", "addr:housenumber"]);
        let postcode = p["PLZ"].as_i64().map(|v| v.to_string()).unwrap_or_else(|| pick(p, &["PLZ", "plz", "postcode", "addr:postcode"]));
        let town = pick(p, &["Ort", "ort", "Stadt", "city", "addr:city", "Stadtteil"]);
        let address = [format!("{street} {number}").trim().to_string(), format!("{postcode} {town}").trim().to_string()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(", ");
        out.push(Point {
            name: pick(p, &["Name", "name", "NAME", "Bezeichnung", "bezeichnung", "title", "Titel", "Standort"]),
            lat, lon, address,
            note: pick(p, &["Info", "info", "Beschreibung", "beschreibung", "description", "ARTBEZ"]),
            source: "official".into(), origin: source.name.clone(), link: source.url.clone(),
        });
    }
    out
}

/// Fetch everything again; keeps the old points of a source that fails.
pub async fn update(db: &Db, lat: f64, lon: f64, km: f64, osm: bool, sources: &[Source]) -> Result<String> {
    let old = stored(db);
    let (mut points, mut errors) = (vec![], vec![]);
    if osm {
        let q = overpass_query(area(lat, lon, km));
        let r = async {
            let b = fetch_post("https://overpass-api.de/api/interpreter", &q).await?;
            Ok::<_, anyhow::Error>(parse_osm(&serde_json::from_slice(&b).context("OpenStreetMap answer")?))
        };
        match r.await {
            Ok(v) => points.extend(v),
            Err(e) => {
                errors.push(format!("OpenStreetMap: {e:#}"));
                points.extend(old.points.iter().filter(|p| p.source == "osm").cloned());
            }
        }
    }
    for s in sources.iter().filter(|s| s.url.starts_with("http")) {
        let r = async { Ok::<_, anyhow::Error>(parse_geojson(&serde_json::from_slice(&crate::reference::fetch(&s.url).await?).context("not GeoJSON")?, s)) };
        match r.await {
            Ok(v) if !v.is_empty() => points.extend(v),
            Ok(_) => errors.push(format!("{}: no points", s.name)),
            Err(e) => {
                errors.push(format!("{}: {e:#}", s.name));
                points.extend(old.points.iter().filter(|p| p.source == "official" && p.origin == s.name).cloned());
            }
        }
    }
    let n = points.len();
    db.set("points", &Stored { points, time: now_ms(), errors: errors.clone() })?;
    Ok(if errors.is_empty() { format!("{n} points") } else { format!("{n} points; {}", errors.join("; ")) })
}
async fn fetch_post(url: &str, data: &str) -> Result<Vec<u8>> {
    let o = tokio::process::Command::new("curl")
        .args(["-fsSL", "--compressed", "--max-time", "120", "-A", "SDRdeck", "--data-urlencode", &format!("data={data}"), url])
        .kill_on_drop(true)
        .output()
        .await
        .context("starting curl")?;
    anyhow::ensure!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr).trim());
    Ok(o.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_area_hides_the_exact_place() {
        let a = area(50.123, 8.456, 25.0);
        assert_eq!(a, (49.8, 8.1, 50.4, 8.9));
        assert_eq!(area(50.149, 8.481, 25.0), a, "nearby places give the same question");
        assert!(overpass_query(a).contains("(49.8,8.1,50.4,8.9)"));
    }
    #[test]
    fn points_from_openstreetmap() {
        let v = json!({"elements": [
            {"type": "node", "id": 1, "lat": 50.1, "lon": 8.4, "tags": {"emergency": "disaster_help_point", "name": "Feuerwehr Mitte", "contact:street": "Hauptstraße", "contact:housenumber": "1", "contact:city": "Musterstadt", "operator": "Musterkreis", "activation": "blackout;storm"}},
            {"type": "way", "id": 2, "center": {"lat": 50.2, "lon": 8.5}, "tags": {"emergency": "disaster_help_point"}},
            {"type": "node", "id": 3, "tags": {}}
        ]});
        let p = parse_osm(&v);
        assert_eq!(p.len(), 2);
        assert_eq!((p[0].name.as_str(), p[0].address.as_str()), ("Feuerwehr Mitte", "Hauptstraße 1, Musterstadt"));
        assert_eq!(p[0].note, "Musterkreis · blackout, storm");
        assert_eq!(p[1].link, "https://www.openstreetmap.org/way/2");
        assert_eq!((p[1].lat, p[1].lon), (50.2, 8.5));
    }
    #[test]
    fn points_from_an_official_file() {
        let v = json!({"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [8.4, 50.1]}, "properties": {"Name": "Gesamtschule Nord", "Strasse": "Schulweg 3", "PLZ": 12345, "Stadtteil": "Nord", "ARTBEZ": "Notfallinfopunkt"}},
            {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[8.0, 50.0], [8.1, 50.1]]}, "properties": {}}
        ]});
        let s = Source { name: "Musterstadt".into(), url: "https://example.org/nip.json".into() };
        let p = parse_geojson(&v, &s);
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].lat, p[0].lon), (50.1, 8.4));
        assert_eq!(p[0].address, "Schulweg 3, 12345 Nord");
        assert_eq!((p[0].source.as_str(), p[0].origin.as_str(), p[0].note.as_str()), ("official", "Musterstadt", "Notfallinfopunkt"));
    }
}
