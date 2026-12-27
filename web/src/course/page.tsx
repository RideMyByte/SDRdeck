// The way to the licence: a map of the topics that shows what is known already, lessons that lead through them, and
// questions that come back until they stay. The course is German, as the exam is.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { lang } from '../i18n';
import { api } from '../state';
import { aid, Aids, openAid } from './aids';
import { COURSE_N, questionsOf, type Lesson, type Step } from './lessons';
import map from './map.json';
import { count, done, due, finish, goal, items, LEVELS, levelOf, of, open, setGoal, wanted, type Count, type Level } from './progress';
import { Round, shuffle, SOURCE } from './question';
import { Practice } from './radio';

/** A topic on the map: a lesson with steps, or for the higher classes so far only its questions. */
export interface Topic { id: string; title: string; q: string[]; lesson?: Lesson }
interface Part { title: string; topics: Topic[] }
const CHAPTERS = map as Record<Level, { title: string; units: { id: string; title: string; q: string[] }[] }[]>;
const MAP: Record<Level, Part[]> = {
  N: COURSE_N.map((c) => ({ title: c.title, topics: c.lessons.map((l) => ({ id: l.id, title: l.title, q: questionsOf(l), lesson: l })) })),
  E: CHAPTERS.E.map((c) => ({ title: c.title, topics: c.units })), A: CHAPTERS.A.map((c) => ({ title: c.title, topics: c.units })),
};
export const topicsOf = (l: Level) => MAP[l].flatMap((c) => c.topics);
const ALL = LEVELS.flatMap(topicsOf), BY_ID = new Map(ALL.map((t) => [t.id, t])), HOME = new Map(ALL.flatMap((t) => t.q.map((n) => [n, t] as const)));
const href = (id = '') => `#/learn/path${id ? `/${id}` : ''}`;
const stepKey = (l: Lesson, i: number) => `s:${l.id}.${i}`;
const stepDone = (l: Lesson, i: number) => done(stepKey(l, i));
const lessonDone = (t: Topic) => (t.lesson ? t.lesson.steps.every((_, i) => stepDone(t.lesson!, i)) : t.q.every((n) => of(n) !== 'new'));
const begun = (t: Topic) => (t.lesson ? t.lesson.steps.some((_, i) => stepDone(t.lesson!, i)) : t.q.some((n) => of(n) !== 'new'));

/** Small Markdown: paragraphs, "- " lists, **bold**, *italic*. */
function Text({ of: s }: { of: string }) {
  const inline = (t: string) => t.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/).map((x) => (x.startsWith('**') ? <b>{x.slice(2, -2)}</b> : x.startsWith('*') && x.length > 2 ? <i>{x.slice(1, -1)}</i> : x));
  return <div class="prose">{s.split('\n\n').map((p) => (p.startsWith('- ') ? <ul>{p.split('\n').map((l) => <li>{inline(l.slice(2))}</li>)}</ul> : <p>{inline(p)}</p>))}</div>;
}
const share = (c: Count) => (c.all ? (c.solid + c.fresh * 0.5) / c.all : 0);
function Ring({ c, size = 44, mark }: { c: Count; size?: number; mark?: string }) {
  const u = 2 * Math.PI * 16, part = (v: number, from: number, k: string) => v > 0 && <circle class={k} cx="20" cy="20" r="16" stroke-dasharray={`${(v / c.all) * u} ${u}`} stroke-dashoffset={-(from / c.all) * u} />;
  return <svg class="ring" viewBox="0 0 40 40" width={size} height={size} aria-hidden="true"><circle cx="20" cy="20" r="16" /><g transform="rotate(-90 20 20)">{part(c.solid, 0, 'solid')}{part(c.fresh, c.solid, 'fresh')}{part(c.shaky, c.solid + c.fresh, 'shaky')}</g><text x="20" y="24.5" text-anchor="middle">{mark ?? Math.round(share(c) * 100)}</text></svg>;
}
function Bar({ c }: { c: Count }) {
  return <div class="amount" role="img" aria-label={`${c.solid} sitzen, ${c.fresh} gelernt, ${c.shaky} wackeln, ${c.new} neu`}>{(['solid', 'fresh', 'shaky'] as const).map((k) => c[k] > 0 && <i key={k} class={k} style={{ width: `${(c[k] / c.all) * 100}%` }} />)}</div>;
}
const status = (t: Topic, c: Count) => (c.solid === c.all ? 'sitzt' : c.shaky ? `${c.shaky} ${c.shaky === 1 ? 'wackelt' : 'wackeln'}` : lessonDone(t) ? 'durchgearbeitet' : begun(t) ? 'angefangen' : `${c.all} ${c.all === 1 ? 'Frage' : 'Fragen'}`);

/** What to ask today: what is due, then questions of finished steps that were never asked. */
export function pool(size = 12): string[] {
  const rest: string[] = [];
  for (const t of topicsOf('N')) t.lesson!.steps.forEach((s, i) => { if (stepDone(t.lesson!, i)) rest.push(...(s.q?.split(' ') ?? []).filter((n) => of(n) === 'new')); });
  const again = due.value.slice(0, size);
  return shuffle([...again, ...rest.slice(0, Math.max(0, size - again.length))]);
}
/** Where to go on: the first lesson that is not finished, for the class somebody learns for. */
const nextTopic = () => LEVELS.filter(wanted).flatMap(topicsOf).find((t) => !lessonDone(t));

const EXAM_PARTS: [string, (n: string) => boolean][] = [['Betrieb', (n) => n[0] === 'B'], ['Vorschriften', (n) => n[0] === 'V'], ['Technik', (n) => !/^[BV]/.test(n)]];
function Path() {
  const l = goal.value, mine = LEVELS.filter(wanted).flatMap((x) => topicsOf(x).flatMap((t) => t.q)), all = count(mine), next = nextTopic(), today = useMemo(() => pool(999).length, [items.value, l]), started = Object.keys(items.value).length > 0;
  const weak = ALL.filter((t) => wanted(levelOf(t.q[0]))).map((t) => ({ t, c: count(t.q) })).filter((x) => x.c.shaky).sort((a, b) => b.c.shaky / b.c.all - a.c.shaky / a.c.all).slice(0, 4);
  const [show, setShow] = useState<Level>(next ? levelOf(next.q[0]) : l), shown = wanted(show) ? show : l;
  return <>
    <section class="panel hero">
      {lang.value !== 'de' && <p class="muted">This course is in German, as the exam is.</p>}
      <div class="chips" role="group" aria-label="Ziel"><span class="muted">Ich lerne für Klasse</span>{LEVELS.map((x) => <button key={x} class="chip" aria-pressed={x === l} onClick={() => { setGoal(x); setShow(x); }}>{x}</button>)}</div>
      <div class="goals-now"><Ring c={all} size={92} /><div>
        <h2>{started ? `${all.solid + all.fresh} von ${all.all} Fragen kannst du` : 'Dein Weg zum Rufzeichen'}</h2>
        {started ? <p class="legend"><span class="solid">{all.solid} sitzen</span><span class="fresh">{all.fresh} gelernt</span><span class="shaky">{all.shaky} wackeln</span><span>{all.new} neu</span></p>
          : <p>Schritt für Schritt durch die Themen: verstehen, selbst ausprobieren, am Empfänger erleben und dann mit echten Prüfungsfragen festigen.</p>}
        {l !== 'N' && <p class="muted"><small>Zur Klasse {l} gehören auch die Fragen der Klasse{l === 'A' ? 'n N und E' : ' N'}.</small></p>}
      </div></div>
      <div class="chips">{next && <a class="chip go" href={href(next.id)}>{started ? 'Weiter lernen' : 'Los geht’s'}<small>{next.title}</small></a>}{today > 0 && <a class="chip" href={href('today')}>Auffrischen<small>{today} {today === 1 ? 'Frage' : 'Fragen'}</small></a>}</div>
      <div class="exam-parts">{EXAM_PARTS.map(([n, f]) => { const c = count(mine.filter(f)); return <div key={n}><span>{n}</span><Bar c={c} /><small class="muted">{c.solid + c.fresh}/{c.all}</small></div>; })}</div>
    </section>
    {weak.length > 0 && <section class="panel"><h2>Hier wackelt es noch</h2><div class="chips">{weak.map(({ t, c }) => <a key={t.id} class="chip" href={href(t.id)}>{t.title}<small>{status(t, c)}</small></a>)}</div></section>}
    {l !== 'N' && <div class="chips" role="group" aria-label="Themen der Klasse">{LEVELS.filter(wanted).map((x) => <button key={x} class="chip" aria-pressed={x === shown} onClick={() => setShow(x)}>Themen Klasse {x}</button>)}</div>}
    {shown !== 'N' && <p class="muted">Für Klasse {shown} gibt es hier alle amtlichen Fragen nach Themen, oft mit Lösungsweg. Eigene Lektionen mit Experimenten sind bisher für Klasse N fertig.</p>}
    {MAP[shown].map((c, i) => { const sum = count(c.topics.flatMap((t) => t.q)); return (
      <section key={c.title} class="panel chapter"><header><h2><small class="muted">{i + 1}</small> {c.title}</h2><Bar c={sum} /></header>
        <ul>{c.topics.map((t) => { const k = count(t.q); return <li key={t.id}><a href={href(t.id)} class={t === next ? 'next' : ''}><Ring c={k} mark={k.solid === k.all ? '✓' : undefined} /><span><b>{t.title}</b><small class="muted">{status(t, k)}{t.lesson?.steps.some((s) => s.x) && ' · mit Übung am Empfänger'}</small></span></a></li>; })}</ul>
      </section>); })}
    {SOURCE}
  </>;
}

/** The explanation a question belongs to, right where it went wrong. */
function Explain({ n }: { n: string }) {
  const t = HOME.get(n), i = t?.lesson?.steps.findIndex((s) => s.q?.split(' ').includes(n)) ?? -1, s = t?.lesson?.steps[i];
  if (!t) return null;
  return s ? <details class="reread" open><summary>Zum Nachlesen: {s.h}</summary><Text of={s.t} /><p><a href={href(`${t.id}/${i + 1}`)}>In der Lektion „{t.title}“ ausprobieren</a></p></details> : <p><a href={href(t.id)}>Thema: {t.title}</a></p>;
}
function useCalls(): string[] {
  const [v, set] = useState<string[]>([]);
  useEffect(() => { void api<{ calls?: { call: string }[] } | { call: string }[]>('GET', '/calls').then((r) => set(shuffle([...new Set((Array.isArray(r) ? r : (r.calls ?? [])).map((c) => c.call))].filter((c) => /^[A-Z\d]{4,7}$/.test(c))).slice(0, 20))).catch(() => {}); }, []);
  return v;
}

const FIRST = 3;
function StepView({ l, i, calls }: { l: Lesson; i: number; calls: string[] }) {
  const s: Step = l.steps[i], [answered, setAnswered] = useState(stepDone(l, i) || !s.q), last = i === l.steps.length - 1;
  const list = useMemo(() => { const v = s.q?.split(' ') ?? [], open = v.filter((n) => of(n) === 'new' || of(n) === 'shaky'); return shuffle(open.length ? open : v).slice(0, FIRST); }, []);
  const more = (s.q?.split(' ').length ?? 0) - list.length;
  return <article class="lesson-step panel">
    <h2>{s.h}</h2>
    <Text of={s.t} />
    {s.w?.(calls)}
    {s.x && <Practice key={s.x.id} task={s.x} />}
    {list.length > 0 && <section class="checkup"><h3>Aus der Prüfung</h3><Round list={list} onEnd={() => { finish(stepKey(l, i)); setAnswered(true); }} onWrong={() => <p class="muted">Lies oben noch einmal nach. Die Frage kommt gleich wieder.</p>} end={more > 0 && <p class="muted">{more} weitere Fragen dazu kommen beim Festigen und Auffrischen.</p>} /></section>}
    <p class="steps-on">{i > 0 && <a class="chip" href={href(`${l.id}/${i}`)}>‹ Zurück</a>}<a class={`chip ${answered ? 'go' : ''}`} href={href(`${l.id}/${last ? 'end' : i + 2}`)} onClick={() => { if (!s.q) finish(stepKey(l, i)); }}>{answered ? (last ? 'Zum Abschluss ›' : 'Nächster Schritt ›') : 'Überspringen ›'}</a></p>
  </article>;
}
function Back({ title }: { title: string }) { return <header class="lesson-head"><a href={href()} class="chip" aria-label="Zurück zum Lernweg">‹ Lernweg</a><h1>{title}</h1><button class="chip" aria-pressed={!!aid.value} onClick={() => (aid.value ? (aid.value = null) : openAid())}>Hilfsmittel</button></header>; }

/** All questions of a topic in small helpings; what is not known yet comes first. */
function Helping({ t, size = 6 }: { t: Topic; size?: number }) {
  const [turn, setTurn] = useState(0), list = useMemo(() => { const rank = { shaky: 0, new: 1, fresh: 2, solid: 3 }; return shuffle(t.q).sort((a, b) => rank[of(a)] - rank[of(b)]).slice(0, size); }, [turn, t]);
  return <Round key={turn} list={list} onWrong={(n) => (t.lesson ? <Explain n={n} /> : null)} end={<button onClick={() => setTurn(turn + 1)}>Noch eine Runde</button>} />;
}
function LessonView({ t, at }: { t: Topic; at: string }) {
  const l = t.lesson!, calls = useCalls(), first = useMemo(() => l.steps.findIndex((_, k) => !stepDone(l, k)) + 1 || 1, [t, at]), i = at === 'end' ? -1 : Math.max(0, Math.min(l.steps.length - 1, Number(at || first) - 1)), c = count(t.q), list = topicsOf('N'), next = list[list.indexOf(t) + 1];
  return <>
    <Back title={t.title} />
    <ol class="trail">{l.steps.map((s, k) => <li key={k}><a href={href(`${l.id}/${k + 1}`)} aria-current={k === i ? 'step' : undefined} class={stepDone(l, k) ? 'done' : ''} title={s.h}><span>{stepDone(l, k) ? '✓' : k + 1}</span></a></li>)}<li><a href={href(`${l.id}/end`)} aria-current={i < 0 ? 'step' : undefined} title="Festigen"><span>★</span></a></li></ol>
    {i === 0 && <p class="lead">{l.why}</p>}
    {i >= 0 ? <StepView key={`${l.id}${i}`} l={l} i={i} calls={calls} /> : <article class="panel lesson-step"><h2>Festigen</h2><div class="goals-now"><Ring c={c} size={72} /><p>{c.solid + c.fresh} von {c.all} Fragen dieser Lektion kannst du. „Sitzt“ heißt: an verschiedenen Tagen auf Anhieb richtig. Darum fragt SDRdeck in den nächsten Tagen noch einmal nach.</p></div><Helping key={t.id} t={t} />{next && <p class="steps-on"><a class="chip go" href={href(next.id)}>Nächste Lektion: {next.title} ›</a></p>}</article>}
  </>;
}
function TopicView({ t }: { t: Topic }) {
  const c = count(t.q);
  return <><Back title={t.title} /><article class="panel lesson-step"><div class="goals-now"><Ring c={c} size={72} /><p>{c.solid + c.fresh} von {c.all} Fragen kannst du. Zu diesem Thema gibt es hier noch keine eigene Lektion. Ausführlich erklärt ist es bei <a href="https://50ohm.de/" target="_blank" rel="noreferrer">50ohm.de</a>.</p></div><Helping key={t.id} t={t} /></article>{SOURCE}</>;
}
function Today() {
  const [turn, setTurn] = useState(0), list = useMemo(() => pool(), [turn]);
  return <><Back title="Auffrischen" /><article class="panel lesson-step">{list.length ? <Round key={turn} list={list} onWrong={(n) => <Explain n={n} />} end={<p><button onClick={() => setTurn(turn + 1)}>Weitere Fragen</button> <a class="chip" href={href()}>Zum Lernweg</a></p>} /> : <p>Für heute ist alles aufgefrischt. <a href={href()}>Zurück zum Lernweg</a></p>}</article></>;
}

const place = () => location.hash.replace(/^#\/learn\/path\/?/, '').split('/');
export default function CoursePage() {
  const [[id, at = ''], set] = useState(place), box = useRef<HTMLDivElement>(null), t = BY_ID.get(id);
  useEffect(() => { void open(); const f = () => { if (location.hash.startsWith('#/learn')) set(place()); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  useEffect(() => { box.current?.closest('main')?.scrollTo(0, 0); }, [id, at]);
  return <div class={`course ${aid.value ? 'with-aids' : ''}`} lang="de" ref={box}>
    <div class="settings">{id === 'today' ? <Today /> : !t ? <Path /> : t.lesson ? <LessonView key={t.id} t={t} at={at} /> : <TopicView key={t.id} t={t} />}</div>
    <Aids />
  </div>;
}
/** The aids on their own, to browse and to calculate. */
export function AidsPage() { useEffect(() => openAid(), []); return <div class="course only-aids" lang="de"><Aids /></div>; }
