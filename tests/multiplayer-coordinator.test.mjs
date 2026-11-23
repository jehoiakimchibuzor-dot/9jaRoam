import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { MultiplayerCoordinator } from '../src/game/systems/MultiplayerCoordinator.ts';

class FakeService {
  constructor() {
    this.isConnected = false;
    this.selfUid = 'self';
    this.onlineCount = 0;
    this.listeners = [];
    this.starts = [];
    this.stops = 0;
    this.poses = [];
  }

  subscribe(listener) {
    this.listeners.push(listener);
    listener([]);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  emit(players, count) {
    this.onlineCount = count;
    for (const listener of [...this.listeners]) listener(players);
  }

  async start(user) {
    this.starts.push(user);
    this.isConnected = true;
    return true;
  }

  stop() {
    this.stops += 1;
    this.isConnected = false;
  }

  updatePose(pose) {
    this.poses.push(pose);
  }
}

class FakeRemotePlayers {
  constructor() {
    this.updates = [];
    this.frames = [];
    this.disposed = 0;
  }

  update(players, selfUid) {
    this.updates.push({ players, selfUid });
  }

  updateFrame(dt) {
    this.frames.push(dt);
  }

  dispose() {
    this.disposed += 1;
  }
}

class FakeBadge {
  constructor() {
    this.id = '';
    this.className = '';
    this.textContent = '';
    this.classes = new Set(['is-hidden']);
    this.toggles = [];
    this.classList = {
      toggle: (token, force) => {
        this.toggles.push([token, force]);
        if (force === true) this.classes.add(token);
        else if (force === false) this.classes.delete(token);
        else if (this.classes.has(token)) this.classes.delete(token);
        else this.classes.add(token);
      }
    };
  }
}

class FakeBadgeHost {
  constructor() {
    this.appended = [];
  }

  appendChild(node) {
    this.appended.push(node);
  }
}

function makeCoordinator() {
  const service = new FakeService();
  const remote = new FakeRemotePlayers();
  const badge = new FakeBadge();
  const host = new FakeBadgeHost();
  const toasts = [];
  const pose = { x: 1, y: 2, z: 3, yaw: 0.4, mode: 'foot' };
  const ctl = new MultiplayerCoordinator({
    scene: new THREE.Scene(),
    service,
    remotePlayersFactory: () => remote,
    badgeFactory: () => badge,
    badgeHost: host,
    getPose: () => ({ ...pose }),
    onToast: (message) => toasts.push(message)
  });
  return { ctl, service, remote, badge, host, toasts, pose };
}

test('constructor wires the badge, remote players and service subscription', () => {
  const { badge, host, remote, service } = makeCoordinator();
  assert.deepEqual(host.appended, [badge]);
  assert.equal(badge.id, 'online-count');
  assert.equal(badge.className, 'online-count is-hidden');
  assert.equal(badge.textContent, 'ONLINE · 0');
  assert.equal(badge.classes.has('is-hidden'), true);
  assert.deepEqual(badge.toggles[0], ['is-hidden', true]);
  assert.deepEqual(remote.updates, [{ players: [], selfUid: 'self' }]);
  assert.equal(service.listeners.length, 1);
});

test('presence counts preserve the existing badge and join/leave toasts', () => {
  const { badge, toasts, service } = makeCoordinator();
  assert.deepEqual(toasts, []);

  service.emit([], 1);
  assert.equal(badge.textContent, 'ONLINE · 1');
  assert.equal(badge.classes.has('is-hidden'), false);
  assert.deepEqual(toasts, ['PLAYER JOINED KANO']);

  service.emit([], 2);
  assert.deepEqual(toasts, ['PLAYER JOINED KANO', 'PLAYER JOINED KANO']);
  service.emit([], 1);
  assert.equal(toasts.at(-1), 'PLAYER LEFT KANO');

  service.emit([], 0);
  assert.equal(badge.textContent, 'ONLINE · 0');
  assert.equal(badge.classes.has('is-hidden'), true);
  assert.equal(toasts.length, 3);
});

test('setUser stops guests and starts signed-in profiles on every call', () => {
  const { ctl, service } = makeCoordinator();
  const guest = { id: 'guest', isGuest: true };
  const signedIn = { id: 'user-1', isGuest: false };

  ctl.setUser(guest);
  ctl.setUser(guest);
  assert.equal(service.stops, 2);
  assert.equal(service.starts.length, 0);

  ctl.setUser(signedIn);
  ctl.setUser(signedIn);
  assert.deepEqual(service.starts, [signedIn, signedIn]);
});

test('update uploads the current pose only while connected and advances remote interpolation', () => {
  const { ctl, pose, remote, service } = makeCoordinator();
  ctl.update(0.5);
  assert.deepEqual(service.poses, []);
  assert.deepEqual(remote.frames, []);

  service.isConnected = true;
  ctl.update(0.5);
  assert.deepEqual(service.poses, [pose]);
  assert.deepEqual(remote.frames, [0.5]);
});

test('dispose unsubscribes and releases remote player resources', () => {
  const { ctl, remote, service } = makeCoordinator();
  ctl.dispose();
  assert.equal(service.listeners.length, 0);
  assert.equal(remote.disposed, 1);
});
