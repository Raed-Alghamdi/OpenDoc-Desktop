// The terminals the app can open a command in on Linux, each with its own way of taking the folder and the command.
// A command is always a list of arguments, never a shell string: nothing in it is read by a shell. The process is also
// started in the folder, so a terminal that has no option for it (xterm) still opens there. No Electron import.

/** In the order they are tried after `xdg-terminal-exec` and `$TERMINAL`. `arguments` gives the terminal's own argument list. */
export const terminals = [
  { name: 'ghostty', arguments: (folder, command) => [`--working-directory=${folder}`, '-e', ...command] },
  { name: 'kitty', arguments: (folder, command) => ['--directory', folder, ...command] },
  { name: 'alacritty', arguments: (folder, command) => ['--working-directory', folder, '-e', ...command] },
  { name: 'foot', arguments: (folder, command) => [`--working-directory=${folder}`, ...command] },
  { name: 'wezterm', arguments: (folder, command) => ['start', '--cwd', folder, '--', ...command] },
  { name: 'ptyxis', arguments: (folder, command) => ['--new-window', `--working-directory=${folder}`, '--', ...command] },
  { name: 'gnome-terminal', arguments: (folder, command) => [`--working-directory=${folder}`, '--', ...command] },
  { name: 'kgx', arguments: (folder, command) => [`--working-directory=${folder}`, '--', ...command] },
  { name: 'konsole', arguments: (folder, command) => ['--workdir', folder, '-e', ...command] },
  { name: 'xfce4-terminal', arguments: (folder, command) => [`--working-directory=${folder}`, '-x', ...command] },
  { name: 'xterm', arguments: (_folder, command) => ['-e', ...command] },
];

/** The desktop's own "default terminal" launcher: it takes the folder, then the command after `--` with its arguments kept apart. */
export const defaultTerminal = { name: 'xdg-terminal-exec', arguments: (folder, command) => [`--dir=${folder}`, '--', ...command] };

/** A terminal named by `$TERMINAL` that is not in the table: almost every one takes the command after `-e`. */
const otherTerminal = name => ({ name, arguments: (_folder, command) => ['-e', ...command] });

const known = name => (name === defaultTerminal.name ? defaultTerminal : terminals.find(item => item.name === name));

/**
 * The terminal to use: `xdg-terminal-exec`, then `$TERMINAL`, then the first of the table that is installed.
 * `find(name)` resolves a program's path, or null. `$TERMINAL` may be a name or a path, with options of its own after spaces.
 * @returns {Promise<{ name: string, executable: string, arguments(folder, command): string[] } | null>}
 */
export async function findTerminal({ find, preferred = '' }) {
  const at = async (terminal, program = terminal.name, options = []) => {
    const executable = await find(program);
    return executable ? { name: terminal.name, executable, arguments: (folder, command) => [...options, ...terminal.arguments(folder, command)] } : null;
  };
  const standard = await at(defaultTerminal);
  if (standard) return standard;
  const [program, ...options] = preferred.trim().split(/\s+/).filter(Boolean);
  if (program) {
    const name = program.split('/').pop();
    const chosen = await at(known(name) ?? otherTerminal(name), program, options);
    if (chosen) return chosen;
  }
  for (const terminal of terminals) {
    const found = await at(terminal);
    if (found) return found;
  }
  return null;
}
