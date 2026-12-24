const list = document.getElementById('list');
const message = document.getElementById('message');

function say(text, error = false) { message.className = error ? 'error' : ''; message.textContent = text; }
const cell = (text, className) => Object.assign(document.createElement('td'), { textContent: text, className: className ?? '' });

async function act(action) {
  const from = document.activeElement;
  const [backup, label] = [from?.closest('tr')?.dataset.backup, from?.textContent];
  try {
    const result = await action();
    if (result && result.ok === false) say(result.message, true);
    else say('');
  } catch (error) { say(`Something went wrong: ${error.message}`, true); }
  await load();
  // The table was drawn again: the keyboard goes back to the same button, or to the list when its backup is gone.
  const row = [...list.querySelectorAll('tr[data-backup]')].find(item => item.dataset.backup === backup);
  ([...row?.querySelectorAll('button') ?? []].find(button => button.textContent === label) ?? list.querySelector('button'))?.focus();
}

async function load() {
  const { rows: items, notices } = await window.opendocShell.backups();
  list.replaceChildren();
  for (const text of notices) {
    const notice = Object.assign(document.createElement('div'), { className: 'notice' });
    notice.dataset.kind = 'warning';
    // "<workspace folder>: <what was done>": the folder's name is kept to itself, so an Arabic one does not turn the sentence around.
    const [, name = '', rest = text] = /^([^:]*)(: [\s\S]*)$/.exec(text) ?? [];
    const line = document.createElement('p');
    line.append(fileName(name), rest);
    notice.append(line);
    list.append(notice);
  }
  if (!items.length) { list.append(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'No backups yet.' })); return; }
  const table = Object.assign(document.createElement('table'), { className: 'backups' });
  table.setAttribute('aria-label', 'Backups');
  const head = document.createElement('tr');
  for (const name of ['Name', 'Workspace', 'Date', 'Size']) head.append(Object.assign(document.createElement('th'), { textContent: name }));
  head.append(document.createElement('th'));
  head.lastChild.append(Object.assign(document.createElement('span'), { className: 'sr-only', textContent: 'Actions' }));
  table.append(head);
  for (const item of items) {
    const row = document.createElement('tr');
    row.dataset.backup = item.name;
    const actions = document.createElement('td');
    const reveal = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Reveal' });
    reveal.setAttribute('aria-label', `Reveal the backup ${item.name}`);
    reveal.addEventListener('click', () => act(() => window.opendocShell.revealBackup(item.name)));
    const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Delete' });
    remove.setAttribute('aria-label', `Delete the backup ${item.name}`);
    remove.addEventListener('click', () => act(() => window.opendocShell.deleteBackup(item.name)));
    actions.append(reveal, remove);
    const kind = item.kind === 'before-restore' ? ' (before a restore)' : item.from && item.to ? ` (${item.from} to ${item.to})` : '';
    const title = cell('', 'name');
    title.append(fileName(item.name), kind);
    row.append(title, pathText(cell('', 'mono'), item.source ?? ''), cell(item.time ? new Date(item.time).toLocaleString() : '', 'date'), cell(item.sizeText ?? '', 'size'), actions);
    table.append(row);
  }
  list.append(table);
}

// A second window over the workspace: Escape puts it away.
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) window.close(); });

void load();
