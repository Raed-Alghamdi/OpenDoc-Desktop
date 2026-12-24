// "Send to Claude Code", below the window: what is taken from the page, the program and terminal that are chosen, the exact
// words the agent receives, the environment it starts in, and every refusal. Everything runs in a scratch world whose PATH
// holds only shell-script stand-ins, so there is no node, npx, real terminal or real agent to reach.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentLauncher, childEnvironment, ownCommandFolder, promptLimit, readRequest, registerAgentCalls } from '../../../src/main/agent-launch.mjs';
import { createIntegrations } from '../../../src/main/integrations/index.mjs';
import { defaultTerminal, findTerminal, terminals } from '../../../src/main/terminals.mjs';
import { fakeAgent, fakeOpendoc, fakeTerminal, received, script, started, terminalArguments } from '../support/agent-standins.mjs';
import { miseInstall, miseShims, scratch } from './integrations-support.mjs';

// Everything a shell would read, Arabic, emoji, and line breaks at the end.
const awkward = 'Apply the comments on “تقرير الربع” (q2).\nIt\'s "quoted", $(touch HACKED) `touch HACKED` ${HOME} \\n %s ; & | > 😀\nمرحبا\n\n';

// The platform is said, not taken from the computer that runs the tests: the way through a terminal and the Mac's way are tested
// on both. `open` is a stand-in that does not exist, so no test can reach the Terminal of whoever runs it on a Mac.
async function setup({ agents = ['claude'], opendoc = true, terminal = true, env = {}, options = {}, platform = 'linux' } = {}) {
  const world = await scratch();
  for (const name of agents) await fakeAgent(world, name);
  if (opendoc) await fakeOpendoc(world.bin);
  if (terminal) await fakeTerminal(world);
  world.workspace = join(world.root, 'my work space, it\'s here');
  await mkdir(world.workspace);
  const integrations = createIntegrations(world.options({ env: world.env(env), platform }));
  world.launcher = new AgentLauncher({ environment: () => integrations.terminalEnvironment(), settleMs: 400, restMs: 0, commandFolders: [], temporaryFolder: world.root, openProgram: join(world.root, 'no-open'), ...options });
  world.send = (prompt = 'Do the work.', app = 'claude') => world.launcher.send(world.workspace, { app, prompt });
  return world;
}

test('only an app from the list and a plain prompt are taken from the page', () => {
  assert.equal(readRequest({ app: 'claude', prompt: 'Write.' }).agent.name, 'Claude Code');
  assert.equal(readRequest({ app: 'codex', prompt: 'Write.', cwd: '/', args: ['--yolo'] }).agent.name, 'Codex');
  for (const app of ['', 'bash', 'agy', '__proto__', 3, undefined]) assert.match(readRequest({ app, prompt: 'Write.' }).message, /not an app/, String(app));
  for (const prompt of ['', '   ', '--dangerously-skip-permissions', '-p', 'a\0b', 7, null, ['Write.']]) assert.match(readRequest({ app: 'claude', prompt }).message, /no request/, JSON.stringify(prompt));
  assert.ok(readRequest({ app: 'claude', prompt: 'x'.repeat(promptLimit) }).prompt);
  assert.match(readRequest({ app: 'claude', prompt: 'x'.repeat(promptLimit + 1) }).message, /too long/);
  // Three bytes a character: within the character limit, past what one argument of a program may hold.
  assert.match(readRequest({ app: 'claude', prompt: '字'.repeat(50_000) }).message, /too long/);
  for (const value of [null, undefined, 'claude', 5]) assert.ok(readRequest(value).message);
});

test('a prompt the agent would read as a command of its own is refused', () => {
  // `codex logout`, `claude update`, and the input modes that start a line: none of them is a request.
  for (const prompt of ['logout', 'update', 'mcp', 'setup-token', ' -p', '!rm -rf ~', '/permissions', '# remember this', '\n!id']) {
    assert.match(readRequest({ app: 'codex', prompt }).message ?? '', /no request/, JSON.stringify(prompt));
  }
  for (const prompt of ['Write.', 'log out of nothing', '$opendoc-create a report', 'تقرير']) assert.equal(readRequest({ app: 'codex', prompt }).prompt, prompt);
});

test('the agent gets the prompt byte for byte, in the workspace folder, through the terminal, with no options of its own', async () => {
  const world = await setup();
  assert.deepEqual(await world.send(awkward), { ok: true });
  const got = await received(world, 'claude');
  assert.equal(got.prompt, awkward);
  assert.equal(got.count, 1, 'the prompt is the only argument: no permission or sandbox option');
  assert.equal(got.cwd, world.workspace);
  assert.deepEqual(await terminalArguments(world), [`--dir=${world.workspace}`, '--', join(world.bin, 'claude'), awkward]);
  assert.deepEqual(got.found, [join(world.bin, 'opendoc')], 'opendoc resolves; this PATH has no node and no npx');
  assert.equal((await readdir(world.workspace)).length, 0, 'no shell read the prompt');
});

test('the agent does not inherit what only the app needs, or what would make it think it runs inside another agent', async () => {
  const world = await setup({ env: {
    ELECTRON_RUN_AS_NODE: '1', CHROME_DESKTOP: 'opendoc-desktop.desktop', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1',
    CLAUDE_CONFIG_DIR: '/scratch/claude-work', KEPT: 'yes', ORIGINAL_XDG_CURRENT_DESKTOP: 'Hyprland', XDG_CURRENT_DESKTOP: 'Unity',
  } });
  assert.deepEqual(await world.send(), { ok: true });
  const { env } = await received(world, 'claude');
  for (const name of ['ELECTRON_RUN_AS_NODE', 'CHROME_DESKTOP', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'ORIGINAL_XDG_CURRENT_DESKTOP']) assert.equal(env[name], undefined, name);
  assert.equal(env.CLAUDE_CONFIG_DIR, '/scratch/claude-work', 'the user\'s own settings folder stays');
  assert.equal(env.KEPT, 'yes');
  assert.equal(env.XDG_CURRENT_DESKTOP, 'Hyprland');
  assert.equal(env.PATH, world.bin);
});

test('an AppImage\'s own variables and library paths do not reach the agent', () => {
  const env = childEnvironment({
    env: { APPIMAGE: '/a/OpenDoc.AppImage', APPDIR: '/tmp/.mount_x', ARGV0: 'x', OWD: '/o', LD_LIBRARY_PATH: '/tmp/.mount_x/usr/lib:/opt/lib', XDG_DATA_DIRS: '/tmp/.mount_x/usr/share:/usr/share', GSETTINGS_SCHEMA_DIR: '/tmp/.mount_x/usr/share/glib-2.0/schemas', HOME: '/h' },
    pathDirectories: ['/tmp/.mount_x', '/tmp/.mount_x/usr/sbin', '/tmp/.mount_xy', '/usr/bin'],
  });
  assert.deepEqual(env, { HOME: '/h', LD_LIBRARY_PATH: '/opt/lib', XDG_DATA_DIRS: '/usr/share', PATH: '/tmp/.mount_xy:/usr/bin' });
});

test('the first program on the PATH is run as it is, not what it links to', async () => {
  const world = await setup({ agents: [] });
  const real = await fakeAgent(world, 'claude', join(world.root, 'installed'));
  await symlink(real, join(world.bin, 'claude'));
  assert.deepEqual(await world.send(), { ok: true });
  assert.equal((await received(world, 'claude')).program, join(world.bin, 'claude'));
});

test('a mise shim is never run: the installed program is, and a tool that is not installed is not offered', async () => {
  const world = await setup({ agents: [] });
  const { data, shims } = await miseShims(world, ['claude', 'codex']);
  await miseInstall(world, data, 'claude', '1.0.0', 'claude');
  const real = await fakeAgent(world, 'claude', join(data, 'installs', 'claude', '1.0.0', 'bin'));
  const integrations = createIntegrations(world.options({ env: world.env({ PATH: `${shims}:${world.bin}` }), platform: 'linux' }));
  world.launcher.environment = () => integrations.terminalEnvironment();
  assert.deepEqual((await world.launcher.apps()).map(app => app.id), ['claude']);
  assert.deepEqual(await world.send(), { ok: true });
  assert.equal((await received(world, 'claude')).program, real);
  assert.equal((await world.calls()).filter(call => call.tool === 'mise').length, 0);
});

test('the agents on offer are the ones whose command and a terminal are there, with whether OpenDoc is connected', async () => {
  assert.deepEqual(await (await setup({ agents: [] })).launcher.apps(), []);
  assert.deepEqual(await (await setup({ terminal: false })).launcher.apps(), []);
  const world = await setup({ agents: ['claude', 'codex'], options: { connected: async () => ['codex'] } });
  assert.deepEqual(await world.launcher.apps(), [{ id: 'claude', name: 'Claude Code', connected: false }, { id: 'codex', name: 'Codex', connected: true }]);
  assert.deepEqual(await world.send('Write.', 'codex'), { ok: true });
  assert.equal((await received(world, 'codex')).prompt, 'Write.');
});

test('without opendoc on the PATH, the folder of this app\'s own command goes first on it', async () => {
  const world = await setup({ opendoc: false });
  const own = join(world.root, 'own');
  await fakeOpendoc(own, '# opendoc-desktop agent command (AppImage)\n');
  const foreign = join(world.root, 'foreign');
  await fakeOpendoc(foreign);
  world.launcher.commandFolders = [join(world.root, 'nothing'), foreign, own];
  assert.equal(await ownCommandFolder(world.launcher.commandFolders), own, 'somebody else\'s opendoc is not this app\'s');
  assert.deepEqual(await world.send(), { ok: true });
  const got = await received(world, 'claude');
  assert.equal(got.env.PATH, `${own}:${world.bin}`);
  assert.deepEqual(got.found, [join(own, 'opendoc')]);
  // A terminal served by a program already running may drop the environment, so the changed PATH travels with the command.
  assert.deepEqual((await terminalArguments(world)).slice(2), ['/usr/bin/env', `PATH=${own}:${world.bin}`, join(world.bin, 'claude'), 'Do the work.']);
});

test('when opendoc cannot be found at all, nothing is started and the copy is offered', async () => {
  const world = await setup({ opendoc: false });
  const result = await world.send();
  assert.equal(result.ok, false);
  assert.match(result.message, /opendoc command was not found.*Copy the prompt/);
  assert.equal(await started(world, 'claude'), false);
});

test('a terminal that stops at once with an error is said; one that hands over and ends cleanly is fine', async () => {
  const world = await setup();
  await fakeTerminal(world, 'exit 3\n');
  assert.deepEqual(await world.send(), { ok: false, message: 'The terminal could not be started. xdg-terminal-exec stopped at once (code 3). Copy the prompt instead.' });
  await fakeTerminal(world, 'exit 0\n');
  assert.deepEqual(await world.send(), { ok: true });
  await writeFile(join(world.bin, 'xdg-terminal-exec'), '#!/no/such/interpreter\n', { mode: 0o755 });
  assert.match((await world.send()).message, /^The terminal could not be started\. /);
});

test('an agent that has gone since the button was drawn is said', async () => {
  const world = await setup({ agents: [] });
  assert.match((await world.send()).message, /Claude Code was not found/);
});

test('one send at a time, and none within a second of the last', async () => {
  let clock = 10_000;
  const world = await setup({ options: { restMs: 1000, now: () => clock } });
  const first = world.send('One.');
  assert.match((await world.send('Two.')).message, /just sent/);
  assert.deepEqual(await first, { ok: true });
  clock += 999;
  assert.match((await world.send('Two.')).message, /just sent/);
  clock += 1;
  assert.deepEqual(await world.send('Three.'), { ok: true });
});

test('each terminal gets the folder and the command in its own way, the command\'s words kept apart', () => {
  const command = ['/bin/claude', 'a "b" $(c)'];
  const lines = Object.fromEntries([defaultTerminal, ...terminals].map(terminal => [terminal.name, terminal.arguments('/w s', command)]));
  assert.deepEqual(lines, {
    'xdg-terminal-exec': ['--dir=/w s', '--', ...command],
    ghostty: ['--working-directory=/w s', '-e', ...command],
    kitty: ['--directory', '/w s', ...command],
    alacritty: ['--working-directory', '/w s', '-e', ...command],
    foot: ['--working-directory=/w s', ...command],
    wezterm: ['start', '--cwd', '/w s', '--', ...command],
    ptyxis: ['--new-window', '--working-directory=/w s', '--', ...command],
    'gnome-terminal': ['--working-directory=/w s', '--', ...command],
    kgx: ['--working-directory=/w s', '--', ...command],
    konsole: ['--workdir', '/w s', '-e', ...command],
    'xfce4-terminal': ['--working-directory=/w s', '-x', ...command],
    xterm: ['-e', ...command],
  });
});

test('the terminal is xdg-terminal-exec, then $TERMINAL, then a known one', async () => {
  const having = (...names) => async name => (names.includes(name.split('/').pop()) ? `/bin/${name.split('/').pop()}` : null);
  const pick = async (names, preferred) => {
    const found = await findTerminal({ find: having(...names), preferred });
    return found && [found.executable, ...found.arguments('/w', ['/c', 'p'])];
  };
  assert.deepEqual(await pick(['xdg-terminal-exec', 'kitty', 'foot'], 'kitty'), ['/bin/xdg-terminal-exec', '--dir=/w', '--', '/c', 'p']);
  assert.deepEqual(await pick(['kitty', 'foot'], 'foot'), ['/bin/foot', '--working-directory=/w', '/c', 'p']);
  assert.deepEqual(await pick(['kitty', 'foot'], '/usr/bin/kitty --single-instance'), ['/bin/kitty', '--single-instance', '--directory', '/w', '/c', 'p']);
  assert.deepEqual(await pick(['rxvt'], 'rxvt'), ['/bin/rxvt', '-e', '/c', 'p']);
  assert.deepEqual(await pick(['foot', 'xterm'], 'gone'), ['/bin/foot', '--working-directory=/w', '/c', 'p']);
  assert.deepEqual(await pick(['xterm'], ''), ['/bin/xterm', '-e', '/c', 'p']);
  assert.equal(await pick([], 'gone'), null);
});

// macOS's Terminal takes no arguments. The script is run with sh, as Terminal would.
async function macWorld(options = {}) {
  const world = await setup({ platform: 'darwin', terminal: false, ...options });
  // `open -a Terminal <script>`: records what it got and the modes, then runs the script.
  world.launcher.openProgram = await script(join(world.root, 'open'), `printf '%s %s %s' "$1" "$2" "$3" > "$FAKE_STATE/open.args"
for file in "$3" "\${3%/*}/prompt.txt" "\${3%/*}"; do /usr/bin/stat -c %a "$file" 2>/dev/null || /usr/bin/stat -f %Lp "$file"; done > "$FAKE_STATE/open.modes"
/bin/cp "$3" "$FAKE_STATE/open.script"
exec /bin/sh "$3"
`);
  return world;
}

test('on a Mac the script runs the agent with the exact prompt in the workspace, then leaves nothing behind', async () => {
  const world = await macWorld();
  assert.deepEqual(await world.send(awkward), { ok: true });
  const got = await received(world, 'claude');
  assert.equal(got.prompt, awkward);
  assert.equal(got.count, 1);
  assert.equal(got.cwd, world.workspace);
  assert.equal(got.env.PATH, world.bin);
  assert.match(await readFile(join(world.root, 'open.args'), 'utf8'), /^-a Terminal .*opendoc-send-.*\/send\.command$/);
  assert.equal(await readFile(join(world.root, 'open.modes'), 'utf8'), '700\n600\n700\n');
  assert.ok(!(await readFile(join(world.root, 'open.script'), 'utf8')).includes('تقرير'), 'the prompt is not written into the script');
  assert.deepEqual((await readdir(world.root)).filter(name => name.startsWith('opendoc-send-')), []);
  assert.equal((await readdir(world.workspace)).length, 0);
});

test('on a Mac, a Terminal that does not open leaves no files', async () => {
  const world = await macWorld();
  world.launcher.openProgram = await script(join(world.root, 'open'), 'exit 1\n');
  assert.match((await world.send()).message, /^Terminal could not be opened\./);
  assert.deepEqual((await readdir(world.root)).filter(name => name.startsWith('opendoc-send-')), []);
});

test('on a Mac without the command, installing it is offered, and declining starts nothing', async () => {
  const world = await macWorld({ opendoc: false });
  let offered = 0;
  world.launcher.offerInstall = async () => { offered++; return null; };
  assert.match((await world.send()).message, /opendoc command was not found/);
  assert.equal(await started(world, 'claude'), false);
  const own = join(world.root, 'installed');
  world.launcher.offerInstall = async () => { offered++; await fakeOpendoc(own); return own; };
  assert.deepEqual(await world.send(), { ok: true });
  assert.deepEqual((await received(world, 'claude')).found, [join(own, 'opendoc')]);
  assert.equal(offered, 2);
});

test('a read-only workspace offers no agent and refuses a send', async () => {
  const calls = {};
  registerAgentCalls((name, run) => { calls[name] = run; }, { aiApps: { terminalEnvironment: async () => { throw new Error('not asked'); } }, commandLine: {}, ask: async () => {}, showAiApps: async () => {} });
  const current = { root: '/w', readOnly: { reason: 'newer-minor', message: 'Read-only.' } };
  assert.deepEqual(calls['agent-apps'](current), []);
  assert.deepEqual(calls['send-to-agent'](current, { app: 'claude', prompt: 'Write.' }), { ok: false, message: 'This workspace is read-only, so an agent cannot change it.' });
});
