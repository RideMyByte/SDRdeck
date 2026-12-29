//! The hub: demodulation, decoding, storage and the web interface.
// Bit fields read better without extra parentheses.
#![allow(clippy::precedence)]
pub mod alert;
pub mod auth;
pub mod backup;
pub mod basemap;
pub mod calls;
pub mod dab;
pub mod check;
pub mod clock;
pub mod balloons;
pub mod compare;
pub mod probe;
pub mod db;
pub mod decoder;
pub mod digital;
pub mod edge;
pub mod events;
pub mod listener;
pub mod feed;
pub mod infos;
pub mod interference;
pub mod machine;
pub mod mesh;
pub mod meshlog;
pub mod meshshare;
pub mod outdoor;
pub mod planner;
pub mod points;
pub mod receivers;
pub mod reception;
pub mod reference;
pub mod rounds;
pub mod satellites;
pub mod satmap;
pub mod scanner;
pub mod signals;
pub mod situation;
pub mod station;
pub mod stations;
pub mod survey;
pub mod web;

use std::sync::Arc;

/// Everything the request handlers need.
pub struct App {
    pub db: db::Db,
    pub edge: edge::EdgeLink,
    /// Those that only decode.
    pub receivers: receivers::Receivers,
    pub events: events::Events,
    pub auth: auth::Auth,
    pub decoders: decoder::Decoders,
    pub planner: planner::Planner,
    pub compare: compare::Compare,
    pub balloons: balloons::Balloons,
    pub probe: probe::Probe,
    /// Filled once the application is running.
    pub signals: std::sync::OnceLock<tokio::sync::watch::Receiver<signals::Report>>,
    pub listeners: std::sync::atomic::AtomicUsize,
    /// Look for reference data now, after the settings were changed.
    pub reference: tokio::sync::Notify,
    /// Why the MQTT broker cannot be reached.
    pub mqtt_error: std::sync::Mutex<Option<String>>,
    /// FM stations in range whose names are still to be looked for.
    pub survey_left: std::sync::atomic::AtomicUsize,
}
pub type Shared = Arc<App>;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}
