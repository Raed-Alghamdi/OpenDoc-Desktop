// Stand-ins for "Send to Claude Code": shell scripts in place of the terminal, the agents and `opendoc`, so a computer with
// no Node on the PATH is what the launch meets. Each writes down what it was given. No real terminal or agent is started.
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function script(file, body) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${body}`);
  await chmod(file, 0o755);
  return file;
}

/** An agent: records its prompt byte for byte, the folder, the environment and what `opendoc`, `node` and `npx` resolve to. */
export const fakeAgent = (world, name, folder = world.bin) => script(join(folder, name), `out="$FAKE_STATE/${name}"
printf '%s' "$1" > "$out.prompt"
printf '%s' "$#" > "$out.count"
printf '%s' "$0" > "$out.program"
pwd > "$out.cwd"
/usr/bin/env > "$out.env"
{ command -v opendoc; command -v node; command -v npx; } > "$out.found"
: > "$out.done"
`);

/** \`xdg-terminal-exec\`: records its own arguments, goes to \`--dir\` and runs what follows \`--\`. */
export const fakeTerminal = (world, body) => script(join(world.bin, 'xdg-terminal-exec'), body ?? `: > "$FAKE_STATE/terminal.args"
for word in "$@"; do printf '%s\\0' "$word" >> "$FAKE_STATE/terminal.args"; done
dir=\${1#--dir=}
shift 2
cd "$dir" && exec "$@"
`);

export const fakeOpendoc = (folder, words = '') => script(join(folder, 'opendoc'), `${words}exit 0\n`);

const exists = file => access(file).then(() => true, () => false);

/** What the agent `name` was given, once it has finished writing it down. */
export async function received(world, name, { timeout = 15_000 } = {}) {
  const out = join(world.root, name);
  const deadline = Date.now() + timeout;
  while (!await exists(`${out}.done`)) {
    if (Date.now() > deadline) throw new Error(`${name} was not started.`);
    await new Promise(accept => setTimeout(accept, 50));
  }
  const text = kind => readFile(`${out}.${kind}`, 'utf8');
  const env = Object.fromEntries((await text('env')).split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  return {
    prompt: await text('prompt'), count: Number(await text('count')), program: await text('program'), cwd: (await text('cwd')).trimEnd(), env,
    found: (await text('found')).split('\n').filter(Boolean),
  };
}

export const started = (world, name) => exists(join(world.root, `${name}.done`));
export const terminalArguments = async world => (await readFile(join(world.root, 'terminal.args'), 'utf8')).split('\0').slice(0, -1);
