import * as THREE from 'three';

/**
 * ExhaustSmoke — one pooled THREE.Points system for every vehicle's
 * exhaust puffs. A single draw call serves the whole fleet: particles
 * spawn at exhaust tips while engines run, drift backward with the
 * vehicle's motion, rise, expand and fade. Petrol engines puff pale
 * and thin; diesels (danfo/coach/truck/keke) puff darker and bigger;
 * the truck's vertical stack shoots its smoke straight up.
 */

const MAX_PARTICLES = 1800;

interface Puff {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number;
  life: number;
  size0: number;
  growth: number;
  peakAlpha: number;
  shade: number;
}

export interface ExhaustEmitOptions {
  /** World-space puff size multiplier (diesels are bigger). */
  sizeMul?: number;
  /** 0 = pale petrol grey .. 1 = black diesel shade. */
  darkness?: number;
  /** Exhaust exits upward (vertical stack) instead of backward. */
  up?: boolean;
  /** 0..1 extra strength (acceleration bursts puff harder). */
  strength?: number;
}

export class ExhaustSmoke {
  readonly points: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positions: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly shades: Float32Array;
  private readonly puffs: Puff[] = [];
  private cursor = 0;
  private readonly accumulators = new Map<THREE.Object3D, number>();
  private readonly scratch = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.sizes = new Float32Array(MAX_PARTICLES);
    this.alphas = new Float32Array(MAX_PARTICLES);
    this.shades = new Float32Array(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      this.positions[i * 3 + 1] = -100;
      this.puffs.push({
        x: 0, y: -100, z: 0, vx: 0, vy: 0, vz: 0,
        age: 0, life: 0, size0: 0.15, growth: 0.8, peakAlpha: 0.3, shade: 0.6
      });
    }
    this.geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    const shadeAttr = new THREE.BufferAttribute(this.shades, 1);
    shadeAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', posAttr);
    this.geometry.setAttribute('aSize', sizeAttr);
    this.geometry.setAttribute('aAlpha', alphaAttr);
    this.geometry.setAttribute('aShade', shadeAttr);
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aShade;
        varying float vAlpha;
        varying float vShade;
        void main() {
          vAlpha = aAlpha;
          vShade = aShade;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (850.0 / max(0.1, -mv.z));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying float vShade;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv) * 2.0;
          float a = smoothstep(1.0, 0.12, d) * vAlpha;
          if (a < 0.004) discard;
          float shade = mix(0.24, 0.62, clamp(vShade, 0.0, 1.0));
          gl_FragColor = vec4(vec3(shade), a);
        }
      `
    });
    this.points = new THREE.Points(this.geometry, material);
    this.points.name = 'exhaust smoke';
    this.points.frustumCulled = false;
    this.points.renderOrder = 20;
    scene.add(this.points);
  }

  /** Number of currently alive puffs (diagnostics/tests). */
  get aliveCount(): number {
    let alive = 0;
    for (const puff of this.puffs) if (puff.age < puff.life) alive += 1;
    return alive;
  }

  /**
   * Accumulate emission for one exhaust anchor at `rate` puffs/second
   * and spawn whole puffs as credit builds. `backward` is the vehicle's
   * rearward direction in world space (ignored for vertical stacks).
   */
  emitFromAnchor(
    anchor: THREE.Object3D,
    backward: THREE.Vector3,
    rate: number,
    dt: number,
    opts: ExhaustEmitOptions = {}
  ): void {
    if (rate <= 0 || dt <= 0) return;
    const credit = (this.accumulators.get(anchor) ?? 0) + rate * dt;
    const whole = Math.floor(credit);
    if (whole <= 0) {
      this.accumulators.set(anchor, credit);
      return;
    }
    this.accumulators.set(anchor, credit - whole);
    anchor.getWorldPosition(this.scratch);
    const strength = opts.strength ?? 0.5;
    for (let i = 0; i < whole; i += 1) this.spawn(this.scratch, backward, opts, strength);
  }

  private spawn(origin: THREE.Vector3, backward: THREE.Vector3, opts: ExhaustEmitOptions, strength: number): void {
    const puff = this.puffs[this.cursor];
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    const sizeMul = opts.sizeMul ?? 1;
    const darkness = opts.darkness ?? 0.25;
    const jitter = () => (Math.random() - 0.5) * 0.3;
    puff.x = origin.x + jitter() * 0.06;
    puff.y = origin.y + jitter() * 0.04;
    puff.z = origin.z + jitter() * 0.06;
    if (opts.up) {
      puff.vx = jitter() * 0.3;
      puff.vy = 1.6 + strength * 1.6 + Math.random() * 0.5;
      puff.vz = jitter() * 0.3;
    } else {
      const backSpeed = 0.7 + strength * 1.1;
      puff.vx = backward.x * backSpeed + jitter() * 0.25;
      puff.vy = 0.25 + Math.random() * 0.2;
      puff.vz = backward.z * backSpeed + jitter() * 0.25;
    }
    puff.age = 0;
    puff.life = (0.9 + Math.random() * 0.7) * (0.8 + sizeMul * 0.25);
    puff.size0 = (0.13 + Math.random() * 0.05) * sizeMul * (0.8 + strength * 0.5);
    puff.growth = (0.7 + Math.random() * 0.5) * sizeMul;
    puff.peakAlpha = Math.min(0.42, 0.2 + darkness * 0.22 + strength * 0.08);
    // shade attribute: 0 = darkest diesel .. 1 = pale petrol
    puff.shade = Math.max(0, Math.min(1, 1 - darkness + (Math.random() - 0.5) * 0.25));
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const drag = Math.max(0, 1 - dt * 0.9);
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      const puff = this.puffs[i];
      if (puff.age >= puff.life) {
        this.alphas[i] = 0;
        continue;
      }
      puff.age += dt;
      const t = Math.min(1, puff.age / puff.life);
      puff.vx *= drag;
      puff.vz *= drag;
      puff.vy = puff.vy * drag + dt * 0.55; // warm exhaust keeps rising
      puff.x += puff.vx * dt;
      puff.y += puff.vy * dt;
      puff.z += puff.vz * dt;
      this.positions[i * 3] = puff.x;
      this.positions[i * 3 + 1] = puff.y;
      this.positions[i * 3 + 2] = puff.z;
      this.sizes[i] = puff.size0 + puff.growth * puff.age;
      // Fade in fast, fade out over the second half of life.
      const fadeIn = Math.min(1, puff.age / 0.08);
      const fadeOut = t < 0.45 ? 1 : 1 - (t - 0.45) / 0.55;
      this.alphas[i] = puff.peakAlpha * fadeIn * Math.max(0, fadeOut);
      this.shades[i] = puff.shade;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
    this.geometry.attributes.aShade.needsUpdate = true;
  }
}
