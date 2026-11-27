import * as THREE from 'three';
import type { Collider } from '../world/City.ts';
import { clamp, rayWallDistance } from './Physics.ts';

export type CameraMode = 'foot' | 'drive' | 'passenger' | 'entering' | 'exiting' | 'falling';

export interface CameraInteriorBounds {
  center: THREE.Vector3;
  roomW: number;
  roomD: number;
  /** Optional taller ceiling, used by the mansion's upper floor. */
  ceilingY?: number;
}

export type CameraColliderQuery = (
  ax: number,
  az: number,
  bx: number,
  bz: number,
  pad: number
) => readonly Collider[];

export interface CameraVehicle {
  group: THREE.Group;
  access?: { cameraHeight: number };
  kind?: 'car' | 'bike' | 'plane' | 'helicopter';
  length?: number;
}

export interface CameraUpdateContext {
  dt: number;
  mode: CameraMode;
  inside: boolean;
  activeInterior: CameraInteriorBounds | null;
  playerPosition: THREE.Vector3;
  playerCrouched: boolean;
  vehicle: CameraVehicle | null;
  /** World-space seat the passenger occupies, when riding along. */
  passengerSeatPosition?: THREE.Vector3;
  isBike: boolean;
  nitroBoostInput: number;
  interiorCeiling: number;
  queryCameraColliders: CameraColliderQuery;
}

/**
 * Chase-camera state and math. Game owns the Three camera instance itself so
 * rendering, resizing and lighting keep their existing references; this class
 * only drives its transform, FOV and the vehicle boost-flame visibility.
 */
export class CameraController {
  yaw = 0;
  pitch = 0.2;
  distance = 5.4;
  shake = 0;
  snapNext = false;
  readonly position = new THREE.Vector3(0, 2.6, 8);
  readonly target = new THREE.Vector3();
  readonly direction = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();

  applyLook(lookX: number, lookY: number, zoom: number): void {
    this.yaw -= lookX * 0.0045;
    this.pitch = clamp(this.pitch - lookY * 0.0035, -0.35, 1.25);
    this.distance = clamp(this.distance + zoom, 2.2, 14);
  }

  addShake(amount: number, cap = 0.95): void {
    this.shake = Math.min(cap, this.shake + amount);
  }

  decayShake(dt: number): void {
    this.shake = Math.max(0, this.shake - dt * 1.7);
  }

  forward(): THREE.Vector3 {
    return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  update(camera: THREE.PerspectiveCamera, ctx: CameraUpdateContext): void {
    const dt = ctx.dt;
    const falling = ctx.mode === 'falling';
    const passenger = ctx.mode === 'passenger';
    const driving = ctx.mode === 'drive' || ctx.mode === 'entering' || ctx.mode === 'exiting';
    const chasing = driving || passenger;
    const vehicle = ctx.vehicle;
    const base = chasing && vehicle
      ? passenger ? (ctx.passengerSeatPosition ?? vehicle.group.position) : vehicle.group.position
      : ctx.playerPosition;
    const baseY = base.y;
    const height = passenger
      ? 1.15
      : driving ? vehicle?.access?.cameraHeight ?? 1.75 : ctx.playerCrouched ? 1.05 : 1.5;
    const targetY = baseY + height;
    this.target.set(base.x, targetY, base.z);

    const inside = ctx.inside;
    const isBike = ctx.isBike;
    const isPlane = driving && vehicle?.kind === 'plane';
    const isHelicopter = driving && vehicle?.kind === 'helicopter';
    // Bridge blending is for road vehicles only. Triggering it from altitude
    // made the chase camera zoom out every time an aircraft climbed above 6 m.
    const bridgeBlend =
      driving && !ctx.inside && !isPlane && !isHelicopter
        ? clamp((baseY - 0.6) / 5.8, 0, 1)
        : 0;
    // A fixed flight boom keeps the chase camera steady. The old altitude-based
    // boom added up to 8 m of distance as the aircraft climbed, which read as
    // the camera zooming in and out. Bigger airliners need a longer boom so the
    // camera sits behind the tail instead of inside the wing.
    const planeLength = isPlane ? Math.max(vehicle?.length ?? 16, 16) : 16;
    const flightBoom = isPlane ? clamp(planeLength * 0.55, 7.5, 20) : isHelicopter ? 5 : 0;
    const planeMin = Math.max(13, planeLength * 0.85);
    const planeMax = Math.max(26, planeLength * 1.4);
    const pitch = clamp(this.pitch + bridgeBlend * 0.3, -0.35, 1.35);
    // Looking further down on foot eases the camera back as it rises, so a
    // single downward drag can clear a tall billboard instead of stopping at
    // rooftop height. Pinching still controls the base distance.
    const pitchBoom =
      !driving && !inside && !falling ? clamp((pitch - 0.45) / 0.85, 0, 1) * 12 : 0;
    const dist = driving
      ? clamp(
          this.distance + bridgeBlend * 4.5 + (isBike ? 3.2 : 5) + flightBoom,
          isPlane ? planeMin : isBike ? 4.5 : 7,
          bridgeBlend > 0.95 ? 26 : isPlane ? planeMax : 16
        )
      : passenger
        ? clamp(this.distance + 3.2, 4.5, 12)
        : inside
        ? clamp(this.distance, 2.2, 3.0)
        : falling
          ? Math.max(this.distance, 7.5)
          : this.distance + pitchBoom;
    const offX = Math.sin(this.yaw) * Math.cos(pitch) * dist;
    const offY = Math.sin(pitch) * dist + (driving ? 0.25 : passenger ? 0.45 : inside ? 0.35 : 0.65);
    const offZ = Math.cos(this.yaw) * Math.cos(pitch) * dist;
    const desired = this.desired.set(
      base.x + offX,
      Math.max(0.55, baseY + height + offY),
      base.z + offZ
    );

    if (inside && ctx.activeInterior) {
      const room = ctx.activeInterior;
      const margin = 0.55;
      desired.x = clamp(
        desired.x,
        room.center.x - room.roomW / 2 + margin,
        room.center.x + room.roomW / 2 - margin
      );
      desired.z = clamp(
        desired.z,
        room.center.z - room.roomD / 2 + margin,
        room.center.z + room.roomD / 2 - margin
      );
      desired.y = Math.min(desired.y, (room.ceilingY ?? ctx.interiorCeiling) - 0.45);
    } else {
      const ox = desired.x - base.x;
      const oz = desired.z - base.z;
      const length = Math.hypot(ox, oz);
      if (length > 0.01) {
        this.direction.set(ox / length, 0, oz / length);
        const candidates = ctx.queryCameraColliders(base.x, base.z, desired.x, desired.z, 1);
        // Only colliders touching the actual sloped sightline may pull the
        // camera in. The broad band is a cheap prefilter; rayWallDistance then
        // interpolates Y at the collider's XZ entry/exit. Untagged colliders
        // stay vertically infinite and keep blocking as before.
        const margin = 0.5;
        const minY = Math.min(targetY, desired.y) - margin;
        const maxY = Math.max(targetY, desired.y) + margin;
        const hit = rayWallDistance(
          candidates,
          base,
          this.direction,
          length,
          minY,
          maxY,
          targetY,
          desired.y
        );
        if (hit < length) {
          const k = Math.max(0.32, (hit - 0.3) / length);
          const lift = desired.y - (baseY + height + 0.65);
          desired.x = base.x + ox * k;
          desired.z = base.z + oz * k;
          desired.y = baseY + height + 0.65 + lift * k;
        }
      }
    }

    const damp = this.snapNext ? 1 : 1 - Math.exp(-(chasing ? 7 : 9) * dt);
    this.snapNext = false;
    this.position.lerp(desired, damp);
    camera.position.copy(this.position);
    if (this.shake > 0.001) {
      const amp = this.shake * 0.32;
      camera.position.x += (Math.random() - 0.5) * amp;
      camera.position.y += (Math.random() - 0.5) * amp;
      camera.position.z += (Math.random() - 0.5) * amp;
    }
    camera.lookAt(this.target.x, this.target.y + (chasing ? 0.3 : 0.1), this.target.z);

    // Nitro widens the field of view to sell the speed, then eases back when
    // the boost ends. Flames are hidden whenever the player leaves the car.
    const boost = driving && vehicle && !isPlane && !isHelicopter ? ctx.nitroBoostInput : 0;
    const targetFov = 58 + boost * 10;
    if (Math.abs(camera.fov - targetFov) > 0.02) {
      camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-7 * dt));
      camera.updateProjectionMatrix();
    }
    if (vehicle) {
      const flames = vehicle.group.userData.boostFlames as THREE.Group | undefined;
      if (flames && boost <= 0.01) flames.visible = false;
    }
  }
}
