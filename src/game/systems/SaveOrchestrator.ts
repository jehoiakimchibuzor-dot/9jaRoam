import * as THREE from 'three';
import type { WeaponInventorySnapshot } from '../combat/Weapons.ts';
import { isPlayerAppearance, type PlayerAppearance } from '../entities/PlayerAppearance.ts';
import type { VehicleRig } from '../entities/Vehicle.ts';
import type { MissionProgressSnapshot } from '../missions/Missions.ts';
import type { RoadLayer } from '../world/City.ts';
import { decideCloudLoad, decideCloudWrite, isValidSavedAt, nextCloudSavedAt } from './CloudSaveConflict.ts';
import { readCloudSave, writeCloudSave } from './CloudProgressService.ts';
import { bankBalanceKey, migrateLegacySaveKeys, progressSaveKey, type SaveKeyStorage } from './SaveKeys.ts';

export const STARTING_BANK_BALANCE = 2000;

export interface SavedVector {
  x: number;
  y: number;
  z: number;
}

export interface SavedVehicleState {
  saveId?: string;
  position: SavedVector;
  yaw: number;
  signature?: string;
  kind?: VehicleRig['kind'];
  label?: string;
  speed?: number;
  /** Kept so version 1 saves stay readable; all cars now restore at ground level. */
  roadLayer?: RoadLayer;
  fuel?: number;
  maxFuel?: number;
  health?: number;
  maxHealth?: number;
  pitch?: number;
  roll?: number;
  altitude?: number;
  verticalSpeed?: number;
  rotorSpeed?: number;
}

export interface SavedPlayerState {
  position: SavedVector;
  yaw: number;
}

export interface SavedResumeState {
  player: SavedPlayerState | null;
  mode: 'foot' | 'drive' | 'passenger';
  insideSiteId: string | null;
  vehicle: SavedVehicleState | null;
  /** Seat index used when resuming in passenger mode. */
  passengerSeat?: number;
  health: number;
  armour: number;
  wanted: number;
  chutes: number;
  gameClockMs: number;
}

export interface ProgressSaveData {
  version: 1;
  /** Local/cloud timestamp used to choose the newer save on sign-in. */
  savedAt?: number;
  money: number;
  loanBalance: number;
  missions: MissionProgressSnapshot;
  lootedIds: string[];
  vehicleFuel: Record<string, number>;
  weapons?: WeaponInventorySnapshot;
  appearance?: PlayerAppearance;
  appearanceCustomized?: boolean;
  occupationBonusKey?: string;
  vehicleStates?: Record<string, SavedVehicleState>;
  /** Optional so pre-property saves still load. Only owned ids are persisted. */
  properties?: { owned: string[]; homeId?: string | null };
  resume?: SavedResumeState;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function roundSaved(value: number): number {
  return Math.round(value * 100) / 100;
}

export function savedVectorFrom(position: THREE.Vector3): SavedVector {
  return {
    x: roundSaved(position.x),
    y: roundSaved(position.y),
    z: roundSaved(position.z)
  };
}

export function readSavedVector(value: unknown): SavedVector | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<SavedVector>;
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y) || !isFiniteNumber(raw.z)) return null;
  return { x: raw.x, y: raw.y, z: raw.z };
}

export function vehicleSignature(vehicle: VehicleRig): string {
  return vehicle.kind ?? vehicle.access?.label ?? 'vehicle';
}

/**
 * Version 1 saves may still name an old elevated layer. Those four names stay
 * flat; only the real `lake-high-bridge` layer keeps its deck height.
 */
function parseRoadLayer(value: unknown): RoadLayer | undefined {
  if (value === 'lake-high-bridge') return value;
  return value === 'ground' ||
    value === 'causeway' ||
    value === 'high-bridge' ||
    value === 'lake-flyover'
    ? 'ground'
    : undefined;
}

export function vehicleStateFromRig(vehicle: VehicleRig, carSpeed: number): SavedVehicleState {
  const id = vehicle.group.userData.saveId;
  return {
    saveId: typeof id === 'string' ? id : undefined,
    position: savedVectorFrom(vehicle.group.position),
    yaw: roundSaved(vehicle.group.rotation.y),
    signature: vehicleSignature(vehicle),
    kind: vehicle.kind,
    label: vehicle.access?.label,
    speed: roundSaved(carSpeed),
    roadLayer: parseRoadLayer(vehicle.group.userData.roadLayer),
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

export function parseSavedVehicleState(value: unknown): SavedVehicleState | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<SavedVehicleState>;
  const position = readSavedVector(raw.position);
  if (!position || !isFiniteNumber(raw.yaw)) return null;
  const kind =
    raw.kind === 'car' || raw.kind === 'bike' || raw.kind === 'plane' || raw.kind === 'helicopter'
      ? raw.kind
      : undefined;
  const optionalNumber = (input: unknown): number | undefined =>
    isFiniteNumber(input) ? input : undefined;
  return {
    saveId: typeof raw.saveId === 'string' ? raw.saveId : undefined,
    position,
    yaw: raw.yaw,
    signature: typeof raw.signature === 'string' ? raw.signature : undefined,
    kind,
    label: typeof raw.label === 'string' ? raw.label : undefined,
    speed: optionalNumber(raw.speed),
    roadLayer: parseRoadLayer(raw.roadLayer),
    fuel: optionalNumber(raw.fuel),
    maxFuel: optionalNumber(raw.maxFuel),
    health: optionalNumber(raw.health),
    maxHealth: optionalNumber(raw.maxHealth),
    pitch: optionalNumber(raw.pitch),
    roll: optionalNumber(raw.roll),
    altitude: optionalNumber(raw.altitude),
    verticalSpeed: optionalNumber(raw.verticalSpeed),
    rotorSpeed: optionalNumber(raw.rotorSpeed)
  };
}

/** Validate a raw local save. Throws with the original diagnostic on bad data. */
export function parseProgressSave(data: unknown): ProgressSaveData {
  if (!data || typeof data !== 'object') {
    throw new Error('Stored progress is not an object');
  }
  const save = data as Partial<ProgressSaveData>;
  if (save.version !== 1) throw new Error('Stored progress has an unsupported version');
  if (typeof save.money !== 'number' || !Number.isSafeInteger(save.money) || save.money < 0) {
    throw new Error('Stored cash balance is not a non-negative integer');
  }
  const loanBalance = save.loanBalance ?? 0;
  if (!Number.isSafeInteger(loanBalance) || loanBalance < 0) {
    throw new Error('Stored loan balance is not a non-negative integer');
  }
  if (save.appearance !== undefined && !isPlayerAppearance(save.appearance)) {
    throw new Error('Stored player appearance is invalid');
  }
  if (save.appearanceCustomized !== undefined && typeof save.appearanceCustomized !== 'boolean') {
    throw new Error('Stored appearance customisation flag is invalid');
  }
  if (!Array.isArray(save.lootedIds)) throw new Error('Stored loot state is invalid');
  if (save.vehicleFuel !== undefined && (!save.vehicleFuel || typeof save.vehicleFuel !== 'object')) {
    throw new Error('Stored vehicle fuel state is invalid');
  }
  if (save.occupationBonusKey !== undefined && typeof save.occupationBonusKey !== 'string') {
    throw new Error('Stored occupation bonus state is invalid');
  }
  if (save.properties !== undefined) {
    if (!save.properties || !Array.isArray(save.properties.owned)) {
      throw new Error('Stored property ownership is invalid');
    }
    if (
      save.properties.homeId !== undefined &&
      save.properties.homeId !== null &&
      typeof save.properties.homeId !== 'string'
    ) throw new Error('Stored home property is invalid');
  }
  return save as ProgressSaveData;
}

export interface SaveProfile {
  id: string;
  isGuest: boolean;
}

export type ProgressLoadResult =
  | { status: 'missing' }
  | { status: 'invalid'; error: unknown }
  | { status: 'ok'; data: ProgressSaveData };

export interface SaveOrchestratorCallbacks {
  /** Reset the world and reload local progress after adopting a cloud save. */
  applyCloudSave(): void;
  toast(message: string): void;
}

export interface SaveOrchestratorDeps {
  storage?: SaveKeyStorage;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => number;
  clearTimeout?: (id: number) => void;
}

/**
 * Owns profile-scoped local saves, cloud conflict handling and their async
 * guards. Gameplay state stays in Game; only narrow callbacks cross the
 * boundary, so this module has no runtime dependency on Game.
 */
export class SaveOrchestrator {
  private bankStorageAvailable = true;
  private progressStorageAvailable = true;
  private cloudSaveTimer: number | null = null;
  private cloudLoadPromise: Promise<void> = Promise.resolve();
  private cloudLoadGeneration = 0;
  private cloudReady = true;
  private lastCloudSavedAt = 0;
  private currentProfileId: string | null = null;
  private readonly callbacks: SaveOrchestratorCallbacks;
  private readonly deps: SaveOrchestratorDeps;

  constructor(callbacks: SaveOrchestratorCallbacks, deps: SaveOrchestratorDeps = {}) {
    this.callbacks = callbacks;
    this.deps = deps;
  }

  get canSaveBank(): boolean {
    return this.bankStorageAvailable;
  }
  get canSaveProgress(): boolean {
    return this.progressStorageAvailable;
  }
  get cloudWritesReady(): boolean {
    return this.cloudReady;
  }
  get cloudSavedAt(): number {
    return this.lastCloudSavedAt;
  }
  get loadPromise(): Promise<void> {
    return this.cloudLoadPromise;
  }

  private get storage(): SaveKeyStorage {
    return this.deps.storage ?? window.localStorage;
  }
  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
  private setTimer(fn: () => void, ms: number): number {
    return this.deps.setTimeout ? this.deps.setTimeout(fn, ms) : window.setTimeout(fn, ms);
  }
  private clearTimer(id: number): void {
    if (this.deps.clearTimeout) this.deps.clearTimeout(id);
    else window.clearTimeout(id);
  }

  /** Restore the storage flags a runtime reset clears; cloud guards are untouched. */
  resetStorageFlags(): void {
    this.bankStorageAvailable = true;
    this.progressStorageAvailable = true;
  }

  disableProgressSaving(): void {
    this.progressStorageAvailable = false;
  }

  cancelCloudTimer(): void {
    if (this.cloudSaveTimer !== null) {
      this.clearTimer(this.cloudSaveTimer);
      this.cloudSaveTimer = null;
    }
  }

  /** Start a new profile generation. Returns the generation for async guards. */
  beginProfile(profile: SaveProfile): number {
    this.cancelCloudTimer();
    const generation = ++this.cloudLoadGeneration;
    this.cloudReady = profile.isGuest;
    this.lastCloudSavedAt = 0;
    this.currentProfileId = profile.id;
    return generation;
  }

  setCloudLoad(promise: Promise<void>): void {
    this.cloudLoadPromise = promise;
  }

  migrateLegacy(profile: SaveProfile): void {
    try {
      migrateLegacySaveKeys(this.storage, profile.id);
    } catch (error) {
      console.error('Unable to migrate the legacy device-wide save.', error);
    }
  }

  async loadCloudProgressFor(profile: SaveProfile, generation: number): Promise<void> {
    const isCurrent = () =>
      this.currentProfileId === profile.id && generation === this.cloudLoadGeneration;
    try {
      const envelope = await readCloudSave(profile.id);
      if (!isCurrent()) return;

      if (envelope) {
        // Remember the remote timestamp even when the copy is not applied, so
        // the next upload is strictly newer than what is already in the cloud.
        if (isValidSavedAt(envelope.savedAt)) this.lastCloudSavedAt = envelope.savedAt;

        let cloudData: unknown;
        try {
          cloudData = JSON.parse(envelope.json);
        } catch {
          cloudData = null;
        }
        if (cloudData && typeof cloudData === 'object') {
          const localRaw = this.storage.getItem(progressSaveKey(profile.id));
          let localSavedAt = 0;
          if (localRaw) {
            try {
              const local = JSON.parse(localRaw) as { savedAt?: unknown };
              if (isValidSavedAt(local.savedAt)) localSavedAt = local.savedAt;
            } catch {
              localSavedAt = 0;
            }
          }

          const decision = decideCloudLoad(
            { savedAt: envelope.savedAt, json: envelope.json },
            localSavedAt,
            this.now()
          );
          if (decision === 'apply-cloud') {
            this.storage.setItem(progressSaveKey(profile.id), envelope.json);
            this.callbacks.applyCloudSave();
          } else if (decision === 'reject-cloud') {
            console.warn('9ja Roam · ignored a future-dated cloud save');
          }
        }
      }
    } catch (error) {
      if (isCurrent()) {
        // A failed read is not evidence that no cloud save exists. Disabling
        // writes here stops a stale local copy from overwriting newer progress.
        this.cloudReady = false;
        console.warn('9ja Roam · cloud progress load failed:', error);
        this.callbacks.toast('CLOUD SAVE UNAVAILABLE · PROGRESS STAYS ON THIS DEVICE');
      }
    } finally {
      if (isCurrent() && this.cloudReady) {
        this.cloudReady = true;
        this.scheduleCloudSave(profile);
      }
    }
  }

  scheduleCloudSave(profile: SaveProfile): void {
    if (profile.isGuest || !this.cloudReady) return;
    this.cancelCloudTimer();
    this.cloudSaveTimer = this.setTimer(() => {
      this.cloudSaveTimer = null;
      void this.flushCloudSave(profile);
    }, 1200);
  }

  async flushCloudSave(profile: SaveProfile): Promise<void> {
    if (profile.isGuest || !this.cloudReady) return;
    const generation = this.cloudLoadGeneration;
    const raw = this.storage.getItem(progressSaveKey(profile.id));
    if (!raw) return;

    let localSavedAt = 0;
    try {
      const data = JSON.parse(raw) as { savedAt?: unknown };
      if (!isValidSavedAt(data.savedAt)) return;
      localSavedAt = data.savedAt;
    } catch {
      // Malformed local data must never be uploaded.
      return;
    }

    const knownCloudSavedAt = this.lastCloudSavedAt > 0 ? this.lastCloudSavedAt : null;
    const decision = decideCloudWrite(localSavedAt, knownCloudSavedAt, this.now());
    if (decision === 'skip') return;
    if (decision === 'reject-local') {
      console.warn('9ja Roam · refused to upload a future-dated save');
      return;
    }

    const writeAt = nextCloudSavedAt(localSavedAt, this.lastCloudSavedAt, this.now());
    try {
      const result = await writeCloudSave(profile.id, raw, writeAt);
      // Ignore completions from a profile that is no longer attached.
      if (this.currentProfileId !== profile.id || generation !== this.cloudLoadGeneration) return;
      if (result === 'written') {
        this.lastCloudSavedAt = writeAt;
      } else if (result === 'superseded') {
        // Another device won the race. Adopt its save instead of retrying ours.
        void this.loadCloudProgressFor(profile, generation);
      }
    } catch (error) {
      console.warn('9ja Roam · cloud progress save failed:', error);
    }
  }

  readBankBalance(profile: SaveProfile): number | null {
    try {
      const saved = this.storage.getItem(bankBalanceKey(profile.id));
      if (saved === null) return null;
      const balance = Number(saved);
      if (!Number.isSafeInteger(balance) || balance < 0) {
        throw new Error('Stored bank balance is not a non-negative integer');
      }
      return balance;
    } catch (error) {
      console.error('Unable to load the bank balance; cash withdrawals are disabled.', error);
      this.bankStorageAvailable = false;
      this.callbacks.toast('BANK ACCOUNT UNAVAILABLE · WITHDRAWALS DISABLED');
      return null;
    }
  }

  writeBankBalance(profile: SaveProfile, balance: number): boolean {
    if (!this.bankStorageAvailable) return false;
    try {
      this.storage.setItem(bankBalanceKey(profile.id), String(balance));
      return true;
    } catch (error) {
      console.error('Unable to save the bank balance; withdrawal was cancelled.', error);
      this.bankStorageAvailable = false;
      this.callbacks.toast('WITHDRAWAL FAILED · ACCOUNT NOT SAVED');
      return false;
    }
  }

  readProgress(profile: SaveProfile): ProgressLoadResult {
    const raw = this.storage.getItem(progressSaveKey(profile.id));
    if (raw === null) return { status: 'missing' };
    try {
      return { status: 'ok', data: parseProgressSave(JSON.parse(raw) as unknown) };
    } catch (error) {
      this.progressStorageAvailable = false;
      return { status: 'invalid', error };
    }
  }

  writeProgress(profile: SaveProfile, data: ProgressSaveData): void {
    try {
      this.storage.setItem(progressSaveKey(profile.id), JSON.stringify(data));
      this.scheduleCloudSave(profile);
    } catch (error) {
      console.error('Unable to save player progress.', error);
      this.progressStorageAvailable = false;
      this.callbacks.toast('SAVE FAILED · PROGRESS NOT SAVED');
    }
  }
}
