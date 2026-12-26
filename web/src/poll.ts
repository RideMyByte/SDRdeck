/** Repeat `f` while the page is on screen, and at once when it comes back after a missed turn. Returns how to end it. */
export function every(ms: number, f: () => unknown): () => void {
  let missed = false;
  const t = setInterval(() => { if (document.hidden) missed = true; else void f(); }, ms);
  const back = () => { if (!document.hidden && missed) { missed = false; void f(); } };
  document.addEventListener('visibilitychange', back);
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', back); };
}
