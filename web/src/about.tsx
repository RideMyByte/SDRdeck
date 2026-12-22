// Where a station transmits from: distance, direction, power and height.
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { blockAt, isDigital } from './bands';
import { compass, freqText } from './format';
import { lang, tr } from './i18n';
import { programsAt, type Program } from './onair';
import { api, freq, mode } from './state';

export interface Site { id: number; source: 'repeater' | 'beacon' | 'fm' | 'dab' | 'own'; freq: number; name: string; system: string; place: string; access: string; input: number | null; km: number; azimuth: number; power: number | null; height: number | null; ground: number | null; info: string; link: string; sure: boolean }
const known = signal<Map<number, Site[]>>(new Map());
export const sitesAt = (f: number) => known.value.get(f) ?? [];
/** Ask for frequencies that are not known yet. */
export async function loadSites(list: number[], again = false) {
  const ask = [...new Set(list)].filter((f) => again || !known.value.has(f)).slice(0, 200);
  if (!ask.length) return;
  try {
    const v = await api<Site[][]>('GET', `/stations/at?freq=${ask.join(',')}`);
    known.value = new Map([...known.value, ...ask.map((f, i) => [f, v[i]] as const)]);
  } catch { /* The details are an extra; listening works without them. */ }
}
export const forgetSites = () => (known.value = new Map());

const n = (v: number, digits = 1) => v.toLocaleString(lang.value, { maximumFractionDigits: digits });
export const powerText = (kw: number) => (kw >= 1 ? `${n(kw)} kW` : `${n(kw * 1000)} W`);
export const whereText = (s: Site) => `${n(s.km, 0)} km ${compass(s.azimuth)}`;

function Line({ s, full }: { s: Site; full: boolean }) {
  const own = s.source === 'own' || s.source === 'repeater' || s.source === 'beacon';
  return (
    <li>
      <b>{own ? [s.name, s.place].filter(Boolean).join(', ') : s.place}</b>
      <dl>
        <div><dt>{tr('distance')}</dt><dd>{whereText(s)}</dd></div>
        {s.power != null && <div><dt>{tr('txPower')}</dt><dd>{powerText(s.power)}</dd></div>}
        {s.height != null && <div><dt>{tr('mastHeight')}</dt><dd>{n(s.height, 0)} m</dd></div>}
        {s.ground != null && <div><dt>{tr('groundHeight')}</dt><dd>{n(s.ground, 0)} m</dd></div>}
        {full && own && s.system && <div><dt>{tr('mode')}</dt><dd>{[s.system, s.access].filter(Boolean).join(' · ')}</dd></div>}
        {full && s.input != null && <div><dt>{tr('inputFreq')}</dt><dd>{freqText(s.input)}</dd></div>}
      </dl>
      {s.info && <p class="muted">{s.info}</p>}
      {s.link && <a href={s.link} target="_blank" rel="noreferrer">{/wikipedia\.org/.test(s.link) ? 'Wikipedia' : tr('website')}</a>}
    </li>
  );
}
function Broadcast({ p }: { p: Program }) {
  const hm = (t: number) => new Date(t).toLocaleTimeString(lang.value, { hour: '2-digit', minute: '2-digit' });
  return <p>{p.station} · {country(p.country)}{p.to - p.from < 86400e3 && ` · ${hm(p.from)} – ${hm(p.to)}`}</p>;
}
/** EiBi uses the codes of the ITU; only those heard most often are spelled out. */
const ITU: Record<string, string> = { D: 'DE', G: 'GB', F: 'FR', E: 'ES', I: 'IT', ROU: 'RO', AUT: 'AT', SUI: 'CH', HOL: 'NL', BEL: 'BE', DNK: 'DK', S: 'SE', NOR: 'NO', FIN: 'FI', POL: 'PL', CZE: 'CZ', HNG: 'HU', BUL: 'BG', GRC: 'GR', TUR: 'TR', CVA: 'VA', RUS: 'RU', BLR: 'BY', UKR: 'UA', CHN: 'CN', IND: 'IN', KRE: 'KP', KOR: 'KR', J: 'JP', USA: 'US', CUB: 'CU', B: 'BR', EGY: 'EG', ARS: 'SA', IRN: 'IR', ALG: 'DZ', MRC: 'MA', TUN: 'TN', VTN: 'VN', PHL: 'PH', NZL: 'NZ', AUS: 'AU', LUX: 'LU', ALB: 'AL', KWT: 'KW', ISR: 'IL' };
export const country = (c: string) => (ITU[c] ? new Intl.DisplayNames([lang.value], { type: 'region' }).of(ITU[c]) ?? c : c);

/** Facts about what is being heard. `full` adds what only radio operators need. */
export function About({ full = false }: { full?: boolean }) {
  const f = freq.value, [all, setAll] = useState(false);
  useEffect(() => { setAll(false); const t = setTimeout(() => void loadSites([f], true), 300); return () => clearTimeout(t); }, [f]);
  const sites = sitesAt(f), air = f < 30e6 ? programsAt(f).slice(0, 3) : [];
  if (!sites.length && !air.length) return null;
  const first = sites[0], block = mode.value === 'dab' && isDigital(mode.value);
  return (
    <section class="panel about">
      <h2>{tr('aboutStation')}</h2>
      {first && <>
        <p class="muted">{tr(block ? 'sitesDab' : first.source === 'fm' && !first.sure ? 'sitesMaybe' : 'sitesFrom')}{block && ` ${blockAt(f)?.name ?? ''}`}</p>
        <ul class="plain">{sites.slice(0, all ? 4 : 1).map((s) => <Line key={`${s.source}${s.id}`} s={s} full={full} />)}</ul>
        {sites.length > 1 && <button class="link" aria-expanded={all} onClick={() => setAll(!all)}>{tr(all ? 'fewer' : block ? 'moreSites' : 'otherSites')}</button>}
      </>}
      {air.length > 0 && <><p class="muted">{tr('probably')}</p>{air.map((p) => <Broadcast key={`${p.station}${p.from}`} p={p} />)}</>}
    </section>
  );
}
