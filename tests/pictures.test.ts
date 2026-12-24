// "Add pictures": what the window refuses before uploading, the first title, which drags are pictures, and the agent's prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPictureName, pictureDrag, pictureLimit, pictureTitle, recentFirst, refusal, jpegOrientation } from '../src/app/pictures';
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

test('a JPEG says when its pixels are not upright', () => {
  const exif = (order: 'MM' | 'II', value: number) => {
    const little = order === 'II';
    const tiff = Buffer.alloc(26);
    tiff.write(order, 0);
    const short = (at: number, number: number) => little ? tiff.writeUInt16LE(number, at) : tiff.writeUInt16BE(number, at);
    const long = (at: number, number: number) => little ? tiff.writeUInt32LE(number, at) : tiff.writeUInt32BE(number, at);
    short(2, 42); long(4, 8); short(8, 1); short(10, 0x0112); short(12, 3); long(14, 1); short(18, value);
    const body = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, body.length + 2]), body, Buffer.from([0xff, 0xda, 0, 2])]);
  };
  assert.equal(jpegOrientation(exif('MM', 6)), 6);
  assert.equal(jpegOrientation(exif('II', 8)), 8);
  assert.equal(jpegOrientation(exif('MM', 99)), 1);
  assert.equal(jpegOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2])), 1);
  assert.equal(jpegOrientation(Buffer.from('not a picture')), 1);
  // Cut short at every length: never a throw.
  const whole = exif('II', 6);
  for (let length = 0; length < whole.length; length++) assert.doesNotThrow(() => jpegOrientation(whole.subarray(0, length)));
});

test('the documents to add a picture to are listed the last edited first', () => {
  const documents = [{ id: 'a' }, { id: 'b', updatedAt: '2026-01-02T00:00:00Z' }, { id: 'c', updatedAt: '2026-03-01T00:00:00Z' }];
  assert.deepEqual(recentFirst(documents).map(item => item.id), ['c', 'b', 'a']);
});
