// "Report is ready": the page says what happened (src/app/workWatch.ts), this decides whether the system is told. Nothing
// is shown while a window of the app has the focus, or with `notifications` false in config.json. No Electron import.

/** `notifications` in config.json: false turns them off; absent means on. */
export const notificationsOn = async config => (await config.read()).notifications !== false;

const titleLimit = 200;
const bodyLimit = 300;
const documentId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** What the page sent, checked: plain strings of a sensible length, and a document ID or none. Null when it is not that. */
export function readNotice(value) {
  const { title, body, documentId: id } = value ?? {};
  if (typeof title !== 'string' || !title.trim() || title.length > titleLimit || typeof body !== 'string' || body.length > bodyLimit) return null;
  if (id !== undefined && (typeof id !== 'string' || id.length > 200 || !documentId.test(id))) return null;
  return { title, body, documentId: id };
}

/**
 * @param options.Notification Electron's
 * @param options.focused () => whether any window of the app has the focus
 * @param options.open (documentId | undefined, place) => bring the window forward, and the document with it
 * The returned call takes the notice and the place it is about (the workspace's folder), which the click hands back.
 */
export function createNotifier({ Notification, config, focused, open, log = line => console.log(`[notifications] ${line}`) }) {
  // One a document of a workspace: a newer one takes its place. Kept here, or a click would find the object already collected.
  const shown = new Map();
  let complained = false;
  const complain = why => { if (!complained) { complained = true; log(`not shown: ${why}`); } };

  return async function notify(value, place = '') {
    const notice = readNotice(value);
    if (!notice) return false;
    try {
      if (focused() || !(await notificationsOn(config))) return false;
      if (!Notification.isSupported()) { complain('this system has no notifications'); return false; }
      const key = `${place}\0${notice.documentId ?? ''}`;
      shown.get(key)?.close();
      const notification = new Notification({ title: notice.title, body: notice.body });
      shown.set(key, notification);
      notification.on('click', () => { shown.delete(key); open(notice.documentId, place); });
      notification.on('failed', (_event, error) => complain(error));
      notification.show();
      return true;
    } catch (error) {
      complain(error.message);
      return false;
    }
  };
}
