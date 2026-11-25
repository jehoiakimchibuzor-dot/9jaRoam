import * as THREE from 'three';
import { headProfileAt, type BodyMetrics } from './CharacterAnatomy.ts';

export interface FaceStyle {
  eyeShape?: 'standard' | 'wide' | 'narrow' | 'sharp';
  browStyle?: 'soft' | 'straight' | 'angled' | 'thick';
  noseShape?: 'small' | 'straight' | 'wide' | 'hooked';
  faceShape?: 'oval' | 'round' | 'square' | 'long';
  beard?: boolean;
  stubble?: boolean;
  glasses?: boolean;
  earring?: boolean;
  hairColor?: number;
  accentColor?: number;
}

const textureCache = new Map<string, THREE.CanvasTexture>();

function css(hex: number): string {
  return `#${new THREE.Color(hex).getHexString()}`;
}

function mixHex(a: number, b: number, t: number): string {
  const ca = new THREE.Color(a);
  const cb = new THREE.Color(b);
  ca.lerp(cb, t);
  return `#${ca.getHexString()}`;
}

function ellipse(
  ctx: CanvasRenderingContext2D,
  u: number, v: number,
  rw: number, rh: number,
  fill: string,
  rotation = 0
): void {
  ctx.beginPath();
  ctx.ellipse(u * 256, (1 - v) * 256, rw * 256, rh * 256, rotation, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

/**
 * Generate a transparent face overlay texture. Features are drawn onto a
 * canvas and mapped to a gently curved plane on the front of the head — the
 * same technique GTA San Andreas used, and far cleaner than stuck-on spheres.
 * Textures are cached by feature key so crowds reuse them.
 */
export function getFaceTexture(
  skin: number,
  style: FaceStyle,
  metrics: BodyMetrics
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const key = [
    skin,
    style.eyeShape ?? 'standard',
    style.browStyle ?? 'soft',
    style.noseShape ?? 'straight',
    style.faceShape ?? 'oval',
    style.beard ? 1 : 0,
    style.stubble ? 1 : 0,
    style.glasses ? 1 : 0,
    style.earring ? 1 : 0,
    style.hairColor ?? 0,
    style.accentColor ?? 0,
    metrics.gender
  ].join(':');

  const cached = textureCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, 256, 256);

  const eye = style.eyeShape ?? 'standard';
  const eyeW = eye === 'wide' ? 0.135 : eye === 'sharp' ? 0.14 : eye === 'narrow' ? 0.105 : 0.12;
  const eyeH = eye === 'wide' ? 0.05 : eye === 'sharp' ? 0.028 : eye === 'narrow' ? 0.03 : 0.04;
  const eyeY = 0.57;
  const eyeX = 0.26;
  const browY = eyeY + eyeH + 0.045;
  const browColor = css(style.hairColor ?? 0x14100d);
  const lip = mixHex(skin, 0x7a3a34, 0.5);

  // Eye sockets — subtle shading so the eyes sit in the face.
  for (const side of [-1, 1]) {
    const x = 0.5 + side * (0.5 - eyeX);
    ellipse(ctx, x, eyeY, eyeW * 1.15, eyeH * 1.35, 'rgba(0,0,0,0.18)');
  }

  // Sclera, iris, pupil and catchlight.
  for (const side of [-1, 1]) {
    const x = 0.5 + side * (0.5 - eyeX);
    ellipse(ctx, x, eyeY, eyeW, eyeH, '#f2eee4');
    ellipse(ctx, x, eyeY, eyeH * 0.82, eyeH * 0.82, '#3b2a1d');
    ellipse(ctx, x, eyeY, eyeH * 0.46, eyeH * 0.46, '#100c08');
    ellipse(ctx, x - side * eyeH * 0.16, eyeY + eyeH * 0.2, eyeH * 0.14, eyeH * 0.14, '#fffdf4');
    // Upper lid line.
    ctx.strokeStyle = css(skin);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo((x - eyeW) * 256, (1 - (eyeY + eyeH * 0.7)) * 256);
    ctx.quadraticCurveTo(x * 256, (1 - (eyeY + eyeH * 1.35)) * 256, (x + eyeW) * 256, (1 - (eyeY + eyeH * 0.7)) * 256);
    ctx.stroke();
  }

  // Eyebrows.
  const brow = style.browStyle ?? 'soft';
  const browW = brow === 'thick' ? 0.132 : 0.112;
  const browH = brow === 'thick' ? 0.024 : brow === 'soft' ? 0.013 : 0.018;
  const tilt = brow === 'angled' ? 0.2 : brow === 'straight' ? 0 : 0.07;
  for (const side of [-1, 1]) {
    const x = 0.5 + side * (0.5 - eyeX);
    ellipse(ctx, x, browY, browW, browH, browColor, side * tilt);
  }

  // Nose shading and nostrils.
  const nose = style.noseShape ?? 'straight';
  const noseW = nose === 'wide' ? 0.15 : nose === 'small' ? 0.088 : 0.118;
  ellipse(ctx, 0.5, 0.45, noseW, 0.06, 'rgba(0,0,0,0.08)');
  ellipse(ctx, 0.5, 0.4, noseW * 0.8, 0.042, mixHex(skin, 0xffffff, 0.16));
  for (const side of [-1, 1]) {
    ellipse(ctx, 0.5 + side * noseW * 0.75, 0.435, 0.013, 0.008, 'rgba(0,0,0,0.35)');
  }

  // Lips.
  ellipse(ctx, 0.5, 0.29, 0.168, 0.026, lip);
  ellipse(ctx, 0.5, 0.268, 0.152, 0.018, mixHex(skin, 0x7a3a34, 0.28));
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0.335 * 256, (1 - 0.281) * 256);
  ctx.quadraticCurveTo(0.5 * 256, (1 - 0.288) * 256, 0.665 * 256, (1 - 0.281) * 256);
  ctx.stroke();

  // Facial hair.
  if (style.beard) {
    const beard = mixHex(style.hairColor ?? 0x14100d, skin, 0.12);
    // Jaw and chin.
    ctx.fillStyle = beard;
    ctx.beginPath();
    ctx.ellipse(0.5 * 256, (1 - 0.15) * 256, 0.32 * 256, 0.15 * 256, 0, 0, Math.PI);
    ctx.fill();
    ellipse(ctx, 0.5, 0.16, 0.24, 0.09, beard);
    // Moustache.
    for (const side of [-1, 1]) {
      ellipse(ctx, 0.5 + side * 0.078, 0.335, 0.098, 0.022, beard, side * 0.12);
    }
  } else if (style.stubble) {
    const stubble = mixHex(style.hairColor ?? 0x14100d, skin, 0.55);
    ctx.globalAlpha = 0.5;
    ellipse(ctx, 0.5, 0.17, 0.3, 0.11, stubble);
    ellipse(ctx, 0.5, 0.31, 0.17, 0.03, stubble);
    ctx.globalAlpha = 1;
  }

  // Glasses.
  if (style.glasses) {
    ctx.strokeStyle = '#17191d';
    ctx.lineWidth = 4;
    for (const side of [-1, 1]) {
      const x = 0.5 + side * (0.5 - eyeX);
      ctx.beginPath();
      ctx.ellipse(x * 256, (1 - eyeY) * 256, eyeW * 1.25 * 256, eyeH * 1.5 * 256, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0.44 * 256, (1 - eyeY) * 256);
    ctx.lineTo(0.56 * 256, (1 - eyeY) * 256);
    ctx.stroke();
  }

  // Earring.
  if (style.earring) {
    ellipse(ctx, 0.96, 0.5, 0.013, 0.013, css(style.accentColor ?? 0xd9b44a));
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  textureCache.set(key, texture);
  return texture;
}

/**
 * Build the gently curved face plane geometry. It follows the shared head
 * profile so the overlay hugs the skull at every height, and UVs map the
 * transparent face texture onto the front of the head.
 */
export function buildFacePlane(metrics: BodyMetrics): THREE.BufferGeometry {
  const hs = metrics.headScale;
  // The plane spans the whole face, crown to chin.
  const yTop = 0.244;
  const height = 0.234;
  const segments = 8;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= segments; iy += 1) {
    const v = iy / segments;
    const yRel = yTop - v * height;
    const profile = headProfileAt(yRel, hs);
    for (let ix = 0; ix <= segments; ix += 1) {
      const u = ix / segments;
      const edge = Math.abs(u - 0.5) * 2;
      const px = (u - 0.5) * 2 * profile.rx * 0.97;
      // Just proud of the skull at the centre, wrapping back at the sides.
      const pz = profile.z + profile.rz * 1.02 - edge * edge * profile.rz;
      positions.push(px, yRel, pz);
      // CanvasTexture flips Y, so invert V to keep foreheads at the top.
      uvs.push(u, 1 - v);
    }
  }

  for (let iy = 0; iy < segments; iy += 1) {
    for (let ix = 0; ix < segments; ix += 1) {
      const a = iy * (segments + 1) + ix;
      const b = a + 1;
      const c = a + segments + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
