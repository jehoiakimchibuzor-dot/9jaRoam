import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { type CharacterRig } from './CharacterModel.ts';
import { RealisticCharacter, type HairStyle as RealisticHairStyle } from './RealisticCharacter.ts';
import {
  copyPlayerAppearance,
  DEFAULT_CHARACTER_FEATURES,
  DEFAULT_PLAYER_APPEARANCE,
  normalizePlayerAppearance,
  type PlayerAppearance
} from './PlayerAppearance.ts';
import type { WeaponId } from '../combat/Weapons.ts';

export interface PlayerMoveInput {
  x: number;
  y: number;
  sprint: boolean;
}

/** A CharacterRig backed by the procedural RealisticCharacter model. */
export interface PlayerCharacterRig extends CharacterRig {
  model: RealisticCharacter;
  /** Upper-body pitch/yaw driver; the hips bone (rig.torso) carries the pelvis. */
  spine: THREE.Group;
  /** Weapon mount: the hand bone, so grips follow the palm on the new model. */
  rightHand: THREE.Group;
}

function hexColor(value: number): string {
  return `#${(value >>> 0).toString(16).padStart(6, '0')}`;
}

function realisticHairStyle(style: PlayerAppearance['hairStyle']): RealisticHairStyle {
  switch (style) {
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

function realisticBuild(look: PlayerAppearance): number {
  const base = { average: 1, athletic: 0.92, muscular: 1.12, heavy: 1.28 }[look.bodyType];
  const shoulders = look.features?.shoulderScale ?? 1;
  return base * (0.75 + 0.25 * shoulders);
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

/**
 * Open dome shell sized to the RealisticCharacter head (radii .092/.115/.100
 * around a centre 0.105 above the head bone). A full sphere reads as a
 * floating disc; a partial sphere hugs the skull like a real cap.
 */
function addHeadDome(
  parent: THREE.Object3D,
  color: number,
  inflate: number,
  thetaLength: number,
  centerY: number
): void {
  addHeadAccessory(
    parent,
    new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, thetaLength),
    color,
    0, centerY, 0.004,
    0.092 * inflate, 0.115 * inflate, 0.1 * inflate
  );
}

/** Caps, headwraps, glasses and earrings live outside RealisticCharacter itself. */
function addRealisticAccessories(model: RealisticCharacter, look: PlayerAppearance): void {
  const head = model.bones.find((bone) => bone.name === 'head');
  if (!head) return;
  const features = look.features ?? DEFAULT_CHARACTER_FEATURES;
  const northernCap = look.headwear === 'northern-cap';

  if (look.headwear === 'headwrap') {
    const color = features.accentColor;
    addHeadDome(head, color, 1.12, Math.PI * 0.44, 0.115);
    addHeadAccessory(head, new THREE.CylinderGeometry(0.103, 0.098, 0.035, 14), color, 0, 0.135, 0.004, 1, 1, 1.12);
    addHeadAccessory(head, new THREE.SphereGeometry(0.04, 10, 8), color, 0.085, 0.16, -0.06, 1.1, 0.9, 1);
  } else if (look.headwear === 'snapback' || northernCap) {
    const color = northernCap ? 0xe5dfcf : features.accentColor;
    addHeadDome(head, color, 1.07, Math.PI * 0.42, 0.112);
    addHeadAccessory(head, new THREE.BoxGeometry(0.15, 0.018, 0.11), color, 0, 0.145, features.capBackwards ? -0.135 : 0.135);
    const button = new THREE.Color(color).multiplyScalar(1.25).getHex();
    addHeadAccessory(head, new THREE.CylinderGeometry(0.011, 0.011, 0.01, 8), button, 0, 0.24, 0.004);
  }

  if (look.glasses) {
    const frame = 0x17181c;
    addHeadAccessory(head, new THREE.BoxGeometry(0.056, 0.042, 0.008), frame, -0.04, 0.105, 0.108);
    addHeadAccessory(head, new THREE.BoxGeometry(0.056, 0.042, 0.008), frame, 0.04, 0.105, 0.108);
    addHeadAccessory(head, new THREE.BoxGeometry(0.03, 0.008, 0.008), frame, 0, 0.11, 0.108);
    addHeadAccessory(head, new THREE.BoxGeometry(0.008, 0.008, 0.09), frame, -0.07, 0.115, 0.06);
    addHeadAccessory(head, new THREE.BoxGeometry(0.008, 0.008, 0.09), frame, 0.07, 0.115, 0.06);
  }

  if (features.earring) {
    addHeadAccessory(head, new THREE.SphereGeometry(0.009, 6, 5), features.accentColor, 0.094, 0.095, 0);
  }
}

/** Shared by the in-game player and the persona-screen live preview. */
export function createPlayerCharacter(appearance: PlayerAppearance): PlayerCharacterRig {
  const look = normalizePlayerAppearance(appearance);
  const features = look.features ?? DEFAULT_CHARACTER_FEATURES;
  const model = new RealisticCharacter({
    gender: look.gender ?? 'male',
    skinTone: hexColor(look.skinTone),
    hairStyle: realisticHairStyle(look.hairStyle),
    hairColor: hexColor(features.hairColor),
    facialHair: look.facialHair === 'clean' ? 'none' : look.facialHair,
    eyeColor: '#2a160c',
    shirtColor: hexColor(look.shirtColor),
    sleeves: look.outfit === 'senator' ? 'long' : 'short',
    pantsColor: hexColor(look.pantsColor),
    pants: look.bottoms,
    shoeColor: hexColor(look.shoesColor),
    // Match the previous rig's rendered height (1.82 m × heightScale × 1.05 lift).
    height: 1.82 * features.heightScale * 1.05,
    build: realisticBuild(look)
  });
  addRealisticAccessories(model, look);

  const bone = (name: string): THREE.Group => {
    const found = model.bones.find((candidate) => candidate.name === name);
    if (!found) throw new Error(`RealisticCharacter is missing bone ${name}`);
    return found as unknown as THREE.Group;
  };

  model.update(0.016, 0);
  return {
    group: model,
    // The hips bone drives pelvis height and yaw in RealisticCharacter, which
    // is the role the old rig's torso bone played for crouch/punch/aim offsets.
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
    spine: bone('spine'),
    rightHand: bone('handR'),
    model
  };
}

export class Player {
  rig: PlayerCharacterRig;
  readonly group = new THREE.Group();
  appearance: PlayerAppearance;
  readonly velocity = new THREE.Vector3();
  yaw = Math.PI;
  speed = 0;
  jumpOffset = 0;
  onGround = true;
  armed = true;
  crouched = false;
  aiming = false;

  private crouchBlend = 0;
  private aimBlend = 0;
  private punchTimer = 0;
  private punchImpacted = false;
  private punchImpactPending = false;
  private aimTimer = 0;
  private flashTimer = 0;
  private verticalVelocity = 0;
  private gun = new THREE.Group();
  private pistolModel = new THREE.Group();
  private revolverModel = new THREE.Group();
  private carbineModel = new THREE.Group();
  private machete = new THREE.Group();
  private currentWeapon: WeaponId = 'pistol';
  private muzzleFlash = new THREE.Mesh();
  private muzzleAnchor = new THREE.Object3D();
  private muzzleWorld = new THREE.Vector3();
  private riding = false;

  constructor(appearance: PlayerAppearance = DEFAULT_PLAYER_APPEARANCE) {
    this.appearance = copyPlayerAppearance(appearance);
    this.rig = this.createRig(this.appearance);
    this.group.add(this.rig.group);
    this.group.rotation.y = this.yaw;
    this.buildGun();
    this.buildMachete();
    this.setWeapon('pistol');
  }

  private createRig(appearance: PlayerAppearance): PlayerCharacterRig {
    return createPlayerCharacter(appearance);
  }


  setAppearance(appearance: PlayerAppearance): void {
    const next = normalizePlayerAppearance(appearance);
    if (JSON.stringify(this.appearance) === JSON.stringify(next)) return;

    const previousRig = this.rig;
    this.gun.removeFromParent();
    this.machete.removeFromParent();
    this.group.remove(previousRig.group);
    previousRig.group.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (material instanceof THREE.Material && !material.vertexColors) material.dispose();
      }
    });
    previousRig.model.dispose();

    this.appearance = next;
    this.rig = this.createRig(this.appearance);
    this.group.add(this.rig.group);
    this.rig.rightHand.add(this.gun, this.machete);
    this.setWeapon(this.currentWeapon);
    this.rig.model.update(0.016, 0);
  }

  private buildGun(): void {
    const dark = 0x1c1d20;
    const metal = 0x3c3f45;
    const grip = new THREE.Mesh(new RoundedBoxGeometry(0.042, 0.1, 0.055, 2, 0.012), new THREE.MeshStandardMaterial({ color: dark, roughness: 0.75 }));
    grip.position.set(0, 0.02, -0.015);
    grip.rotation.x = 0.32;
    this.pistolModel.add(grip);
    const slide = new THREE.Mesh(new RoundedBoxGeometry(0.038, 0.17, 0.042, 2, 0.01), new THREE.MeshStandardMaterial({ color: metal, roughness: 0.45, metalness: 0.55 }));
    slide.position.set(0, -0.06, 0.01);
    this.pistolModel.add(slide);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.05, 8), new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.4, metalness: 0.6 }));
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, -0.06, 0.04);
    this.pistolModel.add(barrel);

    this.muzzleAnchor.position.set(0, -0.06, 0.075);
    this.gun.add(this.muzzleAnchor);

    this.muzzleFlash = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95 })
    );
    this.muzzleFlash.visible = false;
    this.muzzleAnchor.add(this.muzzleFlash);

    const revolverGrip = new THREE.Mesh(
      new RoundedBoxGeometry(0.055, 0.13, 0.055, 2, 0.012),
      new THREE.MeshStandardMaterial({ color: dark, roughness: 0.8 })
    );
    revolverGrip.position.set(0, -0.13, -0.005);
    this.revolverModel.add(revolverGrip);
    const revolverDrum = new THREE.Mesh(
      new THREE.CylinderGeometry(0.042, 0.042, 0.065, 12),
      new THREE.MeshStandardMaterial({ color: metal, roughness: 0.42, metalness: 0.55 })
    );
    revolverDrum.rotation.x = Math.PI / 2;
    revolverDrum.position.set(0, -0.045, 0.005);
    this.revolverModel.add(revolverDrum);
    const revolverBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, 0.17, 8),
      new THREE.MeshStandardMaterial({ color: metal, roughness: 0.42, metalness: 0.58 })
    );
    revolverBarrel.rotation.x = Math.PI / 2;
    revolverBarrel.position.set(0, -0.035, 0.12);
    this.revolverModel.add(revolverBarrel);
    const revolverHammer = new THREE.Mesh(
      new RoundedBoxGeometry(0.035, 0.045, 0.045, 2, 0.008),
      new THREE.MeshStandardMaterial({ color: dark, roughness: 0.75 })
    );
    revolverHammer.position.set(0, 0.025, -0.055);
    this.revolverModel.add(revolverHammer);

    const carbineMaterial = new THREE.MeshStandardMaterial({
      color: metal,
      roughness: 0.48,
      metalness: 0.38
    });
    const carbineReceiver = new THREE.Mesh(
      new RoundedBoxGeometry(0.055, 0.075, 0.22, 3, 0.014),
      carbineMaterial
    );
    carbineReceiver.position.set(0, -0.055, 0.045);
    this.carbineModel.add(carbineReceiver);
    const carbineBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.014, 0.31, 8),
      carbineMaterial
    );
    carbineBarrel.rotation.x = Math.PI / 2;
    carbineBarrel.position.set(0, -0.045, 0.295);
    this.carbineModel.add(carbineBarrel);
    const carbineHandguard = new THREE.Mesh(
      new RoundedBoxGeometry(0.065, 0.075, 0.18, 3, 0.012),
      new THREE.MeshStandardMaterial({ color: 0x292d31, roughness: 0.82 })
    );
    carbineHandguard.position.set(0, -0.055, 0.21);
    this.carbineModel.add(carbineHandguard);
    const carbineStock = new THREE.Mesh(
      new RoundedBoxGeometry(0.052, 0.085, 0.16, 3, 0.014),
      new THREE.MeshStandardMaterial({ color: 0x25292e, roughness: 0.82 })
    );
    carbineStock.position.set(0, -0.075, -0.16);
    this.carbineModel.add(carbineStock);
    const carbineMagazine = new THREE.Mesh(
      new RoundedBoxGeometry(0.052, 0.13, 0.075, 3, 0.01),
      new THREE.MeshStandardMaterial({ color: 0x202327, roughness: 0.8 })
    );
    carbineMagazine.position.set(0, -0.15, 0.035);
    carbineMagazine.rotation.x = -0.08;
    this.carbineModel.add(carbineMagazine);
    const carbineSight = new THREE.Mesh(
      new RoundedBoxGeometry(0.028, 0.035, 0.055, 2, 0.006),
      carbineMaterial
    );
    carbineSight.position.set(0, 0.005, 0.075);
    this.carbineModel.add(carbineSight);

    this.gun.position.set(-0.04, -0.105, 0.045);
    this.gun.rotation.x = -0.15;
    this.gun.visible = this.armed;
    this.gun.add(this.pistolModel, this.revolverModel, this.carbineModel);
    this.rig.rightHand.add(this.gun);
  }

  private buildMachete(): void {
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.035, 0.62, 0.1),
      new THREE.MeshStandardMaterial({ color: 0xc8ccd0, roughness: 0.28, metalness: 0.75 })
    );
    blade.position.set(0, -0.36, 0.02);
    this.machete.add(blade);
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.052, 0.16, 4),
      new THREE.MeshStandardMaterial({ color: 0xb8bcc0, roughness: 0.3, metalness: 0.7 })
    );
    tip.position.set(0, -0.72, 0.02);
    tip.rotation.y = Math.PI / 4;
    this.machete.add(tip);
    const handle = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.2, 0.07),
      new THREE.MeshStandardMaterial({ color: 0x3a2518, roughness: 0.9 })
    );
    handle.position.set(0, 0.0, 0.02);
    this.machete.add(handle);
    this.machete.position.set(-0.04, -0.09, 0.015);
    this.machete.rotation.x = -0.2;
    this.machete.visible = false;
    this.rig.rightHand.add(this.machete);
  }

  setWeapon(id: WeaponId): void {
    this.currentWeapon = id;
    const melee = id === 'machete';
    this.gun.visible = this.armed && !melee && !this.riding;
    this.machete.visible = this.armed && melee && !this.riding;
    this.gun.scale.set(1, 1, 1);
    // Hand-bone mount: offsets are relative to the wrist, tuned so each grip
    // sits in the palm where the curled fingers wrap (the old forearm offsets
    // hung beside the hand).
    this.gun.position.set(-0.04, -0.105, 0.045);
    this.muzzleAnchor.position.set(0, -0.06, 0.075);
    this.pistolModel.visible = id !== 'revolver' && id !== 'carbine';
    this.revolverModel.visible = id === 'revolver';
    this.carbineModel.visible = id === 'carbine';
    if (id === 'smg') {
      this.gun.scale.set(1.04, 1.05, 1.4);
      this.gun.position.set(-0.04, -0.11, 0.075);
      this.muzzleAnchor.position.set(0, -0.06, 0.08);
    } else if (id === 'shotgun') {
      this.gun.scale.set(1.16, 1.12, 1.75);
      this.gun.position.set(-0.04, -0.11, 0.135);
      this.muzzleAnchor.position.set(0, -0.06, 0.09);
    } else if (id === 'rifle') {
      this.gun.scale.set(1.0, 1.12, 2.1);
      this.gun.position.set(-0.04, -0.11, 0.195);
      this.muzzleAnchor.position.set(0, -0.06, 0.1);
    } else if (id === 'revolver') {
      this.gun.position.set(-0.04, -0.105, 0.045);
      this.muzzleAnchor.position.set(0, -0.035, 0.22);
    } else if (id === 'carbine') {
      this.gun.scale.set(1.05, 1.05, 1.1);
      this.gun.position.set(-0.04, -0.11, 0.075);
      this.muzzleAnchor.position.set(0, -0.045, 0.49);
    }
  }

  get weaponId(): WeaponId {
    return this.currentWeapon;
  }

  setCrouched(active: boolean): void {
    if (this.crouched === active) return;
    this.crouched = active;
    if (active) this.aimTimer = 0;
  }

  toggleCrouch(): void {
    this.setCrouched(!this.crouched);
  }

  /** Stand up instantly (leaving a vehicle/house must never stay crouched). */
  clearCrouch(): void {
    this.setCrouched(false);
    this.crouchBlend = 0;
  }

  setArmed(active: boolean): void {
    if (this.armed === active) return;
    this.armed = active;
    const melee = this.currentWeapon === 'machete';
    this.gun.visible = active && !melee && !this.riding;
    this.machete.visible = active && melee && !this.riding;
    if (active) {
      this.punchTimer = 0;
      this.punchImpacted = false;
      this.punchImpactPending = false;
      this.aimTimer = 0.3;
    } else {
      this.aiming = false;
      this.aimTimer = 0;
      this.flashTimer = 0;
      this.muzzleFlash.visible = false;
    }
  }

  setAiming(active: boolean): void {
    if (this.aiming === active) return;
    this.aiming = active;
    if (active) this.aimTimer = Math.max(this.aimTimer, 0.1);
  }

  faceYaw(yaw: number): void {
    this.yaw = yaw;
    this.group.rotation.y = yaw;
  }

  toggleArmed(): void {
    this.setArmed(!this.armed);
  }

  /** Hides carried weapons while the player is sitting on a bike, and resets vehicle poses when false. */
  setRiding(active: boolean): void {
    if (!active) {
      this.rig.model.pose = 'none';
      this.rig.model.driveSteer = 0;
    }
    if (this.riding === active) return;
    this.riding = active;
    if (active) this.rig.model.pose = 'ride';
    const melee = this.currentWeapon === 'machete';
    this.gun.visible = !active && this.armed && !melee;
    this.machete.visible = !active && this.armed && melee;
    if (active) {
      this.aiming = false;
      this.aimTimer = 0;
      this.flashTimer = 0;
      this.muzzleFlash.visible = false;
    }
  }

  /**
   * Seated riding pose: hips on the saddle, knees clamped around the tank,
   * boots on the pegs and both hands reaching the bars. Called every frame
   * while driving an okada (no walk animator). The Z signs splay the limbs
   * outward; the old inverted signs crossed them into the bike's centreline.
   */
  ridePose(steer: number): void {
    const rig = this.rig;
    const lean = steer * 0.1;
    rig.torso.position.y = 0.9;
    // Pelvis stays level (legs and boots keep their pegs); the forward lean
    // and steering reach come from the spine and straight arms. The values
    // are tuned so the wrists land on the okada grips in the rider test.
    rig.torso.rotation.set(0, lean, 0);
    rig.spine.rotation.set(0.55, 0, 0);
    rig.leftLeg.rotation.set(-0.85, 0, 0.5);
    rig.rightLeg.rotation.set(-0.85, 0, -0.5);
    rig.leftKnee.rotation.x = -0.05;
    rig.rightKnee.rotation.x = -0.05;
    if (rig.leftFoot) rig.leftFoot.rotation.set(0, 0, 0);
    if (rig.rightFoot) rig.rightFoot.rotation.set(0, 0, 0);
    rig.leftArm.rotation.set(-1.7, 0, 0);
    rig.rightArm.rotation.set(-1.7, 0, 0);
    rig.leftElbow.rotation.x = 0;
    rig.rightElbow.rotation.x = 0;
    rig.head.rotation.set(-0.16, 0, 0);
  }

  /**
   * Skydiving pose while the player is in freefall: arms and legs splayed,
   * with a little windbuffet sway so it does not look frozen.
   */
  freefallPose(time: number): void {
    const rig = this.rig;
    const sway = Math.sin(time * 2.2) * 0.09;
    rig.torso.position.y = 0.9;
    rig.torso.rotation.set(0, 0, 0.1 + sway * 0.3);
    rig.spine.rotation.set(0.18, 0, 0);
    // Outward splay: the left limbs sit at +X and the right at -X, so the
    // rotation.z signs must point away from the body. The old inverted signs
    // crossed the arms and legs into an X instead of a skydiving starfish.
    rig.leftLeg.rotation.set(0.34, 0, 0.52);
    rig.rightLeg.rotation.set(0.34, 0, -0.52);
    rig.leftKnee.rotation.x = 0.92;
    rig.rightKnee.rotation.x = 0.92;
    rig.leftArm.rotation.set(-2.2 + sway, 0, 1.28);
    rig.rightArm.rotation.set(-2.2 - sway, 0, -1.28);
    rig.leftElbow.rotation.x = -0.28;
    rig.rightElbow.rotation.x = -0.28;
    rig.head.rotation.set(0.22, 0, 0);
  }

  /** Hanging from the canopy with both hands on the risers. */
  canopyPose(steer: number): void {
    const rig = this.rig;
    rig.torso.position.y = 0.9;
    rig.torso.rotation.set(0, steer * 0.08, steer * 0.05);
    rig.spine.rotation.set(-0.06, 0, 0);
    // Keep the dangling legs apart under the canopy (the inverted signs used
    // to cross them, which read as another X pose after the chute deployed).
    rig.leftLeg.rotation.set(-0.12, 0, 0.18);
    rig.rightLeg.rotation.set(-0.12, 0, -0.18);
    rig.leftKnee.rotation.x = 0.24;
    rig.rightKnee.rotation.x = 0.24;
    rig.leftArm.rotation.set(-0.35, 0, -2.55);
    rig.rightArm.rotation.set(-0.35, 0, 2.55);
    rig.leftElbow.rotation.x = -0.18;
    rig.rightElbow.rotation.x = -0.18;
    rig.head.rotation.set(0.05, 0, 0);
  }

  punch(): void {
    if (this.punchTimer > 0.18 || !this.onGround || this.armed) return;
    this.setCrouched(false);
    this.punchTimer = 0.45;
    this.punchImpacted = false;
    this.punchImpactPending = false;
    this.aiming = false;
    this.aimTimer = 0;
  }

  meleeSwing(): boolean {
    if (!this.armed || this.currentWeapon !== 'machete') return false;
    if (this.punchTimer > 0.18 || !this.onGround) return false;
    this.setCrouched(false);
    this.punchTimer = 0.4;
    this.punchImpacted = false;
    this.punchImpactPending = false;
    this.aiming = false;
    this.aimTimer = 0;
    return true;
  }

  consumePunchImpact(): boolean {
    const hit = this.punchImpactPending;
    this.punchImpactPending = false;
    return hit;
  }

  forceAimPose(): void {
    this.punchTimer = 0;
    this.aimTimer = 10;
    this.animate(0.001);
  }

  shoot(): boolean {
    if (!this.armed || this.currentWeapon === 'machete' || this.punchTimer > 0.12) return false;
    this.aimTimer = 0.4;
    this.flashTimer = 0.06;
    this.muzzleFlash.visible = true;
    return true;
  }

  jump(): boolean {
    if (!this.onGround) return false;
    this.setCrouched(false);
    this.onGround = false;
    this.verticalVelocity = 7.4;
    return true;
  }

  resetActions(): void {
    this.crouched = false;
    this.crouchBlend = 0;
    this.punchTimer = 0;
    this.punchImpacted = false;
    this.punchImpactPending = false;
    this.aiming = false;
    this.aimTimer = 0;
    this.flashTimer = 0;
    this.muzzleFlash.visible = false;
    this.jumpOffset = 0;
    this.verticalVelocity = 0;
    this.onGround = true;
    this.rig.model.update(0.016, 0);
  }

  getMuzzleWorldPosition(): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.muzzleAnchor.getWorldPosition(this.muzzleWorld);
  }

  update(dt: number, move: PlayerMoveInput, camYaw: number): void {
    const fwd = new THREE.Vector3(-Math.sin(camYaw), 0, -Math.cos(camYaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const dir = new THREE.Vector3()
      .addScaledVector(fwd, -move.y)
      .addScaledVector(right, move.x);
    const input = Math.min(1, dir.length());
    if (input > 0.001) dir.normalize();

    const runSpeed = this.crouched ? 1.55 : move.sprint ? 6.4 : 3.2;
    const targetSpeed = input * runSpeed;
    const targetVel = dir.multiplyScalar(targetSpeed);
    const lerp = 1 - Math.exp(-12 * dt);
    this.velocity.lerp(targetVel, lerp);
    this.speed = this.velocity.length();
    this.group.position.addScaledVector(this.velocity, dt);

    if (!this.onGround) {
      this.verticalVelocity -= 22 * dt;
      this.jumpOffset += this.verticalVelocity * dt;
      if (this.jumpOffset <= 0) {
        this.jumpOffset = 0;
        this.verticalVelocity = 0;
        this.onGround = true;
      }
    }

    if (this.speed > 0.25) {
      const targetYaw = Math.atan2(this.velocity.x, this.velocity.z);
      this.yaw = lerpAngle(this.yaw, targetYaw, 1 - Math.exp(-14 * dt));
      this.group.rotation.y = this.yaw;
    }

    this.animate(dt);
  }

  private animate(dt: number): void {
    const rig = this.rig;
    this.punchTimer = Math.max(0, this.punchTimer - dt);
    this.aimTimer = Math.max(0, this.aimTimer - dt);
    this.flashTimer = Math.max(0, this.flashTimer - dt);
    if (this.flashTimer <= 0) this.muzzleFlash.visible = false;

    const speedFactor = this.onGround ? this.speed : 1;
    this.rig.model.update(dt, speedFactor);

    const crouchTarget = this.crouched && this.onGround ? 1 : 0;
    this.crouchBlend += (crouchTarget - this.crouchBlend) * (1 - Math.exp(-11 * dt));
    if (this.crouchBlend > 0.001) {
      const crouch = this.crouchBlend;
      rig.torso.position.y -= 0.29 * crouch;
      rig.spine.rotation.x += 0.17 * crouch;
      rig.leftLeg.rotation.x -= 0.5 * crouch;
      rig.rightLeg.rotation.x -= 0.5 * crouch;
      rig.leftKnee.rotation.x += 0.95 * crouch;
      rig.rightKnee.rotation.x += 0.95 * crouch;
      rig.leftArm.rotation.x += 0.12 * crouch;
      rig.rightArm.rotation.x += 0.12 * crouch;
    }

    if (!this.onGround) {
      rig.leftKnee.rotation.x = 0.55;
      rig.rightKnee.rotation.x = 0.35;
      rig.leftLeg.rotation.x = -0.35;
      rig.rightLeg.rotation.x = 0.2;
      rig.leftArm.rotation.x = -0.5;
      rig.rightArm.rotation.x = -0.3;
    }

    if (this.punchTimer > 0) {
      const elapsed = 0.45 - this.punchTimer;
      if (!this.punchImpacted && elapsed >= 0.15) {
        this.punchImpacted = true;
        this.punchImpactPending = true;
      }
      const t = elapsed / 0.45;
      const curve = Math.sin(Math.min(1, t * 1.55) * Math.PI);
      rig.rightArm.rotation.x = -1.9 * curve;
      rig.rightArm.rotation.z = -0.3 * curve;
      rig.rightElbow.rotation.x = -0.1 + curve * 0.1;
      rig.spine.rotation.y = -0.4 * curve;
    }

    // Blend the aim pose in and out instead of snapping the arms to it.
    const aimTarget = this.punchTimer <= 0 && (this.aiming || this.aimTimer > 0) ? 1 : 0;
    this.aimBlend += (aimTarget - this.aimBlend) * (1 - Math.exp(-14 * dt));
    if (this.aimBlend > 0.001) {
      const a = this.aimBlend;
      rig.rightArm.rotation.x = lerpAngle(rig.rightArm.rotation.x, -1.42, a);
      rig.rightArm.rotation.z = lerpAngle(rig.rightArm.rotation.z, -0.1, a);
      rig.rightElbow.rotation.x = lerpAngle(rig.rightElbow.rotation.x, -0.05, a);
      rig.leftArm.rotation.x = lerpAngle(rig.leftArm.rotation.x, -0.55, a);
      rig.leftElbow.rotation.x = lerpAngle(rig.leftElbow.rotation.x, -1.0, a);
      rig.spine.rotation.y = lerpAngle(rig.spine.rotation.y, -0.12, a);
    }
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
