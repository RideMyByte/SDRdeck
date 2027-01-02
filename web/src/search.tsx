// One search for everything: services, stations, bands, explanations and pages. A hit leads to the frequency and to
// what was received there.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { dataMode, metres, PRESETS, usualMode, type Mode } from './bands';
import { searchCalls } from './calls';
import { openChat } from './chat';
import { explained, Info } from './explain';
import { freqRange, freqText, parseFreq } from './format';
import { decoderName, lang, tr, type Key } from './i18n';
import { entryFor, explains } from './knowledge';
import { searchMessages, showMessages } from './log';
import { inBand, NET, ranked, score, services, targets, tunable, type Target } from './matching';
import { EXPLORE, href, OPERATE, partsFor, type Page, type Role } from './route';
import { searching } from './searchbox';
import { way } from './services';
import { named, within, words as bandWords } from './spectrum';
import { findStations, List, loadStations, searchStations, type Section } from './stations';
import { decoders, edge, freq, hear, hearDab, playing, type DecoderInfo } from './state';

const listen = (f: number, m: Mode) => { if (m === 'dab') hearDab(f, null); else hear(f, m); location.hash = '#/listen'; };
function Tune({ f, m, label }: { f: number; m: Mode; label?: string }) {
  if (!tunable(f, edge.value?.device.info)) return null;
  return <button class="chip" aria-pressed={playing.value && freq.value === f} title={`${tr('seekTune')}: ${freqText(f)}, ${m.toUpperCase()}`} onClick={() => listen(f, m)}>▶ {freqText(f)}{label && <small>{label}</small>}</button>;
}
const TARGET: Record<Target, Key> = { chat: 'chat', sondes: 'c_sonde', media: 'mediaAll', weather: 'c_weather', map: 'p_map', ahead: 'upcoming', messages: 'messages' };
function To({ to, d }: { to: Target; d: DecoderInfo }) {
  const name = tr(TARGET[to]);
  if (to === 'messages') return <button class="link" onClick={() => showMessages(d.category, d.id)}>{name}</button>;
  if (to === 'chat') return <button class="link" onClick={() => openChat(NET[d.id])}>{name}</button>;
  return <a class="link" href={to === 'map' ? href('map') : href('results', to)}>{name}</a>;
}

function Service({ d, at, also, role }: { d: DecoderInfo; at: number[]; also: string; role: Role }) {
  const on = d.enabled && d.available, how = way(d), name = decoderName(d);
  return <li class="hit">
    <p><b>{name}</b>{also && <span class="muted"> ({tr('seekAlso')} {also})</span>} <Info id={d.id} name={name} /></p>
    <p class="muted">{entryFor(d.id)?.what[lang.value]}</p>
    {!on ? <p class="muted">{tr('seekOff')}{role === 'admin' && <> <a href={href('decoders', 'setup')}>{tr('p_decoders')}</a></>}</p>
      : at.length ? <div class="chips">{at.map((f) => <Tune key={f} f={f} m={dataMode(f, d.id)} label={d.class === 'amateur' ? metres(f) : undefined} />)}</div>
      : how && how !== 'catPlan' && <p class="muted">{tr(how)}</p>}
    {targets(d).length > 0 && <p class="ways"><span class="muted">{tr('seekGot')}</span>{targets(d).map((t) => <To key={t} to={t} d={d} />)}</p>}
  </li>;
}

/** Words that lead to a page although it does not carry them. */
const PAGE_WORDS: Record<string, string[]> = {
  listen: ['Wasserfall', 'Waterfall', 'Spektrum', 'Spectrum'], settings: ['Sprache', 'Language', 'Passwort', 'Password', 'Dark mode', 'Dunkel'], device: ['Antenne', 'Antenna', 'Verstärkung', 'Gain'], plans: ['Aufnahmen', 'Aufzeichnung', 'Recordings', 'Satelliten', 'Satellites'],
  'system/storage': ['Backup', 'Sicherung', 'SD-Karte'], 'system/accounts': ['Benutzer', 'Users', 'Gäste', 'Guests'], 'system/alerts': ['Alarm', 'MQTT', 'Home Assistant'], 'results/weather': ['DWD', 'Regen', 'Wind', 'Temperatur'], 'results/mesh': ['Kanalauslastung', 'LoRa', 'Mesh'], 'results/nodes': ['LoRa', 'Mesh'],
  'results/sondes': ['Wetterballon', 'Balloon'], 'learn/path': ['Prüfung', 'Amateurfunkprüfung', 'Exam'], 'learn/aids': ['Formeln', 'Taschenrechner', 'Calculator'],
};
function pagesFor(role: Role) {
  const of = (page: Page): { to: string; name: string; also: string[] }[] => {
    const parts = partsFor(page, role), name = tr(`p_${page}` as Key);
    return parts.length ? parts.map((p) => ({ to: href(page, p.id), name: `${name}: ${tr(p.name)}`, also: [tr(p.name), ...(PAGE_WORDS[`${page}/${p.id}`] ?? [])] })) : [{ to: href(page), name, also: PAGE_WORDS[page] ?? [] }];
  };
  return [...EXPLORE.filter((p) => p !== 'infos' || role !== 'guest'), ...(role === 'admin' ? OPERATE : []), 'settings' as const].flatMap(of);
}

/** Only the first rows; the page of the stations has all of them. */
function few(list: Section[]): Section[] {
  let left = 6;
  return list.map((s) => { const rows = s.rows.slice(0, left).map((r) => ({ ...r, id: undefined, spots: r.spots.slice(0, 8) })); left -= rows.length; return { ...s, rows }; }).filter((s) => s.rows.length);
}
const EXAMPLES: Record<'de' | 'en', string[]> = { de: ['JS8Call', 'FT8 40 m', '145,5', '70 cm', 'Wetterballon', 'Relais', 'Chat'], en: ['JS8Call', 'FT8 40 m', '145.5', '70 cm', 'Balloon', 'Repeater', 'Chat'] };

function Hits({ q, role }: { q: string; role: Role }) {
  const l = lang.value, { rest, band } = inBand(q), f = band ? null : parseFreq(q), all = decoders.value.decoders;
  const groups: { rank: number; key: string; title: string; body: ComponentChildren }[] = [];
  const add = (key: string, title: string, rank: number, body: ComponentChildren) => groups.push({ key, title, rank, body });

  if (f !== null) {
    const near = all.filter((d) => d.enabled && d.available && d.frequencies.some((x) => Math.abs(x - f) < 3000));
    add('freq', freqText(f), -1, <ul class="plain"><li class="hit"><p>{within(f).map((b) => b.name[l]).slice(0, 4).join(' · ')}</p>{!tunable(f, edge.value?.device.info) && <p class="muted">{tr('seekFar')}</p>}<div class="chips"><Tune f={f} m={near.length ? dataMode(f, near[0].id) : usualMode(f)} label={near.map(decoderName).join(', ')} /></div></li></ul>);
  }
  const found = services(q, all, decoderName, (d) => entryFor(d.id)?.what[l] ?? '');
  // Something that fits by name makes mere mentions superfluous.
  const best = found[0]?.rank ?? 9, kept = found.filter((x) => best > 2 || x.rank <= 3);
  if (kept.length) add('services', tr('seekService'), best, <ul class="plain">{kept.map((x) => <Service key={x.item.id} d={x.item} at={x.at} also={x.also} role={role} />)}</ul>);

  const spots = ranked(q, PRESETS.filter((g) => g.id !== 'data').flatMap((g) => g.presets.filter((p) => tunable(p.freq, edge.value?.device.info)).map((p) => ({ ...p, group: g.title[l] }))), (p) => [p.name[l], ...(band && !rest ? [metres(p.freq)] : [])], (p) => p.group, 8);
  const stations = findStations(q).filter(([id]) => id !== 'data'), there = new Set(stations.flatMap((x) => x[2].flatMap((s) => s.rows.flatMap((r) => r.spots.map((p) => p.freq)))));
  const once = spots.filter((x, i) => !there.has(x.item.freq) && spots.findIndex((y) => y.item.freq === x.item.freq) === i);
  if (once.length || stations.length) add('stations', tr('stations'), Math.min(once[0]?.rank ?? 9, stations.length ? 2 : 9), <>
    {once.length > 0 && <div class="chips">{once.map(({ item: p }) => <Tune key={p.freq} f={p.freq} m={p.mode} label={p.name[l]} />)}</div>}
    {stations.map(([id, name, list]) => <section key={id}><h3>{tr(name)}</h3><List list={few(list)} /></section>)}
    {stations.length > 0 && <p class="ways"><button class="link" onClick={() => searchStations(q)}>{tr('seekStations')} {q}</button></p>}
  </>);

  const blocks = f === null ? named(q, l) : [];
  if (blocks.length) add('bands', tr('bands'), band && !rest ? 0 : score(q, blocks.map((b) => b.name[l])) ?? 5, <ul class="plain">{blocks.slice(0, 4).map((b) => <li key={`${b.lane}${b.from}`}><button class="link" onClick={() => { bandWords.value = b.name[l]; location.hash = href('find', 'bands'); }}><b>{b.name[l]}</b></button> <small class="muted">{freqRange(b.from, b.to)}</small></li>)}</ul>);

  const told = new Set(kept.map((x) => x.item.id));
  const fitting = ranked(q, explains(new Set(all.map((d) => d.id))).filter((k) => !k.ids.some((i) => told.has(i))), (k) => [k.name[l], k.id], (k) => `${k.what[l]} ${k.sense[l]} ${k.how[l]}`, 5), entries = fitting.filter((x) => x.rank < 4 || fitting[0].rank === 4);
  // What can be heard comes before what can be read.
  if (entries.length) add('learn', tr('learn'), entries[0].rank + 2.5, <ul class="plain">{entries.map(({ item: k }) => <li key={k.id}><button class="link" data-stay onClick={() => (explained.value = k.id)}><b>{k.name[l]}</b></button><br /><small class="muted">{k.what[l]}</small></li>)}</ul>);

  const pages = ranked(q, pagesFor(role), (p) => [p.name, ...p.also], undefined, 5);
  if (pages.length) add('pages', tr('seekPages'), pages[0].rank, <ul class="plain">{pages.map(({ item: p }) => <li key={p.to}><a class="link" href={p.to}>{p.name}</a></li>)}</ul>);

  return <>
    {groups.sort((a, b) => a.rank - b.rank).map((g) => <section key={g.key} class={`of-${g.key}`}><h2>{g.title}</h2>{g.body}</section>)}
    <section class="of-more">{groups.length ? <h2>{tr('seekIn')}</h2> : <p>{tr('seekNothing')}</p>}<p class="ways"><button class="link" onClick={() => searchMessages(q)}>{tr('seekMessages')} {q}</button>
      {role !== 'guest' && <button class="link" onClick={() => searchCalls(q)}>{tr('seekCalls')} {q}</button>}</p></section>
  </>;
}

export default function Search({ role }: { role: Role }) {
  const box = useRef<HTMLDialogElement>(null), [q, setQ] = useState(''), s = q.trim();
  const close = () => box.current?.close();
  useEffect(() => {
    loadStations();
    if (!box.current?.open) box.current?.showModal();
    addEventListener('hashchange', close);
    return () => removeEventListener('hashchange', close);
  }, []);
  const move = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
    const field = box.current!.querySelector('input')!, list = [...box.current!.querySelectorAll<HTMLElement>('.found button, .found a')], at = list.indexOf(document.activeElement as HTMLElement);
    // Return never moves the receiver by itself, except for a typed frequency: others may be listening.
    if (e.key === 'Enter') { if (e.target !== field) return; const f = box.current!.querySelector<HTMLElement>('.of-freq .chip'); if (f) f.click(); else list[0]?.focus(); }
    else if (e.key === 'ArrowUp' && at <= 0) field.focus();
    else list[Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))]?.focus();
    e.preventDefault();
  };
  // A hit that stays on the same page changes no address, so the click itself closes the window.
  const chosen = (e: MouseEvent) => { const b = (e.target as HTMLElement).closest('button, a'); if (b && !b.matches('.why, [data-stay]')) close(); };
  return (
    <dialog ref={box} class="viewer seekbox" aria-label={tr('seek')} onClose={() => (searching.value = false)} onKeyDown={move} onClick={(e) => e.target === box.current && close()}>
      <div class="head"><input type="search" autofocus autocomplete="off" autocapitalize="off" spellcheck={false} enterkeyhint="search" placeholder={tr('seekHint')} aria-label={tr('seek')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <button aria-label={tr('close')} title={tr('close')} onClick={close}>✕</button></div>
      {s ? <div class="found" onClick={chosen}><Hits q={s} role={role} /></div>
        : <div class="found"><p class="muted">{tr('seekTry')}</p><div class="chips">{EXAMPLES[lang.value].map((x) => <button key={x} class="chip" onClick={() => { setQ(x); box.current?.querySelector('input')?.focus(); }}>{x}</button>)}</div></div>}
    </dialog>
  );
}
