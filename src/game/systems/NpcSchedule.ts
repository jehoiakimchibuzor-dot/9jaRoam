/**
 * Pure pedestrian schedule rules. These read the in-game clock and district
 * name only; they never touch the UI theme, save file or Three.js scene.
 * Gameplay state stays in the existing Pedestrian fields (speed, pause, line),
 * so schedules cost no extra draw calls.
 */

export type PedActivity = 'commute' | 'market' | 'loiter' | 'nightlife' | 'rest';

const MARKET_DISTRICTS = /market|motor|garage|station|terminal|stop/i;
const NIGHT_DISTRICTS = /sabon gari|onyx|velvet|shrine|club/i;
const QUIET_DISTRICTS = /gra|estate|hospital|home|school/i;

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const normalizedHour = (hour: number): number => {
  if (!Number.isFinite(hour)) return 12;
  return ((hour % 24) + 24) % 24;
};

/** Deterministic activity for one pedestrian at one in-game hour. */
export function pedActivityFor(index: number, hour: number, district: string): PedActivity {
  const h = normalizedHour(hour);
  const area = district || '';
  const market = MARKET_DISTRICTS.test(area);
  const nightlife = NIGHT_DISTRICTS.test(area);
  const quiet = QUIET_DISTRICTS.test(area);

  if (h < 5.5 || h >= 23) return 'rest';
  if (h >= 18 && nightlife && index % 3 !== 0) return 'nightlife';
  if (h >= 8 && h <= 18 && market && index % 4 !== 0) return 'market';
  if ((h >= 7 && h <= 9) || (h >= 16 && h <= 18.5)) return 'commute';
  if (quiet && index % 2 === 0) return 'rest';
  if (index % 5 === 0) return 'loiter';
  return 'commute';
}

/** Scale the existing base walk speed; running and player speed are untouched. */
export function pedSpeedScale(activity: PedActivity, hour: number): number {
  const h = normalizedHour(hour);
  const peak = (h >= 7 && h <= 9) || (h >= 16 && h <= 18.5);
  switch (activity) {
    case 'market':
      return 0.78;
    case 'loiter':
      return 0.62;
    case 'nightlife':
      return h >= 22 ? 0.95 : 1.12;
    case 'rest':
      return 0.48;
    default:
      return peak ? 1.18 : 1;
  }
}

/** Per-second chance of starting a dwell, replacing the old flat 0.035. */
export function pedDwellChance(activity: PedActivity, hour: number): number {
  const h = normalizedHour(hour);
  switch (activity) {
    case 'market':
      return 0.12;
    case 'loiter':
      return 0.2;
    case 'nightlife':
      return h >= 22 ? 0.14 : 0.07;
    case 'rest':
      return 0.05;
    default:
      return 0.02;
  }
}

const COMMUTE_LINES = [
  'Traffic no go clear today.',
  'Make I reach the motor park before the rush finish.',
  'I dey move fast before NEPA take light again.'
];
const MARKET_LINES = [
  'Kurmi full today, bring small small bargain.',
  'Abeg, no collect fake change from anybody.',
  'Market woman no dey joke with price.'
];
const LOITER_LINES = [
  'No rush, Kano no dey go anywhere.',
  'I dey wait for my friend, he no dey come.',
  'Small palaver dey, but e go cool.'
];
const NIGHT_LINES = [
  'Sabon Gari dey sweet tonight.',
  'Which club we go enter later?',
  'Police dey patrol, make we careful.'
];
const REST_LINES = [
  'I dey go home before the road empty.',
  'Everything don close, make I sleep.',
  'This hour no be for wandering.'
];

/** Dialogue pool swapped when the schedule hour changes. */
export function pedLinePool(activity: PedActivity, hour: number): readonly string[] {
  const h = normalizedHour(hour);
  if (activity === 'rest') return h < 5 ? REST_LINES : ['Road don quiet now.', 'Lock your gate o.'];
  switch (activity) {
    case 'market':
      return MARKET_LINES;
    case 'loiter':
      return LOITER_LINES;
    case 'nightlife':
      return NIGHT_LINES;
    default:
      return COMMUTE_LINES;
  }
}

/** Dwell seconds when a scheduled pedestrian reaches the end of their lane. */
export function pedEndpointDwell(activity: PedActivity, hour: number): number {
  const h = normalizedHour(hour);
  switch (activity) {
    case 'market':
      return 2.4;
    case 'loiter':
      return 3.2;
    case 'nightlife':
      return h >= 22 ? 2.6 : 1.4;
    case 'rest':
      return 4.2;
    default:
      return 0.5;
  }
}

const FAST_ROADS = /highway|desert|sahara|express|flyover|bridge|bypass/i;

/**
 * Clock/district multiplier for the traffic target speed. Cruise values stay
 * untouched so lane assertions and saved vehicle performance remain stable.
 */
export function trafficSpeedScale(hour: number, district: string): number {
  const h = normalizedHour(hour);
  const area = district || '';
  const late = h >= 22 || h < 5;
  const rush = (h >= 7 && h <= 9) || (h >= 16 && h <= 18.5);

  if (MARKET_DISTRICTS.test(area) && h >= 8 && h <= 18) return 0.82;
  if (FAST_ROADS.test(area)) return late ? 1.08 : 1;
  if (late) return 1.06;
  if (rush) return 0.92;
  return 1;
}

/**
 * Fraction of the existing traffic roster that should be on the road. The
 * roster is never resized or rebuilt, so quiet hours only hide vehicles.
 */
export function trafficDensityScale(hour: number): number {
  const h = normalizedHour(hour);
  if (h >= 22 || h < 5) return 0.55;
  if (h < 6.5) return 0.68;
  if ((h >= 7 && h <= 9) || (h >= 16 && h <= 18.5)) return 1;
  if (h >= 19 && h < 22) return 0.8;
  return 0.86;
}

/**
 * Number of officers standing watch outside the police station. Day shift
 * doubles the team; evenings and the small hours keep a single desk officer.
 * The count is pure so it can be tested without a scene and costs no meshes.
 */
export function stationPatrolCount(hour: number): number {
  const h = normalizedHour(hour);
  return h >= 7 && h < 18 ? 2 : 1;
}

export interface WantedReaction {
  pedRadius: number;
  pedFleeSeconds: number;
  pedSpeed: number;
  trafficRadius: number;
  trafficFactor: number;
  trafficSeconds: number;
}

/**
 * Wanted stars scale one crowd scatter and one traffic hesitation. These are
 * new reaction paths, separate from mission cues, so cue call counts stay exact.
 */
export function wantedReaction(wanted: number): WantedReaction {
  const stars = clamp(
    Number.isFinite(wanted) ? Math.floor(wanted) : 0,
    0,
    5
  );
  return {
    pedRadius: 12 + stars * 4,
    pedFleeSeconds: 2.2 + stars * 0.8,
    pedSpeed: clamp(2.6 + stars * 0.35, 2.6, 4.4),
    trafficRadius: 14 + stars * 5,
    trafficFactor: clamp(0.78 - stars * 0.12, 0.18, 0.78),
    trafficSeconds: 2 + stars * 0.6
  };
}
