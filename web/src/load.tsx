// How busy the machines are: a small chip in the header and a table behind it.
import { useEffect, useState } from 'preact/hooks';
import { sizeText } from './format';
import { lang, tr, type Key } from './i18n';
import { every } from './poll';
import { api, edge, server, type Host } from './state';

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
interface Disk { kind: 'sd' | 'usb' | 'disk'; device: string; path: string; size: number; used: number; free: number; data: boolean; read: number; written: number; reading: number | null; writing: number | null }
interface Computer { model: string | null; uptime: number; mhz: number | null; swap: [number, number]; low_voltage: boolean | null; disks: Disk[]; usb: string[]; parts: [string, number][] }
const PARTS: Record<string, Key> = { recordings: 'mcRecordings', backups: 'mcBackups', database: 'mcDatabase', basemap: 'omTitle', infos: 'infos', satmap: 'satPictures', pictures: 'inPictures', other: 'mcOther' };
/** Disks, supply and what is plugged in. */
function More() {
  const [m, set] = useState<Computer | null>(null);
  useEffect(() => { const load = () => void api<Computer>('GET', '/machine').then(set).catch(() => {}); load(); return every(5000, load); }, []);
  if (!m) return null;
  const up = m.uptime / 3600, rate = (v: number | null) => (v === null ? '–' : `${sizeText(v)}/s`);
  return <>
    <section>
      <dl>
        {m.model && <><dt>{tr('mcModel')}</dt><dd>{m.model.replace('Raspberry Pi', 'RPi')}</dd></>}
        <dt>{tr('mcUp')}</dt><dd>{up < 48 ? `${num(Math.floor(up))} h` : `${num(Math.floor(up / 24))} ${tr('dayMany')}`}</dd>
        {m.mhz && <><dt>{tr('mcSpeed')}</dt><dd>{num(m.mhz)} MHz</dd></>}
        {m.swap[1] > 0 && <><dt>Swap</dt><dd>{sizeText(m.swap[0])} <small class="muted">/ {sizeText(m.swap[1])}</small></dd></>}
        {m.low_voltage !== null && <><dt>{tr('mcVoltage')}</dt><dd class={m.low_voltage ? 'bad' : ''}>{tr(m.low_voltage ? 'mcLow' : 'mcGood')}</dd></>}
      </dl>
    </section>
    {m.disks.map((d) => { const full = d.used / (d.used + d.free); return <section key={d.device}>
      <h3>{d.kind === 'sd' ? tr('mcSd') : d.kind === 'usb' ? tr('mcUsb') : tr('mcDisk')} <small class="muted">{d.path}</small></h3>
      <meter min={0} max={1} high={0.85} optimum={0} value={full} aria-label={`${num(full * 100)} %`} />
      <dl>
        <dt>{tr('mcUsed')}</dt><dd class={full > 0.9 ? 'bad' : ''}>{sizeText(d.used)} <small class="muted">/ {sizeText(d.size)}</small></dd>
        <dt>{tr('mcFree')}</dt><dd>{sizeText(d.free)}</dd>
        <dt>{tr('mcRate')}</dt><dd>{rate(d.reading)} · {rate(d.writing)}</dd>
        <dt>{tr('mcWritten')}</dt><dd>{sizeText(d.written)}{up > 2 && <small class="muted"> · {sizeText((d.written / up) * 24)}/{tr('dayOne')}</small>}</dd>
      </dl>
      {d.data && <table><tbody>{m.parts.map(([n, v]) => <tr key={n}><th>{PARTS[n] ? tr(PARTS[n]) : n}</th><td>{sizeText(v)}</td></tr>)}</tbody></table>}
    </section>; })}
    <section><h3>{tr('mcPlugged')}</h3>{m.usb.length ? m.usb.map((u, i) => <p key={i}>{u}</p>) : <p class="muted">–</p>}</section>
  </>;
}
export function Load() {
  const [open, setOpen] = useState(false);
  const { host, same } = server.value, e = edge.value?.connected ? edge.value.host : null;
  const all = [host, e].filter((h): h is Host => !!h);
  if (!all.length) return null;
  const most = all.reduce((a, b) => (b.cpu > a.cpu ? b : a)), hot = Math.max(...all.map((h) => h.temperature ?? 0));
  const one = same || !e || !host;
  return (
    <div class="load" onKeyDown={(k) => k.key === 'Escape' && setOpen(false)}>
      <button class={`chip ${all.some(bad) ? 'bad' : ''}`} aria-expanded={open} aria-label={tr('load')} title={tr('load')} onClick={() => setOpen(!open)}><span>{tr('cpu')} </span>{num(most.cpu)} %{hot > 0 && <span> · {num(hot)} °C</span>}</button>
      {open && <div class="panel">
        {one ? <Machine title={same ? tr('oneMachine') : tr(host ? 'loadHub' : 'loadEdge')} host={host ?? e!} parts={[...(e ? [[tr('loadEdge'), e] as [string, Host]] : []), ...(host ? [[tr('loadHub'), host] as [string, Host]] : [])]} />
          : <><Machine title={tr('loadEdge')} host={e!} parts={[['SDRdeck', e!]]} /><Machine title={tr('loadHub')} host={host!} parts={[['SDRdeck', host!]]} /></>}
        {host && <More />}
      </div>}
    </div>
  );
}
