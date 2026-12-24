// The restart after "Restart to Update". app.relaunch() takes effect at whatever exit comes next, so it is called only when the
// app really quits, and a quit that the user stops with "Stay" forgets it.
import { app } from 'electron';

const relaunch = () => app.relaunch();

export function restartAtQuit() {
  forgetRestart();
  app.once('will-quit', relaunch);
}

export function forgetRestart() {
  app.removeListener('will-quit', relaunch);
}
