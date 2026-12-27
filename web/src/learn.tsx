// Explanations of the services and of the basics, with matching questions of the German amateur radio exam.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { dataMode } from './bands';
import { Aids } from './course/aids';
import { goal, LEVELS, levelOf, of, open, setGoal, wanted } from './course/progress';
import { Round, shuffle, SOURCE } from './course/question';
import { explained } from './explain';
import { freqText } from './format';
import { lang, tr, type Key } from './i18n';
import { KNOWLEDGE, entryFor, type Entry, type Topic } from './knowledge';
import { decoders, hear, loadDecoders } from './state';

const mine = (v: string[]) => v.filter((n) => wanted(levelOf(n)));
const known = (v: string[]) => v.filter((n) => of(n) === 'fresh' || of(n) === 'solid').length;
const count = (v: string[]) => `${known(v)} / ${v.length}`;
const ALL = [...new Set(KNOWLEDGE.flatMap((k) => k.exam))];
/** Numbers are written the German way in the entries. */
const local = (s: string) => (lang.value === 'en' ? s.replace(/(\d),(\d)/g, '$1.$2') : s);

function Levels() {
  return <div class="chips" role="group" aria-label={tr('lnClass')}><span class="muted">{tr('lnClass')}</span>{LEVELS.map((c) => <button key={c} class="chip" aria-pressed={goal.value === c} onClick={() => setGoal(c)}>{c}</button>)}</div>;
}
function Exam({ list }: { list: string[] }) {
  const v = useMemo(() => { const m = mine(list), left = m.filter((n) => of(n) === 'new' || of(n) === 'shaky'); return shuffle(left.length ? left : m).slice(0, 5); }, [list, goal.value]);
  if (!list.length) return null;
  return <section class="exam"><h3>{tr('lnExam')}</h3><Levels />{v.length ? <Round key={v.join()} list={v} /> : <p class="muted">{tr('lnExamNone')}</p>}{SOURCE}</section>;
}
/** Frequencies at which the station can receive it right away. */
function Hear({ k, close }: { k: Entry; close: () => void }) {
  const v = k.ids.flatMap((i) => decoders.value.decoders.filter((d) => d.id === i && d.enabled && d.available)).flatMap((d) => d.frequencies.map((f) => [f, d.id] as const)).slice(0, 8);
  if (!v.length) return null;
  return <><h3>{tr('lnHear')}</h3><div class="chips">{v.map(([f, id]) => <button key={`${id}${f}`} class="chip" onClick={() => { close(); hear(f, dataMode(f, id)); location.hash = '#/listen'; }}>▶ {freqText(f)}</button>)}</div></>;
}

export default function Explanation() {
  const box = useRef<HTMLDialogElement>(null), k = explained.value ? entryFor(explained.value) : undefined, l = lang.value;
  useEffect(() => { void loadDecoders(); void open(); if (!box.current?.open) box.current?.showModal(); }, []);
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
        <p>{k.link && <><a href={k.link} target="_blank" rel="noreferrer">{tr('lnMore')}</a> · </>}<a href="#/learn/lookup" onClick={close}>{tr('lnAll')}</a></p>
      </>}</div>
      <Aids />
    </dialog>
  );
}

const TOPICS: Topic[] = ['basics', 'operating', 'digital', 'voice', 'pictures', 'networks', 'space', 'broadcast', 'air', 'sea', 'weather', 'other'];
/** Services that not everybody may receive here are listed only for those who get to see them. */
const MAYBE: Topic[] = ['air', 'sea', 'weather', 'other'];
export function LearnPage() {
  const [q, setQ] = useState(''), l = lang.value, s = q.trim().toLowerCase();
  useEffect(() => { void loadDecoders(); void open(); }, []);
  const have = new Set(decoders.value.decoders.map((d) => d.id));
  const list = KNOWLEDGE.filter((k) => (!MAYBE.includes(k.topic) || k.ids.some((i) => have.has(i))) && (!s || [k.name[l], k.what[l], k.sense[l], k.how[l], ...k.ids].join(' ').toLowerCase().includes(s)));
  return (
    <div class="settings learn">
      <section class="panel">
        <h2>{tr('learn')}</h2>
        <p>{tr('lnHint')}</p>
        <Levels />
        <p>{tr('lnProgress')}: <b>{count(mine(ALL))}</b></p>
        <progress max={mine(ALL).length} value={known(mine(ALL))} aria-label={tr('lnProgress')} />
        <p class="muted"><small>{tr('lnEdition')}</small> <a href="#/learn/path">{tr('lnPath')}</a></p>
      </section>
      <input type="search" placeholder={tr('lnSearch')} aria-label={tr('lnSearch')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      {!list.length && <p class="muted">{tr('noResults')}</p>}
      {TOPICS.map((x) => { const v = list.filter((k) => k.topic === x); return v.length > 0 && <section key={x} class="panel"><h2>{tr(`lt_${x}` as Key)}</h2>
        <ul class="plain topics">{v.map((k) => { const m = mine(k.exam); return <li key={k.id}><button onClick={() => (explained.value = k.id)}><b>{k.name[l]}</b><span>{k.what[l]}</span>{m.length > 0 && <small class="muted">{tr('lnQuestions')}: {count(m)}</small>}</button></li>; })}</ul></section>; })}
    </div>
  );
}
