import { behind, serverNow } from './clock';
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { compass, freqText, parseFreq } from './format';
import { lang, tr, type Key } from './i18n';
import { programMode, bandAt, type Mode } from './bands';
import { langName, listenTo, near, type Program } from './onair';
import { runs, SERVICES, type Tune } from './services';
import { Order, type Rank } from './order';
import { Passes } from './passes';
import { admin, api, freq, info, mode, planned, say, type Job } from './state';
import { every } from './poll';
import { href } from './route';

interface Plan { id: number; name: string; freq: number; mode: string; start: number; minutes: number; repeat: 'once' | 'daily' | 'weekly' | 'interval'; every: number }
interface Data { order: Rank[]; upcoming: Job[]; plans: Plan[]; busy: Job | null; orbits: number | null }
/** Common things to decode. Balloons start shortly before midnight and noon UTC. */
const TEMPLATES: { name: Key; freq: number; minutes: number; every: number; at?: [number, number] }[] = [
  { name: 'c_sonde', freq: 404.5e6, minutes: 60, every: 0, at: [22, 50] }, { name: 'c_aircraft', freq: 1090e6, minutes: 5, every: 45 }, { name: 'c_ship', freq: 162e6, minutes: 5, every: 60 }, { name: 'c_mesh', freq: 869.525e6, minutes: 10, every: 60 },
];
/** The next time of day in UTC. */
const next = (h: number, m: number) => { const d = new Date(serverNow()); d.setUTCHours(h, m, 0, 0); return +d + (+d < serverNow() ? 86400e3 : 0); };
const data = signal<Data | null>(null);
const load = () => api<Data>('GET', '/planner').then((d) => (data.value = d)).catch((e) => say(e.message));
const when = (ms: number) => new Date(ms).toLocaleString(lang.value, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const hm = (ms: number) => new Date(ms).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
export const skip = (key: string) => api('POST', '/planner/skip', { key }).then(load).catch((e) => say(e.message));

/** One thing that happens at a certain time. */
interface Happening { key: string; group: 'sat' | 'small' | 'weather' | 'radio' | 'own'; name: string; note: string; from: number; to: number; tunes: Tune[]; job?: Job; uncertain?: boolean }
const TABS: [Happening['group'] | '', Key][] = [['', 'all'], ['sat', 'evSat'], ['small', 'evSmall'], ['weather', 'evWeather'], ['radio', 'evRadio'], ['own', 'evOwn']];
const tab = signal<Happening['group'] | ''>('');
const short = signal<Program[]>([]);
const AHEAD = 24 * 3600e3;
const loadShort = () => { const now = serverNow(); return api<Program[]>('GET', `/schedule?low=0&high=30000000&short=true&since=${now}&until=${now + AHEAD}`).then((v) => (short.value = v)).catch(() => {}); };
/** Coast stations and weather services appear in the broadcast schedule too. */
const WEATHER = /fax|coastguard|volmet|\bwx\b|meteo|cross |kystradio|radio wx|navtex/i;
function fromProgram(p: Program): Happening {
  const hz = p.khz * 1000, weather = WEATHER.test(p.station), chart = /fax/i.test(p.station), band = bandAt(hz);
  const mode = programMode(p.station) === 'drm' ? 'drm' : !weather && (band?.group === 'broadcast' || !band) ? 'am' : 'usb';
  return { key: `p${p.khz}${p.from}${p.station}`, group: weather ? 'weather' : 'radio', name: p.station, note: chart ? tr('mediaFax') : p.language.split(',').map(langName).join(', '), from: p.from, to: p.to, tunes: [{ freq: hz, dial: chart ? hz - 1900 : hz, mode }], uncertain: p.uncertain };
}
/** The same broadcast on several frequencies is one entry. */
function together(v: Happening[]): Happening[] {
  const m = new Map<string, Happening>();
  for (const h of v) {
    const k = `${h.name}|${h.from}|${h.to}`, o = m.get(k);
    if (!o) m.set(k, h); else if (!o.tunes.some((t) => t.freq === h.tunes[0].freq)) o.tunes.push(h.tunes[0]);
  }
  return [...m.values()];
}
function happenings(jobs: Job[], now: number): Happening[] {
  const l = lang.value, until = now + AHEAD;
  return [
    ...jobs.filter((j) => j.auto || j.plan || (j.pass?.elevation ?? 0) >= 10).map((j): Happening => ({ key: j.key, group: j.small && !j.auto ? 'small' : j.satellite ? 'sat' : 'own', name: j.name, note: j.pass ? `${tr('highest')} ${Math.round(j.pass.elevation)}° · ${j.pass.azimuth.map(compass).join(' → ')}` : '', from: j.start, to: j.end, tunes: [{ freq: j.freq, dial: j.freq, mode: j.mode as Mode }], job: j })),
    ...SERVICES.flatMap((s) => runs(s, now, until).map((r): Happening => ({ key: `${s.name.en}${r.from}`, group: 'weather', name: s.name[l], note: s.note[l], ...r, tunes: s.tunes }))),
    // The German weather service is listed above in more detail. Data for machines and distant targets are left out.
    ...together(short.value.filter((p) => !/^DWD /.test(p.station) && !p.language.startsWith('-') && near(p) === 0).map(fromProgram)),
  ].filter((h) => h.to > now).sort((a, b) => a.from - b.from || a.name.localeCompare(b.name));
}
const span = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** Low frequencies carry further at night. */
const best = (h: Happening, now: number) => { const hour = new Date(Math.max(now, h.from)).getUTCHours(); return h.tunes[h.tunes.length > 2 && hour >= 8 && hour < 16 ? 1 : 0]; };

/** The plans and what belongs to them. Whoever may change something gets the settings too. */
function usePlanner() {
  const [settings, setSettings] = useState<any>(null);
  useEffect(() => {
    void load();
    if (admin.value) void api('GET', '/settings').then(setSettings).catch(() => {});
    return every(15_000, load);
  }, []);
  // Start and end of a recording change the lists at once.
  useEffect(() => { if (planned.value) void load(); }, [planned.value]);
  const save = async (s: any) => {
    setSettings(s);
    try { await api('PUT', '/settings', s); await load(); setTimeout(load, 4000); } catch (e) { say((e as Error).message); }
  };
  const auto = (id: number, on: boolean) => void save({ ...settings, auto_satellites: on ? [...settings.auto_satellites, id] : settings.auto_satellites.filter((x: number) => x !== id) });
  const place = settings ? settings.lat != null && settings.lon != null : true;
  return { d: data.value, settings, save, auto, place };
}
function Busy({ job }: { job: Job | null }) {
  return job && <section class="panel now"><h2>{tr('recRunning')}: {job.name}</h2><p>{freqText(job.freq)} · {tr('to')} {hm(job.end)}</p>{admin.value && <button onClick={() => void skip(job.key)}>{tr('stopRecording')}</button>}</section>;
}

/** What can be received in the next hours, for everybody. */
export function Ahead() {
  const [max, setMax] = useState(30), { d, settings, auto, place } = usePlanner();
  useEffect(() => { void loadShort(); return every(1800_000, loadShort); }, []);
  if (!d) return <p class="splash">{tr('loading')}</p>;
  const now = serverNow(), all = happenings(d.upcoming, now), inTab = (h: Happening, k: string) => (k ? h.group === k : h.group !== 'small'), list = all.filter((h) => inTab(h, tab.value));
  // A happening counts as planned when a recording covers its beginning on one of its frequencies.
  const planned_ = (h: Happening) => d.upcoming.find((j) => j.plan && h.tunes.some((t) => t.dial === j.freq) && j.start < h.to && j.end > h.from);
  const record = async (h: Happening, t: Tune) => {
    const from = Math.max(serverNow(), h.from);
    try { await api('POST', '/planner', { name: h.name.slice(0, 80), freq: t.dial, mode: t.mode, start: from, minutes: Math.max(1, Math.ceil((h.to - from) / 60_000)), repeat: 'once' }); await load(); say(`${h.name}: ${tr('recordingPlanned')}`); } catch (e) { say((e as Error).message); }
  };
  return (
    <div class="settings">
      <Busy job={d.busy} />
      <section class="panel">
        <h2>{tr('upcoming')}</h2>
        {!place && <p class="bad">{tr('needPosition')}</p>}
        {d.orbits && serverNow() - d.orbits > 7 * 86400e3 && <p class="bad">{tr('orbitsOld')} {when(d.orbits)}</p>}
        {Math.abs(behind.value) > 90_000 && <p class="bad" role="status">{tr('clockWrong').replace('{n}', String(Math.round(Math.abs(behind.value) / 60_000)))}</p>}
        <div class="chips groups">{TABS.map(([k, name]) => <button key={k} class="chip" aria-pressed={tab.value === k} onClick={() => { tab.value = k; setMax(30); }}>{tr(name)} <small>{all.filter((h) => inTab(h, k)).length}</small></button>)}</div>
        {tab.value === 'small' && <p class="muted">{tr('smallHint')}</p>}
        {list.length === 0 ? <p class="muted">{tr('nothingPlanned')}</p> : <ul class="plain events-ahead">{list.slice(0, max).map((h) => {
          const mine = h.group !== 'own' && planned_(h), on = h.from <= now;
          return (
            <li key={h.key} class={on ? 'on' : ''}>
              <time>{h.from - now > 12 * 3600e3 || new Date(h.from).getDate() !== new Date(now).getDate() ? when(h.from) : hm(h.from)}<br /><small class="muted">{on ? `${tr('stillFor')} ${span(h.to - now)}` : `${tr('inTime')} ${span(h.from - now)}`}</small></time>
              <span><b>{h.name}</b>{h.uncertain && ' ?'}<br /><small class="muted">{[h.note, `${Math.round((h.to - h.from) / 60_000)} min`].filter(Boolean).join(' · ')}</small>
                <span class="chips">{h.tunes.map((t) => <button key={t.freq} class="chip" title={tr('tune')} onClick={() => listenTo(t.dial, t.mode)}>{freqText(t.freq)}</button>)}</span></span>
              {h.job ? (admin.value ? (h.job.auto ? <button class="link" onClick={() => void skip(h.job!.key)}>{tr('skip')}</button> : h.job.yields ? <small>{tr('yields')} {h.job.yields}</small> : h.job.satellite && settings && <button class="link" onClick={() => auto(h.job!.satellite!, true)}>{tr('alwaysRecord')}</button>) : h.job.auto && <small>{tr('recordingPlanned')}</small>)
                : mine ? <small>{tr('recordingPlanned')}</small> : admin.value && <button class="link" onClick={() => void record(h, best(h, now))}>{tr('recordOnce')}</button>}
            </li>);
        })}</ul>}
        {list.length > max && <button class="more" onClick={() => setMax(max + 50)}>{tr('showMore')} ({list.length - max})</button>}
        <p class="muted">{tr('eventsHint')}</p>
        {admin.value && <p><a href={href('plans')}>{tr('toPlans')}</a></p>}
      </section>
      {info.value?.user?.role !== 'guest' && <Passes />}
    </div>
  );
}

/** What this station records and decodes by itself. */
export function PlansPage() {
  const [edit, setEdit] = useState<Plan | null>(null), [repeat, setRepeat] = useState('once'), [kind, setKind] = useState(''), { d, settings, save, auto, place } = usePlanner();
  const change = (p: Plan | null) => { setEdit(p); setRepeat(p?.repeat ?? 'once'); setKind(p?.mode ?? ''); };
  const reorder = (keys: string[]) => {
    const old = data.value?.order ?? [];
    if (data.value && keys.every((k) => old.some((r) => r.key === k))) data.value = { ...data.value, order: keys.map((k) => old.find((r) => r.key === k)!) };
    void api('POST', '/planner/order', keys).then(load).catch((e) => { say(e.message); void load(); });
  };
  if (!d) return <p class="splash">{tr('loading')}</p>;
  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    const id = edit?.id;
    const form = e.currentTarget as HTMLFormElement, f = new FormData(form), hz = parseFreq(String(f.get('freq')));
    if (hz === null) return say(tr('frequency'));
    try {
      await api(id ? 'PUT' : 'POST', id ? `/planner/${id}` : '/planner', { name: f.get('name'), freq: hz, mode: f.get('mode'), start: new Date(String(f.get('start'))).getTime(), minutes: Number(f.get('minutes')), repeat: f.get('repeat'), every: Number(f.get('every')) || 0 });
      change(null);
      form.reset();
      await load();
    } catch (x) { say((x as Error).message); }
  };
  const localTime = (t: number) => new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), local = localTime(serverNow() + 300_000);
  return (
    <div class="settings">
      <Busy job={d.busy} />
      <section class="panel">
        <h2>{tr('ownPlans')}</h2>
        {d.plans.length === 0 && <p class="muted">{tr('nothingPlanned')}</p>}
        {d.plans.length > 0 && <ul class="plain">{d.plans.map((p) => <li key={p.id}><span>{p.name} <small class="muted">{freqText(p.freq)} · {when(p.start)} · {p.minutes} min · {p.repeat === 'interval' ? `${tr('ifEvery')} ${p.every} min` : tr(p.repeat)}{p.mode === 'decode' && ` · ${tr('decodeOnly')}`}</small></span><button class="link" onClick={() => change(p)}>{tr('change')}</button><button class="link" onClick={() => void api('DELETE', `/planner/${p.id}`).then(load)}>{tr('remove')}</button></li>)}</ul>}
        <p><a href={href('results', 'ahead')}>{tr('toAhead')}</a> · <a href={href('results', 'media')}>{tr('recordingsThere')}</a></p>
      </section>
      <section class="panel">
        <h2>{tr(edit?.id ? 'planChange' : 'planRecording')}</h2>
        {!edit?.id && <div class="chips"><small class="muted">{tr('templates')}</small>{TEMPLATES.map((t) => <button key={t.name} class="chip" onClick={() => change({ id: 0, name: tr(t.name), freq: t.freq, mode: 'decode', start: t.at ? next(...t.at) : serverNow() + 300_000, minutes: t.minutes, repeat: t.every ? 'interval' : 'daily', every: t.every })}>{tr(t.name)}</button>)}</div>}
        <form key={`${edit?.id ?? 0}${edit?.name ?? ''}`} class="grid" onSubmit={add}>
          <label>{tr('name')}<input name="name" required maxLength={80} defaultValue={edit?.name} /></label>
          <label>{tr('frequency')}<input name="freq" required defaultValue={freqText(edit?.freq ?? freq.value)} /></label>
          <label>{tr('mode')}<select name="mode" value={kind || mode.value} onChange={(e) => setKind(e.currentTarget.value)}><option value="decode">{tr('decodeOnly')}</option>{['am', 'nfm', 'wfm', 'usb', 'lsb', 'cw'].map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</select></label>
          <label>{tr('startTime')}<input name="start" type="datetime-local" required defaultValue={edit ? localTime(edit.start) : local} /></label>
          <label>{tr('lengthMinutes')}<input name="minutes" type="number" min={1} max={720} defaultValue={edit?.minutes ?? 30} required /></label>
          <label>{tr('repeat')}<select name="repeat" value={repeat} onChange={(e) => setRepeat(e.currentTarget.value)}><option value="once">{tr('once')}</option><option value="daily">{tr('daily')}</option><option value="weekly">{tr('weekly')}</option><option value="interval">{tr('interval')}</option></select></label>
          {repeat === 'interval' && <label>{tr('everyMinutes')}<input name="every" type="number" min={5} max={1440} defaultValue={edit?.every || 60} required /></label>}
          <button class="primary">{tr(edit?.id ? 'save' : 'add')}</button>{edit && <button type="button" onClick={() => change(null)}>{tr('cancel')}</button>}
          {(kind || mode.value) === 'decode' && <p class="muted">{tr('decodeOnlyHint')}</p>}
        </form>
      </section>
      {settings && <section class="panel">
        <h2>{tr('evSat')}</h2>
        <label class="check"><input type="checkbox" checked={settings.satellites} onChange={(e) => void save({ ...settings, satellites: e.currentTarget.checked })} />{tr('orbitsOnline')}</label>
        {!place && <p class="bad">{tr('needPosition')}</p>}
        {admin.value && settings?.auto_satellites.length > 0 && <div class="grid">
          {[...new Map(d.upcoming.filter((j) => j.satellite).map((j) => [j.satellite!, j.name]))].filter(([id]) => settings.auto_satellites.includes(id)).map(([id, name]) => <button key={id} onClick={() => auto(id, false)}>{name}: {tr('noLongerRecord')}</button>)}
        </div>}
      </section>}
      {d.order.length > 0 && <section class="panel"><h2>{tr('orTitle')}</h2><p class="muted">{tr('orHint')}</p><Order list={d.order} save={reorder} rest={(min_elevation) => settings && void save({ ...settings, min_elevation })} own={[...new Map(d.upcoming.filter((j) => j.satellite && settings?.auto_satellites.includes(j.satellite)).map((j) => [j.satellite!, j.name]))]} /></section>}
      {settings && <section class="panel"><h2>{tr('mediaMissed')}</h2>
        <div class="grid"><label>{tr('emptyDays')}<input type="number" min={0} max={365} value={settings.empty_days} onChange={(e) => void save({ ...settings, empty_days: Math.max(0, Math.min(365, Math.round(Number(e.currentTarget.value) || 0))) })} /><small class="muted">{tr('emptyDaysHint')}</small></label></div>
      </section>}
    </div>
  );
}
