// When an agent's work is back. Events go in (the documents, the comments of a round, the window's focus) and notices come
// out, for while nobody is looking at the window; the clock is passed in, so nothing here has a timer.
//
// Three things are worth saying:
//  - a document asked for from Create has arrived and settled. A new folder appears seconds after the request, long before
//    the draft is done, so arrival is not the moment. The skill ends by marking the work `final`; that is preferred, and
//    otherwise a clean render that nothing has touched for two minutes (ten while the document still says `draft`, because
//    the skill marks it so before writing and may read sources for longer than two). The waiting card and its message in
//    the page follow the same moment (`takeSettled`);
//  - the comments of one round (the ones copied or sent together) are resolved: all of them, or some of them once the
//    agent has been quiet for ten minutes, because it leaves open what it cannot do;
//  - a document changed while the user was away, once, after two quiet minutes.
// A draft that does not render is none of these, but an agent mends its own errors within minutes: one left broken for ten
// is said too. What settles while the window has the focus is not said later: the user was there.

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
  /** When it last changed or was last rendering. */
  at: number;
  /** It changed while the user was away, and that has not been said. */
  changed: boolean;
  /** Something was said about it since the user was last here. */
  told: boolean;
}

interface Round {
  ids: Set<string>;
  /** When it was copied or sent. */
  at: number;
  resolved: number;
  open: number;
  /** How many were resolved when the user was last here or last told; not known before the first look at an older round. */
  seen?: number;
}

/**
 * The user's title as one line of plain text, cut at a sensible length; Arabic or Hebrew is isolated from the English around it.
 * The mark before it keeps the line left to right: GNOME takes the direction of a line from its first letter, and without the
 * mark an Arabic title at the start put "is ready" before the name.
 */
export function noticeName(name: string) {
  const line = name.replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  const letters = [...line];
  const cut = letters.length > nameLimit ? `${letters.slice(0, nameLimit - 1).join('').trimEnd()}…` : line;
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(cut) ? `\u200e\u2068${cut}\u2069` : cut;
}

export class WorkWatch {
  private documents = new Map<string, Seen>();
  /** When the library was first loaded. */
  private started?: number;
  /** Asked for from Create and not yet settled. */
  private expected = new Set<string>();
  private settled = new Set<string>();
  /** Settled since `takeSettled` was last asked. */
  private fresh: string[] = [];
  /** Each document's unfinished round of comments. */
  private rounds = new Map<string, Round>();

  constructor(private focused: boolean) {}

  focus(focused: boolean) {
    this.focused = focused;
    if (!focused) return;
    for (const document of this.documents.values()) { document.changed = false; document.told = false; }
    for (const round of this.rounds.values()) if (round.seen !== undefined) round.seen = round.resolved;
  }

  /** The whole library, whenever it is loaded again. The first one is only the starting point. */
  update(list: readonly WatchedDocument[], now: number) {
    const present = new Set(list.map(document => document.id));
    for (const id of this.documents.keys()) if (!present.has(id)) { this.documents.delete(id); this.expected.delete(id); this.settled.delete(id); this.rounds.delete(id); }
    for (const next of list) {
      const before = this.documents.get(next.id);
      if (!before) {
        // A document that was finished before this page was loaded has been quiet since its last change.
        const saved = this.started === undefined ? Date.parse(next.updatedAt ?? '') : NaN;
        this.documents.set(next.id, { ...next, at: saved < now ? saved : now, changed: false, told: false });
        continue;
      }
      // While it renders there is no hash; the first one of a document only says what it already was.
      const hash = next.hash ?? before.hash;
      const updatedAt = next.updatedAt ?? before.updatedAt;
      // Saved source is what counts as an update. The rendered bytes also differ after a plain re-render (a restarted
      // server, a theme), so their hash only says the document is not quiet yet.
      const edited = Boolean(before.updatedAt && updatedAt !== before.updatedAt);
      const busy = edited || Boolean(before.hash && hash !== before.hash) || next.status === 'rendering' || next.status !== before.status;
      this.documents.set(next.id, { ...next, hash, updatedAt, told: before.told,
        at: busy ? now : before.at,
        changed: before.changed || (edited && !this.focused) });
    }
    this.started ??= now;
  }

  /** A document that answers a request made from Create. Saying it again changes nothing. */
  expect(id: string) {
    if (!this.settled.has(id) && this.documents.has(id)) this.expected.add(id);
  }

  /** The comments copied or sent together, and when. A later round of the same document takes in what was still open of the earlier one. */
  round(documentId: string, commentIds: readonly string[], at: number) {
    if (!commentIds.length || this.rounds.get(documentId)?.at === at) return;
    // They were all open then. Of a round from before this page was loaded, some may have been resolved and seen since.
    const seen = this.started !== undefined && at >= this.started ? 0 : undefined;
    this.rounds.set(documentId, { ids: new Set(commentIds), at, resolved: 0, open: commentIds.length, seen });
  }

  /** A document's comments as they are now (deleted ones left out). Returns the notice when its round has just finished. */
  comments(documentId: string, comments: readonly { id: string; status: string }[], now: number): { done: boolean; notice?: Notice } {
    const round = this.rounds.get(documentId);
    if (!round) return { done: true };
    const mine = comments.filter(comment => round.ids.has(comment.id));
    const open = mine.filter(comment => comment.status === 'open').length;
    const resolved = mine.filter(comment => comment.status === 'resolved').length;
    const document = this.documents.get(documentId);
    if (open) {
      if (document && resolved !== round.resolved) document.at = now;
      round.open = open; round.resolved = resolved;
      if (this.focused) round.seen = resolved; else round.seen ??= resolved;
      return { done: false };
    }
    this.rounds.delete(documentId);
    if (!resolved || !document || this.focused) return { done: true };
    document.told = true; document.changed = false;
    return { done: true, notice: { title: `${resolved} ${resolved === 1 ? 'comment' : 'comments'} resolved in ${noticeName(document.name)}`, body: 'Click to see the changes.', documentId } };
  }

  /** Some of a round's comments were resolved while the user was away, and that has not been said. */
  private partly(round?: Round): round is Round {
    return Boolean(round && round.seen !== undefined && round.resolved > round.seen);
  }

  /** When a document will have been quiet long enough, or null when time alone changes nothing. */
  private dueAt(document: Seen): number | null {
    if (document.status === 'rendering') return null;
    const expected = this.expected.has(document.id);
    const round = this.rounds.get(document.id);
    if (!expected && (document.told || this.focused || !(document.changed || this.partly(round)))) return null;
    if (document.status === 'error') return document.at + workingQuietMs;
    if (expected) return document.final ? document.at : document.at + (document.draft ? workingQuietMs : quietMs);
    return document.at + (round ? workingQuietMs : quietMs);
  }

  /** What is due now. */
  due(now: number): Notice[] {
    const first: Notice[] = [];
    const updated: Notice[] = [];
    for (const document of this.documents.values()) {
      const at = this.dueAt(document);
      if (at === null || at > now) continue;
      const expected = this.expected.delete(document.id);
      if (expected) { this.settled.add(document.id); this.fresh.push(document.id); }
      document.changed = false;
      if (this.focused) continue;
      document.told = true;
      const name = noticeName(document.name);
      const documentId = document.id;
      const round = this.rounds.get(document.id);
      if (document.status === 'error') first.push({ title: `${name} needs attention`, body: 'Its latest version has an error. Click to open it.', documentId });
      else if (expected) first.push({ title: `${name} is ready`, body: 'Click to open it.', documentId });
      else if (this.partly(round)) first.push({ title: `${round.resolved} of ${round.resolved + round.open} comments resolved in ${name}`, body: `${round.open} ${round.open === 1 ? 'is' : 'are'} still open. Click to see the changes.`, documentId });
      else updated.push({ title: `${name} was updated`, body: 'Click to open it.', documentId });
      if (round?.seen !== undefined) round.seen = round.resolved;
    }
    return [...first, ...(updated.length > updatesAtOnce ? [{ title: `${updated.length} documents were updated`, body: 'Click to open OpenDoc.' }] : updated)];
  }

  /** The asked-for documents that have settled since the last call, said or not: their cards turn, and keep that beyond a reload. */
  takeSettled(): string[] {
    return this.fresh.splice(0);
  }

  /** The next moment `due` may have something, or null. */
  nextAt(): number | null {
    const times = [...this.documents.values()].flatMap(document => this.dueAt(document) ?? []);
    return times.length ? Math.min(...times) : null;
  }
}
