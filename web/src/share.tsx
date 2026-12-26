import { useEffect, useState } from 'preact/hooks';
import { asked, answer } from './state';
import { tr } from './i18n';

/** Somebody else wants the receiver. No answer hands it over, so the box says how much time is left. */
export function Share() {
  const until = asked.value, [, tick] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [until]);
  if (until === null) return null;
  return (
    <div class="ask" role="alertdialog" aria-labelledby="ask-title" aria-describedby="ask-text">
      <strong id="ask-title">{tr('askTitle')}</strong>
      <p id="ask-text">{tr('askText')}</p>
      <p class="left" aria-hidden="true">{Math.max(0, Math.ceil((until - Date.now()) / 1000))} s</p>
      <div class="inline">
        <button class="primary" onClick={() => answer(true)}>{tr('askKeep')}</button>
        <button onClick={() => answer(false)}>{tr('askGive')}</button>
      </div>
    </div>
  );
}
