//! Users, sessions and first-start setup.
use crate::{db::Db, now_ms};
use anyhow::{bail, ensure, Result};
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// Came through the public entrance, see web/public.rs. Below every role that the other routes ask for.
    Public,
    /// Not signed in; only when the administrator allows guests.
    Guest,
    Listener,
    Admin,
}
#[derive(Clone, Debug, Serialize)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub role: Role,
}

#[derive(Clone, Debug, Serialize)]
pub struct Account {
    #[serde(flatten)]
    pub user: User,
    pub signed_in: Option<i64>,
    pub seen: Option<i64>,
    /// Open pages now.
    pub online: usize,
}

const SESSION_DAYS: i64 = 60;

pub struct Auth {
    db: Db,
    setup: Mutex<Option<String>>,
    failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
}

fn hash(p: &str) -> Result<String> {
    Argon2::default().hash_password(p.as_bytes(), &SaltString::generate(&mut OsRng)).map(|h| h.to_string()).map_err(|e| anyhow::anyhow!("{e}"))
}
fn digest(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().fold(String::new(), |s, b| s + &format!("{b:02x}"))
}
fn role(s: &str) -> Role {
    match s {
        "admin" => Role::Admin,
        _ => Role::Listener,
    }
}

impl Auth {
    pub fn new(db: Db) -> Result<Self> {
        let n: i64 = db.conn().query_row("SELECT count(*) FROM users", [], |r| r.get(0))?;
        // Without a code, whoever finds a fresh installation first would own it.
        let code = (n == 0).then(|| format!("{:06}", rand::random::<u32>() % 1_000_000));
        Ok(Self { db, setup: Mutex::new(code), failures: Default::default() })
    }
    pub fn setup_code(&self) -> Option<String> {
        self.setup.lock().unwrap().clone()
    }
    /// Slow down guessing: after five failures an address has to wait, up to 15 minutes.
    fn throttle(&self, ip: IpAddr) -> Result<()> {
        let mut f = self.failures.lock().unwrap();
        f.retain(|_, v| v.1.elapsed() < Duration::from_secs(3600));
        if let Some((n, t)) = f.get(&ip) {
            let wait = if *n < 5 { 0 } else { (1u64 << (n - 5).min(10)).min(900) };
            ensure!(t.elapsed().as_secs() >= wait, "too many attempts, try again later");
        }
        Ok(())
    }
    fn failed(&self, ip: IpAddr) {
        let mut f = self.failures.lock().unwrap();
        let e = f.entry(ip).or_insert((0, Instant::now()));
        *e = (e.0 + 1, Instant::now());
    }
    pub fn setup(&self, ip: IpAddr, code: &str, name: &str, password: &str) -> Result<String> {
        self.throttle(ip)?;
        let mut s = self.setup.lock().unwrap();
        match s.as_deref() {
            None => bail!("already set up"),
            Some(c) if c != code.trim() => {
                self.failed(ip);
                bail!("wrong setup code")
            }
            _ => {}
        }
        let id = self.add(name, password, Role::Admin)?;
        *s = None;
        self.session(id)
    }
    pub fn add(&self, name: &str, password: &str, r: Role) -> Result<i64> {
        let name = name.trim();
        ensure!((1..=40).contains(&name.chars().count()), "the name must have 1 to 40 characters");
        ensure!(password.chars().count() >= 8, "the password needs at least 8 characters");
        let h = hash(password)?;
        let c = self.db.conn();
        let exists: Option<i64> = c.query_row("SELECT id FROM users WHERE name=?", [name], |r| r.get(0)).optional()?;
        ensure!(exists.is_none(), "the name is already taken");
        c.execute("INSERT INTO users(name,role,password) VALUES (?,?,?)", params![name, if r == Role::Admin { "admin" } else { "listener" }, h])?;
        Ok(c.last_insert_rowid())
    }
    pub fn users(&self) -> Result<Vec<User>> {
        let c = self.db.conn();
        let mut s = c.prepare("SELECT id,name,role FROM users ORDER BY name")?;
        let v = s.query_map([], |r| Ok(User { id: r.get(0)?, name: r.get(1)?, role: role(&r.get::<_, String>(2)?) }))?.collect::<Result<_, _>>()?;
        Ok(v)
    }
    /// Accounts with when they last signed in and last had the page open.
    pub fn accounts(&self) -> Result<Vec<Account>> {
        let c = self.db.conn();
        let mut s = c.prepare("SELECT id,name,role,signed_in,seen FROM users ORDER BY name")?;
        let v = s
            .query_map([], |r| Ok(Account { user: User { id: r.get(0)?, name: r.get(1)?, role: role(&r.get::<_, String>(2)?) }, signed_in: r.get(3)?, seen: r.get(4)?, online: 0 }))?
            .collect::<Result<_, _>>()?;
        Ok(v)
    }
    /// The account has the page open now.
    pub fn seen(&self, user: i64) {
        let _ = self.db.conn().execute("UPDATE users SET seen=? WHERE id=?", params![now_ms(), user]);
    }
    /// Change the own password. Other sessions of the account end.
    pub fn change_password(&self, ip: IpAddr, user: &User, token: &str, old: &str, new: &str) -> Result<()> {
        ensure!(user.id != 0, "guests have no password");
        ensure!(new.chars().count() >= 8, "the password needs at least 8 characters");
        let session = self.login(ip, &user.name, old)?;
        self.logout(&session);
        let h = hash(new)?;
        let c = self.db.conn();
        c.execute("UPDATE users SET password=? WHERE id=?", params![h, user.id])?;
        c.execute("DELETE FROM sessions WHERE user=? AND token<>?", params![user.id, digest(token)])?;
        Ok(())
    }
    pub fn remove(&self, id: i64) -> Result<()> {
        let users = self.users()?;
        let admins = users.iter().filter(|u| u.role == Role::Admin).count();
        ensure!(admins > 1 || !users.iter().any(|u| u.id == id && u.role == Role::Admin), "the last administrator cannot be removed");
        self.db.conn().execute("DELETE FROM users WHERE id=?", [id])?;
        Ok(())
    }
    /// CPU heavy on purpose; call from a blocking thread.
    pub fn login(&self, ip: IpAddr, name: &str, password: &str) -> Result<String> {
        self.throttle(ip)?;
        let row: Option<(i64, String)> =
            self.db.conn().query_row("SELECT id,password FROM users WHERE name=?", [name.trim()], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        // Hash even for unknown names so that timing does not reveal which names exist.
        let (id, stored) = match row {
            Some((id, h)) => (Some(id), h),
            None => (None, hash("unknown user")?),
        };
        let ok = PasswordHash::new(&stored).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok());
        match id.filter(|_| ok) {
            Some(id) => {
                self.failures.lock().unwrap().remove(&ip);
                self.session(id)
            }
            None => {
                self.failed(ip);
                bail!("wrong name or password")
            }
        }
    }
    fn session(&self, user: i64) -> Result<String> {
        let token = format!("{:032x}{:032x}", rand::random::<u128>(), rand::random::<u128>());
        let c = self.db.conn();
        c.execute("DELETE FROM sessions WHERE expires<?", [now_ms()])?;
        // Only the hash is stored, so a leaked database does not contain usable sessions.
        c.execute("INSERT INTO sessions VALUES (?,?,?)", params![digest(&token), user, now_ms() + SESSION_DAYS * 86_400_000])?;
        c.execute("UPDATE users SET signed_in=? WHERE id=?", params![now_ms(), user])?;
        Ok(token)
    }
    pub fn logout(&self, token: &str) {
        let _ = self.db.conn().execute("DELETE FROM sessions WHERE token=?", [digest(token)]);
    }
    pub fn check(&self, token: Option<&str>) -> Option<User> {
        if let Some(t) = token {
            let u = self
                .db
                .conn()
                .query_row(
                    "SELECT u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user WHERE s.token=? AND s.expires>?",
                    params![digest(t), now_ms()],
                    |r| Ok(User { id: r.get(0)?, name: r.get(1)?, role: role(&r.get::<_, String>(2)?) }),
                )
                .optional()
                .ok()?;
            if u.is_some() {
                return u;
            }
        }
        (self.setup_code().is_none() && crate::station::Settings::load(&self.db).guests).then(|| User { id: 0, name: "guest".into(), role: Role::Guest })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const IP: IpAddr = IpAddr::V4(std::net::Ipv4Addr::LOCALHOST);

    #[test]
    fn setup_needs_the_code_and_works_once() {
        let a = Auth::new(Db::memory().unwrap()).unwrap();
        let code = a.setup_code().unwrap();
        assert!(a.setup(IP, "nope", "op", "correct horse").is_err());
        assert!(a.setup(IP, &code, "op", "short").is_err());
        let t = a.setup(IP, &code, "op", "correct horse").unwrap();
        assert_eq!(a.check(Some(&t)).unwrap().role, Role::Admin);
        assert!(a.setup(IP, &code, "evil", "correct horse").is_err());
        assert!(a.check(None).is_none(), "guests are off by default");
        a.logout(&t);
        assert!(a.check(Some(&t)).is_none());
    }

    #[test]
    fn guessing_is_throttled() {
        let a = Auth::new(Db::memory().unwrap()).unwrap();
        a.add("op", "correct horse", Role::Admin).unwrap();
        for _ in 0..6 {
            assert!(a.login(IP, "op", "wrong").is_err());
        }
        let e = a.login(IP, "op", "correct horse").unwrap_err().to_string();
        assert!(e.contains("too many"), "{e}");
        assert!(a.login("10.0.0.9".parse().unwrap(), "OP", "correct horse").is_ok());
    }

    #[test]
    fn password_change_ends_other_sessions() {
        let a = Auth::new(Db::memory().unwrap()).unwrap();
        a.add("op", "correct horse", Role::Admin).unwrap();
        let (one, two) = (a.login(IP, "op", "correct horse").unwrap(), a.login(IP, "op", "correct horse").unwrap());
        let u = a.check(Some(&one)).unwrap();
        assert!(a.change_password(IP, &u, &one, "wrong", "battery staple").is_err());
        a.change_password(IP, &u, &one, "correct horse", "battery staple").unwrap();
        assert!(a.check(Some(&one)).is_some() && a.check(Some(&two)).is_none());
        assert!(a.login(IP, "op", "battery staple").is_ok());
    }

    #[test]
    fn last_admin_stays() {
        let a = Auth::new(Db::memory().unwrap()).unwrap();
        let id = a.add("op", "correct horse", Role::Admin).unwrap();
        assert!(a.remove(id).is_err());
        assert!(a.add("OP", "correct horse", Role::Listener).is_err());
    }
}
