import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createNpcCharacter } from '../src/game/entities/NpcCharacter.ts';
import { HumanoidAnimator } from '../src/game/entities/CharacterModel.ts';
import { createVehicle } from '../src/game/entities/VehicleFactory.ts';
import { createSportCar } from '../src/game/entities/Vehicle.ts';
import { Player } from '../src/game/entities/Player.ts';
import { DEFAULT_PLAYER_APPEARANCE } from '../src/game/entities/PlayerAppearance.ts';

// RealisticCharacter paints its face on a canvas; Node needs a stub.
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const noop = () => {};
  const context = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    fillRect: noop,
    clearRect: noop,
    fillText: noop,
    ellipse: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    closePath: noop,
    fill: noop,
    stroke: noop,
    arc: noop,
    clip: noop,
    strokeRect: noop,
    rect: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    drawImage: noop,
    measureText: () => ({ width: 0 })
  };
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      return { width: 0, height: 0, getContext: () => context };
    }
  };
}

const COLORS = {
  skin: 0x7a4b2f,
  shirt: 0x2f6fa8,
  pants: 0x232830,
  shoes: 0xe8e8e8,
  accent: 0xf2f0e6,
  hair: 0x14100d
};

test('every NPC now gets the realistic player body design', () => {
  const rig = createNpcCharacter(COLORS, 1.8, {
    gender: 'female',
    hairStyle: 'ponytail',
    sleeves: 'tank',
    bottoms: 'shorts',
    beard: false
  });
  assert.equal(rig.group.name, 'RealisticCharacter', 'NPC group is the realistic model, not the old blocky rig');
  assert.equal(rig.model.opts.gender, 'female');
  assert.equal(rig.model.opts.skinTone, '#7a4b2f');
  assert.equal(rig.model.opts.shirtColor, '#2f6fa8');
  assert.equal(rig.model.opts.hairStyle, 'long', 'ponytail maps onto the realistic long style');
  assert.equal(rig.model.opts.sleeves, 'none', 'tank tops are sleeveless on the realistic body');
  assert.equal(rig.model.opts.pants, 'shorts');
  assert.equal(rig.model.opts.facialHair, 'none');
  assert.ok(Math.abs(rig.model.opts.height - 1.8 * 1.05) < 1e-9, 'height boost matches the old rig contract');
  assert.ok(Math.abs(rig.height - 1.8 * 1.05) < 1e-9);
  for (const bone of ['hips', 'head', 'upperArmL', 'foreArmR', 'upperLegL', 'lowerLegR', 'footL', 'footR']) {
    assert.ok(rig.model.bones.some((b) => b.name === bone), `realistic bone ${bone} exists for the animator`);
  }
});

test('HumanoidAnimator drives the realistic NPC bones (walk cycle still works)', () => {
  const rig = createNpcCharacter(COLORS, 1.78, { hairStyle: 'afro', beard: true });
  const animator = new HumanoidAnimator(0.7);
  const before = rig.leftLeg.rotation.x;
  for (let i = 0; i < 30; i += 1) animator.update(rig, 1 / 60, 2.2, 1.8);
  assert.notEqual(rig.leftLeg.rotation.x, before, 'leg swing lands on the realistic leg bone');
  assert.ok(Math.abs(rig.leftKnee.rotation.x) > 0.01, 'knee bends during the stride');
  assert.ok(rig.torso === rig.model.bones.find((b) => b.name === 'hips'), 'torso is the hips bone as on the player rig');
  assert.equal(rig.model.opts.facialHair, 'beard');
  rig.group.updateMatrixWorld(true);
});

test('caps, glasses and earrings ride on the realistic head bone', () => {
  const rig = createNpcCharacter(COLORS, 1.75, {
    gender: 'male',
    cap: true,
    capColor: 0x101826,
    glasses: true,
    earring: true
  });
  const head = rig.model.bones.find((b) => b.name === 'head');
  assert.ok(head.children.length >= 4, `head accessories attached (${head.children.length} children)`);
});

test('realistic character sit/ride poses bend hips and knees (Claude pose patch)', async () => {
  const { RealisticCharacter } = await import('../src/game/entities/RealisticCharacter.ts');
  const model = new RealisticCharacter({ height: 1.78 });
  assert.equal(model.pose, 'none');
  assert.ok(model.hipHeight > 0.9, `hip height ${model.hipHeight.toFixed(2)}`);
  const bone = (name) => model.bones.find((b) => b.name === name);

  model.pose = 'sit';
  model.update(0.016, 0);
  assert.ok(bone('upperLegL').rotation.x < -1, `sit thigh forward (${bone('upperLegL').rotation.x.toFixed(2)})`);
  assert.ok(bone('lowerLegL').rotation.x > 0.5, 'sit shin bends back down toward the footwell');

  model.pose = 'ride';
  model.update(0.016, 0);
  assert.ok(Math.abs(bone('upperLegL').rotation.z + 0.12) < 0.01, 'ride splays left leg out');
  assert.ok(Math.abs(bone('upperLegR').rotation.z - 0.12) < 0.01, 'ride splays right leg out');

  model.pose = 'none';
  model.update(0.016, 2);
  assert.ok(Math.abs(bone('upperLegL').rotation.x) < 1, 'walking resumes after pose clears');
});

test('clearCrouch stands the player up and riding sets the ride pose', () => {
  const player = new Player(DEFAULT_PLAYER_APPEARANCE);
  player.setCrouched(true);
  assert.equal(player.crouched, true);
  player.clearCrouch();
  assert.equal(player.crouched, false, 'clearCrouch stands up instantly');
  player.setRiding(true);
  assert.equal(player.rig.model.pose, 'ride', 'bike riding uses the ride pose');
  player.setRiding(false);
  assert.equal(player.rig.model.pose, 'none', 'dismounting clears the pose');
});

test('sports car front is the bluff upright grille nose', () => {
  const vehicle = createVehicle('sports', { paint: '#c8102e' });
  assert.equal(vehicle.dims.length, 4.78, 'nose stretched for the long bonnet');
  let maxZ = -Infinity;
  let noseTopY = -Infinity;
  let tipTopY = -Infinity;
  vehicle.root.traverse((obj) => {
    if (!obj.isMesh) return;
    const pos = obj.geometry.getAttribute('position');
    if (!pos) return;
    obj.updateWorldMatrix(true, false);
    const v = new THREE.Vector3();
    const isPaint = obj.material === vehicle.paint;
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      maxZ = Math.max(maxZ, v.z);
      if (v.z > 2.2) noseTopY = Math.max(noseTopY, v.y);
      if (isPaint && v.z > 2.4) tipTopY = Math.max(tipTopY, v.y);
    }
  });
  assert.ok(maxZ >= 2.45, `front reaches z=${maxZ.toFixed(2)} (long nose + grille)`);
  assert.ok(noseTopY < 0.85, `bluff nose stays below the fender brow (top y=${noseTopY.toFixed(2)} ahead of z=2.2)`);
  assert.ok(tipTopY < 0.75, `painted nose tip stays below the deck line (top y=${tipTopY.toFixed(2)} ahead of z=2.4)`);

  // Glasshouse fit: the transparent canopy must sink into the body deck
  // (no floating lower edge) and its windshield base must stay low.
  let glassMinY = Infinity;
  let glassMaxY = -Infinity;
  let windshieldBaseMaxY = -Infinity;
  vehicle.root.traverse((obj) => {
    if (!obj.isMesh || !obj.material || obj.material.transparent !== true) return;
    const pos = obj.geometry.getAttribute('position');
    if (!pos) return;
    obj.updateWorldMatrix(true, false);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      glassMinY = Math.min(glassMinY, v.y);
      glassMaxY = Math.max(glassMaxY, v.y);
      if (v.z > 1.0) windshieldBaseMaxY = Math.max(windshieldBaseMaxY, v.y);
    }
  });
  assert.ok(glassMinY <= 0.85, `glass canopy is embedded in the deck (min y=${glassMinY.toFixed(2)})`);
  assert.ok(glassMaxY > 1.25 && glassMaxY < 1.4, `glass crown at roof height (max y=${glassMaxY.toFixed(2)})`);
  assert.ok(windshieldBaseMaxY <= 1.0, `windshield base sits on the bonnet (max y=${windshieldBaseMaxY.toFixed(2)} ahead of z=1.0)`);

  const rig = createSportCar(0xc8102e);
  rig.group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(rig.group);
  const size = box.getSize(new THREE.Vector3());
  assert.ok(size.z > 5.6, `scaled drivable sport car reads long (${size.z.toFixed(2)} m)`);
  assert.ok(size.x > 2.2, `wide GT stance (${size.x.toFixed(2)} m)`);
});
