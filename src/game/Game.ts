import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Input } from './Input';
import { Player } from './entities/Player';
import {
  appearanceFromProfile,
  DEFAULT_PLAYER_APPEARANCE,
  normalizePlayerAppearance
} from './entities/PlayerAppearance';
import {
  createBike,
  createCoach,
  createDanfo,
  createJeep,
  createKeke,
  createMaverickHelicopter,
  createShamalJet,
  createSportCar,
  createStuntPlane,
  createTruck,
  ensureVehicleHealth as ensureRigHealth,
  isMotorcycle,
  setLandingGear,
  setVehicleCrewVisible,
  setVehicleNightLighting,
  updateLandingGear,
  VehicleRig,
  vehicleOverlap
} from './entities/Vehicle';
import { Pedestrians } from './entities/Pedestrians';
import { StreetPeople } from './entities/StreetPeople';
import { Traffic } from './entities/Traffic';
import { SabonTraffic } from './entities/SabonTraffic.ts';
import { Planes } from './entities/Planes';
import { Clouds } from './entities/Clouds';
import { Birds } from './entities/Birds';
import { TrainService } from './entities/Train';
import {
  AIRPORT_X,
  AIRPORT_Z,
  Checkpoint,
  City,
  CitySite,
  Collider,
  PropertyListing,
  constrainPlayerToFootbridge,
  constrainVehicleToBridge,
  inferRoadLayer,
  lakeHighBridgeWalkHeightAt,
  RailStation,
  RoadLayer,
  ServiceSpot,
  TransitStop,
  fuelPumpApproach
} from './world/City';
import { createSabonGariCity, createSabonGariFenceAuditOverlay, getSabonGariSpawn } from './world/SabonGariCity.ts';
import { InteriorSystem } from './entities/InteriorSystem.ts';
import { HeroInterior, makeHotelResolver } from './entities/HeroInteriorFactory.ts';
import type { BuildingEntrance } from './world/NigerianBuildingFactory.ts';
import { crossingAt, crossingSurfaceAt } from './world/RoadNetwork.ts';
import { InteriorInstance, InteriorPointDef, Interiors } from './world/Interiors';
import { ThugSpawn, Thugs } from './npcs/Thugs';
import { Police, PoliceContext } from './npcs/Police';
import { WEAPONS, WeaponInventory } from './combat/Weapons';
import type { WeaponId } from './combat/Weapons';
import type {
  MissionCompletionStats,
  MissionDef,
  MissionStageCue,
  MissionTransitMode
} from './missions/Missions';
import { CombatCallbacks, CombatHit } from './systems/CombatTypes';
import { createHealth, damageHealth, healHealth, Health, restoreHealth } from './systems/Health';
import { CameraController, type CameraInteriorBounds } from './systems/CameraController';
import { PauseReasonSet, type PauseReason } from './systems/PauseReasons';
import { PhotoMode } from './systems/PhotoMode';
import { createPhotoCard, downloadPhotoCard } from './systems/PhotoCapture';
import { CollisionSystem } from './systems/CollisionSystem';
import { clamp, colliderOverlapsY, pushOutColliders, rayWallDistance } from './systems/Physics';
import { SpatialGrid } from './systems/SpatialGrid';
import { ExhaustSmoke } from './systems/ExhaustSmoke';
import {
  ProgressionSystem,
  WEAPON_PRICES,
  missionRatingMultiplier
} from './systems/ProgressionSystem';
import { wantedReaction } from './systems/NpcSchedule';
import { GameAudio } from './systems/GameAudio';
import { MultiplayerCoordinator } from './systems/MultiplayerCoordinator';
import { RemotePlayers } from './entities/RemotePlayers';
import { DigitalBillboard } from './world/DigitalBillboard';
import { SlideshowBillboard } from './world/SlideshowBillboard';
import { APP_BILLBOARD, GANO_BILLBOARD } from './world/BillboardLocations';
import { MultiplayerService, type PlayerPose } from './systems/MultiplayerService';
import { AuthService, type UserProfile } from './systems/AuthService';
import {
  isFiniteNumber,
  parseSavedVehicleState,
  readSavedVector,
  roundSaved,
  savedVectorFrom,
  SaveOrchestrator,
  STARTING_BANK_BALANCE,
  vehicleSignature,
  vehicleStateFromRig,
  type ProgressSaveData,
  type SaveProfile,
  type SavedPlayerState,
  type SavedResumeState,
  type SavedVehicleState,
  type SavedVector
} from './systems/SaveOrchestrator';
import { getCharacterCreator } from './ui/CharacterCreator';
import { IS_ANDROID } from './platform';
import { getTheme } from './systems/ThemeService';
import {
  MapRenderer,
  type MapPickup,
  type MapRaceCheckpoint,
  type MapVehicleMark,
  type MapWorldView
} from './systems/MapRenderer';

type Mode = 'foot' | 'drive' | 'passenger' | 'entering' | 'exiting' | 'falling';

export interface GameHud {
  speed: HTMLElement | null;
  hint: HTMLElement | null;
  diag: HTMLElement | null;
  minimap: HTMLCanvasElement | null;
}

interface Tracer {
  line: THREE.Line;
  life: number;
  maxLife: number;
}

interface Impact {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

interface DialogueOption {
  label: string;
  action: () => void;
}

interface FootInteraction {
  kind: 'vehicle' | 'site' | 'property' | 'giver' | 'person' | 'armour' | 'service' | 'warden' | 'checkpoint' | 'fuel' | 'transit' | 'rail';
  label: string;
  vehicle?: VehicleRig;
  checkpoint?: Checkpoint;
  site?: CitySite;
  property?: PropertyListing;
  mission?: MissionDef;
  person?: { name: string; line: string };
  armour?: ArmourPickup;
  service?: ServiceSpot;
  transitStop?: TransitStop;
  railStation?: RailStation;
}

interface ArmourPickup {
  group: THREE.Group;
  x: number;
  z: number;
  taken: boolean;
  spin: number;
}

/** A free parachute pack left beside the airport aircraft. */
interface ChutePickup {
  group: THREE.Group;
  x: number;
  z: number;
  taken: boolean;
  respawn: number;
}

/**
 * A parking bay at the airport. When its aircraft is flown away, wrecked or
 * destroyed, a fresh one is rolled out after a short delay so the field never
 * runs empty.
 */
interface AirportAircraftSpawn {
  kind: 'jet' | 'stunt' | 'chopper';
  color: number;
  x: number;
  z: number;
  yaw: number;
  saveId: string;
  vehicle: VehicleRig | null;
  respawn: number;
}

/** An aircraft the player jumped out of; it keeps flying on its own. */
interface PilotlessAircraft {
  vehicle: VehicleRig;
  speed: number;
  altitude: number;
  verticalSpeed: number;
  pitch: number;
  roll: number;
  yaw: number;
}

/** Everything about the current bail-out/freefall. */
interface FallState {
  deployed: boolean;
  verticalSpeed: number;
  forwardSpeed: number;
  heading: number;
  chuteT: number;
  sway: number;
}

interface Explosion {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  radius: number;
}

interface SiteSequence {
  site: CitySite;
  entering: boolean;
  t: number;
  swapped: boolean;
  from: THREE.Vector3;
  to: THREE.Vector3;
}

interface TransitSequence {
  timer: number;
  destination: THREE.Vector3;
  mode: MissionTransitMode;
  destinationId: string;
  swapped: boolean;
  arrivalLabel: string;
}

interface HudElements {
  clockTime: HTMLElement | null;
  clockPeriod: HTMLElement | null;
  clockPhase: HTMLElement | null;
  healthFill: HTMLElement | null;
  healthText: HTMLElement | null;
  armourFill: HTMLElement | null;
  armourText: HTMLElement | null;
  carRow: HTMLElement | null;
  carFill: HTMLElement | null;
  carText: HTMLElement | null;
  fuelRow: HTMLElement | null;
  fuelFill: HTMLElement | null;
  fuelText: HTMLElement | null;
  nitroRow: HTMLElement | null;
  nitroFill: HTMLElement | null;
  nitroText: HTMLElement | null;
  money: HTMLElement | null;
  bankBalance: HTMLElement | null;
  wanted: HTMLElement | null;
  weapon: HTMLElement | null;
  ammo: HTMLElement | null;
  objectiveTitle: HTMLElement | null;
  objectiveBody: HTMLElement | null;
  prompt: HTMLElement | null;
  zone: HTMLElement | null;
  locationSub: HTMLElement | null;
  toast: HTMLElement | null;
  flash: HTMLElement | null;
  signal: HTMLElement | null;
  signalState: HTMLElement | null;
  signalCount: HTMLElement | null;
  fade: HTMLElement | null;
  dialog: HTMLElement | null;
  dialogTitle: HTMLElement | null;
  dialogBody: HTMLElement | null;
  dialogActions: HTMLElement | null;
  death: HTMLElement | null;
  deathText: HTMLElement | null;
  deathButton: HTMLElement | null;
  graphicsRecovery: HTMLElement | null;
}

const CAR_ACCEL = 8.5;
const CAR_BRAKE = 12;
const CAR_MAX = 22;
const CAR_MAX_REVERSE = -7;
const SABON_GARI_START = getSabonGariSpawn();
const SPAWN = new THREE.Vector3(SABON_GARI_START.x, 0, SABON_GARI_START.z);
const PLAYER_MAX_HP = 100;
const INTERIOR_GROUND = 0.02;
const INTERIOR_CEILING = 3.8;
const RESPAWN_DELAY = 4.5;
const DEATH_FEE = 75;
const MICROFINANCE_LOAN_AMOUNT = 500;
const MICROFINANCE_REPAYMENT_AMOUNT = 600;
const FUEL_PRICE_PER_UNIT = 4;
const FUEL_USE_PER_METER = 0.0045;
const DANFO_FARE = 100;
const TRAIN_FARE = 250;

const THUG_SPAWNS: ThugSpawn[] = [
  { x: -13.5, z: -40, groupId: 'market', count: 3, armed: true, radius: 6 },
  { x: 64, z: 60, groupId: 'ikeja', count: 2, armed: false, radius: 5 },
  { x: -64, z: -84, groupId: 'yaba', count: 3, armed: true, radius: 6 },
  { x: 64, z: 128, groupId: 'vi', count: 2, armed: true, radius: 5 },
  { x: -13.5, z: 150, groupId: 'ojota', count: 2, armed: false, radius: 4 },
  { x: -64, z: 150, groupId: 'agege', count: 2, armed: false, radius: 4 }
];

export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private city: City;
  private player = new Player();
  private drivableVehicles: VehicleRig[] = [];
  /** Pedestrians added by hijacks/wrecks are transient, not profile content. */
  private basePedestrianCount = 0;
  private activeVehicle: VehicleRig | null = null;
  /** Vehicle occupied as a passenger; the NPC driver keeps control of it. */
  private passengerVehicle: VehicleRig | null = null;
  private passengerSeatIndex = 0;
  private exitingAsPassenger = false;
  private traffic: Traffic | SabonTraffic;
  private trains: TrainService;
  private pedestrians: Pedestrians;
  private streetPeople: StreetPeople;
  private planes: Planes;
  private clouds: Clouds;
  private birds: Birds;
  private thugs: Thugs;
  private police: Police;
  private interiors: Interiors;
  private exhaustSmoke: ExhaustSmoke;
  private houseInteriors: InteriorSystem;
  private houseDoorPrompt = false;
  private heroResolver: ((target: string) => HeroInterior | null) | null = null;
  private exhaustPrevPlayerSpeed = 0;
  private readonly fallbackExhaustAnchors = new WeakMap<VehicleRig, THREE.Object3D[]>();
  private readonly exhaustBackward = new THREE.Vector3();
  private readonly progression = new ProgressionSystem();
  private weapons = new WeaponInventory();
  private audio = new GameAudio();
  private input: Input;

  private mode: Mode = 'foot';
  private inside = false;
  private activeInterior: InteriorInstance | null = null;
  private health: Health = createHealth(PLAYER_MAX_HP);
  private armour = 0;
  private armourPickups: ArmourPickup[] = [];
  private chutePickups: ChutePickup[] = [];
  private airportAircraft: AirportAircraftSpawn[] = [];
  private pilotlessAircraft: PilotlessAircraft[] = [];
  private fall: FallState | null = null;
  private parachuteMesh: THREE.Group | null = null;
  private chutes = 0;
  private deathReason = '';
  private explosions: Explosion[] = [];
  private money = 150;
  private user: UserProfile | null = null;
  private multiplayerCtl: MultiplayerCoordinator | null = null;
  private billboard: DigitalBillboard | null = null;
  private slideshowBillboard: SlideshowBillboard | null = null;
  private photoMode = false;
  private readonly photoCtl = new PhotoMode();
  private bankBalance = STARTING_BANK_BALANCE;
  private loanBalance = 0;
  private progressAutosaveTimer = 0;
  private readonly saves = new SaveOrchestrator({
    applyCloudSave: () => {
      this.resetProgressRuntimeState();
      this.loadProgress();
    },
    toast: (message) => this.showToast(message)
  });
  private resumeRestored = false;
  private appearanceCustomized = false;
  private fuelWarned = false;
  private wanted = 0;
  private wantedDelay = 0;
  private playerRoadLayer: RoadLayer = 'ground';
  private lastWrongWayToast = -Infinity;
  private raceGoUntil = -Infinity;
  private dead = false;
  private respawnTimer = 0;
  private dialogueOpen = false;
  private entryCooldown = 0;
  private autoEntryLock = false;
  private siteSeq: SiteSequence | null = null;
  private transitSeq: TransitSequence | null = null;
  private sinceDamage = 99;
  private damageFlash = 0;
  private crashCooldown = 0;
  private wasSeen = false;
  private escapeNotified = false;
  private looted = new Set<string>();
  /** Houses the player owns, and the one used as the death respawn point. */
  private ownedProperties = new Set<string>();
  private homePropertyId: string | null = null;
  private currentInteraction: FootInteraction | null = null;
  private currentInteriorPoint: InteriorPointDef | null = null;
  private toastTimer = 0;
  private photoToastTimer = 0;

  private sunDirection = new THREE.Vector3();
  private moonDirection = new THREE.Vector3();
  // Sky-body tracks sit lower than the lighting direction so the sun and moon
  // stay inside the normal third-person camera view.
  private sunSkyDirection = new THREE.Vector3();
  private moonSkyDirection = new THREE.Vector3();
  private readonly cameraCtl = new CameraController();
  private readonly collision = new CollisionSystem();
  // Pass-throughs keep the diagnostic/e2e surface stable while the index
  // itself lives in CollisionSystem.
  get cityColliderGrid(): SpatialGrid<Collider> {
    return this.collision.cityGrid;
  }
  get cameraColliderGrid(): SpatialGrid<Collider> {
    return this.collision.cameraGrid;
  }
  // Reused so the camera does not allocate a Vector3 every frame (GC pauses
  // show up as visible hitches while driving on a phone).
  private moveFwd = new THREE.Vector3();
  private fuelStart = new THREE.Vector3();
  private eulerScratch = new THREE.Euler();

  private carSpeed = 0;
  /** Smoothed nitro input (0..1) and the short lockout after the pool empties. */
  private nitroBoostInput = 0;
  private nitroCooldown = 0;
  private carYaw = Math.PI;
  private elapsed = 0;
  private fps = 60;
  private lastTime = 0;
  private running = false;
  private readonly pauseState = new PauseReasonSet();
  private hintTimer = 8;

  private seqTimer = 0;
  private seqPath: THREE.Vector3[] = [];
  private seqWalkDistance = 0;
  private seqDoor = new THREE.Vector3();
  private seqSeat = new THREE.Vector3();
  private exitTarget = new THREE.Vector3();
  private reloadWasActive = false;
  private tracers: Tracer[] = [];
  private impacts: Impact[] = [];
  private readonly maps = new MapRenderer({
    getWorld: () => this.mapWorldSnapshot(),
    getTheme,
    now: () => performance.now(),
    setTimeout: (handler, ms) => window.setTimeout(handler, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    devicePixelRatio: () => window.devicePixelRatio || 1,
    resetInput: () => this.input.reset()
  });
  private readonly mapFocus = new THREE.Vector3();
  private readonly mapPickupMarks: MapPickup[] = [];
  private readonly mapTrafficPositions: THREE.Vector3[] = [];
  private readonly mapPolicePositions: THREE.Vector3[] = [];
  private readonly mapVehicleMarks: MapVehicleMark[] = [];
  private readonly mapRaceCheckpoints: MapRaceCheckpoint[] = [];
  private readonly mapNextGiver = { x: 0, z: 0 };
  private readonly mapSnapshot: MapWorldView = {
    city: null!,
    focus: this.mapFocus,
    heading: 0,
    cameraYaw: 0,
    driving: false,
    inside: false,
    interior: null,
    ownedProperties: new Set<string>(),
    armourPickups: [],
    traffic: [],
    police: [],
    drivable: [],
    objective: null,
    objectiveLetter: null,
    missionActive: false,
    raceCheckpoints: [],
    nextGiver: null,
    nextGiverLetter: null,
    markerTime: 0,
    wanted: 0,
    elapsed: 0
  };
  // Sharp enough for a 2.5-3x phone panel without paying full 3x fill rate.
  // The old 1.5-1.6 cap was what made the game look soft; the culling and mesh
  // fixes elsewhere now give us the headroom to raise it again.
  private dprCap = IS_ANDROID ? 1.9 : 2;
  private perfTimer = 0;
  // Every static shop/door lamp used to stay visible, so a night frame paid for
  // 30+ point lights in every material shader. Only a handful near the player
  // are enabled now; the rest of the street glow is cheap emissive geometry.
  private pointLights: THREE.PointLight[] = [];
  private lightBudgetPos = new THREE.Vector3();
  private lightBudgetCandidates: Array<{ light: THREE.PointLight; distance: number }> = [];
  private swimming = false;
  private waterWarned = false;
  private hemisphereLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private moonLight!: THREE.DirectionalLight;
  private sunOrb!: THREE.Mesh;
  private moonOrb!: THREE.Mesh;
  private sunGlow!: THREE.Sprite;
  private moonGlow!: THREE.Sprite;
  private airportFloodLights: THREE.PointLight[] = [];
  private lightingMinute = -1;
  private daylight = 1;
  private nightMode = false;
  private clockSecond = -1;
  // Full day/night cycle (owner request: night + working street lights for
  // screen recording). Time runs at 60x (one real second per game minute).
  // Sessions start in golden hour (17:35) so dusk and lights-on arrive
  // within about a minute of playing; saves recorded during the old
  // permanent-daytime pin (10:15) are lifted to the same evening start.
  private readonly alwaysDay = false;
  private gameClockMs = Game.eveningMs(Date.now());
  private static readonly GAME_TIME_SCALE = 60;

  private static daytimeMs(sourceMs: number): number {
    const date = new Date(sourceMs);
    date.setHours(10, 15, 0, 0);
    return date.getTime();
  }

  private static eveningMs(sourceMs: number): number {
    const date = new Date(sourceMs);
    date.setHours(17, 35, 0, 0);
    return date.getTime();
  }

  private giverMarker: THREE.Group;
  private objectiveMarker: THREE.Group;
  private heistCashProp: THREE.Group;
  private markerTime = 0;

  private hudSpeed: HTMLElement | null;
  private hudHint: HTMLElement | null;
  private hudDiag: HTMLElement | null;
  private raceHud: HTMLElement | null;
  private raceCountdown: HTMLElement | null;
  private raceTimer: HTMLElement | null;
  private raceBest: HTMLElement | null;
  private raceGate: HTMLElement | null;
  private ui: HudElements;

  constructor(canvas: HTMLCanvasElement, hud: GameHud) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // The 3D stage is always opaque: UI theme colours must never bleed into
      // the sky, and skipping alpha/stencil saves fill rate on phones.
      alpha: false,
      stencil: false,
      antialias: !IS_ANDROID,
      powerPreference: 'high-performance',
      // Never compile the world shaders as mediump. With mediump vertex
      // positions a coordinate like the airport (x ~ 810) only resolves to
      // about a metre, so whole layers snap past each other while the camera
      // moves and the ground looks like it is flickering between sand, road
      // and water. highp costs nothing measurable here because the game is
      // CPU-bound, not fill-bound.
      precision: 'highp'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.dprCap));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = !IS_ANDROID;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.16;

    // A small pre-filtered studio environment gives clear-coated car paint and
    // glass something to reflect. Without it, metallic materials render nearly
    // black under ACES tone mapping and every car looks like a matte block.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    room.dispose();
    pmrem.dispose();

    // A 0.1 near plane only leaves 4,800:1 of depth range at 480 m, which made
    // the big airport apron z-fight with the ground from the air. The chase
    // camera never comes closer than ~2 m, so 0.5 costs nothing and buys 5x
    // the depth precision where it is needed.
    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.5, 480);
    this.cameraCtl.position.set(-5.0, 3.65, 27.2);
    this.camera.position.copy(this.cameraCtl.position);
    this.camera.lookAt(-5.0, 1.6, 22);
    this.scene.add(this.camera);

    this.scene.background = new THREE.Color(0xa9cae8);
    this.scene.fog = new THREE.Fog(0xc4d9ea, 85, 340);

    this.multiplayerCtl = new MultiplayerCoordinator({
      scene: this.scene,
      service: MultiplayerService.getInstance(),
      remotePlayersFactory: (scene) => new RemotePlayers(scene),
      getPose: () => this.multiplayerPose(),
      onToast: (message) => this.showToast(message)
    });

    // Portrait LED board on the main boulevard. Night behaviour follows the
    // in-game clock, never the UI theme.
    this.billboard = new DigitalBillboard({
      scene: this.scene,
      // Parked beside the east-side boulevard street lamp at z=16. The 18m
      // panel runs from z=19..37, so the lamp stands just alongside it.
      position: { x: GANO_BILLBOARD.x, y: 0.18, z: GANO_BILLBOARD.z },
      rotationY: -Math.PI / 2,
      // Deliberately huge roadside LED wall: 18m x 24m, true 3:4 portrait.
      width: GANO_BILLBOARD.width
    });

    // Second LED wall on the west side of the boulevard, cycling the three
    // numbered app screenshots. Same day/night source: the in-game clock.
    this.slideshowBillboard = new SlideshowBillboard({
      scene: this.scene,
      position: { x: APP_BILLBOARD.x, y: 0.18, z: APP_BILLBOARD.z },
      rotationY: Math.PI / 2,
      width: APP_BILLBOARD.width
    });

    this.hemisphereLight = new THREE.HemisphereLight(0xd9ecff, 0x7a6a52, 1.3);
    this.sunLight = new THREE.DirectionalLight(0xfff4dc, 2.7);
    this.sunLight.castShadow = !IS_ANDROID;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.left = -45;
    this.sunLight.shadow.camera.right = 45;
    this.sunLight.shadow.camera.top = 45;
    this.sunLight.shadow.camera.bottom = -45;
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 190;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.moonLight = new THREE.DirectionalLight(0x9db8ec, 0.22);
    this.sunOrb = new THREE.Mesh(
      new THREE.SphereGeometry(12, 20, 14),
      new THREE.MeshBasicMaterial({
        color: 0xffe6a3,
        depthWrite: false,
        fog: false,
        toneMapped: false
      })
    );
    this.moonOrb = new THREE.Mesh(
      new THREE.SphereGeometry(9.5, 18, 12),
      new THREE.MeshBasicMaterial({
        color: 0xe6ecff,
        depthWrite: false,
        fog: false,
        toneMapped: false
      })
    );
    this.sunOrb.frustumCulled = false;
    this.moonOrb.frustumCulled = false;
    this.sunOrb.renderOrder = 2;
    this.moonOrb.renderOrder = 2;
    this.sunGlow = this.createSkyGlow('rgba(255, 214, 140, 0.62)');
    this.moonGlow = this.createSkyGlow('rgba(190, 210, 255, 0.45)');
    this.sunGlow.scale.set(82, 82, 1);
    this.moonGlow.scale.set(52, 52, 1);
    this.scene.add(
      this.hemisphereLight,
      this.sunLight,
      this.sunLight.target,
      this.moonLight,
      this.moonLight.target,
      this.sunGlow,
      this.moonGlow,
      this.sunOrb,
      this.moonOrb
    );
    this.updateTimeOfDay();

    this.city = createSabonGariCity();
    this.scene.add(this.city.group);
    // Phase 0 fence audit overlay (?audit-fences): colour-coded attempted
    // compound segments + overlapping house boxes. Debug only, never built
    // in normal play.
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('audit-fences')) {
      const segments = this.city.group.userData.sabonGariFenceSegments as Parameters<typeof createSabonGariFenceAuditOverlay>[0];
      const houses = this.city.group.userData.sabonGariHouses as Parameters<typeof createSabonGariFenceAuditOverlay>[1];
      const network = this.city.group.userData.sabonGariNetwork as Parameters<typeof createSabonGariFenceAuditOverlay>[2];
      if (segments && houses && network) {
        this.city.group.add(createSabonGariFenceAuditOverlay(segments, houses, network));
      }
    }
    // Camera colliders only need buildings/hotels tall enough to block the
    // camera; 2.8-3.4 m compound walls stay in the city (foot/car) index only.
    this.collision.buildCameraColliders(
      this.city.colliders.filter((collider) => (collider.maxY ?? 0) > 3.6),
      this.city.sites
    );

    this.player.group.position.copy(SPAWN);
    this.player.faceYaw(SABON_GARI_START.yaw);
    this.scene.add(this.player.group);
    this.player.setWeapon('pistol');

    // Starter fleet: the owner's VehicleFactory designs, sports car first.
    const sport = createSportCar(0xffb31a);
    const jeep = createJeep(0x3f5a3a);
    const danfo = createDanfo();
    const keke = createKeke();
    const bike = createBike(0xd43a2a);
    const truck = createTruck('box', 0x9e3b32);
    const coach = createCoach();
    const starterFleet: { rig: ReturnType<typeof createSportCar>; saveId: string }[] = [
      { rig: sport, saveId: 'starter-sport' },
      { rig: jeep, saveId: 'starter-jeep' },
      { rig: danfo, saveId: 'starter-danfo' },
      { rig: keke, saveId: 'starter-keke' },
      { rig: bike, saveId: 'starter-bike' },
      { rig: truck, saveId: 'starter-truck' },
      { rig: coach, saveId: 'starter-coach' }
    ];
    this.drivableVehicles.push(...starterFleet.map((entry) => entry.rig));
    for (const [index, entry] of starterFleet.entries()) {
      const vehicle = entry.rig;
      const parkingSpace = this.city.parkingSpaces[index];
      if (!parkingSpace) throw new Error(`Missing starter parking space for vehicle ${index}`);
      vehicle.group.position.set(
        parkingSpace.x,
        parkingSpace.surfaceY,
        parkingSpace.z
      );
      vehicle.group.rotation.y = parkingSpace.yaw;
      ensureRigHealth(vehicle);
      vehicle.maxFuel = 100;
      vehicle.fuel = 100;
      vehicle.group.userData.saveId = entry.saveId;
      // Parked cars are occupied: an empty row of cars made the street look dead.
      if (vehicle.driver) vehicle.driver.visible = true;
      this.scene.add(vehicle.group);
    }

    // Airport aircraft bays. Each bay rolls out a fresh aircraft when the
    // previous one is flown away, wrecked or destroyed, so returning to the
    // field never finds an empty apron. Extra aircraft are spread around the
    // apron, terminal and helipad rather than all clustered in one corner.
    const airportSpecs: Array<Omit<AirportAircraftSpawn, 'vehicle' | 'respawn'>> =
      this.city.worldType === 'sabon-gari' ? [] : [
      { kind: 'jet', color: 0x1e3a60, x: AIRPORT_X - 80, z: AIRPORT_Z - 30, yaw: Math.PI / 2, saveId: 'airport-shamal-jet' },
      { kind: 'jet', color: 0x6a1f2a, x: AIRPORT_X - 80, z: AIRPORT_Z - 85, yaw: Math.PI / 2, saveId: 'airport-shamal-jet-2' },
      { kind: 'jet', color: 0x1b5e4a, x: AIRPORT_X + 70, z: AIRPORT_Z - 200, yaw: 0, saveId: 'airport-shamal-jet-3' },
      { kind: 'stunt', color: 0xd03525, x: AIRPORT_X + 60, z: AIRPORT_Z - 70, yaw: -Math.PI / 2, saveId: 'airport-stunt-plane' },
      { kind: 'stunt', color: 0xe8b62c, x: AIRPORT_X + 105, z: AIRPORT_Z - 35, yaw: -Math.PI / 2, saveId: 'airport-stunt-plane-2' },
      { kind: 'stunt', color: 0x2f6fd0, x: AIRPORT_X + 90, z: AIRPORT_Z + 150, yaw: 0, saveId: 'airport-stunt-plane-3' },
      { kind: 'chopper', color: 0x2d4838, x: AIRPORT_X + 80, z: AIRPORT_Z + 100, yaw: 0, saveId: 'airport-maverick-chopper' }
    ];
    this.airportAircraft = airportSpecs.map((spec) => ({
      ...spec,
      vehicle: null,
      respawn: 0
    }));
    for (const bay of this.airportAircraft) this.spawnAirportAircraft(bay);

    // Free parachute packs beside the airport aircraft. You need one BEFORE
    // you take off: a bail-out without a chute is a one-way trip to the tarmac.
    if (this.city.worldType !== 'sabon-gari') {
      this.chutePickups.push(
        this.createChutePickup(AIRPORT_X - 94, AIRPORT_Z - 30),
        this.createChutePickup(AIRPORT_X - 94, AIRPORT_Z - 85),
        this.createChutePickup(AIRPORT_X + 82, AIRPORT_Z - 210),
        this.createChutePickup(AIRPORT_X + 84, AIRPORT_Z + 112),
        this.createChutePickup(AIRPORT_X + 60, AIRPORT_Z - 82),
        this.createChutePickup(AIRPORT_X + 105, AIRPORT_Z - 46),
        this.createChutePickup(AIRPORT_X + 90, AIRPORT_Z + 138)
      );
    }

    this.interiors = new Interiors(this.scene, this.city);
    this.exhaustSmoke = new ExhaustSmoke(this.scene);
    this.houseInteriors = new InteriorSystem(this.scene, this.city.entrances ?? [], {
      getPlayer: () => this.player.group.position,
      setPlayer: (p, heading) => {
        this.player.group.position.copy(p);
        this.player.faceYaw(heading);
      },
      setCityVisible: (visible) => {
        this.city.group.visible = visible;
      },
      levels: (target) => this.heroResolver?.(target) ?? null
    });
    // Interiors adds exterior shell colliders to the city, so index only now.
    this.collision.buildCityIndex(this.city.colliders);
    this.trains = new TrainService(this.scene, this.city);
    this.traffic = this.city.worldType === 'sabon-gari'
      ? new SabonTraffic(this.scene, this.city.roadNetwork, IS_ANDROID ? 26 : 34)
      : new Traffic(this.scene, this.city, IS_ANDROID ? 10 : 40);
    this.traffic.onCrash = (position, speed) => this.onTrafficCrash(position, speed);
    this.traffic.onWreck = (position, yaw) => {
      this.pedestrians.ejectDriver(position, yaw);
      for (let i = 0; i < 2; i += 1) {
        this.spawnImpact(
          new THREE.Vector3(
            position.x + (Math.random() - 0.5) * 1.4,
            1.0 + Math.random() * 0.5,
            position.z + (Math.random() - 0.5) * 1.4
          ),
          i === 0 ? 0xfff2c0 : 0xffa040
        );
      }
      const distance = position.distanceTo(
        this.mode === 'drive' && this.activeVehicle
          ? this.activeVehicle.group.position
          : this.player.group.position
      );
      if (distance < 45) this.showToast('VEHICLE WRECKED \u00b7 DRIVER BAILED OUT');
    };
    this.pedestrians = new Pedestrians(
      this.scene,
      this.city,
      this.city.worldType === 'sabon-gari' ? (IS_ANDROID ? 20 : 36) : (IS_ANDROID ? 12 : 40)
    );
    this.basePedestrianCount = this.pedestrians.list.length;
    this.streetPeople = new StreetPeople(this.scene, this.city);
    this.planes = new Planes(this.scene);
    this.clouds = new Clouds(this.scene);
    this.birds = new Birds(this.scene, IS_ANDROID ? 5 : 12);
    const callbacks = this.makeCombatCallbacks();
    this.interiors.setKilledCallback((position) => callbacks.onCivilianKilled(position));
    this.pedestrians.setKilledCallback((position) => callbacks.onCivilianKilled(position));
    this.thugs = new Thugs(
      this.scene,
      this.city,
      this.city.worldType === 'sabon-gari' ? [] : THUG_SPAWNS,
      callbacks
    );
    this.police = new Police(this.scene, this.city, callbacks);

    // Snapshot the static shop/door/interior point lights once the whole world
    // exists. Traffic's small moving street-lamp pool is tagged and left to its
    // own nearest-lamp logic, so the budget only culls the static lights.
    this.scene.traverse((object) => {
      const light = object as THREE.PointLight;
      if (light.isPointLight && !light.userData.isStreetLamp) {
        this.pointLights.push(light);
      }
    });
    this.airportFloodLights = this.pointLights.filter((light) => light.userData.isAirportFlood);

    this.input = new Input(document.getElementById('controls') as HTMLElement, canvas);
    this.input.onPause = (paused) => this.setPauseReason('manual', paused);
    this.bindPhotoMode();
    this.bindContracts();

    const byId = (id: string): HTMLElement | null => document.getElementById(id);
    this.hudSpeed = hud.speed;
    this.hudHint = hud.hint;
    this.hudDiag = hud.diag;
    this.raceHud = byId('race-hud');
    this.raceCountdown = byId('race-countdown');
    this.raceTimer = byId('race-timer');
    this.raceBest = byId('race-best');
    this.raceGate = byId('race-gate');
    this.maps.attach({
      minimap: hud.minimap,
      modeChip: byId('minimap-mode'),
      panel: byId('world-map'),
      canvas: document.getElementById('world-map-canvas') as HTMLCanvasElement | null,
      close: byId('map-close'),
      clear: byId('map-clear'),
      zoomIn: byId('map-zoom-in'),
      zoomOut: byId('map-zoom-out'),
      reset: byId('map-reset'),
      destination: byId('map-destination')
    });
    this.maps.invalidate();
    this.ui = {
      healthFill: byId('health-fill'),
      healthText: byId('health-text'),
      armourFill: byId('armour-fill'),
      armourText: byId('armour-text'),
      carRow: byId('car-health-row'),
      carFill: byId('car-health-fill'),
      carText: byId('car-health-text'),
      fuelRow: byId('car-fuel-row'),
      fuelFill: byId('car-fuel-fill'),
      fuelText: byId('car-fuel-text'),
      nitroRow: byId('car-nitro-row'),
      nitroFill: byId('car-nitro-fill'),
      nitroText: byId('car-nitro-text'),
      clockTime: byId('clock-time'),
      clockPeriod: byId('clock-period'),
      clockPhase: byId('clock-phase'),
      money: byId('money'),
      bankBalance: byId('bank-balance'),
      wanted: byId('wanted'),
      weapon: byId('weapon-name'),
      ammo: byId('weapon-ammo'),
      objectiveTitle: byId('objective-title'),
      objectiveBody: byId('objective-body'),
      prompt: byId('prompt'),
      zone: byId('zone'),
      locationSub: byId('location-sub'),
      toast: byId('toast'),
      flash: byId('damage-flash'),
      signal: byId('signal'),
      signalState: byId('signal-state'),
      signalCount: byId('signal-count'),
      fade: byId('scene-fade'),
      dialog: byId('dialog'),
      dialogTitle: byId('dialog-title'),
      dialogBody: byId('dialog-body'),
      dialogActions: byId('dialog-actions'),
      death: byId('death'),
      deathText: byId('death-text'),
      deathButton: byId('death-button'),
      graphicsRecovery: byId('graphics-recovery')
    };

    // Progress is loaded in setUser(), once the profile id that owns the save
    // is known. Loading here would make the first account on a device inherit
    // whatever save happened to be in local storage.
    this.ui.deathButton?.addEventListener('click', () => this.respawn());
    this.ui.dialog?.addEventListener('click', (event) => {
      if (event.target === this.ui.dialog) this.closeDialogue();
    });
    byId('dialog-close')?.addEventListener('click', () => this.closeDialogue());

    // Three.js listens on this same canvas and restores its own GL state on
    // 'webglcontextrestored'. Its listener was registered in the renderer
    // constructor (before these), so it runs first; we only own the gameplay
    // pause reason and the player-facing message around that lifecycle.
    const renderCanvas = this.renderer.domElement;
    renderCanvas.addEventListener('webglcontextlost', (event) => {
      // Without preventDefault() the browser will never restore the context.
      event.preventDefault();
      // Persist synchronously: an interrupted session may never come back.
      this.saveProgress();
      this.setPauseReason('webgl-context-lost', true);
      this.setGraphicsRecoveryVisible(true);
    }, false);
    renderCanvas.addEventListener('webglcontextrestored', () => {
      // Respect Three.js's own restoration; do not recreate the renderer.
      if (this.renderer.getContext().isContextLost()) return;
      this.setGraphicsRecoveryVisible(false);
      // Clear only our reason. Settings, dialogue, manual pause and the
      // portrait gate keep their own reasons and stay in force.
      this.setPauseReason('webgl-context-lost', false);
      this.lastTime = performance.now();
    }, false);

    this.giverMarker = this.createBeacon(0x5ad45a);
    this.objectiveMarker = this.createBeacon(0xffd24a);
    this.heistCashProp = this.createCashProp();

    for (const kind of ['police', 'fuel', 'garage'] as const) {
      const site = this.city.sites.find((s) => s.kind === kind);
      if (site) this.armourPickups.push(this.createArmourPickup(site));
    }

    this.audio.attachUnlock();
    window.addEventListener('resize', () => this.onResize());

    // Swiping the app away fires visibilitychange/pagehide rather than a clean
    // close. Persist synchronously so the next launch resumes at this exact spot.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.saveProgress();
        void this.flushCloudSave();
      }
    });
    window.addEventListener('pagehide', () => {
      this.saveProgress();
      void this.flushCloudSave();
    });
    window.addEventListener('beforeunload', () => {
      this.saveProgress();
      void this.flushCloudSave();
    });

    this.setHint('Drag MOVE to walk \u00b7 every button is labelled \u00b7 tap PAUSE for the full controls');
  }

  /** Attach the authenticated profile before the first frame runs. */
  setUser(user: UserProfile): void {
    const previousUser = this.user;
    const userChanged = !previousUser || previousUser.id !== user.id;

    // Persist the outgoing profile before touching state that belongs to the
    // incoming one. applyExitSite() also saves, but only when the player is
    // currently indoors.
    if (userChanged && previousUser) {
      if (this.inside) this.applyExitSite();
      this.recoverOnFoot();
      this.saveProgress();
      this.saves.cancelCloudTimer();
      void this.flushCloudSave();
    }

    this.user = user;
    if (userChanged) {
      const profile = this.saveProfile as SaveProfile;
      // Block cloud writes until the incoming profile's cloud save has been
      // compared with the local one, otherwise stale local data can overwrite
      // a newer remote save.
      const generation = this.saves.beginProfile(profile);
      this.resetProgressRuntimeState();
      this.saves.migrateLegacy(profile);
      this.loadBankBalance();
      this.loadProgress();
      this.saves.setCloudLoad(
        profile.isGuest
          ? Promise.resolve()
          : this.saves.loadCloudProgressFor(profile, generation)
      );
    }

    // A full creator look saved on the account wins over the quick persona
    // preset. Progress saves still win when they carry a customised look, so a
    // player never loses an in-game edit on relaunch.
    const accountLook = user.appearanceCustomized && user.appearance
      ? normalizePlayerAppearance(user.appearance)
      : null;
    if (accountLook) {
      this.appearanceCustomized = true;
      if (JSON.stringify(this.player.appearance) !== JSON.stringify(accountLook)) {
        this.player.setAppearance(accountLook);
        this.saveProgress();
      }
    } else if (!this.appearanceCustomized) {
      const profileLook = normalizePlayerAppearance(
        appearanceFromProfile(user.avatar, user.gender, user.occupation)
      );
      if (JSON.stringify(this.player.appearance) !== JSON.stringify(profileLook)) {
        this.player.setAppearance(profileLook);
        this.saveProgress();
      }
    }

    // Presence must be refreshed on every profile change. Restored progress can
    // make the occupation bonus key match on later loads, but the player still
    // needs to rejoin the multiplayer room.
    this.multiplayerCtl!.setUser(user);

    const hpMultiplier = this.vehicleHpMultiplier();
    for (const car of this.drivableVehicles) {
      const target = Math.round(this.vehicleHealthCap(car) * hpMultiplier);
      if (car.maxHealth === target) continue;
      const ratio = car.maxHealth ? (car.health ?? car.maxHealth) / car.maxHealth : 1;
      car.maxHealth = target;
      car.health = clamp(Math.round(target * ratio), 0, target);
    }

    const bonus = this.progression.claimOccupationBonus(user.id, user.occupation);
    if (!bonus.changed) return;

    if (bonus.amount > 0) {
      this.money += bonus.amount;
      this.showToast(`HUSTLER BONUS · +₦${bonus.amount}`);
    }

    this.saveProgress();
  }

  private get saveProfile(): SaveProfile | null {
    return this.user ? { id: this.user.id, isGuest: this.user.isGuest } : null;
  }

  private get occupation(): string {
    return this.user?.occupation ?? 'Hustler';
  }

  private fuelPricePerUnit(): number {
    if (this.occupation === 'Driver') return FUEL_PRICE_PER_UNIT * 0.85;
    if (this.occupation === 'Pilot') return FUEL_PRICE_PER_UNIT * 0.75;
    return FUEL_PRICE_PER_UNIT;
  }

  private fuelCost(litres: number): number {
    return Math.ceil(litres * this.fuelPricePerUnit());
  }

  private affordableFuelLitres(): number {
    return Math.floor(this.money / this.fuelPricePerUnit());
  }

  private fuelPriceLabel(): string {
    return this.fuelPricePerUnit().toLocaleString('en-NG', { maximumFractionDigits: 2 });
  }

  private repairPrice(): number {
    return this.occupation === 'Mechanic' ? 120 : 150;
  }

  private vehicleHpMultiplier(): number {
    if (this.occupation === 'Driver') return 1.15;
    if (this.occupation === 'Mechanic') return 1.1;
    return 1;
  }

  private wantedDecayMultiplier(): number {
    return this.occupation === 'Police' ? 1.3 : 1;
  }

  private multiplayerPose(): PlayerPose {
    const position = this.mode === 'drive' && this.activeVehicle
      ? this.activeVehicle.group.position
      : this.player.group.position;
    const yaw = this.mode === 'drive' && this.activeVehicle ? this.carYaw : this.player.yaw;
    return {
      x: position.x,
      y: position.y,
      z: position.z,
      yaw,
      mode: this.mode
    };
  }

  start(): void {
    if (this.running) return;
    // Signed-in players wait for the cloud save comparison before the first
    // frame, so gameplay never overwrites newer remote progress.
    void this.saves.loadPromise.then(() => {
      if (this.running) return;
      this.running = true;
      this.lastTime = performance.now();
      // Capture the restored state immediately, including the first spawn for a
      // brand-new player. Later autosaves and app-exit hooks keep it current.
      this.saveProgress();
      if (this.resumeRestored) {
        this.showToast('PROGRESS RESTORED');
        this.setHint('RESUMED FROM YOUR LAST SPOT · keep exploring Kano');
      }
      requestAnimationFrame((t) => this.loop(t));
    });
  }

  get isPaused(): boolean {
    return this.pauseState.paused;
  }

  /** Useful for tests and diagnostics; the set is the single pause source. */
  get paused(): boolean {
    return this.pauseState.paused;
  }

  /** Direct writes are treated as the legacy manual pause reason. */
  set paused(value: boolean) {
    // One canonical path: this cannot clear another overlay's reason and keeps
    // the pause button/help card in sync.
    this.setPauseReason('manual', value);
  }

  get activePauseReasons(): readonly PauseReason[] {
    return this.pauseState.snapshot();
  }

  /** True only while the graphics context owns its dedicated pause reason. */
  get webglContextLost(): boolean {
    return this.pauseState.has('webgl-context-lost');
  }

  /** Public for the context-recovery E2E and for diagnostics. */
  get graphicsRecoveryVisible(): boolean {
    return this.ui.graphicsRecovery?.classList.contains('open') ?? false;
  }

  /** Add or remove one overlay's reason without disturbing the others. */
  setPauseReason(reason: PauseReason, active: boolean): void {
    const wasPaused = this.isPaused;
    if (!this.pauseState.set(reason, active)) return;
    // The pause button owns its own UI state; never light it for other reasons.
    this.input.setPaused(this.pauseState.has('manual'));
    if (wasPaused === this.isPaused) return;
    this.input.reset();
    // The pause card already explains the controls, so no extra hint is needed.
    this.setHint('');
    this.audio.ui();
  }

  /** Settings owns only the settings reason, even over a manual pause. */
  setSettingsPaused(paused: boolean): void {
    this.setPauseReason('settings', paused);
  }

  /** The rotate prompt freezes gameplay until the device is landscape again. */
  setPortraitPaused(paused: boolean): void {
    this.setPauseReason('portrait-rotate', paused);
  }

  /** Lets the pause card open account settings. */
  setSettingsHandler(handler: () => void): void {
    this.input.setSettingsHandler(handler);
  }

  private makeCombatCallbacks(): CombatCallbacks {
    return {
      damagePlayer: (amount) => this.damagePlayer(amount),
      damageVehicle: (amount) => this.damageVehicle(amount),
      addWanted: (amount) => this.addWanted(amount),
      onCivilianKilled: () => {
        this.addWanted(2);
        this.showToast('CIVILIAN DOWN \u00b7 POLICE ALERTED');
        this.setHint('A civilian is down. Police response is coming.');
      },
      onThugKilled: (event) => {
        this.progression.notifyKill(event.groupId);
        this.money += 30;
        this.saveProgress();
        this.showToast('THUG DOWN \u00b7 +\u20a630');
        this.audio.hit();
      },
      onPoliceKilled: () => {
        this.addWanted(3);
        this.showToast('OFFICER DOWN \u00b7 WANTED LEVEL UP');
      },
      spawnTracer: (from, to, color) => this.spawnTracer(from, to, color),
      spawnImpact: (at, color) => this.spawnImpact(at, color)
    };
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.dprCap));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
  }

  private loop(now: number): void {
    if (!this.running) return;
    const rawDt = Math.max(0, (now - this.lastTime) / 1000);
    const dt = Math.min(0.05, rawDt);
    this.lastTime = now;
    if (this.isPaused) {
      requestAnimationFrame((t) => this.loop(t));
      return;
    }
    this.fps += (1 / Math.max(rawDt, 0.001) - this.fps) * 0.06;
    if (this.alwaysDay) {
      this.gameClockMs = Game.daytimeMs(this.gameClockMs);
    } else {
      this.gameClockMs += Math.min(rawDt, 0.25) * 1000 * Game.GAME_TIME_SCALE;
    }
    this.expandShadow();
    // Photo mode slows traffic, pedestrians and combat for cleaner takes, but
    // keeps camera smoothing and the slideshow timers at real time.
    const simDt = this.photoMode && this.photoCtl.slowMotion ? dt * 0.25 : dt;
    this.update(simDt);
    this.multiplayerCtl!.update(simDt);
    this.updateClock();
    this.syncBillboardNightFactor();
    this.billboard?.update(dt);
    this.slideshowBillboard?.update(dt);
    this.updatePointLightBudget();
    // Chase-camera math still runs in update(); the photo camera wins the
    // final say right before the frame is drawn, so it never fights it.
    this.updatePhotoCamera(dt);
    this.renderer.render(this.scene, this.camera);
    this.adaptResolution(rawDt);
    requestAnimationFrame((t) => this.loop(t));
  }

  /**
   * The city used to keep every shop/door/interior point light visible, so each
   * fragment shaded 25+ static lights on top of the street-lamp pool. Only the
   * handful nearest the player are enabled now; the count stays at the budget
   * while moving, so materials do not recompile every frame.
   */
  private updatePointLightBudget(): void {
    const budget = IS_ANDROID ? 4 : 6;
    const origin = this.mode === 'drive' && this.activeVehicle
      ? this.activeVehicle.group.position
      : this.player.group.position;
    const candidates = this.lightBudgetCandidates;
    candidates.length = 0;
    for (const light of this.pointLights) {
      // Respect hidden ancestors (e.g. the city while indoors) so a light the
      // player cannot see never steals a slot from one they can.
      let node: THREE.Object3D | null = light.parent;
      let renderable = true;
      while (node) {
        if (!node.visible) { renderable = false; break; }
        node = node.parent;
      }
      if (!renderable) { light.visible = false; continue; }
      light.getWorldPosition(this.lightBudgetPos);
      candidates.push({ light, distance: this.lightBudgetPos.distanceToSquared(origin) });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    const visible = Math.min(budget, candidates.length);
    for (let i = 0; i < candidates.length; i += 1) {
      candidates[i].light.visible = i < visible;
    }
  }

  private adaptResolution(dt: number): void {
    this.perfTimer += dt;
    // React every 1.5s instead of 2s, and trim in slightly bigger steps, so a
    // struggling device settles instead of staying laggy for several seconds.
    if (this.perfTimer < 1.5) return;
    this.perfTimer = 0;
    const dpr = this.renderer.getPixelRatio();
    // Never render below CSS resolution on a phone: a sub-1 ratio turns the
    // whole 3D view into a blurry upscale. Phones normally report a DPR around
    // 2.5-3, so the old 1.5 cap rendered barely over half the panel's pixels and
    // the upscale is exactly what made the game look soft. 2.2 is around native
    // for a 2.75-DPR panel without the fill cost of full 2.5.
    //
    // Start sharp, then only trim resolution for genuinely bad frames. 1.6 is
    // the floor on Android: below that the upscale is visibly blurry again.
    // Desktop stays at full native when it can hold 54 fps.
    const minDpr = IS_ANDROID ? 1.6 : 1.5;
    const maxDpr = Math.min(window.devicePixelRatio || 1, IS_ANDROID ? 2.1 : 2);
    const lowFps = IS_ANDROID ? 26 : 32;
    const highFps = IS_ANDROID ? 32 : 54;
    if (this.fps < lowFps && dpr > minDpr + 0.01) {
      this.dprCap = Math.max(minDpr, dpr - 0.12);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.dprCap));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    } else if (this.fps > highFps && dpr < maxDpr - 0.01) {
      this.dprCap = Math.min(maxDpr, dpr + 0.1);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.dprCap));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    }
  }

  private createSkyGlow(color: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const gradient = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
    gradient.addColorStop(0, color);
    gradient.addColorStop(0.35, color.replace(/[\d.]+\)$/, '0.35)'));
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
        fog: false,
        toneMapped: false
      })
    );
    sprite.renderOrder = 1;
    sprite.frustumCulled = false;
    return sprite;
  }

  private expandShadow(): void {
    const date = new Date(this.gameClockMs);
    const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
    const solarAngle = ((hour - 6) / 12) * Math.PI;
    this.sunDirection.set(
      Math.cos(solarAngle) * 0.5,
      Math.sin(solarAngle) * 0.5,
      -0.72
    ).normalize();
    const lunarAngle = solarAngle + Math.PI;
    this.moonDirection.set(
      Math.cos(lunarAngle) * 0.5,
      Math.sin(lunarAngle) * 0.5,
      -0.72
    ).normalize();
    this.sunSkyDirection.set(
      Math.cos(solarAngle) * 0.9,
      Math.sin(solarAngle) * 0.13,
      -1.05
    ).normalize();
    this.moonSkyDirection.set(
      Math.cos(lunarAngle) * 0.9,
      Math.sin(lunarAngle) * 0.13,
      -1.05
    ).normalize();

    this.sunLight.position.copy(this.cameraCtl.target).addScaledVector(this.sunDirection, 60);
    this.sunLight.target.position.copy(this.cameraCtl.target);
    this.moonLight.position.copy(this.cameraCtl.target).addScaledVector(this.moonDirection, 60);
    this.moonLight.target.position.copy(this.cameraCtl.target);

    // Keep the sky bodies anchored far away from the camera, the way a real
    // sun and moon sit on the celestial sphere.
    const skyDistance = 280;
    const skyCenter = this.camera.position;
    this.sunOrb.position.copy(skyCenter).addScaledVector(this.sunSkyDirection, skyDistance);
    this.moonOrb.position.copy(skyCenter).addScaledVector(this.moonSkyDirection, skyDistance);
    this.sunGlow.position.copy(this.sunOrb.position);
    this.moonGlow.position.copy(this.moonOrb.position);
    const sunVisible = this.sunSkyDirection.y > 0.01;
    const moonVisible = this.moonSkyDirection.y > 0.01;
    this.sunOrb.visible = sunVisible;
    this.sunGlow.visible = sunVisible;
    this.moonOrb.visible = moonVisible;
    this.moonGlow.visible = moonVisible;
  }

  private currentGameHour(): number {
    const date = new Date(this.gameClockMs);
    return date.getHours() + date.getMinutes() / 60;
  }

  private updateTimeOfDay(): void {
    const date = new Date(this.gameClockMs);
    const minute = date.getHours() * 60 + date.getMinutes();
    if (minute === this.lightingMinute) return;
    this.lightingMinute = minute;
    const hour = minute / 60;
    const smoothstep = (edge0: number, edge1: number, value: number): number => {
      const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const daylight =
      smoothstep(5.5, 7, hour) * (1 - smoothstep(17.5, 19, hour));
    this.daylight = daylight;
    this.nightMode = daylight < 0.3;
    this.city?.setNightMode(this.nightMode);
    const twilight = Math.max(
      1 - Math.abs(hour - 6.2) / 1.7,
      1 - Math.abs(hour - 17.8) / 1.7
    );
    const daySky = new THREE.Color(0xa9cae8);
    const nightSky = new THREE.Color(0x142238);
    const dawnSky = new THREE.Color(0xf19a69);
    const sky = nightSky.lerp(daySky, daylight).lerp(dawnSky, clamp(twilight, 0, 1) * 0.72);
    const dayFog = new THREE.Color(0xc4d9ea);
    const nightFog = new THREE.Color(0x101a2b);
    const fog = nightFog.lerp(dayFog, daylight).lerp(dawnSky, clamp(twilight, 0, 1) * 0.36);
    (this.scene.background as THREE.Color).copy(sky);
    const fogRange = this.scene.fog as THREE.Fog;
    fogRange.color.copy(fog);
    // The old 85-340 m range swallowed the city at mid-distance and made the
    // night sky look like a dark wall. Keep some atmospheric falloff, but push
    // it well past the 480 m camera far plane so buildings stay readable.
    fogRange.near = 260 + daylight * 60;
    fogRange.far = 1200 + daylight * 400;
    // The old night values kept ~2.0 units of ambient + moon light AND the full
    // studio environment map, so the world stayed daylight-bright behind a dark
    // sky. Night now gets a fraction of the ambient, a much dimmer environment,
    // and a lower exposure: streetlights, shop signs and headlights carry the
    // scene instead of a hidden "sun".
    this.hemisphereLight.intensity = 0.38 + daylight * 0.92;
    this.hemisphereLight.color.set(0xd9ecff).lerp(new THREE.Color(0x4a5f85), 1 - daylight);
    this.hemisphereLight.groundColor.set(0x7a6a52).lerp(new THREE.Color(0x0a0f18), 1 - daylight);
    this.sunLight.intensity = 0.02 + daylight * 2.68;
    this.sunLight.color.set(0xfff4dc).lerp(new THREE.Color(0xffa45c), clamp(twilight, 0, 1));
    // A low sun throws useless stretched shadows and doubles the draw calls
    // for every casting mesh, so stop rendering them outside useful daylight.
    this.sunLight.castShadow = !IS_ANDROID && daylight > 0.15;
    this.moonLight.intensity = 0.22 * (1 - daylight);
    this.scene.environmentIntensity = 0.06 + daylight * 0.49;
    this.renderer.toneMappingExposure = 0.88 + daylight * 0.28;
    // Roof floods stay subtle in daylight and carry the apron at night. Their
    // count never grows: they share the existing nearest-light budget.
    const floodLevel = 0.18 + (1 - daylight) * 0.82;
    for (const light of this.airportFloodLights) {
      light.intensity = (light.userData.maxIntensity as number) * floodLevel;
    }
  }

  private update(dt: number): void {
    this.updateTimeOfDay();
    this.elapsed += dt;
    this.progressAutosaveTimer += dt;
    if (this.progressAutosaveTimer >= 5) {
      this.saveProgress();
      this.progressAutosaveTimer = 0;
    }
    if (this.maps.isWorldMapOpen) {
      this.input.reset();
      this.maps.drawWorldMap();
      this.maps.drawMinimap();
      return;
    }
    this.entryCooldown = Math.max(0, this.entryCooldown - dt);
    this.crashCooldown = Math.max(0, this.crashCooldown - dt);
    this.cameraCtl.decayShake(dt);
    this.sinceDamage += dt;
    this.weapons.update(dt);
    this.updateMarkers(dt);
    this.updateExplosions(dt);
    this.updateVehicleFires(dt);
    for (const pickup of this.armourPickups) {
      if (!pickup.taken) pickup.group.rotation.y += dt * 1.3;
    }
    this.updateChutePickups(dt);
    this.updateAirportAircraft(dt);
    this.updatePilotlessAircraft(dt);
    this.interiors.update(dt);

    if (this.reloadWasActive && !this.weapons.reloading) this.setHint('Reloaded');
    this.reloadWasActive = this.weapons.reloading;

    if (this.dead) {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.updateDeath(dt);
      this.audio.siren(false);
      this.updateCamera(dt);
      this.updateHud(dt);
      this.maps.drawMinimap();
      return;
    }

    if (this.dialogueOpen) {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.input.reset();
      this.audio.siren(false);
      this.updateCamera(dt);
      this.updateHud(dt);
      this.maps.drawMinimap();
      return;
    }

    if (this.siteSeq) {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.updateSiteSequence(dt);
      this.updateCamera(dt);
      this.updateHud(dt);
      this.maps.drawMinimap();
      this.updateButtonLabels();
      return;
    }

    if (this.transitSeq) {
      this.updateTransitSequence(dt);
      this.updateCamera(dt);
      this.updateHud(dt);
      this.maps.drawMinimap();
      this.updateButtonLabels();
      return;
    }

    const look = this.input.consumeLook();
    const zoom = this.input.consumeZoom();
    // Drag the world around with your thumb: swipe right to look right, and
    // swipe down to lift the camera and look down (was inverted). In photo
    // mode the same drag orbits the cinematic camera instead of the chase rig.
    if (this.photoMode) this.photoCtl.applyLook(look.x, look.y, zoom);
    else this.cameraCtl.applyLook(look.x, look.y, zoom);

    let a = this.input.consumeA();
    let b = this.input.consumeB();
    let c = this.input.consumeC();
    let d = this.input.consumeD();
    let e = this.input.consumeE();
    let f = this.input.consumeF();
    let r = this.input.consumeR();
    let v = this.input.consumePassenger();
    let p = this.input.consumeChute();
    if (this.photoMode) {
      a = false;
      b = false;
      c = false;
      d = false;
      e = false;
      f = false;
      r = false;
      v = false;
      p = false;
    }

    if (this.mode === 'entering' || this.mode === 'exiting') {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.updateSequence(dt);
    } else if (this.houseInteriors.inside) {
      this.updateHouseInside(dt, a, b, c, d, e, f, r);
    } else if (this.inside) {
      this.updateInside(dt, a, b, c, d, e, f, r);
    } else if (this.mode === 'foot') {
      // House doors: the interior system checks proximity + interact edge.
      this.houseInteriors.daylight = this.daylight;
      const houseUi = this.houseInteriors.update(dt, { moveX: 0, moveZ: 0, interact: b });
      this.houseDoorPrompt = !houseUi.inside && !!houseUi.prompt;
      if (houseUi.inside) {
        this.inside = true;
        this.player.clearCrouch();
        this.currentInteraction = null;
        this.cameraCtl.yaw = this.player.yaw + Math.PI;
        this.cameraCtl.pitch = 0.22;
        this.cameraCtl.snapNext = true;
        this.hintTimer = 0;
        if (this.hudHint) this.hudHint.style.opacity = '0';
        this.audio.door();
      } else {
        if (houseUi.prompt) this.setHint(houseUi.prompt.replace('Press E', 'Tap USE (B)'));
        this.updateFoot(dt, a, b, c, d, e, f, r, v);
      }
    } else if (this.mode === 'passenger') {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.updatePassenger(dt, b);
    } else if (this.mode === 'falling') {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.updateFalling(dt, b || p, e);
    } else {
      this.currentInteraction = null;
      this.currentInteriorPoint = null;
      this.updateDrive(dt, a, b, e, f, r);
    }

    if (!this.inside && !this.siteSeq) this.updateGarageEntrance();

    if (!this.inside) {
      const playerPosition = this.player.group.position;
      const activeVehicle = this.mode === 'drive' ? this.activeVehicle : null;
      const vehiclePosition = activeVehicle?.group.position ?? null;
      const gameHour = this.currentGameHour();
      this.traffic.update(
        dt,
        playerPosition,
        activeVehicle,
        activeVehicle ? this.carSpeed : 0,
        this.carYaw,
        this.drivableVehicles.filter((vehicle) => vehicle !== this.activeVehicle),
        this.nightMode,
        gameHour
      );
      if (activeVehicle) {
        setVehicleNightLighting(activeVehicle, this.nightMode, true);
      }
      this.pedestrians.update(dt, this.city, playerPosition, vehiclePosition, gameHour);
      this.updateExhaustSmoke(dt);
      this.birds.update(dt, playerPosition, !this.nightMode && !this.inside);
      this.streetPeople.update(dt, playerPosition);
      // Parked/showcase rigs are detailed models. Only the active vehicle and
      // its neighbours need to be drawn; the rest still exist for collision,
      // purchase and save logic.
      const parkedRangeSq = IS_ANDROID ? 90 * 90 : 140 * 140;
      for (const vehicle of this.drivableVehicles) {
        if (vehicle === this.activeVehicle) {
          vehicle.group.visible = true;
          continue;
        }
        vehicle.group.visible =
          vehicle.group.position.distanceToSquared(playerPosition) < parkedRangeSq;
      }
      this.thugs.update(
        dt,
        playerPosition,
        !this.dead,
        this.mode === 'drive'
      );

      const policeContext: PoliceContext = {
        playerPosition,
        playerAlive: !this.dead,
        playerDriving: this.mode === 'drive',
        playerVehiclePosition: vehiclePosition,
        wanted: this.wanted,
        hour: gameHour
      };
      this.police.update(dt, policeContext);

      if (this.mode === 'foot') {
        this.resolveTrafficFoot();
        this.applyPlayerHeight(dt);
      } else if (this.mode === 'drive') {
        this.resolveTrafficCar();
      }

      const busted =
        this.wanted >= 2 &&
        (this.mode === 'foot' || Math.abs(this.carSpeed) < 2) &&
        this.police.activeOfficers.some(
          (officer) =>
            officer.state !== 'dead' && officer.position.distanceTo(playerPosition) < 3.5
        );
      const driving = this.mode === 'drive';
      const missionResult = this.progression.update({
        position: playerPosition,
        driving,
        wanted: this.wanted,
        dt,
        vehicleWrecked: driving && !!this.activeVehicle?.wrecked,
        busted,
        headingX: driving ? Math.sin(this.carYaw) : 0,
        headingZ: driving ? Math.cos(this.carYaw) : 0,
        roadLayer: this.playerRoadLayer
      });
      if (missionResult.setWanted !== undefined) {
        this.raiseWantedTo(missionResult.setWanted);
      }
      if (missionResult.cues?.length) {
        for (const cue of missionResult.cues) this.applyMissionCue(cue);
      }
      if (missionResult.raceStarted) {
        this.raceGoUntil = -Infinity;
        this.showToast('RACE START · WAIT FOR GO');
        this.setHint('Hold the west-bay road · the clock starts on GO');
        this.audio.ui();
      }
      if (missionResult.countdownFinished) {
        this.raceGoUntil = this.elapsed + 1;
        this.audio.ui();
      }
      if (missionResult.wrongWay && this.elapsed - this.lastWrongWayToast > 2.5) {
        this.lastWrongWayToast = this.elapsed;
        this.showToast('WRONG WAY \u00b7 TURN AROUND');
        this.setHint('That gate is one-way. Line the car up with the arrows.');
      }
      if (missionResult.stageChanged) {
        this.saveProgress();
        this.showToast(`STAGE CLEAR \u00b7 ${this.progression.activeObjective().toUpperCase()}`);
        this.audio.ui();
      }
      if (missionResult.failed) {
        this.failMission(missionResult.failed, missionResult.reason ?? 'MISSION FAILED');
      } else if (missionResult.completed) {
        this.completeMission(missionResult.completed, missionResult.stats);
      }
      this.updateWanted(dt);

      if (!this.dead && this.health.hp < this.health.maxHp && this.sinceDamage > 8) {
        this.health.hp = Math.min(this.health.maxHp, this.health.hp + 3.5 * dt);
      }

      this.audio.siren(this.wanted >= 2 || (this.wanted >= 1 && this.police.isSeen));
    } else {
      // Keep the flock hidden and parked with the player while indoors.
      this.birds.update(dt, this.player.group.position, false);
      this.audio.siren(false);
      // While the player is hidden inside, police work the building entrance.
      // They cannot see or shoot through walls, so a long hideout lets the
      // trail go cold and the search breaks off.
      const site = this.activeInterior?.site;
      if (site) {
        this.police.update(dt, {
          playerPosition: this.policeRespondPoint(),
          playerAlive: false,
          playerDriving: false,
          playerVehiclePosition: null,
          wanted: this.wanted,
          hour: this.currentGameHour()
        });
        this.updateWanted(dt);
      }
    }

    this.updateTracers(dt);
    this.updateImpacts(dt);
    this.planes.update(dt, this.player.group.position);
    this.clouds.update(dt, this.player.group.position);
    this.city.update(
      dt,
      this.mode === 'drive' && this.activeVehicle
        ? this.activeVehicle.group.position
        : this.player.group.position
    );
    if (this.city.airportGate) {
      const pPos = this.mode === 'drive' && this.activeVehicle
        ? this.activeVehicle.group.position
        : this.player.group.position;
      const speed = this.mode === 'drive' ? Math.abs(this.carSpeed) : 0;
      const res = this.city.airportGate.update(dt, pPos, speed);
      if (res.breached && this.wanted < 1) {
        this.addWanted(1);
        this.showToast('AIRPORT SECURITY BREACH!');
      }
    }
    this.trains.update(dt);
    this.updateCamera(dt);
    this.updateHud(dt);
    this.maps.drawMinimap();
    this.updateButtonLabels();
  }

  private updateFoot(dt: number, a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean, r: boolean, v: boolean): void {
    // Defensive: a canopy must never stay attached once the player is back on
    // foot, even if a teleport/debug path skipped the normal landing handler.
    if (this.parachuteMesh?.visible) this.parachuteMesh.visible = false;
    const state = this.input.state;
    const axis = roadAxisForYaw(this.player.yaw);
    const swim = this.swimming || this.city.waterAt(
      this.player.group.position.x,
      this.player.group.position.z,
      axis,
      this.player.group.position.y
    ) !== null;
    // Running is an explicit action (Shift / SPRINT). Pushing the stick all the
    // way used to sprint automatically, which meant walking was unreachable on
    // keyboard and the run button appeared to do nothing.
    const sprint = !swim && !this.player.crouched && state.sprintHeld;
    this.player.update(
      dt,
      { x: state.moveX * (swim ? 0.55 : 1), y: state.moveY * (swim ? 0.55 : 1), sprint },
      this.cameraCtl.yaw
    );
    this.resolveFootCollisions();
    this.pedestrians.pushOut(this.player.group.position, this.player.crouched ? 0.28 : 0.34);
    this.applyPlayerHeight(dt);

    if (d && !swim) {
      if (this.player.onGround) {
        this.player.toggleCrouch();
        this.setHint(this.player.crouched ? 'Crouched \u2014 tap crouch again to stand' : 'Standing');
      } else {
        this.setHint('Land before crouching');
      }
    }

    if (c && !swim && this.player.jump()) this.setHint('Jump');

    if (e) {
      this.player.toggleArmed();
      if (this.player.armed) this.player.setWeapon(this.weapons.current);
      this.audio.ui();
      this.setHint(this.player.armed ? `${this.weapons.spec.name} ready` : 'Weapon holstered \u2014 fists');
    }

    if (f) {
      if (!this.player.armed) {
        this.player.setArmed(true);
        this.setHint('Weapon drawn');
      }
      const id = this.weapons.switchNext();
      this.player.setWeapon(id);
      this.audio.ui();
      this.setHint(`Equipped ${this.weapons.spec.name}`);
    }

    if (r) {
      if (!this.player.armed) {
        this.player.setArmed(true);
        this.player.setWeapon(this.weapons.current);
      }
      if (this.weapons.startReload()) {
        this.audio.ui();
        this.setHint('Reloading\u2026');
      } else {
        this.setHint(this.weapons.isMelee ? 'No reload needed' : 'Cannot reload now');
      }
    }

    const armed = this.player.armed;
    const aiming = armed && (a || state.aHeld);
    this.player.setAiming(aiming);
    if (aiming) this.faceAimDirection();

    if (a) {
      if (!armed) {
        this.player.punch();
        this.faceAimDirection();
      } else if (this.weapons.isMelee) {
        if (this.player.meleeSwing()) this.audio.shot('melee');
      } else {
        this.fireWeapon(false);
      }
    } else if (armed && state.aHeld && this.weapons.spec.auto) {
      this.fireWeapon(false);
    }

    if (this.player.consumePunchImpact()) this.resolveMeleeImpact();

    this.currentInteraction = this.findInteraction();
    if (v && this.currentInteraction?.kind === 'vehicle' && this.currentInteraction.vehicle) {
      this.beginBoardPassenger(this.currentInteraction.vehicle);
    } else if (b) {
      this.useInteraction();
    }

    if (!this.inside && this.mode === 'foot') {
      if (this.autoEntryLock) {
        const position = this.player.group.position;
        const stillNear = this.city.sites.some(
          (site) => Math.hypot(position.x - site.entranceX, position.z - site.entranceZ) < 2.2
        );
        if (!stillNear) this.autoEntryLock = false;
      }
      const interaction = this.currentInteraction;
      if (interaction) {
        const position = this.player.group.position;
        if (interaction.kind === 'site' && interaction.site && !this.autoEntryLock) {
          const distance = Math.hypot(
            position.x - interaction.site.entranceX,
            position.z - interaction.site.entranceZ
          );
          if (distance < 1.5) this.beginSiteEnter(interaction.site);
        } else if (interaction.kind === 'giver' && interaction.mission) {
          const distance = Math.hypot(
            position.x - interaction.mission.giverX,
            position.z - interaction.mission.giverZ
          );
          if (distance < 1.4) this.startMission(interaction.mission);
        }
      }
    }
  }

  private clearPassengerState(): void {
    this.passengerVehicle = null;
    this.passengerSeatIndex = 0;
    this.exitingAsPassenger = false;
  }

  /** World-space position of the occupied passenger seat, re-read each frame. */
  private passengerSeatWorld(): THREE.Vector3 | null {
    const vehicle = this.passengerVehicle;
    if (!vehicle?.access) return null;
    const seats = vehicle.access.seats ?? [];
    const seat = seats[this.passengerSeatIndex] ?? vehicle.access.seat;
    return this.vehicleLocalToWorld(vehicle, seat);
  }

  private updatePassenger(dt: number, exit: boolean): void {
    const vehicle = this.passengerVehicle;
    if (!vehicle?.access) {
      this.recoverOnFoot();
      return;
    }
    const seat = this.passengerSeatWorld();
    if (seat) {
      this.player.group.position.copy(seat);
      if (!isMotorcycle(vehicle)) {
        const localSeatY = (vehicle.access.seats?.[this.passengerSeatIndex]?.y ?? vehicle.access.seat.y);
        const cushionY = localSeatY > 0.05 ? localSeatY : (vehicle.driver?.position.y ?? 0.58);
        const worldCushionY = vehicle.group.position.y + cushionY;
        this.player.group.position.y = worldCushionY - (this.player.rig.model.hipHeight - 0.06);
      }
    }
    this.player.group.rotation.y = vehicle.group.rotation.y;
    if (vehicle.kind === 'plane' || vehicle.kind === 'helicopter') {
      this.player.group.quaternion.copy(vehicle.group.quaternion);
    } else {
      this.player.group.rotation.set(0, vehicle.group.rotation.y, 0);
    }
    this.player.group.visible = true;
    this.player.setRiding(false);
    this.player.rig.model.pose = isMotorcycle(vehicle) ? 'ride' : 'sit';
    this.player.rig.model.update(dt, 0);
    this.player.velocity.set(0, 0, 0);
    this.playerRoadLayer = this.vehicleRoadLayer(vehicle);
    vehicle.group.userData.roadLayer = this.playerRoadLayer;
    void dt;
    if (exit) this.beginPassengerExit();
  }

  /** Board the first free seat without taking control away from the driver. */
  private beginBoardPassenger(vehicle: VehicleRig): void {
    const access = vehicle.access;
    if (!access || !access.seats?.length) {
      this.setHint('There is no passenger seat in this vehicle');
      return;
    }
    if (!this.player.onGround) {
      this.setHint('Land before boarding');
      return;
    }
    if (this.vehicleDistance(vehicle) > access.interactionRange + 0.35) {
      this.setHint(`Move closer to the ${access.passengerLabel?.toLowerCase() ?? 'seat'} to board`);
      return;
    }
    ensureRigHealth(vehicle);
    if (vehicle.wrecked) {
      this.setHint('This vehicle is wrecked');
      return;
    }
    const occupied = (vehicle.group.userData.passengers as THREE.Group[] | undefined)?.length ?? 0;
    if (occupied >= access.seats.length) {
      this.setHint('Every seat is taken');
      return;
    }
    if (this.traffic.contains(vehicle)) this.traffic.halt(vehicle);

    this.activeVehicle = null;
    this.passengerVehicle = vehicle;
    this.passengerSeatIndex = Math.min(occupied, access.seats.length - 1);
    this.mode = 'passenger';
    this.inside = false;
    this.activeInterior = null;
    this.autoEntryLock = false;
    this.playerRoadLayer = this.vehicleRoadLayer(vehicle);
    vehicle.group.userData.roadLayer = this.playerRoadLayer;
    this.player.setRiding(false);
    this.player.group.visible = true;
    this.player.resetActions();
    this.input.reset();
    this.resetActionTracking();
    this.carSpeed = 0;
    this.carYaw = vehicle.group.rotation.y;
    this.cameraCtl.distance = 4.6;
    this.cameraCtl.pitch = 0.18;
    this.cameraCtl.yaw = this.carYaw + Math.PI;
    this.cameraCtl.snapNext = true;
    setVehicleCrewVisible(vehicle, true, occupied);
    this.audio.door();
    this.showToast(`BOARDING · ${access.passengerLabel ?? 'PASSENGER'}`);
    this.setHint('Sit tight · tap EXIT or press E to get out');
    this.saveProgress();
  }

  private beginPassengerExit(): void {
    const vehicle = this.passengerVehicle;
    if (!vehicle) return;
    const safe = this.findExitPosition(vehicle);
    if (!safe) {
      this.setHint('No safe space to get out here');
      return;
    }
    this.exitTarget.copy(safe);
    // The normal exit sequence animates the door and the walk-out. Keep the
    // crew visible: only the player is leaving this seat.
    this.activeVehicle = vehicle;
    this.exitingAsPassenger = true;
    this.mode = 'exiting';
    this.player.setRiding(false);
    this.currentInteraction = null;
    this.seqTimer = 0;
    this.carSpeed = 0;
    this.player.resetActions();
    this.input.reset();
    this.resetActionTracking();
    this.setHint('Getting out…');
  }

  /** Walkable height for the active room; mansions expose a stair ramp and upper floor. */
  private interiorFloorHeight(referenceY?: number): number {
    const interior = this.activeInterior;
    if (!interior?.floorHeightAt) return INTERIOR_GROUND;
    const position = this.player.group.position;
    return interior.floorHeightAt(
      position.x,
      position.z,
      referenceY ?? position.y - this.player.jumpOffset
    );
  }

  /** Enter a Sabon Gari hero building (Cacid, Coolio, hotels) through the
   *  hero interior factory: hotels get lift-switchable levels via the
   *  resolver, Coolio is a lounge, anything else a restaurant/buka. */
  private enterHeroSite(site: CitySite): void {
    if (this.mode !== 'foot' || this.inside || this.houseInteriors.inside) return;
    const facingX = site.entranceX - site.x;
    const facingZ = site.entranceZ - site.z;
    const facingLen = Math.hypot(facingX, facingZ) || 1;
    const door: BuildingEntrance = {
      id: site.id,
      x: site.entranceX,
      z: site.entranceZ,
      nx: facingX / facingLen,
      nz: facingZ / facingLen,
      width: site.width,
      depth: site.depth,
      storeys: 4
    };
    let hi: HeroInterior;
    if (site.kind === 'hotel') {
      this.heroResolver = makeHotelResolver({ name: site.label, seed: site.id, floors: 4 });
      hi = this.heroResolver('hotel:lobby')!;
    } else if (site.id === 'coolio-resto-lounge') {
      this.heroResolver = null;
      hi = new HeroInterior('lounge', { name: site.label, seed: site.id });
    } else {
      this.heroResolver = null;
      hi = new HeroInterior('restaurant', { name: site.label, seed: site.id });
    }
    this.houseInteriors.enterBuilt(hi, door);
    this.inside = true;
    this.player.clearCrouch();
    this.currentInteraction = null;
    this.cameraCtl.yaw = this.player.yaw + Math.PI;
    this.cameraCtl.pitch = 0.22;
    this.cameraCtl.snapNext = true;
    this.hintTimer = 0;
    if (this.hudHint) this.hudHint.style.opacity = '0';
    this.input.reset();
    this.resetActionTracking();
    this.audio.door();
    this.setHint(`${site.label} \u00b7 welcome in`);
  }

  /** Inside a generated house: our player rig animates the walk, then
   *  Claude's InteriorSystem walker owns the actual position (wall/furniture
   *  sliding, stairs, gravity, auto doors). B near the front door leaves. */
  private updateHouseInside(dt: number, a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean, r: boolean): void {
    this.cameraCtl.pitch = THREE.MathUtils.clamp(this.cameraCtl.pitch, -0.18, 0.58);
    const state = this.input.state;
    const sprint = !this.player.crouched && state.sprintHeld;
    this.player.update(dt, { x: state.moveX, y: state.moveY, sprint }, this.cameraCtl.yaw);
    const vel = this.player.velocity;
    this.houseInteriors.daylight = this.daylight;
    const prevPos = this.player.group.position.clone();
    const ui = this.houseInteriors.update(dt, { moveX: vel.x, moveZ: vel.z, interact: b });
    this.player.group.position.y += this.player.jumpOffset;
    if (!ui.inside || prevPos.distanceToSquared(this.player.group.position) > 25) {
      this.cameraCtl.snapNext = true;
    }
    this.inside = ui.inside;
    if (ui.prompt) this.setHint(ui.prompt.replace('Press E', 'Tap USE (B)'));

    if (d) this.player.toggleCrouch();
    if (c) this.player.jump();
    if (e) {
      this.player.toggleArmed();
      this.audio.ui();
    }
    if (f) {
      if (!this.player.armed) this.player.setArmed(true);
      const id = this.weapons.switchNext();
      this.player.setWeapon(id);
      this.audio.ui();
      this.setHint(`Equipped ${this.weapons.spec.name}`);
    }
    if (r) {
      if (this.weapons.startReload()) {
        this.audio.ui();
        this.setHint('Reloading\u2026');
      }
    }
    const armed = this.player.armed;
    const aiming = armed && (a || state.aHeld);
    this.player.setAiming(aiming);
    if (aiming) this.faceAimDirection();
    if (a) {
      if (!armed) {
        this.player.punch();
        this.faceAimDirection();
      } else if (this.weapons.isMelee) {
        if (this.player.meleeSwing()) this.audio.shot('melee');
      } else {
        this.fireWeapon(false);
      }
    } else if (armed && state.aHeld && this.weapons.spec.auto) {
      this.fireWeapon(false);
    }
    if (this.player.consumePunchImpact()) this.resolveMeleeImpact();

    // Leaving is prompt-driven inside InteriorSystem (B at the front door).
  }

  private updateInside(dt: number, a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean, r: boolean): void {
    const state = this.input.state;
    const sprint = !this.player.crouched && state.sprintHeld;
    this.player.update(dt, { x: state.moveX, y: state.moveY, sprint }, this.cameraCtl.yaw);
    const colliders = this.interiors.activeColliders;
    pushOutColliders(colliders, this.player.group.position, this.player.crouched ? 0.28 : 0.34);
    this.interiors.pushOutActors(this.player.group.position, this.player.crouched ? 0.28 : 0.34);
    this.player.group.position.y = this.interiorFloorHeight() + this.player.jumpOffset;

    if (d) this.player.toggleCrouch();
    if (c) this.player.jump();

    if (e) {
      this.player.toggleArmed();
      this.audio.ui();
    }

    if (f) {
      if (!this.player.armed) this.player.setArmed(true);
      const id = this.weapons.switchNext();
      this.player.setWeapon(id);
      this.audio.ui();
      this.setHint(`Equipped ${this.weapons.spec.name}`);
    }

    if (r) {
      if (this.weapons.startReload()) {
        this.audio.ui();
        this.setHint('Reloading\u2026');
      }
    }

    const armed = this.player.armed;
    const aiming = armed && (a || state.aHeld);
    this.player.setAiming(aiming);
    if (aiming) this.faceAimDirection();

    if (a) {
      if (!armed) {
        this.player.punch();
        this.faceAimDirection();
      } else if (this.weapons.isMelee) {
        if (this.player.meleeSwing()) this.audio.shot('melee');
      } else {
        this.fireWeapon(false);
      }
    } else if (armed && state.aHeld && this.weapons.spec.auto) {
      this.fireWeapon(false);
    }
    if (this.player.consumePunchImpact()) this.resolveMeleeImpact();

    this.currentInteriorPoint = this.findInteriorPoint();
    if (b) this.useInteriorPoint(this.currentInteriorPoint);
  }

  private updateDrive(dt: number, a: boolean, b: boolean, e: boolean, f: boolean, r: boolean): void {
    const car = this.activeVehicle;
    if (!car) {
      this.recoverOnFoot();
      return;
    }

    if (car.kind === 'plane' || car.kind === 'helicopter') {
      this.updateFlight(dt, a, b, e, f, r);
      return;
    }

    const isBike = isMotorcycle(car);
    if (car.access) {
      this.player.setRiding(isBike);
      this.player.rig.model.pose = isBike ? 'ride' : 'sit';
      if (isBike) this.player.ridePose(0);
    }

    const state = this.input.state;
    const fuel = car.fuel ?? car.maxFuel ?? 100;
    const gas = state.gasHeld && fuel > 0;
    if (state.gasHeld && fuel <= 0 && !this.fuelWarned) {
      this.fuelWarned = true;
      this.showToast('OUT OF FUEL');
      this.setHint('Engine stopped · walk to an National Fuel station or find another ride');
    }
    const fuelStartPosition = this.fuelStart.copy(car.group.position);
    // Dedicated REVERSE button, plus pulling the stick back while on the gas.
    const reverse = state.reverseHeld || (gas && state.moveY > 0.35);
    const steer = Math.abs(state.moveX) > 0.12 ? state.moveX : 0;
    const handbrake = state.dHeld || state.sprintHeld;

    // ── Nitro ───────────────────────────────────────────────────────────────
    // Smoothed input gives the boost a quick 0.2 s spool-up instead of a hard
    // on/off switch. A full tank now lasts about 2.4 s instead of 1 s, and
    // refills in ~13 s while cruising. It still locks for a quarter second
    // when empty so players cannot stutter the button.
    const nitroMax = car.nitroMax ?? 1;
    const nitroPool = car.nitro ?? nitroMax;
    this.nitroCooldown = Math.max(0, this.nitroCooldown - dt);
    const wantBoost =
      state.nitroHeld && gas && !reverse && !handbrake &&
      nitroPool > 0 && this.nitroCooldown <= 0 && !isBike;
    const boostRate = 5 * dt;
    this.nitroBoostInput = wantBoost
      ? Math.min(1, this.nitroBoostInput + boostRate)
      : Math.max(0, this.nitroBoostInput - boostRate);
    if (this.nitroBoostInput > 0.01) {
      car.nitro = Math.max(0, nitroPool - dt * 0.42 * this.nitroBoostInput);
      if ((car.nitro ?? 0) <= 0.001) this.nitroCooldown = 0.25;
    } else {
      car.nitro = Math.min(nitroMax, nitroPool + dt * 0.075);
    }

    const accel = (isBike ? 11.5 : car.maxSpeed && car.maxSpeed > CAR_MAX ? 12.5 : CAR_ACCEL)
      + 15 * this.nitroBoostInput;
    const maxSpeed = (car.maxSpeed ?? (isBike ? 26 : CAR_MAX)) + 12 * this.nitroBoostInput;
    const flames = car.group.userData.boostFlames as THREE.Group | undefined;
    if (flames) {
      flames.visible = this.nitroBoostInput > 0.05;
      if (flames.visible) {
        const flicker = 0.85 + Math.sin(this.elapsed * 42) * 0.15;
        flames.scale.set(1, 0.5 + this.nitroBoostInput * flicker, 1);
      }
    }

    if (reverse) this.carSpeed = Math.max(CAR_MAX_REVERSE, this.carSpeed - CAR_BRAKE * dt);
    else if (gas) this.carSpeed = Math.min(maxSpeed, this.carSpeed + accel * dt);
    else {
      const drag = (2.2 + Math.abs(this.carSpeed) * 0.06) * dt;
      this.carSpeed = Math.abs(this.carSpeed) <= drag ? 0 : this.carSpeed - Math.sign(this.carSpeed) * drag;
    }
    if (handbrake) {
      const brake = 16 * dt;
      this.carSpeed = Math.abs(this.carSpeed) <= brake ? 0 : this.carSpeed - Math.sign(this.carSpeed) * brake;
    }

    const speedFactor = clamp(Math.abs(this.carSpeed) / (isBike ? 4 : 7), 0.28, 1);
    const steerGain = handbrake ? 1.45 : 1;
    const dirSign = this.carSpeed >= 0 ? 1 : -1;
    this.carYaw -= steer * 2.1 * steerGain * speedFactor * dirSign * dt;

    if (Math.abs(steer) > 0.12) {
      const behind = this.carYaw + Math.PI;
      this.cameraCtl.yaw += wrapAngle(behind - this.cameraCtl.yaw) * (1 - Math.exp(-3.4 * dt));
    }

    const fwd = this.moveFwd.set(Math.sin(this.carYaw), 0, Math.cos(this.carYaw));
    car.group.position.addScaledVector(fwd, this.carSpeed * dt);
    car.group.rotation.y = this.carYaw;
    this.constrainCarToBridge(car);
    this.commitLakeBridgeEntry(car);

    const axis = roadAxisForYaw(this.carYaw);
    const carWater = this.city.waterAt(
      car.group.position.x,
      car.group.position.z,
      axis,
      car.group.position.y,
      this.vehicleRoadLayer(car)
    );
    if (carWater !== null) {
      car.group.position.y = carWater - 0.22;
      car.group.userData.roadLayer = 'ground';
      this.playerRoadLayer = 'ground';
      this.carSpeed *= Math.max(0, 1 - dt * 2.8);
      if (!this.waterWarned) {
        this.waterWarned = true;
        this.showToast('VEHICLE IN THE RIVER');
        this.setHint('Get out before it sinks \u2014 swim for the bank.');
      }
    } else {
      this.syncVehicleSurface(car, axis);
      this.waterWarned = false;
    }

    const steeringAngle = -steer * 0.52;
    const steeringEase = 1 - Math.exp(-14 * dt);
    for (const pivot of car.steerPivots) {
      pivot.rotation.y += (steeringAngle - pivot.rotation.y) * steeringEase;
    }
    for (const spinner of car.spinners) spinner.rotation.x += (this.carSpeed / car.wheelRadius) * dt;
    car.onFrame?.(dt, this.carSpeed, -steer);

    if (car.steeringWheel) car.steeringWheel.rotation.z = -steer * 1.2;
    if (isBike && car.access) {
      // Show the player's own body seated on the okada, not the generic rider.
      this.player.group.position.copy(this.vehicleLocalToWorld(car, car.access.seat));
      this.player.group.rotation.y = this.carYaw;
      this.player.group.visible = true;
      this.player.rig.model.driveSteer = steer;
      this.player.ridePose(steer);
      if (car.driver) car.driver.visible = false;
    } else if (car.driver) {
      // The player's own realistic character is in the driver's seat now.
      car.driver.visible = false;
    }

    this.resolveCarCollisions();
    if (!isBike && car.access) {
      // Re-sync seated position after car movement & collision so the body never lags or drags.
      this.player.group.position.copy(this.vehicleLocalToWorld(car, car.access.seat));
      const cushionY = car.access.seat.y > 0.05 ? car.access.seat.y : (car.driver?.position.y ?? 0.58);
      this.player.group.position.y = car.group.position.y + cushionY - (this.player.rig.model.hipHeight - 0.06);
      this.player.group.rotation.y = this.carYaw;
      this.player.group.visible = true;
      this.player.rig.model.driveSteer = steer;
      this.player.rig.model.pose = 'sit';
      this.player.rig.model.update(dt, 0);
    } else if (isBike && car.access) {
      this.player.group.position.copy(this.vehicleLocalToWorld(car, car.access.seat));
      this.player.group.rotation.y = this.carYaw;
    }
    if (gas || reverse) {
      const travelled = fuelStartPosition.distanceTo(car.group.position);
      car.fuel = Math.max(0, fuel - travelled * FUEL_USE_PER_METER);
      if (car.fuel <= 0 && !this.fuelWarned) {
        this.fuelWarned = true;
        this.showToast('OUT OF FUEL');
        this.setHint('Engine stopped · walk to an National Fuel station or find another ride');
      }
    }

    if (e) {
      this.player.toggleArmed();
      if (this.player.armed) this.player.setWeapon(this.weapons.current);
      this.audio.ui();
      this.setHint(this.player.armed ? `${this.weapons.spec.name} ready` : 'Weapon holstered');
    }

    if (f) {
      if (!this.player.armed) this.player.setArmed(true);
      const id = this.weapons.switchNext();
      this.player.setWeapon(id);
      this.audio.ui();
      this.setHint(`Equipped ${this.weapons.spec.name}`);
    }

    if (r) {
      if (this.weapons.startReload()) {
        this.audio.ui();
        this.setHint('Reloading\u2026');
      }
    }

    const canShoot = this.player.armed && !this.weapons.isMelee;
    if (canShoot && (a || (state.aHeld && this.weapons.spec.auto))) {
      this.fireWeapon(true);
    } else if (a && !canShoot) {
      this.setHint('Switch to a firearm for drive-by shooting');
    }

    if (b) {
      if (this.garageBayContains(car)) {
        if (this.garageServiceReady(car)) this.serviceVehicle(car);
        else this.setHint('Stop fully inside the garage before requesting service');
      } else if (this.fuelStationNearby(car)) {
        if (Math.abs(this.carSpeed) <= 1.4) this.openFuelService();
        else this.setHint('Stop at the filling station before refuelling');
      } else {
        this.beginExit();
      }
    }
  }

  private updateFlight(dt: number, a: boolean, b: boolean, _e: boolean, _f: boolean, _r: boolean): void {
    const aircraft = this.activeVehicle;
    if (!aircraft) {
      this.recoverOnFoot();
      return;
    }

    const state = this.input.state;
    const isChopper = aircraft.kind === 'helicopter';

    if (aircraft.pitch === undefined) aircraft.pitch = 0;
    if (aircraft.roll === undefined) aircraft.roll = 0;
    if (aircraft.yaw === undefined) aircraft.yaw = this.carYaw;
    if (aircraft.altitude === undefined) aircraft.altitude = 0;
    if (aircraft.verticalSpeed === undefined) aircraft.verticalSpeed = 0;
    if (aircraft.rotorSpeed === undefined) aircraft.rotorSpeed = 0;

    const gas = state.gasHeld;
    const reverse = state.reverseHeld;
    const steerX = Math.abs(state.moveX) > 0.12 ? state.moveX : 0;
    // The stick reports +1 when pushed down, so stick-up is negative.
    const stickY = Math.abs(state.moveY) > 0.12 ? state.moveY : 0;

    if (isChopper) {
      const climb = state.cPressed || state.cHeld || stickY < -0.35;
      const dive = state.dHeld || stickY > 0.35;
      // GAS is the throttle: hold it to spin the rotors faster AND climb.
      const targetRotorSpeed = gas ? 30 : (climb ? 26 : 8);
      aircraft.rotorSpeed += (targetRotorSpeed - aircraft.rotorSpeed) * Math.min(1.0, dt * 2.5);

      if (aircraft.rotors) {
        for (const rot of aircraft.rotors) rot.rotation.y += aircraft.rotorSpeed * dt;
      }
      if (aircraft.spinners) {
        for (const s of aircraft.spinners) s.rotation.x += aircraft.rotorSpeed * 1.5 * dt;
      }

      const liftPower = aircraft.rotorSpeed / 30;
      const hoverSpeed = 24;
      if (gas || (climb && !dive)) {
        // GAS or manual climb: gain altitude smoothly.
        aircraft.verticalSpeed += 14 * liftPower * dt;
      } else if (dive && !climb) {
        aircraft.verticalSpeed -= 14 * dt;
      } else {
        // Auto-hold altitude near hover: PD on rotor speed error.
        const hoverDiff = aircraft.rotorSpeed - hoverSpeed;
        const correction = hoverDiff * 0.45;
        aircraft.verticalSpeed += correction * dt;
        aircraft.verticalSpeed *= Math.max(0, 1 - dt * 2.8);
        aircraft.verticalSpeed = Math.max(-22, Math.min(22, aircraft.verticalSpeed));
      }

      // Stick up pitches the nose down and sends the chopper forward.
      const targetPitch = stickY * 0.45;
      const targetRoll = steerX * 0.45;
      aircraft.pitch += (targetPitch - aircraft.pitch) * Math.min(1.0, dt * 4.0);
      aircraft.roll += (targetRoll - aircraft.roll) * Math.min(1.0, dt * 4.0);

      // Positive pitch is nose-down, which should push the aircraft forward.
      const forwardAccel = aircraft.pitch * 28 * liftPower;
      this.carSpeed += (forwardAccel - this.carSpeed) * Math.min(1.0, dt * 2.0);
      this.carYaw -= steerX * 1.6 * dt;
    } else {
      const maxAirSpeed = aircraft.maxSpeed ?? 42;
      if (aircraft.propellers) {
        for (const p of aircraft.propellers) p.rotation.z += (Math.abs(this.carSpeed) + 14) * dt;
      }
      if (aircraft.spinners) {
        for (const s of aircraft.spinners) s.rotation.x += (this.carSpeed / aircraft.wheelRadius) * dt;
      }

      const grounded = (aircraft.altitude ?? 0) <= 0.05;

      // ---------------------------------------------------------------- throttle
      // GAS accelerates the aircraft. On the ground, it takes ~2.5 seconds of
      // rolling acceleration to reach takeoff speed before lifting off.
      if (gas) {
        const accel = grounded ? 10.5 : 13;
        this.carSpeed = Math.min(maxAirSpeed, this.carSpeed + accel * dt);
      } else if (reverse) {
        this.carSpeed = Math.max(0, this.carSpeed - 16 * dt);
      } else if (grounded) {
        const rolling = (2.4 + this.carSpeed * 0.08) * dt;
        this.carSpeed = Math.max(0, this.carSpeed - rolling);
      } else {
        this.carSpeed += (maxAirSpeed * 0.4 - this.carSpeed) * Math.min(1, dt * 0.45);
      }

      const airspeed = Math.max(0, this.carSpeed);
      const speedRatio = Math.min(1.25, airspeed / maxAirSpeed);

      // Takeoff requirement: Must build up speed on the runway (~2.5 sec of GAS)
      // reaching at least 55% of max air speed before aerodynamic lift begins.
      const takeoffSpeed = maxAirSpeed * 0.55;
      const canTakeoff = airspeed >= takeoffSpeed || !grounded;

      // Wheels fold away on the takeoff roll, just before the nose lifts. Once
      // retracted they stay up until the aircraft is back on the ground and
      // slow, so a bump during landing does not make the gear flicker.
      const gearWasUp = (aircraft.gearRetract ?? 0) > 0.2;
      const wantsGearUp =
        !grounded ||
        airspeed >= takeoffSpeed * 0.75 ||
        (gearWasUp && airspeed >= takeoffSpeed * 0.45);
      updateLandingGear(aircraft, dt, wantsGearUp ? 1 : 0);

      // ------------------------------------------------------------------- pitch
      // THRUST only accelerates. Altitude changes only when the pilot asks for
      // it: CLIMB/DIVE buttons or stick up/down. Release and the nose levels.
      // There is deliberately no hidden "gas also climbs" assist.
      let pitchCmd = -stickY;
      if (state.cHeld || state.cPressed) pitchCmd = 1;
      if (state.dHeld) pitchCmd = -1;
      const pitchAuthority = 1.5 * (0.35 + 0.65 * Math.min(1, speedRatio));
      if (Math.abs(pitchCmd) > 0.1 && canTakeoff) {
        aircraft.pitch -= pitchCmd * pitchAuthority * dt;
      } else {
        aircraft.pitch += (0 - aircraft.pitch) * Math.min(1, dt * 2.6);
      }
      // Nose-up 32 degrees, nose-down 34 degrees. On the ground the nose is not
      // allowed to dig into the tarmac.
      aircraft.pitch = clamp(aircraft.pitch, -0.56, grounded ? 0.06 : 0.6);

      // -------------------------------------------------------------------- roll
      // Right stick banks right (positive roll in the model's convention) and
      // the bank is what turns the aircraft, so steering feels like flying
      // rather than sliding.
      const targetRoll = steerX * 0.72;
      aircraft.roll += (targetRoll - aircraft.roll) * (1 - Math.exp(-6 * dt));

      // Bank turns the nose: a right bank (positive roll) decreases yaw.
      const bankTurn = -Math.sin(aircraft.roll) * 1.35;
      this.carYaw += bankTurn * clamp(speedRatio, 0.25, 1) * dt;
      if (grounded) {
        // Nose-wheel steering while taxiing.
        this.carYaw -= steerX * 1.5 * Math.min(1, airspeed / 8) * dt;
      }

      // ---------------------------------------------------------------- altitude
      // Nose attitude and airspeed make the climb. There is no magic lift when
      // pointing up at taxi speed: below roughly 42% of top speed the wing gives
      // up and the aircraft sinks, which is what makes the throttle matter.
      const climbFromPitch = -Math.sin(aircraft.pitch) * airspeed * 0.85;
      const stallSink = -Math.max(0, 0.42 - speedRatio) * 25;
      let targetVs = clamp(climbFromPitch + stallSink, -34, 24);

      // On the ground below takeoff speed, stay grounded rolling along runway
      if (grounded && !canTakeoff) {
        targetVs = 0;
      }

      aircraft.verticalSpeed += (targetVs - aircraft.verticalSpeed) * Math.min(1, dt * 3.2);

      // Climbing costs speed, diving buys it back.
      this.carSpeed = clamp(
        this.carSpeed + Math.sin(aircraft.pitch) * 7 * dt,
        0,
        maxAirSpeed
      );

      // Forward travel follows the nose, so a climb also slows the ground track.
      const hSpeed = airspeed * Math.cos(aircraft.pitch);
      const fwd = this.moveFwd.set(Math.sin(this.carYaw), 0, Math.cos(this.carYaw));
      aircraft.group.position.addScaledVector(fwd, hSpeed * dt);
    }

    if (isChopper) {
      const fwd = this.moveFwd.set(Math.sin(this.carYaw), 0, Math.cos(this.carYaw));
      aircraft.group.position.addScaledVector(fwd, this.carSpeed * dt);
    } else if (a) {
      this.launchFlare(aircraft);
    }

    aircraft.altitude = Math.max(0, aircraft.altitude + aircraft.verticalSpeed * dt);
    const groundY = this.city.groundHeightAt(aircraft.group.position.x, aircraft.group.position.z);

    if (aircraft.altitude <= 0.05) {
      // Only pin to the ground when the aircraft is not trying to climb. Zeroing
      // the vertical speed unconditionally here also killed takeoff: every frame
      // reset it before it could lift the wheels off.
      if (aircraft.verticalSpeed > 0) {
        aircraft.group.position.y = groundY + aircraft.altitude;
      } else {
        aircraft.altitude = 0;
        aircraft.verticalSpeed = 0;
        aircraft.group.position.y = groundY;
      }
    } else {
      aircraft.group.position.y = groundY + aircraft.altitude;
    }

    const euler = this.eulerScratch.set(aircraft.pitch, this.carYaw, aircraft.roll, 'YXZ');
    aircraft.group.quaternion.setFromEuler(euler);

    if (aircraft.access) {
      this.player.group.position.copy(this.vehicleLocalToWorld(aircraft, aircraft.access.seat));
      this.player.group.quaternion.copy(aircraft.group.quaternion);
      this.player.group.visible = false;
      if (aircraft.driver) aircraft.driver.visible = true;
    }

    const currentKmh = Math.round(Math.abs(this.carSpeed) * 3.6);
    const currentAlt = Math.round(aircraft.altitude);
    const gearStatus = (aircraft.gearRetract ?? 0) > 0.9 ? 'GEAR UP' : 'GEAR DOWN';
    const chuteStatus = this.chutes > 0 ? `PARACHUTE x${this.chutes}` : 'NO PARACHUTE';
    this.setHint(
      `✈️ AIRSPEED: ${currentKmh} KM/H  |  ALTITUDE: ${currentAlt} M  |  ${gearStatus}  |  ${chuteStatus}`
    );

    if (b) {
      // In the air, EXIT turns into a bail-out: the player jumps and the plane
      // flies on without them. On the ground it is the normal walk-out.
      if ((aircraft.altitude ?? 0) > 3.5) this.beginBailOut();
      else this.beginExit();
    }
  }

  private garageBayContains(vehicle: VehicleRig | null): boolean {
    if (!vehicle) return false;
    const garage = this.city.sites.find((site) => site.kind === 'garage');
    if (!garage) return false;
    const inward = (vehicle.group.position.x - garage.entranceX) * garage.side;
    return inward >= 2.4 && inward <= 10.5 && Math.abs(vehicle.group.position.z - garage.z) <= 2.3;
  }

  private garageServiceReady(vehicle: VehicleRig | null): boolean {
    return this.garageBayContains(vehicle) && Math.abs(this.carSpeed) <= 1.4;
  }

  private fuelStationNearby(vehicle: VehicleRig | null): boolean {
    if (!vehicle) return false;
    return this.city.sites.some(
      (site) => {
        if (site.kind !== 'fuel') return false;
        const pump = fuelPumpApproach(site);
        return Math.hypot(
          vehicle.group.position.x - pump.x,
          vehicle.group.position.z - pump.z
        ) <= 5.5;
      }
    );
  }

  private fuelStationApproaching(vehicle: VehicleRig | null): boolean {
    if (!vehicle) return false;
    return this.city.sites.some(
      (site) => {
        if (site.kind !== 'fuel') return false;
        const pump = fuelPumpApproach(site);
        return Math.hypot(
          vehicle.group.position.x - pump.x,
          vehicle.group.position.z - pump.z
        ) <= 16;
      }
    );
  }

  private openFuelService(): void {
    const vehicle = this.activeVehicle;
    if (!vehicle) return;
    const capacity = vehicle.maxFuel ?? 100;
    const fuel = clamp(vehicle.fuel ?? capacity, 0, capacity);
    const missing = Math.ceil(capacity - fuel);
    if (missing <= 0) {
      this.setHint('Tank is already full');
      return;
    }
    const affordable = Math.min(missing, this.affordableFuelLitres());
    const options: DialogueOption[] = [];
    if (affordable > 0) {
      const price = this.fuelCost(affordable);
      options.push({
        label: affordable === missing
          ? `FILL TANK · ₦${price.toLocaleString('en-NG')}`
          : `BUY ${affordable} L · ₦${price.toLocaleString('en-NG')}`,
        action: () => this.purchaseFuel(vehicle, affordable)
      });
    }
    const topUp = Math.min(25, missing);
    if (topUp > 0 && topUp < affordable) {
      const price = this.fuelCost(topUp);
      options.push({
        label: `ADD ${topUp} L · ₦${price.toLocaleString('en-NG')}`,
        action: () => this.purchaseFuel(vehicle, topUp)
      });
    }
    if (options.length === 0) {
      this.setHint(`Fuel costs ₦${this.fuelPriceLabel()} per litre · earn more cash to refuel`);
      return;
    }
    options.push({ label: 'LEAVE', action: () => this.closeDialogue() });
    this.showDialogue(
      'National Fuel Station',
      `Fuel: ${Math.floor(fuel)} / ${capacity} L\nPrice: ₦${this.fuelPriceLabel()} per litre\nChoose a fill amount.`,
      options
    );
  }

  private purchaseFuel(vehicle: VehicleRig, requestedAmount: number): void {
    const capacity = vehicle.maxFuel ?? 100;
    const current = clamp(vehicle.fuel ?? capacity, 0, capacity);
    const affordable = this.affordableFuelLitres();
    const amount = Math.min(
      Math.max(0, requestedAmount),
      Math.ceil(capacity - current),
      affordable
    );
    if (amount <= 0) {
      this.setHint('Not enough cash to buy fuel');
      return;
    }
    const price = this.fuelCost(amount);
    if (!this.spend(price)) return;
    vehicle.fuel = Math.min(capacity, current + amount);
    this.fuelWarned = false;
    this.saveProgress();
    this.audio.pickup();
    this.showToast(`FUEL ADDED · ${amount} L`);
    this.closeDialogue();
  }

  private buyJerrycan(vehicle: VehicleRig): void {
    const capacity = vehicle.maxFuel ?? 100;
    const current = clamp(vehicle.fuel ?? capacity, 0, capacity);
    const amount = Math.min(20, capacity - current);
    if (amount <= 0) {
      this.setHint('That vehicle already has a full tank');
      return;
    }
    const price = this.fuelCost(amount);
    this.showDialogue(
      'National Fuel Station',
      `Jerrycan: ${amount} L\nPrice: \u20a6${price.toLocaleString('en-NG')}\n\nRefill the nearby vehicle?`,
      [
        {
          label: `BUY JERRYCAN \u00b7 \u20a6${price.toLocaleString('en-NG')}`,
          action: () => {
            if (!this.spend(price)) return;
            vehicle.fuel = current + amount;
            this.fuelWarned = false;
            this.saveProgress();
            this.audio.pickup();
            this.showToast(`JERRYCAN ADDED \u00b7 ${amount} L`);
            this.closeDialogue();
          }
        },
        { label: 'LEAVE', action: () => this.closeDialogue() }
      ]
    );
  }

  private garageEntranceNear(vehicle: VehicleRig | null): boolean {
    if (!vehicle) return false;
    const garage = this.city.sites.find((site) => site.kind === 'garage');
    return Boolean(
      garage &&
      Math.hypot(
        vehicle.group.position.x - garage.entranceX,
        vehicle.group.position.z - garage.entranceZ
      ) <= 16
    );
  }

  private updateGarageEntrance(): void {
    const garage = this.city.sites.find((site) => site.kind === 'garage');
    if (!garage) return;
    const position = this.mode === 'drive' && this.activeVehicle
      ? this.activeVehicle.group.position
      : this.player.group.position;
    const distance = Math.hypot(position.x - garage.entranceX, position.z - garage.entranceZ);
    const approachRange = this.mode === 'drive' ? 16 : 8;
    this.interiors.setEntranceOpen(garage.id, distance <= approachRange);
  }

  private serviceVehicle(vehicle: VehicleRig): void {
    this.ensureVehicleHealth(vehicle);
    const maxHealth = vehicle.maxHealth ?? this.vehicleHealthCap(vehicle);
    if ((vehicle.health ?? maxHealth) >= maxHealth && !vehicle.burning && !vehicle.wrecked) {
      this.setHint('Your vehicle is already in good condition');
      return;
    }
    const repairCost = this.repairPrice();
    if (!this.spend(repairCost)) return;
    vehicle.health = maxHealth;
    vehicle.burning = 0;
    vehicle.wrecked = false;
    const fire = vehicle.group.userData.fire as THREE.Group | undefined;
    if (fire) fire.visible = false;
    const smoke = vehicle.group.userData.smoke as THREE.Object3D | undefined;
    if (smoke) smoke.visible = false;
    const wreckSmoke = vehicle.group.userData.wreckSmoke as THREE.Object3D | undefined;
    if (wreckSmoke) wreckSmoke.visible = false;
    this.audio.pickup();
    this.showToast('GARAGE SERVICE COMPLETE · VEHICLE REPAIRED');
    this.setHint(`Vehicle repaired · ₦${repairCost} paid`);
  }

  private beginEnter(vehicle: VehicleRig): void {
    const access = vehicle.access;
    if (!access) {
      this.setHint('This vehicle cannot be entered');
      return;
    }
    if (!this.player.onGround) {
      this.setHint('Land before entering');
      return;
    }
    if (this.vehicleDistance(vehicle) > access.interactionRange + 0.35) {
      this.setHint(`Move closer to the ${access.label.toLowerCase()} to enter`);
      return;
    }

    const hijack = this.traffic.contains(vehicle);
    vehicle.maxFuel ??= 100;
    vehicle.fuel ??= vehicle.maxFuel;
    this.fuelWarned = false;
    if (!this.drivableVehicles.includes(vehicle)) {
      if (hijack) {
        this.traffic.halt(vehicle);
        this.pedestrians.ejectDriver(vehicle.group.position, vehicle.group.rotation.y);
        this.showToast('DRIVER THROWN OUT \u00b7 CAR HIJACKED');
      }
      if (this.traffic.takeVehicle(vehicle)) {
        this.drivableVehicles.push(vehicle);
      } else {
        this.setHint('This vehicle is not available');
        return;
      }
    }
    this.ensureVehicleHealth(vehicle);
    if (vehicle.wrecked) {
      this.setHint('This vehicle is wrecked');
      return;
    }

    this.activeVehicle = vehicle;
    this.clearPassengerState();
    this.playerRoadLayer = inferRoadLayer(
      vehicle.group.position.x,
      vehicle.group.position.z,
      vehicle.group.position.y,
      vehicle.group.userData.roadLayer as RoadLayer | undefined
    );
    vehicle.group.userData.roadLayer = this.playerRoadLayer;
    this.mode = 'entering';
    this.player.setRiding(false);
    this.currentInteraction = null;
    this.seqTimer = 0;
    this.seqPath = this.buildEntryPath(vehicle, access.entry);
    this.seqWalkDistance = 0;
    for (let i = 1; i < this.seqPath.length; i += 1) {
      this.seqWalkDistance += this.seqPath[i].distanceTo(this.seqPath[i - 1]);
    }
    this.seqDoor.copy(this.vehicleLocalToWorld(vehicle, access.entry));
    this.seqSeat.copy(this.vehicleLocalToWorld(vehicle, access.seat));
    this.player.resetActions();
    this.input.reset();
    this.resetActionTracking();
    this.carSpeed = 0;
    this.carYaw = vehicle.group.rotation.y;
    const isBike = isMotorcycle(vehicle);
    this.cameraCtl.distance = isBike ? 2.2 : 5.4;
    this.cameraCtl.pitch = isBike ? 0.16 : 0.22;
    this.cameraCtl.yaw = this.carYaw + Math.PI;
    setVehicleCrewVisible(
      vehicle,
      true,
      (vehicle.group.userData.passengers as THREE.Group[] | undefined)?.length ?? 0
    );
    vehicle.doorOpen = Boolean(vehicle.doorPivot);
    this.audio.door();
    this.setHint(
      `${hijack ? 'Hijacking' : 'Entering'} the ${access.label.toLowerCase()}\u2026`
    );
    // Before take-off, make it obvious whether a chute is in the bag.
    if (vehicle.kind === 'plane' || vehicle.kind === 'helicopter') {
      if (this.chutes > 0) this.showToast(`PARACHUTE READY \u00b7 ${this.chutes} IN THE BAG`);
      else this.showToast('NO PARACHUTE \u00b7 GRAB ONE FROM THE RED RACK');
    }
  }

  private beginExit(): void {
    const vehicle = this.activeVehicle;
    if (!vehicle) return;
    if (Math.abs(this.carSpeed) > 2.5) {
      this.setHint('Slow down before exiting');
      return;
    }
    const safe = this.findExitPosition(vehicle);
    if (!safe) {
      this.setHint('No safe space to get out here');
      return;
    }
    this.exitTarget.copy(safe);
    this.mode = 'exiting';
    this.player.setRiding(false);
    this.currentInteraction = null;
    this.seqTimer = 0;
    this.carSpeed = 0;
    this.player.resetActions();
    this.input.reset();
    this.resetActionTracking();
    vehicle.doorOpen = Boolean(vehicle.doorPivot);
    this.audio.door();
    this.setHint(`Getting out of the ${vehicle.access?.label.toLowerCase() ?? 'vehicle'}\u2026`);
  }

  // ---------------------------------------------------------------- bail out
  // Pressing EXIT while the aircraft is actually flying throws the player out
  // instead of teleporting them to the tarmac. The aircraft carries on,
  // pilotless, while the player freefalls and can open a parachute.
  private beginBailOut(): void {
    const aircraft = this.activeVehicle;
    if (!aircraft) return;
    const altitude = aircraft.altitude ?? 0;
    if (altitude < 3.5) {
      this.beginExit();
      return;
    }

    const seat = aircraft.access?.seat ?? new THREE.Vector3(0, 2, 0);
    const exit = this.vehicleLocalToWorld(aircraft, seat);
    this.player.group.position.copy(exit);
    this.player.group.position.y += 0.9;
    this.player.group.rotation.set(0, this.carYaw, 0);
    this.player.yaw = this.carYaw;
    this.player.velocity.set(0, 0, 0);
    this.player.group.visible = true;
    this.player.setRiding(true);
    this.player.setAiming(false);

    // Hand the aircraft over to the "ghost pilot": it keeps its speed and
    // heading, slowly levels out and eventually settles back onto the ground.
    this.pilotlessAircraft.push({
      vehicle: aircraft,
      speed: Math.max(10, Math.abs(this.carSpeed)),
      altitude,
      verticalSpeed: Math.max(-2, Math.min(2, aircraft.verticalSpeed ?? 0)),
      pitch: aircraft.pitch ?? 0,
      roll: aircraft.roll ?? 0,
      yaw: this.carYaw
    });
    if (aircraft.driver) aircraft.driver.visible = false;
    aircraft.doorOpen = false;
    this.activeVehicle = null;

    this.fall = {
      deployed: false,
      verticalSpeed: -1.5,
      forwardSpeed: Math.max(7, Math.abs(this.carSpeed) * 0.5),
      heading: this.carYaw,
      chuteT: 0,
      sway: 0
    };
    this.mode = 'falling';
    this.carSpeed = 0;
    this.cameraCtl.yaw = this.carYaw + Math.PI;
    this.cameraCtl.pitch = 0.2;
    this.cameraCtl.distance = 7.5;
    this.input.reset();
    this.resetActionTracking();
    this.audio.door();
    this.audio.siren(false);
    if (this.chutes > 0) {
      this.showToast('BAILED OUT \u00b7 TAP CHUTE TO OPEN THE PARACHUTE');
      this.setHint('Freefall \u2014 tap CHUTE for the parachute.');
    } else {
      this.showToast('BAILED OUT WITHOUT A PARACHUTE!');
      this.setHint('No parachute. You are not going to survive this.');
    }
  }

  private updateFalling(dt: number, b: boolean, _e: boolean): void {
    const fall = this.fall;
    if (!fall) {
      this.recoverOnFoot();
      return;
    }
    if (b) this.deployParachute();

    const state = this.input.state;
    const steer = Math.abs(state.moveX) > 0.12 ? state.moveX : 0;
    const tilt = Math.abs(state.moveY) > 0.12 ? state.moveY : 0;

    if (fall.deployed) {
      // Canopy flight: a slow, floaty descent that can be steered, exactly the
      // Open-world-style glide. Pulling the stick down dives a little faster.
      fall.verticalSpeed += ((-4.2 - tilt * 1.6) - fall.verticalSpeed) * Math.min(1, dt * 1.6);
      fall.forwardSpeed += ((9 + tilt * 2.5) - fall.forwardSpeed) * Math.min(1, dt * 0.9);
      fall.heading -= steer * 0.9 * dt;
    } else {
      // Freefall: gravity builds to terminal velocity while the jump's forward
      // momentum bleeds away.
      fall.verticalSpeed = Math.max(-56, fall.verticalSpeed - 26 * dt);
      fall.forwardSpeed = Math.max(3.5, fall.forwardSpeed * (1 - dt * 0.12));
      fall.heading -= steer * 0.45 * dt;
    }

    const position = this.player.group.position;
    position.x += Math.sin(fall.heading) * fall.forwardSpeed * dt;
    position.z += Math.cos(fall.heading) * fall.forwardSpeed * dt;
    position.y += fall.verticalSpeed * dt;

    // Keep the player inside the map while airborne.
    position.x = clamp(position.x, this.city.worldMinX + 30, this.city.worldMaxX - 30);
    position.z = clamp(position.z, this.city.worldMinZ + 30, this.city.worldMaxZ - 30);

    this.player.yaw = fall.heading;
    this.player.group.rotation.y = fall.heading;

    const chute = this.parachuteMesh;
    if (fall.deployed) {
      fall.chuteT = Math.min(1, fall.chuteT + dt * 3.2);
      fall.sway += dt * 2.1;
      this.player.canopyPose(steer);
      if (chute) {
        chute.visible = true;
        const open = 0.5 + 0.5 * easeOut(fall.chuteT);
        chute.scale.setScalar(open);
        chute.rotation.z = Math.sin(fall.sway) * 0.07;
        chute.rotation.x = Math.sin(fall.sway * 0.73) * 0.05;
      }
      this.player.group.rotation.z = Math.sin(fall.sway * 0.9) * 0.03;
    } else {
      this.player.freefallPose(this.elapsed);
      this.player.group.rotation.z = 0;
    }

    const groundY = this.city.groundHeightAt(position.x, position.z);
    const axis = roadAxisForYaw(this.player.yaw);
    const waterY = this.city.waterAt(position.x, position.z, axis, position.y);
    // A bridge deck can sit above the water, so land on whichever surface is
    // actually higher instead of dropping through the bridge into the river.
    const surfaceY = waterY !== null ? Math.max(groundY, waterY) : groundY;
    const overWater = waterY !== null && waterY >= groundY;
    const altitude = Math.max(0, Math.round(position.y - surfaceY));

    if (position.y <= surfaceY + 0.1) {
      if (fall.deployed) this.landFromFall(surfaceY);
      else {
        this.die(
          overWater
            ? 'HIT THE RIVER WITHOUT A PARACHUTE'
            : 'FELL FROM THE SKY WITHOUT A PARACHUTE'
        );
      }
      return;
    }

    if (fall.deployed) {
      this.setHint(
        `\ud83e\udd82 CANOPY \u00b7 ${altitude} M \u00b7 STICK TO STEER \u00b7 ${this.chutes} SPARE`
      );
    } else {
      this.setHint(
        `FREEFALL \u00b7 ${altitude} M \u00b7 ${this.chutes > 0 ? 'TAP THE CHUTE BUTTON' : 'NO CHUTE'}`
      );
    }
  }

  private deployParachute(): void {
    const fall = this.fall;
    if (!fall || fall.deployed) return;
    if (this.chutes <= 0) {
      this.setHint('No parachute left \u2014 you are going in hard');
      this.showToast('NO PARACHUTE');
      return;
    }
    this.chutes -= 1;
    fall.deployed = true;
    fall.chuteT = 0;
    fall.verticalSpeed = Math.max(-7, fall.verticalSpeed * 0.2);
    const chute = this.ensureParachuteMesh();
    chute.visible = true;
    chute.scale.setScalar(0.5);
    this.audio.ui();
    this.showToast('PARACHUTE OPEN');
    this.setHint('Chute open \u2014 steer with the stick, the landing is soft.');
  }

  private ensureParachuteMesh(): THREE.Group {
    if (this.parachuteMesh) return this.parachuteMesh;
    const group = new THREE.Group();
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xe0452c,
      roughness: 0.78,
      side: THREE.DoubleSide
    });
    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf2f0e6,
      roughness: 0.8,
      side: THREE.DoubleSide
    });
    const canopy = new THREE.Mesh(
      new THREE.SphereGeometry(2.35, 20, 9, 0, Math.PI * 2, 0, Math.PI / 2),
      canopyMat
    );
    canopy.scale.set(1, 0.52, 1);
    canopy.position.y = 4.9;
    group.add(canopy);
    // White gores so the canopy reads as fabric instead of an orange bowl.
    for (let i = 0; i < 4; i += 1) {
      const gore = new THREE.Mesh(
        new THREE.SphereGeometry(
          2.36,
          5,
          9,
          (i / 4) * Math.PI * 2,
          Math.PI * 0.13,
          0,
          Math.PI / 2
        ),
        whiteMat
      );
      gore.scale.set(1, 0.52, 1);
      gore.position.y = 4.9;
      group.add(gore);
    }
    // Suspension lines from the canopy rim to the shoulders.
    const points: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const angle = (i / 10) * Math.PI * 2;
      points.push(Math.cos(angle) * 2.25, 4.9, Math.sin(angle) * 2.25, 0, 1.35, 0);
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    group.add(new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: 0x2a2c2e })));
    group.visible = false;
    this.player.group.add(group);
    this.parachuteMesh = group;
    return group;
  }

  private landFromFall(surfaceY: number): void {
    const position = this.player.group.position;
    position.y = surfaceY;
    this.player.group.rotation.z = 0;
    this.player.setRiding(false);
    this.player.resetActions();
    this.player.velocity.set(0, 0, 0);
    this.fall = null;
    this.mode = 'foot';
    this.clearPassengerState();
    if (this.parachuteMesh) this.parachuteMesh.visible = false;
    this.cameraCtl.distance = 5.4;
    this.cameraCtl.pitch = 0.2;
    this.entryCooldown = 0.6;
    this.input.reset();
    this.resetActionTracking();
    this.showToast('SAFE LANDING \u00b7 PARACHUTE STOWED');
    this.setHint('Touchdown. Walk to a vehicle or go and find another plane.');
  }

  private updatePilotlessAircraft(dt: number): void {
    for (let i = this.pilotlessAircraft.length - 1; i >= 0; i -= 1) {
      const ghost = this.pilotlessAircraft[i];
      const vehicle = ghost.vehicle;
      const position = vehicle.group.position;
      ghost.speed = Math.max(8, ghost.speed - 2.4 * dt);
      const fwd = this.moveFwd.set(Math.sin(ghost.yaw), 0, Math.cos(ghost.yaw));
      position.addScaledVector(fwd, ghost.speed * dt);

      // The empty aircraft is out of trim. The nose drops, one wing falls and
      // it dives at the ground instead of cruising on like an invisible pilot
      // is still holding the stick.
      ghost.pitch += (0.62 - ghost.pitch) * Math.min(1, dt * 1.3);
      ghost.roll += (-0.55 - ghost.roll) * Math.min(1, dt * 0.9);
      ghost.yaw -= 0.32 * dt;
      ghost.verticalSpeed += (-28 - ghost.verticalSpeed) * Math.min(1, dt * 1.6);
      ghost.altitude = Math.max(0, ghost.altitude + ghost.verticalSpeed * dt);

      // Keep the rotors/propellers turning so the empty aircraft still reads
      // as a live machine instead of a floating prop.
      if (vehicle.rotors) {
        for (const rotor of vehicle.rotors) rotor.rotation.y += 24 * dt;
      }
      if (vehicle.propellers) {
        for (const propeller of vehicle.propellers) propeller.rotation.z += 32 * dt;
      }

      const groundY = this.city.groundHeightAt(position.x, position.z);
      position.y = groundY + ghost.altitude;
      vehicle.altitude = ghost.altitude;
      vehicle.verticalSpeed = ghost.verticalSpeed;
      vehicle.pitch = ghost.pitch;
      vehicle.roll = ghost.roll;
      const euler = this.eulerScratch.set(ghost.pitch, ghost.yaw, ghost.roll, 'YXZ');
      vehicle.group.quaternion.setFromEuler(euler);

      const outside =
        position.x < this.city.worldMinX - 120 ||
        position.x > this.city.worldMaxX + 120 ||
        position.z < this.city.worldMinZ - 120 ||
        position.z > this.city.worldMaxZ + 120;
      if (ghost.altitude <= 0.05 && ghost.verticalSpeed <= 0) {
        position.y = groundY;
        this.crashPilotlessAircraft(vehicle, position);
        this.pilotlessAircraft.splice(i, 1);
      } else if (outside) {
        this.drivableVehicles = this.drivableVehicles.filter((v) => v !== vehicle);
        this.scene.remove(vehicle.group);
        this.pilotlessAircraft.splice(i, 1);
      }
    }
  }

  private crashPilotlessAircraft(vehicle: VehicleRig, position: THREE.Vector3): void {
    this.spawnExplosion(position);
    this.spawnExplosion(position.clone().add(new THREE.Vector3(2.6, 0, -1.8)));
    this.drivableVehicles = this.drivableVehicles.filter((v) => v !== vehicle);
    this.scene.remove(vehicle.group);

    const distance = this.player.group.position.distanceTo(position);
    if (distance < 22) {
      this.damagePlayer(clamp(140 * (1 - distance / 22), 15, 140));
    }
    if (distance < 220) {
      this.showToast('AIRCRAFT DOWN');
      this.setHint('The pilotless aircraft hit the ground and exploded.');
    }
  }

  private spawnAirportAircraft(bay: AirportAircraftSpawn): VehicleRig {
    const vehicle =
      bay.kind === 'jet'
        ? createShamalJet(bay.color)
        : bay.kind === 'chopper'
          ? createMaverickHelicopter(bay.color)
          : createStuntPlane(bay.color);
    vehicle.group.position.set(bay.x, 0.1, bay.z);
    vehicle.group.rotation.y = bay.yaw;
    ensureRigHealth(vehicle);
    vehicle.group.userData.saveId = bay.saveId;
    setLandingGear(vehicle, 0);
    if (vehicle.driver) vehicle.driver.visible = false;
    this.scene.add(vehicle.group);
    this.drivableVehicles.push(vehicle);
    bay.vehicle = vehicle;
    bay.respawn = 0;
    return vehicle;
  }

  /**
   * Keep the airport bays stocked. A bay empties when its aircraft leaves the
   * apron (even if the player is still flying it), is wrecked, or disappears
   * in an explosion, and a replacement is rolled out shortly afterwards.
   */
  private updateAirportAircraft(dt: number): void {
    for (const bay of this.airportAircraft) {
      if (bay.vehicle) {
        const vehicle = bay.vehicle;
        const removed = !this.drivableVehicles.includes(vehicle);
        const distance = Math.hypot(
          vehicle.group.position.x - bay.x,
          vehicle.group.position.z - bay.z
        );
        if (removed || vehicle.wrecked) {
          bay.vehicle = null;
          bay.respawn = 3.5;
        } else if (distance > 45) {
          // Let the player keep flying the aircraft they took while a fresh
          // one is prepared back at the field.
          bay.vehicle = null;
          bay.respawn = 9;
        }
        continue;
      }
      bay.respawn -= dt;
      if (bay.respawn <= 0) this.spawnAirportAircraft(bay);
    }
  }

  private updateChutePickups(dt: number): void {
    const position = this.player.group.position;
    for (const pickup of this.chutePickups) {
      if (pickup.taken) {
        pickup.respawn -= dt;
        if (pickup.respawn <= 0) {
          pickup.taken = false;
          pickup.group.visible = true;
        }
        continue;
      }
      pickup.group.position.y =
        this.city.groundHeightAt(pickup.x, pickup.z) + Math.sin(this.elapsed * 1.6 + pickup.x) * 0.04;
      if (this.mode !== 'foot' || this.dead || this.inside) continue;
      if (Math.hypot(position.x - pickup.x, position.z - pickup.z) > 2.7) continue;
      pickup.taken = true;
      pickup.group.visible = false;
      pickup.respawn = 30;
      this.chutes = Math.min(5, this.chutes + 1);
      this.audio.ui();
      this.showToast(`PARACHUTE PACKED \u00b7 ${this.chutes} IN THE BAG`);
      this.setHint('Press CHUTE in the air to open the parachute.');
    }
  }

  private createChutePickup(x: number, z: number): ChutePickup {
    const group = new THREE.Group();
    const y = this.city.groundHeightAt(x, z);
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x3a3f45,
      roughness: 0.82,
      metalness: 0.25
    });
    const packMat = new THREE.MeshStandardMaterial({ color: 0xd9452a, roughness: 0.7 });
    const strapMat = new THREE.MeshStandardMaterial({ color: 0xf0f2f4, roughness: 0.75 });

    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.25, 0.09), frameMat);
      post.position.set(side * 0.66, 0.62, 0);
      group.add(post);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.09, 0.09), frameMat);
    rail.position.set(0, 1.24, 0);
    group.add(rail);
    for (const offset of [-0.37, 0.37]) {
      const pack = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.34), packMat);
      pack.position.set(offset, 0.98, 0);
      pack.rotation.y = offset > 0 ? 0.16 : -0.16;
      group.add(pack);
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.1, 0.36), strapMat);
      strap.position.set(offset, 1.1, 0);
      strap.rotation.y = pack.rotation.y;
      group.add(strap);
    }
    // Soft beacon so the rack is easy to spot across the apron.
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.7, 3.2, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xff8a4a,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    beacon.position.y = 1.6;
    group.add(beacon);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.15, 22),
      new THREE.MeshBasicMaterial({
        color: 0xff9a5a,
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.04;
    group.add(ring);

    group.position.set(x, y, z);
    this.scene.add(group);
    return { group, x, z, taken: false, respawn: 0 };
  }

  private updateSequence(dt: number): void {
    const vehicle = this.activeVehicle;
    if (!vehicle) {
      this.recoverOnFoot();
      return;
    }

    this.seqTimer += dt;
    const door = vehicle.doorPivot;
    const t = this.seqTimer;

    if (this.mode === 'entering') {
      const doorT = clamp(t / 0.35, 0, 1);
      if (door) door.rotation.y = easeOut(doorT) * -1.15;

      const walkT = clamp((t - 0.12) / 0.55, 0, 1);
      const seatT = clamp((t - 0.67) / 0.19, 0, 1);
      if (t < 0.88) {
        if (walkT < 1) {
          this.player.group.position.copy(this.sampleEntryPath(easeInOut(walkT)));
        } else {
          this.player.group.position.lerpVectors(this.seqDoor, this.seqSeat, easeInOut(seatT));
          this.player.group.position.y = 0;
        }
        const dx = vehicle.group.position.x - this.player.group.position.x;
        const dz = vehicle.group.position.z - this.player.group.position.z;
        if (dx * dx + dz * dz > 0.0001) {
          this.player.yaw = Math.atan2(dx, dz);
          this.player.group.rotation.y = this.player.yaw;
        }
      } else {
        this.player.group.position.copy(this.seqSeat);
        this.player.group.visible = false;
        if (vehicle.driver) vehicle.driver.visible = true;
      }

      if (t > 1.15) {
        if (door) door.rotation.y = 0;
        vehicle.doorOpen = false;
        this.mode = 'drive';
        this.player.velocity.set(0, 0, 0);
        this.carYaw = vehicle.group.rotation.y;
        this.carSpeed = 0;
        this.playerRoadLayer = this.vehicleRoadLayer(vehicle);
        vehicle.group.userData.roadLayer = this.playerRoadLayer;
        this.resetActionTracking();
        this.setHint('Hold GAS to drive · steer with LEFT / RIGHT · H-BRAKE to slide · EXIT to get out');
        this.saveProgress();
      }
    } else {
      const doorT = clamp(t / 0.35, 0, 1);
      if (door) door.rotation.y = easeOut(doorT) * -1.15;

      if (t > 0.4 && vehicle.driver && !this.exitingAsPassenger) vehicle.driver.visible = false;

      if (t > 0.55) {
        this.player.group.visible = true;
        this.player.group.position.copy(this.exitTarget);
        this.player.yaw = this.carYaw;
        this.player.group.rotation.y = this.carYaw;
        this.player.group.position.y = this.city.groundHeightAt(this.player.group.position.x, this.player.group.position.z);
        this.player.velocity.set(0, 0, 0);
      }

      if (t > 1.0) {
        if (door) door.rotation.y = 0;
        vehicle.doorOpen = false;
        setVehicleNightLighting(vehicle, false);
        this.mode = 'foot';
        this.player.setRiding(false);
        this.activeVehicle = null;
        this.passengerVehicle = null;
        this.exitingAsPassenger = false;
        this.entryCooldown = 0.6;
        this.input.reset();
        this.resetActionTracking();
        this.setHint('Drag MOVE to walk \u00b7 every button is labelled \u00b7 tap PAUSE for the full controls');
        this.saveProgress();
      }
    }
  }

  private recoverOnFoot(): void {
    if (this.activeVehicle) setVehicleNightLighting(this.activeVehicle, false);
    const leftFlightHud = this.activeVehicle?.kind === 'plane' || this.activeVehicle?.kind === 'helicopter';
    this.mode = 'foot';
    this.activeVehicle = null;
    this.clearPassengerState();
    this.fall = null;
    if (this.parachuteMesh) this.parachuteMesh.visible = false;
    this.player.setRiding(false);
    this.player.clearCrouch();
    this.player.group.visible = true;
    this.carSpeed = 0;
    this.input.reset();
    this.resetActionTracking();
    // Clear the "AIRSPEED / ALTITUDE" line, which otherwise stayed on the HUD
    // after stepping out of an aircraft.
    if (leftFlightHud) this.setHint('');
  }

  private beginSiteEnter(site: CitySite): void {
    // Sabon Gari interiors are disabled for now (see Interiors constructor).
    if (this.city.worldType === 'sabon-gari') return;
    if (this.mode !== 'foot' || this.inside || this.siteSeq) return;
    if (this.entryCooldown > 0) return;
    if (this.ownedProperties.has(site.id)) {
      this.homePropertyId = site.id;
      if (this.health.hp < this.health.maxHp) {
        restoreHealth(this.health);
        this.showToast('HOME · FULLY HEALED');
      }
      this.saveProgress();
    }
    const groundY = this.city.groundHeightAt(site.entranceX, site.entranceZ);
    this.siteSeq = {
      site,
      entering: true,
      t: 0,
      swapped: false,
      from: this.player.group.position.clone(),
      to: new THREE.Vector3(site.entranceX, groundY, site.entranceZ)
    };
    this.interiors.setOutdoorRoots(this.collectOutdoorRoots());
    this.interiors.setEntranceOpen(site.id, true);
    this.player.velocity.set(0, 0, 0);
    this.input.reset();
    this.resetActionTracking();
    this.audio.door();
    this.setHint(`Opening the door to ${site.label}\u2026`);
  }

  private applyEnterSite(site: CitySite): void {
    const interior = this.interiors.enter(site.id);
    if (!interior) return;
    this.inside = true;
    this.activeInterior = interior;
    this.mode = 'foot';
    this.activeVehicle = null;
    this.clearPassengerState();
    this.currentInteraction = null;
    this.currentInteriorPoint = null;
    this.player.group.position.copy(interior.spawn);
    this.player.group.position.y = INTERIOR_GROUND;
    this.player.faceYaw(interior.spawnYaw);
    this.player.velocity.set(0, 0, 0);
    this.player.resetActions();
    this.cameraCtl.yaw = interior.spawnYaw + Math.PI;
    this.cameraCtl.distance = 2.8;
    this.cameraCtl.snapNext = true;
    this.input.reset();
    this.saveProgress();
  }

  private beginSiteExit(): void {
    if (!this.inside || this.siteSeq || !this.activeInterior) return;
    const site = this.activeInterior.site;
    this.siteSeq = {
      site,
      entering: false,
      t: 0,
      swapped: false,
      from: this.player.group.position.clone(),
      to: this.player.group.position.clone()
    };
    this.interiors.setInteriorDoorOpen(site.id, true);
    this.player.velocity.set(0, 0, 0);
    this.input.reset();
    this.resetActionTracking();
    this.audio.door();
    this.setHint('Opening the door\u2026');
  }

  private updateSiteSequence(dt: number): void {
    const seq = this.siteSeq;
    if (!seq) return;
    seq.t += dt;

    if (seq.entering) {
      if (!seq.swapped) {
        const walk = clamp((seq.t - 0.08) / 0.42, 0, 1);
        this.player.group.position.lerpVectors(seq.from, seq.to, easeInOut(walk));
        const dx = seq.to.x - seq.from.x;
        const dz = seq.to.z - seq.from.z;
        if (dx * dx + dz * dz > 0.0001) this.player.faceYaw(Math.atan2(dx, dz));
      }

      if (seq.t >= 0.55 && !seq.swapped) {
        seq.swapped = true;
        this.setFade(1);
        this.applyEnterSite(seq.site);
        this.interiors.setEntranceOpen(seq.site.id, false);
        this.interiors.setInteriorDoorOpen(seq.site.id, false);
      }
      if (seq.t >= 0.82) this.setFade(0);
      if (seq.t >= 1.0) {
        this.siteSeq = null;
        this.mode = 'foot';
        this.setHint(`Inside ${seq.site.label} \u00b7 USE near the counter, people or exit`);
      }
      return;
    }

    if (seq.t >= 0.42 && !seq.swapped) {
      seq.swapped = true;
      this.setFade(1);
      this.applyExitSite();
      this.interiors.setEntranceOpen(seq.site.id, true);
    }
    if (seq.t >= 0.85) this.setFade(0);
    if (seq.t >= 1.15) {
      this.siteSeq = null;
      this.interiors.setEntranceOpen(seq.site.id, false);
      this.entryCooldown = 1.2;
      this.autoEntryLock = true;
      this.setHint('Back outside \u00b7 USE to go in again');
    }
  }

  private setFade(value: number): void {
    if (this.ui.fade) this.ui.fade.style.opacity = String(value);
  }

  private applyExitSite(): void {
    if (!this.inside) return;
    const result = this.interiors.exit();
    if (!result) return;
    this.inside = false;
    this.activeInterior = null;
    this.currentInteraction = null;
    this.currentInteriorPoint = null;
    this.player.group.position.copy(result.position);
    this.player.group.position.y = this.city.groundHeightAt(result.position.x, result.position.z);
    this.player.faceYaw(result.yaw);
    this.player.velocity.set(0, 0, 0);
    this.cameraCtl.yaw = result.yaw + Math.PI;
    this.cameraCtl.distance = 5.4;
    this.cameraCtl.snapNext = true;
    this.entryCooldown = 1;
    this.autoEntryLock = true;
    this.input.reset();
    this.audio.door();
    this.saveProgress();
  }

  private findInteraction(): FootInteraction | null {
    if (this.entryCooldown > 0) return null;

    const position = this.player.group.position;
    const nextMission = this.progression.nextMission();
    if (nextMission) {
      const distance = Math.hypot(position.x - nextMission.giverX, position.z - nextMission.giverZ);
      if (distance < 3.4) {
        return {
          kind: 'giver',
          label: `TALK TO ${nextMission.giverName.toUpperCase()}`,
          mission: nextMission
        };
      }
    }

    const nearFuelStation = this.city.sites.some(
      (site) =>
        site.kind === 'fuel' &&
        Math.hypot(position.x - site.entranceX, position.z - site.entranceZ) < 5
    );
    if (nearFuelStation) {
      const emptyVehicle = this.drivableVehicles
        .filter((vehicle) => !vehicle.wrecked && (vehicle.fuel ?? 100) < (vehicle.maxFuel ?? 100))
        .map((vehicle) => ({ vehicle, distance: this.vehicleDistance(vehicle) }))
        .filter(({ distance }) => distance < 10)
        .sort((a, b) => a.distance - b.distance)[0];
      if (emptyVehicle) {
        return {
          kind: 'fuel',
          label: `BUY JERRYCAN FOR ${emptyVehicle.vehicle.access?.label.toUpperCase() ?? 'VEHICLE'}`,
          vehicle: emptyVehicle.vehicle
        };
      }
    }

    for (const stop of this.city.transitStops) {
      if (Math.hypot(position.x - stop.x, position.z - (stop.z + 12)) <= 5) {
        return {
          kind: 'transit',
          label: `DANFO ROUTE · ${stop.label}`,
          transitStop: stop
        };
      }
    }
    for (const station of this.city.railStations) {
      if (Math.hypot(position.x - station.accessX, position.z - station.accessZ) <= 5) {
        return {
          kind: 'rail',
          label: `BOARD TRAIN · ${station.label}`,
          railStation: station
        };
      }
    }

    let nearestProperty: PropertyListing | null = null;
    let nearestPropertyDistance = 3.6;
    for (const property of this.city.properties) {
      const distance = Math.hypot(position.x - property.entranceX, position.z - property.entranceZ);
      if (distance < nearestPropertyDistance) {
        nearestPropertyDistance = distance;
        nearestProperty = property;
      }
    }
    if (nearestProperty) {
      const owned = this.ownedProperties.has(nearestProperty.siteId);
      return {
        kind: 'property',
        label: owned
          ? `${this.homePropertyId === nearestProperty.siteId ? 'ENTER HOME' : 'ENTER'} · ${nearestProperty.label}`
          : `BUY ${nearestProperty.label} · ₦${nearestProperty.price.toLocaleString('en-NG')}`,
        property: nearestProperty
      };
    }

    // Sites: legacy interiors elsewhere; Sabon Gari hero buildings route
    // to the hero interior factory in useInteraction.
    {
      let nearestSite: CitySite | null = null;
      let nearestSiteDistance = 3.4;
      for (const site of this.city.sites) {
        const distance = Math.hypot(position.x - site.entranceX, position.z - site.entranceZ);
        if (distance < nearestSiteDistance) {
          nearestSiteDistance = distance;
          nearestSite = site;
        }
      }
      if (nearestSite) {
        return {
          kind: 'site',
          label: `ENTER ${nearestSite.label}`,
          site: nearestSite
        };
      }
    }

    let nearestService: ServiceSpot | null = null;
    let nearestServiceDistance = 2.7;
    for (const spot of [...this.city.atms, ...this.city.posStands]) {
      const distance = Math.hypot(position.x - spot.x, position.z - spot.z);
      if (distance < nearestServiceDistance) {
        nearestServiceDistance = distance;
        nearestService = spot;
      }
    }
    if (nearestService) {
      return {
        kind: 'service',
        label: nearestService.kind === 'atm' ? `USE ${nearestService.label}` : 'POS AGENT · CASH OUT',
        service: nearestService
      };
    }

    const checkpoint = this.city.checkpoints.find((post) =>
      Math.hypot(position.x - post.x, position.z - post.z) < 18
    );
    if (checkpoint) {
      return {
        kind: 'checkpoint',
        label: `TALK TO ${checkpoint.label}`,
        checkpoint
      };
    }

    const warden = this.streetPeople.wardenNear(position, 2.6);
    if (warden) {
      return {
        kind: 'warden',
        label: `TALK TO ${warden.name.toUpperCase()}`,
        person: warden
      };
    }

    const person = this.pedestrians.nearby(position, 2.3);
    if (person) {
      return {
        kind: 'person',
        label: `TALK TO ${person.name.toUpperCase()}`,
        person: { name: person.name, line: person.line }
      };
    }

    for (const pickup of this.armourPickups) {
      if (pickup.taken) continue;
      if (Math.hypot(position.x - pickup.x, position.z - pickup.z) < 2.4) {
        return { kind: 'armour', label: 'TAKE ARMOUR VEST', armour: pickup };
      }
    }

    const candidate = this.nearestVehicleCandidate();
    if (candidate && candidate.vehicle.access) {
      const access = candidate.vehicle.access;
      if (candidate.distance <= access.interactionRange) {
        const hijack = this.traffic.contains(candidate.vehicle);
        return {
          kind: 'vehicle',
          label: `${hijack ? 'HIJACK' : 'ENTER'} ${access.label}`,
          vehicle: candidate.vehicle
        };
      }
    }

    return null;
  }

  private useInteraction(): void {
    const interaction = this.currentInteraction;
    if (!interaction) {
      this.setHint('Nothing to interact with here');
      return;
    }
    if (interaction.kind === 'giver' && interaction.mission) {
      this.startMission(interaction.mission);
      return;
    }
    if (interaction.kind === 'person' && interaction.person) {
      this.showDialogue(interaction.person.name, interaction.person.line, [
        { label: 'LEAVE', action: () => this.closeDialogue() }
      ]);
      return;
    }
    if (interaction.kind === 'warden' && interaction.person) {
      this.showDialogue(interaction.person.name, interaction.person.line, [
        { label: 'LEAVE', action: () => this.closeDialogue() }
      ]);
      return;
    }
    if (interaction.kind === 'checkpoint' && interaction.checkpoint) {
      const post = interaction.checkpoint;
      this.showDialogue(post.label, 'Soldier: "Stationary. Where are you heading?"', [
        {
          label: 'SHOW PAPERS',
          action: () => {
            this.showDialogue(post.label, 'Soldier: "Clear. Keep moving and obey the signals."', [
              { label: 'THANKS', action: () => this.closeDialogue() }
            ]);
          }
        },
        { label: 'DRIVE OFF', action: () => this.closeDialogue() }
      ]);
      return;
    }
    if (interaction.kind === 'service' && interaction.service) {
      this.openCashWithdrawal(interaction.service);
      return;
    }
    if (interaction.kind === 'fuel' && interaction.vehicle) {
      this.buyJerrycan(interaction.vehicle);
      return;
    }
    if (interaction.kind === 'transit' && interaction.transitStop) {
      this.openDanfoRoute(interaction.transitStop);
      return;
    }
    if (interaction.kind === 'rail' && interaction.railStation) {
      this.openTrainRoute(interaction.railStation);
      return;
    }
    if (interaction.kind === 'property' && interaction.property) {
      this.handleProperty(interaction.property);
      return;
    }
    if (interaction.kind === 'site' && interaction.site) {
      if (this.city.worldType === 'sabon-gari') this.enterHeroSite(interaction.site);
      else this.beginSiteEnter(interaction.site);
      return;
    }
    if (interaction.kind === 'armour' && interaction.armour) {
      const pickup = interaction.armour;
      pickup.taken = true;
      pickup.group.visible = false;
      this.armour = Math.min(100, this.armour + 60);
      this.audio.pickup();
      this.showToast(`ARMOUR +60 \u00b7 ${Math.round(this.armour)}/100`);
      this.setHint('Vest strapped on \u00b7 it absorbs most bullet damage');
      return;
    }
    if (interaction.kind === 'vehicle' && interaction.vehicle) {
      this.beginEnter(interaction.vehicle);
    }
  }

  private findInteriorPoint(): InteriorPointDef | null {
    if (!this.inside) return null;
    const position = this.player.group.position;
    let best: InteriorPointDef | null = null;
    let bestDistance = Infinity;
    for (const point of this.interiors.points) {
      if (point.kind === 'loot' && this.looted.has(point.id)) continue;
      // The mansion has rooms stacked vertically; never use a point on the
      // other floor just because its X/Z happens to line up.
      if (Math.abs(position.y - point.position.y) > 1.6) continue;
      const distance = Math.hypot(position.x - point.position.x, position.z - point.position.z);
      const range = point.kind === 'exit' ? 2.0 : 2.5;
      if (distance <= range && distance < bestDistance) {
        bestDistance = distance;
        best = point;
      }
    }
    if (best) return best;

    const actor = this.interiors.actorNear(position, 1.9);
    if (actor && Math.abs(position.y - actor.group.position.y) <= 1.6) {
      return {
        id: `actor-${actor.id}`,
        label: `TALK TO ${actor.name.toUpperCase()}`,
        position: actor.group.position.clone(),
        kind: 'npc',
        npcName: actor.name,
        npcLine: actor.line
      };
    }
    return null;
  }

  private useInteriorPoint(point: InteriorPointDef | null): void {
    if (!point) {
      this.setHint('Walk to the counter or the door');
      return;
    }
    if (point.kind === 'exit') {
      this.beginSiteExit();
      return;
    }
    if (point.kind === 'loot') {
      this.looted.add(point.id);
      const reward = point.reward ?? 100;
      this.money += reward;
      this.saveProgress();
      this.audio.pickup();
      this.showToast(`CASH FOUND \u00b7 +\u20a6${reward}`);
      this.setHint('Found some naira under the mattress');
      return;
    }
    if (point.kind === 'npc') {
      this.showDialogue(point.npcName ?? 'Resident', point.npcLine ?? 'How you dey?', [
        { label: 'LEAVE', action: () => this.closeDialogue() }
      ]);
      return;
    }
    if (point.kind === 'service') this.openService(point);
  }

  private openService(point: InteriorPointDef): void {
    if (point.service === 'loan') {
      this.openLapoOffice(point);
      return;
    }

    const title = point.npcName ?? 'Service';
    const body = point.npcLine ?? 'Wetin you need?';
    const options: DialogueOption[] = [];

    if (point.service === 'shop') {
      if (this.activeInterior?.site.kind === 'shop') {
        options.push({
          label: 'CUSTOMIZE CHARACTER · FREE',
          action: () => this.openPlayerWardrobe()
        });
      }
      options.push({
        label: '30 PISTOL ROUNDS \u00b7 \u20a680',
        action: () => this.purchase(80, () => this.weapons.addAmmo('pistol', 30), 'Pistol ammo bought')
      });
      if (this.weapons.isUnlocked('revolver')) {
        options.push({
          label: '18 REVOLVER ROUNDS \u00b7 \u20a6110',
          action: () => this.purchase(110, () => this.weapons.addAmmo('revolver', 18), 'Revolver ammo bought')
        });
      }
      if (this.weapons.isUnlocked('smg')) {
        options.push({
          label: '40 SMG ROUNDS \u00b7 \u20a6140',
          action: () => this.purchase(140, () => this.weapons.addAmmo('smg', 40), 'SMG ammo bought')
        });
      }
      if (this.weapons.isUnlocked('carbine')) {
        options.push({
          label: '48 CARBINE ROUNDS \u00b7 \u20a6240',
          action: () => this.purchase(240, () => this.weapons.addAmmo('carbine', 48), 'Carbine ammo bought')
        });
      }
      if (!this.weapons.isUnlocked('revolver')) {
        options.push({
          label: `BUY REVOLVER \u00b7 \u20a6${WEAPON_PRICES.revolver}`,
          action: () => this.purchaseWeapon('revolver', WEAPON_PRICES.revolver)
        });
      }
      if (!this.weapons.isUnlocked('carbine')) {
        options.push({
          label: `BUY CARBINE \u00b7 \u20a6${WEAPON_PRICES.carbine}`,
          action: () => this.purchaseWeapon('carbine', WEAPON_PRICES.carbine)
        });
      }
      options.push({
        label: 'MEDKIT +35 HP \u00b7 \u20a660',
        action: () => this.healFor(35, 60, 'Medkit used')
      });
      options.push({
        label: 'ARMOUR VEST +60 \u00b7 \u20a6220',
        action: () =>
          this.purchase(220, () => this.addArmour(60), 'Armour vest equipped')
      });
    } else if (point.service === 'food') {
      options.push({
        label: 'HOT MEAL +30 HP \u00b7 \u20a640',
        action: () => this.healFor(30, 40, 'Good food')
      });
    } else if (point.service === 'heal') {
      options.push({
        label: 'FULL TREATMENT \u00b7 \u20a6120',
        action: () => this.healFor(this.health.maxHp, 120, 'Fully treated')
      });
    } else if (point.service === 'garage') {
      options.push({
        label: 'PERSONAL RESTOCK \u00b7 \u20a6150',
        action: () =>
          this.purchase(
            150,
            () => {
              restoreHealth(this.health);
              this.weapons.refillAll();
              this.armour = 100;
            },
            'Health, armour and ammo restored'
          )
      });
    } else if (point.service === 'police') {
      options.push({
        label: 'ARMOUR VEST +60 \u00b7 \u20a6180',
        action: () =>
          this.purchase(180, () => this.addArmour(60), 'Armour vest equipped')
      });
      if (this.wanted > 0) {
        options.push({
          label: 'PAY FINE \u20a6200 \u00b7 CLEAR WANTED',
          action: () => {
            if (!this.spend(200)) return;
            this.wanted = 0;
            this.wantedDelay = 0;
            this.police.reset();
            this.audio.siren(false);
            this.showToast('WANTED CLEARED');
            this.closeDialogue();
          }
        });
      } else {
        options.push({
          label: 'REPORT A CRIME',
          action: () => {
            this.showToast('The sergeant takes your statement');
            this.closeDialogue();
          }
        });
      }
    }

    options.push({ label: 'LEAVE', action: () => this.closeDialogue() });
    this.showDialogue(title, body, options);
  }

  private openPlayerWardrobe(): void {
    const creator = getCharacterCreator();
    // A re-entrant call would not get fresh apply/cancel callbacks, so it must
    // not acquire a pause reason that nobody will clear.
    if (creator.isOpen) return;
    this.closeDialogue();
    this.setPauseReason('wardrobe', true);
    creator.open(
      this.player.appearance,
      (look) => {
        this.player.setAppearance(look);
        this.appearanceCustomized = true;
        this.saveProgress();
        AuthService.getInstance().updateAppearance(look);
        this.showToast('CHARACTER LOOK SAVED');
        this.setHint('YEMI SAVED YOUR NEW LOOK · it travels with your account');
        this.setPauseReason('wardrobe', false);
      },
      () => this.setPauseReason('wardrobe', false)
    );
  }

  private openLapoOffice(point: InteriorPointDef): void {
    const loanAmount = MICROFINANCE_LOAN_AMOUNT.toLocaleString('en-NG');
    const repaymentAmount = MICROFINANCE_REPAYMENT_AMOUNT.toLocaleString('en-NG');
    const outstanding = this.loanBalance.toLocaleString('en-NG');
    const body = this.loanBalance > 0
      ? `${point.npcLine ?? 'Welcome.'}\n\nOutstanding game loan: \u20a6${outstanding}.`
      : `${point.npcLine ?? 'Welcome.'}\n\nGame terms: borrow \u20a6${loanAmount} now and repay \u20a6${repaymentAmount} once.`;
    const options: DialogueOption[] = this.loanBalance > 0
      ? [{
          label: `REPAY GAME LOAN \u00b7 \u20a6${outstanding}`,
          action: () => this.repayLapoLoan()
        }]
      : [{
          label: `BORROW \u00a6${loanAmount} \u00b7 REPAY \u00a6${repaymentAmount}`,
          action: () => this.takeLapoLoan()
        }];
    options.push({ label: 'LEAVE', action: () => this.closeDialogue() });
    this.showDialogue(point.npcName ?? 'Microfinance Agent', body, options);
  }

  private takeLapoLoan(): void {
    if (this.loanBalance > 0) {
      this.setHint('Repay your current game loan before borrowing again');
      return;
    }
    this.money += MICROFINANCE_LOAN_AMOUNT;
    this.loanBalance = MICROFINANCE_REPAYMENT_AMOUNT;
    this.saveProgress();
    this.audio.pickup();
    this.showToast(`GAME LOAN RECEIVED \u00b7 +\u20a6${MICROFINANCE_LOAN_AMOUNT}`);
    this.closeDialogue();
  }

  private repayLapoLoan(): void {
    if (this.loanBalance <= 0) {
      this.setHint('There is no outstanding game loan');
      return;
    }
    if (this.money < this.loanBalance) {
      this.setHint(`You need \u20a6${this.loanBalance.toLocaleString('en-NG')} cash to repay`);
      return;
    }
    const repayment = this.loanBalance;
    this.money -= repayment;
    this.loanBalance = 0;
    this.saveProgress();
    this.audio.pickup();
    this.showToast(`GAME LOAN REPAID \u00b7 \u20a6${repayment.toLocaleString('en-NG')}`);
    this.closeDialogue();
  }

  private openDanfoRoute(currentStop: TransitStop): void {
    const destinations = this.city.transitStops.filter((stop) => stop.id !== currentStop.id);
    const options: DialogueOption[] = destinations.map((stop) => ({
      label: `${stop.label} \u00b7 \u20a6${DANFO_FARE}`,
      action: () => this.rideDanfo(stop)
    }));
    options.push({ label: 'LEAVE', action: () => this.closeDialogue() });
    this.showDialogue(
      'Danfo Park',
      `You are at ${currentStop.label}.\n\nChoose a destination. Fare: \u20a6${DANFO_FARE}.`,
      options
    );
  }

  private rideDanfo(stop: TransitStop): void {
    if (this.inside || this.mode !== 'foot' || this.wanted > 0) {
      this.setHint('Clear the police and travel on foot to use the Danfo park');
      return;
    }
    if (!this.spend(DANFO_FARE)) return;
    this.closeDialogue();
    this.player.velocity.set(0, 0, 0);
    this.input.reset();
    this.currentInteraction = null;
    this.transitSeq = {
      timer: 0.48,
      destination: new THREE.Vector3(
        stop.x,
        this.city.groundHeightAt(stop.x, stop.z + 12, 'z'),
        stop.z + 12
      ),
      mode: 'danfo',
      destinationId: stop.id,
      swapped: false,
      arrivalLabel: 'DANFO ARRIVED · FARE PAID'
    };
    if (this.ui.fade) this.ui.fade.style.opacity = '1';
  }

  private openTrainRoute(currentStation: RailStation): void {
    const destinations = this.city.railStations.filter((station) => station.id !== currentStation.id);
    const options: DialogueOption[] = destinations.map((station) => ({
      label: `${station.label} · ₦${TRAIN_FARE}`,
      action: () => this.rideTrain(station)
    }));
    options.push({ label: 'LEAVE', action: () => this.closeDialogue() });
    this.showDialogue(
      'Kano City Rail',
      `You are at ${currentStation.label}.\n\nChoose a station. Fare: ₦${TRAIN_FARE}.`,
      options
    );
  }

  private rideTrain(station: RailStation): void {
    if (this.inside || this.mode !== 'foot' || this.wanted > 0) {
      this.setHint('Clear the police and travel on foot to board the city train');
      return;
    }
    if (!this.spend(TRAIN_FARE)) return;
    this.closeDialogue();
    this.player.velocity.set(0, 0, 0);
    this.input.reset();
    this.currentInteraction = null;
    this.transitSeq = {
      timer: 1.6,
      destination: new THREE.Vector3(
        station.accessX,
        this.city.groundHeightAt(station.accessX, station.accessZ, 'z'),
        station.accessZ
      ),
      mode: 'train',
      destinationId: station.id,
      swapped: false,
      arrivalLabel: 'TRAIN ARRIVED · FARE PAID'
    };
    if (this.ui.fade) this.ui.fade.style.opacity = '1';
  }

  private updateTransitSequence(dt: number): void {
    const sequence = this.transitSeq;
    if (!sequence) return;
    sequence.timer -= dt;
    if (!sequence.swapped && sequence.timer <= 0.24) {
      this.player.group.position.copy(sequence.destination);
      this.player.faceYaw(Math.PI);
      this.player.velocity.set(0, 0, 0);
      this.cameraCtl.yaw = this.player.yaw + Math.PI;
      this.cameraCtl.snapNext = true;
      sequence.swapped = true;
    }
    if (sequence.timer <= 0) {
      this.transitSeq = null;
      if (this.ui.fade) this.ui.fade.style.opacity = '0';
      this.showToast(sequence.arrivalLabel);
      const completedMission = this.progression.completeTransit(
        sequence.mode,
        sequence.destinationId
      );
      if (completedMission) this.completeMission(completedMission);
    }
  }

  private purchase(cost: number, apply: () => void, message: string): void {
    if (!this.spend(cost)) return;
    apply();
    this.saveProgress();
    this.audio.pickup();
    this.showToast(message);
    this.closeDialogue();
  }

  private purchaseWeapon(id: WeaponId, cost: number): void {
    if (this.weapons.isUnlocked(id)) {
      this.setHint(`${WEAPONS[id].name} is already in your collection`);
      return;
    }
    this.purchase(cost, () => {
      this.weapons.unlock(id);
      this.weapons.select(id);
      this.player.setArmed(true);
      this.player.setWeapon(id);
    }, `${WEAPONS[id].name} added to your collection`);
  }

  /** Keep street-side sale boards in sync with the active profile's ownership. */
  private updatePropertySigns(): void {
    for (const [siteId, sign] of Object.entries(this.city.propertySigns)) {
      sign.visible = !this.ownedProperties.has(siteId);
    }
  }

  private handleProperty(property: PropertyListing): void {
    if (this.ownedProperties.has(property.siteId)) {
      const site = this.city.sites.find((candidate) => candidate.id === property.siteId);
      if (site) this.beginSiteEnter(site);
      return;
    }
    this.showDialogue(
      property.label,
      `${property.district} · ₦${property.price.toLocaleString('en-NG')}. Owners can enter any time, heal fully, and respawn here.`,
      [
        {
          label: `BUY · ₦${property.price.toLocaleString('en-NG')}`,
          action: () => this.buyProperty(property)
        },
        { label: 'LEAVE', action: () => this.closeDialogue() }
      ]
    );
  }

  private buyProperty(property: PropertyListing): void {
    if (this.ownedProperties.has(property.siteId)) return;
    if (this.money < property.price) {
      this.setHint(`Not enough naira — ${property.label} costs ₦${property.price.toLocaleString('en-NG')}`);
      return;
    }
    this.purchase(property.price, () => {
      this.ownedProperties.add(property.siteId);
      this.homePropertyId = property.siteId;
      this.updatePropertySigns();
      restoreHealth(this.health);
    }, `${property.label} IS YOURS · HOME SET`);
    this.player.velocity.set(0, 0, 0);
    this.currentInteraction = null;
  }

  private healFor(amount: number, cost: number, message: string): void {
    if (this.health.hp >= this.health.maxHp) {
      this.setHint('Health is already full');
      return;
    }
    this.purchase(cost, () => healHealth(this.health, amount), message);
  }

  private addArmour(amount: number): void {
    this.armour = Math.min(100, this.armour + amount);
  }

  private spend(cost: number): boolean {
    if (this.money < cost) {
      this.setHint(`Not enough naira \u2014 you need \u20a6${cost}`);
      return false;
    }
    this.money -= cost;
    this.saveProgress();
    this.audio.ui();
    return true;
  }

  /** Clear all profile-owned state before loading another user's save. */
  private resetProgressRuntimeState(): void {
    // Clear dangling references before anything that belongs to the next
    // profile is loaded, including the cloud path where setUser()'s explicit
    // recoverOnFoot() never ran.
    if (this.houseInteriors.inside) this.houseInteriors.exit();
    if (this.inside) this.interiors.exit();
    this.recoverOnFoot();
    this.player.resetActions();
    this.player.group.rotation.set(0, Math.PI, 0);

    this.money = 150;
    this.bankBalance = STARTING_BANK_BALANCE;
    this.saves.resetStorageFlags();
    this.progressAutosaveTimer = 0;
    this.loanBalance = 0;
    this.looted.clear();
    this.ownedProperties.clear();
    this.homePropertyId = null;
    this.progression.reset();
    this.weapons.reset();
    this.player.setAppearance(DEFAULT_PLAYER_APPEARANCE);
    this.player.setWeapon('pistol');
    this.player.group.position.copy(SPAWN);
    this.player.faceYaw(Math.PI);
    this.player.velocity.set(0, 0, 0);
    this.player.group.visible = true;
    this.player.setRiding(false);
    this.player.setAiming(false);
    this.health = createHealth(PLAYER_MAX_HP);
    this.armour = 0;
    this.wanted = 0;
    this.wantedDelay = 0;
    this.wasSeen = false;
    this.escapeNotified = false;
    this.sinceDamage = 99;
    this.damageFlash = 0;
    this.cameraCtl.shake = 0;
    this.crashCooldown = 0;
    this.currentInteraction = null;
    this.currentInteriorPoint = null;
    this.toastTimer = 0;
    this.deathReason = '';
    this.chutes = 0;
    this.dead = false;
    this.respawnTimer = 0;
    this.resumeRestored = false;
    this.appearanceCustomized = false;
    this.inside = false;
    this.activeInterior = null;
    this.siteSeq = null;
    this.transitSeq = null;
    this.entryCooldown = 0;
    this.autoEntryLock = false;
    this.fuelWarned = false;
    this.waterWarned = false;
    this.nitroBoostInput = 0;
    this.nitroCooldown = 0;
    this.carSpeed = 0;
    this.gameClockMs = this.alwaysDay ? Game.daytimeMs(Date.now()) : Game.eveningMs(Date.now());
    this.maps.clearPin();

    // World state is not part of a save file, but it is still owned by the
    // session: a new profile must not inherit corpses, wrecks or a hot chase.
    this.police.reset();
    for (const groupId of new Set(this.thugs.list.map((thug) => thug.groupId))) {
      this.thugs.reviveGroup(groupId);
    }
    this.resetPedestrians();
    this.resetTraffic();
    this.resetInteriorActors();
    for (const pickup of this.armourPickups) {
      pickup.taken = false;
      pickup.group.visible = true;
    }
    for (const pickup of this.chutePickups) {
      pickup.taken = false;
      pickup.respawn = 0;
      pickup.group.visible = true;
    }
    this.clearTransientEffects();
    this.resetAircraftBays();
    this.resetDrivableVehicles();
    this.updatePropertySigns();
  }

  /** Remove hijack-spawned extras and revive the original pedestrian roster. */
  private resetPedestrians(): void {
    const pedestrians = this.pedestrians.list;
    for (let i = pedestrians.length - 1; i >= this.basePedestrianCount; i -= 1) {
      pedestrians[i].group.removeFromParent();
      pedestrians.splice(i, 1);
    }
    for (const pedestrian of pedestrians) {
      pedestrian.health = createHealth(pedestrian.health.maxHp);
      pedestrian.dead = false;
      pedestrian.deadTimer = 0;
      pedestrian.speed = pedestrian.baseSpeed;
      pedestrian.pause = 0;
      pedestrian.flee = 0;
      pedestrian.hitTimer = 0;
      pedestrian.visible = true;
      const x = pedestrian.axis === 'z' ? pedestrian.fixed : pedestrian.along;
      const z = pedestrian.axis === 'z' ? pedestrian.along : pedestrian.fixed;
      pedestrian.group.position.set(x, this.city.groundHeightAt(x, z, pedestrian.axis), z);
      pedestrian.district = this.city.districtAt(x, z);
      pedestrian.group.rotation.set(
        0,
        pedestrian.axis === 'z'
          ? pedestrian.dir === 1 ? 0 : Math.PI
          : pedestrian.dir === 1 ? Math.PI / 2 : -Math.PI / 2,
        0
      );
      pedestrian.group.visible = true;
    }
  }

  /** Undo wreck state on the ambient traffic roster. */
  private resetTraffic(): void {
    for (const traffic of this.traffic.list) {
      const rig = traffic.rig;
      const smoke = rig.group.userData.wreckSmoke as THREE.Object3D | undefined;
      if (smoke) smoke.visible = false;
      const fire = rig.group.userData.fire as THREE.Object3D | undefined;
      if (fire) fire.visible = false;
      const exhaust = rig.group.userData.smoke as THREE.Object3D | undefined;
      if (exhaust) exhaust.visible = false;
      rig.wrecked = false;
      rig.health = rig.maxHealth ?? rig.health;
      rig.burning = 0;
      if (rig.driver) rig.driver.visible = true;
      rig.group.visible = true;
      traffic.wreckedAt = -1;
      traffic.speed = traffic.cruise;
      traffic.stop = 0;
      traffic.visible = true;
      traffic.turning = 0;
    }
  }

  private resetInteriorActors(): void {
    for (const interior of this.interiors.instances) {
      for (const actor of interior.actors) {
        actor.dead = false;
        actor.deadTimer = 0;
        actor.health = createHealth(actor.health.maxHp);
        actor.speed = actor.baseSpeed;
        actor.waypoint = 0;
        actor.pause = 0;
        actor.group.position.copy(actor.home);
        actor.group.rotation.set(0, 0, 0);
        actor.group.visible = true;
      }
    }
  }

  private clearTransientEffects(): void {
    for (const tracer of this.tracers) {
      this.scene.remove(tracer.line);
      tracer.line.geometry.dispose();
      (tracer.line.material as THREE.Material).dispose();
    }
    this.tracers.length = 0;
    for (const impact of this.impacts) {
      this.scene.remove(impact.mesh);
      impact.mesh.geometry.dispose();
      (impact.mesh.material as THREE.Material).dispose();
    }
    this.impacts.length = 0;
    for (const burst of this.explosions) {
      this.scene.remove(burst.mesh);
      burst.mesh.geometry.dispose();
      (burst.mesh.material as THREE.Material).dispose();
    }
    this.explosions.length = 0;
  }

  /** Clear ghost aircraft and restock every airport bay. */
  private resetAircraftBays(): void {
    for (const ghost of this.pilotlessAircraft) {
      ghost.vehicle.group.removeFromParent();
      this.drivableVehicles = this.drivableVehicles.filter((vehicle) => vehicle !== ghost.vehicle);
    }
    this.pilotlessAircraft.length = 0;

    for (const bay of this.airportAircraft) {
      if (!bay.vehicle) {
        bay.respawn = 0;
        this.spawnAirportAircraft(bay);
        continue;
      }
      if (!this.drivableVehicles.includes(bay.vehicle)) this.drivableVehicles.push(bay.vehicle);
      if (bay.vehicle.group.parent !== this.scene) this.scene.add(bay.vehicle.group);
      bay.vehicle.group.quaternion.identity();
      bay.vehicle.group.rotation.set(0, bay.yaw, 0);
      bay.vehicle.group.position.set(bay.x, 0.1, bay.z);
      bay.respawn = 0;
    }
  }

  /**
   * Starter cars go back to their own parking space by saveId, not by array
   * index: hijacking and crashes can reorder or remove entries.
   */
  private resetDrivableVehicles(): void {
    for (let i = this.drivableVehicles.length - 1; i >= 0; i -= 1) {
      const vehicle = this.drivableVehicles[i];
      const saveId = vehicle.group.userData.saveId;
      const starter = typeof saveId === 'string' && saveId.startsWith('starter-vehicle-');
      const airport = typeof saveId === 'string' && saveId.startsWith('airport-');
      if (!starter && !airport) {
        // Hijacked traffic belongs to the previous session, not the next profile.
        vehicle.group.removeFromParent();
        this.drivableVehicles.splice(i, 1);
        continue;
      }
      if (starter) {
        const index = Number(saveId.slice('starter-vehicle-'.length));
        const parkingSpace = this.city.parkingSpaces[index];
        if (parkingSpace) {
          vehicle.group.position.set(parkingSpace.x, parkingSpace.surfaceY, parkingSpace.z);
          vehicle.group.rotation.set(0, parkingSpace.yaw, 0);
        }
      }
      ensureRigHealth(vehicle);
      vehicle.maxFuel = 100;
      vehicle.fuel = 100;
      vehicle.health = vehicle.maxHealth;
      vehicle.nitro = 1;
      vehicle.burning = 0;
      vehicle.wrecked = false;
      vehicle.pitch = 0;
      vehicle.roll = 0;
      vehicle.altitude = 0;
      vehicle.verticalSpeed = 0;
      vehicle.rotorSpeed = 0;
      vehicle.doorOpen = false;
      if (vehicle.kind === 'plane') setLandingGear(vehicle, 0);
      const fire = vehicle.group.userData.fire as THREE.Object3D | undefined;
      if (fire) fire.visible = false;
      const smoke = vehicle.group.userData.smoke as THREE.Object3D | undefined;
      if (smoke) smoke.visible = false;
      const wreckSmoke = vehicle.group.userData.wreckSmoke as THREE.Object3D | undefined;
      if (wreckSmoke) wreckSmoke.visible = false;
      if (vehicle.driver) vehicle.driver.visible = !airport;
    }
  }

  private flushCloudSave(): Promise<void> {
    const profile = this.saveProfile;
    return profile ? this.saves.flushCloudSave(profile) : Promise.resolve();
  }

  private loadBankBalance(): void {
    if (!this.user) {
      this.bankBalance = STARTING_BANK_BALANCE;
      return;
    }
    const balance = this.saves.readBankBalance(this.saveProfile as SaveProfile);
    if (balance !== null) this.bankBalance = balance;
  }

  private saveBankBalance(balance: number): boolean {
    const profile = this.saveProfile;
    return profile ? this.saves.writeBankBalance(profile, balance) : false;
  }

  private loadProgress(): void {
    if (!this.user) return;
    const result = this.saves.readProgress(this.saveProfile as SaveProfile);
    if (result.status === 'missing') return;
    if (result.status === 'invalid') {
      console.error('Unable to load saved progress; saving is disabled for this session.', result.error);
      this.showToast('SAVE UNAVAILABLE \u00b7 PROGRESS NOT RESTORED');
      this.updatePropertySigns();
      return;
    }
    const data = result.data;
    try {
      const loanBalance = data.loanBalance ?? 0;
      this.money = data.money;
      this.loanBalance = loanBalance;
      if (data.appearance) this.player.setAppearance(data.appearance);
      // Older saves have no flag; only preserve their look if it was clearly
      // edited away from the old default. Otherwise let the profile presets in.
      this.appearanceCustomized = typeof data.appearanceCustomized === 'boolean'
        ? data.appearanceCustomized
        : Boolean(data.appearance) &&
          JSON.stringify(data.appearance) !== JSON.stringify(DEFAULT_PLAYER_APPEARANCE);
      this.looted = new Set(data.lootedIds.filter((id): id is string => typeof id === 'string'));
      const knownProperties = new Set(this.city.properties.map((property) => property.siteId));
      this.ownedProperties = new Set(
        (data.properties?.owned ?? []).filter(
          (id): id is string => typeof id === 'string' && knownProperties.has(id)
        )
      );
      const savedHomeId = data.properties?.homeId;
      this.homePropertyId = typeof savedHomeId === 'string' && this.ownedProperties.has(savedHomeId)
        ? savedHomeId
        : null;
      this.progression.restore(data);
      if (data.weapons !== undefined) this.weapons.restore(data.weapons);
      for (const vehicle of this.drivableVehicles) {
        const id = vehicle.group.userData.saveId;
        const fuel = typeof id === 'string' ? data.vehicleFuel?.[id] : undefined;
        if (typeof fuel === 'number' && Number.isFinite(fuel)) {
          vehicle.fuel = clamp(fuel, 0, vehicle.maxFuel ?? 100);
        }
      }
      this.resumeRestored = this.restoreWorldState(data.resume, data.vehicleStates);
    } catch (error) {
      console.error('Unable to load saved progress; saving is disabled for this session.', error);
      this.saves.disableProgressSaving();
      this.showToast('SAVE UNAVAILABLE \u00b7 PROGRESS NOT RESTORED');
    }
    this.updatePropertySigns();
  }

  private saveProgress(): void {
    // Never write device-wide progress: every save belongs to the attached
    // profile id, including guest ids restored from the session.
    if (!this.saves.canSaveProgress || !this.user) return;

    const vehicleStates: Record<string, SavedVehicleState> = {};
    for (const vehicle of this.drivableVehicles) {
      const id = vehicle.group.userData.saveId;
      if (typeof id !== 'string') continue;
      vehicleStates[id] = {
        saveId: id,
        position: savedVectorFrom(vehicle.group.position),
        yaw: roundSaved(vehicle.group.rotation.y),
        signature: vehicleSignature(vehicle),
        kind: vehicle.kind,
        label: vehicle.access?.label,
        speed: roundSaved(this.activeVehicle === vehicle ? this.carSpeed : 0),
        roadLayer: this.vehicleRoadLayer(vehicle),
        fuel: roundSaved(vehicle.fuel ?? vehicle.maxFuel ?? 100),
        maxFuel: roundSaved(vehicle.maxFuel ?? 100),
        health: vehicle.health === undefined ? undefined : roundSaved(vehicle.health),
        maxHealth: vehicle.maxHealth === undefined ? undefined : roundSaved(vehicle.maxHealth),
        pitch: vehicle.pitch === undefined ? undefined : roundSaved(vehicle.pitch),
        roll: vehicle.roll === undefined ? undefined : roundSaved(vehicle.roll),
        altitude: vehicle.altitude === undefined ? undefined : roundSaved(vehicle.altitude),
        verticalSpeed: vehicle.verticalSpeed === undefined ? undefined : roundSaved(vehicle.verticalSpeed),
        rotorSpeed: vehicle.rotorSpeed === undefined ? undefined : roundSaved(vehicle.rotorSpeed)
      };
    }

    const wasDriving = this.mode === 'drive' && this.activeVehicle !== null;
    const wasPassenger = this.mode === 'passenger' && this.passengerVehicle !== null;
    const dead = this.dead;
    const home = this.city.properties.find((property) => property.siteId === this.homePropertyId);
    const homeSpawn = home ? new THREE.Vector3(home.entranceX, 0, home.entranceZ) : SPAWN;
    const playerPosition = dead
      ? savedVectorFrom(homeSpawn)
      : savedVectorFrom(this.player.group.position);
    const playerYaw = dead ? Math.PI : roundSaved(this.player.yaw);
    const activeVehicle = dead ? null : (this.activeVehicle ?? this.passengerVehicle);
    const progression = this.progression.snapshot();

    const data: ProgressSaveData = {
      version: 1,
      savedAt: Date.now(),
      money: this.money,
      loanBalance: this.loanBalance,
      missions: progression.missions,
      lootedIds: [...this.looted],
      appearance: this.player.appearance,
      appearanceCustomized: this.appearanceCustomized,
      weapons: this.weapons.snapshot(),
      occupationBonusKey: progression.occupationBonusKey,
      properties: {
        owned: [...this.ownedProperties],
        homeId: this.homePropertyId
      },
      vehicleFuel: this.drivableVehicles.reduce<Record<string, number>>((saved, vehicle) => {
        const id = vehicle.group.userData.saveId;
        if (typeof id === 'string') saved[id] = vehicle.fuel ?? vehicle.maxFuel ?? 100;
        return saved;
      }, {}),
      vehicleStates,
      resume: {
        player: { position: playerPosition, yaw: playerYaw },
        mode: dead ? 'foot' : wasDriving ? 'drive' : wasPassenger ? 'passenger' : 'foot',
        insideSiteId: !dead && this.inside ? this.activeInterior?.site.id ?? null : null,
        vehicle: activeVehicle ? vehicleStateFromRig(activeVehicle, this.carSpeed) : null,
        passengerSeat: wasPassenger ? this.passengerSeatIndex : undefined,
        health: dead ? PLAYER_MAX_HP : roundSaved(this.health.hp),
        armour: dead ? 0 : roundSaved(this.armour),
        wanted: dead ? 0 : roundSaved(this.wanted),
        chutes: dead ? 0 : this.chutes,
        gameClockMs: Math.round(this.gameClockMs)
      }
    };
    this.saves.writeProgress(this.saveProfile as SaveProfile, data);
  }

  private restoreWorldState(resumeValue: unknown, vehicleStatesValue: unknown): boolean {
    if (!resumeValue || typeof resumeValue !== 'object') return false;
    const data = resumeValue as Partial<SavedResumeState>;
    const rawPlayer = data.player as Partial<SavedPlayerState> | undefined;
    const playerPosition = rawPlayer ? readSavedVector(rawPlayer.position) : null;
    const playerYaw = rawPlayer && isFiniteNumber(rawPlayer.yaw) ? rawPlayer.yaw : Math.PI;
    const vehicleState = parseSavedVehicleState(data.vehicle);
    const mode: 'foot' | 'drive' | 'passenger' =
      data.mode === 'drive' || data.mode === 'passenger' ? data.mode : 'foot';

    this.health.hp = isFiniteNumber(data.health)
      ? clamp(data.health, 1, PLAYER_MAX_HP)
      : PLAYER_MAX_HP;
    this.health.dead = false;
    this.armour = isFiniteNumber(data.armour) ? Math.max(0, data.armour) : 0;
    this.wanted = isFiniteNumber(data.wanted) ? clamp(data.wanted, 0, 5) : 0;
    this.chutes = isFiniteNumber(data.chutes) ? Math.max(0, Math.floor(data.chutes)) : 0;
    if (isFiniteNumber(data.gameClockMs) && data.gameClockMs > 0) {
      this.gameClockMs = data.gameClockMs;
      if (this.alwaysDay) {
        this.gameClockMs = Game.daytimeMs(this.gameClockMs);
      } else {
        // Saves from the permanent-daytime era are pinned at 10:15 — lift
        // them to golden hour so nightfall (and the street lights) arrive
        // shortly after resuming instead of hours later.
        const saved = new Date(this.gameClockMs);
        const savedHour = saved.getHours() + saved.getMinutes() / 60;
        if (savedHour >= 9.9 && savedHour <= 11.1) {
          this.gameClockMs = Game.eveningMs(this.gameClockMs);
        }
      }
    }

    if (vehicleStatesValue && typeof vehicleStatesValue === 'object' && !Array.isArray(vehicleStatesValue)) {
      for (const [id, rawState] of Object.entries(vehicleStatesValue)) {
        const vehicle = this.drivableVehicles.find((candidate) => candidate.group.userData.saveId === id);
        const state = parseSavedVehicleState(rawState);
        if (!vehicle || !state) continue;
        this.applySavedVehiclePose(vehicle, state);
      }
    }

    const insideSiteId = typeof data.insideSiteId === 'string' ? data.insideSiteId : null;
    if (insideSiteId) {
      const site = this.city.sites.find((candidate) => candidate.id === insideSiteId);
      if (site) {
        this.applyEnterSite(site);
        if (playerPosition && this.activeInterior) {
          const interior = this.activeInterior;
          const halfW = interior.roomW / 2 - 0.6;
          const halfD = interior.roomD / 2 - 0.6;
          const x = clamp(playerPosition.x, interior.center.x - halfW, interior.center.x + halfW);
          const z = clamp(playerPosition.z, interior.center.z - halfD, interior.center.z + halfD);
          // Saved Y picks the nearest walkable surface, so an upstairs save comes
          // back upstairs while older ground-floor saves stay unchanged.
          const y = interior.floorHeightAt?.(x, z, playerPosition.y) ?? INTERIOR_GROUND;
          this.player.group.position.set(x, y, z);
          this.player.faceYaw(playerYaw);
          this.resolveFootCollisions();
          this.cameraCtl.snapNext = true;
        }
        return true;
      }
    }

    if (mode === 'drive' && vehicleState && this.restoreActiveVehicle(vehicleState)) return true;
    if (mode === 'passenger' && vehicleState && this.restorePassengerVehicle(
      vehicleState,
      isFiniteNumber(data.passengerSeat) ? data.passengerSeat : 0
    )) return true;

    if (playerPosition) {
      this.placePlayerOutdoors(playerPosition, playerYaw);
      return true;
    }
    return false;
  }

  private applySavedVehiclePose(vehicle: VehicleRig, state: SavedVehicleState): void {
    vehicle.group.position.set(
      clamp(state.position.x, this.city.worldMinX + 2, this.city.worldMaxX - 2),
      state.position.y,
      clamp(state.position.z, this.city.worldMinZ + 4, this.city.worldMaxZ - 4)
    );
    vehicle.group.rotation.y = state.yaw;
    if (state.roadLayer) vehicle.group.userData.roadLayer = state.roadLayer;
    if (state.kind) vehicle.kind = state.kind;
    if (state.altitude !== undefined) vehicle.altitude = state.altitude;
    if (state.verticalSpeed !== undefined) vehicle.verticalSpeed = state.verticalSpeed;
    if (state.pitch !== undefined) vehicle.pitch = state.pitch;
    if (state.roll !== undefined) vehicle.roll = state.roll;
    if (state.rotorSpeed !== undefined) vehicle.rotorSpeed = state.rotorSpeed;

    ensureRigHealth(vehicle);
    if (state.maxHealth !== undefined) vehicle.maxHealth = Math.max(1, state.maxHealth);
    if (state.health !== undefined) {
      vehicle.health = clamp(state.health, 0, vehicle.maxHealth ?? this.vehicleHealthCap(vehicle));
    }
    if (state.maxFuel !== undefined) vehicle.maxFuel = Math.max(1, state.maxFuel);
    if (state.fuel !== undefined) {
      vehicle.fuel = clamp(state.fuel, 0, vehicle.maxFuel ?? 100);
    }

    if (vehicle.kind === 'plane') {
      setLandingGear(vehicle, (state.altitude ?? 0) > 0.05 ? 1 : 0);
    }
    if (vehicle.kind === 'plane' || vehicle.kind === 'helicopter') {
      this.eulerScratch.set(vehicle.pitch ?? 0, state.yaw, vehicle.roll ?? 0, 'YXZ');
      vehicle.group.quaternion.setFromEuler(this.eulerScratch);
      vehicle.yaw = state.yaw;
    }
  }

  private vehicleMatchesSavedState(vehicle: VehicleRig, state: SavedVehicleState): boolean {
    if (state.saveId && vehicle.group.userData.saveId === state.saveId) return true;
    if (state.kind && vehicle.kind === state.kind) return true;
    if (!state.signature) return false;
    const current = vehicleSignature(vehicle).toLowerCase();
    const saved = state.signature.toLowerCase();
    return current === saved || current.includes(saved) || saved.includes(current);
  }

  private restoreActiveVehicle(state: SavedVehicleState): boolean {
    let vehicle: VehicleRig | null = null;

    if (state.saveId) {
      vehicle =
        this.drivableVehicles.find((candidate) => candidate.group.userData.saveId === state.saveId) ??
        null;
    }

    if (!vehicle) {
      const target = new THREE.Vector3(state.position.x, state.position.y, state.position.z);
      let bestScore = Number.POSITIVE_INFINITY;
      const consider = (candidate: VehicleRig, fromTraffic: boolean): void => {
        if (!candidate.access || candidate.wrecked || (candidate.health ?? 1) <= 0) return;
        const distance = candidate.group.position.distanceTo(target);
        const score =
          distance +
          (this.vehicleMatchesSavedState(candidate, state) ? 0 : 80) +
          (fromTraffic ? 10 : 0);
        if (score < bestScore) {
          bestScore = score;
          vehicle = candidate;
        }
      };
      for (const candidate of this.drivableVehicles) consider(candidate, false);
      for (const entry of this.traffic.list) consider(entry.rig, true);
      if (!vehicle || !Number.isFinite(bestScore)) return false;

      const restored = vehicle as VehicleRig;
      if (this.traffic.takeVehicle(restored)) {
        if (!this.drivableVehicles.includes(restored)) this.drivableVehicles.push(restored);
      }
      restored.group.userData.saveId = state.saveId ?? `resume-vehicle-${Date.now()}`;
      vehicle = restored;
    }

    const active = vehicle as VehicleRig;
    this.applySavedVehiclePose(active, state);
    this.placePlayerInVehicle(active, state.speed ?? 0);
    return true;
  }

  /** Restore a passenger ride without hijacking the NPC-driven vehicle. */
  private restorePassengerVehicle(state: SavedVehicleState, savedSeat: number): boolean {
    const candidates = [
      ...this.drivableVehicles,
      ...this.traffic.list.map((entry) => entry.rig)
    ];
    let vehicle: VehicleRig | null = null;
    if (state.saveId) {
      vehicle = candidates.find((candidate) => candidate.group.userData.saveId === state.saveId) ?? null;
    }
    if (!vehicle) {
      const target = new THREE.Vector3(state.position.x, state.position.y, state.position.z);
      let bestScore = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        if (!candidate.access || candidate.wrecked) continue;
        const score = candidate.group.position.distanceTo(target) +
          (this.vehicleMatchesSavedState(candidate, state) ? 0 : 80);
        if (score < bestScore) {
          bestScore = score;
          vehicle = candidate;
        }
      }
      if (!vehicle || !Number.isFinite(bestScore)) return false;
    }
    const active = vehicle as VehicleRig;
    if (!active.access) return false;
    this.applySavedVehiclePose(active, state);
    if (this.traffic.contains(active)) this.traffic.halt(active);

    const seats = active.access.seats ?? [];
    const seatIndex = seats.length
      ? clamp(Math.floor(savedSeat), 0, seats.length - 1)
      : 0;
    const seat = seats[seatIndex] ?? active.access.seat;
    this.mode = 'passenger';
    this.activeVehicle = null;
    this.passengerVehicle = active;
    this.passengerSeatIndex = seatIndex;
    this.exitingAsPassenger = false;
    this.inside = false;
    this.activeInterior = null;
    this.fall = null;
    this.carSpeed = 0;
    this.carYaw = active.group.rotation.y;
    this.playerRoadLayer = this.vehicleRoadLayer(active);
    active.group.userData.roadLayer = this.playerRoadLayer;
    this.player.group.position.copy(this.vehicleLocalToWorld(active, seat));
    this.player.group.rotation.set(0, this.carYaw, 0);
    this.player.group.quaternion.copy(active.group.quaternion);
    this.player.group.visible = true;
    this.player.setRiding(false);
    this.player.velocity.set(0, 0, 0);
    this.player.resetActions();
    setVehicleCrewVisible(
      active,
      true,
      (active.group.userData.passengers as THREE.Group[] | undefined)?.length ?? 0
    );
    this.cameraCtl.yaw = this.carYaw + Math.PI;
    this.cameraCtl.pitch = 0.18;
    this.cameraCtl.distance = 4.6;
    this.cameraCtl.snapNext = true;
    this.entryCooldown = 0;
    this.input.setControlMode('passenger');
    this.input.reset();
    this.resetActionTracking();
    return true;
  }

  private placePlayerInVehicle(vehicle: VehicleRig, speed: number): void {
    const isAircraft = vehicle.kind === 'plane' || vehicle.kind === 'helicopter';
    const isBike = !isAircraft && isMotorcycle(vehicle);
    const maxSpeed = vehicle.maxSpeed ?? (isAircraft ? 42 : CAR_MAX);

    this.mode = 'drive';
    this.activeVehicle = vehicle;
    this.clearPassengerState();
    this.playerRoadLayer = this.vehicleRoadLayer(vehicle);
    vehicle.group.userData.roadLayer = this.playerRoadLayer;
    this.fall = null;
    if (this.parachuteMesh) this.parachuteMesh.visible = false;
    this.carYaw = vehicle.group.rotation.y;
    this.carSpeed = clamp(speed, CAR_MAX_REVERSE, maxSpeed);
    this.player.velocity.set(0, 0, 0);
    this.player.group.rotation.set(0, this.carYaw, 0);
    this.player.setRiding(isBike);
    this.player.group.visible = isBike;
    if (vehicle.access) {
      this.player.group.position.copy(this.vehicleLocalToWorld(vehicle, vehicle.access.seat));
    }
    if (isAircraft) {
      this.player.group.quaternion.copy(vehicle.group.quaternion);
      this.player.group.visible = false;
      if (vehicle.driver) vehicle.driver.visible = true;
      this.input.setControlMode(vehicle.kind === 'helicopter' ? 'heli' : 'plane');
    } else {
      setVehicleCrewVisible(
        vehicle,
        !isBike,
        (vehicle.group.userData.passengers as THREE.Group[] | undefined)?.length ?? 0
      );
      if (isBike) this.player.ridePose(0);
      this.input.setControlMode('car');
    }
    this.cameraCtl.yaw = this.carYaw + Math.PI;
    this.cameraCtl.pitch = 0.2;
    this.entryCooldown = 0;
    this.cameraCtl.snapNext = true;
    this.input.reset();
    this.resetActionTracking();
  }

  private placePlayerOutdoors(position: SavedVector, yaw: number): void {
    this.mode = 'foot';
    this.inside = false;
    this.activeInterior = null;
    this.activeVehicle = null;
    this.fall = null;
    if (this.parachuteMesh) this.parachuteMesh.visible = false;
    this.player.setRiding(false);
    this.player.group.visible = true;
    this.player.group.position.set(position.x, position.y, position.z);
    this.player.faceYaw(yaw);
    this.player.velocity.set(0, 0, 0);
    this.player.resetActions();
    this.carSpeed = 0;
    this.cameraCtl.yaw = yaw + Math.PI;
    this.cameraCtl.pitch = 0.2;
    this.cameraCtl.distance = 5.4;
    this.entryCooldown = 0;
    this.cameraCtl.snapNext = true;
    this.input.setControlMode('foot');
    this.input.reset();
    this.resolveFootCollisions();
    this.player.group.position.y = this.city.groundHeightAt(
      this.player.group.position.x,
      this.player.group.position.z
    );
  }

  private openCashWithdrawal(spot: ServiceSpot): void {
    const amount = spot.withdrawalAmount;
    const enoughFunds = this.bankBalance >= amount;
    const body = this.saves.canSaveBank
      ? `Bank balance: \u20a6${this.bankBalance.toLocaleString('en-NG')}\nCash on hand: \u20a6${this.money.toLocaleString('en-NG')}\n\n${enoughFunds
        ? `Withdraw \u20a6${amount.toLocaleString('en-NG')} into cash?`
        : `You need \u20a6${amount.toLocaleString('en-NG')} in your account for this withdrawal.`}`
      : 'Your bank balance could not be loaded safely, so withdrawals are unavailable.';
    const options: DialogueOption[] = [];
    if (this.saves.canSaveBank && enoughFunds) {
      options.push({
        label: `WITHDRAW \u20a6${amount.toLocaleString('en-NG')}`,
        action: () => this.withdrawFromBank(spot)
      });
    }
    options.push({ label: 'CANCEL', action: () => this.closeDialogue() });
    this.showDialogue(spot.label, body, options);
  }

  private withdrawFromBank(spot: ServiceSpot): void {
    if (!this.saves.canSaveBank) {
      this.setHint('Bank withdrawals are unavailable because the account could not be saved');
      return;
    }
    const amount = spot.withdrawalAmount;
    if (this.bankBalance < amount) {
      this.setHint('Insufficient bank balance');
      this.closeDialogue();
      return;
    }

    const nextBalance = this.bankBalance - amount;
    if (!this.saveBankBalance(nextBalance)) {
      this.closeDialogue();
      return;
    }

    this.bankBalance = nextBalance;
    this.money += amount;
    this.saveProgress();
    this.audio.pickup();
    this.showToast(`CASH WITHDRAWN · +\u20a6${amount.toLocaleString('en-NG')}`);
    this.setHint('Withdrawal complete · your bank balance has been updated');
    this.closeDialogue();
  }

  private startMission(def: MissionDef): void {
    this.raceGoUntil = -Infinity;
    const started = this.progression.start(def.id);
    if (!started) {
      this.setHint('That mission is not available now');
      return;
    }
    this.saveProgress();
    if (def.type === 'kill' && def.targetGroup) this.thugs.reviveGroup(def.targetGroup);
    if (def.id === 'heat') {
      this.addWanted(2);
      this.wantedDelay = 15;
    }
    this.audio.ui();
    const payout = this.progression.payoutFor(def, this.occupation);
    const respect = def.respectReward ?? Math.max(20, Math.round(def.rewardMoney / 12));
    const clock = def.timeLimit ? `\nTIME LIMIT: ${def.timeLimit}s` : '';
    const best = def.isRace ? this.progression.bestTimeFor(def.id) : null;
    const bestLine = best ? `\nYOUR BEST: ${best.toFixed(1)}s` : '';
    const ratingLine = def.ratingMoneyMultiplier ? '\nFAST FINISH: up to 3x cash' : '';
    const penaltyLine = def.failPenaltyMoney
      ? `\nFAILURE: -₦${def.failPenaltyMoney.toLocaleString('en-NG')}`
      : '';
    if (def.isRace) {
      // No modal briefing: the lights would burn while the player reads it.
      // The first gate arms the countdown, so the toast is enough context.
      this.showToast(`${def.title.toUpperCase()} · REACH THE START GATE`);
      this.setHint(
        `${def.giverLine} Best: ${best ? `${best.toFixed(1)}s` : 'none'} · gate 1 starts the lights`
      );
      return;
    }
    this.showDialogue(
      def.title,
      `${def.giverLine}\n\nOBJECTIVE: ${this.progression.activeObjective()}\nREWARD: ₦${payout.reward.toLocaleString('en-NG')} \u00b7 +${respect} RESPECT${clock}${ratingLine}${penaltyLine}${bestLine}`,
      [{ label: 'GET MOVING', action: () => this.closeDialogue() }]
    );
  }

  private completeMission(def: MissionDef, stats?: MissionCompletionStats): void {
    const rating = stats?.rating ?? 3;
    const timeLeft = stats?.timeLimit ? Math.max(0, stats.timeLimit - stats.elapsed) : 0;
    const timeBonus = Math.round(timeLeft * (def.bonusPerSecond ?? 0));
    const payout = this.progression.payoutFor(def, this.occupation);
    payout.reward = Math.round(
      payout.reward * missionRatingMultiplier(rating, def.ratingMoneyMultiplier)
    );
    payout.reward += timeBonus;
    this.money += payout.reward;
    if (payout.rewardWeapon) {
      this.weapons.unlock(payout.rewardWeapon, undefined, 0);
      this.weapons.addAmmo(payout.rewardWeapon, payout.rewardAmmo);
      this.weapons.select(payout.rewardWeapon);
      this.player.setArmed(true);
      this.player.setWeapon(payout.rewardWeapon);
      this.weapons.addAmmo('pistol', 18);
    } else {
      this.weapons.addAmmo('pistol', payout.rewardAmmo);
    }
    this.saveProgress();
    this.audio.pickup();
    const stars = '\u2605'.repeat(rating) + '\u2606'.repeat(3 - rating);
    if (def.isRace && stats) {
      const best = stats.bestTime ?? stats.elapsed;
      this.showToast(
        `${stars} ${stats.newBest ? 'NEW BEST \u00b7 ' : ''}${def.title} \u00b7 ${stats.elapsed.toFixed(1)}s \u00b7 BEST ${best.toFixed(1)}s \u00b7 +\u20a6${payout.reward}`
      );
      this.setHint(
        `Race complete: ${def.title} in ${stats.elapsed.toFixed(1)}s \u00b7 respect ${this.progression.respect}`
      );
    } else {
      this.showToast(
        `${stars} MISSION COMPLETE \u00b7 ${def.title} \u00b7 +\u20a6${payout.reward}`
      );
      this.setHint(`Mission complete: ${def.title} \u00b7 respect ${this.progression.respect}`);
    }
  }

  private failMission(def: MissionDef, reason: string): void {
    const penalty = Math.min(this.money, def.failPenaltyMoney ?? 0);
    this.money -= penalty;
    this.saveProgress();
    this.audio.hurt();
    const penaltyLine = penalty > 0
      ? `\n\nCASH LOST: -₦${penalty.toLocaleString('en-NG')}`
      : '';
    this.showDialogue('MISSION FAILED', `${def.title}\n\n${reason}${penaltyLine}`, [
      {
        label: 'RETRY',
        action: () => {
          this.closeDialogue();
          this.startMission(def);
        }
      },
      { label: 'BACK TO THE STREETS', action: () => this.closeDialogue() }
    ]);
    this.setHint(`${def.title} failed \u00b7 ${reason}${penalty > 0 ? ` \u00b7 -₦${penalty}` : ''}`);
  }

  private damagePlayer(amount: number): void {
    if (this.dead) return;
    let remaining = amount;
    if (this.armour > 0) {
      const absorbed = Math.min(this.armour, remaining * 0.78);
      this.armour = Math.max(0, this.armour - absorbed);
      remaining -= absorbed;
      if (this.armour <= 0) this.showToast('ARMOUR DESTROYED');
    }
    this.sinceDamage = 0;
    this.damageFlash = Math.min(1, this.damageFlash + 0.35);
    this.audio.hurt();
    if (remaining <= 0.01) return;
    const killed = damageHealth(this.health, remaining, performance.now() / 1000);
    if (killed) this.die();
  }

  private vehicleHealthCap(car: VehicleRig): number {
    const label = car.access?.label ?? '';
    if (label === 'OKADA') return 180;
    if (label === 'SPORT CAR') return 300;
    if (label === 'LUXURY CAR') return 420;
    if (label === 'DANFO') return 480;
    if (label === 'KEKE') return 280;
    if (label === 'SEDAN') return 360;
    return 400;
  }

  private ensureVehicleHealth(car: VehicleRig): void {
    if (car.health === undefined || car.maxHealth === undefined) {
      car.maxHealth = this.vehicleHealthCap(car);
      car.health = car.maxHealth;
      car.burning = 0;
      car.wrecked = false;
    }
  }

  private damageVehicle(amount: number): void {
    const car = this.activeVehicle;
    if (!car || this.mode !== 'drive' || car.wrecked) return;
    this.ensureVehicleHealth(car);
    const maxHealth = car.maxHealth ?? this.vehicleHealthCap(car);
    car.health = Math.max(0, (car.health ?? 0) - amount);
    this.damageFlash = Math.min(0.55, this.damageFlash + 0.18);
    if (car.health <= 0 && !car.burning) {
      car.burning = 3.4;
      this.setHint('ENGINE FIRE \u00b7 GET OUT BEFORE IT BLOWS');
      this.showToast('VEHICLE CRITICAL \u00b7 ENGINE FIRE');
      this.audio.hurt();
    } else if (car.health < maxHealth * 0.35) {
      this.setHint('Car is badly damaged \u00b7 find a garage or get out');
    }
  }

  /** Crash damage for parked/owned cars that are not currently being driven. */
  private damageNpcVehicle(car: VehicleRig, amount: number): boolean {
    ensureRigHealth(car);
    if (car.wrecked) return false;
    car.health = Math.max(0, (car.health ?? 0) - amount);
    if (car.health > 0) return false;
    car.wrecked = true;
    if (car.driver) car.driver.visible = false;
    if (!car.group.userData.wreckSmoke) {
      const smoke = new THREE.Mesh(
        new THREE.SphereGeometry(0.6, 7, 6),
        new THREE.MeshBasicMaterial({
          color: 0x262a2e,
          transparent: true,
          opacity: 0.5,
          depthWrite: false
        })
      );
      smoke.position.set(0, 1.9, car.length / 2 - 0.55);
      smoke.scale.set(0.9, 1.5, 0.9);
      car.group.add(smoke);
      car.group.userData.wreckSmoke = smoke;
    }
    (car.group.userData.wreckSmoke as THREE.Object3D).visible = true;
    return true;
  }

  private updateVehicleFires(dt: number): void {
    for (const car of this.drivableVehicles) {
      if (!car.burning || car.burning <= 0) continue;
      car.burning -= dt;
      if (!car.wrecked) {
        // Visible flames licking out of the engine bay plus a smoke plume.
        if (!car.group.userData.fire) {
          const fire = new THREE.Group();
          for (let i = 0; i < 6; i += 1) {
            const flame = new THREE.Mesh(
              new THREE.ConeGeometry(0.24 + Math.random() * 0.18, 0.75 + Math.random() * 0.6, 7),
              new THREE.MeshBasicMaterial({
                color: i % 2 === 0 ? 0xff7a1a : 0xffc23a,
                transparent: true,
                opacity: 0.9,
                depthWrite: false
              })
            );
            flame.position.set(
              (Math.random() - 0.5) * 1.4,
              0.95 + Math.random() * 0.55,
              car.length / 2 - 0.35 + (Math.random() - 0.5) * 0.6
            );
            flame.rotation.z = (Math.random() - 0.5) * 0.4;
            fire.add(flame);
          }
          const smoke = new THREE.Mesh(
            new THREE.SphereGeometry(0.72, 8, 6),
            new THREE.MeshBasicMaterial({
              color: 0x24262a,
              transparent: true,
              opacity: 0.42,
              depthWrite: false
            })
          );
          smoke.position.set(0, 2.0, car.length / 2 - 0.5);
          smoke.scale.set(0.9, 1.5, 0.9);
          fire.add(smoke);
          car.group.add(fire);
          car.group.userData.fire = fire;
          car.group.userData.smoke = smoke;
        }
        const fire = car.group.userData.fire as THREE.Group;
        fire.visible = true;
        fire.scale.setScalar(0.88 + Math.sin(this.elapsed * 18) * 0.16);
        const smoke = car.group.userData.smoke as THREE.Mesh | undefined;
        if (smoke) {
          smoke.position.y = 1.9 + Math.sin(this.elapsed * 2.2) * 0.25;
          (smoke.material as THREE.MeshBasicMaterial).opacity =
            0.3 + Math.sin(this.elapsed * 3.1) * 0.1;
        }
      }
      if (car.burning <= 0) this.explodeVehicle(car);
    }
  }

  private explodeVehicle(car: VehicleRig): void {
    const position = car.group.position.clone();
    const fire = car.group.userData.fire as THREE.Group | undefined;
    if (fire) fire.visible = false;
    this.spawnExplosion(position);

    const wasActive = car === this.activeVehicle;
    this.drivableVehicles = this.drivableVehicles.filter((v) => v !== car);
    this.scene.remove(car.group);

    if (wasActive) {
      this.player.group.position.copy(position).add(new THREE.Vector3(1.8, 0, 0));
      const axis = Math.abs(Math.sin(car.group.rotation.y)) > 0.92 ? 'x' : 'z';
      this.player.group.position.y = this.city.groundHeightAt(
        this.player.group.position.x,
        this.player.group.position.z,
        axis,
        position.y
      );
      this.player.velocity.set(0, 0, 0);
      this.player.group.visible = true;
      setVehicleNightLighting(car, false);
      this.activeVehicle = null;
      this.clearPassengerState();
      this.mode = 'foot';
      this.carSpeed = 0;
      this.damagePlayer(220);
    } else {
      const distance = this.player.group.position.distanceTo(position);
      if (distance < 11) this.damagePlayer(clamp(90 * (1 - distance / 11), 12, 90));
    }
    this.showToast('VEHICLE EXPLODED');
    this.audio.hit();
  }

  /** Raise mission heat through the same dispatch path as real crimes. */
  private raiseWantedTo(level: number, delay = 15): void {
    const target = clamp(level, 0, 5);
    if (target <= this.wanted) return;
    this.wanted = target;
    this.wantedDelay = Math.max(this.wantedDelay, delay);
    this.police.alert(this.policeRespondPoint());
    this.escapeNotified = false;
    this.applyWantedReaction(this.wanted);
  }

  private addWanted(amount: number): void {
    if (this.dead || amount <= 0) return;
    this.wanted = clamp(this.wanted + amount, 0, 5);
    this.wantedDelay = 8;
    this.police.alert(this.policeRespondPoint());
    this.escapeNotified = false;
    this.applyWantedReaction(this.wanted);
  }

  /** Wanted stars scatter nearby crowds and make nearby traffic hesitate. */
  private applyWantedReaction(wanted: number): void {
    const point = this.policeRespondPoint();
    const reaction = wantedReaction(wanted);
    this.pedestrians.reactToWanted(
      point,
      reaction.pedRadius,
      reaction.pedFleeSeconds,
      reaction.pedSpeed
    );
    this.traffic.hesitateNear(
      point,
      reaction.trafficRadius,
      reaction.trafficFactor,
      reaction.trafficSeconds
    );
  }

  /** One-shot world reactions attached to a mission stage, e.g. a crowd fleeing. */
  private applyMissionCue(cue: MissionStageCue): void {
    const x = cue.x;
    const z = cue.z;
    const hasPoint =
      typeof x === 'number' && Number.isFinite(x) &&
      typeof z === 'number' && Number.isFinite(z);
    const point = hasPoint
      ? new THREE.Vector3(x!, this.city.groundHeightAt(x!, z!), z!)
      : this.player.group.position;
    if (cue.kind === 'ped-panic') {
      this.pedestrians.panic(point, cue.radius ?? 24);
    } else if (cue.kind === 'traffic-stop') {
      this.traffic.stopNear(point, cue.radius ?? 18);
    }
  }

  /** Where police should respond: the door, never the hidden interior coords. */
  private policeRespondPoint(): THREE.Vector3 {
    const site = this.activeInterior?.site;
    if (this.inside && site) {
      return new THREE.Vector3(
        site.entranceX,
        this.city.groundHeightAt(site.entranceX, site.entranceZ),
        site.entranceZ
      );
    }
    return this.player.group.position;
  }

  private updateWanted(dt: number): void {
    if (this.wanted <= 0) {
      this.wanted = 0;
      this.wasSeen = false;
      this.escapeNotified = false;
      return;
    }
    if (this.police.isSeen) {
      this.wantedDelay = Math.max(this.wantedDelay, 4);
      this.wasSeen = true;
      this.escapeNotified = false;
    } else if (this.wasSeen) {
      this.wasSeen = false;
      this.setHint('Line of sight broken \u2014 keep moving and lay low');
    }

    if (this.police.isLost && !this.escapeNotified) {
      this.escapeNotified = true;
      this.showToast('POLICE LOST YOUR TRAIL \u00b7 LAY LOW');
      this.setHint('They are searching the last place they saw you. Get further away.');
      this.audio.ui();
    }

    this.wantedDelay = Math.max(0, this.wantedDelay - dt);
    if (this.wantedDelay <= 0 && !this.police.isSeen && this.police.isCold) {
      const baseRate = this.police.isLost ? 0.2 : 0.075;
      const rate = baseRate * this.wantedDecayMultiplier();
      this.wanted = Math.max(0, this.wanted - dt * rate);
    }
  }

  private die(reason = ''): void {
    if (this.dead) return;
    this.dead = true;
    this.deathReason = reason;
    this.respawnTimer = RESPAWN_DELAY;
    this.damageFlash = 1;
    this.carSpeed = 0;
    this.fall = null;
    if (this.parachuteMesh) this.parachuteMesh.visible = false;
    this.player.setRiding(false);
    if (
      this.mode === 'entering' ||
      this.mode === 'exiting' ||
      this.mode === 'drive' ||
      this.mode === 'passenger' ||
      this.mode === 'falling'
    ) {
      if (this.activeVehicle) {
        if (this.activeVehicle.driver) this.activeVehicle.driver.visible = false;
        this.activeVehicle.doorOpen = false;
        setVehicleNightLighting(this.activeVehicle, false);
      }
      this.activeVehicle = null;
      this.clearPassengerState();
      this.mode = 'foot';
    }
    if (this.inside) {
      const result = this.interiors.exit();
      if (result) {
        this.player.group.position.copy(result.position);
        this.player.group.position.y = this.city.groundHeightAt(result.position.x, result.position.z);
      }
      this.inside = false;
      this.activeInterior = null;
    }
    this.progression.failActive();
    this.saveProgress();
    this.police.reset();
    this.wanted = 0;
    this.wantedDelay = 0;
    this.audio.siren(false);
    this.player.group.visible = true;
    this.player.velocity.set(0, 0, 0);
    this.player.setAiming(false);
    this.player.group.rotation.z = Math.PI / 2;
    this.player.group.position.y += 0.15;
    this.currentInteraction = null;
    this.currentInteriorPoint = null;
    this.input.reset();
    this.disableAllButtons();
    this.ui.death?.classList.add('open');
    if (this.ui.deathText) {
      const cause = this.deathReason ? `${this.deathReason} \u00b7 ` : '';
      this.ui.deathText.textContent = `${cause}Medical bill \u20a6${DEATH_FEE} \u00b7 Respawning in ${RESPAWN_DELAY.toFixed(1)}s`;
    }
  }

  private updateDeath(dt: number): void {
    this.respawnTimer -= dt;
    if (this.ui.deathText) {
      const cause = this.deathReason ? `${this.deathReason} \u00b7 ` : '';
      this.ui.deathText.textContent = `${cause}Medical bill \u20a6${DEATH_FEE} \u00b7 Respawning in ${Math.max(0, this.respawnTimer).toFixed(1)}s`;
    }
    if (this.respawnTimer <= 0) this.respawn();
  }

  private respawn(): void {
    if (!this.dead) return;
    this.dead = false;
    this.deathReason = '';
    this.fall = null;
    if (this.parachuteMesh) this.parachuteMesh.visible = false;
    this.player.setRiding(false);
    this.respawnTimer = 0;
    this.ui.death?.classList.remove('open');
    this.money = Math.max(0, this.money - DEATH_FEE);
    restoreHealth(this.health);
    this.player.group.rotation.z = 0;
    const home = this.city.properties.find((property) => property.siteId === this.homePropertyId);
    const spawn = home ? new THREE.Vector3(home.entranceX, 0, home.entranceZ) : SPAWN;
    this.player.group.position.copy(spawn);
    this.player.group.position.y = this.city.groundHeightAt(spawn.x, spawn.z);
    this.player.faceYaw(Math.PI);
    this.player.velocity.set(0, 0, 0);
    this.player.resetActions();
    this.player.setArmed(true);
    this.player.setWeapon(this.weapons.current);
    this.mode = 'foot';
    this.inside = false;
    this.activeInterior = null;
    this.activeVehicle = null;
    this.clearPassengerState();
    this.carSpeed = 0;
    this.cameraCtl.yaw = 0;
    this.cameraCtl.pitch = 0.2;
    this.cameraCtl.distance = 5.4;
    this.wanted = 0;
    this.wantedDelay = 0;
    this.sinceDamage = 99;
    this.armour = 0;
    this.damageFlash = 0;
    this.entryCooldown = 1;
    this.input.reset();
    this.police.reset();
    this.audio.siren(false);
    if (this.ui.flash) this.ui.flash.style.opacity = '0';
    this.setHint('Back on the street. Watch your back.');
    this.saveProgress();
  }

  private fireWeapon(fromVehicle: boolean): void {
    if (!this.player.armed || this.weapons.isMelee) return;
    if (!this.weapons.canFire()) {
      if (this.weapons.magazine <= 0) this.weapons.startReload();
      return;
    }
    const spec = this.weapons.spec;
    if (!this.weapons.consumeFire()) return;

    const car = fromVehicle ? this.activeVehicle : null;
    if (fromVehicle && !car) return;
    const origin = car
      ? car.group.position.clone().add(new THREE.Vector3(0, 1.35, 0))
      : this.player.getMuzzleWorldPosition();
    const forward = this.cameraCtl.forward();
    const aimPoint = this.findAimPoint(origin, forward, spec.range);
    const baseDir = aimPoint.clone().sub(origin);
    if (baseDir.lengthSq() < 0.000001) baseDir.copy(forward);
    baseDir.normalize();

    this.player.setAiming(true);
    if (!fromVehicle) this.player.shoot();
    this.audio.shot(spec.id);
    this.pedestrians.panic(origin, 34);

    const colliders = this.city.colliders;
    for (let i = 0; i < spec.pellets; i += 1) {
      const dir = baseDir.clone();
      if (spec.spread > 0) {
        dir.x += (Math.random() * 2 - 1) * spec.spread;
        dir.y += (Math.random() * 2 - 1) * spec.spread * 0.55;
        dir.z += (Math.random() * 2 - 1) * spec.spread;
        dir.normalize();
      }
      const shotEndY = origin.y + dir.y * spec.range;
      const wallDistance = rayWallDistance(
        colliders,
        origin,
        dir,
        spec.range,
        Math.min(origin.y, shotEndY) - 0.25,
        Math.max(origin.y, shotEndY) + 0.25
      );
      const reach = Math.min(spec.range, wallDistance);
      const hit = this.castAt(origin, dir, reach);
      let end: THREE.Vector3;
      if (hit) {
        hit.hit(spec.damage, dir, true);
        end = hit.point.clone();
        this.spawnImpact(end, 0xffd27a);
        this.audio.hit();
      } else {
        end = origin.clone().addScaledVector(dir, reach);
      }
      this.spawnTracer(origin, end, 0xffe9a0);
    }
  }

  private resolveMeleeImpact(): void {
    const melee = this.player.armed && this.weapons.isMelee;
    const damage = melee ? this.weapons.spec.damage : 20;
    const origin = this.player.group.position.clone();
    origin.y += 1.1;
    const dir = this.cameraCtl.forward();
    const hit = this.castAt(origin, dir, melee ? 2.4 : 1.8);
    if (hit) {
      hit.hit(damage, dir, true);
      this.spawnImpact(hit.point, 0xfff2d0);
      this.audio.hit();
      return;
    }

    const facing = new THREE.Vector3(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw));
    const targets: Array<{ point: THREE.Vector3; distance: number }> = [];
    const ped = this.pedestrians.punchNear(origin, facing, damage);
    if (ped) {
      targets.push({ point: ped.point, distance: ped.point.distanceTo(origin) });
    }
    const actor = this.interiors.punchNear(origin, facing, damage);
    if (actor) {
      targets.push({ point: actor.point, distance: actor.point.distanceTo(origin) });
    }
    targets.sort((a, b) => a.distance - b.distance);
    if (targets.length > 0) {
      this.spawnImpact(targets[0].point, 0xfff2d0);
      this.audio.hit();
    } else {
      this.audio.shot('melee');
    }
  }

  private castAt(origin: THREE.Vector3, dir: THREE.Vector3, range: number): CombatHit | null {
    const hits: CombatHit[] = [];
    const thugHit = this.thugs.raycast(origin, dir, range);
    if (thugHit) hits.push(thugHit);
    const policeHit = this.police.raycast(origin, dir, range);
    if (policeHit) hits.push(policeHit);
    const pedHit = this.pedestrians.raycast(origin, dir, range);
    if (pedHit) hits.push(pedHit);
    const interiorHit = this.interiors.raycast(origin, dir, range);
    if (interiorHit) hits.push(interiorHit);
    if (hits.length === 0) return null;
    hits.sort((a, b) => a.distance - b.distance);
    return hits[0];
  }

  private findAimPoint(origin: THREE.Vector3, forward: THREE.Vector3, range: number): THREE.Vector3 {
    let best: THREE.Vector3 | null = null;
    let bestScore = Infinity;
    const fx = forward.x;
    const fz = forward.z;

    const consider = (position: THREE.Vector3): void => {
      const dx = position.x - origin.x;
      const dz = position.z - origin.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 0.6 || distance > range) return;
      const facing = (dx * fx + dz * fz) / distance;
      if (facing < 0.7) return;
      const score = distance * (2 - facing);
      if (score < bestScore) {
        bestScore = score;
        best = new THREE.Vector3(position.x, position.y + 1.05, position.z);
      }
    };

    for (const thug of this.thugs.list) {
      if (thug.state !== 'dead') consider(thug.position);
    }
    for (const officer of this.police.activeOfficers) {
      if (officer.state !== 'dead') consider(officer.position);
    }
    for (const ped of this.pedestrians.list) {
      if (!ped.dead) consider(ped.group.position);
    }
    for (const actor of this.interiors.activeActors) {
      if (!actor.dead) consider(actor.group.position);
    }

    if (best) return best;
    return origin.clone().addScaledVector(forward, Math.min(range, 34));
  }

  private faceAimDirection(): void {
    const origin = this.player.group.position;
    const forward = this.cameraCtl.forward();
    const from = origin.clone();
    from.y += 1.2;
    const point = this.findAimPoint(from, forward, 42);
    this.player.faceYaw(Math.atan2(point.x - origin.x, point.z - origin.z));
  }

  /** Orange flare dropped from the wing of a fixed-wing aircraft. */
  private launchFlare(aircraft: VehicleRig): void {
    const forward = new THREE.Vector3(Math.sin(this.carYaw), 0, Math.cos(this.carYaw));
    const from = aircraft.group.position.clone();
    from.y += 0.6;
    const to = from.clone().addScaledVector(forward, 12);
    to.y -= 14;
    this.spawnTracer(from, to, 0xffa64a);
    const burst = from.clone().addScaledVector(forward, 10);
    burst.y -= 10;
    this.spawnImpact(burst, 0xffb066);
    this.spawnImpact(to, 0xff8a3c);
    this.audio.ui();
    this.showToast('FLARE DEPLOYED');
  }

  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color = 0xffe9a0): void {
    const geometry = new THREE.BufferGeometry().setFromPoints([from, to]);
    const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(geometry, material);
    this.scene.add(line);
    this.tracers.push({ line, life: 0.09, maxLife: 0.09 });
  }

  private updateTracers(dt: number): void {
    for (let i = this.tracers.length - 1; i >= 0; i -= 1) {
      const tracer = this.tracers[i];
      tracer.life -= dt;
      const material = tracer.line.material as THREE.LineBasicMaterial;
      material.opacity = Math.max(0, tracer.life / tracer.maxLife);
      if (tracer.life <= 0) {
        this.scene.remove(tracer.line);
        tracer.line.geometry.dispose();
        material.dispose();
        this.tracers.splice(i, 1);
      }
    }
  }

  private spawnImpact(at: THREE.Vector3, color = 0xfff2d0): void {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 6, 5),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 })
    );
    mesh.position.copy(at);
    this.scene.add(mesh);
    this.impacts.push({ mesh, life: 0.28, maxLife: 0.28 });
  }

  private updateImpacts(dt: number): void {
    for (let i = this.impacts.length - 1; i >= 0; i -= 1) {
      const impact = this.impacts[i];
      impact.life -= dt;
      const material = impact.mesh.material as THREE.MeshBasicMaterial;
      material.opacity = Math.max(0, impact.life / impact.maxLife);
      impact.mesh.scale.setScalar(1 + (1 - impact.life / impact.maxLife) * 1.8);
      if (impact.life <= 0) {
        this.scene.remove(impact.mesh);
        impact.mesh.geometry.dispose();
        material.dispose();
        this.impacts.splice(i, 1);
      }
    }
  }

  private createBeacon(color: number): THREE.Group {
    const group = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.25, 26),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.08;
    group.add(ring);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.14, 7, 8, 1, true),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );
    beam.position.y = 3.5;
    group.add(beam);
    group.visible = false;
    this.scene.add(group);
    return group;
  }

  /** One small cash bag shown only while a heist's grab stage is active. */
  private createCashProp(): THREE.Group {
    const group = new THREE.Group();
    const bag = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.44, 0.62, 10),
      new THREE.MeshStandardMaterial({ color: 0xc8a23a, roughness: 0.8 })
    );
    bag.position.y = 0.62;
    group.add(bag);
    const tie = new THREE.Mesh(
      new THREE.CylinderGeometry(0.13, 0.18, 0.16, 8),
      new THREE.MeshStandardMaterial({ color: 0x7f6a24, roughness: 0.9 })
    );
    tie.position.y = 0.98;
    group.add(tie);
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(0.72, 0.12, 0.32),
      new THREE.MeshStandardMaterial({ color: 0x2f7d4f, roughness: 0.7 })
    );
    band.position.y = 0.62;
    group.add(band);
    const glow = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.86, 18),
      new THREE.MeshBasicMaterial({
        color: 0xffd24a,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.05;
    group.add(glow);
    group.userData.glow = glow;
    group.visible = false;
    this.scene.add(group);
    return group;
  }

  /** Floating first-initial tag above a mission beacon (A = Alhaji, etc.). */
  private setBeaconLetter(marker: THREE.Group, letter: string): void {
    const data = marker.userData as {
      canvas?: HTMLCanvasElement;
      texture?: THREE.CanvasTexture;
      currentLetter?: string;
    };
    if (!data.canvas) {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: texture,
          transparent: true,
          depthWrite: false,
          toneMapped: false
        })
      );
      sprite.scale.set(2.4, 2.4, 1);
      sprite.position.y = 7.8;
      marker.add(sprite);
      data.canvas = canvas;
      data.texture = texture;
    }
    if (data.currentLetter === letter) return;
    data.currentLetter = letter;
    const ctx = data.canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = 'rgba(8, 14, 18, 0.88)';
    ctx.beginPath();
    ctx.arc(64, 64, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 76px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, 64, 70);
    data.texture!.needsUpdate = true;
  }

  private createArmourPickup(site: CitySite): ArmourPickup {
    const group = new THREE.Group();
    const x = site.entranceX - site.side * 2.4;
    const z = site.entranceZ + 3.4;
    const y = this.city.groundHeightAt(x, z);

    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.5, 0.35, 10),
      new THREE.MeshStandardMaterial({ color: 0x30363c, roughness: 0.9 })
    );
    pedestal.position.y = 0.18;
    group.add(pedestal);

    const vest = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 0.72, 0.3),
      new THREE.MeshStandardMaterial({ color: 0x2a5ad4, roughness: 0.55, metalness: 0.2 })
    );
    vest.position.y = 0.82;
    group.add(vest);
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(0.66, 0.14, 0.32),
      new THREE.MeshStandardMaterial({ color: 0xe8e8e6, roughness: 0.6 })
    );
    stripe.position.y = 0.86;
    group.add(stripe);
    const glow = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.8, 20),
      new THREE.MeshBasicMaterial({
        color: 0x6a9bff,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.05;
    group.add(glow);

    group.position.set(x, y, z);
    this.scene.add(group);
    return { group, x, z, taken: false, spin: Math.random() * Math.PI * 2 };
  }

  private spawnExplosion(position: THREE.Vector3): void {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 14, 10),
      new THREE.MeshBasicMaterial({
        color: 0xffa030,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      })
    );
    mesh.position.copy(position);
    mesh.position.y = 1.1;
    this.scene.add(mesh);
    this.explosions.push({ mesh, life: 0.75, maxLife: 0.75, radius: 7.5 });
    this.audio.hit();
    this.damageFlash = 1;
  }

  private updateExplosions(dt: number): void {
    for (let i = this.explosions.length - 1; i >= 0; i -= 1) {
      const burst = this.explosions[i];
      burst.life -= dt;
      const t = 1 - Math.max(0, burst.life) / burst.maxLife;
      const scale = 0.6 + t * burst.radius;
      burst.mesh.scale.setScalar(scale);
      const material = burst.mesh.material as THREE.MeshBasicMaterial;
      material.opacity = Math.max(0, 0.9 * (1 - t));
      material.color.setHSL(0.09 - t * 0.06, 1, 0.55 - t * 0.25);
      if (burst.life <= 0) {
        this.scene.remove(burst.mesh);
        burst.mesh.geometry.dispose();
        material.dispose();
        this.explosions.splice(i, 1);
      }
    }
  }

  private updateMarkers(dt: number): void {
    this.markerTime += dt;
    const active = this.progression.active;
    const next = this.progression.nextMission();
    const target = this.progression.objectivePosition();

    if (active && target) {
      // Number every checkpoint stage, not just races: the heist escape
      // route needs the same ordered guidance as the under-deck pursuit.
      const missionCheckpoints = this.progression.activeCheckpoints();
      const gateIndex = missionCheckpoints.findIndex((checkpoint) => checkpoint.active);
      this.objectiveMarker.visible = true;
      this.giverMarker.visible = false;
      this.setBeaconLetter(
        this.objectiveMarker,
        gateIndex >= 0 ? String(gateIndex + 1) : labelInitial(this.progression.activeTargetLabel())
      );
      const markerY = this.city.groundHeightAt(target.x, target.z);
      this.objectiveMarker.position.set(target.x, markerY, target.z);
    } else if (!active && next) {
      this.giverMarker.visible = true;
      this.objectiveMarker.visible = false;
      this.setBeaconLetter(this.giverMarker, labelInitial(next.giverName));
      this.giverMarker.position.set(
        next.giverX,
        this.city.groundHeightAt(next.giverX, next.giverZ),
        next.giverZ
      );
    } else {
      this.objectiveMarker.visible = false;
      this.giverMarker.visible = false;
    }

    const showCash =
      active?.category === 'heist' &&
      this.progression.activeStageType() === 'grab-cash' &&
      target !== null;
    this.heistCashProp.visible = showCash;
    if (showCash && target) {
      this.heistCashProp.position.set(
        target.x,
        this.city.groundHeightAt(target.x, target.z),
        target.z
      );
      this.heistCashProp.rotation.y += dt * 1.4;
      const glow = this.heistCashProp.userData.glow as THREE.Mesh | undefined;
      if (glow) {
        (glow.material as THREE.MeshBasicMaterial).opacity =
          0.35 + Math.sin(this.markerTime * 3.2) * 0.12;
      }
    }

    for (const marker of [this.objectiveMarker, this.giverMarker]) {
      if (!marker.visible) continue;
      marker.rotation.y += dt * 1.8;
      const beam = marker.children[1] as THREE.Mesh;
      const material = beam.material as THREE.MeshBasicMaterial;
      material.opacity = 0.2 + Math.sin(this.markerTime * 2.4) * 0.09;
    }
  }

  private resolveFootCollisions(): void {
    const position = this.player.group.position;
    const radius = this.player.crouched ? 0.28 : 0.34;
    const minY = position.y - 0.3;
    const maxY = position.y + 1.9;
    if (this.inside && this.activeInterior) {
      pushOutColliders(this.activeInterior.colliders, position, radius, minY, maxY);
    } else {
      const candidates = this.collision.footCandidates(position.x, position.z, radius);
      pushOutColliders(candidates, position, radius, minY, maxY);
    }
    if (!this.inside) {
      if (this.city.worldType !== 'sabon-gari') {
        constrainPlayerToFootbridge(position, radius);
      }
      this.resolveTrafficFoot();
      position.x = clamp(position.x, this.city.worldMinX + 1.2, this.city.worldMaxX - 1.2);
      position.z = clamp(position.z, this.city.worldMinZ + 4, this.city.worldMaxZ - 4);
    }
  }

  private applyPlayerHeight(dt = 0.016): void {
    const position = this.player.group.position;
    if (this.inside) {
      position.y = this.interiorFloorHeight() + this.player.jumpOffset;
      this.swimming = false;
      return;
    }
    const axis = roadAxisForYaw(this.player.yaw);
    const groundReferenceY = position.y - this.player.jumpOffset;
    // Walkers already on a ramp or the deck follow its real height instead of
    // dropping into the lake under the span.
    const bridgeDeck = this.city.worldType === 'sabon-gari'
      ? null
      : lakeHighBridgeWalkHeightAt(position.x, position.z, groundReferenceY);
    const water = bridgeDeck === null
      ? this.city.waterAt(position.x, position.z, axis, groundReferenceY)
      : null;
    if (water !== null) {
      if (!this.swimming) {
        this.swimming = true;
        this.player.jumpOffset = 0;
        this.showToast('SWIMMING \u00b7 KANO RIVER');
        this.setHint('You are in the river. Swim back to a jetty or the bank.');
      }
      // Chest-deep float with a gentle swell.
      position.y = water - 0.58 + Math.sin(this.elapsed * 1.7) * 0.05;
      return;
    }
    this.swimming = false;
    // Smooth the rise over steps and bridge ramps instead of snapping.
    const targetY = (bridgeDeck ?? this.city.groundHeightAt(
      position.x, position.z, axis, groundReferenceY
    )) + this.player.jumpOffset;
    const delta = targetY - position.y;
    if (Math.abs(delta) > 1.4) position.y = targetY;
    else position.y += delta * (1 - Math.exp(-18 * dt));
  }

  private resolveCarCollisions(): void {
    const car = this.activeVehicle;
    if (!car) return;
    const position = car.group.position;

    // People under the wheels. Fast impacts kill, slow nudges only bruise.
    const runSpeed = Math.abs(this.carSpeed);
    if (runSpeed > 3.2) {
      const result = this.pedestrians.runOver(
        position,
        car.group.rotation.y,
        car.width,
        car.length,
        runSpeed
      );
      if (result.hits > 0) {
        this.cameraCtl.addShake(0.24 + result.hits * 0.08, 0.95);
        this.audio.hit();
        for (const point of result.points) this.spawnImpact(point, 0xff5a3a);
        if (result.killed > 0) {
          this.addWanted(Math.min(4, 2 + (result.killed - 1) * 0.5));
          this.showToast(
            `${result.killed} ${result.killed === 1 ? 'PERSON' : 'PEOPLE'} RUN OVER \u00b7 POLICE ALERTED`
          );
          this.setHint('You ran somebody down. Lose the police before they box you in.');
          this.carSpeed *= 0.86;
        } else {
          this.showToast('PEDESTRIAN CLIPPED \u00b7 WATCH THE ROAD');
          this.setHint('You hit somebody. Slow down.');
        }
      }
    }

    // Officers go down exactly like civilians when a car ploughs into them.
    const officerHit = this.police.runOver(
      position,
      car.group.rotation.y,
      car.width,
      car.length,
      runSpeed
    );
    if (officerHit.hits > 0) {
      this.cameraCtl.addShake(0.28 + officerHit.hits * 0.08, 0.95);
      this.audio.hit();
      for (const point of officerHit.points) this.spawnImpact(point, 0xff5a3a);
      if (officerHit.killed > 0) {
        this.showToast(
          `${officerHit.killed} ${officerHit.killed === 1 ? 'OFFICER' : 'OFFICERS'} RUN OVER`
        );
        this.carSpeed *= 0.86;
      } else {
        this.showToast('OFFICER KNOCKED DOWN');
      }
    }

    let hitWorld = false;
    const reach = Math.hypot(car.width, car.length) / 2 + 1;
    const minY = position.y - 0.3;
    const maxY = position.y + 1.9;
    for (let pass = 0; pass < 3; pass += 1) {
      let resolvedCollision = false;
      // Re-query after every correction so a car pushed across a cell boundary
      // still meets the colliders on the other side in the same frame.
      const candidates = this.collision.carCandidates(position.x, position.z, reach);
      for (const collider of candidates) {
        if (!colliderOverlapsY(collider, minY, maxY)) continue;
        const obstacle = this.collision.obstacleAt(collider, position.y);
        let obstacleYaw = 0;
        let obstacleWidth = collider.maxX - collider.minX;
        let obstacleDepth = collider.maxZ - collider.minZ;
        if (collider.obb) {
          obstacle.x = collider.obb.cx;
          obstacle.z = collider.obb.cz;
          // vehicleOverlap's width axis is [cos yaw, -sin yaw], so pick the
          // yaw whose width axis IS the OBB's ux axis (hx measured along it).
          // (atan2(ux, uz) instead would swap hx/hz and turn long thin wall
          // chunks into thick perpendicular invisible bars beside houses.)
          obstacleYaw = Math.atan2(-collider.obb.uz, collider.obb.ux);
          obstacleWidth = collider.obb.hx * 2;
          obstacleDepth = collider.obb.hz * 2;
        }
        const overlap = vehicleOverlap(
          position,
          this.carYaw,
          car.width,
          car.length,
          obstacle,
          obstacleYaw,
          obstacleWidth,
          obstacleDepth
        );
        if (!overlap) continue;
        position.x += overlap.normalX * (overlap.depth + 0.02);
        position.z += overlap.normalZ * (overlap.depth + 0.02);
        resolvedCollision = true;
        hitWorld = true;
      }
      if (!resolvedCollision) break;
    }
    if (hitWorld) {
      const impactSpeed = Math.abs(this.carSpeed);
      this.carSpeed *= 0.35;
      this.registerCrash(
        impactSpeed,
        new THREE.Vector3(position.x, position.y + 0.8, position.z)
      );
    }
    position.x = clamp(position.x, this.city.worldMinX + 2, this.city.worldMaxX - 2);
    position.z = clamp(position.z, this.city.worldMinZ + 6, this.city.worldMaxZ - 6);
    this.constrainCarToBridge(car);
    const axis = roadAxisForYaw(this.carYaw);
    const water = this.city.waterAt(
      position.x,
      position.z,
      axis,
      position.y,
      this.vehicleRoadLayer(car)
    );
    if (water !== null) {
      position.y = water - 0.22;
      car.group.userData.roadLayer = 'ground';
      this.playerRoadLayer = 'ground';
    } else {
      this.syncVehicleSurface(car, axis);
    }

    this.resolveCruiserCollision();
  }

  /**
   * A car can be on the ramp foot while its layer is still `ground`, which
   * makes waterAt() treat it as lake water. Committing on entry keeps it on
   * the elevated deck all the way up, over and down the far ramp.
   */
  private commitLakeBridgeEntry(car: VehicleRig): void {
    if (this.playerRoadLayer === 'lake-high-bridge') return;
    const { x, z } = car.group.position;
    const network = this.city.roadNetwork;
    if (!crossingAt(network, x, z, 'lake')) return;
    // The canonical crossing owns both ramp approaches. Direction is irrelevant:
    // entering from the north or the south commits the same elevated layer.
    const surface = crossingSurfaceAt(network, x, z, car.group.position.y);
    if (!surface || surface.layer !== 'lake-high-bridge') return;
    this.playerRoadLayer = 'lake-high-bridge';
    car.group.userData.roadLayer = this.playerRoadLayer;
  }

  /** Keeps the real Lake Chad deck distinct while legacy layers stay flat. */
  private vehicleRoadLayer(car: VehicleRig): RoadLayer {
    if (this.city.worldType === 'sabon-gari') return 'ground';
    return inferRoadLayer(
      car.group.position.x,
      car.group.position.z,
      car.group.position.y,
      car.group.userData.roadLayer as RoadLayer | undefined
    );
  }

  /** Keeps a car on its chosen level and resets the layer after an exit ramp. */
  private syncVehicleSurface(car: VehicleRig, axis: 'x' | 'z'): void {
    const layer = this.vehicleRoadLayer(car);
    const surface = this.city.roadSurfaceAt(
      car.group.position.x,
      car.group.position.z,
      axis,
      layer,
      car.group.position.y
    );
    car.group.position.y = surface.height;
    car.group.userData.roadLayer = surface.layer;
    if (this.activeVehicle === car) this.playerRoadLayer = surface.layer;
  }

  private constrainCarToBridge(car: VehicleRig): void {
    if (this.city.worldType === 'sabon-gari') return;
    const yaw = car.group.rotation.y;
    const halfWidthX =
      (car.width * Math.abs(Math.cos(yaw)) + car.length * Math.abs(Math.sin(yaw))) / 2;
    const halfWidthZ =
      (car.width * Math.abs(Math.sin(yaw)) + car.length * Math.abs(Math.cos(yaw))) / 2;
    constrainVehicleToBridge(
      car.group.position,
      halfWidthX,
      halfWidthZ,
      this.vehicleRoadLayer(car)
    );
  }

  private resolveCruiserCollision(): void {
    const car = this.activeVehicle;
    if (!car || !this.police.carAlive) return;
    const position = car.group.position;
    const cruiser = this.police.carGroup.position;
    if (Math.abs(position.y - cruiser.y) > 2.2) return;
    const dx = position.x - cruiser.x;
    const dz = position.z - cruiser.z;
    // Conservative axis-aligned test; both bodies are roughly 1.8 m x 4.4 m.
    const halfW = (car.width + 1.8) / 2 - 0.1;
    const halfL = (car.length + 4.4) / 2 - 0.2;
    if (Math.abs(dx) > halfW || Math.abs(dz) > halfL) return;

    const pvx = Math.sin(this.carYaw) * this.carSpeed;
    const pvz = Math.cos(this.carYaw) * this.carSpeed;
    const cvx = Math.sin(this.police.cruiserYaw) * this.police.cruiserSpeed;
    const cvz = Math.cos(this.police.cruiserYaw) * this.police.cruiserSpeed;
    const closing = Math.hypot(pvx - cvx, pvz - cvz);

    const px = halfW - Math.abs(dx);
    const pz = halfL - Math.abs(dz);
    if (px < pz) position.x += Math.sign(dx || 1) * px;
    else position.z += Math.sign(dz || 1) * pz;

    const at = new THREE.Vector3(
      (position.x + cruiser.x) / 2,
      0.8,
      (position.z + cruiser.z) / 2
    );
    const canDamage = this.crashCooldown <= 0;
    const damage = clamp((closing - 2.2) * 1.55, 1.5, 72);
    const destroyed = canDamage ? this.police.damageCar(damage) : false;
    this.registerCrash(closing, at);
    this.carSpeed *= closing > 10 ? 0.3 : 0.6;
    if (destroyed) {
      this.showToast('POLICE CRUISER DISABLED');
      this.setHint('You wrecked a cruiser. More units are on the way.');
    }
  }

  private resolveTrafficFoot(): void {
    const position = this.player.group.position;
    for (const vehicle of this.traffic.list) {
      const car = vehicle.rig.group.position;
      if (Math.abs(position.y - car.y) > 2.2) continue;
      if (Math.abs(position.y - car.y) > 2.2) continue;
      const dx = position.x - car.x;
      const dz = position.z - car.z;
      const halfW = vehicle.rig.width / 2 + 0.4;
      const halfL = vehicle.rig.length / 2 + 0.4;
      if (Math.abs(dx) > halfW || Math.abs(dz) > halfL) continue;
      const px = halfW - Math.abs(dx);
      const pz = halfL - Math.abs(dz);
      if (px < pz) position.x += Math.sign(dx || 1) * px;
      else position.z += Math.sign(dz || 1) * pz;
    }
    for (const vehicle of this.drivableVehicles) this.pushOutVehicle(position, vehicle);
    position.x = clamp(position.x, this.city.worldMinX + 1.2, this.city.worldMaxX - 1.2);
    position.z = clamp(position.z, this.city.worldMinZ + 4, this.city.worldMaxZ - 4);
  }

  private pushOutVehicle(position: THREE.Vector3, rig: VehicleRig): void {
    const car = rig.group.position;
    if (Math.abs(position.y - car.y) > 2.2) return;
    const dx = position.x - car.x;
    const dz = position.z - car.z;
    const cos = Math.cos(rig.group.rotation.y);
    const sin = Math.sin(rig.group.rotation.y);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    // Cap foot-interaction collision radius so large aircraft don't block
    // the player from walking up to and entering them.
    const halfW = Math.min(rig.width / 2 + 0.38, 2.6);
    const halfL = Math.min(rig.length / 2 + 0.38, 3.2);
    if (Math.abs(lx) >= halfW || Math.abs(lz) >= halfL) return;
    const px = halfW - Math.abs(lx);
    const pz = halfL - Math.abs(lz);
    let nx = lx;
    let nz = lz;
    if (px < pz) nx += Math.sign(lx || 1) * px;
    else nz += Math.sign(lz || 1) * pz;
    position.x = car.x + nx * cos + nz * sin;
    position.z = car.z - nx * sin + nz * cos;
  }

  /** Exhaust anchors for a rig: factory rigs carry modelled tips; bespoke
   *  rigs (sedan/police cruiser/Azure GT) get a generic rear-low pair. */
  private exhaustAnchorsFor(rig: VehicleRig): THREE.Object3D[] {
    if (rig.exhaustAnchors && rig.exhaustAnchors.length) return rig.exhaustAnchors;
    let cached = this.fallbackExhaustAnchors.get(rig);
    if (cached) return cached;
    const sx = rig.group.scale.x || 1;
    const sy = rig.group.scale.y || 1;
    const sz = rig.group.scale.z || 1;
    cached = [-1, 1].map((s) => {
      const anchor = new THREE.Object3D();
      anchor.position.set((s * rig.width * 0.3) / sx, 0.3 / sy, (-rig.length * 0.5 - 0.08) / sz);
      anchor.userData.smokeSize = 1;
      anchor.userData.smokeDarkness = 0.3;
      rig.group.add(anchor);
      return anchor;
    });
    this.fallbackExhaustAnchors.set(rig, cached);
    return cached;
  }

  private emitRigExhaust(rig: VehicleRig, rate: number, dt: number, strength: number): void {
    const anchors = this.exhaustAnchorsFor(rig);
    const yaw = rig.group.rotation.y;
    this.exhaustBackward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    for (const anchor of anchors) {
      this.exhaustSmoke.emitFromAnchor(anchor, this.exhaustBackward, rate / anchors.length, dt, {
        sizeMul: typeof anchor.userData.smokeSize === 'number' ? anchor.userData.smokeSize : 1,
        darkness: typeof anchor.userData.smokeDarkness === 'number' ? anchor.userData.smokeDarkness : 0.3,
        up: anchor.userData.exhaustUp === true,
        strength
      });
    }
  }

  /** Smoke from every running engine: the player's vehicle (idle puffs at
   *  rest, harder bursts under acceleration), all traffic, police cruiser. */
  private updateExhaustSmoke(dt: number): void {
    if (this.mode === 'drive' && this.activeVehicle && !this.activeVehicle.wrecked) {
      const speedAbs = Math.abs(this.carSpeed);
      const accel = dt > 0 ? (speedAbs - this.exhaustPrevPlayerSpeed) / dt : 0;
      const burst = accel > 2 ? Math.min(1, (accel - 2) / 6) : 0;
      const rate = Math.min(42, 2.5 + speedAbs * 1.5 + burst * 14);
      const strength = Math.min(1.4, 0.45 + speedAbs * 0.035 + burst * 0.7);
      this.emitRigExhaust(this.activeVehicle, rate, dt, strength);
    }
    this.exhaustPrevPlayerSpeed = this.mode === 'drive' ? Math.abs(this.carSpeed) : 0;

    for (const entry of this.traffic.list) {
      const rig = (entry as { rig?: VehicleRig }).rig;
      const speed = Math.abs((entry as { speed?: number }).speed ?? 0);
      if (!rig || rig.wrecked || !rig.group.visible || speed < 0.3) continue;
      const rate = Math.min(30, 3 + speed * 1.4);
      this.emitRigExhaust(rig, rate, dt, Math.min(1.2, 0.4 + speed * 0.04));
    }

    const policeRig = this.police.carRig;
    if (policeRig && !policeRig.wrecked) {
      const speed = Math.abs(this.police.cruiserSpeed);
      if (speed > 0.3) {
        this.emitRigExhaust(policeRig, Math.min(30, 3 + speed * 1.4), dt, Math.min(1.2, 0.4 + speed * 0.04));
      }
    }
    this.exhaustSmoke.update(dt);
  }

  private resolveTrafficCar(): void {
    const car = this.activeVehicle;
    if (!car) return;
    const position = car.group.position;
    const playerVx = Math.sin(this.carYaw) * this.carSpeed;
    const playerVz = Math.cos(this.carYaw) * this.carSpeed;

    for (const vehicle of this.traffic.list) {
      const other = vehicle.rig.group.position;
      if (Math.abs(position.y - other.y) > 2.2) continue;
      const overlap = vehicleOverlap(
        position,
        this.carYaw,
        car.width,
        car.length,
        other,
        vehicle.rig.group.rotation.y,
        vehicle.rig.width,
        vehicle.rig.length
      );
      if (!overlap) continue;

      const otherVx = vehicle.axis === 'x' ? vehicle.dir * vehicle.speed : 0;
      const otherVz = vehicle.axis === 'z' ? vehicle.dir * vehicle.speed : 0;
      const closing = Math.hypot(playerVx - otherVx, playerVz - otherVz);

      position.x += overlap.normalX * (overlap.depth + 0.02);
      position.z += overlap.normalZ * (overlap.depth + 0.02);

      const canDamage = closing > 4.5 && this.crashCooldown <= 0;
      this.registerCrash(
        closing,
        new THREE.Vector3(
          (position.x + other.x) / 2,
          0.8,
          (position.z + other.z) / 2
        )
      );
      if (canDamage) {
        this.traffic.damage(vehicle.rig, clamp((closing - 5.5) * 0.24, 0.3, 10));
      }
      vehicle.stop = Math.max(vehicle.stop, 1.2);
      vehicle.speed *= 0.25;
      this.carSpeed *= closing > 10 ? 0.24 : 0.55;
    }

    for (const vehicle of this.drivableVehicles) {
      if (vehicle === car) continue;
      const other = vehicle.group.position;
      if (Math.abs(position.y - other.y) > 2.2) continue;
      const overlap = vehicleOverlap(
        position,
        this.carYaw,
        car.width,
        car.length,
        other,
        vehicle.group.rotation.y,
        vehicle.width,
        vehicle.length
      );
      if (!overlap) continue;
      position.x += overlap.normalX * (overlap.depth + 0.02);
      position.z += overlap.normalZ * (overlap.depth + 0.02);
      const closing = Math.hypot(playerVx, playerVz);
      const canDamage = closing > 4.5 && this.crashCooldown <= 0;
      this.registerCrash(
        closing,
        new THREE.Vector3((position.x + other.x) / 2, 0.8, (position.z + other.z) / 2)
      );
      if (canDamage && this.damageNpcVehicle(vehicle, clamp((closing - 4.5) * 0.45, 0.5, 20))) {
        this.showToast('VEHICLE WRECKED');
      }
      this.carSpeed *= 0.35;
    }
  }

  private onTrafficCrash(position: THREE.Vector3, speed: number): void {
    if (this.inside || speed < 2.4) return;
    const focus =
      this.mode === 'drive' && this.activeVehicle
        ? this.activeVehicle.group.position
        : this.player.group.position;
    const distance = Math.hypot(position.x - focus.x, position.z - focus.z);
    if (distance > 75) return;
    if (distance < 40) this.audio.hit();
    for (let i = 0; i < 2; i += 1) {
      this.spawnImpact(
        new THREE.Vector3(
          position.x + (Math.random() - 0.5) * 1.2,
          position.y + Math.random() * 0.4,
          position.z + (Math.random() - 0.5) * 1.2
        ),
        i === 0 ? 0xfff2c0 : 0xffa040
      );
    }
    if (distance < 24) {
      this.cameraCtl.addShake(0.03 + speed * 0.004, 1);
      if (speed > 9) this.pedestrians.panic(position, 14);
    }
  }

  private registerCrash(relativeSpeed: number, at: THREE.Vector3): void {
    if (this.crashCooldown > 0 || relativeSpeed < 4.5) return;
    const damage = clamp((relativeSpeed - 5.5) * 0.28, 0.35, 12);
    this.crashCooldown = 1.1;
    this.damageVehicle(damage);
    this.cameraCtl.addShake(0.22 + relativeSpeed * 0.012, 1);
    this.damageFlash = Math.min(0.6, this.damageFlash + 0.12);
    this.audio.hit();
    for (let i = 0; i < 3; i += 1) {
      this.spawnImpact(
        new THREE.Vector3(
          at.x + (Math.random() - 0.5) * 0.7,
          at.y + Math.random() * 0.45,
          at.z + (Math.random() - 0.5) * 0.7
        ),
        i === 0 ? 0xfff2c0 : 0xffa040
      );
    }
    if (relativeSpeed > 12) {
      this.setHint(`CRASH \u00b7 ${Math.round(damage)} damage \u00b7 get to a garage`);
    }
  }

  private nearestVehicleCandidate(): { vehicle: VehicleRig; distance: number } | null {
    let best: { vehicle: VehicleRig; distance: number } | null = null;
    for (const vehicle of this.drivableVehicles) {
      if (!vehicle.access) continue;
      const distance = this.vehicleDistance(vehicle);
      if (!best || distance < best.distance) best = { vehicle, distance };
    }
    const near = this.traffic.findNear(this.player.group.position, 4.2);
    if (near) {
      const distance = this.vehicleDistance(near);
      if (!best || distance < best.distance) best = { vehicle: near, distance };
    }
    return best;
  }

  private vehicleDistance(vehicle: VehicleRig): number {
    const position = this.player.group.position;
    const car = vehicle.group.position;
    const dx = position.x - car.x;
    const dz = position.z - car.z;
    const cos = Math.cos(vehicle.group.rotation.y);
    const sin = Math.sin(vehicle.group.rotation.y);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    const qx = clamp(lx, -vehicle.width / 2, vehicle.width / 2);
    const qz = clamp(lz, -vehicle.length / 2, vehicle.length / 2);
    return Math.hypot(lx - qx, lz - qz);
  }

  private vehicleLocalToWorld(vehicle: VehicleRig, local: THREE.Vector3): THREE.Vector3 {
    const cos = Math.cos(vehicle.group.rotation.y);
    const sin = Math.sin(vehicle.group.rotation.y);
    return new THREE.Vector3(
      vehicle.group.position.x + local.x * cos + local.z * sin,
      vehicle.group.position.y + local.y,
      vehicle.group.position.z - local.x * sin + local.z * cos
    );
  }

  private vehicleWorldToLocal(vehicle: VehicleRig, world: THREE.Vector3): THREE.Vector3 {
    const dx = world.x - vehicle.group.position.x;
    const dz = world.z - vehicle.group.position.z;
    const cos = Math.cos(vehicle.group.rotation.y);
    const sin = Math.sin(vehicle.group.rotation.y);
    return new THREE.Vector3(dx * cos - dz * sin, 0, dx * sin + dz * cos);
  }

  private buildEntryPath(vehicle: VehicleRig, entry: THREE.Vector3): THREE.Vector3[] {
    const start = this.vehicleWorldToLocal(vehicle, this.player.group.position);
    const endZ = vehicle.length / 2 + 0.85;
    const sameSide = Math.sign(start.x || entry.x) === Math.sign(entry.x);
    const local: Array<[number, number]> = [[start.x, start.z]];

    if (sameSide) {
      if (Math.abs(start.z) > vehicle.length / 2) local.push([entry.x, start.z]);
    } else {
      const routeZ = start.z >= 0 ? endZ : -endZ;
      local.push([start.x, routeZ], [entry.x, routeZ]);
    }
    local.push([entry.x, entry.z]);

    const points: THREE.Vector3[] = [];
    for (const [x, z] of local) {
      const world = this.vehicleLocalToWorld(vehicle, new THREE.Vector3(x, 0, z));
      world.y = this.city.groundHeightAt(world.x, world.z);
      const previous = points[points.length - 1];
      if (!previous || previous.distanceToSquared(world) > 0.0001) points.push(world);
    }
    if (points.length === 0) {
      const fallback = this.vehicleLocalToWorld(vehicle, entry);
      fallback.y = this.city.groundHeightAt(fallback.x, fallback.z);
      points.push(fallback);
    }
    return points;
  }

  private sampleEntryPath(t: number): THREE.Vector3 {
    if (this.seqPath.length === 0) return this.seqDoor.clone();
    if (this.seqPath.length === 1 || this.seqWalkDistance <= 0) return this.seqPath[0].clone();

    let remaining = clamp(t, 0, 1) * this.seqWalkDistance;
    for (let i = 1; i < this.seqPath.length; i += 1) {
      const from = this.seqPath[i - 1];
      const to = this.seqPath[i];
      const length = from.distanceTo(to);
      if (remaining <= length) return from.clone().lerp(to, length > 0 ? remaining / length : 0);
      remaining -= length;
    }
    return this.seqPath[this.seqPath.length - 1].clone();
  }

  private findExitPosition(vehicle: VehicleRig): THREE.Vector3 | null {
    const car = vehicle.group.position;
    const cos = Math.cos(vehicle.group.rotation.y);
    const sin = Math.sin(vehicle.group.rotation.y);
    const side = vehicle.access && vehicle.access.entry.x < 0 ? -1 : 1;
    const doorZ = vehicle.access ? vehicle.access.entry.z : 0;

    for (const extra of [0, 0.7, 1.4]) {
      const sideW = vehicle.width / 2 + 0.95 + extra;
      const endL = vehicle.length / 2 + 0.95 + extra;
      const candidates: Array<[number, number]> = [
        [side * sideW, doorZ],
        [side * sideW, 0],
        [-side * sideW, doorZ],
        [-side * sideW, 0],
        [0, endL],
        [0, -endL]
      ];
      for (const [lx, lz] of candidates) {
        const offsetX = lx * cos + lz * sin;
        const offsetZ = -lx * sin + lz * cos;
        const x = car.x + offsetX;
        const z = car.z + offsetZ;
        const axis = Math.abs(offsetX) > Math.abs(offsetZ) ? 'x' : 'z';
        const y = this.city.groundHeightAt(x, z, axis, vehicle.group.position.y);
        if (this.isFootPositionFree(x, z, y)) {
          return new THREE.Vector3(x, y, z);
        }
      }
    }
    return null;
  }

  private isFootPositionFree(x: number, z: number, y: number): boolean {
    const radius = 0.34;
    if (x < this.city.worldMinX + 1.2 || x > this.city.worldMaxX - 1.2) return false;
    if (z < this.city.worldMinZ + 4 || z > this.city.worldMaxZ - 4) return false;
    const candidates = this.collision.exitCandidates(x, z, radius);
    for (const c of candidates) {
      if (!colliderOverlapsY(c, y - 0.3, y + 1.9)) continue;
      if (x > c.minX - radius && x < c.maxX + radius && z > c.minZ - radius && z < c.maxZ + radius) return false;
    }
    for (const vehicle of this.traffic.list) {
      if (this.vehicleBlocksPoint(x, z, vehicle.rig, radius, y)) return false;
    }
    for (const vehicle of this.drivableVehicles) {
      if (this.vehicleBlocksPoint(x, z, vehicle, radius, y)) return false;
    }
    return true;
  }

  private vehicleBlocksPoint(x: number, z: number, rig: VehicleRig, radius: number, y: number): boolean {
    const car = rig.group.position;
    if (Math.abs(y - car.y) > 2.2) return false;
    const dx = x - car.x;
    const dz = z - car.z;
    const cos = Math.cos(rig.group.rotation.y);
    const sin = Math.sin(rig.group.rotation.y);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    return Math.abs(lx) < rig.width / 2 + radius && Math.abs(lz) < rig.length / 2 + radius;
  }

  private collectOutdoorRoots(): THREE.Object3D[] {
    const roots: THREE.Object3D[] = [this.city.group];
    for (const vehicle of this.drivableVehicles) roots.push(vehicle.group);
    for (const vehicle of this.traffic.list) roots.push(vehicle.rig.group);
    roots.push(this.traffic.lightGroup);
    for (const pedestrian of this.pedestrians.list) roots.push(pedestrian.group);
    for (const thug of this.thugs.list) roots.push(thug.rig.group);
    for (const group of this.police.officerGroups) roots.push(group);
    roots.push(this.police.carGroup);
    for (const plane of this.planes.list) roots.push(plane.group);
    return roots;
  }

  private resetActionTracking(): void {
    this.player.setAiming(false);
  }

  private updateCamera(dt: number): void {
    const driving = this.mode === 'drive' || this.mode === 'entering' || this.mode === 'exiting';
    const houseInterior = this.houseInteriors?.inside ? this.houseInteriors.interior : null;
    let cameraInterior: CameraInteriorBounds | null = this.activeInterior;
    let interiorColliders: ReturnType<InteriorSystem['getWorldCameraColliders']> | undefined;

    if (houseInterior) {
      const origin = this.houseInteriors.manager.origin;
      const room = this.houseInteriors.getCameraRoom();
      const b = houseInterior.bounds;
      const playerLocalY = this.player.group.position.y - origin.y;
      const roomFloorY = room ? room.floor * 3.2 : Math.floor((playerLocalY + 0.3) / 3.2) * 3.2;
      const floorY = (room?.type === 'stairs' ? Math.min(roomFloorY, playerLocalY) : roomFloorY) + origin.y;
      // Stairwells open into the upper floor above, so allow the camera to rise
      // with the player instead of clamping below the lower floor's ceiling.
      const ceilingLocal = room?.type === 'stairs'
        ? Math.min(b ? b.maxY : (room.floor + 2) * 3.2, (room.floor + 1) * 3.2 + 3.0)
        : Math.min(roomFloorY + 3.05, b ? b.maxY : roomFloorY + 3.05);
      const ceilingY = origin.y + ceilingLocal;
      const roomCenter = room
        ? new THREE.Vector3(room.center.x + origin.x, floorY, room.center.z + origin.z)
        : new THREE.Vector3(
            (b ? (b.x0 + b.x1) / 2 : 4) + origin.x,
            floorY,
            (b ? (b.z0 + b.z1) / 2 : 4) + origin.z
          );
      cameraInterior = {
        center: roomCenter,
        roomW: room ? Math.max(1.5, room.x1 - room.x0) : b ? b.x1 - b.x0 : 8,
        roomD: room ? Math.max(1.5, room.z1 - room.z0) : b ? b.z1 - b.z0 : 8,
        floorY,
        ceilingY,
        buildingMinX: b ? b.x0 + origin.x : undefined,
        buildingMaxX: b ? b.x1 + origin.x : undefined,
        buildingMinZ: b ? b.z0 + origin.z : undefined,
        buildingMaxZ: b ? b.z1 + origin.z : undefined,
      };
      interiorColliders = this.houseInteriors.getWorldCameraColliders();
    }

    this.cameraCtl.update(this.camera, {
      dt,
      mode: this.mode,
      inside: this.inside,
      activeInterior: cameraInterior,
      playerPosition: this.player.group.position,
      playerCrouched: this.player.crouched,
      vehicle: this.activeVehicle ?? this.passengerVehicle,
      passengerSeatPosition: this.mode === 'passenger'
        ? this.passengerSeatWorld() ?? undefined
        : undefined,
      isBike: driving && this.activeVehicle ? isMotorcycle(this.activeVehicle) : false,
      nitroBoostInput: this.nitroBoostInput,
      interiorCeiling: cameraInterior?.ceilingY ?? INTERIOR_CEILING,
      interiorColliders,
      queryCameraColliders: (ax, az, bx, bz, pad) =>
        this.collision.cameraCandidates(ax, az, bx, bz, pad)
    });

    if (houseInterior) {
      const head = this.player.group.position.clone();
      head.y += this.player.crouched ? 1.0 : 1.45;
      this.houseInteriors.updateWallOcclusion(this.camera.position, head, dt);
    }
  }

  /* ------------------------------------------------------------- contracts */

  private bindContracts(): void {
    document.getElementById('contracts-toggle')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.openContractsBoard();
    });
    window.addEventListener('keydown', (event) => {
      if (event.repeat || event.code !== 'KeyH' || this.photoMode || this.dialogueOpen || this.isPaused) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      this.openContractsBoard();
      event.preventDefault();
    });
  }

  private openContractsBoard(): void {
    if (this.photoMode || this.dialogueOpen || this.dead || this.isPaused) return;
    const active = this.progression.active;
    const respect = this.progression.respect;
    const completed = new Set(this.progression.snapshot().missions.completedIds);
    const lines = [
      `RESPECT ${respect} \u00b7 finish jobs to unlock the bigger ones.`,
      active ? `ACTIVE JOB: ${active.title}` : 'Phone jobs. Pick one and get moving.'
    ];
    const options: DialogueOption[] = [];

    for (const def of this.progression.heists) {
      const locked = (def.requiredRespect ?? 0) > respect;
      const done = completed.has(def.id);
      const reward = this.progression.payoutFor(def, this.occupation).reward;
      const detail = `${locked ? 'LOCKED \u00b7 ' : ''}${done ? 'DONE \u00b7 ' : ''}₦${reward.toLocaleString('en-NG')} BASE \u00b7 UP TO 3\u00d7 RATING \u00b7 ${def.timeLimit ?? 0}s`;
      lines.push(`FEATURED HEIST \u00b7 ${def.title.toUpperCase()}`);
      lines.push(detail);
      if (locked || done || active) continue;
      options.push({
        label: `TAKE THE HEIST \u00b7 ${def.title.toUpperCase()}`,
        action: () => {
          this.closeDialogue();
          this.startMission(def);
        }
      });
    }

    for (const def of this.progression.contracts) {
      const locked = (def.requiredRespect ?? 0) > respect;
      const done = completed.has(def.id);
      const reward = this.progression.payoutFor(def, this.occupation).reward;
      const best = def.isRace ? this.progression.bestTimeFor(def.id) : null;
      const bestDetail = best ? ` \u00b7 BEST ${best.toFixed(1)}s` : '';
      const detail = `${locked ? 'LOCKED \u00b7 ' : ''}${done ? 'DONE \u00b7 ' : ''}₦${reward.toLocaleString('en-NG')} \u00b7 ${def.timeLimit ?? 0}s${bestDetail}`;
      lines.push(`${def.title.toUpperCase()} \u2014 ${detail}`);
      if (locked || done || active) continue;
      options.push({
        label: `ACCEPT \u00b7 ${def.title.toUpperCase()}`,
        action: () => {
          this.closeDialogue();
          this.startMission(def);
        }
      });
    }
    if (!options.length && !active) lines.push('No jobs open right now. Stack respect, then come back.');
    options.push({ label: 'CLOSE', action: () => this.closeDialogue() });
    this.showDialogue('HUSTLE BOARD', lines.join('\n\n'), options);
  }

  /* ------------------------------------------------------------- photo mode */

  private bindPhotoMode(): void {
    document.getElementById('photo-toggle')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.setPhotoMode(!this.photoMode);
    });

    document.getElementById('photo-bar')?.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-photo]');
      if (!button) return;
      event.stopPropagation();
      switch (button.dataset.photo) {
        case 'prev':
          this.photoCtl.cycle(-1);
          break;
        case 'next':
          this.photoCtl.cycle(1);
          break;
        case 'orbit':
          this.photoCtl.orbit = !this.photoCtl.orbit;
          break;
        case 'speed':
          this.photoCtl.slowMotion = !this.photoCtl.slowMotion;
          break;
        case 'time':
          this.togglePhotoTime();
          break;
        case 'capture':
          this.capturePhotoCard();
          break;
        case 'hide': {
          // A five-second clean take: the bar fades back so it can never trap
          // a touch player on a phone with no keyboard.
          const bar = document.getElementById('photo-bar');
          bar?.classList.add('is-hidden');
          window.setTimeout(() => bar?.classList.remove('is-hidden'), 5000);
          break;
        }
        case 'exit':
          this.setPhotoMode(false);
          break;
      }
      this.refreshPhotoBar();
    });

    window.addEventListener('keydown', (event) => {
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (event.code === 'KeyP') {
        if (!this.photoMode && (this.isPaused || this.dialogueOpen || this.dead)) {
          event.preventDefault();
          return;
        }
        this.setPhotoMode(!this.photoMode);
        event.preventDefault();
      } else if (event.code === 'Escape' && this.photoMode) {
        this.setPhotoMode(false);
      }
    });
    this.refreshPhotoBar();
  }

  private setPhotoMode(active: boolean): void {
    if (this.photoMode === active) return;
    if (active && (this.isPaused || this.dialogueOpen || this.dead)) return;
    if (active && this.maps.isWorldMapOpen) this.maps.setWorldMapOpen(false);
    this.photoMode = active;
    document.body.classList.toggle('photo-active', active);
    document.getElementById('photo-bar')?.setAttribute('aria-hidden', active ? 'false' : 'true');
    // Lock gameplay controls but leave canvas drag/pinch alive for the orbit.
    // Order matters: lookOnly must be cleared before unlocking on the way out,
    // otherwise the next per-frame button refresh would lock them again.
    if (active) {
      this.input.setLookOnly(true);
      this.input.setControlsEnabled(false);
    } else {
      this.input.setLookOnly(false);
      // Do not unlock controls still owned by dialogue, death, pause or a
      // sequence; the shared button-label rules decide what is safe to enable.
      this.updateButtonLabels();
    }
    if (active) {
      const position =
        this.mode === 'drive' && this.activeVehicle
          ? this.activeVehicle.group.position
          : this.player.group.position;
      const ganoDistance = Math.hypot(position.x - GANO_BILLBOARD.x, position.z - GANO_BILLBOARD.z);
      const appDistance = Math.hypot(position.x - APP_BILLBOARD.x, position.z - APP_BILLBOARD.z);
      this.photoCtl.setPreset(appDistance < ganoDistance ? 1 : 0);
      this.photoCtl.orbit = true;
      document.getElementById('photo-bar')?.classList.remove('is-hidden');
      this.refreshPhotoBar();
    } else {
      this.cameraCtl.snapNext = true;
      document.getElementById('photo-toast')?.classList.remove('show');
    }
    this.audio.ui();
  }

  private refreshPhotoBar(): void {
    const label = document.getElementById('photo-preset');
    if (label) label.textContent = this.photoCtl.presetLabel;
    const orbit = document.getElementById('photo-orbit');
    if (orbit) orbit.textContent = this.photoCtl.orbit ? 'ORBIT ON' : 'ORBIT OFF';
    const speed = document.getElementById('photo-speed');
    if (speed) speed.textContent = this.photoCtl.slowMotion ? 'SLOW' : 'NORMAL';
    this.refreshPhotoTimeButton();
  }

  private refreshPhotoTimeButton(): void {
    const time = document.getElementById('photo-time');
    if (time) time.textContent = this.daylight < 0.3 ? 'DAY' : 'NIGHT';
  }

  /** One tap jumps to a lit night so the LED walls and street lamps are visible. */
  private togglePhotoTime(): void {
    if (!this.photoMode) return;
    const toNight = this.daylight >= 0.3;
    const date = new Date(this.gameClockMs);
    date.setHours(toNight ? 21 : 13, 0, 0, 0);
    this.gameClockMs = date.getTime();
    this.lightingMinute = -1;
    this.clockSecond = -1;
    this.updateTimeOfDay();
    this.updateClock();
    this.syncBillboardNightFactor();
    this.showPhotoToast(toNight ? 'NIGHT FALLS · SNAP AWAY' : 'DAY BREAKS · SNAP AWAY');
    this.refreshPhotoBar();
  }

  private syncBillboardNightFactor(): void {
    const nightFactor = 1 - this.daylight;
    this.billboard?.setNightFactor(nightFactor);
    this.slideshowBillboard?.setNightFactor(nightFactor);
  }

  /**
   * Renders one fresh frame and composites it into a branded share card. The
   * download is optional so the smoke test can inspect the PNG without saving.
   */
  capturePhotoCard(options: { download?: boolean } = {}): string | null {
    if (!this.photoMode) return null;
    this.updatePhotoCamera(1 / 60);
    // WebGL clears its drawing buffer after compositing, so render and read in
    // the same task. preserveDrawingBuffer would cost fill rate every frame.
    this.renderer.render(this.scene, this.camera);
    const date = new Date(this.gameClockMs);
    const hour = date.getHours() % 12 || 12;
    const time = `${hour}:${String(date.getMinutes()).padStart(2, '0')} ${date.getHours() >= 12 ? 'PM' : 'AM'}`;
    const zone = this.ui.zone?.textContent?.trim() ||
      this.city.districtAt(this.player.group.position.x, this.player.group.position.z) ||
      'Kano';
    const dataUrl = createPhotoCard(this.renderer.domElement, {
      zone,
      time,
      phase: this.nightMode ? 'NIGHT' : this.daylight < 0.62 ? 'TWILIGHT' : 'DAY'
    });
    if (options.download !== false) {
      downloadPhotoCard(dataUrl, `9ja-roam-${date.getTime()}.png`);
    }
    this.showPhotoToast('SAVED · SHARE IT');
    return dataUrl;
  }

  /** Driven by the render loop so the orbit keeps real-time smoothing while
   *  the simulated world is slowed down. Public for the browser smoke test. */
  updatePhotoCamera(dt: number): void {
    if (!this.photoMode) return;
    this.photoCtl.update(this.camera, dt);
  }

  private setHint(text: string): void {
    if (this.hudHint) {
      this.hudHint.textContent = text;
      this.hudHint.style.opacity = '1';
      this.hintTimer = 7;
    }
  }

  private showToast(text: string): void {
    if (!this.ui.toast) return;
    this.ui.toast.textContent = text;
    this.ui.toast.classList.add('show');
    this.toastTimer = 3.2;
  }

  /** The recovery card is owned solely by the WebGL context lifecycle. */
  private setGraphicsRecoveryVisible(visible: boolean): void {
    const overlay = this.ui.graphicsRecovery;
    if (!overlay) return;
    overlay.classList.toggle('open', visible);
    overlay.setAttribute('aria-hidden', visible ? 'false' : 'true');
  }

  /** Photo mode hides the normal HUD toast, so its feedback lives above it. */
  private showPhotoToast(text: string): void {
    const toast = document.getElementById('photo-toast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('show');
    window.clearTimeout(this.photoToastTimer);
    this.photoToastTimer = window.setTimeout(() => toast.classList.remove('show'), 2200);
  }

  private showDialogue(title: string, body: string, options: DialogueOption[]): void {
    this.dialogueOpen = true;
    this.setPauseReason('dialogue', true);
    this.input.reset();
    this.disableAllButtons();
    if (this.ui.dialog) this.ui.dialog.classList.add('open');
    if (this.ui.dialogTitle) this.ui.dialogTitle.textContent = title;
    if (this.ui.dialogBody) this.ui.dialogBody.textContent = body;
    const actions = this.ui.dialogActions;
    if (actions) {
      actions.replaceChildren();
      for (const option of options) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'dialog-btn';
        button.textContent = option.label;
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          option.action();
        });
        actions.append(button);
      }
    }
    this.audio.ui();
  }

  private closeDialogue(): void {
    if (!this.dialogueOpen) return;
    this.dialogueOpen = false;
    this.setPauseReason('dialogue', false);
    this.ui.dialog?.classList.remove('open');
    this.input.reset();
  }

  private disableAllButtons(): void {
    this.input.setControlsEnabled(false);
  }

  private updateButtonLabels(): void {
    const input = this.input;

    if (
      this.dead || this.dialogueOpen || this.photoMode || this.isPaused ||
      this.siteSeq || this.mode === 'entering' || this.mode === 'exiting'
    ) {
      input.setControlsEnabled(false);
      return;
    }

    input.setControlsEnabled(true);
    input.setWeaponState(this.weapons.spec.name, this.player.armed);

    if (this.mode === 'falling') {
      input.setControlMode('fall');
      return;
    }

    if (this.mode === 'drive') {
      const vehicle = this.activeVehicle;
      if (vehicle?.kind === 'helicopter') input.setControlMode('heli');
      else if (vehicle?.kind === 'plane') input.setControlMode('plane');
      else input.setControlMode('car');
      return;
    }

    if (this.mode === 'passenger') {
      input.setControlMode('passenger');
      return;
    }

    input.setControlMode('foot');
    // The contextual actions stay hidden until there is something to use.
    input.setEnterVisible(Boolean(this.currentInteraction) || this.inside || this.houseDoorPrompt);
    const vehicle = this.currentInteraction?.vehicle;
    input.setPassengerVisible(Boolean(vehicle?.access?.seats?.length));
  }

  private updateClock(): void {
    const now = new Date(this.gameClockMs);
    const second = now.getSeconds();
    const stamp = Math.floor(now.getTime() / 1000);
    if (stamp === this.clockSecond) return;
    this.clockSecond = stamp;
    if (this.ui.clockTime) {
      const hour12 = now.getHours() % 12 || 12;
      this.ui.clockTime.textContent =
        `${hour12}:${String(now.getMinutes()).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
    }
    if (this.ui.clockPeriod) {
      this.ui.clockPeriod.textContent = now.getHours() >= 12 ? 'PM' : 'AM';
    }
    if (this.ui.clockPhase) {
      this.ui.clockPhase.textContent = this.nightMode
        ? 'NIGHT'
        : this.daylight < 0.62
          ? 'TWILIGHT'
          : 'DAY';
      this.ui.clockPhase.classList.toggle('night', this.nightMode);
    }
    if (this.photoMode) this.refreshPhotoTimeButton();
  }

  private updateHud(dt: number): void {
    if (this.hudSpeed) {
      const kmh = this.mode === 'drive' ? Math.abs(this.carSpeed) * 3.6 : this.player.speed * 3.6;
      this.hudSpeed.textContent = `${Math.round(kmh)} km/h`;
    }
    if (this.hudDiag) {
      const position =
        this.mode === 'drive' && this.activeVehicle ? this.activeVehicle.group.position : this.player.group.position;
      this.hudDiag.textContent = `mode ${this.mode}${this.inside ? ' (interior)' : ''}\nfps ${Math.round(this.fps)}\npos ${position.x.toFixed(1)}, ${position.z.toFixed(1)}\nalive ${this.dead ? 'no' : 'yes'} \u00b7 hp ${Math.round(this.health.hp)} \u00b7 ap ${Math.round(this.armour)}\nwanted ${this.wanted.toFixed(1)} \u00b7 money \u20a6${this.money}\ntraffic ${this.traffic.activeCount} \u00b7 peds ${this.pedestrians.aliveCount}\nthugs ${this.thugs.aliveCount} \u00b7 police ${this.police.officerCount} \u00b7 patrol ${this.police.patrolCount}\nt ${this.elapsed.toFixed(1)}s\ndpr ${this.renderer.getPixelRatio().toFixed(2)} \u00b7 calls ${this.renderer.info.render.calls} \u00b7 tris ${(this.renderer.info.render.triangles / 1000).toFixed(0)}k`;
    }

    if (this.ui.healthFill) {
      const pct = clamp(this.health.hp / this.health.maxHp, 0, 1) * 100;
      this.ui.healthFill.style.width = `${pct}%`;
      this.ui.healthFill.classList.toggle('low', pct < 30);
    }
    if (this.ui.healthText) this.ui.healthText.textContent = `${Math.max(0, Math.ceil(this.health.hp))}`;
    if (this.ui.armourFill) {
      const pct = clamp(this.armour / 100, 0, 1) * 100;
      this.ui.armourFill.style.width = `${pct}%`;
    }
    if (this.ui.armourText) this.ui.armourText.textContent = `${Math.round(this.armour)}`;
    if (this.ui.carRow) {
      const car = this.mode === 'drive' ? this.activeVehicle : null;
      if (car) {
        this.ui.carRow.style.display = 'flex';
        const max = car.maxHealth ?? this.vehicleHealthCap(car);
        const hp = car.health ?? max;
        const pct = clamp(hp / max, 0, 1) * 100;
        if (this.ui.carFill) {
          this.ui.carFill.style.width = `${pct}%`;
          this.ui.carFill.classList.toggle('low', pct < 30);
        }
        if (this.ui.carText) this.ui.carText.textContent = `${Math.max(0, Math.ceil(hp))}`;
      } else {
        this.ui.carRow.style.display = 'none';
      }
    }
    if (this.ui.fuelRow) {
      const car = this.mode === 'drive' ? this.activeVehicle : null;
      if (car) {
        this.ui.fuelRow.style.display = 'flex';
        const capacity = car.maxFuel ?? 100;
        const fuel = clamp(car.fuel ?? capacity, 0, capacity);
        const pct = capacity > 0 ? (fuel / capacity) * 100 : 0;
        if (this.ui.fuelFill) {
          this.ui.fuelFill.style.width = `${pct}%`;
          this.ui.fuelFill.classList.toggle('low', pct < 20);
        }
        if (this.ui.fuelText) this.ui.fuelText.textContent = `${Math.floor(fuel)}`;
      } else {
        this.ui.fuelRow.style.display = 'none';
      }
    }
    if (this.ui.nitroRow) {
      const car = this.mode === 'drive' ? this.activeVehicle : null;
      const isCar = !!car && !isMotorcycle(car) && !car.kind;
      if (isCar && car) {
        this.ui.nitroRow.style.display = 'flex';
        const max = car.nitroMax ?? 1;
        const pct = clamp((car.nitro ?? max) / max, 0, 1) * 100;
        if (this.ui.nitroFill) {
          this.ui.nitroFill.style.width = `${pct}%`;
          this.ui.nitroFill.classList.toggle('boosting', this.nitroBoostInput > 0.05);
          this.ui.nitroFill.classList.toggle('low', pct < 20);
        }
        if (this.ui.nitroText) this.ui.nitroText.textContent = `${Math.floor(pct)}`;
      } else {
        this.ui.nitroRow.style.display = 'none';
      }
    }
    if (this.ui.money) this.ui.money.textContent = `\u20a6${this.money.toLocaleString('en-NG')} CASH`;
    if (this.ui.bankBalance) {
      this.ui.bankBalance.textContent = `BANK \u20a6${this.bankBalance.toLocaleString('en-NG')}`;
    }
    if (this.ui.wanted) {
      const stars = Math.min(5, Math.floor(this.wanted));
      this.ui.wanted.textContent = '\u2605'.repeat(stars) + '\u2606'.repeat(5 - stars);
      this.ui.wanted.classList.toggle('active', stars > 0);
    }
    if (this.ui.weapon) {
      this.ui.weapon.textContent = this.player.armed ? this.weapons.spec.name.toUpperCase() : 'FISTS';
    }
    if (this.ui.ammo) {
      if (!this.player.armed) this.ui.ammo.textContent = '\u2014';
      else if (this.weapons.isMelee) this.ui.ammo.textContent = '\u221e';
      else if (this.weapons.reloading) this.ui.ammo.textContent = 'RELOADING';
      else this.ui.ammo.textContent = `${this.weapons.magazine} / ${this.weapons.reserve}`;
    }

    const active = this.progression.active;
    const next = this.progression.nextMission();
    if (this.ui.objectiveTitle && this.ui.objectiveBody) {
      const objectivePanel = this.ui.objectiveTitle.closest('#objective') as HTMLElement | null;
      if (active) {
        if (objectivePanel) objectivePanel.style.display = '';
        this.ui.objectiveTitle.textContent = active.title.toUpperCase();
        let body = this.progression.activeObjective();
        const progress = this.progression.progressText();
        if (progress) body += ` \u00b7 ${progress}`;
        if (this.inside) body += ' \u00b7 Leave the building';
        else {
          const marker = this.progression.objectivePosition();
          if (marker) {
            const distance = Math.hypot(
              this.player.group.position.x - marker.x,
              this.player.group.position.z - marker.z
            );
            body += ` \u00b7 ${Math.round(distance)}m`;
          }
        }
        this.ui.objectiveBody.textContent = body;
      } else if (next) {
        // The giver beacon and map already point the way; keep the centre
        // screen clear instead of nagging with "NEXT: ... Talk to Alhaji".
        if (objectivePanel) objectivePanel.style.display = 'none';
        this.ui.objectiveTitle.textContent = '';
        this.ui.objectiveBody.textContent = '';
      } else {
        if (objectivePanel) objectivePanel.style.display = '';
        this.ui.objectiveTitle.textContent = 'ALL MISSIONS COMPLETE';
        this.ui.objectiveBody.textContent = 'The streets are yours.';
      }
    }

    const raceDef = active?.isRace ? active : null;
    if (this.raceHud) this.raceHud.hidden = !raceDef;
    if (raceDef) {
      const checkpoints = this.progression.activeCheckpoints();
      const gate = checkpoints.findIndex((checkpoint) => checkpoint.active) + 1;
      const stats = this.progression.activeStats();
      const best = this.progression.bestTimeFor(raceDef.id);
      if (this.raceTimer) this.raceTimer.textContent = `${stats.elapsed.toFixed(1)}s`;
      if (this.raceBest) {
        this.raceBest.textContent = best ? `BEST ${best.toFixed(1)}s` : 'BEST —';
      }
      if (this.raceGate) {
        this.raceGate.textContent = checkpoints.length
          ? `GATE ${gate}/${checkpoints.length}`
          : '';
      }
    }
    if (this.raceCountdown) {
      const status = raceDef ? this.progression.activeRaceStatus() : null;
      const countdown = raceDef ? this.progression.activeCountdown() : null;
      if (status === 'staging') {
        this.raceCountdown.textContent = 'START';
        this.raceCountdown.hidden = false;
      } else if (countdown !== null && countdown > 0) {
        this.raceCountdown.textContent = String(Math.ceil(countdown));
        this.raceCountdown.hidden = false;
      } else if (raceDef && this.elapsed < this.raceGoUntil) {
        this.raceCountdown.textContent = 'GO!';
        this.raceCountdown.hidden = false;
      } else {
        this.raceCountdown.hidden = true;
      }
    }

    let promptText = '';
    if (!this.dead && !this.dialogueOpen) {
      if (this.mode === 'drive' && this.garageBayContains(this.activeVehicle)) {
        promptText = this.garageServiceReady(this.activeVehicle)
          ? 'B  SERVICE VEHICLE · ₦150'
          : 'STOP INSIDE GARAGE · B SERVICE';
      } else if (this.mode === 'drive' && this.garageEntranceNear(this.activeVehicle)) {
        promptText = 'GARAGE AHEAD · DRIVE INSIDE TO SERVICE';
      } else if (this.mode === 'drive' && this.fuelStationNearby(this.activeVehicle)) {
        promptText = Math.abs(this.carSpeed) <= 1.4
          ? 'B  REFUEL AT NATIONAL FUEL STATION'
          : 'STOP AT THE PUMP · B REFUEL';
      } else if (this.mode === 'drive' && this.fuelStationApproaching(this.activeVehicle)) {
        promptText = 'NATIONAL FUEL STATION AHEAD · SLOW DOWN TO REFUEL';
      } else if (this.inside && this.currentInteriorPoint) {
        promptText = `B  ${this.currentInteriorPoint.label}`;
      } else if (!this.inside && this.currentInteraction) {
        const interaction = this.currentInteraction;
        if (interaction.kind === 'giver' && interaction.mission) {
          promptText = `B  TALK TO ${interaction.mission.giverName.toUpperCase()}`;
        } else if (interaction.kind === 'person' && interaction.person) {
          promptText = `B  TALK TO ${interaction.person.name.toUpperCase()}`;
        } else if (interaction.kind === 'site' && interaction.site) {
          promptText = `B  OPEN DOOR \u00b7 ${interaction.site.label}`;
        } else if (interaction.kind === 'fuel') {
          promptText = 'B  BUY JERRYCAN FOR NEARBY VEHICLE';
        } else if (interaction.kind === 'transit') {
          promptText = `B  DANFO ROUTE · ₦${DANFO_FARE}`;
        } else if (interaction.kind === 'rail') {
          promptText = `B  BOARD TRAIN · ₦${TRAIN_FARE}`;
        } else if (interaction.kind === 'armour') {
          promptText = 'B  TAKE ARMOUR VEST';
        } else if (interaction.kind === 'checkpoint' && interaction.checkpoint) {
          promptText = `B  TALK TO ${interaction.checkpoint.label}`;
        } else if (interaction.kind === 'vehicle' && interaction.vehicle?.access) {
          const hijack = this.traffic.contains(interaction.vehicle);
          const board = interaction.vehicle.access.seats?.length
            ? ' · V BOARD AS PASSENGER'
            : '';
          promptText = `B  ${hijack ? 'HIJACK' : 'ENTER'} THE ${interaction.vehicle.access.label}${board}`;
        }
      }
    }
    if (this.ui.prompt) {
      this.ui.prompt.textContent = promptText;
      this.ui.prompt.classList.toggle('visible', Boolean(promptText));
    }

    if (this.ui.zone) {
      this.ui.zone.textContent = this.inside && this.activeInterior
        ? this.activeInterior.site.label
        : this.city.districtAt(this.player.group.position.x, this.player.group.position.z);
    }
    if (this.ui.locationSub) {
      const home = this.city.properties.find((property) => property.siteId === this.homePropertyId);
      const atHome = this.inside && this.activeInterior
        ? this.ownedProperties.has(this.activeInterior.site.id)
        : !!home && Math.hypot(
            this.player.group.position.x - home.entranceX,
            this.player.group.position.z - home.entranceZ
          ) < 14;
      this.ui.locationSub.textContent = atHome ? 'MY HOME' : this.inside ? 'INTERIOR' : 'KANO';
    }

    if (this.ui.signal) {
      const info = this.inside ? null : this.traffic.nearestSignal(this.player.group.position);
      if (info && info.distance < 60) {
        this.ui.signal.classList.add('visible');
        this.ui.signal.dataset.state = info.state;
        if (this.ui.signalState) this.ui.signalState.textContent = info.state.toUpperCase();
        if (this.ui.signalCount) this.ui.signalCount.textContent = `${Math.max(0, Math.ceil(info.remaining))}`;
      } else {
        this.ui.signal.classList.remove('visible');
      }
    }

    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.ui.toast?.classList.remove('show');
    }

    if (this.damageFlash > 0) {
      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.6);
      if (this.ui.flash) this.ui.flash.style.opacity = String(this.damageFlash * 0.7);
    }

    if (this.hintTimer > 0) {
      this.hintTimer -= dt;
      if (this.hintTimer <= 0 && this.hudHint) this.hudHint.style.opacity = '0';
    }
  }

  private mapWorldSnapshot(): MapWorldView {
    const view = this.mapSnapshot;
    const driving = this.mode === 'drive' && this.activeVehicle !== null;
    view.city = this.city;
    view.focus.copy(driving ? this.activeVehicle!.group.position : this.player.group.position);
    view.heading = driving ? this.carYaw : this.player.yaw;
    view.cameraYaw = this.cameraCtl.yaw;
    view.driving = driving;
    view.inside = this.inside;
    view.interior = this.interiors.activeInterior;
    view.ownedProperties = this.ownedProperties;

    const pickups = this.mapPickupMarks;
    let pickupCount = 0;
    for (const pickup of this.armourPickups) {
      const mark = pickups[pickupCount] ?? (pickups[pickupCount] = { x: 0, z: 0, taken: false });
      mark.x = pickup.x;
      mark.z = pickup.z;
      mark.taken = pickup.taken;
      pickupCount += 1;
    }
    pickups.length = pickupCount;
    view.armourPickups = pickups;

    const traffic = this.mapTrafficPositions;
    let trafficCount = 0;
    for (const car of this.traffic.list) {
      if (car.scheduledIdle) continue;
      traffic[trafficCount++] = car.rig.group.position;
    }
    traffic.length = trafficCount;
    view.traffic = traffic;

    const police = this.mapPolicePositions;
    let policeCount = 0;
    if (this.police.carEngaged) police[policeCount++] = this.police.carGroup.position;
    for (const officer of this.police.activeOfficers) {
      if (officer.state === 'dead') continue;
      police[policeCount++] = officer.position;
    }
    police.length = policeCount;
    view.police = police;

    const vehicles = this.mapVehicleMarks;
    let vehicleCount = 0;
    for (const vehicle of this.drivableVehicles) {
      const mark = vehicles[vehicleCount] ?? (vehicles[vehicleCount] = {
        position: vehicle.group.position,
        active: false
      });
      mark.position = vehicle.group.position;
      mark.active = vehicle === this.activeVehicle;
      vehicleCount += 1;
    }
    vehicles.length = vehicleCount;
    view.drivable = vehicles;

    const activeDef = this.progression.active;
    view.objective = this.progression.objectivePosition();
    // Any checkpoint stage gets gates on the map, not only timed races: the
    // Hot Pursuit underpass route needs the same numbered guidance.
    const missionCheckpoints = this.progression.activeCheckpoints();
    const gateIndex = missionCheckpoints.length
      ? missionCheckpoints.findIndex((checkpoint) => checkpoint.active)
      : -1;
    view.objectiveLetter = activeDef
      ? gateIndex >= 0
        ? String(gateIndex + 1)
        : labelInitial(this.progression.activeTargetLabel())
      : null;
    view.missionActive = activeDef !== null;
    const raceMarks = this.mapRaceCheckpoints;
    let raceCount = 0;
    for (const checkpoint of missionCheckpoints) {
      const mark = raceMarks[raceCount] ?? (raceMarks[raceCount] = {
        x: checkpoint.x,
        z: checkpoint.z,
        index: checkpoint.index,
        label: checkpoint.label,
        active: checkpoint.active,
        cleared: checkpoint.cleared
      });
      mark.x = checkpoint.x;
      mark.z = checkpoint.z;
      mark.index = checkpoint.index;
      mark.label = checkpoint.label;
      mark.active = checkpoint.active;
      mark.cleared = checkpoint.cleared;
      raceCount += 1;
    }
    raceMarks.length = raceCount;
    view.raceCheckpoints = raceMarks;
    const next = this.progression.nextMission();
    if (next) {
      this.mapNextGiver.x = next.giverX;
      this.mapNextGiver.z = next.giverZ;
      view.nextGiver = this.mapNextGiver;
      view.nextGiverLetter = labelInitial(next.giverName);
    } else {
      view.nextGiver = null;
      view.nextGiverLetter = null;
    }
    view.markerTime = this.markerTime;
    view.wanted = this.wanted;
    view.elapsed = this.elapsed;
    return view;
  }
}

/** First visible letter of a mission giver or target label, upper-cased. */
function labelInitial(text: string | undefined | null): string {
  return (text ?? '').trim().charAt(0).toUpperCase() || '?';
}

function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

function roadAxisForYaw(yaw: number): 'x' | 'z' {
  return Math.abs(Math.sin(yaw)) > Math.abs(Math.cos(yaw)) ? 'x' : 'z';
}

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}
