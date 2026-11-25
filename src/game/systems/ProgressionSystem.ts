import type { WeaponId } from '../combat/Weapons.ts';
import {
  Missions,
  type MissionCheckpointView,
  type MissionDef,
  type MissionProgressSnapshot,
  type MissionStageType,
  type RaceStatus,
  type MissionTransitMode,
  type MissionUpdateContext,
  type MissionUpdateResult
} from '../missions/Missions.ts';

export interface ProgressionSnapshot {
  missions: MissionProgressSnapshot;
  occupationBonusKey: string;
}

export interface MissionPayout {
  reward: number;
  rewardWeapon: WeaponId | undefined;
  rewardAmmo: number;
}

export interface OccupationBonusResult {
  changed: boolean;
  amount: number;
}

/** Prices for the two weapons a player can buy instead of earning. */
export const WEAPON_PRICES: Record<'revolver' | 'carbine', number> = {
  revolver: 650,
  carbine: 1800
};

/** Thief earns more from every mission; everyone else gets the listed reward. */
export function missionRewardFor(amount: number, occupation: string): number {
  return occupation === 'Thief' ? Math.round(amount * 1.4) : amount;
}

/** Hustler gets a one-time-per-profile signing bonus. */
export function occupationBonusFor(occupation: string): number {
  return occupation === 'Hustler' ? 100 : 0;
}

/** Story finales can turn a 1-3 star finish into a 1x-3x payout. */
export function missionRatingMultiplier(rating: number | undefined, enabled?: boolean): number {
  if (!enabled || !rating) return 1;
  return Math.max(1, Math.min(3, Math.round(rating)));
}

/**
 * Owns mission state and the profile's one-time occupation bonus. Gameplay
 * side effects (money, audio, dialogue, saving) stay in Game; this class only
 * decides what changed and what it is worth.
 */
export class ProgressionSystem {
  private readonly missions = new Missions();
  private occupationBonusKey = '';

  get active(): MissionDef | null {
    return this.missions.active;
  }

  get respect(): number {
    return this.missions.respect;
  }

  get contracts(): readonly MissionDef[] {
    return this.missions.defs.filter((def) => def.category === 'contract');
  }

  get heists(): readonly MissionDef[] {
    return this.missions.defs.filter((def) => def.category === 'heist');
  }

  nextMission(): MissionDef | null {
    return this.missions.nextMission();
  }

  objectivePosition() {
    return this.missions.objectivePosition();
  }

  progressText(): string {
    return this.missions.progressText();
  }

  activeObjective(): string {
    return this.missions.activeObjective();
  }

  activeTargetLabel(): string {
    return this.missions.activeTargetLabel();
  }

  activeTimeLeft(): number | null {
    return this.missions.activeTimeLeft();
  }

  activeCountdown(): number | null {
    return this.missions.activeCountdown();
  }

  activeRaceStatus(): RaceStatus | null {
    return this.missions.activeRaceStatus();
  }

  activeStats(): { elapsed: number; timeLimit: number | null } {
    return this.missions.activeStats();
  }

  activeStageType(): MissionStageType | null {
    return this.missions.activeStageType();
  }

  availableContracts(): MissionDef[] {
    return this.missions.availableContracts();
  }

  availableHeists(): MissionDef[] {
    return this.missions.availableHeists();
  }

  activeCheckpoints(): MissionCheckpointView[] {
    return this.missions.activeCheckpoints();
  }

  bestTimeFor(id: string): number | null {
    return this.missions.bestTimeFor(id);
  }

  canStart(def: MissionDef): boolean {
    return this.missions.canStart(def);
  }

  update(context: MissionUpdateContext): MissionUpdateResult {
    return this.missions.update(context);
  }

  notifyKill(groupId: string): void {
    this.missions.notifyKill(groupId);
  }

  completeTransit(mode: MissionTransitMode, stopId: string): MissionDef | null {
    return this.missions.completeTransit(mode, stopId);
  }

  failActive(): void {
    this.missions.failActive();
  }

  start(id: string): boolean {
    return this.missions.start(id) !== null;
  }

  /** Compute the payout without touching money, weapons or the HUD. */
  payoutFor(def: MissionDef, occupation: string): MissionPayout {
    return {
      reward: missionRewardFor(def.rewardMoney, occupation),
      rewardWeapon: def.rewardWeapon,
      rewardAmmo: def.rewardAmmo ?? (def.rewardWeapon ? 30 : 18)
    };
  }

  /**
   * Track the last profile/occupation pair that received its bonus. A changed
   * key with a zero amount still matters: Game must persist the new key so a
   * later reload does not grant the bonus twice.
   */
  claimOccupationBonus(profileId: string, occupation: string): OccupationBonusResult {
    const key = `${profileId}:${occupation}`;
    if (this.occupationBonusKey === key) return { changed: false, amount: 0 };
    this.occupationBonusKey = key;
    return { changed: true, amount: occupationBonusFor(occupation) };
  }

  snapshot(): ProgressionSnapshot {
    return {
      missions: this.missions.snapshot(),
      occupationBonusKey: this.occupationBonusKey
    };
  }

  restore(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const saved = data as { missions?: unknown; occupationBonusKey?: unknown };
    this.missions.restore(saved.missions);
    this.occupationBonusKey =
      typeof saved.occupationBonusKey === 'string' ? saved.occupationBonusKey : '';
  }

  reset(): void {
    this.missions.reset();
    this.occupationBonusKey = '';
  }
}
