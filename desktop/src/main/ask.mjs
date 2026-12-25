// The system's dialogs, all but Leave or Stay (windows.mjs). They go through here so that the app knows while one waits for its answer:
// the window it belongs to is not taken away then (install-flow.mjs), because the dialog would stay behind on the screen.
import { dialog } from 'electron';

let open = 0;

/** Electron's dialog `name`: over `parent` when there is such a window, else on its own (Electron takes no empty parent). */
export function ask(name, parent, options) {
  return asked(parent && !parent.isDestroyed() ? dialog[name](parent, options) : dialog[name](options));
}

/** A question the app did not open with ask(), the print dialog: `answer` settles once it is answered. */
export async function asked(answer) {
  open += 1;
  try { return await answer; } finally { open -= 1; }
}

export const asking = () => open > 0;
