// The time of the server. Clocks of computers and phones can be wrong, and then timetables would show the wrong programme.
import { signal } from '@preact/signals';

/** How much the clock here is behind the server, in ms; small differences do not count. */
export const behind = signal(0);
export const serverNow = () => Date.now() + behind.value;
/** Every answer of the server carries its time, in whole seconds. */
export function setClock(date: string | null) {
  const d = Date.parse(date ?? '') - Date.now();
  if (Number.isNaN(d)) return;
  const v = Math.abs(d) < 20_000 ? 0 : d;
  if (Math.abs(v - behind.value) > 5000) behind.value = v;
}
