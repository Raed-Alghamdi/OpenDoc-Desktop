// The workspace window, on screen before its workspace is open. At launch the app opens the last workspace again, and what comes
// first can take a while: an AppImage copies its runtime, an upgrade makes a backup, a disk is slow. Without a window that looks
// like an app that does not start. So the window comes after a short moment (an answer that is quicker never flashes one), with the
// app's own opening.html in it, and the workspace then loads in the same window. No Electron import, so the rules are tested without
// Electron.

import { basename } from 'node:path';

/** How long the workspace gets before the window comes without it. */
export const momentMs = 250;

export class OpeningWindow {
  /**
   * @param options.path the workspace, as it was saved (see `opens`)
   * @param options.create makes the window and starts its page: { closed, shown() }, two promises (closed; on screen)
   * @param options.onClosed the user closed the window: nothing is opened any more
   */
  constructor({ path, create, onClosed, moment = momentMs }) {
    this.path = path;
    this.name = basename(path); // of what is being opened: the user may choose another one in the menu meanwhile
    this.window = null;
    this.doing = null; // { title, text } while something other than the opening itself takes the time
    this.over = false; // taken by the workspace, put away, or closed
    this.closed = false; // by the user
    this.gaveUp = false;
    this.givenUp = new Promise(accept => { this.giveUp = () => { this.gaveUp = true; accept(); }; }); // the page's "Choose another workspace"
    this.make = () => {
      if (this.over || this.window) return;
      this.window = create();
      void this.window.closed.then(() => { if (!this.over) { this.over = this.closed = true; onClosed(); } });
    };
    this.timer = setTimeout(this.make, moment);
  }

  /**
   * The folder that is really being opened: a saved path can go through a link, and the user may have chosen another workspace in the
   * menu meanwhile. Only that one may go on in this window. A window that is there already keeps its workspace: its session belongs to it.
   */
  opens(root) {
    this.name = basename(root);
    if (!this.window) this.path = root;
  }

  /** Run something that waits for the user: the window is on screen first, or the question would end up behind it. */
  async ask(question) {
    this.hold();
    this.make();
    await this.window?.shown();
    return this.during({ text: 'Waiting for your answer.' }, question);
  }

  /** Run something that takes a while, and say what it is meanwhile. */
  async during(doing, run) {
    this.doing = doing;
    try { return await run(); } finally { this.doing = null; }
  }

  /** No window any more, if there is none yet: something else is about to be on screen. */
  hold() { clearTimeout(this.timer); }

  /** What the page shows. */
  info() { return { name: this.name, title: this.doing?.title ?? '', text: this.doing?.text ?? '' }; }

  /** The workspace goes on in this window (null: it was quicker than the window), or the caller closes it. */
  take() {
    this.hold();
    if (this.over) return null;
    this.over = true;
    return this.window;
  }
}
