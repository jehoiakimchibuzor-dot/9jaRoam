import * as THREE from 'three';

/** Served from Vite's public folder — see public/brand/billboard.jpg. */
export const BILLBOARD_TEXTURE_PATH = 'brand/billboard.jpg';

/** Source artwork is 387x516, so the board must stay portrait to avoid stretching. */
const SOURCE_ASPECT = 516 / 387;

export interface DigitalBillboardOptions {
  scene: THREE.Scene;
  position: { x: number; y: number; z: number };
  /** Radians. Defaults to facing +Z. */
  rotationY?: number;
  width?: number;
  textureUrl?: string;
}

/**
 * A portrait roadside board printed by day and lit like an LED screen at night.
 * `setNightFactor(0..1)` drives the whole transition; no UI theme is involved.
 */
export class DigitalBillboard {
  readonly group = new THREE.Group();

  private readonly screenMaterial: THREE.MeshStandardMaterial;
  private readonly haloMaterial: THREE.MeshBasicMaterial;
  private readonly frameMaterial: THREE.MeshLambertMaterial;
  private readonly screenGeometry: THREE.PlaneGeometry;
  private readonly haloGeometry: THREE.PlaneGeometry;
  private readonly frameGeometry: THREE.BoxGeometry;
  private readonly postGeometry: THREE.CylinderGeometry;
  private readonly braceGeometry: THREE.BoxGeometry;
  private readonly texture: THREE.Texture | null;
  private nightFactor = 0;
  private targetNight = 0;
  private elapsed = 0;

  constructor(options: DigitalBillboardOptions) {
    const width = options.width ?? 3.4;
    const height = width * SOURCE_ASPECT;
    const url = options.textureUrl ?? `${import.meta.env.BASE_URL}${BILLBOARD_TEXTURE_PATH}`;

    this.group.position.set(options.position.x, options.position.y, options.position.z);
    this.group.rotation.y = options.rotationY ?? 0;

    // One texture, loaded once. A missing file leaves a usable dark panel
    // instead of throwing during world construction.
    let texture: THREE.Texture | null = null;
    try {
      texture = new THREE.TextureLoader().load(url);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
    } catch {
      texture = null;
    }
    this.texture = texture;

    this.screenGeometry = new THREE.PlaneGeometry(width, height);
    this.screenMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: texture,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: 0,
      roughness: 0.85,
      metalness: 0,
      toneMapped: false
    });
    const screen = new THREE.Mesh(this.screenGeometry, this.screenMaterial);
    screen.position.y = height / 2 + 2.6;
    this.group.add(screen);

    // Thin metal bezel. One box instead of four strips keeps the draw call low.
    this.frameGeometry = new THREE.BoxGeometry(width + 0.34, height + 0.34, 0.22);
    this.frameMaterial = new THREE.MeshLambertMaterial({ color: 0x161b1e });
    const frame = new THREE.Mesh(this.frameGeometry, this.frameMaterial);
    frame.position.set(0, height / 2 + 2.6, -0.14);
    this.group.add(frame);

    // Additive bloom stand-in: a slightly larger plane that only appears at
    // night. No post-processing and no extra dynamic light in the budget.
    this.haloGeometry = new THREE.PlaneGeometry(width + 1.2, height + 1.2);
    this.haloMaterial = new THREE.MeshBasicMaterial({
      color: 0x9fd8ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const halo = new THREE.Mesh(this.haloGeometry, this.haloMaterial);
    halo.position.set(0, height / 2 + 2.6, -0.3);
    this.group.add(halo);

    // A board this size needs a pair of legs and a tie beam, not one thin pole.
    this.postGeometry = new THREE.CylinderGeometry(0.34, 0.46, 3.4, 6);
    const postOffset = width * 0.3;
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(this.postGeometry, this.frameMaterial);
      post.position.set(side * postOffset, 1.7, -0.14);
      this.group.add(post);
    }
    this.braceGeometry = new THREE.BoxGeometry(width * 0.6 + 0.9, 0.32, 0.32);
    const brace = new THREE.Mesh(this.braceGeometry, this.frameMaterial);
    brace.position.set(0, 2.9, -0.14);
    this.group.add(brace);

    options.scene.add(this.group);
  }

  /** 0 = full daylight, 1 = full night. The change is eased in update(). */
  setNightFactor(value: number): void {
    this.targetNight = THREE.MathUtils.clamp(value, 0, 1);
  }

  /** Eased day/night transition plus subtle LED flicker once the screen is lit. */
  update(dt: number): void {
    this.elapsed += dt;
    this.nightFactor += (this.targetNight - this.nightFactor) * Math.min(1, dt * 3);
    const flicker = this.nightFactor > 0.35
      ? 1 + Math.sin(this.elapsed * 7.3) * 0.012 + Math.sin(this.elapsed * 19.7) * 0.006
      : 1;
    // Brighter screen and dimmer halo keep the artwork crisp instead of
    // drowning it in blue bloom when the board is fully lit.
    this.screenMaterial.emissiveIntensity = this.nightFactor * 1.9 * flicker;
    this.haloMaterial.opacity = this.nightFactor * 0.1 * flicker;
    this.frameMaterial.color.setHex(this.nightFactor > 0.5 ? 0x0d1113 : 0x161b1e);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.screenGeometry.dispose();
    this.haloGeometry.dispose();
    this.frameGeometry.dispose();
    this.postGeometry.dispose();
    this.braceGeometry.dispose();
    this.screenMaterial.dispose();
    this.haloMaterial.dispose();
    this.frameMaterial.dispose();
    this.texture?.dispose();
  }
}
