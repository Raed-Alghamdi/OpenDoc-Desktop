// While a page fills the screen, which the workspace page does to present, the display stays awake. And a page command
// that fills the screen needs the page to count it as the user's own action.
import { app, powerSaveBlocker } from 'electron';

const filling = new Set(); // the pages that fill the screen now
let waiting = [];

/** Resolves when no page of the app fills the screen, at once when none does: nothing is to be asked over a presentation. */
export function whenNotPresenting() {
  return filling.size ? new Promise(accept => waiting.push(accept)) : Promise.resolve();
}

export function keepAwakeWhileFullScreen() {
  app.on('web-contents-created', (_event, contents) => {
    let blocker;
    const release = () => {
      if (filling.delete(contents) && !filling.size) for (const accept of waiting.splice(0)) accept();
      if (blocker === undefined) return;
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    };
    contents.on('enter-html-full-screen', () => { filling.add(contents); blocker ??= powerSaveBlocker.start('prevent-display-sleep'); });
    contents.on('leave-html-full-screen', release);
    contents.on('render-process-gone', release);
    contents.on('did-navigate', release);
    contents.on('destroyed', release);
  });
}

/** A click in the menu never reaches the page, and only the user's own action may fill the screen: this stands in for it. */
export async function actAsUser(contents) {
  await contents.executeJavaScript('0', true).catch(() => {});
}
