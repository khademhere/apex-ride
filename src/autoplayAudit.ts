import {
  AIStateLabel,
  AiPersonalityId,
  BiomeId,
  BridgeLoadPoint,
  CollectibleItem,
  ControlInput,
  CustomTrackBlueprint,
  DynamicWeatherState,
  GameModeId,
  HazardConfig,
  HazardIntensity,
  PackPacingMode,
  RivalCollisionMode,
  VehicleId,
  WeatherModeId,
} from './types';
import {
  CHUNK_WIDTH,
  DEFAULT_SEED_CODE,
  generateChunkCollectibles,
  getActiveCustomTrack,
  getActiveTerrainSeedCode,
  getActiveTerrainSeedUint,
  setActiveCustomTrack,
  setActiveTerrainSeed,
  terrainHeightAt,
  terrainSlopeAt,
} from './terrain';
import { compileCustomTrack } from './trackSerializer';
import {
  FIXED_DT,
  PhysicsEnvModifiers,
  VehiclePhysics,
  solveSoftContactPair,
} from './physics';
import { AutoplayPackContext, PredictiveAutoplay } from './autoplay';
import {
  HazardCarQuery,
  HazardManager,
  HazardParticleSink,
  HazardStepEvents,
} from './hazards';
import { computeDynamicWeatherState } from './dynamicWeather';
import {
  PROP_CHUNK_WIDTH,
  getBridgeSpanForChunk,
} from './props';
import {
  computePackGridPlacement,
  computeSameLaneTrafficContext,
  evaluateSlipstreamCandidate,
  pickRivalVehicles,
} from './rivals';
import { TIME_ATTACK_MEDAL_TARGETS } from './challenges';

export type AuditEndReason =
  | 'completed'
  | 'roof-wreck'
  | 'fuel-out'
  | 'stalled'
  | 'nan-physics'
  | 'timeout';

export interface AuditFailureSnapshot {
  timeSec: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  relativePitch: number;
  slope: number;
  fuel: number;
  nitro: number;
  groundedWheels: number;
  aiState: AIStateLabel;
  lastTransitions: string[];
}

export interface AutoplayAuditScenarioSpec {
  id: string;
  category: 'vehicle' | 'hazard' | 'personality' | 'eco-fuel' | 'pack-race';
  description: string;
  vehicleId: VehicleId;
  biomeId: BiomeId;
  personality: AiPersonalityId;
  hazardIntensity: HazardIntensity;
  weatherMode: WeatherModeId;
  seedCode: string;
  gameMode: GameModeId;
  durationSec: number;
  packMode?: {
    collisionMode: RivalCollisionMode;
    pacingMode: PackPacingMode;
  };
  minDistanceM: number;
  maxRoofWrecks: number;
  maxFuelOuts: number;
  maxStallSec: number;
  maxStateTransitionsPerSec: number;
  maxBackupLoops: number;
  minFlipsLanded?: number;
  requireFinishDistanceM?: number;
  maxFinishTimeSec?: number;
  forbidFlatNitro?: boolean;
  minFuelCollected?: number;
  maxSameLaneLockupSec?: number;
}

export interface AutoplayAuditScenarioResult {
  id: string;
  category: string;
  passed: boolean;
  failures: string[];
  endReason: AuditEndReason;
  maxDistanceM: number;
  simulatedSec: number;
  finishTimeSec: number | null;
  peakSpeedKmh: number;
  stateTransitionsTotal: number;
  stateTransitionsPerSec: number;
  maxStallSec: number;
  backupLoopCount: number;
  flipsLanded: number;
  roofWrecks: number;
  fuelOuts: number;
  fuelCollectedCount: number;
  flatNitroFrames: number;
  maxSameLaneLockupSec: number;
  bridgeFalls: number;
  nanDetected: boolean;
  failSnapshot: AuditFailureSnapshot | null;
}

export interface AutoplayAuditSuiteReport {
  totalScenarios: number;
  passedScenarios: number;
  failedScenarios: number;
  allPassed: boolean;
  elapsedWallMs: number;
  results: AutoplayAuditScenarioResult[];
}

const NOOP_PARTICLE_SINK: HazardParticleSink = {
  spawnDust: () => {},
  spawnFlameOrSpark: () => {},
};

const RIVAL_DEFS: ReadonlyArray<{
  slot: number;
  name: string;
  personality: AiPersonalityId;
}> = [
  { slot: 0, name: 'APEX-1', personality: 'speedrunner' },
  { slot: 1, name: 'VORTEX', personality: 'stunt-showman' },
  { slot: 2, name: 'KODIAK', personality: 'safe-explorer' },
];

export const STANDARD_AUTOPLAY_SCENARIOS: AutoplayAuditScenarioSpec[] = [
  // 1-5: All 5 Vehicles × Steep Hill & Crest Stability
  {
    id: 'vehicle-baja-alpine',
    category: 'vehicle',
    description: 'Baja Trophy Truck hill & crest stability (Alpine, Safe Explorer)',
    vehicleId: 'baja-truck',
    biomeId: 'alpine',
    personality: 'safe-explorer',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 65,
    minDistanceM: 750,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 3.5,
    maxBackupLoops: 2,
  },
  {
    id: 'vehicle-rally-alpine',
    category: 'vehicle',
    description: 'Carbon Rally Buggy high-speed crests (Alpine, Speedrunner)',
    vehicleId: 'rally-buggy',
    biomeId: 'alpine',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 65,
    minDistanceM: 800,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 3.8,
    maxBackupLoops: 2,
  },
  {
    id: 'vehicle-6x6-volcanic',
    category: 'vehicle',
    description: '6x6 Armored Crawler heavy climbing (Volcanic, Safe Explorer)',
    vehicleId: 'armored-6x6',
    biomeId: 'volcanic',
    personality: 'safe-explorer',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 70,
    minDistanceM: 650,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 3.5,
    maxBackupLoops: 3,
  },
  {
    id: 'vehicle-cyber-volcanic',
    category: 'vehicle',
    description: 'Cyber-Rover EV anti-wheelie steep climbs (Volcanic, Speedrunner)',
    vehicleId: 'cyber-rover',
    biomeId: 'volcanic',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 65,
    minDistanceM: 800,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 3.8,
    maxBackupLoops: 2,
  },
  {
    id: 'vehicle-sandrail-alpine',
    category: 'vehicle',
    description: 'Twin-Turbo Sand Rail wheelie/crest stability (Alpine, Speedrunner)',
    vehicleId: 'sand-rail',
    biomeId: 'alpine',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 65,
    minDistanceM: 800,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 3.8,
    maxBackupLoops: 2,
  },

  // 6-10: All 5 Biomes × Dynamic Hazards (Standard/Extreme & Storm-Lock)
  {
    id: 'hazard-alpine-rockslide-bridge',
    category: 'hazard',
    description: 'Alpine Extreme rockslides + collapsing bridges past 600m',
    vehicleId: 'baja-truck',
    biomeId: 'alpine',
    personality: 'safe-explorer',
    hazardIntensity: 'extreme',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 75,
    minDistanceM: 820,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },
  {
    id: 'hazard-volcanic-geysers',
    category: 'hazard',
    description: 'Volcanic Extreme thermal geyser updrafts & jagged climbs',
    vehicleId: 'rally-buggy',
    biomeId: 'volcanic',
    personality: 'safe-explorer',
    hazardIntensity: 'extreme',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 75,
    minDistanceM: 780,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },
  {
    id: 'hazard-aurora-blackice',
    category: 'hazard',
    description: 'Aurora Extreme black-ice mirror zones + wind gusts',
    vehicleId: 'cyber-rover',
    biomeId: 'aurora',
    personality: 'safe-explorer',
    hazardIntensity: 'extreme',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 75,
    minDistanceM: 760,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },
  {
    id: 'hazard-cyber-canyon-extreme',
    category: 'hazard',
    description: 'Cyber-Canyon Extreme rockslides & high-speed ramps',
    vehicleId: 'sand-rail',
    biomeId: 'cyber-canyon',
    personality: 'speedrunner',
    hazardIntensity: 'extreme',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 75,
    minDistanceM: 820,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },
  {
    id: 'hazard-monsoon-stormlock',
    category: 'hazard',
    description: 'Monsoon Extreme storm-lock reduced grip + collapsing bridges',
    vehicleId: 'armored-6x6',
    biomeId: 'monsoon',
    personality: 'safe-explorer',
    hazardIntensity: 'extreme',
    weatherMode: 'storm-lock',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 80,
    minDistanceM: 720,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.5,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },

  // 11-15: All 3 AI Personalities
  {
    id: 'personality-safe-explorer-900m',
    category: 'personality',
    description: 'Safe Explorer reaches >= 900m with 0 wrecks and 0 stalls',
    vehicleId: 'baja-truck',
    biomeId: 'alpine',
    personality: 'safe-explorer',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 80,
    minDistanceM: 900,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 3.5,
    maxBackupLoops: 2,
  },
  {
    id: 'personality-stunt-showman-flips',
    category: 'personality',
    description: 'Stunt Showman lands clean flips with 0 self-inflicted roof wrecks',
    vehicleId: 'rally-buggy',
    biomeId: 'cyber-canyon',
    personality: 'stunt-showman',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 80,
    minDistanceM: 820,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.8,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
    minFlipsLanded: 1,
  },
  {
    id: 'personality-stunt-volcanic-geysers',
    category: 'personality',
    description: 'Stunt Showman on Sand Rail over Volcanic thermal geysers',
    vehicleId: 'sand-rail',
    biomeId: 'volcanic',
    personality: 'stunt-showman',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 75,
    minDistanceM: 780,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.8,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },
  {
    id: 'personality-speedrunner-sprint-ridge2026',
    category: 'personality',
    description: 'Speedrunner clears 1,000m Time Attack Sprint on RIDGE-2026 within Silver pace',
    vehicleId: 'cyber-rover',
    biomeId: 'alpine',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'RIDGE-2026',
    gameMode: 'time-attack',
    durationSec: 75,
    minDistanceM: 1000,
    requireFinishDistanceM: 1000,
    maxFinishTimeSec: TIME_ATTACK_MEDAL_TARGETS.alpine.silver,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 2,
  },
  {
    id: 'personality-speedrunner-sprint-apex2026',
    category: 'personality',
    description: 'Speedrunner clears 1,000m Sprint on Cyber-Canyon APEX-2026 within Silver pace',
    vehicleId: 'sand-rail',
    biomeId: 'cyber-canyon',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'clear',
    seedCode: 'APEX-2026',
    gameMode: 'time-attack',
    durationSec: 75,
    minDistanceM: 1000,
    requireFinishDistanceM: 1000,
    maxFinishTimeSec: TIME_ATTACK_MEDAL_TARGETS['cyber-canyon'].silver,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.5,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 2,
  },

  // 16-17: Eco-Fuel Mastery
  {
    id: 'ecofuel-baja-alpine',
    category: 'eco-fuel',
    description: 'Eco-Fuel mode >= 850m with zero flat Nitro waste & fuel canister pickups',
    vehicleId: 'baja-truck',
    biomeId: 'alpine',
    personality: 'safe-explorer',
    hazardIntensity: 'standard',
    weatherMode: 'clear',
    seedCode: 'APEX-2026',
    gameMode: 'eco-fuel',
    durationSec: 90,
    minDistanceM: 850,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 3.8,
    maxStateTransitionsPerSec: 3.5,
    maxBackupLoops: 2,
    forbidFlatNitro: true,
    minFuelCollected: 1,
  },
  {
    id: 'ecofuel-cyber-monsoon',
    category: 'eco-fuel',
    description: 'Eco-Fuel EV in Monsoon storm-lock >= 850m with zero flat Nitro waste',
    vehicleId: 'cyber-rover',
    biomeId: 'monsoon',
    personality: 'safe-explorer',
    hazardIntensity: 'standard',
    weatherMode: 'storm-lock',
    seedCode: 'APEX-2026',
    gameMode: 'eco-fuel',
    durationSec: 90,
    minDistanceM: 850,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 3.5,
    maxBackupLoops: 2,
    forbidFlatNitro: true,
    minFuelCollected: 1,
  },

  // 18-20: 4-Car Pack Race (3 Rivals)
  {
    id: 'pack-parallel-lanes',
    category: 'pack-race',
    description: '4-car Parallel-Lanes pack race (60s, independent AI states, zero NaN)',
    vehicleId: 'baja-truck',
    biomeId: 'alpine',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 60,
    packMode: { collisionMode: 'parallel-lanes', pacingMode: 'close-pack' },
    minDistanceM: 650,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 4.0,
    maxBackupLoops: 3,
  },
  {
    id: 'pack-same-lane-contact',
    category: 'pack-race',
    description: '4-car Same-Lane Contact race (zero permanent nose-to-tail lockups or NaN)',
    vehicleId: 'cyber-rover',
    biomeId: 'cyber-canyon',
    personality: 'speedrunner',
    hazardIntensity: 'standard',
    weatherMode: 'dynamic-fronts',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 60,
    packMode: { collisionMode: 'same-lane-contact', pacingMode: 'close-pack' },
    minDistanceM: 650,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.0,
    maxStateTransitionsPerSec: 4.2,
    maxBackupLoops: 3,
    maxSameLaneLockupSec: 2.0,
  },
  {
    id: 'pack-collapsing-bridges',
    category: 'pack-race',
    description: '4-car Same-Lane Contact over Monsoon 600m+ collapsing bridges',
    vehicleId: 'baja-truck',
    biomeId: 'monsoon',
    personality: 'safe-explorer',
    hazardIntensity: 'extreme',
    weatherMode: 'storm-lock',
    seedCode: 'APEX-2026',
    gameMode: 'endless',
    durationSec: 75,
    packMode: { collisionMode: 'same-lane-contact', pacingMode: 'close-pack' },
    minDistanceM: 700,
    maxRoofWrecks: 0,
    maxFuelOuts: 0,
    maxStallSec: 4.5,
    maxStateTransitionsPerSec: 4.2,
    maxBackupLoops: 3,
    maxSameLaneLockupSec: 2.2,
  },
];

function isFinitePhysics(p: VehiclePhysics): boolean {
  return (
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    Number.isFinite(p.vx) &&
    Number.isFinite(p.vy) &&
    Number.isFinite(p.angle) &&
    Number.isFinite(p.angularVel)
  );
}

class HeadlessCollectibleProvider {
  private readonly chunks = new Map<number, CollectibleItem[]>();
  private readonly fuelSpacingMult: number;

  constructor(ecoMode: boolean) {
    this.fuelSpacingMult = ecoMode ? 1.35 : 1.0;
  }

  public getNearby(x: number): CollectibleItem[] {
    const cur = Math.floor(x / CHUNK_WIDTH);
    const out: CollectibleItem[] = [];
    for (let c = cur - 1; c <= cur + 2; c++) {
      let arr = this.chunks.get(c);
      if (!arr) {
        arr = generateChunkCollectibles(c, this.fuelSpacingMult);
        this.chunks.set(c, arr);
      }
      for (let i = 0; i < arr.length; i++) {
        if (!arr[i].collected) out.push(arr[i]);
      }
    }
    return out;
  }
}

export function runAutoplayScenario(
  spec: AutoplayAuditScenarioSpec
): AutoplayAuditScenarioResult {
  const prevSeed = getActiveTerrainSeedCode();
  setActiveTerrainSeed(spec.seedCode);

  const ecoMode = spec.gameMode === 'eco-fuel';
  const collectibles = new HeadlessCollectibleProvider(ecoMode);

  const hazardCfg: HazardConfig = {
    intensity: spec.hazardIntensity,
    weatherMode: spec.weatherMode,
    photosensitivitySafe: true,
  };
  const hazards = new HazardManager(spec.biomeId, hazardCfg);

  const playerPhys = new VehiclePhysics(spec.vehicleId);
  playerPhys.setEcoFuelMode(ecoMode);
  const playerAI = new PredictiveAutoplay();

  // Optional 3 rivals for Pack Race scenarios
  const packEnabled = Boolean(spec.packMode);
  const sameLane = spec.packMode?.collisionMode === 'same-lane-contact';
  const closePack = spec.packMode?.pacingMode === 'close-pack';
  const rivalVehicles = pickRivalVehicles(spec.vehicleId);
  const rivals = packEnabled
    ? RIVAL_DEFS.map((def, idx) => {
        const pose = computePackGridPlacement(0, def.slot, sameLane);
        const rp = new VehiclePhysics(rivalVehicles[idx]);
        rp.x = pose.x;
        rp.y = terrainHeightAt(pose.x) + 0.92;
        rp.angle = Math.max(-0.55, Math.min(0.55, Math.atan(terrainSlopeAt(pose.x))));
        rp.prevX = rp.x;
        rp.prevY = rp.y;
        rp.prevAngle = rp.angle;
        const ai = new PredictiveAutoplay();
        return {
          slot: def.slot,
          name: def.name,
          personality: def.personality,
          laneZ: pose.laneZ,
          physics: rp,
          ai,
          invulnTimer: 0,
          wreckTimer: 0,
          stallTimer: 0,
          stallRefX: rp.x,
          bridgeFalls: 0,
        };
      })
    : [];

  const contactCooldowns = new Map<string, number>();
  const weatherScratch: DynamicWeatherState = computeDynamicWeatherState(
    0,
    spec.weatherMode,
    spec.biomeId,
    getActiveTerrainSeedUint(),
    spec.hazardIntensity
  );
  const hazardEvents: HazardStepEvents = {
    boulderHitPlayer: false,
    boulderImpactStrength: 0,
    boulderContactX: 0,
    boulderContactY: 0,
    boulderRumbleGain: 0,
    bridgeSnapCount: 0,
    geyserTelegraphStarted: false,
    geyserEruptionStarted: false,
    iceSlipActive: false,
    rockslideWarningActive: false,
    activeHazardTag: '',
  };
  const hazardCars: HazardCarQuery[] = [
    { carIndex: 0, physics: playerPhys, laneZ: sameLane ? 0 : 1.15, active: true },
  ];
  for (const r of rivals) {
    hazardCars.push({
      carIndex: r.slot + 1,
      physics: r.physics,
      laneZ: r.laneZ,
      active: true,
    });
  }

  let simTime = 0;
  let lastCheckpoint = 0;
  let slipstreamCharge = 0;
  let endReason: AuditEndReason = 'timeout';
  let finishTimeSec: number | null = null;
  let failSnapshot: AuditFailureSnapshot | null = null;

  let prevStateLabel: AIStateLabel | '' = '';
  let stateTransitionsTotal = 0;
  const recentTransitions: string[] = [];
  let backupEntryCount = 0;
  let stallWindowTimer = 0;
  let stallRefX = 0;
  let maxStallSec = 0;
  let fuelCollectedCount = 0;
  let flatNitroFrames = 0;
  let sameLaneLockupTimer = 0;
  let maxSameLaneLockupSec = 0;
  let playerBridgeFalls = 0;
  let nanDetected = false;
  let roofWrecks = 0;
  let fuelOuts = 0;

  const totalSteps = Math.round(spec.durationSec / FIXED_DT);

  try {
    for (let step = 0; step < totalSteps; step++) {
      simTime += FIXED_DT;

      const nearby = collectibles.getNearby(playerPhys.x);
      computeDynamicWeatherState(
        simTime,
        spec.weatherMode,
        spec.biomeId,
        getActiveTerrainSeedUint(),
        spec.hazardIntensity,
        weatherScratch
      );
      hazards.setWeatherModifiers(
        weatherScratch.windSpeedMs,
        weatherScratch.windDirection,
        weatherScratch.globalGripMult
      );

      for (let i = 0; i < rivals.length; i++) {
        hazardCars[i + 1].active = !rivals[i].physics.wrecked;
      }
      hazardCars[0].active = !playerPhys.wrecked;

      hazards.stepFixed(
        FIXED_DT,
        simTime,
        hazardCars,
        NOOP_PARTICLE_SINK,
        hazardEvents
      );

      const bridgeLoads: BridgeLoadPoint[] = [];
      if (packEnabled) {
        const allForLoad = [playerPhys, ...rivals.map((r) => r.physics)];
        for (const p of allForLoad) {
          if (p.wrecked) continue;
          const bSpan = getBridgeSpanForChunk(Math.floor(p.x / PROP_CHUNK_WIDTH));
          if (bSpan && p.x >= bSpan.startX && p.x <= bSpan.endX) {
            bridgeLoads.push({ x: p.x, weight: p.spec.mass });
          }
        }
      }

      // Slipstream context if in pack
      let packCtx: AutoplayPackContext | undefined;
      if (packEnabled) {
        const slip = evaluateSlipstreamCandidate(
          playerPhys.x,
          playerPhys.y,
          playerPhys.vx,
          rivals.map((r) => ({
            slot: r.slot,
            name: r.name,
            x: r.physics.x,
            y: r.physics.y,
            vx: r.physics.vx,
            wrecked: r.physics.wrecked,
            invulnTimer: r.invulnTimer,
          }))
        );
        const closeTraffic = computeSameLaneTrafficContext(
          playerPhys.x,
          playerPhys.y,
          sameLane,
          rivals.map((r) => ({
            x: r.physics.x,
            y: r.physics.y,
            wrecked: r.physics.wrecked,
            invulnTimer: r.invulnTimer,
          }))
        );
        slipstreamCharge = slip.active
          ? Math.min(1, slipstreamCharge + 0.72 * FIXED_DT)
          : Math.max(0, slipstreamCharge - 1.4 * FIXED_DT);
        playerPhys.setSlipstreamState(slip.active, slipstreamCharge);
        const gapMeters = slip.distanceMeters ?? closeTraffic.gapToAheadMeters;
        packCtx = {
          inSlipstream: slip.active,
          slipstreamCharge,
          rivalAheadClose:
            closeTraffic.rivalAheadClose ||
            (slip.active && slip.distanceMeters !== null && slip.distanceMeters < 11),
          gapToAheadMeters: gapMeters,
        };
      }

      const playerHazCtx = hazards.getAIHazardTelemetryForCar(playerPhys);
      const aiOut = playerAI.compute(
        playerPhys,
        nearby,
        FIXED_DT,
        ecoMode,
        spec.personality,
        packCtx,
        playerHazCtx
      );

      if (aiOut.stateLabel !== prevStateLabel) {
        stateTransitionsTotal++;
        prevStateLabel = aiOut.stateLabel;
        if (aiOut.stateLabel.startsWith('RUN-UP BACKUP')) {
          backupEntryCount++;
        }
        recentTransitions.push(`${simTime.toFixed(2)}s:${aiOut.stateLabel}`);
        if (recentTransitions.length > 10) recentTransitions.shift();
      }

      // Track Eco-Fuel Nitro discipline on flat/downhill ground
      const slopeNow = terrainSlopeAt(playerPhys.x);
      if (
        aiOut.input.nitro &&
        playerPhys.nitro > 0.5 &&
        playerPhys.groundedWheelCount > 0 &&
        slopeNow < 0.12 &&
        !playerHazCtx.onCollapsingBridge
      ) {
        flatNitroFrames++;
      }

      const playerEnv: PhysicsEnvModifiers = hazards.getEnvModifiersForCar(0, playerPhys);
      const stepEv = playerPhys.step(aiOut.input, nearby, FIXED_DT, bridgeLoads, playerEnv);
      fuelCollectedCount += stepEv.collectedFuel;

      // Checkpoint 250m fuel refill matching main.ts/props.ts
      if (playerPhys.x >= 250) {
        const gate = Math.floor(playerPhys.x / 250) * 250;
        if (gate >= 250 && gate > lastCheckpoint) {
          lastCheckpoint = gate;
          playerPhys.refillCheckpointFuel();
        }
      }

      // Collapsing bridge drop check
      if (playerHazCtx.onCollapsingBridge) {
        const baseY = terrainHeightAt(playerPhys.x);
        const brSpan = getBridgeSpanForChunk(Math.floor(playerPhys.x / PROP_CHUNK_WIDTH));
        if (brSpan && playerPhys.y < baseY + 1.1 && brSpan.startX > 590) {
          // Only count if actually fell substantially below deck
          const envSurf = playerEnv.evaluateBridgeSurface?.(playerPhys.x);
          if (envSurf && envSurf.collapsed && playerPhys.y < envSurf.deckY - 1.2) {
            playerBridgeFalls++;
          }
        }
      }

      // Step Pack Rivals
      if (packEnabled) {
        for (const r of rivals) {
          if (r.physics.fuel < r.physics.getEffectiveFuelCapacity() * 0.25) {
            r.physics.fuel = r.physics.getEffectiveFuelCapacity() * 0.8;
          }
          if (r.invulnTimer > 0) r.invulnTimer = Math.max(0, r.invulnTimer - FIXED_DT);

          const rHaz = hazards.getAIHazardTelemetryForCar(r.physics);
          const rTraffic = sameLane
            ? computeSameLaneTrafficContext(r.physics.x, r.physics.y, true, [
                {
                  x: playerPhys.x,
                  y: playerPhys.y,
                  wrecked: playerPhys.wrecked,
                  invulnTimer: 0,
                },
                ...rivals
                  .filter((other) => other.slot !== r.slot)
                  .map((other) => ({
                    x: other.physics.x,
                    y: other.physics.y,
                    wrecked: other.physics.wrecked,
                    invulnTimer: other.invulnTimer,
                  })),
              ])
            : undefined;
          const rAi = r.ai.compute(
            r.physics,
            nearby,
            FIXED_DT,
            false,
            r.personality,
            rTraffic,
            rHaz
          );
          const rInput: ControlInput = { ...rAi.input };
          if (closePack && !r.physics.wrecked) {
            const sprintFade =
              spec.gameMode === 'time-attack'
                ? Math.max(0, Math.min(1, (1000 - Math.max(playerPhys.x, r.physics.x)) / 150))
                : 1.0;
            const gap = r.physics.x - playerPhys.x;
            if (sprintFade > 0.05) {
              if (gap < -18 && r.physics.groundedWheelCount > 0) {
                rInput.throttle = 1.0;
                if (
                  gap < -28 &&
                  r.physics.getNitroNorm() > 25 &&
                  Math.abs(r.physics.relativePitch) < 0.35
                ) {
                  rInput.nitro = true;
                }
              } else if (gap > 26 && rInput.throttle > 0.55) {
                rInput.throttle *= 1 - 0.26 * sprintFade;
                rInput.nitro = false;
              }
            }
          }

          const rEnv = hazards.getEnvModifiersForCar(r.slot + 1, r.physics);
          r.physics.step(rInput, nearby, FIXED_DT, bridgeLoads, rEnv);

          if (rHaz.onCollapsingBridge) {
            const envSurf = rEnv.evaluateBridgeSurface?.(r.physics.x);
            if (envSurf && envSurf.collapsed && r.physics.y < envSurf.deckY - 1.2) {
              r.bridgeFalls++;
            }
          }

          if (!isFinitePhysics(r.physics)) {
            nanDetected = true;
          }

          if (r.physics.wrecked || r.physics.gameOverReason !== null) {
            r.wreckTimer += FIXED_DT;
          } else {
            r.wreckTimer = 0;
          }
          if (Math.abs(r.physics.x - r.stallRefX) < 1.8) {
            r.stallTimer += FIXED_DT;
          } else {
            r.stallTimer = 0;
            r.stallRefX = r.physics.x;
          }
          const farBehind = spec.gameMode !== 'time-attack' && playerPhys.x - r.physics.x > 140;
          if (r.wreckTimer > 3.0 || r.stallTimer > 6.5 || farBehind) {
            const spawnX = Math.max(0, playerPhys.x - (16 + r.slot * 5));
            r.physics.reset(r.physics.spec.id);
            r.physics.x = spawnX;
            r.physics.y = terrainHeightAt(spawnX) + 0.92;
            r.physics.angle = Math.max(-0.55, Math.min(0.55, Math.atan(terrainSlopeAt(spawnX))));
            r.physics.vx = Math.max(8, playerPhys.vx * 0.85);
            r.physics.prevX = r.physics.x;
            r.physics.prevY = r.physics.y;
            r.physics.prevAngle = r.physics.angle;
            r.ai.reset();
            r.wreckTimer = 0;
            r.stallTimer = 0;
            r.stallRefX = spawnX;
            r.invulnTimer = 2.0;
          }
        }

        if (sameLane) {
          const allCars = [
            { phys: playerPhys, idx: 0, invuln: 0 },
            ...rivals.map((r) => ({ phys: r.physics, idx: r.slot + 1, invuln: r.invulnTimer })),
          ];
          let touchingLowSep = false;
          for (let i = 0; i < allCars.length; i++) {
            for (let j = i + 1; j < allCars.length; j++) {
              if (allCars[i].invuln > 0 || allCars[j].invuln > 0) continue;
              const res = solveSoftContactPair(
                allCars[i].phys,
                allCars[j].phys,
                allCars[i].idx,
                allCars[j].idx,
                contactCooldowns,
                FIXED_DT
              );
              const dxPair = Math.abs(allCars[i].phys.x - allCars[j].phys.x);
              const dvxPair = Math.abs(allCars[i].phys.vx - allCars[j].phys.vx);
              if (dxPair < 4.4 && dvxPair < 1.0 && (res.collided || Math.abs(allCars[i].phys.vx) < 8)) {
                touchingLowSep = true;
              }
            }
          }
          if (touchingLowSep) {
            sameLaneLockupTimer += FIXED_DT;
            maxSameLaneLockupSec = Math.max(maxSameLaneLockupSec, sameLaneLockupTimer);
          } else {
            sameLaneLockupTimer = 0;
          }
        }
      }

      if (!isFinitePhysics(playerPhys) || nanDetected) {
        nanDetected = true;
        endReason = 'nan-physics';
        failSnapshot = {
          timeSec: simTime,
          x: playerPhys.x,
          y: playerPhys.y,
          vx: playerPhys.vx,
          vy: playerPhys.vy,
          angle: playerPhys.angle,
          relativePitch: playerPhys.relativePitch,
          slope: terrainSlopeAt(playerPhys.x),
          fuel: playerPhys.fuel,
          nitro: playerPhys.nitro,
          groundedWheels: playerPhys.groundedWheelCount,
          aiState: aiOut.stateLabel,
          lastTransitions: [...recentTransitions],
        };
        break;
      }

      if (Math.abs(playerPhys.x - stallRefX) < 1.5) {
        stallWindowTimer += FIXED_DT;
        maxStallSec = Math.max(maxStallSec, stallWindowTimer);
      } else {
        stallWindowTimer = 0;
        stallRefX = playerPhys.x;
      }

      if (playerPhys.gameOverReason === 'wreck' || playerPhys.wrecked) {
        roofWrecks++;
        endReason = 'roof-wreck';
        failSnapshot = {
          timeSec: simTime,
          x: playerPhys.x,
          y: playerPhys.y,
          vx: playerPhys.vx,
          vy: playerPhys.vy,
          angle: playerPhys.angle,
          relativePitch: playerPhys.relativePitch,
          slope: terrainSlopeAt(playerPhys.x),
          fuel: playerPhys.fuel,
          nitro: playerPhys.nitro,
          groundedWheels: playerPhys.groundedWheelCount,
          aiState: aiOut.stateLabel,
          lastTransitions: [...recentTransitions],
        };
        break;
      }

      if (playerPhys.gameOverReason === 'fuel') {
        fuelOuts++;
        endReason = 'fuel-out';
        failSnapshot = {
          timeSec: simTime,
          x: playerPhys.x,
          y: playerPhys.y,
          vx: playerPhys.vx,
          vy: playerPhys.vy,
          angle: playerPhys.angle,
          relativePitch: playerPhys.relativePitch,
          slope: terrainSlopeAt(playerPhys.x),
          fuel: playerPhys.fuel,
          nitro: playerPhys.nitro,
          groundedWheels: playerPhys.groundedWheelCount,
          aiState: aiOut.stateLabel,
          lastTransitions: [...recentTransitions],
        };
        break;
      }

      if (
        spec.requireFinishDistanceM !== undefined &&
        playerPhys.distance >= spec.requireFinishDistanceM
      ) {
        finishTimeSec = simTime;
        endReason = 'completed';
        break;
      }
    }

    if (endReason === 'timeout') {
      if (maxStallSec > spec.maxStallSec && playerPhys.distance < spec.minDistanceM) {
        endReason = 'stalled';
      } else if (playerPhys.distance >= spec.minDistanceM) {
        endReason = 'completed';
      }
    }
  } finally {
    hazards.dispose();
    setActiveTerrainSeed(prevSeed || DEFAULT_SEED_CODE);
  }

  const simulatedSec = Math.max(FIXED_DT, simTime);
  const stateTransitionsPerSec = stateTransitionsTotal / simulatedSec;
  const totalBridgeFalls =
    playerBridgeFalls + rivals.reduce((acc, r) => acc + r.bridgeFalls, 0);

  const backupLoopCount = backupEntryCount;

  const failures: string[] = [];
  if (nanDetected) failures.push('NaN physics detected');
  if (roofWrecks > spec.maxRoofWrecks) failures.push(`roofWrecks=${roofWrecks} > ${spec.maxRoofWrecks}`);
  if (fuelOuts > spec.maxFuelOuts) failures.push(`fuelOuts=${fuelOuts} > ${spec.maxFuelOuts}`);
  if (playerPhys.distance < spec.minDistanceM) {
    failures.push(`distance=${playerPhys.distance.toFixed(1)}m < ${spec.minDistanceM}m`);
  }
  if (maxStallSec > spec.maxStallSec) {
    failures.push(`maxStallSec=${maxStallSec.toFixed(2)}s > ${spec.maxStallSec}s`);
  }
  if (stateTransitionsPerSec > spec.maxStateTransitionsPerSec) {
    failures.push(
      `thrashing=${stateTransitionsPerSec.toFixed(2)}/s > ${spec.maxStateTransitionsPerSec}/s`
    );
  }
  if (backupLoopCount > spec.maxBackupLoops) {
    failures.push(`backupLoopCount=${backupLoopCount} > ${spec.maxBackupLoops}`);
  }
  if (spec.minFlipsLanded !== undefined && playerPhys.flips < spec.minFlipsLanded) {
    failures.push(`flips=${playerPhys.flips} < ${spec.minFlipsLanded}`);
  }
  if (spec.maxFinishTimeSec !== undefined) {
    if (finishTimeSec === null) {
      failures.push(`did not finish ${spec.requireFinishDistanceM}m within ${spec.durationSec}s`);
    } else if (finishTimeSec > spec.maxFinishTimeSec) {
      failures.push(`finishTime=${finishTimeSec.toFixed(2)}s > ${spec.maxFinishTimeSec}s`);
    }
  }
  if (spec.forbidFlatNitro && flatNitroFrames > 10) {
    failures.push(`wasted Nitro on flat ground for ${flatNitroFrames} frames`);
  }
  if (spec.minFuelCollected !== undefined && fuelCollectedCount < spec.minFuelCollected) {
    failures.push(`fuelCollected=${fuelCollectedCount} < ${spec.minFuelCollected}`);
  }
  if (
    spec.maxSameLaneLockupSec !== undefined &&
    maxSameLaneLockupSec > spec.maxSameLaneLockupSec
  ) {
    failures.push(
      `sameLaneLockup=${maxSameLaneLockupSec.toFixed(2)}s > ${spec.maxSameLaneLockupSec}s`
    );
  }
  if (packEnabled && totalBridgeFalls > 0) {
    failures.push(`bridgeFalls=${totalBridgeFalls} > 0`);
  }

  if (failures.length > 0 && !failSnapshot) {
    failSnapshot = {
      timeSec: simTime,
      x: playerPhys.x,
      y: playerPhys.y,
      vx: playerPhys.vx,
      vy: playerPhys.vy,
      angle: playerPhys.angle,
      relativePitch: playerPhys.relativePitch,
      slope: terrainSlopeAt(playerPhys.x),
      fuel: playerPhys.fuel,
      nitro: playerPhys.nitro,
      groundedWheels: playerPhys.groundedWheelCount,
      aiState: prevStateLabel || 'CRUISE',
      lastTransitions: [...recentTransitions],
    };
  }

  return {
    id: spec.id,
    category: spec.category,
    passed: failures.length === 0,
    failures,
    endReason,
    maxDistanceM: Number(playerPhys.distance.toFixed(1)),
    simulatedSec: Number(simulatedSec.toFixed(2)),
    finishTimeSec: finishTimeSec !== null ? Number(finishTimeSec.toFixed(2)) : null,
    peakSpeedKmh: Number(playerPhys.peakSpeedKmh.toFixed(1)),
    stateTransitionsTotal,
    stateTransitionsPerSec: Number(stateTransitionsPerSec.toFixed(2)),
    maxStallSec: Number(maxStallSec.toFixed(2)),
    backupLoopCount,
    flipsLanded: playerPhys.flips,
    roofWrecks,
    fuelOuts,
    fuelCollectedCount,
    flatNitroFrames,
    maxSameLaneLockupSec: Number(maxSameLaneLockupSec.toFixed(2)),
    bridgeFalls: totalBridgeFalls,
    nanDetected,
    failSnapshot,
  };
}

export function runAutoplayAuditSuite(
  scenarios: readonly AutoplayAuditScenarioSpec[] = STANDARD_AUTOPLAY_SCENARIOS
): AutoplayAuditSuiteReport {
  const t0 = performance.now();
  const results: AutoplayAuditScenarioResult[] = [];
  for (const s of scenarios) {
    results.push(runAutoplayScenario(s));
  }
  const passedScenarios = results.filter((r) => r.passed).length;
  return {
    totalScenarios: results.length,
    passedScenarios,
    failedScenarios: results.length - passedScenarios,
    allPassed: passedScenarios === results.length,
    elapsedWallMs: Number((performance.now() - t0).toFixed(1)),
    results,
  };
}

export interface CustomTrackTracePoint {
  x: number;
  y: number;
  speedKmh: number;
  aiState: AIStateLabel;
}

export interface CustomTrackAutoplayResult {
  passed: boolean;
  endReason: AuditEndReason;
  summary: string;
  goalX: number;
  maxDistanceM: number;
  finishTimeSec: number | null;
  peakSpeedKmh: number;
  maxStallSec: number;
  flipsLanded: number;
  fuelLeftPct: number;
  fuelCollectedCount: number;
  stateTransitionsPerSec: number;
  failX: number | null;
  failY: number | null;
  elapsedWallMs: number;
  trace: CustomTrackTracePoint[];
}

/**
 * Deterministic headless 120 Hz Autoplay stress-test for any CustomTrackBlueprint.
 * Restores the previous active custom track and procedural terrain seed in `finally`.
 */
export function runCustomTrackAutoplayTest(
  blueprint: CustomTrackBlueprint,
  vehicleId: VehicleId = 'baja-truck',
  personality: AiPersonalityId = 'safe-explorer',
  hazardIntensity: HazardIntensity = 'standard'
): CustomTrackAutoplayResult {
  const wallStart = performance.now();
  const prevCustom = getActiveCustomTrack();
  const prevSeed = getActiveTerrainSeedCode();

  try {
    const compiled = compileCustomTrack(blueprint);
    const goalX = compiled.blueprint.goalX;
    setActiveTerrainSeed(DEFAULT_SEED_CODE);
    setActiveCustomTrack(compiled);

    const maxSimSec = Math.max(60, Math.min(170, Math.ceil(goalX / 8.5)));
    const totalSteps = Math.ceil(maxSimSec / FIXED_DT);

    const phys = new VehiclePhysics(vehicleId);
    const ai = new PredictiveAutoplay();
    const hazCfg: HazardConfig = {
      intensity: hazardIntensity,
      weatherMode: compiled.blueprint.weatherMode,
      photosensitivitySafe: false,
    };
    const hazardMgr = new HazardManager(compiled.blueprint.biomeId, hazCfg);

    const chunkCollectibles = new Map<number, CollectibleItem[]>();
    const getNearby = (cx: number): CollectibleItem[] => {
      const cur = Math.floor(cx / CHUNK_WIDTH);
      const out: CollectibleItem[] = [];
      for (let i = cur - 1; i <= cur + 2; i++) {
        if (i < 0) continue;
        let list = chunkCollectibles.get(i);
        if (!list) {
          list = generateChunkCollectibles(i, 1);
          chunkCollectibles.set(i, list);
        }
        for (let j = 0; j < list.length; j++) {
          if (!list[j].collected) out.push(list[j]);
        }
      }
      return out;
    };

    const hazEvents: HazardStepEvents = {
      boulderHitPlayer: false,
      boulderImpactStrength: 0,
      boulderContactX: 0,
      boulderContactY: 0,
      boulderRumbleGain: 0,
      bridgeSnapCount: 0,
      geyserTelegraphStarted: false,
      geyserEruptionStarted: false,
      iceSlipActive: false,
      rockslideWarningActive: false,
      activeHazardTag: '',
    };

    const carQueries: HazardCarQuery[] = [
      { carIndex: 0, physics: phys, laneZ: 0, active: true },
    ];

    const trace: CustomTrackTracePoint[] = [];
    let lastTraceX = -999;
    let lastTraceT = -999;

    let simTime = 0;
    let endReason: AuditEndReason = 'timeout';
    let finishTimeSec: number | null = null;
    let failX: number | null = null;
    let failY: number | null = null;
    let maxDist = 0;
    let stallTimer = 0;
    let stallRefX = phys.x;
    let maxStallSec = 0;
    let fuelCollectedCount = 0;
    let prevState: AIStateLabel | '' = '';
    let stateTransitions = 0;
    let bridgeLoads: BridgeLoadPoint[] = [];
    let weatherState: DynamicWeatherState;

    for (let step = 0; step < totalSteps; step++) {
      simTime += FIXED_DT;
      const nearby = getNearby(phys.x);

      weatherState = computeDynamicWeatherState(
        simTime,
        compiled.blueprint.weatherMode,
        compiled.blueprint.biomeId,
        getActiveTerrainSeedUint(),
        hazardIntensity
      );
      hazardMgr.setWeatherModifiers(
        weatherState.windSpeedMs,
        weatherState.windDirection,
        weatherState.globalGripMult
      );
      hazardMgr.stepFixed(FIXED_DT, simTime, carQueries, NOOP_PARTICLE_SINK, hazEvents);

      const hazCtx = hazardMgr.getAIHazardTelemetryForCar(phys);
      const aiOut = ai.compute(phys, nearby, FIXED_DT, false, personality, undefined, hazCtx);
      const input: ControlInput = aiOut.input;

      if (prevState && aiOut.stateLabel !== prevState) {
        stateTransitions++;
      }
      prevState = aiOut.stateLabel;

      const span = getBridgeSpanForChunk(Math.floor(phys.x / PROP_CHUNK_WIDTH));
      bridgeLoads =
        span && phys.x >= span.startX && phys.x <= span.endX
          ? [{ x: phys.x, weight: phys.spec.mass }]
          : [];

      const env: PhysicsEnvModifiers = hazardMgr.getEnvModifiersForCar(0, phys);
      const stepRes = phys.step(input, nearby, FIXED_DT, bridgeLoads, env);
      fuelCollectedCount += stepRes.collectedFuel;

      if (!Number.isFinite(phys.x) || !Number.isFinite(phys.y) || !Number.isFinite(phys.vx)) {
        endReason = 'nan-physics';
        failX = maxDist;
        failY = terrainHeightAt(maxDist);
        break;
      }

      if (phys.x > maxDist) maxDist = phys.x;

      if (Math.abs(phys.x - stallRefX) < 1.2) {
        stallTimer += FIXED_DT;
        if (stallTimer > maxStallSec) maxStallSec = stallTimer;
      } else {
        stallRefX = phys.x;
        stallTimer = 0;
      }

      if (phys.x - lastTraceX >= 5.0 || simTime - lastTraceT >= 0.45) {
        trace.push({
          x: Math.round(phys.x * 10) / 10,
          y: Math.round(phys.y * 10) / 10,
          speedKmh: Math.round(Math.hypot(phys.vx, phys.vy) * 3.6 * 10) / 10,
          aiState: aiOut.stateLabel,
        });
        lastTraceX = phys.x;
        lastTraceT = simTime;
      }

      if (phys.x >= goalX) {
        endReason = 'completed';
        finishTimeSec = simTime;
        trace.push({
          x: Math.round(phys.x * 10) / 10,
          y: Math.round(phys.y * 10) / 10,
          speedKmh: Math.round(Math.hypot(phys.vx, phys.vy) * 3.6 * 10) / 10,
          aiState: aiOut.stateLabel,
        });
        break;
      }

      if (phys.wrecked) {
        endReason = 'roof-wreck';
        failX = Math.round(phys.x * 10) / 10;
        failY = Math.round(phys.y * 10) / 10;
        break;
      }

      if (phys.fuel <= 0 && Math.abs(phys.vx) < 0.45 && phys.groundedWheelCount > 0) {
        endReason = 'fuel-out';
        failX = Math.round(phys.x * 10) / 10;
        failY = Math.round(phys.y * 10) / 10;
        break;
      }

      if (stallTimer >= 9.0) {
        endReason = 'stalled';
        failX = Math.round(phys.x * 10) / 10;
        failY = Math.round(phys.y * 10) / 10;
        break;
      }
    }

    if (endReason === 'timeout' && failX === null) {
      failX = Math.round(phys.x * 10) / 10;
      failY = Math.round(phys.y * 10) / 10;
    }

    hazardMgr.dispose();

    const fuelCap = Math.max(1, phys.getEffectiveFuelCapacity());
    const fuelLeftPct = Math.max(0, Math.min(100, (phys.fuel / fuelCap) * 100));
    const tps = simTime > 0 ? stateTransitions / simTime : 0;
    const passed = endReason === 'completed';
    const summary = passed
      ? `Cleared ${Math.round(goalX)}m in ${finishTimeSec!.toFixed(2)}s · ${fuelLeftPct.toFixed(0)}% fuel left`
      : endReason === 'roof-wreck'
      ? `Roof wreck at ${Math.round(failX ?? maxDist)}m — soften slope or ramp angle nearby.`
      : endReason === 'fuel-out'
      ? `Ran out of fuel at ${Math.round(failX ?? maxDist)}m — place a Fuel Canister earlier.`
      : endReason === 'stalled'
      ? `Stalled climbing at ${Math.round(failX ?? maxDist)}m — reduce uphill grade or add run-up.`
      : `Timed out at ${Math.round(maxDist)}m / ${Math.round(goalX)}m.`;

    return {
      passed,
      endReason,
      summary,
      goalX,
      maxDistanceM: Number(maxDist.toFixed(1)),
      finishTimeSec: finishTimeSec !== null ? Number(finishTimeSec.toFixed(2)) : null,
      peakSpeedKmh: Number(phys.peakSpeedKmh.toFixed(1)),
      maxStallSec: Number(maxStallSec.toFixed(2)),
      flipsLanded: phys.flips,
      fuelLeftPct: Number(fuelLeftPct.toFixed(1)),
      fuelCollectedCount,
      stateTransitionsPerSec: Number(tps.toFixed(2)),
      failX,
      failY,
      elapsedWallMs: Number((performance.now() - wallStart).toFixed(1)),
      trace,
    };
  } finally {
    setActiveCustomTrack(prevCustom);
    setActiveTerrainSeed(prevSeed);
  }
}

function printCliReport(report: AutoplayAuditSuiteReport): void {
  console.log(
    `\n=== APEX RIDGE Autoplay Stress-Test Harness (${report.passedScenarios}/${report.totalScenarios} passed in ${report.elapsedWallMs}ms) ===`
  );
  for (const r of report.results) {
    const badge = r.passed ? 'PASS' : 'FAIL';
    const fin = r.finishTimeSec !== null ? ` fin=${r.finishTimeSec}s` : '';
    console.log(
      `[${badge}] ${r.id.padEnd(40)} dist=${String(r.maxDistanceM).padStart(6)}m${fin} ` +
        `stall=${r.maxStallSec}s thrash=${r.stateTransitionsPerSec}/s flips=${r.flipsLanded} ` +
        `fuel=${r.fuelCollectedCount} end=${r.endReason}`
    );
    if (!r.passed) {
      console.log(`       FAILURES: ${r.failures.join(' | ')}`);
      if (r.failSnapshot) {
        const s = r.failSnapshot;
        console.log(
          `       STATE @ t=${s.timeSec.toFixed(2)}s: x=${s.x.toFixed(1)}m slope=${s.slope.toFixed(2)} ` +
            `pitch=${s.relativePitch.toFixed(2)} vx=${s.vx.toFixed(1)} vy=${s.vy.toFixed(1)} ` +
            `fuel=${s.fuel.toFixed(1)} ai=${s.aiState}`
        );
        console.log(`       LAST TRANSITIONS: ${s.lastTransitions.join(' -> ')}`);
      }
    }
  }
}

const isCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /autoplayAudit/.test(process.argv[1]);

if (isCli) {
  const report = runAutoplayAuditSuite();
  printCliReport(report);
  process.exit(report.allPassed ? 0 : 1);
}
