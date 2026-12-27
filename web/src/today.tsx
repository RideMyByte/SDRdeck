// What this station received lately, at a glance: how much, who, which broadcasts, and which bands are open.
// Everything comes from this receiver, so it also works without internet.
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { EventRow, hueOf } from './events';
import { category, lang, tr } from './i18n';
import { Icon, symbolOf } from './symbols';
import { Air } from './situation';
import { api, info, say, server, type Ev } from './state';
import { every } from './poll';

interface Summary { counts: { category: string; events: number; sources: number }[]; alerts: Ev[]; chat: Ev[]; media: Ev[]; calls?: { count: number; latest: string[] } }
const span = signal(1440);

export function Overview({ open }: { open: (part: 'messages' | 'chat' | 'calls' | 'media', category?: string) => void }) {
  const [s, set] = useState<Summary | null>(null), guest = info.value?.user?.role === 'guest', clock = server.value.clock;
  useEffect(() => {
    const load = () => api<Summary>('GET', `/today?minutes=${span.value}`).then(set).catch((e) => say(e.message));
    void load();
    const t = every(30_000, load);
    return () => t();
  }, [span.value]);
  if (!s) return <p class="muted">{tr('loading')}</p>;
  const n = (v: number) => v.toLocaleString(lang.value);
  const part = (title: string, v: Ev[], more?: () => void) => v.length > 0 && <section class="panel"><div class="title"><h2>{title}</h2>{more && <button class="link" onClick={more}>{tr('allMessages')}</button>}</div><ul class="events">{v.map((e) => <EventRow key={e.id} e={e} />)}</ul></section>;
  return (
    <>
      <div class="chips groups" role="group" aria-label={tr('situationWindow')}>{([[60, 'lastHour'], [360, 'lastSix'], [1440, 'lastDay'], [10080, 'lastWeek']] as const).map(([m, k]) => <button key={m} class="chip" aria-pressed={span.value === m} onClick={() => (span.value = m)}>{tr(k)}</button>)}</div>
      {s.counts.length ? <div class="counts">{s.counts.map((c) => (
        <button key={c.category} style={{ '--hue': hueOf(c.category) }} onClick={() => open('messages', c.category)}><Icon of={symbolOf(c.category)} /><b>{n(c.events)}</b><span>{category(c.category)}</span>{c.sources > 0 && <small>{tr('fromSenders')} {n(c.sources)}</small>}</button>))}</div> : <p class="muted">{tr('nothingYet')}</p>}
      {clock?.synced === false && <p class="bad">{tr('clock')}: {tr('clockNone')}</p>}
      {part(tr('alerts'), s.alerts)}
      {!guest && <Air minutes={span.value} />}
      {part(tr('chat'), s.chat, () => open('chat'))}
      {!!s.calls?.count && !guest && <section class="panel"><div class="title"><h2>{tr('newCalls')} <small class="muted">{n(s.calls.count)}</small></h2><button class="link" onClick={() => open('calls')}>{tr('calls')}</button></div><div class="chips">{s.calls.latest.map((c) => <span key={c} class="chip on">{c}</span>)}</div></section>}
      {part(tr('mediaAll'), s.media, () => open('media'))}
    </>
  );
}
