// The application menu: new documents, Open and New Workspace, Show Workspace Folder, Edit (roles), View (zoom only: no reload or
// developer tools in a release), Window and Help. macOS needs the Edit menu for copy and paste to work at all.
import { Menu } from 'electron';
import { menuTemplate } from './menu-template.mjs';
import { applyCommands } from './page-commands.mjs';

export { menuTemplate };

export function installMenu(options) {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(options)));
}

/** The page offers other commands than before: enable those items and disable the rest, in the menu that is shown. */
export function updateMenuCommands(offered) {
  applyCommands(Menu.getApplicationMenu(), offered);
}
