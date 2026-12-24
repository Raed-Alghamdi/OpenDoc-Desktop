import { useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import type { Appearance } from './appearance';
import { AppearanceSubmenu } from './AppearanceControl';
import { desktopBridge } from './desktopBridge';
import { openShortcuts } from './ShortcutsDialog';
import { SkillIndexPopup } from './SkillIndex';
import { IconButton } from './ui';
import { Icon } from './ui/Icon';

/**
 * The reader's app-wide menu: the agent skills reference, the keyboard shortcuts and appearance, as the
 * sidebar footer has them. Document actions stay in the document's own options menu.
 */
export function AppMenu({ appearance, onAppearanceChange }: { appearance: Appearance; onAppearanceChange: (value: Appearance) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [skills, setSkills] = useState(false);
  const showSkills = useRef(false);
  const showShortcuts = useRef(false);
  // Only the desktop app has a Settings window.
  const openSettings = desktopBridge()?.openSettings;
  return <>
    <Menu.Root onOpenChangeComplete={open => {
      // Open the reference once the menu has closed and returned focus to its button.
      if (!open && showSkills.current) { showSkills.current = false; setSkills(true); }
      if (!open && showShortcuts.current) { showShortcuts.current = false; openShortcuts(() => trigger.current); }
    }}>
      <Menu.Trigger ref={trigger} render={<IconButton label="Skills, shortcuts and appearance" className="reader-app-menu" />}><Icon name="book" size={18} /></Menu.Trigger>
      <Menu.Portal><Menu.Positioner className="ui-positioner" align="end" sideOffset={8}>
        <Menu.Popup className="ui-menu-popup">
          <Menu.Item className="ui-menu-item" onClick={() => { showSkills.current = true; }}><Icon name="book" size={16} /><span>Agent skills</span></Menu.Item>
          <Menu.Item className="ui-menu-item" onClick={() => { showShortcuts.current = true; }}><Icon name="keyboard" size={16} /><span>Keyboard shortcuts</span></Menu.Item>
          <Menu.Separator className="ui-menu-separator" />
          <AppearanceSubmenu value={appearance} onChange={onAppearanceChange} />
          {openSettings && <Menu.Item className="ui-menu-item" onClick={() => void openSettings()}><Icon name="settings" size={16} /><span>Settings…</span></Menu.Item>}
        </Menu.Popup>
      </Menu.Positioner></Menu.Portal>
    </Menu.Root>
    <Popover.Root open={skills} onOpenChange={setSkills}>
      <SkillIndexPopup anchor={trigger} finalFocus={trigger} />
    </Popover.Root>
  </>;
}
