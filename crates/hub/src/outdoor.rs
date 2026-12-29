//! The weather at the station, measured by wireless sensors around it and by weather stations of amateurs. Reads the
//! log every ten minutes, keeps one line per sensor and ten minutes, and picks those that are heard often, say
//! something plausible and seem to stand outside. Nobody tells where a sensor of a neighbour hangs, so this is a guess.
use crate::{db::Db, decoder::parse::distance, events::Event, now_ms, station::Settings, App};
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

pub const STEP: i64 = 600_000;
const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
/// How much of the past decides about a sensor, and how long measurements are kept.
const LOOK: i64 = 7 * DAY;
const KEEP: i64 = 730 * DAY;

/// What a sensor said within ten minutes: °C, %, km/h, degrees, mm since its battery was changed, hPa, lux.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Row {
    pub time: i64,
    pub source: String,
    pub decoder: String,
    pub freq: f64,
    pub n: i64,
    /// Readings with something impossible in them.
    pub bad: i64,
    pub temp: Option<f64>,
    pub hum: Option<f64>,
    pub wind: Option<f64>,
    pub gust: Option<f64>,
    pub dir: Option<f64>,
    pub rain: Option<f64>,
    pub press: Option<f64>,
    pub light: Option<f64>,
    pub uv: Option<f64>,
    pub low_battery: bool,
    pub pos: Option<(f64, f64)>,
}
impl Row {
    /// Only instruments for the open air measure these.
    fn station(&self) -> bool {
        self.wind.is_some() || self.rain.is_some() || self.light.is_some() || self.uv.is_some()
    }
}

/// One reading, without its impossible values. `None` if it is not about the weather.
pub fn reading(e: &Event) -> Option<Row> {
    let mut r = Row { time: e.time, source: e.source.clone()?, decoder: e.decoder.clone(), freq: e.freq.unwrap_or(0.0), n: 1, pos: e.lat.zip(e.lon), ..Default::default() };
    match e.category.as_str() {
        "sensor" => {
            let d = &e.data;
            // Tyres are warm, and so is what hangs in an oven or a pool.
            if d["type"].as_str() == Some("TPMS") || ["temperature_1_C", "temperature_2_C", "pressure_kPa", "pressure_PSI"].iter().any(|k| d[*k].is_number()) {
                return None;
            }
            let n = |k: &str| d[k].as_f64();
            r.temp = n("temperature_C").or_else(|| n("temperature_F").map(|f| (f - 32.0) / 1.8));
            r.hum = n("humidity");
            r.wind = n("wind_avg_km_h").or_else(|| n("wind_avg_m_s").map(|v| v * 3.6)).or_else(|| n("wind_avg_mi_h").map(|v| v * 1.609));
            r.gust = n("wind_max_km_h").or_else(|| n("wind_max_m_s").map(|v| v * 3.6));
            r.dir = n("wind_dir_deg");
            r.rain = n("rain_mm").or_else(|| n("rain_in").map(|v| v * 25.4));
            r.press = n("pressure_hPa");
            r.light = n("light_lux");
            r.uv = n("uvi").or_else(|| n("uv"));
            r.low_battery = n("battery_ok") == Some(0.0);
        }
        "aprs" if e.data["kind"].as_str() == Some("weather") => aprs(&mut r, e.text.split_once(": ").map_or(e.text.as_str(), |x| x.1)),
        _ => return None,
    }
    let before = r.clone();
    let within = |v: &mut Option<f64>, low: f64, high: f64| *v = v.filter(|x| (low..=high).contains(x));
    within(&mut r.temp, -40.0, 55.0);
    within(&mut r.hum, 1.0, 100.0);
    within(&mut r.wind, 0.0, 200.0);
    within(&mut r.gust, 0.0, 300.0);
    within(&mut r.dir, 0.0, 360.0);
    within(&mut r.rain, 0.0, 100_000.0);
    within(&mut r.press, 850.0, 1090.0);
    within(&mut r.light, 0.0, 250_000.0);
    within(&mut r.uv, 0.0, 20.0);
    r.bad = (before != r) as i64;
    (r.bad > 0 || r.temp.is_some() || r.hum.is_some() || r.station()).then_some(r)
}
/// "189/006g012t050r000p000P000h71b10171": miles per hour, °F, tenths of hPa. Dots stand for an instrument that is missing.
fn aprs(r: &mut Row, s: &str) {
    let num = |v: Option<&str>| v.and_then(|v| v.parse::<f64>().ok());
    (r.dir, r.wind) = (num(s.get(..3)), num(s.get(4..7)).map(|v| v * 1.609));
    let mut rest = s.get(7..).unwrap_or("");
    while let Some(k) = rest.chars().next() {
        let len = match k { 'g' | 't' | 'r' | 'p' | 'P' | 'L' | 'l' | 's' => 3, 'h' => 2, 'b' => 5, _ => break };
        let v = num(rest.get(1..1 + len));
        match k {
            'g' => r.gust = v.map(|v| v * 1.609),
            't' => r.temp = v.map(|v| (v - 32.0) / 1.8),
            'h' => r.hum = v.map(|v| if v == 0.0 { 100.0 } else { v }),
            'b' => r.press = v.map(|v| v / 10.0),
            _ => {}
        }
        rest = rest.get(1 + len..).unwrap_or("");
    }
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    v.sort_by(f64::total_cmp);
    let n = v.len();
    (n > 0).then(|| (v[(n - 1) / 2] + v[n / 2]) / 2.0)
}
/// Readings of one sensor within one step as one line. The middle value ignores a single wrong one.
fn condense(time: i64, v: &[Row]) -> Row {
    let all = |f: fn(&Row) -> Option<f64>| v.iter().filter_map(f).collect::<Vec<_>>();
    let mean = |v: Vec<f64>| (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64);
    let last = &v[v.len() - 1];
    Row {
        time, n: v.len() as i64, bad: v.iter().map(|r| r.bad).sum(),
        temp: median(all(|r| r.temp)), hum: median(all(|r| r.hum)), wind: mean(all(|r| r.wind)), gust: all(|r| r.gust).into_iter().reduce(f64::max),
        dir: all(|r| r.dir).pop(), rain: median(all(|r| r.rain)), press: median(all(|r| r.press)), light: median(all(|r| r.light)), uv: median(all(|r| r.uv)),
        ..last.clone()
    }
}

/// Takes over what the log has gained. Only whole steps, so that doing it twice changes nothing.
pub fn collect(db: &Db, now: i64) -> Result<usize> {
    let end = (now - 60_000) / STEP * STEP;
    let mut from = db.get::<i64>("measured_to").unwrap_or(end - 60 * DAY).max(end - 60 * DAY) / STEP * STEP;
    let mut count = 0;
    while from < end {
        // By the day: the first time there may be weeks, and nobody else can use the database meanwhile.
        let to = end.min(from + DAY);
        let events: Vec<Event> = {
            let c = db.conn();
            let mut s = c.prepare_cached("SELECT time,category,decoder,freq,source,lat,lon,text,data FROM events WHERE time>=? AND time<? AND category IN ('sensor','aprs') AND valid=1 AND source IS NOT NULL ORDER BY time")?;
            let v = s.query_map([from, to], |r| {
                Ok(Event {
                    time: r.get(0)?, category: r.get(1)?, decoder: r.get(2)?, freq: r.get(3)?, source: r.get(4)?, lat: r.get(5)?, lon: r.get(6)?, valid: true, text: r.get(7)?,
                    data: serde_json::from_str(&r.get::<_, String>(8)?).unwrap_or_default(), ..Default::default()
                })
            })?;
            v.collect::<rusqlite::Result<_>>()?
        };
        let mut steps: BTreeMap<(i64, String), Vec<Row>> = BTreeMap::new();
        for r in events.iter().filter_map(reading) {
            steps.entry((r.time / STEP * STEP, r.source.clone())).or_default().push(r);
        }
        let mut c = db.conn();
        let t = c.transaction()?;
        for ((time, _), v) in &steps {
            let r = condense(*time, v);
            t.prepare_cached("INSERT OR REPLACE INTO measured(time,source,decoder,freq,n,bad,temp,hum,wind,gust,dir,rain,press,light,uv,low_battery,lat,lon) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?
                .execute(params![r.time, r.source, r.decoder, r.freq, r.n, r.bad, r.temp, r.hum, r.wind, r.gust, r.dir, r.rain, r.press, r.light, r.uv, r.low_battery, r.pos.map(|p| p.0), r.pos.map(|p| p.1)])?;
        }
        t.execute("DELETE FROM measured WHERE time<?", [now - KEEP])?;
        t.commit()?;
        drop(c);
        count += steps.len();
        db.set("measured_to", &to)?;
        from = to;
    }
    Ok(count)
}
fn rows(db: &Db, since: i64) -> Result<Vec<Row>> {
    let c = db.conn();
    let mut s = c.prepare_cached("SELECT time,source,decoder,freq,n,bad,temp,hum,wind,gust,dir,rain,press,light,uv,low_battery,lat,lon FROM measured WHERE time>=? ORDER BY time")?;
    let v = s.query_map([since], |r| {
        Ok(Row {
            time: r.get(0)?, source: r.get(1)?, decoder: r.get(2)?, freq: r.get(3)?, n: r.get(4)?, bad: r.get(5)?, temp: r.get(6)?, hum: r.get(7)?, wind: r.get(8)?, gust: r.get(9)?, dir: r.get(10)?,
            rain: r.get(11)?, press: r.get(12)?, light: r.get(13)?, uv: r.get(14)?, low_battery: r.get(15)?, pos: r.get::<_, Option<f64>>(16)?.zip(r.get(17)?),
        })
    })?;
    Ok(v.collect::<rusqlite::Result<_>>()?)
}

/// `outside` is shown; `rare` seems to stand outside but is not heard often; `inside`, `odd` and `unsure` are left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Verdict {
    pub status: &'static str,
    pub why: &'static str,
}
#[derive(Clone, Debug)]
pub struct Judged {
    pub source: String,
    pub verdict: Verdict,
    /// Steps in which it was heard, and their share of those in which its band was listened to.
    pub heard: usize,
    pub share: f64,
}
/// Looks at the measurements of the last days, the oldest first.
pub fn judge(rows: &[Row], now: i64) -> Vec<Judged> {
    // Bands are not received all the time, so what counts is how often a sensor is there when others are.
    let band = |r: &Row| (r.decoder.clone(), (r.freq / 100e6).round() as i64);
    let mut listened: HashMap<_, BTreeSet<i64>> = HashMap::new();
    let mut by: BTreeMap<&str, Vec<&Row>> = BTreeMap::new();
    for r in rows {
        listened.entry(band(r)).or_default().insert(r.time);
        by.entry(&r.source).or_default().push(r);
    }
    // Sensors that surely stand outside are the measure for the others.
    let sure: BTreeSet<&str> = by.iter().filter(|(_, v)| v.iter().any(|r| r.station())).map(|(k, _)| *k).collect();
    let mut measure: BTreeMap<i64, Vec<(&str, f64)>> = BTreeMap::new();
    for r in rows.iter().filter(|r| sure.contains(r.source.as_str())) {
        if let Some(t) = r.temp {
            measure.entry(r.time).or_default().push((&r.source, t));
        }
    }
    let others = |who: &str, t: i64| median(measure.range(t - 3 * STEP..=t + 3 * STEP).flat_map(|(_, v)| v).filter(|x| x.0 != who).map(|x| x.1).collect());
    by.iter()
        .map(|(who, v)| {
            let temps: Vec<f64> = v.iter().filter_map(|r| r.temp).collect();
            let apart: Vec<f64> = v.iter().filter_map(|r| Some(r.temp? - others(who, r.time)?)).collect();
            let (count, off) = (apart.len(), median(apart.clone()).unwrap_or(0.0));
            let spread = median(apart.iter().map(|x| (x - off).abs()).collect()).unwrap_or(0.0);
            let mid = median(temps.clone()).unwrap_or(f64::NAN);
            let mut order = temps.clone();
            order.sort_by(f64::total_cmp);
            let swing = if order.is_empty() { 0.0 } else { order[(order.len() - 1) * 19 / 20] - order[order.len() / 20] };
            let long = v[v.len() - 1].time - v[0].time >= 12 * HOUR;
            let (n, bad): (i64, i64) = v.iter().fold((0, 0), |a, r| (a.0 + r.n, a.1 + r.bad));
            let is = |status, why| Verdict { status, why };
            let place = if bad * 10 > n * 3 {
                is("odd", "broken")
            } else if sure.contains(who) {
                if count >= 3 && off.abs() > 10.0 { is("odd", "apart") } else { is("outside", "station") }
            } else if temps.is_empty() {
                is("unsure", "nothing")
            } else if count >= 2 {
                if off.abs() <= 4.0 && spread <= 3.0 { is("outside", "like") } else if off > 0.0 && (15.0..30.0).contains(&mid) { is("inside", "warm") } else { is("unsure", "apart") }
            } else if mid < 13.0 {
                is("outside", "cold")
            } else if long && swing >= 5.0 {
                is("outside", "swing")
            } else if long && (16.0..28.0).contains(&mid) {
                is("inside", "warm")
            } else {
                is("unsure", "few")
            };
            let heard = v.len();
            let share = heard as f64 / listened.get(&band(v[v.len() - 1])).map_or(1, |l| l.len()).max(heard) as f64;
            let often = heard >= 3 && share >= 0.25 && now - v[v.len() - 1].time < 2 * DAY;
            Judged { source: who.to_string(), verdict: if place.status == "outside" && !often { is("rare", place.why) } else { place }, heard, share }
        })
        .collect()
}

/// Leaves out a temperature that jumps away and comes back at once.
fn steady(v: &mut [Row]) {
    for i in 1..v.len().saturating_sub(1) {
        let (a, b, c) = (&v[i - 1], &v[i], &v[i + 1]);
        if let (Some(x), Some(y), Some(z)) = (a.temp, b.temp, c.temp) {
            if c.time - a.time <= 2 * HOUR && (y - x).abs() > 6.0 && (y - z).abs() > 6.0 && (x - z).abs() < 4.0 {
                v[i].temp = None;
            }
        }
    }
}
fn round(v: Option<f64>, digits: i32) -> Option<f64> {
    let k = 10f64.powi(digits);
    v.map(|v| (v * k).round() / k)
}
fn values(r: &Row, rain: Option<f64>) -> Value {
    let mut o = json!({"time": r.time, "temp": round(r.temp, 1), "hum": round(r.hum, 0), "wind": round(r.wind, 0), "gust": round(r.gust, 0), "dir": round(r.dir, 0), "rain": round(rain, 1), "press": round(r.press, 1), "light": round(r.light, 0), "uv": round(r.uv, 1)});
    if let Some(m) = o.as_object_mut() {
        m.retain(|_, v| !v.is_null());
    }
    o
}
/// The curve of one sensor in longer steps. The rain gauge counts for ever; here it starts at zero.
fn curve(mut v: Vec<Row>, step: i64) -> Vec<Value> {
    steady(&mut v);
    let (mut sum, mut last) = (0.0, None::<f64>);
    let mut groups: BTreeMap<i64, (Vec<Row>, Option<f64>)> = BTreeMap::new();
    for r in v {
        if let Some(x) = r.rain {
            // Less than before: a new battery. Far more: a wrong value.
            sum += last.map_or(0.0, |l| x - l).clamp(0.0, 1e9) * last.map_or(0.0, |l| if x - l > 60.0 { 0.0 } else { 1.0 });
            last = Some(x);
        }
        let g = groups.entry(r.time / step * step).or_default();
        g.1 = r.rain.map(|_| sum).or(g.1);
        g.0.push(r);
    }
    groups.into_iter().map(|(t, (v, rain))| values(&condense(t, &v), rain)).collect()
}

/// All sensors about the weather, the chosen ones with their curves.
pub fn report(db: &Db, hours: i64, now: i64, hidden: &[String]) -> Result<Value> {
    let settings = Settings::load(db);
    let step = if hours <= 24 { STEP } else if hours <= 7 * 24 { HOUR / 2 } else { 2 * HOUR };
    let (since, look) = (now - hours * HOUR, now - LOOK);
    let all: Vec<Row> = rows(db, since.min(look))?;
    let recent: Vec<Row> = all.iter().filter(|r| r.time >= look).cloned().collect();
    let home = settings.lat.zip(settings.lon);
    let mut out = vec![];
    for j in judge(&recent, now) {
        let own: Vec<Row> = all.iter().filter(|r| r.source == j.source).cloned().collect();
        let Some(last) = own.last().filter(|r| !hidden.contains(&r.decoder)) else { continue };
        let curve = if j.verdict.status == "outside" { curve(own.iter().filter(|r| r.time >= since).cloned().collect(), step) } else { vec![] };
        out.push(json!({
            "source": j.source, "decoder": last.decoder, "freq": last.freq, "status": j.verdict.status, "why": j.verdict.why, "heard": j.heard, "share": round(Some(j.share), 2),
            "low_battery": last.low_battery, "km": home.zip(last.pos).map(|(a, b)| distance(a, b).round()), "now": values(last, None), "curve": curve,
        }));
    }
    Ok(json!({"since": since, "step": step, "stored": settings.keep_days("sensor") > 0, "sensors": out}))
}

/// What weather stations with a known place measured last, as of `now`: only plausible ones, for the map.
pub fn placed(db: &Db, now: i64, hidden: &[String]) -> Result<Vec<Value>> {
    let recent: Vec<Row> = rows(db, now - LOOK)?.into_iter().filter(|r| r.time <= now).collect();
    let mut found: Vec<Row> = judge(&recent, now)
        .into_iter()
        .filter(|j| matches!(j.verdict.status, "outside" | "rare"))
        .filter_map(|j| recent.iter().rev().find(|r| r.source == j.source && r.temp.is_some() && r.pos.is_some()).cloned())
        .filter(|r| now - r.time < 36 * HOUR && !hidden.contains(&r.decoder))
        .collect();
    // Who was heard once has no history, but can be compared with what others said at about that time.
    let all = found.clone();
    found.retain(|r| {
        let near: Vec<f64> = all.iter().filter(|o| (o.time - r.time).abs() <= 3 * HOUR).filter_map(|o| o.temp).collect();
        near.len() < 3 || median(near).zip(r.temp).is_none_or(|(m, t)| (m - t).abs() <= 12.0)
    });
    found.sort_by_key(|r| -r.time);
    Ok(found
        .iter()
        .map(|r| {
            let mut o = values(r, None);
            (o["source"], o["lat"], o["lon"]) = (json!(r.source), json!(r.pos.map(|p| p.0)), json!(r.pos.map(|p| p.1)));
            o
        })
        .collect())
}

pub fn start(app: Arc<App>) {
    tokio::spawn(async move {
        loop {
            let db = app.db.clone();
            match tokio::task::spawn_blocking(move || collect(&db, now_ms())).await {
                Ok(Err(e)) => tracing::warn!("measurements of the sensors: {e:#}"),
                Err(e) => tracing::warn!("measurements of the sensors: {e}"),
                _ => {}
            }
            tokio::time::sleep(std::time::Duration::from_millis((STEP - (now_ms() - 90_000).rem_euclid(STEP)) as u64)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 3000 * DAY;
    fn row(ago: i64, source: &str, temp: f64) -> Row {
        Row { time: NOW - ago * STEP, source: source.into(), decoder: "sensors".into(), freq: 433.9e6, n: 5, temp: Some(temp), ..Default::default() }
    }
    fn sensor(time: i64, source: &str, data: Value) -> Event {
        Event { time, category: "sensor".into(), decoder: "sensors".into(), source: Some(source.into()), freq: Some(433.92e6), valid: true, data, ..Default::default() }
    }
    fn verdicts(v: &[Row]) -> BTreeMap<String, (&'static str, &'static str)> {
        let mut v = v.to_vec();
        v.sort_by_key(|r| r.time);
        judge(&v, NOW).into_iter().map(|j| (j.source, (j.verdict.status, j.verdict.why))).collect()
    }

    #[test]
    fn readings_are_checked() {
        let r = reading(&sensor(0, "A", json!({"temperature_F": 45.9, "humidity": 75, "battery_ok": 0}))).unwrap();
        assert!((r.temp.unwrap() - 7.72).abs() < 0.01 && r.low_battery && r.bad == 0);
        let r = reading(&sensor(0, "A", json!({"temperature_F": -90.0, "humidity": 0}))).unwrap();
        assert_eq!((r.temp, r.hum, r.bad), (None, None, 1));
        assert!(reading(&sensor(0, "T", json!({"type": "TPMS", "temperature_C": 20.0, "pressure_kPa": 240.0}))).is_none());
        assert!(reading(&sensor(0, "R", json!({"button": 1}))).is_none());
    }
    #[test]
    fn weather_stations_of_amateurs_are_read() {
        let e = |text: &str| Event { category: "aprs".into(), source: Some("N0CALL-13".into()), text: text.into(), data: json!({"kind": "weather"}), ..Default::default() };
        let r = reading(&e("N0CALL-13: 189/006g012t050r000p000P000h71b10171WX3in1 weather")).unwrap();
        assert_eq!((r.dir, r.temp, r.hum, r.press), (Some(189.0), Some(10.0), Some(71.0), Some(1017.1)));
        assert!((r.wind.unwrap() - 9.65).abs() < 0.01 && (r.gust.unwrap() - 19.3).abs() < 0.01);
        let r = reading(&e("N0CALL-13: .../...g...t-05h00b.....")).unwrap();
        assert_eq!((r.wind, r.hum, r.press), (None, Some(100.0), None));
        assert!((r.temp.unwrap() + 20.56).abs() < 0.01);
        assert!(reading(&Event { data: json!({"kind": "position"}), ..e("N0CALL-13: no weather data") }).is_none());
    }
    #[test]
    fn outside_is_told_from_inside() {
        let mut v = vec![];
        for i in 0..100 {
            let day = 6.0 + 4.0 * (i as f64 / 20.0).sin();
            v.push(Row { wind: Some(5.0), ..row(i, "Station", day) });
            v.push(row(i, "Garden", day + 1.0));
            v.push(row(i, "Bedroom", 20.5));
            v.push(Row { bad: 4, ..row(i, "Broken", day) });
            v.push(row(i, "Freezer", -18.0));
            if i % 20 == 0 {
                v.push(row(i, "Passing", day));
            }
        }
        let w = verdicts(&v);
        assert_eq!(w["Station"], ("outside", "station"));
        assert_eq!(w["Garden"], ("outside", "like"));
        assert_eq!(w["Bedroom"], ("inside", "warm"));
        assert_eq!(w["Broken"], ("odd", "broken"));
        assert_eq!(w["Freezer"], ("unsure", "apart"));
        assert_eq!(w["Passing"], ("rare", "like"));
    }
    #[test]
    fn without_a_weather_station_the_climate_decides() {
        let mut v = vec![];
        for i in 0..100 {
            v.push(row(i, "Cold", 4.0));
            v.push(row(i, "Summer", 21.0 + 6.0 * (i as f64 / 20.0).sin()));
            v.push(row(i, "Room", 21.0));
        }
        let w = verdicts(&v);
        assert_eq!((w["Cold"], w["Summer"], w["Room"]), (("outside", "cold"), ("outside", "swing"), ("inside", "warm")));
        // Not heard for days.
        let old: Vec<Row> = v.into_iter().map(|r| Row { time: r.time - 3 * DAY, ..r }).collect();
        assert_eq!(verdicts(&old)["Cold"].0, "rare");
    }
    #[test]
    fn stations_for_the_map() {
        let db = Db::memory().unwrap();
        let add = |ago: i64, source: &str, text: &str| {
            db.conn().execute("INSERT INTO events(time,category,decoder,freq,source,lat,lon,valid,text,data) VALUES (?,'aprs','aprs',144.8e6,?,51.0,7.0,1,?,'{\"kind\":\"weather\"}')", params![NOW - ago, source, format!("{source}: {text}")]).unwrap();
        };
        add(HOUR, "N0A", "118/002g004t048h78b10133");
        add(2 * HOUR, "N0B", "118/002g004t050h78b10133");
        add(20 * HOUR, "N0C", "118/002g004t046h78b10133");
        add(HOUR, "N0HOT", "118/002g004t104h78b10133");
        add(HOUR, "N0BAD", "118/002g004t048h78b30133");
        add(40 * HOUR, "N0OLD", "118/002g004t048h78b10133");
        collect(&db, NOW).unwrap();
        let names = |now, hidden: &[String]| placed(&db, now, hidden).unwrap().iter().map(|v| v["source"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(names(NOW, &[]), ["N0A", "N0B", "N0C"]);
        assert_eq!(names(NOW - 10 * HOUR, &[]), ["N0C", "N0OLD"], "as it was then");
        assert!(names(NOW, &["aprs".into()]).is_empty());
        assert_eq!(placed(&db, NOW, &[]).unwrap()[0]["temp"], json!(8.9));
    }
    #[test]
    fn the_log_becomes_curves() {
        let db = Db::memory().unwrap();
        let add = |time: i64, data: Value| {
            db.conn().execute("INSERT INTO events(time,category,decoder,freq,source,valid,text,data) VALUES (?,'sensor','sensors',433.9e6,'S 1',1,'',?)", params![time, data.to_string()]).unwrap();
        };
        // Ten minutes each; a gauge that starts again, a single jump, one impossible value among good ones.
        for (i, (t, rain)) in [(5.0, 100.0), (5.2, 101.5), (40.0, 101.5), (5.4, 0.5), (5.6, 1.0)].into_iter().enumerate() {
            for k in 0..3 {
                add(NOW - HOUR + i as i64 * STEP + k * 60_000, json!({"temperature_C": if i == 0 && k == 1 { -60.0 } else { t }, "rain_mm": rain, "wind_avg_m_s": 2.0, "wind_max_m_s": 3.0 + k as f64}));
            }
        }
        assert_eq!(collect(&db, NOW + 120_000).unwrap(), 5);
        assert_eq!(collect(&db, NOW + 120_000).unwrap(), 0, "only once");
        let v = report(&db, 24, NOW + 120_000, &[]).unwrap();
        let s = &v["sensors"][0];
        assert_eq!((s["status"].as_str(), s["heard"].as_i64()), (Some("outside"), Some(5)));
        let c = s["curve"].as_array().unwrap();
        assert_eq!(c.iter().map(|x| x["temp"].as_f64()).collect::<Vec<_>>(), [Some(5.0), Some(5.2), None, Some(5.4), Some(5.6)]);
        assert_eq!(c.iter().map(|x| x["rain"].as_f64().unwrap()).collect::<Vec<_>>(), [0.0, 1.5, 1.5, 1.5, 2.0]);
        assert_eq!((c[0]["wind"].as_f64(), c[0]["gust"].as_f64()), (Some(7.0), Some(18.0)));
        assert!(report(&db, 24, NOW, &["sensors".into()]).unwrap()["sensors"].as_array().unwrap().is_empty());
    }
}
