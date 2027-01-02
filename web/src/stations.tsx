// Stations that are on the air all the time, in groups.
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { About, forgetSites, powerText, whereText } from './about';
import { blockAt, dataMode, usualMode, type Mode } from './bands';
import { DabSearch, loadDab, store } from './dab';
import { explained, Info } from './explain';
import { ago, freqText, parseFreq } from './format';
import { FmSearch } from './fm';
import { category, decoderName, genre, lang, tr, type Key } from './i18n';
import { CHANNELS } from './labels';
import { beaconMode, bookmarks, loadBookmarks, type Station } from './markers';
import { loadRadio, radio, Schedule, Weather } from './onair';
import { admin, api, dab, decoders, freq, hear, hearDab, loadDecoders, mode, playing, say } from './state';

type Group = 'fm' | 'dab' | 'sw' | 'repeater' | 'beacon' | 'data' | 'channel' | 'bookmark';
const GROUPS: [Group, Key][] = [['fm', 'gFm'], ['dab', 'gDab'], ['sw', 'gShort'], ['repeater', 'gRepeater'], ['data', 'gData'], ['beacon', 'gBeacon'], ['channel', 'gChannel'], ['bookmark', 'bookmarks']];
/** What explains a whole group; data services have an explanation each. */
export const GROUP_ENTRY: Partial<Record<Group, string>> = { fm: 'fmradio', dab: 'dab', sw: 'swl', repeater: 'repeater', beacon: 'beacons', channel: 'everybody' };
const group = signal<Group>('fm');
const near = signal<Station[]>([]);
const typed = signal('');
export function searchStations(q: string) { typed.value = q; location.hash = '#/find/stations'; }
interface Spot { freq: number; mode: Mode; sid?: number; label?: string }
interface Row { name: string; note: string; spots: Spot[]; /** Entered by hand. */ id?: number; /** Decoder with an explanation. */ about?: string }
export interface Section { title: string; rows: Row[] }

const by = <T,>(v: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of v) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return [...m]; };
const abc = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, lang.value, { sensitivity: 'base' });

function sections(g: Group): Section[] {
  switch (g) {
    case 'fm': {
      const known = [...radio.value.values()].filter((r) => r.freq > 87e6 && r.freq < 108.1e6).sort((a, b) => a.freq - b.freq);
      const rows = by(known.filter((r) => r.name), (r) => r.name).map(([name, v]) => ({ name, note: [genre(v.find((r) => r.kind)?.kind), ago(Math.max(...v.map((r) => r.last)))].filter(Boolean).join(' · '), spots: v.map((r) => ({ freq: r.freq, mode: 'wfm' as const })) })).sort(abc);
      const unnamed = known.filter((r) => !r.name);
      return [{ title: '', rows }, { title: tr('noName'), rows: unnamed.length ? [{ name: 'RDS', note: tr('noNameHint'), spots: unnamed.map((r) => ({ freq: r.freq, mode: 'wfm' as const })) }] : [] }];
    }
    case 'dab': return [...store.value.ensembles].sort((a, b) => a.freq - b.freq).map((e) => ({
      title: `${blockAt(e.freq)?.name ?? ''} ${e.name} · ${freqText(e.freq)} · ${ago(e.last)}`,
      rows: [{ name: '', note: '', spots: [...e.services].sort(abc).map((s) => ({ freq: e.freq, mode: 'dab' as const, sid: s.sid, label: s.name })) }],
    }));
    case 'repeater': return by(near.value.filter((s) => s.source === 'repeater' || s.source === 'own'), (s) => bandName(s.freq)).map(([title, v]) => ({ title, rows: v.map((s) => ({ name: s.name, note: [s.system, s.access, s.place, whereText(s), s.power != null ? powerText(s.power) : '', s.height != null ? `${tr('mastHeight')} ${s.height} m` : '', s.input ? `${tr('inputFreq')} ${freqText(s.input)}` : '', s.info].filter(Boolean).join(' · '), spots: [{ freq: s.freq, mode: usualMode(s.freq) }], id: s.source === 'own' ? s.id : undefined })) }));
    case 'beacon': return [{ title: tr('beaconHint'), rows: near.value.filter((s) => s.source === 'beacon').slice(0, 80).map((s) => ({ name: s.name, note: `${s.system === 'VOR' ? 'VOR · ' : ''}${s.place} · ${s.km} km`, spots: [{ freq: s.freq, mode: beaconMode(s) }] })) }];
    case 'data': return by(decoders.value.decoders.filter((d) => d.frequencies.length && d.enabled && d.available && d.id !== 'beacons'), (d) => category(d.category)).map(([title, v]) => ({ title, rows: v.map((d) => ({ name: decoderName(d), note: '', about: d.id, spots: d.frequencies.map((f) => ({ freq: f, mode: dataMode(f, d.id) })) })) }));
    case 'channel': return by(CHANNELS, (c) => c.label.split(' ')[0]).map(([title, v]) => ({ title: title === 'CB' ? `CB (41–80: ${tr('germanyOnly')})` : title, rows: [{ name: '', note: '', spots: v.map((c) => ({ freq: c.freq, mode: 'nfm' as const, label: c.label })) }] }));
    case 'bookmark': return [{ title: '', rows: bookmarks.value.map((b) => ({ name: b.name, note: b.note ?? '', spots: [{ freq: b.freq, mode: b.mode }] })) }];
    default: return [];
  }
}
const bandName = (f: number) => (f < 30e6 ? '10 m' : f < 54e6 ? '6 m' : f < 148e6 ? '2 m' : f < 450e6 ? '70 cm' : '23 cm');
const listen = (s: Spot) => { if (s.mode === 'dab') hearDab(s.freq, s.sid ?? null); else hear(s.freq, s.mode); location.hash = '#/listen'; };
const isOn = (s: Spot) => playing.value && freq.value === s.freq && (s.sid == null || dab.value?.playing === s.sid) && (mode.value === 'dab') === (s.mode === 'dab');

export function List({ list }: { list: Section[] }) {
  return <>{list.filter((s) => s.rows.length).map((s) => (
    <div key={s.title}>{s.title && <h3>{s.title}</h3>}
      <ul class="plain stationlist">{s.rows.map((r) => (
        <li key={r.name + r.spots[0]?.freq}>{(r.name || r.note) && <span><b>{r.name}</b>{r.about && <Info id={r.about} name={r.name} />}{r.note && <><br /><small class="muted">{r.note}</small></>}</span>}
          <span class="chips">{r.spots.map((p) => <button key={`${p.freq}${p.sid ?? ''}`} class="chip" aria-pressed={isOn(p)} onClick={() => listen(p)}>{p.label ?? freqText(p.freq)}{p.label && p.mode !== 'dab' && <small>{freqText(p.freq)}</small>}</button>)}{r.id != null && admin.value && <button class="chip" aria-label={`${tr('remove')}: ${r.name}`} onClick={() => { if (confirm(`${tr('remove')}: ${r.name}?`)) void api('DELETE', `/stations/${r.id}`).then(loadNear).catch((e) => say(e.message)); }}>×</button>}</span></li>))}</ul></div>))}</>;
}

const loadNear = () => {
  forgetSites();
  return Promise.all([[10e3, 118e6], [28e6, 2e9]].map(([a, b]) => api<Station[]>('GET', `/stations?low=${a}&high=${b}`))).then(([a, b]) => { near.value = [...a.filter((s) => s.source === 'beacon'), ...b]; }).catch(() => {});
};

/** A station of one's own. It replaces what the public list says about the same name. */
function AddStation() {
  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement, d = new FormData(form), v = (k: string) => String(d.get(k) ?? '').trim();
    const num = (k: string) => { const n = Number(v(k).replace(',', '.')); return v(k) && Number.isFinite(n) ? n : null; };
    const f = parseFreq(v('freq')), watts = num('power'), lat = num('lat'), lon = num('lon');
    if (f === null || lat === null || lon === null) return say(tr('stationBad'));
    try {
      await api('POST', '/stations', { name: v('name'), freq: f, input: v('input') ? parseFreq(v('input')) : null, system: v('system'), place: v('place'), access: v('access'), lat, lon, power: watts === null ? null : watts / 1000, height: num('height'), ground: num('ground'), info: v('info'), link: v('link') });
      form.reset(); say(tr('saved')); await loadNear();
    } catch (x) { say((x as Error).message); }
  };
  return (
    <details class="more"><summary>{tr('addStation')}</summary>
      <p class="muted">{tr('addStationHint')}</p>
      <form class="grid" onSubmit={add}>
        <label>{tr('name')}<input name="name" required maxLength={80} /></label>
        <label>{tr('frequency')} (MHz)<input name="freq" required inputMode="decimal" /></label>
        <label>{tr('inputFreq')} (MHz)<input name="input" inputMode="decimal" /></label>
        <label>{tr('mode')}<input name="system" maxLength={80} placeholder="FM, DMR" /></label>
        <label>{tr('access')}<input name="access" maxLength={80} placeholder="CC1, 67.0 Hz" /></label>
        <label>{tr('place')}<input name="place" maxLength={80} /></label>
        <label>{tr('latitude')}<input name="lat" required inputMode="decimal" /></label>
        <label>{tr('longitude')}<input name="lon" required inputMode="decimal" /></label>
        <label>{tr('txPower')} (W ERP)<input name="power" inputMode="decimal" /></label>
        <label>{tr('mastHeight')} (m)<input name="height" inputMode="decimal" /></label>
        <label>{tr('groundHeight')} (m)<input name="ground" inputMode="decimal" /></label>
        <label>{tr('website')}<input name="link" type="url" placeholder="https://" /></label>
        <label>{tr('note')}<input name="info" maxLength={1000} /></label>
        <button>{tr('add')}</button>
      </form>
    </details>
  );
}

export const loadStations = () => { void loadRadio(); void loadDab(); void loadBookmarks(); void loadDecoders(); void loadNear(); };
/** What fits to the words, by group. */
export function findStations(words: string) {
  const s = words.trim().toLowerCase();
  const match = (list: Section[]) => list.map((x) => ({ ...x, rows: x.title.toLowerCase().includes(s) ? x.rows : x.rows.map((r) => `${r.name} ${r.note}`.toLowerCase().includes(s) ? r : { ...r, spots: r.spots.filter((p) => `${p.label ?? ''} ${freqText(p.freq)}`.toLowerCase().includes(s)) }).filter((r) => r.spots.length) })).filter((x) => x.rows.length);
  return s ? GROUPS.map(([id, name]) => [id, name, match(sections(id))] as const).filter((x) => x[2].length) : [];
}

export function StationsPage() {
  const q = typed.value;
  // Words from the search count for this visit only.
  useEffect(() => { loadStations(); return () => { typed.value = ''; }; }, []);
  const s = q.trim(), g = group.value, found = findStations(q);
  const own = sections(g);
  return (
    <div class="settings">
      <input type="search" placeholder={tr('searchAll')} aria-label={tr('searchAll')} value={q} onInput={(e) => (typed.value = e.currentTarget.value)} />
      {s ? (found.length ? found.map(([id, name, list]) => <section key={id} class="panel"><h2>{tr(name)}</h2><List list={list} /></section>) : <p class="muted">{tr('noResults')}</p>) : <>
        <div class="chips groups">{GROUPS.map(([id, name]) => <button key={id} class="chip" aria-pressed={g === id} onClick={() => (group.value = id)}>{tr(name)}</button>)}</div>
        {GROUP_ENTRY[g] && <button class="link aboutgroup" onClick={() => (explained.value = GROUP_ENTRY[g]!)}><i class="why" aria-hidden="true">i</i>{tr('lnAbout')} {tr(GROUPS.find((x) => x[0] === g)![1])}</button>}
        {g === 'sw' ? <><Weather /><Schedule /></> : <section class="panel">
          <h2>{tr(GROUPS.find((x) => x[0] === g)![1])}</h2>
          {g === 'repeater' && admin.value && <AddStation />}{g === 'fm' && <FmSearch />}{g === 'dab' && <DabSearch />}
          {own.some((x) => x.rows.length) ? <List list={own} /> : <p class="muted">{tr(g === 'repeater' && admin.value ? 'repeaterNone' : 'noResults')}</p>}
        </section>}
        <About full />
      </>}
    </div>
  );
}
