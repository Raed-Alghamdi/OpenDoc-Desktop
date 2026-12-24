// Which comments were copied or sent together, kept in this browser's storage until all are resolved, so the app can say
// when the agent is done with them. A view preference of one person, like the waiting cards: never workspace content.

export interface CommentRound { documentId: string; commentIds: string[]; at: number }

export const roundLifetime = 24 * 60 * 60 * 1000;
const storageKey = 'opendoc:comment-rounds';
const limit = 20;

export function parseRounds(text: string | null, now: number): CommentRound[] {
  try {
    const value = JSON.parse(text ?? '[]') as CommentRound[];
    return value.filter(round => typeof round?.documentId === 'string' && Array.isArray(round.commentIds)
      && round.commentIds.every(id => typeof id === 'string') && now - round.at < roundLifetime);
  } catch { return []; }
}

export function commentRounds(now = Date.now()): CommentRound[] {
  try { return parseRounds(localStorage.getItem(storageKey), now); } catch { return []; }
}

function save(rounds: CommentRound[]) {
  try { localStorage.setItem(storageKey, JSON.stringify(rounds.slice(0, limit))); } catch { /* Without storage nothing is said about them. */ }
}

/** One round a document: another one takes the comments of the earlier one with it. */
export function recordRound(documentId: string, commentIds: readonly string[], now = Date.now()) {
  const rounds = commentRounds(now);
  const earlier = rounds.find(round => round.documentId === documentId)?.commentIds ?? [];
  save([{ documentId, commentIds: [...new Set([...commentIds, ...earlier])], at: now }, ...rounds.filter(round => round.documentId !== documentId)]);
}

export function finishRound(documentId: string) {
  save(commentRounds().filter(round => round.documentId !== documentId));
}
