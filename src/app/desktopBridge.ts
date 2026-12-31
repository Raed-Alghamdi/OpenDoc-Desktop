export type HostState = 'restarting' | 'running' | 'failed';

/** An agent the app can start in a terminal; `connected` is whether the app has set OpenDoc up in it. */
export interface AgentApp { id: 'claude' | 'codex'; name: string; connected: boolean }

/** What the desktop app's preload script offers the page. It exists only inside the app; the browser edition has none. */
export interface DesktopBridge {
  onChange(listener: () => void): () => void;
  onHostState?(listener: (event: { state: HostState }) => void): () => void;
  /** A command from the app's menu. */
  onCommand?(listener: (event: { command: string }) => void): () => void;
  /** What session storage holds of unsaved text edits, a correction the page could not take in, unsent comments, new wordings of saved ones or the brief changed: the app keeps a copy that survives the window. */
  draftsChanged?(): Promise<void>;
  /** Tells the app's menu which commands the page can carry out now. */
  setCommands?(names: string[]): Promise<void>;
  /** The app-wide light, dark or system choice: the page's change, and one made elsewhere in the app. */
  setAppearance?(value: 'system' | 'light' | 'dark'): Promise<void>;
  onAppearance?(listener: (event: { value: string }) => void): () => void;
  /** The agents that can be started in a terminal here; none in a read-only workspace. */
  agentApps?(): Promise<AgentApp[]>;
  /** Starts the agent on the prompt. Only answers to a real click or key press. */
  sendToAgent?(request: { app: AgentApp['id']; prompt: string }): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Opens the app's Settings window. */
  openSettings?(): Promise<void>;
  /** Opens the app's "Connect AI Apps" window. */
  connectAiApps?(): Promise<void>;
  /** Shows a system notification, unless a window of the app has the focus or notifications are off. */
  notify?(notice: { title: string; body: string; documentId?: string }): Promise<void>;
  /** A notification was clicked. */
  onOpenDocument?(listener: (event: { documentId: string }) => void): () => void;
  /** Selects a file saved in the workspace's output folder in the system file manager. */
  showInFolder?(path: string): Promise<void> | void;
  /**
   * Prints a PDF saved in the workspace's output folder. 'manual': the file is open and waits for its own print button.
   */
  printFile?(path: string): Promise<'printed' | 'canceled' | 'manual' | 'refused'>;
}

export function desktopBridge(scope: object = window): DesktopBridge | undefined {
  return (scope as { opendocDesktop?: DesktopBridge }).opendocDesktop;
}

/** Short, non-blocking notices for the states in which the service is not answering. */
export const hostStateMessage: Record<Exclude<HostState, 'running'>, string> = {
  restarting: 'Reconnecting to OpenDoc. Your unsaved text stays here until it is back.',
  failed: 'OpenDoc stopped.',
};

/** Subscribes to the bridge and returns the function that unsubscribes. Unknown states are ignored. */
export function connectDesktop(bridge: DesktopBridge, handlers: { change(): void; hostState(state: HostState): void }) {
  const stopChange = bridge.onChange(() => handlers.change());
  const stopState = bridge.onHostState?.(event => {
    if (event?.state === 'restarting' || event?.state === 'running' || event?.state === 'failed') handlers.hostState(event.state);
  });
  return () => { stopChange(); stopState?.(); };
}
