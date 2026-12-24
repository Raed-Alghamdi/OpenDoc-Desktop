// "Download a copy" into a folder that cannot be written to says so and offers another one.
import { expect, test } from '@playwright/test';
import { access, chmod, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, nativeCalls, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { libraryReady, waitFor } from './support/helpers.mjs';
import { workDir } from './support/paths.mjs';

let app; let page; let locked;

test.beforeAll(async () => {
  const workspace = await newWorkspace('download');
  locked = join(workDir, 'download-locked');
  await mkdir(locked, { recursive: true });
  await chmod(locked, 0o555);
  app = await launchApp({ profile: await newProfile('download-profile', { defaultWorkspace: workspace }) });
  await stubNative(app, {});
  page = await app.firstWindow();
  await libraryReady(page);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await chmod(locked, 0o755).catch(() => {});
});

const download = () => page.evaluate(() => {
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['a copy'])), download: 'Meeting notes.pdf' });
  document.body.append(link);
  link.click();
  link.remove();
});
const questions = async () => (await nativeCalls(app)).messages.filter(options => options.title === 'The copy was not saved');

test('a copy that cannot be written is said, with a way to choose another folder', async () => {
  await setNative(app, { saveDialog: { canceled: false, filePath: join(locked, 'Meeting notes.pdf') }, messageChoice: 'Cancel' });
  await download();
  await waitFor(async () => (await questions()).length === 1, { what: 'the message' });
  const [question] = await questions();
  expect(question.message).toBe('\u200e\u2066Meeting notes.pdf\u2069 was not saved.');
  expect(question.detail).toBe('You do not have permission to write to that folder.');
  expect(question.buttons).toEqual(['Choose another folder', 'Cancel']);
});

test('an Arabic file name does not turn the sentence around', async () => {
  // GTK takes a line's direction from its first letter, so the name is marked off and the line starts left to right.
  const name = 'محضر الاجتماع.pdf';
  await setNative(app, { saveDialog: { canceled: false, filePath: join(locked, name) }, messageChoice: 'Cancel' });
  await download();
  const said = async () => (await questions()).find(options => options.message.includes(name));
  await waitFor(said, { what: 'the message' });
  expect((await said()).message).toBe(`\u200e\u2066${name}\u2069 was not saved.`);
});

test('choosing another folder asks where again, and saves there', async () => {
  const good = join(workDir, 'download-good.pdf');
  // The first answer is the locked folder; once the message is up, the next one is a folder that works.
  await app.evaluate(({ dialog }, paths) => {
    const answers = [...paths];
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: answers.shift() });
    dialog.showMessageBox = async () => ({ response: 0 });
  }, [join(locked, 'Meeting notes.pdf'), good]);
  await download();
  await waitFor(() => access(good).then(() => true, () => false), { what: 'the saved copy' });
  expect(await readFile(good, 'utf8')).toBe('a copy');
});
