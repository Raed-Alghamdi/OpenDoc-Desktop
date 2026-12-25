// Unsaved text edits live in the page's session storage, which ends with the window. A log out, a crash or a power cut ends
// the window with no question asked, so a copy of them is kept on disk and put back at the next start. A save, a discard or
// "Leave" removes it. One file for each workspace. No Electron import.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The session storage keys of src/app/useTextEditing.ts: a draft, and the save it has sent and not yet seen finished. */
export const draftPrefixes = ['opendoc:text-draft:', 'opendoc:saved-draft:'];

/** Run in the page. Null when its storage cannot be read, which says nothing about the drafts. */
export const readDraftsScript = `(() => { try { return Object.keys(sessionStorage).filter(key => ${JSON.stringify(draftPrefixes)}.some(prefix => key.startsWith(prefix))).map(key => [key, sessionStorage.getItem(key)]); } catch { return null; } })()`;

const isEntry = entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string' && draftPrefixes.some(prefix => entry[0].startsWith(prefix));

export const draftsFile = (dataDir, root) => join(dataDir, 'drafts', `${createHash('sha256').update(root).digest('hex').slice(0, 16)}.json`);

/**
 * @param options.read () => the page's entries now, as readDraftsScript answers them
 */
export function createDraftKeeper({ dataDir, root, read, log = message => console.error(message) }) {
  const file = draftsFile(dataDir, root);
  let stored = [];
  let running = null;
  let again = false;
  let forgotten = false;

  async function write() {
    const entries = await read();
    if (!Array.isArray(entries) || forgotten) return;
    const kept = entries.filter(isEntry);
    if (!kept.length) return rm(file, { force: true });
    await mkdir(join(dataDir, 'drafts'), { recursive: true, mode: 0o700 });
    // Complete on disk before it takes the old one's place.
    await writeFile(`${file}.tmp`, JSON.stringify({ version: 1, root, entries: kept }), { mode: 0o600, flush: true });
    await rename(`${file}.tmp`, file);
  }

  return {
    /** Read what was kept, before the page loads. `held`: what the page itself held a moment ago, which is more and newer. */
    async load(held) {
      if (held?.length) { stored = held; return; }
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        stored = saved?.version === 1 && Array.isArray(saved.entries) ? saved.entries.filter(isEntry) : [];
      } catch (error) { if (error.code !== 'ENOENT') log(`Could not read the unsaved edits: ${error.message}`); }
    },
    /** What the page starts with, once: a reload keeps the page's own storage, which is newer. */
    take() { return stored.splice(0); },
    /** The page's drafts changed. Calls that arrive while one writes are answered by one more write after it. */
    keep() {
      if (running) { again = true; return running; }
      running = (async () => {
        do {
          again = false;
          await write().catch(error => log(`Could not keep the unsaved edits: ${error.message}`));
        } while (again);
        running = null;
      })();
      return running;
    },
    /** The user chose to lose them. Nothing is kept from here on: the window is closing. */
    async forget() {
      forgotten = true;
      await running;
      await rm(file, { force: true }).catch(error => log(`Could not remove the unsaved edits: ${error.message}`));
    },
  };
}
