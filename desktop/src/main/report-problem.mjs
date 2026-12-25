// Help > Report a Problem…: the question, and the new-issue address it opens. No Electron import, so the unit tests can
// read what would be sent. A report is public: it carries versions and the kind of system, and never a path, a name of a
// workspace, document, user or computer, or log text. Every value goes through a check of its own shape, not a filter of
// what to remove, so an odd environment variable or release file cannot put something else there.
import { readFile } from 'node:fs/promises';
import { fork } from './identity.mjs';
import { detectInstallType } from './updater/install-type.mjs';

const unknown = 'unknown';
/** A short name or version: letters, digits and a few marks. No slash, backslash, colon, @ or line break. */
const plain = value => typeof value === 'string' && /^[A-Za-z0-9 ._()+-]{1,40}$/.test(value.trim()) ? value.trim() : unknown;

const installNames = { appimage: 'AppImage', deb: 'deb package', rpm: 'rpm package', pacman: 'pacman package', managed: 'package manager (AUR)', mac: 'Mac app' };

/** How the app was installed, as the updater tells it. */
export function installKind({ packaged, resourcesDir, platform, env, exists, read }) {
  // An empty config: a user who switched update checks off still has the same install.
  const { type } = detectInstallType({ packaged, resourcesDir, config: {}, platform, env, ...(exists ? { exists } : {}), ...(read ? { read } : {}) });
  return installNames[type] ?? (packaged ? 'other' : 'development run');
}

const desktops = ['GNOME', 'KDE', 'XFCE', 'X-Cinnamon', 'Cinnamon', 'MATE', 'LXQt', 'LXDE', 'Budgie', 'COSMIC', 'Pantheon', 'Unity', 'Deepin', 'Hyprland', 'sway', 'niri', 'river', 'i3', 'Enlightenment'];

/** `XDG_CURRENT_DESKTOP` names only the desktops we know; anything else is "other". */
function desktopName(value) {
  if (!value) return unknown;
  const names = String(value).split(':').map(part => desktops.find(name => name.toLowerCase() === part.trim().toLowerCase())).filter(Boolean);
  return names[0] ?? 'other';
}

const sessionName = value => ({ wayland: 'Wayland', x11: 'X11' })[String(value ?? '').toLowerCase()] ?? unknown;

/** NAME and VERSION_ID of an os-release file. */
export function linuxName(release) {
  const value = key => String(release).match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].replace(/^(["'])(.*)\1$/, '$2');
  const name = plain(value('NAME'));
  if (name === unknown) return 'Linux';
  const version = plain(value('VERSION_ID'));
  return version === unknown ? name : `${name} ${version}`;
}

async function osRelease() {
  for (const file of ['/etc/os-release', '/usr/lib/os-release']) {
    try { return await readFile(file, 'utf8'); } catch { /* the next one */ }
  }
  return '';
}

/**
 * What the report says about this installation.
 * @param options.version, build the app's version and its build-info.json (null in a development run)
 * @param options.packaged, resourcesDir as the updater takes them
 * @param options.systemVersion macOS's version (process.getSystemVersion())
 * Everything else is for tests.
 */
export async function reportFacts({ version, build, packaged, resourcesDir, systemVersion, platform = process.platform, env = process.env, arch = process.arch, versions = process.versions, release = osRelease, exists, read }) {
  const linux = platform !== 'darwin';
  const commit = /^[0-9a-f]{7,40}$/i.test(build?.commit ?? '') ? build.commit.slice(0, 12) : null;
  return {
    version: plain(version),
    build: Number.isSafeInteger(build?.build) ? `${build.build}${commit ? ` (commit ${commit})` : ''}` : 'development',
    install: installKind({ packaged, resourcesDir, platform, env, exists, read }),
    system: linux ? linuxName(await release()) : `macOS ${plain(systemVersion)}`,
    desktop: linux ? `${desktopName(env.XDG_CURRENT_DESKTOP)}, ${sessionName(env.XDG_SESSION_TYPE)}` : null,
    electron: plain(versions.electron),
    chrome: plain(versions.chrome),
    arch: plain(arch),
  };
}

/** The supervisor's reason as one of a few sentences: its text can quote an error, and an error can quote a path. */
export function crashCategory(reason) {
  if (!reason) return null;
  if (/\(it exited\)\.$/.test(reason)) return 'the service kept exiting';
  if (/\(it stopped answering\)\.$/.test(reason)) return 'the service stopped answering';
  return 'the service did not start again';
}

/** { title, body, url } of the new issue. `crashed` is the crash screen's reason, when it is up. */
export function reportIssue(facts, crashed) {
  const category = crashCategory(crashed);
  const title = category ? `OpenDoc stopped: ${category}` : `Problem in version ${facts.version}`;
  const about = [
    `App: ${facts.version}, build ${facts.build}`,
    `Installed as: ${facts.install}`,
    `System: ${facts.system}`,
    ...(facts.desktop ? [`Desktop: ${facts.desktop}`] : []),
    `Electron ${facts.electron}, Chrome ${facts.chrome}`,
    `Architecture: ${facts.arch}`,
    ...(category ? [`Stopped: ${category}`] : []),
  ];
  const body = ['## What happened', '', '', '## What did you expect', '', '', '## Steps', '', '1. ', '', '<details>', '<summary>About this installation</summary>', '', ...about.map(line => `- ${line}`), '', '</details>', ''].join('\n');
  const url = new URL(`${fork.url}/issues/new`);
  url.searchParams.set('title', title);
  url.searchParams.set('body', body);
  return { title, body, url: url.href };
}

export const reportQuestion = {
  type: 'question',
  title: 'Report a Problem',
  message: 'Open a new report on GitHub?',
  detail: 'The report opens in your browser with the app\'s version, how it was installed, and your operating system and desktop filled in. GitHub receives these when the page opens, but nothing is published until you submit the report.\n\nReports are public: do not paste private text from your documents. A log can name your folders and files, so read it before you attach it.',
  buttons: ['Open Report', 'Show Log', 'Cancel'],
  defaultId: 0,
  cancelId: 2,
  noLink: true,
};

const unopened = {
  type: 'error',
  title: 'Report a Problem',
  message: 'Your browser could not be opened.',
  detail: `To report the problem, go to ${fork.url}/issues/new in any browser.`,
  buttons: ['OK'],
  noLink: true,
};

/** Ask, then open the report or show the log. `show` is the message box; `facts` and `crashed` as for reportIssue. */
export async function offerReport({ show, openExternal, showLog, facts, crashed }) {
  const { response } = await show(reportQuestion);
  if (response === 0) {
    if (await openExternal(reportIssue(await facts(), crashed).url) === false) await show(unopened);
  } else if (response === 1) await showLog();
}
