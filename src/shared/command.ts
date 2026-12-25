/**
 * How a message tells its reader to run OpenDoc's command. The desktop app installs `opendoc` and has no npm; its
 * service and command run on the app's own executable.
 */
export function opendocCommand(versions: Record<string, string | undefined> | undefined = typeof process === 'undefined' ? undefined : process.versions) {
  return versions?.electron ? 'opendoc' : 'npx opendoc';
}
