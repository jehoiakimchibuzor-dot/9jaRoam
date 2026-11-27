import test from 'node:test';
import assert from 'node:assert/strict';
import { PauseReasonSet } from '../src/game/systems/PauseReasons.ts';

test('pause reasons combine and ignore repeated updates', () => {
  const pauses = new PauseReasonSet();
  assert.equal(pauses.paused, false);

  assert.equal(pauses.set('manual', true), true);
  assert.equal(pauses.set('manual', true), false);
  assert.equal(pauses.paused, true);

  assert.equal(pauses.set('portrait-rotate', true), true);
  assert.deepEqual(pauses.snapshot(), ['manual', 'portrait-rotate']);

  // Closing one overlay must not resume the world while another is open.
  assert.equal(pauses.set('manual', false), true);
  assert.equal(pauses.paused, true);
  assert.equal(pauses.has('manual'), false);

  assert.equal(pauses.set('portrait-rotate', false), true);
  assert.equal(pauses.paused, false);
  assert.equal(pauses.set('portrait-rotate', false), false);
  assert.deepEqual(pauses.snapshot(), []);
});

test('settings and dialogue reasons survive unrelated reason changes', () => {
  const pauses = new PauseReasonSet();
  pauses.set('settings', true);
  pauses.set('dialogue', true);
  pauses.set('wardrobe', true);

  pauses.set('settings', false);
  assert.equal(pauses.paused, true);
  assert.deepEqual(pauses.snapshot(), ['dialogue', 'wardrobe']);

  pauses.set('dialogue', false);
  pauses.set('wardrobe', false);
  assert.equal(pauses.paused, false);
});

test('webgl context loss is idempotent and never clears an unrelated pause', () => {
  const pauses = new PauseReasonSet();
  pauses.set('manual', true);

  assert.equal(pauses.set('webgl-context-lost', true), true);
  assert.equal(pauses.set('webgl-context-lost', true), false);
  assert.equal(pauses.has('webgl-context-lost'), true);
  assert.deepEqual(pauses.snapshot(), ['manual', 'webgl-context-lost']);

  // Restoration clears only the graphics reason; the player's own pause and
  // every other overlay reason must stay in force.
  assert.equal(pauses.set('webgl-context-lost', false), true);
  assert.equal(pauses.paused, true);
  assert.equal(pauses.has('manual'), true);
  assert.equal(pauses.has('webgl-context-lost'), false);
  assert.equal(pauses.set('webgl-context-lost', false), false);

  pauses.set('manual', false);
  assert.equal(pauses.paused, false);
});
