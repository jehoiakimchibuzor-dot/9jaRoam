import test from 'node:test';
import assert from 'node:assert/strict';
import { GameAudio } from '../src/game/systems/GameAudio.ts';

class FakeParam {
  constructor(value = 0) {
    this.value = value;
    this.calls = [];
  }

  setValueAtTime(value, time) {
    this.calls.push(['set', value, time]);
    this.value = value;
    return this;
  }

  exponentialRampToValueAtTime(value, time) {
    this.calls.push(['ramp', value, time]);
    this.value = value;
    return this;
  }
}

class FakeNode {
  constructor(ctx, kind) {
    this.ctx = ctx;
    this.kind = kind;
    this.connections = [];
    this.disconnected = false;
  }

  connect(target) {
    this.connections.push(target);
    return target;
  }

  disconnect() {
    this.disconnected = true;
    this.connections.length = 0;
  }
}

class FakeGain extends FakeNode {
  constructor(ctx) {
    super(ctx, 'gain');
    this.gain = new FakeParam(0);
  }
}

class FakeScheduledNode extends FakeNode {
  constructor(ctx, kind) {
    super(ctx, kind);
    this.startCalls = [];
    this.stopCalls = [];
  }

  start(time) {
    this.startCalls.push(time);
  }

  stop(time) {
    this.stopCalls.push(time);
  }
}

class FakeOscillator extends FakeScheduledNode {
  constructor(ctx) {
    super(ctx, 'oscillator');
    this.type = 'sine';
    this.frequency = new FakeParam(0);
  }
}

class FakeBufferSource extends FakeScheduledNode {
  constructor(ctx) {
    super(ctx, 'source');
    this.buffer = null;
  }
}

class FakeFilter extends FakeNode {
  constructor(ctx) {
    super(ctx, 'filter');
    this.type = 'lowpass';
    this.frequency = new FakeParam(0);
  }
}

class FakeBuffer {
  constructor(channels, length, sampleRate) {
    this.channels = channels;
    this.sampleRate = sampleRate;
    this.data = new Float32Array(length);
  }

  getChannelData() {
    return this.data;
  }
}

class FakeUnlockTarget {
  constructor() {
    this.listeners = new Map();
    this.added = [];
    this.removed = [];
  }

  addEventListener(type, listener, options) {
    this.added.push([type, listener, options]);
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    this.removed.push([type, listener]);
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener)
    );
  }

  fire(type) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

class FakeAudioContext {
  static instances = [];

  constructor() {
    this.currentTime = 1;
    this.sampleRate = 100;
    this.state = 'running';
    this.destination = new FakeNode(this, 'destination');
    this.resumeCalls = 0;
    this.closeCalls = 0;
    this.created = { gains: [], oscillators: [], sources: [], filters: [], buffers: [] };
    FakeAudioContext.instances.push(this);
  }

  createGain() {
    const node = new FakeGain(this);
    this.created.gains.push(node);
    return node;
  }

  createOscillator() {
    const node = new FakeOscillator(this);
    this.created.oscillators.push(node);
    return node;
  }

  createBufferSource() {
    const node = new FakeBufferSource(this);
    this.created.sources.push(node);
    return node;
  }

  createBiquadFilter() {
    const node = new FakeFilter(this);
    this.created.filters.push(node);
    return node;
  }

  createBuffer(channels, length, sampleRate) {
    const buffer = new FakeBuffer(channels, length, sampleRate);
    this.created.buffers.push(buffer);
    return buffer;
  }

  resume() {
    this.resumeCalls += 1;
    this.state = 'running';
    return Promise.resolve();
  }

  close() {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }
}

function makeAudio() {
  FakeAudioContext.instances.length = 0;
  const audio = new GameAudio({
    contextFactory: () => FakeAudioContext,
    random: () => 0.5
  });
  return { audio, contexts: FakeAudioContext.instances };
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not near ${expected}`);
}

test('ensure is idempotent, resumes a suspended context and builds one noise buffer', () => {
  const { audio, contexts } = makeAudio();
  audio.ensure();
  assert.equal(contexts.length, 1);
  const ctx = contexts[0];
  const master = ctx.created.gains[0];
  assert.equal(master.gain.value, 0.32);
  assert.deepEqual(master.connections, [ctx.destination]);
  assert.equal(ctx.created.buffers.length, 1);
  assert.equal(ctx.created.buffers[0].data.length, 35);
  assert.deepEqual([...new Set(ctx.created.buffers[0].data)], [0]);
  assert.equal(audio.ready, true);

  audio.ensure();
  assert.equal(contexts.length, 1);
  ctx.state = 'suspended';
  audio.ensure();
  assert.equal(ctx.resumeCalls, 1);
});

test('unavailable audio contexts stay silent without throwing', () => {
  const audio = new GameAudio({ contextFactory: () => undefined });
  audio.ensure();
  assert.equal(audio.ready, false);
  assert.doesNotThrow(() => {
    audio.shot('pistol');
    audio.hit();
    audio.ui();
    audio.siren(true);
    audio.siren(false);
  });
});

test('unlock listeners live with audio and are removed on dispose', () => {
  const { audio, contexts } = makeAudio();
  const target = new FakeUnlockTarget();
  audio.attachUnlock(target);
  audio.attachUnlock(target);
  assert.deepEqual(
    target.added.map(([type]) => type),
    ['pointerdown', 'keydown']
  );
  assert.equal(target.added[0][2].once, true);

  target.fire('pointerdown');
  assert.equal(contexts.length, 1);

  audio.detachUnlock();
  assert.deepEqual(
    target.removed.map(([type]) => type),
    ['pointerdown', 'keydown']
  );
  audio.attachUnlock(target);
  assert.equal(target.added.length, 4);
  audio.dispose();
  assert.equal(target.removed.length, 4);
});

test('weapon cues keep their existing burst and oscillator recipes', () => {
  const recipes = {
    pistol: { filter: 1800, type: 'square', frequency: 150, slide: 70 },
    revolver: { filter: 1700, type: 'square', frequency: 125, slide: 60 },
    smg: { filter: 2000, type: 'square', frequency: 180, slide: 90 },
    shotgun: { filter: 1600, type: 'sawtooth', frequency: 90, slide: 45 },
    rifle: { filter: 2200, type: 'square', frequency: 130, slide: 55 },
    carbine: { filter: 2200, type: 'square', frequency: 130, slide: 55 },
    machete: { filter: 900 },
    melee: { filter: 900 }
  };

  for (const [cue, expected] of Object.entries(recipes)) {
    const { audio, contexts } = makeAudio();
    audio.shot(cue);
    const ctx = contexts[0];
    assert.equal(ctx.created.sources.length, 1, `${cue} should use one noise burst`);
    assert.equal(ctx.created.filters[0].frequency.value, expected.filter, `${cue} filter`);
    if (expected.type === undefined) {
      assert.equal(ctx.created.oscillators.length, 0, `${cue} should not use an oscillator`);
      continue;
    }
    assert.equal(ctx.created.oscillators.length, 1, `${cue} should use one oscillator`);
    const osc = ctx.created.oscillators[0];
    assert.equal(osc.type, expected.type, `${cue} oscillator type`);
    assert.deepEqual(
      osc.frequency.calls.map(([kind, value]) => [kind, value]),
      [
        ['set', expected.frequency],
        ['ramp', expected.slide]
      ],
      `${cue} pitch slide`
    );
  }
});

test('siren opens, ignores repeat calls, then stops and disconnects every node', () => {
  const { audio, contexts } = makeAudio();
  audio.siren(true);
  const ctx = contexts[0];
  assert.equal(audio.sirenActive, true);
  assert.equal(ctx.created.oscillators.length, 2);
  assert.equal(ctx.created.gains.length, 3);

  const [sirenOsc, lfo] = ctx.created.oscillators;
  const [master, sirenGain, lfoGain] = ctx.created.gains;
  assert.equal(sirenOsc.type, 'sawtooth');
  assert.equal(sirenOsc.frequency.value, 640);
  assert.equal(lfo.frequency.value, 1.7);
  assert.equal(lfoGain.gain.value, 190);
  assert.deepEqual(lfo.connections, [lfoGain]);
  assert.ok(lfoGain.connections.includes(sirenOsc.frequency));
  assert.deepEqual(sirenOsc.connections, [sirenGain]);
  assert.deepEqual(sirenGain.connections, [master]);
  assert.equal(sirenOsc.startCalls.length, 1);
  assert.equal(lfo.startCalls.length, 1);
  near(sirenGain.gain.calls.at(-1)[2], 1.4);
  assert.equal(sirenGain.gain.calls.at(-1)[1], 0.05);

  audio.siren(true);
  assert.equal(ctx.created.oscillators.length, 2);

  audio.siren(false);
  assert.equal(audio.sirenActive, false);
  near(sirenOsc.stopCalls[0], 1.35);
  near(lfo.stopCalls[0], 1.35);
  for (const node of [sirenOsc, sirenGain, lfo, lfoGain]) {
    assert.equal(node.disconnected, true);
  }
  audio.siren(false);
  assert.equal(sirenOsc.stopCalls.length, 1);
});

test('dispose releases an active siren and closes the context exactly once', () => {
  const { audio, contexts } = makeAudio();
  audio.siren(true);
  const ctx = contexts[0];
  const [sirenOsc] = ctx.created.oscillators;
  const master = ctx.created.gains[0];

  audio.dispose();
  assert.equal(audio.ready, false);
  assert.equal(audio.sirenActive, false);
  assert.equal(ctx.closeCalls, 1);
  assert.equal(master.disconnected, true);
  assert.equal(sirenOsc.disconnected, true);

  audio.dispose();
  assert.equal(ctx.closeCalls, 1);
});
