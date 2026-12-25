import { access, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { constants, readFileSync, realpathSync, renameSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DocumentState, TextEditPreview } from '../shared/types';
import { had } from '../shared/origin';
import { maxTextEditCharacters, maxTextEdits, tooManyTextEdits, type ManualEditSummary, type TextEditBatchInput, type TextEditChange, type TextEditInput, type TextSourceValue } from '../shared/selection';
import { containedFile, unwritable } from './files';
import { documentEntry, renderOnce, validId } from './render';
import { Conflict } from './comments';
import { serializeSourceValue, textDigest, validateTextSyntax } from './text-source';
import type { SourceOverride } from './source-overrides';
import { draftMisfit, keepPlaces, MisfitError, refusal, refusedText, type DraftValue } from './misfit';
import { folderMade, originOf, readOrigins, trashMade } from './document-made';

type EditInput = TextEditInput | TextEditBatchInput;
interface FileChange { path: string; file: string; before: string; after: string; beforeDigest: string; afterDigest: string }
interface UndoRecord { summary: ManualEditSummary; files: FileChange[]; made?: number; /** The later document with the ID, which it is not for. */ later?: number }
interface Prepared { files: FileChange[]; overrides: SourceOverride[]; values: DraftValue[]; summary: Omit<ManualEditSummary, 'id' | 'at' | 'canUndo'>; entry: string }
interface PreviewRecord { id: string; directory: string; at: number; pages: number }

const notSaved = () => new Conflict('Could not save: this folder cannot be written. Your edits are kept.');

function current(state: DocumentState, input: Pick<TextEditInput, 'revision' | 'hash'>, id: string) {
  // A source that does not render is not one that changed: the draft may still fit it once it does.
  if (state.id === id && state.status === 'error' && state.artifact?.hash === input.hash) throw new Conflict('This draft can’t be saved until the document renders again. Your edits are kept.');
  if (state.id !== id || state.status !== 'ready' || !state.artifact || state.revision !== input.revision || state.artifact.hash !== input.hash) throw new Conflict('This document changed. Your unsaved edits are still available; refresh or discard them before saving.');
}

/** Session-local grouped Save/Undo. Authored files stay authoritative until Save. */
export class TextEditService {
  private records = new Map<string, UndoRecord>();
  private queues = new Map<string, Promise<unknown>>();
  private previews = new Map<string, PreviewRecord>();
  /** For each document what was typed in the last draft that gave pages, and the text that was found to stop the drafts since. */
  private drafts = new Map<string, { shown: DraftValue[]; stopped?: DraftValue }>();
  constructor(private root: string) {}

  /** Keep folder operations from racing an in-flight Save or Undo. */
  withDocument<T>(id: string, operation: () => Promise<T>) { return this.serialize(id, operation); }

  private serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.queues.set(id, next);
    void next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); }).catch(() => undefined);
    return next;
  }

  changedFiles(id: string) { return this.records.get(id)?.files.map(file => file.file) ?? []; }

  async summary(id: string): Promise<ManualEditSummary | undefined> {
    const record = this.records.get(id);
    if (!record) return undefined;
    const made = await folderMade(this.root, id);
    if (made && record.made && made !== record.made) {
      // A later document with the ID gets none of it: it names words of the earlier one, which is in Trash or was removed by hand.
      if (record.later === made || !had({ id, origin: originOf(await readOrigins(this.root), id, made) }, { id, made: record.made }) || (await trashMade(this.root)).get(id)?.includes(record.made)) { record.later = made; return undefined; }
      record.made = made;
    }
    let canUndo = record.summary.canUndo;
    if (canUndo) {
      try {
        const entry = await documentEntry(this.root, id);
        for (const item of record.files) {
          const file = await containedFile(dirname(entry), resolve(this.root, item.file));
          if (file !== item.path || textDigest(await readFile(file, 'utf8')) !== item.afterDigest) { canUndo = false; break; }
        }
      } catch { canUndo = false; }
    }
    return { ...record.summary, canUndo };
  }

  private async prepare(id: string, input: EditInput, state: DocumentState): Promise<Prepared> {
    const batch = !!input && typeof input === 'object' && 'edits' in input;
    const changes: TextEditChange[] = batch ? (input as TextEditBatchInput).edits : [input as TextEditInput];
    if (!input || !Number.isInteger(input.revision) || typeof input.hash !== 'string' || !Array.isArray(changes) || !changes.length) throw new Error(`Save between 1 and ${maxTextEdits} text edits from the current document.`);
    if (changes.length > maxTextEdits) throw new Error(tooManyTextEdits);
    let length = 0;
    for (const change of changes) {
      if (!change || typeof change.targetId !== 'string' || !Number.isInteger(change.start) || !Number.isInteger(change.end) || change.start < 0 || change.end <= change.start || typeof change.replacement !== 'string' || change.replacement.length > 8_000) throw new Error('Select one text range and enter a correction of up to 8,000 characters.');
      length += change.replacement.length;
    }
    if (length > maxTextEditCharacters) throw new Error(tooManyTextEdits);
    current(state, input, id);
    const entry = await documentEntry(this.root, id);
    const workspaceRoot = await realpath(this.root);
    const comments = await realpath(resolve(dirname(entry), 'comments.json')).catch(() => '');
    const files = new Map<string, FileChange>();
    const groups = new Map<string, { source: TextSourceValue; file: FileChange; edits: { start: number; end: number; replacement: string }[]; value?: string }>();
    let first: Prepared['summary'] | undefined;
    for (const change of changes) {
      const target = state.artifact!.textTargets?.find(target => target.id === change.targetId);
      if (!target || change.end > target.text.length) throw new Conflict('This selected text is no longer available. Refresh the selection.');
      const runs = target.runs.filter(run => run.start <= change.start && run.end >= change.end);
      const run = runs.length === 1 ? runs[0] : undefined;
      if (!run?.source || run.protected || target.text.slice(run.start, run.end) !== run.source.value) throw new Error('This selection spans separate values or generated content. Ask your agent to change it.');
      const source = run.source;
      const path = await containedFile(dirname(entry), resolve(this.root, source.file));
      if (path === comments) throw new Error('Feedback cannot be changed through a text correction.');
      if (!/\.(?:tsx?|json)$/.test(path)) throw new Error('This source does not support text corrections.');
      let file = files.get(path);
      if (!file) {
        const before = await readFile(path, 'utf8');
        file = { path, file: relative(workspaceRoot, path), before, after: before, beforeDigest: textDigest(before), afterDigest: '' };
        files.set(path, file);
      }
      if (file.beforeDigest !== source.digest) throw new Conflict('The source changed elsewhere. Your unsaved edits have not been applied.');
      if (!Number.isInteger(source.start) || !Number.isInteger(source.end) || source.start < 0 || source.end <= source.start || source.end > file.before.length) throw new Error('This source binding is invalid. Refresh the document.');
      if (source.kind === 'json-string') {
        const dataFile = state.artifact!.provenance?.dataFile;
        if (!dataFile || await containedFile(dirname(entry), resolve(this.root, dataFile)) !== path) throw new Error('This data is not bound to the selected document.');
      }
      const key = JSON.stringify([path, source.start, source.end]);
      let group = groups.get(key);
      if (!group) { group = { source, file, edits: [] }; groups.set(key, group); }
      if (group.source.value !== source.value || group.source.kind !== source.kind) throw new Conflict('Linked text has inconsistent bindings. Refresh the document.');
      const local = { start: change.start - run.start, end: change.end - run.start, replacement: change.replacement };
      if (group.edits.some(edit => edit.start === local.start && edit.end === local.end && edit.replacement === local.replacement)) continue;
      if (group.edits.some(edit => edit.start < local.end && local.start < edit.end)) throw new Conflict('Two edits overlap the same source text. Keep one final correction for that text before saving.');
      if (target.text.slice(change.start, change.end) === change.replacement) continue;
      group.edits.push(local);
      first ??= { blockId: target.blockId, targetId: target.id, before: target.text.slice(change.start, change.end), after: change.replacement };
    }
    const overrides: SourceOverride[] = [];
    let count = 0;
    for (const file of files.values()) {
      const changes = [...groups.values()].filter(group => group.file === file && group.edits.length).sort((a, b) => a.source.start - b.source.start);
      if (!changes.length) continue;
      if (changes.some((group, index) => index > 0 && group.source.start < changes[index - 1].source.end)) throw new Conflict('These text bindings overlap. Refresh the document before saving.');
      const replacements: SourceOverride['replacements'] = [], tokens: string[] = [];
      for (const group of changes) {
        let value = group.source.value;
        for (const edit of group.edits.sort((a, b) => b.start - a.start)) value = value.slice(0, edit.start) + edit.replacement + value.slice(edit.end);
        const token = serializeSourceValue(group.source, value, file.before.slice(group.source.start, group.source.end));
        tokens.push(token); group.value = value;
        replacements.push({ start: group.source.start, end: group.source.end, tokenLength: token.length, value });
      }
      for (let index = changes.length - 1; index >= 0; index--) {
        const { source } = changes[index];
        file.after = file.after.slice(0, source.start) + tokens[index] + file.after.slice(source.end);
      }
      validateTextSyntax(file.path, file.after);
      file.afterDigest = textDigest(file.after);
      overrides.push({ file: file.path, contents: file.after, originalDigest: file.beforeDigest, replacements });
      count += changes.length;
    }
    if (!count || !first) throw new Error('Change some text before saving.');
    const values = [...groups.values()].flatMap(({ source, file, value }): DraftValue[] => value === undefined ? [] : [{ bindingId: source.bindingId, before: source.value, after: value,
      ...(source.kind === 'json-string' ? { field: { text: file.before, start: source.start, end: source.end } } : {}) }]);
    return { entry, files: [...files.values()].filter(file => file.afterDigest), overrides, values, summary: { ...first, count } };
  }

  /** Renders the document with the changes. One that does not fit is no failure here: the pages come with a word about it. */
  private async render(id: string, prepared: Prepared, input: EditInput, state: DocumentState) {
    const saved = state.artifact!;
    try {
      const result = await renderOnce(this.root, id, 30_000, prepared.overrides, true);
      const misfit = draftMisfit(saved, result.artifact, prepared.values);
      keepPlaces(saved, result.artifact);
      this.drafts.set(id, { shown: prepared.values });
      return { ...result, misfit };
    } catch (error) {
      const { message } = error as Error, value = refusedText(saved, message, prepared.values) ?? await this.stoppedBy(id, message, prepared, input, state);
      throw value ? new MisfitError(refusal(saved, message, value), message) : error;
    }
  }

  /**
   * The text that keeps a draft from giving pages when the failure names none. It may be about none: a folder that cannot be
   * written, a file that an agent just broke, a worker that was stopped. So the one that was changed last is only named if the
   * rest can be shown without it, and still not with it.
   */
  private async stoppedBy(id: string, message: string, { values, overrides }: Prepared, input: EditInput, state: DocumentState) {
    // In plain words already, and no other text would help.
    if (/^(?:Rendering timed out|The document does not declare a data parser)/.test(message)) return undefined;
    const { shown, stopped } = this.drafts.get(id) ?? { shown: [] };
    const has = (list: DraftValue[], value: DraftValue) => list.some(item => item.bindingId === value.bindingId && item.after === value.after);
    const known = stopped && values.find(value => has([stopped], value)), last = values.filter(value => !has(shown, value)).at(-1);
    if (known || !last) return known;
    const rest = 'edits' in input ? input.edits.filter(edit => !state.artifact!.textTargets!.find(target => target.id === edit.targetId)?.runs.some(run => run.source?.bindingId === last.bindingId)) : [];
    const render = async (overrides?: SourceOverride[]) => rm((await renderOnce(this.root, id, 30_000, overrides, true)).directory, { recursive: true, force: true });
    try { await render(rest.length ? (await this.prepare(id, { ...input, edits: rest }, state)).overrides : undefined); } catch { return undefined; }
    if (await render(overrides).then(() => true, () => false)) return undefined;
    this.drafts.set(id, { shown, stopped: last });
    return last;
  }

  /** Stage everything before replacement; rollback only bytes written by this operation. */
  private async commit(files: FileChange[], check: () => void) {
    const staged: { file: FileChange; temporary: string }[] = [];
    const written: FileChange[] = [];
    try {
      for (const file of files) {
        const temporary = `${file.path}.${randomUUID()}.tmp`;
        staged.push({ file, temporary });
        await writeFile(temporary, file.after).catch(error => {
          throw unwritable(error) ? notSaved() : error;
        });
      }
      check();
      // No awaits between the final checks and renames, so our own watcher cannot
      // publish an intermediate batch. Independent files have no OS-wide rename.
      for (const file of files) {
        if (realpathSync(resolve(this.root, file.file)) !== file.path || textDigest(readFileSync(file.path, 'utf8')) !== file.beforeDigest) throw new Conflict('The source changed during validation. Your edits have not been applied.');
      }
      for (const item of staged) {
        if (realpathSync(resolve(this.root, item.file.file)) !== item.file.path || textDigest(readFileSync(item.file.path, 'utf8')) !== item.file.beforeDigest) throw new Conflict('The source changed during saving. Your edits have not been applied.');
        renameSync(item.temporary, item.file.path); written.push(item.file);
      }
    } catch (error) {
      let incomplete = false;
      for (const file of written.reverse()) {
        let temporary: string | undefined;
        try {
          if (realpathSync(resolve(this.root, file.file)) !== file.path || textDigest(readFileSync(file.path, 'utf8')) !== file.afterDigest) { incomplete = true; continue; }
          temporary = `${file.path}.${randomUUID()}.tmp`;
          await writeFile(temporary, file.before);
          if (realpathSync(resolve(this.root, file.file)) !== file.path || textDigest(readFileSync(file.path, 'utf8')) !== file.afterDigest) { incomplete = true; continue; }
          renameSync(temporary, file.path);
        } catch { incomplete = true; }
        finally { if (temporary) await rm(temporary, { force: true }).catch(() => {}); }
      }
      if (incomplete) throw new Conflict('The source changed while saving. Some edits could not be restored safely; review the document before continuing.');
      throw error;
    } finally { await Promise.all(staged.map(item => rm(item.temporary, { force: true }))); }
  }

  private async verifySources(prepared: Prepared, input: EditInput, state: DocumentState, id: string) {
    current(state, input, id);
    for (const file of prepared.files) {
      if (await containedFile(dirname(prepared.entry), resolve(this.root, file.file)) !== file.path || textDigest(await readFile(file.path, 'utf8')) !== file.beforeDigest) throw new Conflict('The source changed during validation. Your unsaved edits have not been applied.');
    }
    current(state, input, id);
  }

  /** One that was given up while it waited is skipped: the page asks again after each change, and the last one and Save wait in this line. */
  preview(id: string, input: TextEditBatchInput, state: DocumentState, signal?: AbortSignal): Promise<TextEditPreview> {
    return this.serialize(id, async () => {
      signal?.throwIfAborted();
      const prepared = await this.prepare(id, input, state);
      const result = await this.render(id, prepared, input, state);
      try {
        await this.verifySources(prepared, input, state, id);
        const key = randomUUID();
        this.previews.set(key, { id, directory: result.directory, at: Date.now(), pages: result.artifact.pages.length });
        await this.prunePreviews();
        return { artifact: result.artifact, pdfUrl: `/api/documents/${id}/edits/previews/${key}/pdf`, misfit: result.misfit };
      } catch (error) { await rm(result.directory, { recursive: true, force: true }); throw error; }
    });
  }

  async previewPDF(id: string, key: string) {
    const preview = this.previews.get(key);
    if (!preview || preview.id !== id || Date.now() - preview.at > 10 * 60_000) throw new Conflict('This draft preview expired. Update an edit to render it again.');
    return readFile(resolve(preview.directory, 'document.pdf'));
  }

  previewPageCount(id: string) {
    return Math.max(1, ...[...this.previews.values()].filter(preview => preview.id === id && Date.now() - preview.at <= 10 * 60_000).map(preview => preview.pages));
  }

  private async prunePreviews() {
    const previews = [...this.previews.entries()];
    const keep = new Set(previews.slice(-24).map(([key]) => key));
    const counts = new Map<string, number>();
    for (const [key, preview] of previews.reverse()) {
      const count = (counts.get(preview.id) ?? 0) + 1; counts.set(preview.id, count);
      if (keep.has(key) && count <= 8 && Date.now() - preview.at <= 10 * 60_000) continue;
      this.previews.delete(key); await rm(preview.directory, { recursive: true, force: true });
    }
  }

  apply(id: string, input: EditInput, state: DocumentState): Promise<ManualEditSummary> {
    return this.serialize(id, async () => {
      // Asked first: taking the permission away starts a render, and a Save pressed during it is not a changed document.
      if (validId(id)) await access(resolve(this.root, 'documents', id), constants.W_OK).catch(error => { if (unwritable(error)) throw notSaved(); });
      const prepared = await this.prepare(id, input, state);
      // Said here, in words about saving: the validation render would be the first to run into it.
      for (const file of prepared.files) await access(dirname(file.path), constants.W_OK).catch(error => { throw unwritable(error) ? notSaved() : error; });
      const result = await this.render(id, prepared, input, state);
      await rm(result.directory, { recursive: true, force: true });
      if (result.misfit) throw new MisfitError(result.misfit);
      await this.verifySources(prepared, input, state, id);
      await this.commit(prepared.files, () => current(state, input, id));
      const summary: ManualEditSummary = { ...prepared.summary, id: randomUUID(), at: new Date().toISOString(), canUndo: true };
      this.records.set(id, { summary, files: prepared.files, made: await folderMade(this.root, id) });
      return { ...summary };
    });
  }

  undo(id: string, editId: string): Promise<ManualEditSummary> {
    return this.serialize(id, async () => {
      const record = this.records.get(id);
      if (!record || record.summary.id !== editId || !record.summary.canUndo) throw new Conflict('That correction is no longer the latest undoable edit.');
      const entry = await documentEntry(this.root, id);
      for (const file of record.files) {
        const path = await containedFile(dirname(entry), resolve(this.root, file.file));
        if (path !== file.path || textDigest(await readFile(path, 'utf8')) !== file.afterDigest) throw new Conflict('The source changed after these edits. Undo would overwrite newer work; ask your agent to restore the wording.');
      }
      await this.commit(record.files.map(file => ({ ...file, before: file.after, after: file.before, beforeDigest: file.afterDigest, afterDigest: file.beforeDigest })), () => {});
      record.summary = { ...record.summary, canUndo: false };
      return { ...record.summary };
    });
  }

  async close() {
    await Promise.allSettled([...this.queues.values()]);
    await Promise.all([...this.previews.values()].map(preview => rm(preview.directory, { recursive: true, force: true })));
    this.previews.clear();
  }
}
