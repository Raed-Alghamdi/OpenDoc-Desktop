const message = document.getElementById('message');
const buttons = document.querySelectorAll('button');

function say(text, error = false) { message.className = error ? 'error' : ''; message.textContent = text; }

async function run(action) {
  const from = document.activeElement;
  for (const button of buttons) button.disabled = true;
  try {
    const result = await action();
    if (result && result.ok === false) say(result.message, true);
  } catch (error) { say(`Something went wrong: ${error.message}`, true); }
  finally {
    for (const button of buttons) button.disabled = false;
    if (document.activeElement === document.body) from.focus(); // disabled buttons drop the keyboard
  }
}

void window.opendocShell.resultInfo().then(info => {
  document.getElementById('summary').textContent = info.message || `${info.failures.length === 1 ? 'One thing' : `${info.failures.length} things`} did not pass after the upgrade to OpenDoc ${info.to}.`;
  const list = document.getElementById('failures');
  for (const failure of info.failures) {
    const item = document.createElement('li');
    item.append(userText(document.createElement('strong'), failure.label), userText(document.createElement('pre'), failure.message));
    list.append(item);
  }
  if (info.backup) pathText(document.getElementById('backup'), info.backup.directory);
  else { // Renamed or moved since the upgrade, or the backup was deleted: nothing to offer here.
    document.getElementById('where').textContent = 'The app has no backup of this folder from before the upgrade on this computer. Workspace Backups… in the File menu lists the backups there are.';
    for (const id of ['backup', 'how', 'restore']) document.getElementById(id).hidden = true;
  }
  document.getElementById('open').hidden = !info.canOpen;
});

document.getElementById('copy').addEventListener('click', () => run(async () => { const result = await window.opendocShell.copyPrompt(); if (result.ok) say('Copied. Paste it into your agent.'); return result; }));
document.getElementById('restore').addEventListener('click', () => run(() => window.opendocShell.resultAction('restore')));
document.getElementById('open').addEventListener('click', () => run(() => window.opendocShell.resultAction('open')));
document.getElementById('close').addEventListener('click', () => run(() => window.opendocShell.resultAction('close')));
