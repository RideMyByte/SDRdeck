// What people write over LoRa networks and APRS, by channel, and who takes part. This station only listens.
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ago, freqText, km, kmText } from './format';
import { focus } from './focus';
import { HUE } from './events';
import { lang, tr, type Key } from './i18n';
import { Icon, NETS } from './symbols';
import { api, events, hear, info, say, type Ev } from './state';

interface Node { net: string; id: string; name: string | null; short: string | null; role: string | null; lat: number | null; lon: number | null; alt: number | null; values: Record<string, number> | null; hops: number | null; snr: number | null; freq: number | null; first: number; last: number; count: number }
const netOf = (e: Ev): string => e.data?.net ?? 'aprs';
/** Messages to single stations share one entry per network. */
const roomOf = (e: Ev) => `${netOf(e)}|${e.data?.channel ?? ''}`;
const room = signal('');
const net = signal('');
const PAGE = 200;
const day = (t: number) => new Date(t).toLocaleDateString(lang.value, { weekday: 'long', day: 'numeric', month: 'long' });
/** The same sender always has the same colour. */
const colour = (s: string) => `hsl(${[...s].reduce((a, c) => (a * 31 + c.codePointAt(0)!) % 360, 7)} 60% 60%)`;

function roomName(key: string) {
  const [n, c] = key.split('|');
  return c === '*' ? tr('toAll') : c || (n === 'aprs' ? tr('aprsMessages') : tr('toOne'));
}
export function Chat() {
  const [list, setList] = useState<Ev[] | null>(null), [end, setEnd] = useState(false), bottom = useRef<HTMLDivElement>(null);
  const load = (before?: number) => api<Ev[]>('GET', `/events?chat=true&limit=${PAGE}${before ? `&before=${before}` : ''}`).then((v) => { setList((o) => (before ? [...(o ?? []), ...v] : v)); setEnd(v.length < PAGE); }).catch((e) => { say(e.message); setList((o) => o ?? []); });
  useEffect(() => void load(), []);
  const known = new Set(list?.map((e) => e.id));
  const all = [...events.value.filter((e) => e.data?.message && !known.has(e.id) && (!list?.length || e.time >= list[0].time)), ...(list ?? [])];
  const rooms = new Map<string, Ev[]>();
  for (const e of all) { const k = roomOf(e), l = rooms.get(k); if (l) l.push(e); else rooms.set(k, [e]); }
  const open = rooms.has(room.value) ? room.value : [...rooms.keys()][0] ?? '';
  const shown = [...(rooms.get(open) ?? [])].reverse();
  useEffect(() => { bottom.current?.scrollTo(0, bottom.current.scrollHeight); }, [open, shown.length]);
  if (!list) return <p class="muted">{tr('loading')}</p>;
  if (!all.length) return <div class="panel"><p>{tr('chatNone')}</p><Tuning /></div>;
  return (
    <div class="chat">
      <ul class="rooms">{[...rooms].map(([k, v]) => { const n = NETS[k.split('|')[0]] ?? NETS.aprs; return (
        <li key={k}><button aria-pressed={k === open} onClick={() => (room.value = k)} style={{ '--hue': n.hue }}><b>{roomName(k)}</b><time>{ago(v[0].time)}</time><small><Icon of={n.symbol} /> {n.name} · {v[0].name ?? v[0].source}: {v[0].data.message}</small></button></li>); })}</ul>
      <div class="talk" ref={bottom}>
        {!end && <button class="link" onClick={() => void load(list.at(-1)?.id)}>{tr('more')}</button>}
        {shown.map((e, i) => { const who = e.name ?? e.source ?? '?', same = i > 0 && shown[i - 1].source === e.source && e.time - shown[i - 1].time < 600_000; return <>
          {(!i || day(shown[i - 1].time) !== day(e.time)) && <p key={`d${e.id}`} class="date">{day(e.time)}</p>}
          <div key={e.id} class={`bubble ${same ? 'same' : ''}`}>
            {!same && <b style={{ color: colour(who) }}>{who}{e.data.to && <span class="muted"> → {e.data.to}</span>}</b>}
            <p>{e.data.message}</p>
            <small class="muted" title={e.data.path ? `${tr('via')} ${Array.isArray(e.data.path) ? e.data.path.join(' → ') : e.data.path}` : undefined}>{e.data.hops != null && (e.data.hops ? `${e.data.hops} ${tr('hops')} · ` : `${tr('heardDirect')} · `)}{new Date(e.time).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' })}</small>
          </div></>; })}
      </div>
      <p class="muted">{tr('chatHint')}</p>
    </div>
  );
}

/** The receiver has to be on one of these frequencies to hear anything. */
function Tuning() {
  return <div class="chips">{([[869.525e6, 'Meshtastic, MeshCore'], [433.175e6, 'MeshCom, LoRa APRS'], [144.8e6, 'APRS']] as const).map(([f, n]) => <button key={f} class="chip" onClick={() => { hear(f, 'nfm'); location.hash = '#/listen'; }}>{n}<small>{freqText(f)}</small></button>)}</div>;
}

export function Nodes() {
  const [list, setList] = useState<Node[] | null>(null), [q, setQ] = useState('');
  const newest = events.value.find((e) => e.category === 'mesh')?.id;
  useEffect(() => void api<Node[]>('GET', '/mesh?minutes=43200').then(setList).catch((e) => { say(e.message); setList([]); }), [newest]);
  if (!list) return <p class="muted">{tr('loading')}</p>;
  const p = info.value?.position, s = q.trim().toLowerCase();
  const shown = list.filter((n) => (!net.value || n.net === net.value) && (!s || `${n.name} ${n.short} ${n.id}`.toLowerCase().includes(s)));
  const here = Object.keys(NETS).filter((n) => list.some((x) => x.net === n));
  return (
    <>
      <div class="filters"><input type="search" placeholder={tr('search')} aria-label={tr('search')} value={q} onInput={(e) => setQ(e.currentTarget.value)} /></div>
      {here.length > 1 && <div class="chips groups"><button class="chip" aria-pressed={!net.value} onClick={() => (net.value = '')}>{tr('all')} <small>{list.length}</small></button>{here.map((n) => <button key={n} class="chip" aria-pressed={net.value === n} style={{ '--hue': NETS[n].hue }} onClick={() => (net.value = n)}><Icon of={NETS[n].symbol} />{NETS[n].name} <small>{list.filter((x) => x.net === n).length}</small></button>)}</div>}
      {!list.length && <div class="panel"><p>{tr('nodesNone')}</p><Tuning /></div>}
      <ul class="events full">{shown.slice(0, 300).map((n) => { const d = p?.lat != null && p.lon != null && n.lat != null && n.lon != null ? km([p.lat, p.lon], [n.lat, n.lon]) : null, v = n.values ?? {}; return (
        <li key={n.net + n.id} class="event full" style={{ '--hue': NETS[n.net]?.hue ?? HUE.mesh }}>
          <span class="sign"><Icon of={n.role?.includes('epeater') || n.role?.includes('outer') ? 'tower' : n.role?.includes('ensor') || n.role?.includes('eather') ? 'sensor' : NETS[n.net]?.symbol ?? 'mesh'} /></span>
          <div class="what"><p><b>{n.name ?? n.id}</b> {n.name && n.name !== n.id && <small class="muted">{n.id}</small>}<br /><small class="muted">{[NETS[n.net]?.name, n.role, v.battery != null && (v.battery > 100 ? tr('mains') : `${tr('battery')} ${v.battery} %`), v.temperature != null && `${v.temperature.toLocaleString(lang.value)} °C`, v.humidity != null && `${v.humidity} % rH`, v.pressure != null && `${v.pressure.toLocaleString(lang.value)} hPa`].filter(Boolean).join(' · ')}</small></p>
            <div class="meta"><span>{n.hops != null && (n.hops ? `${n.hops} ${tr('hops')}` : tr('heardDirect'))}</span>{n.lat != null && n.lon != null ? <button class="link" onClick={() => { focus.value = [n.lat!, n.lon!]; location.hash = '#/map'; }}><Icon of="pin" />{d != null ? kmText(d) : tr('map' as Key)}</button> : <span />}<span>{n.snr != null && `${n.snr.toFixed(0)} dB`}</span></div></div>
          <time title={new Date(n.last).toLocaleString(lang.value)}>{ago(n.last)}<br />{n.count}×</time></li>); })}</ul>
    </>
  );
}
