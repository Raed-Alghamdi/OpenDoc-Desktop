// While a page fills the screen, which the workspace page does to present, the display stays awake. And a page command
// that fills the screen needs the page to count it as the user's own action.
import { app, powerSaveBlocker } from 'electron';

export function keepAwakeWhileFullScreen() {
  app.on('web-contents-created', (_event, contents) => {
    let blocker;
    const release = () => {
      if (blocker === undefined) return;
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    };
    contents.on('enter-html-full-screen', () => { blocker ??= powerSaveBlocker.start('prevent-display-sleep'); });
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
