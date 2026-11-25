/**
 * Anatomical proportions for a procedural humanoid. All values are in a
 * normalized 1.82m space and later scaled to the requested character height.
 * This is the single source of truth for body shape — garments, limbs and the
 * skeleton all read from it instead of scattered magic numbers.
 */
export interface BodyMetrics {
  gender: 'male' | 'female';
  bodyType: 'average' | 'athletic' | 'muscular' | 'heavy';
  build: number;
  height: number;
  hipY: number;
  shoulderY: number;
  neckY: number;
  headY: number;
  shoulderX: number;
  hipX: number;
  chestR: number;
  waistR: number;
  pelvisR: number;
  depth: number;
  armScale: number;
  legScale: number;
  torsoWidth: number;
  headScale: number;
  shoulderScale: number;
}

export interface AnatomyStyle {
  gender?: 'male' | 'female';
  bodyType?: 'average' | 'athletic' | 'muscular' | 'heavy';
  build?: number;
  shoulderScale?: number;
}

export function computeBodyMetrics(style: AnatomyStyle, height = 1.82): BodyMetrics {
  const gender = style.gender ?? 'male';
  const bodyType = style.bodyType ?? 'average';
  const build = style.build ?? 1;
  const shoulderScale = style.shoulderScale ?? 1;

  // Half-widths in metres for a 1.82m figure. The shoulder girdle is wider
  // than the ribcage so the deltoids sit on a real frame instead of floating
  // beside a narrow cone, while the waist taper still leaves an arm gap.
  let chest = 0.148;
  let waist = 0.118;
  let pelvis = 0.144;
  let shoulder = 0.198;
  let hip = 0.084;
  let depth = 0.78;
  let arm = 1;
  let leg = 1.05;
  let torsoW = 1;

  if (gender === 'female') {
    chest *= 0.92;
    waist *= 0.8;
    pelvis *= 1.18;
    shoulder *= 0.86;
    hip *= 1.14;
    depth *= 0.94;
    arm *= 0.9;
    leg *= 1.02;
    torsoW *= 0.95;
  }

  switch (bodyType) {
    case 'heavy':
      chest *= 1.2;
      waist *= 1.34;
      pelvis *= 1.16;
      shoulder *= 1.05;
      hip *= 1.08;
      depth *= 1.16;
      arm *= 1.16;
      leg *= 1.06;
      torsoW *= 1.08;
      break;
    case 'muscular':
      chest *= 1.12;
      waist *= 0.94;
      shoulder *= 1.1;
      arm *= 1.2;
      leg *= 1.06;
      depth *= 1.05;
      torsoW *= 1.06;
      break;
    case 'athletic':
      chest *= 1.03;
      waist *= 0.97;
      shoulder *= 1.04;
      arm *= 1.06;
      leg *= 1.03;
      break;
    default:
      break;
  }

  return {
    gender,
    bodyType,
    build,
    height,
    hipY: 0.9,
    shoulderY: 0.535,
    neckY: 0.605,
    headY: 1.505,
    shoulderX: shoulder * build * shoulderScale,
    hipX: hip * build,
    chestR: chest * build,
    waistR: waist * build,
    pelvisR: pelvis * build,
    depth: depth * build,
    armScale: arm * build,
    legScale: leg * build,
    torsoWidth: torsoW * build,
    // Stylised GTA-SA head-to-body ratio: roughly 6.5 heads tall, which reads
    // far better at gameplay camera distance than a realistic 7.5.
    headScale: gender === 'female' ? 1.12 : 1.16,
    shoulderScale
  };
}

/**
 * Head cross-section, shared by the skull mesh, the hair shells and the face
 * overlay so they can never drift apart. Values are relative to the head bone
 * pivot and expressed as fractions of the head's half width / half depth, so a
 * single scale keeps every layer aligned.
 */
export interface HeadProfileRing {
  y: number;
  rx: number;
  rz: number;
  z: number;
}

export const HEAD_HALF_WIDTH = 0.084;
export const HEAD_HALF_DEPTH = 0.102;
export const HEAD_BOTTOM = 0.012;
export const HEAD_TOP = 0.243;

export const HEAD_PROFILE: readonly HeadProfileRing[] = [
  { y: HEAD_BOTTOM, rx: 0.42, rz: 0.5, z: 0.012 },
  { y: 0.052, rx: 0.78, rz: 0.8, z: 0.007 },
  { y: 0.104, rx: 0.94, rz: 0.94, z: 0.002 },
  { y: 0.156, rx: 1, rz: 1, z: 0 },
  { y: 0.206, rx: 0.94, rz: 0.97, z: -0.004 },
  { y: HEAD_TOP, rx: 0.58, rz: 0.68, z: -0.012 }
];

/** Interpolate the head profile at a height above the head pivot. */
export function headProfileAt(yRel: number, hs = 1): HeadProfileRing {
  const clamped = Math.min(HEAD_TOP, Math.max(HEAD_BOTTOM, yRel));
  let a = HEAD_PROFILE[0];
  let b = HEAD_PROFILE[HEAD_PROFILE.length - 1];
  for (let i = 0; i < HEAD_PROFILE.length - 1; i += 1) {
    if (clamped >= HEAD_PROFILE[i].y && clamped <= HEAD_PROFILE[i + 1].y) {
      a = HEAD_PROFILE[i];
      b = HEAD_PROFILE[i + 1];
      break;
    }
  }
  const span = b.y - a.y;
  const t = span > 0 ? (clamped - a.y) / span : 0;
  return {
    y: clamped,
    rx: (a.rx + (b.rx - a.rx) * t) * HEAD_HALF_WIDTH * hs,
    rz: (a.rz + (b.rz - a.rz) * t) * HEAD_HALF_DEPTH * hs,
    z: (a.z + (b.z - a.z) * t) * hs
  };
}

/** Named bones in the character skeleton. Order matters for skin indices. */
export const BONE = {
  ROOT: 0,
  TORSO: 1,
  HEAD: 2,
  LEFT_ARM: 3,
  LEFT_ELBOW: 4,
  RIGHT_ARM: 5,
  RIGHT_ELBOW: 6,
  LEFT_LEG: 7,
  LEFT_KNEE: 8,
  LEFT_FOOT: 9,
  RIGHT_LEG: 10,
  RIGHT_KNEE: 11,
  RIGHT_FOOT: 12
} as const;

export type BoneIndex = (typeof BONE)[keyof typeof BONE];
