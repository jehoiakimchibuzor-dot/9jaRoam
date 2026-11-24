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

test('legacy story chain stays first and contracts are opt-in', () => {
  const missions = new Missions();
  const firstStory = missions.defs.find((def) => def.category !== 'contract');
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
