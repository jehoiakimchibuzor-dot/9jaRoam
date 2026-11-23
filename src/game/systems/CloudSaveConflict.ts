/**
 * Pure conflict rules for cloud saves. No Firebase or DOM dependencies so the
 * ordering policy can be unit tested independently of the network layer.
 */

/** Allow this much client clock drift before treating a timestamp as bogus. */
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

export function isValidSavedAt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export interface SaveCandidate {
  savedAt: number;
  json: string;
}

export type CloudLoadDecision = 'apply-cloud' | 'keep-local' | 'reject-cloud';

/**
 * Decide which copy wins when a profile attaches. A future-dated cloud save is
 * rejected outright: another device's skewed clock must not roll progress back.
 */
export function decideCloudLoad(
  cloud: SaveCandidate | null,
  localSavedAt: number,
  now: number
): CloudLoadDecision {
  if (
    !cloud ||
    !isValidSavedAt(cloud.savedAt) ||
    typeof cloud.json !== 'string' ||
    cloud.json.length === 0
  ) {
    return 'keep-local';
  }
  if (cloud.savedAt > now + CLOCK_SKEW_TOLERANCE_MS) return 'reject-cloud';
  if (!isValidSavedAt(localSavedAt) || localSavedAt <= 0) return 'apply-cloud';
  return cloud.savedAt > localSavedAt ? 'apply-cloud' : 'keep-local';
}

export type CloudWriteDecision = 'write' | 'skip' | 'reject-local';

/**
 * Never upload a save that is older than the copy we know is in the cloud, and
 * never upload a future-dated save that the server rules would reject anyway.
 */
export function decideCloudWrite(
  localSavedAt: number,
  knownCloudSavedAt: number | null,
  now: number
): CloudWriteDecision {
  if (!isValidSavedAt(localSavedAt) || localSavedAt <= 0) return 'skip';
  if (localSavedAt > now + CLOCK_SKEW_TOLERANCE_MS) return 'reject-local';
  if (isValidSavedAt(knownCloudSavedAt) && localSavedAt <= (knownCloudSavedAt as number)) {
    return 'skip';
  }
  return 'write';
}

/** Keep cloud writes strictly increasing, even for two saves in one millisecond. */
export function nextCloudSavedAt(
  localSavedAt: number,
  lastWrittenSavedAt: number,
  now: number
): number {
  return Math.max(localSavedAt, now, lastWrittenSavedAt + 1);
}
