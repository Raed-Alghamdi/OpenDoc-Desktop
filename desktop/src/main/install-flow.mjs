// Restart to Update of a deb, rpm or pacman install. The system's installer replaces the app's own files one after the other, and
// what starts from them meanwhile is half old and half new: a worker of the service stops with a crash report. So the workspace is
// closed first, a small window waits in its place, and unless the update was installed the workspace opens again.
// The shell is reached through `host`.
const cancelled = { outcome: 'cancelled' };
const nothing = { outcome: 'none' }; // the user stays, or the app is quitting: there is nothing to say
const patience = 60_000; // an installer that takes longer probably waits for another one: some do, for as long as it takes, and say nothing

export class InstallFlow {
  /**
   * @param host.busy() why the workspace cannot be closed now, as a sentence, or null
   * @param host.root() the open workspace, or the one whose folder the picker waits for, or null
   * @param host.leave(left) close the open workspace, asking about unsaved edits. Resolves true, false when the user stays or the app is
   *   quitting, or a sentence: why it has to stay open. `left` runs once its window is closed, before its service is stopped
   * @param host.wait() put up the waiting window, and take every other window away
   * @param host.back(root) open the workspace again, or the picker for null, and take the waiting window away; false when the app is quitting
   * @param host.quit() end the app
   */
  constructor(host) {
    this.host = host;
    this.active = false; // from the click on, and for good once the update is installed: nothing else may open or start
    this.running = false; // while the waiting window has something to wait for
    this.signal = null; // reaches the installer that runs (privileged-install.mjs, onStart)
    this.since = null; // when the installer was first seen to be root's
    this.givenUp = false;
    this.quits = false; // the user quit meanwhile, so nothing opens again
  }

  /** Run `install(onStart)` with the workspace closed. Resolves its result once the workspace is back, or { outcome: 'busy', message } or 'none'. */
  async run(install) {
    const { host } = this;
    const message = host.busy();
    if (message) return { outcome: 'busy', message };
    const root = host.root();
    let result = cancelled;
    this.active = true; // before the user is asked, or the page is waited for: what opens in that time would run beside the installer
    try {
      const closed = await host.leave(() => this.#wait());
      if (closed !== true) { this.active = false; return closed ? { outcome: 'busy', message: closed } : nothing; }
      if (!this.running) await this.#wait(); // no workspace was open
      if (!this.givenUp) result = await install(signal => { this.signal = signal; if (this.givenUp) signal('SIGTERM'); });
    } catch (error) {
      console.error('The update could not be installed:', error);
      result = { outcome: 'failed', message: error.message };
    } finally {
      this.running = false;
      this.signal = null;
    }
    if (result.outcome === 'installed') return result; // the app restarts
    if (this.quits) { host.quit(); return nothing; }
    this.active = false;
    return await host.back(root) ? result : nothing;
  }

  #wait() {
    Object.assign(this, { running: true, since: null, givenUp: false, quits: false });
    return this.host.wait();
  }

  /**
   * Cancel in the waiting window, closing it, or a quit. True while the window and the app have to stay. The installer is ended only as
   * long as the password is asked for: after that it is root's, the system refuses the signal, and the app waits for it.
   */
  giveUp({ quit = false } = {}) {
    if (!this.running) return false;
    this.quits ||= quit;
    if (!this.signal || this.signal('SIGTERM')) this.givenUp = true;
    return true;
  }

  /** The waiting window's line, and whether its Cancel is there. An installer that takes no signal has been given the password. */
  get shown() {
    if (!this.running) return {};
    if (this.givenUp) return { lede: null, text: 'Cancelling…', cancel: false }; // the app does not restart any more
    if (this.signal && !this.signal(0)) {
      this.since ??= Date.now();
      return { text: Date.now() - this.since < patience ? 'This can take a minute.' : 'Still installing. It may be waiting for another installation.', cancel: false };
    }
    return { text: 'Enter your password when your system asks for it.', cancel: true };
  }
}
