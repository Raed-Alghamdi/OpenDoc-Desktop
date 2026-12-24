// "Add pictures": what the window refuses before uploading, the first title, which drags are pictures, and the agent's prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPictureName, pictureDrag, pictureLimit, pictureTitle, refusal } from '../src/app/pictures';
import { placePicturesPrompt } from '../src/app/agentPrompts';

test('only PNG and JPEG up to 50 MB are taken, and the rest are told what to do', () => {
  for (const name of ['a.png', 'b.JPG', 'c.jpeg']) assert.equal(refusal({ name, size: pictureLimit }), undefined, name);
  assert.equal(isPictureName('photo.heic'), false);
  assert.equal(refusal({ name: 'IMG_1.HEIC', size: 10 }), 'HEIC pictures cannot be used yet. Save it as JPEG first.');
  assert.equal(refusal({ name: 'x.webp', size: 10 }), 'WEBP pictures cannot be used. Save it as PNG or JPEG first.');
  assert.equal(refusal({ name: 'notes.txt', size: 10 }), 'Only PNG and JPEG pictures can be added.');
  assert.equal(refusal({ name: 'big.png', size: pictureLimit + 1 }), 'It is over 50 MB. Make it smaller first.');
  assert.equal(refusal({ name: 'empty.png', size: 0 }), 'The file is empty.');
  assert.match(refusal({ name: 'holiday', size: 4096 }, true)!, /Folders cannot be added/);
  assert.match(refusal({ name: 'kit.opendoc.zip', size: 10 })!, /drop it on its own/);
});

test('a title comes from the file name, whatever its script', () => {
  assert.equal(pictureTitle('harbour_at-dawn  2.jpg'), 'Harbour at dawn 2');
  assert.equal(pictureTitle('صورة المبنى.png'), 'صورة المبنى');
  assert.equal(pictureTitle('___.png'), 'Picture');
  assert.equal(pictureTitle(`${'a'.repeat(300)}.png`).length, 200);
});

test('a drag of files is for pictures unless it is only packs', () => {
  const files = (...types: string[]) => ({ types: ['Files'], items: types.map(type => ({ kind: 'file', type })) });
  assert.equal(pictureDrag(files('image/png')), true);
  assert.equal(pictureDrag(files('')), true);
  assert.equal(pictureDrag(files('application/zip')), false);
  assert.equal(pictureDrag(files('application/zip', 'image/jpeg')), true);
  assert.equal(pictureDrag({ types: ['text/plain'], items: [] }), false);
  assert.equal(pictureDrag(null), false);
});

test('the prompt names the document, each picture’s ID and where the user wants it', () => {
  const prompt = placePicturesPrompt({ id: 'trip', name: 'Trip report', pictures: [{ id: 'harbour', title: 'Harbour\nat dawn' }], where: '  After the introduction. ' });
  assert.match(prompt, /^Place this picture in the document “Trip report” \(trip\)/);
  assert.match(prompt, /opendoc-assets-media/);
  assert.match(prompt, /- harbour: Harbour at dawn\n/);
  assert.match(prompt, /<placement>\nAfter the introduction\.\n<\/placement>/);
  const open = placePicturesPrompt({ id: 'deck', format: 'presentation', pictures: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] });
  assert.match(open, /these pictures in the presentation deck/);
  assert.match(open, /Choose where they fit/);
  assert.match(open, /editable PowerPoint/);
});
