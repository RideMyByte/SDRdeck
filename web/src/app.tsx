import { signal } from '@preact/signals';
import { lazy, Suspense } from 'preact/compat';
import { useEffect } from 'preact/hooks';
import { Listen } from './listen';
import { Log } from './log';
import { ClockChip } from './clockchip';
import { Load } from './load';
import { Login } from './login';
import { MediaPage } from './media';
import { PlannerPage, skip } from './planner';
import { StationsPage } from './stations';
import { SettingsPage } from './settings';
import { SituationPage } from './situation';
import { Safe } from './safe';
import { Share } from './share';
import { Simple } from './simple';
import { freqText } from './format';
import { tr, type Key } from './i18n';
import { fromLink } from './bands';
import { InfosPage } from './infos';
import { admin, api, edge, freq, info, listeners, online, planned, present, play, playing, pro, recording, refresh, say, stop, theme, toast, until, visit, visitor } from './state';

const BandsPage = lazy(() => import('./bandview').then((m) => ({ default: m.BandsPage })));
const MapPage = lazy(() => import('./map').then((m) => ({ default: m.MapPage })));
const PAGES = ['listen', 'bands', 'stations', 'plan', 'media', 'map', 'log', 'situation', 'infos', 'settings'] as const;
type Page = (typeof PAGES)[number];
const read = (): Page => PAGES.find((p) => location.hash.startsWith(`#/${p}`)) ?? 'listen';
export const page = signal<Page>(read());
/** A link may name a frequency; afterwards the address is plain again, so that a reload does not go back there. */
function link() {
  const l = fromLink(location.hash);
  if (!l) return;
  history.replaceState(null, '', '#/listen');
  visit(l.f, l.m);
}
link();
addEventListener('hashchange', () => { page.value = read(); link(); });
theme.subscribe((t) => (document.documentElement.dataset.theme = t));

const ICONS: Record<Page, string> = {
  listen: 'M3 14v-2a9 9 0 0 1 18 0v2M3 14h4v7H5a2 2 0 0 1-2-2zM21 14h-4v7h2a2 2 0 0 0 2-2z',
  bands: 'M3 20h18M5 16V9M9 16V4M13 16v-5M17 16V7M20 16v-3',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14',
  log: 'M4 6h16M4 12h16M4 18h10',
  stations: 'M12 13v8M8 21h8M12 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7.5 15.5a6.4 6.4 0 0 1 0-9M16.5 15.5a6.4 6.4 0 0 0 0-9M4.5 18.5a10.6 10.6 0 0 1 0-15M19.5 18.5a10.6 10.6 0 0 0 0-15',
  media: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9.5h.01',
  plan: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4',
  situation: 'M12 3l9 16H3zM12 10v4M12 17h.01',
  infos: 'M12 6c-2-1.6-5-2-9-2v14c4 0 7 .4 9 2 2-1.6 5-2 9-2V4c-4 0-7 .4-9 2zM12 6v14',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6',
};

function ViewSwitch() {
  return (
    <div class="switch view" role="group" aria-label={tr('view')}>
      <button aria-pressed={!pro.value} title={tr('easyHint')} onClick={() => { pro.value = false; location.hash = '#/listen'; }}>{tr('easy')}</button>
      <button aria-pressed={pro.value} title={tr('proHint')} onClick={() => (pro.value = true)}>{tr('pro')}</button>
    </div>
  );
}

async function stopRecording() {
  try {
    const { busy } = await api<{ busy: { key: string } | null }>('GET', '/planner');
    if (busy) await skip(busy.key);
  } catch (e) { say((e as Error).message); }
}

export function App() {
  useEffect(() => void refresh(), []);
  const i = info.value;
  // The tab shows the name of the station, which the admin can change.
  useEffect(() => { if (i?.name) document.title = i.name; }, [i?.name]);
  if (!i) return <div class="splash">{tr('connecting')}</div>;
  if (!i.user) return <Login setup={i.setup} name={i.name} />;
  const e = edge.value;
  const problem = !online.value ? tr('noHub') : e && !e.connected ? tr('noEdge') : e && !e.device.running ? `${tr('sdrStopped')}${e.device.error ? `: ${e.device.error}` : ''}` : null;
  // As long as it runs, on every page: it explains why the receiver does not follow.
  const rec = recording.value;
  const notices = <div class="notices">
    {problem && <div class="problem" role="alert">{problem}</div>}
    {rec && <div class="problem planned recording" role="status">
      <span><i class="lamp on" /> {tr('recRuns')} <b>{rec.name}</b>, {freqText(rec.freq)}, {until('recUntil', rec.end)}</span>
      {admin.value && <button onClick={() => void stopRecording()}>{tr('stopRecording')}</button>}
    </div>}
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
    <div class="toast" role="status" aria-live="polite" hidden={!toast.value}>{toast.value}</div>
  </>;
  if (!pro.value) {
    const options = page.value === 'settings';
    return (
      <div class="shell plain-view">
        <header>
          <strong>{i.name}</strong>
          {here}
          <ClockChip />
          {!visitor.value && <ViewSwitch />}
          <a class="gear" href={options ? '#/listen' : '#/settings'} aria-label={tr(options ? 'close' : 'options')} title={tr(options ? 'close' : 'options')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={options ? 'M6 6l12 12M18 6 6 18' : ICONS.settings} /></svg></a>
        </header>
        {problem && <div class="problem" role="alert">{problem}</div>}
        {recording.value ? <div class="problem planned" role="status"><span>{until('sBusy', recording.value.end)}</span></div>
          : planned.value?.phase === 'soon' && planned.value.retune && <div class="problem planned" role="status"><span>{until('sSoon', planned.value.job.end)}</span></div>}
        <main>{options ? <SettingsPage /> : <Simple />}</main>
        {message}
      </div>
    );
  }
  return (
    <div class="shell">
      <nav aria-label={i.name}>
        {PAGES.filter((p) => (p !== 'situation' && p !== 'infos') || i.user?.role !== 'guest').map((p) => (
          <a key={p} href={`#/${p}`} aria-current={page.value === p ? 'page' : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[p]} /></svg>
            <span>{tr(p === 'settings' ? 'options' : p as Key)}</span>
          </a>
        ))}
      </nav>
      <header>
        <strong>{i.name}</strong>
        {page.value !== 'listen' && (
          <button class="chip" onClick={() => (playing.value ? stop() : play())}>{playing.value ? '■' : '▶'} {freqText(freq.value)}</button>
        )}
        {here}
        <ClockChip />
        {i.user.role !== 'guest' && <Load />}
        <ViewSwitch />
      </header>
      {notices}
      <main class={`page-${page.value}`}><Safe key={page.value}>
        {page.value === 'listen' && <Listen />}
        {page.value === 'map' && <Suspense fallback={<div class="splash">{tr('loading')}</div>}><MapPage /></Suspense>}
        {page.value === 'bands' && <Suspense fallback={<div class="splash">{tr('loading')}</div>}><BandsPage /></Suspense>}
        {page.value === 'stations' && <StationsPage />}
        {page.value === 'media' && <MediaPage />}
        {page.value === 'log' && <Log />}
        {page.value === 'plan' && <PlannerPage />}
        {page.value === 'infos' && i.user.role !== 'guest' && <InfosPage />}
        {page.value === 'situation' && i.user.role !== 'guest' && <SituationPage />}
        {page.value === 'settings' && <SettingsPage />}
      </Safe></main>
      {message}
    </div>
  );
}
