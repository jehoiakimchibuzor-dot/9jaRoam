export const LEGACY_PROGRESS_SAVE_KEY = '9ja-roam.progress.v1';
export const LEGACY_BANK_BALANCE_KEY = '9ja-roam.bank-balance';
export const SAVE_SCOPE_MIGRATED_KEY = '9ja-roam.save-scope-migrated.v1';

const PROGRESS_KEY_PREFIX = '9ja-roam.progress.v1.user.';
const BANK_KEY_PREFIX = '9ja-roam.bank-balance.user.';

export interface SaveKeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LegacyMigrationResult {
  migrated: boolean;
  progress: boolean;
  bank: boolean;
}

function scope(userId: string): string {
  return userId.length > 0 ? encodeURIComponent(userId) : 'guest';
}

export function progressSaveKey(userId: string): string {
  return `${PROGRESS_KEY_PREFIX}${scope(userId)}`;
}

export function bankBalanceKey(userId: string): string {
  return `${BANK_KEY_PREFIX}${scope(userId)}`;
}

/**
 * Move the original device-wide saves into the first profile that revisits
 * after save scoping. Existing per-user saves always win, and the marker keeps
 * later accounts from inheriting the same legacy progress.
 */
export function migrateLegacySaveKeys(
  storage: SaveKeyStorage,
  userId: string
): LegacyMigrationResult {
  const empty: LegacyMigrationResult = { migrated: false, progress: false, bank: false };
  if (!userId) return empty;
  if (storage.getItem(SAVE_SCOPE_MIGRATED_KEY) === '1') return empty;

  const result: LegacyMigrationResult = { ...empty };
  const legacyProgress = storage.getItem(LEGACY_PROGRESS_SAVE_KEY);
  if (legacyProgress !== null) {
    const scoped = progressSaveKey(userId);
    if (storage.getItem(scoped) === null) {
      storage.setItem(scoped, legacyProgress);
      result.progress = true;
    }
  }

  const legacyBank = storage.getItem(LEGACY_BANK_BALANCE_KEY);
  if (legacyBank !== null) {
    const scoped = bankBalanceKey(userId);
    if (storage.getItem(scoped) === null) {
      storage.setItem(scoped, legacyBank);
      result.bank = true;
    }
  }

  storage.setItem(SAVE_SCOPE_MIGRATED_KEY, '1');
  storage.removeItem(LEGACY_PROGRESS_SAVE_KEY);
  storage.removeItem(LEGACY_BANK_BALANCE_KEY);
  result.migrated = result.progress || result.bank;
  return result;
}
