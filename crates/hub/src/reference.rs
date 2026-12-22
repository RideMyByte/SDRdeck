//! Public reference data from the internet: who operates a call sign and where, what is on the air
//! when, and how good the bands are. Every source is optional, fetched rarely and kept, so that the
//! data is still there without a connection. Nothing about this station is sent anywhere.
use crate::{db::Db, now_ms, station::Settings, Shared};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

const DAY_MS: i64 = 86_400_000;

pub async fn fetch(url: &str) -> Result<Vec<u8>> {
    let o = tokio::process::Command::new("curl").args(["-fsSL", "--compressed", "--max-time", "180", "-A", "SDRdeck", url]).kill_on_drop(true).output().await.context("starting curl")?;
    ensure!(o.status.success(), "{url}: {}", String::from_utf8_lossy(&o.stderr).trim());
    Ok(o.stdout)
}

/// Letters only, so that spellings with and without umlauts and accents agree.
pub fn normal(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars().flat_map(char::to_lowercase) {
        match c {
            'a'..='z' => o.push(c),
            'ä' | 'æ' => o.push_str("ae"),
            'ö' | 'ø' | 'œ' => o.push_str("oe"),
            'ü' => o.push_str("ue"),
            'ß' => o.push_str("ss"),
            'á' | 'à' | 'â' | 'ã' | 'å' | 'ă' | 'ą' | 'ā' => o.push('a'),
            'ç' | 'č' | 'ć' => o.push('c'),
            'ď' | 'đ' => o.push('d'),
            'é' | 'è' | 'ê' | 'ë' | 'ě' | 'ę' | 'ė' | 'ē' => o.push('e'),
            'ğ' | 'ģ' => o.push('g'),
            'í' | 'ì' | 'î' | 'ï' | 'ı' | 'ī' | 'į' => o.push('i'),
            'ķ' => o.push('k'),
            'ł' | 'ľ' | 'ļ' => o.push('l'),
            'ñ' | 'ń' | 'ň' | 'ņ' => o.push('n'),
            'ó' | 'ò' | 'ô' | 'õ' | 'ő' | 'ō' => o.push('o'),
            'ř' => o.push('r'),
            'š' | 'ś' | 'ş' | 'ș' => o.push('s'),
            'ť' | 'ţ' | 'ț' => o.push('t'),
            'ú' | 'ù' | 'û' | 'ů' | 'ű' | 'ū' | 'ų' => o.push('u'),
            'ý' | 'ÿ' => o.push('y'),
            'ž' | 'ź' | 'ż' => o.push('z'),
            _ => {}
        }
    }
    o
}
/// The directory and the list of places name some countries differently.
fn country_key(s: &str) -> String {
    let n = normal(s);
    match n.as_str() {
        "turkiye" => "turkey".into(),
        "argentinarepublic" => "argentina".into(),
        "korearepublicof" | "republicofkorea" => "southkorea".into(),
        "bosniaandhercegovina" | "bosniaandhercegovenia" => "bosniaandherzegovina".into(),
        "czechrepublic" => "czechia".into(),
        "thenetherlands" | "netherlands" => "thenetherlands".into(),
        "macedonia" => "northmacedonia".into(),
        _ => n,
    }
}

/// Name, latitude and longitude.
pub type Town = (String, f32, f32);

/// Places by name. Only needed while importing, so it is not kept in memory.
pub struct Places(HashMap<(String, String), Vec<Town>>);
impl Places {
    pub fn parse(tsv: &str) -> Self {
        let mut m: HashMap<_, Vec<_>> = HashMap::new();
        for l in tsv.lines() {
            let f: Vec<&str> = l.split('\t').collect();
            let (Some(Ok(lat)), Some(Ok(lon))) = (f.get(3).map(|v| v.parse()), f.get(4).map(|v| v.parse())) else { continue };
            let c = country_key(f[1]);
            for n in std::iter::once(f[0]).chain(f.get(6).unwrap_or(&"").split(',')).map(normal).filter(|n| !n.is_empty()) {
                // The list starts with the largest places.
                m.entry((c.clone(), n)).or_default().push((normal(f[2]), lat, lon));
            }
        }
        Self(m)
    }
    pub fn find(&self, city: &str, region: &str, country: &str) -> Option<(f64, f64)> {
        let c = country_key(country);
        let get = |n: &str| self.0.get(&(c.clone(), normal(n)));
        // "Essen-Kray", "Frankfurt am Main", "Essen (NRW)"
        let v = get(city).or_else(|| get(city.split(['(', ',', '/', '-']).next()?)).or_else(|| get(city.split(" am ").next()?)).or_else(|| get(city.split(' ').next().filter(|w| w.len() > 4)?))?;
        let r = normal(region);
        v.iter().find(|p| !r.is_empty() && p.0 == r).or(v.first().filter(|_| v.len() == 1 || !matches!(c.as_str(), "unitedstates" | "canada"))).map(|p| (p.1 as f64, p.2 as f64))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Person {
    pub id: i64,
    pub call: String,
    pub name: String,
    pub city: String,
    pub region: String,
    pub country: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}
const PERSON: &str = "SELECT id,call,name,city,region,country,lat,lon FROM people";
fn person(r: &rusqlite::Row) -> rusqlite::Result<Person> {
    Ok(Person { id: r.get(0)?, call: r.get(1)?, name: r.get(2)?, city: r.get(3)?, region: r.get(4)?, country: r.get(5)?, lat: r.get(6)?, lon: r.get(7)? })
}
pub fn by_call(c: &rusqlite::Connection, call: &str) -> Option<Person> {
    c.prepare_cached(&format!("{PERSON} WHERE call=? ORDER BY lat IS NULL, id DESC LIMIT 1")).ok()?.query_row([call], person).optional().ok()?
}
/// Digital radios only send a number.
pub fn by_id(c: &rusqlite::Connection, id: i64) -> Option<Person> {
    c.prepare_cached(&format!("{PERSON} WHERE id=?")).ok()?.query_row([id], person).optional().ok()?
}

/// `RADIO_ID,CALLSIGN,FIRST_NAME,LAST_NAME,CITY,STATE,COUNTRY`. Surnames are not needed and left out.
pub fn import_people(db: &Db, csv: &str, places: &Places) -> Result<usize> {
    let mut n = 0;
    let lines: Vec<&str> = csv.lines().skip(1).collect();
    ensure!(lines.len() > 10, "the directory is empty");
    ensure!(!places.0.is_empty(), "the list of places is empty");
    // In small steps, because reception needs the database as well.
    for part in lines.chunks(2000) {
        let rows: Vec<_> = part
            .iter()
            .filter_map(|l| {
                let f: Vec<&str> = l.split(',').map(str::trim).collect();
                let (id, call) = (f.first()?.parse::<i64>().ok()?, crate::calls::base(f.get(1)?)?);
                let clean = |s: &str| if matches!(s.to_ascii_lowercase().as_str(), "null" | "none" | "n/a" | "-") { String::new() } else { s.to_string() };
                // Commas inside a field shift the rest; the country is always last.
                let (city, region, country) = (f.get(4)?, f.get(5)?, f.last()?);
                Some((id, call, clean(f.get(2)?), clean(city), clean(region), country.to_string(), places.find(city, region, country)))
            })
            .collect();
        let mut c = db.conn();
        let t = c.transaction()?;
        for (id, call, name, city, region, country, at) in rows {
            n += 1;
            t.prepare_cached(
                "INSERT INTO people(id,call,name,city,region,country,lat,lon) VALUES (?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(id) DO UPDATE SET call=?2,name=?3,city=?4,region=?5,country=?6,lat=?7,lon=?8
                 WHERE call<>?2 OR name<>?3 OR city<>?4 OR region<>?5 OR lat IS NOT ?7",
            )?
            .execute(params![id, call, name, city, region, country, at.map(|a| a.0), at.map(|a| a.1)])?;
        }
        t.commit()?;
        drop(c);
        std::thread::sleep(Duration::from_millis(5));
    }
    Ok(n)
}

/// One line of the EiBi broadcast schedule. Times are minutes of the UTC day.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Program {
    pub khz: f64,
    pub start: i64,
    pub stop: i64,
    pub days: String,
    pub country: String,
    pub station: String,
    pub language: String,
    pub target: String,
    pub remarks: String,
}
/// Short names of the seasons: summer (a) and winter (b) change with daylight saving time.
pub fn season(now: i64) -> String {
    let day = now.div_euclid(DAY_MS);
    let (y, _, _) = date(day);
    // The schedules change on the last Sundays of March and October.
    let sunday = |m: i64| (0..7).map(|d| days(y, m, 31) - d).find(|d| weekday(*d) == 7).unwrap_or(0);
    if day < sunday(3) { format!("b{:02}", (y - 1) % 100) } else if day < sunday(10) { format!("a{:02}", y % 100) } else { format!("b{:02}", y % 100) }
}
/// Civil date of a day number since 1970 and back (Howard Hinnant's algorithms).
fn date(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + (m <= 2) as i64, m, doy - (153 * mp + 2) / 5 + 1)
}
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = y - (m <= 2) as i64;
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}
/// Monday is 1, Sunday 7.
fn weekday(day: i64) -> i64 {
    (day + 3).rem_euclid(7) + 1
}
/// Does a day code such as `Mo-Fr`, `SaSu`, `1245` or nothing include this weekday? Anything else, like
/// `irr` or single dates, cannot be decided.
fn runs_on(code: &str, day: i64) -> Option<bool> {
    if code.is_empty() {
        return Some(true);
    }
    if code.bytes().all(|c| (b'1'..=b'7').contains(&c)) {
        return Some(code.bytes().any(|c| (c - b'0') as i64 == day));
    }
    let n = |s: &str| ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].iter().position(|d| *d == s).map(|i| i as i64 + 1);
    let mut found = false;
    for p in code.split(',') {
        if let Some((a, b)) = p.split_once('-') {
            let (a, b) = (n(a)?, n(b)?);
            found |= if a <= b { (a..=b).contains(&day) } else { day >= a || day <= b };
        } else {
            if p.len() % 2 != 0 || !p.is_ascii() {
                return None;
            }
            for i in (0..p.len()).step_by(2) {
                found |= n(&p[i..i + 2])? == day;
            }
        }
    }
    Some(found)
}
pub fn parse_schedule(s: &str) -> Vec<Program> {
    s.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(';').map(str::trim).collect();
            let khz = f.first()?.parse().ok()?;
            let (a, b) = f.get(1)?.split_once('-')?;
            let t = |s: &str| s.parse::<i64>().ok().map(|v| v / 100 * 60 + v % 100);
            Some(Program {
                khz, start: t(a)?, stop: t(b)?, days: f.get(2)?.to_string(), country: f.get(3)?.to_string(), station: f.get(4)?.to_string(), language: f.get(5)?.to_string(),
                target: f.get(6)?.to_string(), remarks: f.get(7)?.to_string(),
            })
        })
        .collect()
}
pub fn import_schedule(db: &Db, v: &[Program]) -> Result<()> {
    ensure!(v.len() > 100, "the schedule is empty");
    let mut c = db.conn();
    let t = c.transaction()?;
    t.execute("DELETE FROM schedule", [])?;
    for p in v {
        t.prepare_cached("INSERT INTO schedule VALUES (?,?,?,?,?,?,?,?,?)")?.execute(params![p.khz, p.start, p.stop, p.days, p.country, p.station, p.language, p.target, p.remarks])?;
    }
    t.commit()?;
    Ok(())
}
#[derive(Clone, Debug, Serialize)]
pub struct OnAir {
    #[serde(flatten)]
    pub program: Program,
    /// Milliseconds since 1970 of this broadcast. All day is 0 to 24 hours.
    pub from: i64,
    pub to: i64,
    /// The day code could not be decided.
    pub uncertain: bool,
}
/// Broadcasts between two frequencies that run at some moment of the given time.
pub fn on_air(db: &Db, low: f64, high: f64, since: i64, until: i64) -> Result<Vec<OnAir>> {
    let c = db.conn();
    let mut s = c.prepare_cached("SELECT * FROM schedule WHERE khz BETWEEN ? AND ? ORDER BY khz,start")?;
    let all: Vec<Program> = s
        .query_map([low / 1e3 - 0.001, high / 1e3 + 0.001], |r| {
            Ok(Program { khz: r.get(0)?, start: r.get(1)?, stop: r.get(2)?, days: r.get(3)?, country: r.get(4)?, station: r.get(5)?, language: r.get(6)?, target: r.get(7)?, remarks: r.get(8)? })
        })?
        .collect::<Result<_, _>>()?;
    let today = since.div_euclid(DAY_MS);
    let mut out = vec![];
    for p in all {
        for day in today - 1..=until.div_euclid(DAY_MS) {
            let from = day * DAY_MS + p.start * 60_000;
            let to = day * DAY_MS + (p.stop + if p.stop <= p.start { 1440 } else { 0 }) * 60_000;
            let on = runs_on(&p.days, weekday(day));
            if from < until && to > since && on != Some(false) {
                out.push(OnAir { program: p.clone(), from, to, uncertain: on.is_none() });
                if p.stop - p.start >= 1440 {
                    break;
                }
            }
        }
    }
    Ok(out)
}

/// Broadcasts of less than an hour that begin in the given time. Programmes that follow each other without a
/// break belong to a station that is on the air for longer, so they are left out.
pub fn short(db: &Db, since: i64, until: i64) -> Result<Vec<OnAir>> {
    const HOUR: i64 = 3_600_000;
    let mut all = on_air(db, 0.0, 30e6, since - HOUR, until + HOUR)?;
    all.retain(|p| p.to > p.from);
    all.sort_by(|a, b| a.program.khz.total_cmp(&b.program.khz).then_with(|| a.program.station.cmp(&b.program.station)).then(a.from.cmp(&b.from)));
    let mut out: Vec<OnAir> = vec![];
    for same in all.chunk_by(|a, b| a.program.khz == b.program.khz && a.program.station == b.program.station) {
        let mut run: Option<OnAir> = None;
        for p in same {
            match &mut run {
                // Gaps of a few minutes are only pauses.
                Some(r) if p.from <= r.to + 5 * 60_000 => {
                    r.to = r.to.max(p.to);
                    r.uncertain |= p.uncertain;
                }
                _ => out.extend(run.replace(p.clone())),
            }
        }
        out.extend(run);
    }
    out.retain(|p| p.to - p.from < HOUR && p.to > since && p.from < until);
    out.sort_by_key(|p| p.from);
    Ok(out)
}

/// Solar and ionospheric data.
#[derive(Clone, Debug, Default, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Propagation {
    pub time: i64,
    pub sun: HashMap<String, String>,
    /// Bands, time of day, estimate.
    pub bands: Vec<(String, String, String)>,
    pub vhf: Vec<(String, String, String)>,
    /// Nearest working ionosondes.
    pub sondes: Vec<Sonde>,
}
#[derive(Clone, Debug, Default, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Sonde {
    pub name: String,
    pub km: f64,
    /// Highest usable frequency for 3000 km and straight up, MHz.
    pub muf: f64,
    pub fof2: f64,
    pub foes: Option<f64>,
    pub time: String,
}
fn tag<'a>(s: &'a str, name: &str) -> Option<&'a str> {
    let a = s.find(&format!("<{name}>"))? + name.len() + 2;
    Some(s[a..a + s[a..].find("</")?].trim())
}
fn attribute<'a>(s: &'a str, name: &str) -> &'a str {
    s.split_once(&format!("{name}=\"")).and_then(|(_, r)| r.split_once('"')).map_or("", |(v, _)| v)
}
pub fn parse_sun(xml: &str, p: &mut Propagation) {
    for k in ["updated", "solarflux", "sunspots", "aindex", "kindex", "xray", "aurora", "solarwind", "magneticfield", "geomagfield", "signalnoise"] {
        if let Some(v) = tag(xml, k) {
            p.sun.insert(k.into(), v.into());
        }
    }
    let list = |start: &str, a: &str, b: &str| -> Vec<(String, String, String)> {
        xml.split(start).skip(1).filter_map(|e| Some((attribute(e, a).into(), attribute(e, b).into(), e.split_once('>')?.1.split_once('<')?.0.trim().into()))).collect()
    };
    p.bands = list("<band ", "name", "time");
    p.vhf = list("<phenomenon ", "name", "location");
}
pub fn parse_sondes(v: &serde_json::Value, here: (f64, f64), now: i64) -> Vec<Sonde> {
    let num = |v: &serde_json::Value| v.as_f64().or_else(|| v.as_str()?.parse().ok());
    let mut out: Vec<Sonde> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| {
            let t = x["time"].as_str()?;
            let n = |a: usize, b: usize| t.get(a..b)?.parse::<i64>().ok();
            let at = (days(n(0, 4)?, n(5, 7)?, n(8, 10)?) * 1440 + n(11, 13)? * 60 + n(14, 16)?) * 60_000;
            let sure = num(&x["cs"]).unwrap_or(0.0);
            if now - at > 3 * 3_600_000 || sure < 25.0 && sure != -1.0 {
                return None;
            }
            // Longitudes count from 0 to 360.
            let lon = num(&x["station"]["longitude"])?;
            let km = crate::decoder::parse::distance(here, (num(&x["station"]["latitude"])?, if lon > 180.0 { lon - 360.0 } else { lon }));
            Some(Sonde { name: x["station"]["name"].as_str()?.into(), km: km.round(), muf: num(&x["mufd"])?, fof2: num(&x["fof2"])?, foes: num(&x["foes"]), time: t.into() })
        })
        .collect();
    out.sort_by(|a, b| a.km.total_cmp(&b.km));
    out.truncate(3);
    out
}

async fn update(app: &Shared, web: &std::path::Path) {
    let s = Settings::load(&app.db);
    let due = |key: &str, days: i64| {
        let (ok, tried) = app.db.get::<(i64, i64)>(&format!("ref_{key}")).unwrap_or_default();
        now_ms() - ok > days * DAY_MS && now_ms() - tried > 3_600_000
    };
    let done = |key: &str, r: Result<String>| {
        let k = format!("ref_{key}");
        let (ok, _) = app.db.get::<(i64, i64)>(&k).unwrap_or_default();
        let now = now_ms();
        match r {
            Ok(ref m) => tracing::info!("{key}: {m}"),
            Err(ref e) => tracing::warn!("{key}: {e:#}"),
        }
        let _ = app.db.set(&k, &(if r.is_ok() { now } else { ok }, now));
    };
    if s.lookup && due("people", 14) {
        let (db, places): (Db, PathBuf) = (app.db.clone(), web.join("cities.tsv"));
        let r = async {
            let b = fetch("https://radioid.net/static/user.csv").await?;
            tokio::task::spawn_blocking(move || {
                let p = Places::parse(&std::fs::read_to_string(&places).with_context(|| places.display().to_string())?);
                Ok(format!("{} entries", import_people(&db, &String::from_utf8_lossy(&b), &p)?))
            })
            .await?
        };
        done("people", r.await);
    }
    let name = season(now_ms());
    if s.schedules && (due("schedule", 7) || app.db.get::<String>("ref_season").as_ref() != Some(&name) && due("schedule", 0)) {
        let r = async {
            let b = fetch(&format!("http://www.eibispace.de/dx/sked-{name}.csv")).await?;
            // The file is Latin-1.
            let v = parse_schedule(&b.iter().map(|c| *c as char).collect::<String>());
            import_schedule(&app.db, &v)?;
            app.db.set("ref_season", &name)?;
            Ok(format!("{} broadcasts", v.len()))
        };
        done("schedule", r.await);
    }
    if s.repeaters && due("repeaters", 14) {
        let r = async {
            let b = fetch("https://hearham.com/api/repeaters/v1").await?;
            let db = app.db.clone();
            tokio::task::spawn_blocking(move || {
                let v = crate::stations::parse_repeaters(&b)?;
                crate::stations::import(&db, "repeater", &v)?;
                Ok(format!("{} stations", v.len()))
            })
            .await?
        };
        done("repeaters", r.await);
    }
    if let (Some(lat), Some(lon)) = (s.lat, s.lon) {
        let wanted = s.points_osm || s.point_sources.iter().any(|p| !p.url.is_empty());
        // Changed sources are fetched at once; otherwise once a week.
        let key = serde_json::to_string(&(s.points_osm, s.points_km, &s.point_sources)).unwrap_or_default();
        let changed = app.db.get::<String>("points_key").as_ref() != Some(&key);
        if wanted && (due("points", 7) || changed && due("points", 0)) {
            let r = crate::points::update(&app.db, lat, lon, s.points_km.clamp(1.0, 200.0), s.points_osm, &s.point_sources).await;
            let _ = app.db.set("points_key", &key);
            done("points", r);
        }
    }
    let old: Propagation = app.db.get("propagation").unwrap_or_default();
    if s.propagation && now_ms() - old.time > 20 * 60_000 {
        let mut p = Propagation { time: now_ms(), ..old };
        let (a, b) = tokio::join!(fetch("https://www.hamqsl.com/solarxml.php"), fetch("https://prop.kc2g.com/api/stations.json"));
        let failed = a.is_err() && b.is_err();
        if let Ok(a) = a {
            parse_sun(&String::from_utf8_lossy(&a), &mut p);
        }
        if let Some(v) = b.ok().and_then(|b| serde_json::from_slice(&b).ok()) {
            p.sondes = parse_sondes(&v, (s.lat.unwrap_or(51.0), s.lon.unwrap_or(10.0)), now_ms());
        }
        if !failed {
            let _ = app.db.set("propagation", &p);
        }
    }
}
/// Names and positions, largest first.
pub static TOWNS: std::sync::OnceLock<Vec<Town>> = std::sync::OnceLock::new();
fn load_towns(web: &std::path::Path) {
    let s = std::fs::read_to_string(web.join("cities.tsv")).unwrap_or_default();
    let town = |l: &str| {
        let f: Vec<&str> = l.splitn(6, '\t').collect();
        Some((f.first()?.to_string(), f.get(3)?.parse().ok()?, f.get(4)?.parse().ok()?))
    };
    let _ = TOWNS.set(s.lines().filter_map(town).collect());
}
static HOST: std::sync::Mutex<Option<sdrdeck_proto::host::Host>> = std::sync::Mutex::new(None);
/// How busy this machine is.
pub fn host() -> Option<sdrdeck_proto::host::Host> {
    HOST.lock().unwrap().clone()
}
pub fn start(app: Shared, web: PathBuf, plugins: PathBuf) {
    tokio::spawn(async {
        let mut m = sdrdeck_proto::host::Meter::default();
        loop {
            let h = m.read();
            *HOST.lock().unwrap() = Some(h);
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
    load_towns(&web);
    // Comes with the program, so it is always available.
    let beacons = crate::stations::parse_beacons(&std::fs::read_to_string(plugins.join("helpers/beacons.tsv")).unwrap_or_default());
    if let Err(e) = crate::stations::import(&app.db, "beacon", &beacons) {
        tracing::warn!("beacons: {e:#}");
    }
    let sites = crate::stations::parse_transmitters(&std::fs::read_to_string(plugins.join("helpers/transmitters.tsv")).unwrap_or_default());
    for kind in ["fm", "dab"] {
        let v: Vec<_> = sites.iter().filter(|s| s.source == kind).cloned().collect();
        if let Err(e) = crate::stations::import(&app.db, kind, &v) {
            tracing::warn!("transmitters ({kind}): {e:#}");
        }
    }
    crate::dab::load_rates(&app.db);
    tokio::spawn(async move {
        loop {
            update(&app, &web).await;
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(300)) => {}
                _ = app.reference.notified() => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_and_people() {
        let p = Places::parse("Munich\tGermany\tBavaria\t48.137\t11.575\t1500000\tMünchen,Monaco di Baviera\nSpringfield\tUnited States\tMissouri\t37.2\t-93.3\t170000\t\nSpringfield\tUnited States\tIllinois\t39.8\t-89.6\t114000\t\nEssen\tGermany\tNorth Rhine-Westphalia\t51.45\t7.01\t590000\t\n");
        assert_eq!(p.find("Muenchen", "", "Germany"), p.find("München", "Bayern", "Germany"));
        assert!(p.find("Essen-Kray", "", "Germany").is_some() && p.find("Nowhere", "", "Germany").is_none());
        assert!((p.find("Springfield", "Illinois", "United States").unwrap().0 - 39.8).abs() < 0.01);
        assert_eq!(p.find("Springfield", "", "United States"), None);
        let db = Db::memory().unwrap();
        let mut csv = "RADIO_ID,CALLSIGN,FIRST_NAME,LAST_NAME,CITY,STATE,COUNTRY\n2621234,DL1XYZ,Max,Muster,Essen,,Germany\n".to_string();
        (0..20).for_each(|i| csv += &format!("31000{i:02},K{}ABC,A,B,Nowhere,Ohio,United States\n", i % 10));
        assert_eq!(import_people(&db, &csv, &p).unwrap(), 21);
        let c = db.conn();
        let m = by_id(&c, 2621234).unwrap();
        assert_eq!((m.call.as_str(), m.name.as_str(), m.city.as_str(), m.lat.map(f64::round)), ("DL1XYZ", "Max", "Essen", Some(51.0)));
        assert_eq!(by_call(&c, "DL1XYZ"), Some(m));
        assert_eq!(by_call(&c, "DL9ZZZ"), None);
    }
    #[test]
    fn dates() {
        for (y, m, d) in [(1970, 1, 1), (2000, 2, 29), (2026, 12, 16)] {
            assert_eq!(date(days(y, m, d)), (y, m, d));
        }
        assert_eq!((weekday(days(2026, 12, 16)), weekday(days(2026, 12, 20))), (3, 7));
        let at = |y, m, d| season(days(y, m, d) * DAY_MS);
        assert_eq!((at(2026, 12, 16), at(2027, 1, 5), at(2026, 3, 28), at(2026, 3, 29), at(2026, 10, 25)), ("b26".into(), "b26".into(), "b25".into(), "a26".into(), "b26".into()));
    }
    #[test]
    fn schedule() {
        for (c, d, want) in [("", 3, Some(true)), ("Mo-Fr", 5, Some(true)), ("Mo-Fr", 6, Some(false)), ("Sa-Mo", 7, Some(true)), ("SaSu", 7, Some(true)), ("1245", 3, Some(false)), ("irr", 3, None), ("Tu,Th", 4, Some(true))] {
            assert_eq!(runs_on(c, d), want, "{c} {d}");
        }
        let mut v = parse_schedule("kHz:75;Time(UTC):93;Days:59;ITU:49\n6070;0000-2400;;D;Channel 292;E;Eu;roh;1;;\n9600;2200-0200;Mo-Fr;ROU;R.Test;E;Eu;x;1;;\n9600;1200-1300;Sa;CHN;Other;C;As;x;1;;\n");
        assert_eq!(v.len(), 3);
        (0..200).for_each(|i| v.push(Program { khz: 15000.0 + i as f64, ..v[0].clone() }));
        let db = Db::memory().unwrap();
        import_schedule(&db, &v).unwrap();
        // Thursday 01:00 UTC still belongs to the broadcast of Wednesday evening.
        let t = days(2026, 12, 17) * DAY_MS + 3_600_000;
        let on = on_air(&db, 5e6, 10e6, t, t + 60_000).unwrap();
        assert_eq!(on.iter().map(|o| o.program.station.as_str()).collect::<Vec<_>>(), ["Channel 292", "R.Test"]);
        assert_eq!(on[1].to - on[1].from, 4 * 3_600_000);
        // Monday 01:00 belongs to Sunday.
        let t = days(2026, 12, 21) * DAY_MS + 3_600_000;
        assert_eq!(on_air(&db, 9e6, 10e6, t, t + 60_000).unwrap().len(), 0);
        let p = |khz: f64, start, stop| Program { khz, start, stop, days: String::new(), station: "X".into(), ..v[0].clone() };
        let mut v: Vec<Program> = (0..150).map(|i| p(20_000.0 + i as f64, 0, 1440)).collect();
        // Half an hour alone, two halves in a row, and one across midnight.
        v.extend([p(7000.0, 600, 630), p(7100.0, 600, 630), p(7100.0, 630, 660), p(7200.0, 1425, 15)]);
        import_schedule(&db, &v).unwrap();
        let t = days(2026, 12, 21) * DAY_MS;
        let s = short(&db, t, t + DAY_MS).unwrap();
        assert_eq!(s.iter().map(|p| (p.program.khz, (p.from - t) / 60_000)).collect::<Vec<_>>(), [(7200.0, -15), (7000.0, 600), (7200.0, 1425)]);
    }
    /// With downloaded files: SDRDECK_FILES=dir cargo test real_files -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_files() {
        let d = PathBuf::from(std::env::var("SDRDECK_FILES").unwrap());
        let p = Places::parse(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/public/cities.tsv")).unwrap());
        let db = Db::memory().unwrap();
        let t = std::time::Instant::now();
        let n = import_people(&db, &String::from_utf8_lossy(&std::fs::read(d.join("user.csv")).unwrap()), &p).unwrap();
        println!("{n} people in {:?}", t.elapsed());
        let c = db.conn();
        for q in ["SELECT country, count(*), 100*count(lat)/count(*) FROM people GROUP BY country ORDER BY 2 DESC LIMIT 25", "SELECT city, count(*), 0 FROM people WHERE lat IS NULL AND country='Germany' GROUP BY city ORDER BY 2 DESC LIMIT 15"] {
            let mut s = c.prepare(q).unwrap();
            let v: Vec<String> = s.query_map([], |r| Ok(format!("{} {} {}%", r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))).unwrap().flatten().collect();
            println!("{}\n", v.join("; "));
        }
        let v = parse_schedule(&std::fs::read(d.join("sked-b26.csv")).unwrap().iter().map(|c| *c as char).collect::<String>());
        let odd: std::collections::BTreeMap<&str, usize> = v.iter().filter(|p| runs_on(&p.days, 1).is_none()).fold(Default::default(), |mut m, p| { *m.entry(p.days.as_str()).or_default() += 1; m });
        println!("{} broadcasts, {} undecided: {odd:?}", v.len(), odd.values().sum::<usize>());
    }
    #[test]
    fn propagation() {
        let mut p = Propagation::default();
        parse_sun("<solar><solardata><solarflux>93</solarflux><kindex> 1</kindex><calculatedconditions><band name=\"80m-40m\" time=\"day\">Fair</band></calculatedconditions><phenomenon name=\"E-Skip\" location=\"europe\">Band Closed</phenomenon></solardata></solar>", &mut p);
        assert_eq!((p.sun["solarflux"].as_str(), p.sun["kindex"].as_str(), p.bands[0].clone()), ("93", "1", ("80m-40m".into(), "day".into(), "Fair".into())));
        assert_eq!(p.vhf[0].2, "Band Closed");
        let now = (days(2026, 12, 16) * 1440 + 17 * 60) * 60_000;
        let v = serde_json::json!([{"time": "2026-12-16T16:45:00", "cs": 80, "mufd": 21.5, "fof2": 6.5, "foes": null, "station": {"name": "Dourbes", "latitude": "50.1", "longitude": "4.6"}}, {"time": "2026-12-15T16:45:00", "cs": 80, "mufd": 1.0, "fof2": 1.0, "station": {"name": "old", "latitude": "50.1", "longitude": "4.6"}}]);
        let s = parse_sondes(&v, (51.5, 7.0), now);
        assert!(s.len() == 1 && s[0].name == "Dourbes" && (200.0..250.0).contains(&s[0].km), "{s:?}");
    }
}
