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

async function draftOf(source: string, format?: 'presentation', data?: unknown) {
  const f = await fixture(), service = new TextEditService(f.root);
  if (data) await writeFile(resolve(f.root, 'documents/proof/data.json'), JSON.stringify(data, null, 2));
  await writeFile(resolve(f.root, 'documents/proof/words.ts'), "export const words = 'Words from a file';");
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
    f, target, artifact,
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

test('a text that would fit by itself is not blamed for a smaller one that would not, however much it grew', async () => {
  // A small line with a number under it, a label above a large title in the next box, a row that is cut off (its edge is out of the
  // box then, and not its text), and a line at the foot.
  const draft = await draftOf(deck(`<View style={{position:'absolute',left:40,top:30,width:300,height:44,overflow:'hidden'}}><Paragraph id="a-small" style={{fontSize:10}}>Small line</Paragraph><Paragraph id="a-number" style={{fontSize:10}}>Number</Paragraph></View>
<View style={{position:'absolute',left:40,top:78,width:500,height:130,overflow:'hidden'}}><Paragraph id="a-label" style={{fontSize:10}}>Label</Paragraph><Heading id="a-title" level={1} style={{fontSize:30}}>First head</Heading><Paragraph id="a-copy" style={{fontSize:10}}>Copy</Paragraph></View>
<View style={{position:'absolute',left:40,top:300,width:300,height:80,overflow:'hidden'}}><View style={{padding:15,backgroundColor:'#eeeeee'}}><Paragraph id="a-cell" style={{fontSize:12,lineHeight:1.5}}>Cell text</Paragraph></View></View>
<View style={{position:'absolute',left:40,top:515,width:300}}><Paragraph id="a-foot" style={{fontSize:9}}>Foot line</Paragraph></View>`), 'presentation');
  const title = 'A headline that takes two lines of the box that it has for itself', small = 'Small words that go on for longer than the line has room, and then for some more, over three lines and a bit of a fourth one';
  try {
    assert.equal(await draft.says({ 'First head': title }), undefined);
    // Beside the label, the title's own second line sticks out by less than it grew. But so does the copy, and by more.
    for (const [text, times] of [['Small line', 1], ['Label', 3], ['Cell text', 1], ['Foot line', 1]] as const) {
      const { misfit } = await draft.preview({ 'First head': title, [text]: small.repeat(times) });
      assert.deepEqual([misfit?.targetId, misfit?.message], [draft.target(text).id, '“Small words that go on for longer than…” does not fit its place on slide 1. Shorten it, then save.']);
    }
    // The number is pushed out of its box then, and over the label, which has grown by more than that.
    assert.equal((await draft.preview({ 'Small line': small, Label: small.repeat(2) })).misfit?.targetId, draft.target('Small line').id);
    // The label pushes the title out of its box, and the small line runs over all of that.
    assert.match((await draft.says({ 'Small line': small.repeat(10), Label: small.repeat(5) }))!, /^2 texts do not fit their places\. /);
    assert.equal(await draft.says({ 'Small line': long, 'First head': `Another ${long}` }), '2 texts do not fit their places. The first is “Words that somebody pasted here without…” on slide 1. Shorten them, then save.');
  } finally { await draft.cleanup(); }
});

test('a text that another one ran over is not blamed for it, and does not hide that one', async () => {
  // Rows of a fixed height, and one with a longer text than the rest of the slide is laid out again from its top, over the others.
  const row = (id: string, title: string, detail: string) => `<View style={{height:90,overflow:'hidden',flexDirection:'row',paddingTop:8}}><View style={{width:260,paddingRight:20}}><Paragraph id="${id}-title" style={{fontSize:18}}>${title}</Paragraph></View><View style={{flex:1}}><Paragraph id="${id}-detail" style={{fontSize:16}}>${detail}</Paragraph></View></View>`;
  const draft = await draftOf(deck(`<View style={{position:'absolute',left:40,top:196,width:880,height:282,overflow:'hidden'}}>${row('a', 'First row', 'First detail')}${row('b', 'Second row', 'Second detail')}${row('c', 'Third row', 'Third detail')}</View>`), 'presentation');
  const mild = 'A row whose title takes two lines', far = 'Words that somebody pasted here without looking at the room. '.repeat(6).trim();
  const one = '“Words that somebody pasted here without…” does not fit its place on slide 1. Shorten it, then save.';
  try {
    assert.equal(await draft.says({ 'Second row': mild }), undefined);
    // In the last one nothing is run over, but the cells of a row are all as high as the highest, also the one that got two lines.
    for (const [text, changes] of [['Third row', { 'Second row': mild, 'Third row': far }], ['Third row', { 'Third row': far, 'Third detail': mild }], ['Second detail', { 'Second row': mild, 'Second detail': far.slice(0, 300) }]] as [string, Record<string, string>][]) {
      const { misfit } = await draft.preview(changes);
      assert.deepEqual([misfit?.targetId, misfit?.message], [draft.target(text).id, one]);
    }
    // The first runs over the place of the second, which is too long as well.
    assert.match((await draft.says({ 'First row': far, 'Second row': far.slice(0, 180) }))!, /^2 texts do not fit their places\. /);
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
      [{ 'First claim': long, 'Second claim': 'A later change' }, '“Words that somebody pasted here without…” does not fit its place on page 1. Shorten it to 700 characters, then save.'],
      [{ 'First claim': '', 'Second claim': 'A later change' }, 'The text that said “First claim” on page 1 cannot be left empty. Type something there, then save.'],
    ] as const) await assert.rejects(draft.preview(changes), (error: MisfitError) => { assert.equal(error.misfit?.message, sentence); assert.equal(error.misfit?.blockId, 'work-lead'); return true; });
  } finally { await draft.cleanup(); }
});

test('a refusal that no other text would cure keeps its own words', async () => {
  const draft = await draftOf(`import {Document,Pages,Paragraph,TextSlot} from '../../src/document';
import data from './data.json'; import {words} from './words';
export const meta={title:'Garden offer',description:'',theme:'neutral'};
export const provenance={dataFile:'documents/proof/data.json'};
export default function Proof(){return <Document title={meta.title}><Pages title={meta.title}><Paragraph id="note"><TextSlot slot="note" field={['note']}>{data.note}</TextSlot></Paragraph><Paragraph id="claim">First claim</Paragraph><Paragraph id="words">{words}</Paragraph></Pages></Document>}`, undefined, { note: 'A note' });
  const plain = (words: RegExp) => (error: MisfitError) => { assert.equal(error.misfit, undefined); assert.match(error.message, words); return true; };
  try {
    await assert.rejects(draft.preview({ 'A note': 'Another note' }), plain(/^The document does not declare a data parser .+ Ask your agent to change it\.$/));
    // An agent has just broken a file of the document, and nobody has noticed yet.
    const words = resolve(draft.f.root, 'documents/proof/words.ts'), change = { 'First claim': 'Other claim' };
    await writeFile(words, 'export const words = ;');
    for (const send of [draft.preview, draft.save]) await assert.rejects(send(change), plain(/words\.ts/));
    // The system stopped the worker, and the same draft is fine a moment later.
    await writeFile(words, "import { existsSync, rmSync } from 'node:fs'; if (existsSync('stop')) { rmSync('stop'); process.exit(1); } export const words = 'Words from a file';");
    for (const send of [draft.preview, draft.save]) {
      await writeFile(resolve(draft.f.root, 'stop'), '');
      await assert.rejects(send(change), plain(/^Render worker exited unexpectedly/));
    }
    assert.equal(await draft.says(change), undefined);
  } finally { await draft.cleanup(); }
});

test('a field of a data file is named by its place there, and a refusal that explains nothing is put down to the text at which it began', async () => {
  const draft = await draftOf(`import {Document,Pages,Paragraph,TextSlot} from '../../src/document';
import {validateTemplateInput} from '../../src/template'; import input from './data.json';
const data=validateTemplateInput((value:any)=>{
  value.rows.forEach((row:any,index:number)=>{if(!row.unit.trim()||row.unit.length>12)throw new Error('offer.rows['+index+'].unit: use nonempty text of at most 12 characters.');});
  if(value.client.split('\\n').length>1)throw new Error('offer.client: use at most 1 supplied lines so this field fits its layout.');
  if(!/^\\d{4}-/.test(value.due))throw new Error('offer.due: use a real date in YYYY-MM-DD format.');
  if(JSON.stringify(value).includes('!'))throw new Error('No calls, please.');
  return value;
},input);
export const meta={title:'Garden offer',description:'',theme:'neutral'};
export const provenance={dataFile:'documents/proof/data.json'};
export default function Proof(){return <Document title={meta.title}><Pages title={meta.title}>
<Paragraph id="client"><TextSlot slot="client" field={['client']}>{data.client}</TextSlot></Paragraph>
<Paragraph id="due"><TextSlot slot="due" field={['due']}>{data.due}</TextSlot></Paragraph>
{data.rows.map((row:any)=><Paragraph key={row.id} id={'row-'+row.id}><TextSlot slot="unit" field={['rows',{id:row.id},'unit']}>{row.unit}</TextSlot></Paragraph>)}
<Paragraph id="note"><TextSlot slot="note" field={['note']}>{data.note}</TextSlot></Paragraph>
</Pages></Document>}`, undefined, { client: 'Client name', due: '2026-09-22', note: 'A note', rows: [{ id: 'one', unit: 'hours' }, { id: 'two', unit: 'days' }] });
  const refused = async (changes: Record<string, string>, text: string, sentence: string) => { for (const send of [draft.preview, draft.save]) await assert.rejects(send(changes), (error: MisfitError) => { assert.deepEqual([error.misfit?.message, error.misfit?.targetId], [sentence, draft.target(text).id]); return true; }); };
  const note = 'The document cannot be shown with “Call us!” in place of “A note” on page 1. Change it, then save.';
  try {
    // Of a draft that comes back after a restart the service knows nothing yet. Not the last text, for the draft fails without it too.
    await assert.rejects(draft.preview({ 'A note': 'Call us!', days: 'weeks' }), (error: MisfitError) => { assert.deepEqual([error.message, error.misfit], ['No calls, please.', undefined]); return true; });
    // Here it is the last one, and stays it while others are typed.
    await refused({ hours: 'mornings', 'A note': 'Call us!' }, 'A note', note);
    await refused({ hours: 'mornings', 'A note': 'Call us!', days: 'weeks' }, 'A note', note);
    // Changed again after the others, it stands before them in the draft.
    assert.equal(await draft.says({ 'A note': 'Call us', days: 'weeks' }), undefined);
    // Repaired, it is not to blame for the next one.
    await refused({ 'A note': 'Call us now', days: 'now!' }, 'days', 'The document cannot be shown with “now!” in place of “days” on page 1. Change it, then save.');
    // The client may be left empty, so that is not what is refused.
    await refused({ 'Client name': '', 'A note': 'Call us!', days: 'weeks' }, 'A note', note);
    // A unit may not, and not be long: the path in the message tells which of them it is.
    await refused({ days: '', 'Client name': '' }, 'days', 'The text that said “days” on page 1 cannot be left empty. Type something there, then save.');
    await refused({ days: 'days of careful work', 'Client name': '' }, 'days', '“days of careful work” does not fit its place on page 1. Shorten it to 12 characters, then save.');
    await refused({ 'Client name': 'Client\nname', days: 'weeks' }, 'Client name', '“Client name” does not fit its place on page 1. Shorten it to one line, then save.');
    await refused({ '2026-09-22': 'In September', days: 'weeks' }, '2026-09-22', 'The document cannot be shown with “In September” in place of “2026-09-22” on page 1. Change it, then save.');
  } finally { await draft.cleanup(); }
});

test('in a document it is a page, also for a text that runs into its header', async () => {
  const draft = await draftOf(`import {Document,Page,Paragraph,View} from '../../src/document';
import {Fixed} from '@formepdf/react';
export const meta={title:'Garden report',description:'',theme:'neutral'};
export default function Proof(){return <Document title={meta.title}><Page size="A4" margin={40}><Fixed position="header"><Paragraph id="head">Running head</Paragraph></Fixed>${box('a', '<Paragraph id="$-text">First claim</Paragraph>')}</Page></Document>}`);
  try {
    assert.equal(await draft.says({ 'First claim': long }), '“Words that somebody pasted here without…” does not fit its place on page 1. Shorten it, then save.');
    // Not the paragraph that the header runs into, though it has changed as well.
    const { misfit } = await draft.preview({ 'Running head': long, 'First claim': 'A claim that takes two lines of the box that it has for itself, where one was enough before' });
    assert.deepEqual([misfit?.targetId, misfit?.message], [draft.target('Running head').id, '“Words that somebody pasted here without…” does not fit its place on page 1. Shorten it, then save.']);
  } finally { await draft.cleanup(); }
});
