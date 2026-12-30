// Below the controls of the receiver: what differs from the stored settings, the way back, and where to keep them.
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { bandAt } from './bands';
import { freqText, parseFreq } from './format';
import { decoderName, lang, tr } from './i18n';
import { changes, stored, targets, type Change, type Preset, type Rule, type Target } from './preset';
import { antennaName, gainName, NOTCHES } from './receiver';
import { api, decoders, device, edge, freq, loadDecoders, pass, say, span } from './state';

/** Counts up when rules were stored here, so that the settings page reads them again. */
export const rulesChanged = signal(0);
const onOff = (v: unknown) => tr(v === true || v === 'true' ? 'on' : 'off');
const range = ([a, b]: [number, number]) => `${freqText(a)} – ${freqText(b)}`;

function words(c: Change): string | null {
  switch (c.what) {
    case 'antenna': return `${antennaName(String(c.now ?? '–'))} (${antennaName(String(c.then))})`;
    case 'rate': return `${tr('widthSeen')} ${Number(c.now) / 1e6} MHz (${Number(c.then) / 1e6})`;
    case 'agc': return `${tr('agc')} ${onOff(c.now)} (${onOff(c.then)})`;
    case 'gain': return `${gainName(c.name)} ${c.now} (${c.then})`;
    case 'option': { const n = NOTCHES.find((x) => x[0] === c.name); return `${n ? tr(n[1]) : c.name} ${onOff(c.now)} (${onOff(c.then)})`; }
  }
}

export function Keep() {
  const [p, set] = useState<Preset | null>(null), [chosen, choose] = useState('channel'), [own, setOwn] = useState<[string, string]>(['', '']);
  const f = Math.round(freq.value), t = edge.value?.device.tuning, s = span.value, band = bandAt(f);
  const load = () => api<Preset>('GET', `/preset?freq=${f}`).then(set).catch(() => set(null));
  useEffect(() => { void loadDecoders(); }, []);
  useEffect(() => { const x = setTimeout(load, 400); return () => clearTimeout(x); }, [f, rulesChanged.value]);
  if (!t) return null;
  const list = targets(f, pass.value, s.center - s.usable / 2, s.center + s.usable / 2, band && { name: band.name[lang.value], from: band.from, to: band.to }, p, decoders.value.decoders, decoders.value.active, freqText);
  const target = list.find((x) => x.key === chosen) ?? list[0];
  const label = (x: Target) => x.kind === 'channel' ? `${tr('kpChannel')}: ${x.name}` : x.kind === 'decoder' ? `${tr('kpDecoder')}: ${decoderName({ id: x.key.slice(2), name: x.name })}`
    : x.kind === 'band' ? `${tr('kpBand')}: ${x.name}` : x.kind === 'rule' ? `${tr('kpRange')}: ${x.name || range(x.ranges[0])}` : tr('kpOwn');
  const diff = p ? changes(t, p.tuning) : [];
  const write = async (change: (rules: Rule[]) => Rule[], done: string) => {
    try {
      const all = await api('GET', '/settings');
      await api('PUT', '/settings', { ...all, rules: change(all.rules) });
      rulesChanged.value++;
      say(done);
    } catch (e) { say((e as Error).message); }
  };
  const keep = () => {
    let ranges = target.ranges;
    if (target.kind === 'own') {
      const a = parseFreq(own[0]), b = parseFreq(own[1]);
      if (a === null || b === null || a >= b) return say(tr('kpBad'));
      ranges = [[a, b]];
    }
    const name = target.kind === 'decoder' ? decoderName({ id: target.key.slice(2), name: target.name }) : target.kind === 'channel' ? target.name : '';
    void write((r) => stored(r, ranges, name, t), `${tr('bandKept')} ${ranges.length > 1 ? target.name : range(ranges[0])}`);
  };
  const drop = (r: Preset['rules'][0]) => {
    if (confirm(`${tr('kpDrop')} ${r.name ? `${r.name}, ` : ''}${range([r.from, r.to])}?`)) void write((all) => all.filter((x) => x.from !== r.from || x.to !== r.to), tr('saved'));
  };
  return (
    <div class="keep">
      {p && <p class="muted" role="status">{diff.length ? <>{tr('kpChanged')} {diff.map(words).join(', ')}</> : tr('kpSame')}</p>}
      <div class="chips"><button class="chip" disabled={!diff.length} onClick={() => { const { center: _, ...x } = p!.tuning; device(x); }}>{tr('kpBack')}</button></div>
      <details><summary>{tr('kpKeep')}</summary>
        <label>{tr('kpFor')}<select value={target.key} onChange={(e) => choose(e.currentTarget.value)}>{list.map((x) => <option key={x.key} value={x.key}>{label(x)}</option>)}</select></label>
        {target.kind === 'own' ? <div class="grid"><label>{tr('from')}<input value={own[0]} placeholder="430 MHz" onInput={(e) => setOwn([e.currentTarget.value, own[1]])} /></label><label>{tr('to')}<input value={own[1]} placeholder="440 MHz" onInput={(e) => setOwn([own[0], e.currentTarget.value])} /></label></div>
          : <p class="muted">{target.ranges.map(range).join(', ')}</p>}
        {target.kind === 'decoder' && <p class="muted">{tr('kpDecoderHint')}</p>}
        <div class="chips"><button class="chip" onClick={keep}>{tr('kpSave')}</button></div>
        {!!p?.rules.length && <><p class="muted">{tr('kpRules')}</p><ul class="plain">{p.rules.map((r) => <li key={`${r.from}-${r.to}`}><span>{r.name && <b>{r.name} </b>}{range([r.from, r.to])}</span><button class="link" onClick={() => drop(r)}>{tr('remove')}</button></li>)}</ul></>}
      </details>
    </div>
  );
}
