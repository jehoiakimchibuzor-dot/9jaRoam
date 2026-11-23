import * as THREE from 'three';
import type { UserProfile } from './AuthService.ts';
import type { PlayerPose, RemotePlayerState } from './MultiplayerService.ts';

/** Minimal badge surface used by the coordinator; HTMLElement satisfies it. */
export interface BadgeElement {
  id: string;
  className: string;
  textContent: string;
  classList: {
    toggle(token: string, force?: boolean): unknown;
  };
}

export interface BadgeHost {
  appendChild(node: BadgeElement): void;
}

export interface RemotePlayersLike {
  update(players: RemotePlayerState[], selfUid: string | null): void;
  updateFrame(dt: number): void;
  dispose(): void;
}

export interface MultiplayerServiceLike {
  readonly isConnected: boolean;
  readonly selfUid: string | null;
  readonly onlineCount: number;
  subscribe(listener: (players: RemotePlayerState[]) => void): () => void;
  start(user: UserProfile): Promise<boolean>;
  stop(): void;
  updatePose(pose: PlayerPose): void;
}

export interface MultiplayerCoordinatorDeps {
  scene: THREE.Scene;
  getPose: () => PlayerPose;
  onToast: (message: string) => void;
  /** Injected so the coordinator can be tested without Firebase or WebGL. */
  service: MultiplayerServiceLike;
  /** Injected so the coordinator can be tested without the WebGL avatar class. */
  remotePlayersFactory: (scene: THREE.Scene) => RemotePlayersLike;
  badgeFactory?: () => BadgeElement;
  badgeHost?: BadgeHost | null;
}

function defaultBadgeFactory(): BadgeElement {
  const badge = document.createElement('div');
  badge.id = 'online-count';
  badge.className = 'online-count is-hidden';
  badge.textContent = 'ONLINE · 1';
  return badge;
}

function defaultBadgeHost(): BadgeHost | null {
  if (typeof document === 'undefined') return null;
  return (document.getElementById('hud') ?? document.body) as unknown as BadgeHost;
}

/**
 * Owns the Game-side multiplayer concerns: the singleton service handle,
 * remote nameplates, the online badge, and the per-frame own-pose upload.
 * Firebase paths and rendering recipes remain in their own modules.
 */
export class MultiplayerCoordinator {
  private readonly service: MultiplayerServiceLike;
  private readonly remotePlayers: RemotePlayersLike;
  private readonly getPose: () => PlayerPose;
  private readonly onToast: (message: string) => void;
  private readonly badge: BadgeElement;
  private readonly unsubscribe: () => void;
  private lastOnlineCount = -1;

  constructor(deps: MultiplayerCoordinatorDeps) {
    this.service = deps.service;
    this.remotePlayers = deps.remotePlayersFactory(deps.scene);
    this.getPose = deps.getPose;
    this.onToast = deps.onToast;
    this.badge = deps.badgeFactory ? deps.badgeFactory() : defaultBadgeFactory();
    const badgeHost = deps.badgeHost === undefined ? defaultBadgeHost() : deps.badgeHost;
    badgeHost?.appendChild(this.badge);
    this.unsubscribe = this.service.subscribe((players) => this.onPlayersUpdated(players));
  }

  /** Presence must refresh on every setUser call, even for the same profile. */
  setUser(user: UserProfile): void {
    if (user.isGuest) this.service.stop();
    else void this.service.start(user);
  }

  update(dt: number): void {
    if (!this.service.isConnected) return;
    this.service.updatePose(this.getPose());
    this.remotePlayers.updateFrame(dt);
  }

  dispose(): void {
    this.unsubscribe();
    this.remotePlayers.dispose();
  }

  private onPlayersUpdated(players: RemotePlayerState[]): void {
    // Count presence, not just renderable poses: a second phone can be online
    // while it is paused or has not moved yet.
    const count = this.service.onlineCount;
    this.remotePlayers.update(players, this.service.selfUid);

    this.badge.classList.toggle('is-hidden', count === 0);
    this.badge.textContent = `ONLINE · ${count}`;

    if (this.lastOnlineCount >= 0 && count !== this.lastOnlineCount && count > 0) {
      this.onToast(count > this.lastOnlineCount ? 'PLAYER JOINED KANO' : 'PLAYER LEFT KANO');
    }
    this.lastOnlineCount = count;
  }
}
