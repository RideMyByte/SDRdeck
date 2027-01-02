import { lazy, Suspense } from 'preact/compat';
import { useEffect, useRef } from 'preact/hooks';
import { Listen } from './listen';
import { Results } from './log';
import { ClockChip } from './clockchip';
import { Load } from './load';
import { Login } from './login';
import { PlansPage, skip } from './planner';
import { StationsPage } from './stations';
import { DecodersPage, SettingsPage, StationPart, SystemPage } from './settings';
import { Safe } from './safe';
import { Share } from './share';
import { Simple } from './simple';
import { searching } from './searchbox';
import { explained } from './explain';
import { freqText } from './format';
import { tr, type Key } from './i18n';
import { fromLink } from './bands';
import { allowed, EXPLORE, follow, href, OPERATE, route, type Page, type Role } from './route';
import { Parts } from './parts';
import { InfosPage } from './infos';
import { admin, answerEnding, api, edge, ending, freq, holds, info, listeners, online, planned, present, play, playing, pro, recording, refresh, say, stop, theme, toast, until, visit, visitor } from './state';

const BandsPage = lazy(() => import('./bandview').then((m) => ({ default: m.BandsPage })));
const Explanation = lazy(() => import('./learn'));
const LearnPage = lazy(() => import('./learn').then((m) => ({ default: m.LearnPage })));
const Search = lazy(() => import('./search'));
const CoursePage = lazy(() => import('./course/page'));
const AidsPage = lazy(() => import('./course/page').then((m) => ({ default: m.AidsPage })));
const MapPage = lazy(() => import('./map').then((m) => ({ default: m.MapPage })));
/** A link may name a frequency; afterwards the address is plain again, so that a reload does not go back there. */
function link() {
  const l = fromLink(location.hash);
  if (!l) return;
  history.replaceState(null, '', '#/listen');
  visit(l.f, l.m);
}
link();
addEventListener('hashchange', () => { follow(); link(); });
theme.subscribe((t) => (document.documentElement.dataset.theme = t));

const ICONS: Record<Page, string> = {
  listen: 'M3 14v-2a9 9 0 0 1 18 0v2M3 14h4v7H5a2 2 0 0 1-2-2zM21 14h-4v7h2a2 2 0 0 0 2-2z',
  find: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5 21 21',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14',
  results: 'M4 13v6h16v-6M4 13 7 5h10l3 8M4 13h5l1 2.5h4L15 13h5',
  station: 'M12 13v8M8 21h8M12 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7.5 15.5a6.4 6.4 0 0 1 0-9M16.5 15.5a6.4 6.4 0 0 0 0-9M4.5 18.5a10.6 10.6 0 0 1 0-15M19.5 18.5a10.6 10.6 0 0 0 0-15',
  device: 'M4 9h16v10H4zM7 9l9-5M8 14h4M16 14h.01',
  decoders: 'M3 12h3l2-6 4 12 3-9 2 3h4',
  plans: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4',
  system: 'M5 4h14v6H5zM5 14h14v6H5zM8 7h.01M8 17h.01',
  learn: 'M12 5 2 10l10 5 10-5zM6 12.2V17c3.5 2.6 8.5 2.6 12 0v-4.8M22 10v6',
  infos: 'M12 6c-2-1.6-5-2-9-2v14c4 0 7 .4 9 2 2-1.6 5-2 9-2V4c-4 0-7 .4-9 2zM12 6v14',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6',
};

type View = 'easy' | 'pro' | 'run';
/** Just listening, exploring, and for administrators running the station. */
function ViewSwitch({ now }: { now: View }) {
  const views: [View, () => void][] = [['easy', () => { pro.value = false; location.hash = '#/listen'; }], ['pro', () => { pro.value = true; if (now !== 'pro') location.hash = '#/listen'; }]];
  if (admin.value) views.push(['run', () => { pro.value = true; if (now !== 'run') location.hash = href('plans'); }]);
  return (
    <div class="switch view" role="group" aria-label={tr('view')}>
      {views.map(([v, to]) => <button key={v} aria-pressed={now === v} title={tr(`${v}Hint`)} onClick={to}>{tr(v)}</button>)}
    </div>
  );
}
/** Language, colours, password: the same for everybody, in every view. */
function Gear({ open }: { open: boolean }) {
  return <a class="gear" href={open ? '#/listen' : '#/settings'} aria-current={open ? 'page' : undefined} aria-label={tr(open ? 'close' : 'options')} title={tr(open ? 'close' : 'options')}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={open ? 'M6 6l12 12M18 6 6 18' : ICONS.settings} /></svg></a>;
}

async function stopRecording() {
  try {
    const { busy } = await api<{ busy: { key: string } | null }>('GET', '/planner');
    if (busy) await skip(busy.key);
  } catch (e) { say((e as Error).message); }
}

/** Asks before something ends a running recording. */
function Ending() {
  const box = useRef<HTMLDialogElement>(null), e = ending.value;
  useEffect(() => { if (e && !box.current?.open) box.current?.showModal(); }, [e]);
  if (!e) return null;
  return <dialog ref={box} class="panel ending" aria-labelledby="ending" onCancel={(x) => { x.preventDefault(); answerEnding(false); }}>
    <h2 id="ending"><i class="lamp on" /> {tr('endTitle')}</h2>
    <p><b>{e.name}</b>, {until('recUntil', e.until)}</p>
    <p>{tr('endText')}</p>
    <div class="inline"><button class="primary" autofocus onClick={() => answerEnding(false)}>{tr('endNo')}</button><button onClick={() => answerEnding(true)}>{tr('endYes')}</button></div>
  </dialog>;
}

export function App() {
  useEffect(() => void refresh(), []);
  const i = info.value;
  // The tab shows the name of the station, which the admin can change.
  useEffect(() => { if (i?.name) document.title = i.name; }, [i?.name]);
  if (!i) return <div class="splash">{tr('connecting')}</div>;
  if (!i.user) return <Login setup={i.setup} name={i.name} />;
  const role: Role = admin.value ? 'admin' : i.user.role === 'listener' ? 'listener' : 'guest';
  const { page, part } = allowed(route.value, role), run = (OPERATE as readonly string[]).includes(page);
  const e = edge.value;
  const problem = !online.value ? tr('noHub') : e && !e.connected ? tr('noEdge') : e && !e.device.running ? `${tr('sdrStopped')}${e.device.error ? `: ${e.device.error}` : ''}` : null;
  // As long as it runs, on every page: it explains why the receiver does not follow.
  const rec = recording.value;
  const running = rec && <div class="problem planned recording" role="status">
      <span><i class="lamp on" /> {tr(rec.decode ? 'recDecodes' : 'recRuns')} <b>{rec.name}</b>, {freqText(rec.freq)}, {until('recUntil', rec.end)}</span>
      {admin.value && <button onClick={() => void stopRecording()}>{tr(rec.decode ? 'skip' : 'stopRecording')}</button>}
    </div>;
  const notices = <div class="notices">
    {problem && <div class="problem" role="alert">{problem}</div>}
    {running}
    {planned.value && planned.value.phase !== 'end' && !(rec && planned.value.phase === 'start') && <div class="problem planned" role="status">
      <span>{planned.value.phase === 'start' ? tr('recNow') : tr(planned.value.retune ? 'recSoon' : 'recSoonHere')} <b>{planned.value.job.name}</b>, {freqText(planned.value.job.freq)}</span>
      {admin.value && <button onClick={() => { void skip(planned.value!.job.key); planned.value = null; }}>{tr(planned.value.phase === 'start' ? 'stopRecording' : 'skip')}</button>}
      <button aria-label={tr('close')} onClick={() => (planned.value = null)}>×</button>
    </div>}
  </div>;
  // Who else has the page open, so nobody retunes under someone's feet unknowingly.
  const people = present.value;
  const others = people ? Math.max(0, listeners.value - people.length) : 0;
  const here = people && (people.length > 1 || others > 0) && (
    <span class="present" title={tr('presentHint')}><i aria-hidden="true" />{people.join(', ')}{others > 0 && ` +${others}`}</span>
  );
  const message = <>
    <Share />
    <Ending />
    <div class="toast" role="status" aria-live="polite" hidden={!toast.value}>{toast.value}</div>
  </>;
  if (!pro.value && !run) {
    const options = page === 'settings';
    return (
      <div class="shell plain-view">
        <header>
          <strong>{i.name}</strong>
          {here}
          <ClockChip />
          {!visitor.value && <ViewSwitch now="easy" />}
          <Gear open={options} />
        </header>
        {problem && <div class="problem" role="alert">{problem}</div>}
        {rec && !visitor.value && role !== 'guest' ? running : holds(rec) ? <div class="problem planned" role="status"><span>{until('sBusy', rec!.end)}</span></div>
          : planned.value?.phase === 'soon' && planned.value.retune && <div class="problem planned" role="status"><span>{until('sSoon', planned.value.job.end)}</span></div>}
        <main>{options ? <SettingsPage /> : <Simple />}</main>
        {message}
      </div>
    );
  }
  return (
    <div class={`shell ${run ? 'running' : admin.value ? 'exploring' : ''}`}>
      <nav aria-label={i.name}>
        {(run ? OPERATE : EXPLORE.filter((p) => p !== 'infos' || role !== 'guest')).map((p) => (
          <a key={p} href={href(p)} aria-current={page === p ? 'page' : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[p]} /></svg>
            <span>{tr(`p_${p}` as Key)}</span>
          </a>
        ))}
      </nav>
      <header>
        <strong>{i.name}</strong>
        {page !== 'listen' && (
          <button class={`chip tuned ${playing.value ? 'on' : ''}`} aria-label={`${tr(playing.value ? 'stop' : 'play')} ${freqText(freq.value)}`} onClick={() => (playing.value ? stop() : play())}>{playing.value ? '■' : '▶'}<span> {freqText(freq.value)}</span></button>
        )}
        {here}
        <ClockChip />
        {i.user.role !== 'guest' && <Load />}
        <ViewSwitch now={run ? 'run' : 'pro'} />
        <button class="gear seek" aria-label={tr('seek')} title={`${tr('seek')} (Ctrl+K)`} onClick={() => (searching.value = true)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.find} /></svg></button>
        <Gear open={page === 'settings'} />
      </header>
      {notices}
      <main class={`page-${page}`}>
        <Parts page={page} part={part} role={role} />
        <Safe key={`${page}/${part}`}>
        {page === 'listen' && <Listen />}
        {page === 'find' && part === 'stations' && <StationsPage />}
        {page === 'find' && part === 'bands' && <Suspense fallback={<div class="splash">{tr('loading')}</div>}><BandsPage /></Suspense>}
        {page === 'learn' && <Suspense fallback={<div class="splash">{tr('loading')}</div>}>{part === 'path' ? <CoursePage /> : part === 'aids' ? <AidsPage /> : <LearnPage />}</Suspense>}
        {page === 'map' && <Suspense fallback={<div class="splash">{tr('loading')}</div>}><MapPage /></Suspense>}
        {page === 'results' && <Results part={part} />}
        {page === 'infos' && <InfosPage />}
        {page === 'plans' && <PlansPage />}
        {page === 'device' && <StationPart part="device" />}
        {page === 'decoders' && <DecodersPage part={part} />}
        {page === 'station' && <StationPart part="station" />}
        {page === 'system' && <SystemPage part={part} />}
        {page === 'settings' && <SettingsPage />}
      </Safe></main>
      {searching.value && <Suspense fallback={null}><Search role={role} /></Suspense>}
      {explained.value && <Suspense fallback={null}><Explanation key={explained.value} /></Suspense>}
      {message}
    </div>
  );
}
