import { opendocCommand } from '../shared/command';
import { readComments, changeComment, editComment, addComment, deleteComment, restoreComment, recentlyDeletedComments } from './comments';
import { codedError } from '../cli/errors';
import { ownerFailure, workspaceSession } from '../cli/owner';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { rm } from 'node:fs/promises';
import { renderOnce, validId } from './render';
import { captureExportInputs } from './export-inputs';
import { getBlock, type Comment, type DocumentState, type RenderArtifact } from '../shared/types';
import { anchorForSelection, phraseSelection, resolveCommentStatus, wholeBlockSelection } from '../shared/anchors';
import { recordAgentChanges } from './history-capture';

const usage = `Usage: npx opendoc comments list <doc> [--anchors | --deleted] [--json]
       npx opendoc comments resolve <doc> <comment-id> [--json]
       npx opendoc comments reopen <doc> <comment-id> [--json]
       npx opendoc comments delete <doc> <comment-id> [--json]
       npx opendoc comments restore <doc> <comment-id> [--json]
       npx opendoc comments add <doc> <block-id> "text" [--phrase "exact words" [--target <field-id>]]
                                [--also <block-id> [--also-phrase "exact words" [--also-target <field-id>]]]... [--json]
       npx opendoc comments edit <doc> <comment-id> "text" [--expected-version N] [--json]
list includes deleted comments with their status; --deleted lists only those deleted in the last
90 days, newest first, as Recently deleted does in the app. --anchors checks each comment against
the current render and adds anchorStatus (attached, changed, or missing) and targetAvailable; for a
comment on several places that is the worst of them, and targets lists each place with its own.
add --phrase anchors the comment to one occurrence of those words in the block, such as one
table cell; --target names the text field when the words appear in more than one.
add --also puts the same comment on another component; repeat it for each, one block once. A
--also-phrase or --also-target belongs to the --also just before it. --also-phrase needs the
service stopped (opendoc stop); with it running, --also takes whole components only.
edit replaces the text of an open or resolved comment and keeps the earlier text in its history;
--expected-version N refuses the edit when the comment is no longer at that version.`;

async function request<T>(origin: string, path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(5_000) }); }
  catch (error) { throw new Error('OpenDoc is unavailable. Start or restart it before adding a comment.', { cause: error }); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'OpenDoc could not save this comment.');
  return result as T;
}

type Session = { origin: string; token: string };

/** The running service, when there is one; it verifies the target against its current preview. */
async function liveSession(root: string): Promise<{ server: Session; docs: DocumentState[] } | null> {
  let session;
  try { session = await workspaceSession(root, { verify: false }); }
  catch (error) { throw ownerFailure(error, 'Restart OpenDoc before adding a comment.'); }
  // Beside the desktop app the target is verified directly, as with no owner at all.
  if (session.owner.mode !== 'service') return null;
  const server = { origin: session.owner.origin!, token: session.token! };
  try { return { server, docs: await request<DocumentState[]>(server.origin, '/api/documents') }; }
  catch (error) {
    // A session left by a stopped service falls back to verifying the target directly.
    if (((error as Error).cause as { cause?: { code?: string } } | undefined)?.cause?.code === 'ECONNREFUSED') return null;
    throw error;
  }
}

/** The render a comment target is checked against: the running service's ready preview, or a fresh render of saved source. */
type Live = { server: Session; state: DocumentState };
async function withCurrentRender<T>(root: string, doc: string, mode: 'auto' | 'direct' | undefined, use: (artifact: RenderArtifact, live: Live | null, unchanged?: () => boolean) => Promise<T>): Promise<T> {
  const session = mode === 'direct' ? null : await liveSession(root);
  if (session) {
    const state = session.docs.find(d => d.id === doc);
    if (state?.status !== 'ready' || !state.artifact) throw new Error('Target is unavailable or still rendering.');
    return use(state.artifact, { server: session.server, state });
  }
  // Inputs are captured before rendering, so a write during the render cannot pass as verified.
  const unchanged = await captureExportInputs(root, doc);
  const rendered = await renderOnce(root, doc);
  try { return await use(rendered.artifact, null, unchanged); }
  finally { await rm(rendered.directory, { recursive: true, force: true }); }
}

/** The `--also` places in the order typed; `--also-phrase` and `--also-target` belong to the `--also` before them. */
function alsoPlaces(tokens: ReturnType<typeof parseArgs>['tokens'], action: string | undefined) {
  const places: { block: string; phrase?: string; field?: string }[] = [];
  for (const token of tokens ?? []) {
    if (token.kind !== 'option' || !['also', 'also-phrase', 'also-target'].includes(token.name)) continue;
    if (action !== 'add') throw codedError(`--${token.name} belongs to comments add.\n${usage}`, 'usage');
    if (typeof token.value !== 'string') throw codedError(`Give --${token.name} a value.`, 'usage');
    if (token.name === 'also') { places.push({ block: token.value }); continue; }
    const place = places.at(-1);
    if (!place) throw codedError(`Put --${token.name} after the --also it belongs to.`, 'usage');
    if (token.name === 'also-phrase') {
      if (place.phrase !== undefined) throw codedError(`Each --also takes one --also-phrase; repeat --also ${place.block} for another place.`, 'usage');
      place.phrase = token.value;
    } else {
      if (place.field !== undefined) throw codedError(`Each --also takes one --also-target.`, 'usage');
      place.field = token.value;
    }
  }
  if (places.some(place => place.field !== undefined && place.phrase === undefined)) throw codedError('Use --also-target with --also-phrase.', 'usage');
  return places;
}

const shown = (comments: Comment[]) => comments.filter(comment => comment.status !== 'deleted');

export async function runCommentsCli(args: string[], root = process.cwd(), options: { mode?: 'auto' | 'direct' } = {}): Promise<void> {
  const { values, positionals, tokens } = parseArgs({ args: args[0] === '--' ? args.slice(1) : args, allowPositionals: true, options: {
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    phrase: { type: 'string' }, target: { type: 'string' }, 'expected-version': { type: 'string' }, anchors: { type: 'boolean' }, deleted: { type: 'boolean' },
    also: { type: 'string', multiple: true }, 'also-phrase': { type: 'string', multiple: true }, 'also-target': { type: 'string', multiple: true },
  }, tokens: true });
  if (values.help) { console.log(values.json ? JSON.stringify({ usage }, null, 2) : usage); return; }
  const [action, doc, target, ...words] = positionals;
  if (!doc || !validId(doc)) throw new Error(usage);
  if ((values.phrase !== undefined || values.target !== undefined) && action !== 'add') throw new Error(`--phrase and --target belong to comments add.\n${usage}`);
  if (values.target !== undefined && values.phrase === undefined) throw new Error('Use --target with --phrase.');
  const also = alsoPlaces(tokens, action);
  if (values['expected-version'] !== undefined && action !== 'edit') throw codedError(`--expected-version belongs to comments edit.\n${usage}`, 'usage');
  if ((values.anchors || values.deleted) && action !== 'list') throw new Error(`--anchors and --deleted belong to comments list.\n${usage}`);
  if (values.anchors && values.deleted) throw new Error('Choose --anchors or --deleted, not both.');
  // Agents read and resolve feedback around their edits; keep those edits as their own version.
  if (['list', 'resolve', 'reopen', 'delete', 'restore', 'add', 'edit'].includes(action)) await recordAgentChanges(root, [doc]);
  if (action === 'list' && positionals.length === 2) {
    const comments = await readComments(root, doc);
    if (values.deleted) console.log(JSON.stringify(recentlyDeletedComments(comments), null, 2));
    else if (values.anchors) {
      // The same anchor check the app applies to pending comments, against the current render.
      const checked = await withCurrentRender(root, doc, options.mode, async artifact => comments.map(comment => {
        if (comment.status === 'deleted') return comment;
        const { status, targets } = resolveCommentStatus(artifact, comment);
        // A comment on several places lists each with its own status; the top-level one is the worst.
        return { ...comment, ...(comment.targets ? { targets: targets.map(({ selection: _selection, ...place }) => place) } : {}), targetAvailable: status !== 'missing', anchorStatus: status };
      }));
      console.log(JSON.stringify(checked, null, 2));
    } else console.log(JSON.stringify(comments, null, 2));
  }
  else if ((action === 'resolve' || action === 'reopen') && target && positionals.length === 3) {
    const comment = (await readComments(root, doc)).find(c => c.id === target);
    if (!comment) throw new Error('Comment not found.');
    const comments = await changeComment(root, doc, target, action === 'resolve' ? 'resolved' : 'open', comment.version);
    console.log(values.json ? JSON.stringify(comments.find(c => c.id === target), null, 2) : `${action === 'resolve' ? 'Resolved' : 'Reopened'} ${target}`);
  } else if (action === 'edit' && target && words.length) {
    // A deleted comment cannot be edited; it has to be restored first.
    const comment = (await readComments(root, doc)).find(c => c.id === target && c.status !== 'deleted');
    if (!comment) throw codedError('Comment not found.', 'not-found');
    const expected = values['expected-version'];
    if (expected !== undefined && !/^[1-9]\d{0,9}$/.test(expected)) throw codedError('Use --expected-version with a whole comment version, such as 2.', 'usage');
    const comments = await editComment(root, doc, target, words.join(' '), expected === undefined ? comment.version : Number(expected));
    console.log(values.json ? JSON.stringify(comments.find(c => c.id === target), null, 2) : `Edited ${target}`);
  } else if (action === 'delete' && target && positionals.length === 3) {
    // Deletion keeps the record and its history, so the comment stays restorable for 90 days.
    const comment = (await readComments(root, doc)).find(c => c.id === target && c.status !== 'deleted');
    if (!comment) throw new Error('Comment not found.');
    const comments = await deleteComment(root, doc, target, comment.version);
    console.log(values.json ? JSON.stringify(comments.find(c => c.id === target), null, 2) : `Deleted ${target}\nRestore with: ${opendocCommand()} comments restore ${doc} ${target}`);
  } else if (action === 'restore' && target && positionals.length === 3) {
    // Deleted feedback keeps its record; restoring returns it with its identity, anchor, and history.
    const comment = (await readComments(root, doc)).find(c => c.id === target);
    if (!comment) throw new Error('Comment not found.');
    if (comment.status !== 'deleted') throw new Error('That comment is not deleted.');
    const comments = await restoreComment(root, doc, target, comment.version);
    console.log(values.json ? JSON.stringify(comments.find(c => c.id === target), null, 2) : `Restored ${target}`);
  } else if (action === 'add' && target && words.length) {
    // Headless, or normal OpenDoc while its service is stopped, verifies the target by rendering saved source.
    const text = words.join(' ');
    const wanted = [{ block: target, phrase: values.phrase, field: values.target }, ...also];
    const comments = await withCurrentRender(root, doc, options.mode, async (artifact, live, unchanged) => {
      for (const place of wanted) if (!getBlock(artifact, place.block)) throw new Error(live ? 'Target is unavailable or still rendering.' : place === wanted[0] ? 'The target block does not exist in the current document. Inspect its review output to find the block ID.' : `The block ${place.block} does not exist in the current document. Inspect its review output to find the block ID.`);
      // The service takes one phrase, on the first place; a later phrase needs the direct route.
      if (live && also.some(place => place.phrase !== undefined)) throw codedError('--also-phrase needs OpenDoc stopped (opendoc stop). While it runs, --also takes whole components.', 'usage');
      const selections = wanted.map(place => place.phrase === undefined ? undefined : phraseSelection(artifact, place.block, place.phrase, place.field));
      if (live) {
        const { server, state } = live;
        const selection = selections[0];
        return request<Comment[]>(server.origin, `/api/documents/${doc}/comments`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.origin, 'X-OpenDoc-Token': server.token },
          body: JSON.stringify(also.length
            ? { blockId: target, text, hash: artifact.hash, selections: wanted.map((place, index) => ({ ...(selection && !index ? selection : wholeBlockSelection(artifact, place.block)), renderHash: artifact.hash, revision: state.revision })) }
            : { blockId: target, text, hash: artifact.hash, ...(selection ? { selection: { ...selection, revision: state.revision } } : {}) }),
        });
      }
      // A phrase in a field without a durable identity stays block feedback that quotes it, as in the app.
      const places = wanted.map((place, index) => {
        const selection = selections[index];
        return { blockId: place.block, quote: selection?.quote ?? getBlock(artifact, place.block)!.text, anchor: selection && anchorForSelection(artifact, selection), exactQuote: !!selection };
      });
      return shown(await addComment(root, doc, also.length ? { text, targets: places } : { text, ...places[0] }, unchanged));
    });
    console.log(values.json ? JSON.stringify(comments, null, 2) : `Added comment on ${wanted.map(place => `${place.block}${place.phrase === undefined ? '' : ` at “${place.phrase}”`}`).join(', ')}`);
  } else throw new Error(`Unknown comments command or missing arguments.\n${usage}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCommentsCli(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
