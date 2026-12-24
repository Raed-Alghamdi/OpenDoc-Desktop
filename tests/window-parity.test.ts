import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import { projectRoot } from './helpers';
import { commandsFor } from '../src/cli/registry';

// The other direction of cli-parity.test.ts: what the command line can do, the window can do
// ===========================================================================================
//
// Every command of the normal edition is on one of two lists. `inWindow` names what the window has for it: a file
// of the window and the request made in it. A route of the service is not enough, since a route can exist for the
// CLI and for nothing on screen. `notInWindow` gives the reason the window does without it.
//
// The requests are read from the syntax tree of `src/app` and `desktop/src`. A call of one of `senders` counts,
// with its method, its path (a value filled in at run time shows as `*`, the query is dropped) and the keys of its
// JSON body. A path or method kept in a `const`, chosen by a condition, or built by a small local function is
// followed; choices that hang on the same condition are made together. A file the page never imports, or a request
// inside a function nothing uses, does not count.

/** `call` is `METHOD /api/path` as the file's own code makes it; `body` is a key that tells commands on one route apart. */
interface Call { file: string; call: string; body?: string }
/** `until` marks something the window should have and does not yet: the request that will mean it has arrived. */
type Reason = string | { reason: string; until: string };

const at = (file: string, call: string, body?: string): Call => ({ file: `src/app/${file}`, call, ...(body ? { body } : {}) });
const comment = '/api/documents/*/comments';
/** The Details dialog saves type, status and tags of every kind of item in one request. */
const details = at('Tags.tsx', 'PUT /api/tags/*/*', 'tags');
const tagManifest = at('main.tsx', 'GET /api/tags');
const guide = at('GuideDialog.tsx', 'GET /api/guides');

export const inWindow: Record<string, Call | Call[]> = {
  'projects list': at('main.tsx', 'GET /api/projects'),
  'projects create': at('ProjectDialogs.tsx', 'POST /api/projects', 'name'),
  'projects update': at('ProjectDialogs.tsx', 'PATCH /api/projects/*', 'name'),
  'projects assign': at('ProjectDialogs.tsx', 'PUT /api/documents/*/project', 'projectId'),
  'projects delete': at('ProjectDialogs.tsx', 'DELETE /api/projects/*'),

  'documents list': at('main.tsx', 'GET /api/documents'),
  'documents show': at('main.tsx', 'GET /api/documents/*'),
  'documents search': at('SearchInside.tsx', 'GET /api/search'),
  'documents rename': at('DocumentActions.tsx', 'PATCH /api/documents/*', 'name'),
  'documents duplicate': at('main.tsx', 'POST /api/documents/*/duplicate'),
  'documents delete': at('DocumentActions.tsx', 'DELETE /api/documents/*'),
  'documents trash': at('TrashBrowser.tsx', 'GET /api/document-trash'),
  'documents restore': at('TrashBrowser.tsx', 'POST /api/document-trash/*/restore'),

  'templates list': at('TemplatesBrowser.tsx', 'GET /api/templates'),
  'templates inspect': [at('TemplatesBrowser.tsx', 'GET /api/templates'), guide],
  'templates preview': at('TemplatesBrowser.tsx', 'GET /api/templates/*/preview'),

  'themes list': at('main.tsx', 'GET /api/themes'),
  'themes inspect': [at('main.tsx', 'GET /api/themes'), guide],
  'themes preview': at('ThemesBrowser.tsx', 'GET /api/themes/*/preview'),
  'themes folders list': at('main.tsx', 'GET /api/theme-folders'),
  'themes folders create': at('ThemeFolders.tsx', 'POST /api/theme-folders', 'name'),
  'themes folders rename': at('ThemeFolders.tsx', 'PATCH /api/theme-folders/*', 'name'),
  'themes folders delete': at('ThemeFolders.tsx', 'DELETE /api/theme-folders/*'),
  'themes assign': at('ThemeFolders.tsx', 'PUT /api/themes/*/folder', 'folderId'),
  'themes tags': details,

  'tags list': tagManifest,
  'tags show': tagManifest,
  // The libraries filter by tag, type, status and language themselves, from the same file of tags.
  'tags find': tagManifest,
  'tags add': details,
  'tags remove': details,
  'tags set': details,
  // A tag typed into Details that no item had yet is created by saving it.
  'tags create': details,
  'tags status': at('main.tsx', 'PUT /api/tags/documents/*/status', 'status'),

  'assets list': at('AssetsBrowser.tsx', 'GET /api/assets'),
  'assets inspect': [at('AssetsBrowser.tsx', 'GET /api/assets/logo/*'), at('AssetsBrowser.tsx', 'GET /api/assets/font/*')],
  'assets import logo': at('LogoUploadDialog.tsx', 'POST /api/assets/logo'),
  'assets import font': at('AssetsBrowser.tsx', 'POST /api/assets/*'),
  'assets revise': at('AssetsBrowser.tsx', 'PATCH /api/assets/*/*', 'name'),
  'assets add-variation': at('LogoUploadDialog.tsx', 'POST /api/assets/logo/*/variations'),
  'assets add-faces': at('AssetsBrowser.tsx', 'POST /api/assets/*/*/faces'),
  'assets archive': at('AssetsBrowser.tsx', 'POST /api/assets/*/*/archive'),
  'assets restore': at('AssetsBrowser.tsx', 'POST /api/assets/*/*/restore'),
  'assets defaults': [at('AssetThemeDefaults.tsx', 'GET /api/themes/*/assets'), at('AssetThemeDefaults.tsx', 'PUT /api/themes/*/assets', 'defaults')],

  'media list': at('MaterialsBrowser.tsx', 'GET /api/materials'),
  'media edit': at('MaterialsBrowser.tsx', 'PATCH /api/materials/*/meta', 'meta'),
  // Media & Assets says of each picture whether it is current, stale or unrecorded.
  'media check': at('MaterialsBrowser.tsx', 'GET /api/materials'),

  'comments list': [at('Reader.tsx', `GET ${comment}`), at('DeletedComments.tsx', `GET ${comment}`)],
  'comments add': at('Reader.tsx', `POST ${comment}`, 'text'),
  'comments edit': at('Reader.tsx', `PATCH ${comment}/*`, 'text'),
  'comments resolve': at('commentStatus.ts', `PATCH ${comment}/*`, 'status'),
  'comments reopen': at('commentStatus.ts', `PATCH ${comment}/*`, 'status'),
  'comments delete': at('Reader.tsx', `DELETE ${comment}/*`),
  'comments restore': at('DeletedComments.tsx', `POST ${comment}/*/restore`),

  'history list': at('HistoryPanel.tsx', 'GET /api/documents/*/history'),
  'history show': at('HistoryPanel.tsx', 'GET /api/documents/*/history/*'),
  'history block': at('HistoryPanel.tsx', 'GET /api/documents/*/history/blocks/*'),
  'history restore': at('HistoryPanel.tsx', 'POST /api/documents/*/history/*/restore'),

  'packs export': at('api.ts', 'POST /api/packs/export'),
  'packs inspect': at('api.ts', 'POST /api/packs/inspect'),
  'packs install': at('api.ts', 'POST /api/packs/install'),

  'export': at('ExportMenu.tsx', 'POST /api/documents/*/exports'),
  'export history list': at('ExportHistoryDialog.tsx', 'GET /api/documents/*/exports'),
  'export history delete': at('ExportHistoryDialog.tsx', 'DELETE /api/exports/*'),
  'export history restore': at('ExportHistoryDialog.tsx', 'POST /api/exports/*/restore'),
  'export history reveal': at('showExport.ts', 'POST /api/exports/*/reveal'),
};

export const notInWindow: Record<string, Reason> = {
  'help': 'Agents and terminals only: it lists the commands, and the window has its own menus and guides.',
  'init': 'The app sets a workspace up itself when you choose a folder, so there is nothing to run by hand.',
  'start': 'The app starts the service of the workspace it opens; this opens a workspace in a web browser instead.',
  'stop': 'Closing the workspace or quitting the app stops its service; this stops one that a terminal started.',
  'status': 'The window is open on the workspace and says when it loses the connection; this tells a terminal the same.',
  'context': 'Agents only: it reads back what is selected in the window.',
  'check': 'Agents only: it typechecks source files; the window shows a document that will not build, with the error.',
  'review': 'Agents only: it writes page images and a list of faults for whoever is editing the source.',
  'update': 'The app updates itself; this changes the OpenDoc version that a command line workspace installs.',
  'templates check': 'Agents only: it looks for faults in a template being written; the page shows its preview or error.',
  'themes check': 'Agents only: it looks for faults in a theme being written; the page shows its preview or error.',
  'media record': 'Agents only: after review, it records the files a generated picture was made from.',
  'assets bind': 'Agents only: a binding does nothing until the document’s source places it, which is authoring.',
  'assets unbind': 'Agents only: removing a binding goes with removing its use from the document’s source.',

  // Gaps: a person could want these in the window, and it has no way yet.
  'create': { reason: 'Not yet: New document writes a prompt for an agent; nothing creates one in the window.', until: 'POST /api/templates/*/documents' },
  'media import': { reason: 'Not yet: the window cannot add a picture to a document.', until: 'POST /api/materials/*/import' },
  'tags delete': { reason: 'Not yet: a custom tag stays in the suggestions after its last item loses it.', until: 'DELETE /api/tags/*' },
};

// Reading the window's requests
// -----------------------------

interface Request { file: string; method: string; path: string; keys: string[] }

/** The functions that send a request: the path first, then what `fetch` takes. */
const senders = new Set(['api', 'request', 'fetch', 'catalogPreview']);

type Chosen = Map<string, boolean>;
class Undecided { constructor(readonly condition: string) {} }

/** The `const` of this name that the node can see, and its value. */
function constant(name: string, from: ts.Node): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return declaration.initializer;
    }
  }
  return undefined;
}

/** The keys a parameter's written type names, for a body that is handed in: `save(details: { tags: string[] })`. */
function declared(name: string, from: ts.Node): string[] {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (!ts.isFunctionLike(scope)) continue;
    const type = scope.parameters.find(parameter => parameter.name.getText() === name)?.type;
    if (type) return ts.isTypeLiteralNode(type) ? type.members.flatMap(member => member.name ? [member.name.getText()] : []) : [];
  }
  return [];
}

function pick(node: ts.ConditionalExpression, chosen: Chosen) {
  const condition = node.condition.getText(), value = chosen.get(condition);
  if (value === undefined) throw new Undecided(condition);
  return value ? node.whenTrue : node.whenFalse;
}

/** The text an expression gives, with `*` for what is only known when it runs. */
function read(node: ts.Expression, chosen: Chosen, given = new Map<string, string>()): string {
  const again = (next: ts.Expression) => read(next, chosen, given);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => again(span.expression) + span.literal.text).join('');
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return again(node.expression);
  if (ts.isConditionalExpression(node)) return again(pick(node, chosen));
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return again(node.left) + again(node.right);
  if (ts.isIdentifier(node)) {
    const known = given.get(node.text);
    if (known !== undefined) return known;
    const value = constant(node.text, node);
    return value ? again(value) : '*';
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const made = constant(node.expression.text, node);
    if (made && ts.isArrowFunction(made) && !ts.isBlock(made.body)) {
      const values = node.arguments.map(again);
      return read(made.body, chosen, new Map(made.parameters.map((parameter, index) => [parameter.name.getText(), values[index] ?? '*'])));
    }
  }
  return '*';
}

/** The keys of a JSON body, as far as the code spells them out. */
function keysOf(node: ts.Expression, chosen: Chosen): string[] {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return keysOf(node.expression, chosen);
  if (ts.isConditionalExpression(node)) return keysOf(pick(node, chosen), chosen);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return keysOf(node.right, chosen);
  if (ts.isIdentifier(node)) { const value = constant(node.text, node); return value ? keysOf(value, chosen) : declared(node.text, node); }
  if (!ts.isObjectLiteralExpression(node)) return [];
  return node.properties.flatMap(property => ts.isSpreadAssignment(property) ? keysOf(property.expression, chosen) : property.name ? [property.name.getText()] : []);
}

/** One call as it goes out, once its conditions are chosen. */
function requestOf(call: ts.CallExpression, chosen: Chosen): Omit<Request, 'file'> | undefined {
  const path = read(call.arguments[0], chosen).split(/[?#]/)[0];
  if (!path.startsWith('/api/')) return undefined;
  const init = call.arguments[1];
  let method = 'GET', keys: string[] = [];
  // `catalogPreview` takes a signal, not the options of a request: it only reads.
  if (init && ts.isObjectLiteralExpression(init)) for (const property of init.properties) {
    const name = property.name?.getText();
    const value = ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
    if (!value) continue;
    if (name === 'method') method = read(value, chosen);
    if (name === 'body' && ts.isCallExpression(value) && value.expression.getText() === 'JSON.stringify') keys = keysOf(value.arguments[0], chosen);
  }
  return { method, path, keys };
}

/** Every way a call can go out: each condition it hangs on is tried both ways. */
function variants(call: ts.CallExpression, chosen: Chosen = new Map()): Omit<Request, 'file'>[] {
  try {
    const found = requestOf(call, chosen);
    return found ? [found] : [];
  } catch (error) {
    if (!(error instanceof Undecided)) throw error;
    return [true, false].flatMap(value => variants(call, new Map(chosen).set(error.condition, value)));
  }
}

/** The name of the top level declaration that holds a node. */
function owner(node: ts.Node): string | undefined {
  let current = node;
  while (current.parent && !ts.isSourceFile(current.parent)) current = current.parent;
  if (ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current)) return current.name?.text;
  if (ts.isVariableStatement(current)) return current.declarationList.declarations[0].name.getText();
  return undefined;
}

interface Source { file: string; text: string }

/** The window's files: the page, and the desktop app around it. */
function windowSources(): Source[] {
  return ['src/app', 'desktop/src'].flatMap(folder => readdirSync(resolve(projectRoot, folder), { recursive: true, encoding: 'utf8' })
    .filter(name => /\.(tsx?|mjs|cjs|js)$/.test(name)).sort()
    .map(name => ({ file: `${folder}/${name}`, text: readFileSync(resolve(projectRoot, folder, name), 'utf8') })));
}

/** The requests the window makes. */
export function scanRequests(sources: Source[]): Request[] {
  const trees = sources.map(({ file, text }) => ({ file, tree: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS) }));
  const walk = (node: ts.Node, visit: (node: ts.Node) => void) => { visit(node); ts.forEachChild(node, child => walk(child, visit)); };
  const used = new Set<string>(), imports = new Map<string, string[]>(), calls: { file: string; call: ts.CallExpression }[] = [];
  for (const { file, tree } of trees) walk(tree, node => {
    if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) {
      const declared = (ts.isFunctionDeclaration(node.parent) || ts.isClassDeclaration(node.parent) || ts.isVariableDeclaration(node.parent)) && node.parent.name === node;
      if (!declared) used.add(node.text);
    }
    const from = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (from && ts.isStringLiteral(from) && from.text.startsWith('.')) {
      const base = resolve(projectRoot, dirname(file), from.text);
      const found = ['', '.ts', '.tsx'].map(end => base + end).find(path => /\.\w+$/.test(path) && existsSync(path));
      if (found) imports.set(file, [...imports.get(file) ?? [], relative(projectRoot, found)]);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && senders.has(node.expression.text) && node.arguments.length) calls.push({ file, call: node });
  });
  const reached = new Set(['src/app/main.tsx']);
  for (const file of reached) for (const next of imports.get(file) ?? []) reached.add(next);
  return calls
    .filter(({ file }) => !file.startsWith('src/app/') || reached.has(file))
    .filter(({ call }) => { const name = owner(call); return !name || used.has(name); })
    .flatMap(({ file, call }) => variants(call).map(found => ({ file, ...found })));
}

// The check
// ---------

const made = (requests: Request[], wanted: Call) => requests.some(request => request.file === wanted.file && `${request.method} ${request.path}` === wanted.call && (!wanted.body || request.keys.includes(wanted.body)));

/** What is wrong with the two lists. A command on neither is kept apart from the rest. */
export function compare(commands: string[], mapped: Record<string, Call | Call[]>, reasons: Record<string, Reason>, requests: Request[]) {
  const unlisted = commands.filter(command => !(command in mapped) && !(command in reasons));
  const wrong: string[] = [], arrived: string[] = [];
  for (const [command, calls] of Object.entries(mapped)) {
    if (!commands.includes(command)) wrong.push(`“${command}” is on inWindow but is not a command any more: remove it.`);
    if (command in reasons) wrong.push(`“${command}” is on both lists: keep one.`);
    for (const call of [calls].flat()) if (!made(requests, call)) wrong.push(`“${command}”: ${call.file} no longer makes ${call.call}${call.body ? ` with “${call.body}” in its body` : ''}.`);
  }
  for (const [command, entry] of Object.entries(reasons)) {
    if (!commands.includes(command)) wrong.push(`“${command}” is on notInWindow but is not a command any more: remove it.`);
    if (typeof entry !== 'string' && requests.some(request => `${request.method} ${request.path}` === entry.until)) arrived.push(`“${command}” is in the window now (${entry.until}): move it to inWindow.`);
  }
  return { unlisted, wrong, arrived };
}

const commands = commandsFor('normal').map(command => command.path.join(' '));
const requests = scanRequests(windowSources());

test('every command is in the window, or has a reason not to be', () => {
  const { unlisted, wrong, arrived } = compare(commands, inWindow, notInWindow, requests);
  assert.deepEqual(wrong, []);
  assert.deepEqual(arrived, []);
  assert.deepEqual(unlisted, [], 'add each command to `inWindow` (the window’s own request for it) or to `notInWindow` (why it needs none)');
});

test('the reasons are sentences a person can judge', () => {
  for (const [command, entry] of Object.entries(notInWindow)) {
    const reason = typeof entry === 'string' ? entry : entry.reason;
    assert.match(reason, /^[A-Z][^\n]{30,}\.$/, `${command} needs a reason in a full sentence`);
  }
});

test('the check fails for each way the lists can go wrong', () => {
  const run = (change: { commands?: string[]; mapped?: typeof inWindow; reasons?: typeof notInWindow; requests?: Request[] }) =>
    compare(change.commands ?? commands, change.mapped ?? inWindow, change.reasons ?? notInWindow, change.requests ?? requests);
  // A command on neither list.
  assert.deepEqual(run({ commands: [...commands, 'documents merge'] }).unlisted, ['documents merge']);
  // A mapped request that is gone: the route stays, and other requests of the same file still do.
  const without = requests.filter(request => !(request.file === 'src/app/commentStatus.ts' && request.method === 'PATCH'));
  assert.deepEqual(run({ requests: without }).wrong.map(line => line.split(':')[0]), ['“comments resolve”', '“comments reopen”']);
  // The body tells a comment's text from its status.
  const noText = requests.map(request => request.file === 'src/app/Reader.tsx' && request.method === 'PATCH' ? { ...request, keys: ['status'] } : request);
  assert.match(run({ requests: noText }).wrong.join(), /comments edit.*with “text”/);
  // A reason whose command is gone, and the same for a mapping.
  assert.match(run({ reasons: { ...notInWindow, 'documents merge': 'Agents only: there is no such command any more.' } }).wrong.join(), /“documents merge” is on notInWindow/);
  assert.match(run({ commands: commands.filter(command => command !== 'media list') }).wrong.join(), /“media list” is on inWindow/);
  // A command on both lists.
  assert.deepEqual(run({ reasons: { ...notInWindow, 'media list': 'Agents only: and yet the window lists media.' } }).wrong, ['“media list” is on both lists: keep one.']);
  // Something that was missing and has arrived.
  const imported = { file: 'src/app/MaterialsBrowser.tsx', method: 'POST', path: '/api/materials/*/import', keys: [] };
  assert.match(run({ requests: [...requests, imported] }).arrived.join(), /“media import” is in the window now/);
});

test('the scan follows the ways the window writes a request, and only code that runs', () => {
  const page = (text: string) => scanRequests([
    { file: 'src/app/main.tsx', text: "import { Page } from './Reader';\nPage();" },
    { file: 'src/app/Reader.tsx', text },
  ]).map(request => `${request.method} ${request.path}${request.keys.length ? ` {${request.keys}}` : ''}`).sort();
  const inPage = (body: string) => page(`export function Page(id: string, project?: string, remove?: boolean) { ${body} }`);
  // A condition shared by the path and the method is chosen once.
  assert.deepEqual(inPage("api(project ? `/api/projects/${project}` : '/api/projects', { method: project ? 'PATCH' : 'POST' });"), ['PATCH /api/projects/*', 'POST /api/projects']);
  // A constant, a small function that builds the address, a query, and a body spread from a condition.
  assert.deepEqual(inPage("const root = (kind: string) => `/api/assets/${kind}`; const url = `${root('logo')}/${id}`; api(`${url}?revision=${id}`);"), ['GET /api/assets/logo/*']);
  assert.deepEqual(inPage("api('/api/x', { method: remove ? 'DELETE' : 'PATCH', body: JSON.stringify(remove ? { version: 1 } : { text: id, ...(project && { project }) }) });"), ['DELETE /api/x {version}', 'PATCH /api/x {text,project}']);
  // A body handed in as a parameter: its type says the keys.
  assert.deepEqual(inPage("function save(details: { tags: string[] }) { api('/api/x', { method: 'PUT', body: JSON.stringify(details) }); } save({ tags: [] });"), ['PUT /api/x {tags}']);
  // A comment or a string that only mentions the request is not one.
  assert.deepEqual(inPage("// api('/api/materials')\n const help = 'POST /api/materials';"), []);
  // A function nothing calls, and a file nothing imports.
  assert.deepEqual(page("export function Page() {}\nexport const forgotten = () => api('/api/materials');"), []);
  assert.deepEqual(scanRequests([{ file: 'src/app/main.tsx', text: '' }, { file: 'src/app/Orphan.tsx', text: "api('/api/materials');" }]), []);
});
