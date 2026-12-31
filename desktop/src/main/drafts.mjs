// What the user typed and has not saved or sent lives in the page's session storage, which ends with the window. A log out, a crash or a
// power cut ends the window with no question asked, and quitting asks about text edits alone, so a copy is kept on disk and put back at the
// next start. A save, a discard or sending removes it from there, and "Leave" the text edits. One file for each workspace. No Electron import.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serviceOrigin } from './identity.mjs';

/**
 * The session storage keys of src/app/useTextEditing.ts: a draft, and the save it has sent and not yet seen finished. And that of
 * src/app/keptCorrection.ts: text that the draft could not take in. "Leave" is about these.
 */
const editPrefixes = ['opendoc:text-draft:', 'opendoc:saved-draft:', 'opendoc:kept-text:'];
/** And those of src/app/commentDrafts.ts, src/app/commentEdits.ts and src/app/briefDraft.ts. */
export const draftPrefixes = [...editPrefixes, 'opendoc:comment-drafts:', 'opendoc:comment-edits:', 'opendoc:create-brief'];

/** Run in the page. Null when its storage cannot be read, or when it is another page (the crash screen): neither says anything about the drafts. */
export const readDraftsScript = `(() => { try { return location.origin !== ${JSON.stringify(serviceOrigin)} ? null : Object.keys(sessionStorage).filter(key => ${JSON.stringify(draftPrefixes)}.some(prefix => key.startsWith(prefix))).map(key => [key, sessionStorage.getItem(key)]); } catch { return null; } })()`;

const startsWith = prefixes => ([key]) => prefixes.some(prefix => key.startsWith(prefix));
const isEdit = startsWith(editPrefixes);
const isEntry = entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string' && startsWith(draftPrefixes)(entry);

export const draftsFile = (dataDir, root) => join(dataDir, 'drafts', `${createHash('sha256').update(root).digest('hex').slice(0, 16)}.json`);

/**
 * @param options.read () => the page's entries now, as readDraftsScript answers them. It has to end: everything after it waits.
 */
export function createDraftKeeper({ dataDir, root, read, log = message => console.error(message) }) {
  const file = draftsFile(dataDir, root);
  let stored = [];
  let last = Promise.resolve();
  let waiting = null;
  let forgotten = false;

  /** One after the other, in the order they were asked for. */
  const queue = work => (last = last.then(work).catch(error => log(`Could not keep the unsaved words: ${error.message}`)));

  async function saved() {
    try {
      const copy = JSON.parse(await readFile(file, 'utf8'));
      return copy?.version === 1 && Array.isArray(copy.entries) ? copy.entries.filter(isEntry) : [];
    } catch (error) {
      if (error.code !== 'ENOENT') log(`Could not read the unsaved words: ${error.message}`);
      return [];
    }
  }

  async function store(entries) {
    const kept = entries.filter(entry => isEntry(entry) && !(forgotten && isEdit(entry)));
    if (!kept.length) return rm(file, { force: true });
    await mkdir(join(dataDir, 'drafts'), { recursive: true, mode: 0o700 });
    // Complete on disk before it takes the old one's place.
    await writeFile(`${file}.tmp`, JSON.stringify({ version: 1, root, entries: kept }), { mode: 0o600, flush: true });
    await rename(`${file}.tmp`, file);
  }

  return {
    /** Read what was kept, before the page loads. `held`: what the page itself held a moment ago, which is more and newer. */
    async load(held) { stored = held?.length ? held : await saved(); },
    /** What the page starts with, once: a reload keeps the page's own storage, which is newer. */
    take() { return stored.splice(0); },
    /** Copy what the page holds now. Calls that arrive while one writes are answered by one more after it. */
    keep() {
      return waiting ??= queue(async () => {
        waiting = null; // a change from here on may come too late for this one
        const entries = await read();
        if (Array.isArray(entries)) await store(entries);
      });
    },
    /** The user chose to lose the text edits. None is kept from here on: the window is closing. */
    forget() {
      forgotten = true;
      return queue(async () => {
        const entries = await saved();
        // Where the shorter copy finds no room, the old one goes first: what the user chose to lose must not come back.
        try { await store(entries); } catch {
          await rm(`${file}.tmp`, { recursive: true, force: true });
          await rm(file, { force: true });
          await store(entries);
        }
      });
    },
  };
}
