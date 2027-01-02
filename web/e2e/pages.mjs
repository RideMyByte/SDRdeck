import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const { BASE: base, PUBLIC: open, CODE: code } = process.env;
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const check = (good, what) => { console.log(good ? 'ok  ' : 'FAIL', what); if (!good) process.exitCode = 1; };

/** A page whose visibility, clock and connections the test controls. */
async function visit(url, clock) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 } });
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  if (clock) await p.clock.install();
  await p.addInitScript(() => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    window.sight = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
    const Plain = window.WebSocket;
    window.socks = []; window.sent = []; window.got = [];
    window.WebSocket = class extends Plain {
      constructor(...a) { super(...a); window.socks.push(this); this.addEventListener('message', (m) => typeof m.data === 'string' && window.got.push(JSON.parse(m.data))); }
      send(m) { window.sent.push(JSON.parse(m)); super.send(m); }
    };
  });
  await p.goto(url);
  return p;
}
const connected = (p) => p.waitForFunction(() => window.socks.some((s) => s.readyState === 1));
const live = (p) => p.evaluate(() => window.socks.filter((s) => s.readyState < 2).length);
const sent = (p, type) => p.evaluate((t) => window.sent.filter((m) => m.type === t).length, type);
const received = (p, type) => p.waitForFunction((t) => window.got.some((m) => m.type === t || m.code === t), type, { timeout: 20_000 }).then(() => true, () => false);
const shows = (p, text) => p.getByText(text).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
const see = (p, hidden) => p.evaluate((h) => window.sight(h), hidden);
/** Waits until the receiver is there. */
const at = (p, freq) => p.waitForFunction((f) => Math.abs(window.got.filter((m) => m.type === 'status').at(-1)?.edge.device.tuning.center - f) < 1e6, freq, { timeout: 10_000 }).then(() => true, () => false);
const listen = (p, freq, mode) => p.evaluate(([freq, mode]) => window.socks.at(-1).send(JSON.stringify({ type: 'listen', freq, mode })), [freq, mode]);
async function signIn(clock) {
  const p = await visit(base, clock);
  await p.locator('input[type=password]').waitFor();
  await p.locator('input[name=name]').fill('op');
  await p.locator('input[type=password]').fill('correct horse');
  await p.locator('form button').first().click();
  await connected(p);
  return p;
}

const r = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'op', password: 'correct horse' }) });
check(r.ok, 'the first account can be set up');

// The range of a frequency around the station, from measured values of the ionosphere.
{
  const p = await signIn(), now = Date.now(), iso = (t) => new Date(t).toISOString().slice(0, 19);
  await p.route('**/api/state', async (r) => { const response = await r.fetch(); await r.fulfill({ response, json: { ...await response.json(), position: { lat: 51, lon: 7 } } }); });
  await p.route('**/api/propagation', (r) => r.fulfill({ json: { time: now, sun: { solarflux: '105', sunspots: '86', kindex: '3', xray: 'B6.2' }, bands: [], vhf: [], sondes: [{ name: 'Dourbes, Belgium', km: 236, muf: 9.4, fof2: 2.75, foes: null, time: iso(now - 600e3) }] } }));
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/map'; }); await p.reload();
  const box = p.locator('.mapreach'), zones = p.locator('.leaflet-reach-pane path.rczone');
  await p.getByRole('button', { name: 'Range', exact: true }).click(); await box.waitFor();
  check(/Handheld/.test(await box.innerText()) && await zones.count() === 3, 'above short wave the horizon counts');
  await box.getByLabel('Frequency').fill('7.1'); await box.getByLabel('Frequency').press('Enter');
  await box.getByText('Dead zone').waitFor(); await p.waitForTimeout(200);
  check(await zones.count() === 3 && /Dead zone/.test(await box.innerText()) && /MUF.*9[.]4 MHz/.test(await box.innerText()), 'a frequency can be entered: ground wave, dead zone, sky wave');
  check(await sent(p, 'listen') === 0, 'without moving the receiver');
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/reach.png` });
  await p.locator('.rcbands').getByRole('button', { name: '15 m' }).click();
  await p.waitForFunction(() => document.querySelectorAll('.rczone').length === 1, null, { timeout: 4000 }).catch(() => {});
  check(/into space/.test(await box.innerText()) && await zones.count() === 1, 'a closed band says so');
  // While the map still moves it takes no taps.
  await p.waitForTimeout(700); const r = await p.locator('.map').boundingBox(); await p.mouse.click(r.x + r.width / 2, r.y + r.height * 0.8);
  check(await box.getByText('From there').waitFor({ timeout: 4000 }).then(() => true, () => false) && /Best near/.test(await box.innerText()) && await p.locator('.rctarget').count() === 1, 'a tap on the map tells which bands reach that place');
  if (process.env.PAGES) { await box.evaluate((e) => (e.scrollTop = 170)); await p.screenshot({ path: `${process.env.PAGES}/reach-from.png` }); }
  await p.locator('.rcbands').getByRole('button', { name: '40 m' }).click(); await box.getByRole('button', { name: 'Show all' }).click(); await p.waitForTimeout(1200);
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/reach-all.png` });
  check((await box.boundingBox()).height < 60 && await p.evaluate(() => { const r = [...document.querySelectorAll('.rczone')].at(-1).getBoundingClientRect(); return r.width > 200 && r.width < 392; }), 'all of it fits a phone'); await box.getByRole('button').click();
  await box.getByRole('button', { name: 'Fold' }).click(); check((await box.boundingBox()).height < 60, 'it can be made small');
  await box.getByRole('button').click(); await p.setViewportSize({ width: 1300, height: 844 }); await p.waitForTimeout(500);
  await p.locator('.rcbands').getByRole('button', { name: '40 m' }).click(); if (process.env.PAGES) { await p.evaluate(() => document.querySelector('.leaflet-control-zoom-out').click()); await p.waitForTimeout(500); await p.evaluate(() => document.querySelector('.leaflet-control-zoom-out').click()); await p.waitForTimeout(1500); await p.screenshot({ path: `${process.env.PAGES}/reach-wide.png` }); }
  await box.getByRole('button', { name: 'Close', exact: true }).click(); await p.waitForFunction(() => !document.querySelector('.rczone, .mapreach'), null, { timeout: 4000 }).catch(() => {}); check(await box.count() === 0 && await zones.count() === 0, 'and closed again');
  await p.context().close();
}
// The weather by the sensors around the station, with the reasons for choosing them.
{
  const p = await signIn(), now = Date.now(), step = 600e3, t0 = Math.floor(now / step) * step;
  const curve = (f) => Array.from({ length: 140 }, (_, i) => i).filter((i) => i < 60 || i > 80).map((i) => ({ time: t0 - (140 - i) * step, ...f(i) }));
  const s = (source, status, why, now_, curve = [], more = {}) => ({ source, decoder: 'sensors', freq: 433.9e6, status, why, heard: 90, share: 0.9, low_battery: false, km: null, now: { time: t0 - step, ...now_ }, curve, ...more });
  await p.route('**/api/outdoor?**', (r) => r.fulfill({ json: { since: now - Number(new URL(r.request().url()).searchParams.get('hours')) * 3600e3, step, stored: true, sensors: [
    s('Bresser-7in1 12485', 'outside', 'station', { temp: 7.7, hum: 83, wind: 4, gust: 12, dir: 225, rain: 0, uv: 0 }, curve((i) => ({ temp: 6 + 3 * Math.sin(i / 25), hum: 80 + 9 * Math.cos(i / 25), wind: 4 + (i % 7), gust: 9 + (i % 9), rain: Math.max(0, i - 90) * 0.1 }))),
    s('inFactory-TH 139', 'outside', 'like', { temp: 7.1, hum: 75 }, curve((i) => ({ temp: 5.4 + 3 * Math.sin(i / 25), hum: 74 + 8 * Math.cos(i / 25) })), { low_battery: true }),
    s('DB0XYZ-10', 'outside', 'station', { temp: 10, hum: 71, wind: 10, press: 1017.1 }, curve((i) => ({ temp: 7 + 3 * Math.sin(i / 25), press: 1012 + i / 25 })), { km: 42 }),
    s('LaCrosse 21', 'inside', 'warm', { temp: 21.3, hum: 45 }), s('WEC-2103 0', 'odd', 'broken', {}) ] } }));
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/results/weather'; }); await p.reload();
  const box = p.locator('.outdoor'); await box.waitFor();
  check(await box.locator('.odchart').count() === 5 && /7[.]4/.test(await box.locator('.odnow').innerText()), 'the weather is measured by the sensors nearby');
  check(await box.locator('.odchart').first().locator('path').first().evaluate((e) => (e.getAttribute('d').match(/M/g) ?? []).length) === 2, 'a gap stays a gap');
  await box.locator('.odchart svg').first().hover({ position: { x: 60, y: 40 } }); check(await box.locator('.cross').count() === 5, 'the pointer reads all curves at once');
  await box.getByText('Not used').click(); check(/as warm as a room/.test(await box.innerText()) && /impossible values/.test(await box.innerText()), 'and it says why others are left out');
  check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the weather fits a phone');
  if (process.env.PAGES) { await p.setViewportSize({ width: 390, height: 1500 }); await p.waitForTimeout(300); await p.screenshot({ path: `${process.env.PAGES}/outdoor.png` }); await p.setViewportSize({ width: 1300, height: 1100 }); await p.waitForTimeout(300); await p.screenshot({ path: `${process.env.PAGES}/outdoor-wide.png` }); }
  await p.context().close();
}
// Temperatures of amateur weather stations: at the station while it is heard, later as a value for the area.
{
  const p = await signIn(), now = Date.now(), air = (source, lat, lon, minutes, temp) => ({ source, lat, lon, time: now - minutes * 60e3, temp, hum: 78, wind: 3, press: 1013.3 });
  const pos = (source, lat, lon, minutes, text) => ({ category: 'aprs', source, name: null, lat, lon, time: now - minutes * 60e3, text: `${source}: ${text}`, freq: 144.8e6, track: [[lat, lon, now - minutes * 60e3]] });
  await p.route('**/api/outdoor/map**', (r) => r.fulfill({ json: [air('N0A', 51.3, 6.8, 20, 8.9), air('N0B', 51.9, 9.4, 600, -0.2)] }));
  await p.route('**/api/positions?**', (r) => r.fulfill({ json: [pos('N0A', 51.3, 6.8, 5, '118/002g004t050r000h78'), pos('N0C', 50.6, 8.2, 5, 'no weather')] }));
  await p.route('**/api/events?category=weather**', (r) => r.fulfill({ json: [] }));
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/map'; }); await p.reload();
  const own = p.locator('.wxh'), area = p.locator('.leaflet-weather-pane .wxs');
  await own.first().waitFor(); await area.first().waitFor();
  check(await own.count() === 1 && /^10°$/.test((await own.innerText()).trim()), 'a weather station that is heard shows its newest temperature');
  check(await area.count() === 1 && /^0° \S/.test((await area.innerText()).trim()), 'one heard earlier is a value for the area, with its time');
  check(await p.locator('.leaflet-marker-pane .mark:not(.home):not(.wxh)').count() === 1, 'others keep their symbol');
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/airs.png` });
  await area.click(); check(/0\.2 °C, 78 %, Wind 3 km\/h, 1,013 hPa/.test(await p.locator('.leaflet-popup').innerText()) && /value for the area/.test(await p.locator('.leaflet-popup').innerText()), 'and tells what it measured');
  await p.locator('.leaflet-popup-close-button').click(); await own.click(); check(/8\.9 °C/.test(await p.locator('.leaflet-popup').last().innerText()), 'so does the station itself');
  await p.context().close();
}
// The settings of the receiver: what differs from the stored ones, the way back, and where to keep them.
{
  const p = await signIn(), settings = () => p.evaluate(() => fetch('/api/settings').then((r) => r.json()));
  await p.setViewportSize({ width: 1300, height: 1000 });
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); localStorage.setItem('tab', JSON.stringify({ v: 'receive' })); location.hash = '#/listen?f=98000&m=wfm'; }); await p.reload(); await connected(p);
  await p.waitForFunction(() => window.got.some((m) => m.type === 'status' && m.edge.device.tuning.gains?.length));
  const now = await p.evaluate(() => window.got.filter((m) => m.type === 'status').at(-1).edge.device.tuning), [name, v] = now.gains[0], then = v > 10 ? v - 7 : v + 7;
  await p.route('**/api/preset?**', (r) => r.fulfill({ json: { tuning: { agc: false, gains: [[name, then]] }, rules: [{ name: 'Mine', from: 87.5e6, to: 108e6 }] } }));
  await p.reload(); await connected(p);
  const box = p.locator('.keep');
  await box.filter({ hasText: 'Changed (stored value)' }).waitFor({ timeout: 8000 });
  if (process.env.PAGES) await box.screenshot({ path: `${process.env.PAGES}/keep1.png` });
  await box.getByRole('button', { name: 'Back to the stored settings' }).click();
  check(await box.filter({ hasText: 'As stored for this frequency' }).waitFor({ timeout: 8000 }).then(() => true, () => false), 'one tap brings the stored settings of the receiver back');
  await box.locator('summary').click(); await box.getByLabel('Store for').selectOption('own');
  await box.locator('.grid input').first().fill('97 MHz'); await box.locator('.grid input').last().fill('99 MHz');
  if (process.env.PAGES) await box.screenshot({ path: `${process.env.PAGES}/keep2.png` });
  await box.getByRole('button', { name: 'Store', exact: true }).click(); await shows(p, 'Receiver settings are kept for');
  const kept = (await settings()).rules.find((r) => r.from === 97e6 && r.to === 99e6);
  check(kept?.tuning.gains.some((g) => g[0] === name && g[1] === then) && kept.tuning.center === undefined, 'settings can be stored for a range of its own');
  await p.evaluate(async () => { const s = await (await fetch('/api/settings')).json(); await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...s, rules: s.rules.filter((r) => r.from !== 97e6) }) }); });
  await p.context().close();
}
// The search for weather balloons: every antenna has its turn, and the best one is named.
{
  const p = await signIn(), idle = { running: false, following: false, manual: false, antenna: null, since: 0, steps: 0, seconds: 44, looks: [], best: null, time: 0, error: null };
  const first = { antenna: 'Antenna A', heard: [] }, asked = [];
  let s = idle;
  await p.route('**/api/sondes/search', (r) => {
    const m = r.request().method(); asked.push(m);
    if (m === 'POST') s = { ...idle, running: true, manual: true, antenna: 'Antenna B', since: Date.now(), steps: 2, looks: [first] };
    if (m === 'DELETE') s = { ...s, following: false, manual: false, error: 'stopped' };
    return r.fulfill({ json: m === 'GET' ? s : { ok: true } });
  });
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/results/sondes'; }); await p.reload();
  const box = p.locator('.balloons'), says = (what, f) => box.filter({ hasText: f }).waitFor({ timeout: 8000 }).then(() => check(true, what), () => check(false, what));
  await box.getByRole('button', { name: 'Search for balloons' }).click();
  await says('the search tells which antenna it listens on', /Listening on/);
  check(await box.locator('progress').getAttribute('max') === '2' && await box.getByRole('button', { name: 'Search for balloons' }).count() === 0, 'and how far it is');
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/balloons-run.png` });
  s = { ...s, running: false, following: true, best: 'Antenna B', time: Date.now(), looks: [first, { antenna: 'Antenna B', heard: [{ freq: 405.3e6, count: 4 }] }] };
  await says('the antenna on which balloons can be read is named', /Best on[^]*nothing[^]*405[.]3/);
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/balloons.png` });
  await box.getByRole('button', { name: 'End the search' }).click();
  await says('the search can be ended', /The search was ended/);
  check(asked.includes('POST') && asked.includes('DELETE'), 'the hub was asked for both');
  await p.context().close();
}
// The first view of a wide screen: no tile runs into the next one.
{
  const p = await signIn(false);
  await p.setViewportSize({ width: 1500, height: 900 });
  await p.locator('.simple .tiles button').first().waitFor();
  check(await p.locator('.simple .tiles button').evaluateAll((v) => v.every((e) => e.scrollWidth <= e.clientWidth)), 'the tiles of the simple view have room for their text');
  await p.context().close();
}

// A forgotten page gives up its connection.
{
  const p = await signIn(true);
  const pass = async (s) => { await p.clock.runFor(s * 1000); await p.waitForTimeout(700); };
  await pass(3);
  await p.locator('button.primary').first().click();
  await pass(1);
  check(await sent(p, 'listen') > 0, 'the play button starts the sound');
  await see(p, true); await pass(240);
  check(await live(p) === 1, 'connected after 4 minutes out of sight');
  await see(p, false); await pass(120);
  check(await live(p) === 1 && await sent(p, 'stop') === 0, 'back in time: the sound goes on');
  await see(p, true); await pass(301);
  check(await live(p) === 0 && await sent(p, 'stop') === 1, 'disconnected and silent after 5 minutes');
  const before = await p.evaluate(() => window.socks.length);
  await pass(1200);
  check(await p.evaluate(() => window.socks.length) === before, 'no new connection while out of sight');
  const n = await sent(p, 'listen');
  await see(p, false); await pass(1);
  check(await shows(p, 'more than 5 minutes'), 'the page says why it stopped');
  await pass(3);
  check(await live(p) === 1 && await sent(p, 'listen') === n, 'connected again, without sound');
  // Telephones stop the timers of a page; only the time goes on.
  await see(p, true); await p.clock.setSystemTime(Date.now() + 9e7); await see(p, false); await pass(3);
  check(await live(p) === 1 && await sent(p, 'listen') === n, 'the same after a frozen page');
  await p.context().close();
}

// Somebody else wants the receiver.
{
  const own = await signIn(), guest = await visit(open);
  await connected(guest);
  await own.waitForTimeout(500);
  await listen(own, 145.5e6, 'nfm');
  check(await at(guest, 145.5e6), 'the operator moves the receiver');
  await listen(guest, 98.4e6, 'wfm');
  check(await shows(own, 'Somebody else would like to use the receiver'), 'the operator is asked');
  check(await shows(guest, 'We are asking'), 'the visitor is told to wait');
  await own.getByRole('button', { name: 'Hand over' }).click();
  check(await shows(own, 'was handed over') && await shows(guest, 'is free now'), 'both learn that it is free');
  await listen(guest, 98.4e6, 'wfm');
  check(await at(guest, 98.4e6), 'the visitor has the receiver');
  // Taken back and kept. The visitor may only move the receiver once a second.
  await listen(own, 145.5e6, 'nfm');
  await at(guest, 145.5e6);
  await guest.waitForTimeout(1500);
  await guest.evaluate(() => { window.got = []; });
  await listen(guest, 98.4e6, 'wfm');
  await own.getByRole('button', { name: 'No, I keep it' }).click();
  check(await received(guest, 'operator'), 'kept: the visitor is refused');
  check(await own.getByRole('alertdialog').count() === 0, 'the question is gone');
  await listen(guest, 98.4e6, 'wfm');
  await own.waitForTimeout(1500);
  check(await own.getByRole('alertdialog').count() === 0, 'and does not come again at once');
}
// Wandering along the band: the receiver follows a drag beyond the edge, and only that.
{
  const p = await signIn();
  await p.getByRole('button', { name: 'Explore' }).click();
  const fall = p.locator('.waterfall .overlay');
  await fall.waitFor();
  await p.waitForFunction(() => window.got.some((m) => m.type === 'status'));
  await p.waitForTimeout(1500);
  const drag = async (dx) => {
    const b = await fall.boundingBox(), y = b.y + b.height * 0.7, x = b.x + b.width / 2;
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y, { steps: 4 }); await p.mouse.move(x + dx, y, { steps: 4 }); await p.mouse.up();
  };
  const centre = () => p.evaluate(() => window.got.filter((m) => m.type === 'status').at(-1).edge.device.tuning);
  const before = await centre();
  await drag(-12); await p.waitForTimeout(800);
  check(await sent(p, 'pan') === 0, 'a finger that slips moves nothing');
  await p.evaluate((f) => window.socks.at(-1).send(JSON.stringify({ type: 'listen', freq: f, mode: 'wfm' })), before.center);
  const width = (await fall.boundingBox()).width;
  await drag(-width * 0.4);
  const wish = before.center + 0.4 * before.rate;
  check(await p.waitForFunction((f) => Math.abs(window.got.filter((m) => m.type === 'status').at(-1).edge.device.tuning.center - f) < 30e3, wish, { timeout: 8000 }).then(() => true, () => false), 'the receiver follows to where the picture was dropped');
  check((await centre()).rate === before.rate, 'the width stays');
  await p.waitForTimeout(600);
  const n = await sent(p, 'pan');
  await p.locator('button[aria-label="+"]').click(); await p.locator('button[aria-label="+"]').click();
  await drag(-40); await p.waitForTimeout(800);
  check(await sent(p, 'pan') === n, 'inside the received range only the picture moves');
  // The parts of an amateur band lie faintly behind the spectrum, and can be switched off.
  await p.evaluate(() => window.socks.at(-1).send(JSON.stringify({ type: 'listen', freq: 145e6, mode: 'nfm' })));
  await p.waitForFunction(() => { const s = window.got.filter((m) => m.type === 'status').at(-1).edge.device.tuning; return Math.abs(s.center - 145e6) < 1e6; }, null, { timeout: 8000 });
  if (await p.locator('.zoomout').count()) await p.locator('.zoomout').click();
  await p.getByRole('button', { name: 'Look of the waterfall' }).click(); await p.waitForTimeout(1500);
  const tones = () => p.evaluate(() => { const c = document.querySelector('.waterfall .overlay'), d = c.getContext('2d').getImageData(0, 3, c.width, 1).data, v = new Set(); for (let i = 0; i < d.length; i += 4) v.add(`${d[i]},${d[i + 1]},${d[i + 2]}`); return v.size; });
  const plan = p.locator('.look').getByLabel('IARU band plan'), withPlan = await tones(); if (process.env.PAGES) await fall.screenshot({ path: `${process.env.PAGES}/plan.png` });
  await plan.uncheck(); await p.waitForTimeout(500); const without = await tones(); await plan.check();
  check(withPlan > without + 2, `the band plan lies behind the spectrum (${withPlan} ${without})`);
  await p.context().close();
}
// The whole range: every amateur band, straight to a part, and on by one picture.
{
  const p = await signIn();
  await p.getByRole('button', { name: 'Explore' }).click();
  await p.waitForFunction(() => window.got.some((m) => m.type === 'status'));
  await p.waitForTimeout(1500);
  const centre = () => p.evaluate(() => window.got.filter((m) => m.type === 'status').at(-1).edge.device.tuning.center);
  const at = (low, high) => p.waitForFunction(([a, b]) => { const c = window.got.filter((m) => m.type === 'status').at(-1).edge.device.tuning.center; return c > a && c < b; }, [low, high], { timeout: 8000 }).then(() => true, () => false);
  // Which programs are installed must not matter here.
  const mode = (id, frequencies) => ({ id, name: id, category: 'spot', class: 'amateur', frequencies, available: true, enabled: true, parser: 'json', input: { low: 100, high: 3000 }, hours: [], follow: null, hunt: null });
  await p.route('**/api/decoders', (r) => r.fulfill({ json: { decoders: [mode('ft8', [7074000]), mode('wspr', [7038600, 14095600]), mode('rtty', [])], active: [] } }));
  await p.route('**/api/decoders/run', async (r) => { const f = r.request().postDataJSON().freq; await p.evaluate((f) => (window.ran = [...(window.ran ?? []), f]), f); return r.fulfill({ json: { ok: true } }); });
  await p.locator('.card.ham .head').click();
  check(await p.locator('.card.ham .chips').first().locator('.chip').count() === 25, 'all amateur bands that the receiver reaches are offered');
  if (process.env.SHOTS) await p.locator('.card.ham').screenshot({ path: `${process.env.SHOTS}/ham.png` });
  await p.locator('.card.ham').getByRole('button', { name: /^6 m/ }).click();
  check(await at(49e6, 52e6), 'a button of a band moves the receiver there');
  await p.locator('.card.ham').getByRole('button', { name: 'WSPR' }).click();
  await p.locator('.card.ham').getByRole('button', { name: /^20 m\s*14/ }).click();
  check(await at(13e6, 15.5e6), 'a digital mode has a button for every band');
  if (process.env.SHOTS) await p.locator('.card.ham').screenshot({ path: `${process.env.SHOTS}/ham.png` });
  await p.locator('.card.ham').getByRole('button', { name: /^Received messages/ }).click();
  const only = p.getByRole('button', { name: 'wspr', exact: true });
  check(await only.waitFor({ timeout: 5000 }).then(() => only.getAttribute('aria-pressed'), () => null) === 'true', 'the received messages of one mode are one click away');
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/log.png` });
  await p.evaluate(() => { location.hash = '#/listen'; });
  await p.locator('.card.ham .head').click();
  await p.locator('.card.ham').getByRole('button', { name: 'RTTY' }).click();
  await p.locator('.card.ham').getByRole('button', { name: /7\.04 MHz/ }).click();
  check(await p.waitForFunction(() => window.ran?.length, null, { timeout: 12000 }).then(() => true, () => false) && (await p.evaluate(() => window.ran)).join() === '7045050', 'the RTTY decoder starts once the receiver is there');
  await p.locator('.card.all .head').click();
  await p.locator('.card.all').getByRole('button', { name: /^Television/ }).click();
  check(await at(470e6, 476e6), 'a part of the whole range starts at its beginning');
  await p.waitForTimeout(1500);
  const before = await centre();
  await p.getByRole('button', { name: 'Further up' }).click(); await p.getByRole('button', { name: 'Further up' }).click();
  await p.waitForTimeout(2500);
  const usable = await p.evaluate(() => window.got.filter((m) => m.type === 'status').at(-1).edge.device.usable_bandwidth);
  check(Math.abs(await centre() - before - 1.8 * usable) < 5e3, 'two quick clicks on the arrow go on by two pictures');
  if (process.env.SHOTS) { await p.locator('.card.all').screenshot({ path: `${process.env.SHOTS}/all.png` }); await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(500); await p.locator('.card.all .head').scrollIntoViewIfNeeded(); await p.screenshot({ path: `${process.env.SHOTS}/all-phone.png` }); }
  check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing sticks out of the page');
  await p.context().close();
}
// The whole spectrum on one scale.
{
  const p = await signIn();
  const shot = (name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false });
  await p.locator('.switch.view button').nth(1).click();
  await p.evaluate(() => { location.hash = '#/bands'; });
  const chart = p.locator('.strip-of'), text = (sel) => chart.locator(sel).allTextContents().then((t) => t.join('|'));
  await chart.locator('.block').first().waitFor();
  // The view is drawn with the next picture of the screen, not at once.
  const drawnWith = async (sel, ...all) => { for (let i = 0; i < 40; i++) { const t = await text(sel); if (all.every((x) => x.test(t))) return true; await p.waitForTimeout(100); } return false; };
  check(await chart.locator('.lane').count() === 9 && /kHz/.test(await text('.tick text')) && /THz|GHz/.test(await text('.tick text')), 'all services from kHz to THz are on one scale');
  check(await chart.locator('.sdr').count() === 1 && await chart.locator('.reach').count() === 1, 'the receiver and its range have their own rows');
  check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the scale fits on a phone');
  await shot('bands-phone');
  await p.getByRole('searchbox').fill('40 m');
  await p.locator('.blocks button', { hasText: '40 m' }).first().click();
  check(await drawnWith('.piece text', /CW|Morse/, /SSB|Voice/) && /7\.04 – 7\.06 MHz/.test(await p.locator('.chosen').innerText()), 'an amateur band shows its parts');
  await shot('bands-40m');
  await p.getByRole('searchbox').fill('Telekom'); await p.locator('.blocks button', { hasText: '1800 MHz ↓' }).click();
  check(await drawnWith('.piece text', /Telekom[^]*O2[^]*Vodafone/) && await p.locator('.chosen a').count() === 0, 'mobile networks have their owners, without a button to listen');
  await p.getByRole('searchbox').fill('145.5'); await p.getByRole('searchbox').press('Enter');
  check(/2 m/.test(await p.locator('.chosen h2').innerText()), 'a frequency finds its band');
  await p.getByRole('searchbox').fill('');
  await p.getByRole('button', { name: 'Everything', exact: true }).click(); await p.waitForTimeout(300);
  const b = await chart.boundingBox(), label = () => chart.locator('svg').getAttribute('aria-label'), all = await label();
  await p.mouse.move(b.x + b.width / 2, b.y + 60); await p.mouse.wheel(0, -600); await p.waitForTimeout(200);
  const near = await label();
  await p.mouse.down(); await p.mouse.move(b.x + b.width / 2 - 90, b.y + 60, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(200);
  check(near !== all && await label() !== near, 'the wheel zooms and dragging moves');
  await p.setViewportSize({ width: 1300, height: 900 }); await p.getByRole('button', { name: 'Everything', exact: true }).click(); await p.waitForTimeout(400); await shot('bands-wide');
  await p.getByRole('button', { name: 'Mobile networks', exact: true }).click(); await p.waitForTimeout(200); await shot('bands-mobile');
  await p.getByRole('button', { name: 'Our receiver', exact: true }).click(); await p.waitForTimeout(200); await shot('bands-own');
  // Three antennas, one of them only for a narrow part inside the range of another.
  const saved = await p.evaluate(async () => {
    const s = await (await fetch('/api/settings')).json(), before = JSON.stringify(s), port = (n) => `Antenna ${n}`;
    s.antennas = [['C', 'Loop', 0, 30e6], ['A', 'Discone', 30e6, 2e9], ['B', 'Dipole', 0, 0]].map(([n, name, from, to]) => ({ port: port(n), name, setup: '', from, to }));
    s.rules = [{ name: '', from: 137e6, to: 138e6, tuning: { antenna: port('B') } }];
    const r = await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) });
    localStorage.setItem('lang', 'de'); localStorage.setItem('theme', '{"v":"dark"}');
    return r.ok && before;
  });
  await p.reload(); await chart.locator('.aerial').first().waitFor({ timeout: 9000 }).catch(() => {});
  const rows = (await chart.locator('.aerial text').allTextContents()).join('|');
  check(!!saved && /Loop/.test(rows) && /Discone/.test(rows) && /Dipole/.test(rows), 'every antenna has its row, also one for a narrow part');
  await shot('bands-antennas');
  await p.evaluate(async (body) => { await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body }); localStorage.setItem('lang', 'en'); localStorage.setItem('theme', '{"v":"system"}'); }, saved);
  await p.reload();
  await p.getByRole('searchbox').fill('FM radio'); await p.locator('.blocks button', { hasText: 'FM radio' }).first().click(); await p.locator('.chosen a.chip').first().click();
  check(await at(p, 97.75e6) && /listen/.test(p.url()), 'a band can be listened to from here');
  // A listener sees the chart without the parts for administrators.
  await p.evaluate(() => fetch('/api/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'ear', password: 'correct horse', role: 'listener' }) }));
  const q = await visit(base), refused = [];
  q.on('response', (x) => { if (x.status() === 403) refused.push(x.url()); });
  await q.locator('input[name=name]').fill('ear'); await q.locator('input[type=password]').fill('correct horse'); await q.locator('form button').first().click(); await connected(q);
  await q.evaluate(() => { localStorage.setItem('pro', '{"v":true}'); location.hash = '#/bands'; location.reload(); });
  const drawn = await q.locator('.strip-of .sdr').waitFor({ timeout: 20000 }).then(() => true, () => false);
  check(drawn && await q.locator('.strip-of .aerial').count() === 0 && !refused.length, `a listener sees the receiver, and nothing is refused${refused.length ? `: ${refused}` : ''}`);
  await q.context().close(); await p.context().close();
}
// The order of the pages, for everybody who may see something else, and addresses of earlier versions.
{
  const names = (p, sel) => p.locator(sel).allTextContents().then((v) => v.map((t) => t.trim()).join('|'));
  const own = await signIn(), asked = [];
  await own.getByRole('button', { name: 'Explore' }).click();
  await own.locator('.shell > nav a').first().waitFor();
  check(await names(own, '.shell > nav a') === 'Listen|Find|Map|Results|Learn|Info', 'six places to explore');
  const now = () => own.evaluate(() => `${document.querySelector('main').className}/${document.querySelector('.parts [aria-current]')?.textContent ?? ''}`);
  const old = { stations: 'page-find/Stations', bands: 'page-find/Bands', plan: 'page-results/Coming up', media: 'page-results/Pictures and recordings', log: 'page-results/Overview', situation: 'page-results/Overview' };
  let all = true;
  for (const [from, to] of Object.entries(old)) { await own.evaluate((h) => { location.hash = `#/${h}`; }, from); await own.waitForTimeout(400); if (await now() !== to) { all = false; console.log(from, await now()); } }
  check(all, 'addresses of earlier versions lead to the new places');
  await own.goBack(); await own.goBack(); await own.waitForTimeout(300);
  check(await now() === old.media, 'the back button of the browser goes from part to part');
  await own.getByRole('button', { name: 'Operate' }).click();
  await own.locator('main.page-plans').waitFor();
  check(await names(own, '.shell > nav a') === 'Plans|Receiver|Decoders|Station|System', 'five places to run the station');
  await own.locator('form [name=name]').fill('Evening'); await own.locator('form button.primary').click();
  check(await own.getByText('Evening').first().waitFor({ timeout: 8000 }).then(() => true, () => false), 'a plan can be made there');
  const wide = [];
  for (const h of ['listen', 'find/stations', 'find/bands', 'learn/path', 'learn/path/am-ssb', 'learn/path/bands/2', 'learn/lookup', 'learn/aids', 'results/overview', 'results/messages', 'results/mesh', 'results/media', 'results/weather', 'results/sondes', 'results/chat', 'results/nodes', 'results/calls', 'results/ahead', 'infos', 'plans', 'device', 'decoders/setup', 'decoders/check', 'station', 'system/alerts', 'system/storage', 'system/accounts', 'settings']) {
    await own.evaluate((h) => { location.hash = `#/${h}`; }, h); await own.waitForTimeout(500);
    const w = await own.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('header').scrollWidth - document.querySelector('header').clientWidth, document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth, document.querySelector('[role=alert]')?.textContent ?? '']);
    if (w[0] > 390 || w[1] > 0 || w[2] > 0 || w[3]) wide.push(`${h} ${w}`);
    if (process.env.PAGES) await own.screenshot({ path: `${process.env.PAGES}/${h.replace('/', '-')}.png` });
  }
  // German words are longer.
  await own.evaluate(() => { localStorage.setItem('lang', 'de'); location.hash = '#/results'; }); await own.reload();
  for (const h of ['results', 'plans']) { await own.evaluate((h) => { location.hash = `#/${h}`; }, h); await own.locator(`main.page-${h}`).waitFor(); await own.waitForTimeout(800); if (await own.evaluate(() => { const b = document.querySelector('header'); return b.scrollWidth > b.clientWidth; })) wide.push(`${h}, German`); }
  check(!wide.length, `every page fits on a phone ${wide.join('; ')}`);
  await own.evaluate(async () => { for (const x of (await (await fetch('/api/planner')).json()).plans) await fetch(`/api/planner/${x.id}`, { method: 'DELETE' }); });
  // On a phone the header holds for everybody, in both languages, with a long frequency, and sound can be stopped anywhere.
  const heads = async (p, who, pages) => {
    const bad = [];
    for (const l of ['de', 'en']) {
      await p.evaluate((l) => localStorage.setItem('lang', l), l); await p.reload(); await p.evaluate(() => { location.hash = '#/listen?f=14095600&m=usb'; }); await p.locator('main.page-listen').waitFor();
      for (const h of pages) for (const width of [360, 390]) {
        await p.setViewportSize({ width, height: 844 }); await p.evaluate((h) => { location.hash = `#/${h}`; }, h); await p.locator(`main.page-${h}`).waitFor(); await p.waitForTimeout(400);
        const over = await p.evaluate(() => { const b = document.querySelector('header'); return b.scrollWidth - b.clientWidth; }); if (over > 0) bad.push(`${who} ${l} ${h} ${width}: ${over}`);
      }
    }
    return bad;
  };
  let tight = await heads(own, 'admin', ['find', 'plans']);
  await own.evaluate(() => { location.hash = '#/find'; }); await own.locator('header .tuned').click(); await own.waitForTimeout(500);
  await own.evaluate(() => { location.hash = '#/plans'; }); await own.locator('main.page-plans').waitFor(); await own.waitForTimeout(300);
  check(await own.locator('header .tuned').isVisible() && await own.evaluate(() => { const b = document.querySelector('header'); return b.scrollWidth <= b.clientWidth; }), 'sound can be stopped while running the station');
  await own.locator('header .tuned').click(); await own.waitForTimeout(500);
  check(!await own.locator('header .tuned').isVisible(), 'and then the button is gone');
  // A busy day.
  const t0 = Date.now(), some = (n, f) => Array.from({ length: n }, (_, i) => f(i)), entry = (i, category, text) => ({ id: 9000 + i, time: t0 - i * 6e4, category, decoder: 'x', freq: 145.5e6, source: `S${i}`, name: null, lat: null, lon: null, alt: null, snr: 9, valid: true, text, data: null });
  await own.route('**/api/today**', (r) => r.fulfill({ json: { counts: ['spot', 'mesh', 'aprs', 'voice', 'sonde', 'weather'].map((category, i) => ({ category, events: 15000 >> i, sources: 900 >> i })), alerts: [], chat: some(5, (i) => entry(i, 'mesh', 'Good evening from the hill, does anybody copy this?')), media: some(4, (i) => entry(20 + i, 'weather', 'Sea weather report')), calls: { count: 312, latest: some(12, (i) => `DL${i}ABC`) } } }));
  await own.route('**/api/situation**', (r) => r.fulfill({ json: { calls: some(200, (i) => ({ call: `DL${i}XY`, khz: 145500, band: '2 m', mode: i % 2 ? 'FM' : 'FT8', last: t0 - i * 6e4, count: i, km: i * 10, locator: 'JO31', name: null })), bands: ['80 m', '40 m', '20 m'].map((band, i) => ({ band, stations: 40 + i, km: 1800, farthest: 'EA8XYZ', sectors: [1, 4, 2, 0, 3, 8, 2, 1], last: t0, heard: t0 })), radio: some(20, (i) => ({ freq: 88e6 + i * 1e6, name: `Radio ${i}`, kind: '', last: t0 })), dab: [], services: some(15, (i) => ({ decoder: `d${i}`, category: 'spot', events: 99, last: t0 })), mesh: [] } }));
  await own.evaluate(() => { location.hash = '#/results'; }); await own.locator('.situation table').first().waitFor();
  check(await own.locator('.situation table').nth(1).locator('tbody tr').count() === 10 && await own.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth), 'a busy day stays readable');
  if (process.env.PAGES) for (const [k, w] of [['h', 390], ['b', 1300]]) { await own.setViewportSize({ width: w, height: 844 }); const h = await own.evaluate(() => document.querySelector('main').scrollHeight + 150); await own.setViewportSize({ width: w, height: h }); await own.waitForTimeout(400); await own.screenshot({ path: `${process.env.PAGES}/voll-${k}.png` }); }
  // The LoRa networks: nothing heard yet, then a day of traffic with gaps.
  await own.evaluate(() => { location.hash = '#/results/mesh'; });
  check(await own.locator('.network').getByText('has not listened to this network').waitFor().then(() => true, () => false), 'a network nobody listened to says so');
  const H = 3600e3, hour = Math.floor(t0 / H) * H, st = (i, more) => ({ mark: `a${i}`, id: `a${i}b2c3d4e5f6`, name: `Repeater with a rather long name ${i}`, role: 'Repeater', lat: 51 + i * 0.06, lon: 7 + (i % 3) * 0.12, sure: i !== 2, ...more });
  await own.route('**/api/mesh/report**', (r) => r.fulfill({ json: { net: 'meshcore', since: t0 - 24 * H, listened: 40000, enough: 11, bands: [{ mhz: 870, secs: 40000, busy: 2400, count: 3100 }], hours: some(24, (i) => ({ hour: hour - (23 - i) * H, secs: i % 5 ? 3600 : 0, busy: i % 5 ? 90 + 60 * Math.sin(i) : 0, ms: 9e4, count: i % 5 ? 130 : 0, copies: 60, damaged: 9 })),
    kinds: [['advert', 300, 9e5], ['channel', 1200, 7e5], ['direct', 700, 4e5], ['damaged', 200, 2e5], ['trace', 100, 5e4]].map(([kind, count, ms]) => ({ kind, count, copies: count >> 1, ms })), broken: { overlap: 130, weak: 50, other: 20 }, hops: { 0: 40, 1: 200, 2: 300, 5: 120, 12: 9 }, marks: { 1: 300, 2: 90 }, routes: { flood: 2000, direct: 300 }, scoped: 20,
    stations: some(14, (i) => st(i, { key: `a${i}`, count: 500 >> i, ms: 9, snr: 4 - i, best: 9, first: t0 - 20 * H, last: t0 - i * 6e4, km: 3 + i * 7, course: i * 40, could: 11, was: 11 - (i % 9), duty: 0.02, peak: i ? 0.04 : 0.12 })).concat([{ mark: '3f', several: 3, key: '3f', count: 40, ms: 1, snr: -3, best: 1, first: t0, last: t0, km: null, course: null, could: 1, was: 1, duty: null, peak: null }]),
    senders: some(12, (i) => st(i, { packets: 40 - i, ms: 9000 - i * 500, kinds: { advert: 40 - i }, least: i, km: i })), important: some(13, (i) => st(i, { key: `a${i}`, packets: 900 >> i, share: 0.6 / (i + 1) })), travelled: 1500,
    links: some(8, (i) => ({ a: st(i), b: st(i + 1), packets: 300 >> i, seen: 400 >> i })), ways: some(7, (i) => ({ way: [st(i), { mark: '3f', several: 3 }, { mark: '77' }, st(i + 2)], count: 40 - i })), flow: [st(0, { count: 90, share: 0.6, ways: [{ way: [], count: 80 }], from: [[1, 40], [3, 9]] }), st(1, { count: 60, share: 0.3, ways: [{ way: [0], count: 40 }, { way: [null, 0], count: 9 }], from: [[3, 12]] }), st(3, { count: 12, share: 0.1, ways: [{ way: [null, 1, 0], count: 12 }], from: [] }), st(4, { count: 1, share: 0.01, ways: [{ way: [1, 0], count: 1 }], from: [] })],
    unclear: 0.18, unknown: 0.3, same: [{ mark: '3f', names: ['Hill', 'Tower', 'Church'], long: true }],
    fresh: [{ id: 'x', name: 'Newcomer', role: 'Client', first: t0 - H, last: t0, lat: null, lon: null, km: null }], silent: [], members: 436 } }));
  await own.locator('.network .chips button').nth(6).click(); await own.locator('.network .tiles b').first().waitFor();
  const page = await own.locator('.network').innerText();
  check(/6\s?%/.test(await own.locator('.network .tiles b').first().innerText()) && /3f \(3×\)/.test(page) && !/undefined|NaN|null/.test(page), 'use, stations and paths of a network');
  check(/65\s?%\s*of them collided/.test(page) && /Too weak\s*25\s?%/.test(page) && /Unclear\s*10\s?%/.test(page), 'why packets are damaged');
  await own.setViewportSize({ width: 390, height: 844 });
  check(await own.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'its page fits a phone');
  if (process.env.PAGES) for (const w of [390, 1300]) { await own.setViewportSize({ width: w, height: 844 }); await own.waitForTimeout(300); const h = await own.evaluate(() => document.querySelector('main').scrollHeight + 150); await own.setViewportSize({ width: w, height: Math.min(6000, h) }); await own.waitForTimeout(500); await own.screenshot({ path: `${process.env.PAGES}/network-${w}.png` }); }
  await own.setViewportSize({ width: 390, height: 844 });
  await own.locator('.network').getByRole('button', { name: 'Show on the map' }).click();
  // This test has no place of its own, so the last stretch to here is not drawn.
  const ways = own.locator('.leaflet-ways-pane'), dots = ways.locator('path.main'), strong = ways.locator('path[stroke="#ffb24a"]');
  await dots.first().waitFor();
  check(await dots.count() === 3 && await own.locator('.leaflet-overlay-pane svg path').count() === 2 && await strong.count() === 0, 'the map shows the most frequent ways of the important stations');
  await dots.last().hover({ force: true }); await strong.first().waitFor();
  check(await strong.count() === 2 && await ways.locator('path[stroke="#ffb24a"][stroke-dasharray]').count() === 1, 'pointing at a station shows its way, with a gap where one is unknown');
  await own.mouse.move(5, 5); await own.waitForTimeout(300);
  check(await strong.count() === 0, 'and only as long as the pointer is there');
  await dots.last().click({ force: true }); await own.locator('.leaflet-popup .key').first().waitFor(); await own.mouse.move(5, 5); await own.waitForTimeout(300);
  check(await strong.count() === 2 && /Most frequent way: \? → .*1 → .*0 → here \(12 of 12\)/.test(await own.locator('.leaflet-popup').innerText()), 'a click holds it and says which way');
  await own.locator('.leaflet-popup-close-button').click(); await own.waitForTimeout(300);
  check(await strong.count() === 0, 'until its window is closed');
  // What has just been heard gets a ring for a while, a packet also its way.
  const arrive = (m) => own.evaluate((m) => window.socks.at(-1).dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) })), m), rings = own.locator('.flash');
  for (const [i, category] of ['aircraft', 'aprs'].entries()) await arrive({ type: 'event', event: { ...entry(500 + i, category, 'x'), time: Date.now(), lat: 51 + i / 10, lon: 7 } });
  await arrive({ type: 'pass', net: 'meshcore', way: [['a1', 51.06, 7.12], null, ['a0', 51, 7]] });
  await rings.nth(3).waitFor(); check(await own.locator('path.passing').count() === 2, 'rings around what was just heard, and the way of a packet');
  await own.waitForTimeout(6800);
  check(await rings.count() === 1 && await rings.getAttribute('data-of') === 'aprs|S501' && await own.locator('path.passing').count() === 0, 'the ring of a station that seldom sends stays longest');
  if (process.env.PAGES) { await own.setViewportSize({ width: 1300, height: 844 }); await own.waitForTimeout(1200); await own.screenshot({ path: `${process.env.PAGES}/ways.png` }); await own.setViewportSize({ width: 390, height: 844 }); }
  // Sharing is off until somebody fills in the region.
  await own.evaluate(() => { location.hash = '#/decoders/setup'; }); const form = own.locator('.share-mesh'); await form.waitFor();
  check(!await form.locator('input[name=on]').isChecked() && !await form.locator('input[name=private]').isChecked(), 'sharing packets is off');
  await form.locator('input[name=on]').check(); await form.locator('button.primary').click(); await own.waitForTimeout(600);
  await own.reload(); await form.waitFor(); await own.waitForTimeout(500);
  check(!await form.locator('input[name=on]').isChecked(), 'and it stays off without a region');
  if (process.env.PAGES) await form.screenshot({ path: `${process.env.PAGES}/share.png` });
  // Somebody with an account who is not an administrator, then a guest.
  const q = await visit(base); q.on('response', (x) => { if (x.status() === 403) asked.push(x.url()); });
  await q.locator('input[name=name]').fill('ear'); await q.locator('input[type=password]').fill('correct horse'); await q.locator('form button').first().click(); await connected(q);
  await q.getByRole('button', { name: 'Explore' }).click();
  await q.evaluate(() => { location.hash = '#/device'; }); await q.waitForTimeout(500);
  check(await q.locator('main.page-listen').waitFor().then(() => true, () => false) && await q.getByRole('button', { name: 'Operate' }).count() === 0, 'running the station is for administrators only');
  await q.evaluate(() => { location.hash = '#/results/calls'; }); await q.waitForTimeout(500);
  check(/Mesh members\|Networks\|Call signs\|Coming up\|Check$/.test(await names(q, '.parts a')), 'a listener keeps call signs, mesh members and the check');
  for (const h of ['results/overview', 'results/ahead', 'results/check', 'results/mesh', 'settings']) { await q.evaluate((h) => { location.hash = `#/${h}`; }, h); await q.waitForTimeout(500); }
  check(!asked.length, `nothing is refused to a listener ${asked}`);
  tight = [...tight, ...await heads(q, 'listener', ['find', 'results'])];
  const g = await visit(open); await connected(g).catch(() => {});
  check(!tight.length, `the header fits for administrators and listeners ${tight.join('; ')}`);
  await q.context().close(); await own.context().close();
}
// Additional receivers: one in the network by hand, one that the hub starts itself.
{
  const p = await signIn();
  await p.getByRole('button', { name: 'Explore' }).click();
  await p.getByRole('button', { name: 'Operate' }).click();
  await p.locator('.shell > nav').getByRole('link', { name: 'Receiver' }).click();
  const box = p.locator('.receivers');
  await box.getByRole('button', { name: '+ LoRa' }).click();
  await box.locator('select').first().selectOption('');
  await box.getByPlaceholder('192.168.1.20:7373').fill('127.0.0.1:17374');
  await box.getByRole('button', { name: 'Save' }).click();
  const state = () => p.evaluate(() => fetch('/api/receivers').then((r) => r.json()));
  const until = async (f) => { for (let i = 0; i < 40; i++) { if (f(await state())) return true; await p.waitForTimeout(500); } console.log(JSON.stringify(await state()).slice(0, 1500)); return false; };
  check(await until((s) => s.running.length === 1 && s.running[0].running && Math.abs(s.running[0].tuning.center - 869.3e6) < 1), 'an additional receiver in the network runs on its frequency');
  await p.waitForFunction(() => /running/.test(document.querySelector('.receivers li')?.textContent ?? ''), null, { timeout: 9000 }).then(() => check(true, 'and the page says so'), () => check(false, 'and the page says so'));
  if (process.env.SHOTS) await box.screenshot({ path: `${process.env.SHOTS}/receivers.png` });
  const put = await p.evaluate(async () => { const s = await (await fetch('/api/settings')).json(); s.receivers.push({ id: 'own', name: '-Own', on: true, source: 'sim', address: '', tuning: { center: 145.3e6, rate: 1536000 }, decoders: ['aprs'] }); return (await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) })).status; });
  check(put === 200 && await until((s) => s.running.some((r) => r.id === 'own' && r.running && r.tuning.rate === 1536000)), 'the hub starts the program for a receiver of its own');
  await p.evaluate(async () => { const s = await (await fetch('/api/settings')).json(); s.receivers = []; await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) }); });
  check(await until((s) => s.running.length === 0), 'and all of them go again');
  await p.context().close();
}
// A recording is announced on every page for as long as it runs, also after a reload.
{
  const p = await signIn();
  await p.getByRole('button', { name: 'Explore' }).click();
  await p.evaluate(async () => { await fetch('/api/planner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Trial', freq: 98.4e6, mode: 'wfm', start: Date.now() - 1000, minutes: 5, repeat: 'once', every: 0 }) }); });
  const bar = p.locator('.recording');
  check(await bar.waitFor({ timeout: 45000 }).then(() => true, () => false) && /Trial.*98\.4/.test(await bar.innerText()), 'a running recording is announced');
  await p.reload();
  let all = true;
  for (const page of ['listen', 'find', 'map', 'results', 'infos', 'plans', 'device', 'decoders', 'station', 'system', 'settings']) {
    await p.evaluate((h) => { location.hash = `#/${h}`; }, page);
    all &&= await p.locator(`main.page-${page}`).waitFor({ timeout: 8000 }).then(() => bar.waitFor({ timeout: 8000 })).then(() => true, () => false);
  }
  check(all, 'on every page');
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/recording.png` });
  // Moving the receiver would end it, so there is a question first.
  const ask = p.locator('dialog.ending'), centre = () => p.evaluate(() => window.got.filter((m) => m.type === 'status').at(-1)?.edge.device.tuning.center / 1e6);
  const leave = async () => { await p.evaluate(() => { location.hash = '#/results/nodes'; }); await p.getByRole('button', { name: /LoRa APRS/ }).first().click(); return ask.waitFor({ timeout: 8000 }).then(() => true, () => false); };
  check(await leave() && /Trial/.test(await ask.innerText()), 'whoever would end a recording is asked');
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/ending.png` });
  await p.keyboard.press('Escape'); await p.waitForTimeout(1500);
  check(!await ask.isVisible() && await bar.isVisible() && Math.abs(await centre() - 98.4) < 1.2, 'saying no keeps it');
  await leave(); await ask.getByRole('button', { name: 'End it and go on' }).click();
  check(await bar.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false), 'saying yes ends it');
  await p.waitForTimeout(4000);
  check(Math.abs(await centre() - 433.175) < 2, 'and the receiver goes where it was sent, and stays there');
  // The same for recordings that rank below people. They begin once nobody has touched the receiver for a minute.
  const plan = (name) => p.evaluate(async (name) => { const json = { 'content-type': 'application/json' };
    await fetch('/api/planner', { method: 'POST', headers: json, body: JSON.stringify({ name, freq: 98.4e6, mode: 'wfm', start: Date.now() - 1000, minutes: 8, repeat: 'once', every: 0 }) });
    const { order } = await (await fetch('/api/planner')).json(), keys = order.map((o) => o.key);
    await fetch('/api/planner/order', { method: 'POST', headers: json, body: JSON.stringify(['listeners', ...keys.filter((k) => k !== 'listeners')]) }); }, name);
  // Pages of the tests before may still listen, and then such a recording waits.
  const open = browser.contexts().filter((c) => c !== p.context()); for (const c of open) await c.close();
  console.log('closed', open.length, 'pages, listening:', await p.evaluate(() => window.got.filter((m) => m.type === 'status').at(-1)?.listeners));
  await plan('Aside');
  check(await bar.waitFor({ timeout: 110000 }).then(() => true, () => false) && /Aside/.test(await bar.innerText()), 'a recording that ranks below people is announced as well');
  check(await leave(), 'and asked about');
  await ask.getByRole('button', { name: 'Keep recording' }).click(); await p.waitForTimeout(1500);
  check(await bar.isVisible() && Math.abs(await centre() - 98.4) < 1.2, 'it goes on');
  await leave(); await ask.getByRole('button', { name: 'End it and go on' }).click();
  check(await bar.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false) && Math.abs(await centre() - 433.175) < 2, 'or makes way');
  await p.waitForTimeout(4000);
  check(!await bar.isVisible() && Math.abs(await centre() - 433.175) < 2, 'and does not take the receiver back at once');
  await p.evaluate(async () => { const { plans } = await (await fetch('/api/planner')).json(); for (const x of plans) await fetch(`/api/planner/${x.id}`, { method: 'DELETE' }); });
  await p.context().close();
}
// Sensors do not say where they are, so the station itself shows them.
{
  const p = await signIn(), t = Date.now(), one = (source, ago, data) => ({ source, decoder: 'sensors', time: t - ago, freq: 433.92e6, text: `${source}: channel 1`, data, count: 4 });
  await p.route('**/api/state', async (r) => { const response = await r.fetch(); await r.fulfill({ response, json: { ...await response.json(), position: { lat: 51, lon: 7 } } }); });
  await p.route('**/api/sensors?**', (r) => r.fulfill({ json: [one('Garden 7', 9e4, { temperature_F: 44.96, humidity: 90, battery_ok: 0 }), one('Weather-7in1 12485', 3e5, { temperature_C: 7.8, humidity: 80, wind_avg_m_s: 0.8, rain_mm: 284, battery_ok: 1 }), one('Door 5', 9e5, {})] }));
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/map'; }); await p.reload(); await connected(p);
  const home = p.locator('.mark.home'), list = p.locator('.leaflet-popup .sensors');
  check(await home.waitFor({ timeout: 8000 }).then(() => true, () => false) && await p.waitForFunction(() => document.querySelector('.mark.home b').textContent === '3', null, { timeout: 5000 }).then(() => true, () => false), 'the station says how many sensors without a place there are');
  await p.evaluate((event) => window.socks.at(-1).dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', event }) })), { id: 88001, time: Date.now(), category: 'sensor', decoder: 'sensors', freq: 433.92e6, source: 'Roof 9', name: 'Roof', lat: null, lon: null, alt: null, snr: 9, valid: true, text: 'x', data: { temperature_C: 8.2 } });
  check(await p.locator('.flash[data-of="sensor|Roof 9"]').waitFor({ timeout: 5000 }).then(() => true, () => false) && await home.locator('b').innerText() === '4', 'one that is heard gets its ring there');
  await home.click({ force: true }); await list.waitFor({ timeout: 5000 }).catch(() => {});
  const said = (await list.count()) ? await list.innerText() : '';
  check(/^Roof 9\s+8\.2 °C/.test(said) && /Garden 7\s+7\.2 °C · 90 % · battery low/.test(said) && /wind 3 km\/h · rain 284 mm/.test(said) && /Door 5\s+channel 1/.test(said), 'and a click shows what all of them measured');
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/sensors.png` });
  await p.context().close();
}
// Clubs on the map, with a prepared list.
{
  const p = await signIn(), club = (code, name, lat, more) => ({ code, name, lat, lon: 10, freqs: [], since: null, link: 'https://example.org/x', ...more });
  await p.route('**/api/clubs', (r) => r.fulfill({ json: [club('X01', 'Mitte', 50, { freqs: [144.7e6, 430.2125e6] }), club('X02', 'Nord', 50, { freqs: [145.25e6], since: 2010 }), club('X03', 'Fern', 50.3)] }));
  await p.getByRole('button', { name: 'Explore' }).click(); await p.evaluate(() => { location.hash = '#/map'; });
  const chip = p.getByRole('button', { name: 'Clubs', exact: true }), marks = p.locator('.leaflet-marker-icon.mark.small');
  await chip.click(); await p.waitForTimeout(400);
  for (let i = 0; i < 8 && !await marks.count(); i++) { await p.locator('.leaflet-control-zoom-in').click(); await p.waitForTimeout(500); }
  check(await marks.count() === 2, 'clubs of one town share a mark');
  await p.locator('.leaflet-marker-icon.mark.small[title*=X01]').dispatchEvent('click');
  const text = await p.locator('.leaflet-popup .details').innerText();
  check(/Mitte \(X01\)/.test(text) && /144[.,]7/.test(text) && /2010/.test(text) && await p.locator('.leaflet-popup a[href="https://example.org/x"]').count() === 2, 'with frequencies, the age of an old one, and links');
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/clubs.png` });
  await p.locator('.leaflet-popup .chip').first().click();
  check(await p.waitForFunction(() => window.sent.some((m) => m.type === 'listen' && m.freq === 144.7e6), null, { timeout: 5000 }).then(() => true, () => false), 'and a click listens there');
  await p.evaluate(() => { localStorage.removeItem('mapClubs'); }); await p.context().close();
}
// Satellite pictures on the map and in the weather, with a prepared answer of the hub.
{
  const p = await signIn(), px = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), shots = process.env.PICTURES;
  const now = Date.now(), corners = shots ? JSON.parse(readFileSync(`${shots}/114/map.json`)).layers.clouds.bounds : [[40, -10], [60, 25]];
  await p.route('**/api/satmaps**', (r) => r.fulfill({ json: { passes: [{ recording: 2, name: 'M2', time: now, layers: { clouds: corners } }, { recording: 1, name: 'M1', time: now - 3600e3, layers: { clouds: corners } }], europe: { clouds: { times: [now] } } } }));
  await p.route('**/api/satmaps/**', (r) => r.fulfill(shots ? { path: r.request().url().includes('europe') ? `${shots}/eu/europe-clouds.jpg` : `${shots}/114/map-clouds.webp` } : { body: px, contentType: 'image/png' }));
  await p.getByRole('button', { name: 'Explore' }).click();
  const soon = new Date(Math.round(now / 432e5) * 432e5), z = `${soon.getUTCDate()}. ${String(soon.getUTCHours()).padStart(2, '0')}Z`;
  const report = (id, minutes, text) => ({ id, time: now - minutes * 60e3, category: 'weather', decoder: 'dwd-lf', freq: 147300, source: null, name: null, lat: null, lon: null, alt: null, snr: null, valid: true, text, data: null });
  const heard = shots ? JSON.parse(readFileSync(`${shots}/../wx.json`)).map((e, id) => ({ ...report(id, 0, e.text), time: e.time, decoder: e.decoder })) : [
    report(3, 50, 'WETTERLAGE:\nEIN STURMTIEF 978 UEBER DER ZENTRALEN NORWEGISCHEN SEE ZIEHT ZUR BARENTSSEE. EIN HOCH 1036 UEBER NORDSPANIEN AENDERT SICH KAUM.\nVORHERSAGE FUER SONNTAG:\n'),
    report(2, 100, `FISCHER (57.0N 6.2E) WT: 7 C\nMO ${z}: SW-W 5-6 7-8 2.5 M\n`)];
  await p.route('**/api/events?category=weather**', (r) => r.fulfill({ json: heard }));
  await p.evaluate(() => { location.hash = '#/map'; });
  await p.getByRole('button', { name: 'Layers', exact: true }).click();
  const box = p.locator('.maplayers'), on = p.locator('.leaflet-satellite-pane img');
  await box.getByRole('button', { name: 'Clouds' }).click();
  await p.waitForTimeout(1500);
  check(await on.count() === 1 && /satmaps\/2\//.test(await on.last().getAttribute('src')), 'only the newest pass lies on the map');
  await p.getByRole('button', { name: 'Timeline' }).click();
  for (let i = 0; i < 2; i++) await p.locator('.timeline .to').press('ArrowLeft');
  check(await p.waitForFunction(() => { const v = [...document.querySelectorAll('.leaflet-satellite-pane img')]; return v.length === 1 && /satmaps\/1\//.test(v[0].src); }, null, { timeout: 5000 }).then(() => true, () => false), 'in the past it is the one of that time');
  await p.locator('.timeline .chips button').nth(2).dispatchEvent('click');
  await p.locator('.timeline .chips button').first().dispatchEvent('click'); await p.getByRole('button', { name: 'Timeline' }).click();
  await box.getByLabel('Picture strength').fill('40');
  check(await p.waitForFunction(() => getComputedStyle(document.querySelector('.leaflet-satellite-pane')).opacity === '0.4', null, { timeout: 5000 }).then(() => true, () => false), 'its strength can be set');
  check(await box.getByRole('button', { name: 'Grey' }).getAttribute('aria-pressed') === 'true' && await box.getByLabel('Wind at sea').isChecked(), 'grey map, clouds and weather are there from the beginning');
  // Rain from the internet, only when asked for.
  const rain = p.locator('.leaflet-rain-pane img'), fetched = []; let there = true;
  await p.route('https://maps.dwd.de/**', (r) => { fetched.push(new URL(r.request().url()).searchParams.get('time')); return there ? r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }) : r.abort(); });
  await p.waitForTimeout(300);
  check(await rain.count() === 0 && !fetched.length, 'no rain is fetched before somebody wants it');
  await box.getByLabel('Show rain').check(); await p.waitForTimeout(900);
  check(await rain.count() === 1 && /Measured/.test(await box.innerText()) && /Deutscher Wetterdienst/.test(await p.locator('.leaflet-control-attribution').innerText()), 'the rain lies on the map, with its time and where it comes from');
  await box.getByRole('slider', { name: /^Time/ }).fill('60'); await p.waitForTimeout(1200);
  check(await rain.count() === 1 && fetched.length === 2 && Date.parse(fetched[1]) - Date.parse(fetched[0]) >= 3600e3, 'and the forecast for the next hour');
  there = false; await box.getByRole('slider', { name: /^Time/ }).fill('30'); await p.waitForTimeout(1200);
  check(await rain.count() === 0 && /cannot be reached/.test(await box.innerText()), 'it says when the weather service cannot be reached');
  await box.getByLabel('Show rain').uncheck();
  const night = () => p.evaluate(() => getComputedStyle(document.querySelector('.leaflet-tile-pane')).filter.includes('invert(1)')), theme = await p.evaluate(() => document.documentElement.dataset.theme);
  const dark = []; for (const t of ['light', 'dark', 'system']) { await p.evaluate((v) => { document.documentElement.dataset.theme = v; }, t); dark.push(await night()); }
  check(dark.every(Boolean), 'the grey map is dark in all colours of the page');
  await p.evaluate((v) => { document.documentElement.dataset.theme = v; }, theme);
  await box.getByRole('button', { name: 'Outlines' }).click();
  await p.waitForTimeout(800);
  check(await p.locator('.leaflet-tile-pane .leaflet-tile').count() === 0, 'the map below can be changed');
  for (const name of ['Highs and lows', 'Warnings', 'Wind at sea', 'Measurements']) await box.getByLabel(name).check();
  await p.waitForTimeout(1200);
  check(await p.locator('.wxa').count() >= 1 && await p.locator('.wxp').count() >= 1, 'wind and pressure systems from the reports');
  if (shots) await p.screenshot({ path: `${process.env.SHOTS}/layers.png` });
  await box.getByRole('button', { name: 'Close', exact: true }).click();
  const legend = await p.locator('.maplegend').innerText();
  check(/Clouds: \d+ (s|min|h)/.test(legend) && !/\d:\d\d/.test(legend), 'the map says how old everything is, and only that');
  await p.locator('.wxp').first().dispatchEvent('click');
  check(await p.locator('.leaflet-popup .details').innerText().then((t) => /received/.test(t), () => false), 'a pressure system tells where it comes from');
  if (shots) {
    await p.screenshot({ path: `${process.env.SHOTS}/map.png` });
    await p.keyboard.press('Escape');
    await p.setViewportSize({ width: 1300, height: 900 }); await p.reload(); await p.waitForTimeout(5000); await p.screenshot({ path: `${process.env.SHOTS}/wide.png` }); await p.setViewportSize({ width: 390, height: 844 });
  }
  await p.evaluate(() => { location.hash = '#/log'; });
  await p.locator('.parts').getByRole('link', { name: 'Weather', exact: true }).click();
  check(await p.locator('.europe img').waitFor({ timeout: 8000 }).then(() => true, () => false), 'the picture of Europe is on the weather page');
  if (shots) { await p.waitForTimeout(1000); await p.screenshot({ path: `${process.env.SHOTS}/weather.png` }); }
  await p.context().close();
}
// Strength of the stations, the call sign book, the clock, the computer, the stored map.
{
  const p = await signIn(), t = Date.now(), pos = (category, source, lat, age = 60e3) => ({ category, source, name: null, lat, lon: 9, alt: null, time: t - age, freq: null, text: source, decoder: 'x', track: [[lat, 9, t - age]] });
  const local = process.env.OFFLINE_MAP, area = local && { km: 25, lat: 51.5, lon: 7.5, detail: 14, bytes: 135e6, day: '20261227', time: 1 };
  await p.route('**/api/positions?**', (r) => r.fulfill({ json: [pos('aircraft', 'A1', 50, 20e3), pos('aircraft', 'A2', 50.5, 95e3), pos('aircraft', 'A3', 49, 300e3), pos('aprs', 'B1', 51, 300e3)] }));
  const asked = [];
  await p.route('**/api/calls?**', (r) => { asked.push(new URL(r.request().url()).searchParams); return r.fulfill({ json: [{ call: 'DL1XYZ', country: null, first: t, last: t, count: 1, freq: 145.5e6, mode: 'nfm', locator: null, peer: null, peer_time: null, name: 'Max', note: '', lat: 48, lon: 11, place: 'position', person: null }] }); });
  if (local) {
    await p.route('**/api/basemap', (r) => r.fulfill({ json: { area, progress: null, error: null } }));
    const file = readFileSync(local);
    await p.route('**/api/basemap/map.pmtiles**', (r) => { const [, a, b] = /bytes=(\d+)-(\d+)/.exec(r.request().headers().range); return r.fulfill({ status: 206, body: file.subarray(+a, +b + 1), headers: { 'content-range': `bytes ${a}-${b}/${file.length}` } }); });
    await p.reload();
  }
  await p.getByRole('button', { name: 'Explore' }).click();
  await p.evaluate(() => { location.hash = '#/map'; });
  await p.getByRole('button', { name: 'Layers', exact: true }).click();
  const box = p.locator('.maplayers'), mark = p.locator('.leaflet-marker-pane .mark.free');
  await mark.first().waitFor({ timeout: 8000 });
  const planes = (n, timeout) => p.waitForFunction((n) => document.querySelectorAll('.leaflet-marker-pane .mark.free').length === n, n, { timeout }).then(() => true, () => false);
  check(await planes(2, 3000), 'live, only aircraft of the last two minutes are there');
  check(await planes(1, 40000), 'and they go when their time is over');
  await p.getByRole('button', { name: 'Timeline' }).click();
  for (let i = 0; i < 1; i++) await p.locator('.timeline .to').press('ArrowLeft');
  check(await planes(3, 5000), 'the past shows them all');
  // The span is only a few points wide, and still both ends and the whole of it can be dragged.
  {
    const layers = p.locator('.maptools').getByRole('button', { name: 'Layers', exact: true }); await layers.dispatchEvent('click');
    const state = () => p.evaluate(() => ['from', 'to'].map((x) => Number(document.querySelector(`.timeline .${x}`).getAttribute('aria-valuenow'))));
    const pull = async (what, dx) => { const r = await p.locator(`.timeline .${what}`).boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y); await p.mouse.move(x + dx, y, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(150); return state(); };
    const chip = (name) => p.locator('.timeline .chips').getByRole('button', { name, exact: true }).dispatchEvent('click');
    await chip('1 h'); await chip('now'); await p.waitForTimeout(150); const start = await state();
    const whole = await pull('span', -80), left = await pull('from', -40), right = await pull('to', 25), past = await pull('to', -120);
    await chip('6 h'); await p.waitForTimeout(150); const longer = await state();
    if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/timeline.png` });
    check(start[0] === 668 && start[1] === 672 && whole[1] - whole[0] === 4 && whole[1] < 640, `the whole span moves (${start} ${whole})`);
    check(left[1] === whole[1] && left[0] < whole[0] - 20 && right[0] === left[0] && right[1] > left[1] + 10, `and each end alone (${left} ${right})`);
    check(past[1] === past[0] + 1 && past[0] < right[0], `an end takes the other one along (${past})`);
    check(longer[1] === past[1] && longer[1] - longer[0] === 24, `another length keeps the end (${longer})`);
    const r = await p.locator('.timeline .track').boundingBox(); await p.mouse.click(r.x + r.width / 2, r.y + 20); await p.waitForTimeout(150); const there = await state();
    check(Math.abs((there[0] + there[1]) / 2 - 336) < 4 && there[1] - there[0] === 24, `a click brings it there (${there})`);
    await layers.dispatchEvent('click');
  }
  await p.locator('.timeline .chips button').nth(2).dispatchEvent('click');
  await p.locator('.timeline .chips button').first().dispatchEvent('click'); await p.getByRole('button', { name: 'Timeline' }).click();
  await planes(1, 5000);
  await box.locator('.slide', { hasText: 'Aircraft' }).locator('input').fill('30');
  await p.waitForTimeout(300);
  const other = await p.locator('.leaflet-marker-pane .mark:not(.free):not(.home)').first().evaluate((e) => Number(e.style.opacity));
  check(Number(await mark.first().evaluate((e) => e.style.opacity)) <= 0.3 && other > 0.9, 'every kind of station has its own strength');
  if (local) {
    await box.getByRole('button', { name: 'Offline' }).click();
    await p.waitForTimeout(6000);
    const drawn = await p.locator('.leaflet-tile-pane canvas').evaluateAll((v) => v.some((c) => new Set(c.getContext('2d').getImageData(0, 0, c.width, c.height).data).size > 8));
    check(drawn, 'the stored map is drawn');
    if (process.env.SHOTS) { await box.getByRole('button', { name: 'Close', exact: true }).click(); await p.screenshot({ path: `${process.env.SHOTS}/offline.png` }); }
  }
  // The wheel stops between two levels, and what is under the pointer stays there.
  {
    const plane = () => mark.first().evaluate((e) => { const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
    const bar = () => p.locator('.leaflet-control-scale-line').evaluate((e) => parseInt(e.textContent) * (/km/.test(e.textContent) ? 1000 : 1) / parseFloat(e.style.width));
    await box.getByRole('button', { name: 'Close', exact: true }).click();
    const [x, y] = await plane(), old = await bar();
    await p.mouse.move(x, y);
    await p.mouse.wheel(0, -72);
    await p.waitForTimeout(1200);
    const [x2, y2] = await plane(), level = Math.log2(old / await bar());
    check(level > 0.2 && level < 0.8 && Math.hypot(x2 - x, y2 - y) < 3, `the wheel zooms without steps, around the pointer (${level.toFixed(2)})`);
    await p.mouse.wheel(0, 72);
    await p.waitForTimeout(1200);
    check(Math.abs(Math.log2(old / await bar())) < 0.05, 'and back again');
  }
  // What comes in, in the corner.
  {
    const log = p.locator('.livelog'), come = (id, category, source, text, more = {}) => p.evaluate((event) => window.socks.at(-1).dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', event }) })), { id, time: Date.now(), category, decoder: 'x', freq: null, source, name: null, lat: null, lon: null, alt: null, snr: null, valid: true, text, data: null, ...more });
    check(await log.locator('li').count() === 0, 'the live log is folded at first');
    await log.getByRole('button', { name: 'Live log' }).click();
    await come(70001, 'aprs', 'DB0LOG-1', 'Weather 7 degrees', { lat: 51.2, lon: 9.1 }); await come(70002, 'aircraft', 'ABC123', 'ABC123 11000 m'); await come(70003, 'aprs', 'DB0LOG-1', 'Weather 8 degrees', { lat: 51.2, lon: 9.1 });
    await p.waitForTimeout(400);
    const top = log.locator('li').first();
    check(/DB0LOG-1.*8 degrees.*2×/s.test(await top.innerText()) && /ABC123/.test(await log.innerText()), 'it shows what comes in, every sender once');
    await log.getByRole('button', { name: 'Aircraft' }).click();
    check(!/ABC123/.test(await log.innerText()), 'without aircraft, if they are too many');
    await top.locator('button').click();
    check(await p.locator('.leaflet-popup .details').waitFor({ timeout: 5000 }).then(() => p.locator('.leaflet-popup .details').innerText()).then((x) => /DB0LOG-1/.test(x), () => false), 'a line leads to its station on the map');
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'and it fits a phone');
    await p.locator('.leaflet-popup-close-button').click();
    // Wide: legend, timeline and log beside each other at the bottom. Narrow: the log above the timeline.
    await p.getByRole('button', { name: 'Timeline' }).click();
    const apart = (w) => p.setViewportSize({ width: w, height: 844 }).then(() => p.waitForTimeout(400)).then(() => p.evaluate(() => { const [t, l] = ['.timeline', '.livelog'].map((s) => document.querySelector(s).getBoundingClientRect()); return [t.right <= l.left, l.bottom <= t.top, Math.abs(t.bottom - l.bottom) < 2]; }));
    const wide = await apart(1500), middle = await apart(1000), phone = await apart(390);
    if (process.env.OUT) { await p.setViewportSize({ width: 1500, height: 844 }); await p.waitForTimeout(500); await p.screenshot({ path: `${process.env.OUT}/line.png` }); await p.setViewportSize({ width: 390, height: 844 }); }
    check(wide[0] && wide[2] && middle[1] && phone[1], `timeline and log do not cover each other (${wide} ${middle} ${phone})`);
    await p.getByRole('button', { name: 'Timeline' }).click(); await log.getByRole('button', { name: 'Live log' }).click();
  }
  await p.locator('.leaflet-control-zoom-in').click({ timeout: 5000 });
  await p.getByRole('button', { name: 'Call sign book' }).click();
  const search = p.getByLabel('Call, name, place, frequency');
  await search.fill('145.5');
  await p.waitForTimeout(900);
  check(Math.abs(Number(asked.at(-1).get('near')) - 145.55e6) < 1e3 && await p.locator('.maptools .found').innerText().then((x) => /^1 \/ 1/.test(x)), 'the book on the map can be searched by frequency');
  await search.fill('Max');
  await p.waitForTimeout(900);
  check(asked.at(-1).get('q') === 'Max', 'and by name');
  await p.getByRole('button', { name: 'Time', exact: true }).click();
  check(/UTC/.test(await p.locator('.load.time .panel').innerText()), 'the clock tells the date and where the time comes from');
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/clock.png` });
  await p.getByRole('button', { name: 'Time', exact: true }).click();
  await p.evaluate(() => { location.hash = '#/system/storage'; });
  await p.locator('.load:not(.time) > button').click();
  check(await p.locator('.load meter').first().waitFor({ timeout: 8000 }).then(() => true, () => false), 'the disks and how full they are');
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/machine.png` });
  await p.context().close();
}
// Saved pages, pictures and manuals.
{
  const p = await signIn();
  await p.getByRole('button', { name: 'Explore' }).click();
  await p.evaluate(() => { location.hash = '#/infos'; });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await p.locator('.infos input[type=file]').setInputFiles([
    { name: 'Antenna.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') }, { name: 'Screen.png', mimeType: 'image/png', buffer: png },
    { name: 'Guide.html', mimeType: 'text/html', buffer: Buffer.from('<!DOCTYPE html><title>Guide</title><p id="t">Text</p><script>document.getElementById("t").textContent = "ran"</script>') }]);
  const card = (name) => p.locator('.shelf article', { hasText: name });
  check(await card('Guide').waitFor({ timeout: 8000 }).then(() => true, () => false) && await p.locator('.shelf article').count() === 3, 'PDF, picture and page can be uploaded');
  check(await card('Screen').locator('img').evaluate((i) => i.decode().then(() => i.naturalWidth === 1, () => false)), 'the picture is shown');
  const [guide] = await Promise.all([p.context().waitForEvent('page'), card('Guide').getByRole('link', { name: 'Guide' }).click()]);
  await guide.waitForLoadState();
  check(await guide.locator('#t').innerText() === 'Text', 'a saved page opens, its scripts do not run');
  await guide.close();
  await p.locator('.infos input[name=url]').fill('http://127.0.0.1:18080/');
  await p.locator('.infos form button').first().click();
  check(await card('127.0.0.1').getByText('not on the public internet').waitFor({ timeout: 20000 }).then(() => true, () => false), 'pages of the own network are refused, and it says so');
  await card('Antenna').getByRole('button', { name: 'Edit' }).click();
  await card('Antenna').or(p.locator('.shelf article:has(form)')).first().locator('textarea').fill('Page 3');
  await p.locator('.shelf form').getByRole('button', { name: 'Save' }).click();
  check(await card('Page 3').waitFor({ timeout: 5000 }).then(() => true, () => false), 'a note can be added');
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/infos.png` });
  const other = await visit(open);
  check((await other.evaluate(() => fetch('/api/infos').then((r) => r.status))) === 404, 'the public entrance knows nothing of it');
  await other.context().close();
  await p.context().close();
}
// The course: the map, a lesson with a model, the radio and questions, the aids, and progress that follows the account.
{
  const p = await signIn(), shot = async (n) => { if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); };
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/find/learn'; }); await p.reload();
  check(await p.locator('.topics').first().waitFor({ timeout: 8000 }).then(() => true, () => false), 'the earlier address of the explanations still works');
  await p.getByRole('link', { name: 'Course' }).first().click(); await p.locator('.chapter').first().waitFor();
  check(await p.locator('.chapter li').count() === 51, 'every lesson is on the map'); await shot('course-map');
  await p.getByRole('link', { name: 'Von AM zu SSB' }).click();
  await p.locator('.model canvas').first().waitFor();
  check(await p.locator('.model canvas').count() === 2, 'a lesson begins with something to play with');
  // Answer everything in the first step; a wrong answer brings the question back.
  const solve = async () => { for (let i = 0; i < 24 && await p.locator('.checkup .answers').count(); i++) { const id = (await p.locator('.asked small').innerText()).slice(0, 5); const wrong = i === 0; const at = await p.evaluate(async ([id, wrong]) => { const right = window.course[id]; return [...document.querySelectorAll('.checkup .answers button > span')].findIndex((x) => (x.innerHTML.trim() === right) !== wrong); }, [id, wrong]); await p.locator('.checkup .answers button').nth(at).click(); if (await p.locator('.checkup .onward').count()) return i + 1; await p.locator('.verdict .primary').click(); } };
  await p.evaluate(async (all) => { const d = document.createElement('span'); window.course = Object.fromEntries(Object.entries(all).map(([k, q]) => { d.innerHTML = `<span>${q.a[0]}</span>`; return [k, d.innerHTML]; })); }, JSON.parse(readFileSync(new URL('../src/course/q-N.json', import.meta.url), 'utf8')));
  await p.locator('.checkup .answers').waitFor();
  check(!await p.locator('.lesson-step .prose').first().isVisible(), 'the explanation is hidden at first');
  await p.locator('.asked').getByRole('button', { name: 'Erklärung' }).click();
  check(await p.locator('.question > .helptext').isVisible(), 'every question can show it');
  check(await solve() === 2 && await p.locator('.question > .helptext').count() === 0 && /1 von 2 richtig/.test(await p.locator('.onward').innerText()), 'two questions, nothing twice, and the help hidden again');
  await p.locator('.onward').getByRole('link', { name: 'Nächster Schritt' }).click(); await p.locator('.practice').waitFor();
  check(await p.locator('.trail .done').count() === 1, 'the finished step is marked'); await shot('course-step');
  await p.locator('.practice .chips .chip').first().click();
  check(await p.locator('.practice .goals .met').first().waitFor({ timeout: 9000 }).then(() => true, () => false), 'the radio in the lesson notices what somebody does');
  for (const m of ['LSB', 'USB']) { await p.locator('.practice .modes').getByRole('button', { name: m }).click(); await p.waitForTimeout(900); }
  check(await p.locator('.practice > .verdict.ok').waitFor({ timeout: 5000 }).then(() => true, () => false), 'the exercise is done'); await p.locator('.practice .set').scrollIntoViewIfNeeded(); await shot('course-radio');
  await p.locator('.practice .dial .primary').click();
  await p.getByRole('button', { name: 'Hilfsmittel', exact: true }).first().click();
  check(await p.locator('.aids img').evaluate(async (i) => { await i.decode(); return i.naturalWidth > 500; }), 'the aids can be faded in'); await shot('course-aids');
  {
    const a = p.locator('.aids'), press = (name) => a.getByRole('button', { name, exact: true }).click();
    await press('Formeln'); check(await a.getByRole('button', { name: '‹ Zurück' }).isDisabled(), 'the first sheet has none before it'); await press('Weiter ›');
    check(/^2 von 11/.test(await a.locator('select option:checked').innerText()), 'the sheets can be turned');
    await press('Frequenzen'); check(await a.locator('img').count() === 2 && await a.locator('.pages .chip').count() === 3, 'the numbers of the band table are explained below it'); await shot('aids-table');
    await press('Nutzungsbestimmungen'); check(await a.locator('img').count() === 1 && await a.locator('img').evaluate(async (i) => { await i.decode(); return i.src.endsWith('afuv-3.webp'); }), 'every sheet has a button'); await shot('aids-notes');
    await press('Rufzeichen'); check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the buttons fit a phone'); await shot('aids-calls');
  }
  await p.locator('.aids').getByRole('button', { name: 'Rechner' }).click(); await p.locator('.calc input').fill('300/145,5'); await p.locator('.calc input').press('Enter');
  check(/2,0618557/.test(await p.locator('.calc output').innerText()), 'the calculator calculates'); await shot('course-calculator');
  await p.keyboard.press('Escape'); check(await p.locator('.aids').count() === 0, 'and put away again');
  await p.waitForTimeout(2500);
  const kept = await p.evaluate(async () => (await fetch('/api/learned')).json());
  check(kept['s:am-ssb.0'] && kept['x:am'] && Object.keys(kept).some((k) => /^NE/.test(k)), 'the account keeps the progress');
  const other = await signIn(); await other.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/learn/path'; }); await other.reload();
  check(await other.getByText('Hier wackelt es noch').waitFor({ timeout: 8000 }).then(() => true, () => false), 'another device shows it, with what is shaky'); await other.context().close();
  // Answers that are pictures must be there to be seen and clicked, and the voice in the game must play.
  // The last step leads into the next lesson, and the instruments of a question are there.
  await p.evaluate(() => { location.hash = '#/learn/path/rst/2'; }); await p.locator('.practice .instruments').waitFor();
  check(await p.locator('.practice .instruments svg').count() === 1 && await p.locator('.practice .instruments canvas').count() === 1, 'a task shows S-meter and oscilloscope');
  await p.locator('.practice').getByRole('button', { name: 'Bild anhalten' }).click(); await p.locator('.practice').getByRole('button', { name: 'Lösung' }).click();
  check(/Eine Schwingung dauert .*Kästchen/.test(await p.locator('.practice .instruments').innerText()), 'and measures what it shows'); await shot('course-instruments');
  await solve(); await p.locator('.onward a').click(); await p.locator('.lead').waitFor();
  check(/#\/learn\/path\/mayi$/.test(await p.evaluate(() => location.hash)) && await p.getByText('Darf ich das mit meiner Amateurfunkstelle?').count() === 1, 'the end of a lesson leads straight into the next one');
  await p.evaluate(() => { location.hash = '#/learn/path/am-ssb/2'; }); await p.locator('.checkup .answers').waitFor();
  for (let i = 0; i < 20 && !await p.locator('.checkup .answers.drawn').count(); i++) {
    await p.locator('.checkup .answers button').first().click(); await p.locator('.checkup .verdict').waitFor();
    if (await p.locator('.checkup .onward').count()) { await p.evaluate(() => { location.hash = '#/learn/path'; }); await p.locator('.chapter').first().waitFor(); await p.evaluate(() => { location.hash = '#/learn/path/am-ssb/2'; }); await p.locator('.checkup .answers').waitFor(); }
    else await p.locator('.verdict .primary').click();
    await p.waitForTimeout(200);
  }
  const drawn = await p.locator('.checkup .answers.drawn button').evaluateAll(async (v) => { let n = 0; for (const b of v) { b.scrollIntoView({ block: 'center' }); const img = b.querySelector('img'); await img.decode(); const r = img.getBoundingClientRect(); if (r.width > 100 && r.height > 40 && b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) n++; } return n; });
  check(drawn === 4, `answers that are pictures can be seen and clicked (${drawn})`); await shot('course-pictures');
  await p.evaluate(() => { location.hash = '#/learn/path/am-ssb/4'; });
  const sound = p.waitForResponse('**/sound/cq.wav', { timeout: 8000 }); await p.getByRole('button', { name: 'Ton an' }).click(); check((await sound).ok(), 'the voice in the game is loaded'); await p.waitForTimeout(700);
  check(await p.getByRole('button', { name: 'Ton aus' }).count() === 1, 'and plays'); await p.getByRole('button', { name: 'Ton aus' }).click();
  // With a schedule and a repeater list, the places of this station come first; an open squelch by itself proves nothing.
  const lesson = async (id) => { for (let i = 0; i < 9; i++) { await p.evaluate(([id, i]) => { location.hash = `#/learn/path/${id}/${i}`; }, [id, i]); await p.waitForTimeout(400); if (await p.locator('.practice').count()) return; } };
  await p.route('**/api/schedule?**', (r) => r.fulfill({ json: [{ khz: 6070, start: 0, stop: 1440, days: '', country: 'D', station: 'Probesender', language: 'D', target: 'Eu', remarks: '', from: 0, to: 0, uncertain: false }] }));
  await p.route('**/api/stations?**', (r) => r.fulfill({ json: /low=145/.test(r.request().url()) ? [{ id: 1, source: 'repeater', freq: 145.7e6, name: 'DB0PROBE', system: 'FM', place: 'Ort', access: '' }] : [] }));
  await p.evaluate(() => { location.hash = '#/learn/path'; }); await lesson('am-ssb');
  check(/Probesender\s*6[.,]07/.test(await p.locator('.practice .chips').first().innerText()), 'broadcasts on the air right now are offered');
  await lesson('repeater');
  check(/DB0PROBE\s*145[.,]7/.test(await p.locator('.practice .chips').first().innerText()), 'repeaters nearby are offered');
  // Morse stations that were read lately stand there with their frequency, and a question offers something to look at.
  await p.route('**/api/events?decoder=cw**', (r) => r.fulfill({ json: [{ id: 1, time: Date.now() - 120e3, category: 'text', decoder: 'cw', freq: 7020600, source: 'N0CALL', valid: true, text: 'TEST', data: null }] }));
  await lesson('plan'); await p.locator('.practice .spots', { hasText: 'N0CALL' }).waitFor({ timeout: 5000 }).catch(() => {});
  check(/N0CALL\s*7[.,]0206/.test(await p.locator('.practice .spots').first().innerText()), 'Morse is offered where it was heard'); await shot('course-spots');
  await p.evaluate(() => { location.hash = '#/learn/path/a-am/3'; });
  { const show = p.getByRole('button', { name: 'Am Empfänger ansehen' }), next = p.locator('.verdict .primary'); await p.locator('.checkup .answers').waitFor();
    for (let i = 0; i < 3 && !await show.count(); i++) { await p.locator('.checkup .answers button').first().click(); await next.click(); await p.waitForTimeout(300); }
    await show.click(); }
  check(/\d (MHz|kHz)/.test(await p.locator('.question .instruments .spots').first().innerText()), 'a question with an oscilloscope offers frequencies'); await p.locator('.question .instruments').scrollIntoViewIfNeeded(); await shot('course-qspots');
  await p.evaluate(() => { location.hash = '#/learn/path/am-ssb/4'; }); await p.getByRole('heading', { name: 'SSB richtig einstellen' }).waitFor(); await p.locator('.checkup .answers').waitFor(); await solve();
  await p.evaluate(() => { location.hash = '#/learn/path/today'; }); check(await p.locator('.answers').waitFor({ timeout: 8000 }).then(() => true, () => false), 'questions of finished steps come back for repetition');
  await p.evaluate(() => { location.hash = '#/learn/path'; }); await p.getByRole('button', { name: 'A', exact: true }).click(); await p.getByRole('button', { name: 'Lektionen Klasse A' }).click();
  check(await p.locator('.chapter li').count() === 46, 'the lessons of class A'); await p.locator('.chapter li a').nth(20).click();
  check(await p.locator('.answers').waitFor({ timeout: 8000 }).then(() => true, () => false), 'with their questions'); await shot('course-a');
  // Every step of every lesson can be opened, fits on a phone and shows no broken number.
  await p.setViewportSize({ width: 390, height: 844 });
  const strange = await p.evaluate(async () => { const out = []; const wait = async (f) => { for (let i = 0; i < 100; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };
    location.hash = '#/learn/path'; await wait(() => document.querySelector('.chapter')); const ids = [];
    for (const c of ['N', 'E', 'A']) { [...document.querySelectorAll('button')].find((b) => b.textContent === `Lektionen Klasse ${c}`).click(); await new Promise((r) => setTimeout(r, 60)); ids.push(...[...document.querySelectorAll('.chapter li a')].map((a) => a.hash)); }
    let steps = 0; for (const id of ids) for (let n = 1, last = 1; n <= last; n++) { location.hash = `${id}/${n}`; if (!await wait(() => document.querySelector('.trail [aria-current=step]')?.hash === `${id}/${n}` && document.querySelector('.lesson-step h2'))) { out.push(`${id}/${n} does not open`); break; } last = document.querySelectorAll('.trail li').length - 1; steps++;
      const box = document.querySelector('.lesson-step'), broken = /.{0,30}(NaN|undefined|Infinity|\*\*).{0,20}/.exec(box.innerText); if (broken) out.push(`${id}/${n} ${broken[0]}`); if (document.documentElement.scrollWidth > innerWidth || box.scrollWidth > box.clientWidth + 1) out.push(`${id}/${n} too wide`); }
    return { ids: ids.length, steps, out }; });
  check(strange.ids === 131 && strange.steps > 300 && !strange.out.length, `every step of every lesson opens (${strange.ids} lessons, ${strange.steps} steps) ${strange.out.slice(0, 12).join('; ')}`);
  await p.context().close();
}
// Explanations: the "i" beside a service, the page of all of them, and the questions of the exam.
{
  const p = await signIn();
  // The programs for FT8 and the others need not be installed where this runs.
  await p.route('**/api/decoders', async (r) => { const v = await (await r.fetch()).json(); for (const d of v.decoders) d.available = d.enabled = true; await r.fulfill({ json: v }); });
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/find/stations'; }); await p.reload();
  let every = true;
  for (const [g, words] of [['FM radio', 'The ordinary radio'], ['Short wave', 'across whole continents'], ['Repeaters', 'A repeater on a hill'], ['CB, PMR, Freenet', 'Radio without an exam']]) {
    await p.locator('.groups').getByRole('button', { name: g, exact: true }).click(); await p.locator('.aboutgroup').click();
    if (!await p.locator('dialog.explain').getByText(words).waitFor({ timeout: 8000 }).then(() => true, () => false)) { every = false; console.log(g); }
    await p.keyboard.press('Escape'); await p.locator('dialog.explain').waitFor({ state: 'detached' });
  }
  check(every, 'every group of stations is explained');
  await p.getByRole('button', { name: 'Data services' }).click();
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/explain-list.png` });
  await p.getByRole('button', { name: 'What is FT8?' }).click();
  const box = p.locator('dialog.explain');
  check(await box.getByText('Computers of radio amateurs').waitFor({ timeout: 8000 }).then(() => true, () => false), 'the "i" beside FT8 explains it');
  check(await box.locator('td').first().innerText() === '12.6 s', 'numbers are written in the English way');
  check(/1\.84 MHz/.test(await box.locator('.chips .chip').first().innerText()), 'the first place to receive it belongs to FT8');
  const answers = box.locator('.answers button');
  await box.getByRole('button', { name: 'N', exact: true }).click(); await answers.first().waitFor();
  check(await answers.count() === 4, 'a question of the exam with four answers');
  check(/NF114|BC213/.test(await box.locator('.exam').innerText()), 'only questions for the chosen class');
  await answers.first().click();
  check(await box.locator('.answers .right').count() === 1 && await box.locator('.verdict').isVisible(), 'the right answer is marked');
  if (process.env.SHOTS) { await box.screenshot({ path: `${process.env.SHOTS}/explain-exam.png` }); await box.evaluate((d) => { d.scrollTop = 0; }); await p.screenshot({ path: `${process.env.SHOTS}/explain-phone.png` }); }
  check(await box.evaluate((d) => d.scrollWidth <= d.clientWidth), 'the window fits a phone');
  await box.getByRole('link', { name: 'All explanations' }).click();
  await p.locator('.topics').first().waitFor();
  check(await p.locator('dialog.explain').count() === 0 && /Answered correctly: \d+ \/ \d+/.test(await p.locator('.learn').innerText()), 'the page of all explanations shows the progress');
  await p.locator('.learn input[type=search]').fill('shooting'); await p.waitForTimeout(200);
  check(await p.locator('.topics li').count() === 1, 'explanations can be searched');
  await p.locator('.topics button').click();
  await p.locator('dialog.explain').getByRole('button', { name: /50\.28/ }).click();
  check(await p.waitForFunction(() => location.hash.startsWith('#/listen'), null, { timeout: 8000 }).then(() => true, () => false), 'an explanation leads to the place on the dial');
  check(await p.locator('dialog.explain').waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false), 'and its window closes');
  if (process.env.SHOTS) { await p.evaluate(() => { location.hash = '#/find/bands'; }); await p.locator('.strip-of').waitFor(); await p.locator('input[type=search]').fill('20 m'); await p.waitForTimeout(500); await p.screenshot({ path: `${process.env.SHOTS}/explain-bands.png` }); }
  await p.unrouteAll({ behavior: 'ignoreErrors' });
  await p.context().close();
}
// One search for everything, from every page.
{
  const p = await signIn();
  // The programs for the decoders are not installed everywhere.
  await p.route('**/api/decoders', async (r) => { const response = await r.fetch(), v = await response.json(); await r.fulfill({ response, json: { ...v, decoders: v.decoders.map((d) => ({ ...d, available: true, enabled: true })) } }); });
  await p.evaluate(() => { localStorage.setItem('pro', JSON.stringify({ v: true })); location.hash = '#/results/overview'; }); await p.reload(); await connected(p);
  const box = p.locator('dialog.seekbox'), field = box.locator('input[type=search]'), gone = () => box.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
  await p.getByRole('button', { name: 'Search everything' }).click(); await field.waitFor();
  check(await field.evaluate((e) => e === document.activeElement), 'the search is ready for typing');
  await field.fill('JS8C');
  const hit = box.locator('.hit').first(); await hit.waitFor();
  check(/^JS8 \(also JS8Call\)/.test(await hit.innerText()) && await hit.locator('.chip').count() >= 8, 'JS8C finds JS8Call with its frequencies');
  check(await box.evaluate((d) => d.scrollWidth <= d.clientWidth), 'the search fits a phone');
  if (process.env.PAGES) await p.screenshot({ path: `${process.env.PAGES}/search-js8.png` });
  const before = await sent(p, 'listen'); await field.press('Enter'); await p.waitForTimeout(300);
  check(await sent(p, 'listen') === before, 'return alone does not move the receiver');
  await hit.getByRole('button', { name: 'Messages' }).click();
  check(await gone() && await p.evaluate(() => location.hash) === '#/results/messages' && await p.locator('.kinds + .groups [aria-pressed=true]').first().innerText().catch(() => '') === 'JS8', 'from there to what JS8 received');
  await p.keyboard.press('Control+k'); await field.fill('js8 40m');
  await box.locator('.hit').first().getByRole('button', { name: /7\.078/ }).click();
  check(await gone() && await p.waitForFunction(() => location.hash.startsWith('#/listen') && window.sent.some((m) => m.type === 'listen' && m.freq === 7078000 && m.mode === 'usb'), null, { timeout: 8000 }).then(() => true, () => false), 'a frequency is tuned in the right mode');
  await p.evaluate(() => document.activeElement?.blur()); await p.keyboard.press('/'); await field.fill('145.5'); await field.press('Enter');
  check(await gone() && await p.waitForFunction(() => window.sent.some((m) => m.type === 'listen' && m.freq === 145500000 && m.mode === 'nfm'), null, { timeout: 8000 }).then(() => true, () => false), 'a typed frequency is tuned with return');
  await p.keyboard.press('Control+k'); await field.fill('meshcore'); await box.locator('.hit').first().getByRole('button', { name: 'Chat' }).click();
  check(await gone() && await p.evaluate(() => location.hash) === '#/results/chat' && /MeshCore/.test(await p.locator('.nets [aria-pressed=true]').innerText()), 'the chat opens with the network');
  await p.keyboard.press('Control+k'); await field.fill('40 m'); await box.locator('.of-bands button').first().click();
  check(await gone() && /40 m/.test(await p.locator('.bandview input[type=search]').inputValue()), 'a band opens in the band view');
  await p.evaluate(() => { location.hash = '#/listen'; }); await p.locator('main.page-listen').waitFor(); await p.evaluate(() => { location.hash = '#/find/bands'; }); await p.locator('.bandview input[type=search]').waitFor();
  check(await p.locator('.bandview input[type=search]').inputValue() === '', 'the next visit there starts without the words');
  await p.keyboard.press('Control+k'); await field.fill('PMR 3'); await box.getByRole('button', { name: /In all stations/ }).click();
  check(await gone() && await p.locator('main.page-find input[type=search]').inputValue() === 'PMR 3', 'all stations with the same words');
  await p.evaluate(() => { location.hash = '#/listen'; }); await p.locator('main.page-listen').waitFor(); await p.evaluate(() => { location.hash = '#/find/stations'; }); await p.locator('main.page-find .groups').first().waitFor();
  check(await p.locator('main.page-find input[type=search]').inputValue() === '', 'and none of them later');
  await p.evaluate(() => { location.hash = '#/listen'; }); await p.locator('main.page-listen').waitFor(); await p.keyboard.press('Control+k'); await field.fill('FT8'); await box.getByRole('button', { name: 'What is FT8?' }).click();
  await p.locator('dialog.explain').getByRole('button', { name: /14\.074/ }).click(); check(await gone() && await p.locator('dialog.explain').waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false), 'listening from an explanation closes both windows');
  await p.keyboard.press('Control+k'); await field.fill('backup'); check(await box.locator('.of-pages a').first().getAttribute('href') === '#/system/storage', 'pages are found by what they are for');
  await field.fill('propagation'); await box.locator('.of-learn button').first().click(); check(await p.locator('dialog.explain').waitFor({ timeout: 8000 }).then(() => true, () => false) && await box.count() === 1, 'an explanation opens above the search');
  await p.keyboard.press('Escape'); await p.locator('dialog.explain').waitFor({ state: 'detached', timeout: 8000 });
  await field.fill('zzqqx'); check(await box.locator('.hit').count() === 0 && /zzqqx/.test(await box.locator('.of-more').innerText()), 'without a hit the messages can be searched');
  await box.getByRole('button', { name: 'In all messages: zzqqx' }).click(); check(await gone() && await p.locator('.filters input[type=search]').inputValue() === 'zzqqx', 'with the same words');
  await p.unrouteAll({ behavior: 'ignoreErrors' });
  await p.context().close();
}
check(errors.length === 0, `no errors on the pages ${errors.join('; ')}`);
await browser.close();
