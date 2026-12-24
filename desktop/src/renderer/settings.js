// Settings. There is no Save: a control changes its setting at once, and what the main process answers is what is shown,
// so a change that could not be saved puts the control back and says why under its row.
const api = window.opendocShell;
const $ = id => document.getElementById(id);
const radios = name => [...document.querySelectorAll(`input[name="${name}"]`)];
/** What went wrong, without the words Electron puts before an error that crossed from the main process. */
const reasonOf = error => String(error.message).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');

let state = null;
let reading = 0; // raised by each read and change, so an older answer never overwrites a newer one
let checked = { message: '', ok: true }; // what the last "Check now" said
let checking = false;

/** A row's status line. An error is a notice with its icon; anything else is plain words. */
function say(id, text, error = false) {
  const node = $(`${id}-message`);
  node.className = `row-extra row-message${text ? (error ? ' error' : ' hint') : ''}`;
  if (node.textContent !== text) node.textContent = text;
}

/** A button that cannot run now keeps the keyboard: it says so instead of being disabled. */
const busy = (button, on) => button.setAttribute('aria-disabled', String(on));
const isBusy = button => button.getAttribute('aria-disabled') === 'true';
/** A button that goes away hands the keyboard to the one beside it. */
function hide(button, hidden, next) {
  const had = document.activeElement === button;
  button.hidden = hidden;
  if (had && hidden) next?.focus();
}

// ---------- drawing ----------

function drawWorkspace({ mode, current, choices }) {
  for (const radio of radios('workspace-mode')) radio.checked = radio.value === mode;
  if (current) {
    userText($('workspace-name'), current.name);
    pathText($('workspace-path'), current.path);
  } else {
    $('workspace-name').textContent = 'None yet';
    $('workspace-path').textContent = '';
  }
  const warning = $('workspace-warning');
  warning.hidden = current?.state === 'ok';
  const what = !current ? 'Until you open a workspace, agents ask which one to use.'
    : current.state === 'missing' ? 'This folder is no longer there, so agents ask which workspace to use.'
      : 'This folder is not a workspace any more, so agents ask which one to use.';
  const remedy = !current ? '' : mode === 'pinned' ? ' Choose another one below.' : ' Open a workspace, or choose Always one.';
  warning.replaceChildren(Object.assign(document.createElement('span'), { textContent: what + remedy }));

  $('workspace-choose').hidden = mode !== 'pinned';
  const list = $('workspace-list');
  // Two folders of one name are told apart by their paths.
  const twice = new Set(choices.map(item => item.name).filter((name, index, names) => names.indexOf(name) !== index));
  const options = choices.map(item => {
    // An option holds text only: each name is kept to itself by isolate characters, so an Arabic one does not move what follows.
    const own = text => `\u2068${text}\u2069`;
    return new Option(`${item.state === 'ok' ? '' : 'Missing: '}${own(item.name)}${twice.has(item.name) ? ` (${own(item.path)})` : ''}`, item.path);
  });
  const signature = JSON.stringify(options.map(option => [option.value, option.text]));
  if (list.dataset.signature !== signature) { list.dataset.signature = signature; list.replaceChildren(...options); }
  if (current) list.value = current.path;
}

function drawBackups({ count, size, problem }) {
  $('backups-text').textContent = problem ? `Could not be read: ${problem}.`
    : count === 0 ? 'None yet. One is made before an upgrade.'
      : `${count} ${count === 1 ? 'backup' : 'backups'}, ${size}.`;
}

const releases = 'Open the releases page';

function howUpdated({ type, reason }) {
  if (type === 'managed') return { note: 'Your package manager updates this app. Update your system as usual. For the AUR package:', command: 'yay -Syu' };
  // The updater starts after the first workspace is open: until then nothing is known about this copy.
  if (reason === 'not started') return { note: 'Looking…' };
  if (reason?.startsWith('a development run')) return { note: 'This is a development copy. It does not update itself: update its source code.' };
  return { note: 'This copy does not update itself. Download a newer build and install it.', button: releases };
}

function drawUpdates(updates) {
  const { active, automatic, version, build, lastCheck, ready, available, downloading, installing, feed } = updates;
  $('version').textContent = `Version ${version}${build === null ? ' (development build)' : `, build ${build}`}`;
  $('automatic-row').hidden = !active;
  $('automatic').checked = automatic;
  const other = active ? null : howUpdated(updates);
  $('update-note').textContent = other ? other.note
    : lastCheck ? `Last checked ${new Date(lastCheck).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}.` : 'Not checked yet.';
  // A command stays on one line: broken at its hyphen it reads as two.
  if (other?.command) $('update-note').append(' ', Object.assign(document.createElement('span'), { className: 'mono command', textContent: other.command }), '.');

  const release = $('release');
  const label = other?.button ?? (available ? 'Open the release page' : null);
  if (label) release.textContent = label;
  const noCheck = !active || Boolean(ready?.restart);
  // What appears is shown first: a hidden button cannot take the keyboard from the one that goes.
  if (!noCheck) $('check').hidden = false;
  if (ready?.restart) $('restart').hidden = false;
  hide(release, !label, $('check'));
  hide($('check'), noCheck, $('restart'));
  hide($('restart'), !ready?.restart, $('check'));
  busy($('check'), checking || updates.checking || installing);
  busy($('restart'), installing);
  $('restart').textContent = installing ? 'Installing…' : 'Restart to update';

  const from = feed ? ` It comes from ${feed}, the update address set in config.json.` : '';
  if (!active) say('update', '');
  else if (installing) say('update', 'Installing the update…');
  else if (downloading) say('update', `Downloading ${downloading}…`);
  else if (checking || updates.checking) say('update', 'Checking…');
  else if (ready) say('update', `Version ${ready.label} is downloaded.${ready.atQuit ? ' It is installed when you quit OpenDoc Desktop, and the next start runs it.' : ' Restart to install it.'}${from}`);
  else if (available) say('update', `A new version is available: ${available.label}. ${available.reason}`);
  else say('update', checked.message, !checked.ok);
}

function draw(next) {
  state = next;
  for (const radio of radios('appearance')) radio.checked = radio.value === state.appearance;
  drawWorkspace(state.workspace);
  $('upgrade').checked = state.upgradeWithoutAsking;
  drawBackups(state.backups);
  $('notifications').checked = state.notifications.on && state.notifications.supported;
  $('notifications').disabled = !state.notifications.supported;
  if (!state.notifications.supported) $('notifications-description').textContent = 'This system has no notifications.';
  for (const id of ['appearance', 'workspace-mode', 'upgrade', 'automatic']) $(id).disabled = false;
  drawUpdates(state.updates);
}

// ---------- reading ----------

async function read() {
  const mine = ++reading;
  try {
    const next = await api.settings();
    if (mine !== reading) return;
    const retried = $('problem').contains(document.activeElement);
    $('problem').hidden = true;
    for (const section of document.querySelectorAll('.section')) section.hidden = false;
    draw(next);
    if (retried) radios('appearance').find(radio => radio.checked)?.focus();
  } catch (error) {
    if (mine !== reading) return;
    $('problem').querySelector('p').textContent = `Settings could not be read: ${reasonOf(error)}`;
    $('problem').hidden = false;
    // With nothing ever read there is nothing to show: rows of dead controls would only be in the way.
    if (!state) for (const section of document.querySelectorAll('.section')) section.hidden = true;
  }
}

let looking = 0;
async function readApps() {
  const mine = ++looking;
  let found;
  try { found = await api.settingsAiApps(); } catch (error) { found = { connected: [], attention: [], problem: `Could not be checked: ${reasonOf(error)}` }; }
  const { connected, attention, problem } = found;
  if (mine !== looking) return;
  const parts = connected.length ? [`Connected: ${connected.join(', ')}.`] : problem ? [] : ['None connected.'];
  if (attention.length) parts.push(`Needs attention: ${attention.join(', ')}.`);
  if (problem) parts.push(problem);
  const text = parts.join(' ');
  if ($('apps-text').textContent !== text) $('apps-text').textContent = text;
}

/** Asked when the window opens and by Check again only: it starts the user's shell. */
async function readCommand() {
  const button = $('command-check');
  if (isBusy(button)) return;
  busy(button, true);
  $('command-text').textContent = 'Looking…';
  let command;
  try { command = await api.settingsCommand(); } catch (error) { command = { state: 'failed', message: reasonOf(error) }; }
  busy(button, false);
  const text = {
    ours: `This app’s, version ${command.version}.`,
    other: 'Another one comes first, so agents run that one.',
    none: command.action ? 'Not found. Agents cannot use OpenDoc until it is installed.' : 'Not found. Install the OpenDoc Desktop package again.',
    unchecked: command.development ? 'Not checked in a development copy.' : 'Could not be checked: your shell did not answer.',
    failed: `Could not be checked: ${command.message}`,
  }[command.state];
  $('command-text').textContent = text;
  const details = $('command-details');
  details.hidden = !command.path;
  if (command.path) pathText($('command-path'), command.path);
  $('command-advice').textContent = command.state === 'other' ? `${command.what} ${command.remedy} The app does not change or delete it.` : '';
  $('command-advice').hidden = command.state !== 'other';
  const action = $('command-action');
  if (command.action) action.textContent = command.action === 'repair' ? 'Repair' : 'Install';
  hide(action, !command.action, button);
}

// ---------- changing ----------

/** One change. `row` says where a failure is told; the answer's state puts the controls where they belong. */
async function change(row, run) {
  const mine = ++reading;
  say(row, '');
  let result;
  try { result = await run(); } catch (error) { result = { ok: false, message: `Not saved: ${reasonOf(error)}` }; }
  if (!result.ok) say(row, result.message, true);
  if (mine !== reading) return result; // a later change is on its way and brings the newer state
  if (result.state) draw(result.state);
  else await read();
  return result;
}

const set = (row, name, value) => change(row, () => api.settingsChange(name, value));
const chooseFolder = () => change('workspace', () => api.settingsChooseWorkspace());

for (const radio of radios('appearance')) radio.addEventListener('change', () => set('appearance', 'appearance', radio.value));
for (const radio of radios('workspace-mode')) {
  radio.addEventListener('change', () => {
    if (radio.value === 'last') void set('workspace', 'agent-workspace', { mode: 'last' });
    // With no workspace to hold on to, the choice starts with choosing one.
    else if (state.workspace.current?.state === 'ok') void set('workspace', 'agent-workspace', { mode: 'pinned' });
    else void chooseFolder();
  });
}
$('workspace-list').addEventListener('change', event => set('workspace', 'agent-workspace', { mode: 'pinned', path: event.target.value }));
$('workspace-folder').addEventListener('click', chooseFolder);
$('upgrade').addEventListener('change', event => set('upgrade', 'upgrade-without-asking', event.target.checked));
$('notifications').addEventListener('change', event => set('notifications', 'notifications', event.target.checked));
$('automatic').addEventListener('change', event => set('automatic', 'check-for-updates', event.target.checked));
$('backups').addEventListener('click', () => api.settingsShowBackups());
$('apps').addEventListener('click', () => api.settingsManageAiApps());
$('command-check').addEventListener('click', () => { say('command', ''); void readCommand(); });
$('command-action').addEventListener('click', async () => {
  const action = $('command-action');
  if (isBusy(action)) return;
  busy(action, true);
  say('command', '');
  const result = await api.settingsRepairCommand();
  busy(action, false);
  say('command', result.message, !result.ok);
  await readCommand();
});
$('check').addEventListener('click', async () => {
  if (isBusy($('check'))) return;
  checking = true;
  checked = { message: '', ok: true };
  drawUpdates(state.updates);
  const mine = ++reading;
  let result;
  try { result = await api.settingsCheckUpdates(); } catch (error) { result = { ok: false, message: `Could not check: ${reasonOf(error)}` }; }
  checking = false;
  checked = result;
  if (result.state && mine === reading) draw(result.state);
  else await read();
});
$('restart').addEventListener('click', () => { if (!isBusy($('restart'))) void change('update', () => api.settingsRestartToUpdate()); });
$('release').addEventListener('click', () => api.settingsOpenRelease());
$('reload').addEventListener('click', () => { void read(); });

function refresh() { void read(); void readApps(); }
api.onSettingsChanged(refresh);
// Backups and AI apps are changed in windows of their own.
window.addEventListener('focus', refresh);
// Escape puts the window away. An open list takes its own Escape first.
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) window.close(); });

refresh();
void readCommand();
