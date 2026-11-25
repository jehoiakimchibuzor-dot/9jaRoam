import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  ProgressionSystem,
  WEAPON_PRICES,
  missionRewardFor,
  missionRatingMultiplier,
  occupationBonusFor
} from '../src/game/systems/ProgressionSystem.ts';

test('rewards and weapon prices stay in one place', () => {
  assert.equal(missionRewardFor(200, 'Thief'), 280);
  assert.equal(missionRewardFor(200, 'Mechanic'), 200);
  assert.equal(occupationBonusFor('Hustler'), 100);
  assert.equal(occupationBonusFor('Thief'), 0);
  assert.equal(WEAPON_PRICES.revolver, 650);
  assert.equal(WEAPON_PRICES.carbine, 1800);
});

test('mission payout keeps the existing reward weapon and ammo defaults', () => {
  const progression = new ProgressionSystem();
  const first = progression.nextMission();
  assert.equal(first?.id, 'market-run');
  assert.deepEqual(progression.payoutFor(first, 'Thief'), {
    reward: 280,
    rewardWeapon: undefined,
    rewardAmmo: 24
  });
  assert.deepEqual(progression.payoutFor(first, 'Mechanic'), {
    reward: 200,
    rewardWeapon: undefined,
    rewardAmmo: 24
  });

  assert.equal(progression.start(first.id), true);
  const result = progression.update({
    position: new THREE.Vector3(first.targetX, 0, first.targetZ),
    driving: false,
    wanted: 0,
    dt: 0
  });
  assert.equal(result.completed?.id, 'market-run');
  const weaponMission = progression.nextMission();
  assert.equal(weaponMission?.id, 'keke-boys');
  assert.deepEqual(progression.payoutFor(weaponMission, 'Thief'), {
    reward: 490,
    rewardWeapon: 'smg',
    rewardAmmo: 60
  });
});

test('mission state advances and survives a profile-shaped save round trip', () => {
  const progression = new ProgressionSystem();
  const first = progression.nextMission();
  assert.equal(first?.id, 'market-run');

  assert.equal(progression.start(first.id), true);
  assert.equal(progression.active?.id, 'market-run');
  assert.equal(progression.nextMission(), null);
  assert.equal(progression.start(first.id), false);

  const result = progression.update({
    position: new THREE.Vector3(first.targetX, 0, first.targetZ),
    driving: false,
    wanted: 0,
    dt: 0
  });
  assert.equal(result.completed?.id, 'market-run');
  assert.equal(progression.active, null);
  assert.equal(progression.nextMission()?.id, 'keke-boys');

  assert.deepEqual(progression.claimOccupationBonus('user-1', 'Hustler'), {
    changed: true,
    amount: 100
  });
  const snapshot = progression.snapshot();
  assert.deepEqual(snapshot.missions.completedIds, ['market-run']);
  assert.equal(snapshot.occupationBonusKey, 'user-1:Hustler');

  const restored = new ProgressionSystem();
  restored.restore({ ...snapshot, version: 1, savedAt: 1, money: 0 });
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.deepEqual(restored.claimOccupationBonus('user-1', 'Hustler'), {
    changed: false,
    amount: 0
  });
});

test('occupation bonus is one time per profile and occupation, and reset clears it', () => {
  const progression = new ProgressionSystem();
  assert.deepEqual(progression.claimOccupationBonus('user-1', 'Hustler'), {
    changed: true,
    amount: 100
  });
  assert.deepEqual(progression.claimOccupationBonus('user-1', 'Hustler'), {
    changed: false,
    amount: 0
  });
  assert.deepEqual(progression.claimOccupationBonus('user-2', 'Hustler'), {
    changed: true,
    amount: 100
  });
  // A non-bonus occupation still updates the key so switching back cannot pay twice.
  assert.deepEqual(progression.claimOccupationBonus('user-2', 'Thief'), {
    changed: true,
    amount: 0
  });

  progression.reset();
  assert.equal(progression.snapshot().occupationBonusKey, '');
  assert.equal(progression.nextMission()?.id, 'market-run');
  assert.deepEqual(progression.claimOccupationBonus('user-1', 'Hustler'), {
    changed: true,
    amount: 100
  });
});

test('story finale unlocks from an old save and only pays a rating multiplier when enabled', () => {
  const progression = new ProgressionSystem();
  const legacyStoryIds = [
    'market-run',
    'keke-boys',
    'school-delivery',
    'nepa-generator-run',
    'garage-job',
    'heat',
    'danfo-connection',
    'hospital-courier',
    'agege-trouble',
    'rail-connection',
    'garage-night-shift',
    'fagge-last-run'
  ];
  progression.restore({
    missions: { completedIds: legacyStoryIds, activeId: null },
    occupationBonusKey: ''
  });

  const finale = progression.nextMission();
  assert.equal(finale?.id, 'story-wambai-handoff');
  assert.deepEqual(progression.payoutFor(finale, 'Thief'), {
    reward: 1680,
    rewardWeapon: undefined,
    rewardAmmo: 60
  });
  assert.equal(missionRatingMultiplier(3, true), 3);
  assert.equal(missionRatingMultiplier(2, true), 2);
  assert.equal(missionRatingMultiplier(1, true), 1);
  assert.equal(missionRatingMultiplier(3, false), 1);
  assert.equal(missionRatingMultiplier(undefined, true), 1);
});

test('heists are exposed separately from contracts with rating-ready payout', () => {
  const progression = new ProgressionSystem();
  assert.equal(progression.contracts.some((def) => def.id === 'heist-depot-job'), false);
  assert.deepEqual(progression.heists.map((def) => def.id), [
    'heist-depot-job',
    'heist-plateau-run'
  ]);
  assert.deepEqual(progression.availableHeists(), []);

  progression.restore({
    missions: { completedIds: [], activeId: null, respect: 200 },
    occupationBonusKey: ''
  });
  assert.deepEqual(progression.availableHeists().map((def) => def.id), ['heist-depot-job']);

  progression.restore({
    missions: { completedIds: ['heist-depot-job'], activeId: null, respect: 400 },
    occupationBonusKey: ''
  });
  assert.deepEqual(progression.availableHeists().map((def) => def.id), ['heist-plateau-run']);
  const plateau = progression.heists.find((def) => def.id === 'heist-plateau-run');
  assert.deepEqual(progression.payoutFor(plateau, 'Thief'), {
    reward: 19600,
    rewardWeapon: 'rifle',
    rewardAmmo: 120
  });
  assert.equal(missionRatingMultiplier(3, plateau.ratingMoneyMultiplier), 3);

  progression.restore({
    missions: { completedIds: [], activeId: null, respect: 200 },
    occupationBonusKey: ''
  });
  const heist = progression.heists[0];
  assert.deepEqual(progression.payoutFor(heist, 'Thief'), {
    reward: 11900,
    rewardWeapon: 'carbine',
    rewardAmmo: 90
  });
  assert.equal(missionRatingMultiplier(3, heist.ratingMoneyMultiplier), 3);
  assert.equal(missionRatingMultiplier(2, heist.ratingMoneyMultiplier), 2);

  const snapshot = progression.snapshot();
  const restored = new ProgressionSystem();
  restored.restore({ ...snapshot, version: 1, savedAt: 1, money: 0 });
  assert.deepEqual(restored.snapshot(), snapshot);
});
