const list = document.getElementById('list');
const message = document.getElementById('message');
const working = document.getElementById('working');
const workingText = document.getElementById('working-text');
const workingBar = document.getElementById('working-bar');
let restoring = false;

const element = (tag, className, textContent) => Object.assign(document.createElement(tag), { ...(className ? { className } : {}), ...(textContent ? { textContent } : {}) });
const button = (text, label, run) => {
  const node = Object.assign(element('button', '', text), { type: 'button' });
  if (label) node.setAttribute('aria-label', label);
  node.addEventListener('click', run);
  return node;
};

/** An error from the main process without Electron's words around it. */
const reason = error => error.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');

/** `copy`: the backup a restore just made, offered with the message; `path`: its folder. */
function say(text, { error = false, copy, path } = {}) {
  message.className = error ? 'error' : text ? 'notice' : '';
  message.replaceChildren();
  if (!text) return;
  message.append(element('p', '', text));
  if (path) message.append(pathText(element('p', 'mono'), path));
  if (copy) {
    const actions = element('div', 'actions');
    actions.append(button('Show', 'Show the files from just before the restore', () => act(() => window.opendocShell.revealBackup(copy))));
    message.append(actions);
  }
}

const rows = () => [...list.querySelectorAll('li[data-backup]')];

/** The list was drawn again: the keyboard goes back to the same button; when its backup is gone, to the one now in its place. */
function refocus(backup, what, place = 0) {
  const row = rows().find(item => item.dataset.backup === backup);
  const near = rows()[Math.min(place, rows().length - 1)];
  (row?.querySelector(`button[data-action="${what}"]`) ?? message.querySelector('button') ?? near?.querySelector('button'))?.focus();
}

async function act(run) {
  const from = document.activeElement;
  const [backup, what] = [from?.closest('li')?.dataset.backup, from?.dataset.action];
  const place = rows().findIndex(row => row.dataset.backup === backup);
  try {
    const result = await run();
    say(result?.message ?? '', { error: result?.ok === false, copy: result?.copy });
  } catch (error) { say(`Something went wrong: ${reason(error)}`, { error: true }); }
  await load();
  refocus(backup, what, place);
}

const disable = value => { for (const node of document.querySelectorAll('button')) node.disabled = value; };

async function progress() {
  const state = await window.opendocShell.restoreState().catch(() => null);
  if (!restoring) return;
  // Nothing to report yet: a question is open over this window.
  const appeared = working.hidden && Boolean(state);
  working.hidden = !state;
  if (state) {
    if (state.text !== workingText.textContent) workingText.textContent = state.text;
    if (state.total) workingBar.value = state.done / state.total;
    else workingBar.removeAttribute('value');
    // Every button is off, so the keyboard waits on the progress instead of nowhere.
    if (appeared) working.focus({ preventScroll: true });
  }
  setTimeout(progress, 120);
}

async function restore(name) {
  if (restoring) return;
  restoring = true;
  say('');
  disable(true);
  list.setAttribute('aria-busy', 'true');
  void progress();
  let result;
  try { result = await window.opendocShell.restoreBackup(name); }
  catch (error) { result = { ok: false, message: `Something went wrong: ${reason(error)}` }; }
  restoring = false;
  working.hidden = true;
  workingText.textContent = '';
  list.removeAttribute('aria-busy');
  say(result?.message ?? '', { error: result?.ok === false, copy: result?.copy, path: result?.path });
  await load();
  disable(false);
  refocus(name, 'restore');
}

function backupRow(item, workspace) {
  const row = element('li');
  row.dataset.backup = item.name;
  const text = element('div', 'list-text');
  const title = element('span', 'list-title');
  if (item.dateText) title.textContent = item.dateText;
  else title.append(fileName(item.name));
  text.append(title, element('span', 'list-detail', [item.versionText, item.kind ? item.title : null, item.sizeText].filter(Boolean).join(' · ')));
  if (item.problem) text.append(element('span', 'list-problem', item.problem));
  const which = `${workspace ? `of ${workspace} ` : ''}${item.dateText ? `from ${item.dateText}` : item.name}`;
  const actions = element('div', 'row-actions');
  const add = (what, label, description, run) => {
    const node = button(label, description, run);
    node.dataset.action = what;
    actions.append(node);
  };
  if (!item.problem) add('restore', 'Restore…', `Restore the backup ${which}`, () => restore(item.name));
  add('show', 'Show files', `Show files of the backup ${which}`, () => act(() => window.opendocShell.revealBackup(item.name)));
  add('delete', 'Delete', `Delete the backup ${which}`, () => act(() => window.opendocShell.deleteBackup(item.name)));
  row.append(text, actions);
  return row;
}

const folderNotes = { gone: 'The folder is not there any more. Restore… can create it again.', empty: 'The folder is empty now. Restore… can fill it again.' };

/** One section for each workspace folder, in the order of its newest backup; what cannot be read comes last. */
function group(source, items, index) {
  const section = element('section', 'backup-group');
  const heading = element('h2');
  heading.id = `workspace-${index}`;
  const workspace = source?.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  if (source) heading.append(fileName(workspace));
  else heading.textContent = 'Backups that cannot be read';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading);
  if (source) section.append(pathText(element('p', 'hint mono'), source));
  const state = items.find(item => item.folder)?.folder;
  // The list only says Restore… can help where a backup of this folder has that button.
  const note = state === 'gone' && items.every(item => item.problem) ? 'The folder is not there any more.' : folderNotes[state];
  if (note) section.append(element('p', 'folder-note', note));
  const rows = element('ul', 'list');
  rows.append(...items.map(item => backupRow(item, workspace)));
  section.append(rows);
  return section;
}

async function load() {
  let found;
  try { found = await window.opendocShell.backups(); }
  catch (error) {
    const failed = element('div', 'empty');
    const words = element('p', '', `The backups could not be read: ${reason(error)}`);
    words.setAttribute('role', 'alert');
    const again = button('Try again', '', () => void load().then(() => (list.querySelector('button') ?? document.querySelector('h1')).focus()));
    failed.append(words, again);
    list.replaceChildren(failed);
    return;
  }
  const { rows: items, notices } = found;
  list.replaceChildren();
  for (const text of notices) {
    const notice = element('div', 'notice');
    notice.dataset.kind = 'warning';
    // "<workspace folder>: <what was done>": the folder's name is kept to itself, so an Arabic one does not turn the sentence around.
    const [, name = '', rest = text] = /^([^:]*)(: [\s\S]*)$/.exec(text) ?? [];
    const line = element('p');
    line.append(fileName(name), rest);
    notice.append(line);
    list.append(notice);
  }
  if (!items.length) { list.append(element('p', 'empty', 'No backups yet. One is made before a workspace is upgraded.')); return; }
  const groups = new Map();
  for (const item of items) groups.set(item.source, [...groups.get(item.source) ?? [], item]);
  const sorted = [...groups].sort(([a], [b]) => (a === null) - (b === null));
  list.append(...sorted.map(([source, rows], index) => group(source, rows, index)));
}

// A button reached by keyboard is scrolled clear of the progress and the answer, however tall they are.
const said = document.querySelector('.said');
new ResizeObserver(() => document.body.style.setProperty('--said', `${said.offsetHeight}px`)).observe(said);

// A second window over the workspace: Escape puts it away, except while files are being put back.
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented && !restoring) window.close(); });

void load();
