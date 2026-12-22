// What was received lately, at a glance.
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { EventRow, hueOf } from './events';
import { category, lang, tr } from './i18n';
import { Icon, symbolOf } from './symbols';
import { api, info, say, type Ev } from './state';

interface Summary { counts: { category: string; events: number; sources: number }[]; alerts: Ev[]; chat: Ev[]; media: Ev[]; calls?: { count: number; latest: string[] } }
const span = signal(1440);

export function Today({ open }: { open: (tab: 'events' | 'chat' | 'calls', category?: string) => void }) {
  const [s, set] = useState<Summary | null>(null);
  useEffect(() => {
    const load = () => api<Summary>('GET', `/today?minutes=${span.value}`).then(set).catch((e) => say(e.message));
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => clearInterval(t);
  }, [span.value]);
  if (!s) return <p class="muted">{tr('loading')}</p>;
  const n = (v: number) => v.toLocaleString(lang.value);
  const part = (title: string, v: Ev[], more?: () => void) => v.length > 0 && <section class="panel"><div class="title"><h2>{title}</h2>{more && <button class="link" onClick={more}>{tr('allMessages')}</button>}</div><ul class="events">{v.map((e) => <EventRow key={e.id} e={e} />)}</ul></section>;
  return (
    <>
      <div class="chips groups">{([[60, 'lastHour'], [1440, 'lastDay'], [10080, 'lastWeek']] as const).map(([m, k]) => <button key={m} class="chip" aria-pressed={span.value === m} onClick={() => (span.value = m)}>{tr(k)}</button>)}</div>
      {s.counts.length ? <div class="counts">{s.counts.map((c) => (
        <button key={c.category} style={{ '--hue': hueOf(c.category) }} onClick={() => open('events', c.category)}><Icon of={symbolOf(c.category)} /><b>{n(c.events)}</b><span>{category(c.category)}</span>{c.sources > 0 && <small>{tr('fromSenders')} {n(c.sources)}</small>}</button>))}</div> : <p class="muted">{tr('nothingYet')}</p>}
      {part(tr('alerts'), s.alerts)}
      {part(tr('chat'), s.chat, () => open('chat'))}
      {!!s.calls?.count && info.value?.user?.role !== 'guest' && <section class="panel"><div class="title"><h2>{tr('newCalls')} <small class="muted">{n(s.calls.count)}</small></h2><button class="link" onClick={() => open('calls')}>{tr('calls')}</button></div><div class="chips">{s.calls.latest.map((c) => <span key={c} class="chip on">{c}</span>)}</div></section>}
      {part(tr('media'), s.media)}
    </>
  );
}
