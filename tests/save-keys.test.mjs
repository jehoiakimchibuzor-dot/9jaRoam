import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAVE_SCOPE_MIGRATED_KEY,
  bankBalanceKey,
  migrateLegacySaveKeys,
  progressSaveKey
} from '../src/game/systems/SaveKeys.ts';

class MemoryStorage {
  constructor(entries = {}) {
    this.entries = new Map(Object.entries(entries));
  }
  getItem(key) {
    return this.entries.has(key) ? this.entries.get(key) : null;
  }
  setItem(key, value) {
    this.entries.set(key, String(value));
  }
  removeItem(key) {
    this.entries.delete(key);
  }
}

test('save keys are scoped and encoded per user', () => {
  assert.equal(progressSaveKey('abc/123'), '9ja-roam.progress.v1.user.abc%2F123');
  assert.equal(bankBalanceKey('abc/123'), '9ja-roam.bank-balance.user.abc%2F123');
  assert.notEqual(progressSaveKey('user-a'), progressSaveKey('user-b'));
});

test('legacy saves migrate once to the first user', () => {
  const storage = new MemoryStorage({
    '9ja-roam.progress.v1': '{"version":1}',
    '9ja-roam.bank-balance': '1234'
  });

  const first = migrateLegacySaveKeys(storage, 'first-user');
  assert.deepEqual(first, { migrated: true, progress: true, bank: true });
  assert.equal(storage.getItem(progressSaveKey('first-user')), '{"version":1}');
  assert.equal(storage.getItem(bankBalanceKey('first-user')), '1234');
  assert.equal(storage.getItem('9ja-roam.progress.v1'), null);
  assert.equal(storage.getItem(SAVE_SCOPE_MIGRATED_KEY), '1');

  const second = migrateLegacySaveKeys(storage, 'second-user');
  assert.deepEqual(second, { migrated: false, progress: false, bank: false });
  assert.equal(storage.getItem(progressSaveKey('second-user')), null);
});

test('existing per-user saves are not overwritten by migration', () => {
  const storage = new MemoryStorage({
    '9ja-roam.progress.v1': 'legacy',
    '9ja-roam.bank-balance': '99',
    [progressSaveKey('user-a')]: 'current-progress',
    [bankBalanceKey('user-a')]: '500'
  });

  const result = migrateLegacySaveKeys(storage, 'user-a');
  assert.equal(result.migrated, false);
  assert.equal(storage.getItem(progressSaveKey('user-a')), 'current-progress');
  assert.equal(storage.getItem(bankBalanceKey('user-a')), '500');
});
