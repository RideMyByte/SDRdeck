import { Europe } from './satmap';
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { Calls } from './calls';
import { Chat, Nodes } from './chat';
import { Check } from './check';
import { Sondes } from './sondes';
import { Skies } from './skies';
import { Today } from './today';
import { EventRow, HUE, hueOf } from './events';
import { inARow } from './format';
import { Places } from './places';
import { Safe } from './safe';
import { Icon, symbolOf } from './symbols';
import { category, decoderName, lang, tr } from './i18n';
import { api, decoders, events, info, loadDecoders, say, type Ev } from './state';

const filter = signal({ category: '', decoder: '', q: '', unverified: false });
const PAGE = 100;

const tab = signal<'today' | 'weather' | 'events' | 'sondes' | 'chat' | 'nodes' | 'calls' | 'check'>('today');

/** Open the messages of one decoder. */
export function showMessages(category: string, decoder: string) {
  filter.value = { category, decoder, q: '', unverified: false };
  tab.value = 'events';
  location.hash = '#/log';
}

export function Log() {
  const guest = info.value?.user?.role === 'guest', tabs = ([['today', 'today'], ['weather', 'c_weather'], ['events', 'messages'], ['sondes', 'c_sonde'], ['chat', 'chat'], ['nodes', 'nodes'], ['calls', 'calls'], ['check', 'check']] as const).filter(([t]) => !guest || (t !== 'calls' && t !== 'nodes' && t !== 'check'));
  return (
    <div class="log">
      <div class="chips groups" role="tablist">{tabs.map(([t, name]) => <button key={t} role="tab" class="chip" aria-selected={tab.value === t} aria-pressed={tab.value === t} onClick={() => (tab.value = t)}>{tr(name)}</button>)}</div>
      <Safe key={tab.value}>{tab.value === 'today' ? <Today open={(t, c) => { if (c) filter.value = { category: c, decoder: '', q: '', unverified: false }; tab.value = t; }} /> : tab.value === 'weather' ? <><Europe /><Skies /></> : tab.value === 'sondes' ? <Sondes /> : tab.value === 'chat' ? <Chat /> : tab.value === 'nodes' && !guest ? <Nodes /> : tab.value === 'calls' && !guest ? <Calls /> : tab.value === 'check' && !guest ? <Check /> : <Messages />}</Safe>
    </div>
  );
}

function days(list: Ev[]): [string, Ev[]][] {
  const m = new Map<string, Ev[]>();
  for (const e of list) { const d = new Date(e.time).toLocaleDateString(lang.value, { weekday: 'long', day: 'numeric', month: 'long' }), v = m.get(d); if (v) v.push(e); else m.set(d, [e]); }
  return [...m];
}
function Messages() {
  const [list, setList] = useState<Ev[] | null>(null);
  const [end, setEnd] = useState(false);
  const f = filter.value;
  const query = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams(extra);
    if (f.category) p.set('category', f.category);
    if (f.decoder) p.set('decoder', f.decoder);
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
  const fresh = events.value.filter((e) => e.time > top && !list?.some((x) => x.id === e.id) && (!f.category || e.category === f.category) && (!f.decoder || e.decoder === f.decoder) && (f.unverified || e.valid) && (!f.q || `${e.text} ${e.source} ${e.name}`.toLowerCase().includes(f.q.toLowerCase())));
  const all = [...fresh, ...(list ?? [])];
  // FT8 alone sends so much that everything else of its kind drowns in it.
  useEffect(() => void loadDecoders(), []);
  const kinds = f.category ? decoders.value.decoders.filter((d) => d.category === f.category && d.available && d.enabled).sort((a, b) => decoderName(a).localeCompare(decoderName(b))) : [];
  const last = list?.filter((e) => e.id > 0).at(-1);
  return (
    <>
      <div class="filters">
        <input type="search" placeholder={tr('search')} aria-label={tr('search')} value={f.q} onInput={(e) => (filter.value = { ...f, q: e.currentTarget.value })} />
        <label class="check"><input type="checkbox" checked={f.unverified} onChange={(e) => (filter.value = { ...f, unverified: e.currentTarget.checked })} />{tr('unverified')}</label>
        <span class="export">{tr('export')}: <a href={`/api/events.csv?${query()}`} download>CSV</a> <a href={`/api/events.jsonl?${query()}`} download>JSON</a></span>
      </div>
      <div class="chips groups kinds">{['', ...Object.keys(HUE).filter((c) => c !== 'radio')].map((c) => <button key={c} class="chip" aria-pressed={f.category === c} style={c ? { '--hue': hueOf(c) } : undefined} onClick={() => (filter.value = { ...f, category: c, decoder: '' })}>{c && <Icon of={symbolOf(c)} />}{c ? category(c) : tr('all')}</button>)}</div>
      {kinds.length > 1 && <div class="chips groups">{kinds.map((d) => <button key={d.id} class="chip" aria-pressed={f.decoder === d.id} onClick={() => (filter.value = { ...f, decoder: f.decoder === d.id ? '' : d.id })}>{decoderName(d)}</button>)}</div>}
      <Places of={f.category} />
      {list === null ? <p class="muted">{tr('loading')}</p> : all.length === 0 ? <p class="muted">{tr('noResults')}</p> : <ul class="events full">{days(all).map(([d, v]) => [<li key={d} class="day">{d}</li>, ...inARow(v).map((r) => <EventRow key={r[0].id} e={r[0]} rest={r.slice(1)} full />)])}</ul>}
      {last && !end && <button class="more" onClick={() => void load(last.id)}>{tr('more')}</button>}
    </>
  );
}
