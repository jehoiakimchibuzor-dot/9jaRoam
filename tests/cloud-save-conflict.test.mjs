import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOCK_SKEW_TOLERANCE_MS,
  decideCloudLoad,
  decideCloudWrite,
  isValidSavedAt,
  nextCloudSavedAt
} from '../src/game/systems/CloudSaveConflict.ts';

const NOW = 1_700_000_000_000;
const envelope = (savedAt, json = '{"version":1}') => ({ savedAt, json });

test('cloud load prefers the newer copy and tolerates a missing local save', () => {
  assert.equal(decideCloudLoad(envelope(NOW - 1000), NOW - 5000, NOW), 'apply-cloud');
  assert.equal(decideCloudLoad(envelope(NOW - 5000), NOW - 1000, NOW), 'keep-local');
  assert.equal(decideCloudLoad(envelope(NOW - 1000), 0, NOW), 'apply-cloud');
  assert.equal(decideCloudLoad(null, NOW - 1000, NOW), 'keep-local');
});

test('future-dated cloud saves are rejected instead of rolling progress back', () => {
  assert.equal(
    decideCloudLoad(envelope(NOW + CLOCK_SKEW_TOLERANCE_MS + 1), 0, NOW),
    'reject-cloud'
  );
  assert.equal(decideCloudLoad(envelope(NOW + 1000), 0, NOW), 'apply-cloud');
});

test('cloud writes skip stale local saves and future-dated local saves', () => {
  assert.equal(decideCloudWrite(NOW - 1000, NOW - 500, NOW), 'skip');
  assert.equal(decideCloudWrite(NOW - 1000, NOW - 1000, NOW), 'skip');
  assert.equal(decideCloudWrite(NOW - 500, NOW - 1000, NOW), 'write');
  assert.equal(decideCloudWrite(NOW + CLOCK_SKEW_TOLERANCE_MS + 1, null, NOW), 'reject-local');
  assert.equal(decideCloudWrite(0, null, NOW), 'skip');
});

test('cloud writes stay strictly increasing for same-millisecond saves', () => {
  assert.equal(nextCloudSavedAt(NOW - 5000, NOW - 1000, NOW - 5000), NOW - 999);
  assert.equal(nextCloudSavedAt(NOW - 1000, NOW - 1000, NOW - 1000), NOW - 999);
  assert.equal(nextCloudSavedAt(NOW + 1, NOW - 1000, NOW), NOW + 1);
});

test('timestamp validation rejects NaN, negative and string values', () => {
  assert.equal(isValidSavedAt(0), true);
  assert.equal(isValidSavedAt(NOW), true);
  assert.equal(isValidSavedAt(Number.NaN), false);
  assert.equal(isValidSavedAt(-1), false);
  assert.equal(isValidSavedAt('123'), false);
});
