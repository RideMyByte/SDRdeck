// Opening the search from anywhere. The search itself is loaded only then.
import { signal } from '@preact/signals';
import { shortcuts } from './keys';

export const searching = signal(false);
addEventListener('keydown', (e) => {
  const combined = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
  const single = shortcuts.value && e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]');
  // Another window in front keeps its keys. Where nobody shows the button, there is no search either.
  if (!combined && !single || e.defaultPrevented || document.querySelector('dialog[open]') || !document.querySelector('header .seek')) return;
  e.preventDefault();
  searching.value = true;
});
