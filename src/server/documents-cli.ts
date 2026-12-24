import { opendocCommand } from '../shared/command';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { rm } from 'node:fs/promises';
import { deleteDocument, duplicateDocument, listTrash, renameDocument, restoreDocument, type TrashEntry } from './documents';
import { readProjects, requireProject } from './projects';
import { foldText } from '../shared/textMatch';
import { withCommentLock } from './comments';
import { recordAgentChanges } from './history-capture';
import { renderOnce, validId } from './render';
import { searchDocuments, type Searchable } from './search';
import { minimumQuery, queryLimit, type SearchAnswer } from '../shared/search';
import { listDocuments, showDocument, type DocumentDetails, type DocumentListing } from './document-listing';

const usage = `Usage: npx opendoc documents list
       npx opendoc documents show <id>
       npx opendoc documents search <text> [--project <project-id>]
       npx opendoc documents rename <id> "New title"
       npx opendoc documents duplicate <id> [--id <new-id>] [--title "Title"] [--project <project-id>]
       npx opendoc documents delete <id>
       npx opendoc documents trash [list]
       npx opendoc documents restore <restore-id|id> [--project <project-id|none>] [--new-id]
       Add --json for structured results.

list and show read the saved files and never render: the title is the name given in OpenDoc, else the title the source
states (null when it is computed), plus project, type, tags, status, language, and when the source last changed.
show adds the source files the document is built from and its media. With --json, list prints an array and show an object.
search looks for the words inside every document and presentation, as the app does: case, accents and Arabic vowels and
letter forms do not matter. It renders each one, so it takes longer than list.
rename changes the name shown in OpenDoc; the ID, source, and PDF title stay the same.
duplicate copies the saved source, data, media, comments, and tags into a new document with its own
history and no status, in the original's project unless --project chooses another.
delete moves the document, with its history, comments, tags, and status, to Trash and prints its restore command.
restore accepts the restore ID from delete or trash, or the document ID when one copy is in Trash. It goes back to its
project under its ID. --project puts it in another project, or in none, which is needed when its project has been deleted.
--new-id lets it take a free ID when another document now uses its own.`;

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const day = (iso?: string) => iso ? iso.slice(0, 16).replace('T', ' ') : '-';
const listed = (entry: DocumentListing) => [entry.id, entry.title, entry.project ?? '-', entry.format, [entry.type, ...entry.tags].filter(Boolean).join(', ') || '-', entry.documentStatus ?? '-', day(entry.updatedAt)].join('  ');
/** One line per document, with the columns named once above them. */
const listedText = (entries: DocumentListing[]) => entries.length ? ['id  title  project  format  type and tags  status  updated', ...entries.map(listed)].join('\n') : 'No documents.';
const shownText = (entry: DocumentDetails) => [
  `${entry.id}: ${entry.title}`,
  `Entry: ${entry.path}`,
  `Format: ${entry.format}${entry.language ? `, ${entry.language}` : ''}`,
  `Project: ${entry.project ? `${entry.project} (${entry.projectId})` : 'none'}`,
  `Type: ${entry.type ?? 'none'}`,
  `Tags: ${entry.tags.join(', ') || 'none'}`,
  `Status: ${entry.documentStatus ?? 'none'}`,
  `Updated: ${day(entry.updatedAt)}`,
  ...(entry.meta.description ? [`Description: ${entry.meta.description}`] : []),
  'Files:', ...entry.files.map(file => `  ${file.path}  ${file.size} bytes`),
  ...(entry.media.length ? ['Media:', ...entry.media.map(item => `  ${item.id}  ${item.title ?? item.error ?? ''}`.trimEnd())] : []),
].join('\n');
const describe = (entry: TrashEntry) => `${entry.restoreId}  ${(entry.id || '-').padEnd(24)}  ${time.format(new Date(entry.deletedAt)).padEnd(22)}  ${entry.name ?? entry.title ?? ''}${entry.problem ? `  (${entry.problem})` : ''}`.trimEnd();

/** The name a copy is based on when the original has no saved name: its authored title. */
async function authoredTitle(root: string, id: string) {
  try {
    const rendered = await renderOnce(root, id);
    try { return rendered.artifact.meta.title; }
    finally { await rm(rendered.directory, { recursive: true, force: true }); }
  } catch { return id; }
}

/** The app searches the renders its service holds; here each document is rendered for the search, a few at a time. */
async function searchRendered(root: string, query: string, projectId?: string): Promise<SearchAnswer> {
  const waiting = (await listDocuments(root)).filter(document => !projectId || document.projectId === projectId);
  const states: Searchable[] = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let document = waiting.shift(); document; document = waiting.shift()) {
      const { id, name, format, projectId } = document;
      const state: Searchable = { id, name: name ?? undefined, format, projectId, status: 'error' };
      try {
        const rendered = await renderOnce(root, id);
        state.artifact = rendered.artifact; state.status = 'ready';
        await rm(rendered.directory, { recursive: true, force: true });
      } catch { /* counted as one that could not be searched */ }
      states.push(state);
    }
  }));
  return searchDocuments(states, query);
}

const counted = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
function searchText(query: string, { results, total, unsearched }: SearchAnswer) {
  const missed = unsearched.failed + unsearched.rendering;
  return [
    total ? `${counted(total, 'document contains', 'documents contain')} “${query}”${total > results.length ? `; the first ${results.length} follow` : ''}:` : `No document contains “${query}”.`,
    ...results.flatMap(result => [`${result.id}  ${result.name}  (${counted(result.matches, 'match', 'matches')})`, ...result.snippets.map(snippet => `  ${result.format === 'presentation' ? 'slide' : 'page'} ${snippet.page}: ${snippet.parts.map(part => part.text).join('')}`)]),
    ...(missed ? [`${counted(missed, 'document')} could not be searched. Run ${opendocCommand()} check.`] : []),
  ].join('\n');
}

/** A restore ID as printed, or the ID of the one copy of a document in Trash. */
async function trashTarget(root: string, target: string) {
  const entries = await listTrash(root);
  if (entries.some(entry => entry.restoreId === target)) return target;
  if (!validId(target)) throw new Error('Provide a restore ID or document ID. List deleted documents with npx opendoc documents trash.');
  const matches = entries.filter(entry => entry.id === target);
  if (!matches.length) throw new Error(`No deleted document with the ID ${target} is in Trash. List deleted documents with npx opendoc documents trash.`);
  if (matches.length > 1) throw new Error(`Trash holds ${matches.length} copies of ${target}. Restore one by its restore ID:\n${matches.map(describe).join('\n')}`);
  return matches[0].restoreId;
}

export async function runDocumentsCli(args: string[], root = process.cwd()): Promise<void> {
  const { values, positionals } = parseArgs({ args: args[0] === '--' ? args.slice(1) : args, allowPositionals: true, options: {
    id: { type: 'string' }, title: { type: 'string' }, project: { type: 'string' }, 'new-id': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(values.json ? JSON.stringify({ usage }, null, 2) : usage); return; }
  const print = (value: unknown, text: string) => console.log(values.json ? JSON.stringify(value, null, 2) : text);
  const [action, id, ...words] = positionals;
  const options = values.id !== undefined || values.title !== undefined || (values.project !== undefined && action !== 'restore' && action !== 'search');
  if (options && action !== 'duplicate') throw new Error(`--id, --title, and --project apply to duplicate only, and --project also to restore and search.\n${usage}`);
  if (values['new-id'] && action !== 'restore') throw new Error(`--new-id applies to restore only.\n${usage}`);
  if (action === 'list') {
    if (id) throw new Error(`Unknown documents command or missing arguments.\n${usage}`);
    const documents = await listDocuments(root);
    print(documents, listedText(documents));
    return;
  }
  if (action === 'search' && id) {
    const query = [id, ...words].join(' ').trim();
    if ([...foldText(query).folded.trim()].length < minimumQuery || query.length > queryLimit) throw new Error(`Search for ${minimumQuery} to ${queryLimit} characters.`);
    if (values.project !== undefined) requireProject(await readProjects(root), values.project);
    const answer = await searchRendered(root, query, values.project);
    print({ query, ...answer }, searchText(query, answer));
    return;
  }
  if (action === 'show' && id && !words.length) {
    const details = await showDocument(root, id);
    print(details, shownText(details));
    return;
  }
  if (action === 'trash' && (!id || id === 'list') && !words.length) {
    const trash = await listTrash(root);
    print({ trash }, trash.length ? [`Deleted documents, most recent first. Restore with ${opendocCommand()} documents restore <restore-id>:`, ...trash.map(describe)].join('\n') : 'Trash is empty.');
    return;
  }
  if (!action || !id) throw new Error(usage);
  if (action === 'restore' && !words.length) {
    const target = await trashTarget(root, id);
    // “none” means no project, unless a project really has that ID.
    const projectId = values.project === 'none' && !(await readProjects(root)).projects.some(project => project.id === 'none') ? null : values.project;
    const restored = await restoreDocument(root, target, { projectId, newId: values['new-id'] });
    await recordAgentChanges(root, [restored.id]);
    print(restored, `Restored ${restored.id}${restored.projectId ? ` to project ${restored.projectId}` : ''}\nEntry: documents/${restored.id}/index.tsx`);
    return;
  }
  if (!validId(id)) throw new Error('Invalid document ID.');
  // Versions the agent's latest edits before the document is renamed, copied, or moved to Trash.
  if (['rename', 'duplicate', 'delete'].includes(action)) await recordAgentChanges(root, [id]);
  if (action === 'rename' && words.length) {
    const renamed = await renameDocument(root, id, { name: words.join(' ') });
    print(renamed, `Renamed ${id} to “${renamed.name}”`);
  } else if (action === 'duplicate' && !words.length) {
    const manifest = await readProjects(root);
    const named = values.title !== undefined || Boolean(manifest.names && Object.hasOwn(manifest.names, id));
    const title = named ? id : await authoredTitle(root, id);
    const copy = await withCommentLock(root, id, () => duplicateDocument(root, id, title, { id: values.id, name: values.title, projectId: values.project }));
    // The copy's first version is the source it started from.
    await recordAgentChanges(root, [copy.id]);
    print({ ...copy, source: id, entry: `documents/${copy.id}/index.tsx` }, `Duplicated ${id} as ${copy.id} (“${copy.name}”) in project ${copy.projectId}\nEntry: documents/${copy.id}/index.tsx`);
  } else if (action === 'delete' && !words.length) {
    const removed = await withCommentLock(root, id, () => deleteDocument(root, id));
    const restore = `${opendocCommand()} documents restore ${removed.restoreId}`;
    print({ ...removed, restore }, `Moved ${id} to Trash\nRestore with: ${restore}`);
  } else throw new Error(`Unknown documents command or missing arguments.\n${usage}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runDocumentsCli(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
