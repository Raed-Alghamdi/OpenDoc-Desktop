// Is something else running on this workspace: another copy of the app, or the browser edition's service? Asked before a
// workspace is opened and before a backup is put back into it, so both refuse in the same words.
import { inspectDesktopRecord } from '../desktop-record.mjs';
import { inspectService } from '../service-session.mjs';

/** `{ code, message }` when the workspace is in use, else null. */
export async function inUseProblem(root) {
  const owner = await inspectDesktopRecord(root);
  if (owner.state === 'live') return { code: 'open-elsewhere', message: `This workspace is already open in another copy of OpenDoc Desktop (process ${owner.record.pid}). Close it there first.` };
  const service = await inspectService(root);
  if (service.state === 'running') return { code: 'service-running', message: `OpenDoc is already running for this workspace in a browser (process ${service.pid}, ${service.origin}). Stop it before opening the workspace here.` };
  if (service.state !== 'none') return { code: 'service-unclear', message: service.state === 'finishing' ? 'OpenDoc is still finishing its previous session for this workspace. Wait a moment, then try again.' : service.message };
  return null;
}
