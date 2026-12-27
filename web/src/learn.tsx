// Explanations of the services and of the basics, with matching questions of the German amateur radio exam.
import { signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { dataMode } from './bands';
import questions from './exam.json';
import { explained } from './explain';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { KNOWLEDGE, entryFor, type Entry, type Topic } from './knowledge';
import { decoders, hear, loadDecoders } from './state';

type Class = 'N' | 'E' | 'A';
/** Class, question, the right answer, three wrong ones. */
const EXAM = questions as unknown as Record<string, [Class, string, string, string, string, string]>;
const CLASSES: Class[] = ['N', 'E', 'A'];
const read = <T,>(k: string, none: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? '') as T; } catch { return none; } };
const solved = signal<string[]>(read('examSolved', []));
/** What somebody learns for. The classes build on each other: E includes the questions for N, A includes all. */
const level = signal<Class>(read<Class>('examClass', 'A'));
const mark = (n: string, ok: boolean) => { const v = solved.value.filter((x) => x !== n); solved.value = ok ? [...v, n] : v; localStorage.setItem('examSolved', JSON.stringify(solved.value)); };
const mine = (v: string[]) => v.filter((n) => EXAM[n] && CLASSES.indexOf(EXAM[n][0]) <= CLASSES.indexOf(level.value));
const count = (v: string[]) => `${v.filter((n) => solved.value.includes(n)).length} / ${v.length}`;
const ALL = [...new Set(KNOWLEDGE.flatMap((k) => k.exam))];
/** Numbers are written the German way in the entries. */
const local = (s: string) => (lang.value === 'en' ? s.replace(/(\d),(\d)/g, '$1.$2') : s);

function shuffle<T>(v: T[]): T[] { const a = [...v]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function Levels() {
  return <div class="chips" role="group" aria-label={tr('lnClass')}><span class="muted">{tr('lnClass')}</span>{CLASSES.map((c) => <button key={c} class="chip" aria-pressed={level.value === c} onClick={() => { level.value = c; localStorage.setItem('examClass', JSON.stringify(c)); }}>{c}</button>)}</div>;
}
function Exam({ list }: { list: string[] }) {
  const v = mine(list), [at, setAt] = useState(() => Math.max(0, v.findIndex((n) => !solved.value.includes(n)))), [chosen, choose] = useState<string | null>(null), [round, again] = useState(0);
  const n = v[Math.min(at, v.length - 1)], q = n ? EXAM[n] : undefined;
  const answers = useMemo(() => (q ? shuffle(q.slice(2)) : []), [n, round]);
  const move = (d: number) => { setAt((Math.min(at, v.length - 1) + d + v.length) % v.length); choose(null); };
  if (!list.some((x) => EXAM[x])) return null;
  return (
    <section class="exam"><h3>{tr('lnExam')}</h3>
      <Levels />
      {!q ? <p class="muted">{tr('lnExamNone')}</p> : <>
        <p class="muted"><small>{Math.min(at, v.length - 1) + 1} / {v.length} · {n} · {tr('lnClass')} {q[0]}{solved.value.includes(n) && ` · ✓ ${tr('lnSolved')}`}</small></p>
        <p lang="de"><b>{q[1]}</b></p>
        <ul class="answers" lang="de">{answers.map((a) => { const right = a === q[2]; return (
          <li key={a}><button class={chosen === null ? '' : right ? 'right' : a === chosen ? 'wrong' : ''} disabled={chosen !== null} onClick={() => { choose(a); mark(n, right); }}>{chosen !== null && (right ? '✓ ' : a === chosen ? '✗ ' : '')}{a}</button></li>); })}</ul>
        <p role="status">{chosen !== null && (chosen === q[2] ? tr('lnRight') : tr('lnWrong'))}</p>
        <div class="chips">{chosen !== null && chosen !== q[2] && <button class="chip" onClick={() => { choose(null); again(round + 1); }}>{tr('lnAgain')}</button>}
          {v.length > 1 && <><button class="chip" onClick={() => move(-1)}>‹ {tr('lnBack')}</button><button class="chip" onClick={() => move(1)}>{tr('lnNext')} ›</button></>}</div>
      </>}
      <p class="muted"><small>{tr('lnSource')} <a href="https://www.bundesnetzagentur.de/amateurfunk" target="_blank" rel="noreferrer">Bundesnetzagentur</a>, <a href="https://www.govdata.de/dl-de/by-2-0" target="_blank" rel="noreferrer">dl-de/by-2-0</a></small></p>
    </section>
  );
}
/** Frequencies at which the station can receive it right away. */
function Hear({ k, close }: { k: Entry; close: () => void }) {
  const v = k.ids.flatMap((i) => decoders.value.decoders.filter((d) => d.id === i && d.enabled && d.available)).flatMap((d) => d.frequencies.map((f) => [f, d.id] as const)).slice(0, 8);
  if (!v.length) return null;
  return <><h3>{tr('lnHear')}</h3><div class="chips">{v.map(([f, id]) => <button key={`${id}${f}`} class="chip" onClick={() => { close(); hear(f, dataMode(f, id)); location.hash = '#/listen'; }}>▶ {freqText(f)}</button>)}</div></>;
}

export default function Explanation() {
  const box = useRef<HTMLDialogElement>(null), k = explained.value ? entryFor(explained.value) : undefined, l = lang.value;
  useEffect(() => { void loadDecoders(); if (!box.current?.open) box.current?.showModal(); }, []);
  const close = () => box.current?.close();
  return (
    <dialog ref={box} class="viewer detail explain" aria-label={k?.name[l] ?? tr('learn')} onClose={() => (explained.value = null)} onClick={(e) => e.target === box.current && close()}>
      <header><span><b>{k?.name[l] ?? tr('learn')}</b>{k && <><br /><small class="muted">{tr(`lt_${k.topic}` as Key)}</small></>}</span>
        <button aria-label={tr('close')} title={tr('close')} onClick={close}>✕</button></header>
      <div class="body">{!k ? <p>{tr('lnMissing')}</p> : <>
        <p class="lead">{k.what[l]}</p>
        <h3>{tr('lnSense')}</h3><p>{k.sense[l]}</p>
        <h3>{tr('lnHow')}</h3><p>{k.how[l]}</p>
        {k.facts.length > 0 && <table><tbody>{k.facts.map(([n, v]) => <tr key={n.en}><th>{local(n[l])}</th><td>{typeof v === 'string' ? local(v) : v[l]}</td></tr>)}</tbody></table>}
        <Hear k={k} close={close} />
        <Exam key={k.id} list={k.exam} />
        <p>{k.link && <><a href={k.link} target="_blank" rel="noreferrer">{tr('lnMore')}</a> · </>}<a href="#/find/learn" onClick={close}>{tr('lnAll')}</a></p>
      </>}</div>
    </dialog>
  );
}

const TOPICS: Topic[] = ['basics', 'operating', 'digital', 'voice', 'pictures', 'networks', 'space', 'broadcast', 'air', 'sea', 'weather', 'other'];
/** Services that not everybody may receive here are listed only for those who get to see them. */
const MAYBE: Topic[] = ['air', 'sea', 'weather', 'other'];
export function LearnPage() {
  const [q, setQ] = useState(''), l = lang.value, s = q.trim().toLowerCase();
  useEffect(() => void loadDecoders(), []);
  const have = new Set(decoders.value.decoders.map((d) => d.id));
  const list = KNOWLEDGE.filter((k) => (!MAYBE.includes(k.topic) || k.ids.some((i) => have.has(i))) && (!s || [k.name[l], k.what[l], k.sense[l], k.how[l], ...k.ids].join(' ').toLowerCase().includes(s)));
  return (
    <div class="settings learn">
      <section class="panel">
        <h2>{tr('learn')}</h2>
        <p>{tr('lnHint')}</p>
        <Levels />
        <p>{tr('lnProgress')}: <b>{count(mine(ALL))}</b></p>
        <progress max={mine(ALL).length} value={mine(ALL).filter((n) => solved.value.includes(n)).length} aria-label={tr('lnProgress')} />
        <p class="muted"><small>{tr('lnEdition')} <a href="https://50ohm.de/" target="_blank" rel="noreferrer">50ohm.de</a></small></p>
      </section>
      <input type="search" placeholder={tr('lnSearch')} aria-label={tr('lnSearch')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      {!list.length && <p class="muted">{tr('noResults')}</p>}
      {TOPICS.map((x) => { const v = list.filter((k) => k.topic === x); return v.length > 0 && <section key={x} class="panel"><h2>{tr(`lt_${x}` as Key)}</h2>
        <ul class="plain topics">{v.map((k) => { const m = mine(k.exam); return <li key={k.id}><button onClick={() => (explained.value = k.id)}><b>{k.name[l]}</b><span>{k.what[l]}</span>{m.length > 0 && <small class="muted">{tr('lnQuestions')}: {count(m)}</small>}</button></li>; })}</ul></section>; })}
    </div>
  );
}
