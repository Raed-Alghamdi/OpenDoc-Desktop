import type { PageCommand } from './pageCommands';

/**
 * The one list of keyboard shortcuts, shown by Help > Keyboard Shortcuts. Keys are written as the app's menu writes its
 * accelerators (`CmdOrCtrl+Shift+W`); what is pressed by itself is one combination per entry in `keys`.
 * The app's own tests keep the entries marked `menu` equal to the menu (desktop/src/main/menu-template.mjs).
 */
export interface Shortcut {
  label: string;
  /** Any one of these does it. */
  keys: readonly string[];
  /** The keys on a Mac, where they differ by more than the name of a modifier. An empty list: no such key there. */
  mac?: readonly string[];
  /** Listed only while the page offers this command, so the list never names a key that does nothing. */
  command?: PageCommand;
  /** Needs the desktop app: its menu, or its window. */
  app?: boolean;
  /** Changes the workspace, so a read-only one does not list it. */
  write?: boolean;
  /** An item of the app's menu carries the first of these keys. */
  menu?: boolean;
}

export const shortcutGroups: readonly { title: string; shortcuts: readonly Shortcut[] }[] = [
  {
    title: 'Everywhere',
    shortcuts: [
      { label: 'Show keyboard shortcuts', keys: ['CmdOrCtrl+/'], command: 'shortcuts', menu: true },
      { label: 'Close a dialog, menu or panel', keys: ['Escape'] },
      { label: 'New document', keys: ['CmdOrCtrl+N'], command: 'new-document', app: true, menu: true },
      { label: 'Search all documents', keys: ['CmdOrCtrl+Shift+F'], command: 'search', app: true, menu: true },
      { label: 'Go to Documents', keys: ['CmdOrCtrl+1'], command: 'show-documents', app: true, menu: true },
      { label: 'Go to Presentations', keys: ['CmdOrCtrl+2'], command: 'show-presentations', app: true, menu: true },
      { label: 'Go to Templates', keys: ['CmdOrCtrl+3'], command: 'show-templates', app: true, menu: true },
      { label: 'Go to Themes', keys: ['CmdOrCtrl+4'], command: 'show-themes', app: true, menu: true },
      { label: 'Go to Media & Assets', keys: ['CmdOrCtrl+5'], command: 'show-assets', app: true, menu: true },
      { label: 'Go to Trash', keys: ['CmdOrCtrl+6'], command: 'show-trash', app: true, menu: true },
      { label: 'Settings', keys: ['CmdOrCtrl+,'], app: true, menu: true },
      { label: 'Open a workspace', keys: ['CmdOrCtrl+O'], app: true, menu: true },
      { label: 'New workspace', keys: ['CmdOrCtrl+Shift+N'], app: true, menu: true },
      { label: 'Close the workspace', keys: ['CmdOrCtrl+Shift+W'], app: true, menu: true },
      { label: 'Zoom in', keys: ['CmdOrCtrl+Plus'], app: true, menu: true },
      { label: 'Zoom out', keys: ['CmdOrCtrl+-'], app: true, menu: true },
      { label: 'Actual size', keys: ['CmdOrCtrl+0'], app: true, menu: true },
      { label: 'Full screen', keys: ['F11'], mac: ['Ctrl+Cmd+F'], app: true, menu: true },
      { label: 'Minimize the window', keys: ['CmdOrCtrl+M'], app: true, menu: true },
      { label: 'Close the window', keys: ['CmdOrCtrl+W'], app: true, menu: true },
      { label: 'Hide the app', keys: [], mac: ['Cmd+H'], app: true, menu: true },
      { label: 'Hide other apps', keys: [], mac: ['Cmd+Alt+H'], app: true, menu: true },
      { label: 'Quit', keys: ['CmdOrCtrl+Q'], app: true, menu: true },
    ],
  },
  {
    title: 'Library',
    shortcuts: [
      { label: 'Create, on Documents, Presentations or a project', keys: ['Alt+N'], write: true },
      { label: 'Copy the prompt, in Create', keys: ['CmdOrCtrl+Enter'], write: true },
      { label: 'Add the typed tag, in Details', keys: ['Enter', ','], write: true },
    ],
  },
  {
    title: 'Reader',
    shortcuts: [
      { label: 'Next page', keys: ['PageDown'] },
      { label: 'Previous page', keys: ['PageUp'] },
      { label: 'Go to the page number you typed', keys: ['Enter'] },
      { label: 'Next component', keys: ['ArrowDown', 'ArrowRight'] },
      { label: 'Previous component', keys: ['ArrowUp', 'ArrowLeft'] },
      { label: 'First or last component', keys: ['Home', 'End'] },
      { label: 'Move to the enclosing component', keys: ['Alt+ArrowUp'] },
      { label: 'Move into a component’s contents', keys: ['Alt+ArrowDown'] },
      { label: 'Add to or remove from the selection', keys: ['Shift+Enter', 'Shift+Space'] },
      { label: 'Select several components', keys: ['Shift+Click', 'CmdOrCtrl+Click'] },
      { label: 'Find in the document', keys: ['CmdOrCtrl+F'], command: 'find', menu: true },
      { label: 'Find next', keys: ['CmdOrCtrl+G'], command: 'find-next', menu: true },
      { label: 'Find previous', keys: ['CmdOrCtrl+Shift+G'], command: 'find-previous', menu: true },
      { label: 'Export', keys: ['CmdOrCtrl+E'], command: 'export', app: true, menu: true },
      { label: 'Print', keys: ['CmdOrCtrl+P'], command: 'print', app: true, menu: true },
      { label: 'Present', keys: ['F5'], mac: ['Cmd+Shift+Enter'], command: 'present', menu: true },
    ],
  },
  {
    // The keys of presentSlides.ts, listed while a presentation is open: the slides themselves have no room for them.
    title: 'Presenting',
    shortcuts: [
      { label: 'Next slide', keys: ['ArrowRight', 'ArrowDown', 'PageDown', 'Space', 'Enter'], command: 'present' },
      { label: 'Previous slide', keys: ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'], command: 'present' },
      { label: 'First or last slide', keys: ['Home', 'End'], command: 'present' },
      { label: 'Black screen, and back', keys: ['B', '.'], command: 'present' },
      { label: 'End the presentation', keys: ['Escape'], command: 'present' },
    ],
  },
  {
    title: 'Editing',
    shortcuts: [
      { label: 'Save all changes', keys: ['CmdOrCtrl+S'], write: true },
      { label: 'Undo', keys: ['CmdOrCtrl+Z'], menu: true, write: true },
      { label: 'Redo', keys: ['CmdOrCtrl+Shift+Z', 'CmdOrCtrl+Y'], mac: ['CmdOrCtrl+Shift+Z', 'CmdOrCtrl+Y'], menu: true, write: true },
      { label: 'Finish editing and keep the draft', keys: ['CmdOrCtrl+Enter', 'Escape'], write: true },
    ],
  },
  {
    title: 'Comments',
    shortcuts: [
      { label: 'Add or save a comment', keys: ['CmdOrCtrl+Enter'], write: true },
      { label: 'Close the comment box or panel', keys: ['Escape'], write: true },
    ],
  },
];

export const shortcutKeys = (shortcut: Shortcut, mac: boolean) => mac ? shortcut.mac ?? shortcut.keys : shortcut.keys;

/** The groups to show here and now; a group with nothing left is left out. */
export function visibleShortcuts({ mac, app, commands, readOnly = false }: { mac: boolean; app: boolean; commands: readonly string[]; readOnly?: boolean }) {
  return shortcutGroups.map(group => ({
    title: group.title,
    shortcuts: group.shortcuts.filter(item => shortcutKeys(item, mac).length > 0 && (app || !item.app) && (!readOnly || !item.write) && (!item.command || commands.includes(item.command))),
  })).filter(group => group.shortcuts.length > 0);
}

const macNames: Record<string, string> = { CmdOrCtrl: '⌘', Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: 'Return', Backspace: 'Delete' };
const otherNames: Record<string, string> = { CmdOrCtrl: 'Ctrl' };
const keyNames: Record<string, string> = {
  Plus: '+', Escape: 'Esc', PageDown: 'Page Down', PageUp: 'Page Up',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Click: 'click',
};

/** The keys of one combination as a person reads them on this platform, in the order they are pressed. */
export function keyNamesOf(combination: string, mac: boolean) {
  const names = mac ? macNames : otherNames;
  return combination.split('+').map(key => names[key] ?? keyNames[key] ?? key);
}

export interface ShortcutsKeyEvent { key: string; code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean; defaultPrevented?: boolean }

/**
 * Ctrl+/ (⌘/), for the browser edition: the app's menu has it there. Matched by the typed character, or by the key's
 * place on layouts that type no slash, such as an Arabic one.
 */
export function isShortcutsKey(event: ShortcutsKeyEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return false;
  return event.key === '/' || (event.code === 'Slash' && !event.shiftKey);
}
