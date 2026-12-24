const text = document.getElementById('text');
const title = document.getElementById('title');

async function refresh() {
  try {
    const info = await window.opendocShell.statusInfo();
    // Written only when it changes: a screen reader announces every write, the same words too.
    if (info.title && info.title !== title.textContent) title.textContent = info.title;
    if (info.text && info.text !== text.textContent) text.textContent = info.text;
  } catch { /* the window is closing */ }
}

void refresh();
setInterval(refresh, 400);
