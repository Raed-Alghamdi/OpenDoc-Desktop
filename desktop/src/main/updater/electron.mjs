// The updater wired to Electron: the real dialog, the real electron-updater instance, the app's own quit and relaunch, and a log file.
// desktop-shell.mjs calls createUpdates() once; everything else is in controller.mjs.
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ask } from '../ask.mjs';
import { whenNotPresenting } from '../presenting.mjs';
import { openExternal } from '../session-policy.mjs';
import { createUpdaterClass } from './classes.mjs';
import { UpdateController } from './controller.mjs';
import { macBundleState, readHelperLogs, removeLeftovers } from './mac-install.mjs';
import { isLoopbackHost, updateConfigIsLoopback } from './feed.mjs';
import { guardRedirects, guardSession } from './http-guard.mjs';
import { restartAtQuit } from './restart.mjs';
import { readTestBuild, testDialogAnswer, testModeAllowed } from '../build-mode.mjs';

/**
 * Environment variables that tests and development builds read.
 * OPENDOC_DESKTOP_UPDATE_RESOURCES (an installed app ignores it unless it is a test build, see build-mode.mjs): a folder to treat as the packaged app's `resources` (with update-disabled, package-type and
 * app-update.yml in it). Without it a development run never checks for updates. It switches nothing on by itself: the install type,
 * the switch in config.json and the address rules apply as in a packaged app.
 */
export const updaterEnvironment = { resources: 'OPENDOC_DESKTOP_UPDATE_RESOURCES' };

const logLimit = 512 * 1024;

// electron-updater reads the app's version from Electron's app.getVersion(), which answers "0.0" when the app is started as a script
// (development and tests). The shell knows the real version (desktop/package.json, the same one About shows), so it is handed over
// through the adapter. Passing an adapter also means passing the HTTP executor, which the constructor otherwise creates.
const require = createRequire(import.meta.url);
const { ElectronAppAdapter } = require('electron-updater/out/ElectronAppAdapter');
const { ElectronHttpExecutor, getNetSession } = require('electron-updater/out/electronHttpExecutor');

class VersionedAppAdapter extends ElectronAppAdapter {
  constructor(version) {
    super();
    this.fixedVersion = version;
  }

  get version() { return this.fixedVersion; }
}

/** The origin release files must stay on for an `updateFeed` provider (null for the built-in address, whose file is https and fixed). */
function feedBase(feed) {
  if (!feed) return null;
  if (feed.provider === 'generic') return feed.url;
  return `${feed.protocol ?? 'https'}://${feed.host ?? 'github.com'}/`;
}

/** One line per event, to the console and to <profile>/logs/updater.log (the log is moved aside once it passes 512 KB). */
function fileLogger(folder) {
  let prepared = null;
  const prepare = () => prepared ??= (async () => {
    await mkdir(folder, { recursive: true });
    const file = join(folder, 'updater.log');
    const size = await stat(file).then(info => info.size, () => 0);
    if (size > logLimit) await rename(file, `${file}.1`).catch(() => {});
    return file;
  })();
  return line => {
    console.log(`[updater] ${line}`);
    void prepare().then(file => appendFile(file, `${new Date().toISOString()} ${line}\n`)).catch(() => {});
  };
}

/**
 * @param options.config the app's config.json handle
 * @param options.getVersion, getBuild the running version and build number (the build is null in a development run)
 * @param options.parent () => the window dialogs belong to, or undefined
 * @param options.whileClosed async (install) => runs a package's install with the workspace closed (install-flow.mjs)
 * @param options.onChange called when the menu must be rebuilt
 * @param options.onAppImageMoved async (newPath): the AppImage got a new file name
 */
export function createUpdates({ config, getVersion, getBuild, parent, whileClosed, onChange, onAppImageMoved }) {
  // An installed app takes neither the test resources folder nor a plain-http loopback feed, unless it was built as a test build.
  // (index.mjs has already removed the switch from the environment; this keeps the rule here too.)
  const testMode = testModeAllowed({ packaged: app.isPackaged, testBuild: readTestBuild() });
  const testResources = testMode ? process.env[updaterEnvironment.resources] || null : null;
  const packaged = app.isPackaged || Boolean(testResources);
  const controller = new UpdateController({
    config,
    packaged,
    allowLoopbackFeed: testMode,
    resourcesDir: testResources ?? (app.isPackaged ? process.resourcesPath : null),
    getVersion,
    getBuild,
    createUpdater: (type, { feed, logger }) => {
      // Requests and redirects stay on https (loopback http only when the feed, or the test app-update.yml, is on loopback). Three layers:
      // the redirect handlers, createRequest (the differential download), and a catch-all on the session's webRequest.
      let loopbackFeed = Boolean(feed) && isLoopbackHost(new URL(feed.url ?? `${feed.protocol ?? 'https'}://${feed.host ?? 'github.com'}`).hostname);
      if (!feed && testResources) { try { loopbackFeed = updateConfigIsLoopback(readFileSync(join(testResources, 'app-update.yml'), 'utf8')); } catch { /* none */ } }
      // The release signature of a package is fetched under the same rules as the package (https; loopback only for a loopback feed).
      const Updater = createUpdaterClass(type, { getBuild: () => getBuild() ?? 0, getFeedBase: () => feedBase(feed), isLoopbackFeed: () => loopbackFeed, getResourcesPath: () => testResources ?? (app.isPackaged ? process.resourcesPath : undefined) });
      const updater = new Updater(null, new VersionedAppAdapter(getVersion()));
      const GuardedExecutor = guardRedirects(ElectronHttpExecutor, { loopbackFeed: () => loopbackFeed, log: line => logger.warn(line) });
      updater.httpExecutor = new GuardedExecutor((authInfo, callback) => updater.emit('login', authInfo, callback));
      updater.httpExecutor.cachedSession = getNetSession();
      guardSession(updater.httpExecutor.cachedSession, { loopbackFeed: () => loopbackFeed, log: line => logger.warn(line) });
      updater.logger = logger;
      updater.forceDevUpdateConfig = !app.isPackaged; // a test switch on a development Electron
      if (testResources) updater.updateConfigPath = join(testResources, 'app-update.yml'); // before setFeedURL: the setter clears the client
      if (feed) updater.setFeedURL(feed);
      return updater;
    },
    show: options => {
      const answer = testDialogAnswer(options, { testMode }); // the macOS update test
      return answer ? Promise.resolve(answer) : ask('showMessageBox', parent(), options);
    },
    openExternal,
    relaunch: restartAtQuit,
    quit: () => app.quit(),
    whileClosed,
    onChange,
    onAppImageMoved,
    whenNotPresenting,
    helperLogs: () => (process.platform === 'darwin' ? readHelperLogs() : Promise.resolve([])),
    removeLeftovers: async () => (process.platform === 'darwin' && app.isPackaged ? removeLeftovers(await macBundleState()) : []),
    log: fileLogger(join(app.getPath('userData'), 'logs')),
  });
  return controller;
}
