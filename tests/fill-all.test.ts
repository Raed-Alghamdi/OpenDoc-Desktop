import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, readdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createFromTemplate, TemplateCatalog } from '../src/server/templates';
import { renderOnce } from '../src/server/render';
import { openPdf } from '../src/server/pdf-document';
import { TextEditService } from '../src/server/edits';
import { canFillByHand } from '../src/shared/templates';
import type { DocumentState, RenderArtifact } from '../src/shared/types';
import type { TextEditChange } from '../src/shared/selection';
import { fixture, projectRoot, until } from './helpers';

// A template that is offered by hand is one that a person can finish: all of its text, in one go, without an agent.

/** Other words of the same length and nearly the same width: no letter and no digit stays what it was. */
const pairs = 'ae bd cs ft gq hn il kv mw ou pj rz xy 01 23 45 67 89'.split(' ');
const swapped = new Map(pairs.flatMap(([a, b]) => [[a, b], [b, a], [a.toUpperCase(), b.toUpperCase()], [b.toUpperCase(), a.toUpperCase()]]));
const others = (text: string) => [...text].map(letter => swapped.get(letter) ?? letter).join('');
/** All that is printed, also what no click reaches. */
async function printed(directory: string) {
  const loading = openPdf(new Uint8Array(await readFile(resolve(directory, 'document.pdf')))), found = new Set<string>();
  try {
    const pdf = await loading.promise;
    for (let number = 1; number <= pdf.numPages; number++) {
      const { items } = await (await pdf.getPage(number)).getTextContent();
      for (const word of items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('').match(/\p{L}{2,}/gu) ?? []) found.add(word);
    }
  } finally { await loading.destroy(); }
  return found;
}

/** Every text that a click can replace, once each: one that stands in several places is one text. */
function fillIn(artifact: RenderArtifact, words: (text: string) => string): TextEditChange[] {
  const seen = new Set<string>();
  return (artifact.textTargets ?? []).flatMap(target => target.runs.flatMap(run => {
    if (!run.source || run.protected || !/[\p{L}\p{N}]/u.test(run.source.value) || seen.has(run.source.bindingId!)) return [];
    seen.add(run.source.bindingId!);
    return [{ targetId: target.id, start: run.start, end: run.end, replacement: words(run.source.value) }];
  }));
}

/** What stays, because the layout prints it: the running head of the one, the first word of a paper's abstract. */
const fixed: Record<string, string[]> = { 'company-profile': ['COMPANY', 'PROFILE'], 'scientific-paper': ['Abstract'] };

test('each template offered by hand can be filled in as a whole and saved in one go', { timeout: 180_000 }, async t => {
  const f = await fixture();
  try {
    await cp(resolve(projectRoot, 'templates'), resolve(f.root, 'templates'), { recursive: true });
    const offered = (await new TemplateCatalog(f.root).list()).filter(item => canFillByHand(item.hand!)).map(item => item.id);
    assert.equal(offered.length, 10);
    const counts: Record<string, number> = {};
    for (const id of offered) await t.test(id, async () => {
      const made = await createFromTemplate(f.root, id, { title: 'Garden report', projectId: 'test-project', id: `hand-${id}` });
      const before = await renderOnce(f.root, made.id, 60_000);
      const state: DocumentState = { id: made.id, revision: 1, status: 'ready', artifact: before.artifact };
      const edits = fillIn(before.artifact, others), service = new TextEditService(f.root);
      counts[id] = edits.length;
      try {
        const saved = await service.apply(made.id, { revision: 1, hash: before.artifact.hash, edits }, state);
        assert.equal(saved.count, edits.length);
        // As the app and the commands render it: nothing may be out of its place.
        const after = await renderOnce(f.root, made.id, 60_000);
        const now = await printed(after.directory);
        assert.deepEqual([...await printed(before.directory)].filter(word => now.has(word)).sort(), fixed[id] ?? [], 'the words of the template that no click replaces');
        for (const { directory } of [before, after]) await rm(directory, { recursive: true, force: true });
      } finally { await service.close(); }
    });
    // More than one Save took before: these four have that many texts.
    for (const id of ['brand-guidelines', 'company-profile', 'pitch-deck', 'proposal-deck']) assert.ok(counts[id] > 100, `${id}: ${counts[id]}`);
  } finally { await f.cleanup(); }
});

test('over HTTP a draft of any size gets through, and one that is far too large is told what to do', { timeout: 60_000 }, async () => {
  const f = await fixture();
  const child = spawn(process.execPath, ['--import', 'tsx', resolve(projectRoot, 'src/server/index.ts')], { cwd: f.root, env: { ...process.env, OPENDOC_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', data => logs += data); child.stderr.on('data', data => logs += data);
  try {
    let connection: { origin: string; token: string } | undefined;
    await until(async () => { try { connection = JSON.parse(await readFile(resolve(f.root, '.opendoc/server.json'), 'utf8')); return true; } catch { if (child.exitCode !== null) throw new Error(logs); return false; } });
    const { origin, token } = connection!;
    const post = (route: string, body: unknown, signal?: AbortSignal) => fetch(`${origin}/api/${route}`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'X-OpenDoc-Token': token, Origin: origin }, body: JSON.stringify(body) });
    const ready = async () => ((await fetch(`${origin}/api/documents`).then(response => response.json())) as DocumentState[]).find(state => state.status === 'ready');
    await until(async () => !!await ready(), 30_000);
    const state = (await ready())!, [edit] = fillIn(state.artifact!, others);
    const send = (route: string, count: number, replacement: string) => post(`documents/proof/${route}`, { revision: state.revision, hash: 'another', edits: Array.from({ length: count }, () => ({ ...edit, replacement })) });
    for (const route of ['edits', 'edits/preview']) {
      // Read to its end, and then refused for the version it is for, which costs no render: 800 texts of 1,000 Arabic letters.
      assert.equal((await send(route, 800, 'ب'.repeat(1_000))).status, 409, route);
      for (const [count, length] of [[5_001, 1], [300, 8_000]]) {
        const refused = await send(route, count, 'x'.repeat(length));
        assert.equal(refused.status, 400);
        assert.match((await refused.json()).error, /too many changes for one save\. Undo the last ones, save, and then make them again\./, `${route}, ${count} of ${length}`);
      }
    }
    assert.equal((await post('context', { documentId: 'proof', blockId: null, page: 1, editing: true, pendingEdits: 182 })).status, 200);

    // Each change gives up the preview before it. Those that still wait for their turn are not rendered: the last one would wait for them all.
    const rendered = async () => (await readdir(resolve(f.root, '.opendoc/renders'))).length, before = await rendered();
    const preview = (replacement: string, signal?: AbortSignal) => post('documents/proof/edits/preview', { revision: state.revision, hash: state.artifact!.hash, edits: [{ ...edit, replacement }] }, signal);
    for (const words of ['one', 'two', 'three', 'four', 'five']) {
      const given = new AbortController();
      const answer = preview(words, given.signal);
      await new Promise(done => setTimeout(done, 60));
      given.abort();
      await assert.rejects(answer);
    }
    assert.equal((await (await preview('the last')).json()).artifact.textTargets.some((target: { text: string }) => target.text.includes('the last')), true);
    assert.ok(await rendered() - before <= 2, `${await rendered() - before} previews were rendered`);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>(accept => { if (child.exitCode !== null) accept(); else child.once('exit', () => accept()); });
    await f.cleanup();
  }
});
