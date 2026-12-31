// The shell: which workspace is open, its service, its window and the picker. One workspace at a time.
import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, Notification, screen, session, shell } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { showAbout } from './about.mjs';
import { createAppearance } from './appearance.mjs';
import { ask, asked, asking } from './ask.mjs';
import { installAppImageShim } from './cli-shim.mjs';
import { registerAgentCalls } from './agent-launch.mjs';
import { AiApps, integrationOptions, refreshProblem } from './ai-apps.mjs';
import { CommandLineTool } from './command-line-tool.mjs';
import { aiAppsOffered, createConfig, forgetLastWorkspace, forgetWorkspace, markAiAppsOffered, rememberWorkspace, setUpgradeWithoutAsking, startingWorkspace, upgradesWithoutAsking } from './config.mjs';
import { createDraftKeeper, readDraftsScript } from './drafts.mjs';
import { createFolderWorkspace, proposeFolder, suggestFolder } from './first-run.mjs';
import { InstallFlow } from './install-flow.mjs';
import { clearStaleDesktopRecord, desktopRecordFile, removeDesktopRecord, writeDesktopRecord } from './desktop-record.mjs';
import { appVersion, environment, serviceOrigin } from './identity.mjs';
import { acquireWorkspaceLock, clearStaleWorkspaceLock, WorkspaceLockError, unwritable, unwritableMessage } from './lock.mjs';
import { installMenu, updateMenuCommands } from './menu.mjs';
import { createNotifier } from './notices.mjs';
import { createPackInbox, readPackFile } from './pack-import.mjs';
import { offeredCommands } from './page-commands.mjs';
import { OpeningWindow } from './opening-window.mjs';
import { outputFile, printablePdf } from './output-files.mjs';
import { printFile } from './print-file.mjs';
import { offerReport, reportFacts } from './report-problem.mjs';
import { isShellUrl, originOf } from './policy.mjs';
import { cliPath, readBuildInfo, runCli } from './runtime.mjs';
import { actAsUser, keepAwakeWhileFullScreen } from './presenting.mjs';
import { applySessionPolicy, openExternal } from './session-policy.mjs';
import { shellPageUrl } from './shell-pages.mjs';
import { createSettingsWindow } from './settings-window.mjs';
import { fitToWorkArea } from './window-fit.mjs';
import { superviseTransport } from './supervisor.mjs';
import { serviceLocation, startTransport, TransportError } from './transport.mjs';
import { RestoreFlow } from './restore-flow.mjs';
import { deleteQuestion } from './workspace/restore.mjs';
import { createUpdates } from './updater/electron.mjs';
import { prepareAppImageRuntime } from './workspace/appimage-runtime.mjs';
import { cleanPartials, deleteBackup, inspectBackup, journalName, listBackups, recoverRestore } from './workspace/backup.mjs';
import { inUseProblem } from './workspace/in-use.mjs';
import { initFailure, newFolderProblem } from './workspace/new-folder.mjs';
import { notAWorkspaceMessage } from './workspace/versions.mjs';
import { folderGoneMessage, whenWorkspaceFile, workspaceFile } from './workspace/presence.mjs';
import { prepareWorkspace, upgradeQuestion } from './workspace/prepare.mjs';
import { removeCreatedOpendocFolders, snapshotOpendocFolders } from './workspace/created-folders.mjs';
import { readOnlySupported, readRuntimeInfo } from './workspace/runtime-info.mjs';
import { WorkspaceWindow, createPickerWindow, createShellWindow, followTheme, guardAllContents, whenShown } from './windows.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const lastLine = text => String(text).split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? '';

export class DesktopShell {
  /**
   * @param options.runtime the runtime folder the app carries (resources/runtime)
   * @param options.dataDir where backups and the AppImage's runtime copy go (workspace/paths.mjs)
   * @param options.appImage true when running from an AppImage: the runtime is copied to the data folder at launch
   * @param options.packs the inbox of design packs opened from outside (launch arguments, a second launch, macOS open-file; pack-import.mjs)
   * @param options.integrationSettings { packaged, resourcesPath, env } for the AI apps module (ai-apps.mjs)
   */
  constructor({ runtime, templatePath, fallbackRoot, dataDir, appImage = false, packs, integrationSettings = {} }) {
    const userData = app.getPath('userData');
    this.runtime = runtime;
    this.dataDir = dataDir ?? join(userData, 'data');
    this.appImage = appImage;
    this.modules = join(runtime, 'node_modules'); // what a workspace's node_modules link names
    this.runtimeProblem = null;
    this.runtimeReady = Promise.resolve(); // the AppImage's copy of it goes on beside the first window
    this.early = null; // the workspace window before its workspace is open, at launch (opening-window.mjs)
    this.shellWindows = new Set(); // the status, result, backups and AI apps windows
    this.packs = packs ?? createPackInbox();
    this.pendingPack = null; // { name, bytes }: a pack that waits for a workspace page to take it
    this.integrationSettings = integrationSettings;
    this.aiApps = null;
    this.aiAppsWindow = null;
    this.statusState = { title: '', text: '' };
    this.result = null;
    this.fallbackRoot = fallbackRoot; // Development: the repository, when the runtime folder has no service
    this.config = createConfig(join(userData, 'config.json'));
    this.appearance = createAppearance({ config: this.config, theme: nativeTheme });
    this.commandLine = new CommandLineTool({ config: this.config, runtime, templatePath, home: app.getPath('home'), parent: () => this.settings.focused() ?? this.#parent(), packaged: app.isPackaged });
    this.updates = createUpdates({
      config: this.config,
      getVersion: () => this.version,
      getBuild: () => this.build?.build ?? null,
      parent: () => this.settings.focused() ?? this.#parent(),
      whileClosed: install => this.install.run(install),
      onChange: () => { void this.#refreshMenu(); this.settings.changed(); },
      // An update that renames the AppImage (a version in its name) must take the opendoc command along.
      onAppImageMoved: async appImage => { await installAppImageShim({ template: await readFile(templatePath, 'utf8'), appImage, home: app.getPath('home') }); },
    });
    this.settings = createSettingsWindow(this, { session: () => this.#shellSession(), track: window => this.#trackShellWindow(window), isWorkspace: path => this.#isWorkspace(path), showBackups: () => void this.#showBackups(), showAiApps: () => this.#showAiApps() });
    this.windowStateFile = join(userData, 'window-state.json');
    this.logsDir = join(userData, 'logs');
    this.sessions = new Map();
    this.current = null;
    this.picker = null;
    this.opening = null; // while a workspace is being opened: { abort, lock }, so that quitting can undo it
    this.openTask = null;
    this.creating = null; // while a workspace is being created: { abort, target, task }
    this.created = null; // the workspace this run created, whose first AI apps screen is a step of the first start
    this.stopped = false;
    this.ending = false; // from #quit on
    this.healthInterval = Number(process.env[environment.healthInterval]) || 5000;
    this.restore = new RestoreFlow(this.#restoreHost());
    this.install = new InstallFlow(this.#installHost());
  }

  /** What Restore… in Workspace Backups needs of the shell (restore-flow.mjs). */
  #restoreHost() {
    const own = () => this.backupsWindow && !this.backupsWindow.isDestroyed() ? this.backupsWindow : null;
    return {
      dataDir: this.dataDir,
      runtime: async () => { await this.runtimeReady; return readRuntimeInfo(this.runtime); },
      current: () => this.current,
      opening: () => Boolean(this.opening || this.creating), // a restore would close the window that shows a creation
      detach: () => own()?.setParentWindow(null), // closing the workspace or the picker would close it otherwise
      done: () => own()?.close(),
      leave: () => this.#leaveCurrent().finally(() => { this.switching = false; }),
      open: (root, options) => this.openWorkspace(root, { ...options, fromRestore: true }),
      ensureWindow: async () => { if (!this.stopped && !this.ending && !this.current && !this.picker) await this.showPicker(); },
      ask: (box, options) => ask(box, own() ?? this.#parent(), options),
      stopService: root => this.#stopService(root),
      clearLock: root => this.#clearLock(root),
    };
  }

  /** What Restart to Update needs of the shell to install a package (install-flow.mjs). */
  #installHost() {
    let was = null; // the workspace that was closed for it, which opens again as it was
    return {
      busy: () => this.creating ? 'A workspace is being created.' : this.opening ? 'A workspace is opening.' : this.restore.busy ? 'A backup is being restored.'
        : this.switching || this.closingWorkspace || this.current?.window?.asking ? 'The workspace is closing.'
          : this.current?.supervisor?.transport.exporting ? 'An export is running.'
            : asking() ? 'OpenDoc Desktop waits for your answer in another window.' : null,
      root: () => this.current?.root ?? (this.returning?.reopen ? this.returning.root : null), // the picker may wait for a folder to come back
      leave: async left => {
        const current = was = this.current;
        if (this.stopped || this.ending) return false;
        void this.#refreshMenu(); // Quit alone, from the click on
        const closed = await this.#leaveCurrent(() => current.window.quits ? undefined : left(), { keepText: true }); // the user can quit while Leave or Stay is asked
        return closed || (!current.window.window.isDestroyed() && current.window.place?.openText ? 'A comment or a form with text is still open.' : false);
      },
      wait: async () => {
        this.#progress(null); // what an upgrade may have left
        this.#progress(this.install.shown.text, 'Installing the update', {
          lede: 'OpenDoc Desktop restarts by itself when it is done.', parent: null,
          // Closed while the workspace opens again, it was the only window: the app ends, as it does at launch.
          onDismiss: () => { if (!this.current?.window && !this.picker) { this.opening?.abort.abort(); this.#quit(); } },
        });
        for (const window of BrowserWindow.getAllWindows()) if (window !== this.status) window.destroy();
        await Promise.all([this.#refreshMenu(), whenShown(this.status)]); // on screen before the system's question, not over it
      },
      back: async root => {
        this.switching = false; // the window that opens now ends the app when it is closed, like any other
        this.#progress(root ? 'Opening the workspace…' : 'Please wait…', 'The update was not installed');
        const opened = root ? await this.openWorkspace(root, { was }) : undefined;
        if (!opened?.ok && !this.stopped && !this.ending) await this.showPicker(opened);
        this.#progress(null);
        return !this.stopped && !this.ending;
      },
      quit: () => this.#quit(),
    };
  }

  /** True while the app moves between windows, so closing one does not end the app. */
  get keepAlive() { return this.opening || this.switching || this.restore.busy || this.install.active; }

  // ---------- start and stop ----------

  async start() {
    await this.appearance.load(); // Before the first window, so none starts in the other theme.
    followTheme();
    this.build = await readBuildInfo(this.runtime);
    this.runtimeReady = this.#prepareRuntime();
    this.version = await appVersion();
    guardAllContents(() => this.#origins());
    keepAwakeWhileFullScreen();
    this.aiApps = new AiApps(integrationOptions({ ...this.integrationSettings, dataDir: this.dataDir, build: this.build?.build ?? null }), { log: line => console.log(`[integrations] ${line}`) });
    this.#registerIpc();
    await this.#refreshMenu();
    // A pack opened before now (a launch argument, macOS open-file) is read now and waits for a workspace page.
    this.packs.attach(path => void this.#packOpened(path));
    const last = startingWorkspace(await this.config.read());
    const early = last ? this.#openEarly(last) : null;
    const found = early ? await Promise.race([this.#isWorkspace(last), early.givenUp.then(() => false)]) : false;
    // Before anything is opened: a restore the app did not live to finish.
    const interrupted = await this.restore.settleAtStart(settling => early ? early.during({ text: 'Checking a restore that was interrupted.' }, settling) : settling());
    // A disk that does not answer can hold this up for long: the user may have chosen another workspace in the menu, which stays.
    const chosen = async () => { while (this.creating || this.opening) await (this.creating?.task ?? this.openTask)?.catch(() => {}); return Boolean(this.current); };
    const result = found && !(await chosen()) && !early.gaveUp && !early.closed ? await this.openWorkspace(last) : undefined;
    if (early?.closed || this.stopped) return; // The window was closed meanwhile, and the app is quitting.
    if (!result?.ok && !(await chosen())) await this.showPicker(result);
    if (interrupted) void ask('showMessageBox', this.#parent(), { type: 'info', title: 'A restore was interrupted', message: interrupted.message, detail: interrupted.detail, buttons: ['OK'], noLink: true });
    // The updater checks only while the app is open: at launch, then daily. It never holds the app back or throws.
    const told = this.updates.start().then(() => this.updates.idle());
    // The agent command (AppImage launcher, macOS refresh) is set up once a window is up, and never holds the app back.
    // Then the user hears, once, if their shell runs another opendoc. After an update they hear of that first.
    void this.commandLine.launch().then(async launched => { await told; await this.commandLine.warnIfHidden(launched); });
    // Keeps what the user connected in step with this app's files; a no-op when nothing is connected.
    void this.#refreshIntegrations();
  }

  /** The workspace of last time is about to be opened again: its window, for when that takes longer than a moment. */
  #openEarly(path) {
    const create = () => {
      const window = new WorkspaceWindow({ session: this.#sessionFor(this.early.path).session, stateFile: this.windowStateFile });
      const loading = window.ready.then(() => { if (this.early?.window === window) void window.window.loadURL(shellPageUrl('opening.html')).catch(() => {}); });
      return Object.assign(window, { shown: () => loading.then(() => whenShown(window.window)) });
    };
    this.early = new OpeningWindow({ path, create, onClosed: () => { this.opening?.abort.abort(); app.quit(); } });
    void this.early.givenUp.then(() => this.opening?.abort.abort());
    return this.early;
  }

  /** The early window, once it is on screen. */
  #earlyWindow() {
    const window = this.early?.window?.window;
    return window && !window.isDestroyed() && window.isVisible() ? window : null;
  }

  /** The window of `root` that is on screen already, for the workspace that is ready now. */
  #takeEarly(root) {
    if (this.early?.path !== root) return null;
    const window = this.early.take();
    this.early = null;
    return window;
  }

  /** Something else is on screen (the picker, or the workspace under its real path): the early window goes. */
  #putEarlyAway() {
    const window = this.early?.take();
    this.early = null;
    void window?.ready.then(() => { if (!window.window.isDestroyed()) window.window.destroy(); });
  }

  /** What needs the runtime waits here for an AppImage's copy of it. */
  async #whenRuntimeReady(signal) {
    const ready = () => Promise.race([this.runtimeReady, new Promise(accept => signal?.addEventListener('abort', accept, { once: true }))]);
    await (this.early ? this.early.during({ text: 'Setting up this version of OpenDoc. This happens once after an update.' }, ready) : ready());
  }

  /** The AppImage keeps its runtime in a mount that goes away with the app: use a copy in the data folder (workspace/appimage-runtime.mjs). */
  async #prepareRuntime() {
    if (!this.appImage) return;
    try {
      const prepared = await prepareAppImageRuntime({ source: this.runtime, dataDir: this.dataDir });
      this.runtime = prepared.runtime;
      this.modules = prepared.modules;
      if (prepared.copied) console.log(`[runtime] copied to ${prepared.runtime}`);
    } catch (error) {
      this.runtimeProblem = error.message; // Shown when a workspace is opened; the copy is never half-used.
      console.error(`[runtime] ${error.message}`);
    }
  }

  /**
   * Stop the service, remove desktop.json and release the lock. Called from will-quit, once. A workspace that is still
   * opening is cancelled (its host is killed, its lock released) and waited for, for a few seconds at most.
   */
  async shutdown() {
    if (this.stopped) return;
    this.stopped = true;
    await this.restore.settled(); // Files that are being put back are not left half way.
    this.creating?.abort.abort(); // a workspace that is half made leaves nothing behind
    const opening = this.opening;
    opening?.abort.abort(); // the new workspace may be opening already, and `creating.task` waits for that
    const patience = new Promise(accept => setTimeout(accept, 8000));
    // Giving up on a half-made one has to finish; an opening that hangs is waited for as long as any other, no longer.
    await (opening ? Promise.race([this.creating?.task.catch(() => {}), patience]) : this.creating?.task.catch(() => {}));
    if (opening) {
      await Promise.race([this.openTask?.catch(() => {}), patience]);
      await opening.lock?.release().catch(() => {}); // Still held when the open was stuck on a question for the user
    }
    await this.leaving?.catch(() => {}); // A quit right behind Close Workspace: its service is still being stopped
    await this.#teardown(this.current).catch(error => console.error('Shutdown problem:', error.message));
    this.current = null;
    if (opening?.created) await removeCreatedOpendocFolders(opening.created.root, opening.created.folders).catch(() => {});
    this.returning?.stop();
    this.updates.stop();
    // An AppImage update that was downloaded replaces the file now, with the service stopped (a no-op for everything else).
    await this.updates.installOnQuit();
  }

  async #teardown(current) {
    if (!current) return;
    current.unwatch?.();
    current.unfollow?.();
    await current.supervisor?.stop();
    const { root, record } = current;
    // A folder that went away took its record along, and that says that the app has it open: it goes when the folder is back.
    if (!(await removeDesktopRecord(root)) && record) whenWorkspaceFile(desktopRecordFile(root), 'there', () => void removeDesktopRecord(root, record).catch(() => {}));
    await current.lock?.release();
    if (current.folders) await removeCreatedOpendocFolders(current.root, current.folders).catch(() => {}); // what the app made empty and the folder had not
  }

  // ---------- workspaces ----------

  async #isWorkspace(path) {
    try { return (await stat(join(path, '.opendoc', 'workspace.json'))).isFile(); } catch { return false; }
  }

  async #hasPackage(path) {
    try { return (await stat(join(path, 'package.json'))).isFile(); } catch { return false; }
  }

  #origins() {
    const origin = this.current?.supervisor?.transport.origin;
    return origin ? [origin] : [];
  }

  #sessionFor(root) {
    const partition = `persist:ws-${hash(root).slice(0, 16)}`;
    if (!this.sessions.has(partition)) {
      const ses = session.fromPartition(partition);
      applySessionPolicy(ses, {
        origins: () => this.current?.session === ses ? this.#origins() : [],
        transport: () => this.current?.session === ses ? this.current.supervisor?.transport ?? null : null,
      });
      this.sessions.set(partition, ses);
    }
    return { partition, session: this.sessions.get(partition) };
  }

  #shellSession() {
    if (!this.sessions.has('shell')) {
      const ses = session.fromPartition('shell');
      applySessionPolicy(ses, { origins: () => [], transport: () => null });
      this.sessions.set('shell', ses);
    }
    return this.sessions.get('shell');
  }

  /**
   * Open a workspace. Resolves { ok: true }, { ok: false, canceled: true } or { ok: false, code, message, path }.
   * `was`: the same workspace as it was open a moment ago, to go on from there.
   */
  openWorkspace(input, { fromRestore = false, justRestored = false, was = null } = {}) {
    if (this.restore.busy && !fromRestore) return Promise.resolve({ ok: false, message: 'A backup is being restored. Wait a moment.' });
    if (this.opening) return Promise.resolve({ ok: false, message: 'Another workspace is opening. Wait a moment.' });
    if (this.creating && resolve(input) !== this.creating.target) this.creating.abort.abort(); // the user chose another one
    if (this.stopped || this.install.active) return Promise.resolve({ ok: false, canceled: true }); // that window says what is happening
    const opening = { abort: new AbortController(), lock: null, created: null, justRestored, was };
    this.opening = opening;
    const task = this.#open(input, opening).finally(() => { if (this.opening === opening) this.opening = null; });
    this.openTask = task;
    return task;
  }

  async #open(input, opening) {
    await this.leaving?.catch(() => {}); // The workspace being closed may be this one: its record and service go first
    const { signal } = opening.abort;
    let lock = null;
    let left = false;
    let folders = null; // what `.opendoc/` held before this open, to remove what the open leaves empty
    let root = null;
    const fail = async result => {
      // Having let go of the previous workspace, leave the user somewhere they can act: the picker, with the reason.
      if (left && !this.current && !this.picker) await this.showPicker(result);
      return result;
    };
    try {
      try { root = await realpath(resolve(input)); } catch { return { ok: false, code: 'missing', message: `The folder ${input} was not found.`, path: input }; }
      if (!(await this.#isWorkspace(root)) && !(await this.#hasPackage(root))) return { ok: false, code: 'not-a-workspace', message: notAWorkspaceMessage(root), path: root };
      // Opened again while it is read-only for want of an upgrade: that is asked about again, as its banner says.
      const again = this.current?.root === root && ['declined-upgrade', 'restored-backup'].includes(this.current.readOnly?.reason);
      if (this.current?.root === root && !again) { this.#focus(); return { ok: true }; }
      this.early?.opens(root);
      await this.#whenRuntimeReady(signal);
      if (signal.aborted) return { ok: false, canceled: true };
      if (this.runtimeProblem) return { ok: false, code: 'runtime-unavailable', message: this.runtimeProblem, path: root };
      const runtime = await readRuntimeInfo(this.runtime);
      if (!runtime.ok) return { ok: false, code: 'no-runtime', message: runtime.message, path: root };
      let upgradeAnswer = opening.was?.readOnly ? { choice: 'readonly' } : null;
      if (again) {
        const question = await upgradeQuestion(root, runtime);
        const answer = question && await this.#workspaceUi(root, opening).askUpgrade({ ...question, offerRemember: !(await upgradesWithoutAsking(this.config)) });
        if (answer?.choice !== 'upgrade') { this.#focus(); return { ok: true }; } // it stays open as it is
        if (!(await this.#isWorkspace(root)) && !(await this.#hasPackage(root))) return { ok: false, canceled: true }; // it went away meanwhile, which #folderGone says
        upgradeAnswer = answer;
        left = true; // the upgrade needs the folder to itself
        if (!(await this.#leaveCurrent())) return { ok: false, canceled: true };
      }

      // Check the workspace before letting go of the one that is open.
      const busy = await inUseProblem(root);
      if (busy) return await fail({ ok: false, ...busy, path: root }); // after an upgrade asked again, nothing is open by now
      folders = await snapshotOpendocFolders(root);
      opening.created = { root, folders }; // quitting while a question is open still has to undo what the lock made
      try { lock = await acquireWorkspaceLock(root); }
      catch (error) {
        if (error instanceof WorkspaceLockError) return await fail({ ok: false, code: error.byApp ? 'app-stopped' : error.code, message: error.message, path: root });
        if (unwritable(error)) return await fail({ ok: false, code: 'not-writable', message: unwritableMessage(root), path: root });
        throw error;
      }
      opening.lock = lock;
      if (signal.aborted) return { ok: false, canceled: true };

      // Everything that can change the workspace or refuse it, before the open workspace is let go of and before the host starts.
      const prepared = await prepareWorkspace({
        root, runtime, wanted: { path: this.modules }, exact: this.appImage,
        readOnlySupport: await readOnlySupported(this.runtime),
        upgradeWithoutAsking: await upgradesWithoutAsking(this.config), justRestored: opening.justRestored,
        replaceReal: path => this.#replaceModules(path),
        runCli: (args, options) => runCli(this.runtime, args, options),
        ui: { ...this.#workspaceUi(root, opening), ...(upgradeAnswer ? { askUpgrade: async () => upgradeAnswer } : {}) }, dataDir: this.dataDir, signal, log: line => console.log(`[workspace] ${line}`),
      });
      if (!prepared.ok) {
        await lock.release().catch(() => {});
        lock = null;
        return prepared.canceled ? { ok: false, canceled: true } : await fail({ ok: false, code: prepared.code, message: prepared.message, path: root });
      }
      if (this.current) {
        left = true;
        if (!(await this.#leaveCurrent())) return { ok: false, canceled: true };
      }
      await clearStaleDesktopRecord(root);

      const log = join(this.logsDir, `workspace-${hash(root).slice(0, 8)}.log`);
      const location = serviceLocation({ runtime: this.runtime, fallbackRoot: this.fallbackRoot });
      // A read-only workspace is passed on to the service; the supervisor starts every replacement host the same way.
      const start = abort => startTransport({ root, location, logFile: log, signal: abort, readOnly: prepared.readOnly ?? undefined });
      let transport;
      try { transport = await start(signal); }
      catch (error) {
        if (signal.aborted) return { ok: false, canceled: true };
        if (!existsSync(root)) return await fail({ ok: false, code: 'missing', message: `The folder ${root} was not found.`, path: root }); // it went away at that moment
        if (error instanceof TransportError && error.code === 'read-only-unsupported') return await fail({ ok: false, code: 'read-only-unsupported', message: `${prepared.readOnly?.message ?? 'This workspace can only be opened read-only.'} The OpenDoc service in this app cannot open a workspace read-only yet, so it was not opened.`, path: root });
        const detail = error instanceof TransportError && error.tail.length ? ` ${lastLine(error.tail.join('\n'))}` : '';
        return await fail({ ok: false, code: 'start-failed', message: `${error.message}${detail} The log has details.`, path: root });
      }
      if (signal.aborted) { await transport.stop(); return { ok: false, canceled: true }; } // The app is quitting
      const { partition, session: ses } = this.#sessionFor(root);
      const current = { root, partition, session: ses, log, crashed: null, readOnly: prepared.readOnly ?? null, folders, commands: new Set() };
      this.current = current;
      if (this.returning) this.returning.reopen = false; // another one is open: an old folder that comes back stays closed
      current.supervisor = superviseTransport({
        start,
        transport,
        healthInterval: this.healthInterval,
        log: line => console.log(`[service] ${line}`),
        onState: state => this.#hostState(current, state),
        // The address does not change, so the page keeps working; only the crash screen needs the workspace loaded again.
        onReplaced: next => { this.#follow(current, next); const shown = current.crashed; current.crashed = null; if (shown) void this.#load(current); },
        onFailed: reason => void this.#showCrash(current, reason),
      });
      this.#follow(current, transport);
      current.record = await writeDesktopRecord(root, { version: this.version, build: this.build?.build ?? null, readOnly: prepared.readOnly });
      // A config that cannot be written must not keep the workspace from opening.
      await rememberWorkspace(this.config, root).catch(error => console.error('Could not record the opened workspace:', error.message));
      current.window = this.#takeEarly(root) ?? new WorkspaceWindow({ session: ses, stateFile: this.windowStateFile });
      await current.window.ready;
      const { window } = current.window;
      current.window.drafts = createDraftKeeper({ dataDir: this.dataDir, root, read: () => current.window.answerOf(readDraftsScript) });
      const place = opening.was?.window.place;
      await current.window.drafts.load(place?.entries);
      current.window.closed.then(() => this.#windowClosed(current));
      // A pack that waits goes to the page each time the workspace page has loaded (also after a reload).
      current.window.window.webContents.on('did-finish-load', () => this.#deliverPack());
      // The page that comes (a reload, the crash screen) offers its own commands, or none.
      current.window.window.webContents.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) this.#setCommands(current, []); });
      current.window.window.webContents.on('render-process-gone', (_event, details) => void this.#pageGone(current, details.reason));
      await this.#load(current, place?.address);
      if (place) void current.window.drafts.keep(); // "Leave" took the text edits out of the copy on disk
      this.#watchFolder(current, await workspaceFile(root));
      // The offer of the AI apps, the notes and the updater's dialogs below belong to this window: it is on screen first.
      await whenShown(current.window.window);
      this.#deliverPack();
      await lock.release();
      lock = null;
      this.#putEarlyAway();
      this.#closePicker();
      await this.#refreshMenu();
      void this.#offerAiApps();
      for (const note of prepared.notes) void this.#showNote(note);
      return { ok: true };
    } catch (error) {
      console.error('Could not open the workspace:', error);
      // A service that runs without a window would count as open, with no way to it and none past it: let go of it.
      const half = this.current;
      if (half && half.root === root && !half.window) {
        this.current = null;
        await this.#teardown(half).catch(problem => console.error('Could not stop the service:', problem.message));
      }
      return await fail({ ok: false, code: 'failed', message: `The workspace could not be opened: ${error.message}` });
    } finally {
      await lock?.release().catch(() => {});
      // An open that did not end with this workspace open (refused, declined, cancelled, failed to start, app quitting) leaves none of
      // the folders it made. A workspace that is open keeps them until it is closed (see #teardown).
      if (folders && root && this.current?.root !== root) await removeCreatedOpendocFolders(root, folders).catch(() => {});
      if (left) this.switching = false; // Otherwise it is Close Workspace's, and the window that it closes would end the app.
    }
  }

  /** `address`: the page to come back to, when it is one of the workspace; else its first page. */
  async #load(current, address) {
    const window = current.window?.window;
    if (!window || window.isDestroyed()) return;
    try { await window.loadURL(originOf(address) === serviceOrigin ? address : `${serviceOrigin}/`); } catch (error) { console.error('Could not load the workspace window:', error.message); }
    if (!window.isDestroyed()) window.webContents.navigationHistory.clear(); // A mouse's Back button must not lead to the app's page that was here before.
  }

  /** Send the workspace page (its main frame, and only while it is at app://opendoc) one of the bridge's events. */
  #toPage(current, channel, ...args) {
    const window = current.window?.window;
    if (!window || window.isDestroyed()) return;
    const frame = window.webContents.mainFrame;
    if (originOf(frame.url) !== serviceOrigin) return;
    try { frame.send(channel, ...args); } catch { /* the frame is going away */ }
  }

  /** Forward the service's changes to the page. Called for each host the workspace has, the first and every restart. */
  #follow(current, transport) {
    current.unfollow?.();
    current.unfollow = transport.onChange(() => this.#toPage(current, 'opendoc:changed'));
  }

  /** The commands the page can carry out now: the menu disables the others. */
  #setCommands(current, names) {
    current.commands = offeredCommands(names);
    if (this.current === current) updateMenuCommands(current.commands);
  }

  /** A menu item for the workspace page. `window` had the focus: a shortcut pressed in another of the app's windows is not meant for the page. */
  #command(name, window, event) {
    const target = this.current?.window?.window;
    if (!target || target.isDestroyed()) return;
    if (window && window !== target) {
      if (event?.triggeredByAccelerator) return;
      this.#focus();
    }
    if (name !== 'present') this.#toPage(this.current, 'opendoc:command', name);
    else void actAsUser(target.webContents).then(() => this.#toPage(this.current, 'opendoc:command', name));
  }

  /**
   * The app-wide light, dark or system choice, for a window of the app's own (Settings). The workspace page is told.
   * Throws, with nothing changed, when it cannot be saved.
   */
  async setAppearance(value) {
    if (!(await this.appearance.choose(value))) return false;
    if (this.current) this.#toPage(this.current, 'opendoc:appearance', this.appearance.value);
    return true;
  }

  /** 'restarting', 'running' or 'failed': the host's state, for the page's short message. */
  #hostState(current, state) {
    if (this.current === current) this.#toPage(current, 'opendoc:host-state', state);
  }

  async #showCrash(current, reason, { page = false } = {}) {
    if (this.current !== current) return;
    current.crashed = reason;
    current.pageCrashed = page; // the service still runs then, and "Try again" only loads the page
    const window = current.window?.window;
    if (window && !window.isDestroyed()) await window.loadURL(shellPageUrl('crash.html')).catch(() => {});
  }

  /** The workspace page's process died: load the page again, once. A second death within a minute is said on the crash screen. */
  async #pageGone(current, reason) {
    if (reason === 'clean-exit') return;
    // Not for a window that is closing. After "Stay" it is loaded again like any other.
    if (await current.window.asking || this.current !== current || this.stopped || current.window.window.isDestroyed()) return;
    const again = Date.now() - (current.pageDied ?? -Infinity) < 60_000;
    current.pageDied = Date.now();
    console.error(`The workspace page stopped (${reason}).`);
    if (again) await this.#showCrash(current, 'the page stopped twice within a minute', { page: true });
    else await this.#reload(current, current.window.window.webContents.getURL()); // the document that was open, when it was one
  }

  /** The workspace page again after its process died: unsaved words its storage may have lost come back from the copy on disk. */
  async #reload(current, address) {
    await current.window.drafts?.load();
    await this.#load(current, address);
  }

  /** The user closed the workspace window. The app has one window, so it quits (will-quit stops the service). */
  #windowClosed(current) {
    // Not once the app is shutting down: a second quit would end it before the service is stopped.
    if (this.current === current && !this.switching && !this.stopped) app.quit();
  }

  /**
   * Let go of the open workspace: ask about unsaved edits, close its window, stop its service. False if the user stays, or quit
   * meanwhile. `left` runs once the user has agreed, before the service is stopped. `options` are those of the window's requestClose().
   */
  async #leaveCurrent(left, options) {
    const current = this.current;
    if (!current) return true;
    this.switching = true;
    const gone = current.window.window.isDestroyed(); // closed while a restore was writing, which refused the quit
    if (!(await current.window.requestClose(options))) { this.switching = false; return false; }
    this.current = null;
    this.leaving = (async () => { try { await left?.(); } finally { await this.#teardown(current); } })(); // a quit and an open wait for this
    await this.leaving;
    if (gone || !current.window.quits) return true;
    this.#quit();
    return false;
  }

  /** The app ends, with no workspace open. No window may open any more: Electron would wait for it, and take no other quit. */
  #quit() {
    this.switching = false;
    this.ending = true;
    app.quit();
  }

  #watchFolder(current, file) {
    current.unwatch = whenWorkspaceFile(file, 'gone', () => void this.#folderGone(current, file));
  }

  /**
   * The open workspace's folder was moved or deleted, or its drive was taken out. The picker says so, and the workspace opens
   * again when the folder is back. No Leave or Stay is asked: the unsaved drafts are in the data folder, and come back with it.
   */
  async #folderGone(current, file) {
    if (this.current !== current || this.stopped) return;
    // The user is leaving, or is asked about it: look again later.
    if (this.switching || this.opening || this.creating || this.closingWorkspace || current.window.asking) return this.#watchFolder(current, file);
    this.switching = true;
    this.current = null;
    this.leaving = this.#teardown(current).catch(error => console.error('Could not let go of the workspace:', error.message));
    await this.leaving;
    const { window } = current.window;
    // The user closed the window or quit in the meantime, which is seconds when the service does not answer.
    if (window.isDestroyed() || await current.window.asking) { this.#quit(); return; }
    await this.showPicker({ ok: false, code: 'gone', path: current.root, message: folderGoneMessage(current.root) });
    if (!window.isDestroyed()) window.destroy();
    const gone = { reopen: true, root: current.root };
    this.returning = gone;
    gone.stop = whenWorkspaceFile(file, 'there', () => {
      if (gone.reopen && !this.current && !this.opening && !this.creating && this.picker) void this.#report(this.openWorkspace(current.root));
    });
  }

  createWorkspace(path) {
    if (this.install.active) return Promise.resolve({ ok: false, canceled: true });
    // Said now, not once the folder is made and cannot be opened.
    const busy = this.creating ? 'A workspace is already being created.' : this.opening ? 'Another workspace is opening.' : this.restore.busy ? 'A backup is being restored.' : null;
    if (busy) return Promise.resolve({ ok: false, code: 'init-failed', message: `${busy} Wait a moment.` });
    const creating = { abort: new AbortController(), target: resolve(path) };
    this.creating = creating;
    creating.task = this.#create(creating.target, creating.abort.signal).finally(() => { this.creating = null; this.#creationStage(null); });
    return creating.task;
  }

  async #create(target, signal) {
    this.#creationStage('preparing', target);
    // Before anything is set up. Giving up also ends the wait for a disk that does not answer.
    const problem = await Promise.race([newFolderProblem(target), new Promise(accept => signal.addEventListener('abort', () => accept(null), { once: true }))]);
    if (problem) return { ok: false, code: 'init-failed', message: problem };
    if (!signal.aborted) await this.#whenRuntimeReady(signal);
    if (signal.aborted) return { ok: false, canceled: true };
    if (this.runtimeProblem) return { ok: false, code: 'runtime-unavailable', message: this.runtimeProblem };
    if (!existsSync(cliPath(this.runtime))) return { ok: false, code: 'no-runtime', message: 'The OpenDoc runtime that comes with the app was not found, so a new workspace cannot be created.' };
    this.#creationStage('making', target);
    let result;
    try { result = await createFolderWorkspace({ target, signal, run: folder => runCli(this.runtime, ['init', folder, '--no-start', '--json'], { cwd: dirname(folder), signal, group: true }) }); }
    catch (error) { return { ok: false, code: 'init-failed', message: `Creating the workspace failed: ${error.message}` }; }
    if (result.canceled) return { ok: false, canceled: true };
    if (result.code !== 0) return { ok: false, code: 'init-failed', message: result.problem ?? await initFailure(target, result.stderr || result.stdout) };
    this.created = await realpath(target);
    this.#creationStage('opening', target);
    return this.openWorkspace(target);
  }

  /** What is happening while a workspace is made: on the picker, or in a small window when another workspace is open. */
  #creationStage(stage, path) {
    if (this.picker && !this.picker.isDestroyed()) { this.picker.webContents.send('shell:creating', stage ? { stage, path } : null); return; }
    // From the menu of an open workspace. The window belongs to the old one, so it goes before the new one opens.
    this.#progress(stage && stage !== 'opening' ? `Creating the workspace in \u2068${path}\u2069…` : null, 'Creating a workspace', {
      lede: 'Please wait. Cancel stops it and leaves nothing behind.', cancel: true, onDismiss: () => this.creating?.abort.abort(),
    });
  }

  /** The user's Documents folder, under the name their system gives it. A system that names none answers with the home folder. */
  #documentsFolder() {
    const home = app.getPath('home');
    let named = home;
    try { named = app.getPath('documents'); } catch { /* none is set */ }
    return resolve(named) === resolve(home) ? join(home, 'Documents') : named;
  }

  /** Something that happened while the workspace was prepared; `show` is a folder the note offers to show. */
  async #showNote({ title, message, detail, show }) {
    const buttons = show ? ['OK', 'Show'] : ['OK'];
    const answer = await ask('showMessageBox', this.#parent(), { type: 'info', title, message, detail, buttons, defaultId: 0, cancelId: 0, noLink: true });
    if (show && answer.response === 1) shell.showItemInFolder(show);
  }

  /** A real node_modules goes to the trash, never to oblivion. */
  async #replaceModules(path) {
    try { await shell.trashItem(path); }
    catch (error) { throw new Error(`The node_modules folder could not be moved to the trash (${error.message}), so it was left as it is.`); }
  }

  // ---------- questions and screens while a workspace is prepared ----------

  /** What prepareWorkspace asks and shows: native questions, the progress window and the result screen. */
  #workspaceUi(root, opening) {
    const name = basename(root);
    const answered = run => this.early ? this.early.ask(run) : run();
    const question = options => answered(() => ask('showMessageBox', this.#parent(), options));
    return {
      askAdopt: async () => (await question({
        type: 'question', title: 'Use this workspace on this device?', message: `Use "${name}" on this device?`,
        detail: `${root}\n\nThis folder is an OpenDoc workspace (its package.json pins OpenDoc) that has not been used with this app on this device. The app will add a small file, .opendoc/workspace.json, and link node_modules to the app's own OpenDoc. Your documents are not changed.`,
        buttons: ['Use this workspace on this device', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
      })).response === 0,
      askRealModules: async (_root, kind) => (await question({
        type: 'warning', title: 'Replace node_modules?', message: `This workspace has its own ${kind === 'file' ? 'file' : 'folder'} named node_modules.`,
        detail: `${join(root, 'node_modules')}\n\nOpenDoc Desktop runs the workspace with the OpenDoc that comes with the app. To do that it replaces node_modules with a link to it. The ${kind === 'file' ? 'file' : 'folder'} you have now is moved to the trash, not deleted.`,
        buttons: ["Use the app's OpenDoc", 'Leave it as it is'], defaultId: 1, cancelId: 1, noLink: true,
      })).response === 0,
      askRecoveryFailed: async ({ message, code }) => (await question({
        type: 'warning', title: 'An interrupted restore could not be undone', message: `"${name}" has a restore that was interrupted, and the app could not undo it.`,
        detail: `${message}\n\n${code === 'journal-orphan' || code === 'journal-damaged' ? 'No file was deleted.' : 'No file was deleted: the files as they were before that restore are in the safety copy named above.'} "Open anyway" opens the workspace as it is now (some files may be from the backup) and does not try to undo the restore again. "Cancel" leaves everything as it is so you can try again.`,
        buttons: ['Open anyway', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      })).response === 0,
      askUpgrade: async ({ from, to, formatFrom, formatTo, restored, offerRemember = true }) => {
        const formatOnly = from === to && Number.isInteger(formatFrom);
        const answer = await question({
          type: 'question', title: 'Upgrade this workspace?', message: formatOnly ? `"${name}" uses an older workspace format (${formatFrom}) than this app writes (${formatTo}).` : `"${name}" is on OpenDoc ${from}. This app has OpenDoc ${to}.`,
          detail: `${restored ? 'You restored this workspace from a backup, so it is not upgraded without asking. ' : ''}Upgrading copies the workspace to a backup first, then moves it to the new version and checks every document. Or open it read-only, which changes nothing.`,
          buttons: ['Upgrade', 'Open read-only', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
          ...(offerRemember ? { checkboxLabel: 'Upgrade my workspaces without asking from now on (you can change this in Settings)', checkboxChecked: false } : {}),
        });
        return { choice: ['upgrade', 'readonly', 'cancel'][answer.response] ?? 'cancel', remember: answer.checkboxChecked === true };
      },
      remember: () => setUpgradeWithoutAsking(this.config, true),
      progress: text => this.#progress(text, `Upgrading ${name}`, { lede: 'Please wait. Your documents are backed up first, then checked with the new version.' }),
      showResult: info => answered(() => this.#showResult(info, opening.abort.signal)),
    };
  }

  /**
   * The progress window of an upgrade, of a creation or of an update: `text` is what is happening; null closes the window. At launch
   * the workspace's own window says it. `onDismiss`: the user closed this window.
   */
  #progress(text, title, { onDismiss, parent = this.#parent(), ...shown } = {}) {
    if (this.early) { this.early.doing = text === null ? null : { title, text }; return; }
    if (text === null) {
      const window = this.status;
      this.status = null;
      this.statusDismissed = false;
      if (window && !window.isDestroyed()) window.destroy(); // not close(), which the question below holds up
      return;
    }
    this.statusState = { title, text, ...shown };
    if (this.status || this.statusDismissed) return;
    const window = createShellWindow(this.#shellSession(), { width: 520, height: 300, title, parent });
    this.status = window;
    this.#trackShellWindow(window);
    // Quitting closes every window. While the open workspace is asked about, this one stays: the answer can be "Stay". It also stays
    // while an update is being installed, which closing it gives up.
    window.on('close', event => { if (this.current?.window?.asking || this.install.giveUp()) event.preventDefault(); });
    window.on('closed', () => { if (this.status === window) { this.status = null; this.statusDismissed = true; onDismiss?.(); } });
    void window.loadURL(shellPageUrl('status.html')).catch(() => {});
  }

  #trackShellWindow(window) {
    this.shellWindows.add(window);
    window.once('closed', () => this.shellWindows.delete(window));
  }

  /** The result screen of an upgrade that did not pass everywhere. Resolves { action: 'restore' | 'open' | 'close' }. */
  #showResult(info, signal) {
    return new Promise(accept => {
      const window = createShellWindow(this.#shellSession(), { width: 720, height: 700, title: 'Upgrade result', parent: this.#parent() });
      const result = { info, window, accept };
      this.result = result;
      this.#trackShellWindow(window);
      const finish = answer => {
        if (this.result === result) this.result = null;
        signal.removeEventListener('abort', closeNow);
        accept(answer);
      };
      const closeNow = () => { if (!window.isDestroyed()) window.close(); };
      result.finish = finish;
      signal.addEventListener('abort', closeNow, { once: true });
      window.on('closed', () => finish({ action: 'close' }));
      void window.loadURL(shellPageUrl('result.html')).catch(() => {});
    });
  }

  async #showBackups() {
    if (this.backupsWindow && !this.backupsWindow.isDestroyed()) { this.backupsWindow.focus(); return; }
    const window = createShellWindow(this.#shellSession(), { width: 960, height: 560, title: 'Workspace backups', parent: this.#parent() });
    this.backupsWindow = window;
    this.#trackShellWindow(window);
    window.on('close', event => { if (this.restore.writing) { event.preventDefault(); this.ending = false; } }); // a quit ends here too
    window.on('closed', () => { if (this.backupsWindow === window) this.backupsWindow = null; });
    await window.loadURL(shellPageUrl('backups.html')).catch(() => {});
  }

  /**
   * A restore that was interrupted leaves a journal in its workspace; undo it for every workspace that is not in use (its
   * lock can be taken), and say what was done. Also removes the unfinished copies a crashed backup left (they are only copies).
   */
  async #recoverLeftovers() {
    const notices = [];
    await cleanPartials(this.dataDir).catch(() => {});
    const seen = new Set();
    for (const { manifest } of await listBackups(this.dataDir)) {
      const source = manifest.source;
      if (manifest.kind !== 'before-restore' || seen.has(source) || !existsSync(join(source, '.opendoc', journalName))) continue;
      seen.add(source);
      let lock;
      try { lock = await acquireWorkspaceLock(source); } catch { continue; } // open somewhere, or being used by a command
      try { const done = await recoverRestore({ root: source, dataDir: this.dataDir }); if (done) notices.push(`${basename(source)}: ${done.message}`); }
      catch (error) { notices.push(`${basename(source)}: ${error.message}`); }
      finally { await lock.release().catch(() => {}); }
    }
    return notices;
  }

  async #backupRows() {
    const notices = this.restore.busy ? [] : await this.#recoverLeftovers();
    return { rows: await this.restore.rows(), notices };
  }

  async #deleteBackup(name) {
    if (this.restore.busy) return { ok: false, message: 'A backup is being restored. Wait a moment.' };
    const choice = await ask('showMessageBox', this.backupsWindow, {
      type: 'warning', title: 'Delete this backup?', message: deleteQuestion((await inspectBackup(this.dataDir, name))?.manifest, name),
      detail: 'It is a copy the app made of this workspace. Once the trash is emptied it cannot be brought back.',
      buttons: ['Move to trash', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (choice.response !== 0) return { ok: true };
    try { await deleteBackup({ dataDir: this.dataDir, name: String(name), trash: path => shell.trashItem(path) }); return { ok: true, message: 'The backup was moved to the trash.' }; }
    catch (error) { return { ok: false, message: error.message }; }
  }

  // ---------- windows ----------

  #focus() {
    const window = this.#parent();
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  /**
   * File > Close Workspace: the picker, and it stays the picker at the next launch. The same shortcut pressed in another
   * of the app's windows (backups, an exported PDF) is not meant for the workspace behind it.
   */
  async closeWorkspace(window, event) {
    const current = this.current;
    if (!current || this.opening || this.creating || this.closingWorkspace) return; // a creation has its own Cancel
    if (event?.triggeredByAccelerator && window && window !== current.window?.window) return;
    this.closingWorkspace = true; // a second press while Leave or Stay is asked would take the workspace down twice
    try { await this.showPicker(undefined, { closed: current.root }); }
    finally { this.closingWorkspace = false; }
  }

  /**
   * Show the workspace picker, optionally with the reason the last open failed. `closed` is the workspace the user
   * closed: its row has the focus, so Enter opens it again.
   */
  async showPicker(failure, { closed } = {}) {
    if (this.install.active) return;
    try {
      // Recorded as soon as the user has agreed, so that a quit or another open right behind cannot lose or overwrite it.
      // A config that cannot be written must not leave the app with no window.
      const record = () => forgetLastWorkspace(this.config).catch(error => console.error('Could not record the closed workspace:', error.message));
      if (!(await this.#leaveCurrent(closed ? record : undefined))) return;
      if (this.stopped) return;
      this.early?.hold();
      if (this.picker && !this.picker.isDestroyed()) { this.picker.focus(); return; }
      const window = createPickerWindow(this.#shellSession());
      this.picker = window;
      if (!this.#earlyWindow()) this.#putEarlyAway(); // Not on screen yet: it would only flash up before the picker.
      window.on('closed', () => { this.picker = null; if (!this.current && !this.keepAlive) app.quit(); });
      const query = failure && !failure.ok && !failure.canceled ? { error: failure.message, code: failure.code ?? '', path: failure.path ?? '' } : closed ? { closed } : {};
      await window.loadURL(shellPageUrl('picker.html', query));
      await whenShown(window); // What start() opens next (an update notice) belongs to this window.
      this.#putEarlyAway();
      await this.#refreshMenu();
    } finally { this.switching = false; }
  }

  #closePicker() {
    const window = this.picker;
    this.picker = null;
    if (window && !window.isDestroyed()) { window.removeAllListeners('closed'); window.close(); }
  }

  /** The window that dialogs belong to. */
  #parent() { return this.current?.window?.window ?? this.picker ?? this.#earlyWindow() ?? this.status ?? undefined; }

  // ---------- menu and its actions ----------

  async #refreshMenu() {
    const { recentWorkspaces } = await this.config.read();
    installMenu({
      actions: {
        open: () => void this.#openFromDialog(),
        create: () => void this.#createFromDialog(),
        openRecent: path => void this.#report(this.openWorkspace(path)),
        closeWorkspace: (window, event) => void this.closeWorkspace(window, event),
        reveal: () => { if (this.current) shell.showItemInFolder(this.current.root); },
        showLog: () => this.#showLog(),
        backups: () => void this.#showBackups(),
        importPack: () => void this.#importFromDialog(),
        connectAiApps: () => void this.#showAiApps(),
        settings: () => void this.settings.show(),
        about: () => void showAbout(this.#parent(), this.build),
        reportProblem: () => void this.#reportProblem(),
        installCommand: () => void this.commandLine.installFromMenu(),
        checkForUpdates: () => void this.updates.checkNow(),
        setAutomaticUpdates: enabled => void this.updates.setAutomatic(enabled).catch(error => { console.error('Could not save the update switch:', error.message); return this.#refreshMenu(); }),
        restartToUpdate: () => void this.updates.restartToUpdate(),
        openExternal,
        command: (name, window, event) => this.#command(name, window, event),
      },
      state: { installing: this.install.active, workspaceOpen: Boolean(this.current), commands: this.current?.commands, recent: Array.isArray(recentWorkspaces) ? recentWorkspaces.filter(item => typeof item === 'string') : [], updates: this.updates.menuState },
    });
  }

  #showLog() {
    const log = this.current?.log;
    if (log && existsSync(log)) shell.showItemInFolder(log);
    else void mkdir(this.logsDir, { recursive: true }).then(() => shell.openPath(this.logsDir)).catch(error => console.error('Could not show the log:', error.message)); // none yet before a first workspace
  }

  /** Help > Report a Problem…, and the crash screen's button. One question at a time. */
  async #reportProblem() {
    if (this.reporting) return;
    this.reporting = true;
    try {
      await offerReport({
        show: options => ask('showMessageBox', this.#parent(), options),
        openExternal,
        showLog: () => this.#showLog(),
        facts: () => reportFacts({ version: this.version, build: this.build, packaged: app.isPackaged, resourcesDir: app.isPackaged ? process.resourcesPath : null, systemVersion: process.getSystemVersion() }),
        crashed: this.current?.crashed,
      });
    } catch (error) { console.error('Could not open a problem report:', error.message); }
    finally { this.reporting = false; }
  }

  /** Where the workspace dialogs start: beside the workspace of last time, else in Documents. */
  async #workspaceFolder() {
    const { recentWorkspaces } = await this.config.read();
    const last = this.current?.root ?? (Array.isArray(recentWorkspaces) ? recentWorkspaces.find(item => typeof item === 'string') : undefined);
    const beside = last ? dirname(last) : null;
    // A disk that does not answer must not keep the dialog from opening.
    const there = beside && await Promise.race([stat(beside).then(info => info.isDirectory(), () => false), new Promise(accept => setTimeout(accept, 1000, false))]);
    return there ? beside : app.getPath('documents');
  }

  async #chooseExisting() {
    const choice = await ask('showOpenDialog', this.#parent(), { title: 'Open a workspace', buttonLabel: 'Open', defaultPath: await this.#workspaceFolder(), properties: ['openDirectory'] });
    return choice.canceled || !choice.filePaths[0] ? { canceled: true } : { path: choice.filePaths[0] };
  }

  async #chooseNew() {
    const choice = await ask('showOpenDialog', this.#parent(), { title: 'New workspace: choose a new or empty folder', message: 'Choose a new or empty folder.', buttonLabel: 'Create here', defaultPath: await this.#workspaceFolder(), properties: ['openDirectory', 'createDirectory'] });
    return choice.canceled || !choice.filePaths[0] ? { canceled: true } : { path: choice.filePaths[0] };
  }

  async #openFromDialog() {
    const choice = await this.#chooseExisting();
    if (choice.path) await this.#report(this.openWorkspace(choice.path));
  }

  async #createFromDialog() {
    const choice = await this.#chooseNew();
    if (choice.path) await this.#report(this.createWorkspace(choice.path));
  }

  /** Menu actions have no page to show an error on: say it in a dialog, with the same remedies as the picker. */
  async #report(pending) {
    const result = await pending;
    if (result.ok || result.canceled) return;
    const remedy = { 'stale-lock': 'Clear stale lock', 'app-stopped': 'Continue', 'service-running': 'Stop it', 'read-only-unsupported': 'Back to workspaces' }[result.code];
    const choice = await ask('showMessageBox', this.#parent(), { type: 'error', title: result.code === 'init-failed' ? 'Could not create the workspace' : 'Could not open the workspace', message: result.message, buttons: remedy ? [remedy, 'Close'] : ['Close'], defaultId: 0, cancelId: remedy ? 1 : 0, noLink: true });
    if (remedy && choice.response === 0 && result.code === 'read-only-unsupported') { await this.showPicker(); return; }
    if (remedy && choice.response === 0) {
      const fixed = ['stale-lock', 'app-stopped'].includes(result.code) ? await this.#clearLock(result.path) : await this.#stopService(result.path);
      if (fixed.ok) await this.#report(this.openWorkspace(result.path));
      else await ask('showMessageBox', this.#parent(), { type: 'error', title: 'Could not open the workspace', message: fixed.message, buttons: ['Close'], noLink: true });
    }
  }

  async #clearLock(path) {
    try { await clearStaleWorkspaceLock(path); return { ok: true }; }
    catch (error) { return { ok: false, message: error.message }; }
  }

  async #stopService(path) {
    try {
      await this.#whenRuntimeReady();
      const result = await runCli(this.runtime, ['stop'], { cwd: path, timeout: 30_000 });
      if (result.code === 0) return { ok: true };
      return { ok: false, message: lastLine(result.stderr) || lastLine(result.stdout) || 'opendoc stop did not stop it. Close the terminal where it runs.' };
    } catch (error) { return { ok: false, message: error.message }; }
  }

  // ---------- AI apps ----------

  /** The window of "Connect your AI apps". `first`: the first-run offer (its button says Skip). */
  async #showAiApps({ first = false, created = false } = {}) {
    if (this.aiAppsWindow && !this.aiAppsWindow.isDestroyed()) { this.aiAppsWindow.focus(); return; }
    // As tall as the list wants, but never taller than the screen it opens on: the list scrolls inside the window and the buttons stay in view.
    const parent = this.#parent();
    const display = parent && !parent.isDestroyed() ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay();
    const window = createShellWindow(this.#shellSession(), { ...fitToWorkArea({ width: 800, height: 760 }, display.workArea), title: 'Connect your AI apps', parent });
    this.aiAppsWindow = window;
    this.#trackShellWindow(window);
    window.on('closed', () => { if (this.aiAppsWindow === window) this.aiAppsWindow = null; this.settings.changed(); });
    await window.loadURL(shellPageUrl('ai-apps.html', first ? { first: '1', ...(created ? { new: '1' } : {}) } : {})).catch(() => {});
  }

  /** Once, after the first workspace is open: show the screen and record that it was shown, whatever the user does with it. */
  async #offerAiApps() {
    try {
      if (this.stopped || await aiAppsOffered(this.config)) return;
      await markAiAppsOffered(this.config);
      await this.#showAiApps({ first: true, created: this.created !== null && this.current?.root === this.created });
    } catch (error) { console.error('Could not offer the AI apps screen:', error.message); }
  }

  /** At launch: update what is connected. Silent unless it failed for an app that is still connected. */
  async #refreshIntegrations() {
    try {
      const problems = refreshProblem(await this.aiApps.refresh());
      if (!problems || this.stopped || this.install.active) return;
      const answer = await ask('showMessageBox', this.#parent(), {
        type: 'warning', title: 'AI apps could not be updated', message: 'OpenDoc Desktop could not update OpenDoc in an AI app it is connected to.',
        detail: `${problems.join('\n\n')}\n\nThe screen shows the details, and lets you disconnect.`,
        buttons: ['Open Connect AI Apps', 'Close'], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (answer.response === 0) await this.#showAiApps();
    } catch (error) { console.error('Could not update the AI apps:', error.message); }
  }

  // ---------- design packs opened from outside ----------

  /** A pack path from a launch argument, a second launch, open-file or File > Import: read it here, then give it to the page. */
  async #packOpened(path) {
    if (this.stopped) return;
    const read = await readPackFile(path);
    if (!read.ok) {
      await ask('showMessageBox', this.#parent(), { type: 'error', title: 'Could not open the design pack', message: read.message, buttons: ['Close'], defaultId: 0, cancelId: 0, noLink: true });
      return;
    }
    // The Import dialog reviews one pack at a time: a newer one replaces one that has not been delivered.
    this.pendingPack = { name: read.name, bytes: read.bytes };
    this.#focus();
    // The picker asked at its start; one that is up already is told, so that it says what the pack waits for.
    if (!this.current && this.picker && !this.picker.isDestroyed()) this.picker.webContents.send('shell:pack', read.name);
    this.#deliverPack();
  }

  /** Send the waiting pack to the open workspace's page once it is loaded (its preload holds it until the page listens). */
  #deliverPack() {
    const pack = this.pendingPack;
    const current = this.current;
    const window = current?.window?.window;
    if (!pack || !window || window.isDestroyed() || originOf(window.webContents.mainFrame.url) !== serviceOrigin) return;
    this.pendingPack = null;
    this.#toPage(current, 'opendoc:import-pack', pack);
  }

  async #importFromDialog() {
    // A name filter cannot say ".opendoc.zip" everywhere: macOS can only filter on the last extension.
    const filters = process.platform === 'darwin'
      ? [{ name: 'Design packs (.opendoc.zip)', extensions: ['zip'] }]
      : [{ name: 'OpenDoc design packs', extensions: ['opendoc.zip'] }, { name: 'All zip files', extensions: ['zip'] }];
    const choice = await ask('showOpenDialog', this.#parent(), { title: 'Import a design pack', buttonLabel: 'Import', properties: ['openFile'], filters });
    if (!choice.canceled && choice.filePaths[0]) await this.#packOpened(choice.filePaths[0]);
  }

  // ---------- the pages' calls ----------

  #registerIpc() {
    // `only` (a function giving a window) narrows a call to the one window that has a use for it.
    const handle = (channel, run, only) => ipcMain.handle(`shell:${channel}`, (event, ...args) => {
      // Only the app's own pages, in their top frame, may call the main process.
      // The page must also be in one of the app's own windows (the picker, or the workspace window before its workspace or with the crash screen).
      const windows = [this.picker, this.current?.window?.window, this.early?.window?.window, ...this.shellWindows].filter(window => window && !window.isDestroyed());
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || !isShellUrl(event.senderFrame.url) || !windows.some(window => window.webContents === event.sender)) throw new Error('Not allowed.');
      if (only && only()?.webContents !== event.sender) throw new Error('Not allowed.');
      return run(...args);
    });
    handle('recent', async () => {
      const { recentWorkspaces } = await this.config.read();
      const list = Array.isArray(recentWorkspaces) ? recentWorkspaces.filter(item => typeof item === 'string') : [];
      // A disk that does not answer (a network drive that is gone) must not hold the list back: `exists` is null then.
      const exists = path => Promise.race([this.#isWorkspace(path), new Promise(accept => setTimeout(accept, 1500, null))]);
      return Promise.all(list.map(async path => ({ path, name: basename(path), exists: await exists(path) })));
    });
    handle('open-dialog', () => this.#chooseExisting());
    handle('create-dialog', () => this.#chooseNew());
    handle('open', path => this.openWorkspace(String(path)));
    handle('create', async path => {
      const answer = await this.createWorkspace(String(path));
      // Sent the way its progress is sent: the answer to a call can overtake what the page was sent before it. On a busy computer
      // "preparing" came after a refusal and wiped it, so nothing was said at all.
      if (this.picker && !this.picker.isDestroyed()) this.picker.webContents.send('shell:created', answer);
    });
    handle('cancel-create', () => { this.creating?.abort.abort(); return { ok: true, quiet: true }; });
    handle('suggest-folder', () => suggestFolder(this.#documentsFolder(), { alsoIn: join(app.getPath('home'), 'Documents') }));
    handle('change-folder', async () => {
      const choice = await ask('showOpenDialog', this.#parent(), { title: 'Choose where to keep your documents', buttonLabel: 'Choose', defaultPath: this.#documentsFolder(), properties: ['openDirectory', 'createDirectory'] });
      return choice.canceled || !choice.filePaths[0] ? { canceled: true } : proposeFolder(choice.filePaths[0]);
    });
    handle('forget', async path => { await forgetWorkspace(this.config, String(path)); await this.#refreshMenu(); return { ok: true, quiet: true }; });
    handle('clear-lock', async path => { const result = await this.#clearLock(String(path)); return result.ok ? this.openWorkspace(String(path)) : result; });
    handle('stop-service', async path => { const result = await this.#stopService(String(path)); return result.ok ? this.openWorkspace(String(path)) : result; });
    handle('show-log', () => { this.#showLog(); return { ok: true }; });
    handle('report-problem', async () => { await this.#reportProblem(); return { ok: true }; });
    // Why the service stopped is for the log and the report. That it was the page is said: it can be tried again at once.
    handle('crash-info', () => ({ workspace: this.current?.root ?? '', pageStopped: Boolean(this.current?.pageCrashed) }));
    handle('retry', async () => {
      const current = this.current;
      if (!current) return { ok: false, message: 'No workspace is open.' };
      if (current.pageCrashed) {
        current.crashed = null;
        current.pageCrashed = false;
        await this.#reload(current);
        return { ok: true };
      }
      try {
        await current.supervisor.restart(); // Its replacement loads the workspace again (onReplaced above).
        return { ok: true };
      } catch (error) { return { ok: false, message: `The service did not start again: ${error.message}` }; }
    });
    handle('picker', async () => {
      if (this.creating) return { ok: false, message: 'A workspace is being created. Wait a moment.' }; // its progress window goes with this one
      await this.showPicker();
      return { ok: true };
    });
    handle('opening-info', () => this.early?.info() ?? null); // null: the workspace takes the window over
    handle('opening-other', () => { this.early?.giveUp(); });
    handle('status-info', () => ({ ...this.statusState, ...this.install.shown }));
    handle('status-cancel', () => { if (!this.install.giveUp()) this.status?.destroy(); }, () => this.status);
    handle('result-info', () => this.result ? { ...this.result.info, prompt: undefined } : { failures: [], to: '', backup: null, canOpen: false });
    handle('result-action', action => {
      if (!this.result || !['restore', 'open', 'close'].includes(action)) return { ok: false, message: 'There is nothing to answer.' };
      const { finish, window } = this.result;
      finish({ action });
      if (!window.isDestroyed()) window.close();
      return { ok: true, quiet: true };
    });
    handle('copy-prompt', () => {
      if (!this.result?.info.prompt) return { ok: false, message: 'There is nothing to copy.' };
      clipboard.writeText(this.result.info.prompt);
      return { ok: true };
    });
    handle('backups', () => this.#backupRows());
    handle('backup-restore', name => this.install.active ? { ok: false, message: 'An update is being installed. Wait a moment.' } : this.restore.restore(String(name)));
    handle('backup-restore-state', () => this.restore.progress);
    handle('backup-reveal', async name => {
      const found = await inspectBackup(this.dataDir, String(name));
      if (!found) return { ok: false, message: 'That backup is not there any more.' };
      shell.showItemInFolder(found.directory);
      return { ok: true };
    });
    handle('backup-delete', name => this.#deleteBackup(name));
    handle('pending-pack', () => this.pendingPack ? { name: this.pendingPack.name } : null);
    this.settings.register(handle);
    const aiAppsWindow = () => this.aiAppsWindow && !this.aiAppsWindow.isDestroyed() ? this.aiAppsWindow : null;
    handle('ai-apps-overview', options => this.aiApps.overview({ fresh: options?.fresh === true }), aiAppsWindow);
    handle('ai-apps-app', (id, options) => this.aiApps.app(id, { fresh: options?.fresh === true }), aiAppsWindow);
    handle('ai-apps-copy', async kind => {
      const text = await this.aiApps.copyText(kind);
      if (!text) return { ok: false, message: 'There is nothing to copy.' };
      clipboard.writeText(text);
      return { ok: true };
    }, aiAppsWindow);
    handle('ai-apps-connect', ids => this.aiApps.connect(ids), aiAppsWindow);
    handle('ai-apps-disconnect', (ids, options) => this.aiApps.disconnect(ids, { forget: options?.forget === true }), aiAppsWindow);
    // Skip and Close both end here; the first-run flag is already set (it is set when the screen is shown).
    handle('ai-apps-close', () => { this.aiAppsWindow?.close(); return { ok: true, quiet: true }; }, aiAppsWindow);

    // Called by the workspace page (not a shell page), so these have their own check: the open workspace's window, top frame, service address.
    const handlePage = (channel, run) => ipcMain.handle(`opendoc:${channel}`, (event, ...args) => {
      const current = this.current;
      const window = current?.window?.window;
      const frame = event.senderFrame;
      if (!current || !window || window.isDestroyed() || event.sender !== window.webContents || !frame || frame !== event.sender.mainFrame || originOf(frame.url) !== serviceOrigin) throw new Error('Not allowed.');
      return run(current, ...args);
    });
    // The page changed it itself: nothing to tell it. Settings is told here too, because a choice that cannot be saved still applies.
    handlePage('appearance', (_current, value) => this.appearance.set(value).finally(() => this.settings.changed()));
    // Asked by the preload script before the page's first script, so it answers at once (sendSync) and by the same check.
    ipcMain.on('opendoc:appearance-start', (event, stored) => {
      const window = this.current?.window?.window;
      const frame = event.senderFrame;
      event.returnValue = window && !window.isDestroyed() && event.sender === window.webContents && frame && frame === event.sender.mainFrame && originOf(frame.url) === serviceOrigin
        ? this.appearance.pageStarts(stored) : null;
    });
    handlePage('commands', (current, names) => { this.#setCommands(current, names); });
    handlePage('drafts-changed', current => current.window.drafts?.keep());
    // Asked by the preload script before the page's first script, as appearance-start is.
    ipcMain.on('opendoc:drafts-start', event => {
      const current = this.current;
      const window = current?.window?.window;
      const frame = event.senderFrame;
      event.returnValue = window && !window.isDestroyed() && event.sender === window.webContents && frame && frame === event.sender.mainFrame && originOf(frame.url) === serviceOrigin
        ? current.window.drafts?.take() ?? [] : [];
    });
    handlePage('open-settings', () => this.settings.show());
    const notify = createNotifier({
      Notification, config: this.config, focused: () => BrowserWindow.getAllWindows().some(window => window.isFocused()),
      // A notification can be clicked after another workspace was opened: its document is not the one of that name here.
      open: (documentId, root) => { this.#focus(); if (documentId && this.current?.root === root) this.#toPage(this.current, 'opendoc:open-document', documentId); },
    });
    handlePage('notify', (current, notice) => notify(notice, current.root));
    registerAgentCalls(handlePage, { aiApps: this.aiApps, commandLine: this.commandLine, ask: options => ask('showMessageBox', this.#parent(), options), showAiApps: () => this.#showAiApps() });
    handlePage('show-in-folder', async (current, path) => {
      const real = await outputFile(current.root, path);
      if (!real) { console.warn('[show-in-folder] refused a path that is not a file inside output of the open workspace'); return { ok: false }; }
      shell.showItemInFolder(real);
      return { ok: true };
    });
    handlePage('print-file', async (current, path) => {
      const real = await printablePdf(current.root, path);
      if (!real) { console.warn('[print] refused a path that is not a PDF inside output of the open workspace'); return 'refused'; }
      return asked(printFile(real, current.window.window));
    });
  }

  /** A second launch of the app: show the window that is already open. */
  secondInstance() { this.#focus(); }
}
