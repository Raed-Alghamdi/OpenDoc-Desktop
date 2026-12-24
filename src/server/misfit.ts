import type { RenderArtifact, ReviewIssue } from '../shared/types';
import type { TextMisfit, TextTarget } from '../shared/selection';
import { quotedText } from '../shared/quoted';

// What the page says about a draft whose text does not fit its place, or that leaves out one that has to be there. The issues
// name blocks and containers, for agents; the person who typed gets their own words and the page.

/** One value that a draft changes: what the document has there, and what was typed. */
export interface DraftValue { bindingId?: string; before: string; after: string }

const holds = (target: TextTarget, value: DraftValue) => !!value.bindingId && target.runs.some(run => run.source?.bindingId === value.bindingId);
const size = (target: TextTarget | undefined, side: 'width' | 'height') => {
  const sizes = target?.lines.map(line => line[side]) ?? [];
  return side === 'height' ? sizes.reduce((sum, item) => sum + item, 0) : Math.max(0, ...sizes);
};

/**
 * How far the text is out of its place, and whether it would still be out if it were as short as what stood there before: then
 * something next to it grew and pushed it out, and shortening this one alone does not help.
 */
function pushed(issue: ReviewIssue, target: TextTarget, before: TextTarget | undefined, page: { width: number; height: number }) {
  if (!target.lines.length || !before?.lines.length) return false;
  const place = issue.clippingBounds ?? { x: 0, y: 0, ...page };
  const onPage = target.lines.filter(line => line.page === issue.page), further = target.lines.filter(line => line.page !== issue.page);
  const down = Math.max(0, ...onPage.map(line => line.y + line.height - place.y - place.height)) + (issue.code === 'slide-page-count' ? further.reduce((sum, line) => sum + line.height, 0) : 0);
  const across = Math.max(0, ...onPage.flatMap(line => [line.x + line.width - place.x - place.width, place.x - line.x]));
  return size(target, 'height') - size(before, 'height') < down - 1 || size(target, 'width') - size(before, 'width') < across - 1;
}

/** The sentence about the texts of a draft that do not fit, and the place of the first. The preview shows it, and Save refuses with it. */
export function draftMisfit(saved: RenderArtifact, draft: RenderArtifact, values: DraftValue[]): TextMisfit | undefined {
  const errors = (draft.issues ?? []).filter(issue => issue.severity === 'error').sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  if (!errors.length) return undefined;
  const unit = draft.format === 'presentation' ? 'slide' : 'page';
  const found = new Map<DraftValue, { target: TextTarget; page: number }>();
  let beside = false;
  for (const issue of errors) {
    const changed = (draft.textTargets ?? []).filter(target => target.blockId === issue.blockId && values.some(value => holds(target, value)));
    // The issue has the box of the line that is out. A block of several texts whose line it is not leaves open which of them it is.
    const target = changed.find(item => item.lines.some(line => line.x === issue.bounds?.x && line.y === issue.bounds?.y)) ?? (changed.length === 1 ? changed[0] : undefined);
    const value = target && values.find(item => holds(target, item));
    if (!target || !value) continue;
    if (!found.has(value)) found.set(value, { target, page: issue.page ?? target.lines[0]?.page ?? 1 });
    beside ||= pushed(issue, target, saved.textTargets?.find(item => item.id === target.id), draft.pages[(issue.page ?? 1) - 1]);
  }
  const first = found.entries().next().value;
  if (!first) {
    const { page, blockId } = errors[0];
    return { message: `Something ${page ? `on ${unit} ${page} ` : ''}no longer fits. Shorten what you changed${page ? ' there' : ''}, then save.`, page: page ?? 1, blockId };
  }
  const [value, { target, page }] = first;
  const text = quotedText(value.after), several = found.size > 1;
  const shorten = several ? `them${beside ? ' or the texts next to them' : ''}` : `it${beside ? ' or the text next to it' : ''}`;
  return {
    message: several ? `${found.size} texts do not fit their places. The first is ${text} on ${unit} ${page}. Shorten ${shorten}, then save.`
      : `${text} does not fit its place on ${unit} ${page}. Shorten ${shorten}, then save.`,
    page, blockId: target.blockId, targetId: target.id,
  };
}

/** A draft that gives no pages because a text was emptied that has to be there, such as a heading: which one, and where. */
export function draftGap(saved: RenderArtifact, message: string, values: DraftValue[]): TextMisfit | undefined {
  if (!/\bnonempty\b/.test(message)) return undefined;
  const words = message.split(/[\s:]+/);
  const empty = values.filter(value => !value.after.trim()).flatMap(value => (saved.textTargets ?? []).filter(target => holds(target, value)).map(target => ({ value, target })));
  // The message names the block. The title of the whole document has none.
  const found = empty.find(item => words.includes(item.target.blockId)) ?? empty.find(item => item.value.before.trim() === saved.meta.title.trim()) ?? empty.at(-1);
  if (!found) return undefined;
  const page = found.target.lines[0]?.page ?? 1;
  return { message: `The text that said ${quotedText(found.value.before)} on ${saved.format === 'presentation' ? 'slide' : 'page'} ${page} cannot be left empty. Type something there, then save.`, page, blockId: found.target.blockId, targetId: found.target.id };
}

/** Refuses a preview or a save. The page shows `misfit`; the message may be the renderer's own, for whoever else asks. */
export class MisfitError extends Error {
  constructor(readonly misfit: TextMisfit, message = misfit.message) { super(message); this.name = 'MisfitError'; }
}
