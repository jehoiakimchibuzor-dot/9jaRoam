import * as THREE from 'three';
import {
  CROSS_ZS,
  DUNES_MAX_X,
  DUNES_MAX_Z,
  DUNES_MIN_X,
  DUNES_MIN_Z,
  EAST_ROAD_X,
  LAKE_MAX_X,
  LAKE_MAX_Z,
  LAKE_MIN_X,
  LAKE_MIN_Z,
  MANSION_PLOT_HALF_X,
  MANSION_PLOT_HALF_Z,
  MANSION_X,
  MANSION_Z,
  PLATEAU_MAX_X,
  PLATEAU_MAX_Z,
  PLATEAU_MIN_X,
  PLATEAU_MIN_Z,
  ROAD_LENGTH,
  SAVANNA_MAX_X,
  SAVANNA_MAX_Z,
  SAVANNA_MIN_X,
  SAVANNA_MIN_Z,
  SOUTH_CROSS_ZS,
  SOUTH_STATE_MAX_X,
  SOUTH_STATE_MAX_Z,
  SOUTH_STATE_MIN_X,
  SOUTH_STATE_MIN_Z,
  WEST_DISTRICT_MAX_X,
  WEST_DISTRICT_MIN_X,
  WEST_SHORE_X,
  WORLD_HALF_X,
  type City,
  type CitySite,
  type RailStation,
  type TransitStop
} from '../world/City.ts';
import { KANO_LANDMARKS } from '../world/KanoLandmarks.ts';
import type { InteriorInstance } from '../world/Interiors.ts';
import { APP_BILLBOARD, GANO_BILLBOARD } from '../world/BillboardLocations.ts';
import { clamp } from './Physics.ts';
import type { RoadEdge } from '../world/RoadNetwork.ts';

/** Draws canonical network edges; both maps use identical road extents. */
function strokeNetworkEdges(
  ctx: CanvasRenderingContext2D,
  edges: readonly RoadEdge[],
  scale: number,
  project: (x: number, z: number) => [number, number],
  colorFor: (edge: RoadEdge) => string
): void {
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const edge of edges) {
    const [x0, y0] = project(edge.ax, edge.az);
    const [x1, y1] = project(edge.bx, edge.bz);
    ctx.strokeStyle = colorFor(edge);
    ctx.lineWidth = Math.max(1, edge.halfWidth * 2 * scale);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
}
import type { ThemeName } from './ThemeService.ts';
import {
  MAP_PADDING,
  mapPixelToWorld,
  paletteForTheme,
  worldMapTransformFor,
  type WorldMapTransform
} from './MapGeometry.ts';

export interface BillboardPin {
  x: number;
  z: number;
  letter: string;
  label: string;
  color: string;
}

const BILLBOARD_PINS: readonly BillboardPin[] = [
  { ...GANO_BILLBOARD, letter: 'G', label: 'GANO', color: '#55e18c' },
  { ...APP_BILLBOARD, letter: 'S', label: 'APP', color: '#78c6ef' }
];

/** Static world-map indicator for the exterior-only mansion plot. */
export interface MansionMapPin {
  x: number;
  z: number;
  letter: string;
  label: string;
  color: string;
}

export const MANSION_MAP_PIN: MansionMapPin = {
  x: MANSION_X,
  z: MANSION_Z,
  letter: 'M',
  label: 'RIJIYAR LEMO MANSION',
  color: '#ffe0a3'
};

function isMansionPin(x: number, z: number): boolean {
  return (
    Math.abs(x - MANSION_X) <= MANSION_PLOT_HALF_X + 4 &&
    Math.abs(z - MANSION_Z) <= MANSION_PLOT_HALF_Z + 4
  );
}

export interface MapPickup {
  x: number;
  z: number;
  taken: boolean;
}

export interface MapVehicleMark {
  position: THREE.Vector3;
  active: boolean;
}

export interface MapRaceCheckpoint {
  x: number;
  z: number;
  index: number;
  label: string;
  active: boolean;
  cleared: boolean;
}

type MapPoint = (x: number, z: number) => [number, number];

export interface RaceMapPalette {
  route: string;
  gate: string;
  active: string;
  cleared: string;
}

/** Draws the ordered race spine and numbered gates on either map canvas. */
export function drawRaceRoute(
  ctx: CanvasRenderingContext2D,
  checkpoints: readonly MapRaceCheckpoint[],
  map: MapPoint,
  radius: number,
  fontSize: number,
  pulse: number,
  colors: RaceMapPalette
): void {
  if (!checkpoints.length) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = colors.route;
  ctx.lineWidth = Math.max(1.5, radius * 0.4);
  ctx.beginPath();
  checkpoints.forEach((checkpoint, index) => {
    const [x, y] = map(checkpoint.x, checkpoint.z);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  for (const checkpoint of checkpoints) {
    const [x, y] = map(checkpoint.x, checkpoint.z);
    const ring = radius + (checkpoint.active ? Math.sin(pulse * 4) * 1.2 : 0);
    ctx.fillStyle = checkpoint.cleared
      ? colors.cleared
      : checkpoint.active
        ? colors.active
        : colors.gate;
    ctx.beginPath();
    ctx.arc(x, y, ring, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = colors.gate;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = checkpoint.cleared || checkpoint.active ? colors.gate : colors.active;
    ctx.font = `700 ${fontSize}px Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(checkpoint.index + 1), x, y + 0.5);
  }
  ctx.restore();
}

/**
 * Everything the map needs from the running game. Game fills one reusable
 * snapshot per redraw so map code never reaches into gameplay systems.
 */
export interface MapWorldView {
  city: City;
  focus: THREE.Vector3;
  heading: number;
  cameraYaw: number;
  driving: boolean;
  inside: boolean;
  interior: InteriorInstance | null;
  ownedProperties: ReadonlySet<string>;
  armourPickups: readonly MapPickup[];
  traffic: readonly THREE.Vector3[];
  police: readonly THREE.Vector3[];
  drivable: readonly MapVehicleMark[];
  objective: THREE.Vector3 | null;
  objectiveLetter: string | null;
  missionActive: boolean;
  raceCheckpoints: readonly MapRaceCheckpoint[];
  nextGiver: { x: number; z: number } | null;
  nextGiverLetter: string | null;
  markerTime: number;
  wanted: number;
  elapsed: number;
}

export interface MapRendererDeps {
  getWorld: () => MapWorldView;
  getTheme: () => ThemeName;
  now: () => number;
  setTimeout: (handler: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  devicePixelRatio: () => number;
  resetInput: () => void;
}

export interface MapRendererElements {
  minimap: HTMLCanvasElement | null;
  modeChip: HTMLElement | null;
  panel: HTMLElement | null;
  canvas: HTMLCanvasElement | null;
  close: HTMLElement | null;
  clear: HTMLElement | null;
  zoomIn: HTMLElement | null;
  zoomOut: HTMLElement | null;
  reset: HTMLElement | null;
  destination: HTMLElement | null;
}

export class MapRenderer {
  private readonly deps: MapRendererDeps;
  private elements: MapRendererElements | null = null;
  private minimapCtx: CanvasRenderingContext2D | null = null;
  private minimapDrawnAt = -1;
  private minimapZoom = 1;
  private minimapHeadingUp = true;
  private minimapPointers = new Map<number, { x: number; y: number }>();
  private minimapPinchDistance = 0;
  private minimapPinchGesture = false;
  private minimapTapTimer: number | null = null;
  private minimapLastTapAt = -9999;
  private worldMapCtx: CanvasRenderingContext2D | null = null;
  private worldMapOpen = false;
  private worldMapZoom = 1;
  private worldMapPanX = 0;
  private worldMapPanY = 0;
  private mapPointers = new Map<number, { x: number; y: number }>();
  private mapDragStart: { pointerId: number; x: number; y: number; panX: number; panY: number } | null = null;
  private mapDragGesture = false;
  private mapPinchDistance = 0;
  private mapPinchGesture = false;
  private pinnedWaypoint: THREE.Vector3 | null = null;

  constructor(deps: MapRendererDeps) {
    this.deps = deps;
  }

  get isWorldMapOpen(): boolean {
    return this.worldMapOpen;
  }

  /** Static billboard destinations shared with the camera presets. */
  get billboardPins(): readonly BillboardPin[] {
    return BILLBOARD_PINS;
  }

  /** The always-visible mansion indicator used by both map canvases. */
  get mansionPin(): MansionMapPin {
    return MANSION_MAP_PIN;
  }

  /** Bind the map canvases and controls once the DOM has been built. */
  attach(elements: MapRendererElements): void {
    this.elements = elements;
    this.minimapCtx = elements.minimap?.getContext('2d') ?? null;
    this.worldMapCtx = elements.canvas?.getContext('2d') ?? null;
    this.bindEvents(elements);
    this.updateMapDestinationLabel();
  }

  /** Called when the UI theme changes: map colours live here, not in the 3D stage. */
  invalidate(): void {
    this.minimapDrawnAt = -1;
    this.drawMinimap();
    this.drawWorldMap();
  }

  clearPin(): void {
    this.pinnedWaypoint = null;
    this.updateMapDestinationLabel();
    this.drawMinimap();
    this.drawWorldMap();
  }

  setWorldMapOpen(open: boolean): void {
    this.worldMapOpen = open;
    this.elements?.panel?.classList.toggle('open', open);
    this.elements?.panel?.setAttribute('aria-hidden', String(!open));
    if (open) {
      this.deps.resetInput();
      this.fitWorldMapCanvas();
      const { width, height } = this.worldMapCanvasSize();
      this.constrainWorldMapPan(width, height);
      this.drawWorldMap();
    }
  }

  private bindEvents(elements: MapRendererElements): void {
    const minimap = elements.minimap;
    if (minimap) {
      const cancelTapOpen = (): void => {
        if (this.minimapTapTimer !== null) {
          this.deps.clearTimeout(this.minimapTapTimer);
          this.minimapTapTimer = null;
        }
      };
      minimap.addEventListener('pointerdown', (event: PointerEvent) => {
        if (this.minimapPointers.size === 0) cancelTapOpen();
        this.minimapPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        minimap.setPointerCapture(event.pointerId);
        if (this.minimapPointers.size >= 2) {
          this.minimapPinchGesture = true;
          const [first, second] = [...this.minimapPointers.values()];
          this.minimapPinchDistance = Math.hypot(first.x - second.x, first.y - second.y);
        }
        event.preventDefault();
      });
      minimap.addEventListener('pointermove', (event: PointerEvent) => {
        if (!this.minimapPointers.has(event.pointerId)) return;
        this.minimapPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (!this.minimapPinchGesture || this.minimapPointers.size < 2) return;
        const [first, second] = [...this.minimapPointers.values()];
        const distance = Math.hypot(first.x - second.x, first.y - second.y);
        if (this.minimapPinchDistance > 0 && distance > 0) {
          this.minimapZoom = clamp(
            this.minimapZoom * (distance / this.minimapPinchDistance),
            0.6,
            3.4
          );
          this.minimapDrawnAt = -1;
          this.drawMinimap();
        }
        this.minimapPinchDistance = distance;
        event.preventDefault();
      });
      const endMinimapPointer = (event: PointerEvent, allowTap: boolean): void => {
        const wasPinch = this.minimapPinchGesture;
        this.minimapPointers.delete(event.pointerId);
        if (this.minimapPointers.size > 0) return;
        this.minimapPinchGesture = false;
        this.minimapPinchDistance = 0;
        if (wasPinch || !allowTap) return;
        // One tap opens the full city map. A second tap inside the window
        // resets the zoom instead, which is the quick way back out of a
        // pinch. The open is delayed so a double tap never fires both.
        const now = this.deps.now();
        if (now - this.minimapLastTapAt < 320) {
          cancelTapOpen();
          this.minimapLastTapAt = -9999;
          this.minimapZoom = 1;
          this.minimapDrawnAt = -1;
          this.drawMinimap();
          return;
        }
        this.minimapLastTapAt = now;
        cancelTapOpen();
        this.minimapTapTimer = this.deps.setTimeout(() => {
          this.minimapTapTimer = null;
          this.setWorldMapOpen(true);
        }, 280);
      };
      minimap.addEventListener('pointerup', (event: PointerEvent) => endMinimapPointer(event, true));
      minimap.addEventListener('pointercancel', (event: PointerEvent) => endMinimapPointer(event, false));
    }

    elements.modeChip?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.minimapHeadingUp = !this.minimapHeadingUp;
      if (elements.modeChip) elements.modeChip.textContent = this.minimapHeadingUp ? 'HDG' : 'N';
      this.minimapDrawnAt = -1;
      this.drawMinimap();
    });
    elements.panel?.addEventListener('click', (event) => {
      if (event.target === elements.panel) this.setWorldMapOpen(false);
    });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.worldMapOpen) this.setWorldMapOpen(false);
    });
    elements.close?.addEventListener('click', () => this.setWorldMapOpen(false));
    elements.clear?.addEventListener('click', () => this.clearPin());

    const canvas = elements.canvas;
    const toCanvas = (clientX: number, clientY: number): [number, number] => {
      if (!canvas) return [0, 0];
      const bounds = canvas.getBoundingClientRect();
      const borderX = (bounds.width - canvas.clientWidth) / 2;
      const borderY = (bounds.height - canvas.clientHeight) / 2;
      const x = clamp(clientX - bounds.left - borderX, 0, canvas.clientWidth);
      const y = clamp(clientY - bounds.top - borderY, 0, canvas.clientHeight);
      return [
        (x / canvas.clientWidth) * canvas.width,
        (y / canvas.clientHeight) * canvas.height
      ];
    };
    const canvasPoint = (event: PointerEvent | WheelEvent): [number, number] =>
      toCanvas(event.clientX, event.clientY);
    const zoomBy = (factor: number): void => {
      if (!canvas) return;
      this.zoomWorldMap(factor, canvas.width / 2, canvas.height / 2);
    };
    elements.zoomIn?.addEventListener('click', () => zoomBy(1.4));
    elements.zoomOut?.addEventListener('click', () => zoomBy(1 / 1.4));
    elements.reset?.addEventListener('click', () => {
      this.worldMapZoom = 1;
      this.worldMapPanX = 0;
      this.worldMapPanY = 0;
      this.drawWorldMap();
    });

    canvas?.addEventListener('pointerdown', (event: PointerEvent) => {
      if (this.mapPointers.size === 0) {
        this.mapPinchGesture = false;
        this.mapDragGesture = false;
        this.mapDragStart = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          panX: this.worldMapPanX,
          panY: this.worldMapPanY
        };
      }
      this.mapPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.setPointerCapture(event.pointerId);
      if (this.mapPointers.size >= 2) {
        this.mapPinchGesture = true;
        this.mapDragStart = null;
        const [first, second] = [...this.mapPointers.values()];
        this.mapPinchDistance = Math.hypot(first.x - second.x, first.y - second.y);
      }
      event.preventDefault();
    });
    canvas?.addEventListener('pointermove', (event: PointerEvent) => {
      if (!this.mapPointers.has(event.pointerId)) return;
      this.mapPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.mapPinchGesture && this.mapPointers.size >= 2) {
        const [first, second] = [...this.mapPointers.values()];
        const distance = Math.hypot(first.x - second.x, first.y - second.y);
        if (this.mapPinchDistance > 0 && distance > 0) {
          const [anchorX, anchorY] = toCanvas(
            (first.x + second.x) / 2,
            (first.y + second.y) / 2
          );
          this.zoomWorldMap(distance / this.mapPinchDistance, anchorX, anchorY);
        }
        this.mapPinchDistance = distance;
        event.preventDefault();
      } else if (this.mapDragStart?.pointerId === event.pointerId && canvas) {
        const bounds = canvas.getBoundingClientRect();
        const dx = (event.clientX - this.mapDragStart.x) * (canvas.width / bounds.width);
        const dy = (event.clientY - this.mapDragStart.y) * (canvas.height / bounds.height);
        if (Math.hypot(dx, dy) > 5) this.mapDragGesture = true;
        if (this.mapDragGesture) {
          this.worldMapPanX = this.mapDragStart.panX + dx;
          this.worldMapPanY = this.mapDragStart.panY + dy;
          this.constrainWorldMapPan(canvas.width, canvas.height);
          this.drawWorldMap();
          event.preventDefault();
        }
      }
    });
    canvas?.addEventListener('pointerup', (event: PointerEvent) => {
      if (!this.mapPinchGesture && !this.mapDragGesture && this.worldMapCtx && canvas) {
        const [px, py] = canvasPoint(event);
        this.pinnedWaypoint = this.mapToWorld(px, py, canvas.width, canvas.height);
        this.updateMapDestinationLabel();
        this.drawMinimap();
      }
      this.mapPointers.delete(event.pointerId);
      if (this.mapPointers.size === 0) {
        this.mapPinchGesture = false;
        this.mapDragGesture = false;
        this.mapDragStart = null;
        this.mapPinchDistance = 0;
      }
      this.drawWorldMap();
    });
    canvas?.addEventListener('pointercancel', (event: PointerEvent) => {
      this.mapPointers.delete(event.pointerId);
      if (this.mapPointers.size === 0) {
        this.mapPinchGesture = false;
        this.mapDragGesture = false;
        this.mapDragStart = null;
        this.mapPinchDistance = 0;
      }
    });
    canvas?.addEventListener('wheel', (event: WheelEvent) => {
      const [px, py] = canvasPoint(event);
      this.zoomWorldMap(Math.exp(-event.deltaY * 0.0015), px, py);
      event.preventDefault();
    }, { passive: false });
  }

  // The map panel is a flex box, so its real size depends on the phone and the
  // safe areas. Match the canvas backing store to the box that is actually
  // displayed; otherwise the 900x700 bitmap is letterboxed and the city is
  // squeezed into a stamp in the middle of a wide landscape screen.
  private fitWorldMapCanvas(): void {
    const canvas = this.worldMapCtx?.canvas;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const dpr = clamp(this.deps.devicePixelRatio(), 1, 2);
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  private worldMapCanvasSize(): { width: number; height: number } {
    const canvas = this.worldMapCtx?.canvas;
    return { width: canvas?.width ?? 900, height: canvas?.height ?? 700 };
  }

  private updateMapDestinationLabel(): void {
    const label = this.elements?.destination;
    if (!label) return;
    const pin = this.pinnedWaypoint;
    label.textContent = !pin
      ? 'Tap anywhere to pin · drag to pan · pinch or −/+ to zoom'
      : isMansionPin(pin.x, pin.z)
        ? `PINNED · ${MANSION_MAP_PIN.label}`
        : `PINNED · ${this.deps.getWorld().city.districtAt(pin.x, pin.z)}`;
  }

  private worldMapTransform(width: number, height: number): WorldMapTransform {
    return worldMapTransformFor(
      this.deps.getWorld().city,
      this.worldMapZoom,
      this.worldMapPanX,
      this.worldMapPanY,
      width,
      height
    );
  }

  private mapToWorld(px: number, py: number, width: number, height: number): THREE.Vector3 {
    return mapPixelToWorld(this.deps.getWorld().city, this.worldMapTransform(width, height), px, py);
  }

  // Zoom the city map around a point in canvas pixels, the way a pinch or a
  // wheel should feel: the world under the finger stays put while the scale
  // changes. Also used by the +/- buttons (anchored on the canvas centre).
  private zoomWorldMap(factor: number, anchorX: number, anchorY: number): void {
    const ctx = this.worldMapCtx;
    if (!ctx) return;
    const width = ctx.canvas.width;
    const height = ctx.canvas.height;
    const bounds = this.deps.getWorld().city;
    const next = clamp(this.worldMapZoom * factor, 0.5, 8);
    if (Math.abs(next - this.worldMapZoom) < 0.0001) return;
    const before = this.worldMapTransform(width, height);
    const worldX = bounds.worldMinX + (anchorX - before.left) / before.scale;
    const worldZ = bounds.worldMaxZ - (anchorY - before.top) / before.scale;
    this.worldMapZoom = next;
    const after = this.worldMapTransform(width, height);
    this.worldMapPanX =
      anchorX - (worldX - bounds.worldMinX) * after.scale - (width - after.mapWidth) / 2;
    this.worldMapPanY =
      anchorY - (bounds.worldMaxZ - worldZ) * after.scale - (height - after.mapHeight) / 2;
    this.constrainWorldMapPan(width, height);
    this.drawWorldMap();
  }

  private constrainWorldMapPan(width: number, height: number): void {
    const bounds = this.deps.getWorld().city;
    const scale =
      Math.min(
        (width - MAP_PADDING * 2) / (bounds.worldMaxX - bounds.worldMinX),
        (height - MAP_PADDING * 2) / (bounds.worldMaxZ - bounds.worldMinZ)
      ) * this.worldMapZoom;
    const mapWidth = (bounds.worldMaxX - bounds.worldMinX) * scale;
    const mapHeight = (bounds.worldMaxZ - bounds.worldMinZ) * scale;
    const maxPanX = Math.max(0, (mapWidth - width) / 2 + MAP_PADDING);
    const maxPanY = Math.max(0, (mapHeight - height) / 2 + MAP_PADDING);
    this.worldMapPanX = clamp(this.worldMapPanX, -maxPanX, maxPanX);
    this.worldMapPanY = clamp(this.worldMapPanY, -maxPanY, maxPanY);
  }

  drawWorldMap(): void {
    const ctx = this.worldMapCtx;
    if (!ctx) return;
    const world = this.deps.getWorld();
    const city = world.city;
    const { width, height } = ctx.canvas;
    const { left, top, scale, mapWidth, mapHeight } = this.worldMapTransform(width, height);
    const point = (x: number, z: number): [number, number] => [
      // Mirror x: with +z at the top, a true top-down view puts +x on the left.
      left + (city.worldMaxX - x) * scale,
      top + (city.worldMaxZ - z) * scale
    ];
    const rect = (x0: number, x1: number, z0: number, z1: number, color: string): void => {
      const [x, y] = point(x0, z1);
      const [right, bottom] = point(x1, z0);
      ctx.fillStyle = color;
      ctx.fillRect(
        Math.min(x, right),
        Math.min(y, bottom),
        Math.abs(right - x),
        Math.abs(bottom - y)
      );
    };

    const palette = paletteForTheme(this.deps.getTheme());
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = palette.base;
    ctx.fillRect(0, 0, width, height);
    if (city.worldType === 'sabon-gari') {
      rect(city.worldMinX, city.worldMaxX, city.worldMinZ, city.worldMaxZ, palette.land);
    } else {
      rect(city.worldMinX, WEST_DISTRICT_MIN_X, city.worldMinZ, city.worldMaxZ, palette.water);
      rect(WEST_DISTRICT_MIN_X, WEST_DISTRICT_MAX_X, city.worldMinZ, city.worldMaxZ, palette.district);
      rect(WEST_DISTRICT_MAX_X, WEST_SHORE_X, city.worldMinZ, city.worldMaxZ, palette.water);
      rect(WEST_SHORE_X, city.river.minX, city.worldMinZ, city.worldMaxZ, palette.land);
      rect(city.river.minX, city.river.maxX, city.worldMinZ, city.worldMaxZ, palette.river);
      rect(city.river.maxX, city.worldMaxX, city.worldMinZ, city.worldMaxZ, palette.land);
      rect(PLATEAU_MIN_X, PLATEAU_MAX_X, PLATEAU_MIN_Z, PLATEAU_MAX_Z, palette.plateau);
      rect(SAVANNA_MIN_X, SAVANNA_MAX_X, SAVANNA_MIN_Z, SAVANNA_MAX_Z, palette.savanna);
      rect(DUNES_MIN_X, DUNES_MAX_X, DUNES_MIN_Z, DUNES_MAX_Z, palette.dunes);
      rect(LAKE_MIN_X, LAKE_MAX_X, LAKE_MIN_Z, LAKE_MAX_Z, palette.lake);
      rect(
        SOUTH_STATE_MIN_X, SOUTH_STATE_MAX_X,
        SOUTH_STATE_MIN_Z, SOUTH_STATE_MAX_Z,
        palette.district
      );
    }

    for (const building of city.buildings) {
      rect(building.minX, building.maxX, building.minZ, building.maxZ, palette.building);
    }

    ctx.lineCap = 'round';
    // Road extents come from the canonical network, so the full map cannot
    // invent boulevards across the lake, airport or ocean.
    strokeNetworkEdges(
      ctx,
      city.roadNetwork.edges,
      scale,
      point,
      (edge) => edge.layer === 'lake-high-bridge' ? palette.miniBridge : palette.road
    );
    if (city.worldType !== 'sabon-gari') {
      const [railStartX, railStartY] = point(EAST_ROAD_X, -ROAD_LENGTH / 2);
      const [railEndX, railEndY] = point(EAST_ROAD_X, ROAD_LENGTH / 2);
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#79c7a2';
      ctx.lineWidth = Math.max(2, scale * 1.4);
      ctx.beginPath();
      ctx.moveTo(railStartX, railStartY);
      ctx.lineTo(railEndX, railEndY);
      ctx.stroke();
      ctx.restore();
    }

    // Mountain pass and Lake Chad crossing are real road centrelines, so they
    // belong on the map instead of disappearing behind the terrain rectangle.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const road of city.scenicRoads) {
      ctx.strokeStyle = road.elevated ? palette.miniBridge : palette.scenic;
      ctx.lineWidth = Math.max(2, road.halfWidth * 2 * scale);
      ctx.beginPath();
      road.points.forEach(([x, z], index) => {
        const [px, py] = point(x, z);
        if (index === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(240, 218, 135, 0.55)';
      ctx.lineWidth = Math.max(1, scale * 0.45);
      ctx.stroke();
      ctx.restore();
    }

    const districtLabelPositions: Array<[number, number]> = [];
    for (const district of city.districts) {
      if (district.radius < (this.worldMapZoom >= 1.8 ? 25 : 88)) continue;
      const [x, y] = point(district.x, district.z);
      if (districtLabelPositions.some(([px, py]) => Math.hypot(x - px, y - py) < 70)) continue;
      districtLabelPositions.push([x, y]);
      ctx.font = '700 9px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      const labelWidth = ctx.measureText(district.name.toUpperCase()).width + 10;
      ctx.fillStyle = palette.labelBg;
      ctx.fillRect(x - labelWidth / 2, y - 9, labelWidth, 14);
      ctx.fillStyle = palette.labelFg;
      ctx.fillText(district.name.toUpperCase(), x, y);
    }

    for (const landmark of city.worldType === 'sabon-gari' ? [] : KANO_LANDMARKS) {
      const [x, y] = point(landmark.x, landmark.z);
      drawKanoLandmarkMapIcon(ctx, x, y, 14);
      if (this.worldMapZoom < 1.8) continue;
      ctx.save();
      ctx.font = '700 9px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labelWidth = ctx.measureText(landmark.label).width + 8;
      const labelY = y + 18;
      ctx.fillStyle = 'rgba(17, 26, 29, 0.92)';
      ctx.fillRect(x - labelWidth / 2, labelY - 6, labelWidth, 12);
      ctx.fillStyle = '#ffe3a3';
      ctx.fillText(landmark.label, x, labelY);
      ctx.restore();
    }

    const propertySiteIds = new Set(city.properties.map((property) => property.siteId));
    for (const site of city.sites) {
      // Buyable houses get their own ownership-aware icon below.
      if (propertySiteIds.has(site.id)) continue;
      const [x, y] = point(site.x, site.z);
      drawEnterableSiteMapIcon(ctx, site, x, y, 16, this.worldMapZoom >= 1.8);
    }
    for (const property of city.properties) {
      const [x, y] = point(property.x, property.z);
      drawPropertyMapIcon(
        ctx, x, y, 16,
        world.ownedProperties.has(property.siteId),
        this.worldMapZoom >= 1.8,
        property.label
      );
    }
    for (const stop of city.transitStops) {
      const [x, y] = point(stop.x, stop.z + 12);
      drawTransitMapIcon(ctx, stop, x, y, 15, this.worldMapZoom >= 1.8);
    }
    for (const station of city.railStations) {
      const [x, y] = point(station.x, station.z);
      drawRailMapIcon(ctx, station, x, y, 15, this.worldMapZoom >= 1.8);
    }
    if (city.worldType !== 'sabon-gari') {
      for (const pin of BILLBOARD_PINS) {
        const [x, y] = point(pin.x, pin.z);
        drawBillboardMapIcon(ctx, x, y, pin, 16, this.worldMapZoom >= 1.4);
      }
      const [mansionX, mansionY] = point(MANSION_MAP_PIN.x, MANSION_MAP_PIN.z);
      drawMansionMapIcon(ctx, mansionX, mansionY, 17, true);
    }

    drawRaceRoute(ctx, world.raceCheckpoints, point, 11, 8, world.markerTime, {
      route: palette.raceRoute,
      gate: palette.raceGate,
      active: palette.raceGateActive,
      cleared: palette.raceGateCleared
    });

    const [playerX, playerY] = point(world.focus.x, world.focus.z);
    if (this.pinnedWaypoint) {
      const [pinX, pinY] = point(this.pinnedWaypoint.x, this.pinnedWaypoint.z);
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = 'rgba(255, 107, 91, 0.9)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(playerX, playerY);
      ctx.lineTo(pinX, pinY);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#ff6b5b';
      ctx.beginPath();
      ctx.arc(pinX, pinY, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff4e9';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#fff4e9';
      ctx.font = '700 11px Segoe UI, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('DESTINATION', pinX + 12, pinY + 4);
    }

    ctx.save();
    ctx.translate(playerX, playerY);
    ctx.rotate(-world.heading);
    ctx.fillStyle = '#55e18c';
    ctx.strokeStyle = '#0a1712';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(-7, 7);
    ctx.lineTo(0, 4);
    ctx.lineTo(7, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, mapWidth, mapHeight);
    // Compass and scale are screen furniture: they stay in the corners instead
    // of drifting off the edge when the map is panned or zoomed right out.
    ctx.textAlign = 'center';
    ctx.font = '700 11px Segoe UI, sans-serif';
    ctx.fillStyle = palette.furniture;
    ctx.fillText('N', width - 24, 22);
    ctx.strokeStyle = palette.furnitureFaint;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(width - 24, 26);
    ctx.lineTo(width - 24, 40);
    ctx.moveTo(width - 28, 32);
    ctx.lineTo(width - 24, 26);
    ctx.lineTo(width - 20, 32);
    ctx.stroke();
    // Pick a round distance that lands near 90 px so the bar reads at any zoom.
    const targetMetres = 90 / scale;
    const magnitude = Math.pow(10, Math.floor(Math.log10(targetMetres)));
    const niceMetres =
      [1, 2, 5, 10].map((step) => step * magnitude).find((m) => m >= targetMetres) ??
      magnitude * 10;
    const scaleLength = niceMetres * scale;
    ctx.strokeStyle = palette.furnitureFaint;
    ctx.beginPath();
    ctx.moveTo(14, height - 14);
    ctx.lineTo(14 + scaleLength, height - 14);
    ctx.moveTo(14, height - 18);
    ctx.lineTo(14, height - 10);
    ctx.moveTo(14 + scaleLength, height - 18);
    ctx.lineTo(14 + scaleLength, height - 10);
    ctx.stroke();
    ctx.font = '600 9px Segoe UI, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = palette.furnitureFaint;
    ctx.fillText(`${niceMetres} m`, 20 + scaleLength, height - 11);
    if (city.worldType === 'sabon-gari') {
      ctx.textAlign = 'right';
      ctx.fillStyle = palette.furnitureFaint;
      ctx.fillText('© OpenStreetMap contributors', width - 12, height - 12);
    }
  }

  drawMinimap(): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    // Redrawing the whole city into the minimap every frame is wasted work on
    // a phone (it is hundreds of polygon fills). Ten updates a second is
    // indistinguishable while driving and removes a real per-frame stall.
    const world = this.deps.getWorld();
    if (world.elapsed - this.minimapDrawnAt < 0.1) return;
    this.minimapDrawnAt = world.elapsed;
    const palette = paletteForTheme(this.deps.getTheme());
    const size = 180;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = palette.miniBase;
    ctx.fillRect(0, 0, size, size);

    const interior = world.interior;
    if (world.inside && interior) {
      ctx.fillStyle = 'rgba(90, 120, 110, 0.22)';
      ctx.fillRect(24, 34, 132, 112);
      ctx.strokeStyle = 'rgba(255, 210, 74, 0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(24, 34, 132, 112);
      const centerX = 90;
      const centerY = 90;
      ctx.fillStyle = '#5ad45a';
      ctx.beginPath();
      ctx.arc(centerX, centerY, 4, 0, Math.PI * 2);
      ctx.fill();
      const exitPoint = interior.points.find((p) => p.kind === 'exit');
      if (exitPoint) {
        const ex = centerX + (exitPoint.position.x - interior.center.x) * 7;
        const ey = centerY - (exitPoint.position.z - interior.center.z) * 7;
        ctx.fillStyle = '#ffd24a';
        ctx.fillRect(ex - 3, ey - 3, 6, 6);
      }
      ctx.strokeStyle = 'rgba(255, 210, 74, 0.5)';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, size - 2, size - 2);
      return;
    }

    const city = world.city;
    const worldX = world.focus.x;
    const worldZ = world.focus.z;
    const scale = 0.52 * this.minimapZoom;
    // The world is right-handed, so a true top-down view with +z (north) at
    // the top has +x on the LEFT. The old map drew +x on the right, which made
    // the whole thing a mirror image and is why turning/moving felt inverted.
    // Heading-up then rotates that correct projection so the camera direction
    // is always at the top of the minimap. The chip switches to north-up.
    const mapRotation = this.minimapHeadingUp ? world.cameraYaw + Math.PI : 0;
    const cosRot = Math.cos(mapRotation);
    const sinRot = Math.sin(mapRotation);
    const map = (x: number, z: number): [number, number] => {
      const dx = x - worldX;
      const dz = z - worldZ;
      return [
        size / 2 + (-dx * cosRot + dz * sinRot) * scale,
        size / 2 + (-dx * sinRot - dz * cosRot) * scale
      ];
    };

    const poly = (x0: number, x1: number, z0: number, z1: number, color: string): void => {
      const corners = [map(x0, z0), map(x1, z0), map(x1, z1), map(x0, z1)];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(corners[0][0], corners[0][1]);
      for (let i = 1; i < 4; i += 1) ctx.lineTo(corners[i][0], corners[i][1]);
      ctx.closePath();
      ctx.fill();
    };

    // Cull distance follows the zoom so a pinch-out still fills the corners
    // without pushing the whole city through the canvas at 10 Hz.
    const viewScale = 0.52 / scale;
    const far = (x: number, z: number, range: number): boolean =>
      Math.hypot(x - worldX, z - worldZ) > Math.min(340, range * viewScale);

    if (city.worldType !== 'sabon-gari') {
      poly(city.worldMinX, WEST_DISTRICT_MIN_X, city.worldMinZ, city.worldMaxZ, palette.miniWater);
      poly(WEST_DISTRICT_MIN_X, WEST_DISTRICT_MAX_X, city.worldMinZ, city.worldMaxZ, palette.miniDistrict);
      poly(WEST_DISTRICT_MAX_X, WEST_SHORE_X, city.worldMinZ, city.worldMaxZ, palette.miniWater);
      poly(
        city.river.minX,
        city.river.maxX,
        city.river.minZ,
        city.river.maxZ,
        palette.miniRiver
      );
      poly(
        SOUTH_STATE_MIN_X, SOUTH_STATE_MAX_X,
        SOUTH_STATE_MIN_Z, SOUTH_STATE_MAX_Z,
        palette.miniDistrict
      );
    } else {
      poly(city.worldMinX, city.worldMaxX, city.worldMinZ, city.worldMaxZ, palette.miniBase);
    }

    // Buildings give the map its real shape.
    for (const b of city.buildings) {
      const cx = (b.minX + b.maxX) / 2;
      const cz = (b.minZ + b.maxZ) / 2;
      if (far(cx, cz, 180)) continue;
      poly(b.minX, b.maxX, b.minZ, b.maxZ, palette.miniBuilding);
    }

    // Roads are drawn from the same canonical edges as physics and the full
    // map; no phantom strips across the airport, lake or ocean are possible.
    strokeNetworkEdges(
      ctx,
      city.roadNetwork.edges,
      scale,
      map,
      (edge) => edge.layer === 'lake-high-bridge' ? palette.miniBridge : palette.miniRoad
    );

    // Scenic highways: the mountain pass and the Lake Chad crossing.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const road of city.scenicRoads) {
      ctx.strokeStyle = road.elevated ? palette.miniBridge : palette.miniScenic;
      ctx.lineWidth = Math.max(1.5, road.halfWidth * scale * 1.6);
      ctx.beginPath();
      road.points.forEach(([x, z], index) => {
        const [rx, ry] = map(x, z);
        if (index === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      });
      ctx.stroke();
    }

    if (city.worldType !== 'sabon-gari') {
      poly(-0.25, 0.25, city.worldMinZ, city.worldMaxZ, palette.miniCentre);
      for (const cz of CROSS_ZS) {
        poly(city.worldMinX, city.worldMaxX, cz - 0.2, cz + 0.2, palette.miniCentreMinor);
      }
      for (const cz of SOUTH_CROSS_ZS) {
        poly(-WORLD_HALF_X, WORLD_HALF_X, cz - 0.2, cz + 0.2, palette.miniCentreMinor);
      }
    }

    const propertySiteIds = new Set(city.properties.map((property) => property.siteId));
    for (const site of city.sites) {
      if (propertySiteIds.has(site.id) || far(site.x, site.z, 170)) continue;
      const [siteX, siteY] = map(site.x, site.z);
      drawEnterableSiteMapIcon(ctx, site, siteX, siteY, 10, false);
    }
    for (const property of city.properties) {
      if (far(property.x, property.z, 170)) continue;
      const [propertyX, propertyY] = map(property.x, property.z);
      drawPropertyMapIcon(
        ctx, propertyX, propertyY, 10,
        world.ownedProperties.has(property.siteId),
        false,
        property.label
      );
    }
    for (const stop of city.transitStops) {
      if (far(stop.x, stop.z + 12, 170)) continue;
      const [stopX, stopY] = map(stop.x, stop.z + 12);
      drawTransitMapIcon(ctx, stop, stopX, stopY, 9, false);
    }
    for (const station of city.railStations) {
      if (far(station.x, station.z, 170)) continue;
      const [stationX, stationY] = map(station.x, station.z);
      drawRailMapIcon(ctx, station, stationX, stationY, 10, false);
    }
    if (city.worldType !== 'sabon-gari') {
      for (const pin of BILLBOARD_PINS) {
        if (far(pin.x, pin.z, 230)) continue;
        let [pinX, pinY] = map(pin.x, pin.z);
        const d = Math.hypot(pinX - size / 2, pinY - size / 2);
        if (d > size / 2 - 13) {
          pinX = size / 2 + ((pinX - size / 2) / d) * (size / 2 - 13);
          pinY = size / 2 + ((pinY - size / 2) / d) * (size / 2 - 13);
        }
        drawBillboardMapIcon(ctx, pinX, pinY, pin, 9, false);
      }
      // The mansion gets the same edge-clamped treatment as a mission marker.
      if (!far(MANSION_MAP_PIN.x, MANSION_MAP_PIN.z, 260)) {
        let [mx, my] = map(MANSION_MAP_PIN.x, MANSION_MAP_PIN.z);
        const d = Math.hypot(mx - size / 2, my - size / 2);
        if (d > size / 2 - 13) {
          mx = size / 2 + ((mx - size / 2) / d) * (size / 2 - 13);
          my = size / 2 + ((my - size / 2) / d) * (size / 2 - 13);
        }
        drawMansionMapIcon(ctx, mx, my, 11, d < 58);
      }
    }

    for (const pickup of world.armourPickups) {
      if (pickup.taken || far(pickup.x, pickup.z, 170)) continue;
      const [ax, ay] = map(pickup.x, pickup.z);
      ctx.fillStyle = '#6a9bff';
      ctx.fillRect(ax - 2, ay - 2, 4, 4);
    }

    for (const position of world.traffic) {
      if (far(position.x, position.z, 140)) continue;
      const [vx, vy] = map(position.x, position.z);
      ctx.fillStyle = '#d8d4c8';
      ctx.beginPath();
      ctx.arc(vx, vy, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const position of world.police) {
      if (far(position.x, position.z, 140)) continue;
      const [px, py] = map(position.x, position.z);
      ctx.fillStyle = '#4da6ff';
      ctx.beginPath();
      ctx.arc(px, py, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    for (const vehicle of world.drivable) {
      if (far(vehicle.position.x, vehicle.position.z, 140)) continue;
      const [vx, vy] = map(vehicle.position.x, vehicle.position.z);
      ctx.fillStyle = vehicle.active ? '#ffd24a' : '#d08a25';
      ctx.fillRect(vx - 2, vy - 2, 4, 4);
    }

    if (world.raceCheckpoints.length) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(2, 2, size - 4, size - 4);
      ctx.clip();
      drawRaceRoute(ctx, world.raceCheckpoints, map, 7, 7, world.markerTime, {
        route: palette.raceRoute,
        gate: palette.raceGate,
        active: palette.raceGateActive,
        cleared: palette.raceGateCleared
      });
      ctx.restore();
    }

    const objective = world.objective;
    if (world.missionActive && objective) {
      let [ox, oy] = map(objective.x, objective.z);
      const d = Math.hypot(ox - size / 2, oy - size / 2);
      if (d > 78) {
        ox = size / 2 + ((ox - size / 2) / d) * 78;
        oy = size / 2 + ((oy - size / 2) / d) * 78;
      }
      ctx.strokeStyle = '#ffd24a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ox, oy, 5 + Math.sin(world.markerTime * 4) * 1.5, 0, Math.PI * 2);
      ctx.stroke();
      if (world.objectiveLetter) {
        drawMapInitial(ctx, ox, oy, world.objectiveLetter, 5);
      }
    }

    const next = world.nextGiver;
    if (!world.missionActive && next) {
      let [gx, gy] = map(next.x, next.z);
      const d = Math.hypot(gx - size / 2, gy - size / 2);
      if (d > 78) {
        gx = size / 2 + ((gx - size / 2) / d) * 78;
        gy = size / 2 + ((gy - size / 2) / d) * 78;
      }
      ctx.fillStyle = '#5ad45a';
      ctx.beginPath();
      ctx.arc(gx, gy, 4, 0, Math.PI * 2);
      ctx.fill();
      if (world.nextGiverLetter) {
        drawMapInitial(ctx, gx, gy, world.nextGiverLetter, 4);
      }
    }

    if (this.pinnedWaypoint) {
      const [pinX, pinY] = map(this.pinnedWaypoint.x, this.pinnedWaypoint.z);
      const edgeX = clamp(pinX, 8, size - 8);
      const edgeY = clamp(pinY, 8, size - 8);
      ctx.save();
      ctx.beginPath();
      ctx.rect(2, 2, size - 4, size - 4);
      ctx.clip();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(255, 107, 91, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(size / 2, size / 2);
      ctx.lineTo(edgeX, edgeY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ff6b5b';
      ctx.beginPath();
      ctx.arc(edgeX, edgeY, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff4e9';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // The marker points the way the player or car is actually facing. The
    // negative heading is the mirror fix: facing +x now points left, just like
    // it does on the corrected map. Heading-up adds the map rotation.
    ctx.fillStyle = '#5ad45a';
    ctx.strokeStyle = 'rgba(8, 14, 10, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(-world.heading + mapRotation);
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(-5.5, 5.5);
    ctx.lineTo(5.5, 5.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // North tick on the rim, so heading-up still tells you where north is.
    const northX = size / 2 + Math.sin(mapRotation) * (size / 2 - 13);
    const northY = size / 2 - Math.cos(mapRotation) * (size / 2 - 13);
    ctx.save();
    ctx.fillStyle = palette.northBg;
    ctx.beginPath();
    ctx.arc(northX, northY, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.northFg;
    ctx.font = '700 9px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', northX, northY + 0.5);
    ctx.restore();

    ctx.strokeStyle = world.wanted >= 1 ? 'rgba(255, 80, 60, 0.75)' : 'rgba(255, 210, 74, 0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, size - 2, size - 2);
  }
}

/** A gold house marker that stays visible without a CitySite entry. */
function drawMansionMapIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  showLabel: boolean
): void {
  const color = MANSION_MAP_PIN.color;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(20, 26, 24, 0.96)';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.2, size * 0.12);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-size * 0.76, -size * 0.08);
  ctx.lineTo(0, -size * 0.8);
  ctx.lineTo(size * 0.76, -size * 0.08);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(-size * 0.56, -size * 0.06, size * 1.12, size * 0.68);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `900 ${Math.max(7, size * 0.72)}px Segoe UI, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(MANSION_MAP_PIN.letter, 0, size * 0.28);
  ctx.restore();

  if (!showLabel) return;
  ctx.save();
  ctx.font = '700 9px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelWidth = ctx.measureText(MANSION_MAP_PIN.label).width + 10;
  // Above the pin: the Rijiyar Lemo district label sits just below it.
  const labelY = y - size * 0.95 - 8;
  ctx.fillStyle = 'rgba(17, 26, 29, 0.92)';
  ctx.fillRect(x - labelWidth / 2, labelY - 7, labelWidth, 14);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(x - labelWidth / 2, labelY - 7, labelWidth, 14);
  ctx.fillStyle = color;
  ctx.fillText(MANSION_MAP_PIN.label, x, labelY);
  ctx.restore();
}

/** A small LED-screen marker for the two branded billboards. */
function drawBillboardMapIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  pin: BillboardPin,
  size: number,
  showLabel: boolean
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(8, 14, 18, 0.92)';
  ctx.strokeStyle = pin.color;
  ctx.lineWidth = Math.max(1.2, size * 0.13);
  ctx.beginPath();
  ctx.rect(-size * 0.62, -size * 0.72, size * 1.24, size * 1.44);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = pin.color;
  ctx.font = `900 ${Math.max(8, size * 0.92)}px Segoe UI, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pin.letter, 0, 0.5);
  if (showLabel) {
    ctx.fillStyle = 'rgba(8, 14, 18, 0.86)';
    ctx.fillRect(size * 0.8, -size * 0.62, ctx.measureText(pin.label).width + 10, size * 1.24);
    ctx.fillStyle = pin.color;
    ctx.textAlign = 'left';
    ctx.fillText(pin.label, size * 0.8 + 5, 0.5);
  }
  ctx.restore();
}

/** Draws the giver/target initial inside a map marker. */
function drawMapInitial(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  letter: string,
  radius: number
): void {
  ctx.save();
  ctx.fillStyle = 'rgba(8, 14, 18, 0.88)';
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${Math.max(7, radius + 3)}px Arial`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, x, y + 0.5);
  ctx.restore();
}

function drawGarageMapIcon(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#172126';
  ctx.strokeStyle = '#ffd24a';
  ctx.lineWidth = Math.max(1, size * 0.075);
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.68, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = '#fff0bd';
  ctx.lineWidth = Math.max(1.4, size * 0.16);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-size * 0.08, size * 0.35);
  ctx.lineTo(-size * 0.08, -size * 0.05);
  ctx.moveTo(-size * 0.3, -size * 0.28);
  ctx.quadraticCurveTo(-size * 0.08, -size * 0.08, size * 0.14, -size * 0.28);
  ctx.lineTo(size * 0.27, -size * 0.42);
  ctx.stroke();

  ctx.fillStyle = '#f0d878';
  ctx.fillRect(size * 0.12, -size * 0.03, size * 0.25, size * 0.42);
  ctx.fillRect(size * 0.18, -size * 0.19, size * 0.16, size * 0.12);
  ctx.fillStyle = '#d7e8e4';
  ctx.fillRect(size * 0.2, size * 0.06, size * 0.09, size * 0.12);
  ctx.restore();
}

const SITE_MAP_COLORS: Record<CitySite['kind'], string> = {
  hotel: '#d9a85d',
  club: '#c879ee',
  police: '#74a7ff',
  market: '#e6b64f',
  school: '#77d4c3',
  hospital: '#ff7770',
  garage: '#ffd24a',
  restaurant: '#f08c62',
  shop: '#f5d274',
  house: '#b7c58a',
  fuel: '#ffb15c'
};

const SITE_MAP_GLYPHS: Record<CitySite['kind'], string> = {
  hotel: 'H',
  club: 'C',
  police: 'P',
  market: 'M',
  school: 'S',
  hospital: '+',
  garage: 'G',
  restaurant: 'R',
  shop: '$',
  house: 'R',
  fuel: 'F'
};

function drawEnterableSiteMapIcon(
  ctx: CanvasRenderingContext2D,
  site: CitySite,
  x: number,
  y: number,
  size: number,
  showLabel: boolean
): void {
  if (site.kind === 'garage') {
    drawGarageMapIcon(ctx, x, y, size);
  } else {
    const color =
      site.id === 'lapo-office' ? '#38bc83' :
      site.id === 'riverbend-offices' ? '#9bd0ff' :
      site.id === 'airport-terminal' ? '#8fd8ff' :
      SITE_MAP_COLORS[site.kind];
    const glyph =
      site.id === 'lapo-office' ? 'L' :
      site.id === 'riverbend-offices' ? 'O' :
      site.id === 'airport-terminal' ? 'A' :
      SITE_MAP_GLYPHS[site.kind];
    ctx.save();
    ctx.fillStyle = '#172126';
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, size * 0.09);
    ctx.beginPath();
    ctx.arc(x, y, size * 0.56, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = `700 ${Math.max(7, size * 0.78)}px Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, x, y + 0.5);
    ctx.restore();
  }

  if (!showLabel) return;
  ctx.save();
  ctx.font = '700 9px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelWidth = ctx.measureText(site.label).width + 8;
  const labelY = y + size * 0.72 + 7;
  ctx.fillStyle = 'rgba(17, 26, 29, 0.9)';
  ctx.fillRect(x - labelWidth / 2, labelY - 6, labelWidth, 12);
  ctx.fillStyle = '#f4f0e5';
  ctx.fillText(site.label, x, labelY);
  ctx.restore();
}

function drawKanoLandmarkMapIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number
): void {
  ctx.save();
  ctx.fillStyle = '#463719';
  ctx.strokeStyle = '#ffd36e';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y - size * 0.62);
  ctx.lineTo(x + size * 0.62, y);
  ctx.lineTo(x, y + size * 0.62);
  ctx.lineTo(x - size * 0.62, y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffe3a3';
  ctx.font = '700 10px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('K', x, y + 0.5);
  ctx.restore();
}

function drawPropertyMapIcon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  owned: boolean,
  showLabel: boolean,
  label: string
): void {
  const color = owned ? '#5be08a' : '#e8c15a';
  const w = size * 0.9;
  ctx.save();
  ctx.fillStyle = owned ? 'rgba(24, 70, 44, 0.95)' : 'rgba(24, 26, 22, 0.85)';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.09);
  ctx.beginPath();
  ctx.moveTo(x - w / 2, y);
  ctx.lineTo(x, y - w / 2);
  ctx.lineTo(x + w / 2, y);
  ctx.lineTo(x + w / 2, y + w / 2);
  ctx.lineTo(x - w / 2, y + w / 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(x - w * 0.12, y + w * 0.08, w * 0.24, w * 0.42);
  ctx.restore();

  if (!showLabel) return;
  ctx.save();
  ctx.font = '700 9px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelWidth = ctx.measureText(label).width + 8;
  const labelY = y + size * 0.85 + 7;
  ctx.fillStyle = 'rgba(17, 26, 29, 0.9)';
  ctx.fillRect(x - labelWidth / 2, labelY - 6, labelWidth, 12);
  ctx.fillStyle = owned ? '#b9f5cd' : '#f4f0e5';
  ctx.fillText(label, x, labelY);
  ctx.restore();
}

function drawTransitMapIcon(
  ctx: CanvasRenderingContext2D,
  stop: TransitStop,
  x: number,
  y: number,
  size: number,
  showLabel: boolean
): void {
  ctx.save();
  ctx.fillStyle = '#17364b';
  ctx.strokeStyle = '#78c6ef';
  ctx.lineWidth = Math.max(1, size * 0.1);
  ctx.beginPath();
  ctx.arc(x, y, size * 0.58, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#d6f1ff';
  ctx.font = `700 ${Math.max(7, size * 0.78)}px Segoe UI, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('D', x, y + 0.5);
  ctx.restore();

  if (!showLabel) return;
  ctx.save();
  ctx.font = '700 9px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelWidth = ctx.measureText(stop.label).width + 8;
  const labelY = y + size * 0.72 + 7;
  ctx.fillStyle = 'rgba(17, 26, 29, 0.9)';
  ctx.fillRect(x - labelWidth / 2, labelY - 6, labelWidth, 12);
  ctx.fillStyle = '#d6f1ff';
  ctx.fillText(stop.label, x, labelY);
  ctx.restore();
}

function drawRailMapIcon(
  ctx: CanvasRenderingContext2D,
  station: RailStation,
  x: number,
  y: number,
  size: number,
  showLabel: boolean
): void {
  ctx.save();
  ctx.fillStyle = '#174437';
  ctx.strokeStyle = '#85d9b0';
  ctx.lineWidth = Math.max(1, size * 0.1);
  ctx.beginPath();
  ctx.roundRect(x - size * 0.62, y - size * 0.48, size * 1.24, size * 0.96, size * 0.24);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#e4fff0';
  ctx.font = `700 ${Math.max(7, size * 0.72)}px Segoe UI, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('T', x, y + 0.5);
  ctx.restore();

  if (!showLabel) return;
  ctx.save();
  ctx.font = '700 9px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelWidth = ctx.measureText(station.label).width + 8;
  const labelY = y + size * 0.72 + 7;
  ctx.fillStyle = 'rgba(17, 26, 29, 0.9)';
  ctx.fillRect(x - labelWidth / 2, labelY - 6, labelWidth, 12);
  ctx.fillStyle = '#e4fff0';
  ctx.fillText(station.label, x, labelY);
  ctx.restore();
}
