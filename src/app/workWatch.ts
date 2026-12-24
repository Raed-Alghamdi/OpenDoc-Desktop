// When to say that an agent's work is back, while nobody is looking at the window. Events go in (the documents, the
// comments of a round, the window's focus) and notices come out; the clock is passed in, so nothing here has a timer.
//
// Three things are worth saying:
//  - a document asked for from Create has arrived and settled. A new folder appears seconds after the request, long before
//    the draft is done, so arrival is not the moment. The skill ends by marking the work `final`; that is preferred, and
//    otherwise a clean render that nothing has touched for two minutes (ten while the document still says `draft`, because
//    the skill marks it so before writing and may read sources for longer than two);
//  - every comment of one round (the ones copied or sent together) is resolved;
//  - a document changed while the user was away, once, after two quiet minutes.
// What settles while the window has the focus is not said later: the user was there.

export const quietMs = 2 * 60_000;
export const workingQuietMs = 10 * 60_000;
/** More updates than this at once (a theme changed, a folder synced) are said as one. */
export const updatesAtOnce = 3;
const nameLimit = 80;

export interface WatchedDocument {
  id: string;
  name: string;
  status: 'rendering' | 'ready' | 'error';
  /** The rendered file's hash, when there is one, and when the source files last changed. */
  hash?: string;
  updatedAt?: string;
  final: boolean;
  draft: boolean;
}

export interface Notice { title: string; body: string; documentId?: string }

interface Seen extends WatchedDocument {
  /** When it last changed, or was last not rendered cleanly. */
  at: number;
  /** It changed while the user was away, and that has not been said. */
  changed: boolean;
  /** Something was said about it since the user was last here. */
  told: boolean;
}

/** The user's title as one line of plain text, cut at a sensible length; Arabic or Hebrew is isolated from the English around it. */
export function noticeName(name: string) {
  const line = name.replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  const letters = [...line];
  const cut = letters.length > nameLimit ? `${letters.slice(0, nameLimit - 1).join('').trimEnd()}…` : line;
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(cut) ? `\u2068${cut}\u2069` : cut;
}

export class WorkWatch {
  private documents = new Map<string, Seen>();
  private started = false;
  /** Asked for from Create and not yet settled. */
  private expected = new Set<string>();
  private settled = new Set<string>();
  /** Settled since `takeSettled` was last asked. */
  private fresh: string[] = [];
  /** The comment IDs of each document's unfinished round. */
  private rounds = new Map<string, Set<string>>();

  constructor(private focused: boolean) {}

  focus(focused: boolean) {
    this.focused = focused;
    if (focused) for (const document of this.documents.values()) { document.changed = false; document.told = false; }
  }

  /** The whole library, whenever it is loaded again. The first one is only the starting point. */
  update(list: readonly WatchedDocument[], now: number) {
    const present = new Set(list.map(document => document.id));
    for (const id of this.documents.keys()) if (!present.has(id)) { this.documents.delete(id); this.expected.delete(id); this.rounds.delete(id); }
    for (const next of list) {
      const before = this.documents.get(next.id);
      if (!before) { this.documents.set(next.id, { ...next, at: now, changed: false, told: false }); continue; }
      // While it renders there is no hash; the first one of a document only says what it already was.
      const hash = next.hash ?? before.hash;
      const updatedAt = next.updatedAt ?? before.updatedAt;
      // Saved source is what counts as an update. The rendered bytes also differ after a plain re-render (a restarted
      // server, a theme), so their hash only says the document is not quiet yet.
      const edited = Boolean(before.updatedAt && updatedAt !== before.updatedAt);
      const busy = edited || Boolean(before.hash && hash !== before.hash) || next.status !== 'ready' || before.status !== 'ready';
      this.documents.set(next.id, { ...next, hash, updatedAt, told: before.told,
        at: busy ? now : before.at,
        changed: before.changed || (edited && this.started && !this.focused) });
    }
    this.started = true;
  }

  /** A document that answers a request made from Create. Saying it again changes nothing. */
  expect(id: string) {
    if (!this.settled.has(id) && this.documents.has(id)) this.expected.add(id);
  }

  /** The comments copied or sent together. A later round of the same document takes in what was still open of the earlier one. */
  round(documentId: string, commentIds: readonly string[]) {
    if (commentIds.length) this.rounds.set(documentId, new Set(commentIds));
  }

  /** A document's comments as they are now (deleted ones left out). Returns the notice when its round has just finished. */
  comments(documentId: string, comments: readonly { id: string; status: string }[]): { done: boolean; notice?: Notice } {
    const round = this.rounds.get(documentId);
    if (!round) return { done: true };
    const mine = comments.filter(comment => round.has(comment.id));
    if (mine.some(comment => comment.status === 'open')) return { done: false };
    this.rounds.delete(documentId);
    const resolved = mine.filter(comment => comment.status === 'resolved').length;
    const document = this.documents.get(documentId);
    if (!resolved || !document || this.focused) return { done: true };
    document.told = true; document.changed = false;
    return { done: true, notice: { title: `${resolved} ${resolved === 1 ? 'comment' : 'comments'} resolved in ${noticeName(document.name)}`, body: 'Click to see the changes.', documentId } };
  }

  /** When a document will have been quiet long enough, or null when time alone changes nothing. */
  private dueAt(document: Seen): number | null {
    if (document.status !== 'ready') return null;
    if (this.expected.has(document.id)) return document.final ? document.at : document.at + (document.draft ? workingQuietMs : quietMs);
    if (!document.changed || document.told || this.focused) return null;
    return document.at + (this.rounds.has(document.id) ? workingQuietMs : quietMs);
  }

  /** What is due now. */
  due(now: number): Notice[] {
    const ready: Notice[] = [];
    const updated: Notice[] = [];
    for (const document of this.documents.values()) {
      const at = this.dueAt(document);
      if (at === null || at > now) continue;
      const expected = this.expected.delete(document.id);
      if (expected) { this.settled.add(document.id); this.fresh.push(document.id); }
      document.changed = false;
      if (this.focused) continue;
      document.told = true;
      const title = `${noticeName(document.name)} ${expected ? 'is ready' : 'was updated'}`;
      (expected ? ready : updated).push({ title, body: 'Click to open it.', documentId: document.id });
    }
    return [...ready, ...(updated.length > updatesAtOnce ? [{ title: `${updated.length} documents were updated`, body: 'Click to open OpenDoc.' }] : updated)];
  }

  /** The asked-for documents that have settled since the last call, said or not: the caller keeps that beyond a reload. */
  takeSettled(): string[] {
    return this.fresh.splice(0);
  }

  /** The next moment `due` may have something, or null. */
  nextAt(): number | null {
    const times = [...this.documents.values()].flatMap(document => this.dueAt(document) ?? []);
    return times.length ? Math.min(...times) : null;
  }
}
