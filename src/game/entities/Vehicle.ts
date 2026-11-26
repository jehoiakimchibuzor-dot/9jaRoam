import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { buildLoftGeometryData, type LoftStation } from './LoftGeometry.ts';
import { NPC_SKIN_TONES } from './CharacterSkin.ts';
import { mergeDirectMeshes, mergeDriverGroup, mergeVehicleShell } from './MeshMerge.ts';

export interface VehicleAccess {
  label: string;
  entry: THREE.Vector3;
  seat: THREE.Vector3;
  interactionRange: number;
  cameraHeight: number;
  /** Local-space boarding point for passengers, same convention as `entry`. */
  passengerEntry?: THREE.Vector3;
  /** Prompt shown when boarding this rig as a passenger. */
  passengerLabel?: string;
  /** Local-space passenger seats, same convention as `seat` (driver excluded). */
  seats?: THREE.Vector3[];
}

export interface VehicleRig {
  group: THREE.Group;
  steerPivots: THREE.Group[];
  spinners: THREE.Group[];
  wheelRadius: number;
  length: number;
  width: number;
  centerOfMassY: number;
  doorPivot?: THREE.Group;
  driver?: THREE.Group;
  steeringWheel?: THREE.Mesh;
  doorOpen?: boolean;
  access?: VehicleAccess;
  /** Optional top speed override, in metres per second. */
  maxSpeed?: number;
  /** Runtime damage state used by the game for player-driven vehicles. */
  health?: number;
  maxHealth?: number;
  burning?: number;
  wrecked?: boolean;
  fuel?: number;
  maxFuel?: number;
  /** Nitro pool, 0..1. Refills slowly while driving, burns while boosting. */
  nitro?: number;
  nitroMax?: number;
  /** Broad vehicle class. Cars may leave it unset for save compatibility. */
  kind?: 'car' | 'bike' | 'plane' | 'helicopter';
  propellers?: THREE.Group[];
  rotors?: THREE.Group[];
  rotorSpeed?: number;
  pitch?: number;
  roll?: number;
  yaw?: number;
  altitude?: number;
  verticalSpeed?: number;
  /** Hinges for retractable fixed-wing landing gear; empty for cars/rotorcraft. */
  landingGear?: THREE.Group[];
  /** 0 = gear down, 1 = gear fully stowed. */
  gearRetract?: number;
}

/** Bikes need their own classification once they are scaled up past 2.5 m. */
export function isMotorcycle(rig: VehicleRig): boolean {
  return rig.kind === 'bike' || rig.access?.label === 'OKADA';
}

export interface VehicleOverlap {
  normalX: number;
  normalZ: number;
  depth: number;
}

/** Returns the minimum separating axis for two oriented vehicle footprints. */
export function vehicleOverlap(
  a: THREE.Vector3,
  yawA: number,
  widthA: number,
  lengthA: number,
  b: THREE.Vector3,
  yawB: number,
  widthB: number,
  lengthB: number
): VehicleOverlap | null {
  const axes: Array<[number, number]> = [
    [Math.cos(yawA), -Math.sin(yawA)],
    [Math.sin(yawA), Math.cos(yawA)],
    [Math.cos(yawB), -Math.sin(yawB)],
    [Math.sin(yawB), Math.cos(yawB)]
  ];
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  let minimumDepth = Infinity;
  let normalX = 0;
  let normalZ = 0;

  for (const [axisX, axisZ] of axes) {
    const projection = dx * axisX + dz * axisZ;
    const radiusA =
      (widthA / 2) * Math.abs(Math.cos(yawA) * axisX - Math.sin(yawA) * axisZ) +
      (lengthA / 2) * Math.abs(Math.sin(yawA) * axisX + Math.cos(yawA) * axisZ);
    const radiusB =
      (widthB / 2) * Math.abs(Math.cos(yawB) * axisX - Math.sin(yawB) * axisZ) +
      (lengthB / 2) * Math.abs(Math.sin(yawB) * axisX + Math.cos(yawB) * axisZ);
    const depth = radiusA + radiusB - Math.abs(projection);
    if (depth <= 0) return null;
    if (depth < minimumDepth) {
      minimumDepth = depth;
      const direction = projection >= 0 ? 1 : -1;
      normalX = axisX * direction;
      normalZ = axisZ * direction;
    }
  }

  return { normalX, normalZ, depth: minimumDepth };
}

const surfaceMaterials = new Map<string, THREE.MeshStandardMaterial>();

function mat(color: number, roughness = 0.7, metalness = 0.05): THREE.MeshStandardMaterial {
  const key = `${color}:${roughness}:${metalness}`;
  let material = surfaceMaterials.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color, roughness, metalness, flatShading: false });
    surfaceMaterials.set(key, material);
  }
  return material;
}

const paintMaterials = new Map<number, THREE.MeshStandardMaterial>();

/** Glossy clear-coated body paint — merged into CAR_PAINT_MATERIAL later. */
function paintMat(color: number): THREE.MeshStandardMaterial {
  let material = paintMaterials.get(color);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.42 });
    material.userData.carPaint = true;
    paintMaterials.set(color, material);
  }
  return material;
}

const chromeMaterials = new Map<string, THREE.MeshStandardMaterial>();

/** Polished brightwork — merged into CAR_TRIM_MATERIAL later. */
function chromeMat(color = 0xd7dade, roughness = 0.16): THREE.MeshStandardMaterial {
  const key = `${color}:${roughness}`;
  let material = chromeMaterials.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.9 });
    material.userData.chrome = true;
    chromeMaterials.set(key, material);
  }
  return material;
}

const glassMaterials = new Map<number, THREE.MeshStandardMaterial>();

function glassMat(color = 0x4a7fae): THREE.MeshStandardMaterial {
  let material = glassMaterials.get(color);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.16,
      metalness: 0.25,
      transparent: true,
      opacity: 0.5,
      depthWrite: false
    });
    glassMaterials.set(color, material);
  }
  return material;
}

const glowMaterials = new Map<string, THREE.MeshStandardMaterial>();

function glowMat(
  color: number,
  emissive: number,
  intensity: number,
  roughness = 0.25
): THREE.MeshStandardMaterial {
  const key = `${color}:${emissive}:${intensity}:${roughness}`;
  let material = glowMaterials.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color,
      emissive,
      emissiveIntensity: intensity,
      roughness,
      metalness: 0
    });
    glowMaterials.set(key, material);
  }
  return material;
}

function surfaceMat(value: number | THREE.Material, roughness: number): THREE.Material {
  return typeof value === 'number' ? mat(value, roughness) : value;
}

function rbox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  radius: number,
  color: number | THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  roughness = 0.7
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new RoundedBoxGeometry(w, h, d, 3, radius),
    surfaceMat(color, roughness)
  );
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function box(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  color: number | THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  roughness = 0.7
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), surfaceMat(color, roughness));
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/**
 * Draw readable two-door shut lines and handles on the low coupes. These are
 * separate thin boxes so mergeVehicleShell still folds them into the shared
 * body/chrome materials instead of creating a mesh per line.
 */
function addCoupeDoorMarks(
  parent: THREE.Object3D,
  sideX: number,
  beltY: number,
  frontSeamZ: number,
  rearSeamZ: number,
  handleZ: number,
  dark: number,
  handleMaterial: THREE.Material
): void {
  const doorLength = Math.abs(frontSeamZ - rearSeamZ);
  const doorMidZ = (frontSeamZ + rearSeamZ) * 0.5;
  for (const side of [-1, 1]) {
    const x = side * sideX;
    // Front and rear shut lines plus the horizontal belt line. They are kept
    // thick enough to read after the whole rig is scaled up on a phone screen.
    box(parent, 0.035, 0.52, 0.06, dark, x, beltY - 0.27, frontSeamZ);
    box(parent, 0.035, 0.52, 0.06, dark, x, beltY - 0.27, rearSeamZ);
    box(parent, 0.03, 0.035, doorLength, dark, x, beltY, doorMidZ);
    // Recess first, then the chrome pull just proud of the panel.
    box(parent, 0.04, 0.09, 0.34, dark, x, beltY - 0.1, handleZ);
    box(parent, 0.055, 0.06, 0.24, handleMaterial, x + side * 0.02, beltY - 0.09, handleZ);
  }
}

/** Rounded box with clear-coated car paint. */
function prbox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  radius: number,
  color: number,
  x = 0,
  y = 0,
  z = 0
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new RoundedBoxGeometry(w, h, d, 3, radius),
    paintMat(color)
  );
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/** Sharp box with clear-coated car paint. */
function pbox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  color: number,
  x = 0,
  y = 0,
  z = 0
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), paintMat(color));
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/**
 * Loft a continuous car body through cross-sections. Each section is a car-like
 * polygon (flat underside, rounded rocker, vertical side, shoulder crease and
 * a gently crowned deck) so the silhouette tapers at the nose and tail instead
 * of reading as a stack of rectangular boxes.
 */
function loftBody(
  parent: THREE.Object3D,
  stations: LoftStation[],
  color: number,
  material?: THREE.Material
): THREE.Mesh {
  const { positions, indices } = buildLoftGeometryData(stations);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material ?? paintMat(color));
  parent.add(mesh);
  return mesh;
}

function emissive(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  color: number,
  glow: number,
  intensity: number,
  x = 0,
  y = 0,
  z = 0
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), glowMat(color, glow, intensity));
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function addWheels(
  group: THREE.Group,
  wheelRadius: number,
  positions: Array<[number, number, boolean]>,
  width: number,
  rimColor = 0x9aa0a6,
  centerY = wheelRadius
): { steerPivots: THREE.Group[]; spinners: THREE.Group[] } {
  const steerPivots: THREE.Group[] = [];
  const spinners: THREE.Group[] = [];
  for (const [x, z, steerable] of positions) {
    const pivot = new THREE.Group();
    pivot.position.set(x, centerY, z);
    group.add(pivot);
    if (steerable) steerPivots.push(pivot);
    const spinner = new THREE.Group();
    pivot.add(spinner);
    spinners.push(spinner);
    const tyre = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelRadius, wheelRadius, width, 16),
      mat(0x141416, 0.92)
    );
    tyre.rotation.z = Math.PI / 2;
    spinner.add(tyre);
    const rim = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelRadius * 0.55, wheelRadius * 0.55, width + 0.02, 12),
      mat(rimColor, 0.4, 0.5)
    );
    rim.rotation.z = Math.PI / 2;
    spinner.add(rim);
    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelRadius * 0.2, wheelRadius * 0.2, width + 0.04, 8),
      mat(0xc8ccd0, 0.35, 0.6)
    );
    hub.rotation.z = Math.PI / 2;
    spinner.add(hub);
  }
  return { steerPivots, spinners };
}

/**
 * One retracting leg: a hinge at the strut top holds both the strut and its
 * wheel. Keeping the wheel spinner inside the hinge lets mergeVehicleShell()
 * flatten the strut while mergeDirectMeshes() still flattens the tyre/rim/hub
 * into a single vertex-coloured mesh.
 */
function addRetractingGear(
  group: THREE.Group,
  radius: number,
  width: number,
  x: number,
  z: number,
  hingeY: number,
  axis: 'x' | 'z',
  angle: number,
  strutColor: number,
  strutWidth: number,
  strutHeight: number,
  spinners: THREE.Group[],
  landingGear: THREE.Group[],
  steerPivots?: THREE.Group[]
): void {
  const hinge = new THREE.Group();
  hinge.name = `landing-gear-${landingGear.length}`;
  hinge.position.set(x, hingeY, z);
  hinge.userData.gearAxis = axis;
  hinge.userData.gearAngle = angle;
  group.add(hinge);
  landingGear.push(hinge);

  const strut = new THREE.Mesh(
    new THREE.BoxGeometry(strutWidth, strutHeight, strutWidth),
    mat(strutColor)
  );
  strut.position.y = radius - hingeY;
  hinge.add(strut);

  const wheelCenterY = radius - hingeY;
  const wheels = addWheels(hinge, radius, [[0, 0, false]], width, 0x9aa0a6, wheelCenterY);
  if (steerPivots) steerPivots.push(...wheels.steerPivots);
  spinners.push(...wheels.spinners);
}

/** 0 = wheels down, 1 = wheels tucked into the fuselage/wings. */
export function setLandingGear(rig: VehicleRig, retract: number): void {
  const gears = rig.landingGear;
  if (!gears?.length) return;
  const t = Math.max(0, Math.min(1, retract));
  rig.gearRetract = t;
  for (const gear of gears) {
    const axis = gear.userData.gearAxis as 'x' | 'z' | undefined;
    const angle = typeof gear.userData.gearAngle === 'number' ? gear.userData.gearAngle : 0;
    if (axis) gear.rotation[axis] = angle * t;
    // Fully stowed wheels disappear instead of clipping through the shell.
    gear.visible = t < 0.995;
  }
}

/** Smooth retraction/extension; upward takes slightly longer than drop-down. */
export function updateLandingGear(rig: VehicleRig, dt: number, retract: number): void {
  const target = Math.max(0, Math.min(1, retract));
  const current = rig.gearRetract ?? 0;
  if (Math.abs(current - target) < 0.001) return;
  const step = dt * (target > current ? 0.85 : 1.4);
  setLandingGear(
    rig,
    target > current ? Math.min(target, current + step) : Math.max(target, current - step)
  );
}

let headlightBeamMaterial: THREE.MeshBasicMaterial | null = null;
let headlightBeamGeometry: THREE.BufferGeometry | null = null;

/** Soft painted pool used by NPC headlights instead of real spotlights. */
function getHeadlightBeamTexture(): THREE.CanvasTexture {
  const width = 128;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // v = 0 is the bumper edge, so the wash fades away from the car.
    const wash = ctx.createLinearGradient(0, height, 0, 0);
    wash.addColorStop(0, 'rgba(255, 244, 214, 0.8)');
    wash.addColorStop(0.4, 'rgba(255, 236, 194, 0.4)');
    wash.addColorStop(1, 'rgba(255, 228, 178, 0)');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
    for (const cx of [width * 0.28, width * 0.72]) {
      const core = ctx.createRadialGradient(cx, height * 0.94, 1, cx, height * 0.84, height * 0.52);
      core.addColorStop(0, 'rgba(255, 250, 236, 0.9)');
      core.addColorStop(0.45, 'rgba(255, 238, 200, 0.26)');
      core.addColorStop(1, 'rgba(255, 230, 190, 0)');
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, width, height);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

// ------------------------------------------------------------------ decals
// Painted-on registration/lettering. These are added to the rig *after*
// finishVehicle has merged the shell, so they keep their own textured material
// instead of being baked into the vertex-colour batch.
const decalMaterials = new Map<string, THREE.MeshBasicMaterial>();

function decalMat(text: string, ink: string): THREE.MeshBasicMaterial {
  const key = `${text}:${ink}`;
  let material = decalMaterials.get(key);
  if (!material) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 256, 64);
      ctx.fillStyle = ink;
      ctx.font = 'bold 46px Arial, Helvetica, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, 34);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false
    });
    decalMaterials.set(key, material);
  }
  return material;
}

/** Add `text` decals to both flanks of a fuselage. */
function addRegistration(
  group: THREE.Group,
  text: string,
  ink: string,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number
): void {
  const material = decalMat(text, ink);
  for (const side of [-1, 1]) {
    const decal = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    decal.position.set(side * x, y, z);
    decal.rotation.y = side * Math.PI / 2;
    decal.renderOrder = 1;
    group.add(decal);
  }
}

function getHeadlightBeamMaterial(): THREE.MeshBasicMaterial {
  if (!headlightBeamMaterial) {
    headlightBeamMaterial = new THREE.MeshBasicMaterial({
      map: getHeadlightBeamTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.3,
      toneMapped: false,
      side: THREE.DoubleSide
    });
  }
  return headlightBeamMaterial;
}

/** Unit trapezoid: 1 m wide at the bumper, widening to 2.1 m, 1 m long. */
function getHeadlightBeamGeometry(): THREE.BufferGeometry {
  if (headlightBeamGeometry) return headlightBeamGeometry;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      [-0.5, 0, 0, 0.5, 0, 0, 1.05, 0, 1, -1.05, 0, 1],
      3
    )
  );
  geometry.setAttribute(
    'uv',
    new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2)
  );
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  geometry.computeVertexNormals();
  headlightBeamGeometry = geometry;
  return geometry;
}

function defaultToughness(rig: VehicleRig): number {
  const label = rig.access?.label ?? '';
  if (label === 'OKADA') return 180;
  if (label === 'SPORT CAR') return 300;
  if (label === 'LUXURY CAR') return 420;
  if (label === 'DANFO') return 480;
  if (label === 'KEKE') return 280;
  if (label === 'SEDAN') return 360;
  // Police cruisers are the only rig without an access descriptor.
  return 400;
}

/** Gives a rig a damage pool the first time it is touched. */
export function ensureVehicleHealth(rig: VehicleRig): void {
  if (rig.maxHealth === undefined || rig.health === undefined) {
    rig.maxHealth = defaultToughness(rig);
    rig.health = rig.maxHealth;
    rig.burning = 0;
    rig.wrecked = false;
  }
  if (rig.nitro === undefined || rig.nitroMax === undefined) {
    rig.nitroMax = 1;
    rig.nitro = 1;
  }
}

/**
 * Vehicles were tuned before the characters were rebuilt, so they read a
 * little small next to the new 1.8 m bodies. Scale the whole rig (and its
 * collision/access numbers) as one unit. Bikes get the biggest bump so the
 * rider no longer looks like a child on a toy.
 */
function scaleVehicle(rig: VehicleRig, factor: number): void {
  if (factor === 1) return;
  rig.group.scale.setScalar(factor);
  rig.width *= factor;
  rig.length *= factor;
  rig.wheelRadius *= factor;
  rig.centerOfMassY *= factor;
  if (rig.access) {
    rig.access.entry.multiplyScalar(factor);
    rig.access.seat.multiplyScalar(factor);
    rig.access.passengerEntry?.multiplyScalar(factor);
    if (rig.access.seats) {
      for (const seat of rig.access.seats) seat.multiplyScalar(factor);
    }
    rig.access.cameraHeight *= factor;
    rig.access.interactionRange *= factor;
  }
}

function finishVehicle(rig: VehicleRig): VehicleRig {
  ensureVehicleHealth(rig);
  const exclude = new Set<THREE.Object3D>();
  if (rig.steeringWheel) exclude.add(rig.steeringWheel);
  const spinnerSet = new Set<THREE.Object3D>(rig.spinners);

  mergeVehicleShell(rig.group, exclude);

  // Walk every nested group: retracting gear hinges place wheel spinners one
  // level deeper than ordinary car wheels, and both still need their 3 tyre
  // meshes collapsed into one without losing the hinge animation.
  rig.group.traverse((obj) => {
    if (!(obj instanceof THREE.Group) || obj === rig.group || obj === rig.driver) return;
    if (spinnerSet.has(obj)) {
      mergeDirectMeshes(obj, 'vertexColor');
      return;
    }
    mergeVehicleShell(obj, exclude);
  });

  if (rig.driver) mergeDriverGroup(rig.driver);

  rig.group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  const label = rig.access?.label ?? '';
  const isAircraft = rig.kind === 'plane' || rig.kind === 'helicopter';
  // The airliner is a full-size ~71 m long / ~64 m span wide-body, not a
  // business jet. Its footprint, wheel size, boarding point and camera height
  // all scale with the shell so the runway, hangar and player entry line up.
  // Camera height and interaction range are tuned at the access definition so
  // their scaled values stay usable instead of towering over the fuselage.
  const isAirliner = rig.kind === 'plane' && label === 'JET';
  // Deliberately generous this time: the previous 1.08-1.3 bump was too subtle
  // on a phone. Cars now read as full-sized, and the biker is clearly a rider
  // instead of a doll. Danfo stays smallest because it already overflows bays.
  const factor =
    isAirliner ? 4.3 :
    isAircraft ? 1.08 :
    label === 'OKADA' ? 1.5 :
    label === 'KEKE' ? 1.25 :
    label === 'DANFO' ? 1.14 :
    1.28;
  scaleVehicle(rig, factor);
  if (
    label === 'SEDAN' ||
    label === 'SPORT CAR' ||
    label === 'AZURE GT' ||
    label === 'LUXURY CAR' ||
    (!rig.access && rig.length >= 4)
  ) {
    const heightFactor = 1.22;
    rig.group.scale.y *= heightFactor;
    rig.centerOfMassY *= heightFactor;
    if (rig.access) rig.access.cameraHeight *= heightFactor;
  }

  // Headlights are two real spotlights aimed down at the tarmac. There is
  // deliberately no additive cone mesh: a glowing volume above the bonnet
  // reads as a searchlight and washes out the whole car at night.
  const headlightSpots = new THREE.Group();
  headlightSpots.name = 'headlight-spots';
  for (const side of [-1, 1]) {
    // Soft low beam aimed down the tarmac. The wide penumbra keeps the pool
    // gentle instead of a hard white wedge, and because the cone is tipped at
    // the road it never glows up over the bonnet.
    const spot = new THREE.SpotLight(0xfff1cf, 1800, 55, Math.PI / 10, 0.9, 1.7);
    spot.position.set(side * Math.min(rig.width * 0.28, 0.68), 0.7, rig.length / 2 - 0.05);
    spot.castShadow = false;
    spot.target.position.set(
      side * Math.min(rig.width * 0.3, 0.72),
      -0.55,
      rig.length / 2 + 18
    );
    headlightSpots.add(spot, spot.target);
  }
  headlightSpots.visible = false;
  rig.group.add(headlightSpots);
  rig.group.userData.headlightSpots = headlightSpots;

  // A single additive trapezoid on the road for NPC traffic. One draw call per
  // car, unlike a pair of real spotlights per car.
  const headlightBeams = new THREE.Mesh(
    getHeadlightBeamGeometry(),
    getHeadlightBeamMaterial()
  );
  headlightBeams.name = 'headlight-beams';
  headlightBeams.position.set(0, 0.035, rig.length / 2 - 0.25);
  headlightBeams.scale.set(rig.width * 1.15, 1, 17);
  headlightBeams.castShadow = false;
  headlightBeams.receiveShadow = false;
  headlightBeams.renderOrder = 2;
  headlightBeams.visible = false;
  rig.group.add(headlightBeams);
  rig.group.userData.headlightBeams = headlightBeams;

  // Pooled nitro flames. Two additive cones at the exhausts, hidden until the
  // boost is active; scaling them by the smoothed boost input gives a cheap
  // spool-up effect without particles on mobile.
  const boostFlames = new THREE.Group();
  boostFlames.name = 'boost-flames';
  for (const side of [-1, 1]) {
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.12, 0.8, 8),
      new THREE.MeshBasicMaterial({
        color: 0xff8a24,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    flame.rotation.x = -Math.PI / 2;
    flame.position.set(side * Math.min(rig.width * 0.28, 0.6), 0.32, -rig.length / 2 - 0.25);
    boostFlames.add(flame);
    const core = new THREE.Mesh(
      new THREE.ConeGeometry(0.055, 0.5, 8),
      new THREE.MeshBasicMaterial({
        color: 0xd8f4ff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    core.rotation.x = -Math.PI / 2;
    core.position.set(side * Math.min(rig.width * 0.28, 0.6), 0.32, -rig.length / 2 - 0.15);
    boostFlames.add(core);
  }
  boostFlames.visible = false;
  rig.group.add(boostFlames);
  rig.group.userData.boostFlames = boostFlames;
  return rig;
}

export function setVehicleNightLighting(
  rig: VehicleRig,
  enabled: boolean,
  illuminateRoad = false
): void {
  const spots = rig.group.userData.headlightSpots as THREE.Group | undefined;
  if (spots) spots.visible = enabled && illuminateRoad;
  // Traffic cars get a cheap painted beam instead of two extra spotlights, so
  // every car on the road reads as having its headlights on at night.
  const beams = rig.group.userData.headlightBeams as THREE.Mesh | undefined;
  if (beams) beams.visible = enabled && !illuminateRoad;
}

/**
 * Toggles the people inside a rig. Passenger meshes are optional: rigs without
 * them simply show/hide the driver, so callers can use one API for every vehicle.
 */
export function setVehicleCrewVisible(
  rig: VehicleRig,
  driverVisible: boolean,
  passengerCount = 0
): void {
  if (rig.driver) rig.driver.visible = driverVisible;
  const passengers = rig.group.userData.passengers as THREE.Group[] | undefined;
  if (!passengers) return;
  for (let i = 0; i < passengers.length; i += 1) {
    passengers[i].visible = i < passengerCount;
  }
}

function buildDriver(helmetColor?: number, bike = false): THREE.Group {
  const driver = new THREE.Group();
  const shirts = [0x3a4a5c, 0x2f5d9e, 0x2f7f5b, 0x7a4a2a, 0xd4a12f];
  const skin = NPC_SKIN_TONES[Math.floor(Math.random() * NPC_SKIN_TONES.length)];
  const shirt = shirts[Math.floor(Math.random() * shirts.length)];
  const pants = 0x22252e;

  // Torso with shoulders and a collar.
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.26, 6, 12), mat(shirt, 0.9));
  torso.position.set(0, 0.33, 0);
  driver.add(torso);
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.062, 10, 8), mat(shirt, 0.9));
    shoulder.position.set(side * 0.155, 0.43, 0);
    driver.add(shoulder);
  }
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.055, 0.08, 10), mat(skin, 0.85));
  neck.position.set(0, 0.52, 0);
  driver.add(neck);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.068, 0.025, 12), mat(0xe8e4dc, 0.9));
  collar.position.set(0, 0.485, 0);
  driver.add(collar);

  // Head with jaw, ears, eyes, nose and mouth so the driver reads as a person.
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.103, 18, 14), mat(skin, 0.85));
  head.position.set(0, 0.625, 0.008);
  head.scale.set(0.94, 1.06, 1.0);
  driver.add(head);
  const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), mat(skin, 0.85));
  jaw.position.set(0, 0.545, 0.055);
  jaw.scale.set(1.3, 0.7, 0.9);
  driver.add(jaw);
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), mat(skin, 0.85));
    ear.position.set(side * 0.098, 0.62, 0.002);
    ear.scale.set(0.45, 1, 0.8);
    driver.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0105, 8, 6), mat(0xf0e8da, 0.6));
    eye.position.set(side * 0.041, 0.64, 0.094);
    eye.scale.z = 0.55;
    driver.add(eye);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.0055, 6, 5), mat(0x17110c, 0.5));
    pupil.position.set(side * 0.041, 0.64, 0.104);
    driver.add(pupil);
  }
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.038, 8), mat(skin, 0.85));
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.605, 0.11);
  driver.add(nose);
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.006, 0.008), mat(0x4a2a1c, 0.8));
  mouth.position.set(0, 0.57, 0.103);
  driver.add(mouth);

  if (helmetColor !== undefined) {
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.132, 16, 12), mat(helmetColor, 0.35, 0.2));
    helmet.position.set(0, 0.65, -0.005);
    helmet.scale.set(1.0, 0.95, 1.06);
    driver.add(helmet);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.075, 0.045), mat(0x11151a, 0.2, 0.4));
    visor.position.set(0, 0.668, 0.113);
    visor.rotation.x = -0.06;
    driver.add(visor);
  } else {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), mat(0x17181c, 0.85));
    cap.position.set(0, 0.675, -0.008);
    cap.scale.set(1.02, 0.68, 1.05);
    driver.add(cap);
    const brim = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.02, 0.1), mat(0x17181c, 0.85));
    brim.position.set(0, 0.675, 0.1);
    brim.rotation.x = -0.12;
    driver.add(brim);
  }

  for (const side of [-1, 1]) {
    // Upper arm, forearm and a hand. Bike riders reach the bars out wide;
    // car drivers keep their hands closer together on the wheel.
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.046, 0.19, 5, 8), mat(shirt, 0.9));
    upper.position.set(side * (bike ? 0.2 : 0.205), bike ? 0.38 : 0.33, bike ? 0.14 : 0.06);
    upper.rotation.x = bike ? -1.05 : -0.85;
    driver.add(upper);
    const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.043, 8, 6), mat(skin, 0.85));
    elbow.position.set(side * (bike ? 0.24 : 0.205), bike ? 0.3 : 0.22, bike ? 0.3 : 0.16);
    driver.add(elbow);
    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.18, 5, 8), mat(skin, 0.85));
    forearm.position.set(side * (bike ? 0.26 : 0.19), bike ? 0.29 : 0.24, bike ? 0.41 : 0.28);
    forearm.rotation.x = bike ? -1.2 : -1.15;
    driver.add(forearm);
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.05, 0.075), mat(skin, 0.85));
    palm.position.set(side * (bike ? 0.28 : 0.17), bike ? 0.28 : 0.29, bike ? 0.51 : 0.4);
    palm.rotation.x = -0.4;
    driver.add(palm);
    for (let f = 0; f < 3; f += 1) {
      const finger = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.04), mat(skin, 0.85));
      const gripX = bike ? 0.265 + f * 0.014 : 0.155 + f * 0.014;
      finger.position.set(side * gripX, bike ? 0.305 : 0.305, bike ? 0.545 : 0.43);
      finger.rotation.x = -0.5;
      driver.add(finger);
    }

    // Thigh, knee, shin and shoe. Bike legs straddle the tank with boots on
    // the pegs; car legs tuck forward under the dashboard.
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.26, 5, 8), mat(pants, 0.9));
    thigh.position.set(side * (bike ? 0.19 : 0.09), bike ? 0.12 : 0.17, bike ? 0.13 : 0.14);
    thigh.rotation.x = Math.PI / 2 - (bike ? 0.3 : 0.12);
    driver.add(thigh);
    const knee = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 6), mat(pants, 0.9));
    knee.position.set(side * (bike ? 0.28 : 0.09), bike ? 0.02 : 0.175, bike ? 0.24 : 0.3);
    driver.add(knee);
    const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.24, 5, 8), mat(pants, 0.9));
    shin.position.set(side * (bike ? 0.31 : 0.09), bike ? -0.07 : 0.075, bike ? 0.32 : 0.33);
    shin.rotation.x = bike ? -0.5 : -0.1;
    driver.add(shin);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.19), mat(0x18191c, 0.75));
    shoe.position.set(side * (bike ? 0.33 : 0.09), bike ? -0.16 : 0.005, bike ? 0.39 : 0.38);
    driver.add(shoe);
  }

  driver.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  driver.visible = false;
  return driver;
}

/**
 * A couple of low-cost cabin bodies for the roomy rigs. They are added after
 * finishVehicle so mergeVehicleShell cannot bake them into the body panels;
 * mergeDriverGroup still collapses each body into a single draw call. The
 * group-level scale from finishVehicle applies to these offsets as well, so
 * they use the same local coordinates as the rest of the rig.
 */
function addCabinPassengers(rig: VehicleRig, positions: THREE.Vector3[]): void {
  const passengers: THREE.Group[] = [];
  for (const position of positions) {
    const passenger = buildDriver();
    passenger.position.copy(position);
    mergeDriverGroup(passenger);
    passenger.visible = false;
    rig.group.add(passenger);
    passengers.push(passenger);
  }
  rig.group.userData.passengers = passengers;
}

export function createDanfo(color = 0xd08a25): VehicleRig {
  const group = new THREE.Group();
  const dark = 0x1b1d20;
  const glass = glassMat(0x4a7fae);
  const wheelRadius = 0.44;
  const length = 7;

  rbox(group, 2.4, 0.5, length - 0.1, 0.12, 0x1a1b1e, 0, 0.42, 0, 0.95);
  rbox(group, 2.4, 0.62, length, 0.18, color, 0, 1.0, 0, 0.72);
  rbox(group, 2.4, 0.12, length, 0.18, color, 0, 2.1, 0, 0.72);
  rbox(group, 2.36, 0.45, length - 0.5, 0.14, color, 0, 2.32, -0.2, 0.72);

  box(group, 2.42, 0.09, length - 0.15, dark, 0, 1.28, 0, 0.85);
  box(group, 2.43, 0.06, length - 0.15, 0x9a7218, 0, 1.12, 0, 0.8);

  const wind = rbox(group, 2.12, 0.85, 0.07, 0.02, 0x4a7fae, 0, 1.78, 3.32, 0.24);
  wind.rotation.x = -0.5;
  wind.material = glass;
  rbox(group, 2.1, 0.6, 0.06, 0.02, 0x4a7fae, 0, 1.42, 3.48, 0.24).material = glass;
  box(group, 0.12, 0.95, 0.3, color, -1.08, 1.76, 3.2);
  box(group, 0.12, 0.95, 0.3, color, 1.08, 1.76, 3.2);

  for (const side of [-1, 1]) {
    rbox(group, 0.06, 0.62, 1.7, 0.02, 0x4a7fae, side * 1.21, 1.75, 0.5, 0.22).material = glass;
    rbox(group, 0.06, 0.62, 1.5, 0.02, 0x4a7fae, side * 1.21, 1.75, -1.4, 0.22).material = glass;
    rbox(group, 0.06, 0.62, 1.1, 0.02, 0x4a7fae, side * 1.21, 1.75, -2.7, 0.22).material = glass;
    box(group, 0.07, 0.65, 0.1, dark, side * 1.22, 1.73, 1.48);
    box(group, 0.07, 0.65, 0.1, dark, side * 1.22, 1.73, 1.42);
    box(group, 0.07, 0.65, 0.1, dark, side * 1.22, 1.73, -0.5);
    box(group, 0.07, 0.65, 0.1, dark, side * 1.22, 1.73, -2.1);
    box(group, 0.12, 0.8, 0.12, color, side * 1.16, 1.72, 3.4);
    box(group, 0.12, 0.8, 0.12, color, side * 1.16, 1.72, -3.4);
  }

  rbox(group, 2.14, 0.55, 0.07, 0.02, 0x4a7fae, 0, 1.72, -3.46, 0.22).material = glass;
  box(group, 2.2, 0.5, 0.06, color, 0, 1.5, -3.48);
  box(group, 2.24, 0.08, 0.09, dark, 0, 1.74, -3.5);
  box(group, 0.03, 0.8, 0.04, dark, -0.72, 1.62, -3.52);
  box(group, 0.03, 0.8, 0.04, dark, 0.72, 1.62, -3.52);
  box(group, 0.56, 0.13, 0.04, 0xf1efe6, 0, 1.02, -3.53);

  rbox(group, 2.3, 0.16, 0.22, 0.05, dark, 0, 0.52, length / 2 - 0.05, 0.9);
  rbox(group, 2.3, 0.16, 0.22, 0.05, dark, 0, 0.52, -length / 2 + 0.05, 0.9);

  box(group, 1.7, 0.3, 0.12, dark, 0, 1.05, 3.51);
  for (const dx of [-0.55, 0, 0.55]) {
    box(group, 0.08, 0.26, 0.08, dark, dx, 1.2, 3.52);
  }
  const hl = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), glowMat(0xfdf8e8, 0xfff3c0, 1.4));
  hl.position.set(-0.78, 1.28, 3.5);
  hl.scale.set(1, 0.72, 0.5);
  group.add(hl);
  const hl2 = hl.clone();
  hl2.position.x = 0.78;
  group.add(hl2);

  emissive(group, 0.3, 0.18, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, -0.8, 1.1, -3.52);
  emissive(group, 0.3, 0.18, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, 0.8, 1.1, -3.52);

  for (const side of [-1, 1]) {
    box(group, 0.07, 0.1, 0.24, dark, side * 1.3, 1.95, 2.75);
    box(group, 0.16, 0.08, 0.06, 0x2a2c30, side * 1.4, 1.95, 2.65);
  }

  const interior = new THREE.Group();
  group.add(interior);
  box(interior, 2.1, 0.08, length - 0.4, 0x555048, 0, 0.72, 0);
  box(interior, 1.9, 0.5, 0.55, 0x3a352c, 0, 1.0, -0.6);
  box(interior, 1.9, 0.5, 0.55, 0x3a352c, 0, 1.0, -1.8);
  box(interior, 1.9, 0.45, 0.5, 0x3a352c, 0, 0.98, -2.9);
  box(interior, 1.9, 0.5, 0.5, 0x2e2b25, 0, 1.0, 0.5);
  box(interior, 2.0, 0.36, 0.4, 0x1e1f22, 0, 1.28, 2.7);
  box(interior, 1.8, 0.06, 0.3, 0x33363a, 0, 1.5, 2.55);

  const steering = new THREE.Mesh(
    new THREE.TorusGeometry(0.17, 0.028, 8, 18),
    mat(0x17181b, 0.6)
  );
  steering.position.set(0.68, 1.45, 2.42);
  steering.rotation.x = -0.55;
  interior.add(steering);
  box(interior, 0.06, 0.28, 0.06, 0x2a2c30, 0.68, 1.3, 2.5);

  const driver = buildDriver();
  driver.position.set(0.68, 1.0, 1.55);
  interior.add(driver);

  const doorPivot = new THREE.Group();
  doorPivot.position.set(1.21, 1.5, 2.5);
  group.add(doorPivot);
  rbox(doorPivot, 0.07, 0.55, 1.3, 0.03, color, 0, -0.35, -0.65);
  rbox(doorPivot, 0.07, 0.6, 1.26, 0.02, 0x4a7fae, 0, 0.28, -0.65, 0.22).material = glass;
  box(doorPivot, 0.08, 0.07, 1.3, dark, 0, 0.0, -0.65);
  box(doorPivot, 0.09, 0.08, 0.24, dark, 0.02, -0.05, -1.1);
  doorPivot.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  const wheels = addWheels(
    group,
    wheelRadius,
    [
      [-1.24, 2.15, true],
      [1.24, 2.15, true],
      [-1.24, -2.15, false],
      [1.24, -2.15, false]
    ],
    0.32
  );

  const rig = finishVehicle({
    group,
    steerPivots: wheels.steerPivots,
    spinners: wheels.spinners,
    wheelRadius,
    length,
    width: 2.4,
    centerOfMassY: 0.85,
    doorPivot,
    driver,
    steeringWheel: steering,
    doorOpen: false,
    access: {
      label: 'DANFO',
      entry: new THREE.Vector3(1.72, 0, 1.35),
      seat: new THREE.Vector3(0.68, 0, 1.55),
      interactionRange: 2.9,
      cameraHeight: 2.0,
      passengerEntry: new THREE.Vector3(1.72, 0, -0.5),
      passengerLabel: 'PASSENGER',
      seats: [
        new THREE.Vector3(-0.68, 0, 1.55),
        new THREE.Vector3(-0.7, 0, 0.5),
        new THREE.Vector3(0.7, 0, 0.5),
        new THREE.Vector3(-0.7, 0, -0.6)
      ]
    }
  });
  addCabinPassengers(rig, [
    new THREE.Vector3(-0.68, 1.0, 1.55),
    new THREE.Vector3(-0.7, 1.0, 0.5)
  ]);
  return rig;
}

export function createSedan(color = 0x2f5d9e, police = false, luxury = false): VehicleRig {
  const group = new THREE.Group();
  const dark = 0x1b1d20;
  const glass = glassMat(0x3d5a72);
  const wheelRadius = 0.34;
  const length = 4.4;
  const bodyColor = police ? 0xe8e8e6 : color;

  // Painted panels use a clear-coated material so the body reads as metal,
  // not matte plastic. Glass and trim stay separate for proper reflections.
  prbox(group, 1.8, 0.5, length, 0.14, bodyColor, 0, 0.55, 0);
  prbox(group, 1.7, 0.1, 2.15, 0.04, bodyColor, 0, 1.32, -0.2);
  rbox(group, 1.7, 0.1, 2.05, 0.1, 0x141519, 0, 0.8, -0.2, 0.95);
  for (const side of [-1, 1]) {
    pbox(group, 0.07, 0.52, 0.09, bodyColor, side * 0.78, 1.06, 0.84);
    pbox(group, 0.07, 0.52, 0.09, bodyColor, side * 0.78, 1.06, -1.14);
  }
  prbox(group, 1.34, 0.12, 0.92, 0.08, bodyColor, 0, 0.84, 1.47);
  prbox(group, 1.28, 0.1, 0.62, 0.06, bodyColor, 0, 0.82, -1.63);
  rbox(group, 0.78, 0.18, 0.045, 0.035, 0x24282c, 0, 0.69, 2.22, 0.55);
  for (let i = 0; i < 5; i += 1) {
    box(group, 0.025, 0.12, 0.02, 0x9aa0a6, -0.28 + i * 0.14, 0.69, 2.25, 0.45);
  }
  box(group, 0.72, 0.12, 0.035, 0xb9c0c6, 0, 0.47, 2.21, 0.35);
  box(group, 0.54, 0.1, 0.035, 0xb9c0c6, 0, 0.48, -2.2, 0.35);
  const windshield = rbox(group, 1.56, 0.4, 0.06, 0.02, 0x3d5a72, 0, 1.1, 0.95, 0.22);
  windshield.rotation.x = -0.32;
  windshield.material = glass;
  const rearWindow = rbox(group, 1.54, 0.36, 0.06, 0.02, 0x3d5a72, 0, 1.1, -1.22, 0.22);
  rearWindow.rotation.x = 0.32;
  rearWindow.material = glass;
  rbox(group, 0.05, 0.32, 1.7, 0.02, 0x3d5a72, -0.81, 1.1, -0.15, 0.22).material = glass;
  rbox(group, 0.05, 0.32, 1.7, 0.02, 0x3d5a72, 0.81, 1.1, -0.15, 0.22).material = glass;
  for (const side of [-1, 1]) {
    box(group, 0.16, 0.035, 0.045, chromeMat(), side * 0.91, 0.91, 0.1, 0.35);
    box(group, 0.035, 0.16, 0.035, dark, side * 0.92, 1.0, 1.0, 0.8);
    prbox(group, 0.18, 0.12, 0.12, 0.035, bodyColor, side * 0.99, 1.05, 1.03);
    rbox(group, 0.035, 0.045, 0.06, 0.012, 0xffd98b, side * 0.99, 1.05, 1.09, 0.45);
    for (const z of [-1.38, 1.38]) {
      const arch = new THREE.Mesh(
        new THREE.TorusGeometry(wheelRadius + 0.08, 0.035, 7, 20, Math.PI),
        mat(bodyColor, 0.72)
      );
      arch.rotation.y = Math.PI / 2;
      arch.position.set(side * 0.91, 0.4, z);
      group.add(arch);
    }
  }
  rbox(group, 0.94, 0.22, 0.055, 0.035, 0x202327, 0, 0.55, 2.22, 0.45);
  rbox(group, 1.92, 0.1, 0.16, 0.035, dark, 0, 0.34, 2.14, 0.7);
  rbox(group, 1.92, 0.1, 0.16, 0.035, dark, 0, 0.34, -2.13, 0.7);
  for (const side of [-1, 1]) {
    pbox(group, 0.06, 0.5, 0.1, bodyColor, side * 0.82, 1.08, -0.1);
    pbox(group, 0.06, 0.5, 0.1, bodyColor, side * 0.82, 1.08, 0.78);
    box(group, 0.16, 0.055, 0.08, chromeMat(), side * 0.92, 1.17, 0.74, 0.35);
    box(group, 0.16, 0.08, 0.055, dark, side * 0.91, 1.18, 0.72, 0.85);
    rbox(group, 0.08, 0.045, 0.4, 0.02, dark, side * 0.91, 0.49, 0.04, 0.85);
    box(group, 0.08, 0.06, 0.22, 0x272b30, side * 0.52, 0.78, -0.38, 0.9);
    box(group, 0.04, 0.34, 0.04, 0xd4d8dc, side * 0.22, 0.65, 0.47, 0.3);
    box(group, 0.04, 0.05, 0.18, 0x252a30, side * 0.1, 0.59, -0.03, 0.9);
    box(group, 0.04, 0.05, 0.18, 0xc3c8cc, side * 0.13, 0.59, -0.03, 0.4);
  }

  const driver = buildDriver();
  driver.position.set(0.45, 0.58, 0.1);
  group.add(driver);

  rbox(group, 1.84, 0.12, 0.18, 0.04, dark, 0, 0.42, 2.15, 0.9);
  rbox(group, 1.84, 0.12, 0.18, 0.04, dark, 0, 0.42, -2.15, 0.9);
  box(group, 1.0, 0.16, 0.06, dark, 0, 0.68, 2.18);
  box(group, 0.42, 0.09, 0.05, 0xc9cbcc, 0, 0.86, 2.19);

  if (police) {
    pbox(group, 1.82, 0.18, 2.6, 0x26418c, 0, 0.72, -0.2);
    prbox(group, 0.7, 0.1, 0.28, 0.03, 0x26418c, 0, 1.42, -0.2);
    emissive(group, 0.3, 0.09, 0.24, 0xd43a2a, 0xff2a1a, 1.6, -0.16, 1.46, -0.2);
    emissive(group, 0.3, 0.09, 0.24, 0x2a5ad4, 0x2a6aff, 1.6, 0.16, 1.46, -0.2);
  }

  emissive(group, 0.32, 0.15, 0.05, 0xfdf6d8, 0xfff2c0, 1.6, -0.58, 0.72, 2.19);
  emissive(group, 0.32, 0.15, 0.05, 0xfdf6d8, 0xfff2c0, 1.6, 0.58, 0.72, 2.19);
  emissive(group, 0.28, 0.13, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, -0.6, 0.7, -2.19);
  emissive(group, 0.28, 0.13, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, 0.6, 0.7, -2.19);

  for (const side of [-1, 1]) {
    box(group, 0.06, 0.08, 0.2, dark, side * 0.92, 1.15, 1.05);
    box(group, 0.1, 0.05, 0.05, 0x2a2c30, side * 1.0, 1.15, 1.0);
    rbox(group, 0.16, 0.1, 0.05, 0.025, 0xf7eed4, side * 0.66, 0.78, 2.2, 0.25);
    rbox(group, 0.11, 0.08, 0.05, 0.02, 0xff4b42, side * 0.67, 0.76, -2.2, 0.3);
  }

  if (luxury) {
    rbox(group, 1.1, 0.18, 0.07, 0.02, chromeMat(), 0, 0.58, 2.2, 0.35);
    for (let i = 0; i < 3; i += 1) {
      box(group, 0.9, 0.025, 0.035, 0x6f747b, 0, 0.58 + i * 0.045, 2.245);
    }
    for (const side of [-1, 1]) {
      box(group, 0.045, 0.045, 3.2, chromeMat(), side * 0.91, 0.68, 0, 0.4);
      box(group, 0.22, 0.06, 0.08, 0xffd989, side * 0.65, 0.98, 1.05, 0.35);
      box(group, 0.1, 0.06, 0.08, chromeMat(), side * 0.92, 1.16, 1.04, 0.35);
    }
    rbox(group, 0.36, 0.035, 0.22, 0.02, chromeMat(), 0, 0.83, -2.2, 0.35);
  }

  const wheels = addWheels(
    group,
    wheelRadius,
    [
      [-0.83, 1.38, true],
      [0.83, 1.38, true],
      [-0.83, -1.38, false],
      [0.83, -1.38, false]
    ],
    0.26
  );

  return finishVehicle({
    group,
    steerPivots: wheels.steerPivots,
    spinners: wheels.spinners,
    wheelRadius,
    length,
    width: 1.8,
    centerOfMassY: 0.62,
    maxSpeed: luxury && !police ? 27 : undefined,
    driver,
    access: police
      ? undefined
      : {
          label: luxury ? 'LUXURY CAR' : 'SEDAN',
          entry: new THREE.Vector3(1.32, 0, 0.2),
          seat: new THREE.Vector3(0.45, 0, 0.1),
          interactionRange: 2.7,
          cameraHeight: 1.55,
          passengerEntry: new THREE.Vector3(1.32, 0, -0.85),
          passengerLabel: 'PASSENGER',
          seats: [
            new THREE.Vector3(-0.45, 0, 0.1),
            new THREE.Vector3(-0.45, 0, -0.85),
            new THREE.Vector3(0.45, 0, -0.85)
          ]
        }
  });
}

export function createLuxuryCar(color = 0x15191f): VehicleRig {
  return createSedan(color, false, true);
}

export function createKeke(): VehicleRig {
  const group = new THREE.Group();
  const yellow = 0xefc12c;
  const dark = 0x1a1b1e;
  const glass = glassMat(0x4a7fae);
  const wheelRadius = 0.28;

  rbox(group, 1.25, 0.55, 2.2, 0.12, yellow, 0, 0.6, -0.15, 0.72);
  rbox(group, 1.18, 0.45, 1.7, 0.1, dark, 0, 0.9, -0.35, 0.8);
  rbox(group, 1.3, 0.12, 2.1, 0.05, yellow, 0, 1.38, -0.2, 0.72);
  rbox(group, 1.16, 0.1, 1.6, 0.04, dark, 0, 1.44, -0.25, 0.85);
  rbox(group, 0.9, 0.5, 0.55, 0.1, yellow, 0, 0.75, 0.95, 0.72);
  rbox(group, 0.84, 0.38, 0.06, 0.02, 0x4a7fae, 0, 1.08, 1.2, 0.22).material = glass;
  box(group, 0.92, 0.1, 0.5, dark, 0, 1.0, 0.92);
  box(group, 1.28, 0.1, 0.5, dark, 0, 0.44, 0.5);
  for (const side of [-1, 1]) {
    box(group, 0.06, 0.32, 0.6, dark, side * 0.64, 1.14, -0.2);
  }

  const hl = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), glowMat(0xfdf8e8, 0xfff3c0, 1.5));
  hl.position.set(0, 0.8, 1.24);
  group.add(hl);
  emissive(group, 0.14, 0.09, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, -0.42, 0.66, -1.24);
  emissive(group, 0.14, 0.09, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, 0.42, 0.66, -1.24);

  const driver = buildDriver();
  driver.position.set(0, 0.55, 0.6);
  group.add(driver);

  const wheels = addWheels(
    group,
    wheelRadius,
    [
      [0, 0.95, true],
      [-0.56, -0.8, false],
      [0.56, -0.8, false]
    ],
    0.18
  );

  return finishVehicle({
    group,
    steerPivots: wheels.steerPivots,
    spinners: wheels.spinners,
    wheelRadius,
    length: 2.55,
    width: 1.28,
    centerOfMassY: 0.55,
    driver,
    access: {
      label: 'KEKE',
      entry: new THREE.Vector3(-1.08, 0, 0.05),
      seat: new THREE.Vector3(0, 0, 0),
      interactionRange: 2.45,
      cameraHeight: 1.3,
      passengerEntry: new THREE.Vector3(-1.08, 0, -0.35),
      passengerLabel: 'PASSENGER',
      seats: [
        new THREE.Vector3(-0.42, 0, -0.35),
        new THREE.Vector3(0.42, 0, -0.35)
      ]
    }
  });
}

export function createBike(color = 0xc23b2e): VehicleRig {
  const group = new THREE.Group();
  const dark = 0x1b1d20;
  const wheelRadius = 0.3;
  const length = 1.9;

  rbox(group, 0.24, 0.27, 1.08, 0.08, color, 0, 0.74, 0.02, 0.38);
  rbox(group, 0.4, 0.34, 0.62, 0.12, color, 0, 0.91, 0.06, 0.32);
  rbox(group, 0.32, 0.2, 0.5, 0.08, 0x272b30, 0, 0.5, -0.02, 0.9);
  for (const side of [-1, 1]) {
    const engine = new THREE.Mesh(
      new THREE.CylinderGeometry(0.13, 0.15, 0.2, 12),
      mat(0x858b90, 0.45, 0.55)
    );
    engine.rotation.z = Math.PI / 2;
    engine.position.set(side * 0.1, 0.52, -0.04);
    group.add(engine);
    box(group, 0.035, 0.025, 0.38, 0xaeb4b9, side * 0.19, 0.54, -0.04, 0.45);
    box(group, 0.08, 0.08, 0.54, 0x8c9298, side * 0.23, 0.4, -0.55, 0.45);
    const rotor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.19, 0.025, 20),
      mat(0xb9c0c6, 0.45, 0.5)
    );
    rotor.rotation.z = Math.PI / 2;
    rotor.position.set(side * 0.08, wheelRadius, 0.62);
    group.add(rotor);
  }
  // Rear saddle. A full-body rider sits here, so it runs forward under the tank.
  rbox(group, 0.36, 0.13, 0.66, 0.05, 0x141519, 0, 0.94, -0.38, 0.9);
  rbox(group, 0.28, 0.16, 0.34, 0.05, color, 0, 0.86, -0.76, 0.5);

  // Short wheelbase and the bars set back over the tank so a full-size rider
  // can actually wrap their hands around the grips without stretching.
  const fork = box(group, 0.07, 0.68, 0.07, 0x9aa0a6, 0, 0.64, 0.24, 0.4);
  fork.rotation.x = 0.3;
  box(group, 0.56, 0.05, 0.05, dark, 0, 1.06, 0.13);
  box(group, 0.05, 0.2, 0.05, dark, 0, 0.98, 0.13);
  rbox(group, 0.24, 0.16, 0.1, 0.04, 0xfdf8e8, 0, 0.92, 0.56, 0.9).material = glowMat(0xfdf8e8, 0xfff3c0, 1.3);
  emissive(group, 0.16, 0.1, 0.05, 0x8c1f1f, 0xff2a1a, 1.2, 0, 0.76, -0.9);

  const wheels = addWheels(
    group,
    wheelRadius,
    [
      [0, 0.62, true],
      [0, -0.62, false]
    ],
    0.12
  );

  // Wide, raised pegs line up with the boots of a full-body seated rider.
  for (const side of [-1, 1]) {
    box(group, 0.05, 0.05, 0.2, dark, side * 0.26, 0.62, 0.01);
    box(group, 0.16, 0.04, 0.04, 0x6f747a, side * 0.33, 0.62, 0.01);
  }

  const rider = buildDriver(0x263e52, true);
  rider.position.set(0, 0.78, -0.38);
  rider.visible = true;
  group.add(rider);

  return finishVehicle({
    group,
    steerPivots: wheels.steerPivots,
    spinners: wheels.spinners,
    wheelRadius,
    length,
    width: 0.62,
    centerOfMassY: 0.6,
    kind: 'bike',
    driver: rider,
    maxSpeed: 27,
    access: {
      label: 'OKADA',
      entry: new THREE.Vector3(-0.95, 0, 0),
      seat: new THREE.Vector3(0, 0.3, -0.38),
      interactionRange: 2.3,
      cameraHeight: 1.35,
      passengerEntry: new THREE.Vector3(-0.95, 0, -0.8),
      passengerLabel: 'PILLION',
      seats: [
        new THREE.Vector3(0, 0.3, -0.72),
        new THREE.Vector3(0, 0.3, -0.95)
      ]
    }
  });
}

/** Low, wide two-door coupe with a spoiler. */
export function createSportCar(color = 0xe03a2f): VehicleRig {
  const group = new THREE.Group();
  const dark = 0x141519;
  const glass = glassMat(0x2b4258);
  const wheelRadius = 0.37;
  const length = 4.35;

  // Lofted low-slung coupe shell with a defined shoulder line.
  loftBody(group, [
    { z: 2.16, hw: 0.78, bottom: 0.26, shoulder: 0.48, deck: 0.60 },
    { z: 1.78, hw: 0.92, bottom: 0.26, shoulder: 0.66, deck: 0.78 },
    { z: 1.05, hw: 0.96, bottom: 0.26, shoulder: 0.71, deck: 0.85 },
    { z: 0.42, hw: 0.96, bottom: 0.26, shoulder: 0.73, deck: 0.87 },
    { z: -0.35, hw: 0.97, bottom: 0.26, shoulder: 0.74, deck: 0.88 },
    { z: -1.15, hw: 0.95, bottom: 0.27, shoulder: 0.72, deck: 0.85 },
    { z: -1.82, hw: 0.91, bottom: 0.28, shoulder: 0.66, deck: 0.78 },
    { z: -2.12, hw: 0.84, bottom: 0.31, shoulder: 0.60, deck: 0.72 }
  ], color);

  // Tapered glass canopy: raked screen, low roof, short rear glass.
  loftBody(group, [
    { z: 0.40, hw: 0.70, bottom: 0.84, shoulder: 0.98, deck: 1.03, crown: 0.01 },
    { z: 0.02, hw: 0.66, bottom: 0.88, shoulder: 1.16, deck: 1.24, crown: 0.02 },
    { z: -0.70, hw: 0.64, bottom: 0.88, shoulder: 1.18, deck: 1.26, crown: 0.02 },
    { z: -1.20, hw: 0.69, bottom: 0.85, shoulder: 1.00, deck: 1.06, crown: 0.01 }
  ], 0x2b4258, glass);
  for (const side of [-1, 1]) {
    pbox(group, 0.055, 0.38, 0.07, color, side * 0.70, 1.02, 0.33);
    pbox(group, 0.055, 0.38, 0.07, color, side * 0.68, 1.01, -1.12);
  }
  // Bonnet scoop and splitter.
  rbox(group, 0.7, 0.08, 0.5, 0.03, dark, 0, 0.66, 1.5, 0.8);
  rbox(group, 1.9, 0.1, 0.34, 0.04, dark, 0, 0.32, 2.02, 0.85);
  // Rear spoiler.
  box(group, 1.7, 0.07, 0.32, dark, 0, 1.16, -2.0);
  for (const side of [-1, 1]) {
    box(group, 0.08, 0.3, 0.1, dark, side * 0.68, 1.0, -1.98);
  }
  // Side skirts and visible door shut lines with chrome pulls.
  for (const side of [-1, 1]) {
    box(group, 0.1, 0.16, 2.4, dark, side * 0.98, 0.36, 0);
  }
  addCoupeDoorMarks(group, 0.965, 0.84, 0.42, -1.05, -0.35, dark, chromeMat());

  const driver = buildDriver();
  driver.position.set(0.45, 0.56, 0.05);
  group.add(driver);

  emissive(group, 0.4, 0.12, 0.05, 0xfdf6d8, 0xfff2c0, 1.8, -0.62, 0.56, 2.17);
  emissive(group, 0.4, 0.12, 0.05, 0xfdf6d8, 0xfff2c0, 1.8, 0.62, 0.56, 2.17);
  emissive(group, 0.44, 0.11, 0.05, 0x8c1f1f, 0xff2a1a, 1.4, -0.62, 0.56, -2.17);
  emissive(group, 0.44, 0.11, 0.05, 0x8c1f1f, 0xff2a1a, 1.4, 0.62, 0.56, -2.17);

  const wheels = addWheels(
    group,
    wheelRadius,
    [
      [-0.9, 1.42, true],
      [0.9, 1.42, true],
      [-0.9, -1.4, false],
      [0.9, -1.4, false]
    ],
    0.3
  );

  return finishVehicle({
    group,
    steerPivots: wheels.steerPivots,
    spinners: wheels.spinners,
    wheelRadius,
    length,
    width: 1.94,
    centerOfMassY: 0.52,
    driver,
    maxSpeed: 30,
    access: {
      label: 'SPORT CAR',
      entry: new THREE.Vector3(1.38, 0, 0.1),
      seat: new THREE.Vector3(0.45, 0, 0.05),
      interactionRange: 2.7,
      cameraHeight: 1.4,
      passengerEntry: new THREE.Vector3(1.38, 0, -0.35),
      passengerLabel: 'PASSENGER',
      seats: [
        new THREE.Vector3(-0.45, 0, 0.05),
        new THREE.Vector3(-0.38, 0, -0.82),
        new THREE.Vector3(0.38, 0, -0.82)
      ]
    }
  });
}

/**
 * Long-bonnet sports coupe: cab-rearward fastback roofline, tall two-post
 * rear wing and black multi-spoke rims. Modelled as a fictional metallic-blue
 * performance car so the fleet has a distinctive hero vehicle.
 */
export function createAzureGTCar(color = 0x1e6fd8): VehicleRig {
  const group = new THREE.Group();
  const dark = 0x141519;
  const glass = glassMat(0x22384c);
  const wheelRadius = 0.37;
  const length = 4.5;

  // One continuous lofted shell: tapered nose, long bonnet, wide shoulders and
  // a fastback tail. The shoulder crease runs the whole length of the car.
  loftBody(group, [
    { z: 2.24, hw: 0.76, bottom: 0.28, shoulder: 0.53, deck: 0.64 },
    { z: 1.92, hw: 0.90, bottom: 0.27, shoulder: 0.70, deck: 0.84 },
    { z: 1.35, hw: 0.95, bottom: 0.27, shoulder: 0.75, deck: 0.91 },
    { z: 0.62, hw: 0.96, bottom: 0.27, shoulder: 0.77, deck: 0.94 },
    { z: -0.15, hw: 0.98, bottom: 0.27, shoulder: 0.79, deck: 0.96 },
    { z: -0.95, hw: 0.97, bottom: 0.27, shoulder: 0.78, deck: 0.95 },
    { z: -1.62, hw: 0.94, bottom: 0.28, shoulder: 0.73, deck: 0.88 },
    { z: -2.18, hw: 0.87, bottom: 0.31, shoulder: 0.66, deck: 0.80 }
  ], color);

  // Glass canopy lofted separately: the windshield rake and fastback fall out
  // of the station positions instead of being rotated boxes.
  loftBody(group, [
    { z: 0.48, hw: 0.72, bottom: 0.90, shoulder: 1.01, deck: 1.06, crown: 0.01 },
    { z: 0.10, hw: 0.68, bottom: 0.95, shoulder: 1.19, deck: 1.27, crown: 0.02 },
    { z: -0.62, hw: 0.66, bottom: 0.96, shoulder: 1.21, deck: 1.29, crown: 0.02 },
    { z: -1.28, hw: 0.71, bottom: 0.92, shoulder: 1.03, deck: 1.09, crown: 0.01 }
  ], 0x22384c, glass);

  // Thin painted A/C pillars frame the canopy.
  for (const side of [-1, 1]) {
    pbox(group, 0.055, 0.40, 0.07, color, side * 0.72, 1.06, 0.35);
    pbox(group, 0.055, 0.40, 0.07, color, side * 0.70, 1.05, -1.18);
  }
  // Bonnet vents and front splitter.
  rbox(group, 0.66, 0.07, 0.44, 0.03, dark, 0, 0.76, 1.42, 0.8);
  rbox(group, 1.92, 0.1, 0.3, 0.04, dark, 0, 0.3, 2.06, 0.85);
  // Tall two-post rear wing — the signature coupe cue.
  box(group, 1.78, 0.06, 0.34, dark, 0, 1.38, -1.98);
  for (const side of [-1, 1]) {
    box(group, 0.07, 0.42, 0.12, dark, side * 0.64, 1.16, -1.94);
  }
  // Rear diffuser, side skirts and long-door shut lines with chrome pulls.
  rbox(group, 1.8, 0.14, 0.28, 0.04, dark, 0, 0.3, -2.12, 0.85);
  for (const side of [-1, 1]) {
    box(group, 0.1, 0.15, 2.5, dark, side * 0.99, 0.34, 0);
  }
  addCoupeDoorMarks(group, 0.985, 0.86, 0.44, -1.15, -0.38, dark, chromeMat());

  const driver = buildDriver();
  driver.position.set(0.44, 0.54, -0.1);
  group.add(driver);

  // Slender LED head- and tail-lights.
  emissive(group, 0.46, 0.1, 0.05, 0xfdf6d8, 0xfff2c0, 1.9, -0.6, 0.54, 2.24);
  emissive(group, 0.46, 0.1, 0.05, 0xfdf6d8, 0xfff2c0, 1.9, 0.6, 0.54, 2.24);
  emissive(group, 1.5, 0.09, 0.05, 0x8c1f1f, 0xff2a1a, 1.5, 0, 0.78, -2.26);
  emissive(group, 0.4, 0.1, 0.05, 0x8c1f1f, 0xff2a1a, 1.4, -0.64, 0.6, -2.24);
  emissive(group, 0.4, 0.1, 0.05, 0x8c1f1f, 0xff2a1a, 1.4, 0.64, 0.6, -2.24);

  const wheels = addWheels(
    group,
    wheelRadius,
    [
      [-0.92, 1.46, true],
      [0.92, 1.46, true],
      [-0.92, -1.44, false],
      [0.92, -1.44, false]
    ],
    0.32,
    0x24262a
  );

  return finishVehicle({
    group,
    steerPivots: wheels.steerPivots,
    spinners: wheels.spinners,
    wheelRadius,
    length,
    width: 1.96,
    centerOfMassY: 0.5,
    driver,
    maxSpeed: 34,
    access: {
      label: 'AZURE GT',
      entry: new THREE.Vector3(1.4, 0, 0.05),
      seat: new THREE.Vector3(0.44, 0, -0.1),
      interactionRange: 2.7,
      cameraHeight: 1.35,
      passengerEntry: new THREE.Vector3(1.4, 0, -0.45),
      passengerLabel: 'PASSENGER',
      seats: [
        new THREE.Vector3(-0.44, 0, -0.1),
        new THREE.Vector3(-0.38, 0, -0.95),
        new THREE.Vector3(0.38, 0, -0.95)
      ]
    }
  });
}

export function createPoliceCar(): VehicleRig {
  return createSedan(0xe8e8e6, true);
}

/**
 * A flat, swept, tapered wing plate. `dir` is +1 for the right wing and -1 for
 * the left, so both wings keep outward-facing normals without negative scaling.
 */
function sweptWing(
  parent: THREE.Object3D,
  dir: 1 | -1,
  span: number,
  rootChord: number,
  tipChord: number,
  sweep: number,
  thickness: number,
  color: number,
  y: number,
  z: number
): THREE.Mesh {
  const points: Array<[number, number]> = [
    [0, -rootChord / 2],
    [dir * span, -tipChord / 2 + sweep],
    [dir * span, tipChord / 2 + sweep],
    [0, rootChord / 2]
  ];
  // Reversing the winding for the mirrored wing keeps the face pointing up.
  if (dir < 0) points.reverse();
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat(color, 0.45));
  mesh.position.set(0, y, z);
  parent.add(mesh);
  return mesh;
}

/**
 * A vertical fin, shaped like a real airliner tail: the leading edge sweeps
 * back from the root, the chord narrows toward the top, and the tip is rounded
 * instead of chopped square. The outline is drawn in the chord/height plane and
 * extruded through the fuselage centre line, so the fin is a genuine tapered
 * solid rather than a tilted slab.
 */
function sweptFin(
  parent: THREE.Object3D,
  height: number,
  rootChord: number,
  tipChord: number,
  sweep: number,
  thickness: number,
  color: number,
  y: number,
  z: number,
  dorsalLength = 0,
  rootDrop = 0
): THREE.Mesh {
  const tipCentreZ = -sweep;
  const tipRadius = Math.min(tipChord * 0.34, height * 0.11);
  const tipFront = tipCentreZ + tipChord / 2;
  const tipBack = tipCentreZ - tipChord / 2;
  const dorsalRise = Math.max(0.34, dorsalLength * 0.28);
  const shape = new THREE.Shape();
  // The dorsal fillet starts well ahead of the fin and ramps up into the
  // leading edge, so the tail grows out of the fuselage instead of standing on
  // it like a fence post.
  shape.moveTo(rootChord / 2 + dorsalLength, 0);
  shape.quadraticCurveTo(
    rootChord / 2 + dorsalLength * 0.18,
    dorsalRise * 0.72,
    rootChord / 2,
    dorsalRise
  );
  // Moderate, nearly straight leading-edge sweep up to the tip.
  shape.lineTo(tipFront, height - tipRadius);
  // Slightly squared, rounded crown instead of a pure semicircle: real fins
  // have a short flat cap between two tight corner radii.
  shape.quadraticCurveTo(tipFront + tipRadius * 0.2, height, tipFront + tipRadius * 0.55, height);
  shape.lineTo(tipBack - tipRadius * 0.55, height);
  shape.quadraticCurveTo(tipBack - tipRadius * 0.2, height, tipBack, height - tipRadius);
  // Back down the trailing edge; the root edge can slope down so the fin sits
  // inside the tapering tail cone all the way to the rear.
  shape.lineTo(-rootChord / 2, -rootDrop);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 8
  });
  // Centre the extrusion on the fuselage centre line, then stand the shape up:
  // its chord axis becomes +z (nose) and its thickness axis becomes x.
  geo.translate(0, 0, -thickness / 2);
  geo.rotateY(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat(color, 0.45));
  mesh.position.set(0, y, z);
  parent.add(mesh);
  return mesh;
}

/**
 * Lofted rear fuselage. The crown stays almost level while the belly sweeps up
 * into the tail cone, which is what gives an airliner its upswept underside
 * instead of the symmetrical pencil taper of two stacked cones.
 *
 * `bottomShell` builds only the lower half of the loft (used for the blue
 * belly), slightly proud of the white fuselage so it never z-fights.
 */
function loftedRearFuselage(
  parent: THREE.Object3D,
  color: number,
  zStart: number,
  zEnd: number,
  startRadius: number,
  endRadius: number,
  startTop: number,
  startBottom: number,
  endTop: number,
  endBottom: number,
  options: { roughness?: number; segments?: number; bottomShell?: boolean } = {}
): THREE.Mesh {
  const rings = 14;
  const bottomShell = options.bottomShell ?? false;
  const segments = options.segments ?? 16;
  const radialPoints = bottomShell ? Math.ceil(segments / 2) + 1 : segments;
  const pad = bottomShell ? 0.025 : 0;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= rings; i += 1) {
    const t = i / rings;
    const z = zStart + (zEnd - zStart) * t;
    const radius = startRadius + (endRadius - startRadius) * Math.pow(t, 1.15) + pad;
    const top = startTop + (endTop - startTop) * t + pad;
    const bottom = startBottom + (endBottom - startBottom) * Math.pow(t, 1.3) - pad;
    const centreY = (top + bottom) / 2;
    const halfHeight = Math.max(0.02, (top - bottom) / 2);
    const arcStart = bottomShell ? Math.PI : 0;
    const arcSpan = Math.PI * (bottomShell ? 1 : 2);
    for (let j = 0; j < radialPoints; j += 1) {
      const angle =
        arcStart + (arcSpan * j) / (bottomShell ? radialPoints - 1 : radialPoints);
      positions.push(Math.cos(angle) * radius, centreY + Math.sin(angle) * halfHeight, z);
    }
  }

  for (let i = 0; i < rings; i += 1) {
    for (let j = 0; j < (bottomShell ? radialPoints - 1 : radialPoints); j += 1) {
      const next = bottomShell ? j + 1 : (j + 1) % radialPoints;
      const a = i * radialPoints + j;
      const b = i * radialPoints + next;
      const c = (i + 1) * radialPoints + j;
      const d = (i + 1) * radialPoints + next;
      indices.push(a, c, b, b, c, d);
    }
  }

  if (!bottomShell) {
    // Closed tip: fan the last ring into a centre point.
    const centreIndex = positions.length / 3;
    positions.push(0, (endTop + endBottom) / 2, zEnd);
    const lastRing = rings * radialPoints;
    for (let j = 0; j < radialPoints; j += 1) {
      const a = lastRing + j;
      const b = lastRing + ((j + 1) % radialPoints);
      indices.push(a, centreIndex, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, mat(color, options.roughness ?? 0.42));
  parent.add(mesh);
  return mesh;
}

export function createShamalJet(color = 0x1d5fa8): VehicleRig {
  const group = new THREE.Group();
  const white = 0xf0f2f4;
  const blue = color;
  const windowColor = 0x18232e;
  const wheelRadius = 0.4;
  const length = 16.5;

  // ---------------------------------------------------------------- fuselage
  // Long low-poly tube, white with a blue belly, like the reference airliner.
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.95, 0.95, 12.4, 14),
    mat(white, 0.42)
  );
  body.rotation.x = Math.PI / 2;
  body.position.set(0, 1.95, 0);
  group.add(body);

  // Blue belly fairing: sits just proud of the round fuselage underside and
  // runs all the way into the rear loft below.
  rbox(group, 1.62, 0.72, 12.1, 0.3, blue, 0, 1.32, 0.05);

  // Nose: the fuselage tapers into a blunt radome. An airliner nose is rounded,
  // not a cone — the old cone is what made the whole aircraft look like a
  // pencil with wings glued on.
  const noseTaper = new THREE.Mesh(
    new THREE.CylinderGeometry(0.62, 0.95, 1.75, 14),
    mat(white, 0.42)
  );
  noseTaper.rotation.x = Math.PI / 2;
  noseTaper.position.set(0, 1.95, 7.05);
  group.add(noseTaper);
  const radome = new THREE.Mesh(new THREE.SphereGeometry(0.62, 16, 12), mat(white, 0.45));
  radome.position.set(0, 1.95, 7.9);
  radome.scale.set(1, 0.88, 0.95);
  group.add(radome);

  // Rear fuselage: level crown, upswept belly. The old cone was a symmetric
  // taper (and was even wound wide-at-the-back), which is why the tail looked
  // like a pencil sharpener rather than the reference airliner.
  loftedRearFuselage(group, white, -6.05, -10.0, 0.95, 0.29, 2.9, 1.0, 2.8, 2.46);
  loftedRearFuselage(group, blue, -5.95, -9.55, 0.95, 0.34, 2.9, 1.0, 2.8, 2.4, {
    roughness: 0.44,
    bottomShell: true
  });

  // Cockpit visor and side glass, sitting on the crown where the taper starts.
  rbox(group, 1.3, 0.34, 0.55, 0.08, windowColor, 0, 2.62, 6.25);
  for (const side of [-1, 1]) {
    rbox(group, 0.05, 0.34, 0.85, 0.02, windowColor, side * 0.94, 2.3, 5.55);
  }

  // -------------------------------------------------------------------- wings
  // Swept back, tapering to a short tip. Root at the belly, tip behind the
  // engines, which is what gives the airliner silhouette instead of a slab.
  sweptWing(group, 1, 7.2, 3.6, 1.55, 2.0, 0.22, white, 1.62, 0.6);
  sweptWing(group, -1, 7.2, 3.6, 1.55, 2.0, 0.22, white, 1.62, 0.6);
  for (const side of [-1, 1]) {
    // Blue winglet.
    box(group, 0.14, 1.25, 1.5, blue, side * 7.2, 2.25, -1.4);
    // Blue root fairing so the wing joins the fuselage cleanly.
    rbox(group, 1.7, 0.34, 3.0, 0.14, blue, side * 0.95, 1.68, 0.5);
  }

  // ------------------------------------------------------------------ engines
  for (const side of [-1, 1]) {
    const engineZ = -0.55;
    const nacelle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 0.6, 2.7, 12),
      mat(white, 0.4)
    );
    nacelle.rotation.x = Math.PI / 2;
    nacelle.position.set(side * 4.3, 1.06, engineZ);
    group.add(nacelle);
    // Blue cowl band and dark intake.
    const cowl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.62, 0.62, 0.42, 12),
      mat(blue, 0.45)
    );
    cowl.rotation.x = Math.PI / 2;
    cowl.position.set(side * 4.3, 1.06, engineZ + 1.15);
    group.add(cowl);
    const intake = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 12),
      mat(0x10161c, 0.8)
    );
    intake.position.set(side * 4.3, 1.06, engineZ + 1.37);
    group.add(intake);
    // Pylon up to the wing.
    box(group, 0.2, 0.55, 1.2, white, side * 4.3, 1.48, engineZ);
  }

  // --------------------------------------------------------------------- tail
  // Reference tail: a tall fin with a moderate straight sweep, a rounded but
  // slightly squared crown, and a long dorsal fillet blending into the spine.
  sweptFin(group, 4.35, 3.1, 1.05, 1.45, 0.26, white, 2.55, -7.6, 2.6, 0.3);
  // Horizontal stabilisers sit low on the tail cone, with the bullet-shaped
  // root fairing the reference has where the tailplane meets the fuselage.
  sweptWing(group, 1, 4.6, 2.3, 0.9, 0.9, 0.16, white, 2.28, -8.6);
  sweptWing(group, -1, 4.6, 2.3, 0.9, 0.9, 0.16, white, 2.28, -8.6);
  const tailFairing = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 16, 10),
    mat(white, 0.42)
  );
  tailFairing.scale.set(0.72, 0.56, 1.85);
  tailFairing.position.set(0, 2.28, -8.6);
  group.add(tailFairing);
  // Small blade antenna just ahead of the fin, another reference detail.
  const antenna = box(group, 0.06, 0.55, 0.28, white, 0, 3.05, -5.55);
  antenna.rotation.x = -0.18;

  // Globe emblem on both sides of the fin.
  for (const side of [-1, 1]) {
    const globe = new THREE.Mesh(new THREE.CircleGeometry(0.6, 20), mat(blue, 0.5));
    globe.rotation.y = side * Math.PI / 2;
    globe.position.set(side * 0.145, 3.95, -8.07);
    group.add(globe);
    const meridian = box(group, 0.04, 0.1, 1.1, white, side * 0.165, 3.95, -8.07);
    const equator = box(group, 0.04, 1.1, 0.09, white, side * 0.165, 3.95, -8.07);
    meridian.renderOrder = 1;
    equator.renderOrder = 1;
  }

  // -------------------------------------------------------------- cabin detail
  for (const side of [-1, 1]) {
    // Blue cheatline and the passenger window row.
    box(group, 0.05, 0.16, 11.0, blue, side * 0.965, 1.85, 0);
    for (let i = 0; i < 10; i += 1) {
      box(group, 0.05, 0.26, 0.55, windowColor, side * 0.95, 2.28, 4.9 - i * 1.15, 0.3);
    }
  }

  // --------------------------------------------------------------------- gear
  // Each leg hangs from a hinge at the strut top. Mains tuck inward into the
  // wing roots; the nose wheel folds aft into the fuselage before liftoff.
  const landingGear: THREE.Group[] = [];
  const gearSpinners: THREE.Group[] = [];
  const gearSteerPivots: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    addRetractingGear(
      group, 0.42, 0.24, side * 1.55, -0.9, 0.77,
      'z', -side * 1.35, 0x4a5158, 0.12, 0.7,
      gearSpinners, landingGear
    );
  }
  addRetractingGear(
    group, 0.32, 0.18, 0, 5.3, 0.68,
    'x', 1.35, 0x4a5158, 0.12, 0.6,
    gearSpinners, landingGear, gearSteerPivots
  );

  const driver = buildDriver();
  driver.position.set(0, 0.95, 5.6);
  group.add(driver);

  const rig = finishVehicle({
    group,
    steerPivots: gearSteerPivots,
    spinners: gearSpinners,
    landingGear,
    gearRetract: 0,
    wheelRadius,
    length,
    width: 15.0,
    centerOfMassY: 1.5,
    maxSpeed: 52,
    driver,
    kind: 'plane',
    pitch: 0,
    roll: 0,
    yaw: 0,
    altitude: 0,
    verticalSpeed: 0,
    access: {
      label: 'JET',
      entry: new THREE.Vector3(-2.6, 0, 4.2),
      seat: new THREE.Vector3(0, 0, 5.4),
      // Pre-scale values: the 4.3x airliner scale brings these to ~11.2 m and
      // ~15.1 m, instead of the unusable 15+ m / 24 m of the old straight scale.
      interactionRange: 3.5,
      cameraHeight: 2.6,
      passengerEntry: new THREE.Vector3(-2.6, 0, 2.9),
      passengerLabel: 'CABIN PASSENGER',
      seats: [
        new THREE.Vector3(-0.55, 0, 3.8),
        new THREE.Vector3(0.55, 0, 3.8),
        new THREE.Vector3(-0.55, 0, 2.5),
        new THREE.Vector3(0.55, 0, 2.5),
        new THREE.Vector3(-0.55, 0, 1.2),
        new THREE.Vector3(0.55, 0, 1.2),
        new THREE.Vector3(-0.55, 0, -0.1),
        new THREE.Vector3(0.55, 0, -0.1)
      ]
    }
  });
  addCabinPassengers(rig, [
    new THREE.Vector3(-0.55, 1.0, 3.8),
    new THREE.Vector3(0.55, 1.0, 3.8)
  ]);
  return rig;
}

export function createMaverickHelicopter(color = 0x2b4c3f): VehicleRig {
  const group = new THREE.Group();
  const dark = 0x1d2024;
  const metal = 0x99a1a8;
  const glass = glassMat(0x2c4a63);
  const trim = 0xe8e4d8;
  const wheelRadius = 0.28;
  const length = 10.5;

  // ---------------------------------------------------------------- fuselage
  // A proper helicopter layout: cabin block, a nose that tapers and rounds off
  // into a glazed cockpit, a narrow tail boom and skids. The old model was a
  // rounded cube with a cone stuck on the back, which read as a flying box.
  rbox(group, 1.95, 1.75, 3.2, 0.55, color, 0, 1.45, 0.35, 0.45);

  // Tapered nose cone section (wide at the cabin, narrow at the radome).
  const nose = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 0.98, 1.5, 14),
    mat(color, 0.45)
  );
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 1.42, 2.35);
  group.add(nose);

  // Blunt radome, not a spike.
  const radome = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), mat(color, 0.45));
  radome.position.set(0, 1.42, 3.05);
  radome.scale.set(1, 0.88, 0.92);
  group.add(radome);

  // Bubble canopy over the cockpit and a chin window under the nose.
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1.0, 18, 14), glass);
  canopy.position.set(0, 1.92, 1.4);
  canopy.scale.set(0.96, 0.84, 1.22);
  group.add(canopy);
  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.52, 12, 10), glass);
  chin.position.set(0, 1.12, 2.6);
  chin.scale.set(1, 0.72, 0.85);
  group.add(chin);

  // Roof fairing behind the canopy (hides the canopy/cabin intersection).
  rbox(group, 1.86, 0.48, 2.5, 0.28, color, 0, 2.42, -0.35, 0.45);

  // Cabin trim stripe and door seams.
  for (const side of [-1, 1]) {
    box(group, 0.05, 0.14, 2.9, trim, side * 0.985, 1.05, 0.4);
    box(group, 0.04, 1.0, 0.06, dark, side * 0.99, 1.35, 0.35, 0.5);
    box(group, 0.04, 1.0, 0.06, dark, side * 0.99, 1.35, -0.75, 0.5);
  }

  // ---------------------------------------------------------------- tail boom
  // Long, thin and slightly drooped, the way a light helicopter boom sits.
  const boom = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.44, 4.7, 10),
    mat(color, 0.5)
  );
  boom.rotation.x = Math.PI / 2;
  boom.position.set(0, 1.74, -3.75);
  group.add(boom);
  // Diagonal brace from the cabin roof into the boom.
  const brace = box(group, 0.11, 0.11, 1.7, dark, 0, 1.46, -1.85);
  brace.rotation.x = -0.2;

  // -------------------------------------------------------------- tail group
  // Swept fin: a tall main panel with a smaller lower fin under the boom.
  rbox(group, 0.16, 1.55, 1.7, 0.08, color, 0, 2.32, -6.05, 0.5);
  rbox(group, 0.14, 0.85, 0.95, 0.06, color, 0, 1.5, -6.35, 0.5);
  box(group, 0.14, 0.1, 0.55, trim, 0, 3.02, -5.55, 0.5);
  // Horizontal stabiliser with endplates.
  box(group, 2.35, 0.09, 0.64, color, 0, 1.95, -5.7);
  for (const side of [-1, 1]) {
    box(group, 0.08, 0.5, 0.6, color, side * 1.16, 2.02, -5.7);
  }

  // Tail rotor: two blades on the right of the fin. The group spins on X, so
  // the blades live in the Y/Z plane.
  const tailRotorGroup = new THREE.Group();
  tailRotorGroup.position.set(0.26, 2.3, -6.5);
  const tailHub = new THREE.Mesh(
    new THREE.CylinderGeometry(0.15, 0.15, 0.14, 10),
    mat(metal, 0.4, 0.6)
  );
  tailHub.rotation.z = Math.PI / 2;
  tailRotorGroup.add(tailHub);
  for (let i = 0; i < 2; i += 1) {
    const holder = new THREE.Group();
    holder.rotation.x = i * Math.PI;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.0, 0.17), mat(0x22262a, 0.6));
    blade.position.y = 0.55;
    holder.add(blade);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.16, 0.18), mat(trim, 0.6));
    tip.position.y = 1.02;
    holder.add(tip);
    tailRotorGroup.add(holder);
  }
  group.add(tailRotorGroup);

  // ------------------------------------------------------------- engine deck
  // Cowling behind the mast plus two exhaust stacks, so the top has structure.
  rbox(group, 1.25, 0.62, 1.7, 0.24, color, 0, 2.38, -1.35, 0.5);
  rbox(group, 0.9, 0.2, 1.5, 0.08, metal, 0, 2.72, -1.35, 0.35);
  for (const side of [-1, 1]) {
    const pipe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.1, 0.12, 0.5, 8),
      mat(0x4a5057, 0.5, 0.4)
    );
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(side * 0.4, 2.3, -2.2);
    group.add(pipe);
  }

  // -------------------------------------------------------------- main rotor
  const mainRotorGroup = new THREE.Group();
  mainRotorGroup.position.set(0, 2.92, 0.15);
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.1, 0.14, 0.75, 10),
    mat(metal, 0.35, 0.6)
  );
  mast.position.y = -0.38;
  mainRotorGroup.add(mast);
  const mainRotorHub = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.34, 0.2, 12),
    mat(0x3a4046, 0.5)
  );
  mainRotorGroup.add(mainRotorHub);
  for (let i = 0; i < 2; i += 1) {
    const bladePivot = new THREE.Group();
    bladePivot.rotation.y = i * Math.PI;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.07, 0.34), mat(0x22262a, 0.6));
    blade.position.set(2.55, 0.02, 0);
    bladePivot.add(blade);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.08, 0.35), mat(trim, 0.6));
    tip.position.set(4.6, 0.02, 0);
    bladePivot.add(tip);
    mainRotorGroup.add(bladePivot);
  }
  group.add(mainRotorGroup);

  // ------------------------------------------------------------------- skids
  // Tubes, not wheels: a helicopter on four car wheels was the other thing
  // that made the old model look wrong.
  for (const side of [-1, 1]) {
    const skid = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.095, 4.3, 8),
      mat(metal, 0.4, 0.5)
    );
    skid.rotation.x = Math.PI / 2;
    skid.position.set(side * 1.12, 0.2, 0.15);
    group.add(skid);

    const skidTip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.095, 0.75, 8),
      mat(metal, 0.4, 0.5)
    );
    skidTip.rotation.x = Math.PI / 2 - 0.55;
    skidTip.position.set(side * 1.12, 0.36, 2.4);
    group.add(skidTip);

    for (const z of [-0.95, 1.25]) {
      // Vertical leg plus the cross tube into the belly.
      box(group, 0.1, 1.0, 0.1, dark, side * 1.12, 0.68, z);
      box(group, 0.55, 0.09, 0.09, dark, side * 0.92, 1.1, z);
    }
  }

  const driver = buildDriver();
  driver.position.set(-0.45, 1.05, 0.85);
  group.add(driver);

  return finishVehicle({
    group,
    steerPivots: [],
    spinners: [tailRotorGroup],
    rotors: [mainRotorGroup],
    rotorSpeed: 0,
    wheelRadius,
    length,
    width: 2.4,
    centerOfMassY: 1.4,
    maxSpeed: 32,
    driver,
    kind: 'helicopter',
    pitch: 0,
    roll: 0,
    yaw: 0,
    altitude: 0,
    verticalSpeed: 0,
    access: {
      label: 'HELICOPTER',
      entry: new THREE.Vector3(-1.4, 0, 0.6),
      seat: new THREE.Vector3(-0.45, 0, 0.85),
      interactionRange: 3.8,
      cameraHeight: 2.8,
      passengerEntry: new THREE.Vector3(-1.4, 0, -0.35),
      passengerLabel: 'PASSENGER',
      seats: [
        new THREE.Vector3(0.45, 0, 0.85),
        new THREE.Vector3(-0.45, 0, -0.35),
        new THREE.Vector3(0.45, 0, -0.35)
      ]
    }
  });
}

export function createStuntPlane(color = 0xd43825): VehicleRig {
  const group = new THREE.Group();
  const red = color;
  const white = 0xf3f1e9;
  const dark = 0x202327;
  const glass = glassMat(0x2f4358);
  const wheelRadius = 0.33;
  const length = 8.8;

  // ---------------------------------------------------------------- fuselage
  // A fat, chunky body. The old model was a thin cylinder, which is what made
  // it read as a pencil; this one has real volume and a proper tail taper.
  rbox(group, 1.5, 1.5, 6.8, 0.55, red, 0, 1.45, 0);
  const tailBoom = new THREE.Mesh(
    new THREE.CylinderGeometry(0.62, 0.32, 2.9, 10),
    mat(red, 0.45)
  );
  tailBoom.rotation.x = Math.PI / 2;
  tailBoom.position.set(0, 1.5, -4.35);
  group.add(tailBoom);

  // Nose cowling with the white ring.
  const cowl = new THREE.Mesh(
    new THREE.CylinderGeometry(0.84, 0.7, 1.0, 12),
    mat(red, 0.4)
  );
  cowl.rotation.x = Math.PI / 2;
  cowl.position.set(0, 1.45, 3.75);
  group.add(cowl);
  const cowlRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.85, 0.85, 0.16, 12),
    mat(white, 0.5)
  );
  cowlRing.rotation.x = Math.PI / 2;
  cowlRing.position.set(0, 1.45, 3.45);
  group.add(cowlRing);

  // Big spinner and three-blade prop.
  const spinner = new THREE.Mesh(
    new THREE.ConeGeometry(0.4, 0.85, 12),
    mat(red, 0.35, 0.15)
  );
  spinner.rotation.x = Math.PI / 2;
  spinner.position.set(0, 1.45, 4.62);
  group.add(spinner);

  const propGroup = new THREE.Group();
  propGroup.position.set(0, 1.45, 4.55);
  for (let i = 0; i < 3; i += 1) {
    const blade = new THREE.Group();
    blade.rotation.z = (i * Math.PI * 2) / 3;
    rbox(blade, 0.12, 1.55, 0.05, 0.02, 0x17181a, 0, 0.86, 0, 0.35);
    rbox(blade, 0.13, 0.2, 0.06, 0.02, 0xf2c200, 0, 1.52, 0, 0.4);
    propGroup.add(blade);
  }
  group.add(propGroup);

  // ------------------------------------------------------------------- wings
  // High wing over the cabin with visible V struts.
  rbox(group, 10.6, 0.26, 2.4, 0.1, red, 0, 2.6, 0.55);
  rbox(group, 10.6, 0.05, 0.55, 0.02, white, 0, 2.74, 1.35);
  for (const side of [-1, 1]) {
    for (const z of [-0.35, 0.95]) {
      const strut = box(group, 0.1, 2.1, 0.1, dark, side * 1.5, 1.9, z);
      strut.rotation.z = side * -0.76;
    }
    // White wingtip.
    box(group, 0.6, 0.27, 2.2, white, side * 5.2, 2.6, 0.55);
  }

  // ------------------------------------------------------------------ cabin
  rbox(group, 1.2, 0.72, 1.75, 0.28, 0x2f4358, 0, 2.1, 0.8).material = glass;

  // -------------------------------------------------------------- tailplane
  rbox(group, 3.9, 0.14, 1.2, 0.05, red, 0, 2.2, -4.75);
  rbox(group, 3.9, 0.04, 0.3, 0.02, white, 0, 2.29, -4.9);
  rbox(group, 0.16, 1.55, 1.45, 0.06, red, 0, 2.85, -4.7);
  rbox(group, 0.18, 0.24, 1.5, 0.02, white, 0, 3.2, -4.72);

  // Registration-style cheatline along the fuselage.
  for (const side of [-1, 1]) {
    box(group, 0.03, 0.24, 5.3, white, side * 0.76, 1.28, 0.1);
    box(group, 0.06, 0.34, 0.7, white, side * 0.15, 2.42, -5.32);
  }

  const driver = buildDriver();
  driver.position.set(0, 0.85, 0.85);
  group.add(driver);

  // Taildragger gear: two mains under the wing, one small tail wheel. As on
  // the airliner, every leg is a hinge so the wheels fold away in flight.
  const landingGear: THREE.Group[] = [];
  const gearSpinners: THREE.Group[] = [];
  const gearSteerPivots: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    addRetractingGear(
      group, 0.33, 0.2, side * 1.3, 0.85, 0.87,
      'z', -side * 1.35, dark, 0.1, 0.5,
      gearSpinners, landingGear
    );
  }
  addRetractingGear(
    group, 0.19, 0.14, 0, -3.6, 0.535,
    'x', -1.3, dark, 0.08, 0.35,
    gearSpinners, landingGear, gearSteerPivots
  );

  const rig = finishVehicle({
    group,
    steerPivots: gearSteerPivots,
    spinners: gearSpinners,
    landingGear,
    gearRetract: 0,
    propellers: [propGroup],
    wheelRadius,
    length,
    width: 10.6,
    centerOfMassY: 1.2,
    maxSpeed: 40,
    driver,
    kind: 'plane',
    pitch: 0,
    roll: 0,
    yaw: 0,
    altitude: 0,
    verticalSpeed: 0,
    access: {
      label: 'STUNT PLANE',
      entry: new THREE.Vector3(-2.6, 0, 0.5),
      seat: new THREE.Vector3(0, 0, 0.85),
      interactionRange: 4.2,
      cameraHeight: 2.8,
      passengerEntry: new THREE.Vector3(-2.6, 0, -0.2),
      passengerLabel: 'PASSENGER',
      seats: [
        new THREE.Vector3(0, 0, -0.15),
        new THREE.Vector3(0, 0, -0.95)
      ]
    }
  });
  // Tail number, painted on the white cheatline like the reference aircraft.
  // x sits just outside the cheatline box (which ends at 0.775) so the letters
  // are not buried inside it.
  addRegistration(rig.group, 'N749PV', '#2a2320', 0.782, 1.28, 0.0, 1.35, 0.22);
  return rig;
}
