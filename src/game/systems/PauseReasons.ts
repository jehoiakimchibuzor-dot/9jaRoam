/**
 * Central pause bookkeeping. Every overlay that freezes the world owns a
 * distinct reason, so closing one overlay can never accidentally resume the
 * game while another is still open.
 */
export type PauseReason =
  | 'manual'
  | 'settings'
  | 'dialogue'
  | 'portrait-rotate'
  | 'wardrobe'
  | 'webgl-context-lost';

export class PauseReasonSet {
  private readonly reasons = new Set<PauseReason>();

  get paused(): boolean {
    return this.reasons.size > 0;
  }

  has(reason: PauseReason): boolean {
    return this.reasons.has(reason);
  }

  /** Returns true only when the set actually changed. */
  set(reason: PauseReason, active: boolean): boolean {
    if (active) {
      if (this.reasons.has(reason)) return false;
      this.reasons.add(reason);
      return true;
    }
    return this.reasons.delete(reason);
  }

  snapshot(): readonly PauseReason[] {
    return Array.from(this.reasons);
  }
}
