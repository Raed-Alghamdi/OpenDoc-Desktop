// The place being read stays on screen while the pages change size: zoom, the wheel, the window, the side panel, the
// end of a presentation. The page box and what agents are told name the page that is really there.
import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, readJson, slow } from './support/helpers.mjs';

const words = 'Ordinary words fill this page so that there is something to read at every size of the window. '.repeat(12);
const report = `import { Document, Pages, PageBreak, Heading, Paragraph } from 'opendoc';
export const meta = { title: 'Long report', description: 'Fixture', kind: 'report', theme: 'neutral' };
export default function LongReport() {
  return <Document title="Long report"><Pages title="Long report">
    ${Array.from({ length: 30 }, (_, index) => `${index ? '<PageBreak />' : ''}<Heading id="h${index + 1}" level={1}>Part ${index + 1}</Heading><Paragraph id="p${index + 1}">${words}${index === 21 ? 'A zanzibar lantern.' : ''}</Paragraph>`).join('\n')}
  </Pages></Document>;
}
`;

/** The sheet on the line the page box goes by (20px under the top of the view), and which part of its page is there. */
const place = page => page.evaluate(() => {
  const view = document.querySelector('.reader-scroll'), box = view.getBoundingClientRect(), line = box.top + 20;
  const sheets = [...view.querySelectorAll('[data-sheet]')];
  const sheet = sheets.find(item => item.getBoundingClientRect().bottom >= line) ?? sheets.at(-1);
  const paper = sheet.querySelector('.pdf-page').getBoundingClientRect();
  return { sheet: Number(sheet.dataset.sheet), down: (line - paper.top) / paper.height, across: (box.left + view.clientWidth / 2 - paper.left) / paper.width,
    width: Math.round(paper.width), top: view.scrollTop };
});
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))));

test.describe.serial('the reading place', () => {
  let app; let page; let workspace;
  const box = (label = 'Page') => page.getByRole('textbox', { name: `${label} number` });
  const zoom = async name => {
    await page.getByRole('combobox', { name: 'Zoom' }).click();
    await page.getByRole('option', { name, exact: true }).click();
    await frames(page);
  };
  const wheel = async direction => {
    await page.locator('.reader-scroll').hover();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100 * direction);
    await page.keyboard.up('Control');
    await frames(page);
  };
  const size = async (width, height = 900) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(640, 480); window.setContentSize(w, h); }, [width, height]);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    await frames(page);
  };
  const comments = async () => { await page.getByRole('button', { name: /^Comments/ }).first().click(); await frames(page); };
  const goTo = async (number, label) => { await box(label).fill(String(number)); await box(label).press('Enter'); await frames(page); };
  /** The page box names it; a small window has the number on the "Reading controls" button instead. */
  const named = async (number, label, message) => expect.poll(async () => await box(label).count()
    ? box(label).inputValue() : (await page.getByRole('button', { name: 'Reading controls' }).textContent()).split(' /')[0], { message }).toBe(String(number));
  const told = () => readJson(join(workspace, '.opendoc', 'current.json')).then(value => value.page);
  const open = async (id, count) => {
    await page.evaluate(value => { location.hash = `document/${value}`; }, id);
    await expect(page.locator('[data-sheet]')).toHaveCount(count, slow);
    await page.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached', timeout: 120_000 });
    await frames(page);
  };
  /** Makes each change in turn and expects the same part of the same page on the line, and its number everywhere. */
  const holds = async (changes, number, label = 'Page') => {
    const before = await place(page);
    expect(before.sheet).toBe(number);
    for (const [name, change, resizes = true] of changes) {
      const width = (await place(page)).width;
      await change();
      const after = await place(page);
      if (resizes) expect(after.width, `${name} changes the size of the pages`).not.toBe(width);
      expect(after.sheet, name).toBe(number);
      expect(Math.abs(after.down - before.down), name).toBeLessThan(0.03);
      await named(number, label, name);
      await expect.poll(told, { message: name }).toBe(number);
    }
  };

  test.beforeAll(async () => {
    workspace = await newWorkspace('place');
    await mkdir(join(workspace, 'documents/long-report'), { recursive: true });
    await writeFile(join(workspace, 'documents/long-report/index.tsx'), report);
    app = await launchApp({ profile: await newProfile('place-profile', { defaultWorkspace: workspace }) });
    await stubNative(app);
    page = await app.firstWindow();
    await libraryReady(page);
    await size(1400);
    await open('long-report', 30);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('a number typed into the page box takes the place of the one shown there, by mouse and by keyboard', async () => {
    const type = async (number, leads = number) => { await page.keyboard.type(String(number)); await page.keyboard.press('Enter'); await named(leads); await frames(page); };
    await expect(box()).toHaveValue('1');
    // With the 1 still in it this would be 115, and so the last page.
    await box().click();
    await type(15);
    expect((await place(page)).sheet).toBe(15);
    // The keyboard stays in the box: the next number needs no click, also after one that had to be put right.
    await type(12);
    await type(99, 30);
    await type(14);
    // Nor after the pages have moved on under it.
    await page.locator('.reader-scroll').hover();
    await page.mouse.wheel(0, 3000);
    await expect(box()).not.toHaveValue('14');
    await frames(page);
    await type(11);
    await page.keyboard.type('2');
    await page.keyboard.press('Escape');
    await expect(box()).toHaveValue('11');
    await frames(page);
    await type(13);
    await page.getByRole('button', { name: 'Previous page' }).focus();
    await page.keyboard.press('Tab');
    await expect(box()).toBeFocused();
    await type(16);
    // Whoever goes on to something else before the page has followed keeps the keyboard there.
    await page.evaluate(async () => {
      document.querySelector('.page-input input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      for (let turn = 0; turn < 20; turn++) await null; // the number has changed, and no frame was drawn yet
      document.querySelector('.reader-scroll').focus();
    });
    await named(17);
    await frames(page);
    await expect(page.locator('.reader-scroll')).toBeFocused();
    await box().click();
    // A second click is for the caret, to change one digit.
    await box().click();
    expect(await box().evaluate(field => field.selectionEnd - field.selectionStart)).toBe(0);
  });

  test('the first digit replaces the number whatever is selected by then, and the caret is left to whoever puts it there', async () => {
    const enter = async leads => { await page.keyboard.press('Enter'); await named(leads); await frames(page); };
    const paste = async text => { await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text); await page.keyboard.press('Control+V'); };
    // What a page that moves, or another program, does to the selection between the click and the digit.
    const deselect = () => box().evaluate(field => field.setSelectionRange(field.value.length, field.value.length));
    // The keyboard is in the box already, from the number before: the click is still the first one.
    await goTo(1);
    await box().click();
    await deselect();
    await page.keyboard.type('15');
    await enter(15);
    await deselect();
    await paste('12');
    await enter(12);
    // Backspace takes all of it too, and not one digit of a number that nobody typed.
    await deselect();
    await page.keyboard.press('Backspace');
    await expect(box()).toHaveValue('');
    await page.keyboard.type('14');
    await enter(14);
    // A digit typed after a pasted one is added to it.
    await paste('2');
    await page.keyboard.type('3');
    await expect(box()).toHaveValue('23');
    await enter(23);
    // With the caret in it, by an arrow key or a second click, a digit is a digit more.
    await goTo(1);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('6');
    await enter(16);
    await goTo(2);
    await page.locator('.reader-scroll').focus();
    await box().click();
    await box().click();
    await deselect();
    await page.keyboard.type('5');
    await enter(25);
    // End goes to the last number, and puts the caret there as well: Backspace takes one digit of it.
    await page.keyboard.press('End');
    const last = await box().inputValue();
    expect(last).toMatch(/^\d\d$/);
    await page.keyboard.press('Backspace');
    await expect(box()).toHaveValue(last[0]);
    await enter(Number(last[0]));
  });

  test('thirty times in a row, from the zoom box and while the pages still move, the number typed is the number meant', async () => {
    const { x, y, width, height } = await box().boundingBox();
    for (let round = 0; round < 30; round++) {
      const number = 10 + (round * 7) % 20;
      await page.getByRole('combobox', { name: 'Zoom' }).focus();
      if (round % 3 === 1) { await page.mouse.move(600, 500); await page.mouse.wheel(0, 900); }
      await page.mouse.click(x + width / 2, y + height / 2);
      await page.keyboard.type(String(number));
      await page.keyboard.press('Enter');
      // Read at once: the next round begins while the pages are on their way.
      expect(await box().inputValue(), `round ${round + 1}`).toBe(String(number));
    }
    await named(10 + (29 * 7) % 20);
  });

  test('zoom, the wheel, a narrower window and the comments panel leave page 15 where it was', async () => {
    await goTo(15);
    await page.locator('.reader-scroll').evaluate(element => { element.scrollTop += 300; });
    await frames(page);
    await holds([
      ['300%', () => zoom('300%')],
      ['75%', () => zoom('75%')],
      ['the wheel up', () => wheel(1)],
      ['the wheel down', () => wheel(-1)],
      ['Fit width', () => zoom('Fit width')],
      ['a narrower window', () => size(900)],
      ['the comments panel', comments],
      ['the panel closed', comments],
      ['a narrow window', () => size(640, 480)],
      ['a wide window', () => size(1400)],
      // Ctrl and plus: the whole interface larger, which leaves the pages of "Fit width" less room.
      ['a larger interface', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5)).then(() => frames(page))],
      ['the interface as it was', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1)).then(() => frames(page))],
    ], 15);
  });

  test('sideways the middle of the view stays on the same part of the page', async () => {
    // Narrow enough that the page is wider than the view at both sizes below.
    await size(900);
    await zoom('Fit width');
    expect((await place(page)).across).toBeCloseTo(0.5, 1);
    await zoom('300%');
    expect((await place(page)).across).toBeCloseTo(0.5, 1);
    // Read towards the right of the page, as an Arabic line begins there.
    await page.locator('.reader-scroll').evaluate(element => { element.scrollLeft += 300; });
    await frames(page);
    const { across } = await place(page);
    await zoom('200%');
    expect((await place(page)).across).toBeCloseTo(across, 1);
    // Its edge, which only the larger size shows, is there again after a look at the whole page. Read on, it is the middle.
    await zoom('300%');
    await page.locator('.reader-scroll').evaluate(element => { element.scrollLeft = element.scrollWidth; });
    await frames(page);
    const edge = await place(page);
    await zoom('Fit width');
    await zoom('300%');
    expect((await place(page)).across).toBeCloseTo(edge.across, 2);
    await zoom('Fit width');
    await page.locator('.reader-scroll').evaluate(element => { element.scrollTop += 50; });
    await frames(page);
    // The panel makes the view narrower than the page for a moment: that is no place someone chose.
    await comments();
    await zoom('300%');
    expect((await place(page)).across).toBeCloseTo(0.5, 1);
    await comments();
    await zoom('Fit width');
    await size(1400);
  });

  test('the first page at the top stays at the top, and the last page stays the last', async () => {
    await goTo(1);
    await page.locator('.reader-scroll').evaluate(element => { element.scrollTop = 0; });
    await frames(page);
    for (const name of ['300%', '75%', 'Fit width']) {
      await zoom(name);
      expect((await place(page)).top, name).toBe(0);
      await expect(box()).toHaveValue('1');
    }
    await goTo(30);
    for (const name of ['75%', '300%', '75%', 'Fit width']) {
      await zoom(name);
      await expect(box(), name).toHaveValue('30');
      await expect.poll(told).toBe(30);
    }
    // The very end, which smaller pages cannot scroll to: the size it was read at shows it again.
    await page.locator('.reader-scroll').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await frames(page);
    const end = await place(page);
    for (const [name, there, back] of [['the comments panel', comments, comments], ['75%', () => zoom('75%'), () => zoom('Fit width')]]) {
      await there();
      expect((await place(page)).width, name).toBeLessThan(end.width);
      await back();
      expect(Math.abs((await place(page)).top - end.top), name).toBeLessThan(2);
    }
    const view = page.locator('.reader-scroll');
    // In a window that grows, the browser moves the view up before the pages are any wider.
    for (const [name, above] of [['the very end', 0], ['near the end', 200]]) {
      await size(640, 480);
      await view.evaluate((element, by) => { element.scrollTop = element.scrollHeight - element.clientHeight - by; }, above);
      await frames(page);
      const { down } = await place(page);
      await size(1400);
      const after = await place(page), left = await view.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop);
      expect(after.sheet, name).toBe(30);
      expect(Math.abs(after.down - down) < 0.03 || (after.down < down && left < 2), `${name}: ${after.down} of the page instead of ${down}, ${left}px above the end`).toBe(true);
    }
    // It is over with a page number typed there, where the view cannot move any further, and for someone who read elsewhere meanwhile.
    const scroll = async change => { await view.evaluate((element, by) => { element.scrollTop += by; }, change); await frames(page); };
    for (const [name, move] of [['a page number', () => goTo(30)], ['away and back', async () => { await scroll(-900); await scroll(5000); }]]) {
      await zoom('300%');
      await goTo(30);
      await scroll(-400);
      await expect(box()).toHaveValue('29');
      await zoom('75%');
      await move();
      await zoom('300%');
      expect((await place(page)).sheet, name).toBe(30);
      await expect(box()).toHaveValue('30');
    }
    await zoom('Fit width');
  });

  test('what moves the view on purpose wins, with a change of size at the same time', async () => {
    const sheetOnLine = async () => (await place(page)).sheet;
    const inView = locator => locator.evaluate(element => {
      const view = document.querySelector('.reader-scroll').getBoundingClientRect(), at = element.getBoundingClientRect();
      return at.bottom > view.top && at.top < view.bottom;
    });
    // A page number, and the zoom straight after.
    await goTo(8);
    await holds([['300%', () => zoom('300%')], ['Fit width', () => zoom('Fit width')]], 8);
    // A search result, then other sizes and the panel while the find bar is open.
    await page.evaluate(() => { location.hash = 'document/long-report?find=zanzibar&page=22'; });
    await expect(page.locator('.find-mark.current')).toBeVisible();
    for (const change of [comments, () => zoom('200%'), () => wheel(1), comments, () => zoom('Fit width')]) {
      await change();
      await expect(box()).toHaveValue('22');
    }
    await page.keyboard.press('Escape');
    // A heading of the contents.
    await page.getByRole('combobox', { name: 'Navigation view' }).click();
    await page.getByRole('option', { name: 'Contents' }).click();
    await page.getByRole('button', { name: 'Part 17 17' }).click();
    await frames(page);
    await holds([['150%', () => zoom('150%')], ['Fit width', () => zoom('Fit width')]], 17);
    // The composer opens beside its component; the sizes change under it.
    await goTo(12);
    await page.locator('[data-sheet="12"] .text-component').first().click();
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await frames(page);
    // (The wheel: a press on the zoom list would close it.)
    await holds([['the wheel up', () => wheel(1)], ['the wheel down', () => wheel(-1)]], await sheetOnLine());
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Say this shorter.');
    await page.getByRole('button', { name: 'Add comment' }).click();
    // A comment's place, chosen from the panel that changes the width, at another size.
    await goTo(3);
    await zoom('150%');
    await comments();
    await page.locator('.comment-jump').first().click();
    await frames(page);
    const commented = page.locator('[data-sheet="12"] [data-block-id="p12"]').first();
    expect(await inView(commented)).toBe(true);
    await comments();
    await zoom('Fit width');
    expect(await inView(commented)).toBe(true);
    // A save renders the page again and puts the edited text back where it was, while the size changes.
    await goTo(6);
    await page.locator('[data-sheet="6"] .text-component').first().click();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    const field = page.getByLabel('Text correction');
    await field.fill(`Changed. ${await field.inputValue()}`);
    await page.getByRole('button', { name: /^Save all/ }).click();
    await zoom('125%');
    await expect(page.getByRole('button', { name: /^Save all/ })).toHaveCount(0, slow);
    await frames(page);
    expect(await inView(page.locator('[data-sheet="6"] [data-block-id="p6"]').first())).toBe(true);
    await expect(box()).toHaveValue('6');
    await zoom('Fit width');
    await expect(box()).toHaveValue('6');
  });

  test('a new render leaves the reader where they are by then, not where they were at the edit', async () => {
    const file = join(workspace, 'documents/long-report/index.tsx');
    const down = pixels => page.locator('.reader-scroll').evaluate((element, by) => { element.scrollTop += by; }, pixels);
    const rendered = async change => {
      const before = (await readJson(join(workspace, '.opendoc', 'current.json'))).renderHash;
      await change();
      await expect.poll(async () => (await readJson(join(workspace, '.opendoc', 'current.json'))).renderHash, slow).not.toBe(before);
      await frames(page);
    };
    // Text typed on page 6 waits while page 20 is read, and an agent changes page 25.
    await goTo(6);
    await page.locator('[data-sheet="6"] .text-component').nth(1).click();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    const field = page.getByLabel('Text correction');
    await field.fill(`Again. ${await field.inputValue()}`);
    await page.getByRole('button', { name: 'Done' }).click();
    await goTo(20);
    await down(300);
    await frames(page);
    let there = await place(page);
    await rendered(async () => writeFile(file, (await readFile(file, 'utf8')).replace('Part 25<', 'Part 25, changed<')));
    expect(await place(page)).toEqual(there);
    // Saved, and read on at once.
    await page.getByRole('button', { name: 'Refresh draft' }).click();
    await rendered(async () => { await page.getByRole('button', { name: /^Save all/ }).click(); await down(500); there = await place(page); });
    expect(await place(page)).toEqual(there);
    // Taken back, with a notch of the wheel at once.
    await page.getByRole('button', { name: 'Document options' }).click();
    await rendered(async () => { await page.getByRole('menuitem', { name: 'Undo saved changes' }).click(); await wheel(-1); });
    const after = await place(page);
    expect(after.width).not.toBe(there.width);
    expect(after.sheet).toBe(there.sheet);
    expect(Math.abs(after.down - there.down)).toBeLessThan(0.03);
    await zoom('Fit width');
  });

  test('a slide stays in place, and the end of a presentation leaves the reader on its slide at any size', async () => {
    await page.evaluate(() => { location.hash = 'document/welcome-presentation'; });
    await page.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached', timeout: 120_000 });
    await goTo(4, 'Slide');
    await page.locator('.reader-scroll').evaluate(element => { element.scrollTop += 150; });
    await frames(page);
    await holds([
      ['300%', () => zoom('300%')],
      ['75%', () => zoom('75%')],
      ['Fit width', () => zoom('Fit width')],
      ['a narrower window', () => size(900), false],
      ['the comments panel', comments],
      ['the panel closed', comments],
      ['a wide window', () => size(1400), false],
    ], 4, 'Slide');
    for (const name of ['Fit width', '200%']) {
      await zoom(name);
      await goTo(2, 'Slide');
      await page.getByRole('button', { name: 'Present', exact: true }).click();
      await expect(page.locator('.present-stage')).toHaveAttribute('data-slide', '2');
      await expect(page.locator('.present-stage')).toBeFocused();
      await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('.present-stage')).toHaveAttribute('data-slide', '4');
      await page.getByRole('button', { name: 'End presentation' }).click();
      await expect(page.locator('.present-stage')).toHaveCount(0);
      // The window comes back from the full screen after this, and the pages change size.
      await page.waitForTimeout(1800);
      expect((await place(page)).sheet, name).toBe(4);
      await expect(box('Slide')).toHaveValue('4');
    }
  });
});
