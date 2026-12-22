//! The last warnings and errors of the hardware driver.
use sdrdeck_proto::DriverMessage;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const KEEP: usize = 12;
static NOTES: Mutex<Vec<DriverMessage>> = Mutex::new(vec![]);

pub fn add(error: bool, text: &str) {
    let text: String = text.trim().chars().take(300).collect();
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    put(&mut NOTES.lock().unwrap_or_else(|e| e.into_inner()), DriverMessage { time, error, text, count: 1 });
}
fn put(v: &mut Vec<DriverMessage>, mut m: DriverMessage) {
    if m.text.is_empty() {
        return;
    }
    if let Some(i) = v.iter().position(|o| o.text == m.text) {
        m.count = v.remove(i).count.saturating_add(1);
    }
    v.insert(0, m);
    v.truncate(KEEP);
}
pub fn list() -> Vec<DriverMessage> {
    NOTES.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_texts_are_counted() {
        let mut v = vec![];
        let m = |time, text: &str| DriverMessage { time, error: false, text: text.into(), count: 1 };
        for (t, x) in [(1, "a"), (2, "b"), (3, "a"), (4, "")] {
            put(&mut v, m(t, x));
        }
        assert_eq!(v.iter().map(|m| (m.time, m.text.as_str(), m.count)).collect::<Vec<_>>(), [(3, "a", 2), (2, "b", 1)]);
        (0..50).for_each(|i| put(&mut v, m(i, &i.to_string())));
        assert_eq!(v.len(), KEEP);
    }
}
