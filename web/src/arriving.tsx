// What is decoded on the frequency that is on the dial: pictures build up in a small window on the waterfall, fresh text is below it.
import { serverNow } from './clock';
import { useEffect, useState } from 'preact/hooks';
import { freqText } from './format';
import { decoderName, tr } from './i18n';
import { decoders, events, freq, scan, type Active } from './state';

const PICTURES = ['fax', 'sstv', 'sstv-fm'];
/** A decoder that was cut off leaves its last picture behind. */
const FRESH = 45_000;
/** So long a finished picture or a message stays. */
const DONE = 120_000;
/** Decoders also run in the background; only the one that is tuned to is shown. */
const tuned = () => (scan.value ? [] : decoders.value.active.filter((a) => !a.paused && freq.value >= Math.min(a.freq, a.low) - 500 && freq.value <= Math.max(a.freq, a.high) + 500));
const file = (a: Active) => `/api/pictures/live-${a.decoder === 'fax' ? 'fax' : 'sstv'}-${Math.round(a.freq)}.jpg`;

function Picture({ a }: { a: Active }) {
  const [live, setUrl] = useState(''), [hidden, hide] = useState(false);
  useEffect(() => {
    let ended = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch(file(a), { cache: 'no-store' }), b = await r.blob();
        if (ended) return;
        const age = Date.parse(r.headers.get('date') ?? '') - Date.parse(r.headers.get('last-modified') ?? '');
        if (!r.ok || !b.size || age > FRESH) return setUrl('');
        // The security policy of the page allows data addresses, but no blobs.
        const f = new FileReader();
        f.onload = () => { if (!ended) setUrl(String(f.result)); };
        f.readAsDataURL(b);
      } catch { /* the next try may work */ }
    };
    void load();
    const t = setInterval(() => void load(), 4000);
    return () => { ended = true; clearInterval(t); setUrl(''); };
  }, [a.decoder, a.freq]);
  const done = live ? undefined : events.value.find((e) => e.decoder === a.decoder && e.freq === a.freq && e.data?.image && serverNow() - e.time < DONE);
  const link = done ? `/api/pictures/${done.data.image}` : file(a), url = live || (done ? link : ''), note = tr(done ? 'arrived' : 'arriving');
  // Hidden only until the picture is over; the next one shows up again.
  useEffect(() => { if (!url) hide(false); }, [url]);
  if (!url || hidden) return null;
  // The newest lines are at the bottom, so the view stays there.
  return <figure class="arriving"><figcaption title={`${freqText(a.freq)}, ${note}`}><i class={`lamp ${done ? '' : 'on'}`} /><b>{decoderName(a)}</b><button aria-label={tr('close')} title={tr('close')} onClick={() => hide(true)}>×</button></figcaption>
    <div><a href={link} target="_blank" rel="noreferrer"><img src={url} alt={`${decoderName(a)}, ${note}`} /></a></div></figure>;
}

export function Pictures() {
  const v = tuned().filter((a) => PICTURES.includes(a.decoder));
  return <div class="pictures">{v.map((a) => <Picture key={`${a.decoder}${a.freq}`} a={a} />)}</div>;
}

export function Arriving() {
  const fresh = tuned().filter((a) => a.last_text && a.last_event !== null && serverNow() - a.last_event < DONE && !PICTURES.includes(a.decoder)).sort((a, b) => b.last_event! - a.last_event!).slice(0, 3);
  return (
    <div class="arrivals">
      {fresh.length > 0 && <ul class="plain">{fresh.map((a) => <li key={`${a.decoder}${a.freq}`}><b>{decoderName(a)}</b> <span>{a.last_text}</span></li>)}</ul>}
    </div>
  );
}
