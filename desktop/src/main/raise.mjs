// Bringing the window forward when the app was asked for from outside (a second start, a file opened with it, a click on a
// notification). Under Wayland the desktop may refuse: the window stays behind, and nothing seems to have happened. Then
// the system is asked to say that the app is ready. No Electron import.
import { notificationsOn } from './notices.mjs';

const bring = window => {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
};

/**
 * @param options.Notification Electron's
 * @param options.focused () => whether any window of the app has the focus
 * @returns (window) => brings it forward
 */
export function createRaiser({ Notification, config, focused, platform = process.platform, waitMs = 800, log = message => console.log(`[window] ${message}`) }) {
  let note = null;
  let timer;

  async function say(window) {
    if (window.isDestroyed() || focused() || !Notification.isSupported() || !(await notificationsOn(config))) return;
    note?.close();
    const shown = note = new Notification({ title: 'OpenDoc Desktop is ready', body: 'Its window is behind your other windows.' });
    // A click on this one is not answered with another one.
    shown.on('click', () => { if (!window.isDestroyed()) bring(window); });
    window.once('focus', () => shown.close());
    shown.show();
  }

  return window => {
    bring(window);
    clearTimeout(timer);
    // The focus comes a moment after it is asked for. Elsewhere the system never refuses the app's own window.
    if (platform === 'linux') timer = setTimeout(() => void say(window).catch(error => log(`could not say that the app is ready: ${error.message}`)), waitMs);
  };
}
