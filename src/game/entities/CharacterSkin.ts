import * as THREE from 'three';

/**
 * Shared skin rendering and NPC palette. The saved skinTone hex values are
 * never changed, so old profiles stay valid; gameplay and the face overlay
 * simply darken them together so bright Kano daylight stops washing everyone
 * out to the same pale colour.
 */
export const SKIN_RENDER_SHADE = 0.86;

export function skinToneColor(hex: number, factor = 1): THREE.Color {
  const tone = Number.isFinite(hex) ? hex : 0x6b3f22;
  return new THREE.Color(tone).multiplyScalar(SKIN_RENDER_SHADE * factor);
}

export function skinToneHex(hex: number, factor = 1): number {
  return skinToneColor(hex, factor).getHex();
}

/** Varied, deliberately brown-leaning tones for procedurally spawned people. */
export const NPC_SKIN_TONES = [
  0x3f2110,
  0x4a2712,
  0x5c3218,
  0x6b3f22,
  0x7a4a28,
  0x824e2a,
  0x8a5a36,
  0x9a6a45,
  0xa87a52
] as const;
