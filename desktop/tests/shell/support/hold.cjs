// Loaded into the app's main process before the app (electron -r), for tests of what the user sees while something takes long. A copy
// (the AppImage's runtime, a backup, the files of a restore), a look at a workspace on a slow disk or the making of a new one waits for as long as a file
// stands for it (hold.mjs).
const { readFileSync } = require('node:fs');
const files = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const { join } = require('node:path');

/** Wait while the file `name` is there and what it says is part of `path`. */
async function held(name, path) {
  for (;;) {
    let what;
    try { what = readFileSync(join(process.env.OPENDOC_TEST_HOLD, name), 'utf8'); } catch { return; }
    if (!String(path).includes(what)) return;
    await new Promise(accept => setTimeout(accept, 40));
  }
}
const { copyFile, cp, mkdtemp, stat } = files;
files.cp = async (from, ...rest) => { await held('copy', from); return cp(from, ...rest); };
files.copyFile = async (from, ...rest) => { await held('copy', from); return copyFile(from, ...rest); };
files.stat = async (path, ...rest) => { await held('look', path); return stat(path, ...rest); };
files.mkdtemp = async (prefix, ...rest) => { await held('make', prefix); return mkdtemp(prefix, ...rest); };
syncBuiltinESMExports();
