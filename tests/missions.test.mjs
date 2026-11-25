import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Missions } from '../src/game/missions/Missions.ts';

const defById = (missions, id) => {
  const def = missions.defs.find((candidate) => candidate.id === id);
  assert.ok(def, `missing mission ${id}`);
  return def;
};

const step = (missions, x, z, overrides = {}) =>
  missions.update({
    position: new THREE.Vector3(x, 0, z),
    driving: false,
    wanted: 0,
    dt: 0.1,
    ...overrides
  });

const storyDefIds = (missions) =>
  missions.defs
    .filter((def) => def.category !== 'contract' && def.category !== 'heist')
    .map((def) => def.id);

test('legacy story chain stays first and contracts are opt-in', () => {
  const missions = new Missions();
  const firstStory = missions.defs.find(
    (def) => def.category !== 'contract' && def.category !== 'heist'
  );
  assert.ok(firstStory);
  assert.equal(missions.nextMission()?.id, firstStory.id);

  const getaway = defById(missions, 'contract-getaway');
  assert.ok(missions.canStart(getaway));

  const streetKing = defById(missions, 'contract-street-king');
  assert.equal(missions.canStart(streetKing), false);

  missions.restore({ respect: 300, completedIds: [], activeId: null });
  assert.equal(missions.respect, 300);
  assert.ok(missions.canStart(streetKing));
});

test('multi-stage getaway contract advances through every stage and pays a star rating', () => {
  const missions = new Missions();
  assert.ok(missions.start('contract-getaway'));
  assert.equal(missions.activeObjective(), 'Reach the safehouse');

  let result = step(missions, -13.5, -90);
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Wait for the crew');

  for (let i = 0; i < 82; i += 1) result = step(missions, -13.5, -90);
  assert.equal(missions.activeObjective(), 'Take the escape route');

  result = step(missions, 13.5, 60, { driving: true });
  assert.equal(result.stageChanged, true);
  assert.equal(result.setWanted, 3);
  assert.equal(missions.activeObjective(), 'Lead the police for 6 seconds');

  for (let i = 0; i < 62; i += 1) {
    result = step(missions, 13.5, 60, { wanted: 3, driving: true });
  }
  assert.equal(missions.activeObjective(), 'Lose the police');

  for (let i = 0; i < 82; i += 1) {
    result = step(missions, 13.5, 60, { wanted: 0, driving: true });
  }
  assert.equal(missions.activeObjective(), 'Deliver the car to Okada Garage');

  result = step(missions, -13.5, 6, { driving: true });
  assert.equal(result.completed?.id, 'contract-getaway');
  assert.equal(result.stats?.rating, 3);
  assert.ok(result.stats?.elapsed > 0);
  assert.equal(missions.active, null);
  assert.equal(missions.snapshot().completedIds.includes('contract-getaway'), true);
  assert.ok(missions.respect >= 80);
});

test('timed contract fails cleanly and can be retried', () => {
  const missions = new Missions();
  missions.restore({ respect: 300, completedIds: [], activeId: null });
  assert.ok(missions.start('contract-street-king'));
  const result = missions.update({
    position: new THREE.Vector3(0, 0, 120),
    driving: false,
    wanted: 0,
    dt: 101
  });
  assert.equal(result.failed?.id, 'contract-street-king');
  assert.equal(result.reason, 'TIME UP');
  assert.equal(missions.active, null);
  assert.ok(missions.canStart(defById(missions, 'contract-street-king')));
});

test('stage-aware kill objective uses the current stage group', () => {
  const missions = new Missions();
  missions.restore({ respect: 100, completedIds: [], activeId: null });
  assert.ok(missions.start('contract-turf-war'));
  missions.restore({
    respect: 100,
    completedIds: [],
    activeId: 'contract-turf-war',
    activeStage: 0
  });
  missions.notifyKill('market');
  missions.notifyKill('market');
  missions.notifyKill('market');
  assert.ok(step(missions, -13.5, -40).stageChanged);
  assert.equal(missions.activeObjective(), 'Hold the market for 45 seconds');
});

test('flat bay sprint stages at the gate, freezes the clock for lights and keeps a best time', () => {
  const missions = new Missions();
  const race = defById(missions, 'contract-flyover-run');
  assert.ok(missions.start(race.id));
  assert.equal(missions.activeRaceStatus(), 'staging');
  assert.equal(missions.activeStats().elapsed, 0);
  assert.equal(missions.activeCheckpoints().every((gate) => gate.layer === undefined), true);

  // Neither standing at the grid nor crossing it backwards arms the lights.
  let result = step(missions, -480, 132.5, { headingX: 1, headingZ: 0 });
  assert.equal(result.raceStarted, undefined);
  assert.equal(missions.activeRaceStatus(), 'staging');
  result = step(missions, -480, 132.5, {
    driving: true,
    headingX: -1,
    headingZ: 0
  });
  assert.equal(result.wrongWay, true);
  assert.equal(missions.activeRaceStatus(), 'staging');

  result = step(missions, -480, 132.5, {
    driving: true,
    headingX: 1,
    headingZ: 0
  });
  assert.equal(result.raceStarted, true);
  assert.equal(missions.activeRaceStatus(), 'countdown');
  for (let i = 0; i < 30; i += 1) {
    result = step(missions, -480, 132.5, {
      driving: true,
      headingX: 1,
      headingZ: 0
    });
  }
  assert.equal(result.countdownFinished, true);
  assert.equal(missions.activeStats().elapsed, 0);
  assert.equal(missions.activeRaceStatus(), 'running');

  result = step(missions, -413, 132.5, { driving: true, headingX: 1, headingZ: 0 });
  assert.equal(missions.activeCheckpoints()[1].cleared, true);

  result = step(missions, -326, 132.5, {
    driving: true,
    headingX: -1,
    headingZ: 0
  });
  assert.equal(result.wrongWay, true);
  assert.equal(missions.activeCheckpoints()[2].cleared, false);
  result = step(missions, -326, 132.5, { driving: true, headingX: 1, headingZ: 0 });
  assert.equal(missions.activeCheckpoints()[2].cleared, true);

  for (const x of [-180, -136]) {
    result = step(missions, x, 132.5, { driving: true, headingX: 1, headingZ: 0 });
  }
  assert.equal(result.completed?.id, race.id);
  assert.equal(result.stats?.rating, 3);
  assert.equal(result.stats?.newBest, true);
  assert.equal(missions.bestTimeFor(race.id), result.stats?.elapsed);
  assert.equal(missions.active, null);

  const restored = new Missions();
  restored.restore(missions.snapshot());
  assert.equal(restored.bestTimeFor(race.id), result.stats?.elapsed);
});

test('hot pursuit raises heat, scatters the street and follows the flat west-bay gates', () => {
  const missions = new Missions();
  const def = defById(missions, 'contract-hot-pursuit');
  assert.ok(missions.canStart(def));
  assert.ok(missions.start(def.id));
  assert.equal(missions.activeObjective(), 'Reach the getaway car');

  // Reaching the car advances to the drop stage; the crowd reaction fires on
  // the first update inside that stage.
  let result = step(missions, 13.5, 128, { driving: true });
  assert.equal(result.stageChanged, true);
  result = step(missions, 13.5, 128, { driving: true });
  assert.deepEqual(result.cues?.map((cue) => cue.kind), ['ped-panic', 'traffic-stop']);
  assert.deepEqual(result.cues?.map((cue) => cue.radius), [26, 22]);

  // The drop arms four stars as soon as the heat stage becomes active.
  result = step(missions, -136, 128, { wanted: 4 });
  assert.equal(result.stageChanged, true);
  assert.equal(result.setWanted, 4);
  // One extra frame covers the 0.1s float accumulation of the 8s hold.
  for (let i = 0; i < 81; i += 1) {
    result = step(missions, -136, 128, { wanted: 4 });
  }
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Follow the west-bay gates out of the city');
  assert.equal(missions.activeCheckpoints()[0].layer, undefined);

  // A legacy elevated layer from an old save no longer blocks a flat gate.
  result = step(missions, -180, 128, {
    driving: true,
    headingX: -1,
    headingZ: 0,
    wanted: 2,
    roadLayer: 'high-bridge'
  });
  assert.equal(result.wrongLayer, undefined);
  assert.equal(missions.activeCheckpoints()[0].cleared, true);

  for (const x of [-344, -460]) {
    result = step(missions, x, 128, {
      driving: true,
      headingX: -1,
      headingZ: 0,
      wanted: 2,
      roadLayer: 'ground'
    });
  }
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Shake the police down to one star');

  for (let i = 0; i < 101; i += 1) {
    result = step(missions, -460, 128, { wanted: 0 });
  }
  assert.equal(result.stageChanged, true);

  result = step(missions, -13.5, 6, { driving: true, wanted: 0 });
  assert.equal(result.completed?.id, def.id);
  assert.equal(result.stats?.rating, 3);
  assert.equal(missions.active, null);
  assert.ok(missions.snapshot().completedIds.includes(def.id));
});

test('final story handoff unlocks after the legacy chain and plays every stage', () => {
  const missions = new Missions();
  const storyIds = storyDefIds(missions);
  assert.equal(storyIds[0], 'market-run');
  assert.equal(storyIds[storyIds.length - 1], 'story-wambai-handoff');
  missions.restore({
    completedIds: storyIds.filter((id) => id !== 'story-wambai-handoff'),
    activeId: null,
    respect: 0
  });
  assert.equal(missions.nextMission()?.id, 'story-wambai-handoff');

  const def = defById(missions, 'story-wambai-handoff');
  assert.equal(def.failPenaltyMoney, 250);
  assert.equal(def.ratingMoneyMultiplier, true);
  assert.ok(missions.start(def.id));
  assert.equal(missions.activeObjective(), 'Collect the sealed parcel at Wambai');

  let result = step(missions, -560, -72);
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Drive the parcel to Okada Garage');

  result = step(missions, -15.25, 6, { driving: true });
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Wait for the handoff van to load');

  for (let i = 0; i < 61; i += 1) result = step(missions, -15.25, 6, { driving: true });
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Show the parcel at Kurmi Market');

  result = step(missions, -13.5, -58);
  assert.deepEqual(result.cues?.map((cue) => cue.kind), ['ped-panic', 'traffic-stop']);
  assert.equal(result.setWanted, 2);
  assert.equal(missions.activeObjective(), 'Hold two stars while the buyers clear the street');

  for (let i = 0; i < 61; i += 1) result = step(missions, -13.5, -58, { wanted: 2 });
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Lose the police before the hospital run');

  for (let i = 0; i < 81; i += 1) result = step(missions, 15.25, 20, { wanted: 0 });
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Deliver the parcel to General Hospital');

  result = step(missions, 15.25, 20, { driving: true, wanted: 0 });
  assert.equal(result.completed?.id, 'story-wambai-handoff');
  assert.equal(result.stats?.rating, 3);
  assert.equal(missions.active, null);
  assert.ok(missions.snapshot().completedIds.includes(def.id));
  assert.ok(missions.respect >= 150);
  assert.equal(missions.nextMission(), null);
});

test('final story handoff times out cleanly and can be retried', () => {
  const missions = new Missions();
  const storyIds = storyDefIds(missions);
  missions.restore({
    completedIds: storyIds.filter((id) => id !== 'story-wambai-handoff'),
    activeId: null,
    respect: 0
  });
  const def = defById(missions, 'story-wambai-handoff');
  assert.ok((def.failPenaltyMoney ?? 0) > 0);
  assert.ok(missions.start(def.id));

  const result = missions.update({
    position: new THREE.Vector3(-560, 0, -72),
    driving: false,
    wanted: 0,
    dt: (def.timeLimit ?? 220) + 1
  });
  assert.equal(result.failed?.id, def.id);
  assert.equal(result.reason, 'TIME UP');
  assert.equal(missions.active, null);
  assert.ok(missions.canStart(def));
});

test('heist stays opt-in and restores mid-stage from a version:1 save', () => {
  const missions = new Missions();
  const heist = defById(missions, 'heist-depot-job');
  assert.equal(missions.nextMission()?.id, 'market-run');
  assert.equal(missions.canStart(heist), false);
  assert.deepEqual(missions.availableHeists(), []);

  missions.restore({ completedIds: storyDefIds(missions), activeId: null, respect: 200 });
  assert.equal(missions.nextMission(), null);
  assert.deepEqual(missions.availableHeists().map((def) => def.id), [heist.id]);
  assert.ok(missions.start(heist.id));
  assert.equal(missions.activeStageType(), 'goto');

  const snapshot = missions.snapshot();
  const restored = new Missions();
  restored.restore({ ...snapshot, version: 1 });
  assert.equal(restored.active?.id, heist.id);
  assert.equal(restored.activeStageType(), 'goto');
  assert.equal(restored.nextMission(), null);
  assert.deepEqual(restored.snapshot(), snapshot);
});

test('heist runs vault, cash, escape, chase and delivers a rated payout', () => {
  const missions = new Missions();
  missions.restore({ completedIds: [], activeId: null, respect: 300 });
  const heist = defById(missions, 'heist-depot-job');
  assert.ok(missions.start(heist.id));
  assert.equal(missions.activeObjective(), 'Reach the payroll depot');

  let result = step(missions, -15.25, 200);
  assert.equal(result.stageChanged, true);
  assert.equal(result.setWanted, 2);
  result = step(missions, -15.25, 200);
  assert.deepEqual(result.cues?.map((cue) => cue.kind), ['ped-panic', 'traffic-stop']);

  // Walking away pauses the vault timer; returning finishes the hold.
  for (let i = 0; i < 10; i += 1) step(missions, 0, 0);
  assert.equal(missions.activeObjective(), 'Crack the vault door');
  for (let i = 0; i < 61; i += 1) result = step(missions, -15.25, 200);
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeStageType(), 'grab-cash');
  assert.deepEqual(missions.objectivePosition()?.toArray(), [-15.25, 0, 208]);

  result = step(missions, -15.25, 208, { driving: true });
  assert.equal(result.stageChanged, undefined);
  result = step(missions, -15.25, 208);
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Follow the side-street escape route');
  assert.equal(missions.activeCheckpoints().length, 4);

  result = step(missions, -64, 200, {
    driving: true,
    wanted: 2,
    roadLayer: 'high-bridge'
  });
  assert.equal(result.wrongLayer, undefined);
  assert.equal(missions.activeCheckpoints()[0].cleared, true);
  for (const [x, z] of [
    [-136, 128],
    [-180, 128],
    [-344, 128]
  ]) {
    result = step(missions, x, z, { driving: true, wanted: 2, roadLayer: 'ground' });
  }
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Reach the getaway car');

  result = step(missions, 13.5, 128, { driving: true, wanted: 2 });
  assert.equal(result.stageChanged, true);
  assert.equal(result.setWanted, 4);
  for (let i = 0; i < 81; i += 1) {
    result = step(missions, 13.5, 128, { driving: true, wanted: 4 });
  }
  assert.equal(missions.activeObjective(), 'Lose the police');
  for (let i = 0; i < 101; i += 1) {
    result = step(missions, 13.5, 128, { driving: true, wanted: 0 });
  }
  assert.equal(missions.activeObjective(), 'Deliver the cash to the safehouse');

  result = step(missions, -13.5, -90, { driving: true, wanted: 0 });
  assert.equal(result.completed?.id, 'heist-depot-job');
  assert.equal(result.stats?.rating, 3);
  assert.ok(missions.respect >= 260);
  assert.equal(missions.active, null);
  assert.ok(missions.snapshot().completedIds.includes('heist-depot-job'));
});

test('heist fails on time, wreck and bust and can be retried', () => {
  const cases = [
    { reason: 'TIME UP', overrides: { dt: 261 } },
    { reason: 'VEHICLE DESTROYED', overrides: { vehicleWrecked: true } },
    { reason: 'BUSTED', overrides: { busted: true } }
  ];
  for (const { reason, overrides } of cases) {
    const missions = new Missions();
    missions.restore({ completedIds: [], activeId: null, respect: 300 });
    assert.ok(missions.start('heist-depot-job'));
    const result = missions.update({
      position: new THREE.Vector3(-15.25, 0, 200),
      driving: false,
      wanted: 0,
      dt: 0.1,
      ...overrides
    });
    assert.equal(result.failed?.id, 'heist-depot-job');
    assert.equal(result.reason, reason);
    assert.equal(missions.active, null);
    assert.ok(missions.canStart(defById(missions, 'heist-depot-job')));
  }
});

test('plateau heist unlocks after the depot job and restores mid-stage', () => {
  const missions = new Missions();
  const plateau = defById(missions, 'heist-plateau-run');
  assert.equal(missions.canStart(plateau), false);
  assert.deepEqual(missions.availableHeists(), []);

  missions.restore({ completedIds: ['heist-depot-job'], activeId: null, respect: 200 });
  assert.equal(missions.canStart(plateau), false);
  missions.restore({ completedIds: ['heist-depot-job'], activeId: null, respect: 260 });
  assert.deepEqual(missions.availableHeists().map((def) => def.id), [plateau.id]);
  assert.ok(missions.start(plateau.id));
  assert.equal(missions.activeStageType(), 'goto');

  const snapshot = missions.snapshot();
  const restored = new Missions();
  restored.restore({ ...snapshot, version: 1 });
  assert.deepEqual(restored.snapshot(), snapshot);
});

test('plateau heist runs six gates over the pass and pays out', () => {
  const missions = new Missions();
  missions.restore({ completedIds: [], activeId: null, respect: 400 });
  assert.ok(missions.start('heist-plateau-run'));

  let result = step(missions, -15.25, 200);
  assert.equal(result.stageChanged, true);
  assert.equal(result.setWanted, 2);
  for (let i = 0; i < 61; i += 1) result = step(missions, -15.25, 200);
  assert.equal(result.stageChanged, true);
  result = step(missions, -15.25, 208);
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Take the cash up the plateau pass');
  assert.equal(missions.activeCheckpoints().length, 6);

  result = step(missions, 64, 128, { driving: true, roadLayer: 'high-bridge' });
  assert.equal(result.wrongLayer, undefined);
  assert.equal(missions.activeCheckpoints()[0].cleared, true);
  for (const [x, z] of [
    [372, -488],
    [468, -520],
    [822, -750],
    [1014, -1050],
    [1130, -1102]
  ]) {
    result = step(missions, x, z, { driving: true, roadLayer: 'ground' });
  }
  assert.equal(result.stageChanged, true);
  assert.equal(missions.activeObjective(), 'Reach the getaway car');

  result = step(missions, 1180, -1210, { driving: true, wanted: 4 });
  assert.equal(result.stageChanged, true);
  assert.equal(result.setWanted, 4);
  for (let i = 0; i < 81; i += 1) {
    step(missions, 1180, -1210, { driving: true, wanted: 4 });
  }
  assert.equal(missions.activeObjective(), 'Lose the police');
  for (let i = 0; i < 101; i += 1) {
    step(missions, 1180, -1210, { driving: true, wanted: 0 });
  }
  assert.equal(missions.activeObjective(), 'Deliver the cash to the plateau safehouse');

  result = step(missions, 1090, -1080, { driving: true });
  assert.equal(result.completed?.id, 'heist-plateau-run');
  assert.equal(result.stats?.rating, 3);
  assert.ok(missions.respect >= 380);
  assert.ok(missions.snapshot().completedIds.includes('heist-plateau-run'));
});

test('plateau heist fails on the clock and can be retried', () => {
  const missions = new Missions();
  missions.restore({ completedIds: [], activeId: null, respect: 400 });
  assert.ok(missions.start('heist-plateau-run'));
  const result = missions.update({
    position: new THREE.Vector3(-15.25, 0, 200),
    driving: false,
    wanted: 0,
    dt: 331
  });
  assert.equal(result.failed?.id, 'heist-plateau-run');
  assert.equal(result.reason, 'TIME UP');
  assert.ok(missions.canStart(defById(missions, 'heist-plateau-run')));
});
