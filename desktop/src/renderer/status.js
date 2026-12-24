const text = document.getElementById('text');
const title = document.getElementById('title');
const lede = document.getElementById('lede');
const cancel = document.getElementById('cancel'); // only for what can be given up: closing the window gives it up
cancel.addEventListener('click', () => window.close());
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !cancel.hidden) window.close(); });

async function refresh() {
  try {
    const info = await window.opendocShell.statusInfo();
    // Written only when it changes: a screen reader announces every write, the same words too.
    if (info.title && info.title !== title.textContent) title.textContent = document.title = info.title;
    if (info.lede && info.lede !== lede.textContent) lede.textContent = info.lede;
    cancel.hidden = !info.cancel;
    if (info.text && info.text !== text.textContent) text.textContent = info.text;
  } catch { /* the window is closing */ }
}

void refresh();
setInterval(refresh, 400);
