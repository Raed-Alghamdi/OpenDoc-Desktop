const text = document.getElementById('text');
const title = document.getElementById('title');
const lede = document.getElementById('lede');
const cancel = document.getElementById('cancel'); // only for what can be given up: closing the window gives it up
const giveUp = () => void window.opendocShell.cancelStatus(); // not window.close(): the app cannot hold that up, and this window may have to stay
cancel.addEventListener('click', giveUp);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && cancel.checkVisibility({ visibilityProperty: true })) giveUp(); });
// What was shown once keeps its place when it goes, so that the words around it do not move.
const show = (part, shown) => { if (shown) part.hidden = false; part.style.visibility = shown ? '' : 'hidden'; };

async function refresh() {
  try {
    const info = await window.opendocShell.statusInfo();
    // Written only when it changes: a screen reader announces every write, the same words too.
    if (info.title && info.title !== title.textContent) title.textContent = document.title = info.title;
    if (info.lede && info.lede !== lede.textContent) lede.textContent = info.lede;
    show(lede, info.lede);
    show(cancel, info.cancel);
    if (info.text && info.text !== text.textContent) text.textContent = info.text;
  } catch { /* the window is closing */ }
}

void refresh();
setInterval(refresh, 400);
