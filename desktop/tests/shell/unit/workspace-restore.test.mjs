// Going back to a backup: the question and the act agree, a restore can be undone, a kill at any step leaves the workspace as
// it was or restored, a folder that is gone, what a folder must be, and that a restored workspace is not upgraded by itself.
// File contents are compared, not messages.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, readdir, readlink, realpath, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createBackup, inspectBackups, listBackups, planRestore, recoverRestore, restoreBackup } from '../../../src/main/workspace/backup.mjs';
import { prepareWorkspace } from '../../../src/main/workspace/prepare.mjs';
import { dateWords, describeRestore, inspectTarget, markRunning, readRestored, restoreQuestion, restoreWorkspace, restoredNote, settleInterrupted } from '../../../src/main/workspace/restore.mjs';
import { readRuntimeInfo } from '../../../src/main/workspace/runtime-info.mjs';
import { RestoreFlow } from '../../../src/main/restore-flow.mjs';
import { makeRuntime, makeWorkspace, pinText, scratch } from '../support/workspace-fixtures.mjs';

const when = new Date(2026, 11, 12, 14, 2, 0);
const plain = text => text.replace(/[\u2068\u2069]/g, '');
const exists = path => lstat(path).then(() => true, () => false);

/** The files a restore is about, as path to content: not node_modules, output or .opendoc. */
async function tree(root, skip = ['node_modules', '.opendoc', 'output']) {
  const found = {};
  const walk = async (path, relative) => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) found[relative] = `link:${await readlink(path)}`;
    else if (info.isDirectory()) {
      if (relative) found[relative] = 'dir';
      for (const name of (await readdir(path)).sort()) if (relative || !skip.includes(name)) await walk(join(path, name), relative ? `${relative}/${name}` : name);
    } else found[relative] = `file:${await readFile(path, 'utf8')}`;
  };
  await walk(root, '');
  return found;
}
/** The same with the marker and the record, which move with the files. */
const whole = async root => ({ ...await tree(root), marker: await readFile(join(root, '.opendoc', 'workspace.json'), 'utf8').catch(() => null), record: await readFile(join(root, '.opendoc', 'restored.json'), 'utf8').catch(() => null) });

async function put(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}
const document = (title, body = 'one') => `export const meta: DocumentMeta = {\n  title: ${JSON.stringify(title)},\n  kind: 'memo',\n};\nexport default ${JSON.stringify(body)};\n`;

async function fixture({ pin = '0.6.1', marker = true, ...options } = {}) {
  const base = await realpath(await scratch('restore')); // as the app has it: a Mac's temporary folder is behind a link
  const root = join(base, 'Reports');
  await makeWorkspace(root, { pin, marker, documents: [], ...options });
  return { base, root, dataDir: join(base, 'data') };
}

// ---- the question

test('the question names what changes, what leaves and what comes back, by title, from the plan the restore runs', async () => {
  const { root, dataDir } = await fixture();
  for (const id of ['annual', 'arabic', 'renamed', 'gone-since', 'untouched']) await put(root, `documents/${id}/index.tsx`, document(id === 'arabic' ? 'تقرير المركز السنوي' : `Title of ${id}`));
  await put(root, 'projects.json', JSON.stringify({ names: { renamed: 'The name I gave it' } }));
  await put(root, 'themes/a/index.ts', 'theme\n');
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  await put(root, 'documents/annual/comments.json', '[]');
  await put(root, 'documents/arabic/index.tsx', document('تقرير المركز السنوي', 'two'));
  await put(root, 'documents/renamed/index.tsx', document('Title of renamed', 'two'));
  await rm(join(root, 'documents', 'gone-since'), { recursive: true });
  await put(root, 'documents/budget/index.tsx', document('Budget 2027'));
  await put(root, 'themes/a/index.ts', 'another theme\n');
  await put(root, 'documents/untouched/.history/1.json', '{}');
  await put(root, 'documents/annual/.forme-render-3fb1.mjs', 'a render in progress');
  const summary = await describeRestore({ root, dataDir, name: backup.name });
  assert.deepEqual(Object.values(summary.plan).flat().filter(path => path.includes('.forme-render-')), []);
  assert.deepEqual([summary.change, summary.leave, summary.back, summary.others], [['Title of annual', 'تقرير المركز السنوي', 'The name I gave it'], ['Budget 2027'], ['Title of gone-since'], 1]);
  const question = restoreQuestion(summary, { root, appVersion: '0.6.1', now: when });
  assert.equal(plain(question.message), 'Put "Reports" back as it was on 12 December at 14:02 (OpenDoc 0.6)?');
  assert.match(plain(question.detail), /3 documents change: Title of annual, تقرير المركز السنوي, The name I gave it\./);
  assert.match(plain(question.detail), /1 document leaves the workspace: Budget 2027\./);
  assert.match(plain(question.detail), /1 document comes back: Title of gone-since\./);
  assert.match(plain(question.detail), /1 other file changes/);
  assert.match(question.detail, /A copy of the files as they are now is kept first\.$/);
  // Every title is isolated, so an Arabic one does not turn the English sentence around.
  assert.ok(question.detail.includes('\u2068تقرير المركز السنوي\u2069'));
});

test('more than five documents: five are named and the rest counted', async () => {
  const { root, dataDir } = await fixture();
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  for (let n = 1; n <= 9; n++) await put(root, `documents/d${n}/index.tsx`, document(`Number ${n}`));
  const question = restoreQuestion(await describeRestore({ root, dataDir, name: backup.name }), { root, appVersion: '0.6.1' });
  assert.match(plain(question.detail), /9 documents leave the workspace: Number 1, Number 2, Number 3, Number 4, Number 5 and 4 more\./);
});

test('nothing differs: there is nothing to restore; a year that is not this one is said', async () => {
  const { root, dataDir } = await fixture({ extra: { 'documents/a/index.tsx': 'x' } });
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  await put(root, 'output/a.pdf', 'exports are not part of it');
  assert.equal((await describeRestore({ root, dataDir, name: backup.name })).differs, false);
  assert.equal(dateWords(when.toISOString(), new Date(2027, 0, 1)), '12 December 2026 at 14:02');
});

test('a backup from before an upgrade says that the workspace goes back to the older OpenDoc', async () => {
  const { root, dataDir } = await fixture({ pin: '0.5.0' });
  const backup = await createBackup({ root, dataDir, from: '0.5.0', to: '0.6.1', now: when });
  await writeFile(join(root, 'package.json'), pinText('0.6.1'));
  const question = restoreQuestion(await describeRestore({ root, dataDir, name: backup.name }), { root, appVersion: '0.6.1', open: true });
  assert.match(question.message, /\(OpenDoc 0\.5\)\?$/);
  assert.match(question.detail, /goes back to OpenDoc 0\.5\.0\. It then opens read-only, and you are asked before it is upgraded again\./);
  assert.match(question.detail, /closes while its files are restored/);
});

// ---- the plan and the act, on random trees, and the undo

function random(seed) {
  let state = seed;
  return limit => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 2147483648 * limit); };
}

/** Random folders and files over a few names, so a later round turns files into folders and the other way round. */
async function scramble(root, next, round) {
  const names = ['a', 'b', 'c'];
  const top = ['x', 'y', 'z'];
  for (let n = 0; n < 14; n++) {
    const parts = [top[next(3)], ...Array.from({ length: next(3) }, () => names[next(3)])];
    const path = join(root, ...parts);
    const action = next(4);
    for (let depth = 1; depth < parts.length; depth++) {
      const parent = join(root, ...parts.slice(0, depth));
      const info = await lstat(parent).catch(() => null);
      if (info && !info.isDirectory()) await rm(parent, { force: true });
    }
    await rm(path, { recursive: true, force: true });
    if (action === 0) continue;
    await mkdir(dirname(path), { recursive: true });
    if (action === 1) await mkdir(path);
    else await writeFile(path, `${round}-${next(3)}`);
  }
}

test('on random trees the restore changes exactly what the plan says, gives the backup\'s files, and its copy undoes it', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed);
    const { root, dataDir } = await fixture();
    await scramble(root, next, 'old');
    const then = await tree(root);
    const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
    await scramble(root, next, 'new');
    const start = await tree(root);
    const { plan } = await planRestore({ root, dataDir, name: backup.name });
    const result = await restoreBackup({ root, dataDir, name: backup.name, now: new Date(2026, 11, 13), agreed: plan });
    assert.deepEqual(await tree(root), then, `seed ${seed}: the backup's files`);
    const changed = Object.keys({ ...start, ...then }).filter(path => start[path] !== then[path]).sort();
    assert.deepEqual([...new Set(Object.values(plan).flat())].sort(), changed, `seed ${seed}: the plan is what changed`);
    await restoreBackup({ root, dataDir, name: result.before.name, now: new Date(2026, 11, 14) });
    assert.deepEqual(await tree(root), start, `seed ${seed}: restoring the copy gives back every file`);
  }
});

test('files that changed since the question: nothing is restored', async () => {
  const { root, dataDir } = await fixture({ extra: { 'documents/a/index.tsx': 'then' } });
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  await put(root, 'documents/a/index.tsx', 'now');
  const { plan } = await planRestore({ root, dataDir, name: backup.name });
  await put(root, 'documents/b/index.tsx', 'written by an agent meanwhile');
  const before = await tree(root);
  await assert.rejects(restoreBackup({ root, dataDir, name: backup.name, agreed: plan }), { code: 'changed' });
  assert.deepEqual(await tree(root), before);
  assert.equal((await listBackups(dataDir)).length, 1);
});

// ---- killed at any moment

/** A workspace upgraded from format 1 and 0.5.0, with a backup from before. */
async function upgraded() {
  const made = await fixture({ pin: '0.5.0' });
  const { root, dataDir } = made;
  await put(root, 'documents/a/index.tsx', 'old');
  await put(root, 'documents/dropped/index.tsx', 'was here');
  const backup = await createBackup({ root, dataDir, from: '0.5.0', to: '0.6.1', now: when });
  await writeFile(join(root, 'package.json'), pinText('0.6.1'));
  await put(root, '.opendoc/workspace.json', `${JSON.stringify({ formatVersion: 2, edition: 'normal' }, null, 2)}\n`);
  await put(root, 'documents/a/index.tsx', 'new');
  await put(root, 'documents/added/index.tsx', 'new document');
  await rm(join(root, 'documents', 'dropped'), { recursive: true });
  return { ...made, backup };
}

test('the files, the workspace format and the record move together: a kill at every step leaves all as they were', async () => {
  const dry = await upgraded();
  let steps = 0;
  await restoreWorkspace({ ...dry, name: dry.backup.name, workspaceFormat: 2, step: async ({ stage }) => { if (stage !== 'copy-before') steps++; } });
  assert.equal(JSON.parse(await readFile(join(dry.root, '.opendoc', 'workspace.json'), 'utf8')).formatVersion, 1);
  assert.equal((await readRestored(dry.root)).version, '0.5.0');
  for (let at = 1; at <= steps; at++) {
    const made = await upgraded();
    const before = await whole(made.root);
    let count = 0;
    const step = async ({ stage }) => {
      if (stage.startsWith('rollback') || (stage !== 'copy-before' && ++count === at)) throw new Error('killed');
    };
    await assert.rejects(restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, step }), { code: 'rollback-failed' });
    await recoverRestore({ root: made.root, dataDir: made.dataDir });
    assert.deepEqual(await whole(made.root), before, `killed at step ${at} of ${steps}`);
  }
});

test('a document the restore brings back lists its own exports, and none of a later one with its ID', async () => {
  const { base, root, dataDir } = await fixture();
  const id = n => `000000${String(n).padStart(2, '0')}-0000-4000-8000-000000000000`;
  const after = minutes => new Date(when.getTime() + minutes * 60_000);
  const file = n => join(root, `.opendoc/exports/${id(n)}.json`);
  const record = async (n, documentId, trash, createdAt = -9, markedAt) => {
    await put(root, `.opendoc/exports/${id(n)}.json`, JSON.stringify({ id: id(n), documentId, trash, createdAt: after(createdAt).toISOString() }));
    if (markedAt !== undefined) await utimes(file(n), after(markedAt), after(markedAt));
  };
  const deleted = (n, documentId, at) => put(root, `.opendoc/trash/${id(n)}/receipt.json`, JSON.stringify({ id: documentId, deletedAt: after(at).toISOString() }));
  const hidden = async (...all) => Promise.all(all.map(async n => JSON.parse(await readFile(file(n), 'utf8')).trash ?? null));
  for (const name of ['report', 'old', 'memo', 'letter', 'plan']) await put(root, `documents/${name}/index.tsx`, document(name));
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  await rm(join(root, 'documents', 'report'), { recursive: true });
  // Its own, before and after the backup, then those of a second document with the ID, made and deleted after the backup.
  await deleted(1, 'report', 2); await record(1, 'report', id(1)); await record(11, 'report', id(1), 1);
  await deleted(2, 'report', 4); await record(2, 'report', id(2), 3);
  // A third one that is there now: the restore takes its place, and its exports are listed no more.
  await record(6, 'report', undefined, 5);
  // `memo` was removed by hand, and its next one's creation marked its exports. Marked earlier: of a document before the backup's.
  await record(7, 'memo', id(71), -5, 2); await record(17, 'memo', id(71), 1, 2); await record(8, 'memo', id(81), -5, -2); await record(9, 'memo', id(91), 3, 4);
  // `letter` too, and the next one went to Trash.
  await record(12, 'letter', id(72), -5, 1); await deleted(13, 'letter', 3); await record(13, 'letter', id(13), 2);
  // `plan` was deleted, came back with an earlier restore of this backup, and was deleted again.
  await deleted(14, 'plan', 1); await deleted(15, 'plan', 3); await record(15, 'plan', id(15)); await record(16, 'plan', undefined, 5);
  await record(18, 'plan', id(15), 0); // Made at the very time of the backup.
  // Deleted before the backup: what the backup holds under `old` is another document.
  await deleted(3, 'old', -1); await record(3, 'old', id(3));
  // Deleted since, and not in the backup.
  await deleted(4, 'stranger', 1); await record(4, 'stranger', id(4));
  const outside = join(base, 'outside.json');
  await writeFile(outside, JSON.stringify({ documentId: 'report', trash: id(1) }));
  await symlink(outside, file(5));
  await restoreWorkspace({ root, dataDir, name: backup.name, workspaceFormat: 1 });
  assert.deepEqual(await hidden(1, 11, 2, 3, 4), [null, null, id(2), id(3), id(4)]);
  assert.match((await hidden(6))[0], /^[0-9a-f-]{36}$/);
  assert.deepEqual(await hidden(7, 17, 8, 9), [null, null, id(81), id(91)]);
  assert.deepEqual(await hidden(12, 13), [null, id(13)]);
  assert.deepEqual(await hidden(15, 18), [null, null]);
  assert.match((await hidden(16))[0], /^[0-9a-f-]{36}$/);
  assert.equal(JSON.parse(await readFile(outside, 'utf8')).trash, id(1), 'Never through a link.');
});

test('the exports of a document removed by hand are listed again where nothing was ever deleted to Trash', async () => {
  const { root, dataDir } = await fixture();
  const file = join(root, '.opendoc/exports/00000001-0000-4000-8000-000000000000.json');
  await put(root, 'documents/memo/index.tsx', document('memo'));
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  await put(root, '.opendoc/exports/00000001-0000-4000-8000-000000000000.json', JSON.stringify({ documentId: 'memo', trash: 'by-hand', createdAt: new Date(when.getTime() - 60_000).toISOString() }));
  assert.ok(!await exists(join(root, '.opendoc/trash')));
  await restoreWorkspace({ root, dataDir, name: backup.name, workspaceFormat: 1 });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).trash, undefined);
});

test('a file that cannot be written: everything is put back', async () => {
  const made = await upgraded();
  const before = await whole(made.root);
  const step = async ({ stage }) => { if (stage === 'add') throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); };
  await assert.rejects(restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, step }), /Every file was put back/);
  assert.deepEqual(await whole(made.root), before);
});

test('the next start says which: undone, finished, or never begun', async () => {
  const dead = 2 ** 22 + 12345;
  const interrupted = async stop => {
    const made = await upgraded();
    const before = await whole(made.root);
    const at = new Date().toISOString();
    await markRunning(made.dataDir, { root: made.root, name: made.backup.name, time: when.toISOString(), at });
    await writeFile(join(made.dataDir, 'backups', '.restoring.json'), JSON.stringify({ root: made.root, name: made.backup.name, time: when.toISOString(), at, pid: dead }));
    await put(made.root, '.opendoc/update.lock', JSON.stringify({ pid: dead, id: 'x' }));
    await stop(made, new Date(at));
    return { ...made, before, said: await settleInterrupted(made.dataDir) };
  };
  const half = await interrupted((made, now) => restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, now, step: async ({ stage }) => { if (stage === 'add' || stage.startsWith('rollback')) throw new Error('killed'); } }).catch(() => {}));
  assert.match(half.said.message, /has undone it/);
  assert.deepEqual(await whole(half.root), half.before);
  const done = await interrupted((made, now) => restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, now }));
  assert.match(done.said.message, /just after .* finished/);
  assert.equal(await readFile(join(done.root, 'documents', 'a', 'index.tsx'), 'utf8'), 'old');
  const none = await interrupted(async () => {});
  assert.match(none.said.message, /before .* changed anything/);
  assert.deepEqual(await whole(none.root), none.before);
  for (const made of [half, done, none]) {
    assert.equal(await exists(join(made.root, '.opendoc', 'update.lock')), false, 'the lock of the dead process is gone');
    assert.equal(await settleInterrupted(made.dataDir), null, 'said once');
  }
});

// ---- what a folder must be, and what a backup must be

test('where a backup can go: gone, empty, its own workspace; anything else is refused and said', async () => {
  const made = await fixture({ extra: { 'documents/budget/index.tsx': 'x' } });
  const { root, dataDir, base } = made;
  const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
  const look = path => inspectTarget(path, { manifest: backup.manifest, backupRoot: join(backup.directory, 'workspace'), appVersion: '0.6.1', workspaceFormat: 1 });
  assert.equal((await look(root)).state, 'workspace');
  assert.equal((await look(join(base, 'nothing'))).state, 'gone');
  await mkdir(join(base, 'empty', '.opendoc', 'locks'), { recursive: true });
  assert.equal((await look(join(base, 'empty'))).state, 'empty');
  await put(join(base, 'photos'), 'holiday.jpg', 'x');
  assert.match((await look(join(base, 'photos'))).message, /not an OpenDoc workspace now\. It holds .*holiday\.jpg/);
  await writeFile(join(base, 'file'), 'x');
  assert.equal((await look(join(base, 'file'))).state, 'other');
  // Another workspace at the same place: its own id, or (made again, so without one) none of the same documents.
  const second = join(base, 'second');
  await makeWorkspace(second, { documents: ['letters'] });
  assert.match(plain((await look(second)).message), /another OpenDoc workspace, with letters\./);
  await writeFile(join(second, '.opendoc', 'workspace-id'), 'something-else\n');
  assert.equal((await look(second)).state, 'other');
  await writeFile(join(root, 'package.json'), pinText('0.7.0'));
  assert.equal((await look(root)).state, 'newer');
  await writeFile(join(root, 'package.json'), '{ broken');
  assert.equal((await look(root)).state, 'workspace', 'a damaged package.json is a reason to restore, not a refusal');
});

test('a damaged, incomplete or too new backup is listed with its problem', async () => {
  const { root, dataDir } = await fixture({ extra: { 'documents/a/index.tsx': 'some content' } });
  const make = hour => createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: new Date(2026, 11, 12, hour) });
  const [good, short, missing, garbled, newer, format] = [await make(1), await make(2), await make(3), await make(4), await make(5), await make(6)];
  await truncate(join(short.directory, 'workspace', 'documents', 'a', 'index.tsx'), 2);
  await rm(join(missing.directory, 'workspace'), { recursive: true });
  await writeFile(join(garbled.directory, 'backup.json'), '{ half');
  await writeFile(join(newer.directory, 'backup.json'), JSON.stringify({ ...newer.manifest, formatVersion: 2 }));
  await writeFile(join(format.directory, 'backup.json'), JSON.stringify({ ...format.manifest, workspaceFormat: 9 }));
  await mkdir(join(dataDir, 'backups', 'some-folder'));
  const found = Object.fromEntries((await inspectBackups(dataDir, { workspaceFormat: 1 })).map(item => [item.name, item.problem]));
  assert.equal(Object.keys(found).length, 6);
  assert.equal(found[good.name], null);
  assert.match(found[short.name], /incomplete/);
  assert.match(found[missing.name], /incomplete/);
  assert.match(found[garbled.name], /damaged/);
  assert.match(found[newer.name], /newer OpenDoc Desktop/);
  assert.match(found[format.name], /newer workspace format/);
});

// ---- the whole of Restore…, with the shell faked

async function setup({ made, answers = [], open = false, leave = true, openResult = { ok: true }, dialogs = [] } = {}) {
  const runtimeFolder = await makeRuntime(join(made.base, 'runtime'), { readOnly: true, format: 2 });
  const calls = { ask: [], open: [], leave: 0 };
  let current = open ? { root: made.root } : null;
  const host = {
    dataDir: made.dataDir, runtime: () => readRuntimeInfo(runtimeFolder), current: () => current, opening: () => false, detach() {}, done() { calls.done = true; }, async ensureWindow() {},
    async leave() { calls.leave += 1; if (leave) current = null; return leave; },
    async open(root, options) { calls.open.push([root, options]); return openResult; },
    async ask(box, options) { calls.ask.push(options); const answer = answers.shift(); return typeof answer === 'function' ? answer(options) : answer ?? { response: options.cancelId ?? 0 }; },
    async stopService() { return { ok: true }; }, async clearLock() { return { ok: true }; },
    ...dialogs,
  };
  return { flow: new RestoreFlow(host), calls };
}
const yes = { response: 0 };

test('Restore…: Cancel writes nothing; Stay writes nothing; Leave restores, opens, and leaves no lock', async () => {
  const made = await upgraded();
  const before = await whole(made.root);
  const cancelled = await setup({ made, open: true });
  assert.deepEqual(await cancelled.flow.restore(made.backup.name), { ok: true });
  assert.equal(cancelled.calls.leave, 0);
  const stayed = await setup({ made, open: true, leave: false, answers: [yes] });
  await stayed.flow.restore(made.backup.name);
  assert.equal(stayed.calls.leave, 1);
  assert.deepEqual(await whole(made.root), before);
  assert.equal((await listBackups(made.dataDir)).length, 1);
  const left = await setup({ made, open: true, answers: [yes] });
  assert.deepEqual(await left.flow.restore(made.backup.name), { ok: true });
  assert.equal(await readFile(join(made.root, 'documents', 'a', 'index.tsx'), 'utf8'), 'old');
  assert.deepEqual(left.calls.open, [[made.root, { justRestored: true }]]);
  assert.equal(await exists(join(made.root, '.opendoc', 'update.lock')), false);
  assert.equal(left.calls.done, true);
});

test('Restore… while the workspace is busy: nothing is written and the open one is opened again', async () => {
  const made = await upgraded();
  await put(made.root, '.opendoc/update.lock', JSON.stringify({ pid: process.ppid, id: 'a command' })); // any program that runs
  const before = await whole(made.root);
  const { flow, calls } = await setup({ made, open: true, answers: [yes] });
  const result = await flow.restore(made.backup.name);
  assert.equal(result.ok, false);
  assert.match(result.message, /Another OpenDoc command/);
  assert.deepEqual(await whole(made.root), before);
  assert.deepEqual(calls.open, [[made.root, {}]]);
});

test('Restore… while another copy of the app has the workspace: refused, nothing written', async () => {
  const made = await upgraded();
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); // the same program, alive
  try {
    await put(made.root, '.opendoc/desktop.json', JSON.stringify({ pid: other.pid }));
    const before = await whole(made.root);
    const { flow } = await setup({ made, answers: [yes] });
    const result = await flow.restore(made.backup.name);
    assert.match(result.message, /already open in another copy/);
    assert.deepEqual(await whole(made.root), before);
    assert.equal((await listBackups(made.dataDir)).length, 1);
  } finally { other.kill(); }
});

test('Restore… undoes an interrupted restore first, so its copy brings back the files from before that one', async () => {
  const made = await upgraded();
  const before = await tree(made.root);
  const step = async ({ stage }) => { if (stage === 'add' || stage.startsWith('rollback')) throw new Error('killed'); };
  await assert.rejects(restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, step }), { code: 'rollback-failed' });
  const { flow } = await setup({ made, answers: [yes, yes] });
  assert.deepEqual(await flow.restore(made.backup.name), { ok: true });
  const copy = (await listBackups(made.dataDir)).find(item => item.manifest.kind === 'before-restore');
  await restoreWorkspace({ ...made, name: copy.name, workspaceFormat: 2 });
  assert.deepEqual(await tree(made.root), before);
});

test('Restore… does not ask again when only the version history changed while it was asking', async () => {
  const made = await upgraded();
  const { flow, calls } = await setup({ made, answers: [async () => { await put(made.root, 'documents/a/.history/1.json', '{}'); return yes; }] });
  assert.deepEqual(await flow.restore(made.backup.name), { ok: true });
  assert.equal(calls.ask.length, 1);
  assert.equal(await readFile(join(made.root, 'documents', 'a', 'index.tsx'), 'utf8'), 'old');
});

test('Restore… asks again when the files changed while it was asking, and a second click waits', async () => {
  const made = await upgraded();
  let second;
  const holder = {};
  const { flow, calls } = await setup({ made, answers: [async () => {
    second = await holder.flow.restore(made.backup.name);
    await put(made.root, 'documents/late/index.tsx', 'written while the question was open');
    return yes;
  }, { response: 1 }] });
  holder.flow = flow;
  await flow.restore(made.backup.name);
  assert.equal(second.ok, false);
  assert.match(calls.ask[1].detail, /The files changed since you were asked/);
  assert.equal(await readFile(join(made.root, 'documents', 'a', 'index.tsx'), 'utf8'), 'new', 'Cancel to the second question');
  assert.equal((await listBackups(made.dataDir)).length, 1);
});

test('Restore… of a folder that is gone: made again at the same place, or in another new or empty folder', async () => {
  for (const elsewhere of [false, true]) {
    const made = await upgraded();
    const then = await tree(join(made.backup.directory, 'workspace'));
    await rm(made.root, { recursive: true });
    const target = elsewhere ? join(made.base, 'moved', 'Reports') : made.root;
    const full = join(made.base, 'full');
    await put(full, 'mine.txt', 'x');
    if (elsewhere) await mkdir(target, { recursive: true });
    const pick = path => ({ canceled: false, filePaths: [path] });
    const { flow, calls } = await setup({ made, answers: elsewhere ? [{ response: 1 }, pick(full), yes, { response: 1 }, pick(target)] : [yes] });
    assert.deepEqual(await flow.restore(made.backup.name), { ok: true });
    assert.match(calls.ask[0].message, /is not there any more/);
    assert.match(calls.ask[0].detail, /brings back 2 documents/);
    assert.deepEqual(await tree(target), then);
    assert.deepEqual(await tree(full), { 'mine.txt': 'file:x' });
    assert.equal(JSON.parse(await readFile(join(target, '.opendoc', 'workspace.json'), 'utf8')).formatVersion, 1);
    assert.equal(calls.open[0][0], target);
    assert.deepEqual((await listBackups(made.dataDir)).map(item => item.manifest.kind), ['upgrade'], 'no empty safety copy');
  }
});

test('a restore that fails on a folder it made takes the folder away again', async () => {
  const made = await upgraded();
  await rm(made.root, { recursive: true });
  // A file of the backup that cannot be read, found after the folder was made and some files were written.
  await chmod(join(made.backup.directory, 'workspace', 'package.json'), 0o000);
  const { flow, calls } = await setup({ made, answers: [yes] });
  const result = await flow.restore(made.backup.name);
  assert.equal(result.ok, false);
  assert.equal(await exists(made.root), false);
  assert.deepEqual((await listBackups(made.dataDir)).map(item => item.manifest.kind), ['upgrade']);
  assert.equal(calls.open.length, 0);
});

test('a copy of changed files cannot make a gone folder again', async () => {
  const made = await upgraded();
  const first = await restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2 });
  await rm(made.root, { recursive: true });
  const { flow, calls } = await setup({ made });
  const result = await flow.restore(first.before.name);
  assert.equal(result.ok, false);
  assert.match(result.message, /only the files a restore changed/);
  assert.equal(calls.ask.length, 0);
  assert.equal(await exists(made.root), false);
});

// ---- rule 4: a restored workspace is not upgraded by itself

async function prepared(made, { justRestored = false, choice = 'readonly' } = {}) {
  const runtimeFolder = await makeRuntime(join(made.base, 'runtime'), { readOnly: true });
  const asked = [];
  const ui = { askAdopt: async () => true, askRealModules: async () => true, progress() {}, remember: async () => {}, showResult: async () => ({ action: 'close' }),
    askUpgrade: async info => { asked.push(info); return { choice }; } };
  const result = await prepareWorkspace({ root: made.root, runtime: await readRuntimeInfo(runtimeFolder), wanted: { path: join(runtimeFolder, 'node_modules') }, readOnlySupport: true, upgradeWithoutAsking: true, justRestored, replaceReal: async () => {}, runCli: async () => ({ code: 0, stdout: '{}', stderr: '' }), ui, dataDir: made.dataDir });
  return { result, asked };
}

test('after a restore to an older version: read-only at once, asked at every later start until upgraded, even with "without asking"', async () => {
  const made = await upgraded();
  await restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 1 });
  const first = await prepared(made, { justRestored: true });
  assert.equal(first.result.readOnly.reason, 'restored-backup');
  assert.equal(first.asked.length, 0);
  assert.equal(first.result.notes[0].title, 'Backup restored');
  assert.ok(first.result.notes[0].show.includes('before-restore'));
  const second = await prepared(made);
  assert.equal(second.asked.length, 1, 'asked, although upgrades happen without asking');
  assert.deepEqual([second.asked[0].restored, second.asked[0].offerRemember], [true, false]);
  assert.equal(second.result.readOnly.reason, 'declined-upgrade');
  assert.deepEqual(second.result.notes, [], 'the restore is said once');
  assert.match(await readFile(join(made.root, 'package.json'), 'utf8'), /@0\.5\.0/);
  const third = await prepared(made, { choice: 'upgrade' });
  assert.equal(third.asked.length, 1);
  assert.equal(third.result.upgraded, true);
  assert.equal(await readRestored(made.root), null);
  // From here the config key works again: an older pin is upgraded without a question.
  await writeFile(join(made.root, 'package.json'), pinText('0.5.0'));
  const fourth = await prepared(made);
  assert.equal(fourth.asked.length, 0);
  assert.equal(fourth.result.upgraded, true);
});

test('a backup at the app\'s version opens normally, and the record does not stay', async () => {
  const made = await fixture({ extra: { 'documents/a/index.tsx': 'then' } });
  const backup = await createBackup({ ...made, from: '0.6.1', to: '0.6.1', now: when });
  await put(made.root, 'documents/a/index.tsx', 'now');
  await restoreWorkspace({ ...made, name: backup.name, workspaceFormat: 1 });
  const { result, asked } = await prepared(made, { justRestored: true });
  assert.equal(result.readOnly, null);
  assert.equal(asked.length, 0);
  assert.match(plain(result.notes[0].message), /"Reports" is as it was on 12 December/);
  assert.equal(await readRestored(made.root), null);
});

// ---- what a review found

const contents = async directory => Object.values(await tree(join(directory, 'workspace'))).filter(value => value !== 'dir').map(value => value.slice('file:'.length));

test('files changed after a restore was killed are kept in a backup before the undo writes over them', async () => {
  const made = await upgraded();
  const before = await whole(made.root);
  const step = async ({ stage }) => { if (stage === 'finish' || stage.startsWith('rollback')) throw new Error('killed'); };
  await assert.rejects(restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, step }), { code: 'rollback-failed' });
  // The agent goes on working before the app is started again: in a file the restore replaced, one it added, one it removed.
  await put(made.root, 'documents/a/index.tsx', 'the agent wrote this');
  await put(made.root, 'documents/dropped/index.tsx', 'and this');
  await put(made.root, 'documents/added/index.tsx', 'and this one too');
  const { message } = await recoverRestore({ root: made.root, dataDir: made.dataDir });
  assert.deepEqual(await whole(made.root), before);
  assert.match(message, /changed after it stopped/);
  const kept = (await listBackups(made.dataDir)).find(item => item.manifest.interrupted);
  assert.deepEqual((await contents(kept.directory)).sort(), ['and this', 'and this one too', 'the agent wrote this']);
  assert.equal((await inspectBackups(made.dataDir, { workspaceFormat: 2 })).find(item => item.name === kept.name).problem, null);
  // And it is a backup like the others: restoring it puts that work back.
  await restoreWorkspace({ ...made, name: kept.name, workspaceFormat: 2 });
  assert.equal(await readFile(join(made.root, 'documents', 'a', 'index.tsx'), 'utf8'), 'the agent wrote this');
  assert.equal(await readFile(join(made.root, 'documents', 'dropped', 'index.tsx'), 'utf8'), 'and this');
});

test('an undo that had nothing changed under it makes no extra backup', async () => {
  const made = await upgraded();
  const step = async ({ stage }) => { if (stage === 'finish' || stage.startsWith('rollback')) throw new Error('killed'); };
  await assert.rejects(restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2, step }), { code: 'rollback-failed' });
  await recoverRestore({ root: made.root, dataDir: made.dataDir });
  assert.deepEqual((await listBackups(made.dataDir)).map(item => item.manifest.kind), ['upgrade']);
});

test('a backup made without a workspace id is not put over a workspace with none of its documents', async () => {
  const made = await fixture({ extra: { 'documents/budget/index.tsx': 'x' } });
  const backup = await createBackup({ ...made, from: '0.6.1', to: '0.6.1', now: when });
  const { workspaceId, ...old } = backup.manifest;
  await rm(made.root, { recursive: true });
  await makeWorkspace(made.root, { documents: ['letters'] });
  const look = () => inspectTarget(made.root, { manifest: old, backupRoot: join(backup.directory, 'workspace'), appVersion: '0.6.1', workspaceFormat: 1 });
  assert.match(plain((await look()).message ?? ''), /another OpenDoc workspace, with letters\./);
});

test('a copy of changed files can be restored over a folder that has none of the documents it holds', async () => {
  const made = await fixture({ extra: { 'documents/a/index.tsx': 'x' } });
  const backup = await createBackup({ ...made, from: '0.6.1', to: '0.6.1', now: when });
  await put(made.root, 'documents/budget/index.tsx', 'the restore removes this');
  const { before } = await restoreWorkspace({ ...made, name: backup.name, workspaceFormat: 1 });
  const { workspaceId, ...old } = before.manifest;
  const look = await inspectTarget(made.root, { manifest: old, backupRoot: join(before.directory, 'workspace'), appVersion: '0.6.1', workspaceFormat: 1 });
  assert.equal(look.state, 'workspace');
});

test('a folder that holds only version control data is refused with words that say so', async () => {
  const made = await fixture({ extra: { 'documents/a/index.tsx': 'x' } });
  const backup = await createBackup({ ...made, from: '0.6.1', to: '0.6.1', now: when });
  const folder = join(made.base, 'only-git');
  await put(folder, '.git/HEAD', 'ref');
  const look = await inspectTarget(folder, { manifest: backup.manifest, backupRoot: join(backup.directory, 'workspace'), appVersion: '0.6.1', workspaceFormat: 1 });
  assert.match(look.message, /It holds only version control or sync data\./);
});

test('after an undo, a folder that stayed for files added since is not called version control', async () => {
  const made = await upgraded();
  const first = await restoreWorkspace({ ...made, name: made.backup.name, workspaceFormat: 2 });
  await put(made.root, 'documents/dropped/notes.txt', 'mine, written after the restore');
  const undone = await restoreWorkspace({ ...made, name: first.before.name, workspaceFormat: 2, now: new Date(2027, 0, 1) });
  assert.deepEqual(undone.kept, ['documents/dropped']);
  const note = restoredNote(undone.record, { root: made.root, readOnly: false });
  assert.match(note.detail, /they still hold other files/);
});

test('an older backup that copied the passing files of a render is not called incomplete', async () => {
  const made = await fixture({ extra: { 'documents/a/index.tsx': 'x' } });
  const backup = await createBackup({ ...made, from: '0.6.1', to: '0.6.1', now: when });
  await put(join(backup.directory, 'workspace'), 'documents/a/.forme-render-1.mjs', 'render');
  await writeFile(join(backup.directory, 'backup.json'), JSON.stringify({ ...backup.manifest, files: backup.manifest.files + 1, bytes: backup.manifest.bytes + 6 }));
  assert.equal((await inspectBackups(made.dataDir, { workspaceFormat: 1 }))[0].problem, null);
});

test('a failed restore of a gone folder behind a link leaves the folders that were already there', async () => {
  const made = await upgraded();
  const deep = join(made.base, 'a-rather-long-name-for-the-real-place', 'parent');
  await mkdir(deep, { recursive: true });
  await symlink(deep, join(made.base, 'l'));
  const source = join(made.base, 'l', 'Reports');
  await writeFile(join(made.backup.directory, 'backup.json'), JSON.stringify({ ...made.backup.manifest, source }));
  await chmod(join(made.backup.directory, 'workspace', 'package.json'), 0o000);
  const { flow } = await setup({ made, answers: [yes] });
  assert.equal((await flow.restore(made.backup.name)).ok, false);
  assert.equal(await exists(join(deep, 'Reports')), false);
  assert.equal(await exists(deep), true, 'the empty folder that was there before');
});

test('on random trees, a kill at every step and again during the undo: all as it was, and no copy of changes nobody made', async () => {
  for (let seed = 1; seed <= 6; seed++) {
    const made = async () => {
      const next = random(seed);
      const { root, dataDir } = await fixture();
      await scramble(root, next, 'old');
      const backup = await createBackup({ root, dataDir, from: '0.6.1', to: '0.6.1', now: when });
      await scramble(root, next, 'new');
      return { root, dataDir, name: backup.name };
    };
    const dry = await made();
    let steps = 0;
    await restoreBackup({ ...dry, step: async ({ stage }) => { if (stage !== 'copy-before') steps++; } });
    for (let at = 1; at <= steps; at++) {
      const one = await made();
      const start = await tree(one.root);
      let count = 0;
      await assert.rejects(restoreBackup({ ...one, step: async ({ stage }) => { if (stage.startsWith('rollback') || (stage !== 'copy-before' && ++count === at)) throw new Error('killed'); } }), { code: 'rollback-failed' });
      let undone = 0;
      await recoverRestore({ root: one.root, dataDir: one.dataDir, step: async () => { if (++undone % 2) throw new Error('killed again'); } }).catch(() => {});
      await recoverRestore({ root: one.root, dataDir: one.dataDir });
      assert.deepEqual(await tree(one.root), start, `seed ${seed}, step ${at} of ${steps}`);
      assert.deepEqual((await listBackups(one.dataDir)).map(item => item.manifest.kind), ['upgrade'], `seed ${seed}, step ${at}: no extra backup`);
    }
  }
});

test('a file written where the restore was about to make a folder survives the undo', async () => {
  const made = await fixture({ extra: { 'documents/a/index.tsx': 'x', 'themes/one/index.ts': 'theme' } });
  const backup = await createBackup({ ...made, from: '0.6.1', to: '0.6.1', now: when });
  await rm(join(made.root, 'themes'), { recursive: true });
  await assert.rejects(restoreBackup({ ...made, name: backup.name, step: async ({ stage }) => { if (stage === 'finish' || stage.startsWith('rollback')) throw new Error('killed'); } }), { code: 'rollback-failed' });
  await rm(join(made.root, 'themes'), { recursive: true });
  await put(made.root, 'themes', 'my list of themes');
  await recoverRestore({ root: made.root, dataDir: made.dataDir });
  const kept = (await listBackups(made.dataDir)).find(item => item.manifest.interrupted);
  assert.deepEqual(await contents(kept.directory), ['my list of themes']);
});
