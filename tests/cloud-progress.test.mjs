import test from 'node:test';
import assert from 'node:assert/strict';
import { isCloudSaveEnvelope } from '../src/game/systems/CloudSaveTypes.ts';

test('cloud save envelope validation accepts only complete saves', () => {
  assert.equal(isCloudSaveEnvelope({ version: 1, savedAt: 123, json: '{}' }), true);
  assert.equal(isCloudSaveEnvelope({ version: 2, savedAt: 123, json: '{}' }), false);
  assert.equal(isCloudSaveEnvelope({ version: 1, savedAt: NaN, json: '{}' }), false);
  assert.equal(isCloudSaveEnvelope({ version: 1, savedAt: 123, json: '' }), false);
  assert.equal(isCloudSaveEnvelope(null), false);
});
