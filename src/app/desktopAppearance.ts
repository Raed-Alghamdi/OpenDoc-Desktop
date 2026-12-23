import { useEffect, useRef } from 'react';
import type { Appearance } from './appearance';
import { desktopBridge, type DesktopBridge } from './desktopBridge';

/** In the desktop app, light or dark is one choice for every window. The browser edition has no bridge and nothing changes. */
export function tellDesktop(value: Appearance, bridge: DesktopBridge | undefined = desktopBridge()) {
  void bridge?.setAppearance?.(value);
}

/** Calls `keep` for a choice made elsewhere in the app. Returns the function that stops listening. */
export function hearDesktop(keep: (value: Appearance) => void, bridge: DesktopBridge | undefined = desktopBridge()) {
  return bridge?.onAppearance?.(({ value }) => { if (value === 'system' || value === 'light' || value === 'dark') keep(value); });
}

export function useDesktopAppearance(keep: (value: Appearance) => void) {
  const latest = useRef(keep);
  latest.current = keep;
  useEffect(() => hearDesktop(value => latest.current(value)), []);
}
