import * as THREE from 'three';
import type { Collider } from '../world/City.ts';
import { clamp, rayWallDistance } from './Physics.ts';

export type CameraMode = 'foot' | 'drive' | 'passenger' | 'entering' | 'exiting' | 'falling';

export interface CameraInteriorBounds {
  center: THREE.Vector3;
  roomW: number;
  roomD: number;
  /** Optional floor Y of the current room (defaults to 0). */
  floorY?: number;
  /** Optional taller ceiling, used by the mansion's upper floor. */
  ceilingY?: number;
  /** Optional outer building bounds (world space) so camera never exits the shell. */
  buildingMinX?: number;
  buildingMaxX?: number;
  buildingMinZ?: number;
  buildingMaxZ?: number;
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
  /** Optional interior wall/furniture colliders in world space. */
  interiorColliders?: readonly Collider[];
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
  private wasInside = false;
  private indoorDist = 2.6;
  private avoidYaw = 0;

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

    let roomIdealDist = 2.6;
    let roomMinDim = 4;
    if (inside && ctx.activeInterior) {
      const r = ctx.activeInterior;
      roomMinDim = Math.max(1.2, Math.min(r.roomW, r.roomD));
      const areaSpan = Math.sqrt(Math.max(1, r.roomW * r.roomD));
      roomIdealDist = clamp(Math.min(roomMinDim * 0.72, areaSpan * 0.48), 1.65, 4.0);
    }
    if (inside && !this.wasInside) {
      this.indoorDist = Math.max(1.55, roomIdealDist * 0.88);
      this.avoidYaw = 0;
    } else if (!inside && this.wasInside) {
      this.avoidYaw = 0;
    }
    if (inside) {
      const distDamp = this.snapNext ? 1 : 1 - Math.exp(-5.0 * dt);
      this.indoorDist += (roomIdealDist - this.indoorDist) * distDamp;
    }
    this.wasInside = inside;

    const dist = driving
      ? clamp(
          this.distance + bridgeBlend * 4.5 + (isBike ? 3.2 : 5) + flightBoom,
          isPlane ? planeMin : isBike ? 4.5 : 7,
          bridgeBlend > 0.95 ? 26 : isPlane ? planeMax : 16
        )
      : passenger
        ? clamp(this.distance + 3.2, 4.5, 12)
        : inside
          ? this.indoorDist
          : falling
            ? Math.max(this.distance, 7.5)
            : this.distance + pitchBoom;

    const indoorColliders = inside
      ? (ctx.interiorColliders ?? ctx.queryCameraColliders(base.x, base.z, base.x, base.z, dist + 1))
      : null;

    const computeRay = (yawAngle: number): { hit: number; length: number; dx: number; dy: number; dz: number } => {
      const oX = Math.sin(yawAngle) * Math.cos(pitch) * dist;
      const smallRoomLift = inside ? clamp((3.2 - roomMinDim) * 0.08, 0, 0.25) : 0;
      const oY = Math.sin(pitch) * dist + (driving ? 0.25 : passenger ? 0.45 : inside ? 0.22 + smallRoomLift : 0.65);
      const oZ = Math.cos(yawAngle) * Math.cos(pitch) * dist;
      const destX = base.x + oX;
      const destY = Math.max(inside ? (ctx.activeInterior?.floorY ?? baseY) + 0.25 : 0.55, baseY + height + oY);
      const destZ = base.z + oZ;
      const rx = destX - base.x;
      const rz = destZ - base.z;
      const len = Math.hypot(rx, rz);
      if (len <= 0.01) return { hit: len, length: len, dx: destX, dy: destY, dz: destZ };
      const cands = inside
        ? indoorColliders!
        : ctx.queryCameraColliders(base.x, base.z, destX, destZ, 1);
      this.direction.set(rx / len, 0, rz / len);
      const margin = inside ? 0.18 : 0.5;
      const minY = Math.min(targetY, destY) - margin;
      const maxY = Math.max(targetY, destY) + margin;
      const hit = rayWallDistance(cands, base, this.direction, len, minY, maxY, targetY, destY);
      return { hit, length: len, dx: destX, dy: destY, dz: destZ };
    };

    if (inside && indoorColliders && indoorColliders.length > 0) {
      const primary = computeRay(this.yaw);
      const current = this.avoidYaw === 0 ? primary : computeRay(this.yaw + this.avoidYaw);
      if (current.hit < Math.min(1.25, dist * 0.55)) {
        let bestOff = this.avoidYaw;
        let bestHit = current.hit;
        for (const off of [0.42, -0.42, 0.85, -0.85, 1.3, -1.3]) {
          const probe = computeRay(this.yaw + off);
          if (probe.hit > bestHit + 0.35) {
            bestHit = probe.hit;
            bestOff = off;
          }
        }
        const steerDamp = this.snapNext ? 1 : 1 - Math.exp(-5.5 * dt);
        this.avoidYaw += (bestOff - this.avoidYaw) * steerDamp;
      } else if (primary.hit >= Math.min(1.5, dist * 0.7)) {
        const decayDamp = this.snapNext ? 1 : 1 - Math.exp(-3.5 * dt);
        this.avoidYaw += (0 - this.avoidYaw) * decayDamp;
      }
    }

    const activeYaw = inside ? this.yaw + this.avoidYaw : this.yaw;
    const res = computeRay(activeYaw);
    const desired = this.desired.set(res.dx, res.dy, res.dz);
    const ox = desired.x - base.x;
    const oz = desired.z - base.z;
    const length = res.length;
    if (length > 0.01 && res.hit < length) {
      const pad = inside ? 0.25 : 0.3;
      const minFrac = inside ? Math.min(0.45, 0.7 / length) : 0.32;
      const k = Math.max(minFrac, (res.hit - pad) / length);
      const baseLift = baseY + height + (inside ? 0.22 : 0.65);
      const lift = desired.y - baseLift;
      desired.x = base.x + ox * k;
      desired.z = base.z + oz * k;
      desired.y = Math.max(inside ? (ctx.activeInterior?.floorY ?? baseY) + 0.25 : 0.55, baseLift + lift * k);
    }

    const clampToInteriorBounds = (pt: THREE.Vector3) => {
      if (!inside || !ctx.activeInterior) return;
      const room = ctx.activeInterior;
      if (
        room.buildingMinX !== undefined &&
        room.buildingMaxX !== undefined &&
        room.buildingMinZ !== undefined &&
        room.buildingMaxZ !== undefined
      ) {
        const bPad = 0.28;
        pt.x = clamp(pt.x, room.buildingMinX + bPad, room.buildingMaxX - bPad);
        pt.z = clamp(pt.z, room.buildingMinZ + bPad, room.buildingMaxZ - bPad);
      } else {
        const margin = 0.55;
        pt.x = clamp(pt.x, room.center.x - room.roomW / 2 + margin, room.center.x + room.roomW / 2 - margin);
        pt.z = clamp(pt.z, room.center.z - room.roomD / 2 + margin, room.center.z + room.roomD / 2 - margin);
      }
      const floorY = room.floorY ?? 0;
      const ceilY = Math.max(targetY + 0.55, room.ceilingY ?? ctx.interiorCeiling);
      pt.y = clamp(pt.y, floorY + 0.25, ceilY - 0.45);
    };

    clampToInteriorBounds(desired);

    const damp = this.snapNext ? 1 : 1 - Math.exp(-(chasing ? 7 : inside ? 10 : 9) * dt);
    this.snapNext = false;
    this.position.lerp(desired, damp);

    // Post-lerp validation indoors: never allow interpolation to cut through a wall or exit shell.
    if (inside) {
      clampToInteriorBounds(this.position);
      if (indoorColliders && indoorColliders.length > 0) {
        const px = this.position.x - base.x;
        const pz = this.position.z - base.z;
        const pLen = Math.hypot(px, pz);
        if (pLen > 0.01) {
          this.direction.set(px / pLen, 0, pz / pLen);
          const pMinY = Math.min(targetY, this.position.y) - 0.15;
          const pMaxY = Math.max(targetY, this.position.y) + 0.15;
          const pHit = rayWallDistance(indoorColliders, base, this.direction, pLen, pMinY, pMaxY, targetY, this.position.y);
          if (pHit < pLen) {
            const k = Math.max(Math.min(0.45, 0.7 / pLen), (pHit - 0.22) / pLen);
            this.position.x = base.x + px * k;
            this.position.z = base.z + pz * k;
            this.position.y = targetY + (this.position.y - targetY) * k;
          }
        }
      }
    }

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
