const message = document.getElementById('message');
const buttons = document.querySelectorAll('button');

void window.opendocShell.crashInfo().then(info => {
  if (info.workspace) pathText(document.getElementById('workspace'), info.workspace);
  if (info.pageStopped) document.getElementById('summary').textContent = 'The page that shows your documents stopped twice within a minute. “Try again” loads it once more.';
});

async function run(action) {
  const from = document.activeElement;
  for (const button of buttons) button.disabled = true;
  try {
    const result = await action();
    if (result && result.ok === false) { message.className = 'error'; message.textContent = result.message; }
  } finally {
    for (const button of buttons) button.disabled = false;
    if (document.activeElement === document.body) from.focus(); // disabled buttons drop the keyboard
  }
}

document.getElementById('retry').addEventListener('click', () => run(() => window.opendocShell.retry()));
document.getElementById('log').addEventListener('click', () => run(() => window.opendocShell.showLog()));
document.getElementById('report').addEventListener('click', () => run(() => window.opendocShell.reportProblem()));
document.getElementById('other').addEventListener('click', () => run(() => window.opendocShell.picker()));
