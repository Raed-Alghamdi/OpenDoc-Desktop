import { documentTexts, pageOfRange, type DocumentText } from '../shared/documentText';
import { findMatches, foldText, type TextMatch } from '../shared/textMatch';
import { type DocumentState, type RenderArtifact } from '../shared/types';
import { minimumQuery, type SearchAnswer, type SearchResult, type SearchSnippet } from '../shared/search';

const documentLimit = 50, snippetLimit = 3;
/** Characters of the line kept before and after its first match. */
const before = 36, after = 90;

export type Searchable = Pick<DocumentState, 'id' | 'name' | 'format' | 'projectId' | 'status' | 'artifact'>;

interface Unit extends DocumentText { folded: string }
interface Indexed {
  /** Every unit's folded text, one per line, to pass over a document that cannot match. */
  all: string;
  units: Unit[];
}

// Folding is the slow part, so its result is kept beside the render it belongs to and goes when that render does. Only the
// folded text: where each character came from is worked out again for the few units a line is quoted from.
const indexes = new WeakMap<RenderArtifact, Indexed>();

/** The runs of text Find in a document reads too, so the bar finds what the search counted. */
function indexOf(artifact: RenderArtifact) {
  let index = indexes.get(artifact);
  if (index) return index;
  // By page, as the find bar steps through them; on one page the order they were written in stays.
  const units = documentTexts(artifact).map(unit => ({ ...unit, folded: foldText(unit.text).folded })).sort((a, b) => a.page - b.page);
  index = { all: units.map(unit => unit.folded).join('\n'), units };
  indexes.set(artifact, index);
  return index;
}

/** The matches in a unit, each with the first page it is seen on. */
const placed = (unit: Unit, query: string) => findMatches(unit.text, query).map(match => ({ unit, match, page: pageOfRange(unit, match.start, match.end) }));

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

/**
 * How often the words stand in a document, as `findMatches` counts: in order and without overlaps. Nothing is folded again for it.
 * A line break separates the units in `all`, and no query holds one, so a match never spans two.
 */
function occurrences({ all: text }: Indexed, wanted: string) {
  let count = 0;
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) count++;
  return count;
}

/** Up to three lines, in the order the find bar steps through the matches: by page. */
function snippetsOf(artifact: RenderArtifact, query: string, wanted: string) {
  const units = indexOf(artifact).units.filter(unit => unit.folded.includes(wanted));
  // Finding a match's place folds its unit again, so no more units are read than the first lines can come from.
  const found: ReturnType<typeof placed> = [];
  for (const unit of units) {
    if (new Set(found.filter(other => other.page <= unit.page).map(other => other.unit)).size >= snippetLimit) break;
    found.push(...placed(unit, query));
  }
  found.sort((a, b) => a.page - b.page);
  const snippets: SearchSnippet[] = [], shown = new Map<Unit, number>();
  for (const { unit, match, page } of found) {
    if (snippets.length === snippetLimit) break;
    // A match already marked in an earlier line needs no line of its own.
    if (match.end <= (shown.get(unit) ?? 0)) continue;
    const line = lineAround(unit.text, match);
    shown.set(unit, line.end);
    snippets.push({ page, blockId: unit.blockId, parts: snippetParts(unit.text, line, found.filter(other => other.unit === unit).map(other => other.match)) });
  }
  return snippets;
}

/**
 * The documents and presentations whose words contain the query, those with most matches first. It reads the last good render
 * of each; one that has none yet, or never had one, is counted instead. A query under two characters finds nothing.
 * `only` narrows it to these documents before the fifty are taken.
 */
export function searchDocuments(states: Iterable<Searchable>, query: string, projectId?: string, only?: ReadonlySet<string>): SearchAnswer {
  const wanted = foldText(query).folded.trim();
  const unsearched = { rendering: 0, failed: 0 };
  const found: (Omit<SearchResult, 'snippets'> & { artifact: RenderArtifact })[] = [];
  if ([...wanted].length >= minimumQuery) for (const state of states) {
    if (projectId && state.projectId !== projectId || only && !only.has(state.id)) continue;
    const { artifact } = state;
    if (!artifact) { unsearched[state.status === 'error' ? 'failed' : 'rendering']++; continue; }
    const matches = occurrences(indexOf(artifact), wanted);
    if (!matches) continue;
    found.push({ id: state.id, name: state.name ?? artifact.meta.title, format: state.format ?? 'document', projectId: state.projectId ?? null, matches, artifact });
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
