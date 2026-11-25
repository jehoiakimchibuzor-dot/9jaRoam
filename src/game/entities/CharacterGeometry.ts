import * as THREE from 'three';
import {
  BONE,
  HEAD_HALF_DEPTH,
  HEAD_HALF_WIDTH,
  HEAD_PROFILE,
  type BoneIndex,
  type BodyMetrics
} from './CharacterAnatomy.ts';
import { skinToneColor } from './CharacterSkin.ts';

export interface CharacterRing {
  x: number;
  y: number;
  z: number;
  rx: number;
  rz: number;
  bone: BoneIndex;
  blendBone?: BoneIndex;
  blend?: number;
  color: THREE.Color;
}

/**
 * Accumulates lofted rings into a single skinned BufferGeometry with vertex
 * colours. A whole character body costs one draw call and skin weights blend
 * at joints so limbs bend smoothly instead of rotating rigid cylinders.
 */
class SkinnedBuilder {
  private positions: number[] = [];
  private uvs: number[] = [];
  private colors: number[] = [];
  private skinIndices: number[] = [];
  private skinWeights: number[] = [];
  private indices: number[] = [];

  addTube(rings: CharacterRing[], radial: number, capStart = false, capEnd = false): void {
    if (rings.length < 2) return;
    // Winding and caps below assume bottom -> top. Some callers (forearms,
    // shins, sphere latitude stacks) are authored top -> bottom, so normalise.
    const ordered = rings[rings.length - 1].y >= rings[0].y ? rings : [...rings].reverse();
    const base = this.positions.length / 3;

    for (let r = 0; r < ordered.length; r += 1) {
      const ring = ordered[r];
      for (let j = 0; j < radial; j += 1) {
        const a = (j / radial) * Math.PI * 2;
        this.positions.push(
          ring.x + Math.cos(a) * ring.rx,
          ring.y,
          ring.z + Math.sin(a) * ring.rz
        );
        this.uvs.push(j / radial, r / (ordered.length - 1));
        this.colors.push(ring.color.r, ring.color.g, ring.color.b);
        const blend = ring.blend ?? 0;
        this.skinIndices.push(ring.bone, ring.blendBone ?? ring.bone, 0, 0);
        this.skinWeights.push(1 - blend, blend, 0, 0);
      }
    }

    for (let r = 0; r < ordered.length - 1; r += 1) {
      for (let j = 0; j < radial; j += 1) {
        const a = base + r * radial + j;
        const b = base + r * radial + ((j + 1) % radial);
        const c = base + (r + 1) * radial + j;
        const d = base + (r + 1) * radial + ((j + 1) % radial);
        // Rings run bottom -> top, angles counter-clockwise from above.
        // (a,c,b) gives outward-facing normals on the shell.
        this.indices.push(a, c, b, b, c, d);
      }
    }

    if (capStart) {
      const center = this.positions.length / 3;
      const first = ordered[0];
      this.positions.push(first.x, first.y, first.z);
      this.uvs.push(0.5, 0.5);
      this.colors.push(first.color.r, first.color.g, first.color.b);
      this.skinIndices.push(first.bone, first.blendBone ?? first.bone, 0, 0);
      this.skinWeights.push(1 - (first.blend ?? 0), first.blend ?? 0, 0, 0);
      for (let j = 0; j < radial; j += 1) {
        this.indices.push(center, base + j, base + ((j + 1) % radial));
      }
    }

    if (capEnd) {
      const center = this.positions.length / 3;
      const last = ordered[ordered.length - 1];
      this.positions.push(last.x, last.y, last.z);
      this.uvs.push(0.5, 0.5);
      this.colors.push(last.color.r, last.color.g, last.color.b);
      this.skinIndices.push(last.bone, last.blendBone ?? last.bone, 0, 0);
      this.skinWeights.push(1 - (last.blend ?? 0), last.blend ?? 0, 0, 0);
      const top = base + (ordered.length - 1) * radial;
      for (let j = 0; j < radial; j += 1) {
        this.indices.push(center, top + ((j + 1) % radial), top + j);
      }
    }
  }

  /** Add a sphere as a stack of latitude rings (all weighted to one bone). */
  addSphere(
    cx: number, cy: number, cz: number,
    radius: number, sx: number, sy: number, sz: number,
    color: THREE.Color,
    bone: BoneIndex,
    blendBone?: BoneIndex,
    blend = 0,
    lat = 6,
    radial = 10
  ): void {
    const rings: CharacterRing[] = [];
    for (let i = 0; i <= lat; i += 1) {
      const phi = (i / lat) * Math.PI;
      const y = Math.cos(phi) * radius * sy;
      const rr = Math.sin(phi) * radius;
      rings.push({
        x: cx, y: cy + y, z: cz,
        rx: Math.max(0.0001, rr * sx),
        rz: Math.max(0.0001, rr * sz),
        color, bone, blendBone, blend
      });
    }
    this.addTube(rings, radial, false, false);
  }

  /** Add an elliptical box approximated as a short, wide loft (belt/pocket detail). */
  addBlob(
    cx: number, cy: number, cz: number,
    rx: number, ry: number, rz: number,
    color: THREE.Color, bone: BoneIndex
  ): void {
    const rings: CharacterRing[] = [
      { x: cx, y: cy - ry, z: cz, rx: rx * 0.7, rz: rz * 0.7, color, bone },
      { x: cx, y: cy - ry * 0.6, z: cz, rx, rz, color, bone },
      { x: cx, y: cy + ry * 0.6, z: cz, rx, rz, color, bone },
      { x: cx, y: cy + ry, z: cz, rx: rx * 0.7, rz: rz * 0.7, color, bone }
    ];
    this.addTube(rings, 8, true, true);
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.skinWeights, 4));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

export interface CharacterBuildParts {
  skin: number;
  shirt: number;
  pants: number;
  shoes: number;
  accent: number;
  hair: number;
}

export interface CharacterBuildStyle {
  bodyType?: 'average' | 'athletic' | 'muscular' | 'heavy';
  outfit?: 'button-up' | 'graphic-tee' | 'senator' | 'kaftan' | 'agbero-vest';
  footwear?: 'sneakers' | 'slides';
  sleeves?: 'short' | 'long' | 'tank';
  bottoms?: 'long' | 'shorts';
  hairStyle?: 'fade' | 'afro' | 'bald' | 'braids' | 'bob' | 'long' | 'ponytail';
  faceShape?: 'oval' | 'round' | 'square' | 'long';
  vest?: boolean;
  vestColor?: number;
  glasses?: boolean;
  beard?: boolean;
  stubble?: boolean;
  earring?: boolean;
  chain?: boolean;
  print?: number;
  shoulderScale?: number;
}

const RADIAL = 12;

function col(hex: number): THREE.Color {
  return new THREE.Color(hex);
}

function shade(hex: number, factor: number): THREE.Color {
  return col(hex).multiplyScalar(factor);
}

/**
 * Build the complete skinned body geometry. Continuous lofts with blended skin
 * weights replace the old collection of rigid primitive meshes.
 */
export function buildCharacterGeometry(
  metrics: BodyMetrics,
  parts: CharacterBuildParts,
  style: CharacterBuildStyle
): THREE.BufferGeometry {
  const b = new SkinnedBuilder();
  const skinC = skinToneColor(parts.skin);
  const shirtC = col(parts.shirt);
  const shirtShade = shade(parts.shirt, 0.84);
  const shirtLight = shade(parts.shirt, 1.12);
  const pantsC = col(parts.pants);
  const pantsShade = shade(parts.pants, 0.78);
  const shoeC = col(parts.shoes);
  const accentC = col(parts.accent);

  const { hipY, shoulderY, neckY, chestR, waistR, pelvisR, depth } = metrics;
  const shoulderX = metrics.shoulderX;
  const hipX = metrics.hipX;
  const arm = metrics.armScale;
  const leg = metrics.legScale;
  const tank = style.sleeves === 'tank';
  const longSleeves = style.sleeves === 'long' || style.outfit === 'senator';
  const shorts = style.bottoms === 'shorts';

  // ------------------------------------------------------------- torso/pelvis
  const torsoRings: CharacterRing[] = [];
  // Crotch sits ~8 cm below the hip joint, not 17 — a low crotch makes the
  // thighs look short and the arms look like they dangle past the knees.
  const pelvisBottom = hipY - 0.115;
  const waistY = hipY + 0.09;
  const ribY = hipY + 0.23;
  const chestY = hipY + 0.33;
  const shoulderLineY = hipY + shoulderY;
  const collarY = hipY + neckY;
  const chestDepth = chestR * depth;

  torsoRings.push({
    x: 0, y: pelvisBottom, z: -0.004,
    rx: pelvisR * 0.72, rz: pelvisR * depth * 0.7,
    color: pantsC, bone: BONE.TORSO
  });
  // Seat: pushed back slightly so the side profile has a real glute curve.
  torsoRings.push({
    x: 0, y: hipY - 0.04, z: -0.014,
    rx: pelvisR, rz: pelvisR * depth,
    color: pantsC, bone: BONE.TORSO
  });
  torsoRings.push({
    x: 0, y: waistY, z: 0.002,
    rx: waistR, rz: waistR * depth,
    color: pantsC, bone: BONE.TORSO
  });
  // Shirt begins just above the waistband.
  torsoRings.push({
    x: 0, y: waistY + 0.012, z: 0.002,
    rx: waistR * 1.02, rz: waistR * depth * 1.02,
    color: shirtC, bone: BONE.TORSO
  });
  torsoRings.push({
    x: 0, y: ribY, z: 0.008,
    rx: (waistR + chestR) * 0.5 * 1.03, rz: (waistR + chestR) * 0.5 * depth,
    color: shirtC, bone: BONE.TORSO
  });
  // Chest bulge forward.
  torsoRings.push({
    x: 0, y: chestY, z: 0.014,
    rx: chestR, rz: chestDepth,
    color: shirtC, bone: BONE.TORSO
  });
  // Shoulder girdle. This ring must be *wider* than the chest, otherwise the
  // deltoid caps float beside a narrow cone and the arms look detached.
  torsoRings.push({
    x: 0, y: shoulderLineY - 0.06, z: 0.004,
    rx: chestR * 1.0, rz: chestDepth * 0.94,
    color: shirtC, bone: BONE.TORSO
  });
  torsoRings.push({
    x: 0, y: shoulderLineY, z: 0,
    rx: shoulderX, rz: chestDepth * 0.86,
    color: shirtC, bone: BONE.TORSO
  });
  // Trapezius slope from the shoulder line up to the base of the neck.
  torsoRings.push({
    x: 0, y: shoulderLineY + 0.025, z: 0,
    rx: shoulderX * 0.72, rz: chestDepth * 0.7,
    color: shirtC, bone: BONE.TORSO
  });
  torsoRings.push({
    x: 0, y: collarY - 0.045, z: 0,
    rx: 0.076, rz: 0.07,
    color: shirtShade, bone: BONE.TORSO, blendBone: BONE.HEAD, blend: 0.3
  });
  b.addTube(torsoRings, RADIAL, true, false);

  // Waistband and belt.
  b.addTube([
    { x: 0, y: waistY - 0.025, z: 0, rx: waistR * 1.03, rz: waistR * depth * 1.03, color: pantsShade, bone: BONE.TORSO },
    { x: 0, y: waistY + 0.02, z: 0, rx: waistR * 1.03, rz: waistR * depth * 1.03, color: pantsShade, bone: BONE.TORSO }
  ], RADIAL);
  b.addTube([
    { x: 0, y: waistY + 0.03, z: 0, rx: waistR * 1.05, rz: waistR * depth * 1.05, color: col(0x2a2219), bone: BONE.TORSO },
    { x: 0, y: waistY + 0.055, z: 0, rx: waistR * 1.05, rz: waistR * depth * 1.05, color: col(0x2a2219), bone: BONE.TORSO }
  ], RADIAL);
  b.addBlob(0, waistY + 0.045, waistR * depth * 1.06, 0.03, 0.017, 0.012, accentC, BONE.TORSO);

  // Collar and placket for button-up / long tunic outfits only. On a plain tee
  // they read as a zipper and a turtleneck.
  if (style.outfit === 'button-up' || style.outfit === 'senator') {
    b.addTube([
      { x: 0, y: collarY - 0.055, z: 0, rx: 0.078, rz: 0.073, color: shirtLight, bone: BONE.TORSO },
      { x: 0, y: collarY - 0.02, z: 0, rx: 0.072, rz: 0.068, color: shirtLight, bone: BONE.TORSO, blendBone: BONE.HEAD, blend: 0.3 }
    ], RADIAL);
    b.addBlob(0, chestY + 0.09, chestR * depth * 0.98, 0.006, 0.075, 0.006, shirtShade, BONE.TORSO);
  }

  // Chest print for graphic tees.
  if (style.print !== undefined && style.outfit === 'graphic-tee') {
    b.addBlob(0, chestY + 0.02, chestR * depth * 0.99, 0.065, 0.065, 0.006, col(style.print), BONE.TORSO);
  }

  // Chain and pendant following the chest surface.
  if (style.chain) {
    for (const side of [-1, 1]) {
      for (let i = 0; i <= 6; i += 1) {
        const t = i / 6;
        const x = side * 0.055 * (1 - t);
        const y = collarY - 0.08 - 0.06 * t;
        const z = chestR * depth * 0.94;
        b.addSphere(x, y, z, 0.006, 1, 1, 0.6, accentC, BONE.TORSO, undefined, 0, 4, 6);
      }
    }
    b.addBlob(0, chestY - 0.03, chestR * depth * 0.98, 0.012, 0.016, 0.006, accentC, BONE.TORSO);
  }

  // Reflective vest.
  if (style.vest) {
    const vestC = col(style.vestColor ?? 0xd7d33c);
    for (const side of [-1, 1]) {
      b.addBlob(side * chestR * 0.78, chestY + 0.02, 0, 0.045, 0.2, chestR * depth * 1.02, vestC, BONE.TORSO);
    }
    if (style.vestColor === undefined) {
      for (const y of [chestY - 0.06, chestY + 0.12]) {
        b.addBlob(0, y, chestR * depth * 1.05, chestR * 0.8, 0.012, 0.008, col(0xf0f0d7), BONE.TORSO);
      }
    }
  }

  // ------------------------------------------------------------------- neck
  // Thick enough to belong to the head, short enough that the skull sits on the
  // shoulders instead of on a stalk.
  const neckScale = 0.92 + metrics.headScale * 0.08;
  b.addTube([
    { x: 0, y: collarY - 0.03, z: 0, rx: 0.062 * neckScale, rz: 0.058 * neckScale, color: skinC, bone: BONE.TORSO, blendBone: BONE.HEAD, blend: 0.4 },
    { x: 0, y: collarY + 0.06, z: 0, rx: 0.058 * neckScale, rz: 0.055 * neckScale, color: skinC, bone: BONE.HEAD, blendBone: BONE.TORSO, blend: 0.25 }
  ], RADIAL);

  // ------------------------------------------------------------------- head
  const hy = metrics.headY;
  const hs = metrics.headScale;
  const faceShape = style.faceShape ?? 'oval';
  const jawW = faceShape === 'square' ? 1.16 : faceShape === 'round' ? 1.08 : 1;
  const cheekW = faceShape === 'round' ? 1.05 : 1;
  const faceH = faceShape === 'long' ? 1.08 : faceShape === 'round' ? 0.95 : 1;
  const hw = HEAD_HALF_WIDTH * hs;
  const hd = HEAD_HALF_DEPTH * hs;

  // Skull lofted from the shared head profile: narrow jaw, cheekbones, flat brow
  // and rounded crown. Width and depth differ on purpose so the head does not
  // read as a ball.
  const skullRings: CharacterRing[] = [];
  for (const p of HEAD_PROFILE) {
    const lower = p.y < 0.09;
    const cheek = p.y >= 0.09 && p.y < 0.18;
    skullRings.push({
      x: 0,
      y: hy + p.y * faceH,
      z: p.z * hs,
      rx: p.rx * hw * (lower ? jawW : cheek ? cheekW : 1),
      rz: p.rz * hd * (lower ? jawW : 1),
      color: skinC,
      bone: BONE.HEAD
    });
  }
  b.addTube(skullRings, RADIAL, true, true);

  // Ears sit against the widest part of the skull.
  for (const side of [-1, 1]) {
    b.addSphere(
      side * hw * 0.99, hy + 0.14, -0.006,
      0.024 * hs, 0.4, 1, 0.75, skinC, BONE.HEAD, undefined, 0, 5, 8
    );
  }

  // Nose: bridge and tip sculpted onto the face.
  b.addSphere(0, hy + 0.125, hd * 0.94, 0.018 * hs, 0.6, 1.6, 0.75, skinC, BONE.HEAD, undefined, 0, 6, 8);
  b.addSphere(0, hy + 0.1, hd * 1.02, 0.016 * hs, 1.2, 0.85, 0.9, skinC, BONE.HEAD, undefined, 0, 5, 8);
  for (const side of [-1, 1]) {
    b.addSphere(side * 0.011 * hs, hy + 0.097, hd * 1.05, 0.004 * hs, 1, 0.8, 0.5, skinToneColor(parts.skin, 0.6), BONE.HEAD, undefined, 0, 3, 6);
  }

  // Hair.
  addHair(b, metrics, parts, style, hy, hs);

  // ------------------------------------------------------------------- arms
  const addArm = (side: -1 | 1): void => {
    const sx = side * shoulderX;
    const elbowY = shoulderLineY - 0.265 * arm;
    const wristY = elbowY - 0.265 * arm;
    const sleeve = !tank;
    const armBone = side > 0 ? BONE.LEFT_ARM : BONE.RIGHT_ARM;
    const elbowBone = side > 0 ? BONE.LEFT_ELBOW : BONE.RIGHT_ELBOW;

    // Arms hang almost straight down and drift slightly inward, so the hands
    // rest beside the thighs instead of out in the air. The gap at the waist
    // comes from the tapered ribcage, not from splaying the limbs.
    const sleeveEndY = shoulderLineY - 0.155 * arm;
    const upperColor = (y: number): THREE.Color =>
      longSleeves || (sleeve && y > sleeveEndY) ? shirtC : skinC;

    const upper: CharacterRing[] = [
      { x: sx * 0.932, y: wristY, z: 0, rx: 0.025 * arm, rz: 0.026 * arm, color: longSleeves ? shirtC : skinC, bone: elbowBone },
      { x: sx * 0.94, y: elbowY - 0.135 * arm, z: 0, rx: 0.03 * arm, rz: 0.031 * arm, color: longSleeves ? shirtC : skinC, bone: elbowBone },
      { x: sx * 0.95, y: elbowY - 0.025, z: 0, rx: 0.034 * arm, rz: 0.035 * arm, color: longSleeves ? shirtC : skinC, bone: elbowBone, blendBone: armBone, blend: 0.25 },
      { x: sx * 0.955, y: elbowY + 0.035, z: 0, rx: 0.035 * arm, rz: 0.036 * arm, color: upperColor(elbowY + 0.035), bone: armBone, blendBone: elbowBone, blend: 0.45 },
      { x: sx * 0.965, y: shoulderLineY - 0.235 * arm, z: 0, rx: 0.039 * arm, rz: 0.04 * arm, color: upperColor(shoulderLineY - 0.235 * arm), bone: armBone },
      { x: sx * 0.975, y: sleeveEndY - 0.012, z: 0, rx: 0.042 * arm, rz: 0.043 * arm, color: upperColor(sleeveEndY - 0.012), bone: armBone },
      { x: sx * 0.975, y: sleeveEndY, z: 0, rx: 0.043 * arm, rz: 0.044 * arm, color: upperColor(sleeveEndY + 0.001), bone: armBone },
      { x: sx * 0.985, y: shoulderLineY - 0.085 * arm, z: 0, rx: 0.045 * arm, rz: 0.046 * arm, color: upperColor(shoulderLineY - 0.085 * arm), bone: armBone },
      { x: sx * 0.98, y: shoulderLineY - 0.005, z: 0, rx: 0.052 * arm, rz: 0.051 * arm, color: upperColor(shoulderLineY), bone: BONE.TORSO, blendBone: armBone, blend: 0.45 }
    ];
    // One continuous loft from shoulder to wrist: separate upper-arm and
    // forearm tubes leave a visible ring at the elbow.
    b.addTube(upper, RADIAL, false, false);

    // Deltoid cap: a shallow dome sitting *below* the trapezius so it reads as
    // the top of the arm rather than a shoulder pad floating above it.
    b.addSphere(sx * 0.98, shoulderLineY - 0.062, 0, 0.062 * arm, 1.0, 0.72, 1.0, sleeve || longSleeves ? shirtC : skinC, BONE.TORSO, armBone, 0.5, 7, 10);

    // Hand: palm, knuckle block and thumb, weighted to the forearm bone.
    b.addSphere(sx * 0.93, wristY - 0.058, 0.006, 0.043, 0.92, 1.4, 0.62, skinC, elbowBone, undefined, 0, 6, 9);
    b.addBlob(sx * 0.93, wristY - 0.104, 0.012, 0.035, 0.026, 0.026, skinToneColor(parts.skin, 0.92), elbowBone);
    b.addSphere(sx * 0.93 + side * 0.034, wristY - 0.038, 0.022, 0.014, 1, 1.5, 0.7, skinC, elbowBone, undefined, 0, 4, 6);

    if (side === 1) {
      // Watch on the left wrist.
      b.addTube([
        { x: sx * 0.932, y: wristY + 0.015, z: 0, rx: 0.028, rz: 0.029, color: col(0x24201c), bone: elbowBone },
        { x: sx * 0.932, y: wristY + 0.034, z: 0, rx: 0.028, rz: 0.029, color: col(0x24201c), bone: elbowBone }
      ], 8);
    }
  };
  addArm(-1);
  addArm(1);

  // ------------------------------------------------------------------- legs
  const addLeg = (side: -1 | 1): void => {
    const lx = side * hipX;
    const kneeY = hipY - 0.375 * leg;
    const ankleY = kneeY - 0.375 * leg;
    const legBone = side > 0 ? BONE.LEFT_LEG : BONE.RIGHT_LEG;
    const kneeBone = side > 0 ? BONE.LEFT_KNEE : BONE.RIGHT_KNEE;
    const footBone = side > 0 ? BONE.LEFT_FOOT : BONE.RIGHT_FOOT;

    const hipBlend: CharacterRing = {
      x: lx, y: hipY - 0.045, z: 0,
      rx: pelvisR * 0.52, rz: pelvisR * depth * 0.52,
      color: pantsC, bone: BONE.TORSO, blendBone: legBone, blend: 0.55
    };

    // One continuous loft from hip to ankle. Two separate tubes (thigh + shin)
    // left a hard ring around the knee that read like a knee brace.
    const legC = shorts ? skinC : pantsC;
    b.addTube([
      { x: lx, y: ankleY + 0.035, z: 0, rx: 0.039 * leg, rz: 0.04 * leg, color: legC, bone: kneeBone },
      { x: lx, y: kneeY - 0.255 * leg, z: 0, rx: 0.046 * leg, rz: 0.048 * leg, color: legC, bone: kneeBone },
      { x: lx, y: kneeY - 0.13 * leg, z: -0.007, rx: 0.058 * leg, rz: 0.062 * leg, color: legC, bone: kneeBone },
      { x: lx, y: kneeY - 0.04 * leg, z: 0, rx: 0.057 * leg, rz: 0.058 * leg, color: legC, bone: kneeBone, blendBone: legBone, blend: 0.3 },
      { x: lx, y: kneeY + 0.01, z: 0.002, rx: 0.062 * leg, rz: 0.064 * leg, color: legC, bone: legBone, blendBone: kneeBone, blend: 0.55 },
      { x: lx, y: kneeY + 0.05, z: 0.004, rx: 0.061 * leg, rz: 0.062 * leg, color: legC, bone: legBone, blendBone: kneeBone, blend: 0.35 },
      { x: lx, y: hipY - 0.26 * leg, z: 0, rx: 0.064 * leg, rz: 0.064 * leg, color: legC, bone: legBone, blendBone: kneeBone, blend: 0.15 },
      { x: lx, y: hipY - 0.13 * leg, z: 0, rx: 0.076 * leg, rz: 0.075 * leg, color: legC, bone: legBone },
      hipBlend
    ], RADIAL, true, false);

    if (shorts) {
      // Shorts overlay with a hem that sits above the knee.
      b.addTube([
        { x: lx, y: hipY - 0.24 * leg, z: 0, rx: 0.079 * leg, rz: 0.077 * leg, color: pantsShade, bone: legBone },
        { x: lx, y: hipY - 0.14 * leg, z: 0, rx: 0.082 * leg, rz: 0.08 * leg, color: pantsC, bone: legBone },
        { x: lx, y: hipY - 0.045, z: 0, rx: pelvisR * 0.54, rz: pelvisR * depth * 0.54, color: pantsC, bone: BONE.TORSO, blendBone: legBone, blend: 0.55 }
      ], RADIAL, true, false);
      b.addBlob(side * (hipX + 0.07), hipY - 0.175 * leg, 0.03, 0.016, 0.05, 0.04, pantsShade, legBone);
    }

    if (shorts) {
      // White sock.
      b.addTube([
        { x: lx, y: ankleY + 0.06, z: 0, rx: 0.048, rz: 0.046, color: col(0xe9e7de), bone: kneeBone },
        { x: lx, y: ankleY - 0.01, z: 0, rx: 0.045, rz: 0.044, color: col(0xe9e7de), bone: footBone }
      ], 8);
    } else {
      // Jean cuff + sock hint.
      b.addTube([
        { x: lx, y: ankleY + 0.05, z: 0, rx: 0.055, rz: 0.053, color: pantsShade, bone: kneeBone },
        { x: lx, y: ankleY + 0.02, z: 0, rx: 0.05, rz: 0.048, color: col(0xe9e7de), bone: footBone }
      ], 8);
    }

    // Shoe: outsole, upper and toe box follow the foot bone so the sole stays
    // level during stance. The sole is a darkened shoe colour, not white.
    const fy = ankleY - 0.04;
    const soleC = shade(parts.shoes, 0.68);
    b.addTube([
      { x: lx, y: fy - 0.042, z: 0.05, rx: 0.054, rz: 0.132, color: soleC, bone: footBone },
      { x: lx, y: fy - 0.022, z: 0.05, rx: 0.058, rz: 0.138, color: soleC, bone: footBone }
    ], RADIAL, true, true);
    b.addTube([
      { x: lx, y: fy - 0.02, z: 0.05, rx: 0.057, rz: 0.137, color: shoeC, bone: footBone },
      { x: lx, y: fy + 0.028, z: 0.045, rx: 0.052, rz: 0.118, color: shoeC, bone: footBone },
      { x: lx, y: fy + 0.066, z: 0.012, rx: 0.043, rz: 0.07, color: shoeC, bone: footBone }
    ], RADIAL, true, true);
    b.addBlob(lx, fy + 0.012, 0.16, 0.046, 0.024, 0.042, shade(parts.shoes, 0.94), footBone);
  };
  addLeg(-1);
  addLeg(1);

  return b.build();
}

function addHair(
  b: SkinnedBuilder,
  metrics: BodyMetrics,
  parts: CharacterBuildParts,
  style: CharacterBuildStyle,
  hy: number,
  hs: number
): void {
  const hairC = col(parts.hair);
  const hairShade = shade(parts.hair, 0.8);
  const female = metrics.gender === 'female';
  const hairStyle = style.hairStyle ?? 'fade';

  if (hairStyle === 'bald') return;

  const hw = HEAD_HALF_WIDTH * hs;
  const hd = HEAD_HALF_DEPTH * hs;

  // Ellipsoid shell sized directly in metres. Sitting it slightly behind the
  // forehead keeps the face clear while the sides and back stay covered — the
  // GTA-SA haircut silhouette.
  const shell = (
    hx: number, hhy: number, hhz: number,
    cy: number, cz: number, color: THREE.Color = hairC
  ): void => {
    b.addSphere(0, cy, cz, 1, hx, hhy, hhz, color, BONE.HEAD, undefined, 0, 7, 12);
  };

  // Side panels framing the face (bob / long).
  const sidePanels = (length: number): void => {
    for (const side of [-1, 1]) {
      b.addTube([
        { x: side * hw * 1.02, y: hy + 0.2, z: -0.02 * hs, rx: 0.03 * hs, rz: 0.045 * hs, color: hairC, bone: BONE.HEAD },
        { x: side * hw * 1.06, y: hy + 0.2 - length, z: -0.03 * hs, rx: 0.024 * hs, rz: 0.038 * hs, color: hairShade, bone: BONE.HEAD }
      ], 8, true, true);
    }
    b.addTube([
      { x: 0, y: hy + 0.19, z: -hd * 0.95, rx: hw * 0.8, rz: 0.035 * hs, color: hairC, bone: BONE.HEAD },
      { x: 0, y: hy + 0.19 - length * 0.85, z: -hd * 1.0, rx: hw * 0.72, rz: 0.03 * hs, color: hairShade, bone: BONE.HEAD }
    ], 10, true, true);
  };

  if (female && (hairStyle === 'bob' || hairStyle === 'long')) {
    shell(hw * 1.12, 0.082, hd * 1.02, hy + 0.202, -0.028 * hs);
    sidePanels(hairStyle === 'long' ? 0.34 : 0.15);
    return;
  }

  if (female && hairStyle === 'ponytail') {
    shell(hw * 1.06, 0.078, hd * 1.0, hy + 0.202, -0.028 * hs);
    b.addSphere(0, hy + 0.17, -hd * 1.08, 0.036 * hs, 1, 1.2, 1, hairC, BONE.HEAD, undefined, 0, 5, 8);
    b.addTube([
      { x: 0, y: hy + 0.15, z: -hd * 1.15, rx: 0.03 * hs, rz: 0.03 * hs, color: hairC, bone: BONE.HEAD },
      { x: 0, y: hy - 0.03, z: -hd * 1.3, rx: 0.026 * hs, rz: 0.026 * hs, color: hairShade, bone: BONE.HEAD }
    ], 8, true, true);
    return;
  }

  switch (hairStyle) {
    case 'afro':
      shell(hw * 1.52, 0.112, hd * 1.2, hy + 0.21, -0.032 * hs);
      for (const side of [-1, 1]) {
        b.addSphere(side * hw * 1.18, hy + 0.16, -0.012 * hs, 0.05 * hs, 0.8, 1.05, 0.9, hairC, BONE.HEAD, undefined, 0, 5, 8);
      }
      break;
    case 'braids':
      shell(hw * 1.07, 0.08, hd * 1.0, hy + 0.202, -0.028 * hs);
      for (let i = -2; i <= 2; i += 1) {
        b.addBlob(i * 0.028, hy + 0.222, -0.01 * hs, 0.01, 0.06, 0.012, hairShade, BONE.HEAD);
      }
      for (const side of [-1, 1]) {
        for (let i = 0; i < 3; i += 1) {
          b.addTube([
            { x: side * hw * 1.02, y: hy + 0.18 - i * 0.015, z: -hd * 0.7, rx: 0.012 * hs, rz: 0.012 * hs, color: hairC, bone: BONE.HEAD },
            { x: side * hw * 1.05, y: hy + 0.04 - i * 0.015, z: -hd * 0.95, rx: 0.01 * hs, rz: 0.01 * hs, color: hairShade, bone: BONE.HEAD }
          ], 6, true, true);
        }
      }
      break;
    default:
      // Low fade: tight crown, tapered sides and a crisp hairline that leaves
      // the forehead clear.
      shell(hw * 1.03, 0.074, hd * 0.82, hy + 0.205, -0.03 * hs);
      shell(hw * 0.96, 0.05, hd * 0.5, hy + 0.152, -0.055 * hs, hairShade);
      for (const side of [-1, 1]) {
        b.addSphere(side * hw * 0.95, hy + 0.16, -0.02 * hs, 0.018 * hs, 0.7, 0.9, 0.95, hairShade, BONE.HEAD, undefined, 0, 5, 8);
      }
      break;
  }
}
