// Which files the workspace page may hand back to the app, and waiting for the PDF viewer before printing.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { outputFile, printablePdf } from '../../../src/main/output-files.mjs';
import { viewerLoaded } from '../../../src/main/pdf-viewer.mjs';

async function workspace() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'opendoc-output-'))); // macOS: the temporary folder is behind a link
  await mkdir(join(root, 'output', 'packs'), { recursive: true });
  for (const name of ['output/تقرير.pdf', 'output/deck.pptx', 'output/packs/civic.opendoc.zip', 'secret.pdf']) await writeFile(join(root, name), 'x');
  return root;
}

test('a file anywhere under output is accepted as its real path; only a PDF is printable', async () => {
  const root = await workspace();
  for (const name of ['تقرير.pdf', 'deck.pptx', 'packs/civic.opendoc.zip']) assert.equal(await outputFile(root, join(root, 'output', name)), join(root, 'output', name));
  assert.equal(await printablePdf(root, join(root, 'output', 'تقرير.pdf')), join(root, 'output', 'تقرير.pdf'));
  assert.equal(await printablePdf(root, join(root, 'output', 'deck.pptx')), null);
});

test('refuses what is not a file under output: other folders, "..", links that lead out, folders and non-paths', async () => {
  const root = await workspace(), other = await workspace();
  await symlink(join(root, 'secret.pdf'), join(root, 'output', 'link.pdf'));
  for (const value of [join(root, 'secret.pdf'), join(root, 'output', '..', 'secret.pdf'), join(root, 'output', 'link.pdf'), join(root, 'output'), join(root, 'output', 'packs'),
    join(root, 'output', 'missing.pdf'), join(other, 'output', 'تقرير.pdf'), 'output/deck.pptx', '', null, 42, `${root}/output/a\0.pdf`]) assert.equal(await printablePdf(root, value), null, String(value));
  const linked = await mkdtemp(join(tmpdir(), 'opendoc-linked-'));
  await symlink(join(other, 'output'), join(linked, 'output'));
  assert.equal(await outputFile(linked, join(linked, 'output', 'تقرير.pdf')), null);
});

const viewer = states => {
  let asked = 0;
  const frame = { url: 'chrome-extension://viewer/index.html', executeJavaScript: async () => states[Math.min(asked++, states.length - 1)] };
  return { isDestroyed: () => false, mainFrame: { framesInSubtree: [{ url: 'file:///a.pdf' }, frame] } };
};

test('printing waits until the viewer has the whole document, and gives up when it failed or cannot say', async () => {
  const quick = { limit: 500, interval: 100, wait: async () => {} };
  assert.equal(await viewerLoaded(viewer(['loading', 'loading', 'success']), quick), true);
  assert.equal(await viewerLoaded(viewer(['loading', 'failed']), quick), false);
  assert.equal(await viewerLoaded(viewer([undefined]), quick), false);
});
