import { useEffect, useRef } from 'react';
import type { DesktopBridge } from './desktopBridge';

/**
 * What the desktop app's menus can ask the page to do. A view offers a command while it can carry it out, and the menu
 * shows the command as available only then. The browser edition has no such menu; there a view's own buttons and keys do the same.
 * The names are part of the contract with `desktop/src/main/menu-template.mjs`.
 */
export type PageCommand =
  | 'new-document' | 'new-presentation'
  | 'export' | 'print'
  | 'find' | 'find-next' | 'find-previous' | 'search'
  | 'show-documents' | 'show-presentations' | 'show-templates' | 'show-themes' | 'show-assets' | 'show-trash'
  | 'present'
  | 'shortcuts' | 'get-started';

export interface PageCommands {
  /** Offers `name` until the returned function is called. The newest offer answers, such as a dialog's over its view's. */
  offer(name: PageCommand, run: () => void): () => void;
  /** The names offered now, in alphabetical order. */
  available(): readonly string[];
  /** Calls `listener` when the offered names change, not when only the answer behind a name does. */
  subscribe(listener: () => void): () => void;
  /** Carries out the command. False when nothing offers it, or while a dialog waits for an answer. */
  run(name: string): boolean;
}

/** @param blocked true while commands must wait, such as when a modal dialog is open over the page */
export function createPageCommands(blocked: () => boolean = () => false): PageCommands {
  const offers = new Map<string, { run: () => void }[]>();
  const listeners = new Set<() => void>();
  let names: readonly string[] = [];
  const changed = () => {
    const next = [...offers.keys()].sort();
    if (next.length === names.length && next.every((name, index) => name === names[index])) return;
    names = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    offer(name, run) {
      const offer = { run };
      offers.set(name, [...offers.get(name) ?? [], offer]);
      changed();
      return () => {
        const left = (offers.get(name) ?? []).filter(item => item !== offer);
        if (left.length) offers.set(name, left); else offers.delete(name);
        changed();
      };
    },
    available: () => names,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    run(name) {
      const offer = offers.get(name)?.at(-1);
      if (!offer || blocked()) return false;
      offer.run();
      return true;
    },
  };
}

/** A modal dialog hides the rest of the page from assistive technology while it is open; that mark is what says one is. */
export function dialogOpen(root: Pick<Element, 'getAttribute' | 'hasAttribute'> | null = document.getElementById('root')) {
  return Boolean(root && (root.getAttribute('aria-hidden') === 'true' || root.hasAttribute('inert')));
}

export const pageCommands = createPageCommands(() => dialogOpen());

/** Offers a command while the component is mounted and `enabled`. `run` may change on every render. */
export function usePageCommand(name: PageCommand, run: () => void, enabled = true) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => enabled ? pageCommands.offer(name, () => latest.current()) : undefined, [name, enabled]);
}

/** Connects the commands to the desktop app's menu, and returns the function that disconnects. An older app has no such menu. */
export function connectCommands(bridge: DesktopBridge, commands: PageCommands = pageCommands) {
  if (!bridge.onCommand || !bridge.setCommands) return () => {};
  let stopped = false;
  let queued = false;
  // Moving between views withdraws one view's commands and offers the next one's: the menu hears the result once.
  const send = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!stopped) void bridge.setCommands?.([...commands.available()]); });
  };
  const stopCommand = bridge.onCommand(event => { if (typeof event?.command === 'string') commands.run(event.command); });
  const stopChanges = commands.subscribe(send);
  send();
  return () => { stopped = true; stopCommand(); stopChanges(); };
}
