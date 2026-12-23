// Asking Chromium's PDF viewer whether it has the whole document. Without Electron, so the unit tests can read it.
const pause = milliseconds => new Promise(accept => setTimeout(accept, milliseconds));

/** True once Chromium's viewer says the document is loaded; false when it failed or does not answer in `limit` ms. */
export async function viewerLoaded(contents, { limit = 30_000, interval = 100, wait = pause } = {}) {
  for (let waited = 0; waited < limit && !contents.isDestroyed(); waited += interval) {
    const viewer = contents.mainFrame.framesInSubtree.find(frame => frame.url.startsWith('chrome-extension:'));
    const state = await viewer?.executeJavaScript("document.querySelector('pdf-viewer')?.loadState_").catch(() => undefined);
    if (state === 'success') return true;
    if (state === 'failed') return false;
    await wait(interval);
  }
  return false;
}
