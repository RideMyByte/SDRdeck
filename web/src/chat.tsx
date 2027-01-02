// What people write over LoRa networks and APRS, by channel, and who takes part. This station only listens.
import { signal } from '@preact/signals';
import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ago, freqText, km, kmText } from './format';
import { focus } from './focus';
import { HUE } from './events';
import { lang, tr, type Key } from './i18n';
import { Icon, NETS } from './symbols';
import { Places } from './places';
import { api, events, info, say, type Ev } from './state';

interface Node { net: string; id: string; name: string | null; short: string | null; role: string | null; lat: number | null; lon: number | null; alt: number | null; values: Record<string, number> | null; hops: number | null; snr: number | null; freq: number | null; first: number; last: number; count: number }
const netOf = (e: Ev): string => e.data?.net ?? 'aprs';
/** Messages to single stations share one entry per network. */
const roomOf = (e: Ev) => `${netOf(e)}|${e.data?.channel ?? ''}`;
const room = signal('');
const net = signal('');
/** The network whose rooms are listed; empty for all. */
const talk = signal('');
export function openChat(n: string) { talk.value = n; location.hash = '#/results/chat'; }
/** Rooms the user put away, such as bot channels; kept in this browser. */
const hidden = signal<string[]>(JSON.parse(localStorage.getItem('chatHidden') ?? '[]'));
const showHidden = signal(false);
const PAGE = 200;
/** Networks in which people write. Every one is loaded by itself, so that a busy one does not push out the others. */
const TALK = ['meshcore', 'meshtastic', 'meshcom', 'aprs'];
const isChat = (e: Ev) => (e.category === 'mesh' || e.category === 'aprs') && typeof e.data?.message === 'string';
const day = (t: number) => new Date(t).toLocaleDateString(lang.value, { weekday: 'long', day: 'numeric', month: 'long' });
const clock = (t: number) => new Date(t).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
/** The same sender always has the same colour. */
const colour = (s: string) => `hsl(${[...s].reduce((a, c) => (a * 31 + c.codePointAt(0)!) % 360, 7)} 60% 60%)`;
/** Two letters for the round sign of a sender: the first letters of its words, emoji left out. */
function initials(s: string) {
  const w = s.replace(/[^\p{L}\p{N}\s_-]/gu, '').split(/[\s_-]+/).filter(Boolean);
  return ((w.length > 1 ? w[0][0] + w[1][0] : w[0]?.slice(0, 2)) ?? '?').toUpperCase();
}
function hide(k: string) {
  hidden.value = hidden.value.includes(k) ? hidden.value.filter((x) => x !== k) : [...hidden.value, k];
  localStorage.setItem('chatHidden', JSON.stringify(hidden.value));
}

function roomName(key: string) {
  const [n, c] = key.split('|');
  return c === '*' ? tr('toAll') : c || (n === 'aprs' ? tr('aprsMessages') : tr('toOne'));
}
/** Names after @ stand out; MeshCore writes them as @[name]. */
function Text({ text }: { text: string }) {
  const parts = text.split(/(@\[[^\]]+\]|@[\p{L}\p{N}_/.-]{2,})/u);
  return <p>{parts.map((x, i) => (i % 2 ? <mark key={i} class="mention" style={{ '--who': colour(x.replace(/^@\[?|\]$/g, '')) }}>{x.replace(/^@\[(.*)\]$/, '@$1')}</mark> : x))}</p>;
}
/** One bubble per message; the same text from the same sender shortly after counts as a repeat. */
interface Said { e: Ev; times: number }
function said(list: Ev[]): Said[] {
  const out: Said[] = [];
  for (const e of list) {
    const last = out.at(-1);
    if (last && last.e.source === e.source && last.e.data.message === e.data.message && e.time - last.e.time < 300_000) last.times++;
    else out.push({ e, times: 1 });
  }
  return out;
}

export function Chat() {
  const [list, setList] = useState<Ev[] | null>(null), [end, setEnd] = useState<string[]>([]), [q, setQ] = useState(''), bottom = useRef<HTMLDivElement>(null), stuck = useRef(true);
  const load = async (n: string, before?: number) => {
    const v = (await api<Ev[]>('GET', `/events?chat=true&net=${n}&limit=${PAGE}${before ? `&before=${before}` : ''}`)).filter(isChat);
    if (v.length < PAGE) setEnd((e) => [...e, n]);
    return v;
  };
  useEffect(() => void Promise.all(TALK.map((n) => load(n))).then((v) => setList(v.flat().sort((a, b) => b.time - a.time))).catch((e) => { say(e.message); setList((o) => o ?? []); }), []);
  const older = (n: string) => void load(n, list?.filter((e) => netOf(e) === n && e.id > 0).at(-1)?.id).then((v) => setList((o) => [...(o ?? []), ...v].sort((a, b) => b.time - a.time))).catch((e) => say(e.message));
  const known = new Set(list?.map((e) => e.id));
  const all = [...events.value.filter((e) => isChat(e) && !known.has(e.id) && (!list?.length || e.time >= list[0].time)), ...(list ?? [])];
  const rooms = new Map<string, Ev[]>();
  for (const e of all) { const k = roomOf(e), l = rooms.get(k); if (l) l.push(e); else rooms.set(k, [e]); }
  const s = q.trim().toLowerCase(), hit = (e: Ev) => !s || `${e.name ?? ''} ${e.source ?? ''} ${e.data.message}`.toLowerCase().includes(s);
  const keys = [...rooms.keys()].filter((k) => (!talk.value || k.split('|')[0] === talk.value) && (showHidden.value || !hidden.value.includes(k)) && (!s || roomName(k).toLowerCase().includes(s) || rooms.get(k)!.some(hit)));
  const open = keys.includes(room.value) ? room.value : keys[0] ?? '';
  const inRoom = rooms.get(open) ?? [], matching = roomName(open).toLowerCase().includes(s) ? inRoom : inRoom.filter(hit);
  const shown = said([...matching].reverse());
  // Follow new messages only while the reader is at the bottom.
  useEffect(() => { const b = bottom.current; if (b && stuck.current) b.scrollTo(0, b.scrollHeight); }, [open, shown.length]);
  useEffect(() => { stuck.current = true; }, [open]);
  if (!list) return <p class="muted">{tr('loading')}</p>;
  const byNet = new Map<string, string[]>(s ? [] : TALK.filter((x) => !talk.value || x === talk.value).map((x) => [x, []]));
  for (const k of keys) { const n = k.split('|')[0], l = byNet.get(n); if (l) l.push(k); else byNet.set(n, [k]); }
  const n = NETS[open.split('|')[0]] ?? NETS.aprs, people = new Set(inRoom.map((e) => e.source)).size, put = hidden.value.filter((k) => rooms.has(k)).length;
  return (
    <div class="chat">
      <div class="chips groups nets"><button class="chip" aria-pressed={!talk.value} onClick={() => (talk.value = '')}>{tr('all')}</button>{TALK.map((x) => <button key={x} class="chip" aria-pressed={talk.value === x} style={{ '--hue': NETS[x].hue }} onClick={() => (talk.value = x)}><Icon of={NETS[x].symbol} />{NETS[x].name} <small>{all.filter((e) => netOf(e) === x).length}{end.includes(x) ? '' : '+'}</small></button>)}</div>
      <aside class="channels">
        <input type="search" placeholder={tr('chatSearch')} aria-label={tr('chatSearch')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        {[...byNet].map(([nn, ks]) => { const m = NETS[nn] ?? NETS.aprs; return <section key={nn} style={{ '--hue': m.hue }}>
          <h3><Icon of={m.symbol} /> {m.name}</h3>
          {(open.split('|')[0] === nn || !ks.length) && <Places of={nn} />}
          {!ks.length && <p class="muted"><small>{tr(nn === 'meshtastic' ? 'chatQuietMt' : 'chatQuiet')}</small></p>}
          {nn === 'meshtastic' && ks.length > 0 && open.split('|')[0] === nn && <p class="muted"><small>{tr('chatClosedMt')}</small></p>}
          <ul class="rooms">{ks.map((k) => { const v = rooms.get(k)!; return (
            <li key={k} class={hidden.value.includes(k) ? 'put' : ''}><button aria-pressed={k === open} onClick={() => (room.value = k)}><b>{roomName(k)}</b><time>{ago(v[0].time)}</time><small>{v[0].name ?? v[0].source}: {v[0].data.message}</small><span class="count">{v.length}</span></button></li>); })}</ul>
        </section>; })}
        {put > 0 && <button class="link" onClick={() => (showHidden.value = !showHidden.value)}>{tr(showHidden.value ? 'chatHideAgain' : 'chatShowHidden')} ({put})</button>}
      </aside>
      {!open ? <div class="panel"><p>{tr(s ? 'noResults' : 'chatNone')}</p></div> : <div class="chatroom" style={{ '--hue': n.hue }}>
        <div class="head"><div><b>{roomName(open)}</b><small class="muted"><Icon of={n.symbol} /> {n.name} · {inRoom.length} {tr('chatMessages')} · {people} {tr('chatPeople')}{inRoom[0]?.freq ? ` · ${freqText(inRoom[0].freq)}` : ''}</small></div>
          <button class="chip quiet" onClick={() => hide(open)} title={tr('chatHideHint')}>{tr(hidden.value.includes(open) ? 'chatUnhide' : 'chatHide')}</button></div>
        <div class="talk" ref={bottom} onScroll={(e) => { const b = e.currentTarget; stuck.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60; }}>
          {!end.includes(open.split('|')[0]) && <button class="link" onClick={() => older(open.split('|')[0])}>{tr('more')}</button>}
          {shown.map(({ e, times }, i) => { const who = e.name ?? e.source ?? '?', prev = shown[i - 1]?.e, same = !!prev && prev.source === e.source && e.time - prev.time < 600_000, path = Array.isArray(e.data.path) ? e.data.path.join(' → ') : e.data.path; return <Fragment key={e.id}>
            {(!prev || day(prev.time) !== day(e.time)) && <p class="date">{day(e.time)}</p>}
            <div class={`line ${same ? 'same' : ''}`}>
              {same ? <span class="face" /> : <span class="face" style={{ background: colour(who) }} aria-hidden="true">{initials(who)}</span>}
              <div class="bubble">
                {!same && <b style={{ color: colour(who) }}>{who}{e.data.to && <span class="muted"> → {e.data.to}</span>}</b>}
                <Text text={e.data.message} />
                <small class="muted" title={path ? `${tr('via')} ${path}` : undefined}>{times > 1 && <span class="times">{times}×</span>}{e.data.hops != null && (e.data.hops ? `${e.data.hops} ${tr('hops')}` : tr('heardDirect'))}{e.snr != null && ` · ${Math.round(e.snr) || 0} dB`} · {clock(e.time)}</small>
              </div>
            </div></Fragment>; })}
        </div>
      </div>}
      <p class="muted">{tr('chatHint')}</p>
    </div>
  );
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
      {!list.length && <div class="panel"><p>{tr('nodesNone')}</p></div>}
      <Places of={net.value || 'mesh'} />
      <ul class="events full">{shown.slice(0, 300).map((n) => { const d = p?.lat != null && p.lon != null && n.lat != null && n.lon != null ? km([p.lat, p.lon], [n.lat, n.lon]) : null, v = n.values ?? {}; return (
        <li key={n.net + n.id} class="event full" style={{ '--hue': NETS[n.net]?.hue ?? HUE.mesh }}>
          <span class="sign"><Icon of={n.role?.includes('epeater') || n.role?.includes('outer') ? 'tower' : n.role?.includes('ensor') || n.role?.includes('eather') ? 'sensor' : NETS[n.net]?.symbol ?? 'mesh'} /></span>
          <div class="what"><p><b>{n.name ?? n.id}</b> {n.name && n.name !== n.id && <small class="muted">{n.id}</small>}<br /><small class="muted">{[NETS[n.net]?.name, n.role, v.battery != null && (v.battery > 100 ? tr('mains') : `${tr('battery')} ${v.battery} %`), v.temperature != null && `${v.temperature.toLocaleString(lang.value)} °C`, v.humidity != null && `${v.humidity} % rH`, v.pressure != null && `${v.pressure.toLocaleString(lang.value)} hPa`].filter(Boolean).join(' · ')}</small></p>
            <div class="meta"><span>{n.hops != null && (n.hops ? `${n.hops} ${tr('hops')}` : tr('heardDirect'))}</span>{n.lat != null && n.lon != null ? <button class="link" onClick={() => { focus.value = [n.lat!, n.lon!]; location.hash = '#/map'; }}><Icon of="pin" />{d != null ? kmText(d) : tr('map' as Key)}</button> : <span />}<span>{n.snr != null && `${n.snr.toFixed(0)} dB`}</span></div></div>
          <time title={new Date(n.last).toLocaleString(lang.value)}>{ago(n.last)}<br />{n.count}×</time></li>); })}</ul>
    </>
  );
}
