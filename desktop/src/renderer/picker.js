const opening = 'Opening the workspace…'; // An AppImage's first start still copies its runtime behind it: a few seconds.
const recent = document.getElementById('recent');
const message = document.getElementById('message');
const buttons = [document.getElementById('open'), document.getElementById('create')];
const params = new URLSearchParams(location.search);
let closed = params.get('closed'); // the workspace File > Close Workspace left: its row takes the focus, once
let waiting = false; // the message says what is going on, and goes with it

function say(text, { error = false, actions = [] } = {}) {
  waiting = false;
  message.className = error ? 'error' : '';
  message.replaceChildren();
  if (text) message.append(Object.assign(document.createElement('p'), { textContent: text }));
  // Under a long list the message would be off the screen.
  if (error) message.scrollIntoView({ block: 'nearest' });
  if (actions.length) {
    const row = Object.assign(document.createElement('div'), { className: 'actions' });
    for (const { label, run } of actions) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      button.addEventListener('click', run);
      row.append(button);
    }
    message.append(row);
  }
}

function wait(text) { say(text); waiting = true; }

function busy(value) { for (const button of document.querySelectorAll('button')) button.disabled = value; }

async function show(result, path) {
  if (!result || result.canceled) { if (waiting) say(''); return; }
  if (result.ok) { if (!result.quiet) wait(opening); return; }
  const actions = [];
  if (result.code === 'stale-lock') actions.push({ label: 'Clear stale lock', run: () => act(() => window.opendocShell.clearLock(path ?? result.path)) });
  if (result.code === 'service-running') actions.push({ label: 'Stop it with opendoc stop', run: () => act(() => window.opendocShell.stopService(path ?? result.path)) });
  say(result.message, { error: true, actions });
}

async function act(run, path) {
  const from = document.activeElement;
  const index = [...recent.querySelectorAll('.open')].indexOf(from);
  busy(true);
  try { await show(await run(), path); } catch (error) { say(`Something went wrong: ${error.message}`, { error: true }); }
  finally { busy(false); await load(); }
  // Disabling the buttons and drawing the list again drop the keyboard: it goes to what the message offers, or back.
  if (document.activeElement !== document.body) return;
  (message.querySelector('button') ?? (index < 0 ? from : recent.querySelectorAll('.open')[index]))?.focus();
}

async function load() {
  const items = await window.opendocShell.recent();
  recent.replaceChildren();
  if (!items.length) { recent.append(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'No workspaces yet.' })); return; }
  const list = Object.assign(document.createElement('ul'), { className: 'recent' });
  for (const item of items) {
    const row = document.createElement('li');
    const open = Object.assign(document.createElement('button'), { type: 'button', className: 'open' });
    open.append(userText(Object.assign(document.createElement('span'), { className: 'name' }), item.name), pathText(Object.assign(document.createElement('span'), { className: 'path' }), item.path, item.exists ? '' : item.exists === null ? ' (not answering)' : ' (not found)'));
    open.addEventListener('click', () => { wait(opening); void act(() => window.opendocShell.open(item.path), item.path); });
    const forget = Object.assign(document.createElement('button'), { type: 'button', className: 'forget', textContent: 'Remove' });
    forget.setAttribute('aria-label', `Remove ${item.name} from the list`);
    forget.addEventListener('click', async () => {
      const index = [...list.children].indexOf(row);
      await act(() => window.opendocShell.forget(item.path));
      // The list was drawn again: the keyboard goes to the row that took this one's place.
      (recent.querySelectorAll('.forget')[index] ?? recent.querySelector('li:last-child .forget') ?? buttons[0]).focus();
    });
    row.append(open, forget);
    list.append(row);
  }
  recent.append(list);
  const row = closed ? list.children[items.findIndex(item => item.path === closed)]?.querySelector('.open') : null;
  row?.focus();
  row?.scrollIntoView({ block: 'nearest' });
  closed = null;
}

buttons[0].addEventListener('click', () => act(async () => {
  const choice = await window.opendocShell.openDialog();
  if (!choice.path) return choice;
  wait(opening);
  return window.opendocShell.open(choice.path);
}));
buttons[1].addEventListener('click', () => act(async () => {
  const choice = await window.opendocShell.createDialog();
  if (!choice.path) return choice;
  wait('Creating the workspace. This can take a minute…');
  return window.opendocShell.create(choice.path);
}));
// A design pack that was opened before any workspace was: it opens once the user chooses one.
void window.opendocShell.pendingPack().then(pack => { if (pack && !params.get('error')) say(`Choose a workspace to review ${pack.name}. It opens in the Import dialog.`); });
if (params.get('error')) void show({ ok: false, message: params.get('error'), code: params.get('code'), path: params.get('path') }, params.get('path') || undefined);
void load();
