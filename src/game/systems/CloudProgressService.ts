import { get, initRealtimeDatabase, ref, remove, runTransaction, set } from './firebase.ts';
import { isCloudSaveEnvelope, type CloudSaveEnvelope } from './CloudSaveTypes.ts';

export type { CloudSaveEnvelope } from './CloudSaveTypes.ts';
export { isCloudSaveEnvelope } from './CloudSaveTypes.ts';

export type CloudWriteResult = 'written' | 'superseded' | 'unavailable';

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Cloud request timed out')), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Read failures are propagated so the caller can disable cloud writes. Treating
 * "Firebase is down" as "no cloud save exists" is how stale local progress used
 * to overwrite a newer save on another device.
 */
export async function readCloudSave(uid: string, timeoutMs = 3000): Promise<CloudSaveEnvelope | null> {
  if (!uid) return null;
  const db = await withTimeout(initRealtimeDatabase(), timeoutMs);
  const snapshot: any = await withTimeout(get(ref(db, `saves/${uid}`)), timeoutMs);
  const value: unknown = snapshot?.val?.();
  return isCloudSaveEnvelope(value) ? value : null;
}

/**
 * Compare-and-set: a device that read stale progress cannot clobber a newer
 * cloud save. The server also enforces strictly increasing timestamps in the
 * database rules, so this is a race guard rather than the only line of defence.
 */
export async function writeCloudSave(
  uid: string,
  json: string,
  savedAt = Date.now()
): Promise<CloudWriteResult> {
  if (!uid) return 'unavailable';
  const db = await initRealtimeDatabase();
  if (typeof runTransaction !== 'function') {
    // Older CDN bundle without runTransaction: keep the previous behaviour.
    await set(ref(db, `saves/${uid}`), { version: 1, savedAt, json });
    return 'written';
  }

  const result = await runTransaction(ref(db, `saves/${uid}`), (current: unknown) => {
    if (isCloudSaveEnvelope(current) && current.savedAt >= savedAt) return undefined;
    return { version: 1, savedAt, json };
  });
  return result?.committed ? 'written' : 'superseded';
}

export async function deleteCloudUserData(uid: string): Promise<void> {
  if (!uid) return;
  const db = await initRealtimeDatabase();
  await Promise.all(
    ['profiles', 'saves', 'players', 'presence'].map((root) => remove(ref(db, `${root}/${uid}`)))
  );
}
