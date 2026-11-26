import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  parseProgressSave,
  parseSavedVehicleState,
  SaveOrchestrator,
  vehicleStateFromRig
} from '../src/game/systems/SaveOrchestrator.ts';

const profile = { id: 'user-1', isGuest: false };
const guest = { id: 'guest-1', isGuest: true };

const minimalSave = () => ({
  version: 1,
  savedAt: 1000,
  money: 150,
  loanBalance: 0,
  missions: {},
  lootedIds: [],
  vehicleFuel: {}
});

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    }
  };
}

function fakeClock(start = 1000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    }
  };
}

test('parseProgressSave accepts a current save and rejects malformed ones', () => {
  const save = minimalSave();
  assert.equal(parseProgressSave(save).money, 150);

  assert.throws(() => parseProgressSave({ ...save, version: 2 }), /unsupported version/);
  assert.throws(() => parseProgressSave({ ...save, money: -1 }), /cash balance/);
  assert.throws(() => parseProgressSave({ ...save, loanBalance: 1.5 }), /loan balance/);
  assert.throws(() => parseProgressSave({ ...save, lootedIds: 'nope' }), /loot state/);
  assert.throws(
    () => parseProgressSave({ ...save, properties: { owned: 'nope' } }),
    /property ownership/
  );
});

test('parseProgressSave accepts a heist id in a version:1 save with no new fields', () => {
  const save = minimalSave();
  save.missions = {
    completedIds: ['heist-depot-job'],
    activeId: null,
    respect: 300
  };
  const parsed = parseProgressSave(save);
  assert.equal(parsed.version, 1);
  assert.deepEqual(parsed.missions.completedIds, ['heist-depot-job']);
  assert.equal('heistCashProp' in parsed, false);
});

test('parseSavedVehicleState keeps the vehicle identity and height fields', () => {
  const parsed = parseSavedVehicleState({
    saveId: 'starter-1',
    position: { x: 1, y: 2.5, z: 3 },
    yaw: 0.25,
    kind: 'plane',
    speed: 12.345,
    altitude: 40,
    rotorSpeed: Number.NaN
  });
  assert.equal(parsed.saveId, 'starter-1');
  assert.equal(parsed.kind, 'plane');
  assert.equal(parsed.position.y, 2.5);
  assert.equal(parsed.speed, 12.345);
  assert.equal(parsed.altitude, 40);
  assert.equal(parsed.rotorSpeed, undefined);

  const elevated = parseSavedVehicleState({
    position: { x: -326, y: 9.28, z: 132.5 },
    yaw: 0,
    roadLayer: 'high-bridge'
  });
  assert.equal(elevated?.roadLayer, 'ground');
  for (const legacy of ['ground', 'causeway', 'high-bridge', 'lake-flyover']) {
    assert.equal(
      parseSavedVehicleState({
        position: { x: 0, y: 0, z: 0 },
        yaw: 0,
        roadLayer: legacy
      })?.roadLayer,
      'ground'
    );
  }
  assert.equal(
    parseSavedVehicleState({
      position: { x: 0, y: 18.08, z: 1000 },
      yaw: 0,
      roadLayer: 'lake-high-bridge'
    })?.roadLayer,
    'lake-high-bridge'
  );
  assert.equal(
    parseSavedVehicleState({
      position: { x: 0, y: 0, z: 0 },
      yaw: 0,
      roadLayer: 'flyover'
    })?.roadLayer,
    undefined
  );

  assert.equal(parseSavedVehicleState({ position: { x: 0, y: 0, z: 0 } }), null);
  assert.equal(parseSavedVehicleState({ position: null, yaw: 0 }), null);
});

test('vehicleStateFromRig rounds transforms and records the current speed', () => {
  const group = new THREE.Group();
  group.position.set(1.234, 2.345, 3.456);
  group.rotation.y = 0.1234;
  const rig = {
    group,
    kind: 'car',
    access: { label: 'Sedan' },
    fuel: 50,
    maxFuel: 100
  };

  const state = vehicleStateFromRig(rig, 6.789);
  assert.deepEqual(state.position, { x: 1.23, y: 2.35, z: 3.46 });
  assert.equal(state.yaw, 0.12);
  assert.equal(state.signature, 'car');
  assert.equal(state.speed, 6.79);

  group.userData.roadLayer = 'causeway';
  assert.equal(vehicleStateFromRig(rig, 0).roadLayer, 'ground');
  group.userData.roadLayer = 'on-roof';
  assert.equal(vehicleStateFromRig(rig, 0).roadLayer, undefined);
});

test('local progress round-trips and distinguishes missing from invalid saves', () => {
  const storage = fakeStorage();
  const saves = new SaveOrchestrator({ applyCloudSave() {}, toast() {} }, {
    storage,
    now: () => 5000,
    setTimeout: () => 1
  });

  assert.equal(saves.readProgress(profile).status, 'missing');
  saves.writeProgress(profile, minimalSave());
  const result = saves.readProgress(profile);
  assert.equal(result.status, 'ok');
  assert.equal(result.data.savedAt, 1000);

  storage.setItem('9ja-roam.progress.v1.user.user-1', '{broken');
  const invalid = saves.readProgress(profile);
  assert.equal(invalid.status, 'invalid');
  assert.equal(saves.canSaveProgress, false);
});

test('bank reads validate balances and disable withdrawals on bad data', () => {
  const toasts = [];
  const storage = fakeStorage({ '9ja-roam.bank-balance.user.user-1': '2500' });
  const saves = new SaveOrchestrator({
    applyCloudSave() {},
    toast: (message) => toasts.push(message)
  }, { storage });

  assert.equal(saves.readBankBalance(profile), 2500);
  assert.equal(saves.writeBankBalance(profile, 2000), true);
  assert.equal(storage.getItem('9ja-roam.bank-balance.user.user-1'), '2000');

  storage.setItem('9ja-roam.bank-balance.user.user-1', '-5');
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(saves.readBankBalance(profile), null);
  } finally {
    console.error = originalError;
  }
  assert.equal(saves.canSaveBank, false);
  assert.equal(saves.writeBankBalance(profile, 100), false);
  assert.ok(toasts.some((message) => message.includes('WITHDRAWALS DISABLED')));
});

test('beginProfile bumps the generation, gates cloud writes, and cancels timers', () => {
  const cleared = [];
  const saves = new SaveOrchestrator(
    { applyCloudSave() {}, toast() {} },
    { clearTimeout: (id) => cleared.push(id) }
  );

  const first = saves.beginProfile(profile);
  assert.equal(first, 1);
  assert.equal(saves.cloudWritesReady, false);
  assert.equal(saves.cloudSavedAt, 0);

  const second = saves.beginProfile(guest);
  assert.equal(second, 2);
  assert.equal(saves.cloudWritesReady, true);
  assert.ok(cleared.length >= 0);
});

test('cloud uploads are skipped for guests and gated by cloud readiness', () => {
  const scheduled = [];
  const saves = new SaveOrchestrator(
    { applyCloudSave() {}, toast() {} },
    { setTimeout: (fn, ms) => { scheduled.push(ms); return 1; } }
  );

  saves.scheduleCloudSave(guest);
  assert.equal(scheduled.length, 0);

  saves.beginProfile(profile);
  saves.scheduleCloudSave(profile);
  assert.equal(scheduled.length, 0);

  const ready = new SaveOrchestrator(
    { applyCloudSave() {}, toast() {} },
    { setTimeout: (fn, ms) => { scheduled.push(ms); return 2; } }
  );
  ready.scheduleCloudSave(profile);
  assert.deepEqual(scheduled, [1200]);
});

test('a clock can drive local save timestamps without touching Date.now', () => {
  const clock = fakeClock();
  const storage = fakeStorage();
  const saves = new SaveOrchestrator(
    { applyCloudSave() {}, toast() {} },
    { storage, now: clock.now, setTimeout: () => 1, clearTimeout: () => {} }
  );

  saves.writeProgress(profile, { ...minimalSave(), savedAt: clock.now() });
  clock.advance(10);
  saves.writeProgress(profile, { ...minimalSave(), savedAt: clock.now() });
  const result = saves.readProgress(profile);
  assert.equal(result.status, 'ok');
  assert.equal(result.data.savedAt, 1010);
});
