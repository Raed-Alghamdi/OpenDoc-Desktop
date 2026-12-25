// The commands the workspace page offers (src/app/pageCommands.ts). The page says which ones it can carry out now, and the
// menu disables the others. Without Electron, so the unit tests can read it.
const commandName = /^[a-z][a-z-]{0,39}$/;
const maxCommands = 100;

export const menuCommandId = name => `page:${name}`;

/** The names a page sent, as a set: plain names only, and not more of them than a menu could hold. */
export function offeredCommands(value) {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.slice(0, maxCommands).filter(name => typeof name === 'string' && commandName.test(name)));
}

/** Enable the page's items of a menu that is already shown, without building it again (that would close an open menu). */
export function applyCommands(menu, offered) {
  for (const item of menu?.items ?? []) {
    if (typeof item.id === 'string' && item.id.startsWith('page:')) item.enabled = offered.has(item.id.slice('page:'.length));
    if (item.submenu) applyCommands(item.submenu, offered);
  }
}
