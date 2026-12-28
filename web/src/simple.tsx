// The view for people who just want to listen: a few kinds of radio, big buttons, no technical terms.
import { serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { About, country, loadSites, sitesAt, whereText } from './about';
import { bandAt, identify, isDigital, programMode, SCANS, type Mode } from './bands';
import { DabSearch, dabName, loadDab, store } from './dab';
import { FmSearch } from './fm';
import { ago, freqText } from './format';
import { genre, lang, tr, type Key } from './i18n';
import { CHANNELS } from './labels';
import { markerAt, useStations, type Station } from './markers';
import { loadRadio, near, nowPlaying, programsAt, radio, radioAt, useSchedule, type Program } from './onair';
import { api, dab, digital, freq, heard, hear, hearDab, holds, info, meter, mode, play, playing, recording, scan, setVolume, signals, skipScan, soundBlocked, span, startScan, stayHere, stop, visitor, volume } from './state';
import { Icon, type Symbol } from './symbols';
import { every } from './poll';

type Kind = 'scan' | 'fm' | 'dab' | 'world' | 'cb' | 'pmr' | 'freenet' | 'ham2' | 'ham70' | 'hamfar';
interface Tile { id: Kind; title: Key; hint: Key; icon: Symbol; /** Ranges the search for conversations looks through. */ scan?: string[] }
const TILES: [Key, Tile[]][] = [
  ['sRadio', [
    { id: 'fm', title: 'sFm', hint: 'sFmHint', icon: 'radio' },
    { id: 'dab', title: 'sDab', hint: 'sDabHint', icon: 'disc' },
    { id: 'world', title: 'sWorld', hint: 'sWorldHint', icon: 'globe' },
  ]],
  ['sTalk', [
    { id: 'scan', title: 'sScanAll', hint: 'sScanAllHint', icon: 'alarm' },
    { id: 'cb', title: 'sCb', hint: 'sCbHint', icon: 'truck', scan: ['cb'] },
    { id: 'pmr', title: 'sPmr', hint: 'sPmrHint', icon: 'voice', scan: ['pmr', 'lpd'] },
    { id: 'freenet', title: 'sFreenet', hint: 'sFreenetHint', icon: 'person', scan: ['freenet'] },
    { id: 'ham2', title: 'sHam2', hint: 'sHam2Hint', icon: 'antenna', scan: ['2m'] },
    { id: 'ham70', title: 'sHam70', hint: 'sHam70Hint', icon: 'tower', scan: ['70cm', '70cmr'] },
    { id: 'hamfar', title: 'sHamFar', hint: 'sHamFarHint', icon: 'beacon' },
  ]],
];
/** Passing on these conversations is not allowed everywhere, so they are not part of the public entrance. */
const PRIVATE: Kind[] = ['cb', 'pmr', 'freenet'];
const open = signal<Kind | null>(null);
/** Who may move the receiver around: not guests and not visitors of the public entrance. */
const mayScan = () => !visitor.value && info.value?.user?.role !== 'guest';
/** The ranges the search over everything looks through; all voice ranges at first. */
const everywhere = signal<string[]>(SCANS.map((r) => r.id));

/** One thing to listen to. */
interface Item { key: string; name: string; note?: string; freq: number; mode: Mode; sid?: number }
const start = (i: Item) => (i.sid != null ? hearDab(i.freq, i.sid) : hear(i.freq, i.mode));
const isOn = (i: Item) => playing.value && !scan.value && freq.value === i.freq && (i.sid != null ? mode.value === 'dab' && dab.value?.playing === i.sid : mode.value !== 'dab');
/** What the arrows of the player step through: the list that was used last. */
const list = signal<Item[]>([]);
const abc = (a: Item, b: Item) => a.name.localeCompare(b.name, lang.value, { sensitivity: 'base', numeric: true });

function Items({ items, wide }: { items: Item[]; wide?: boolean }) {
  return <div class={`items ${wide ? 'wide' : ''}`}>{items.map((i) => (
    <button key={i.key} aria-pressed={isOn(i)} onClick={() => { list.value = items; start(i); }}><b>{i.name}</b>{i.note && <small>{i.note}</small>}</button>))}</div>;
}

/** Weak stations send names with wrong letters. */
const GARBLED = /[^\p{L}\p{N}\s.,:;!?&+*'/()-]/u;
function Fm() {
  const all = [...radio.value.values()].filter((r) => r.name && !GARBLED.test(r.name) && r.freq >= 87.5e6 && r.freq <= 108e6);
  // Without the sites the list might offer a weak transmitter of the same programme.
  const [ready, setReady] = useState(false);
  useEffect(() => { if (all.length) void Promise.resolve(loadSites(all.map((r) => r.freq))).finally(() => setReady(true)); }, [all.length]);
  // Many programmes arrive from several transmitters; the strongest one is enough here.
  const level = (f: number) => { const s = sitesAt(f)[0]; return s ? (s.power ?? 0.01) / Math.max(1, s.km) ** 2 : 0; };
  const best = new Map<string, (typeof all)[number]>();
  for (const r of all) { const o = best.get(r.name); if (!o || level(r.freq) > level(o.freq)) best.set(r.name, r); }
  const items = [...best.values()].map((r): Item => ({ key: `${r.freq}`, name: r.name, note: [genre(r.kind), freqText(r.freq)].filter(Boolean).join(' · '), freq: r.freq, mode: 'wfm' })).sort(abc);
  return <>{!items.length ? <p>{tr('fmNone')}</p> : ready ? <Items items={items} /> : <p>{tr('loading')}</p>}<FmSearch /></>;
}
function Dab() {
  useEffect(() => void loadDab(), [dab.value?.services.length]);
  const one = new Map<number, Item & { last: number }>();
  for (const e of store.value.ensembles) for (const s of e.services) if ((one.get(s.sid)?.last ?? 0) < e.last) one.set(s.sid, { key: `${s.sid}`, name: s.name, freq: e.freq, mode: 'dab', sid: s.sid, last: e.last });
  const items = [...one.values()].sort(abc);
  if (!store.value.available) return <p>{tr('dabMissing')}</p>;
  return <>{items.length ? <Items items={items} /> : <p>{tr('dabNone')}</p>}<DabSearch /></>;
}
function World() {
  const [all, set] = useState<Program[] | null>(null);
  useEffect(() => {
    const load = () => void api<Program[]>('GET', '/schedule?low=5800000&high=18000000').then(set).catch(() => set([]));
    load();
    const t = every(300_000, load);
    return () => t();
  }, []);
  if (!all) return <p>{tr('loading')}</p>;
  const once = new Map<string, Program>();
  for (const p of all) if (near(p) === 0 && !p.language.startsWith('-') && !once.has(`${p.station}${p.language}`)) once.set(`${p.station}${p.language}`, p);
  const speaks = (p: Program, l: string) => p.language.split(/[,/]/).includes(l);
  const groups: [Key, (p: Program) => boolean][] = [['sGerman', (p) => speaks(p, 'D')], ['sEnglish', (p) => !speaks(p, 'D') && speaks(p, 'E')], ['sOther', (p) => !speaks(p, 'D') && !speaks(p, 'E')]];
  const items = (f: (p: Program) => boolean) => [...once.values()].filter(f).map((p): Item => ({ key: `${p.khz}${p.station}${p.language}`, name: p.station, note: country(p.country), freq: p.khz * 1000, mode: programMode(p.station, p.language) })).sort(abc);
  return <>
    <p>{tr('sWorldMore')}</p>
    {!once.size && <p>{tr('sWorldNone')}</p>}
    {groups.map(([k, f]) => { const v = items(f); return v.length > 0 && <div key={k}><h3>{tr(k)}</h3><Items items={v} /></div>; })}
  </>;
}

/** Channels on which people talk now and then. Searching is the normal way; the channels are there for those who know theirs. */
function Talk({ t }: { t: Tile }) {
  const [rep, setRep] = useState<Station[]>([]), ham = t.id === 'ham2' || t.id === 'ham70';
  useEffect(() => {
    if (!ham) return;
    const [low, high] = t.id === 'ham2' ? [144e6, 146e6] : [430e6, 440e6];
    void api<Station[]>('GET', `/stations?low=${low}&high=${high}`).then((v) => setRep(v.filter((s) => s.source !== 'beacon' && s.km <= 70))).catch(() => {});
  }, [t.id]);
  const prefix = { cb: 'CB', pmr: 'PMR', freenet: 'Freenet' }[t.id as string];
  const items: Item[] = prefix
    ? CHANNELS.filter((c) => c.label.startsWith(prefix) && !(prefix === 'CB' && Number(c.label.slice(3)) > 40)).map((c) => ({ key: c.label, name: `${tr('sChannel')} ${c.label.split(' ')[1]}`, note: c.label === 'CB 9' ? tr('sCb9') : undefined, freq: c.freq, mode: 'nfm' }))
    : [{ key: 'call', name: tr('sCalling'), note: tr('sCallingHint'), freq: t.id === 'ham2' ? 145.5e6 : 433.5e6, mode: 'nfm' }, ...rep.slice(0, 24).map((s): Item => ({ key: `${s.name}${s.freq}${s.system}`, name: s.place || s.name, note: `${s.name} · ${s.km} km`, freq: s.freq, mode: 'nfm' }))];
  return <>
    <Search ids={t.scan} />
    <h3>{tr(ham ? 'sRelays' : 'sChannels')}</h3>
    {ham && <p>{tr('sRelaysHint')}</p>}
    <Items items={items} wide={ham} />
  </>;
}
function Search({ ids }: { ids?: string[] }) {
  if (!mayScan() || !ids?.length) return null;
  const s = scan.value;
  return (
    <div class="search">
      {!s ? <button class="primary" onClick={() => startScan(ids)}>{tr('sSearch')}</button>
        : <p role="status"><i class={`lamp ${s.state === 'hold' ? 'on' : ''}`} /> {tr(s.state === 'hold' ? 'sFound' : 'sSearching')}</p>}
      {s && <div class="chips"><button disabled={s.state !== 'hold'} onClick={() => skipScan(false)}>{tr('scanNext')}</button><button disabled={s.state !== 'hold'} onClick={stayHere}>{tr('scanStay')}</button><button onClick={stop}>{tr('scanStop')}</button></div>}
      {!s && <p class="muted">{tr('sSearchHint')}</p>}
    </div>
  );
}
/** One search over all voice ranges, for when it matters who is on the air nearby at all. */
function Everywhere() {
  const ids = everywhere.value, l = lang.value, s = scan.value;
  const toggle = (id: string) => { everywhere.value = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]; if (s) stop(); };
  const name = (f: number) => markerAt(f)?.label || CHANNELS.find((c) => c.freq === f)?.label || bandAt(f)?.name[l] || '';
  return <>
    <h3>{tr('sScanWhere')}</h3>
    <div class="chips" role="group" aria-label={tr('sScanWhere')}>{SCANS.map((r) => <button key={r.id} class="chip" aria-pressed={ids.includes(r.id)} onClick={() => toggle(r.id)}>{r.name[l]}</button>)}</div>
    <Search ids={ids} />
    {heard.value.length > 0 && <>
      <h3>{tr('sScanHeard')}</h3>
      <Items items={heard.value.slice(0, 24).map((h) => ({ key: `${h.freq}`, name: name(h.freq) || freqText(h.freq), note: `${freqText(h.freq)} · ${ago(h.last)} · ${h.times}×`, freq: h.freq, mode: h.mode }))} wide />
    </>}
  </>;
}
/** Short wave has no channels: first choose a band, then one of the voices found in it. */
function Far() {
  const hour = new Date(serverNow()).getHours(), day = hour >= 8 && hour < 17;
  const bands: Item[] = [
    { key: '80', name: tr('sNear'), note: tr(day ? 'sEvening' : 'sGoodNow'), freq: 3.7e6, mode: 'lsb' },
    { key: '40', name: tr('sEurope'), note: tr('sGoodNow'), freq: 7.13e6, mode: 'lsb' },
    { key: '20', name: tr('sFarAway'), note: tr(day ? 'sGoodNow' : 'sDaytime'), freq: 14.2e6, mode: 'usb' },
  ];
  const b = bandAt(freq.value), here = b && b.group === 'amateur' && freq.value < 30e6;
  const voices = !here ? [] : signals.value.filter((s) => s.active && !s.noise && s.center >= b.from && s.center <= b.to).map(identify).filter((g) => g.kind === 'ssb').sort((x, y) => x.freq - y.freq);
  return <>
    <h3>1. {tr('sWhere')}</h3>
    <div class="items">{bands.map((i) => <button key={i.key} aria-pressed={bandAt(i.freq) === b} onClick={() => start(i)}><b>{i.name}</b><small>{i.note}</small></button>)}</div>
    {here && <><h3>2. {tr('sVoices')}</h3>
      {voices.length ? <Items items={voices.map((g, n) => ({ key: `${n}`, name: `${tr('sVoice')} ${n + 1}`, note: freqText(g.freq), freq: g.freq, mode: g.mode }))} /> : <p>{tr('sNoVoices')}</p>}</>}
  </>;
}

const station = () => (dabName() ?? radioAt(freq.value)?.name) || (freq.value < 30e6 && programsAt(freq.value)[0]?.station) || markerAt(freq.value)?.label || bandAt(freq.value)?.name[lang.value] || (playing.value ? freqText(freq.value) : tr('sReady'));
/** The one sentence that explains what is or is not to be heard. */
function status(): string {
  const s = scan.value, m = meter.value;
  if (s) return tr(s.state === 'hold' ? 'sFound' : 'sSearching');
  if (!playing.value) return tr('sChoose');
  if (soundBlocked()) return tr('h_audio');
  if (Math.abs(freq.value - span.value.center) > span.value.full / 2) return tr(holds(recording.value) ? 'sElsewhere' : 'loading');
  if (volume.value === 0) return tr('h_volume');
  if (digital.value?.talks.length) return tr('sFound');
  if (isDigital(mode.value)) return dab.value?.text || (dab.value?.services.length ? tr('sPlaying') : tr('loading'));
  if (m && !m.open && mode.value !== 'wfm') return tr(freq.value < 30e6 && mode.value === 'am' ? 'sWeak' : 'sQuiet');
  return (mode.value === 'wfm' && nowPlaying()) || tr('sPlaying');
}
function Player() {
  const now = list.value.findIndex(isOn), on = playing.value && !soundBlocked();
  const step = (d: number) => { const v = list.value; if (v.length) start(v[(Math.max(0, now) + d + v.length) % v.length]); };
  const site = sitesAt(freq.value)[0];
  return (
    <section class="player" aria-label={tr('play')}>
      <div class="what"><h1>{scan.value?.state === 'search' ? tr('sSearchingShort') : station()}</h1><p role="status">{status()}</p>
        {site && playing.value && !scan.value && <small class="muted">{freqText(freq.value)} · {whereText(site)}</small>}</div>
      <div class="keys">
        <button aria-label={tr('sPrevious')} disabled={now < 0} onClick={() => step(-1)}>‹</button>
        <button class="primary big" onClick={() => (on ? stop() : play())}>{on ? `■ ${tr('stop')}` : `▶ ${tr('play')}`}</button>
        <button aria-label={tr('sNext')} disabled={now < 0} onClick={() => step(1)}>›</button>
      </div>
      <label class="loud"><span>{tr('volume')}</span><input type="range" min={0} max={1} step={0.01} value={volume.value} onInput={(e) => setVolume(Number(e.currentTarget.value))} /></label>
    </section>
  );
}

export function Simple() {
  const [, again] = useState(0), t = TILES.flatMap((g) => g[1]).find((x) => x.id === open.value);
  // Sound state changes without a signal.
  useEffect(() => { const i = setInterval(() => again((x) => x + 1), 1000); return () => clearInterval(i); }, []);
  useEffect(() => { void loadRadio(); void loadDab(); }, []);
  useSchedule();
  useStations();
  return (
    <div class="simple">
      <Player />
      <div class="choose">
        {!t ? TILES.map(([k, v]) => <section key={k}><h2>{tr(k)}</h2><div class="tiles">{v.filter((x) => !(visitor.value && PRIVATE.includes(x.id)) && (x.id !== 'scan' || mayScan())).map((x) => (
          <button key={x.id} class={x.scan || x.id === 'hamfar' || x.id === 'scan' ? 'people' : ''} onClick={() => (open.value = x.id)}><Icon of={x.icon} /><b>{tr(x.title)}</b><small>{tr(x.hint)}</small></button>))}</div></section>)
          : <section>
            <div class="back"><button onClick={() => (open.value = null)}>‹ {tr('sBack')}</button><h2>{tr(t.title)}</h2></div>
            {t.id === 'scan' ? <Everywhere /> : t.id === 'fm' ? <Fm /> : t.id === 'dab' ? <Dab /> : t.id === 'world' ? <World /> : t.id === 'hamfar' ? <Far /> : <Talk t={t} />}
          </section>}
        {playing.value && !scan.value && <About />}
      </div>
    </div>
  );
}
