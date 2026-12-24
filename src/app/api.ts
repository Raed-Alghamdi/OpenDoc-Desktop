let session: Promise<string> | undefined;

export class ApiError extends Error {
  /** `details` is the whole error answer, for a refusal that says more than its message. */
  constructor(message: string, public status: number, public details?: Record<string, unknown>) { super(message); }
}

const unreachable = 'OpenDoc can’t reach the local server.';

/** The local server could not be reached or did not answer in time. Status 0: no response arrived. */
export class ConnectionError extends ApiError {
  constructor(public reason: 'unreachable' | 'timeout', write = false) {
    super(reason === 'timeout' ? 'The local OpenDoc server took too long to answer. Try again.'
      : write ? `${unreachable} Try again once it reconnects.` : `${unreachable} It reconnects automatically when the server is running again.`, 0);
  }
}

/**
 * Browsers report an unreachable server as a bare `TypeError: Failed to fetch` and a deadline as a
 * `TimeoutError`. Name the problem and the recovery instead; caller aborts and server answers pass through.
 */
export function connectionFailure(error: unknown, write = false): unknown {
  if (error instanceof ApiError) return error;
  if (error instanceof DOMException && error.name === 'TimeoutError') return new ConnectionError('timeout', write);
  if (error instanceof TypeError) return new ConnectionError('unreachable', write);
  return error;
}

/** A failure's message. When the server is unreachable, `kept` says what stays in the browser, such as an unsaved draft. */
export function failureMessage(error: unknown, kept: string) {
  if (error instanceof ConnectionError && error.reason === 'unreachable') return `${unreachable} ${kept}`;
  return error instanceof Error ? error.message : String(error);
}

function sessionToken() {
  session ??= fetch('/api/session', { signal: AbortSignal.timeout(10_000) })
    .then(async (response) => {
      if (!response.ok) throw new Error('Could not reconnect to the local workspace. Try again.');
      const value = await response.json();
      if (typeof value.token !== 'string') throw new Error('The local session is unavailable. Reload OpenDoc.');
      return value.token as string;
    })
    .catch((error) => { session = undefined; throw error; });
  return session;
}

export async function request(path: string, init?: RequestInit) {
  const write = Boolean(init?.method && !['GET', 'HEAD'].includes(init.method.toUpperCase()));
  try { return await send(path, write, init); }
  catch (error) { throw connectionFailure(error, write); }
}

async function send(path: string, write: boolean, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  // Reads must stop waiting even when callers supply their own unmount signal.
  if (!write) {
    const deadline = AbortSignal.timeout(60_000);
    init = { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline };
  }
  if (write) {
    headers.set('X-OpenDoc-Token', await sessionToken());
    if (!(init?.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  }
  let response = await fetch(path, { ...init, headers });
  // A local server restart changes its session. Retry only a rejected write.
  if (write && response.status === 403 && !init?.signal?.aborted) {
    session = undefined;
    headers.set('X-OpenDoc-Token', await sessionToken());
    response = await fetch(path, { ...init, headers });
  }
  if (!response.ok) {
    const value = await response.json().catch(() => ({}));
    throw new ApiError(value.error ?? 'OpenDoc could not complete that request. Try again.', response.status, value);
  }
  return response;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json();
}

/* Design packs. Export and install are JSON; inspect uploads the chosen file as multipart and runs no pack code. */
export type PackItemInfo = { kind: 'theme' | 'template'; id: string; selected: boolean };
export type PackExportInput = { themes: string[]; templates: string[]; id?: string; name?: string; version?: string; author?: string; license?: string };
export type PackExportResult = { file: string; relativeFile?: string; sha256: string; items: PackItemInfo[]; previews: string[] };
export type PackInspection = {
  stagedId: string;
  manifest: { id: string; name: string; version: string; opendocVersion: string; author?: string; license?: string };
  items: PackItemInfo[];
  files: { path: string; bytes: number; sha256: string }[];
  sha256: string;
  compatibility: { compatible: boolean; requiredVersion: string; currentVersion: string };
  conflicts: string[];
  added: string[];
  reused: string[];
  previews: string[];
  trust: string;
};
export type PackInstallResult = {
  installed: { kind: 'theme' | 'template'; id: string; selected: boolean }[];
  files?: string[];
  alreadyInstalled?: boolean;
  verification?: unknown;
  visualReview?: string;
};

export const exportPack = (input: PackExportInput) => api<PackExportResult>('/api/packs/export', { method: 'POST', body: JSON.stringify(input) });
export function inspectPack(file: Blob, name: string) {
  const form = new FormData();
  form.set('file', file, name);
  return api<PackInspection>('/api/packs/inspect', { method: 'POST', body: form });
}
/** Frees an inspected pack's place on the server (the app's own staging). It answers `removed: false` for one that is already gone. */
export const discardStagedPack = (stagedId: string) => api<{ removed: boolean }>(`/api/packs/staged/${encodeURIComponent(stagedId)}`, { method: 'DELETE' });
export const installPack = (stagedId: string) => api<PackInstallResult>('/api/packs/install', { method: 'POST', body: JSON.stringify({ stagedId, trust: true }) });
