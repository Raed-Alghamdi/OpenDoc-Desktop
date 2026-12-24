// "Send to Claude Code": starting the user's own agent in their terminal, in the open workspace, with the request as its
// first prompt. The agent gets no permission or sandbox option, so it asks whatever its own settings say.
//
// The page chooses only which of the two agents and the words of the request. The folder is the open workspace, the program
// is found on the user's PATH at the moment of sending, and nothing is ever joined into a shell string: Linux terminals take
// an argument list (terminals.mjs), and macOS, whose Terminal takes no arguments, gets a short script whose paths are quoted
// with shellQuote and whose prompt is read from a private file. No Electron import, so the unit tests run all of it.
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { shellQuote, userBinDirectory } from './cli-shim.mjs';
import { resolveCommand } from './integrations/detect.mjs';
import { findTerminal } from './terminals.mjs';

/** The agents the page may name. */
export const agents = [
  { id: 'claude', name: 'Claude Code', command: 'claude' },
  { id: 'codex', name: 'Codex', command: 'codex' },
];

export const promptLimit = 60_000;
// One argument of a program may hold 131,072 bytes on Linux; Arabic and emoji take more than one byte a character.
export const promptByteLimit = 120_000;

/** The `{ app, prompt }` a page sent, checked, or `{ message }` saying why not. Anything else it sent is ignored. */
export function readRequest(value) {
  // An agent reads some arguments itself rather than as a request: an option ("-…"), a command of its own (`codex logout`,
  // `claude update`), or a line that starts one of its modes ("!" runs a shell command, "/" a command, "#" a memory note).
  const agent = agents.find(item => item.id === value?.app);
  if (!agent) return { message: 'That is not an app OpenDoc can start.' };
  const { prompt } = value;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0') || /^\s*[-!/#]/.test(prompt) || /^[\w-]{1,40}$/.test(prompt)) return { message: 'There is no request OpenDoc can send.' };
  if (prompt.length > promptLimit || Buffer.byteLength(prompt) > promptByteLimit) return { message: 'The request is too long to send. Copy the prompt and paste it instead.' };
  return { agent, prompt };
}

const appImageLists = ['LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR', 'GIO_MODULE_DIR', 'QT_PLUGIN_PATH', 'PERLLIB'];
const agentMarks = name => name === 'CLAUDECODE' || name.startsWith('CLAUDE_CODE_');

/** Is `path` the AppImage's mount or inside it? */
const insideMount = (path, mount) => Boolean(mount) && (path === mount || path.startsWith(`${mount.replace(/\/+$/, '')}/`));

/**
 * The environment the terminal and the agent start with: the app's own, without what only the app needs or what would make
 * an agent think it runs inside another one, with the settings folders the login shell names and the PATH given.
 */
export function childEnvironment({ env, pathDirectories, variables = {} }) {
  const next = { ...env };
  delete next.ELECTRON_RUN_AS_NODE;
  delete next.CHROME_DESKTOP; // Electron's own: a program started from here is not this app
  // Electron may change the desktop's name for itself and keep the real one aside; xdg-terminal-exec chooses by it.
  if (next.ORIGINAL_XDG_CURRENT_DESKTOP !== undefined) { next.XDG_CURRENT_DESKTOP = next.ORIGINAL_XDG_CURRENT_DESKTOP; delete next.ORIGINAL_XDG_CURRENT_DESKTOP; }
  for (const name of Object.keys(next)) if (agentMarks(name)) delete next[name];
  const mount = next.APPDIR;
  if (next.APPIMAGE || mount) {
    for (const name of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete next[name];
    for (const name of appImageLists) {
      if (next[name] === undefined) continue;
      const kept = next[name].split(delimiter).filter(part => part && !insideMount(part, mount)).join(delimiter);
      if (kept) next[name] = kept; else delete next[name];
    }
  }
  for (const [name, variable] of Object.entries(variables)) next[name] = variable.value;
  next.PATH = pathDirectories.filter(folder => !insideMount(folder, env.APPDIR)).join(delimiter);
  return next;
}

/** The first of `folders` that holds this app's own `opendoc` command (cli-shim.mjs, resources/cli), or null. */
export async function ownCommandFolder(folders) {
  for (const folder of folders) {
    let file;
    try {
      file = await open(join(folder, 'opendoc'), 'r');
      const { buffer, bytesRead } = await file.read(Buffer.alloc(2048), 0, 2048, 0);
      const start = buffer.subarray(0, bytesRead).toString('utf8');
      if (start.startsWith('#!') && start.includes('opendoc-desktop')) return folder;
    } catch { /* no command there */ }
    finally { await file?.close(); }
  }
  return null;
}

/**
 * The script macOS's Terminal runs once. It reads the prompt into one quoted word, deletes the prompt and itself, and
 * becomes the agent. `$(…)` would drop line breaks at the end, so a mark is read after the prompt and cut off again.
 */
export function macScript({ name, executable, folder, promptFile, scriptFile, pathValue }) {
  return `#!/bin/sh
# Written by OpenDoc Desktop to start ${name} once. It removes itself.
prompt=$(/bin/cat ${shellQuote(promptFile)} && printf x) || exit 1
prompt=\${prompt%x}
/bin/rm -f ${shellQuote(promptFile)} ${shellQuote(scriptFile)}
/bin/rmdir ${shellQuote(dirname(scriptFile))} 2>/dev/null
cd ${shellQuote(folder)} || exit 1
PATH=${shellQuote(pathValue)}
export PATH
unset CLAUDECODE
exec ${shellQuote(executable)} "$prompt"
`;
}

/**
 * Start a program that opens a window and leave it running. Resolves null, or what went wrong when it could not start or
 * ended with an error within `settleMs`. A launcher that hands over to a running terminal ends at once with code 0.
 */
export function startDetached(file, args, { cwd, env, settleMs }) {
  return new Promise(accept => {
    let child;
    try { child = spawn(file, args, { cwd, env, detached: true, stdio: 'ignore' }); }
    catch (error) { return accept(`${error.message}.`); }
    const name = file.split('/').pop();
    const finish = problem => { clearTimeout(timer); child.removeAllListeners('exit'); child.unref(); accept(problem); };
    const timer = setTimeout(() => finish(null), settleMs);
    child.once('error', error => finish(`${error.message}.`));
    child.once('exit', (code, signal) => finish(code === 0 ? null : `${name} stopped at once (${signal ?? `code ${code}`}).`));
  });
}

export class AgentLauncher {
  /**
   * @param options.environment () => Promise<{ env, home, platform, pathDirectories, variables, terminal }>: the app's environment
   *   and the login shell's PATH (integrations/index.mjs, terminalEnvironment)
   * @param options.connected () => Promise<string[]>: the agents this app has connected OpenDoc to
   * @param options.offerInstall () => Promise<string|null>: on a Mac, ask to install the opendoc command; resolves its folder
   * Everything else is for tests: commandFolders, settleMs, restMs, temporaryFolder, openProgram, now.
   */
  constructor({ environment, connected = async () => [], offerInstall = async () => null, commandFolders, settleMs = 1500, restMs = 1000, temporaryFolder = tmpdir(), openProgram = '/usr/bin/open', now = Date.now }) {
    Object.assign(this, { environment, connected, offerInstall, commandFolders, settleMs, restMs, temporaryFolder, openProgram, now });
    this.busy = false;
    this.last = -Infinity;
  }

  /** The program for `command`, as the first hit on the PATH is (a mise shim is answered from mise's installs, never run). */
  async #find(command, { pathDirectories, env, home }) {
    if (isAbsolute(command)) return (await resolveCommand(command.split('/').pop(), { pathDirectories: [dirname(command)], env, home })).executable;
    return (await resolveCommand(command, { pathDirectories, env, home })).executable;
  }

  #terminal(context) {
    return findTerminal({ find: name => this.#find(name, context), preferred: context.terminal ?? '' });
  }

  /** The agents that can be started here: the command is on the PATH and there is a terminal to start it in. */
  async apps() {
    const context = await this.environment();
    if (context.platform !== 'darwin' && !(await this.#terminal(context))) return [];
    const found = [];
    for (const agent of agents) if (await this.#find(agent.command, context)) found.push(agent);
    if (!found.length) return [];
    const connected = await this.connected().catch(() => []);
    return found.map(({ id, name }) => ({ id, name, connected: connected.includes(id) }));
  }

  /** `{ ok: true }` or `{ ok: false, message }`. One send at a time, and none within a second of the last. Never throws. */
  async send(folder, value) {
    const request = readRequest(value);
    if (request.message) return { ok: false, message: request.message };
    if (this.busy || this.now() - this.last < this.restMs) return { ok: false, message: 'A request was just sent. Wait a moment, then try again.' };
    this.busy = true;
    try { return await this.#send(folder, request); }
    catch (error) { return { ok: false, message: `${request.agent.name} could not be started: ${error.message}. Copy the prompt instead.` }; }
    finally { this.busy = false; this.last = this.now(); }
  }

  async #send(folder, { agent, prompt }) {
    const context = await this.environment();
    const executable = await this.#find(agent.command, context);
    if (!executable) return { ok: false, message: `${agent.name} was not found on this computer any more. Copy the prompt instead.` };
    const command = await this.#commandPath(context);
    if (!command) return { ok: false, message: `The opendoc command was not found, so ${agent.name} could not work on this workspace. Copy the prompt instead.` };
    const env = childEnvironment({ env: context.env, pathDirectories: command.pathDirectories, variables: context.variables });
    if (context.platform === 'darwin') return this.#sendMac({ agent, executable, folder, prompt, env });
    const terminal = await this.#terminal(context);
    if (!terminal) return { ok: false, message: 'No terminal was found to start it in. Copy the prompt instead.' };
    // A terminal that hands the window to a program already running may not pass the environment on, so a PATH that had to
    // be changed goes with the command itself.
    const words = [executable, prompt];
    const problem = await startDetached(terminal.executable, terminal.arguments(folder, command.added ? ['/usr/bin/env', `PATH=${env.PATH}`, ...words] : words), { cwd: folder, env, settleMs: this.settleMs });
    return problem ? { ok: false, message: `The terminal could not be started. ${problem} Copy the prompt instead.` } : { ok: true };
  }

  /** The PATH on which `opendoc` is found: the user's, or theirs with the folder of this app's command first. Null when neither. */
  async #commandPath(context) {
    const { pathDirectories, home, platform } = context;
    if (await this.#find('opendoc', context)) return { pathDirectories, added: false };
    const own = await ownCommandFolder(this.commandFolders ?? [userBinDirectory(home), '/usr/local/bin', '/usr/bin'])
      ?? (platform === 'darwin' ? await this.offerInstall() : null);
    if (!own) return null;
    return { pathDirectories: [resolve(own), ...pathDirectories], added: true };
  }

  async #sendMac({ agent, executable, folder, prompt, env }) {
    const temporary = await mkdtemp(join(this.temporaryFolder, 'opendoc-send-')); // mode 0700
    const promptFile = join(temporary, 'prompt.txt');
    const scriptFile = join(temporary, 'send.command');
    try {
      await writeFile(promptFile, prompt, { mode: 0o600 });
      await writeFile(scriptFile, macScript({ name: agent.name, executable, folder, promptFile, scriptFile, pathValue: env.PATH }), { mode: 0o700 });
      await chmod(scriptFile, 0o700);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
    const problem = await startDetached(this.openProgram, ['-a', 'Terminal', scriptFile], { cwd: folder, env, settleMs: 10_000 });
    if (!problem) return { ok: true };
    await rm(temporary, { recursive: true, force: true });
    return { ok: false, message: `Terminal could not be opened. ${problem} Copy the prompt instead.` };
  }
}

/**
 * The workspace page's calls (desktop-shell.mjs gives the checked `handle`). A read-only workspace offers no agent: the
 * agent could not write what it is asked for.
 */
export function registerAgentCalls(handle, { aiApps, commandLine, ask, showAiApps }) {
  const launcher = new AgentLauncher({
    environment: () => aiApps.terminalEnvironment(),
    connected: () => aiApps.connectedApps(),
    offerInstall: async () => {
      const answer = await ask({ type: 'question', title: 'Install the opendoc command?', message: 'Your agent needs the opendoc command to work on this workspace.', detail: 'It is not installed yet. Install it now and the request is sent.', buttons: ['Install Command-Line Tool', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true });
      if (answer.response !== 0) return null;
      const result = await commandLine.installFromMenu();
      return result.ok ? result.folder : null;
    },
  });
  handle('agent-apps', current => (current.readOnly ? [] : launcher.apps()));
  handle('send-to-agent', (current, request) => (current.readOnly ? { ok: false, message: 'This workspace is read-only, so an agent cannot change it.' } : launcher.send(current.root, request)));
  handle('connect-ai-apps', () => { void showAiApps(); });
}
