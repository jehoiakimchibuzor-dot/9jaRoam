import * as THREE from 'three';
import { APP_BILLBOARD, GANO_BILLBOARD, billboardCentreY } from '../world/BillboardLocations.ts';
import { clamp } from './Physics.ts';

export interface PhotoPreset {
  id: 'ganoboard' | 'appboard' | 'skyline';
  label: string;
  target: THREE.Vector3;
  yaw: number;
  pitch: number;
  distance: number;
}

/**
 * Framing presets for the two roadside LED walls and a skyline shot. The board
 * centres match the meshes built in Game (2.6 m post height + half of a 24 m
 * screen). Yaw follows the same orbit convention as the chase camera: yaw 0
 * sits on +Z, yaw PI/2 sits on +X.
 */
export const PHOTO_PRESETS: readonly PhotoPreset[] = [
  {
    id: 'ganoboard',
    label: 'GANO',
    target: new THREE.Vector3(GANO_BILLBOARD.x, billboardCentreY(GANO_BILLBOARD), GANO_BILLBOARD.z),
    yaw: 0,
    pitch: 0.12,
    distance: 34
  },
  {
    id: 'appboard',
    label: 'APP',
    target: new THREE.Vector3(APP_BILLBOARD.x, billboardCentreY(APP_BILLBOARD), APP_BILLBOARD.z),
    yaw: Math.PI / 2,
    pitch: 0.12,
    distance: 34
  },
  {
    id: 'skyline',
    label: 'CITY',
    target: new THREE.Vector3(0, 8, 20),
    yaw: 0.6,
    pitch: 0.42,
    distance: 55
  }
];

/**
 * A cinematic orbit camera used only while photo mode is on. It never touches
 * the chase camera state, so leaving photo mode restores the normal view
 * immediately. Drag orbits, pinch/wheel zooms, and the presets jump between
 * useful marketing shots.
 */
export class PhotoMode {
  yaw = 0;
  pitch = 0.12;
  distance = 34;
  orbit = true;
  slowMotion = true;

  private readonly focus = new THREE.Vector3().copy(PHOTO_PRESETS[0].target);
  private readonly desired = new THREE.Vector3();
  private index = 0;

  get presetLabel(): string {
    return PHOTO_PRESETS[this.index].label;
  }

  get presetId(): PhotoPreset['id'] {
    return PHOTO_PRESETS[this.index].id;
  }

  applyLook(lookX: number, lookY: number, zoom: number): void {
    this.yaw -= lookX * 0.006;
    this.pitch = clamp(this.pitch - lookY * 0.004, -0.4, 1.25);
    this.distance = clamp(this.distance + zoom, 5, 80);
  }

  /** Select a preset by index; wraps so the arrow buttons can cycle forever. */
  setPreset(index: number): void {
    this.index = ((index % PHOTO_PRESETS.length) + PHOTO_PRESETS.length) % PHOTO_PRESETS.length;
    const preset = PHOTO_PRESETS[this.index];
    this.focus.copy(preset.target);
    this.yaw = preset.yaw;
    this.pitch = preset.pitch;
    this.distance = preset.distance;
  }

  cycle(delta: number): void {
    this.setPreset(this.index + delta);
  }

  /** Focus on an arbitrary world point (used by the free camera preset). */
  lookAtPoint(point: THREE.Vector3): void {
    this.focus.copy(point);
  }

  update(camera: THREE.PerspectiveCamera, dt: number): void {
    if (this.orbit) this.yaw += dt * 0.1;
    const horizontal = Math.cos(this.pitch) * this.distance;
    this.desired.set(
      this.focus.x + Math.sin(this.yaw) * horizontal,
      Math.max(0.8, this.focus.y + Math.sin(this.pitch) * this.distance),
      this.focus.z + Math.cos(this.yaw) * horizontal
    );
    const damp = 1 - Math.exp(-6 * dt);
    camera.position.lerp(this.desired, damp);
    camera.lookAt(this.focus);
    const fov = 55;
    if (Math.abs(camera.fov - fov) > 0.02) {
      camera.fov += (fov - camera.fov) * damp;
      camera.updateProjectionMatrix();
    }
  }
}
