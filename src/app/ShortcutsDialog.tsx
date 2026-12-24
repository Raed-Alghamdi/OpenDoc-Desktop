import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { desktopBridge } from './desktopBridge';
import { dialogOpen, pageCommands, usePageCommand } from './pageCommands';
import { isShortcutsKey, keyNamesOf, shortcutKeys, visibleShortcuts } from './shortcuts';
import { Button, Dialog } from './ui';
import { Icon } from './ui/Icon';
import './shortcuts.css';

const openEvent = 'opendoc:shortcuts';
type ReturnFocus = () => HTMLElement | null;

/** Opens the list from one of the page's own buttons. `returnFocus` says where the focus goes when it closes. */
export function openShortcuts(returnFocus: ReturnFocus) {
  window.dispatchEvent(new CustomEvent<ReturnFocus>(openEvent, { detail: returnFocus }));
}

const isMac = () => navigator.platform.includes('Mac');

/** Help > Keyboard Shortcuts. Mounted once, over every view. */
export function ShortcutsDialog() {
  const [open, setOpen] = useState(false);
  const opener = useRef<ReturnFocus>(() => null);
  const body = useRef<HTMLDivElement>(null);
  const commands = useSyncExternalStore(pageCommands.subscribe, pageCommands.available, pageCommands.available);
  const show = (returnFocus?: ReturnFocus) => {
    const active = document.activeElement;
    opener.current = returnFocus ?? (() => active instanceof HTMLElement ? active : null);
    setOpen(true);
  };
  usePageCommand('shortcuts', () => show());
  useEffect(() => {
    const requested = (event: Event) => show((event as CustomEvent<ReturnFocus>).detail);
    // In the app the menu's accelerator delivers the command, so the key is the page's own only in a browser.
    const pressed = (event: KeyboardEvent) => {
      if (desktopBridge() || !isShortcutsKey(event) || dialogOpen()) return;
      event.preventDefault();
      show();
    };
    window.addEventListener(openEvent, requested);
    document.addEventListener('keydown', pressed);
    return () => { window.removeEventListener(openEvent, requested); document.removeEventListener('keydown', pressed); };
  }, []);
  const mac = isMac();
  const readOnly = 'readOnly' in document.documentElement.dataset; // ReadOnlyBanner sets it
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Portal><Dialog.Backdrop className="ui-dialog-backdrop" />
      <Dialog.Popup className="help-dialog shortcuts-dialog" initialFocus={body} finalFocus={() => { const target = opener.current(); return target?.isConnected ? target : true; }}>
        <header className="shortcuts-heading">
          <Dialog.Title>Keyboard shortcuts</Dialog.Title>
          <Dialog.Close render={<Button className="icon-button modal-close" aria-label="Close keyboard shortcuts" />}><Icon name="close" /></Dialog.Close>
        </header>
        <div ref={body} className="shortcuts-body" tabIndex={0} role="region" aria-label="Shortcuts">
          {visibleShortcuts({ mac, app: Boolean(desktopBridge()), commands, readOnly }).map(group => <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>{group.shortcuts.map(shortcut => <div key={shortcut.label}>
              <dt>{shortcut.label}</dt>
              <dd>{shortcutKeys(shortcut, mac).map((combination, index) => <Fragment key={combination}>
                {index > 0 && <span className="shortcut-or">or</span>}
                <kbd className="shortcut-combination">{keyNamesOf(combination, mac).map((key, position) => <Fragment key={key}>
                  {position > 0 && !mac && '+'}<kbd>{key}</kbd>
                </Fragment>)}</kbd>
              </Fragment>)}</dd>
            </div>)}</dl>
          </section>)}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
