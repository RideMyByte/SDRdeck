// What somebody has learned. Kept in the account, so that phone and computer agree, and in the browser for the time
// without a connection. One lucky click is not knowledge: a question counts as solid only when it was answered right
// at the first try on several days.
import { computed, signal } from '@preact/signals';
import { api, info } from '../state';

export type Level = 'N' | 'E' | 'A';
export const LEVELS: Level[] = ['N', 'E', 'A'];
/** The number of a question tells its class: E and A start with that letter, everything else is for all classes. */
export const levelOf = (n: string): Level => (n[0] === 'E' ? 'E' : n[0] === 'A' ? 'A' : 'N');

const MINUTE = 60e3, DAY = 86400e3;
/** Days until a question comes back, by how often it went well. */
const REST = [0, 1, 3, 10, 30, 60];
/** Question: level, when it is due, how often it went wrong. Steps and exercises: just 1. */
export type Entry = [number[], number];
export type Items = Record<string, Entry>;
export type Standing = 'new' | 'shaky' | 'fresh' | 'solid';

/** The state after an answer, or null when it changes nothing: right again before it was due proves little. */
export function next(old: number[] | undefined, ok: boolean, now: number): number[] | null {
  const [level = 0, due = 0, wrong = 0] = old ?? [];
  if (!ok) return [0, now + 10 * MINUTE, wrong + 1];
  if (old && now < due) return null;
  const up = Math.min(REST.length - 1, level + 1);
  return [up, now + REST[up] * DAY - 4 * 3600e3 * (up ? 1 : 0), wrong];
}
export const standing = (s: number[] | undefined): Standing => (!s ? 'new' : s[0] === 0 ? 'shaky' : s[0] === 1 ? 'fresh' : 'solid');
/** For every entry the newer state wins. */
export function merge(a: Items, b: Items): Items {
  const o = { ...a };
  for (const [k, v] of Object.entries(b)) if (!o[k] || v[1] > o[k][1]) o[k] = v;
  return o;
}

const read = <T,>(k: string, none: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? 'null') as T) ?? none; } catch { return none; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or forbidden: the account still has it */ } };

export const items = signal<Items>({});
/** What somebody learns for; the classes build on each other. */
export const goal = signal<Level>(read<Level>('examClass', 'N'));
export const setGoal = (l: Level) => { goal.value = l; write('examClass', l); };
export const wanted = (l: Level) => LEVELS.indexOf(l) <= LEVELS.indexOf(goal.value);

let who = '', waiting: Items = {}, timer = 0;
const place = () => `learned:${who}`;
const account = () => { const u = info.value?.user; return u && (u.role === 'admin' || u.role === 'listener') ? u.name : ''; };
async function push() {
  clearTimeout(timer);
  timer = 0;
  if (!who || !Object.keys(waiting).length) return;
  const v = waiting;
  waiting = {};
  try { await api('POST', '/learned', v); write(`${place()}:out`, waiting); } catch { waiting = merge(v, waiting); timer = window.setTimeout(() => void push(), 30e3); }
}
/** Questions solved in the earlier version count as seen and are asked again soon. Their time is the oldest possible, so
 *  that they never replace a real answer, not even one from another device that has not arrived yet. */
export const imported = (old: string[], have: Items, now: number): Items => Object.fromEntries(old.filter((n) => isQuestion(n) && !have[n]).map((n) => [n, [[1, now, 0], 1]]));
function earlier() {
  const old = read<string[]>('examSolved', []);
  if (!old.length) return;
  store(imported(old, items.value, Date.now()));
  localStorage.removeItem('examSolved');
}
/** Call when the course is opened. */
export async function open() {
  const u = account();
  if (u !== who || !Object.keys(items.value).length) {
    who = u;
    items.value = read<Items>(place(), {});
    waiting = read<Items>(`${place()}:out`, {});
  }
  if (!who) return earlier();
  try { items.value = merge(items.value, await api<Items>('GET', '/learned')); write(place(), items.value); earlier(); } catch { /* later */ }
  void push();
}
function put(v: Record<string, number[]>) {
  const now = Date.now(), add: Items = {};
  for (const [k, s] of Object.entries(v)) add[k] = [s, now];
  store(add);
}
function store(add: Items) {
  items.value = { ...items.value, ...add };
  write(place(), items.value);
  if (!who) return;
  waiting = { ...waiting, ...add };
  write(`${place()}:out`, waiting);
  if (!timer) timer = window.setTimeout(() => void push(), 1500);
}
globalThis.addEventListener?.('pagehide', () => void push());

/** Only the first try of a sitting is passed on here. */
export function answered(n: string, ok: boolean) { const s = next(items.value[n]?.[0], ok, Date.now()); if (s) put({ [n]: s }); }
export const done = (id: string) => !!items.value[id];
export const finish = (id: string) => { if (!done(id)) put({ [id]: [1] }); };
export const of = (n: string) => standing(items.value[n]?.[0]);
export const isQuestion = (k: string) => /^[A-Z]{2}\d{3}$/.test(k);
/** Everything that should be asked again today, the shakiest first. */
export const due = computed(() => { const now = Date.now(); return Object.entries(items.value).filter(([k, v]) => isQuestion(k) && wanted(levelOf(k)) && v[0][1] <= now).sort((a, b) => a[1][0][0] - b[1][0][0] || a[1][0][1] - b[1][0][1]).map(([k]) => k); });
export interface Count { all: number; new: number; shaky: number; fresh: number; solid: number }
export function count(v: string[]): Count { const c: Count = { all: v.length, new: 0, shaky: 0, fresh: 0, solid: 0 }; for (const n of v) c[of(n)]++; return c; }
