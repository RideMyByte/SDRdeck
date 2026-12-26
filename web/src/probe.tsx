// What the receiver sets in every part of its range, and the automatic antenna test that fills it in.
import { useEffect, useState } from 'preact/hooks';
import { ago, freqText } from './format';
import { lang, tr } from './i18n';
import { antennaName, gainName } from './receiver';
import { api, say } from './state';
import { every } from './poll';

interface Rule { name?: string; from: number; to: number; tuning: any }
interface Antenna { port: string; name: string; from: number; to: number }
interface Station { rules: Rule[]; antennas: Antenna[] }
interface Segment { from: number; to: number; antenna: string | null; agc: boolean | null; gains: [string, number][]; notches: string[]; gap: boolean; rules: [number, number, string][] }
interface Level { antenna: string; looks: number[]; noise: number; wavy: number; peak: number }
type State = 'untested' | 'later' | 'unsure' | 'verified';
interface Found { name: string; from: number; to: number; state: State; time: number; tries: number; best: string | null; tie: boolean; levels: Level[] }
interface Progress { running: boolean; done: number; steps: number; current: string; skipped: number; error: string | null; results: Found[] }

const top = (l: Level) => Math.max(...l.looks) - (l.peak > -1 ? 100 : 0);
const num = (v: number) => v.toLocaleString(lang.value, { maximumFractionDigits: 1 });
const range = (a: number, b: number) => `${freqText(a)} – ${freqText(b)}`;

export function Coverage({ s, save }: { s: Station; save: (n: any) => Promise<void> }) {
  const [segs, setSegs] = useState<Segment[]>([]), [p, setP] = useState<Progress | null>(null), [list, setList] = useState(false);
  const load = () => {
    api<Segment[]>('GET', '/coverage').then(setSegs).catch(() => {});
    api<Progress>('GET', '/probe').then(setP).catch(() => {});
  };
  useEffect(load, [s]);
  useEffect(() => { if (!p?.running) return; const t = every(2000, load); return () => t(); }, [p?.running]);
  const name = (port: string | null) => {
    if (!port) return tr('cvKeep');
    const a = s.antennas.find((x) => x.port === port && x.name);
    return a ? `${antennaName(port)} · ${a.name}` : antennaName(port);
  };
  const gain = (g: Segment) => (g.agc ? tr('agc') : g.gains.map(([n, v]) => `${gainName(n)} ${num(v)}`).join(' · ') || '–');
  const results = p?.results ?? [];
  const at = (f: number) => segs.find((g) => f >= g.from && f < g.to);
  const inside = (g: Segment) => results.filter((r) => { const m = (r.from + r.to) / 2; return m >= g.from && m < g.to; });
  /** What the verified results of a stretch say, if they agree. */
  const advice = (g: Segment) => {
    const v = inside(g).filter((r) => r.state === 'verified' && !r.tie && r.best);
    const all = [...new Set(v.map((r) => r.best!))];
    return all.length === 1 && all[0] !== g.antenna ? all[0] : null;
  };
  /** Only the antenna changes; gain and filters stay with the rules around it. */
  const use = async (from: number, to: number, port: string, label: string) => {
    const same = s.rules.find((r) => Math.abs(r.from - from) < 1 && Math.abs(r.to - to) < 1);
    const rules = same ? s.rules.map((r) => (r === same ? { ...r, tuning: { ...r.tuning, antenna: port } } : r)) : [...s.rules, { name: label, from, to, tuning: { antenna: port } }];
    await save({ ...s, rules: rules.sort((a, b) => a.from - b.from) });
    say(`${range(from, to)}: ${antennaName(port)}`);
  };
  const start = (open: boolean) => api('POST', '/probe', { open }).then(load).catch((e) => say(e.message));
  const counts = (g: Segment) => {
    const r = inside(g), n = (k: State) => r.filter((x) => x.state === k).length;
    return r.length ? <span class="pstates">{n('verified') > 0 && <i class="verified">✓ {n('verified')}</i>}{n('unsure') > 0 && <i class="unsure">? {n('unsure')}</i>}{n('later') > 0 && <i class="later">… {n('later')}</i>}</span> : null;
  };
  return (
    <>
      <section class="panel">
        <h2>{tr('cvTitle')}</h2>
        <p class="muted">{tr('cvHint')}</p>
        <div class="scroll"><table class="coverage">
          <thead><tr><th>{tr('cvRange')}</th><th>{tr('antenna')}</th><th>{tr('gain')}</th><th>{tr('cvTest')}</th></tr></thead>
          <tbody>{segs.map((g) => {
            const a = advice(g);
            return <tr key={g.from} class={g.gap ? 'gap' : ''}>
              <td>{range(g.from, g.to)}<br /><small class="muted">{g.gap ? tr('cvGap') : g.rules.map((r) => r[2] || range(r[0], r[1])).join(' › ')}</small></td>
              <td>{name(g.antenna)}</td>
              <td>{gain(g)}{g.notches.length > 0 && <><br /><small class="muted">{g.notches.map((n) => tr(n === 'rfnotch_ctrl' ? 'notchFm' : 'notchDab')).join(' · ')}</small></>}</td>
              <td>{counts(g)}{a && <><br /><button class="link" onClick={() => void use(g.from, g.to, a, '')}>{tr('cvUse')} {antennaName(a)}</button></>}</td>
            </tr>;
          })}</tbody>
        </table></div>
      </section>
      <section class="panel">
        <h2>{tr('prTitle')}</h2>
        <p class="muted">{tr('prHint')}</p>
        <div class="chips">
          <button class="chip" disabled={p?.running} onClick={() => void start(false)}>{tr('prAll')}</button>
          <button class="chip" disabled={p?.running || !results.some((r) => r.state !== 'verified')} onClick={() => void start(true)}>{tr('prOpen')}</button>
          {p?.running && <button class="chip" onClick={() => void api('DELETE', '/probe').then(load)}>{tr('prStop')}</button>}
        </div>
        {p?.running && <p role="status"><progress max={p.steps} value={p.done} /> <small class="muted">{p.current}{p.skipped > 0 && ` · ${p.skipped} ${tr('prSkipped')}`}</small></p>}
        {!p?.running && p?.error && p.error !== 'stopped' && <p class="bad">{p.error}</p>}
        {results.length > 0 && <>
          <p class="muted">{(['verified', 'unsure', 'later'] as State[]).map((k) => `${results.filter((r) => r.state === k).length} ${tr(`pr_${k}` as any)}`).join(' · ')}</p>
          <button class="link" onClick={() => setList(!list)}>{tr(list ? 'cmpLess' : 'prList')}</button>
          {list && <div class="scroll"><table class="readings probe">
            <thead><tr><th>{tr('name')}</th><th>{tr('cvRange')}</th><th>{tr('cvTest')}</th><th>{tr('prLevels')}</th><th>{tr('antenna')}</th></tr></thead>
            <tbody>{results.map((r) => {
              const g = at((r.from + r.to) / 2), differs = r.state === 'verified' && !r.tie && r.best && g && r.best !== g.antenna;
              return <tr key={`${r.from}-${r.to}`}>
                <td>{r.name}</td>
                <td>{range(r.from, r.to)}</td>
                <td><span class={`pstate ${r.state}`}>{tr(`pr_${r.state}` as any)}</span><br /><small class="muted">{r.time ? ago(r.time) : ''}{r.tries > 1 ? ` · ${r.tries}×` : ''}</small></td>
                <td>{r.levels.map((l) => <span key={l.antenna} class={l.antenna === r.best && r.state !== 'later' ? 'won' : ''}>{antennaName(l.antenna).replace(/^\S+ /, '')} {num(Math.max(0, top(l)))} dB{l.peak > -1 ? ' ⚠' : ''} </span>)}</td>
                <td>{g ? name(g.antenna).split(' · ')[0] : ''}{differs && <><br /><button class="link" onClick={() => void use(Math.round(r.from), Math.round(r.to), r.best!, r.name)}>{tr('prUseHere')} {antennaName(r.best!)}</button></>}{r.tie && r.state === 'verified' && <><br /><small class="muted">{tr('cmpTie')}</small></>}</td>
              </tr>;
            })}</tbody>
          </table></div>}
        </>}
      </section>
    </>
  );
}
