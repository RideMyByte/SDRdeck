// Shared state: one WebSocket, the receiver and everything both views show.
import { remember } from './recent';
import { serverNow, setClock } from './clock';
import { batch, computed, signal } from '@preact/signals';
import { Player } from './audio';
import { bandAt, isDigital, voiceBand, PASSBAND, SCANS, snap, type Found, type Mode, type ScanRange, usualMode } from './bands';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { cancelSearch } from './dab';
import { cancelFm } from './fm';
import { loadRadio, noteRadio } from './onair';

export interface Tuning { center?: number; rate?: number; antenna?: string; agc?: boolean; gains?: [string, number][]; options?: [string, string][] }
export interface Device {
  info: { id: string; label: string; driver: string; rates: number[]; antennas: string[]; gains: { name: string; min: number; max: number; step: number }[]; has_agc: boolean; freq_min: number; freq_max: number };
  tuning: Tuning; running: boolean; usable_bandwidth: number; error: string | null; overruns: number; peak_dbfs: number;
}
/** How busy a machine is; memory in MiB. */
export interface Host { cores: number; cpu: number; load: number; memory: number; memory_total: number; temperature: number | null; own_cpu: number | null; own_memory: number | null }
export interface Edge { connected: boolean; name: string; device: Device; host: Host | null; error: string | null }
export interface Ev { id: number; time: number; category: string; decoder: string; freq: number | null; source: string | null; name: string | null; lat: number | null; lon: number | null; alt: number | null; snr: number | null; valid: boolean; text: string; data: any }
export interface Meter { level: number; noise: number | null; open: boolean; ctcss: number | null; stereo: boolean; freq: number }
export interface Info { version: string; name: string; setup: boolean; guests: boolean; user: { id: number; name: string; role: 'public' | 'guest' | 'listener' | 'admin' } | null; position: { lat: number | null; lon: number | null } | null }
export interface Job { key: string; name: string; freq: number; mode: string; start: number; end: number; record: string; pass: { elevation: number; azimuth: number[] } | null; satellite: number | null; small: boolean; plan: number | null; auto: boolean; yields: string | null; soft: boolean }
export interface DecoderInfo { id: string; name: string; category: string; class: 'public' | 'amateur' | 'other'; frequencies: number[]; available: boolean; enabled: boolean; parser: string; input: { low: number; high: number }; hours: [string, string][]; follow: string | null; hunt: { ranges: [number, number][] } | null }
export interface Active { decoder: string; name: string; freq: number; low: number; high: number; manual: boolean; paused: boolean; running: boolean; events: number; last_event: number | null; last_text: string | null; level: number | null; error: string | null }
export interface Spectrum { center: number; span: number; bins: Uint8Array }

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  setClock(r.headers.get('date'));
  const j = await r.json().catch(() => ({ error: r.statusText }));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j;
}
/** Signal that survives a reload. */
export function stored<T>(key: string, def: T) {
  let v = def;
  try {
    const s = localStorage.getItem(key);
    if (s !== null) v = { v: def, ...JSON.parse(s) }.v;
  } catch { /* keep the default */ }
  const s = signal<T>(v);
  s.subscribe((x) => localStorage.setItem(key, JSON.stringify({ v: x })));
  return s;
}

export const info = signal<Info | null>(null);
export const online = signal(false);
export const edge = signal<Edge | null>(null);
export const listeners = signal(0);
/** Signed-in accounts with the page open; null when not told. */
export const present = signal<string[] | null>(null);
/** The server's load; `same` if the receiver runs on the same machine. */
/** Where the time comes from, as chrony on the hub sees it; null without chrony. */
export interface Clock { source: 'internet' | 'gps' | 'dcf77' | 'other' | 'none'; synced: boolean; error: number; visit: number | null; internet?: number | null; gps?: number | null; dcf77?: number | null }
export const server = signal<{ host: Host | null; same: boolean; clock: Clock | null }>({ host: null, same: false, clock: null });
export const meter = signal<Meter | null>(null);
export const events = signal<Ev[]>([]);
/** The LoRa packet that has just arrived, with the stations it came through: name and place, null where that is unknown. */
export const passing = signal<{ net: string; way: ([string, number, number] | null)[] } | null>(null);
export const signals = signal<Found[]>([]);
/** FM stations in range, frequency and strength, and how many of them still have to be identified. */
export const fm = signal<[number, number][]>([]);
export const fmLeft = signal(0);
/** Uneven noise, a sign of interference: size in dB and distance of the humps in Hz. */
export const ripple = signal<{ db: number; every: number | null } | null>(null);
export const decoders = signal<{ decoders: DecoderInfo[]; active: Active[] }>({ decoders: [], active: [] });
export const loadDecoders = () => api('GET', '/decoders').then((d) => (decoders.value = d)).catch(() => {});
/** Digital voice on the channel being heard. */
export interface Talk { system: string; slot: number | null; call: string | null; id: number | null; alias: string | null; target: string | null; group: boolean; message: string | null; person?: { name: string; city: string; country: string } }
export const digital = signal<{ system: string; freq: number; talks: Talk[] } | null>(null);
/** Digital radio: the block being received and its stations. */
export interface DabService { sid: number; name: string; kind: string | null }
export const dab = signal<{ freq: number; ensemble: string | null; services: DabService[]; playing: number | null; format: string | null; text: string | null } | null>(null);
const dabService = stored<number | null>('dabService', null);
/** Play a station of the block at `f`. A search runs without sound. */
export function hearDab(f: number, sid: number | null, silent = false) {
  if (!silent) cancelSearch();
  if (freq.value !== f || mode.value !== 'dab') dab.value = null;
  dabService.value = sid;
  tune(f, 'dab', true);
  if (!playing.value) play();
  player.setVolume(silent ? 0 : volume.value, !silent);
}
/** Tune without sound, for a search. */
export function hearQuietly(f: number, m: Mode) {
  quiet = true;
  tune(f, m);
  quiet = false;
  if (!playing.value) play();
  player.setVolume(0);
}
let quiet = false;
/** A recording that keeps the receiver where it is. */
export interface Running { key?: string; name: string; freq: number; end: number; /** People rank above it. */ soft?: boolean; /** Only decoders at work, nothing is stored. */ decode?: boolean }
export const recording = signal<Running | null>(null);
/** The receiver stays where it is, unless somebody agrees to end what is running. */
export const holds = (r: Running | null) => !!r && !(r.soft && r.decode);
const mayEnd = (r: Running) => info.value?.user?.role === 'admin' || !!r.soft && info.value?.user?.role === 'listener';
/** Moving the receiver is not possible, not even after a question. */
export const fixed = () => holds(recording.value) && !mayEnd(recording.value!);
/** A sentence with the time at which a recording ends, for people who do not know what it is about. */
export const until = (key: Key, end: number) => tr(key).replace('{t}', new Date(end).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' }));
/** Announcement of a planned recording. */
export const planned = signal<{ phase: 'soon' | 'start' | 'end'; job: Job; retune: boolean } | null>(null);
export const toast = signal<string | null>(null);
/** Until when this page may answer whether somebody else gets the receiver; null while nobody asks. */
export const asked = signal<number | null>(null);
export const pro = stored('pro', false);
/** Came through the public entrance, which has the simple view only. */
export const visitor = computed(() => info.value?.user?.role === 'public');
export const showMarkers = stored('markers', true);
export const freq = stored('freq', 98e6);
export const mode = stored<Mode>('mode', 'wfm');
export const pass = stored<[number, number]>('pass', PASSBAND.wfm);
export const squelch = stored<number | null>('squelch', null);
/** The squelch finds its level by itself. */
export const autoSquelch = stored('autoSquelch', false);
/** Noise reduction, 0 to 1. */
export const denoise = stored('denoise', 0);
/** Against clicks and against whistles. */
export const blanker = stored('blanker', false);
export const notch = stored('notch', false);
/** Like a radio set to DMR: digital voice only, never the analogue sound of the channel. */
export const digitalOnly = stored('digitalOnly', false);
export const volume = stored('volume', 0.8);
export const codec = stored<'opus' | 'pcm'>('codec', 'opus');
/** Older choice; only decides what the map begins with. */
export const tiles = stored('tiles', true);
export const theme = stored<'system' | 'dark' | 'light'>('theme', 'system');
export const playing = signal(false);
export const view = signal({ center: 0, span: 0 });
export const admin = computed(() => info.value?.user?.role === 'admin');
/** Received range: full span and the part without filter losses. */
export const span = computed(() => {
  const d = edge.value?.device;
  return { center: d?.tuning.center ?? 0, full: d?.tuning.rate ?? 0, usable: d?.usable_bandwidth ?? 0 };
});

/** The scanner as the server reports it; null while it is off. */
export interface Scan { state: 'search' | 'hold'; freq: number | null; windows: number }
export const scan = signal<Scan | null>(null);
export const scanIds = stored<string[]>('scanIds', ['2m', '70cmr']);
export const scanOwn = stored<ScanRange[]>('scanOwn', []);
export const scanHang = stored('scanHang', 3);
export const scanLocked = stored<number[]>('scanLocked', []);
/** Channels on which the scanner stopped, latest first. */
export const heard = signal<{ freq: number; mode: Mode; last: number; times: number }[]>([]);

/** Channels the scanner left because nobody spoke. */
export const dull = signal<number[]>([]);

const player = new Player();
let ws: WebSocket | null = null;
let toastTimer = 0;
export const spectrumListeners = new Set<(s: Spectrum) => void>();

export function say(s: string, ms = 5000) {
  toast.value = s;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.value = null), ms);
}
/** What was last asked of the receiver, to do it again after a question. */
interface Command { type: string; [k: string]: unknown }
interface Dial { freq: number; mode: Mode; pass: [number, number]; service: number | null }
let last: { m: Command; at: Dial } | null = null;
const dial = (): Dial => ({ freq: freq.value, mode: mode.value, pass: pass.value, service: dabService.value });
function setDial(d: Dial) {
  batch(() => { freq.value = d.freq; mode.value = d.mode; pass.value = d.pass; dabService.value = d.service; });
}
function send(m: Command) {
  if (['listen', 'look', 'pan', 'scan', 'tune'].includes(m.type)) last = { m, at: dial() };
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

export async function refresh() {
  if (asleep) return;
  try {
    info.value = await api<Info>('GET', '/state');
    if (visitor.value) pro.value = false;
  } catch {
    setTimeout(refresh, 3000);
    return;
  }
  if (info.value.user) connect();
}

/** Out of sight this long, a page gives up its connection and its sound, so that a forgotten tab does not keep the receiver. The hub enforces the same time. */
const BACKGROUND = 5 * 60_000;
let hiddenAt: number | null = document.hidden ? Date.now() : null, asleep = false, slept = false, leaveTimer = 0;
/** Close the connection without waiting for the other side, which may be long gone. */
function leave() {
  const s = ws;
  ws = null;
  online.value = false;
  asked.value = null;
  s?.close();
}
function sayHidden() {
  send({ type: 'background', hidden: hiddenAt !== null, for_ms: hiddenAt === null ? 0 : Math.max(0, Date.now() - hiddenAt) });
}
function fallAsleep() {
  if (asleep) return;
  asleep = true;
  // Ends the sound for good: coming back hours later must not move the receiver or start to play. A recording is saved.
  slept = playing.value;
  stop();
  leave();
}
function sight() {
  clearTimeout(leaveTimer);
  if (document.hidden) {
    hiddenAt ??= Date.now();
    leaveTimer = window.setTimeout(fallAsleep, BACKGROUND);
    sayHidden();
    return;
  }
  // Telephones stop timers, so the page may only learn now that its time was up.
  if (hiddenAt !== null && Date.now() - hiddenAt >= BACKGROUND) fallAsleep();
  hiddenAt = null;
  if (!asleep) return sayHidden();
  asleep = false;
  if (slept) say(tr('slept'));
  slept = false;
  void refresh();
}

function connect() {
  if (ws || asleep) return;
  const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
  ws = s;
  s.binaryType = 'arraybuffer';
  s.onopen = () => {
    online.value = true;
    sayHidden();
    sendView();
    if (scan.value) sendScan(); else if (playing.value) listen();
    void loadRadio();
    if (!visitor.value) void api<Ev[]>('GET', '/events?limit=100').then((v) => (events.value = v)).catch(() => {});
  };
  s.onclose = () => {
    // Left on purpose.
    if (ws !== s) return;
    ws = null;
    batch(() => {
      online.value = false;
      asked.value = null;
      meter.value = null;
    });
    // The session may have ended, so ask for the state before connecting again.
    if (info.value?.user) setTimeout(refresh, 1500);
  };
  s.onmessage = (e) => ws === s && (typeof e.data === 'string' ? message(JSON.parse(e.data)) : binary(e.data));
}
/** Answer whether somebody else may have the receiver. */
export function answer(keep: boolean) {
  asked.value = null;
  send({ type: 'share', keep });
}
export function disconnect() {
  player.stop();
  playing.value = false;
  scan.value = null;
  info.value = null;
  leave();
}

function binary(b: ArrayBuffer) {
  const d = new DataView(b);
  if (d.getUint8(0) === 2) return player.packet(b);
  const s = { center: d.getFloat64(8, true), span: d.getFloat64(16, true), bins: new Uint8Array(b, 32) };
  spectrumListeners.forEach((f) => f(s));
}
/** Somebody wants to do something that would end a recording: its name and end, until there is an answer. */
export const ending = signal<{ key: string; name: string; until: number; wish: { m: Command; at: Dial } } | null>(null);
/** Where the sound last came from. */
let home: Dial | null = null;
export function answerEnding(end: boolean) {
  const e = ending.value;
  ending.value = null;
  if (!e) return;
  if (end) {
    send({ type: 'interrupt', key: e.key });
    if (e.wish.m.type !== 'tune' && e.wish.m.type !== 'pan') setDial(e.wish.at);
    send(e.wish.m);
    return;
  }
  settle();
  if (scan.value) stop();
  // Back to what was to be heard before, or silence if that was nothing.
  if (playing.value && outside(freq.value)) { if (home && !outside(home.freq)) { setDial(home); listen(); } else stop(); }
  follow();
}
/** The receiver does not go where it was asked to. */
const REFUSED = new Set(['out_of_range', 'recording', 'operator', 'asked', 'shared', 'hurry', 'full', 'not_public']);
function message(m: any) {
  // The receiver stays where it is, so the display must not promise something else.
  if (m.type === 'notice' && m.code === 'recording' && m.ask && last) {
    ending.value = { key: m.ask, name: m.detail, until: m.until, wish: last };
    return;
  }
  if (m.type === 'notice' && REFUSED.has(m.code)) {
    if (visitor.value) stop();
    settle();
    follow();
  }
  switch (m.type) {
    case 'status': {
      const before = span.value;
      batch(() => {
        edge.value = m.edge;
        listeners.value = m.listeners;
        if (String(m.online) !== String(present.value)) present.value = m.online ?? null;
        if (m.recording?.key !== recording.value?.key || m.recording?.name !== recording.value?.name || m.recording?.end !== recording.value?.end) recording.value = m.recording ?? null;
        server.value = { host: m.host ?? null, same: !!m.same_host, clock: m.clock ?? null };
      });
      const s = span.value;
      if (s.full && (s.center !== before.center || s.full !== before.full)) {
        if (pan) arrived(); else resetView();
        // A link names a frequency, so the receiver goes there.
        const w = wanted;
        wanted = null;
        if (w) hear_(w.f, w.m); else follow();
      }
      break;
    }
    case 'meter':
      meter.value = m;
      break;
    case 'scan':
      scanned(m);
      break;
    case 'signals':
      batch(() => { signals.value = m.signals; ripple.value = m.ripple ?? null; fm.value = m.fm ?? []; fmLeft.value = m.fm_left ?? 0; });
      break;
    case 'digital':
      digital.value = m.system ? m : null;
      break;
    case 'dab':
      if (m.freq === freq.value && isDigital(mode.value)) dab.value = { freq: m.freq, ...m.state };
      break;
    case 'event':
      // Station names change often and have their own place.
      if (m.event.category === 'radio') { noteRadio(m.event); break; }
      events.value = remember(events.value, m.event);
      if (m.event.data?.alert) alarm(m.event);
      break;
    case 'wanted':
      asked.value = m.seconds === null ? null : Date.now() + m.seconds * 1000;
      if (m.gave) {
        // A search is ended by the hub, which says so itself.
        if (playing.value) stop();
        say(tr('askGone'));
      }
      break;
    case 'free':
      say(tr('askFree'));
      break;
    case 'pass':
      passing.value = m;
      break;
    case 'planned':
      planned.value = m;
      break;
    case 'retuned':
      // Those who only listen do not care what the receiver does.
      if (pro.value) say(`${tr('retuned')} ${freqText(m.center)}`);
      break;
    case 'notice':
      if (scan.value && (m.code === 'recording' || m.code === 'bad_request')) stop();
      // Somebody who has just come back is connected again by `onclose`.
      if (m.code === 'background') { if (document.hidden) fallAsleep(); }
      else if (m.code === 'signed_out') { disconnect(); void refresh(); }
      else if (m.code === 'out_of_range') say(tr('outOfRange'));
      else if (m.code === 'recording') say(pro.value ? `${tr('recBusy')} ${m.detail}` : until('sBusy', m.until));
      else if (m.code === 'operator') say(tr('sOperator'));
      else if (m.code === 'asked') say(tr('sAsked').replace('{s}', String(m.seconds)), Math.max(5, m.seconds) * 1000);
      else if (m.code === 'shared') say(tr('sShared'));
      else if (m.code === 'hurry') say(tr('sHurry'));
      else if (m.code === 'full') say(tr('sFull'));
      else if (m.code === 'not_public') say(tr('sNotPublic'));
      else if (m.code === 'drm_missing') say(tr('drmMissing'));
      else if (m.code === 'rade_missing') say(tr('radeMissing'));
      else if (m.code === 'dab_missing' || m.code === 'dab_rate') say(tr(m.code === 'dab_rate' ? 'dabRate' : 'dabMissing'));
      else if (m.code === 'not_allowed') say(tr('notAllowed'));
      else say(`${tr('error')}: ${m.detail || m.code}`);
  }
}

const sameChannel = (a: number, b: number) => Math.abs(a - b) < 1000;
/** Ranges of a search from the simple view, which leaves the own choice alone. */
let only: string[] | undefined;
export const scanRanges = () => [...SCANS, ...scanOwn.value].filter((r) => (only ?? scanIds.value).includes(r.id));
function sendScan() {
  const ranges = scanRanges().map(({ from, to, step, base, mode }) => ({ from, to, step, base, mode }));
  send({ type: 'scan', ranges, hang: scanHang.value, locked: only ? [] : scanLocked.value, denoise: denoise.value, opus: codec.value === 'opus' });
}
export function startScan(ids?: string[]) {
  only = ids;
  if (!scanRanges().length) return;
  player.volume = volume.value;
  player.start();
  batch(() => {
    playing.value = true;
    meter.value = null;
    scan.value = { state: 'search', freq: null, windows: 1 };
  });
  sendScan();
}
/** Go on searching; with `lock` this channel is never visited again. */
export function skipScan(lock: boolean) {
  const f = scan.value?.freq;
  if (f == null) return;
  if (lock) scanLocked.value = [...scanLocked.value, f].sort((a, b) => a - b);
  send({ type: 'scan_skip', lock });
}
export function unlock(f: number) {
  scanLocked.value = scanLocked.value.filter((x) => x !== f);
  if (scan.value) sendScan();
}
/** Keep listening to the channel and end the scan. */
export const stayHere = () => { autoSquelch.value = true; listen(); };
function scanned(m: any) {
  const s = scan.value;
  // A late message of a scan that was already left here.
  if (!s) return;
  if (m.state === 'off') {
    stop();
    say(tr(m.reason === 'recording' ? 'scanRecording' : m.reason === 'taken' ? 'scanTaken' : m.reason === 'not_allowed' ? 'outOfRange' : 'scanOff'));
    return;
  }
  batch(() => {
    if (m.state === 'no_speech') {
      dull.value = [m.freq, ...dull.value.filter((f) => f !== m.freq)].slice(0, 12);
      heard.value = heard.value.filter((h) => h.freq !== m.freq || h.times > 1);
      return;
    }
    if (m.state === 'search') {
      meter.value = null;
      scan.value = { state: 'search', freq: null, windows: m.windows ?? s.windows };
      return;
    }
    const old = heard.value.find((h) => sameChannel(h.freq, m.freq));
    heard.value = [{ freq: m.freq, mode: m.mode, last: serverNow(), times: (old?.times ?? 0) + 1 }, ...heard.value.filter((h) => h !== old)].slice(0, 20);
    scan.value = { ...s, state: 'hold', freq: m.freq };
    freq.value = m.freq;
    mode.value = m.mode;
    pass.value = PASSBAND[m.mode as Mode];
  });
}

/** Choose a station. Everything left over from the last one is reset: mode, filter and squelch. */
export function hear(f: number, m?: Mode) {
  hear_(f, m);
  if (!playing.value) play();
}
let wanted: { f: number; m?: Mode } | null = null;
/** Follow a link: browsers only allow sound after a click, so it waits for the play button. */
export function visit(f: number, m?: Mode) {
  if (span.value.full) hear_(f, m); else { wanted = { f, m }; freq.value = f; }
}
function hear_(f: number, m: Mode = usualMode(f)) {
  batch(() => {
    squelch.value = null;
    autoSquelch.value = m !== 'wfm' && !isDigital(m);
    mode.value = m;
    pass.value = PASSBAND[m];
    tune(f, m);
  });
}
function listen() {
  digital.value = null;
  if (!isDigital(mode.value)) dab.value = null;
  // Choosing a frequency by hand ends the scan, on the server as well.
  scan.value = null;
  if (!outside(freq.value)) home = dial();
  send({ type: 'listen', freq: freq.value, mode: mode.value, low: pass.value[0], high: pass.value[1], squelch: squelch.value, auto_squelch: autoSquelch.value && mode.value !== 'wfm', denoise: denoise.value, blanker: blanker.value, notch: notch.value, digital_only: digitalOnly.value && mode.value === 'nfm' && voiceBand(freq.value), opus: codec.value === 'opus', service: mode.value === 'dab' ? dabService.value : undefined });
}
const outside = (f: number) => span.value.usable > 0 && Math.abs(f - span.value.center) > span.value.usable / 2;
/** Without sound the dial belongs to the receiver: after a reload, or when someone else tuned it, show what is really received. */
function follow() {
  if (playing.value || !outside(freq.value)) return;
  const f = snap(span.value.center), m = usualMode(f);
  batch(() => {
    freq.value = f;
    if (m !== mode.value) { mode.value = m; pass.value = PASSBAND[m]; }
  });
}
let lookTimer = 0;
let listenTimer = 0;
/** Sliders and scroll wheels produce many changes; send at most 20 a second. */
export function update() {
  if (!playing.value || listenTimer) return;
  listenTimer = window.setTimeout(() => {
    listenTimer = 0;
    if (playing.value) listen();
  }, 50);
}
export function tune(f: number, m?: Mode, station = false) {
  f = Math.max(0, Math.round(f));
  // Choosing something by hand ends a search.
  if (!quiet) cancelFm();
  // DAB has fixed channels, and a station of the last one means nothing in the next.
  const digitalBand = bandAt(f)?.mode === 'dab';
  if (digitalBand && (m ?? (bandAt(freq.value)?.mode === 'dab' ? mode.value : 'dab')) === 'dab') f = snap(f);
  if (!station && f !== freq.value) { dabService.value = null; dab.value = null; }
  if (!digitalBand && (m ?? mode.value) === 'dab') m = bandAt(f)?.mode ?? 'nfm';
  batch(() => {
    const band = bandAt(f);
    // Another band means another mode. Inside a band a mode chosen by hand stays, except among FM stations.
    const moved = band ? band !== bandAt(freq.value) || band.mode === 'wfm' : Math.abs(f - freq.value) > 1e6;
    const next = m ?? (moved ? usualMode(f) : mode.value);
    if (next !== mode.value) {
      dab.value = null;
      mode.value = next;
      pass.value = PASSBAND[next];
    }
    freq.value = f;
  });
  const v = view.value;
  if (v.span && Math.abs(f - v.center) > v.span / 2 && Math.abs(f - span.value.center) < span.value.full / 2) setView(f, v.span);
  update();
  // Choosing a frequency without sound moves the receiver as well, once the dial rests.
  clearTimeout(lookTimer);
  if (!playing.value && outside(f)) lookTimer = window.setTimeout(() => { if (!playing.value && outside(freq.value)) send({ type: 'look', freq: freq.value }); }, 400);
}
/** Bring the receiver to a band without sound, so that its decoders work there. What was playing ends. */
export function moveTo(f: number, m: Mode) {
  if (playing.value) stop();
  tune(f, m);
}
export function setMode(m: Mode, digital = false) {
  digitalOnly.value = digital;
  if (m !== mode.value) dab.value = null;
  mode.value = m;
  pass.value = PASSBAND[m];
  update();
}
export function setVolume(v: number) {
  volume.value = v;
  player.setVolume(v);
}
export function play() {
  player.volume = volume.value;
  player.start();
  playing.value = true;
  listen();
}
export function stop() {
  record(false);
  player.stop();
  playing.value = false;
  scan.value = null;
  meter.value = null;
  digital.value = null;
  dab.value = null;
  player.setVolume(volume.value);
  send({ type: 'stop' });
}
/** Start of a recording in this browser. */
export const recordingSince = signal<number | null>(null);
export function record(on: boolean) {
  if (on) {
    if (!playing.value) play();
    player.record();
    recordingSince.value = Date.now();
    return;
  }
  if (recordingSince.value === null) return;
  const since = new Date(recordingSince.value), b = player.finish();
  recordingSince.value = null;
  if (!b) return say(tr('recordEmpty'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = `${new Date(+since - since.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-')}_${(freq.value / 1e3).toFixed(1)}kHz_${mode.value}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
player.onfull = () => record(false);

/** Something the administrator wants to know about. */
function alarm(e: Ev) {
  const text = `${e.data.alert}: ${e.text}`;
  say(text);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') try { new Notification(info.value?.name || 'SDRdeck', { body: text }); } catch { /* not offered on this device */ }
}
export const wave = (to: Float32Array) => player.wave(to);
export const sounds = (to: Float32Array) => player.sounds(to);
export const soundBlocked = () => playing.value && !player.running;
export function device(t: Tuning) {
  send({ type: 'tune', tuning: t });
}

let bins = 1024, viewTimer = 0, showing = false;
export function setBins(n: number) {
  n = Math.max(256, Math.min(2048, Math.round(n)));
  if (n !== bins) { bins = n; queueView(); }
}
/** The spectrum is only sent while it is on screen. */
export function showSpectrum(on: boolean) {
  showing = on;
  if (on) sendView(); else send({ type: 'close_view' });
}
function sendView() {
  const v = view.value;
  if (showing && v.span) send({ type: 'view', center: v.center, span: v.span, bins, fps: 15 });
}
function queueView() {
  clearTimeout(viewTimer);
  viewTimer = window.setTimeout(sendView, 60);
}
export function setView(center: number, width: number) {
  const s = span.value;
  if (!s.full) return;
  width = Math.max(2000, Math.min(s.full, width));
  const room = (s.full - width) / 2;
  center = Math.max(s.center - room, Math.min(s.center + room, center));
  view.value = { center, span: width };
  queueView();
}
/** Accounts may drag the receiver along; everybody else stays inside what is received. */
export const mayPan = () => info.value?.user?.role === 'admin' || info.value?.user?.role === 'listener';
/** The view was let go outside of what is received, and the receiver is on its way there. */
let pan = false, panTimer = 0;
/** Like `setView`, but the view may leave what is received. `dropView` has to follow. */
export function dragView(center: number, width: number) {
  const s = span.value, i = edge.value?.device.info;
  if (!s.full || !mayPan()) return setView(center, width);
  if (i && i.freq_max > i.freq_min) center = Math.max(i.freq_min, Math.min(i.freq_max, center));
  view.value = { center, span: Math.max(2000, Math.min(s.full, width)) };
  queueView();
}
/** The view rests: the receiver follows if it is needed. A finger that only slipped moves nothing. */
export function dropView() {
  const s = span.value, v = view.value, over = Math.abs(v.center - s.center) + v.span / 2 - s.full / 2;
  if (over <= 0) return;
  if (over < v.span * 0.05) return setView(v.center, v.span);
  if (scan.value) stop();
  pan = true;
  clearTimeout(panTimer);
  // Nothing happened, for example at the end of the range of the receiver.
  panTimer = window.setTimeout(settle, 4000);
  send({ type: 'pan', center: v.center });
}
/** Move the receiver somewhere else to look around there. Clicks may come faster than it follows. */
export function lookAround(center: number) {
  dragView(center, span.value.full);
  dropView();
}
export const lookStep = (dir: number) => lookAround((pan ? view.value.center : span.value.center) + dir * span.value.usable * 0.9);
function settle() {
  clearTimeout(panTimer);
  if (!pan) return;
  pan = false;
  setView(view.value.center, view.value.span);
}
function arrived() {
  settle();
  // The station that was playing stayed behind. DAB needs the receiver exactly on its block.
  if (playing.value && (outside(freq.value) || mode.value === 'dab')) { stop(); say(tr('leftBehind')); }
}
export const resetView = () => setView(span.value.center, span.value.full);

document.addEventListener('visibilitychange', () => {
  sight();
  // Do not waste mobile data on an invisible waterfall; sound keeps playing for a while.
  if (!showing) return;
  if (document.hidden) send({ type: 'close_view' }); else sendView();
});
