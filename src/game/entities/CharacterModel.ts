import * as THREE from 'three';
import {
  computeBodyMetrics,
  type BodyMetrics
} from './CharacterAnatomy.ts';
import {
  buildCharacterGeometry,
  type CharacterBuildParts,
  type CharacterBuildStyle
} from './CharacterGeometry.ts';
import {
  buildFacePlane,
  getFaceTexture,
  type FaceStyle
} from './FaceTexture.ts';
import { skinToneHex } from './CharacterSkin.ts';

/**
 * A character rig. The joint fields are THREE.Bone instances at runtime but
 * typed as Group so all existing gameplay/prop code keeps compiling unchanged —
 * Bone and Group share the same Object3D animation API.
 */
export interface CharacterRig {
  group: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftElbow: THREE.Group;
  rightElbow: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftKnee: THREE.Group;
  rightKnee: THREE.Group;
  leftFoot?: THREE.Group;
  rightFoot?: THREE.Group;
  height: number;
}

export interface CharacterColors {
  skin: number;
  shirt: number;
  pants: number;
  shoes: number;
  accent?: number;
  hair?: number;
  chain?: number;
}

export interface CharacterStyle {
  build?: number;
  bodyType?: 'average' | 'athletic' | 'muscular' | 'heavy';
  gender?: 'male' | 'female';
  outfit?: 'button-up' | 'graphic-tee' | 'senator' | 'kaftan' | 'agbero-vest';
  footwear?: 'sneakers' | 'slides';
  hairStyle?: 'fade' | 'afro' | 'bald' | 'braids' | 'bob' | 'long' | 'ponytail';
  cap?: boolean;
  capColor?: number;
  capStyle?: 'snapback' | 'northern';
  capBackwards?: boolean;
  headwrap?: boolean;
  headwrapColor?: number;
  glasses?: boolean;
  vest?: boolean;
  vestColor?: number;
  reflectiveVest?: boolean;
  sleeves?: 'short' | 'long' | 'tank';
  bottoms?: 'long' | 'shorts';
  beard?: boolean;
  stubble?: boolean;
  earring?: boolean;
  /** Deep character-creator details. All optional for existing NPCs. */
  hairColor?: number;
  accentColor?: number;
  faceShape?: 'oval' | 'round' | 'square' | 'long';
  eyeShape?: 'standard' | 'wide' | 'narrow' | 'sharp';
  browStyle?: 'soft' | 'straight' | 'angled' | 'thick';
  noseShape?: 'small' | 'straight' | 'wide' | 'hooked';
  shoulderScale?: number;
  print?: number;
}

const BASE_HEIGHT = 1.82;
/** One shared lift so the player and every NPC read taller in world space. */
const CHARACTER_HEIGHT_BOOST = 1.05;
export const HIP_HEIGHT = 0.9;

const bodyMaterial = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.82,
  metalness: 0.02
});

interface SkeletonParts {
  bones: THREE.Bone[];
  torso: THREE.Bone;
  head: THREE.Bone;
  leftArm: THREE.Bone;
  rightArm: THREE.Bone;
  leftElbow: THREE.Bone;
  rightElbow: THREE.Bone;
  leftLeg: THREE.Bone;
  rightLeg: THREE.Bone;
  leftKnee: THREE.Bone;
  rightKnee: THREE.Bone;
  leftFoot: THREE.Bone;
  rightFoot: THREE.Bone;
}

function buildSkeleton(metrics: BodyMetrics): SkeletonParts {
  const root = new THREE.Bone();
  root.name = 'root';

  const torso = new THREE.Bone();
  torso.name = 'torso';
  torso.position.set(0, metrics.hipY, 0);
  root.add(torso);

  const head = new THREE.Bone();
  head.name = 'head';
  head.position.set(0, metrics.neckY, 0);
  torso.add(head);

  const leftArm = new THREE.Bone();
  leftArm.name = 'leftArm';
  leftArm.position.set(metrics.shoulderX, metrics.shoulderY, 0);
  torso.add(leftArm);

  const rightArm = new THREE.Bone();
  rightArm.name = 'rightArm';
  rightArm.position.set(-metrics.shoulderX, metrics.shoulderY, 0);
  torso.add(rightArm);

  const leftElbow = new THREE.Bone();
  leftElbow.name = 'leftElbow';
  leftElbow.position.set(0, -0.265 * metrics.armScale, 0);
  leftArm.add(leftElbow);

  const rightElbow = new THREE.Bone();
  rightElbow.name = 'rightElbow';
  rightElbow.position.set(0, -0.265 * metrics.armScale, 0);
  rightArm.add(rightElbow);

  const leftLeg = new THREE.Bone();
  leftLeg.name = 'leftLeg';
  leftLeg.position.set(metrics.hipX, metrics.hipY, 0);
  root.add(leftLeg);

  const rightLeg = new THREE.Bone();
  rightLeg.name = 'rightLeg';
  rightLeg.position.set(-metrics.hipX, metrics.hipY, 0);
  root.add(rightLeg);

  const leftKnee = new THREE.Bone();
  leftKnee.name = 'leftKnee';
  leftKnee.position.set(0, -0.375 * metrics.legScale, 0);
  leftLeg.add(leftKnee);

  const rightKnee = new THREE.Bone();
  rightKnee.name = 'rightKnee';
  rightKnee.position.set(0, -0.375 * metrics.legScale, 0);
  rightLeg.add(rightKnee);

  const leftFoot = new THREE.Bone();
  leftFoot.name = 'leftFoot';
  leftFoot.position.set(0, -0.375 * metrics.legScale, 0);
  leftKnee.add(leftFoot);

  const rightFoot = new THREE.Bone();
  rightFoot.name = 'rightFoot';
  rightFoot.position.set(0, -0.375 * metrics.legScale, 0);
  rightKnee.add(rightFoot);

  const bones = [
    root, torso, head,
    leftArm, leftElbow, rightArm, rightElbow,
    leftLeg, leftKnee, leftFoot, rightLeg, rightKnee, rightFoot
  ];

  return {
    bones, torso, head, leftArm, rightArm, leftElbow, rightElbow,
    leftLeg, rightLeg, leftKnee, rightKnee, leftFoot, rightFoot
  };
}

/** Add a rigid accessory mesh attached to a bone (no skinning needed). */
function addAccessory(
  parent: THREE.Bone,
  geometry: THREE.BufferGeometry,
  color: number,
  x: number, y: number, z: number
): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.72 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function addAccessories(
  skeleton: SkeletonParts,
  metrics: BodyMetrics,
  colors: CharacterColors,
  style: CharacterStyle
): void {
  const accent = style.accentColor ?? colors.accent ?? 0xf2f0e6;
  const hs = metrics.headScale;

  // Caps and headwraps. Sized against the shared head profile so they sit on
  // the skull instead of floating around it.
  if (style.headwrap) {
    const color = style.headwrapColor ?? 0xd4a12f;
    addAccessory(skeleton.head, new THREE.SphereGeometry(0.082 * hs, 12, 8), color, 0, 0.206, -0.008)
      .scale.set(1.06, 0.86, 1.3);
    addAccessory(skeleton.head, new THREE.CylinderGeometry(0.085, 0.079, 0.03, 12), color, 0, 0.152, -0.012);
    addAccessory(skeleton.head, new THREE.SphereGeometry(0.04, 10, 7), color, 0.066, 0.172, -0.088)
      .scale.set(1.1, 0.9, 1);
  } else if (style.cap) {
    const capColor = style.capColor ?? 0x17181c;
    addAccessory(skeleton.head, new THREE.SphereGeometry(0.08 * hs, 12, 8), capColor, 0, 0.2, -0.008)
      .scale.set(1.06, 0.82, 1.32);
    const brimZ = style.capBackwards ? -0.118 : 0.112;
    addAccessory(skeleton.head, new THREE.BoxGeometry(0.158, 0.02, 0.105), capColor, 0, 0.192, brimZ);
    addAccessory(skeleton.head, new THREE.CylinderGeometry(0.012, 0.012, 0.01, 8),
      new THREE.Color(capColor).multiplyScalar(1.25).getHex(), 0, 0.262, -0.008);
  }

  // Earring.
  if (style.earring) {
    addAccessory(skeleton.head, new THREE.SphereGeometry(0.008, 6, 5), accent, 0.089 * hs, 0.108, -0.004);
  }

  // Watch / bracelet glow handled in body geometry; nothing extra needed here.
}

/**
 * Build a complete, skinned GTA-SA-style character. One body draw call, one
 * face overlay, and a handful of cheap accessories. Joint names match the old
 * rig so every animator and prop attachment keeps working.
 */
export function createCharacter(
  colors: CharacterColors,
  height = BASE_HEIGHT,
  style: CharacterStyle = {}
): CharacterRig {
  const renderHeight = (Number.isFinite(height) ? height : BASE_HEIGHT) * CHARACTER_HEIGHT_BOOST;
  const metrics = computeBodyMetrics({
    gender: style.gender,
    bodyType: style.bodyType,
    build: style.build,
    shoulderScale: style.shoulderScale
  }, renderHeight);

  const group = new THREE.Group();
  const skeleton = buildSkeleton(metrics);

  const parts: CharacterBuildParts = {
    skin: colors.skin,
    shirt: colors.shirt,
    pants: colors.pants,
    shoes: colors.shoes,
    accent: style.accentColor ?? colors.accent ?? 0xf2f0e6,
    hair: style.hairColor ?? colors.hair ?? 0x15110d
  };
  const buildStyle: CharacterBuildStyle = {
    bodyType: style.bodyType,
    outfit: style.outfit,
    footwear: style.footwear,
    sleeves: style.sleeves,
    bottoms: style.bottoms,
    hairStyle: style.hairStyle,
    faceShape: style.faceShape,
    vest: style.vest,
    vestColor: style.vestColor,
    print: style.print,
    shoulderScale: style.shoulderScale
  };

  const geometry = buildCharacterGeometry(metrics, parts, buildStyle);
  const skeletonData = new THREE.Skeleton(skeleton.bones);
  const body = new THREE.SkinnedMesh(geometry, bodyMaterial);
  body.name = 'body';
  body.castShadow = true;
  body.receiveShadow = true;

  // Skeleton.calculateInverses() reads bone.matrixWorld, so update the whole
  // hierarchy before binding. Otherwise the inverse bind matrices are identity
  // and every skinned vertex is displaced by the bone's bind translation.
  group.add(skeleton.bones[0]);
  group.add(body);
  group.updateMatrixWorld(true);
  body.bind(skeletonData);

  // Scale to the requested height (bind already done in normalized space).
  const bbox = new THREE.Box3().setFromObject(body);
  const measured = bbox.max.y - bbox.min.y;
  const scale = measured > 0.01 ? renderHeight / measured : 1;
  group.scale.setScalar(scale);
  group.position.y = -bbox.min.y * scale;

  // Face overlay: transparent canvas texture on a curved plane at the head.
  const faceStyle: FaceStyle = {
    eyeShape: style.eyeShape,
    browStyle: style.browStyle,
    noseShape: style.noseShape,
    faceShape: style.faceShape,
    beard: style.beard,
    stubble: style.stubble,
    glasses: style.glasses,
    earring: style.earring,
    hairColor: style.hairColor ?? colors.hair,
    accentColor: style.accentColor ?? colors.accent
  };
  const faceTexture = getFaceTexture(skinToneHex(colors.skin), faceStyle, metrics);
  if (faceTexture) {
    const faceMat = new THREE.MeshStandardMaterial({
      map: faceTexture,
      transparent: true,
      depthWrite: false,
      roughness: 0.85,
      metalness: 0,
      side: THREE.DoubleSide
    });
    const face = new THREE.Mesh(buildFacePlane(metrics), faceMat);
    face.name = 'face';
    skeleton.head.add(face);
  }

  addAccessories(skeleton, metrics, colors, style);

  return {
    group,
    torso: skeleton.torso as unknown as THREE.Group,
    head: skeleton.head as unknown as THREE.Group,
    leftArm: skeleton.leftArm as unknown as THREE.Group,
    rightArm: skeleton.rightArm as unknown as THREE.Group,
    leftElbow: skeleton.leftElbow as unknown as THREE.Group,
    rightElbow: skeleton.rightElbow as unknown as THREE.Group,
    leftLeg: skeleton.leftLeg as unknown as THREE.Group,
    rightLeg: skeleton.rightLeg as unknown as THREE.Group,
    leftKnee: skeleton.leftKnee as unknown as THREE.Group,
    rightKnee: skeleton.rightKnee as unknown as THREE.Group,
    leftFoot: skeleton.leftFoot as unknown as THREE.Group,
    rightFoot: skeleton.rightFoot as unknown as THREE.Group,
    height: renderHeight
  };
}

/**
 * Weighted humanoid animation. Locomotion is a smooth blend of walk and run,
 * with heel lift, hip sway and arm counter-swing. Pose offsets are applied by
 * Player on top of this base so aiming/crouching no longer snap.
 */
export class HumanoidAnimator {
  phase = 0;
  private idleTime = Math.random() * 10;
  private blend = 0;

  constructor(offset = Math.random() * Math.PI * 2) {
    this.phase = offset;
  }

  update(rig: CharacterRig, dt: number, speed: number, _maxSpeed: number): void {
    // Use real speed for the cadence instead of speed/maxSpeed. Callers pass
    // wildly different maxSpeeds (1.8 for pedestrians, 6.4 for the player), so
    // normalising made a slow pedestrian walk with a sprinter's 1.7 Hz stride.
    const pace = Math.min(speed, 6.4);
    // This is also the exact blend the current walk uses, so the walk pose
    // stays pixel-for-pixel identical. It only reaches 1 at sprint speed,
    // where the dedicated run pose below takes over completely.
    const run = Math.min(1, Math.max(0, (speed - 3.1) / 3.1));
    const gait = Math.min(1, speed / 0.7);
    this.idleTime += dt;
    // A run has a much quicker turnover than a fast walk.
    if (speed > 0.08) this.phase += dt * (4.6 + pace * 1.3 + run * 3.5);

    // Smooth the gait transition so stopping/starting does not pop.
    this.blend += (gait - this.blend) * (1 - Math.exp(-9 * dt));
    const g = this.blend;
    const s = Math.sin(this.phase);
    const c = Math.cos(this.phase);
    const mix = (walk: number, running: number): number => walk + (running - walk) * run;

    const breath = Math.sin(this.idleTime * 1.6) * 0.006 * (1 - g);

    // ---- WALK: unchanged, flat-footed, relaxed arms.
    const wStride = (0.26 + pace * 0.045 + run * 0.15) * g;
    const wSwing = s * wStride;
    const wLiftL = Math.max(0, -c);
    const wLiftR = Math.max(0, c);
    const wKneeBase = 0.03 + 0.04 * g;
    const wKneeRange = 0.16 + 0.32 * run;
    const wKneeL = wKneeBase + Math.pow(wLiftL, 1.3) * wKneeRange;
    const wKneeR = wKneeBase + Math.pow(wLiftR, 1.3) * wKneeRange;

    // ---- RUN: high knee recovery, big thigh swing, bent pumping arms and a
    // visible airborne hop. This is a different silhouette, not a sped-up walk.
    const rSwing = s * 0.86 * g;
    const rLiftL = Math.max(0, -c);
    const rLiftR = Math.max(0, c);
    const rKneeL = 0.12 + Math.pow(rLiftL, 1.05) * 1.05 * g;
    const rKneeR = 0.12 + Math.pow(rLiftR, 1.05) * 1.05 * g;

    const swing = mix(wSwing, rSwing);
    const kneeL = mix(wKneeL, rKneeL);
    const kneeR = mix(wKneeR, rKneeR);
    const liftL = mix(wLiftL, rLiftL);
    const liftR = mix(wLiftR, rLiftR);

    rig.leftLeg.rotation.x = swing;
    rig.rightLeg.rotation.x = -swing;
    rig.leftKnee.rotation.x = kneeL;
    rig.rightKnee.rotation.x = kneeR;
    rig.leftLeg.rotation.z = mix(0.02 + g * 0.012, 0.01);
    rig.rightLeg.rotation.z = mix(-0.02 - g * 0.012, -0.01);

    if (rig.leftFoot && rig.rightFoot) {
      // Walking keeps the sole flat; running lets the toe drop on the backswing.
      const flat = 1 - run * 0.55;
      rig.leftFoot.rotation.x = -(swing + kneeL) * flat - liftL * 0.04 - run * 0.18;
      rig.rightFoot.rotation.x = -(-swing + kneeR) * flat - liftR * 0.04 - run * 0.18;
      rig.leftFoot.rotation.z = -rig.leftLeg.rotation.z * 0.5;
      rig.rightFoot.rotation.z = -rig.rightLeg.rotation.z * 0.5;
    }

    const wArmSwing = wSwing * (0.72 + run * 0.24);
    const rArmSwing = rSwing * 1.15;
    const armSwing = mix(wArmSwing, rArmSwing);
    rig.leftArm.rotation.x = -armSwing + breath * 0.5 * (1 - run);
    rig.rightArm.rotation.x = armSwing - breath * 0.5 * (1 - run);
    // Elbows stay tucked and bent ~90 degrees through the whole run cycle.
    rig.leftArm.rotation.z = mix(-0.01 + breath * 0.35 + g * 0.015, -0.07);
    rig.rightArm.rotation.z = mix(0.01 - breath * 0.35 - g * 0.015, 0.07);
    rig.leftElbow.rotation.x = mix(
      -0.12 - Math.max(0, wArmSwing) * (0.45 + run * 0.45),
      -1.15 - Math.max(0, rArmSwing) * 0.25
    );
    rig.rightElbow.rotation.x = mix(
      -0.12 - Math.max(0, -wArmSwing) * (0.45 + run * 0.45),
      -1.15 - Math.max(0, -rArmSwing) * 0.25
    );

    // Pelvis/chest counter-rotation and a real hop: both feet leave the ground
    // on the upstroke, then the body drops on the landing stroke.
    const groundDrop = (1 - Math.cos(swing)) * 0.1;
    const wBob = 0.014 * Math.cos(this.phase * 2) * g
      + run * Math.max(0, s) * 0.045;
    const rBob = (0.085 * Math.max(0, s) - 0.025 * Math.max(0, -s)) * g;
    rig.torso.position.y = HIP_HEIGHT - groundDrop * (1 - run * 0.6) + breath + mix(wBob, rBob);
    rig.torso.rotation.x = mix(0.02 * g + run * 0.17, 0.3 * g);
    rig.torso.rotation.z = Math.sin(this.phase) * 0.035 * g + Math.sin(this.idleTime * 0.7) * 0.012 * (1 - g);
    rig.torso.rotation.y = Math.sin(this.phase) * 0.07 * g;

    // Head stays level and glances around while idle.
    rig.head.rotation.x = mix(-0.02 * g - run * 0.08, -0.12 * g);
    rig.head.rotation.y = Math.sin(this.idleTime * 0.6) * 0.16 * (1 - g) - Math.sin(this.phase) * 0.03 * g;
    rig.head.rotation.z = -rig.torso.rotation.z * 0.4;
  }
}
