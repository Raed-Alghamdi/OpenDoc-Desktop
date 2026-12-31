// Windows: their security settings, the rules every page in them obeys, the guard for unsaved text edits and the
// remembered size and position of the workspace window.
import { BrowserWindow, Menu, app, dialog, nativeTheme, screen } from 'electron';
import { fileURLToPath } from 'node:url';
import { backgroundFor } from './appearance.mjs';
import { contextTemplate } from './context-menu.mjs';
import { displayName } from './identity.mjs';
import { classifyNavigation, classifyWindowOpen, isPdfViewerFrame, originOf } from './policy.mjs';
import { openExternal } from './session-policy.mjs';
import { showWhenReady } from './window-show.mjs';
import { defaultSize, loadWindowState, minimumSize, restoreBounds, saveWindowState } from './window-state.mjs';

const preload = fileURLToPath(new URL('../preload/shell.cjs', import.meta.url));

// Every window is created hidden and shown when its page can be seen (window-show.mjs says when, and why not on one event alone).
const settled = new WeakMap();
function showHidden(window) {
  settled.set(window, showWhenReady(window, { log: line => console.log(`[window] ${line}`) }).shown);
}

/**
 * Resolves once `window` is on screen (or closed), and after `limitMs` at the latest, so nothing waits on a window for good.
 * A dialog or a window that belongs to `window` is opened after this, not right after the page loaded: seen on GNOME under
 * Wayland, one opened for a window that is not on screen yet ends up behind it when it appears.
 */
export function whenShown(window, limitMs = 2000) {
  const shown = settled.get(window);
  if (!shown) return Promise.resolve();
  return new Promise(accept => {
    const timer = setTimeout(accept, limitMs);
    void shown.then(() => { clearTimeout(timer); accept(); });
  });
}

/** The page's title ends in the product's name, as a browser tab needs it: the window says it once. */
export function windowTitle(title) {
  const page = String(title ?? '').replace(/(^| · )OpenDoc$/, '');
  return page && page !== displayName ? `${page} · ${displayName}` : displayName;
}

/** Open windows take the new background when the theme changes, whether the app's choice or the system's changed. */
export function followTheme() {
  nativeTheme.on('updated', () => { for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(backgroundFor(nativeTheme)); });
}

export function secureWebPreferences(extra = {}) {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    ...extra,
  };
}

/**
 * Rules for every web contents the app creates, windows opened by pages included.
 * `allowedOrigins()` returns the origins the app's pages may navigate to.
 */
export function guardAllContents(allowedOrigins) {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', event => event.preventDefault());
    // Not sent for a page that handles the right click itself, as the presenter does.
    contents.on('context-menu', (_event, params) => {
      const template = contextTemplate(params);
      if (template.length) Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
    });

    const navigation = (event, url) => {
      const verdict = classifyNavigation(url, allowedOrigins(), contents.getURL());
      if (verdict === 'allow') return;
      event.preventDefault();
      if (verdict === 'external') openExternal(url);
    };
    // will-frame-navigate covers every frame, the main one included (will-navigate would repeat it for the main frame).
    contents.on('will-frame-navigate', event => { if (!isPdfViewerFrame(event.url, event.isMainFrame)) navigation(event, event.url); });
    contents.on('will-redirect', navigation);

    contents.setWindowOpenHandler(({ url }) => {
      const verdict = classifyWindowOpen(url, originOf(contents.getURL()));
      if (verdict === 'external') openExternal(url);
      if (verdict !== 'file-window') return { action: 'deny' };
      // A file the service serves (an exported PDF, a specimen) opens in a small window with Chromium's viewer.
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { width: 1000, height: 900, parent: BrowserWindow.fromWebContents(contents) ?? undefined, autoHideMenuBar: true, backgroundColor: backgroundFor(nativeTheme), webPreferences: secureWebPreferences({ preload: undefined }) },
      };
    });
  });
}

const leaveOptions = { type: 'question', buttons: ['Leave', 'Stay'], defaultId: 1, cancelId: 1, title: 'Leave OpenDoc?', message: 'You have text edits that are not saved.', detail: 'If you leave now, they are lost.', noLink: true };

/** The Leave/Stay question for unsaved text edits. Resolves true to leave. */
export async function confirmLeave(window) {
  const choice = window && !window.isDestroyed() ? await dialog.showMessageBox(window, leaveOptions) : await dialog.showMessageBox(leaveOptions);
  return choice.response === 0;
}

// The page's own beforeunload prompt needs its answer at once, so this one blocks until the user chooses.
function confirmLeaveNow(window) {
  return dialog.showMessageBoxSync(window, leaveOptions) === 0;
}

const answerMs = 5000; // how long the page may take to say whether it has unsaved edits, before it counts as not answering
// Where the page is, all that it keeps (unsaved edits, a typed comment, an open editor: src/app/documentKey.ts), and whether a comment or a
// form with text is open, most of which it keeps nowhere. A form with words that are in none of its fields says so (data-unsaved). Not the
// text editor, whose words are in the draft, which has its own question (confirmLeave), or in the copy on disk (drafts.mjs), a prompt that is
// only shown, or the hidden field in which a select control holds its value.
const placeScript = `({
  address: location.href,
  entries: (() => { try { return Object.entries(sessionStorage); } catch { return []; } })(),
  openText: document.querySelector('form[data-unsaved]') !== null
    || [...document.querySelectorAll('textarea, form input:is(:not([type]), [type=text])')].some(field =>
      !field.matches('[aria-label="Text correction"], [readonly], [aria-hidden=true]') && field.value.trim() !== ''),
})`;

/**
 * The window that shows one workspace (and, in the same window, the crash screen).
 * It asks before closing when the page holds unsaved text edits, and it remembers its place.
 */
export class WorkspaceWindow {
  constructor({ session, stateFile }) {
    this.stateFile = stateFile;
    this.approved = false; // The user chose Leave, so the page's own prompt is not asked again.
    this.checked = false; // The next close event has been through the draft check.
    this.asking = null;
    this.quits = false; // The user closed the window or quit: the app ends, also when it was closing the window for something else.
    this.place = null; // what the page last said of itself (placeScript), for a window that goes on from there
    this.closed = new Promise(accept => { this.onClosed = accept; });
    this.ready = this.#create(session);
  }

  async #create(session) {
    const saved = restoreBounds(await loadWindowState(this.stateFile), screen.getAllDisplays().map(display => display.workArea));
    const { maximized, ...bounds } = saved;
    // The page's clock keeps time while the window is hidden or minimised, so it can say when work is back (notices.mjs).
    const webPreferences = secureWebPreferences({ session, backgroundThrottling: false });
    const window = new BrowserWindow({ ...defaultSize, ...bounds, minWidth: minimumSize.width, minHeight: minimumSize.height, show: false, title: displayName, backgroundColor: backgroundFor(nativeTheme), webPreferences });
    this.window = window;
    if (maximized) window.maximize();
    showHidden(window);
    window.webContents.on('page-title-updated', (event, title) => { event.preventDefault(); window.setTitle(windowTitle(title)); });
    // Answer the page's own beforeunload prompt (the page registers one only when it could not store a draft):
    // without an answer, Electron ignores close and quit while the page holds one. preventDefault means leave.
    window.webContents.on('will-prevent-unload', event => {
      clearTimeout(this.silent); // it does answer, and the user may take as long as they like
      if (this.approved || confirmLeaveNow(window)) {
        event.preventDefault();
        void this.drafts?.forget();
      } else this.onStays?.();
    });
    window.on('close', event => {
      this.#remember();
      if (this.checked) { this.checked = false; return; }
      event.preventDefault();
      this.quits = true;
      void this.requestClose().then(closed => { this.quits = closed; });
    });
    let timer;
    const later = () => { clearTimeout(timer); timer = setTimeout(() => this.#remember(), 400); };
    window.on('resize', later);
    window.on('move', later);
    window.on('closed', () => { clearTimeout(timer); clearTimeout(this.silent); this.onClosed(); });
    return window;
  }

  #remember() {
    const window = this.window;
    if (!window || window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const { x, y, width, height } = window.getNormalBounds();
    void saveWindowState(this.stateFile, { x, y, width, height, maximized: window.isMaximized() }).catch(() => {});
  }

  /** What `script` gives in the page; null when the page does not answer, as one that hangs or has died does not. */
  async answerOf(script) {
    let timer;
    const silence = new Promise(accept => { timer = setTimeout(accept, answerMs, null); });
    try { return await Promise.race([this.window.webContents.executeJavaScript(script), silence]); } finally { clearTimeout(timer); }
  }

  /** True or false; null when the page does not answer. Text that the draft could not take in is not asked about: it is back at the next start. */
  async hasUnsavedDrafts() {
    if (!this.window || this.window.isDestroyed()) return false;
    this.place = null;
    try {
      this.place = await this.answerOf(placeScript);
      return this.place && this.place.entries.some(([key]) => key.startsWith('opendoc:text-draft:'));
    } catch { return false; }
  }

  /**
   * Ask if needed, then close the window. Resolves true when the window closed, false when the user stayed. `keepText`: it also stays,
   * without a question, while a comment or a form with text is open (`place.openText`), unless the user quits.
   */
  requestClose({ keepText = false } = {}) {
    if (this.asking) return this.asking;
    const pending = (async () => {
      const unsaved = await this.hasUnsavedDrafts();
      if (keepText && this.place?.openText && !this.quits) return false;
      if (unsaved === null) {
        // Such a page answers neither a question nor close(), so the window goes. The copy of its unsaved words on disk
        // stays (drafts.mjs), and they are back when the workspace is next opened.
        this.#remember();
        this.asking = null; // no answer is waited for any more, and the quit that this leads to is not held up by it
        if (!this.window.isDestroyed()) this.window.destroy();
        return true;
      }
      if (unsaved && !(await confirmLeave(this.window))) return false;
      await this.drafts?.keep(); // the last words too, before the window that has them goes
      if (unsaved) {
        this.approved = true;
        await this.drafts?.forget();
      }
      if (this.window.isDestroyed()) return true;
      this.checked = true;
      // From here a new close request is a new attempt (the page's own prompt may have been answered with Stay).
      this.asking = null;
      // The page's own prompt may still keep the window open. A page that neither asks nor goes hangs, and its window goes as above.
      const stays = new Promise(accept => { this.onStays = () => accept(false); });
      clearTimeout(this.silent);
      this.silent = setTimeout(() => this.window.destroy(), answerMs);
      this.window.close();
      return await Promise.race([this.closed.then(() => true), stays]);
    })();
    this.asking = pending;
    // Only the question itself blocks a second request; a refusal clears it too.
    void pending.finally(() => { if (this.asking === pending) this.asking = null; }).catch(() => {});
    return pending;
  }
}

/** The small window for choosing a workspace (also shown when nothing is open). */
export function createPickerWindow(session) {
  const window = new BrowserWindow({ width: 760, height: 660, minWidth: 480, minHeight: 420, show: false, title: displayName, backgroundColor: backgroundFor(nativeTheme), webPreferences: secureWebPreferences({ session }) });
  showHidden(window);
  return window;
}

/**
 * A small window for one of the app's own pages that is not the picker: the upgrade's progress and result, the backups list.
 * It belongs to `parent` when there is one, so it stays in front of it.
 */
export function createShellWindow(session, { width = 640, height = 560, title = displayName, parent } = {}) {
  const window = new BrowserWindow({ width, height, minWidth: 420, minHeight: 300, show: false, title, backgroundColor: backgroundFor(nativeTheme), parent: parent && !parent.isDestroyed() ? parent : undefined, webPreferences: secureWebPreferences({ session }) });
  window.setMenuBarVisibility(false);
  showHidden(window);
  return window;
}
