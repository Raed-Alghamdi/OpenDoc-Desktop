import { findMatches, foldText, type TextMatch } from '../shared/textMatch';
import { type DocumentState, type RenderArtifact } from '../shared/types';
import { minimumQuery, type SearchAnswer, type SearchResult, type SearchSnippet } from '../shared/search';

const documentLimit = 50, snippetLimit = 3;
/** Characters of the line kept before and after its first match. */
const before = 36, after = 90;

export type Searchable = Pick<DocumentState, 'id' | 'name' | 'format' | 'projectId' | 'status' | 'artifact'>;

interface Indexed {
  /** Every block's folded text, one per line, to pass over a document that cannot match. */
  all: string;
  blocks: { id: string; text: string; folded: string }[];
  /** The page each block starts on, and whether it runs onto another. */
  pages: Map<string, { first: number; split: boolean }>;
}

// Folding is the slow part, so its result is kept beside the render it belongs to and goes when that render does. Only the
// folded text: where each character came from is worked out again for the few blocks a line is quoted from.
const indexes = new WeakMap<RenderArtifact, Indexed>();

/** A block's text is its own: a nested block's words belong to the nested block alone, so nothing is counted twice. */
function indexOf(artifact: RenderArtifact) {
  let index = indexes.get(artifact);
  if (index) return index;
  const pages: Indexed['pages'] = new Map();
  artifact.pages.forEach((page, number) => {
    for (const { id } of page.fragments) {
      const known = pages.get(id);
      if (!known) pages.set(id, { first: number + 1, split: false });
      else if (known.first !== number + 1) known.split = true;
    }
  });
  const blocks = Object.entries(artifact.blocks).filter(([, block]) => block.text).map(([id, { text }]) => ({ id, text, folded: foldText(text).folded }));
  index = { all: blocks.map(block => block.folded).join('\n'), blocks, pages };
  indexes.set(artifact, index);
  return index;
}

/** The page of each match in a block that runs over pages, from where its text fields' lines were laid out. */
function matchPages(artifact: RenderArtifact, blockId: string, query: string) {
  return (artifact.textTargets ?? []).filter(target => target.blockId === blockId)
    .flatMap(target => findMatches(target.text, query).map(match => target.lines.find(line => line.start <= match.start && line.end > match.start)?.page));
}

/** Where the line starts and ends: at a space where there is one, and never inside a surrogate pair. */
function lineAround(text: string, match: TextMatch) {
  let start = Math.max(0, match.start - before), end = Math.min(text.length, match.end + after);
  if (start > 0) {
    const space = text.slice(start - 1, match.start).search(/\s/);
    if (space >= 0) start += space;
    else if (/[\udc00-\udfff]/.test(text[start])) start--;
  }
  if (end < text.length) {
    const space = /\s\S*$/.exec(text.slice(match.end, end + 1));
    if (space) end = match.end + space.index;
    else if (/[\udc00-\udfff]/.test(text[end])) end++;
  }
  return { start, end };
}

/** Plain text in parts, the matches marked. */
function snippetParts(text: string, { start, end }: { start: number; end: number }, matches: TextMatch[]) {
  const parts: SearchSnippet['parts'] = [];
  const add = (from: number, to: number, match?: true) => {
    const piece = text.slice(from, to).replace(/\s+/g, ' ');
    if (piece) parts.push(match ? { text: piece, match } : { text: piece });
  };
  let at = start;
  for (const match of matches) {
    if (match.start < at || match.end > end) continue;
    add(at, match.start); add(match.start, match.end, true); at = match.end;
  }
  add(at, end);
  if (start > 0) parts.unshift({ text: '…' });
  if (end < text.length) parts.push({ text: '…' });
  return parts;
}

/** As `findMatches` counts: in order and without overlaps. */
function occurrences(text: string, wanted: string) {
  let count = 0;
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) count++;
  return count;
}

function snippetsOf(artifact: RenderArtifact, query: string, wanted: string) {
  const index = indexOf(artifact);
  const snippets: SearchSnippet[] = [];
  for (const block of index.blocks) {
    if (snippets.length === snippetLimit) break;
    if (!block.folded.includes(wanted)) continue;
    const matches = findMatches(block.text, query);
    const at = index.pages.get(block.id);
    const pages = at?.split ? matchPages(artifact, block.id, query) : undefined;
    let shown = 0;
    for (let number = 0; number < matches.length && snippets.length < snippetLimit; number++) {
      // A match already marked in the line before needs no line of its own.
      if (matches[number].end <= shown) continue;
      const line = lineAround(block.text, matches[number]);
      shown = line.end;
      snippets.push({ page: pages?.[number] ?? at?.first ?? 1, blockId: block.id, parts: snippetParts(block.text, line, matches) });
    }
  }
  return snippets;
}

/**
 * The documents and presentations whose words contain the query, those with most matches first. It reads the last good render
 * of each; one that has none yet, or never had one, is counted instead. A query under two characters finds nothing.
 */
export function searchDocuments(states: Iterable<Searchable>, query: string, projectId?: string): SearchAnswer {
  const wanted = foldText(query).folded.trim();
  const unsearched = { rendering: 0, failed: 0 };
  const found: (Omit<SearchResult, 'snippets'> & { artifact: RenderArtifact })[] = [];
  if ([...wanted].length >= minimumQuery) for (const state of states) {
    if (projectId && state.projectId !== projectId) continue;
    const { artifact } = state;
    if (!artifact) { unsearched[state.status === 'error' ? 'failed' : 'rendering']++; continue; }
    const index = indexOf(artifact);
    if (!index.all.includes(wanted)) continue;
    // A line break separates the blocks in `all`, and no query holds one, so a match never spans two.
    found.push({ id: state.id, name: state.name ?? artifact.meta.title, format: state.format ?? 'document', projectId: state.projectId ?? null, matches: occurrences(index.all, wanted), artifact });
  }
  found.sort((a, b) => b.matches - a.matches || a.name.localeCompare(b.name));
  return { results: found.slice(0, documentLimit).map(({ artifact, ...result }) => ({ ...result, snippets: snippetsOf(artifact, query, wanted) })), total: found.length, unsearched };
}

/**
 * Folds each new render ahead of the first search, one document per turn of the event loop so requests are answered between
 * them. Without it that search would wait for every document at once. Returns what to call when the renders change.
 */
export function searchWarmer(states: () => Iterable<Searchable>) {
  let queued = false;
  const step = () => {
    for (const { artifact } of states()) {
      if (artifact && !indexes.has(artifact)) { indexOf(artifact); setImmediate(step); return; }
    }
    queued = false;
  };
  return () => { if (!queued) { queued = true; setImmediate(step); } };
}
