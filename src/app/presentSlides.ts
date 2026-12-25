/** The rules of presenting, without the screen: which key goes where, and how a slide fits. */
import type { RenderArtifact } from '../shared/types';

export type SlideStep = 'next' | 'previous' | 'first' | 'last';

const keys: Record<string, SlideStep> = {
  ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next', ' ': 'next', Enter: 'next',
  ArrowLeft: 'previous', ArrowUp: 'previous', PageUp: 'previous', Backspace: 'previous',
  Home: 'first', End: 'last',
};
/** Right goes on in a right-to-left presentation too, as presentation programs do. */
export const presentKey = (key: string): SlideStep | undefined => keys[key];
/** A clicker's blank-screen button. The key's place counts too: with an Arabic layout it types no Latin letter or full stop. */
export const blankKey = ({ key, code }: { key: string; code: string }) => code === 'KeyB' || code === 'Period' || key === 'b' || key === 'B' || key === '.';

/** Where a step leads: a slide, the black screen after the last one, or nowhere, which leaves the presentation. */
export function stepSlide({ page, ended }: { page: number; ended: boolean }, step: SlideStep, count: number): { page: number; ended: boolean } | null {
  if (step === 'first') return { page: 1, ended: false };
  if (step === 'last') return { page: count, ended: false };
  if (step === 'previous') return { page: ended ? count : Math.max(1, page - 1), ended: false };
  if (ended) return null;
  return page >= count ? { page: count, ended: true } : { page: page + 1, ended: false };
}

/** The same slide in a changed presentation, by its ID; where it is gone, the same position. */
export function sameSlide(before: RenderArtifact | undefined, after: RenderArtifact, page: number) {
  const id = before?.slides?.[page - 1]?.id;
  const found = id === undefined ? -1 : after.slides?.findIndex(slide => slide.id === id) ?? -1;
  return found < 0 ? Math.max(1, Math.min(page, after.pages.length)) : found + 1;
}

/** The largest size of a slide inside the screen, in whole device pixels so it is drawn without resampling. */
export function fitSlide(slide: { width: number; height: number }, screen: { width: number; height: number }, ratio: number) {
  const scale = Math.min(screen.width / slide.width, screen.height / slide.height);
  const whole = (value: number) => Math.round(value * ratio) / ratio;
  const width = whole(slide.width * scale), height = whole(slide.height * scale);
  return { width, height, left: whole((screen.width - width) / 2), top: whole((screen.height - height) / 2) };
}
