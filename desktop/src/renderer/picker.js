const opening = 'Opening the workspace…'; // An AppImage's first start still copies its runtime behind it: a few seconds.
const recent = document.getElementById('recent');
const message = document.getElementById('message');
const get = id => document.getElementById(id);
const buttons = [get('open'), get('create')];
const header = document.querySelector('.page-header');
const title = get('title');
const lede = get('lede');
const first = get('first');
const choose = get('choose');
const making = get('making');
const cancel = get('cancel');
let folder = null; // the folder offered on the first start: { path, existing? }
let chosen = false; // the user picked it, so it is not looked for again
let stage = null; // how far a workspace being created is
let slow = 0;
let gaveUp = false; // Cancel was pressed for the workspace being created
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

function busy(value) { for (const button of document.querySelectorAll('button')) if (button !== cancel) button.disabled = value; }

/** No workspace was ever opened (or none is remembered): the page welcomes. Otherwise it lists what there was. */
function view(isFirst) {
  header.hidden = false;
  first.hidden = !isFirst || Boolean(stage);
  choose.hidden = isFirst || Boolean(stage);
  making.hidden = !stage;
  if (stage) return;
  title.textContent = isFirst ? 'Welcome to OpenDoc Desktop' : 'Choose a workspace';
  lede.textContent = isFirst
    ? 'Make polished documents and slides with the help of an AI app, then read, comment on and export them here.'
    : 'A workspace is a folder that holds your documents, themes and templates. OpenDoc Desktop opens one at a time.';
}

function showFolder(next) {
  folder = { ...folder, ...next, existing: next.existing };
  if (folder.path) pathText(get('folder'), folder.path);
  const found = get('found');
  found.hidden = !folder.existing;
  if (folder.existing) pathText(get('found-text'), folder.existing, '.').prepend('You already have a workspace in ');
  get('found-text').dir = 'ltr';
  // Someone who has one most likely wants that one.
  get('open-found').classList.toggle('primary', Boolean(folder.existing));
  get('create-here').classList.toggle('primary', !folder.existing);
  get('create-here').textContent = folder.existing ? 'Create another workspace' : 'Create workspace';
}

const stages = {
  preparing: 'Setting up OpenDoc. This happens once after an install or an update.',
  making: 'Copying templates, themes and examples into your workspace, then checking that they work…',
  opening: 'Opening your workspace…',
};

/** The workspace being created, for as long as it takes; `null` puts the page back. */
function creating(state) {
  const started = !stage && state;
  const giving = !state && gaveUp && stage !== 'opening';
  if (!state || started) gaveUp = false;
  stage = state?.stage ?? null;
  if (!stage) {
    clearTimeout(slow);
    get('slow').hidden = true;
    if (document.activeElement === title || document.activeElement === cancel) document.activeElement.blur();
    view(!recent.childElementCount || Boolean(recent.querySelector('.empty')));
    if (giving) say('Cancelled. Nothing was created.');
    return;
  }
  view(false);
  title.textContent = stage === 'opening' ? 'Opening your workspace' : 'Creating your workspace';
  pathText(lede, state.path);
  get('stage').textContent = stages[stage];
  // Once it is made there is nothing to give up any more.
  cancel.hidden = stage === 'opening';
  cancel.disabled = false;
  if (started) {
    say('');
    slow = setTimeout(() => { get('slow').hidden = false; }, 10_000);
    title.focus();
  }
}

async function show(result, path) {
  if (!result || result.canceled) { if (waiting) say(''); return; }
  if (result.ok) { if (!result.quiet && !stage) wait(opening); return; }
  const actions = [];
  if (result.code === 'stale-lock') actions.push({ label: 'Clear stale lock', run: () => act(() => window.opendocShell.clearLock(path ?? result.path)) });
  if (result.code === 'app-stopped') actions.push({ label: 'Continue', run: () => act(() => window.opendocShell.clearLock(path ?? result.path)) });
  if (result.code === 'service-running') actions.push({ label: 'Stop it with opendoc stop', run: () => act(() => window.opendocShell.stopService(path ?? result.path)) });
  if (result.code === 'gone' || result.code === 'missing') actions.push({ label: 'Try again', run: () => { wait(opening); void act(() => window.opendocShell.open(path ?? result.path), path ?? result.path); } });
  say(result.message, { error: true, actions });
  if (result.code === 'gone') message.querySelector('button').focus();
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
  if (!items.length) {
    recent.append(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'No workspaces yet.' }));
    // Looked up again after a failed try: the folder may be taken now.
    if (!chosen) showFolder(await window.opendocShell.suggestFolder());
    view(true);
    return;
  }
  view(false);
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
      (recent.querySelectorAll('.forget')[index] ?? recent.querySelector('li:last-child .forget') ?? first.querySelector('button.primary')).focus();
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

async function openChosen() {
  const choice = await window.opendocShell.openDialog();
  if (!choice.path) return choice;
  wait(opening);
  return window.opendocShell.open(choice.path);
}

const create = path => window.opendocShell.create(path);
// Also for a creation the menu started while this window is open.
cancel.addEventListener('click', () => {
  gaveUp = true;
  cancel.disabled = true;
  get('stage').textContent = 'Cancelling…';
  void window.opendocShell.cancelCreate();
});

for (const button of [buttons[0], get('open-other')]) button.addEventListener('click', () => act(openChosen));
buttons[1].addEventListener('click', () => act(async () => {
  const choice = await window.opendocShell.createDialog();
  if (!choice.path) return choice;
  return create(choice.path);
}));
get('create-here').addEventListener('click', () => act(() => create(folder.path)));
get('open-found').addEventListener('click', () => { const path = folder.existing; wait(opening); void act(() => window.opendocShell.open(path), path); });
get('change').addEventListener('click', () => act(async () => {
  const next = await window.opendocShell.changeFolder();
  if (!next.canceled) { chosen = true; say(''); showFolder(next); }
  return { ok: true, quiet: true };
}));
document.addEventListener('keydown', event => { if (event.key === 'Escape' && stage && !cancel.hidden && !cancel.disabled) cancel.click(); });
window.opendocShell.onCreating(creating);
// A design pack that was opened while no workspace was: it opens once the user chooses one.
function packWaits(name) {
  const text = `Create or open a workspace to review ${name}. It opens in the Import dialog.`;
  if (message.className !== 'error') return say(text);
  // What went wrong stays, and so do the buttons that mend it: the pack is named between them.
  const line = message.querySelector('.pack-waits') ?? Object.assign(document.createElement('p'), { className: 'pack-waits' });
  line.textContent = text;
  message.insertBefore(line, message.querySelector('.actions'));
  message.scrollIntoView({ block: 'nearest' }); // one line more must not push a button off the screen
}
window.opendocShell.onPack(packWaits);
void window.opendocShell.pendingPack().then(pack => { if (pack && !params.get('error')) packWaits(pack.name); });
if (params.get('error')) void show({ ok: false, message: params.get('error'), code: params.get('code'), path: params.get('path') }, params.get('path') || undefined);
void load();
