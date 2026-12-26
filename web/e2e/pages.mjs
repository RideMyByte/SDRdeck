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
  await p.context().close();
}
check(errors.length === 0, `no errors on the pages ${errors.join('; ')}`);
await browser.close();
