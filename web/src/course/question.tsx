// Questions of the official catalogue, the same everywhere: in lessons, for repetition and in the explanations of the services.
import { signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { aidFor, openAid } from './aids';
import { about, Shown } from './instruments';
import { answered, levelOf, of, type Level } from './progress';

/** Question, four answers of which the first one is right, pictures with descriptions, a worked solution. */
export interface Q { t: string; a: string[]; p?: string; d?: string; ap?: string[]; ad?: string[]; s?: string }
const FILES: Record<Level, () => Promise<unknown>> = { N: () => import('./q-N.json'), E: () => import('./q-E.json'), A: () => import('./q-A.json') };
const catalogue = signal<Partial<Record<Level, Record<string, Q>>>>({});
const loading = new Set<Level>();
/** Load the questions of the classes that occur in a list; true once they are there. */
export function useQuestions(list: string[]): boolean {
  const need = [...new Set(list.map(levelOf))], missing = need.filter((l) => !catalogue.value[l]);
  useEffect(() => { for (const l of missing) if (!loading.has(l)) { loading.add(l); void FILES[l]().then((m) => { catalogue.value = { ...catalogue.value, [l]: (m as { default: Record<string, Q> }).default }; }).finally(() => loading.delete(l)); } }, [missing.join()]);
  return !missing.length;
}
export const question = (n: string): Q | undefined => catalogue.value[levelOf(n)]?.[n];
export function shuffle<T>(v: readonly T[]): T[] { const a = [...v]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
/** The texts are made from the official catalogue when the program is built, so they may contain markup. */
export const Html = ({ of: html, as: As = 'span' }: { of: string; as?: 'span' | 'div' }) => <As dangerouslySetInnerHTML={{ __html: html }} />;
const Picture = ({ file, text }: { file: string; text: string }) => <img class="drawing" src={`exam/${file}.svg`} alt={text} />;

export const SOURCE = <p class="muted"><small>Fragen: Prüfungsfragen zum Erwerb von Amateurfunkprüfungsbescheinigungen, <a href="https://www.bundesnetzagentur.de/amateurfunk" target="_blank" rel="noreferrer">Bundesnetzagentur</a>, 4. Auflage, Dezember 2026, <a href="https://www.govdata.de/dl-de/by-2-0" target="_blank" rel="noreferrer">dl-de/by-2-0</a>. Darstellung geändert.</small></p>;

/** One question. `counts` is off for a second try, which says nothing about what somebody knows. */
export function Question({ n, counts = true, help, onAnswer, children }: { n: string; counts?: boolean; /** The explanation, hidden until somebody wants it. */ help?: preact.ComponentChildren; onAnswer?: (ok: boolean) => void; children?: preact.ComponentChildren }) {
  const [chosen, choose] = useState<number | null>(null), q = question(n), order = useMemo(() => shuffle([0, 1, 2, 3]), [n]), result = useRef<HTMLDivElement>(null), [helped, setHelped] = useState(false);
  if (!q) return <p class="muted">…</p>;
  const pick = (i: number) => { if (chosen !== null) return; choose(i); if (counts) answered(n, i === 0); onAnswer?.(i === 0); requestAnimationFrame(() => result.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })); };
  const sheet = aidFor(n, q.t), show = about(q.t);
  return (
    <div class="question" lang="de">
      <p class="muted asked"><small>{n} · Klasse {levelOf(n)}{of(n) === 'solid' && ' · sitzt'}</small><span>{help && <button class="link" aria-expanded={helped} onClick={() => setHelped(!helped)}>{helped ? 'Erklärung ausblenden' : 'Erklärung'}</button>}<button class="link" onClick={() => openAid(sheet)}>{sheet ? 'Passendes Hilfsmittel' : 'Hilfsmittel'}</button></span></p>
      {helped && <div class="helptext">{help}</div>}
      <p class="ask-text"><Html of={q.t} /></p>
      {q.p && <Picture file={q.p} text={q.d ?? ''} />}
      {show.length > 0 && <Shown show={show} text={q.t} picture={!!(q.p || q.ap)} />}
      <ul class={`answers ${q.ap ? 'drawn' : ''}`}>{order.map((i, at) => (
        <li key={i}><button class={chosen === null ? '' : i === 0 ? 'right' : i === chosen ? 'wrong' : ''} aria-disabled={chosen !== null} onClick={() => pick(i)}>
          <b aria-hidden="true">{chosen !== null && i === 0 ? '✓' : chosen === i ? '✗' : 'ABCD'[at]}</b><span>{q.ap && <Picture file={q.ap[i]} text={q.ad?.[i] || `Bild ${'ABCD'[at]}`} />}{q.a[i] && <Html of={q.a[i]} />}</span></button></li>))}</ul>
      {chosen !== null && <div ref={result} class={`verdict ${chosen === 0 ? 'ok' : ''}`} role="status"><b>{chosen === 0 ? 'Richtig!' : 'Noch nicht.'}</b>
        {q.s && <details open={chosen !== 0}><summary>Lösungsweg</summary><Html as="div" of={q.s} /><p class="muted"><small>Lösungsweg: <a href="https://50ohm.de/" target="_blank" rel="noreferrer">50ohm.de</a>-Autorenteam, <a href="https://creativecommons.org/licenses/by/4.0/deed.de" target="_blank" rel="noreferrer">CC BY 4.0</a>, Darstellung geändert</small></p></details>}
        {children}</div>}
    </div>
  );
}

/** Several questions one after the other. What went wrong comes again at the end, until it is right once. With `on`, nothing is
 * repeated: the last question leads straight there, and what went wrong is asked on another day. */
export function Round({ list, help, on, onEnd, onWrong, end }: { list: string[]; help?: (n: string) => preact.ComponentChildren; on?: { href: string; name: string }; onEnd?: () => void; onWrong?: (n: string) => preact.ComponentChildren; end?: preact.ComponentChildren }) {
  const [queue, setQueue] = useState(list), [at, setAt] = useState(0), [ok, setOk] = useState<boolean | null>(null), [good, setGood] = useState(0), ready = useQuestions(list), top = useRef<HTMLDivElement>(null);
  if (!list.length) return null;
  if (!ready) return <p class="muted">Fragen werden geladen …</p>;
  if (at >= queue.length) return <div class="verdict ok" role="status"><b>{good} von {list.length} auf Anhieb richtig.</b>{end}</div>;
  const n = queue[at], again = at >= list.length, last = !!on && at === list.length - 1;
  const forward = () => { if (at + 1 >= queue.length) onEnd?.(); setAt(at + 1); setOk(null); requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'nearest' })); };
  return (
    <div class="round" ref={top}>
      <p class="muted"><small>{again ? 'Noch einmal' : `Frage ${at + 1} von ${list.length}`}</small></p>
      <Question key={at} n={n} counts={!again} help={help?.(n)} onAnswer={(right) => { setOk(right); if (right && !again) setGood(good + 1); if (!right && !on) setQueue([...queue, n]); if (last) onEnd?.(); }}>
        {ok === false && onWrong?.(n)}
        {last ? <p class="onward"><a class="chip go" href={on!.href}>{on!.name} ›</a><small class="muted">{good} von {list.length} richtig</small></p> : <button class="primary" onClick={forward}>Weiter</button>}
      </Question>
    </div>
  );
}
