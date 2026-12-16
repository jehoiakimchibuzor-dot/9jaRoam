import * as THREE from 'three';
import type { CharacterColors, CharacterRig, CharacterStyle } from './CharacterModel.ts';
import { RealisticCharacter, type HairStyle as RealisticHairStyle } from './RealisticCharacter.ts';

/**
 * NPC rig backed by the same RealisticCharacter model as the player.
 *
 * The walking/posing systems (HumanoidAnimator, police/thug/pedestrian
 * pose offsets, prop attachments) all drive a CharacterRig's bones, and
 * the realistic model's bones share those names and identity bind axes,
 * so the existing animation keeps working unchanged — only the visible
 * body changes from the old blocky model to the sculpted one. The model
 * is posed once at bind time; per-frame bone rotations come from the
 * caller's animator exactly as they did for the old rig.
 */
export interface NpcCharacterRig extends CharacterRig {
  model: RealisticCharacter;
}

function hexColor(value: number): string {
  return `#${(value >>> 0).toString(16).padStart(6, '0')}`;
}

function realisticHairStyle(style: CharacterStyle): RealisticHairStyle {
  switch (style.hairStyle) {
    case 'afro': return 'afro';
    case 'bald': return 'bald';
    case 'long':
    case 'ponytail':
    case 'braids':
    case 'bob': return 'long';
    case 'fade':
    default: return 'lowcut';
  }
}

function realisticBuild(style: CharacterStyle): number {
  if (typeof style.build === 'number') return style.build;
  const base = { average: 1, athletic: 0.92, muscular: 1.12, heavy: 1.28 }[style.bodyType ?? 'average'];
  const shoulders = style.shoulderScale ?? 1;
  return base * (0.75 + 0.25 * shoulders);
}

function realisticSleeves(style: CharacterStyle): 'none' | 'short' | 'long' {
  if (style.sleeves === 'tank') return 'none';
  if (style.sleeves === 'long' || style.sleeves === 'short') return style.sleeves;
  return style.outfit === 'senator' || style.outfit === 'kaftan' ? 'long' : 'short';
}

function addHeadAccessory(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  color: number,
  x: number, y: number, z: number,
  scaleX = 1, scaleY = 1, scaleZ = 1
): void {
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ color, roughness: 0.72, side: THREE.DoubleSide })
  );
  mesh.position.set(x, y, z);
  mesh.scale.set(scaleX, scaleY, scaleZ);
  mesh.castShadow = true;
  parent.add(mesh);
}

/** Dome shell sized to the RealisticCharacter head (same maths as the player's caps). */
function addHeadDome(parent: THREE.Object3D, color: number, inflate: number, thetaLength: number, centerY: number): void {
  addHeadAccessory(
    parent,
    new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, thetaLength),
    color,
    0, centerY, 0.004,
    0.092 * inflate, 0.115 * inflate, 0.1 * inflate
  );
}

function addNpcAccessories(model: RealisticCharacter, colors: CharacterColors, style: CharacterStyle): void {
  const head = model.bones.find((bone) => bone.name === 'head');
  if (!head) return;
  const accent = style.accentColor ?? colors.accent ?? 0xf2f0e6;

  if (style.headwrap) {
    const color = style.headwrapColor ?? 0xd4a12f;
    addHeadDome(head, color, 1.12, Math.PI * 0.44, 0.115);
    addHeadAccessory(head, new THREE.CylinderGeometry(0.103, 0.098, 0.035, 14), color, 0, 0.135, 0.004, 1, 1, 1.12);
    addHeadAccessory(head, new THREE.SphereGeometry(0.04, 10, 8), color, 0.085, 0.16, -0.06, 1.1, 0.9, 1);
  } else if (style.cap) {
    const color = style.capColor ?? accent;
    const northern = style.capStyle === 'northern';
    addHeadDome(head, northern ? 0xe5dfcf : color, 1.07, Math.PI * 0.42, 0.112);
    addHeadAccessory(head, new THREE.BoxGeometry(0.15, 0.018, 0.11), northern ? 0xe5dfcf : color, 0, 0.145, style.capBackwards ? -0.135 : 0.135);
    const button = new THREE.Color(northern ? 0xe5dfcf : color).multiplyScalar(1.25).getHex();
    addHeadAccessory(head, new THREE.CylinderGeometry(0.011, 0.011, 0.01, 8), button, 0, 0.24, 0.004);
  }

  if (style.glasses) {
    const frame = 0x17181c;
    addHeadAccessory(head, new THREE.BoxGeometry(0.056, 0.042, 0.008), frame, -0.04, 0.105, 0.108);
    addHeadAccessory(head, new THREE.BoxGeometry(0.056, 0.042, 0.008), frame, 0.04, 0.105, 0.108);
    addHeadAccessory(head, new THREE.BoxGeometry(0.03, 0.008, 0.008), frame, 0, 0.11, 0.108);
    addHeadAccessory(head, new THREE.BoxGeometry(0.008, 0.008, 0.09), frame, -0.07, 0.115, 0.06);
    addHeadAccessory(head, new THREE.BoxGeometry(0.008, 0.008, 0.09), frame, 0.07, 0.115, 0.06);
  }

  if (style.earring) {
    addHeadAccessory(head, new THREE.SphereGeometry(0.009, 6, 5), accent, 0.094, 0.095, 0);
  }
}

/**
 * Drop-in replacement for createCharacter(colors, height, style) that
 * returns the same CharacterRig contract, rendered with the realistic
 * sculpted body. Height semantics match the old rig (nominal height ×
 * the shared 1.05 boost), so existing placement/eye-height code is
 * unaffected.
 */
export function createNpcCharacter(
  colors: CharacterColors,
  height = 1.82,
  style: CharacterStyle = {}
): NpcCharacterRig {
  const nominal = Number.isFinite(height) ? height : 1.82;
  const model = new RealisticCharacter({
    gender: style.gender ?? 'male',
    skinTone: hexColor(colors.skin),
    hairStyle: realisticHairStyle(style),
    hairColor: hexColor(style.hairColor ?? colors.hair ?? 0x15110d),
    facialHair: style.beard ? 'beard' : style.stubble ? 'stubble' : 'none',
    eyeColor: '#2a160c',
    shirtColor: hexColor(colors.shirt),
    sleeves: realisticSleeves(style),
    pantsColor: hexColor(colors.pants),
    pants: style.bottoms ?? 'long',
    shoeColor: hexColor(colors.shoes),
    height: nominal * 1.05,
    build: realisticBuild(style)
  });
  addNpcAccessories(model, colors, style);

  const bone = (name: string): THREE.Group => {
    const found = model.bones.find((candidate) => candidate.name === name);
    if (!found) throw new Error(`RealisticCharacter is missing bone ${name}`);
    return found as unknown as THREE.Group;
  };

  // Bind pose (idle) once; the caller's HumanoidAnimator owns the bones
  // per frame from here, exactly as with the old rig.
  model.update(0.016, 0);
  return {
    group: model,
    torso: bone('hips'),
    head: bone('head'),
    leftArm: bone('upperArmL'),
    rightArm: bone('upperArmR'),
    leftElbow: bone('foreArmL'),
    rightElbow: bone('foreArmR'),
    leftLeg: bone('upperLegL'),
    rightLeg: bone('upperLegR'),
    leftKnee: bone('lowerLegL'),
    rightKnee: bone('lowerLegR'),
    leftFoot: bone('footL'),
    rightFoot: bone('footR'),
    height: model.opts.height,
    model
  };
}
