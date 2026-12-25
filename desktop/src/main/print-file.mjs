// Printing a saved PDF: the file opens in a window with Chromium's viewer, and once the viewer has the whole document the
// system's print dialog comes up over it. webContents.print() before that prints a single wrong page, and a timer would
// only guess, so the viewer itself is asked. If it cannot be asked, the window stays open with the viewer's print button.
import { BrowserWindow, session } from 'electron';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { viewerLoaded } from './pdf-viewer.mjs';
import { handleDownload } from './session-policy.mjs';
import { secureWebPreferences } from './windows.mjs';

let shared = null;
/** A session of its own, without the network: the window shows one local file. */
function printSession() {
  if (shared) return shared;
  shared = session.fromPartition('opendoc-print');
  shared.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  shared.webRequest.onBeforeRequest((details, callback) => callback({ cancel: /^(https?|wss?|ftp):/i.test(details.url) }));
  shared.on('will-download', (_event, item, contents) => handleDownload(item, contents));
  return shared;
}

const printing = new Map();

/**
 * Print the PDF at `path`, a file already checked. Resolves 'printed' or 'canceled' once the dialog is answered (the window
 * closes), or 'manual' when the window is left open for its own print button. A second request for the same file joins the first.
 */
export function printFile(path, parent) {
  const running = printing.get(path);
  if (running) { running.window.focus(); return running.result; }
  const window = new BrowserWindow({ width: 1000, height: 900, parent, title: basename(path), autoHideMenuBar: true, backgroundColor: '#ffffff', webPreferences: secureWebPreferences({ preload: undefined, session: printSession() }) });
  const result = new Promise(resolve => {
    const done = (value, close) => {
      printing.delete(path);
      resolve(value);
      if (close && !window.isDestroyed()) window.close();
    };
    window.once('closed', () => done('canceled'));
    void (async () => {
      await window.loadURL(pathToFileURL(path).href);
      if (!await viewerLoaded(window.webContents)) return done('manual');
      if (window.isDestroyed()) return;
      window.webContents.print({}, (success, reason) => {
        if (success) done('printed', true);
        else if (/cancel/i.test(reason)) done('canceled', true);
        else { console.warn(`[print] the print dialog did not open: ${reason || 'no reason given'}`); done('manual'); }
      });
    })().catch(error => { console.warn('[print]', error.message); done('manual'); });
  });
  printing.set(path, { window, result });
  return result;
}
