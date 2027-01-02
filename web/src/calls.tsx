import { serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { bandAt, dataMode, type Mode } from './bands';
import { ago, freqText, searched } from './format';
import { focus } from './focus';
import { lang, tr } from './i18n';
import { admin, api, events, freq, hear, info, mode, say } from './state';
import { every } from './poll';

export interface Call { call: string; country: string | null; first: number; last: number; count: number; freq: number | null; mode: string | null; locator: string | null; peer: string | null; peer_time: number | null; name: string; note: string; lat: number | null; lon: number | null; place: 'position' | 'locator' | 'directory' | 'square' | 'country' | null; person: Person | null }
export interface Person { call: string; name: string; city: string; region: string; country: string }
interface Activity { freq: number; mode: string; first: number; last: number; count: number }
const day = (t: number) => new Date(t).toLocaleDateString(lang.value);
const modeFor = (m: string | null, f: number): Mode => {
  const x = (m ?? '').toLowerCase();
  return (['am', 'nfm', 'wfm', 'usb', 'lsb', 'cw'] as const).find((k) => k === x) ?? dataMode(f);
};
const go = (f: number, m: string | null) => { hear(f, modeFor(m, f)); location.hash = '#/listen'; };
/** In contact: named the other station within the last minutes. */
const contact = (c: Call) => (c.peer && c.peer_time && c.last - c.peer_time < 10 * 60_000 ? c.peer : null);

/** What was typed, as a frequency or as text. */
export const query = (q: string): Record<string, string> => { const f = searched(q); return f ? { near: String(f.near), width: String(f.width) } : { q }; };
const filter = signal({ q: '', active: 0 });
export function searchCalls(q: string) { filter.value = { q, active: 0 }; location.hash = '#/results/calls'; }
const PAGE = 100;

function Row({ c, changed }: { c: Call; changed: () => void }) {
  const [open, setOpen] = useState(false), [where, setWhere] = useState<Activity[]>([]);
  useEffect(() => { if (open) void api<Activity[]>('GET', `/calls/${c.call}`).then(setWhere).catch(() => {}); }, [open, c.last]);
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    try { await api('PUT', `/calls/${c.call}`, Object.fromEntries(new FormData(e.currentTarget as HTMLFormElement))); say(tr('saved')); changed(); } catch (x) { say((x as Error).message); }
  };
  const live = serverNow() - c.last < 5 * 60_000;
  return (
    <li class="call">
      <button class="head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span><i class={`lamp ${live ? 'on' : ''}`} /> <b>{c.call}</b> {c.name || c.person?.name}{contact(c) && <span class="peer"> ↔ {contact(c)}</span>}</span>
        <small class="muted">{[c.person?.city, c.country, c.locator].filter(Boolean).join(' · ')}</small>
      </button>
      <div class="where">{c.freq != null && <button class="link" title={tr('tune')} onClick={() => go(c.freq!, c.mode)}>{freqText(c.freq)} {c.mode?.toUpperCase()}</button>}<small class="muted">{ago(c.last)} · {c.count}×</small></div>
      {open && <div class="more">
        <p class="muted">{tr('firstHeard')} {day(c.first)}</p>
        {c.person && <p>{tr('registered')} {[c.person.city, c.person.region, c.person.country].filter(Boolean).join(', ')}</p>}
        {c.lat != null && c.lon != null && c.place && <p><button class="link" onClick={() => { focus.value = [c.lat!, c.lon!]; location.hash = '#/map'; }}>{tr('showMap')}</button> <small class="muted">{tr(`p_${c.place}`)}</small></p>}
        <ul class="plain">{where.map((a) => <li key={`${a.freq}${a.mode}`}><button class="link" onClick={() => go(a.freq, a.mode)}>{freqText(a.freq)} {a.mode.toUpperCase()}</button><small class="muted">{a.count}× · {ago(a.last)}</small></li>)}</ul>
        <form class="inline" onSubmit={save}>
          <input name="name" maxLength={80} defaultValue={c.name} placeholder={tr('name')} aria-label={tr('name')} />
          <input name="note" maxLength={500} defaultValue={c.note} placeholder={tr('note')} aria-label={tr('note')} />
          <button>{tr('save')}</button>
          {admin.value && <button type="button" class="link" onClick={() => { if (confirm(`${tr('remove')}: ${c.call}?`)) void api('DELETE', `/calls/${c.call}`).then(changed).catch((x) => say(x.message)); }}>{tr('remove')}</button>}
        </form>
      </div>}
      {!open && c.note && <small class="note">{c.note}</small>}
    </li>
  );
}

export function Calls() {
  const [list, setList] = useState<Call[] | null>(null), [end, setEnd] = useState(false);
  const f = filter.value;
  const load = async (before?: number) => {
    const p = new URLSearchParams({ ...query(f.q), limit: String(PAGE) });
    if (f.active) p.set('active', String(f.active));
    if (before) p.set('before', String(before));
    try {
      const v = await api<Call[]>('GET', `/calls?${p}`);
      setList((o) => (before ? [...(o ?? []), ...v] : v));
      setEnd(v.length < PAGE);
    } catch (e) { say((e as Error).message); setList((l) => l ?? []); }
  };
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    // Refreshing would throw away older pages that were loaded, so only the live view does it.
    const i = f.active ? every(15_000, load) : () => {};
    return () => { clearTimeout(t); i(); };
  }, [f]);
  return (
    <>
      <div class="filters">
        <input type="search" placeholder={tr('searchCalls')} aria-label={tr('searchCalls')} value={f.q} onInput={(e) => (filter.value = { ...f, q: e.currentTarget.value })} />
        <select aria-label={tr('activeNow')} value={f.active} onChange={(e) => (filter.value = { ...f, active: Number(e.currentTarget.value) })}>
          <option value={0}>{tr('allCalls')}</option><option value={5}>{tr('activeNow')} (5 min)</option><option value={60}>1 h</option><option value={1440}>24 h</option>
        </select>
        <span class="export">{tr('export')}: <a href="/api/calls.csv" download>CSV</a></span>
      </div>
      <p class="muted">{tr('callsHint')}</p>
      {list === null ? <p class="muted">{tr('loading')}</p> : list.length === 0 ? <p class="muted">{tr('noResults')}</p> : <ul class="events full">{list.map((c) => <Row key={c.call} c={c} changed={() => void load()} />)}</ul>}
      {list && list.length > 0 && !end && <button class="more" onClick={() => void load(list.at(-1)!.last)}>{tr('more')}</button>}
    </>
  );
}

/** Stations known on the tuned frequency, and a field for those recognised by ear. */
export function WhoIsHere() {
  const [list, setList] = useState<Call[]>([]), can = info.value?.user && info.value.user.role !== 'guest';
  const band = bandAt(freq.value), ham = band?.group === 'amateur' || band?.group === 'space';
  // Voice needs some tolerance; the book keeps whole kilohertz.
  const width = mode.value === 'nfm' ? 6000 : 2000;
  const load = () => api<Call[]>('GET', `/calls?near=${freq.value}&width=${width}&limit=8`).then(setList).catch(() => {});
  const newest = events.value[0]?.id;
  useEffect(() => { if (!can || !ham) return; const t = setTimeout(load, 400); return () => clearTimeout(t); }, [freq.value, mode.value, newest, can, ham]);
  if (!can || !ham) return null;
  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    const f = e.currentTarget as HTMLFormElement;
    try { const r = await api('POST', '/calls', { call: new FormData(f).get('call'), freq: freq.value, mode: mode.value.toUpperCase() }); f.reset(); say(`${r.call} ${tr('callStored')}`); await load(); } catch (x) { const m = (x as Error).message; say(m.includes('call sign') ? tr('noCall') : m); }
  };
  return (
    <section class="panel">
      <h2>{tr('whoIsHere')} {freqText(freq.value)}</h2>
      {list.length ? <ul class="plain">{list.map((c) => <li key={c.call}><span><i class={`lamp inl ${serverNow() - c.last < 5 * 60_000 ? 'on' : ''}`} /> <b>{c.call}</b> {c.name || c.person?.name}{contact(c) && ` ↔ ${contact(c)}`} <small class="muted">{c.person?.city || c.country}</small></span><small class="muted">{ago(c.last)}</small></li>)}</ul> : <p class="muted">{tr('nobodyKnown')}</p>}
      <form class="inline" onSubmit={add}><input name="call" required maxLength={16} autocapitalize="characters" autocomplete="off" placeholder={tr('heardCall')} aria-label={tr('heardCall')} /><button>{tr('logCall')}</button></form>
    </section>
  );
}
