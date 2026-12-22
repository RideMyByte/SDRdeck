// How busy the machines are: a small chip in the header and a table behind it.
import { useState } from 'preact/hooks';
import { lang, tr, type Key } from './i18n';
import { admin, api, edge, server, type Clock, type Host } from './state';

const num = (v: number, digits = 0) => v.toLocaleString(lang.value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const gib = (mib: number) => (mib >= 1000 ? `${num(mib / 1024, 1)} GB` : `${num(mib)} MB`);
/** Warm processors slow down at about 80 °C, the Raspberry Pi at 80 to 85. */
const bad = (h: Host) => h.cpu > 90 || h.load > h.cores * 1.5 || (h.temperature ?? 0) >= 78 || h.memory > h.memory_total * 0.92;

function Machine({ title, host, parts }: { title: string; host: Host; parts: [string, Host][] }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        <dt>{tr('cpu')}</dt><dd class={host.cpu > 90 ? 'bad' : ''}>{num(host.cpu)} %</dd>
        <dt>{tr('cpuLoad')}</dt><dd class={host.load > host.cores * 1.5 ? 'bad' : ''}>{num(host.load, 1)} <small class="muted">/ {host.cores} {tr('cores')}</small></dd>
        <dt>RAM</dt><dd class={host.memory > host.memory_total * 0.92 ? 'bad' : ''}>{gib(host.memory)} <small class="muted">/ {gib(host.memory_total)}</small></dd>
        {host.temperature != null && <><dt>{tr('temperature')}</dt><dd class={host.temperature >= 78 ? 'bad' : ''}>{num(host.temperature)} °C</dd></>}
      </dl>
      {parts.some(([, p]) => p.own_cpu != null) && <table><tbody>{parts.map(([n, p]) => p.own_cpu != null && <tr key={n}><th>{n}</th><td>{num(p.own_cpu, p.own_cpu < 10 ? 1 : 0)} %</td><td>{p.own_memory != null ? gib(p.own_memory) : ''}</td></tr>)}</tbody></table>}
    </section>
  );
}
/** The time is needed for plans, satellites and FT8; without internet it comes from GPS or DCF77. */
function Time({ c }: { c: Clock }) {
  const [asked, setAsked] = useState(false);
  const error = c.error < 1 ? `± ${num(c.error * 1000)} ms` : `± ${num(c.error, 1)} s`;
  return (
    <section>
      <h3>{tr('clock')}</h3>
      <p class={c.synced ? '' : 'bad'}>{c.synced ? `${tr(`clock_${c.source}` as Key)} · ${error}` : tr('clockNone')}</p>
      {!c.synced && <p class="muted">{tr('clockNoneHint')}</p>}
      {admin.value && c.source !== 'internet' && <button class="chip" disabled={asked} onClick={() => { setAsked(true); void api('POST', '/clock/dcf77'); }}>{tr(asked ? 'clockAsked' : 'clockDcf77')}</button>}
    </section>
  );
}
export function Load() {
  const [open, setOpen] = useState(false);
  const { host, same, clock } = server.value, e = edge.value?.connected ? edge.value.host : null;
  const all = [host, e].filter((h): h is Host => !!h);
  if (!all.length) return null;
  const most = all.reduce((a, b) => (b.cpu > a.cpu ? b : a)), hot = Math.max(...all.map((h) => h.temperature ?? 0));
  const one = same || !e || !host;
  return (
    <div class="load" onKeyDown={(k) => k.key === 'Escape' && setOpen(false)}>
      <button class={`chip ${all.some(bad) || clock?.synced === false ? 'bad' : ''}`} aria-expanded={open} aria-label={tr('load')} title={tr('load')} onClick={() => setOpen(!open)}><span>{tr('cpu')} </span>{num(most.cpu)} %{hot > 0 && <span> · {num(hot)} °C</span>}{clock?.synced === false && <span> · {tr('clockShort')}</span>}</button>
      {open && <div class="panel">
        {one ? <Machine title={same ? tr('oneMachine') : tr(host ? 'loadHub' : 'loadEdge')} host={host ?? e!} parts={[...(e ? [[tr('loadEdge'), e] as [string, Host]] : []), ...(host ? [[tr('loadHub'), host] as [string, Host]] : [])]} />
          : <><Machine title={tr('loadEdge')} host={e!} parts={[['SDRdeck', e!]]} /><Machine title={tr('loadHub')} host={host!} parts={[['SDRdeck', host!]]} /></>}
        {clock && <Time c={clock} />}
      </div>}
    </div>
  );
}
