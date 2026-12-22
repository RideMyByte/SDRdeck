import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { Calls } from './calls';
import { Chat, Nodes } from './chat';
import { Check } from './check';
import { Sondes } from './sondes';
import { Skies } from './skies';
import { Today } from './today';
import { EventRow, HUE } from './events';
import { category, lang, tr } from './i18n';
import { api, events, info, say, type Ev } from './state';

const filter = signal({ category: '', q: '', unverified: false });
const PAGE = 100;

const tab = signal<'today' | 'weather' | 'events' | 'sondes' | 'chat' | 'nodes' | 'calls' | 'check'>('today');

export function Log() {
  const guest = info.value?.user?.role === 'guest', tabs = ([['today', 'today'], ['weather', 'c_weather'], ['events', 'messages'], ['sondes', 'c_sonde'], ['chat', 'chat'], ['nodes', 'nodes'], ['calls', 'calls'], ['check', 'check']] as const).filter(([t]) => !guest || (t !== 'calls' && t !== 'nodes' && t !== 'check'));
  return (
    <div class="log">
      <div class="chips groups" role="tablist">{tabs.map(([t, name]) => <button key={t} role="tab" class="chip" aria-selected={tab.value === t} aria-pressed={tab.value === t} onClick={() => (tab.value = t)}>{tr(name)}</button>)}</div>
      {tab.value === 'today' ? <Today open={(t, c) => { if (c) filter.value = { category: c, q: '', unverified: false }; tab.value = t; }} /> : tab.value === 'weather' ? <Skies /> : tab.value === 'sondes' ? <Sondes /> : tab.value === 'chat' ? <Chat /> : tab.value === 'nodes' && !guest ? <Nodes /> : tab.value === 'calls' && !guest ? <Calls /> : tab.value === 'check' && !guest ? <Check /> : <Messages />}
    </div>
  );
}

function Messages() {
  const [list, setList] = useState<Ev[] | null>(null);
  const [end, setEnd] = useState(false);
  const f = filter.value;
  const query = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams(extra);
    if (f.category) p.set('category', f.category);
    if (f.q) p.set('q', f.q);
    if (f.unverified) p.set('unverified', 'true');
    return p.toString();
  };
  const load = async (before?: number) => {
    try {
      const v = await api<Ev[]>('GET', `/events?${query({ limit: String(PAGE), ...(before ? { before: String(before) } : {}) })}`);
      setList((old) => (before ? [...(old ?? []), ...v] : v));
      setEnd(v.length < PAGE);
    } catch (e) { say((e as Error).message); setList((l) => l ?? []); }
  };
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [f]);
  // New entries appear on top as long as they match.
  const top = list?.[0]?.time ?? 0;
  const fresh = events.value.filter((e) => e.time > top && !list?.some((x) => x.id === e.id) && (!f.category || e.category === f.category) && (f.unverified || e.valid) && (!f.q || `${e.text} ${e.source} ${e.name}`.toLowerCase().includes(f.q.toLowerCase())));
  const all = [...fresh, ...(list ?? [])];
  const last = list?.filter((e) => e.id > 0).at(-1);
  return (
    <>
      <div class="filters">
        <input type="search" placeholder={tr('search')} aria-label={tr('search')} value={f.q} onInput={(e) => (filter.value = { ...f, q: e.currentTarget.value })} />
        <select aria-label={tr('all')} value={f.category} onChange={(e) => (filter.value = { ...f, category: e.currentTarget.value })}>
          <option value="">{tr('all')}</option>{Object.keys(HUE).map((c) => <option key={c} value={c}>{category(c)}</option>)}
        </select>
        <label class="check"><input type="checkbox" checked={f.unverified} onChange={(e) => (filter.value = { ...f, unverified: e.currentTarget.checked })} />{tr('unverified')}</label>
        <span class="export">{tr('export')}: <a href={`/api/events.csv?${query()}`} download>CSV</a> <a href={`/api/events.jsonl?${query()}`} download>JSON</a></span>
      </div>
      {list === null ? <p class="muted">{tr('loading')}</p> : all.length === 0 ? <p class="muted">{tr('noResults')}</p> : <ul class="events full">{all.map((e, i) => {
        const day = (t: number) => new Date(t).toLocaleDateString(lang.value, { weekday: 'long', day: 'numeric', month: 'long' });
        return <>{(!i || day(all[i - 1].time) !== day(e.time)) && <li key={`d${e.time}`} class="day">{day(e.time)}</li>}<EventRow key={e.id} e={e} full /></>;
      })}</ul>}
      {last && !end && <button class="more" onClick={() => void load(last.id)}>{tr('more')}</button>}
    </>
  );
}
