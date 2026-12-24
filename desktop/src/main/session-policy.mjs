// Hardening applied to every Electron session the app's windows use (the shell's own, and one per workspace).
import { BrowserWindow, app, dialog, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { copyFile, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { contentSecurityPolicy, crossOriginMutation, inlineScriptHashes, isIndexPage, isWebLink, originOf, permissionAllowed, requestAllowed } from './policy.mjs';
import { serveShell } from './shell-pages.mjs';
import { shellHost, shellScheme } from './identity.mjs';

/** Resolves true when the system took the link; a caller with something to say when it did not can ask. */
export function openExternal(url) {
  if (!isWebLink(url)) return Promise.resolve(false);
  return shell.openExternal(url).then(() => true, error => { console.error('Could not open a link:', error.message); return false; });
}

/** A file name from the server is a name, never a path. */
export function safeFileName(name) {
  const cleaned = basename(String(name || 'download')).replace(/[\u0000-\u001f<>:"|?*\\/]/g, '_').trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'download';
}

/** Why a file could not be written, for a person. */
const notSaved = {
  EACCES: 'You do not have permission to write to that folder.',
  EPERM: 'You do not have permission to write to that folder.',
  EROFS: 'That folder is on a disk that can only be read.',
  ENOSPC: 'There is not enough free space there.',
};

/** Ask where the copy goes, and ask again for as long as it cannot be written there and the user wants to go on. */
async function saveCopy(temporary, name, parent) {
  const show = (method, options) => parent && !parent.isDestroyed() ? dialog[method](parent, options) : dialog[method](options);
  for (;;) {
    const choice = await show('showSaveDialog', { title: 'Save a copy', defaultPath: join(app.getPath('downloads'), name) });
    if (choice.canceled || !choice.filePath) return;
    try {
      await rename(temporary, choice.filePath).catch(() => copyFile(temporary, choice.filePath));
      return;
    } catch (error) {
      console.error('Could not save the download:', error.message);
      // The marks keep an Arabic name from turning the sentence around, as in a notification (workWatch.ts).
      const answer = await show('showMessageBox', { type: 'error', title: 'The copy was not saved', message: `\u200e\u2068${basename(choice.filePath)}\u2069 was not saved.`, detail: notSaved[error.code] ?? error.message, buttons: ['Choose another folder', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true });
      if (answer.response !== 0) return;
    }
  }
}

/**
 * Downloads end in a save dialog. The file arrives in a temporary place first, then the dialog asks where it goes,
 * and a cancelled dialog throws it away. (Electron's own dialog cannot be answered by a test; this one can.)
 */
export function handleDownload(item, contents) {
  const name = safeFileName(item.getFilename());
  const temporary = join(app.getPath('temp'), `opendoc-download-${randomUUID()}`);
  item.setSavePath(temporary);
  // A link that opens a file in a new window (target="_blank") becomes a download for a type the viewer cannot show,
  // such as a PowerPoint file: that window has nothing to show, so it closes once the download is dealt with.
  const opened = contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null;
  const blank = opened?.getParentWindow() && ['', 'about:blank'].includes(contents.getURL()) ? opened : null;
  item.once('done', async (_event, state) => {
    try {
      if (state !== 'completed') return;
      const parent = blank?.getParentWindow() ?? opened;
      await saveCopy(temporary, name, parent);
    } catch (error) {
      console.error('Could not save the download:', error.message);
    } finally {
      await rm(temporary, { force: true });
      if (blank && !blank.isDestroyed()) blank.close();
    }
  });
}

/**
 * Call once for each session. `ses` is an Electron Session.
 * @param workspace what the session serves, read each time so a restarted service is found at once:
 *   { origins(): string[], transport(): the current transport or null }
 */
export function applySessionPolicy(ses, workspace) {
  ses.setSpellCheckerEnabled(false); // The spell checker downloads dictionaries from the network.
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => callback(permissionAllowed(permission) && workspace.origins().includes(originOf(details.requestingUrl))));
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) => permissionAllowed(permission) && workspace.origins().includes(requestingOrigin));
  ses.setDevicePermissionHandler(() => false);
  // Cancelled: other addresses, and changes to the service that the app's own page did not make.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !requestAllowed(details.url, workspace.origins()) || crossOriginMutation(details, workspace.origins()) }));
  ses.on('will-download', (_event, item, contents) => handleDownload(item, contents));

  // The page talks to the service only through the main process: it adds the content security policy and carries
  // each request to the service host. No route is answered here; the service answers all of them.
  const forward = async request => {
    const transport = workspace.transport();
    // Only the service's own address is answered (any other host gets 403), and nothing is sent to a transport that was closed.
    if (!transport || originOf(request.url) !== transport.origin) return new Response('Not found.', { status: 403 });
    if (!transport.running) return new Response('The OpenDoc service is not running.', { status: 503 });
    let response;
    try { response = await transport.handle(request); }
    catch (error) {
      console.error('The service failed to answer:', error?.message ?? error);
      return new Response('The OpenDoc service failed to answer.', { status: 500 });
    }
    const headers = new Headers(response.headers);
    // The start page carries a small inline script. The policy names its hash, computed from the page as the service sends it
    // (the workspace's own build, so a change to the script in a new version is picked up without a change here).
    let body = response.body;
    let scriptHashes = [];
    if (request.method === 'GET' && response.status === 200 && isIndexPage(request.url) && /^text\/html/i.test(headers.get('content-type') ?? '')) {
      body = new Uint8Array(await response.arrayBuffer());
      scriptHashes = inlineScriptHashes(new TextDecoder().decode(body));
    }
    // The app's policy is added next to the service's own (for example default-src 'none'; sandbox on SVG assets). Several
    // policies all apply, and the stricter one wins, so the service's policy is never replaced. Other headers pass through.
    headers.append('Content-Security-Policy', contentSecurityPolicy({ scriptHashes }));
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  };
  // One handler for the app's scheme: app://shell is the shell's own pages, app://opendoc is the service. Any other host is refused.
  ses.protocol.handle(shellScheme, request => {
    const url = new URL(request.url);
    return url.host === shellHost ? serveShell(request) : forward(request);
  });
}
