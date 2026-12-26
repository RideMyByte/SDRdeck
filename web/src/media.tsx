// Everything that was received and can be looked at or played: satellite pictures, SSTV, weather charts, reports, recordings.
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { Curve, verdict, type Reception } from './passes';
import { gist, Report } from './report';
import { admin, api, events, info, planned, say, type Ev } from './state';
import { Icon } from './symbols';
import { pieces } from './weather';
import { every } from './poll';

interface Recording { id: number; name: string; freq: number; mode: string; start: number; end: number; status: string; files: string[]; raw: boolean; working: boolean; noise: string[]; keep: boolean; expires: number | null }
type Kind = 'satellite' | 'fax' | 'sstv' | 'report' | 'sound';
interface Item { key: string; kind: Kind; time: number; title: string; freq: number | null; images: string[]; /** Pictures that only show noise. */ noise?: string[]; sound?: string; text?: string; status?: string; remove?: () => Promise<unknown>; again?: () => Promise<unknown>; data?: string; working?: boolean; pass?: Reception; /** A recording that brought nothing. */ missed?: boolean; /** Kept for good, and how to change that. */ keep?: boolean; hold?: (v: boolean) => Promise<unknown>; expires?: number | null }
const KINDS: [Kind, Key][] = [['satellite', 'mediaSatellite'], ['fax', 'mediaFax'], ['sstv', 'mediaSstv'], ['report', 'mediaReport'], ['sound', 'mediaSound']];
const only = signal<Kind | 'kept' | 'missed' | ''>('');
/** Reports and sounds of one day that are listed at first. */
const ROWS = 6;
const PAGE = 200;

function fromEvents(parts: Ev[]): Item {
  // The first piece came last in the list.
  const e = parts.at(-1)!;
  const image = e.data?.image as string | undefined, fax = e.decoder === 'fax' || /^fax-/.test(image ?? '');
  if (!image) return { key: `e${e.id}`, kind: 'report', time: e.time, title: e.source ?? (e.decoder.startsWith('navtex') ? ['NAVTEX', e.data?.station, e.data?.subject].filter(Boolean).join(' · ') : e.decoder.startsWith('dwd') ? tr('wxTitle') : tr('mediaReport')), freq: e.freq, images: [], text: parts.map((p) => p.text).reverse().join('\n') };
  return { key: `e${e.id}`, kind: fax ? 'fax' : 'sstv', time: e.time, title: fax ? tr('mediaFax') : 'SSTV', freq: e.freq, images: [`/api/pictures/${image}`], remove: () => api('DELETE', `/pictures/${image}`) };
}
/** Files come largest first. With SSTV noise makes a file large, so the smallest is the best, and the version with less noise goes first. */
const order = (v: string[]) => { const tv = v.filter((f) => /(^|\/)sstv-/.test(f)).reverse(), clean = (f: string) => f.endsWith('-clean.jpg'); return [...tv.filter(clean), ...tv.filter((f) => !clean(f)), ...v.filter((f) => !tv.includes(f))]; };
function fromRecording(r: Recording, passes: Reception[]): Item {
  const url = (f: string) => `/api/recordings/${r.id}/${f.split('/').map(encodeURIComponent).join('/')}`;
  const shots = order(r.files.filter((f) => /\.(png|jpe?g)$/.test(f))), images = shots.filter((f) => !r.noise.includes(f)).map(url), noise = shots.filter((f) => r.noise.includes(f)).map(url), sound = r.files.find((f) => f.endsWith('.ogg')), pass = passes.find((p) => p.recording === r.id && p.start === r.start);
  return { key: `r${r.id}`, missed: r.status !== 'running' && !r.keep && !images.length && !sound && !r.files.includes('telemetry.txt'), keep: r.keep, expires: r.expires, hold: r.status === 'running' ? undefined : (keep) => api('PUT', `/recordings/${r.id}`, { keep }), data: r.files.includes('telemetry.txt') ? url('telemetry.txt') : undefined, noise, kind: shots.length || pass ? 'satellite' : 'sound', pass, working: r.working, again: r.raw && !r.working ? () => api('POST', `/recordings/${r.id}`) : undefined, time: r.start, title: r.name, freq: r.freq, images, sound: sound && r.status !== 'running' ? url(sound) : undefined, status: r.status, remove: r.status === 'running' || r.keep ? undefined : () => api('DELETE', `/recordings/${r.id}`) };
}
export function Status({ s }: { s: string }) {
  const known = { running: tr('recRunning'), done: tr('recDone'), stopped: tr('recStopped'), interrupted: tr('recInterrupted'), empty: tr('recEmpty'), noise: tr('recNoise') }[s];
  return <span class={known && s !== 'interrupted' ? 'muted' : 'bad'}>{known ?? s.replace(/^failed: /, `${tr('recFailed')}: `)}</span>;
}
const stamp = (ms: number) => new Date(ms).toLocaleString(lang.value, { dateStyle: 'medium', timeStyle: 'short' });

const hm = (ms: number) => new Date(ms).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
/** What it was, in one line. */
const hint = (i: Item) => (i.text ? gist(i.text, i.time) : i.pass && !i.pass.picture ? verdict(i.pass) : '');
const ICON = { satellite: 'satellite', fax: 'picture', sstv: 'picture', report: 'cloud', sound: 'voice' } as const;

/** Everything about one entry, above the page, so that the page itself stays as it is. */
function Detail({ list, at, go, close, hold, remove, load }: { list: Item[]; at: number; go: (key: string) => void; close: () => void; hold: (i: Item) => void; remove: (i: Item) => void; load: () => void }) {
  const box = useRef<HTMLDialogElement>(null), i = list[at], [shot, setShot] = useState(0);
  useEffect(() => { box.current?.showModal(); }, []);
  useEffect(() => { setShot(0); box.current?.scrollTo(0, 0); }, [i.key]);
  const step = (d: number) => { const n = list[at + d]; if (n) go(n.key); }, image = i.images[shot] ?? i.images[0];
  const key = (e: KeyboardEvent) => { if (e.defaultPrevented || (e.target as HTMLElement).closest('audio, .seas, pre')) return; if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); };
  return (
    <dialog ref={box} class="viewer detail" aria-label={i.title} onClose={close} onClick={(e) => e.target === box.current && box.current?.close()} onKeyDown={key}>
      <header><button disabled={at === 0} aria-label={tr('newer')} title={tr('newer')} onClick={() => step(-1)}>‹</button><button disabled={at === list.length - 1} aria-label={tr('older')} title={tr('older')} onClick={() => step(1)}>›</button>
        <span><b>{i.keep && '★ '}{i.title}</b><br /><small class="muted">{stamp(i.time)}{i.freq != null && ` · ${freqText(i.freq)}`}{i.pass && ` · ${tr('highest')} ${Math.round(i.pass.elevation)}°`}</small></span>
        <button aria-label={tr('close')} title={tr('close')} onClick={() => box.current?.close()}>✕</button></header>
      <div class="body" key={i.key}>
        {image && <a href={image} target="_blank" rel="noreferrer"><img src={image} alt={i.title} /></a>}
        {i.images.length > 1 && <div class="shots">{i.images.map((u, n) => <button key={u} aria-pressed={n === shot} aria-label={`${n + 1}/${i.images.length}`} onClick={() => setShot(n)}><img src={u} alt="" loading="lazy" /></button>)}</div>}
        {i.sound && <audio controls preload="none" src={i.sound} />}
        {i.status && i.status !== 'done' && <p><Status s={i.status} /></p>}
        {i.pass && <><p>{verdict(i.pass)}</p><Curve r={i.pass} /></>}
        {i.text && <Report text={i.text} time={i.time} />}
        {!!i.noise?.length && <details><summary class="muted">{i.noise.length} {tr('noiseShots')}</summary><div class="noise">{i.noise.slice(0, 12).map((u) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="" loading="lazy" /></a>)}</div></details>}
        {i.working && <p class="muted">{tr('decodingAgain')}</p>}
        {i.expires != null && <p><small class="muted">{tr('expires')} {new Date(i.expires).toLocaleDateString(lang.value, { day: 'numeric', month: 'long' })}</small></p>}
      </div>
      <footer>
        {image && <a href={image} download>{tr('save')}</a>}
        {i.data && <a href={i.data} target="_blank" rel="noreferrer">{tr('passShowData')}</a>}
        {admin.value && i.again && !i.images.length && <button class="link" title={tr('decodeAgainHint')} onClick={() => void i.again!().then(load).catch((e) => say((e as Error).message))}>{tr('decodeAgain')}</button>}
        {admin.value && i.hold && <button class="link" title={tr('keptHint')} onClick={() => hold(i)}>{i.keep ? tr('keepNot') : tr('keepGood')}</button>}
        {admin.value && i.remove && <button class="link" onClick={() => remove(i)}>{tr('remove')}</button>}
      </footer>
    </dialog>
  );
}
function Card({ i, open }: { i: Item; open: () => void }) {
  return (
    <button class="card" onClick={open}>
      <span class="shot"><img src={i.images[0]} alt="" loading="lazy" />{i.images.length > 1 && <span>{i.images.length}</span>}</span>
      <b>{i.keep && '★ '}{i.title}</b><small class="muted">{hm(i.time)}{i.pass ? ` · ${Math.round(i.pass.elevation)}°` : i.freq != null && ` · ${freqText(i.freq)}`}</small>
    </button>
  );
}
function Row({ i, open }: { i: Item; open: () => void }) {
  return (
    <li><button class="row" onClick={open}>
      <time>{hm(i.time)}</time><Icon of={ICON[i.kind]} /><b>{i.keep && '★ '}{i.title}</b>
      <small class="muted">{i.pass && `${Math.round(i.pass.elevation)}° · `}{hint(i) || (i.status && i.status !== 'done' ? <Status s={i.status} /> : i.freq != null && freqText(i.freq))}</small>
    </button></li>
  );
}
function Day({ day, items, open }: { day: string; items: Item[]; open: (key: string) => void }) {
  const [all, setAll] = useState(false), cards = items.filter((i) => i.images.length), rows = items.filter((i) => !i.images.length), shown = all || rows.length <= ROWS + 2 ? rows : rows.slice(0, ROWS);
  return (
    <section><h2>{day}</h2>
      {cards.length > 0 && <div class="gallery">{cards.map((i) => <Card key={i.key} i={i} open={() => open(i.key)} />)}</div>}
      {rows.length > 0 && <ul class="rows">{shown.map((i) => <Row key={i.key} i={i} open={() => open(i.key)} />)}</ul>}
      {shown.length < rows.length && <button class="link" onClick={() => setAll(true)}>{tr('mediaRows')} ({rows.length})</button>}
    </section>
  );
}

export function MediaPage() {
  const [ev, setEv] = useState<Ev[] | null>(null), [rec, setRec] = useState<Recording[]>([]), [passes, setPasses] = useState<Reception[]>([]), [more, setMore] = useState(false), [open, setOpen] = useState<string | null>(null);
  const guest = info.value?.user?.role === 'guest';
  const load = async (before?: number) => {
    try {
      const v = await api<Ev[]>('GET', `/events?category=picture,weather&limit=${PAGE}${before ? `&before=${before}` : ''}`);
      setEv((old) => (before ? [...(old ?? []), ...v] : v));
      setMore(v.length === PAGE);
      if (!guest && !before) { setPasses(await api('GET', '/receptions')); setRec((await api('GET', '/planner')).recordings); }
    } catch (e) { say((e as Error).message); setEv((l) => l ?? []); }
  };
  // Look again when something new came in or a recording began or ended.
  const newest = events.value.find((e) => e.category === 'picture' || e.category === 'weather')?.id;
  useEffect(() => void load(), [newest, planned.value]);
  const working = rec.some((r) => r.working);
  useEffect(() => { if (!working) return; const t = every(8000, load); return () => t(); }, [working]);
  if (!ev) return <p class="splash">{tr('loading')}</p>;
  const all = [...pieces(ev).map(fromEvents), ...rec.map((r) => fromRecording(r, passes))].sort((a, b) => b.time - a.time);
  const good = all.filter((i) => !i.missed), missed = all.filter((i) => i.missed);
  const list = only.value === 'missed' ? missed : good.filter((i) => !only.value || (only.value === 'kept' ? i.keep : i.kind === only.value));
  const hold = async (i: Item) => { try { await i.hold!(!i.keep); await load(); } catch (e) { say((e as Error).message); } };
  const days = new Map<string, Item[]>();
  for (const i of list) { const d = new Date(i.time).toLocaleDateString(lang.value, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); days.set(d, [...(days.get(d) ?? []), i]); }
  const remove = async (i: Item) => { if (!confirm(`${tr('removeAsk')} ${i.title}, ${stamp(i.time)}`)) return; try { await i.remove!(); setOpen(null); await load(); } catch (e) { say((e as Error).message); } };
  const oldest = ev.at(-1)?.id, at = list.findIndex((i) => i.key === open);
  return (
    <div class="log media">
      <div class="chips groups"><button class="chip" aria-pressed={!only.value} onClick={() => (only.value = '')}>{tr('all')} <small>{good.length}</small></button>
        {KINDS.map(([k, name]) => <button key={k} class="chip" aria-pressed={only.value === k} onClick={() => (only.value = k)}>{tr(name)} <small>{good.filter((i) => i.kind === k).length}</small></button>)}
        <button class="chip" aria-pressed={only.value === 'kept'} onClick={() => (only.value = 'kept')}>★ {tr('keptAll')} <small>{good.filter((i) => i.keep).length}</small></button>
        {missed.length > 0 && <button class="chip missed" aria-pressed={only.value === 'missed'} onClick={() => (only.value = 'missed')}>{tr('mediaMissed')} <small>{missed.length}</small></button>}</div>
      {only.value === 'missed' && <p class="muted">{tr('mediaMissedHint')}</p>}
      {list.length === 0 && <p class="muted">{tr('mediaNone')}</p>}
      {[...days].map(([day, items]) => <Day key={`${only.value}${day}`} day={day} items={items} open={setOpen} />)}
      {more && oldest && <button class="more" onClick={() => void load(oldest)}>{tr('more')}</button>}
      {at >= 0 && <Detail list={list} at={at} go={setOpen} close={() => setOpen(null)} hold={(i) => void hold(i)} remove={(i) => void remove(i)} load={() => void load()} />}
    </div>
  );
}
