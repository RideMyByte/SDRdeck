// The time in the header, and behind it where it comes from.
import { useEffect, useState } from 'preact/hooks';
import { behind, serverNow } from './clock';
import { since } from './format';
import { lang, tr, type Key } from './i18n';
import { every } from './poll';
import { admin, api, server } from './state';

const num = (v: number, digits = 0) => v.toLocaleString(lang.value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export function ClockChip() {
  const [open, setOpen] = useState(false), [asked, setAsked] = useState(false), [, tick] = useState(0), c = server.value.clock;
  useEffect(() => every(open ? 1000 : 5000, () => tick((n) => n + 1)), [open]);
  const now = new Date(serverNow()), at = (o: Intl.DateTimeFormatOptions) => now.toLocaleString(lang.value, o);
  const heard = (t?: number | null) => (t ? <>{new Date(t).toLocaleString(lang.value, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} <small class="muted">({since(t)})</small></> : tr('tmNever'));
  return (
    <div class="load time" onKeyDown={(k) => k.key === 'Escape' && setOpen(false)}>
      <button class={`chip ${c?.synced === false ? 'bad' : ''}`} aria-expanded={open} aria-label={tr('clock')} title={tr('clock')} onClick={() => setOpen(!open)}>{at({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</button>
      {open && <div class="panel"><section>
        <h3>{at({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</h3>
        <dl>
          <dt>{tr('clock')}</dt><dd>{at({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })}</dd>
          <dt>UTC</dt><dd>{at({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })}</dd>
          {c && <>
            <dt>{tr('tmFrom')}</dt><dd class={c.synced ? '' : 'bad'}>{c.synced ? tr(`clock_${c.source}` as Key) : tr('clockNone')}</dd>
            {c.synced && <><dt>{tr('ckError')}</dt><dd>{c.error < 1 ? `± ${num(c.error * 1000)} ms` : `± ${num(c.error, 1)} s`}</dd></>}
            <dt>{tr('ckInternet')}</dt><dd>{heard(c.internet)}</dd>
            <dt>{tr('ckDcf')}</dt><dd>{heard(c.dcf77)}</dd>
            <dt>{tr('ckGps')}</dt><dd>{heard(c.gps)}</dd>
          </>}
          {behind.value !== 0 && <><dt>{tr('ckDevice')}</dt><dd class="bad">{behind.value > 0 ? '−' : '+'}{num(Math.abs(behind.value) / 1000)} s</dd></>}
        </dl>
        {c?.synced === false && <p class="muted">{tr('clockNoneHint')}</p>}
        {admin.value && c && c.source !== 'internet' && <button class="chip" disabled={asked} onClick={() => { setAsked(true); void api('POST', '/clock/dcf77'); }}>{tr(asked ? 'clockAsked' : 'clockDcf77')}</button>}
      </section></div>}
    </div>
  );
}
