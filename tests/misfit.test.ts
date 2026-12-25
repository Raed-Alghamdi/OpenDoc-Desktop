import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { renderOnce } from '../src/server/render';
import { TextEditService } from '../src/server/edits';
import type { MisfitError } from '../src/server/misfit';
import type { DocumentState } from '../src/shared/types';
import { fixture } from './helpers';

// What a person reads about a draft whose text does not fit its place. The preview goes on in spite of it, and Save does not.

const long = 'Words that somebody pasted here without looking at the room there is for them. '.repeat(30).trim();
const box = (id: string, body: string, style = 'height:44') => `<View style={{position:'absolute',left:40,top:120,width:300,${style},overflow:'hidden'}}>${body.replaceAll('$', id)}</View>`;
const deck = (one: string, two = box('b', '<Paragraph id="$-text" style={{fontSize:20}}>Second claim</Paragraph>')) => `import {Presentation,Slide,Heading,Paragraph,View} from '../../src/document';
export const meta={title:'Garden deck',description:'',theme:'neutral'};
export default function Proof(){return <Presentation title={meta.title}><Slide id="one">${one}</Slide><Slide id="two">${two}</Slide></Presentation>}`;

async function draftOf(source: string, format?: 'presentation') {
  const f = await fixture(), service = new TextEditService(f.root);
  await writeFile(resolve(f.root, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'test-project', name: 'Test project', defaultTheme: null }], assignments: { proof: 'test-project' }, ...(format ? { formats: { proof: format } } : {}) }));
  await writeFile(f.entry, source);
  const { artifact } = await renderOnce(f.root, 'proof');
  const state: DocumentState = { id: 'proof', format: format ?? 'document', status: 'ready', revision: 1, artifact };
  const target = (text: string) => { const found = artifact.textTargets!.find(item => item.runs.some(run => run.source?.value === text)); assert.ok(found, text); return found; };
  /** Changes by the text that stands there. */
  const input = (changes: Record<string, string>) => ({ revision: 1, hash: artifact.hash, edits: Object.entries(changes).map(([text, replacement]) => {
    const found = target(text), run = found.runs.find(run => run.source?.value === text)!;
    return { targetId: found.id, start: run.start, end: run.end, replacement };
  }) });
  return {
    f, target,
    preview: (changes: Record<string, string>) => service.preview('proof', input(changes), state),
    says: async (changes: Record<string, string>) => (await service.preview('proof', input(changes), state)).misfit?.message,
    save: (changes: Record<string, string>) => service.apply('proof', input(changes), state),
    cleanup: async () => { await service.close(); await f.cleanup(); },
  };
}

test('a text that does not fit is shown beside every other change, named with its slide, and only Save refuses it', async () => {
  const draft = await draftOf(deck(box('a', '<Paragraph id="$-text" style={{fontSize:20}}>First claim</Paragraph>')), 'presentation');
  try {
    const changes = { 'First claim': long, 'Second claim': 'A later change' };
    const { artifact, misfit } = await draft.preview(changes);
    assert.equal(artifact.pages.length, 2);
    assert.equal(artifact.blocks['b-text'].text, 'A later change');
    // Longer than the rest of the slide, it has no lines of its own to click: it stays where it stood.
    assert.deepEqual(artifact.textTargets!.find(item => item.id === misfit!.targetId)!.lines.map(({ page, x, y }) => ({ page, x, y })), draft.target('First claim').lines.map(({ page, x, y }) => ({ page, x, y })));
    assert.deepEqual(misfit, { message: '“Words that somebody pasted here without…” does not fit its place on slide 1. Shorten it, then save.', page: 1, blockId: 'a-text', targetId: draft.target('First claim').id });
    const before = await readFile(draft.f.entry, 'utf8');
    await assert.rejects(draft.save(changes), (error: MisfitError) => { assert.deepEqual(error.misfit, misfit); return true; });
    assert.equal(await readFile(draft.f.entry, 'utf8'), before);

    assert.equal(await draft.says({ 'First claim': long, 'Second claim': `Another ${long}` }), '2 texts do not fit their places. The first is “Words that somebody pasted here without…” on slide 1. Shorten them, then save.');
    // Kept apart from the marks around it, or the sentence would stand in the wrong order.
    const arabic = 'كلمات كثيرة لا تتسع لها المساحة ';
    assert.equal(await draft.says({ 'Second claim': arabic.repeat(20) }), `“\u2068كلمات كثيرة لا تتسع لها المساحة كلمات…\u2069” does not fit its place on slide 2. Shorten it, then save.`);

    assert.equal(await draft.says({ 'First claim': 'Shorter', 'Second claim': 'A later change' }), undefined);
    assert.equal((await draft.save({ 'First claim': 'Shorter', 'Second claim': 'A later change' })).count, 2);
    assert.match(await readFile(draft.f.entry, 'utf8'), />Shorter<.*>A later change</s);
  } finally { await draft.cleanup(); }
});

test('the text that takes the room is named, and not the one below that it pushes out', async () => {
  const draft = await draftOf(deck(box('a', '<Heading id="$-title" level={2} style={{fontSize:20}}>First head</Heading><Paragraph id="$-text" style={{fontSize:20}}>First claim</Paragraph>', 'height:90')), 'presentation');
  const higher = 'A headline that takes two lines of the box';
  const itself = '“A headline that takes two lines of the…” does not fit its place on slide 1. Shorten it, then save.';
  try {
    // Whether or not somebody filled that one in as well.
    for (const changes of [{ 'First head': higher }, { 'First head': higher, 'First claim': 'Other claim' }]) {
      const { misfit } = await draft.preview(changes as Record<string, string>);
      assert.deepEqual([misfit!.message, misfit!.blockId], [itself, 'a-title']);
    }
    assert.equal(await draft.says({ 'First head': 'Other head', 'First claim': long }), '“Words that somebody pasted here without…” does not fit its place on slide 1. Shorten it, then save.');
    assert.equal((await draft.preview({ 'First head': long, 'First claim': 'Other claim' })).misfit!.blockId, 'a-title');
    // Each of the two would have been out by itself: the one that is longer comes first, and then the other.
    assert.equal((await draft.preview({ 'First head': higher, 'First claim': long })).misfit!.blockId, 'a-text');
  } finally { await draft.cleanup(); }
});

test('a slide whose text flows on shows the further page, and the sentence keeps to the slide', async () => {
  const draft = await draftOf(deck('<Heading id="a-title" level={1}>First head</Heading><Paragraph id="a-text" style={{fontSize:24}}>First claim</Paragraph>'), 'presentation');
  try {
    const { artifact, misfit } = await draft.preview({ 'First claim': long, 'Second claim': 'A later change' });
    assert.ok(artifact.pages.length > 2);
    assert.equal(misfit!.message, '“Words that somebody pasted here without…” does not fit its place on slide 1. Shorten it, then save.');
    assert.equal(misfit!.page, 1);
  } finally { await draft.cleanup(); }
});

test('a heading or a title left empty is named by what it said', async () => {
  const draft = await draftOf(deck('<Heading id="a-title" level={1}>First head</Heading>', '<Heading id="b-title" level={1}>{meta.title}</Heading>'), 'presentation');
  try {
    for (const [text, sentence] of [['First head', 'The text that said “First head” on slide 1 cannot be left empty. Type something there, then save.'], ['Garden deck', 'The text that said “Garden deck” on slide 2 cannot be left empty. Type something there, then save.']]) {
      for (const send of [draft.preview, draft.save]) await assert.rejects(send({ [text]: '' }), (error: MisfitError) => { assert.equal(error.misfit?.message, sentence); assert.match(error.message, /nonempty/, 'whoever else asks gets the exact words'); return true; });
    }
  } finally { await draft.cleanup(); }
});

test('the opening of a section, which its component keeps short and never empty, is named in the same way', async () => {
  const draft = await draftOf(`import {Document,Pages,Section,Paragraph} from '../../src/document';
export const meta={title:'Garden report',description:'',theme:'neutral'};
export default function Proof(){return <Document title={meta.title}><Pages title={meta.title}><Section id="work" title="The work" lead="First claim"><Paragraph id="a-text">Second claim</Paragraph></Section></Pages></Document>}`);
  try {
    for (const [changes, sentence] of [
      [{ 'First claim': long, 'Second claim': 'A later change' }, '“Words that somebody pasted here without…” does not fit its place on page 1. Shorten it, then save.'],
      [{ 'First claim': '', 'Second claim': 'A later change' }, 'The text that said “First claim” on page 1 cannot be left empty. Type something there, then save.'],
    ] as const) await assert.rejects(draft.preview(changes), (error: MisfitError) => { assert.equal(error.misfit?.message, sentence); assert.equal(error.misfit?.blockId, 'work-lead'); return true; });
  } finally { await draft.cleanup(); }
});

test('in a document it is a page, also for a text that runs into its header', async () => {
  const draft = await draftOf(`import {Document,Page,Paragraph,View} from '../../src/document';
import {Fixed} from '@formepdf/react';
export const meta={title:'Garden report',description:'',theme:'neutral'};
export default function Proof(){return <Document title={meta.title}><Page size="A4" margin={40}><Fixed position="header"><Paragraph id="head">Running head</Paragraph></Fixed>${box('a', '<Paragraph id="$-text">First claim</Paragraph>')}</Page></Document>}`);
  try {
    assert.equal(await draft.says({ 'First claim': long }), '“Words that somebody pasted here without…” does not fit its place on page 1. Shorten it, then save.');
    assert.match((await draft.says({ 'Running head': long }))!, / on page 1/);
  } finally { await draft.cleanup(); }
});
