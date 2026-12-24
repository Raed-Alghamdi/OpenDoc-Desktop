// The name macOS shows in the menu bar: a Mac build's product name is "OpenDoc Desktop", while Linux keeps `opendoc-desktop`,
// which names /opt, the settings folders and the files the updater replaces.
//
// It has to be the product name, not `mac.extendInfo.CFBundleName`: Electron looks for its helper apps as
// "<CFBundleName> Helper.app", and electron-builder names them after the product name, so changing one without the other leaves
// an app that stops at launch. On a Mac the product name reaches CFBundleName, CFBundleDisplayName and the helpers. The .app
// folder, the executable and the bundle identifier follow `executableName` and `appId` and do not change.
// displayName in src/main/identity.mjs; written out so the build script needs nothing from the app (tests keep them equal).
export const macProductName = 'OpenDoc Desktop';

/** The electron-builder argument that names a Mac build, or nothing. An explicit product name in `args` wins (the update test). */
export function macNameArguments(platform, args = []) {
  if (platform !== 'darwin' || args.some((arg) => /^(-c|--config)\.productName(=|$)/.test(arg))) return [];
  return [`-c.productName=${macProductName}`];
}

/** Where electron-builder writes: `-c.directories.output=…` when given, relative to the desktop folder, else `dist`. */
export function outputFolder(args) {
  const given = args.map((arg) => /^(?:-c|--config)\.directories\.output=(.+)$/.exec(arg)?.[1]).findLast(Boolean);
  return given ?? 'dist';
}
