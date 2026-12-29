// How the LoRa networks are doing, as this station hears them: use, reach, ways and reliability.
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { serverNow } from './clock';
import { focus, meshWays } from './focus';
import { ago, kmText } from './format';
import { lang, tr, type Key } from './i18n';
import { every } from './poll';
import { api, info, say } from './state';
import { NETS } from './symbols';

/** A station in a way. Its short mark may fit several, and one that nobody heard of may share it. */
export interface Who { mark: string; id?: string; name?: string | null; role?: string | null; lat?: number | null; lon?: number | null; sure?: boolean; several?: number }
interface Heard extends Who { key: string; count: number; ms: number; snr: number | null; best: number | null; first: number; last: number; km: number | null; course: number | null; could: number; was: number; duty: number | null; peak: number | null }
interface Sender extends Who { packets: number; ms: number; kinds: Record<string, number>; least: number | null; km: number | null }
export interface Hour { hour: number; secs: number; busy: number; ms: number; count: number; copies: number; damaged: number }
interface Member { id: string; name: string | null; role: string | null; first: number; last: number; lat: number | null; lon: number | null; km: number | null }
export interface Important extends Who { key: string; packets: number; share: number }
/** How packets get here from a station: numbers in `way` stand for stations of the same list, null for one without a known place. */
export interface Flow extends Who { count: number; share: number; ways: { way: (number | null)[]; count: number }[]; from: [number, number][] }
export interface MeshLink { a: Who; b: Who; packets: number; seen: number }
export interface Report {
  net: string; since: number; listened: number; enough: number; bands: { mhz: number; secs: number; busy: number; count: number }[]; hours: Hour[]; kinds: { kind: string; count: number; copies: number; ms: number }[]; broken?: { overlap: number; weak: number; other: number };
  hops: Record<string, number>; marks: Record<string, number>; routes: Record<string, number>; scoped: number; stations: Heard[]; senders: Sender[]; important: Important[]; travelled: number;
  links: MeshLink[]; flow?: Flow[]; ways: { way: Who[]; count: number }[]; unclear: number; unknown: number; same: { mark: string; names: string[]; long: boolean }[]; fresh: Member[]; silent: Member[]; members: number;
}
export const NETWORKS = ['meshcore', 'meshtastic', 'meshcom', 'reticulum'] as const;
export const network = signal<string>('meshcore');
const minutes = signal(1440);

const n = (v: number, d = 0) => v.toLocaleString(lang.value, { maximumFractionDigits: d });
/** Small shares keep a digit that says something. */
export const percent = (v: number) => `${n(v * 100, v < 0.0995 ? 1 : 0)} %`;
const nameOf = (w: Who) => w.name || w.id || w.mark;
/** How surely a mark in a way belongs to a station. */
export function Station({ of: w }: { of: Who }) {
  if (w.several) return <span class="muted" title={tr('meSeveral')}>{w.mark} ({w.several}×)</span>;
  if (!w.id && !w.name) return <span class="muted" title={tr('meUnknown')}>{w.mark}</span>;
  return <span title={w.sure === false ? tr('meMaybe') : w.id}>{nameOf(w)}{w.sure === false && <i class="muted"> ?</i>}</span>;
}
/** Share of the time in which the channel was in use, of the time that was listened to. */
export const use = (h: { busy: number; secs: number }) => (h.secs > 0 ? h.busy / h.secs : 0);
const WINDS = ['wN', 'wNE', 'wE', 'wSE', 'wS', 'wSW', 'wW', 'wNW'] as const;
/** The farthest station heard directly in each of eight directions. */
export function farthest(v: { km: number | null; course: number | null }[]) {
  const out: (typeof v[number] | null)[] = Array(8).fill(null);
  for (const s of v) if (s.km != null && s.course != null) { const i = Math.round(s.course / 45) % 8; if (!out[i] || s.km > out[i]!.km!) out[i] = s; }
  return out;
}

/** Bars by the hour. Hours without reception are marked, so that nobody takes them for quiet ones. */
function Hours({ of: v, since }: { of: Hour[]; since: number }) {
  const [at, setAt] = useState<number | null>(null), H = 3600e3, from = Math.floor(since / H) * H, count = Math.max(1, Math.floor((serverNow() - from) / H) + 1);
  const map = new Map(v.map((h) => [h.hour, h])), all = Array.from({ length: count }, (_, i) => map.get(from + i * H) ?? { hour: from + i * H, secs: 0, busy: 0, ms: 0, count: 0, copies: 0, damaged: 0 });
  const top = Math.max(0.02, ...all.filter((h) => h.secs >= 60).map(use)), step = 600 / count, wide = Math.max(1, step - (step > 6 ? 2 : 0.5)), now = at === null ? null : all[at];
  const time = (t: number) => new Date(t).toLocaleString(lang.value, { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  const pick = (e: PointerEvent) => { const r = (e.currentTarget as Element).getBoundingClientRect(); setAt(Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - r.left) / r.width) * count)))); };
  return <figure class="hours">
    <figcaption>{tr('meUse')} <small class="muted">{now ? `${time(now.hour)}: ${now.secs < 60 ? tr('meDeaf') : `${percent(use(now))} · ${n(now.count)} ${tr('mePackets')} · ${n(now.secs / 60)} min ${tr('meListened')}`}` : `${tr('meUpTo')} ${percent(top)}`}</small></figcaption>
    <svg viewBox="0 0 600 120" preserveAspectRatio="none" role="img" aria-label={`${tr('meUse')}, ${tr('meUpTo')} ${percent(top)}`} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)}>
      {all.map((h, i) => h.secs < 60 ? <rect key={i} class="deaf" x={i * step} y={114} width={wide} height={6} /> : <rect key={i} class={i === at ? 'on' : ''} x={i * step} y={120 - Math.max(1.5, (use(h) / top) * 116)} width={wide} height={Math.max(1.5, (use(h) / top) * 116)} />)}
    </svg>
    <div class="ends"><span>{time(from)}</span><span><i class="deaf" /> {tr('meDeaf')}</span><span>{tr('tlNow')}</span></div>
  </figure>;
}
/** Names, a bar and a value; the bar is the share of the longest. */
function Bars({ of: v }: { of: { name: ComponentChildren; size: number; value: string }[] }) {
  const top = Math.max(1e-9, ...v.map((x) => x.size));
  return <div class="bars">{v.map((x, i) => <div key={i}><span>{x.name}</span><i><b style={{ width: `${(x.size / top) * 100}%` }} /></i><small>{x.value}</small></div>)}</div>;
}
function Table({ heads, rows, more = 10 }: { heads: Key[]; rows: ComponentChildren[][]; more?: number }) {
  const [all, setAll] = useState(false);
  return <>
    <div class="scroll"><table><thead><tr>{heads.map((h) => <th key={h}>{tr(h)}</th>)}</tr></thead><tbody>{(all ? rows : rows.slice(0, more)).map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody></table></div>
    {rows.length > more && <button class="link" onClick={() => setAll(!all)}>{all ? tr('meLess') : `${tr('all')} (${rows.length})`}</button>}
  </>;
}
const kindText = (k: string) => { const key = `mk_${k}` as Key, t = tr(key); return t ?? k; };
const showWays = () => { meshWays.value = true; location.hash = '#/map'; };

export function NetworkPage() {
  const [r, set] = useState<Report | null>(null), net = network.value;
  useEffect(() => {
    let on = true;
    set(null);
    const load = () => api<Report>('GET', `/mesh/report?net=${net}&minutes=${minutes.value}`).then((v) => { if (on) set(v); }).catch((e) => say(e.message));
    void load();
    const t = every(60_000, load);
    return () => { on = false; t(); };
  }, [net, minutes.value]);
  const chips = <>
    <div class="chips groups">{NETWORKS.map((x) => <button key={x} class="chip" aria-pressed={net === x} style={{ '--hue': NETS[x]?.hue }} onClick={() => (network.value = x)}>{NETS[x]?.name ?? 'Reticulum'}</button>)}</div>
    <div class="chips groups">{([[1440, 'lastDay'], [10080, 'lastWeek'], [20160, 'meTwoWeeks']] as const).map(([m, k]) => <button key={m} class="chip" aria-pressed={minutes.value === m} onClick={() => (minutes.value = m)}>{tr(k)}</button>)}</div>
  </>;
  if (!r) return <div class="network">{chips}<p class="muted">{tr('loading')}</p></div>;
  const count = r.kinds.reduce((a, k) => a + k.count, 0), copies = r.kinds.reduce((a, k) => a + k.copies, 0), bad = r.kinds.find((k) => k.kind === 'damaged')?.count ?? 0, air = r.kinds.reduce((a, k) => a + k.ms, 0);
  const band = [...r.bands].sort((a, b) => b.secs - a.secs)[0], part = r.listened / (minutes.value * 60);
  const heard = r.stations.filter((s) => s.id && s.sure !== false && s.km != null), far = farthest(heard) as (Heard | null)[], hops = Object.entries(r.hops).map(([h, c]) => [Number(h), c]).sort((a, b) => a[0] - b[0]), hopSum = hops.reduce((a, h) => a + h[1], 0);
  const b = r.broken, whySum = b ? b.overlap + b.weak + b.other : 0, why: [Key, number][] = b && whySum ? [['meOverlap', b.overlap], ['meWeak', b.weak], ['meOther', b.other]] : [];
  const tile = (name: Key, value: string, note?: string) => <div><b>{value}</b><span>{tr(name)}</span>{note && <small>{note}</small>}</div>;
  if (!count) return <div class="network">{chips}<section class="panel"><p>{r.listened < 60 ? tr('meNever') : tr('meNothing')}</p><p class="muted">{tr('meNeverHint')}</p></section></div>;
  return (
    <div class="network" style={{ '--hue': NETS[net]?.hue ?? 'var(--accent)' }}>
      {chips}
      {part < 0.5 && <p class="muted">{tr('mePart')} {percent(part)}. {tr('mePartHint')}</p>}
      <div class="tiles">
        {band && tile('meUse', band.secs < 60 ? '–' : percent(use(band)), `${band.mhz > 860 ? 868 : 433} MHz`)}
        {tile('mePerHour', band && band.secs > 60 ? n(band.count / (band.secs / 3600)) : '–')}
        {tile('meDistinct', n(count - copies - bad), `${n(count)} ${tr('meHeard')}`)}
        {tile('meCopies', percent(copies / Math.max(1, count - bad)))}
        {tile('meDamaged', percent(bad / count), b && whySum ? `${percent(b.overlap / whySum)} ${tr('meOfOverlap')}` : undefined)}
        {tile('meStations', n(r.stations.filter((s) => s.id).length), `${n(r.members)} ${tr('meKnown')}`)}
      </div>
      <section class="panel"><Hours of={r.hours} since={r.since} /><p class="muted">{tr('meUseHint')}</p></section>
      <div class="two">
        <section class="panel"><h2>{tr('meKinds')}</h2><Bars of={[...r.kinds].sort((a, b) => b.ms - a.ms).map((k) => ({ name: kindText(k.kind), size: k.ms, value: `${percent(k.ms / air)} · ${n(k.count)}` }))} />
          {net === 'meshcore' && <p class="muted">{tr('meScoped')}: {percent(r.scoped / Math.max(1, count - bad))}. {tr('meMarks')}: {Object.entries(r.marks).map(([m, c]) => `${m} Byte ${percent(c / Math.max(1, Object.values(r.marks).reduce((a, b) => a + b, 0)))}`).join(', ') || '–'}</p>}
        </section>
        <section class="panel"><h2>{tr('meHops')}</h2><Bars of={hops.map(([h, c]) => ({ name: h ? `${h}` : tr('meDirect'), size: c, value: percent(c / hopSum) }))} /></section>
      </div>
      {why.length > 0 && <section class="panel"><h2>{tr('meWhy')}</h2><Bars of={why.map(([k, c]) => ({ name: tr(k), size: c, value: `${percent(c / whySum)} · ${n(c)}` }))} /><p class="muted">{tr('meWhyHint')}</p></section>}
      <section class="panel"><h2>{tr('meReach')}</h2><p class="muted">{tr('meReachHint')}</p>
        {heard.length > 0 && <Bars of={far.map((s, i) => ({ name: tr(WINDS[i]), size: s?.km ?? 0, value: s ? `${kmText(s.km!)} · ${nameOf(s)}` : '–' }))} />}
        <Table heads={['meStation', 'distance', 'meSnr', 'mePacketsHead', 'meDuty', 'meReliable', 'lastHeard']} rows={r.stations.map((s) => [
          s.lat != null && s.lon != null && s.sure !== false ? <button class="link" onClick={() => { focus.value = [s.lat!, s.lon!]; showWays(); }}><Station of={s} /></button> : <Station of={s} />,
          s.km != null ? kmText(s.km) : '–', s.snr != null ? `${n(s.snr)} dB (${n(s.best!)})` : '–', n(s.count), s.peak != null && s.duty != null ? <span class={s.peak > 0.1 ? 'bad' : ''}>{percent(s.duty)} ({percent(s.peak)})</span> : '–', s.could >= 3 ? `${percent(s.was / s.could)}` : '–', ago(s.last)])} />
        <p class="muted">{tr('meReliableHint')} {tr('meDutyHint')}</p>
      </section>
      {(r.important.length > 0 || r.links.length > 0) && <section class="panel"><div class="title"><h2>{tr('meWays')}</h2><button onClick={showWays}>{tr('meOnMap')}</button></div>
        <p class="muted">{tr('meWaysHint')} {r.unclear > 0 && `${tr('meUnclear')}: ${percent(r.unclear)}.`} {r.unknown > 0 && `${tr('meNameless')}: ${percent(r.unknown)}.`}</p>
        {r.important.length > 0 && <><h3>{tr('meImportant')}</h3><Table heads={['meStation', 'meShare', 'mePacketsHead']} rows={r.important.map((s) => [<Station of={s} />, percent(s.share), n(s.packets)])} /></>}
        {r.links.length > 0 && <><h3>{tr('meLinks')}</h3><Table heads={['meBetween', 'mePacketsHead']} more={8} rows={r.links.map((l) => [<><Station of={l.a} /> ↔ <Station of={l.b} /></>, n(l.packets)])} /></>}
        {r.ways.length > 0 && <><h3>{tr('meOften')}</h3><Table heads={['meWay', 'meTimes']} more={6} rows={r.ways.map((w) => [<span class="way">{w.way.map((s, i) => <>{i > 0 && ' → '}<Station of={s} /></>)}</span>, n(w.count)])} /></>}
      </section>}
      {r.senders.length > 0 && <section class="panel"><h2>{tr('meSenders')}</h2><p class="muted">{tr(net === 'meshcore' ? 'meSendersCore' : 'meSendersHint')}</p>
        <Table heads={['meStation', 'meAir', 'mePacketsHead', 'meMost', 'meLeast']} rows={r.senders.map((s) => { const top = Object.entries(s.kinds).sort((a, b) => b[1] - a[1])[0]; return [<Station of={s} />, `${n(s.ms / 1000, 1)} s`, n(s.packets), top ? `${kindText(top[0])} (${n(top[1])})` : '–', s.least ?? '–']; })} />
      </section>}
      <div class="two">
        <section class="panel"><h2>{tr('meFresh')} <small class="muted">{r.fresh.length}</small></h2>{r.fresh.length ? <Table heads={['meStation', 'distance', 'meSince']} rows={r.fresh.map((m) => [m.name ?? m.id, m.km != null ? kmText(m.km) : '–', ago(m.first)])} more={6} /> : <p class="muted">{tr('meNone')}</p>}</section>
        <section class="panel"><h2>{tr('meSilent')} <small class="muted">{r.silent.length}</small></h2>{r.silent.length ? <Table heads={['meStation', 'distance', 'lastHeard']} rows={r.silent.map((m) => [m.name ?? m.id, m.km != null ? kmText(m.km) : '–', ago(m.last)])} more={6} /> : <p class="muted">{tr('meSilentNone')}</p>}</section>
      </div>
      {r.same.length > 0 && <details class="panel"><summary><h2>{tr('meSame')} <small class="muted">{r.same.length}</small></h2></summary><p class="muted">{tr('meSameHint')}</p><Table heads={['meMark', 'meStations']} rows={r.same.map((s) => [<code>{s.mark}{s.long && ' !'}</code>, s.names.join(', ')])} /></details>}
      {info.value?.user?.role === 'admin' && net === 'meshcore' && <p class="muted">{tr('meShareWhere')} <a href="#/decoders/setup">{tr('msTitle')}</a></p>}
    </div>
  );
}

export interface Share { on: boolean; url: string; region: string; name: string; private: boolean; user: string; password: string; audience: string }
interface Sharing { state?: string; error?: string | null; sent?: number; key?: string; note?: string }
/** Passing MeshCore packets on, for administrators. */
export function ShareMesh({ of: s, save }: { of: Share; save: (s: Share) => Promise<unknown> | unknown }) {
  const [state, set] = useState<Sharing | null>(null), [trying, setTrying] = useState(false), [answer, setAnswer] = useState<Sharing | null>(null);
  useEffect(() => { const load = () => void api<Sharing | null>('GET', '/mesh/share').then(set).catch(() => {}); load(); return every(10_000, load); }, [s.on]);
  const read = (f: HTMLFormElement): Share => { const d = new FormData(f), t = (k: string) => String(d.get(k) ?? '').trim(); return { on: d.has('on'), url: t('url'), region: t('region').toUpperCase(), name: t('name'), private: d.has('private'), user: t('user'), password: t('password'), audience: t('audience') }; };
  const said = (x: Sharing | null) => x?.state && (tr(`ms_${x.state}` as Key) ?? x.state);
  return <section class="panel share-mesh" id="share-mesh">
    <h2>{tr('msTitle')}</h2>
    <p class="muted">{tr('msHint')}</p>
    <form onSubmit={(e) => { e.preventDefault(); void save(read(e.currentTarget as HTMLFormElement)); }}>
      <div class="grid">
        <label class="wide">{tr('msUrl')}<input name="url" value={s.url} maxLength={120} /></label>
        <label>{tr('msRegion')}<input name="region" value={s.region} maxLength={3} placeholder="DUS" pattern="[A-Za-z]{3}" /></label>
        <label>{tr('msName')}<input name="name" value={s.name} maxLength={40} /></label>
        <label>{tr('msUser')}<input name="user" value={s.user} autocomplete="off" /></label>
        <label>{tr('password')}<input name="password" type="password" value={s.password} autocomplete="new-password" /></label>
        <label>{tr('msAudience')}<input name="audience" value={s.audience} maxLength={120} placeholder={/^\w+:\/\/([^/:]+)/.exec(s.url)?.[1]} /></label>
      </div>
      <label class="check"><input type="checkbox" name="private" checked={s.private} />{tr('msPrivate')}</label>
      <label class="check"><input type="checkbox" name="on" checked={s.on} />{tr('msOn')}</label>
      <div class="inline"><button class="primary">{tr('save')}</button><button type="button" disabled={trying} onClick={(e) => {
        const now = read((e.currentTarget as HTMLElement).closest('form')!);
        setTrying(true); setAnswer(null);
        void Promise.resolve(save({ ...now, on: s.on })).then(() => api<Sharing>('POST', '/mesh/share')).then(setAnswer).catch((x) => setAnswer({ state: 'error', error: x.message })).finally(() => setTrying(false));
      }}>{tr(trying ? 'loading' : 'msTry')}</button></div>
    </form>
    {answer && <p role="status" class={answer.state === 'connected' ? '' : 'bad'}>{said(answer)}{answer.error && ` (${answer.error})`}{answer.key && <><br /><small class="muted">{tr('msKey')}: <code>{answer.key}</code></small></>}</p>}
    {s.on && state && <p role="status">{said(state) ?? tr('msWaits')}{state.error && ` (${state.error})`}{state.sent ? ` · ${n(state.sent)} ${tr('msSent')}` : ''}{state.key && <><br /><small class="muted">{tr('msKey')}: <code>{state.key}</code></small></>}</p>}
  </section>;
}
