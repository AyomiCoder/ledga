/** The loader in index.html. Kept on screen long enough for the logo animation, then faded out. */
const MIN_MS = 1600; // the logo animation ends ~1.5s after the page starts
let hidden = false;

export function hideSplash() {
  if (hidden) return;
  hidden = true;
  const el = document.getElementById('splash');
  if (!el) { document.documentElement.classList.remove('loading'); return; }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // performance.now() counts from page start, so the whole logo animation always gets to play.
  const wait = reduce ? 0 : Math.max(0, MIN_MS - performance.now());
  window.setTimeout(() => {
    el.classList.add('done');
    document.documentElement.classList.remove('loading'); // lets the hero animations play
    window.setTimeout(() => el.remove(), 500);
  }, wait);
}
