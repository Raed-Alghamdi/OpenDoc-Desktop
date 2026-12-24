// The workspace window before its workspace is there (main/opening-window.mjs). An ordinary start is over before the words come, so
// it shows only the window.
const quietMs = 900;
const usualMs = 10_000; // longer than this with no word of what is going on, and there is a way out
const status = document.getElementById('status');
const other = document.getElementById('other');
const title = document.createElement('h1');
const text = document.createElement('p');
let heading = null;
let since = performance.now(); // when the last step that has a word of its own ended

async function refresh() {
  let info;
  try { info = await window.opendocShell.openingInfo(); } catch { return; }
  if (!info) return; // the workspace takes over the window
  if (info.text) since = performance.now();
  const long = performance.now() - since > usualMs;
  // Written only when it changes: a screen reader announces every write, the same words too.
  const wanted = JSON.stringify([info.title, info.name]);
  if (wanted !== heading) {
    heading = wanted;
    title.replaceChildren(...(info.title ? [info.title] : ['Opening ', isolate(info.name), '…']));
  }
  const words = info.text || (long ? 'This is taking longer than usual.' : '');
  if (words !== text.textContent) text.textContent = words;
  other.hidden = !long;
}

const first = refresh();
setTimeout(async () => { await first; document.getElementById('spinner').hidden = false; status.append(title, text); }, quietMs);
other.addEventListener('click', () => { other.disabled = true; void window.opendocShell.openingOther(); });
setInterval(refresh, 400);
