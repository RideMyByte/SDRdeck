// Everything that was received and can be looked at or played: satellite pictures, SSTV, weather charts, reports, recordings.
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { Curve, verdict, type Reception } from './passes';
import { gist, Report } from './report';
import { admin, api, events, info, planned, say, type Ev } from './state';
import { forecast, pieces } from './weather';

interface Recording { id: number; name: string; freq: number; mode: string; start: number; end: number; status: string; files: string[]; raw: boolean; working: boolean; noise: string[]; keep: boolean; expires: number | null }
type Kind = 'satellite' | 'fax' | 'sstv' | 'report' | 'sound';
interface Item { key: string; kind: Kind; time: number; title: string; freq: number | null; images: string[]; /** Pictures that only show noise. */ noise?: string[]; sound?: string; text?: string; status?: string; remove?: () => Promise<unknown>; again?: () => Promise<unknown>; data?: string; working?: boolean; pass?: Reception; /** Kept for good, and how to change that. */ keep?: boolean; hold?: (v: boolean) => Promise<unknown>; expires?: number | null }
const KINDS: [Kind, Key][] = [['satellite', 'mediaSatellite'], ['fax', 'mediaFax'], ['sstv', 'mediaSstv'], ['report', 'mediaReport'], ['sound', 'mediaSound']];
const only = signal<Kind | 'kept' | ''>('');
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
  return { key: `r${r.id}`, keep: r.keep, expires: r.expires, hold: r.status === 'running' ? undefined : (keep) => api('PUT', `/recordings/${r.id}`, { keep }), data: r.files.includes('telemetry.txt') ? url('telemetry.txt') : undefined, noise, kind: shots.length || pass ? 'satellite' : 'sound', pass, working: r.working, again: r.raw && !r.working ? () => api('POST', `/recordings/${r.id}`) : undefined, time: r.start, title: r.name, freq: r.freq, images, sound: sound && r.status !== 'running' ? url(sound) : undefined, status: r.status, remove: r.status === 'running' || r.keep ? undefined : () => api('DELETE', `/recordings/${r.id}`) };
}
export function Status({ s }: { s: string }) {
  const known = { running: tr('recRunning'), done: tr('recDone'), stopped: tr('recStopped'), interrupted: tr('recInterrupted'), empty: tr('recEmpty'), noise: tr('recNoise') }[s];
  return <span class={known && s !== 'interrupted' ? 'muted' : 'bad'}>{known ?? s.replace(/^failed: /, `${tr('recFailed')}: `)}</span>;
}
const stamp = (ms: number) => new Date(ms).toLocaleString(lang.value, { dateStyle: 'medium', timeStyle: 'short' });

function Viewer({ list, at, close }: { list: { url: string; item: Item }[]; at: number; close: () => void }) {
  const [i, set] = useState(at), box = useRef<HTMLDialogElement>(null), { url, item } = list[i];
  useEffect(() => { box.current?.showModal(); }, []);
  const go = (d: number) => set((x) => Math.max(0, Math.min(list.length - 1, x + d)));
  return (
    <dialog ref={box} class="viewer" onClose={close} onClick={(e) => e.target === box.current && box.current?.close()} onKeyDown={(e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); }}>
      <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={item.title} /></a>
      <div class="inline"><button disabled={i === 0} aria-label={tr('newer')} onClick={() => go(-1)}>‹</button><button disabled={i === list.length - 1} aria-label={tr('older')} onClick={() => go(1)}>›</button>
        <span><b>{item.title}</b><br /><small class="muted">{stamp(item.time)}{item.freq != null && ` · ${freqText(item.freq)}`}</small></span>
        <a href={url} download>{tr('save')}</a><button onClick={() => box.current?.close()}>{tr('close')}</button></div>
    </dialog>
  );
}

/** A short entry; everything else appears when it is opened. */
function Entry({ i, show, hold, remove, load }: { i: Item; show: () => void; hold: () => void; remove: () => void; load: () => void }) {
  const [open, setOpen] = useState(false);
  const hint = i.pass && !i.pass.picture ? verdict(i.pass) : i.text ? gist(i.text, i.time) : '';
  return (
          <article class={`panel ${open && i.text ? (forecast(i.text, i.time).length ? 'text full' : 'text') : ''}`}>
            {i.images.length > 0 && <button class="shot" onClick={show}><img src={i.images[0]} alt={i.title} loading="lazy" />{i.images.length > 1 && <span>{i.images.length}</span>}</button>}
            <h3>{i.keep && <span title={tr('keptHint')}>★ </span>}{i.title}</h3>
            <p><small class="muted">{new Date(i.time).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' })}{i.freq != null && ` · ${freqText(i.freq)}`}</small> {i.status && i.status !== 'done' && <Status s={i.status} />}</p>
            {hint && <p class="gist">{hint}</p>}
            {!open && i.sound && <p class="gist muted">♪ {tr('mediaSound')}</p>}
            <button class="link" aria-expanded={open} onClick={() => setOpen(!open)}>{tr(open ? 'less' : 'details')}</button>
            {open && <>
            {i.pass && <Curve r={i.pass} />}
            {!!i.noise?.length && <details><summary class="muted">{i.noise.length} {tr('noiseShots')}</summary><div class="noise">{i.noise.slice(0, 12).map((u) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="" loading="lazy" /></a>)}</div></details>}
            {i.data && <p><a href={i.data} target="_blank" rel="noreferrer">{tr('passShowData')}</a></p>}
            {i.working && <p class="muted">{tr('decodingAgain')}</p>}
            {admin.value && i.again && !i.images.length && <button class="link" title={tr('decodeAgainHint')} onClick={() => void i.again!().then(load).catch((e) => say((e as Error).message))}>{tr('decodeAgain')}</button>}
            {i.text && <Report text={i.text} time={i.time} />}
            {i.sound && <audio controls preload="none" src={i.sound} />}
            {i.expires != null && <p><small class="muted">{tr('expires')} {new Date(i.expires).toLocaleDateString(lang.value, { day: 'numeric', month: 'long' })}</small></p>}
            {admin.value && i.hold && <button class="link" title={tr('keptHint')} onClick={hold}>{i.keep ? tr('keepNot') : tr('keepGood')}</button>}
            {admin.value && i.remove && <button class="link" onClick={remove}>{tr('remove')}</button>}
            </>}
          </article>
  );
}

export function MediaPage() {
  const [ev, setEv] = useState<Ev[] | null>(null), [rec, setRec] = useState<Recording[]>([]), [passes, setPasses] = useState<Reception[]>([]), [more, setMore] = useState(false), [open, setOpen] = useState<number | null>(null);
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
  useEffect(() => { if (!working) return; const t = setInterval(() => void load(), 8000); return () => clearInterval(t); }, [working]);
  if (!ev) return <p class="splash">{tr('loading')}</p>;
  const all = [...pieces(ev).map(fromEvents), ...rec.map((r) => fromRecording(r, passes))].sort((a, b) => b.time - a.time);
  const list = all.filter((i) => !only.value || (only.value === 'kept' ? i.keep : i.kind === only.value));
  const hold = async (i: Item) => { try { await i.hold!(!i.keep); await load(); } catch (e) { say((e as Error).message); } };
  const pictures = list.flatMap((item) => item.images.map((url) => ({ url, item })));
  const days = new Map<string, Item[]>();
  for (const i of list) { const d = new Date(i.time).toLocaleDateString(lang.value, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); days.set(d, [...(days.get(d) ?? []), i]); }
  const remove = async (i: Item) => { if (!confirm(`${tr('removeAsk')} ${i.title}, ${stamp(i.time)}`)) return; try { await i.remove!(); await load(); } catch (e) { say((e as Error).message); } };
  const oldest = ev.at(-1)?.id;
  return (
    <div class="log media">
      <div class="chips groups"><button class="chip" aria-pressed={!only.value} onClick={() => (only.value = '')}>{tr('all')} <small>{all.length}</small></button>
        {KINDS.map(([k, name]) => <button key={k} class="chip" aria-pressed={only.value === k} onClick={() => (only.value = k)}>{tr(name)} <small>{all.filter((i) => i.kind === k).length}</small></button>)}
        <button class="chip" aria-pressed={only.value === 'kept'} onClick={() => (only.value = 'kept')}>★ {tr('keptAll')} <small>{all.filter((i) => i.keep).length}</small></button></div>
      {list.length === 0 && <p class="muted">{tr('mediaNone')}</p>}
      {[...days].map(([day, items]) => (
        <section key={day}><h2>{day}</h2><div class="gallery">{items.map((i) => (
          <Entry key={i.key} i={i} show={() => setOpen(pictures.findIndex((p) => p.url === i.images[0]))} hold={() => void hold(i)} remove={() => void remove(i)} load={() => void load()} />))}</div></section>))}
      {more && oldest && <button class="more" onClick={() => void load(oldest)}>{tr('more')}</button>}
      {open !== null && pictures[open] && <Viewer list={pictures} at={open} close={() => setOpen(null)} />}
    </div>
  );
}
