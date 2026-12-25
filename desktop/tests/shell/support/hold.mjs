// Holding something back in the app's main process until the test lets go of it (hold.cjs does the waiting).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workDir } from './paths.mjs';

let counter = 0;

/**
 * `args` and `env` are for launchApp. hold('copy', part) holds copies from a path that has `part` in it, hold('look', part) looks
 * at one, hold('make', part) the making of a workspace in one; let('copy') lets go.
 */
export function newHold() {
  const folder = join(workDir, `held-${process.pid}-${++counter}`);
  mkdirSync(folder, { recursive: true });
  return {
    args: ['-r', fileURLToPath(new URL('hold.cjs', import.meta.url))],
    env: { OPENDOC_TEST_HOLD: folder },
    hold: (what, part) => writeFileSync(join(folder, what), part),
    let: what => rmSync(join(folder, what), { force: true }),
  };
}
