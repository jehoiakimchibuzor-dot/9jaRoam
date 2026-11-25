import * as THREE from 'three';
import type { RoadLayer } from '../world/City';

export type MissionTransitMode = 'danfo' | 'train';
export type MissionType = 'goto' | 'kill' | 'drive' | 'survive' | 'transit';
export type MissionCategory = 'story' | 'contract' | 'heist';
export type RaceStatus = 'staging' | 'countdown' | 'running';
export type MissionStageType =
  | 'goto'
  | 'drive'
  | 'wait'
  | 'kill'
  | 'survive'
  | 'wanted'
  | 'lose-wanted'
  | 'checkpoint'
  | 'grab-cash';

export interface MissionCheckpoint {
  x: number;
  z: number;
  radius: number;
  label: string;
  /** Optional travel direction; a car approaching backwards will not count. */
  dirX?: number;
  dirZ?: number;
  /** Optional road layer; a car on an elevated deck above the gate will not count. */
  layer?: RoadLayer;
}

export interface MissionCheckpointView extends MissionCheckpoint {
  index: number;
  active: boolean;
  cleared: boolean;
}

/** A one-shot world reaction when a mission stage becomes active. */
export interface MissionStageCue {
  kind: 'ped-panic' | 'traffic-stop';
  x?: number;
  z?: number;
  radius?: number;
}

export interface MissionStage {
  id: string;
  objective: string;
  type: MissionStageType;
  targetX?: number;
  targetZ?: number;
  targetRadius?: number;
  targetLabel?: string;
  group?: string;
  count?: number;
  seconds?: number;
  /** Optional radius that keeps a `wait` stage from ticking after walking away. */
  holdRadius?: number;
  wantedLevel?: number;
  checkpoints?: MissionCheckpoint[];
  /** Applied once when the stage starts, e.g. raising heat for a chase. */
  setWanted?: number;
  /** World reactions fired once when the stage starts, e.g. a crowd scattering. */
  cues?: readonly MissionStageCue[];
}

export interface MissionDef {
  id: string;
  title: string;
  giverName: string;
  giverLine: string;
  giverX: number;
  giverZ: number;
  objective: string;
  type: MissionType;
  targetX: number;
  targetZ: number;
  targetRadius: number;
  targetLabel: string;
  targetGroup?: string;
  targetCount?: number;
  surviveSeconds?: number;
  transitMode?: MissionTransitMode;
  transitTargetId?: string;
  rewardMoney: number;
  rewardWeapon?: 'smg' | 'shotgun' | 'rifle' | 'revolver' | 'carbine';
  rewardAmmo?: number;
  // --- Mission v2: optional, so old saves and legacy defs stay valid. ---
  category?: MissionCategory;
  stages?: MissionStage[];
  timeLimit?: number;
  requiredRespect?: number;
  respectReward?: number;
  failOnWreck?: boolean;
  failOnBusted?: boolean;
  bonusPerSecond?: number;
  /** Race jobs keep a per-profile best time and rate against targetTime. */
  isRace?: boolean;
  targetTime?: number;
  /** Seconds of stage lights before the clock and checkpoints go live. */
  countdownSeconds?: number;
  /** Story finales can pay more for a fast finish: 1x, 2x or 3x base cash. */
  ratingMoneyMultiplier?: boolean;
  /** Cash taken from the profile when this job times out, wrecks or busts. */
  failPenaltyMoney?: number;
}

export type MissionStatus = 'available' | 'active' | 'complete' | 'failed';

interface MissionState {
  status: MissionStatus;
  kills: number;
  survived: number;
  startedAt: number;
  stageIndex: number;
  elapsed: number;
  checkpointIndex: number;
  stageTime: number;
  stageHold: number;
  countdown: number;
}

export interface MissionProgressSnapshot {
  completedIds: string[];
  activeId: string | null;
  activeKills: number;
  activeSurvived: number;
  respect: number;
  activeStage: number;
  activeElapsed: number;
  activeCheckpoint: number;
  activeCountdown?: number;
  bestTimes?: Record<string, number>;
}

/** A directional gate only counts when the car is travelling through it. */
function checkpointHeadingOk(
  checkpoint: MissionCheckpoint,
  ctx: MissionUpdateContext
): boolean {
  const hasDirection = checkpoint.dirX !== undefined || checkpoint.dirZ !== undefined;
  if (!hasDirection) return true;
  if (ctx.headingX === undefined || ctx.headingZ === undefined) return true;
  const dot = (checkpoint.dirX ?? 0) * ctx.headingX + (checkpoint.dirZ ?? 0) * ctx.headingZ;
  return dot >= 0.25;
}

const DEFS: MissionDef[] = [
  {
    id: 'market-run',
    title: 'Market Run',
    giverName: 'Alhaji Sani',
    giverLine: 'My sister dey wait for this package at Kurmi Market. Carry am, no delay.',
    giverX: -13.5,
    giverZ: 50,
    objective: 'Deliver the package to Kurmi Market',
    type: 'goto',
    targetX: -13.5,
    targetZ: -58,
    targetRadius: 3.2,
    targetLabel: 'KURMI MARKET',
    rewardMoney: 200,
    rewardAmmo: 24
  },
  {
    id: 'keke-boys',
    title: 'Keke Boys',
    giverName: 'Mama Nkechi',
    giverLine: 'Those boys dey harass my customers near the market. Show them say market no be their place.',
    giverX: -13.5,
    giverZ: -52,
    objective: 'Defeat the thugs harassing the market',
    type: 'kill',
    targetX: -13.5,
    targetZ: -40,
    targetRadius: 12,
    targetLabel: 'MARKET THUGS',
    targetGroup: 'market',
    targetCount: 3,
    rewardMoney: 350,
    rewardWeapon: 'smg',
    rewardAmmo: 60
  },
  {
    id: 'school-delivery',
    title: 'School Delivery',
    giverName: 'Malam Bala',
    giverLine: 'The exam papers never reach the school. Take them to Community School before the children scatter.',
    giverX: 13.5,
    giverZ: 34,
    objective: 'Drive or walk the papers to Community School',
    type: 'goto',
    targetX: 13.5,
    targetZ: -112,
    targetRadius: 3.4,
    targetLabel: 'COMMUNITY SCHOOL',
    rewardMoney: 250,
    rewardAmmo: 30
  },
  {
    id: 'nepa-generator-run',
    title: 'NEPA No Light',
    giverName: 'Mallam Musa',
    giverLine: 'NEPA take light again, and Hauwa generator don run dry. Abeg carry this jerrycan to her house before night.',
    giverX: 12.05,
    giverZ: -148,
    objective: 'Deliver generator fuel to Hauwa\u2019s home',
    type: 'goto',
    targetX: -12.05,
    targetZ: 150,
    targetRadius: 3.2,
    targetLabel: 'HAUWA\u2019S HOME',
    rewardMoney: 300,
    rewardAmmo: 18
  },
  {
    id: 'garage-job',
    title: 'Garage Job',
    giverName: 'Mechanic Emeka',
    giverLine: 'My spare parts dey for the garage. Bring the car around so I can fix am.',
    giverX: -13.5,
    giverZ: 6,
    objective: 'Drive a vehicle to Okada Garage',
    type: 'drive',
    targetX: -13.5,
    targetZ: 6,
    targetRadius: 4.2,
    targetLabel: 'OKADA GARAGE',
    rewardMoney: 300,
    rewardWeapon: 'shotgun',
    rewardAmmo: 24
  },
  {
    id: 'heat',
    title: 'Heat',
    giverName: 'Area Boy',
    giverLine: 'You think say you hard? Make police chase you for twenty seconds, then come talk.',
    giverX: -13.5,
    giverZ: 30,
    objective: 'Survive a police pursuit for 20 seconds',
    type: 'survive',
    targetX: -13.5,
    targetZ: 30,
    targetRadius: 3,
    targetLabel: 'POLICE PURSUIT',
    surviveSeconds: 20,
    rewardMoney: 500,
    rewardWeapon: 'rifle',
    rewardAmmo: 40
  },
  {
    id: 'danfo-connection',
    title: 'Danfo Connection',
    giverName: 'Hajiya Rabi',
    giverLine: 'My parcel no fit wait. Board danfo for the west terminal and drop am for Bompai stop.',
    giverX: -384,
    giverZ: -274,
    objective: 'Take a Danfo to Bompai City Stop',
    type: 'transit',
    targetX: -220,
    targetZ: -180,
    targetRadius: 8,
    targetLabel: 'BOMPAI CITY STOP',
    transitMode: 'danfo',
    transitTargetId: 'bompai-terminal',
    rewardMoney: 300,
    rewardAmmo: 24
  },
  {
    id: 'hospital-courier',
    title: 'Hospital Courier',
    giverName: 'Nurse Amina',
    giverLine: 'The clinic needs these supplies before the next shift. Take them straight to General Hospital.',
    giverX: -180,
    giverZ: -204,
    objective: 'Deliver the medical supplies to General Hospital',
    type: 'goto',
    targetX: 15.25,
    targetZ: 20,
    targetRadius: 4.5,
    targetLabel: 'GENERAL HOSPITAL',
    rewardMoney: 350,
    rewardAmmo: 30
  },
  {
    id: 'agege-trouble',
    title: 'Agege Trouble',
    giverName: 'Aunty Bisi',
    giverLine: 'Those boys dey disturb people near the avenue. Chase them away before this matter grow.',
    giverX: 80,
    giverZ: 184,
    objective: 'Defeat the gang near the western avenue',
    type: 'kill',
    targetX: -64,
    targetZ: 150,
    targetRadius: 12,
    targetLabel: 'AGEGE GANG',
    targetGroup: 'agege',
    targetCount: 2,
    rewardMoney: 400,
    rewardWeapon: 'revolver',
    rewardAmmo: 36
  },
  {
    id: 'rail-connection',
    title: 'Rail Connection',
    giverName: 'Bello the Porter',
    giverLine: 'My luggage dey wait for me at Sabon Gari. Help me catch the city train before the platform close.',
    giverX: 316,
    giverZ: 70,
    objective: 'Take the city train to Sabon Gari station',
    type: 'transit',
    targetX: 384,
    targetZ: 282,
    targetRadius: 8,
    targetLabel: 'SABON GARI RAIL STATION',
    transitMode: 'train',
    transitTargetId: 'sabon-gari-rail',
    rewardMoney: 450,
    rewardWeapon: 'carbine',
    rewardAmmo: 36
  },
  {
    id: 'garage-night-shift',
    title: 'Night Shift',
    giverName: 'Mechanic Emeka',
    giverLine: 'This motor no go reach the garage by itself. Bring am back before my boys lock up.',
    giverX: 80,
    giverZ: -108,
    objective: 'Drive a vehicle to Okada Garage',
    type: 'drive',
    targetX: -15.25,
    targetZ: 6,
    targetRadius: 4.2,
    targetLabel: 'OKADA GARAGE',
    rewardMoney: 450,
    rewardAmmo: 36
  },
  {
    id: 'fagge-last-run',
    title: 'Fagge Last Run',
    giverName: 'Mallam Sadiq',
    giverLine: 'One more delivery before night. Take this medicine to the Kofar Wambai stop and meet the receiver.',
    giverX: 454,
    giverZ: 160,
    objective: 'Deliver the medicine to Kofar Wambai Stop',
    type: 'goto',
    targetX: -584,
    targetZ: -48,
    targetRadius: 5,
    targetLabel: 'KOFAR WAMBAI BUS STOP',
    rewardMoney: 500,
    rewardAmmo: 42
  },
  {
    id: 'story-wambai-handoff',
    title: 'Wambai Handoff',
    giverName: 'Malam Tijani',
    giverLine: 'Mallam Sadiq don deliver? Good. This parcel must reach the hospital before the buyers find us.',
    giverX: -584,
    giverZ: -48,
    objective: 'Collect the parcel, run the garage handoff and deliver it to General Hospital',
    type: 'goto',
    targetX: 15.25,
    targetZ: 20,
    targetRadius: 5,
    targetLabel: 'GENERAL HOSPITAL',
    rewardMoney: 1200,
    rewardAmmo: 60,
    category: 'story',
    respectReward: 150,
    timeLimit: 220,
    failOnWreck: true,
    failOnBusted: true,
    bonusPerSecond: 4,
    ratingMoneyMultiplier: true,
    failPenaltyMoney: 250,
    stages: [
      {
        id: 'collect',
        objective: 'Collect the sealed parcel at Wambai',
        type: 'goto',
        targetX: -560,
        targetZ: -72,
        targetRadius: 6,
        targetLabel: 'WAMBAI STOREHOUSE'
      },
      {
        id: 'drive',
        objective: 'Drive the parcel to Okada Garage',
        type: 'drive',
        targetX: -15.25,
        targetZ: 6,
        targetRadius: 6,
        targetLabel: 'OKADA GARAGE'
      },
      {
        id: 'load',
        objective: 'Wait for the handoff van to load',
        type: 'wait',
        seconds: 6,
        targetX: -15.25,
        targetZ: 6,
        targetLabel: 'OKADA GARAGE'
      },
      {
        id: 'market',
        objective: 'Show the parcel at Kurmi Market',
        type: 'goto',
        targetX: -13.5,
        targetZ: -58,
        targetRadius: 6,
        targetLabel: 'KURMI MARKET',
        cues: [
          { kind: 'ped-panic', x: -13.5, z: -58, radius: 24 },
          { kind: 'traffic-stop', x: -13.5, z: -58, radius: 20 }
        ]
      },
      {
        id: 'heat',
        objective: 'Hold two stars while the buyers clear the street',
        type: 'wanted',
        wantedLevel: 2,
        seconds: 6,
        setWanted: 2
      },
      {
        id: 'shake',
        objective: 'Lose the police before the hospital run',
        type: 'lose-wanted',
        wantedLevel: 1,
        seconds: 8
      },
      {
        id: 'deliver',
        objective: 'Deliver the parcel to General Hospital',
        type: 'drive',
        targetX: 15.25,
        targetZ: 20,
        targetRadius: 5,
        targetLabel: 'GENERAL HOSPITAL'
      }
    ]
  },

  // --- GTA-style contracts -------------------------------------------------
  // These are opt-in from the Contracts button. They do not disturb the
  // original linear story chain or its first giver.
  {
    id: 'contract-getaway',
    title: 'Getaway Driver',
    giverName: 'Big Tunde',
    giverLine: 'I need a driver wey no dey shake. Reach the safehouse, wait for my boys, then lose the police before you bring the car.',
    giverX: 13.5,
    giverZ: 60,
    objective: 'Meet the crew, survive the chase and deliver the car',
    type: 'drive',
    targetX: -13.5,
    targetZ: 6,
    targetRadius: 5,
    targetLabel: 'OKADA GARAGE',
    rewardMoney: 1200,
    rewardAmmo: 48,
    category: 'contract',
    requiredRespect: 0,
    respectReward: 80,
    timeLimit: 160,
    failOnWreck: true,
    failOnBusted: true,
    stages: [
      {
        id: 'meet',
        objective: 'Reach the safehouse',
        type: 'goto',
        targetX: -13.5,
        targetZ: -90,
        targetRadius: 5,
        targetLabel: 'STASH SPOT'
      },
      {
        id: 'wait',
        objective: 'Wait for the crew',
        type: 'wait',
        seconds: 8,
        targetX: -13.5,
        targetZ: -90,
        targetLabel: 'STASH SPOT'
      },
      {
        id: 'route',
        objective: 'Take the escape route',
        type: 'drive',
        targetX: 13.5,
        targetZ: 60,
        targetRadius: 7,
        targetLabel: 'ESCAPE ROUTE'
      },
      {
        id: 'chase',
        objective: 'Lead the police for 6 seconds',
        type: 'wanted',
        wantedLevel: 2,
        seconds: 6,
        setWanted: 3
      },
      {
        id: 'lose',
        objective: 'Lose the police',
        type: 'lose-wanted',
        wantedLevel: 1,
        seconds: 8
      },
      {
        id: 'deliver',
        objective: 'Deliver the car to Okada Garage',
        type: 'drive',
        targetX: -13.5,
        targetZ: 6,
        targetRadius: 5,
        targetLabel: 'OKADA GARAGE'
      }
    ]
  },
  {
    id: 'contract-hot-pursuit',
    title: 'Hot Pursuit',
    giverName: 'Big Tunde',
    giverLine: 'We light up the west run, dive under the bridge, then dump the heat before the cops box us in.',
    giverX: 13.5,
    giverZ: 60,
    objective: 'Spark the heat, run the under-bridge route and lose the police',
    type: 'drive',
    targetX: -13.5,
    targetZ: 6,
    targetRadius: 5,
    targetLabel: 'OKADA GARAGE',
    rewardMoney: 1800,
    rewardAmmo: 60,
    category: 'contract',
    requiredRespect: 0,
    respectReward: 120,
    timeLimit: 210,
    failOnWreck: true,
    failOnBusted: true,
    bonusPerSecond: 6,
    stages: [
      {
        id: 'getaway',
        objective: 'Reach the getaway car',
        type: 'drive',
        targetX: 13.5,
        targetZ: 128,
        targetRadius: 8,
        targetLabel: 'GETAWAY CAR'
      },
      {
        id: 'drop',
        objective: 'Make the drop and scatter the street',
        type: 'goto',
        targetX: -136,
        targetZ: 128,
        targetRadius: 10,
        targetLabel: 'WEST DROP',
        cues: [
          { kind: 'ped-panic', x: -136, z: 128, radius: 26 },
          { kind: 'traffic-stop', x: -136, z: 128, radius: 22 }
        ]
      },
      {
        id: 'heat',
        objective: 'Hold four stars for 8 seconds',
        type: 'wanted',
        wantedLevel: 4,
        seconds: 8,
        setWanted: 4
      },
      {
        id: 'underpass',
        objective: 'Stay under the decks and follow the west gates',
        type: 'checkpoint',
        targetLabel: 'UNDER THE DECK',
        checkpoints: [
          { x: -180, z: 128, radius: 12, label: 'UNDER WEST RAMP', dirX: -1, dirZ: 0, layer: 'ground' },
          { x: -344, z: 128, radius: 14, label: 'UNDER THE DECK', dirX: -1, dirZ: 0, layer: 'ground' },
          { x: -460, z: 128, radius: 12, label: 'WEST SHORE', dirX: -1, dirZ: 0, layer: 'ground' }
        ]
      },
      {
        id: 'shake',
        objective: 'Shake the police down to one star',
        type: 'lose-wanted',
        wantedLevel: 2,
        seconds: 10
      },
      {
        id: 'deliver',
        objective: 'Deliver the car to Okada Garage',
        type: 'drive',
        targetX: -13.5,
        targetZ: 6,
        targetRadius: 5,
        targetLabel: 'OKADA GARAGE'
      }
    ]
  },
  {
    id: 'contract-turf-war',
    title: 'Turf War',
    giverName: 'Mama Nkechi',
    giverLine: 'Them boys don turn the market to their office. Clear them, hold the ground, then bring the leader to me.',
    giverX: -13.5,
    giverZ: -52,
    objective: 'Take back the market and catch the gang leader',
    type: 'kill',
    targetX: -13.5,
    targetZ: -40,
    targetRadius: 12,
    targetLabel: 'MARKET THUGS',
    targetGroup: 'market',
    targetCount: 3,
    rewardMoney: 900,
    rewardAmmo: 60,
    category: 'contract',
    requiredRespect: 60,
    respectReward: 70,
    timeLimit: 180,
    stages: [
      {
        id: 'clear',
        objective: 'Clear the market thugs',
        type: 'kill',
        group: 'market',
        count: 3,
        targetX: -13.5,
        targetZ: -40,
        targetLabel: 'MARKET THUGS'
      },
      {
        id: 'hold',
        objective: 'Hold the market for 45 seconds',
        type: 'survive',
        seconds: 45,
        targetX: -13.5,
        targetZ: -52,
        targetLabel: 'KURMI MARKET'
      },
      {
        id: 'leader',
        objective: 'Corner the gang leader',
        type: 'goto',
        targetX: -13.5,
        targetZ: -28,
        targetRadius: 5,
        targetLabel: 'GANG LEADER'
      }
    ]
  },
  {
    id: 'contract-night-dispatch',
    title: 'Night Dispatch',
    giverName: 'Nurse Amina',
    giverLine: 'Clinic dey full and the night shift need supply. Pick am from General Hospital, drop the first batch at the school, then come back home before the road go quiet.',
    giverX: 15.25,
    giverZ: 20,
    objective: 'Run the night delivery circuit before time runs out',
    type: 'drive',
    targetX: -12.05,
    targetZ: 150,
    targetRadius: 5,
    targetLabel: "HAUWA'S HOME",
    rewardMoney: 800,
    rewardAmmo: 36,
    category: 'contract',
    requiredRespect: 120,
    respectReward: 60,
    timeLimit: 150,
    failOnWreck: true,
    stages: [
      {
        id: 'pickup',
        objective: 'Collect supplies at General Hospital',
        type: 'goto',
        targetX: 15.25,
        targetZ: 20,
        targetRadius: 5,
        targetLabel: 'GENERAL HOSPITAL'
      },
      {
        id: 'load',
        objective: 'Wait for the supplies to be loaded',
        type: 'wait',
        seconds: 4,
        targetX: 15.25,
        targetZ: 20,
        targetLabel: 'GENERAL HOSPITAL'
      },
      {
        id: 'school',
        objective: 'Drop the first batch at Community School',
        type: 'drive',
        targetX: 13.5,
        targetZ: -112,
        targetRadius: 6,
        targetLabel: 'COMMUNITY SCHOOL'
      },
      {
        id: 'home',
        objective: 'Return to Hauwa’s home',
        type: 'drive',
        targetX: -12.05,
        targetZ: 150,
        targetRadius: 5,
        targetLabel: "HAUWA'S HOME"
      }
    ]
  },
  {
    id: 'contract-street-king',
    title: 'Street King',
    giverName: 'Emeka Motors',
    giverLine: 'You think you fit drive? Five checkpoints, one clear road, and no time for sightseeing. Beat the clock and the boulevard is yours.',
    giverX: 13.5,
    giverZ: 120,
    objective: 'Clear all boulevard checkpoints before the clock dies',
    type: 'drive',
    targetX: 0,
    targetZ: -260,
    targetRadius: 9,
    targetLabel: 'FINISH LINE',
    rewardMoney: 1000,
    rewardAmmo: 42,
    category: 'contract',
    requiredRespect: 200,
    respectReward: 100,
    timeLimit: 100,
    failOnWreck: true,
    stages: [
      {
        id: 'sprint',
        objective: 'Hit every checkpoint in order',
        type: 'checkpoint',
        targetLabel: 'BOULEVARD SPRINT',
        checkpoints: [
          { x: 0, z: 120, radius: 10, label: 'START' },
          { x: 0, z: 20, radius: 10, label: 'CHECKPOINT 1' },
          { x: 0, z: -80, radius: 10, label: 'CHECKPOINT 2' },
          { x: 0, z: -180, radius: 10, label: 'CHECKPOINT 3' },
          { x: 0, z: -260, radius: 12, label: 'FINISH' }
        ]
      }
    ]
  },
  {
    id: 'contract-flyover-run',
    title: 'Flyover Run',
    giverName: 'Emeka Motors',
    giverLine: 'The high bridge is open. Start at the west ramp, hold the deck, and bring the car down clean at the other end. No shortcuts.',
    giverX: -480,
    giverZ: 132.5,
    objective: 'Race the western high bridge from ramp to ramp',
    type: 'drive',
    targetX: -136,
    targetZ: 132.5,
    targetRadius: 11,
    targetLabel: 'FLYOVER FINISH',
    rewardMoney: 1500,
    rewardAmmo: 50,
    category: 'contract',
    requiredRespect: 0,
    respectReward: 110,
    timeLimit: 90,
    targetTime: 42,
    countdownSeconds: 3,
    bonusPerSecond: 8,
    failOnWreck: true,
    isRace: true,
    stages: [
      {
        id: 'flyover',
        objective: 'Climb the west ramp and cross the high bridge',
        type: 'checkpoint',
        targetLabel: 'FLYOVER RUN',
        checkpoints: [
          { x: -480, z: 132.5, radius: 9, label: 'START', dirX: 1, dirZ: 0 },
          { x: -413, z: 132.5, radius: 10, label: 'RAMP TOP', dirX: 1, dirZ: 0 },
          { x: -326, z: 132.5, radius: 11, label: 'BRIDGE MID', dirX: 1, dirZ: 0 },
          { x: -180, z: 132.5, radius: 10, label: 'EXIT RAMP', dirX: 1, dirZ: 0 },
          { x: -136, z: 132.5, radius: 11, label: 'FINISH', dirX: 1, dirZ: 0 }
        ]
      }
    ]
  },
  {
    id: 'heist-depot-job',
    title: 'The Kano Depot Job',
    giverName: 'Big Tunde',
    giverLine: 'One vault, one bag, one chance. Crack the payroll depot, take the cash and lose the heat before the whole city knows your face.',
    giverX: 13.5,
    giverZ: 60,
    objective: 'Crack the payroll depot, grab the bag and lose the heat',
    type: 'drive',
    targetX: -15.25,
    targetZ: 200,
    targetRadius: 6,
    targetLabel: 'KANO PAYROLL DEPOT',
    rewardMoney: 8500,
    rewardWeapon: 'carbine',
    rewardAmmo: 90,
    category: 'heist',
    requiredRespect: 150,
    respectReward: 260,
    timeLimit: 260,
    failOnWreck: true,
    failOnBusted: true,
    failPenaltyMoney: 1500,
    bonusPerSecond: 10,
    ratingMoneyMultiplier: true,
    stages: [
      {
        id: 'approach',
        objective: 'Reach the payroll depot',
        type: 'goto',
        targetX: -15.25,
        targetZ: 200,
        targetRadius: 6,
        targetLabel: 'KANO PAYROLL DEPOT'
      },
      {
        id: 'crack',
        objective: 'Crack the vault door',
        type: 'wait',
        seconds: 6,
        targetX: -15.25,
        targetZ: 200,
        targetRadius: 6,
        holdRadius: 7,
        targetLabel: 'VAULT DOOR',
        setWanted: 2,
        cues: [
          { kind: 'ped-panic', x: -15.25, z: 200, radius: 24 },
          { kind: 'traffic-stop', x: -15.25, z: 200, radius: 18 }
        ]
      },
      {
        id: 'cash',
        objective: 'Grab the cash bag',
        type: 'grab-cash',
        targetX: -15.25,
        targetZ: 208,
        targetRadius: 4.5,
        targetLabel: 'CASH BAG'
      },
      {
        id: 'escape',
        objective: 'Follow the side-street escape route',
        type: 'checkpoint',
        targetLabel: 'ESCAPE ROUTE',
        checkpoints: [
          { x: -64, z: 200, radius: 11, label: 'SIDE STREET', layer: 'ground' },
          { x: -136, z: 128, radius: 12, label: 'WEST JUNCTION', layer: 'ground' },
          { x: -180, z: 128, radius: 12, label: 'UNDER WEST RAMP', layer: 'ground' },
          { x: -344, z: 128, radius: 14, label: 'UNDER THE DECK', layer: 'ground' }
        ]
      },
      {
        id: 'car',
        objective: 'Reach the getaway car',
        type: 'drive',
        targetX: 13.5,
        targetZ: 128,
        targetRadius: 8,
        targetLabel: 'GETAWAY CAR'
      },
      {
        id: 'heat',
        objective: 'Hold four stars for 8 seconds',
        type: 'wanted',
        wantedLevel: 4,
        seconds: 8,
        setWanted: 4
      },
      {
        id: 'shake',
        objective: 'Lose the police',
        type: 'lose-wanted',
        wantedLevel: 1,
        seconds: 10
      },
      {
        id: 'deliver',
        objective: 'Deliver the cash to the safehouse',
        type: 'drive',
        targetX: -13.5,
        targetZ: -90,
        targetRadius: 6,
        targetLabel: 'SAFEHOUSE'
      }
    ]
  },
  {
    id: 'heist-plateau-run',
    title: 'The Plateau Run',
    giverName: 'Big Tunde',
    giverLine: 'Same crew, bigger roads. Move the depot cash out through the river crossing and over the plateau before the whole state wakes up.',
    giverX: 13.5,
    giverZ: 60,
    objective: 'Run the cash over the plateau pass and lose the heat',
    type: 'drive',
    targetX: -15.25,
    targetZ: 200,
    targetRadius: 6,
    targetLabel: 'KANO PAYROLL DEPOT',
    rewardMoney: 14000,
    rewardWeapon: 'rifle',
    rewardAmmo: 120,
    category: 'heist',
    requiredRespect: 260,
    respectReward: 380,
    timeLimit: 330,
    failOnWreck: true,
    failOnBusted: true,
    failPenaltyMoney: 2500,
    bonusPerSecond: 12,
    ratingMoneyMultiplier: true,
    stages: [
      {
        id: 'approach',
        objective: 'Reach the payroll depot',
        type: 'goto',
        targetX: -15.25,
        targetZ: 200,
        targetRadius: 6,
        targetLabel: 'KANO PAYROLL DEPOT'
      },
      {
        id: 'crack',
        objective: 'Crack the vault door',
        type: 'wait',
        seconds: 6,
        targetX: -15.25,
        targetZ: 200,
        targetRadius: 6,
        holdRadius: 7,
        targetLabel: 'VAULT DOOR',
        setWanted: 2,
        cues: [
          { kind: 'ped-panic', x: -15.25, z: 200, radius: 24 },
          { kind: 'traffic-stop', x: -15.25, z: 200, radius: 18 }
        ]
      },
      {
        id: 'cash',
        objective: 'Grab the cash bag',
        type: 'grab-cash',
        targetX: -15.25,
        targetZ: 208,
        targetRadius: 4.5,
        targetLabel: 'CASH BAG'
      },
      {
        id: 'escape',
        objective: 'Take the cash up the plateau pass',
        type: 'checkpoint',
        targetLabel: 'PLATEAU PASS',
        checkpoints: [
          { x: 64, z: 128, radius: 16, label: 'EAST JUNCTION', layer: 'ground' },
          { x: 372, z: -488, radius: 18, label: 'RIVER CROSSING', layer: 'ground' },
          { x: 468, z: -520, radius: 18, label: 'PASS FOOT', layer: 'ground' },
          { x: 822, z: -750, radius: 20, label: 'FIRST SWITCHBACK', layer: 'ground' },
          { x: 1014, z: -1050, radius: 20, label: 'SUMMIT', layer: 'ground' },
          { x: 1130, z: -1102, radius: 20, label: 'PASS EXIT', layer: 'ground' }
        ]
      },
      {
        id: 'car',
        objective: 'Reach the getaway car',
        type: 'drive',
        targetX: 1180,
        targetZ: -1210,
        targetRadius: 10,
        targetLabel: 'PLATEAU GETAWAY CAR'
      },
      {
        id: 'heat',
        objective: 'Hold four stars for 8 seconds',
        type: 'wanted',
        wantedLevel: 4,
        seconds: 8,
        setWanted: 4
      },
      {
        id: 'shake',
        objective: 'Lose the police',
        type: 'lose-wanted',
        wantedLevel: 1,
        seconds: 10
      },
      {
        id: 'deliver',
        objective: 'Deliver the cash to the plateau safehouse',
        type: 'drive',
        targetX: 1090,
        targetZ: -1080,
        targetRadius: 8,
        targetLabel: 'PLATEAU SAFEHOUSE'
      }
    ]
  }
];

/** Contracts and heists are opt-in jobs; neither belongs to the story chain. */
const isOptIn = (def: MissionDef): boolean =>
  def.category === 'contract' || def.category === 'heist';

export interface MissionUpdateContext {
  position: THREE.Vector3;
  driving: boolean;
  wanted: number;
  dt: number;
  vehicleWrecked?: boolean;
  busted?: boolean;
  /** Vehicle forward vector, used to reject backwards race checkpoints. */
  headingX?: number;
  headingZ?: number;
  /** Committed road layer, used to reject gates taken from an elevated deck. */
  roadLayer?: RoadLayer;
}

export interface MissionCompletionStats {
  elapsed: number;
  timeLimit: number | null;
  rating: number;
  bestTime?: number;
  newBest?: boolean;
}

export interface MissionUpdateResult {
  completed: MissionDef | null;
  failed: MissionDef | null;
  reason?: string;
  stageChanged?: boolean;
  setWanted?: number;
  cues?: readonly MissionStageCue[];
  wrongWay?: boolean;
  wrongLayer?: boolean;
  raceStarted?: boolean;
  countdownFinished?: boolean;
  stats?: MissionCompletionStats;
}

export class Missions {
  readonly defs = DEFS;
  private states = new Map<string, MissionState>();
  private activeId: string | null = null;
  private respectValue = 0;
  private readonly bestTimes = new Map<string, number>();

  constructor() {
    for (const def of DEFS) {
      this.states.set(def.id, {
        status: 'available',
        kills: 0,
        survived: 0,
        startedAt: 0,
        stageIndex: 0,
        elapsed: 0,
        checkpointIndex: 0,
        stageTime: 0,
        stageHold: 0,
        countdown: 0
      });
    }
  }

  get respect(): number {
    return this.respectValue;
  }

  get active(): MissionDef | null {
    if (!this.activeId) return null;
    const def = this.defs.find((d) => d.id === this.activeId);
    return def ?? null;
  }

  get activeState(): MissionState | null {
    if (!this.activeId) return null;
    return this.states.get(this.activeId) ?? null;
  }

  activeStageType(): MissionStageType | null {
    const state = this.activeState;
    if (!state) return null;
    return this.active?.stages?.[state.stageIndex]?.type ?? null;
  }

  get completedCount(): number {
    return this.defs.filter((d) => this.states.get(d.id)?.status === 'complete').length;
  }

  snapshot(): MissionProgressSnapshot {
    const activeState = this.activeState;
    return {
      completedIds: this.defs
        .filter((def) => this.states.get(def.id)?.status === 'complete')
        .map((def) => def.id),
      activeId: this.activeId,
      activeKills: activeState?.kills ?? 0,
      activeSurvived: activeState?.survived ?? 0,
      respect: this.respectValue,
      activeStage: activeState?.stageIndex ?? 0,
      activeElapsed: activeState?.elapsed ?? 0,
      activeCheckpoint: activeState?.checkpointIndex ?? 0,
      activeCountdown: activeState?.countdown ?? 0,
      bestTimes: Object.fromEntries(this.bestTimes)
    };
  }

  restore(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== 'object') return;
    const value = snapshot as Partial<MissionProgressSnapshot>;
    for (const state of this.states.values()) {
      state.status = 'available';
      state.kills = 0;
      state.survived = 0;
      state.startedAt = 0;
      state.stageIndex = 0;
      state.elapsed = 0;
      state.checkpointIndex = 0;
      state.stageTime = 0;
      state.stageHold = 0;
      state.countdown = 0;
    }
    this.activeId = null;
    this.respectValue = Number.isFinite(value.respect)
      ? Math.max(0, Math.floor(value.respect!))
      : 0;
    this.bestTimes.clear();
    if (value.bestTimes && typeof value.bestTimes === 'object') {
      for (const [id, time] of Object.entries(value.bestTimes)) {
        if (!this.states.has(id) || !Number.isFinite(time) || (time as number) <= 0) continue;
        this.bestTimes.set(id, time as number);
      }
    }
    if (Array.isArray(value.completedIds)) {
      for (const id of value.completedIds) {
        if (typeof id !== 'string' || !this.states.has(id)) continue;
        this.states.get(id)!.status = 'complete';
      }
    }

    if (typeof value.activeId !== 'string') return;
    const activeDef = this.defs.find((def) => def.id === value.activeId);
    if (!activeDef || this.states.get(activeDef.id)?.status === 'complete') return;
    if (!isOptIn(activeDef) && this.nextMission()?.id !== activeDef.id) return;
    if (isOptIn(activeDef) && !this.canStart(activeDef)) return;

    const state = this.states.get(activeDef.id)!;
    state.status = 'active';
    state.kills = Number.isFinite(value.activeKills)
      ? Math.max(0, Math.min(activeDef.targetCount ?? 0, Math.floor(value.activeKills!)))
      : 0;
    state.survived = Number.isFinite(value.activeSurvived)
      ? Math.max(0, Math.min(activeDef.surviveSeconds ?? 0, value.activeSurvived!))
      : 0;
    const maxStage = Math.max(0, (activeDef.stages?.length ?? 1) - 1);
    state.stageIndex = Number.isFinite(value.activeStage)
      ? Math.max(0, Math.min(maxStage, Math.floor(value.activeStage!)))
      : 0;
    state.elapsed = Number.isFinite(value.activeElapsed)
      ? Math.max(0, Math.min(activeDef.timeLimit ?? Infinity, value.activeElapsed!))
      : 0;
    const checkpoints = activeDef.stages?.[state.stageIndex]?.checkpoints?.length ?? 0;
    state.checkpointIndex = checkpoints > 0 && Number.isFinite(value.activeCheckpoint)
      ? Math.max(0, Math.min(checkpoints - 1, Math.floor(value.activeCheckpoint!)))
      : 0;
    state.countdown = Number.isFinite(value.activeCountdown)
      ? Math.max(0, Math.min(activeDef.countdownSeconds ?? 0, value.activeCountdown!))
      : 0;
    state.startedAt = performance.now() / 1000;
    this.activeId = activeDef.id;
  }

  /** Story chain only; contracts and heists are opt-in from the Hustle Board. */
  nextMission(): MissionDef | null {
    for (const def of this.defs) {
      if (isOptIn(def)) continue;
      const state = this.states.get(def.id);
      if (state?.status === 'complete') continue;
      const storyDefs = this.defs.filter((candidate) => !isOptIn(candidate));
      const index = storyDefs.indexOf(def);
      const previousComplete =
        index === 0 || this.states.get(storyDefs[index - 1].id)?.status === 'complete';
      if (!previousComplete) return null;
      if (state?.status === 'active') return null;
      return def;
    }
    return null;
  }

  canStart(def: MissionDef): boolean {
    if (this.states.get(def.id)?.status === 'complete') return false;
    if (this.activeId) return false;
    if ((def.requiredRespect ?? 0) > this.respectValue) return false;
    if (isOptIn(def)) return true;
    return this.nextMission()?.id === def.id;
  }

  availableContracts(): MissionDef[] {
    return this.defs.filter((def) => def.category === 'contract' && this.canStart(def));
  }

  availableHeists(): MissionDef[] {
    return this.defs.filter((def) => def.category === 'heist' && this.canStart(def));
  }

  bestTimeFor(id: string): number | null {
    return this.bestTimes.get(id) ?? null;
  }

  giverPosition(def: MissionDef): THREE.Vector3 {
    return new THREE.Vector3(def.giverX, 0, def.giverZ);
  }

  start(id: string): MissionDef | null {
    const def = this.defs.find((d) => d.id === id);
    if (!def || !this.canStart(def)) return null;
    const state = this.states.get(id)!;
    state.status = 'active';
    state.kills = 0;
    state.survived = 0;
    state.stageIndex = 0;
    state.elapsed = 0;
    state.checkpointIndex = 0;
    state.stageTime = 0;
    state.stageHold = 0;
    state.countdown = def.countdownSeconds ?? 0;
    state.startedAt = performance.now() / 1000;
    this.activeId = id;
    return def;
  }

  notifyKill(groupId: string): void {
    const def = this.active;
    const state = this.activeState;
    if (!def || !state) return;
    const stage = def.stages?.[state.stageIndex];
    const group = stage?.group ?? def.targetGroup;
    const count = stage?.count ?? def.targetCount;
    if (stage && stage.type !== 'kill') return;
    if (!stage && def.type !== 'kill') return;
    if (group !== groupId) return;
    state.kills = Math.min(count ?? 1, state.kills + 1);
  }

  /** Returns the stage that just became active, for one-shot setup in Game. */
  private advanceStage(state: MissionState): boolean {
    const def = this.active;
    if (!def?.stages) return false;
    if (state.stageIndex >= def.stages.length - 1) return false;
    state.stageIndex += 1;
    state.stageTime = 0;
    state.stageHold = 0;
    state.checkpointIndex = 0;
    return true;
  }

  private completeActive(state: MissionState, result: MissionUpdateResult, def: MissionDef): void {
    state.status = 'complete';
    this.respectValue += def.respectReward ?? Math.max(20, Math.round(def.rewardMoney / 12));
    this.activeId = null;
    result.completed = def;
    const timeLimit = def.timeLimit ?? null;
    let bestTime: number | undefined;
    let newBest = false;
    if (def.isRace) {
      const previous = this.bestTimes.get(def.id);
      newBest = previous === undefined || state.elapsed < previous;
      if (newBest) this.bestTimes.set(def.id, state.elapsed);
      bestTime = this.bestTimes.get(def.id);
    }
    const ratio = timeLimit ? state.elapsed / timeLimit : 0;
    const target = def.targetTime;
    const rating = target
      ? state.elapsed <= target
        ? 3
        : state.elapsed <= target * 1.25
          ? 2
          : 1
      : !timeLimit || ratio <= 0.6
        ? 3
        : ratio <= 0.85
          ? 2
          : 1;
    result.stats = {
      elapsed: state.elapsed,
      timeLimit,
      rating,
      bestTime,
      newBest
    };
  }

  private failActiveWith(state: MissionState, result: MissionUpdateResult, def: MissionDef, reason: string): void {
    state.status = 'available';
    state.kills = 0;
    state.survived = 0;
    state.stageIndex = 0;
    state.elapsed = 0;
    state.checkpointIndex = 0;
    state.stageTime = 0;
    state.stageHold = 0;
    state.countdown = 0;
    this.activeId = null;
    result.failed = def;
    result.reason = reason;
  }

  completeTransit(mode: MissionTransitMode, stopId: string): MissionDef | null {
    const def = this.active;
    if (
      !def ||
      def.type !== 'transit' ||
      def.transitMode !== mode ||
      def.transitTargetId !== stopId
    ) {
      return null;
    }

    const state = this.states.get(def.id);
    if (!state) return null;
    this.completeActive(state, { completed: null, failed: null }, def);
    return def;
  }

  update(ctx: MissionUpdateContext): MissionUpdateResult {
    const def = this.active;
    const state = this.activeState;
    const result: MissionUpdateResult = { completed: null, failed: null };
    if (!def || !state) return result;

    const stages = def.stages;
    const stage = stages?.[state.stageIndex];
    const raceCheckpoints =
      def.isRace && stage?.type === 'checkpoint' ? stage.checkpoints ?? [] : [];
    const near = (x = 0, z = 0, radius = 5): boolean =>
      Math.hypot(ctx.position.x - x, ctx.position.z - z) <= radius;

    // Races begin at the grid: the first gate arms the lights, so a player who
    // accepts the job from the other side of the city is not already late.
    if (def.isRace && raceCheckpoints.length > 0 && state.checkpointIndex === 0) {
      const start = raceCheckpoints[0];
      if (ctx.driving && near(start.x, start.z, start.radius)) {
        if (!checkpointHeadingOk(start, ctx)) {
          result.wrongWay = true;
        } else {
          state.checkpointIndex = 1;
          state.countdown = def.countdownSeconds ?? 0;
          result.raceStarted = true;
          if (state.countdown === 0) result.countdownFinished = true;
        }
      }
      return result;
    }

    // Race lights: the clock, checkpoints and fail conditions all wait for GO.
    if (state.countdown > 0) {
      state.countdown = Math.max(0, state.countdown - ctx.dt);
      if (state.countdown === 0) result.countdownFinished = true;
      return result;
    }

    if (!stages) return this.updateLegacy(def, state, ctx, result);

    state.elapsed += ctx.dt;
    if (def.timeLimit && state.elapsed >= def.timeLimit) {
      this.failActiveWith(state, result, def, 'TIME UP');
      return result;
    }
    if (def.failOnWreck && ctx.vehicleWrecked) {
      this.failActiveWith(state, result, def, 'VEHICLE DESTROYED');
      return result;
    }
    if (def.failOnBusted && ctx.busted) {
      this.failActiveWith(state, result, def, 'BUSTED');
      return result;
    }

    if (!stage) return result;
    if (state.stageTime === 0) {
      if (stage.setWanted !== undefined) result.setWanted = stage.setWanted;
      if (stage.cues?.length) result.cues = stage.cues;
    }
    state.stageTime += ctx.dt;

    let advance = false;

    switch (stage.type) {
      case 'goto':
        advance = near(stage.targetX, stage.targetZ, stage.targetRadius ?? 5);
        break;
      case 'grab-cash':
        advance =
          !ctx.driving && near(stage.targetX, stage.targetZ, stage.targetRadius ?? 5);
        break;
      case 'drive':
        advance = ctx.driving && near(stage.targetX, stage.targetZ, stage.targetRadius ?? 6);
        break;
      case 'wait': {
        const inHold =
          stage.holdRadius === undefined ||
          (stage.targetX !== undefined &&
            stage.targetZ !== undefined &&
            near(stage.targetX, stage.targetZ, stage.holdRadius));
        state.stageHold = inHold
          ? state.stageHold + ctx.dt
          : Math.max(0, state.stageHold - ctx.dt * 0.5);
        advance = state.stageHold >= (stage.seconds ?? 3);
        break;
      }
      case 'kill':
        advance = state.kills >= (stage.count ?? 1);
        break;
      case 'survive':
        advance = state.stageTime >= (stage.seconds ?? 20);
        break;
      case 'wanted': {
        const level = stage.wantedLevel ?? 2;
        state.stageHold = ctx.wanted >= level
          ? state.stageHold + ctx.dt
          : Math.max(0, state.stageHold - ctx.dt * 0.5);
        advance = state.stageHold >= (stage.seconds ?? 5);
        break;
      }
      case 'lose-wanted': {
        const level = stage.wantedLevel ?? 1;
        state.stageHold = ctx.wanted < level ? state.stageHold + ctx.dt : 0;
        advance = state.stageHold >= (stage.seconds ?? 6);
        break;
      }
      case 'checkpoint': {
        const checkpoints = stage.checkpoints ?? [];
        const checkpoint = checkpoints[state.checkpointIndex];
        if (checkpoint && ctx.driving && near(checkpoint.x, checkpoint.z, checkpoint.radius)) {
          if (!checkpointHeadingOk(checkpoint, ctx)) {
            result.wrongWay = true;
            break;
          }
          if (checkpoint.layer && ctx.roadLayer && checkpoint.layer !== ctx.roadLayer) {
            result.wrongLayer = true;
            break;
          }
          state.checkpointIndex += 1;
          if (state.checkpointIndex >= checkpoints.length) advance = true;
        }
        break;
      }
    }

    if (!advance) return result;
    if (state.stageIndex === stages.length - 1) {
      this.completeActive(state, result, def);
    } else if (this.advanceStage(state)) {
      result.stageChanged = true;
      const nextStage = stages[state.stageIndex];
      if (nextStage.setWanted !== undefined) result.setWanted = nextStage.setWanted;
    }
    return result;
  }

  private updateLegacy(
    def: MissionDef,
    state: MissionState,
    ctx: MissionUpdateContext,
    result: MissionUpdateResult
  ): MissionUpdateResult {
    const distance = Math.hypot(
      ctx.position.x - def.targetX,
      ctx.position.z - def.targetZ
    );
    if (def.type === 'goto' && distance <= def.targetRadius) {
      this.completeActive(state, result, def);
      return result;
    }
    if (def.type === 'drive' && distance <= def.targetRadius && ctx.driving) {
      this.completeActive(state, result, def);
      return result;
    }
    if (def.type === 'kill' && state.kills >= (def.targetCount ?? 1)) {
      this.completeActive(state, result, def);
      return result;
    }
    if (def.type === 'survive') {
      if (ctx.wanted >= 2) state.survived += ctx.dt;
      else if (state.survived > 0) state.survived = Math.max(0, state.survived - ctx.dt * 0.5);
      if (state.survived >= (def.surviveSeconds ?? 20)) this.completeActive(state, result, def);
    }
    return result;
  }

  failActive(): MissionDef | null {
    const def = this.active;
    if (!def) return null;
    const state = this.states.get(def.id);
    if (state) {
      state.status = 'available';
      state.kills = 0;
      state.survived = 0;
      state.stageIndex = 0;
      state.elapsed = 0;
      state.checkpointIndex = 0;
      state.stageTime = 0;
      state.stageHold = 0;
      state.countdown = 0;
    }
    this.activeId = null;
    return def;
  }

  activeObjective(): string {
    const def = this.active;
    const state = this.activeState;
    return def?.stages?.[state?.stageIndex ?? 0]?.objective ?? def?.objective ?? '';
  }

  activeTargetLabel(): string {
    const def = this.active;
    const state = this.activeState;
    const stage = def?.stages?.[state?.stageIndex ?? 0];
    return stage?.targetLabel ?? def?.targetLabel ?? def?.title ?? '';
  }

  activeTimeLeft(): number | null {
    const def = this.active;
    const state = this.activeState;
    if (!def?.timeLimit || !state) return null;
    return Math.max(0, def.timeLimit - state.elapsed);
  }

  activeCountdown(): number | null {
    const def = this.active;
    const state = this.activeState;
    if (!def?.countdownSeconds || !state) return null;
    return state.countdown;
  }

  activeRaceStatus(): RaceStatus | null {
    const def = this.active;
    const state = this.activeState;
    if (!def?.isRace || !state) return null;
    const stage = def.stages?.[state.stageIndex];
    if (stage?.type !== 'checkpoint' || !(stage.checkpoints?.length ?? 0)) return null;
    if (state.checkpointIndex === 0) return 'staging';
    return state.countdown > 0 ? 'countdown' : 'running';
  }

  activeStats(): { elapsed: number; timeLimit: number | null } {
    const def = this.active;
    const state = this.activeState;
    return {
      elapsed: state?.elapsed ?? 0,
      timeLimit: def?.timeLimit ?? null
    };
  }

  objectivePosition(): THREE.Vector3 | null {
    const def = this.active;
    if (!def) return null;
    const state = this.activeState;
    const stage = def.stages?.[state?.stageIndex ?? 0];
    if (stage?.type === 'checkpoint') {
      const checkpoint = stage.checkpoints?.[state?.checkpointIndex ?? 0];
      if (checkpoint) return new THREE.Vector3(checkpoint.x, 0, checkpoint.z);
    }
    const x = stage?.targetX ?? def.targetX;
    const z = stage?.targetZ ?? def.targetZ;
    if (
      stage &&
      stage.type !== 'goto' &&
      stage.type !== 'drive' &&
      stage.type !== 'wait' &&
      stage.type !== 'grab-cash'
    ) {
      return null;
    }
    return new THREE.Vector3(x, 0, z);
  }

  activeCheckpoints(): MissionCheckpointView[] {
    const def = this.active;
    const state = this.activeState;
    const stage = def?.stages?.[state?.stageIndex ?? 0];
    if (stage?.type !== 'checkpoint') return [];
    const activeIndex = state?.checkpointIndex ?? 0;
    return (stage.checkpoints ?? []).map((checkpoint, index) => ({
      ...checkpoint,
      index,
      active: index === activeIndex,
      cleared: index < activeIndex
    }));
  }

  progressText(): string {
    const def = this.active;
    const state = this.activeState;
    if (!def || !state) return '';
    const stages = def.stages;
    if (stages) {
      const stage = stages[state.stageIndex];
      const parts: string[] = [`STAGE ${state.stageIndex + 1}/${stages.length}`];
      const timeLeft = this.activeTimeLeft();
      if (timeLeft !== null) parts.push(`${Math.ceil(timeLeft)}s`);
      if (stage?.type === 'kill') parts.push(`${state.kills}/${stage.count ?? 1}`);
      if (stage?.type === 'checkpoint') {
        parts.push(`${state.checkpointIndex}/${stage.checkpoints?.length ?? 0}`);
      }
      if (stage?.type === 'wanted' || stage?.type === 'survive') {
        parts.push(`${Math.ceil(state.stageHold || state.stageTime)}s`);
      }
      if (stage?.type === 'wait' && stage.holdRadius !== undefined) {
        parts.push(`${Math.ceil((stage.seconds ?? 3) - state.stageHold)}s`);
      }
      return parts.join(' · ');
    }
    if (def.type === 'kill') return `${state.kills}/${def.targetCount ?? 1}`;
    if (def.type === 'survive') return `${Math.max(0, Math.ceil((def.surviveSeconds ?? 20) - state.survived))}s`;
    if (def.type === 'transit') return def.transitMode === 'train' ? 'TRAIN TRIP' : 'DANFO TRIP';
    return '';
  }

  reset(): void {
    this.respectValue = 0;
    this.bestTimes.clear();
    for (const def of this.defs) {
      const state = this.states.get(def.id);
      if (!state) continue;
      if (state.status === 'active' || state.status === 'failed') state.status = 'available';
      state.kills = 0;
      state.survived = 0;
      state.stageIndex = 0;
      state.elapsed = 0;
      state.checkpointIndex = 0;
      state.stageTime = 0;
      state.stageHold = 0;
      state.countdown = 0;
    }
    this.activeId = null;
  }
}
