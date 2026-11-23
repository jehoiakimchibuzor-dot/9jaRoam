import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBodyMetrics } from '../src/game/entities/CharacterAnatomy.ts';
import { buildCharacterGeometry } from '../src/game/entities/CharacterGeometry.ts';
import {
  DEFAULT_CHARACTER_FEATURES,
  isPlayerAppearance,
  normalizePlayerAppearance
} from '../src/game/entities/PlayerAppearance.ts';

const parts = {
  skin: 0x8a5a3a,
  shirt: 0x176b4a,
  pants: 0x292d35,
  shoes: 0xe7e3d8,
  accent: 0xf2f0e6,
  hair: 0x14100d
};

test('female metrics are visibly distinct from male metrics', () => {
  const male = computeBodyMetrics({ gender: 'male', bodyType: 'athletic' });
  const female = computeBodyMetrics({ gender: 'female', bodyType: 'average' });
  assert.ok(female.shoulderX < male.shoulderX, 'female shoulders are narrower');
  assert.ok(female.waistR < male.waistR, 'female waist is narrower');
  assert.ok(female.pelvisR > male.pelvisR, 'female pelvis is wider');
  assert.ok(female.hipX > male.hipX, 'female hips are wider');
  assert.ok(female.armScale < male.armScale, 'female arms are slimmer');
  assert.ok(female.hipX / female.shoulderX > male.hipX / male.shoulderX,
    'female hip-to-shoulder ratio reads feminine');
});

test('body geometry is skinned with valid weights and indices', () => {
  const metrics = computeBodyMetrics({ gender: 'female', bodyType: 'average' });
  const geometry = buildCharacterGeometry(metrics, parts, {
    outfit: 'graphic-tee',
    hairStyle: 'bob',
    bottoms: 'long'
  });
  const position = geometry.getAttribute('position');
  const skinIndex = geometry.getAttribute('skinIndex');
  const skinWeight = geometry.getAttribute('skinWeight');
  const normal = geometry.getAttribute('normal');
  assert.ok(position.count > 700, 'body has enough rings to bend smoothly');
  assert.equal(skinIndex.count, position.count);
  assert.equal(skinWeight.count, position.count);
  for (let i = 0; i < position.count; i += 1) {
    assert.ok(skinIndex.getX(i) <= 12 && skinIndex.getY(i) <= 12);
    assert.ok(Math.abs(skinWeight.getX(i) + skinWeight.getY(i) - 1) < 0.001);
    assert.ok(Number.isFinite(normal.getX(i)) && Number.isFinite(normal.getY(i)));
  }
  geometry.dispose();
});

test('old appearances survive normalization and new hair styles validate', () => {
  const oldSave = {
    bodyType: 'athletic',
    outfit: 'graphic-tee',
    shirtColor: 0x176b4a,
    pantsColor: 0x292d35,
    bottoms: 'long',
    footwear: 'sneakers',
    shoesColor: 0xe7e3d8,
    skinTone: 0x8a5a3a,
    headwear: 'none',
    hairStyle: 'fade',
    facialHair: 'clean',
    glasses: false
  };
  assert.equal(isPlayerAppearance(oldSave), true, 'legacy saves stay loadable');
  const normalized = normalizePlayerAppearance(oldSave);
  assert.equal(normalized.gender, 'male');
  assert.deepEqual(normalized.features, DEFAULT_CHARACTER_FEATURES);

  for (const hairStyle of ['bob', 'long', 'ponytail']) {
    assert.equal(isPlayerAppearance({ ...oldSave, gender: 'female', hairStyle }), true);
    assert.equal(normalizePlayerAppearance({ ...oldSave, gender: 'female', hairStyle }).gender, 'female');
  }
  assert.equal(isPlayerAppearance({ ...oldSave, gender: 'alien' }), false);
});
