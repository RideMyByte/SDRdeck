import { serverNow } from './clock';
import { Arriving } from './arriving';
import { useEffect, useRef, useState } from 'preact/hooks';
import { bandAt, dataMode, DIGITAL, identify, isDigital, isSpur, lookAt, metres, PARTS, PRESETS, voiceBand, type Mode } from './bands';
import { nowPlaying, programsAt, radioAt, useSchedule } from './onair';
import { Block, dabName, Stations, waitText } from './dab';
import { Catalogue } from './catalogue';
import { Info } from './explain';
import { FmStations } from './fm';
import { markerAt, useStations } from './markers';
import { About } from './about';
import { WhoIsHere } from './calls';
import { Scanner } from './scan';
import { EventRow } from './events';
import { showMessages } from './log';
import { href } from './route';
import { mixed } from './recent';
import { ago, digits, freqText, parseFreq } from './format';
import { category, decoderName, lang, tr, type Key } from './i18n';
import { Receiver } from './receiver';
import { Icon, type Symbol } from './symbols';
import { admin, api, autoSquelch, blanker, dab, decoders, digitalOnly, denoise, digital, edge, hear, events, freq, info, loadDecoders, lookAround, lookStep, mayPan, meter, mode, notch, pass, play, playing, record, recordingSince, ripple, say, scan, setMode, setVolume, signals, soundBlocked, span, squelch, skipScan, stayHere, stop, stored, tune, update, volume, type Active } from './state';
import { Help, help, share, stepFreq, STEPS, stepSize } from './keys';
import { Waterfall } from './waterfall';
import { every } from './poll';

const MODES: Mode[] = ['am', 'sam', 'nfm', 'wfm', 'usb', 'lsb', 'cw'];

/** The most likely reason for silence, in plain words. */
function hint(): string | null {
  if (scan.value && !soundBlocked()) return scan.value.state === 'search' ? tr('scanSearch') : tr('scanHold');
  const m = meter.value, s = span.value, off = Math.abs(freq.value - s.center);
  if (!playing.value) return tr('h_audio');
  if (soundBlocked()) return tr('h_audio');
  if (off > s.full / 2) return tr('h_range');
  if (volume.value === 0) return tr('h_volume');
  if ((edge.value?.device.peak_dbfs ?? -99) > -1) return tr('h_overload');
  if (Math.abs(freq.value - 1090e6) < 1e6) return tr('h_adsb');
  if (m && !m.open && !digital.value) return tr(autoSquelch.value ? 'h_quiet' : 'h_squelch');
  if (off > s.usable / 2) return tr('h_edge');
  return null;
}

function Frequency() {
  const [edit, setEdit] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (edit) { input.current?.focus(); input.current?.select(); } }, [edit]);
  const apply = (s: string) => {
    const f = parseFreq(s);
    if (f !== null) tune(f);
    setEdit(false);
  };
  if (edit) {
    return <form class="freq" onSubmit={(e) => { e.preventDefault(); apply(input.current!.value); }}>
      <input ref={input} aria-label={tr('frequency')} inputMode="decimal" defaultValue={freqText(freq.value)} onBlur={() => setEdit(false)} onKeyDown={(e) => e.key === 'Escape' && setEdit(false)} />
    </form>;
  }
  const d = digits(freq.value), first = Math.min(6, [...d].findIndex((c) => c !== '0'));
  const turn = (i: number, dir: number) => tune(freq.value + dir * 10 ** (9 - i));
  return (
    <div class="freq digits" role="group" aria-label={tr('frequency')}>
      {[...d].map((c, i) => [
        i === 1 || i === 4 || i === 7 ? <i class={i <= first ? 'dim' : ''}>{i === 1 ? '' : '.'}</i> : null,
        <button class={i < first || first < 0 ? 'dim' : ''} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); turn(i, e.clientY < r.top + r.height / 2 ? 1 : -1); }}
          onWheel={(e) => turn(i, e.deltaY < 0 ? 1 : -1)} aria-label={`${c}, 10^${9 - i} Hz`}>{c}</button>,
      ])}
      <button class="link" data-edit aria-label={tr('tune')} onClick={() => setEdit(true)}>MHz ✎</button>
    </div>
  );
}

function Meter() {
  const m = meter.value;
  const level = m ? Math.max(0, Math.min(100, ((m.level + 120) / 110) * 100)) : 0;
  return (
    <div class="meter">
      <div class="bar" role="meter" aria-label={tr('level')} aria-valuemin={-120} aria-valuemax={-10} aria-valuenow={m?.level ?? -120}>
        <div style={{ width: `${level}%` }} class={m && !m.open ? 'closed' : ''} />
        {!autoSquelch.value && squelch.value !== null && <i style={{ left: `${((squelch.value + 120) / 110) * 100}%` }} />}
      </div>
      <span>{m ? `${m.level.toFixed(0)} dBFS` : '–'}</span>
      {m?.stereo && <span class="chip on">{tr('stereo')}</span>}
      {m?.ctcss && <span class="chip on">{tr('tone')} {m.ctcss.toFixed(1)} Hz</span>}
    </div>
  );
}

function Controls() {
  const m = mode.value;
  const width = pass.value[1] - pass.value[0];
  const dmr = m === 'nfm' && digitalOnly.value && voiceBand(freq.value);
  const limits: Record<Mode, [number, number]> = { am: [2000, 11000], sam: [2000, 11000], nfm: [5000, 22000], wfm: [60e3, 220e3], usb: [500, 5000], lsb: [500, 5000], cw: [50, 1000], dab: [0, 0], drm: [0, 0], rade: [0, 0] };
  const setWidth = (w: number) => {
    pass.value = m === 'usb' ? [150, 150 + w] : m === 'lsb' ? [-150 - w, -150] : [-w / 2, w / 2];
    update();
  };
  return (
    <section class="panel">
      <div class="modes" role="group" aria-label={tr('mode')}>{[...MODES, ...(m === 'drm' || m === 'rade' || freq.value < 30e6 ? ['drm', 'rade'] as Mode[] : []), ...(m === 'dab' || bandAt(freq.value)?.mode === 'dab' ? ['dab' as Mode] : [])].map((x) => <button key={x} aria-pressed={x === m && !(x === 'nfm' && dmr)} title={x === 'sam' ? tr('samHint') : undefined} onClick={() => setMode(x)}>{x.toUpperCase()}</button>)}{(m === 'nfm' || !isDigital(m)) && voiceBand(freq.value) && <button aria-pressed={dmr} title={tr('dmrHint')} onClick={() => setMode('nfm', true)}>DMR</button>}</div>
      {!isDigital(m) && <><label class="slider">{tr('width')}<input type="range" min={limits[m][0]} max={limits[m][1]} step={m === 'cw' ? 10 : m === 'wfm' ? 5000 : 100} value={width} onInput={(e) => setWidth(Number(e.currentTarget.value))} /><output>{width >= 1000 ? `${(width / 1000).toLocaleString(lang.value, { maximumFractionDigits: 1 })} kHz` : `${width} Hz`}</output></label>
      <label class={`slider ${m === 'wfm' ? '' : 'sq'}`}>{tr('squelch')}<input type="range" min={-121} max={-20} step={1} disabled={autoSquelch.value && m !== 'wfm'} value={squelch.value ?? -121} onInput={(e) => { const v = Number(e.currentTarget.value); squelch.value = v <= -121 ? null : v; update(); }} />{m !== 'wfm' && <button class="chip" aria-pressed={autoSquelch.value} aria-label={`${tr('squelch')}: ${tr('squelchAuto')}`} onClick={() => { autoSquelch.value = !autoSquelch.value; update(); }}>Auto</button>}<output>{autoSquelch.value && m !== 'wfm' ? tr('auto') : squelch.value === null ? tr('squelchOff') : `${squelch.value} dB`}</output></label></>}
      <Comfort />
      <label class="slider">{tr('stepSize')}<select value={stepSize.value} onChange={(e) => (stepSize.value = Number(e.currentTarget.value))}>{STEPS.map((x) => <option key={x} value={x}>{x ? (x < 1000 ? `${x} Hz` : `${(x / 1000).toLocaleString(lang.value)} kHz`) : tr('stepAuto')}</option>)}</select></label>
    </section>
  );
}

/** Noise reduction and what else makes listening easier. */
function Comfort() {
  if (mode.value === 'wfm' || isDigital(mode.value)) return null;
  const level = [0, 0.7, 1].indexOf(denoise.value);
  return (
    <div class="comfort">
      <div class="row"><span>{tr('denoise')}</span><div class="choice" role="group" aria-label={tr('denoise')}>{(['nrOff', 'nrLight', 'nrStrong'] as const).map((k, i) => <button key={k} aria-pressed={i === level} onClick={() => { denoise.value = [0, 0.7, 1][i]; update(); }}>{tr(k)}</button>)}</div></div>
      {mode.value !== 'nfm' && <div class="row"><span>{tr('remove_')}</span><div class="chips"><button class="chip" aria-pressed={blanker.value} title={tr('blankerHint')} onClick={() => { blanker.value = !blanker.value; update(); }}>{tr('blanker')}</button>{mode.value !== 'cw' && <button class="chip" aria-pressed={notch.value} title={tr('notchHint')} onClick={() => { notch.value = !notch.value; update(); }}>{tr('notch')}</button>}</div></div>}
    </div>
  );
}

/** Who talks on a digital channel. */
function talking(): string | null {
  const d = digital.value;
  if (!d) return null;
  const who = d.talks.map((t) => {
    const name = [t.person?.name ?? t.alias?.replace(t.call ?? '', '').trim(), t.person?.city].filter(Boolean).join(', ');
    return `${t.slot ? `TS${t.slot} ` : ''}${t.call ?? t.id ?? t.alias ?? '?'}${name ? ` (${name})` : ''}${t.target ? ` → ${t.group ? `${tr('talkgroup')} ` : ''}${t.target}` : ''}`;
  });
  return `${d.system}: ${who.length ? who.join(' · ') : tr('noVoice')}`;
}

const SIGNS: Record<string, Symbol> = { dab: 'disc', fm: 'radio', world: 'globe', ham: 'antenna', citizen: 'voice', data: 'satellite', emergency: 'alarm', all: 'beacon' };
/** From one end of the receiver to the other, step by step or straight to a part. */
function Everything({ min, max }: { min: number; max: number }) {
  const l = lang.value, s = span.value, low = s.center - s.usable / 2, high = s.center + s.usable / 2;
  // Both values in the unit of the larger one, short enough for a button.
  const range = (a: number, b: number) => { const u = b <= 1e6 ? 1e3 : 1e6, n = (v: number) => (v / u).toLocaleString(l, { maximumFractionDigits: u === 1e3 ? 1 : 2, useGrouping: false }); return `${n(a)} – ${n(b)} ${u === 1e3 ? 'kHz' : 'MHz'}`; };
  return <>
    <div class="along"><button aria-label={tr('allDown')} disabled={!s.full || s.center <= min} onClick={() => lookStep(-1)}>‹</button><output>{s.full ? range(Math.max(0, low), high) : '–'}</output><button aria-label={tr('allUp')} disabled={!s.full || s.center >= max} onClick={() => lookStep(1)}>›</button></div>
    <p class="muted">{tr('allHint')}</p>
    <div class="chips">{PARTS.filter((x) => x.to > min && x.from < max).map((x) => <button key={x.from} class="chip" disabled={!s.full} aria-pressed={s.center >= x.from && s.center < x.to} onClick={() => lookAround(lookAt(x, s.usable))}>{x.name[l]}<small>{range(Math.max(x.from, min), Math.min(x.to, max))}</small></button>)}</div>
  </>;
}
/** The RTTY decoder looks through 10 kHz at once, and is given the middle of it. */
const RTTY_MIDDLE = 5050;
let starting = 0;
/** Start a decoder once the receiver has arrived. Whoever may not do that still hears the signal. */
function startThere(id: string, f: number) {
  clearInterval(starting);
  if (!mayPan()) return;
  let left = 20;
  starting = window.setInterval(() => {
    if (!left-- || freq.value !== f) return clearInterval(starting);
    if (Math.abs(f + RTTY_MIDDLE - span.value.center) > span.value.usable / 2 - RTTY_MIDDLE) return;
    clearInterval(starting);
    void api('POST', '/decoders/run', { id, freq: f + RTTY_MIDDLE }).then(loadDecoders).catch((e) => say((e as Error).message));
  }, 500);
}
const digitalMode = stored<string>('digitalMode', 'ft8');
/** Digital modes of amateurs: first the mode, then the band. */
function Digital({ min, max }: { min: number; max: number }) {
  useEffect(() => void loadDecoders(), []);
  const list = decoders.value.decoders.filter((d) => d.available && d.enabled), modes = DIGITAL.filter((x) => list.some((d) => x.from.includes(d.id)));
  const now = modes.find((x) => x.id === digitalMode.value) ?? modes[0];
  if (!now) return null;
  const at = now.usual?.map((f) => [f, now.id] as const) ?? list.filter((d) => now.from.includes(d.id)).flatMap((d) => d.frequencies.map((f) => [f, d.id] as const));
  return <>
    <h3>{tr('hamDigital')}</h3>
    <div class="chips" role="group" aria-label={tr('hamDigital')}>{modes.map((x) => <button key={x.id} class="chip" aria-pressed={x === now} onClick={() => (digitalMode.value = x.id)}>{x.name}</button>)}</div>
    <p class="muted">{tr(now.id === 'psk31' ? 'hamPsk' : now.id === 'rtty' ? 'hamRtty' : 'hamAuto')}</p>
    <div class="chips">{at.filter(([f]) => f >= min && f <= max).sort((a, b) => a[0] - b[0]).map(([f, id]) => <button key={f} class="chip" aria-pressed={freq.value === f} onClick={() => { hear(f, dataMode(f, id)); if (id === 'rtty') startThere(id, f); }}>{metres(f)}<small>{freqText(f)}</small></button>)}</div>
    <p><button class="link" onClick={() => showMessages(list.find((d) => d.id === now.from[0])?.category ?? 'spot', now.from.length === 1 ? now.from[0] : '')}>{tr('hamShow')} {now.name}</button></p>
  </>;
}
function Presets() {
  const [open, setOpen] = useState<string | null>(null);
  const l = lang.value, i = edge.value?.device.info, [min, max] = i && i.freq_max > i.freq_min ? [i.freq_min, i.freq_max] : [0, Infinity];
  return (
    <section class="panel presets">
      <h2>{tr('whatToHear')}</h2>
      <div class="cards">{PRESETS.filter((g) => g.id !== 'all' || mayPan()).map((g) => (
        <div key={g.id} class={`card ${g.id} ${open === g.id ? 'open' : ''}`}>
          <button class="head" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}><Icon of={SIGNS[g.id] ?? 'radio'} /><b>{g.title[l]}</b><small>{g.hint[l]}</small></button>
          {open === g.id && g.id === 'dab' ? <Stations /> : open === g.id && g.id === 'fm' ? <FmStations /> : open === g.id && g.id === 'data' ? <Catalogue /> : open === g.id && g.id === 'all' ? <Everything min={min} max={max} /> : open === g.id && <div class="chips">{g.presets.filter((p) => p.freq >= min && p.freq <= max).map((p) => <button key={p.name.en} class="chip" aria-pressed={freq.value === p.freq} onClick={() => hear(p.freq, p.mode)}>{p.name[l]}<small>{freqText(p.freq)}</small></button>)}</div>}
          {open === g.id && g.id === 'ham' && <Digital min={min} max={max} />}
        </div>))}
      </div>
    </section>
  );
}

interface Entry { key: string; freq: number; mode: Mode; title: string; detail: string; snr: number; active: boolean; tip: string }
/** Keys in the order on screen. An entry keeps its place for as long as it exists, so nothing jumps. */
let places: (string | null)[] = [], placesFor = 0;
const shown = new Map<string, Entry>();

function entries(): Entry[] {
  const now = serverNow(), out = new Map<string, Entry>();
  const running = decoders.value.active.filter((d) => !d.paused && d.high - d.low < 5000);
  // Everything inside the range of a narrow decoder is one entry with a certain name.
  for (const d of running) {
    const inside = signals.value.filter((s) => s.center > d.low && s.center < d.high), fresh = d.last_event !== null && now - d.last_event < 90_000;
    if (!fresh && !inside.length) continue;
    out.set(`d${d.decoder}${d.freq}`, {
      key: `d${d.decoder}${d.freq}`, freq: d.freq, mode: bandAt(d.freq)?.mode === 'nfm' ? 'nfm' : 'usb', title: decoderName(d), snr: Math.max(20, ...inside.map((s) => s.snr)), active: fresh || inside.some((s) => s.active),
      detail: fresh ? tr('decoded') : `${decoderName(d)}?`, tip: fresh ? tr('tipDecoded') : tr('tipRange'),
    });
  }
  for (const s of signals.value) {
    if (isSpur(s) || running.some((d) => s.center > d.low && s.center < d.high)) continue;
    const g = identify(s), key = `s${s.id}`, old = shown.get(key);
    // Text that was read from this very signal says more than its shape.
    const heard = events.value.find((e) => (e.decoder === 'cw' || e.decoder === 'rtty' || e.decoder === 'rtty-hunt') && e.valid && now - e.time < 180_000 && e.freq != null && e.freq > s.low - 250 && e.freq < s.high + 250);
    if (heard) {
      out.set(key, { key, freq: heard.freq!, mode: heard.decoder === 'cw' ? 'cw' : 'usb', title: `${heard.decoder.toUpperCase()} ${heard.source ?? ''}`, detail: tr('decoded'), snr: s.snr, active: s.active, tip: heard.text });
      continue;
    }
    // Small drifts of the measurement must not change the number on screen.
    const f = old && old.mode === g.mode && Math.abs(old.freq - g.freq) < Math.max(200, g.width / 4) ? old.freq : g.freq;
    const known = g.kind === 'broadcast' ? radioAt(f)?.name || programsAt(f)[0]?.station : markerAt(f)?.label;
    out.set(key, {
      key, freq: f, mode: g.mode, title: known || tr(`k_${g.kind}`), snr: s.snr, active: s.active, detail: g.width >= 1000 ? `${(g.width / 1000).toLocaleString(lang.value, { maximumFractionDigits: g.width < 10e3 ? 1 : 0 })} kHz` : `${Math.round(g.width / 10) * 10} Hz`,
      tip: g.kind === 'broadcast' || g.kind === 'fm' ? g.band!.name[lang.value] : tr('tipGuess'),
    });
  }
  return [...out.values()];
}

function Signals() {
  const max = 24, all = new Map(entries().map((e) => [e.key, e]));
  if (placesFor !== span.value.center) { places = []; placesFor = span.value.center; shown.clear(); }
  places = places.map((k) => (k && all.has(k) ? k : null)).slice(0, max);
  for (const e of [...all.values()].filter((e) => e.active && !places.includes(e.key)).sort((a, b) => b.snr - a.snr)) {
    const free = places.indexOf(null);
    if (free >= 0) places[free] = e.key;
    else if (places.length < max) places.push(e.key);
    else break;
  }
  while (places.length && places[places.length - 1] === null) places.pop();
  shown.clear();
  const list = places.map((k) => (k ? all.get(k)! : null));
  list.forEach((e) => e && shown.set(e.key, e));
  const resort = () => { places = list.filter((e) => e).sort((a, b) => a!.freq - b!.freq).map((e) => e!.key); signals.value = [...signals.value]; };
  return (
    <section class="panel">
      <div class="title"><h2>{tr('signalsNow')}</h2>{list.length > 2 && <button class="link" onClick={resort}>{tr('sortFreq')}</button>}</div>
      {list.length ? <div class="signals">{list.map((e, i) => (e
        ? <button key={i} class={`chip ${e.active ? '' : 'gone'}`} title={e.tip} aria-pressed={e.freq === freq.value} onClick={() => hear(e.freq, e.mode)}>
          <b>{freqText(e.freq)}</b><small>{e.title}</small><small>{e.active ? `${e.detail} · ${e.snr.toFixed(0)} dB` : tr('pausing')}</small></button>
        : <span key={i} class="chip empty" aria-hidden="true" />))}</div>
        : <p class="muted">{tr('noSignals')}</p>}
      {ripple.value && <p class="ripple" role="status"><b>{tr('ripple')} {ripple.value.db.toFixed(0)} dB{ripple.value.every ? `, ${tr('rippleEvery')} ${(ripple.value.every / 1000).toFixed(0)} kHz` : ''}</b><br />{tr('rippleHint')}</p>}
    </section>
  );
}

/** Weather charts are known by the middle of their channel, 1.9 kHz above the dial. */
const channel = (a: Active) => a.freq + (a.decoder === 'fax' ? 1900 : 0);
/** What is being decoded, with the option to step in. */
function Decoding() {
  const { decoders: list, active } = decoders.value, can = info.value?.user?.role !== 'guest', [busy, setBusy] = useState('');
  const act = async (what: 'run' | 'stop', id: string, f: number) => {
    setBusy(id);
    try { await api('POST', `/decoders/${what}`, { id, freq: f }); } catch (e) { say((e as Error).message); }
    // The process needs a moment to start or end.
    setTimeout(() => void loadDecoders().then(() => setBusy('')), 400);
  };
  const usable = list.filter((d) => d.available && d.enabled && d.parser !== 'none');
  const groups = [...new Set(usable.map((d) => d.category))].map((c) => [c, usable.filter((d) => d.category === c).sort((a, b) => decoderName(a).localeCompare(decoderName(b)))] as const);
  const state = (a: Active) => (a.paused ? tr('paused') : a.error ? a.error : a.events ? `${a.events} ${tr('received')}, ${tr('lastOne')} ${a.last_event ? ago(a.last_event) : '–'}` : tr('waiting'));
  return (
    <section class="panel decoding">
      <h2>{tr('decoding')}</h2>
      {active.length ? <ul class="plain">{active.map((a) => {
        const fresh = !a.paused && a.last_event !== null && serverNow() - a.last_event < 60_000;
        return (
          <li key={`${a.decoder}${a.freq}`} class={a.paused ? 'off' : ''}>
            <i class={`lamp ${fresh ? 'on' : ''} ${a.error ? 'bad' : ''}`} />
            <div><b>{decoderName(a)}</b><Info id={a.decoder} name={decoderName(a)} /> <button class="link" onClick={() => hear(a.decoder === 'cw' ? freq.value : a.freq, dataMode(a.freq, a.decoder))}>{a.high - a.low > 8000 && a.high - a.low < 100e3 ? `${freqText(a.low)} – ${freqText(a.high)}` : freqText(channel(a))}</button>
              <small class="muted">{state(a)}</small>{a.last_text && <small class="heard">{a.last_text}</small>}</div>
            {can && (admin.value || a.manual) && <button class="link" disabled={busy === a.decoder} onClick={() => void act(a.paused ? 'run' : 'stop', a.decoder, a.paused && list.find((d) => d.id === a.decoder && (d as any).wide) ? (a.low + a.high) / 2 : a.freq)}>{a.paused ? tr('resume') : a.manual ? tr('end') : tr('pause')}</button>}
          </li>);
      })}</ul> : <p class="muted">{tr('noDecoders')}</p>}
      {can && usable.length > 0 && <details class="more"><summary>{tr('moreDecoders')}</summary>
        <p class="muted">{tr('decodeHere')} {freqText(freq.value)}</p>
        {Math.abs(freq.value - span.value.center) > span.value.usable / 2 ? <p class="muted">{tr('decodeRange')}</p> : groups.map(([c, v]) => <div key={c}><h3>{category(c)}</h3><div class="chips">{v.map((d) => <button key={d.id} class="chip" disabled={busy === d.id} onClick={() => void act('run', d.id, freq.value)}>{decoderName(d)}</button>)}</div></div>)}
      </details>}
    </section>
  );
}

export function Listen() {
  const [, again] = useState(0);
  // Sound state and relative times change without a signal.
  useEffect(() => { const t = setInterval(() => again((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { void loadDecoders(); const t = every(2500, loadDecoders); return () => t(); }, []);
  useSchedule();
  useStations();
  const band = bandAt(freq.value), h = hint();
  const since = recordingSince.value;
  return (
    <div class="listen pro">
      <div class="tuner">
        <div class="dial">
          <button class="step" aria-label={`${tr('step')} −`} onClick={() => stepFreq(-1)}>‹</button>
          <div class="center"><Frequency /><div class="band">{digital.value ? digital.value.system : isDigital(mode.value) && dabName() ? dabName() : radioAt(freq.value)?.name || markerAt(freq.value)?.label || band?.name[lang.value] || ' '}</div></div>
          <button class="step" aria-label={`${tr('step')} +`} onClick={() => stepFreq(1)}>›</button>
        </div>
        <div class="sound">
          <button class={playing.value ? 'playing' : 'primary'} onClick={() => (playing.value ? (soundBlocked() ? play() : stop()) : play())}>{playing.value && !soundBlocked() ? `■ ${tr('stop')}` : `▶ ${tr('play')}`}</button>
          <input type="range" min={0} max={1} step={0.01} value={volume.value} aria-label={tr('volume')} onInput={(e) => setVolume(Number(e.currentTarget.value))} />
        </div>
        <div class="tools">
          <button class={`chip ${since ? 'rec' : ''}`} aria-pressed={!!since} title={tr('recordHint')} onClick={() => record(!since)}>● {since ? new Date(Date.now() - since).toISOString().slice(14, 19) : tr('record')}</button>
          <button class="chip" onClick={() => void share()}>{tr('share')}</button>
          <button class="chip wide" onClick={() => (help.value = true)}>{tr('shortcuts')}</button>
        </div>
        <Meter />
        <p class="hint">{talking() ?? h ?? (isDigital(mode.value) ? dab.value?.text || (playing.value && !dab.value?.services.length ? tr(waitText()) : null) : nowPlaying() || markerAt(freq.value)?.note) ?? ' '}</p>
      </div>
      <Waterfall />
      <Arriving />
      <Side />
      <Help />
    </div>
  );
}

/** The column beside the waterfall, sorted into tabs. */
type Tab = 'start' | 'signals' | 'decode' | 'news' | 'receive';
const tab = stored<Tab>('tab', 'start');
const TABS: [Tab, Symbol][] = [['start', 'radio'], ['signals', 'antenna'], ['decode', 'pager'], ['news', 'picture'], ['receive', 'voice']];
function Side() {
  const s = scan.value, jumping = !!s && s.windows > 1, tabs = TABS;
  const now = tabs.some(([t]) => t === tab.value) ? tab.value : 'start';
  const count: Partial<Record<Tab, number>> = { decode: decoders.value.active.filter((a) => !a.paused).length };
  const body = useRef<HTMLDivElement>(null);
  return (
    <div class="side">
      <div class="tabbar" role="tablist">{tabs.map(([t]) => (
        <button key={t} role="tab" aria-selected={now === t} onClick={() => { tab.value = t; body.current?.scrollTo(0, 0); }}>
          {tr(`t_${t}` as Key)}{t === 'start' && s ? <i class="lamp on" /> : count[t] ? <small>{count[t]}</small> : null}</button>))}</div>
      {s && now !== 'start' && <div class="panel strip" role="status"><span>{s.freq !== null ? <b>{tr('scanOn')} {freqText(s.freq)}</b> : tr('scanSearch')}</span>
        {s.freq !== null && <><button class="chip" onClick={() => skipScan(false)}>{tr('scanNext')}</button><button class="chip" onClick={stayHere}>{tr('scanStay')}</button></>}<button class="chip" onClick={stop}>■</button></div>}
      <div class="tabbody" ref={body} role="tabpanel">
        {now === 'start' && <><Block /><About full /><Presets /><Scanner /></>}
        {now === 'receive' && <><Controls /><Receiver /></>}
        {/* These change with every move of the receiver and would only flicker while a scan jumps between bands. */}
        {now === 'signals' && (jumping ? <p class="muted">{tr('scanSearch')}</p> : <><Signals /><WhoIsHere /></>)}
        {now === 'decode' && (jumping ? <p class="muted">{tr('scanSearch')}</p> : <Decoding />)}
        {now === 'news' && <section class="panel">
          <div class="title"><h2>{tr('live')}</h2><a href={href('results', 'messages')}>{tr('allMessages')}</a></div>
          {events.value.length ? <ul class="events">{mixed(events.value, 60, 15).map((e) => <EventRow key={e.id} e={e} />)}</ul> : <p class="muted">{tr('nothingYet')}</p>}
        </section>}
      </div>
    </div>
  );
}
