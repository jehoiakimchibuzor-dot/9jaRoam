import type { WeaponId } from '../combat/Weapons.ts';

type AudioContextCtor = typeof AudioContext;

/** Fists and the machete share the same short noise cue. */
export type AudioCue = WeaponId | 'melee';

export interface GameAudioDeps {
  /** Defaults to window.AudioContext / webkitAudioContext. Injected for tests. */
  contextFactory?: () => AudioContextCtor | undefined | null;
  /** Defaults to Math.random. Injected so noise buffers are deterministic. */
  random?: () => number;
}

/** The small slice of Window used to unlock playback on a first gesture. */
export interface AudioUnlockTarget {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: EventListenerOptions | boolean
  ): void;
}

function defaultContextFactory(): AudioContextCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext
  );
}

/**
 * Pure Web Audio sink. Gameplay code supplies semantic events; all synthesis
 * recipes and the persistent siren graph stay here.
 */
export class GameAudio {
  private readonly contextFactory: () => AudioContextCtor | undefined | null;
  private readonly random: () => number;
  private readonly unlockHandler: () => void;
  private unlockTarget: AudioUnlockTarget | null = null;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenLfo: OscillatorNode | null = null;
  private sirenLfoGain: GainNode | null = null;
  private sirenOn = false;
  private noise: AudioBuffer | null = null;

  constructor(deps: GameAudioDeps = {}) {
    this.contextFactory = deps.contextFactory ?? defaultContextFactory;
    this.random = deps.random ?? Math.random;
    this.unlockHandler = () => this.ensure();
  }

  /** Register the first pointer/key gesture that lets Web Audio start. */
  attachUnlock(target?: AudioUnlockTarget): void {
    if (this.unlockTarget) return;
    const resolved = target ?? (typeof window === 'undefined' ? null : window);
    if (!resolved) return;
    resolved.addEventListener('pointerdown', this.unlockHandler, { once: true });
    resolved.addEventListener('keydown', this.unlockHandler, { once: true });
    this.unlockTarget = resolved;
  }

  detachUnlock(): void {
    if (!this.unlockTarget) return;
    this.unlockTarget.removeEventListener('pointerdown', this.unlockHandler);
    this.unlockTarget.removeEventListener('keydown', this.unlockHandler);
    this.unlockTarget = null;
  }

  ensure(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctor = this.contextFactory();
    if (!ctor) return;
    try {
      this.ctx = new ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.32;
      this.master.connect(this.ctx.destination);
      this.noise = this.buildNoise(this.ctx);
    } catch {
      this.ctx = null;
      this.master = null;
      this.noise = null;
    }
  }

  private buildNoise(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.35);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = (this.random() * 2 - 1) * (1 - i / length);
    }
    return buffer;
  }

  private tone(
    frequency: number,
    duration: number,
    volume: number,
    type: OscillatorType = 'square',
    slideTo?: number
  ): void {
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  private burst(duration: number, volume: number, filterFrequency: number): void {
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || !this.noise) return;
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFrequency;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    source.start(now);
    source.stop(now + duration);
  }

  get ready(): boolean {
    return Boolean(this.ctx);
  }

  /** True while the siren intent is on, including before the audio context exists. */
  get sirenActive(): boolean {
    return this.sirenOn;
  }

  shot(weapon: AudioCue): void {
    // The machete is a weapon, but it uses the unarmed melee cue.
    const cue: AudioCue = weapon === 'machete' ? 'melee' : weapon;
    if (cue === 'melee') {
      this.burst(0.08, 0.06, 900);
      return;
    }
    if (cue === 'shotgun') {
      this.burst(0.16, 0.28, 1600);
      this.tone(90, 0.14, 0.16, 'sawtooth', 45);
      return;
    }
    if (cue === 'rifle' || cue === 'carbine') {
      this.burst(0.12, 0.22, 2200);
      this.tone(130, 0.1, 0.14, 'square', 55);
      return;
    }
    if (cue === 'smg') {
      this.burst(0.06, 0.12, 2000);
      this.tone(180, 0.05, 0.09, 'square', 90);
      return;
    }
    if (cue === 'revolver') {
      this.burst(0.11, 0.2, 1700);
      this.tone(125, 0.08, 0.11, 'square', 60);
      return;
    }
    this.burst(0.09, 0.16, 1800);
    this.tone(150, 0.07, 0.1, 'square', 70);
  }

  hit(): void {
    this.tone(220, 0.05, 0.06, 'triangle', 150);
  }

  hurt(): void {
    this.tone(110, 0.18, 0.1, 'sawtooth', 70);
  }

  ui(): void {
    this.tone(640, 0.05, 0.05, 'sine');
  }

  pickup(): void {
    this.tone(520, 0.07, 0.07, 'sine');
    this.tone(780, 0.09, 0.06, 'sine');
  }

  door(): void {
    this.tone(140, 0.12, 0.06, 'triangle', 90);
  }

  siren(on: boolean): void {
    if (on === this.sirenOn) return;
    this.sirenOn = on;
    if (on) {
      this.ensure();
      const ctx = this.ctx;
      const master = this.master;
      if (!ctx || !master) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.value = 640;
      lfo.frequency.value = 1.7;
      lfoGain.gain.value = 190;
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      gain.gain.value = 0.0001;
      gain.gain.exponentialRampToValueAtTime(0.05, now + 0.4);
      osc.connect(gain);
      gain.connect(master);
      osc.start(now);
      lfo.start(now);
      this.sirenOsc = osc;
      this.sirenGain = gain;
      this.sirenLfo = lfo;
      this.sirenLfoGain = lfoGain;
    } else if (this.sirenOsc && this.sirenGain && this.ctx) {
      const now = this.ctx.currentTime;
      const stopAt = now + 0.35;
      this.sirenGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
      this.sirenOsc.stop(stopAt);
      // The LFO was modulating the siren frequency; leaving it running leaked
      // an oscillator every time the siren toggled.
      this.sirenLfo?.stop(stopAt);
      this.sirenOsc.disconnect();
      this.sirenGain.disconnect();
      this.sirenLfo?.disconnect();
      this.sirenLfoGain?.disconnect();
      this.sirenOsc = null;
      this.sirenGain = null;
      this.sirenLfo = null;
      this.sirenLfoGain = null;
    }
  }

  /** Stop and release everything. Safe to call more than once. */
  dispose(): void {
    this.detachUnlock();
    const osc = this.sirenOsc;
    const gain = this.sirenGain;
    const lfo = this.sirenLfo;
    const lfoGain = this.sirenLfoGain;
    this.sirenOsc = null;
    this.sirenGain = null;
    this.sirenLfo = null;
    this.sirenLfoGain = null;
    this.sirenOn = false;

    if (osc) {
      try {
        osc.stop();
      } catch {
        // Already stopped; nothing to release.
      }
    }
    if (lfo) {
      try {
        lfo.stop();
      } catch {
        // Already stopped; nothing to release.
      }
    }
    osc?.disconnect();
    gain?.disconnect();
    lfo?.disconnect();
    lfoGain?.disconnect();

    if (this.master) {
      this.master.disconnect();
      this.master = null;
    }
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {
        // A closed or already-closing context is fine during teardown.
      });
    }
    this.noise = null;
  }
}
