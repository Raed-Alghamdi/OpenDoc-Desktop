// When a window that was created hidden is shown. No Electron import, so the rule is tested without Electron.

/** How long `ready-to-show` still gets once the page has loaded, before the window is shown without it. */
export const showGraceMs = 300;

// The end of a page's load: the first for a load that worked, the second for every load, one that failed included.
const loadEnds = ['did-finish-load', 'did-stop-loading'];

/**
 * Show `window` (created with `show: false`) as soon as its page can be seen.
 *
 * `ready-to-show` is the normal signal: the page has painted, so the window never flashes empty. It must not be the only one.
 * On Wayland the event can stay away for a window that is still hidden (seen on GNOME: the page loaded, the event never came,
 * and the app ran with no window until it was opened a second time). So the end of the page's load shows the window as well,
 * `graceMs` later; a page that failed to load is better seen than hidden.
 *
 * `log` is told when the window was shown without `ready-to-show`.
 *
 * Returns `{ shown, cancel }`. `shown` resolves once the matter is settled: the window is on screen, or it was closed, or
 * `cancel()` called the whole thing off. It never rejects.
 */
export function showWhenReady(window, { graceMs = showGraceMs, log = () => {} } = {}) {
  const contents = window.webContents;
  let timer = null;
  let done = false;
  let settle;
  const shown = new Promise(accept => { settle = accept; });

  const finish = () => {
    if (done) return;
    done = true;
    if (timer !== null) { clearTimeout(timer); timer = null; }
    window.removeListener('ready-to-show', onReady);
    window.removeListener('closed', finish);
    // After `closed` the web contents are gone; a destroyed one must not be touched.
    if (!window.isDestroyed()) for (const event of loadEnds) contents.removeListener(event, onLoaded);
    settle();
  };
  const show = late => {
    if (done) return;
    if (!window.isDestroyed() && !window.isVisible()) {
      if (late) log('a window was shown after its page loaded: ready-to-show did not come');
      window.show();
    }
    finish();
  };
  function onReady() { show(false); }
  function onLoaded() {
    if (done || timer !== null) return;
    timer = setTimeout(() => { timer = null; show(true); }, graceMs);
  }

  window.once('ready-to-show', onReady);
  window.once('closed', finish);
  for (const event of loadEnds) contents.on(event, onLoaded);
  return { shown, cancel: finish };
}
