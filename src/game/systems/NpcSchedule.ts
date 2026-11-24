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
