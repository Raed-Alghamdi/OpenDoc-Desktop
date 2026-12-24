/**
 * The help texts are written for npm. Run by the desktop app, the command is `opendoc` and there is no npm or npx: what
 * help and errors print says that instead. One place, so that the texts themselves stay as the original project has them.
 */
import { opendocCommand } from '../shared/command';

export function inAppWords(text: string, command = opendocCommand()) {
  if (command !== 'opendoc') return text;
  return text
    .replace(/npx --yes @ryanyahya\/opendoc(?:-headless)?(?= )/g, 'opendoc')
    // Where a description follows on the same line, it keeps its column.
    .replace(/npx (opendoc[^\n]*?\S)( {2,})/g, '$1    $2')
    .replace(/npx (?=opendoc)/g, '');
}

/** From here on, what a `--help` prints through the console is said in the app's words. */
export function sayHelpAsApp(command = opendocCommand()) {
  if (command !== 'opendoc') return;
  const log = console.log;
  console.log = (...values: unknown[]) => log(...values.map(value => typeof value === 'string' ? inAppWords(value, command) : value));
}
