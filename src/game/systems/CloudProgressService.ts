import { get, initRealtimeDatabase, ref, remove, set } from './firebase';
import { isCloudSaveEnvelope, type CloudSaveEnvelope } from './CloudSaveTypes';

export type { CloudSaveEnvelope } from './CloudSaveTypes';
export { isCloudSaveEnvelope } from './CloudSaveTypes';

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

export async function readCloudSave(uid: string, timeoutMs = 3000): Promise<CloudSaveEnvelope | null> {
  if (!uid) return null;
  try {
    const db = await withTimeout(initRealtimeDatabase(), timeoutMs);
    const snapshot: any = await withTimeout(get(ref(db, `saves/${uid}`)), timeoutMs);
    const value: unknown = snapshot?.val?.();
    return isCloudSaveEnvelope(value) ? value : null;
  } catch {
    // Cloud save is an enhancement; the local scoped save remains authoritative
    // when Firebase is unavailable.
    return null;
  }
}

export async function writeCloudSave(uid: string, json: string, savedAt = Date.now()): Promise<void> {
  if (!uid) return;
  const db = await initRealtimeDatabase();
  const envelope: CloudSaveEnvelope = { version: 1, savedAt, json };
  await set(ref(db, `saves/${uid}`), envelope);
}

export async function deleteCloudUserData(uid: string): Promise<void> {
  if (!uid) return;
  const db = await initRealtimeDatabase();
  await Promise.all(
    ['profiles', 'saves', 'players', 'presence'].map((root) => remove(ref(db, `${root}/${uid}`)))
  );
}
