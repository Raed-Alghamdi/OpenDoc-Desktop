// Preload for every app window. It gives the app's own pages (app://shell) a small set of calls to the main
// process, and gives the OpenDoc workspace page (app://opendoc, its top frame only) ways to hear from the shell (the
// service's changes, the service host's state, a design pack the user opened outside the page, a command from the menu)
// and a few calls (the commands the page offers, light or dark, files it saved, the user's agent, notices). The main process checks the
// caller's address again on every call, and sends the events to that frame only while it is at app://opendoc.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'app:' && location.host === 'shell') {
  const call = channel => (...args) => ipcRenderer.invoke(`shell:${channel}`, ...args);
  contextBridge.exposeInMainWorld('opendocShell', {
    recent: call('recent'),
    openDialog: call('open-dialog'),
    createDialog: call('create-dialog'),
    open: call('open'),
    // Its answer comes as an event, after those of onCreating: the answer to a call can arrive before events that were sent earlier.
    create: path => new Promise((accept, refuse) => {
      ipcRenderer.once('shell:created', (_event, answer) => accept(answer));
      ipcRenderer.invoke('shell:create', path).catch(refuse);
    }),
    cancelCreate: call('cancel-create'),
    suggestFolder: call('suggest-folder'),
    changeFolder: call('change-folder'),
    // How far the workspace being created is: { stage, path }, or null when that is over.
    onCreating: listener => { ipcRenderer.on('shell:creating', (_event, state) => listener(state)); },
    // A design pack was opened while this window is up: its name.
    onPack: listener => { ipcRenderer.on('shell:pack', (_event, name) => listener(String(name))); },
    forget: call('forget'),
    clearLock: call('clear-lock'),
    stopService: call('stop-service'),
    showLog: call('show-log'),
    reportProblem: call('report-problem'),
    retry: call('retry'),
    picker: call('picker'),
    crashInfo: call('crash-info'),
    openingInfo: call('opening-info'),
    openingOther: call('opening-other'),
    statusInfo: call('status-info'),
    cancelStatus: call('status-cancel'),
    resultInfo: call('result-info'),
    resultAction: call('result-action'),
    copyPrompt: call('copy-prompt'),
    backups: call('backups'),
    revealBackup: call('backup-reveal'),
    deleteBackup: call('backup-delete'),
    restoreBackup: call('backup-restore'),
    restoreState: call('backup-restore-state'),
    pendingPack: call('pending-pack'),
    aiAppsOverview: call('ai-apps-overview'),
    aiAppsApp: call('ai-apps-app'),
    aiAppsCopy: call('ai-apps-copy'),
    aiAppsConnect: call('ai-apps-connect'),
    aiAppsDisconnect: call('ai-apps-disconnect'),
    aiAppsClose: call('ai-apps-close'),
    settings: call('settings'),
    settingsChange: call('settings-change'),
    settingsChooseWorkspace: call('settings-choose-workspace'),
    settingsAiApps: call('settings-ai-apps'),
    settingsManageAiApps: call('settings-manage-ai-apps'),
    settingsCommand: call('settings-command'),
    settingsRepairCommand: call('settings-repair-command'),
    settingsCheckUpdates: call('settings-check-updates'),
    settingsRestartToUpdate: call('settings-restart-to-update'),
    settingsOpenRelease: call('settings-open-release'),
    settingsShowBackups: call('settings-show-backups'),
    // Something a row shows has changed elsewhere: the page reads again. Returns the function that stops listening.
    onSettingsChanged: listener => {
      const handler = () => listener();
      ipcRenderer.on('shell:settings-changed', handler);
      return () => { ipcRenderer.removeListener('shell:settings-changed', handler); };
    },
  });
}

if (location.protocol === 'app:' && location.host === 'opendoc' && window.top === window) {
  // The app-wide light or dark choice goes into the page's own storage before its first script reads it, so it never paints
  // in another one. Without an answer (null), the stored choice stays as it is.
  try {
    const chosen = ipcRenderer.sendSync('opendoc:appearance-start', localStorage.getItem('opendoc-appearance'));
    if (chosen) localStorage.setItem('opendoc-appearance', chosen);
  } catch { /* Without storage the page follows the system, which the app's choice sets. */ }

  // What was typed and not saved or sent when the last window went away (drafts.mjs) goes back where the page looks for it.
  try {
    for (const [key, value] of ipcRenderer.sendSync('opendoc:drafts-start')) {
      if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
    }
  } catch { /* Without storage there is nowhere to put them; the copy on disk stays. */ }

  // Each returns the function that stops listening. The listener is called with no arguments (change) or { state }.
  const subscribe = (channel, deliver) => listener => {
    if (typeof listener !== 'function') throw new TypeError('A listener must be a function.');
    const handler = (_event, value) => deliver(listener, value);
    ipcRenderer.on(channel, handler);
    return () => { ipcRenderer.removeListener(channel, handler); };
  };

  // A pack can arrive before the page has a listener (the page subscribes once it has started): the newest one waits here, and goes
  // to the first listener that subscribes. A pack that arrives while someone listens goes to every listener.
  const packListeners = new Set();
  let waitingPack = null;
  const validPack = file => file && typeof file.name === 'string' && file.bytes instanceof Uint8Array;
  ipcRenderer.on('opendoc:import-pack', (_event, file) => {
    if (!validPack(file)) return;
    if (packListeners.size === 0) { waitingPack = file; return; }
    for (const listener of [...packListeners]) listener({ name: file.name, bytes: file.bytes });
  });
  const onImportPack = listener => {
    if (typeof listener !== 'function') throw new TypeError('A listener must be a function.');
    packListeners.add(listener);
    if (waitingPack) {
      const file = waitingPack;
      waitingPack = null;
      queueMicrotask(() => { if (packListeners.has(listener)) listener({ name: file.name, bytes: file.bytes }); else waitingPack = file; });
    }
    return () => { packListeners.delete(listener); };
  };
  // The main process refuses any path that is not a file inside the open workspace's output/packs. A refusal is not an error for the page.
  const showInFolder = path => ipcRenderer.invoke('opendoc:show-in-folder', String(path)).then(() => undefined, () => undefined);

  // The menu shows a command as available while the page offers it (src/app/pageCommands.ts).
  const setCommands = names => ipcRenderer.invoke('opendoc:commands', Array.isArray(names) ? names.map(String) : []).then(() => undefined, () => undefined);

  const setAppearance = value => ipcRenderer.invoke('opendoc:appearance', String(value)).then(() => undefined, () => undefined);
  // Starting an agent is for a person's own click or key press: the main process is not even asked otherwise.
  const agentApps = () => ipcRenderer.invoke('opendoc:agent-apps');
  const connectAiApps = () => ipcRenderer.invoke('opendoc:connect-ai-apps').then(() => undefined);
  const openSettings = () => ipcRenderer.invoke('opendoc:open-settings').then(() => undefined, () => undefined);
  const sendToAgent = request => (navigator.userActivation?.isActive
    ? ipcRenderer.invoke('opendoc:send-to-agent', { app: String(request?.app), prompt: typeof request?.prompt === 'string' ? request.prompt : '' })
    : Promise.resolve({ ok: false, message: 'Press the button again to send.' }));

  // What the page has to say while nobody is looking; the main process decides whether it is shown.
  const notify = notice => ipcRenderer.invoke('opendoc:notify', { title: notice?.title, body: notice?.body, documentId: notice?.documentId }).then(() => undefined, () => undefined);
  // The main process copies the page's unsaved words to disk.
  const draftsChanged = () => ipcRenderer.invoke('opendoc:drafts-changed').then(() => undefined, () => undefined);
  // Opens a PDF the app saved in the workspace's output folder, with the print dialog over it.
  const printFile = path => ipcRenderer.invoke('opendoc:print-file', String(path)).catch(() => 'refused');

  contextBridge.exposeInMainWorld('opendocDesktop', {
    setAppearance,
    onAppearance: subscribe('opendoc:appearance', (listener, value) => listener({ value: String(value) })),
    onChange: subscribe('opendoc:changed', listener => listener()),
    onCommand: subscribe('opendoc:command', (listener, command) => listener({ command: String(command) })),
    onHostState: subscribe('opendoc:host-state', (listener, state) => listener({ state: String(state) })),
    onImportPack,
    setCommands,
    showInFolder,
    agentApps,
    sendToAgent,
    connectAiApps,
    openSettings,
    notify,
    onOpenDocument: subscribe('opendoc:open-document', (listener, documentId) => listener({ documentId: String(documentId) })),
    printFile,
    draftsChanged,
  });
}
