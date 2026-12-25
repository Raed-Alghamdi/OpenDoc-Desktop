import { isDeepStrictEqual } from 'node:util';
import type { RenderArtifact, ReviewIssue } from '../shared/types';
import type { TextMisfit, TextTarget } from '../shared/selection';
import { quotedText } from '../shared/quoted';
import { tolerance } from './preflight';

// What the page says about a draft whose text does not fit its place, or that leaves out one that has to be there. The issues
// name blocks and containers, for agents; the person who typed gets their own words and the page.

/** One value that a draft changes: what the document has there, and what was typed. With its place in the text of a data file. */
export interface DraftValue { bindingId?: string; before: string; after: string; field?: { text: string; start: number; end: number } }

const holds = (target: TextTarget, value: DraftValue) => !!value.bindingId && target.runs.some(run => run.source?.bindingId === value.bindingId);
const targetIn = (artifact: RenderArtifact, id: string) => artifact.textTargets?.find(target => target.id === id);
/** One that is longer than the rest of its page has no lines there: its beginning is gone, and what stood above it in the same place. */
const isLost = (target: TextTarget) => !target.lines.length && !!target.text.trim();
/** How much more room a text takes than before: down over all of its lines, or across by the widest. */
function growth(target: TextTarget, saved: RenderArtifact, across: boolean) {
  const before = targetIn(saved, target.id), [first] = before?.lines ?? [];
  if (isLost(target)) {
    // With as many letters on a line as before. One that has room like that was only covered by another, which ran over it.
    const height = before && first ? target.text.length / before.text.length * before.lines.length * first.height : Infinity;
    return first && first.y + height < saved.pages[first.page - 1].height ? 0 : 1e6 + target.text.length;
  }
  const size = (lines: TextTarget['lines']) => across ? Math.max(0, ...lines.map(line => line.width)) : lines.reduce((sum, line) => sum + line.height, 0);
  return size(target.lines) - size(before?.lines ?? []);
}

type Box = NonNullable<ReviewIssue['bounds']>;
const startsIn = (line: Box, box: Box) => line.x > box.x - 1 && line.x < box.x + box.width && line.y > box.y - 1 && line.y < box.y + box.height;

/**
 * The text that is to be shortened. The issue has the line or the box that is out of its place. If its own text grew by no less
 * than all sticks out of that place, it is this one: without it all would fit. Otherwise a text above pushed it out, and it is the
 * changed text that grew most among those that stand in the same place.
 */
function tooLong(issue: ReviewIssue, errors: ReviewIssue[], changed: TextTarget[], saved: RenderArtifact, draft: RenderArtifact) {
  const { bounds } = issue, inBlock = changed.filter(target => target.blockId === issue.blockId);
  const line = inBlock.find(target => target.lines.some(line => line.x === bounds?.x && line.y === bounds?.y)), out = line ?? (inBlock.length === 1 ? inBlock[0] : undefined);
  if (!bounds) return out;
  const placeOf = ({ page = 1, clippingBounds }: ReviewIssue): Box => clippingBounds ?? { x: 0, y: 0, width: draft.pages[page - 1].width, height: draft.pages[page - 1].height };
  const place = placeOf(issue), flowed = issue.code === 'slide-page-count';
  const beside = (box: Box) => Math.max(box.x + box.width - place.x - place.width, place.x - box.x), below = (box: Box) => box.y + box.height - place.y - place.height;
  const across = beside(bounds) > Math.max(0, below(bounds)), sticksOut = across ? beside : below;
  const most = (targets: TextTarget[]) => targets.map(target => ({ target, by: growth(target, saved, across) })).filter(item => item.by > 0.5).sort((a, b) => b.by - a.by)[0];
  const onPage = (target: TextTarget | undefined) => (target?.lines ?? []).filter(line => line.page === issue.page);
  const begins = (target: TextTarget | undefined, box: Box) => onPage(target).slice(0, 1).some(line => startsIn(line, box));
  // Or did before: a row that has become too high for the rest of the page is laid out again from its top.
  const stands = (target: TextTarget) => begins(target, place) || begins(targetIn(saved, target.id), place);

  // Not so for a text that a header runs into, or for what is left of a lost one: those are out of place and stick out of nothing.
  if (sticksOut(bounds) > 0) {
    const same = errors.filter(item => item.page === issue.page && isDeepStrictEqual(placeOf(item), place));
    // All the boxes that are out of there, and not only this one: in a row each is as high as the highest.
    const own = most(line ? [line] : changed.filter(target => same.some(item => item.bounds && begins(target, item.bounds)) && stands(target)));
    const all = [...same.flatMap(item => item.bounds ?? []), ...(draft.textTargets ?? []).filter(target => same.some(item => item.blockId === target.blockId)).flatMap(onPage)];
    if (own && own.by >= Math.max(...all.map(sticksOut)) - tolerance) return own.target;
  }

  const slide = (id: string | undefined) => id && draft.blocks[id]?.slideId;
  const above = (target: TextTarget) => isLost(target) || onPage(target).some(line => line.y < bounds.y + bounds.height);
  return most(changed.filter(target => target === out || slide(target.blockId) === slide(issue.blockId) && (flowed || stands(target) && above(target))))?.target ?? out;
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
  const unit = draft.format === 'presentation' ? 'slide' : 'page', changed = (draft.textTargets ?? []).filter(target => values.some(value => holds(target, value)));
  const found = new Map<DraftValue, { page: number; blockId: string; targetId: string }>();
  for (const issue of errors) {
    const target = tooLong(issue, errors, changed, saved, draft), value = target && values.find(item => holds(target, item));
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

/** Whether one of these paths, such as `pricing.items[0].unit`, leads to this value of a data file. The first name may be that of the whole. */
function isNamed(paths: string[], { text, start, end }: NonNullable<DraftValue['field']>) {
  const data: unknown = JSON.parse(`${text.slice(0, start)}"\\u0000"${text.slice(end)}`);
  const follow = (keys: string[]) => keys.reduce<unknown>((value, key) => (value as Record<string, unknown> | null | undefined)?.[key], data);
  return paths.some(path => { const keys = path.match(/[\w$-]+/g)!; return follow(keys) === '\0' || follow(keys.slice(1)) === '\0'; });
}
/** What a text may have at most, if a refusal says so and it has more: “at most 24 characters”, “1–700 characters”, “at most 8 supplied lines”. */
function excess(message: string, { after }: DraftValue) {
  const [, most, unit] = /(?:at most|up to|\d–)\s*(\d+)(?: supplied)? (characters|lines)\b/.exec(message) ?? [];
  const has = (unit === 'lines' ? after.trim().split(/\r\n|\r|\n/) : after.trim()).length;
  return has > Number(most) ? unit === 'lines' && most === '1' ? 'one line' : `${most} ${unit}` : undefined;
}

/**
 * A draft can also give no pages at all: the document's own code refuses a text, such as a heading left empty or a field that is
 * too long. Its words are for agents, and name the field by its path or the block by its ID. This is the text they mean.
 */
export function refusedText(saved: RenderArtifact, message: string, values: DraftValue[]) {
  const paths = message.match(/[\w$]+(?:\.[\w$-]+|\[\d+\])+/g) ?? [], id = /\b(?:List item|[A-Z]\w+) ([\w.-]+)/.exec(message)?.[1];
  const inBlock = values.filter(value => saved.textTargets?.some(target => holds(target, value) && (target.blockId === id || target.blockId.startsWith(`${id}-`))));
  const isEmpty = ({ after }: DraftValue) => !after.trim() && /\bnon-?empty\b|\bneeds a short\b/.test(message);
  return values.find(({ field }) => field && isNamed(paths, field))
    ?? inBlock.find(value => isEmpty(value) || excess(message, value)) ?? (/\btoo long\b/.test(message) ? inBlock.sort((a, b) => b.after.length - a.after.length)[0] : undefined)
    ?? values.find(value => isEmpty(value) && /\btitle\b/.test(message) && value.before.trim() === saved.meta.title.trim());
}

/** The sentence about that text. */
export function refusal(saved: RenderArtifact, message: string, value: DraftValue): TextMisfit {
  const target = saved.textTargets?.find(target => holds(target, value)), page = target?.lines[0]?.page ?? 1;
  const place = `on ${saved.format === 'presentation' ? 'slide' : 'page'} ${page}`, was = quotedText(value.before), now = quotedText(value.after), most = excess(message, value);
  return {
    message: !value.after.trim() ? `The text that said ${was} ${place} cannot be left empty. Type something there, then save.`
      : most || /\btoo long\b/.test(message) ? `${now} does not fit its place ${place}. Shorten it${most ? ` to ${most}` : ''}, then save.`
      : `The document cannot be shown with ${now} in place of ${was} ${place}. Change it, then save.`,
    page, blockId: target?.blockId, targetId: target?.id,
  };
}

/** Refuses a preview or a save. The page shows `misfit`; the message may be the renderer's own, for whoever else asks. */
export class MisfitError extends Error {
  constructor(readonly misfit: TextMisfit, message = misfit.message) { super(message); this.name = 'MisfitError'; }
}
