// Every Electron launch of these tests runs on a virtual display (xvfb-run) with the Claude app's display and
// Electron variables removed, so no window can ever reach the real screen. run.mjs sets the marker below.
// The desktop's message bus is cut off too: through it a print or file dialog (its portal) and a notification would come up on
// the real desktop, whatever display the app itself is on.
export const virtualDisplayMarker = 'OPENDOC_SHELL_TESTS_XVFB';
export const strippedVariables = ['ELECTRON_FORCE_IS_PACKAGED', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_OZONE_PLATFORM_HINT', 'ELECTRON_PA_APP_NAME', 'WAYLAND_DISPLAY', 'OZONE_PLATFORM', 'XDG_BACKEND', 'HYPRLAND_INSTANCE_SIGNATURE', 'XDG_CURRENT_DESKTOP', 'GDK_SCALE', 'GDK_DPI_SCALE', 'QT_SCALE_FACTOR', 'APPIMAGE', 'APPDIR', 'ARGV0', 'OWD'];

/** An address that no bus answers. Leaving the variable out would not do: the bus in XDG_RUNTIME_DIR is tried then. */
export const noSessionBus = { DBUS_SESSION_BUS_ADDRESS: 'disabled:' };

export function assertVirtualDisplay(env = process.env) {
  if (env[virtualDisplayMarker] !== '1' || env.WAYLAND_DISPLAY) {
    throw new Error('Refusing to run: these tests open Electron windows and must run on a virtual display. Use `node desktop/tests/shell/run.mjs`.');
  }
}

/** The environment for an Electron process. */
export function electronEnvironment(extra = {}, base = process.env) {
  assertVirtualDisplay(base);
  const env = { ...base };
  for (const name of strippedVariables) delete env[name];
  // The desktop's display scale (GDK_SCALE=2 on a HiDPI screen) must not halve the virtual screen's size.
  return { ...env, ...noSessionBus, GDK_BACKEND: 'x11', XDG_SESSION_TYPE: 'x11', GDK_SCALE: '1', ...extra };
}

/**
 * xvfb-run's choice of display. `-a` looks for a free number, and two runs that start together can pick the same one: give each
 * run of a set its own with OPENDOC_TEST_DISPLAY (a whole number, such as 120).
 */
export function displayArguments(env = process.env) {
  const number = env.OPENDOC_TEST_DISPLAY;
  if (number === undefined || number === '') return ['-a'];
  if (!/^[1-9]\d{0,4}$/.test(number)) throw new Error(`OPENDOC_TEST_DISPLAY must be a display number, such as 120. Got: ${number}`);
  return ['-n', number];
}
