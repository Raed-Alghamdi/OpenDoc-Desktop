import type { RenderArtifact, ReviewIssue } from '../shared/types';
import type { TextMisfit, TextTarget } from '../shared/selection';
import { quotedText } from '../shared/quoted';

// What the page says about a draft whose text does not fit its place, or that leaves out one that has to be there. The issues
// name blocks and containers, for agents; the person who typed gets their own words and the page.

/** One value that a draft changes: what the document has there, and what was typed. */
export interface DraftValue { bindingId?: string; before: string; after: string }

const holds = (target: TextTarget, value: DraftValue) => !!value.bindingId && target.runs.some(run => run.source?.bindingId === value.bindingId);
const targetIn = (artifact: RenderArtifact, id: string) => artifact.textTargets?.find(target => target.id === id);
/** One that is longer than the rest of its page has no lines there: its beginning is gone, and what stood above it in the same place. */
const isLost = (target: TextTarget) => !target.lines.length && !!target.text.trim();
/** How much more room a text takes than before: down over all of its lines, or across by the widest. */
function growth(target: TextTarget, before: TextTarget | undefined, across: boolean) {
  if (isLost(target)) { const letters = target.text.length - (before?.text.length ?? 0); return letters > 0 ? 1e6 + letters : 0; }
  const size = (lines: TextTarget['lines']) => across ? Math.max(0, ...lines.map(line => line.width)) : lines.reduce((sum, line) => sum + line.height, 0);
  return size(target.lines) - size(before?.lines ?? []);
}

/**
 * The text that is to be shortened. The issue has the line that is out of its place, and that is often not the text that takes
 * the room: a longer one above pushed it there. So it is the changed text that grew most, among those in the same place.
 */
function tooLong(issue: ReviewIssue, saved: RenderArtifact, draft: RenderArtifact, values: DraftValue[]) {
  const { bounds, clippingBounds: clip } = issue, changed = (draft.textTargets ?? []).filter(target => values.some(value => holds(target, value)));
  const inBlock = changed.filter(target => target.blockId === issue.blockId);
  const out = inBlock.find(target => target.lines.some(line => line.x === bounds?.x && line.y === bounds?.y)) ?? (inBlock.length === 1 ? inBlock[0] : undefined);
  if (!bounds) return out;
  const place = clip ?? { x: 0, y: 0, ...draft.pages[(issue.page ?? 1) - 1] };
  const across = Math.max(bounds.x + bounds.width - place.x - place.width, place.x - bounds.x) > Math.max(0, bounds.y + bounds.height - place.y - place.height);
  const flowed = issue.code === 'slide-page-count', slide = (id: string | undefined) => id && draft.blocks[id]?.slideId;
  const near = (target: TextTarget) => {
    if (target === out) return true;
    if (slide(target.blockId) !== slide(issue.blockId)) return false;
    const lost = isLost(target), lines = lost ? targetIn(saved, target.id)?.lines ?? [] : target.lines;
    return flowed || lines.some(line => line.page === issue.page && line.x > place.x - 1 && line.x < place.x + place.width && line.y > place.y - 1 && (lost || line.y < bounds.y + bounds.height));
  };
  const grown = changed.filter(near).map(target => ({ target, by: growth(target, targetIn(saved, target.id), across) })).filter(item => item.by > 0.5);
  return grown.sort((a, b) => b.by - a.by)[0]?.target ?? out;
}

/** Those stay where they stood, so that the page still has something to click and to show. */
export function keepPlaces(saved: RenderArtifact, draft: RenderArtifact) {
  for (const target of draft.textTargets ?? []) if (isLost(target)) {
    target.lines = targetIn(saved, target.id)?.lines.map(line => ({ ...line, start: Math.min(line.start, target.text.length), end: Math.min(line.end, target.text.length) })) ?? [];
  }
}

/** The sentence about the texts of a draft that do not fit, and the place of the first. The preview shows it, and Save refuses with it. */
export function draftMisfit(saved: RenderArtifact, draft: RenderArtifact, values: DraftValue[]): TextMisfit | undefined {
  const errors = (draft.issues ?? []).filter(issue => issue.severity === 'error').sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  if (!errors.length) return undefined;
  const unit = draft.format === 'presentation' ? 'slide' : 'page';
  const found = new Map<DraftValue, { page: number; blockId: string; targetId: string }>();
  for (const issue of errors) {
    const target = tooLong(issue, saved, draft, values), value = target && values.find(item => holds(target, item));
    if (value && !found.has(value)) found.set(value, { page: issue.page ?? target.lines[0]?.page ?? 1, blockId: target.blockId, targetId: target.id });
  }
  const [first] = found;
  if (!first) {
    const { page, blockId } = errors[0];
    return { message: `Something ${page ? `on ${unit} ${page} ` : ''}no longer fits. Shorten what you changed${page ? ' there' : ''}, then save.`, page: page ?? 1, blockId };
  }
  const text = quotedText(first[0].after), place = `on ${unit} ${first[1].page}`;
  return { message: found.size > 1 ? `${found.size} texts do not fit their places. The first is ${text} ${place}. Shorten them, then save.` : `${text} does not fit its place ${place}. Shorten it, then save.`, ...first[1] };
}

/** A draft that gives no pages at all: a component refuses an empty text, such as a heading, or one too long to keep together. Which one, and where. */
export function draftRefusal(saved: RenderArtifact, message: string, values: DraftValue[]): TextMisfit | undefined {
  const places = values.flatMap(value => (saved.textTargets ?? []).filter(target => holds(target, value)).map(target => ({ value, target })));
  const empty = /\bnonempty\b|\bneeds a short\b/.test(message) ? places.filter(({ value }) => !value.after.trim()) : [];
  const long = /\btoo long\b|\bneeds a short\b/.test(message) ? places.sort((a, b) => b.value.after.length - a.value.after.length) : [];
  // The message names the block, or the component it is a part of. The title of the whole document has none.
  const words = message.split(/[\s:]+/), from = empty.length ? empty : long;
  const named = (fits: (blockId: string, word: string) => boolean) => words.flatMap(word => from.filter(({ target }) => fits(target.blockId, word)))[0];
  const found = named((id, word) => id === word) ?? named((id, word) => id.startsWith(`${word}-`)) ?? from.find(({ value }) => value.before.trim() === saved.meta.title.trim()) ?? from[0];
  if (!found) return undefined;
  const { value, target } = found, page = target.lines[0]?.page ?? 1, place = `on ${saved.format === 'presentation' ? 'slide' : 'page'} ${page}`;
  return {
    message: empty.length ? `The text that said ${quotedText(value.before)} ${place} cannot be left empty. Type something there, then save.` : `${quotedText(value.after)} does not fit its place ${place}. Shorten it, then save.`,
    page, blockId: target.blockId, targetId: target.id,
  };
}

/** Refuses a preview or a save. The page shows `misfit`; the message may be the renderer's own, for whoever else asks. */
export class MisfitError extends Error {
  constructor(readonly misfit: TextMisfit, message = misfit.message) { super(message); this.name = 'MisfitError'; }
}
