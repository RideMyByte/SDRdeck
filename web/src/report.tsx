// A weather report: an overview of what could be read, and below it the text exactly as it was received.
import { brief } from './format';
import { lang, tr } from './i18n';
import { forecast, sections, seaName, strongest, type Area, type Step } from './weather';

export const num = (v: number) => v.toLocaleString(lang.value, { maximumFractionDigits: 1 });
export const span = (r: [number, number] | null) => (r ? (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`) : '?');
export const day = (t: number) => new Date(t).toLocaleDateString(lang.value, { weekday: 'short', day: 'numeric' });
export const hour = (t: number) => new Date(t).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
/** Directions arrive in English; German writes O for east. */
export const wind = (s: string) => (lang.value === 'de' ? s.replace(/E/g, 'O') : s);

function Cell({ s }: { s: Step | undefined }) {
  if (!s) return <td class="none">–</td>;
  const top = Math.max(s.force?.[1] ?? 0, s.gusts?.[1] ?? 0);
  return (
    <td style={{ '--force': s.force ? s.force[1] : 0 }} class={top >= 8 ? 'gale' : ''} title={s.line}>
      <span class="blow">{s.from !== null && <svg viewBox="-8 -8 16 16" style={{ transform: `rotate(${s.from + 180}deg)` }} aria-hidden="true"><path d="M0 -7 4.5 5 0 2.2 -4.5 5Z" /></svg>}<b>{span(s.force)}</b></span>
      <small>{s.wind ? wind(s.wind) : '?'}{s.gusts && <><br />{tr('wxGusts')} {span(s.gusts)}</>}<br />{s.wave === null ? '? m' : `${num(s.wave)} m`}</small>
    </td>
  );
}
/** Rows of sea areas, columns of time. */
export function Seas({ areas }: { areas: Area[] }) {
  const times = [...new Set(areas.flatMap((a) => a.steps.map((s) => s.time)))].sort((a, b) => a - b);
  return (
    <div class="seas" tabIndex={0} role="region" aria-label={tr('wxOverview')}><table>
      <thead><tr><th scope="col">{tr('wxArea')}</th>{times.map((t) => <th key={t} scope="col">{day(t)}<br /><small>{hour(t)}</small></th>)}</tr></thead>
      <tbody>{areas.map((a, i) => <tr key={i}><th scope="row">{seaName(a, lang.value)}{a.water !== null && <small>{tr('wxWater')} {a.water} °C</small>}</th>{times.map((t) => <Cell key={t} s={a.steps.find((s) => s.time === t)} />)}</tr>)}</tbody>
    </table></div>
  );
}
/** One line that says what a report is about. */
export function gist(text: string, time: number): string {
  const areas = forecast(text, time), top = strongest(areas);
  if (top) return `${tr('wxStrongest')}: ${seaName(top.area, lang.value)}, ${day(top.step.time)} ${hour(top.step.time)}, ${tr('wxForce')} ${span(top.step.force)}`;
  const s = areas.length ? [] : sections(text).filter((p) => p.body);
  return brief(s.length > 1 ? s.map((p) => (p.head ? `${p.head}: ${p.body}` : p.body)).join(' ') : text);
}
export function Report({ text, time }: { text: string; time: number }) {
  const areas = forecast(text, time), top = strongest(areas), parts = areas.length ? [] : sections(text);
  return (
    <>
      {areas.length > 0 && <>
        {top && <p class={top.force >= 8 ? 'bad' : ''}>{tr('wxStrongest')}: <b>{seaName(top.area, lang.value)}</b>, {day(top.step.time)} {hour(top.step.time)}, {tr('wxForce')} {span(top.step.force)}{top.step.gusts && `, ${tr('wxGusts')} ${span(top.step.gusts)}`}{top.step.wave !== null && `, ${tr('wxWaves')} ${num(top.step.wave)} m`}</p>}
        <Seas areas={areas} />
        <p class="muted"><small>{tr('wxHint')}</small></p>
      </>}
      {parts.length > 1 && <div class="prose">{parts.map((p, i) => <section key={i}>{p.head && <h4>{p.head}</h4>}<p>{p.body}</p></section>)}</div>}
      <h4>{tr('wxRaw')}</h4>
      <pre>{text}</pre>
    </>
  );
}
