import { useEffect, useState } from 'preact/hooks';
import { Features } from './features';
import { Check } from './check';
import { Feed, type Fr24 } from './feed';
import { Interference } from './interference';
import { Coverage } from './probe';
import { bandAt } from './bands';
import { HUE } from './events';
import { ago, freqText, parseFreq } from './format';
import { category, decoderName, lang, setLang, tr } from './i18n';
import { shortcuts } from './keys';
import { rulesChanged } from './keep';
import { antennaName, gainName, Receiver } from './receiver';
import { ShareMesh, type Share } from './network';
import { Receivers, type Extra } from './receivers';
import { api, codec, disconnect, edge, freq, info, playing, play, pro, refresh, say, theme, type Active, type DecoderInfo, type Tuning, visitor } from './state';
import { GROUNDS, ground, offline } from './basemap';
import { OfflineMap } from './offline';
import { every } from './poll';

/** Same list as in the hub: only stored when the administrator asks for it. */
const NOT_STORED = ['aircraft', 'ship', 'sensor', 'pager', 'other', 'radio'];
interface Rule { name?: string; from: number; to: number; tuning: Tuning }
interface Antenna { port: string; name: string; setup: string; from: number; to: number }
/** Narrower than this a rule is meant for one channel, not a band. */
const CHANNEL = 100e3;
interface AlertRule { name: string; category: string | null; text: string | null; chat: boolean; within_km: number | null }
interface Broker { host: string; port: number | null; user: string; password: string; topic: string; all: boolean }
interface Station { mesh_share: Share; share_aircraft: boolean; trail_days: number; fr24: Fr24; alerts: AlertRule[]; mqtt: Broker; backups: number; name: string; lat: number | null; lon: number | null; guests: boolean; auto_decode: boolean; keep: Record<string, number>; keep_default: number; public_name: string; rules: Rule[]; antennas: Antenna[]; disabled: string[]; enabled_other: string[]; lookup: boolean; schedules: boolean; repeaters: boolean; mesh_channels: { name: string; key: string }[]; propagation: boolean; satellites: boolean; receivers: Extra[] }

function Display() {
  return (
    <section class="panel">
      <h2>{tr('display')}</h2>
      <div class="grid">
        <label>{tr('language')}<select value={lang.value} onChange={(e) => setLang(e.currentTarget.value as 'en')}><option value="en">English</option><option value="de">Deutsch</option></select></label>
        {!visitor.value && <label>{tr('view')}<select value={pro.value ? 'pro' : 'easy'} onChange={(e) => (pro.value = e.currentTarget.value === 'pro')}><option value="easy">{tr('easy')}</option><option value="pro">{tr('pro')}</option></select></label>}
        <label>{tr('theme')}<select value={theme.value} onChange={(e) => (theme.value = e.currentTarget.value as 'system')}><option value="system">{tr('system')}</option><option value="dark">{tr('dark')}</option><option value="light">{tr('light')}</option></select></label>
        {pro.value && <label>{tr('audioCodec')}<select value={codec.value} onChange={(e) => { codec.value = e.currentTarget.value as 'opus'; if (playing.value) play(); }}><option value="opus">{tr('codecOpus')}</option><option value="pcm">{tr('codecPcm')}</option></select></label>}
      </div>
      {visitor.value ? null : !pro.value ? <p class="muted">{tr('moreInPro')}</p> : <>
      <div class="grid"><label>{tr('grTitle')}<select value={ground.value} onChange={(e) => (ground.value = e.currentTarget.value as 'grey')}>{GROUNDS.map(([g, name]) => <option key={g} value={g} disabled={g === 'offline' && !offline.value.area}>{tr(name)}</option>)}</select></label></div>
      <p class="muted">{tr('grHint')}</p>
      <label class="check"><input type="checkbox" checked={shortcuts.value} onChange={(e) => (shortcuts.value = e.currentTarget.checked)} />{tr('shortcutsOn')}</label></>}
    </section>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString(lang.value, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function Users() {
  const [list, setList] = useState<{ id: number; name: string; role: string; signed_in: number | null; seen: number | null; online: number }[]>([]);
  const load = () => api('GET', '/users').then(setList).catch((e) => say(e.message));
  useEffect(() => void load(), []);
  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    const f = e.currentTarget as HTMLFormElement;
    try { await api('POST', '/users', Object.fromEntries(new FormData(f))); f.reset(); await load(); } catch (x) { say((x as Error).message); }
  };
  return (
    <section class="panel">
      <h2>{tr('users')}</h2>
      <ul class="plain">{list.map((u) => <li key={u.id}><span>{u.name} <small class="muted">{tr(u.role === 'admin' ? 'admin' : 'listener')}</small><br />
        <small class={u.online ? 'good' : 'muted'}>{u.online ? tr('onlineNow') : u.seen ? `${tr('lastSeen')} ${when(u.seen)}` : tr('neverSeen')}{u.signed_in ? ` · ${tr('lastSignIn')} ${when(u.signed_in)}` : ''}</small></span>{u.id !== info.value?.user?.id && <button class="link" onClick={() => void api('DELETE', `/users/${u.id}`).then(load).catch((e) => say(e.message))}>{tr('remove')}</button>}</li>)}</ul>
      <form class="grid" onSubmit={add}>
        <label>{tr('name')}<input name="name" required autocomplete="off" autocapitalize="none" /></label>
        <label>{tr('password')}<input name="password" type="password" minLength={8} required autocomplete="new-password" /></label>
        <label>{tr('view')}<select name="role"><option value="listener">{tr('listener')}</option><option value="admin">{tr('admin')}</option></select></label>
        <button>{tr('add')}</button>
      </form>
    </section>
  );
}

function StationSettings({ part }: { part: Part }) {
  const [s, set] = useState<Station | null>(null);
  const [dec, setDec] = useState<{ decoders: DecoderInfo[]; active: Active[] }>({ decoders: [], active: [] });
  const loadDec = () => api('GET', '/decoders').then(setDec).catch(() => {});
  useEffect(() => { void api<Station>('GET', '/settings').then(set).catch((e) => say(e.message)); }, [rulesChanged.value]);
  useEffect(() => {
    void loadDec();
    const t = every(3000, loadDec);
    return () => t();
  }, []);
  if (!s) return <p class="muted">{tr('loading')}</p>;
  const save = async (n: Station) => {
    set(n);
    try { await api('PUT', '/settings', n); say(tr('saved')); void refresh(); void loadDec(); } catch (e) { say((e as Error).message); }
  };
  const toggle = (d: DecoderInfo, on: boolean) => {
    const key = d.class === 'other' ? 'enabled_other' : 'disabled';
    const add = d.class === 'other' ? on : !on;
    void save({ ...s, [key]: add ? [...new Set([...s[key], d.id])] : s[key].filter((x) => x !== d.id) });
  };
  const row = (d: DecoderInfo) => {
    const a = dec.active.filter((x) => x.decoder === d.id), bad = a.find((x) => x.error);
    return (
      <li key={d.id}><label class="check"><input type="checkbox" disabled={!d.available} checked={d.enabled && d.available} onChange={(e) => toggle(d, e.currentTarget.checked)} />
        <span><b>{decoderName(d)}</b> <small class="muted">{!d.available ? tr('notInstalled') : a.length ? `${a.map((x) => freqText(x.freq)).join(', ')} · ${a.reduce((n, x) => n + x.events, 0)}` : ''}</small>{bad && <small class="bad"> {bad.error}</small>}</span></label></li>);
  };
  const number = (v: string) => { const n = Number(v.replace(',', '.')); return v.trim() === '' || !Number.isFinite(n) ? null : n; };
  const band = bandAt(freq.value), t = edge.value?.device.tuning;
  const storeRule = (e: SubmitEvent) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement), from = parseFreq(String(f.get('from'))), to = parseFreq(String(f.get('to')));
    if (from === null || to === null || !t) return;
    const { center: _, antenna, ...rest } = t;
    // Without the tick the antenna comes from the list of antennas.
    const tuning = f.get('antenna') || !s.antennas?.length ? { ...rest, antenna } : rest;
    void save({ ...s, rules: [...s.rules.filter((r) => r.from !== from || r.to !== to), { name: String(f.get('name') ?? '').trim(), from, to, tuning }].sort((a, b) => a.from - b.from) });
  };
  const antennas = s.antennas ?? [], ports = edge.value?.device.info.antennas ?? [];
  const setAntenna = (i: number, a: Partial<Antenna>) => void save({ ...s, antennas: antennas.map((x, k) => (k === i ? { ...x, ...a } : x)) });
  const chosen = (f: number) => antennas.filter((a) => a.port && f >= a.from && f <= a.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0];
  const rule = (r: Rule) => {
    const a = r.tuning.antenna ? antennaName(r.tuning.antenna) : chosen((r.from + r.to) / 2) ? `${tr('antennaByRange')}: ${chosen((r.from + r.to) / 2)!.name || antennaName(chosen((r.from + r.to) / 2)!.port)}` : null;
    return <li key={`${r.from}-${r.to}`}><span>{r.name ? <b>{r.name} </b> : null}{freqText(r.from)} – {freqText(r.to)}<br /><small class="muted">{[a, r.tuning.rate && `${(r.tuning.rate / 1e6).toLocaleString(lang.value)} MS/s`, r.tuning.agc ? tr('agc') : r.tuning.agc === false ? tr('agcOff') : null, ...(r.tuning.gains ?? []).map((g) => `${gainName(g[0])} ${g[1]}`), ...(r.tuning.options ?? []).filter((o) => o[1] === 'true' && o[0].includes('notch')).map((o) => tr(o[0] === 'rfnotch_ctrl' ? 'notchFm' : 'notchDab'))].filter(Boolean).join(' · ')}</small></span><button class="link" onClick={() => void save({ ...s, rules: s.rules.filter((x) => x !== r) })}>{tr('remove')}</button></li>;
  };
  return (
    <>
      {part === 'station' && <><section class="panel">
        <h2>{tr('station')}</h2>
        <div class="grid">
          <label>{tr('name')}<input value={s.name} onChange={(e) => void save({ ...s, name: e.currentTarget.value })} /></label>
          <label>{tr('publicName')}<input value={s.public_name ?? ''} maxLength={60} placeholder={s.name} onChange={(e) => void save({ ...s, public_name: e.currentTarget.value })} /></label>
          <label>{tr('latitude')}<input inputMode="decimal" value={s.lat == null ? '' : +s.lat.toFixed(5)} onChange={(e) => void save({ ...s, lat: number(e.currentTarget.value) })} /></label>
          <label>{tr('longitude')}<input inputMode="decimal" value={s.lon == null ? '' : +s.lon.toFixed(5)} onChange={(e) => void save({ ...s, lon: number(e.currentTarget.value) })} /></label>
        </div>
        <label class="check"><input type="checkbox" checked={s.guests} onChange={(e) => void save({ ...s, guests: e.currentTarget.checked })} />{tr('guests')}</label>
      </section>
      <section class="panel">
        <h2>{tr('online')}</h2>
        <p class="muted">{tr('onlineHint')}</p>
        {(['lookup', 'schedules', 'repeaters', 'propagation', 'satellites'] as const).map((k) => <label key={k} class="check"><input type="checkbox" checked={s[k]} onChange={(e) => void save({ ...s, [k]: e.currentTarget.checked })} /><span>{tr(k === 'satellites' ? 'orbitsOnline' : k)}</span></label>)}
      </section>
      </>}
      {part === 'decoders' && <section class="panel">
        <h2>{tr('decoders')}</h2>
        <label class="check"><input type="checkbox" checked={s.auto_decode} onChange={(e) => void save({ ...s, auto_decode: e.currentTarget.checked })} />{tr('autoDecode')}</label>
        <ul class="plain two">{dec.decoders.filter((d) => d.class !== 'other').map(row)}</ul>
        <h3>{tr('classOther')}</h3>
        <p class="muted">{tr('legal')}</p>
        <ul class="plain two">{dec.decoders.filter((d) => d.class === 'other').map(row)}</ul>
      </section>}
      {part === 'decoders' && <Features />}
      {part === 'decoders' && <ShareMesh of={s.mesh_share} save={(mesh_share) => save({ ...s, mesh_share })} />}
      {part === 'decoders' && <section class="panel">
        <h2>{tr('meshChannels')}</h2>
        <p class="muted">{tr('meshChannelsHint')}</p>
        <ul class="plain">{s.mesh_channels.map((c) => <li key={c.name}><span>{c.name} <small class="muted">{c.key ? '••••' : ''}</small></span><button class="link" onClick={() => void save({ ...s, mesh_channels: s.mesh_channels.filter((x) => x !== c) })}>{tr('remove')}</button></li>)}</ul>
        <form class="inline" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget as HTMLFormElement, d = new FormData(f), name = String(d.get('name')).trim(); void save({ ...s, mesh_channels: [...s.mesh_channels.filter((c) => c.name !== name), { name, key: String(d.get('key')).trim() }] }); f.reset(); }}>
          <input name="name" required maxLength={40} placeholder={tr('channelName')} aria-label={tr('channelName')} /><input name="key" maxLength={100} autocomplete="off" placeholder={tr('channelKey')} aria-label={tr('channelKey')} /><button>{tr('add')}</button>
        </form>
      </section>}
      {part === 'device' && <section class="panel antennas">
        <h2>{tr('antennas')}</h2>
        <p class="muted">{tr('antennasHint')}</p>
        {antennas.map((a, i) => <fieldset key={i} class="grid">
          <label>{tr('input')}<select value={a.port} onChange={(e) => setAntenna(i, { port: e.currentTarget.value })}>{[...new Set([...ports, a.port])].filter(Boolean).map((p) => <option key={p} value={p}>{antennaName(p)}</option>)}</select></label>
          <label>{tr('name')}<input value={a.name} maxLength={60} onChange={(e) => setAntenna(i, { name: e.currentTarget.value })} /></label>
          <label>{tr('from')}<input value={a.from || a.to ? freqText(a.from) : ''} placeholder={tr('anyRange')} onChange={(e) => { const t = e.currentTarget.value.trim(), v = t ? parseFreq(t) : 0; if (v !== null) setAntenna(i, { from: v }); }} /></label>
          <label>{tr('to')}<input value={a.from || a.to ? freqText(a.to) : ''} placeholder={tr('anyRange')} onChange={(e) => { const t = e.currentTarget.value.trim(), v = t ? parseFreq(t) : 0; if (v !== null) setAntenna(i, { to: v }); }} /></label>
          <label class="full">{tr('antennaSetup')}<textarea rows={2} maxLength={500} value={a.setup} placeholder={tr('antennaSetupHint')} onChange={(e) => setAntenna(i, { setup: e.currentTarget.value })} /></label>
          <button type="button" class="link" onClick={() => void save({ ...s, antennas: antennas.filter((_, k) => k !== i) })}>{tr('remove')}</button>
        </fieldset>)}
        <button class="chip" onClick={() => void save({ ...s, antennas: [...antennas, { port: t?.antenna ?? ports[0] ?? '', name: '', setup: '', from: band?.from ?? 0, to: band?.to ?? 0 }] })}>+ {tr('addAntenna')}</button>
      </section>}
      {part === 'device' && <Receivers list={s.receivers ?? []} decoders={dec.decoders} save={(receivers) => save({ ...s, receivers })} />}
      {part === 'device' && <Interference />}
      {part === 'device' && <Coverage s={s} save={save} />}
      {part === 'device' && <details class="panel">
        <summary><h2>{tr('rules')}</h2></summary>
        <p class="muted">{tr('rulesHint')}</p>
        <h3>{tr('rulesBands')}</h3>
        <ul class="plain">{s.rules.filter((r) => r.to - r.from > CHANNEL).map(rule)}</ul>
        <h3>{tr('rulesChannels')}</h3>
        <p class="muted">{tr('rulesChannelsHint')}</p>
        <ul class="plain">{s.rules.filter((r) => r.to - r.from <= CHANNEL).map(rule)}</ul>
        <form class="grid" onSubmit={storeRule}>
          <label>{tr('ruleName')}<input name="name" maxLength={60} /></label>
          <label>{tr('from')}<input name="from" required key={`a${band?.from}`} defaultValue={band ? freqText(band.from) : ''} /></label>
          <label>{tr('to')}<input name="to" required key={`b${band?.to}`} defaultValue={band ? freqText(band.to) : ''} /></label>
          {antennas.length > 0 && <label class="check"><input type="checkbox" name="antenna" value="1" />{tr('ruleWithAntenna')}</label>}
          <button>{tr('storeRule')} …</button>
        </form>
      </details>}
      {part === 'alerts' && <Alerts s={s} save={save} />}
      {part === 'alerts' && <Feed s={s} save={(n) => save({ ...s, ...n })} reload={() => void api('GET', '/settings').then(set).catch(() => {})} />}
      {part === 'storage' && <Backups s={s} save={save} />}
      {part === 'storage' && <OfflineMap />}
      {part === 'storage' && <section class="panel">
        <h2>{tr('storage')}</h2>
        <p class="muted">{tr('keepHint')}</p>
        <div class="grid">{Object.keys(HUE).map((c) => <label key={c}>{category(c)}<input type="number" min={0} max={3650} value={s.keep[c] ?? (NOT_STORED.includes(c) ? 0 : Math.max(s.keep_default, c === 'picture' || c === 'weather' || c === 'mesh' ? 730 : 0))} onChange={(e) => void save({ ...s, keep: { ...s.keep, [c]: Math.max(0, Math.round(Number(e.currentTarget.value) || 0)) } })} /></label>)}</div>
        <div class="grid"><label>{tr('trailDays')}<input type="number" min={0} max={31} value={s.trail_days} onChange={(e) => void save({ ...s, trail_days: Math.max(0, Math.min(31, Math.round(Number(e.currentTarget.value) || 0))) })} /><small class="muted">{tr('trailHint')}</small></label></div>
      </section>}
    </>
  );
}

function Alerts({ s, save }: { s: Station; save: (n: Station) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null), [, again] = useState(0);
  useEffect(() => { const load = () => api('GET', '/backups').then((v) => setError(v.mqtt_error)).catch(() => {}); void load(); const t = every(5000, load); return () => t(); }, []);
  const add = (e: SubmitEvent) => {
    e.preventDefault();
    const f = e.currentTarget as HTMLFormElement, d = new FormData(f), v = (k: string) => String(d.get(k) ?? '').trim(), km = Number(v('km').replace(',', '.'));
    const r: AlertRule = { name: v('name'), category: v('category') || null, text: v('text') || null, chat: d.has('chat'), within_km: km > 0 ? km : null };
    if (!r.category && !r.text && !r.chat && !r.within_km) return say(tr('alertEmpty'));
    void save({ ...s, alerts: [...s.alerts.filter((x) => x.name !== r.name), r] });
    f.reset();
  };
  const mqtt = (e: SubmitEvent) => {
    e.preventDefault();
    const d = new FormData(e.currentTarget as HTMLFormElement), v = (k: string) => String(d.get(k) ?? '').trim();
    void save({ ...s, mqtt: { host: v('host'), port: Number(v('port')) || null, user: v('user'), password: String(d.get('password') ?? ''), topic: v('topic'), all: d.has('all') } });
  };
  return (
    <>
      <section class="panel">
        <h2>{tr('s_alerts')}</h2>
        <p class="muted">{tr('alertHint')}</p>
        <ul class="plain">{s.alerts.map((r) => <li key={r.name}><span><b>{r.name}</b> <small class="muted">{[r.category && category(r.category), r.text && `„${r.text}“`, r.chat && tr('alertChat'), r.within_km && `≤ ${r.within_km} km`].filter(Boolean).join(' · ')}</small></span><button class="link" onClick={() => void save({ ...s, alerts: s.alerts.filter((x) => x !== r) })}>{tr('remove')}</button></li>)}</ul>
        <form class="grid" onSubmit={add}>
          <label>{tr('name')}<input name="name" required maxLength={40} /></label>
          <label>{tr('kind')}<select name="category"><option value="">{tr('all')}</option>{Object.keys(HUE).map((c) => <option key={c} value={c}>{category(c)}</option>)}</select></label>
          <label>{tr('alertText')}<input name="text" maxLength={80} /></label>
          <label>{tr('alertNear')}<input name="km" inputMode="decimal" /></label>
          <label class="check"><input type="checkbox" name="chat" />{tr('alertChat')}</label>
          <button>{tr('add')}</button>
        </form>
        {window.isSecureContext && 'Notification' in window && Notification.permission === 'default' && <button onClick={() => void Notification.requestPermission().then(() => again((x) => x + 1))}>{tr('alertBrowser')}</button>}
      </section>
      <section class="panel">
        <h2>MQTT</h2>
        <p class="muted">{tr('mqttHint')}</p>
        {s.mqtt.host && <p class={error ? 'bad' : 'muted'}>{error ?? tr('mqttFine')}</p>}
        <form class="grid" onSubmit={mqtt}>
          <label>{tr('mqttHost')}<input name="host" defaultValue={s.mqtt.host} autocapitalize="none" /></label>
          <label>{tr('mqttPort')}<input name="port" inputMode="numeric" placeholder="1883" defaultValue={s.mqtt.port ?? ''} /></label>
          <label>{tr('mqttUser')}<input name="user" autocomplete="off" autocapitalize="none" defaultValue={s.mqtt.user} /></label>
          <label>{tr('password')}<input name="password" type="password" autocomplete="off" defaultValue={s.mqtt.password} /></label>
          <label>{tr('mqttTopic')}<input name="topic" placeholder="sdrdeck" autocapitalize="none" defaultValue={s.mqtt.topic} /></label>
          <label class="check"><input type="checkbox" name="all" defaultChecked={s.mqtt.all} />{tr('mqttAll')}</label>
          <button>{tr('save')}</button>
        </form>
      </section>
    </>
  );
}
function Backups({ s, save }: { s: Station; save: (n: Station) => Promise<void> }) {
  const [list, setList] = useState<{ name: string; time: number; bytes: number }[]>([]), [busy, setBusy] = useState(false);
  const load = () => api('GET', '/backups').then((v) => setList(v.backups)).catch(() => {});
  useEffect(() => void load(), []);
  const make = async () => { setBusy(true); try { await api('POST', '/backups'); await load(); } catch (e) { say((e as Error).message); } setBusy(false); };
  return (
    <section class="panel">
      <h2>{tr('backups')}</h2>
      <p class="muted">{tr('backupHint')}</p>
      <ul class="plain">{list.map((b) => <li key={b.name}><span>{new Date(b.time).toLocaleString(lang.value, { dateStyle: 'medium', timeStyle: 'short' })} <small class="muted">{ago(b.time)} · {(b.bytes / 1e6).toLocaleString(lang.value, { maximumFractionDigits: 1 })} MB</small></span></li>)}</ul>
      <div class="grid"><label>{tr('backupKeep')}<input type="number" min={0} max={60} value={s.backups} onChange={(e) => void save({ ...s, backups: Math.max(0, Math.round(Number(e.currentTarget.value) || 0)) })} /></label><button disabled={busy} onClick={() => void make()}>{tr('backupNow')}</button></div>
    </section>
  );
}

function Password() {
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const f = e.currentTarget as HTMLFormElement;
    try { await api('POST', '/password', Object.fromEntries(new FormData(f))); f.reset(); say(tr('saved')); } catch (x) { say((x as Error).message); }
  };
  return (
    <form class="grid" onSubmit={submit}>
      <label>{tr('oldPassword')}<input name="old" type="password" required autocomplete="current-password" /></label>
      <label>{tr('newPassword')}<input name="new" type="password" required minLength={8} autocomplete="new-password" /></label>
      <button>{tr('changePassword')}</button>
    </form>
  );
}

type Part = 'device' | 'station' | 'decoders' | 'alerts' | 'storage';
/** One part of running the station. */
export function StationPart({ part }: { part: Part }) {
  return <div class="settings">{part === 'device' && <Receiver full />}<StationSettings key={part} part={part} /></div>;
}
export const DecodersPage = ({ part }: { part: string }) => (part === 'check' ? <div class="log"><Check /></div> : <StationPart part="decoders" />);
export const SystemPage = ({ part }: { part: string }) => (part === 'accounts' ? <div class="settings"><Users /></div> : <StationPart part={part === 'storage' ? 'storage' : 'alerts'} />);

/** What concerns the person in front of the screen: display and the own account. */
export function SettingsPage() {
  const u = info.value!.user!;
  const signOut = async () => { await api('POST', '/logout').catch(() => {}); disconnect(); void refresh(); };
  return (
    <div class="settings">
      <Display />
      <section class="panel">
        <p>{u.role === 'guest' || u.role === 'public' ? tr('guest') : u.name} · SDRdeck {info.value!.version}</p>
        {u.role === 'public' ? null : u.role === 'guest' ? <button onClick={() => (info.value = { ...info.value!, user: null })}>{tr('signIn')}</button> : <button onClick={() => void signOut()}>{tr('signOut')}</button>}
        {u.role !== 'guest' && u.role !== 'public' && <Password />}
        <p class="muted">AGPL-3.0 · Opus, Leaflet, Preact, Natural Earth, OpenStreetMap, RNNoise, GeoNames (CC BY 4.0), RadioID.net, EiBi, N0NBH, KC2G, HearHam, Wikipedia (CC BY-SA 4.0)</p>
      </section>
    </div>
  );
}
