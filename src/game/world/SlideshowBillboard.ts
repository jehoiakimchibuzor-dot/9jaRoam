import * as THREE from 'three';

/** The three numbered JPGs copied from Downloads into public/brand. */
const SLIDE_PATHS = ['slide-1.jpg', 'slide-2.jpg', 'slide-3.jpg'];
const SOURCE_WIDTH = 387;
const SOURCE_HEIGHT = 516;
const SOURCE_ASPECT = SOURCE_HEIGHT / SOURCE_WIDTH;

const HOLD_SECONDS = 4.5;
const FADE_SECONDS = 0.8;

/**
 * A second roadside LED wall that crossfades through the numbered app images.
 * One canvas texture feeds both the day map and the night emissive map, so the
 * slideshow costs the same single textured screen as the Gano board.
 */
export class SlideshowBillboard {
  readonly group = new THREE.Group();
  readonly texture: THREE.CanvasTexture;

  private readonly ctx: CanvasRenderingContext2D;
  private readonly slides: Array<HTMLImageElement | undefined> = new Array(SLIDE_PATHS.length);
  private readonly canvas: HTMLCanvasElement;

  private readonly screenMaterial: THREE.MeshStandardMaterial;
  private readonly haloMaterial: THREE.MeshBasicMaterial;
  private readonly frameMaterial: THREE.MeshLambertMaterial;
  private readonly screenGeometry: THREE.PlaneGeometry;
  private readonly haloGeometry: THREE.PlaneGeometry;
  private readonly frameGeometry: THREE.BoxGeometry;
  private readonly postGeometry: THREE.CylinderGeometry;
  private readonly braceGeometry: THREE.BoxGeometry;

  private current = 0;
  private next = 1;
  private phase: 'hold' | 'fade' = 'hold';
  private phaseTime = 0;
  private dirty = true;
  private nightFactor = 0;
  private targetNight = 0;
  private elapsed = 0;

  constructor(options: {
    scene: THREE.Scene;
    position: { x: number; y: number; z: number };
    rotationY?: number;
    width?: number;
  }) {
    const width = options.width ?? 18;
    const height = width * SOURCE_ASPECT;

    this.group.position.set(options.position.x, options.position.y, options.position.z);
    this.group.rotation.y = options.rotationY ?? 0;

    this.canvas = document.createElement('canvas');
    this.canvas.width = SOURCE_WIDTH;
    this.canvas.height = SOURCE_HEIGHT;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Slideshow billboard needs a 2D canvas context');
    this.ctx = ctx;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, SOURCE_WIDTH, SOURCE_HEIGHT);

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;

    for (const [index, file] of SLIDE_PATHS.entries()) {
      const image = new Image();
      image.onload = () => {
        this.slides[index] = image;
        this.dirty = true;
      };
      image.src = `${import.meta.env.BASE_URL}brand/${file}`;
    }

    this.screenGeometry = new THREE.PlaneGeometry(width, height);
    this.screenMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.texture,
      emissive: 0xffffff,
      emissiveMap: this.texture,
      emissiveIntensity: 0,
      roughness: 0.85,
      metalness: 0,
      toneMapped: false
    });
    const screen = new THREE.Mesh(this.screenGeometry, this.screenMaterial);
    screen.position.y = height / 2 + 2.6;
    this.group.add(screen);

    this.frameGeometry = new THREE.BoxGeometry(width + 0.34, height + 0.34, 0.22);
    this.frameMaterial = new THREE.MeshLambertMaterial({ color: 0x161b1e });
    const frame = new THREE.Mesh(this.frameGeometry, this.frameMaterial);
    frame.position.set(0, height / 2 + 2.6, -0.14);
    this.group.add(frame);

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

  /** 0 = full daylight, 1 = full night. Eased in update(). */
  setNightFactor(value: number): void {
    this.targetNight = THREE.MathUtils.clamp(value, 0, 1);
  }

  update(dt: number): void {
    this.elapsed += dt;
    this.nightFactor += (this.targetNight - this.nightFactor) * Math.min(1, dt * 3);
    const flicker =
      this.nightFactor > 0.35
        ? 1 + Math.sin(this.elapsed * 7.3) * 0.012 + Math.sin(this.elapsed * 19.7) * 0.006
        : 1;
    this.screenMaterial.emissiveIntensity = this.nightFactor * 1.9 * flicker;
    this.haloMaterial.opacity = this.nightFactor * 0.1 * flicker;

    const loaded = this.slides.filter(Boolean).length;
    if (loaded < 2) {
      if (this.dirty) this.renderSlide();
      return;
    }

    this.phaseTime += dt;
    if (this.phase === 'hold' && this.phaseTime >= HOLD_SECONDS) {
      this.phase = 'fade';
      this.phaseTime = 0;
      this.next = (this.current + 1) % this.slides.length;
      if (!this.slides[this.next]) this.next = (this.next + 1) % this.slides.length;
      this.dirty = true;
    } else if (this.phase === 'fade' && this.phaseTime >= FADE_SECONDS) {
      this.current = this.next;
      this.phase = 'hold';
      this.phaseTime = 0;
      this.dirty = true;
    }

    if (this.phase === 'fade') this.dirty = true;
    if (this.dirty) {
      this.renderSlide();
      this.dirty = this.phase === 'fade';
    }
  }

  private renderSlide(): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, SOURCE_WIDTH, SOURCE_HEIGHT);
    const current = this.slides[this.current];
    if (current) ctx.drawImage(current, 0, 0, SOURCE_WIDTH, SOURCE_HEIGHT);
    if (this.phase === 'fade') {
      const incoming = this.slides[this.next];
      if (incoming) {
        ctx.globalAlpha = THREE.MathUtils.clamp(this.phaseTime / FADE_SECONDS, 0, 1);
        ctx.drawImage(incoming, 0, 0, SOURCE_WIDTH, SOURCE_HEIGHT);
        ctx.globalAlpha = 1;
      }
    }
    this.texture.needsUpdate = true;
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
    this.texture.dispose();
  }
}
