import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_WIDTH,
  DEFAULT_SEED_CODE,
  generateChunkCollectibles,
  getActiveTerrainSeedCode,
  normalizeSeedCode,
  roadSurfaceY,
  setActiveCustomTrack,
  setActiveTerrainSeed,
  terrainHeightAt,
  terrainSlopeAt,
} from './terrain';
import {
  FIXED_DT,
  VehiclePhysics,
  solveSoftContactPair,
} from './physics';
import { PredictiveAutoplay } from './autoplay';
import { computeTrackStampPlacement } from './tireTracks';
import { getWetPatchSpansForChunk, isPointOnWetPatch } from './weather';
import { clampPhotoCameraPosition } from './photoMode';
import {
  GarageStore,
  computeUpgradeMultipliers,
  getUpgradeCost,
  sanitizeSaveData,
} from './garage';
import {
  clampDirectorCameraY,
  computeTimeOfDayLighting,
  stepBigAirSlowMo,
} from './director';
import {
  GhostFrame,
  GhostStorage,
  decodeGhostRecord,
  encodeGhostRecord,
  sampleGhostAtTime,
} from './ghost';
import { buildProTelemetryFrame, classifyWheelSurface } from './telemetry';
import { REPLAY_CAPACITY, ReplayRingBuffer } from './replay';
import {
  DEFAULT_LIVERIES,
  LiveryStore,
  sanitizeLiveryData,
} from './liveries';
import {
  evaluateBridgeDeckAt,
  evaluateCustomRampAt,
  getBridgeSpanForChunk,
} from './props';
import { VEHICLES, VEHICLE_ORDER, VehicleId } from './types';
import {
  DEFAULT_PRO_TUNE,
  NEUTRAL_TUNE_MULTIPLIERS,
  PRO_TUNES_STORAGE_KEY,
  TUNE_PRESETS,
  TuneStore,
  computeDynoMetrics,
  decodeTuneCode,
  detectMatchingPresetId,
  encodeTuneCode,
  evaluateDropTestDisplacement,
  getPresetTune,
  resolveProTuneMultipliers,
  sanitizeProTune,
} from './tuningDyno';
import {
  NEUTRAL_DAMAGE_MODIFIERS,
  VehicleDamageModel,
  sanitizeDamageModel,
} from './damage';
import { createDefaultPostFxConfig, stepChromaticImpulse } from './postfx';
import { WearSimulator } from './vehicleWear';
import { ComboEngine } from './combos';
import {
  ACHIEVEMENT_DEFS,
  ChallengeStore,
  TOAST_DURATION_SEC,
  computeMedalForTime,
  sanitizeChallengeSave,
} from './challenges';
import {
  resolveDrivingKeyAction,
  sanitizeUserPrefs,
} from './diagnostics';
import {
  analyzeBenchmarkMetrics,
  recommendAutoTuneSettings,
} from './benchmark';
import {
  computePackGridPlacement,
  computeSameLaneTrafficContext,
  evaluateSlipstreamCandidate,
  pickRivalVehicles,
  sanitizePackConfig,
} from './rivals';
import {
  STANDARD_AUTOPLAY_SCENARIOS,
  runAutoplayAuditSuite,
  runCustomTrackAutoplayTest,
} from './autoplayAudit';
import {
  DEFAULT_HAZARD_CONFIG,
  computeDynamicWeatherState,
  normalizeWeatherMode,
  sanitizeHazardConfig,
} from './dynamicWeather';
import {
  evaluateGeyserPhaseAtTime,
  getBlackIceZonesForChunk,
  getGeyserVentForChunk,
  getRockslideZoneForChunk,
  isCollapsingBridgeChunk,
  shouldChunkHaveRockslide,
  shouldDelayBridgeCollapseForTrailingCar,
} from './hazards';
import {
  BUILT_IN_SHOWCASE_TRACKS,
  COMPILE_STEP_M,
  CustomTrackStore,
  MAX_SAVED_CUSTOM_TRACKS,
  MIN_NODE_SPACING_X,
  START_PAD_LOCK_X,
  clampBlueprintNodes,
  classifySlopeDeg,
  cloneTrackBlueprint,
  compileCustomTrack,
  computeClampedTangents,
  createBlankTrackBlueprint,
  decodeTrackBlueprint,
  encodeTrackBlueprint,
  evaluateClampedCatmullRom,
  sampleCompiledTrackHeight,
  validateCustomTrack,
} from './trackSerializer';

test('terrain height curve starts flat at spawn and maintains driveable slopes', () => {
  assert.equal(terrainHeightAt(0), 0);
  assert.equal(terrainHeightAt(2), 0);

  let maxAbsSlope = 0;
  for (let x = 0; x <= 1200; x += 0.5) {
    const h = terrainHeightAt(x);
    assert.ok(Number.isFinite(h), `Height finite at x=${x}`);
    const s = Math.abs(terrainSlopeAt(x));
    if (s > maxAbsSlope) maxAbsSlope = s;
  }
  assert.ok(maxAbsSlope < 1.15, `Max slope ${maxAbsSlope} should stay climbable`);
});

test('collectibles generate fuel canisters at predictable intervals and coin arcs', () => {
  const c0 = generateChunkCollectibles(0);
  const c3 = generateChunkCollectibles(3);
  assert.ok(c0.some((i) => i.type === 'coin'), 'Chunk 0 has coins');
  const fuelC3 = c3.find((i) => i.type === 'fuel');
  assert.ok(fuelC3, 'Chunk 3 (~168m) has a reachable fuel canister');
  assert.ok(fuelC3.x >= 3 * CHUNK_WIDTH && fuelC3.x <= 4 * CHUNK_WIDTH);
  assert.ok(fuelC3.y > terrainHeightAt(fuelC3.x));
});

test('vehicle settles safely at spawn without input for 3 seconds', () => {
  const phys = new VehiclePhysics('baja-truck');
  for (let i = 0; i < 120 * 3; i++) {
    phys.step({ throttle: 0, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.equal(phys.wrecked, false);
  assert.equal(phys.gameOverReason, null);
  assert.ok(phys.groundedCount >= 2, 'Both axles settle on ground');
  assert.ok(Math.abs(phys.angle) < 0.2, 'Chassis remains level at rest');
});

test('6x6 crawler initializes 3 independent axles and climbs with throttle', () => {
  const phys = new VehiclePhysics('armored-6x6');
  assert.equal(phys.wheels.length, 3);
  for (let i = 0; i < 120 * 4; i++) {
    phys.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.ok(phys.distance > 25, `Crawler drove ${phys.distance.toFixed(1)}m`);
  assert.ok(phys.fuel < phys.spec.fuelCapacity, 'Fuel burned under throttle');
});

test('collectible pickup awards coins and refills fuel', () => {
  const phys = new VehiclePhysics('rally-buggy');
  phys.fuel = 40;
  const items = [
    { id: 1, type: 'coin' as const, x: phys.x + 0.5, y: phys.y, collected: false },
    { id: 2, type: 'fuel' as const, x: phys.x + 0.8, y: phys.y, collected: false },
  ];
  const ev = phys.step({ throttle: 0.5, brake: 0, lean: 0 }, items, FIXED_DT);
  assert.equal(ev.collectedCoins, 1);
  assert.equal(ev.collectedFuel, 1);
  assert.equal(phys.coins, 25);
  assert.equal(phys.fuel, phys.spec.fuelCapacity);
});

test('predictive autoplay AI navigates 30 seconds of hills and activates air/fuel/recovery states', () => {
  const phys = new VehiclePhysics('baja-truck');
  const ai = new PredictiveAutoplay();
  const seenStates = new Set<string>();
  const collectibles = [
    ...generateChunkCollectibles(0),
    ...generateChunkCollectibles(1),
    ...generateChunkCollectibles(2),
    ...generateChunkCollectibles(3),
    ...generateChunkCollectibles(4),
  ];

  for (let i = 0; i < 120 * 30; i++) {
    const out = ai.compute(phys, collectibles, FIXED_DT);
    seenStates.add(out.stateLabel);
    phys.step(out.input, collectibles, FIXED_DT);
    if (phys.wrecked) break;
  }

  assert.equal(phys.wrecked, false, 'Autoplay should survive 30s without flipping');
  assert.ok(phys.distance > 180, `Autoplay covered ${phys.distance.toFixed(1)}m in 30s`);
  assert.ok(seenStates.size >= 2, `Autoplay engaged multiple AI states: ${[...seenStates].join(', ')}`);

  // Verify AIR ALIGN triggers when airborne
  const airPhys = new VehiclePhysics('rally-buggy');
  airPhys.y = terrainHeightAt(40) + 6;
  airPhys.x = 40;
  airPhys.vx = 16;
  airPhys.vy = 2;
  airPhys.angle = 0.85;
  airPhys.groundedCount = 0;
  airPhys.groundedWheelCount = 0;
  const airAi = new PredictiveAutoplay();
  const airOut = airAi.compute(airPhys, [], FIXED_DT);
  assert.equal(airOut.stateLabel, 'AIR ALIGN');
  assert.ok(airOut.input.lean < 0, 'AI applies nose-down torque to level pitch');

  // Verify FUEL TARGET triggers when fuel < 55% near fuel canister
  const fuelPhys = new VehiclePhysics('baja-truck');
  fuelPhys.x = 150;
  fuelPhys.vx = 18;
  fuelPhys.fuel = 35;
  fuelPhys.groundedCount = 2;
  fuelPhys.groundedWheelCount = 2;
  const fuelAi = new PredictiveAutoplay();
  const fuelOut = fuelAi.compute(
    fuelPhys,
    [{ id: 999, type: 'fuel', x: 165, y: terrainHeightAt(165) + 1, collected: false }],
    FIXED_DT
  );
  assert.equal(fuelOut.stateLabel, 'FUEL TARGET');
});

test('autoplay detects hill stall over 2.5s window and triggers escalating RUN-UP BACKUP -> FULL SEND', () => {
  const phys = new VehiclePhysics('baja-truck');
  const ai = new PredictiveAutoplay();
  phys.x = 65;
  phys.y = terrainHeightAt(65) + 0.85;
  phys.vx = 0.2;
  phys.groundedCount = 2;
  phys.groundedWheelCount = 2;
  phys.totalWheelCount = 2;

  // Simulate 2.6s of stalled condition at same X
  let seenBackup = false;
  let backupLabel = '';
  for (let i = 0; i < Math.round(120 * 2.7); i++) {
    const out = ai.compute(phys, [], FIXED_DT);
    if (out.mode === 'RUNUP_BACKUP') {
      seenBackup = true;
      backupLabel = out.stateLabel;
      break;
    }
  }
  assert.equal(seenBackup, true, 'AI enters RUNUP_BACKUP after 2.5s stall');
  assert.equal(backupLabel, 'RUN-UP BACKUP (1/3)');
  assert.equal(ai.hillRetryCount, 1);

  // Now simulate reversing 13m smoothly in physics -> should transition to RUNUP_CHARGE (FULL SEND)
  let seenCharge = false;
  for (let i = 0; i < 120 * 3; i++) {
    const out = ai.compute(phys, [], FIXED_DT);
    phys.step(out.input, [], FIXED_DT);
    if (out.mode === 'RUNUP_CHARGE') {
      seenCharge = true;
      assert.equal(out.stateLabel, 'FULL SEND');
      assert.equal(out.input.throttle, 1.0);
      break;
    }
  }
  assert.equal(seenCharge, true, 'AI transitions from RUNUP_BACKUP into RUNUP_CHARGE');
});

test('physics and autoplay recover cleanly from front nose-stand and rear tail-stand', () => {
  for (const startAngle of [-1.52, 1.52]) {
    const phys = new VehiclePhysics('baja-truck');
    const ai = new PredictiveAutoplay();
    phys.x = 2;
    phys.y = terrainHeightAt(2) + 2.15;
    phys.angle = startAngle;
    phys.relativePitch = startAngle;
    phys.vx = 0;
    phys.vy = 0;
    phys.groundedWheelCount = 0;

    let enteredTipRecovery = false;
    let recoveredToWheels = false;
    for (let i = 0; i < 120 * 4; i++) {
      const out = ai.compute(phys, [], FIXED_DT);
      if (out.mode === 'TIP_RECOVERY') enteredTipRecovery = true;
      phys.step(out.input, [], FIXED_DT);
      if (
        enteredTipRecovery &&
        phys.groundedWheelCount === phys.totalWheelCount &&
        Math.abs(phys.relativePitch) < 0.45
      ) {
        recoveredToWheels = true;
        break;
      }
    }

    assert.equal(enteredTipRecovery, true, `Entered TIP_RECOVERY for startAngle=${startAngle}`);
    assert.equal(recoveredToWheels, true, `Recovered onto wheels from startAngle=${startAngle}`);
    assert.equal(phys.wrecked, false, 'Did not get permanently stuck or wrecked');
  }

  // Verify hard anti-freeze failsafe triggers clean wreck if pinned > 3.5s without moving
  const pinnedPhys = new VehiclePhysics('rally-buggy');
  const pinnedAi = new PredictiveAutoplay();
  pinnedPhys.x = 10;
  pinnedPhys.y = terrainHeightAt(10) + 1.0;
  pinnedPhys.relativePitch = 1.45;
  pinnedPhys.isTippedOnEnd = true;
  pinnedPhys.groundedWheelCount = 0;
  pinnedPhys.totalWheelCount = 2;

  for (let i = 0; i < 120 * 4.2; i++) {
    pinnedAi.compute(pinnedPhys, [], FIXED_DT);
    if (pinnedPhys.wrecked) break;
  }
  assert.equal(pinnedPhys.wrecked, true, 'Hard anti-freeze failsafe triggers wreck after >3.5s');
  assert.equal(pinnedPhys.gameOverReason, 'wreck');
});

test('3D tire track placement aligns to slope normal above road crown with zero Z-fighting', () => {
  const x = 42;
  const zLane = 0.98;
  const roadY = roadSurfaceY(x, zLane);
  const slope = terrainSlopeAt(x);
  const stamp = computeTrackStampPlacement(x, zLane, roadY, slope);

  assert.ok(roadY >= terrainHeightAt(x), 'Road crown offset lifts inner lane cleanly');
  assert.ok(stamp.y > roadY, 'Track quad stays offset along normal above road crown');
  assert.equal(stamp.z, zLane);
  assert.ok(Math.abs(stamp.rotZ - Math.atan(slope)) < 1e-6);
});

test('wet surface patches appear in gentler valley sections and detect tire contact', () => {
  const spans = [...getWetPatchSpansForChunk(0), ...getWetPatchSpansForChunk(1)];
  assert.ok(spans.length >= 1, 'Chunks generate deterministic valley wet patches');
  const first = spans[0];
  assert.ok(Math.abs(terrainSlopeAt(first.centerX)) < 0.26, 'Patches sit on gentler slopes');
  assert.ok(isPointOnWetPatch(first.centerX, first.centerZ, spans) > 0.9, 'Center registers wet');
  assert.equal(isPointOnWetPatch(first.centerX + first.halfLen + 2, 0, [first]), 0, 'Point outside patch is dry');
});

test('photo mode camera height clamp prevents clipping below terrain mesh', () => {
  const gy = terrainHeightAt(25);
  assert.ok(clampPhotoCameraPosition(25, gy - 2.0, 0, gy) >= gy + 0.65);
  assert.equal(clampPhotoCameraPosition(25, gy + 4.0, 0, gy), gy + 4.0);
});

test('garage store handles corrupt fallback, upgrade purchases, multiplier scaling, and reset', () => {
  const sanitized = sanitizeSaveData(
    { coins: -50, selectedVehicle: 'invalid', upgrades: { 'baja-truck': { engine: 99 } } },
    240
  );
  assert.equal(sanitized.selectedVehicle, 'baja-truck');
  assert.equal(sanitized.bestByBiome.alpine, 240);
  assert.equal(sanitized.upgrades['baja-truck'].engine, 5);
  assert.ok(sanitized.coins >= 150);

  const store = new GarageStore(sanitizeSaveData(null));
  const initialCoins = store.getCoins();
  const engineCost = getUpgradeCost('engine', 1);
  assert.ok(engineCost !== null && initialCoins >= engineCost);

  const purchase = store.purchaseUpgrade('baja-truck', 'engine');
  assert.equal(purchase.ok, true);
  assert.equal(purchase.newLevel, 2);
  assert.equal(store.getCoins(), initialCoins - engineCost);

  const multLv1 = computeUpgradeMultipliers({ engine: 1, suspension: 1, tires: 1, turbo: 1 });
  const multLv2 = store.getMultipliers('baja-truck');
  assert.ok(multLv2.torqueMult > multLv1.torqueMult);
  assert.ok(multLv2.maxSpeedMult > multLv1.maxSpeedMult);

  store.resetSave();
  assert.equal(store.getVehicleUpgrades('baja-truck').engine, 1);
  assert.equal(store.getCoins(), initialCoins);
});

test('nitro boost increases speed, drains gauge, and autoplay engages nitro in RUNUP_CHARGE', () => {
  const basePhys = new VehiclePhysics('baja-truck');
  const nitroPhys = new VehiclePhysics('baja-truck');
  for (let i = 0; i < 120 * 2; i++) {
    basePhys.step({ throttle: 1, brake: 0, lean: 0, nitro: false }, [], FIXED_DT);
    nitroPhys.step({ throttle: 1, brake: 0, lean: 0, nitro: true }, [], FIXED_DT);
  }
  assert.ok(nitroPhys.vx > basePhys.vx + 2.5, `Nitro speed ${nitroPhys.vx.toFixed(1)} > base ${basePhys.vx.toFixed(1)}`);
  assert.ok(nitroPhys.getNitroNorm() < basePhys.getNitroNorm(), 'Nitro gauge drains while boosting');

  // Autoplay enters RUNUP_BACKUP then transitions to RUNUP_CHARGE and fires Nitro when nitro > 30%
  const aiPhys = new VehiclePhysics('baja-truck');
  const ai = new PredictiveAutoplay();
  aiPhys.x = 65;
  aiPhys.y = terrainHeightAt(65) + 0.85;
  aiPhys.vx = 0.2;
  aiPhys.groundedCount = 2;
  aiPhys.groundedWheelCount = 2;
  aiPhys.totalWheelCount = 2;
  aiPhys.nitro = aiPhys.nitroCapacity * 0.8;

  for (let i = 0; i < Math.round(120 * 2.7); i++) {
    const out = ai.compute(aiPhys, [], FIXED_DT);
    if (out.mode === 'RUNUP_BACKUP') break;
  }

  let engagedNitroOnCharge = false;
  for (let i = 0; i < 120 * 3.2; i++) {
    const out = ai.compute(aiPhys, [], FIXED_DT);
    aiPhys.step(out.input, [], FIXED_DT);
    if (out.mode === 'RUNUP_CHARGE' && out.input.nitro) {
      engagedNitroOnCharge = true;
      break;
    }
  }
  assert.equal(engagedNitroOnCharge, true, 'Autoplay activates Nitro during RUNUP_CHARGE');
});

test('time-of-day cycle, big-air slow-mo, and director camera clamp behave deterministically', () => {
  const golden = computeTimeOfDayLighting('alpine', 'golden', 0);
  const twilight = computeTimeOfDayLighting('alpine', 'twilight', 0);
  const midnight = computeTimeOfDayLighting('aurora', 'midnight', 0);

  assert.equal(golden.label, 'Golden Hour');
  assert.equal(twilight.label, 'Twilight');
  assert.equal(midnight.label, 'Midnight');
  assert.ok(midnight.nightFactor > twilight.nightFactor);
  assert.ok(twilight.nightFactor > golden.nightFactor);
  assert.ok(midnight.auroraStrength > 0.7);

  let slowMo = { active: false, timer: 0, cooldown: 0, timeScale: 1.0 };
  for (let i = 0; i < 20; i++) {
    slowMo = stepBigAirSlowMo(slowMo, true, 6.0, 18.0, 3.0, 0, 1 / 60);
  }
  assert.equal(slowMo.active, true, 'Big-Air Slow-Mo activates at high altitude/speed');
  assert.ok(slowMo.timeScale < 0.7, `Slow-Mo timeScale eases down (${slowMo.timeScale.toFixed(2)})`);

  for (let i = 0; i < 90; i++) {
    slowMo = stepBigAirSlowMo(slowMo, true, 6.0, 18.0, 1.0, 0, 1 / 60);
  }
  assert.equal(slowMo.active, false, 'Big-Air Slow-Mo caps after 0.9s');
  assert.ok(slowMo.timeScale > 0.95, `Slow-Mo recovers smoothly back toward 1.0 (${slowMo.timeScale.toFixed(2)})`);

  const groundY = terrainHeightAt(30);
  assert.ok(clampDirectorCameraY(groundY - 1.5, groundY, 5.0) >= groundY + 0.95);
});

test('ghost storage enforces 50m threshold, record overwrite, quota pruning, and shortest-arc interpolation', () => {
  const mem = new Map<string, string>();
  let throwNextSet = false;
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (throwNextSet) {
        throwNextSet = false;
        throw new Error('QuotaExceededError');
      }
      mem.set(k, v);
    },
  };

  const frames: GhostFrame[] = [
    { t: 0, x: 0, y: 1, rot: 3.1, wheelOffsets: [0.1, 0.2], wheelSpin: 0, boost: false },
    { t: 0.05, x: 10, y: 2, rot: -3.1, wheelOffsets: [0.3, 0.4], wheelSpin: 1.5, boost: true },
  ];

  const gs = new GhostStorage(mockStorage);
  assert.equal(gs.maybeSaveRun('alpine', 'baja-truck', 42, frames), false, 'Rejects run under 50m');
  assert.equal(gs.maybeSaveRun('alpine', 'baja-truck', 88, frames), true, 'Saves run >= 50m');
  assert.equal(gs.maybeSaveRun('alpine', 'baja-truck', 75, frames), false, 'Does not overwrite better record');
  assert.equal(gs.maybeSaveRun('alpine', 'baja-truck', 120, frames), true, 'Overwrites with new personal best');

  // Verify QuotaExceededError prunes oldest biome and preserves newly saved biome
  gs.maybeSaveRun('volcanic', 'rally-buggy', 95, frames);
  const alpineRec = gs.getGhost('alpine');
  if (alpineRec) alpineRec.savedAt = 1000;
  const volcRec = gs.getGhost('volcanic');
  if (volcRec) volcRec.savedAt = 2000;

  throwNextSet = true;
  assert.equal(gs.maybeSaveRun('aurora', 'armored-6x6', 140, frames), true);
  assert.equal(gs.getGhost('alpine'), null, 'Oldest biome pruned on quota error');
  assert.ok(gs.getGhost('aurora') !== null, 'Newly saved biome preserved');

  // Verify compact encode/decode round-trip
  const decoded = decodeGhostRecord(encodeGhostRecord(gs.getGhost('aurora')!));
  assert.ok(decoded !== null);
  assert.equal(decoded.bestDistance, 140);
  assert.ok(Math.abs(decoded.frames[1].x - 10) < 0.02);

  // Verify shortest-arc interpolation across +-PI wraparound & post-finish fade
  const sampledMid = sampleGhostAtTime(frames, 0.025);
  assert.ok(sampledMid !== null);
  assert.ok(Math.abs(sampledMid.frame.x - 5) < 1e-6);
  assert.ok(Math.abs(Math.abs(sampledMid.frame.rot) - Math.PI) < 0.06, 'Wraps cleanly across PI instead of spinning 360deg');
  assert.ok(Math.abs(sampledMid.frame.wheelOffsets[0] - 0.2) < 1e-6);

  const sampledOver = sampleGhostAtTime(frames, 0.6);
  assert.ok(sampledOver !== null && sampledOver.finished);
  assert.ok(sampledOver.fadeAlpha < 1 && sampledOver.fadeAlpha > 0);
});

test('pro telemetry builds 2-axle and 3-axle snapshots with surface tags and 8 look-ahead samples', () => {
  const ai = new PredictiveAutoplay();

  const trophyPhys = new VehiclePhysics('baja-truck');
  trophyPhys.step({ throttle: 1, brake: 0, lean: 0, nitro: true }, [], FIXED_DT);
  const fuelNear = [{ id: 1, type: 'fuel' as const, x: trophyPhys.x + 14, y: 2, collected: false }];
  const trophyFrame = buildProTelemetryFrame(
    trophyPhys,
    ai,
    'FULL SEND',
    'alpine',
    true,
    fuelNear
  );
  assert.equal(trophyFrame.axles.length, 2);
  assert.equal(trophyFrame.lookAhead.length, 8);
  assert.equal(trophyFrame.upcomingFuels.length, 1);
  assert.equal(trophyFrame.aiState, 'FULL SEND');

  const crawlerPhys = new VehiclePhysics('armored-6x6');
  const crawlerFrame = buildProTelemetryFrame(crawlerPhys, ai, 'MANUAL', 'aurora', true, []);
  assert.equal(crawlerFrame.axles.length, 3);
  assert.deepEqual(
    crawlerFrame.axles.map((a) => a.id),
    ['REAR', 'MID', 'FRONT']
  );

  // Surface classification checks
  assert.equal(classifyWheelSurface(false, 10, 'alpine', true), 'AIR');
  assert.equal(classifyWheelSurface(true, 10, 'alpine', false), 'DRY');
  const spans = [...getWetPatchSpansForChunk(0), ...getWetPatchSpansForChunk(1)];
  if (spans.length > 0) {
    assert.equal(classifyWheelSurface(true, spans[0].centerX, 'alpine', true), 'WET');
    assert.equal(classifyWheelSurface(true, spans[0].centerX, 'aurora', true), 'ICE');
  }
});

test('replay ring buffer clamps early runs, wraps at 600 frames, and interpolates sub-frames', () => {
  const buf = new ReplayRingBuffer();

  // Record ~3.5 seconds (210 frames at 60 Hz)
  for (let i = 0; i < 210; i++) {
    const t = i / 60;
    buf.recordStep(1 / 60, (slot) => {
      slot.t = t;
      slot.chassisX = i * 0.25;
      slot.chassisY = 1.5;
      slot.chassisRot = i === 0 ? 3.1 : -3.1;
      slot.wheelOffsets[0] = i * 0.001;
    });
  }
  assert.equal(buf.count, 210);
  assert.ok(Math.abs(buf.getMinOffsetSec() - -(209 / 60)) < 0.02, 'Early-run min offset tracks ~3.5s');

  const out = { ...buf['frames'][0], wheelOffsets: [0, 0, 0] as [number, number, number], wheelSpins: [0, 0, 0] as [number, number, number], wheelGrounded: [true, true, false] as [boolean, boolean, boolean], ghostWheelOffsets: [0, 0, 0] as [number, number, number] };
  buf.sampleAtOffset(-9.5, out);
  assert.ok(Math.abs(out.chassisX - 0) < 1e-4, 'Clamps scrub earlier than earliest frame cleanly');

  // Sub-frame interpolation halfway between last 2 frames (-1/120s)
  buf.sampleAtOffset(-(1 / 120), out);
  const expectedMidX = (208 * 0.25 + 209 * 0.25) * 0.5;
  assert.ok(Math.abs(out.chassisX - expectedMidX) < 0.02, 'Interpolates smoothly between adjacent 60Hz frames');

  // Push past 600-frame capacity to verify wraparound keeps latest 600 frames
  for (let i = 210; i < 660; i++) {
    buf.recordStep(1 / 60, (slot) => {
      slot.t = i / 60;
      slot.chassisX = i;
    });
  }
  assert.equal(buf.count, REPLAY_CAPACITY);
  buf.sampleAtOffset(buf.getMinOffsetSec(), out);
  assert.ok(Math.abs(out.chassisX - 15) < 0.5, 'Oldest retained frame after 660 pushes is index 60 (60 * 0.25 = 15)');
  buf.sampleAtOffset(0, out);
  assert.ok(Math.abs(out.chassisX - 659) < 0.5, 'Latest retained frame is 659');
});

test('lossless save migration maps glacial->aurora and trophy/buggy/crawler->new canonical IDs', () => {
  const migratedSave = sanitizeSaveData({
    coins: 900,
    selectedVehicle: 'crawler',
    bestByBiome: { alpine: 120, volcanic: 200, glacial: 345 },
    upgrades: {
      trophy: { engine: 3, suspension: 2, tires: 4, turbo: 1 },
      buggy: { engine: 4, suspension: 3, tires: 2, turbo: 5 },
      crawler: { engine: 5, suspension: 4, tires: 3, turbo: 2 },
    },
  });
  assert.equal(migratedSave.selectedVehicle, 'armored-6x6');
  assert.equal(migratedSave.bestByBiome.aurora, 345);
  assert.equal(migratedSave.bestByBiome['cyber-canyon'], 0);
  assert.equal(migratedSave.bestByBiome.monsoon, 0);
  assert.equal(migratedSave.upgrades['baja-truck'].engine, 3);
  assert.equal(migratedSave.upgrades['rally-buggy'].turbo, 5);
  assert.equal(migratedSave.upgrades['armored-6x6'].engine, 5);

  const rawLegacyGhost = {
    b: 'glacial',
    v: 'buggy',
    d: 310,
    dur: 15,
    s: 123456,
    wc: 2,
    q: [
      0, 0, 100, 0, 0, 0, 0, 0,
      5, 500, 120, 20, 100, 0, 10, 10,
    ],
  };
  const decodedLegacyGhost = decodeGhostRecord(rawLegacyGhost);
  assert.ok(decodedLegacyGhost !== null);
  assert.equal(decodedLegacyGhost.biomeId, 'aurora');
  assert.equal(decodedLegacyGhost.vehicleId, 'rally-buggy');
});

test('LiveryStore sanitizes invalid fields, updates liveries, and resets per vehicle', () => {
  const sanitized = sanitizeLiveryData({
    vehicles: {
      'cyber-rover': {
        bodyColor: 'not-a-hex',
        paintFinish: 'invalid-finish',
        rimFinish: 'neon-trim',
        headlightTint: 'neon-violet',
        underglowEnabled: true,
        underglowColor: '#c084fc',
      },
    },
  });
  assert.equal(sanitized.vehicles['cyber-rover'].bodyColor, DEFAULT_LIVERIES['cyber-rover'].bodyColor);
  assert.equal(sanitized.vehicles['cyber-rover'].paintFinish, DEFAULT_LIVERIES['cyber-rover'].paintFinish);
  assert.equal(sanitized.vehicles['cyber-rover'].rimFinish, 'neon-trim');
  assert.equal(sanitized.vehicles['cyber-rover'].headlightTint, 'neon-violet');

  const store = new LiveryStore();
  store.updateLivery('cyber-rover', {
    bodyColor: '#10b981',
    paintFinish: 'anodized-chrome',
    underglowEnabled: true,
    underglowColor: '#22d3ee',
  });
  const updated = store.getLivery('cyber-rover');
  assert.equal(updated.bodyColor, '#10b981');
  assert.equal(updated.paintFinish, 'anodized-chrome');

  const reset = store.resetVehicleLivery('cyber-rover');
  assert.deepEqual(reset, DEFAULT_LIVERIES['cyber-rover']);
});

test('cyber-canyon and monsoon time-of-day lighting and bridge deck math behave deterministically', () => {
  const cyber = computeTimeOfDayLighting('cyber-canyon', 'twilight', 0);
  const monsoon = computeTimeOfDayLighting('monsoon', 'dawn', 0);
  assert.ok(cyber.nightFactor > 0.35);
  assert.ok(monsoon.fogDensity > 0);

  let foundBridge = null;
  for (let c = 1; c < 12; c++) {
    const span = getBridgeSpanForChunk(c);
    if (span) {
      foundBridge = span;
      break;
    }
  }
  assert.ok(foundBridge !== null, 'Deterministic bridge span spawns in mild chunk');
  const midX = (foundBridge.startX + foundBridge.endX) * 0.5;
  const evalMid = evaluateBridgeDeckAt(foundBridge, midX);
  assert.equal(evalMid.onBridge, true);
  assert.ok(evalMid.deckY > terrainHeightAt(midX));
});

test('cyber-rover EV torque, sand-rail twin-turbo heat, and all 5 vehicles survive 25s autoplay', () => {
  // EV delivers stronger immediate launch velocity in first 0.6s than combustion rally-buggy
  const evPhys = new VehiclePhysics('cyber-rover');
  for (let i = 0; i < 72; i++) {
    evPhys.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.ok(evPhys.vx > 6.5, `EV launches hard (${evPhys.vx.toFixed(1)} m/s in 0.6s)`);

  // Twin-turbo Sand Rail spools turboHeat under sustained throttle + nitro
  const railPhys = new VehiclePhysics('sand-rail');
  for (let i = 0; i < 120 * 2.5; i++) {
    railPhys.step({ throttle: 1, brake: 0, lean: 0, nitro: true }, [], FIXED_DT);
  }
  assert.ok(railPhys.turboHeat > 0.35, `Sand Rail turboHeat builds (${railPhys.turboHeat.toFixed(2)})`);
  assert.ok(railPhys.turboBoostLevel > 0.4, 'Twin turbo spools cleanly');

  // Verify all 5 vehicles survive 25s of Autoplay hills without backflipping or getting stuck
  const allVehicles: VehicleId[] = [
    'baja-truck',
    'rally-buggy',
    'armored-6x6',
    'cyber-rover',
    'sand-rail',
  ];
  const collectibles = [
    ...generateChunkCollectibles(0),
    ...generateChunkCollectibles(1),
    ...generateChunkCollectibles(2),
    ...generateChunkCollectibles(3),
    ...generateChunkCollectibles(4),
  ];

  for (const vid of allVehicles) {
    const phys = new VehiclePhysics(vid);
    const ai = new PredictiveAutoplay();
    for (let i = 0; i < 120 * 25; i++) {
      const out = ai.compute(phys, collectibles, FIXED_DT);
      phys.step(out.input, collectibles, FIXED_DT);
      if (phys.wrecked) break;
    }
    assert.equal(phys.wrecked, false, `${vid} should survive 25s autoplay without wrecking`);
    assert.ok(phys.distance > 120, `${vid} drove ${phys.distance.toFixed(1)}m in 25s`);
  }
});

test('pro telemetry and ghost roundtrip work for cyber-rover/sand-rail and cyber-canyon/monsoon', () => {
  const ai = new PredictiveAutoplay();
  const railPhys = new VehiclePhysics('sand-rail');
  railPhys.step({ throttle: 1, brake: 0, lean: 0, nitro: true }, [], FIXED_DT);
  const frame = buildProTelemetryFrame(railPhys, ai, 'BRIDGE CROSS', 'monsoon', true, []);
  assert.equal(frame.axles.length, 2);
  assert.equal(frame.aiState, 'BRIDGE CROSS');

  const mem = new Map<string, string>();
  const gs = new GhostStorage({
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, v),
  });
  const ghostFrames: GhostFrame[] = [
    { t: 0, x: 0, y: 1, rot: 0, wheelOffsets: [0.1, 0.2], wheelSpin: 0, boost: false },
    { t: 0.05, x: 8, y: 1.5, rot: 0.15, wheelOffsets: [0.2, 0.3], wheelSpin: 2.0, boost: true },
  ];
  assert.equal(gs.maybeSaveRun('cyber-canyon', 'cyber-rover', 180, ghostFrames), true);
  assert.equal(gs.maybeSaveRun('monsoon', 'sand-rail', 210, ghostFrames), true);
  assert.equal(gs.getGhost('cyber-canyon')?.vehicleId, 'cyber-rover');
  assert.equal(gs.getGhost('monsoon')?.vehicleId, 'sand-rail');
});

test('seeded PRNG determinism, normalizeSeedCode, and Eco-Fuel fuel spacing work cleanly', () => {
  assert.equal(normalizeSeedCode('apex2026'), 'APEX-2026');
  assert.equal(normalizeSeedCode('rdge2026'), 'RDGE-2026');
  assert.equal(normalizeSeedCode(''), DEFAULT_SEED_CODE);

  setActiveTerrainSeed('RIDGE-2026');
  const hA1 = terrainHeightAt(140);
  const cA1 = generateChunkCollectibles(2, 1.0);
  const hA2 = terrainHeightAt(140);
  assert.equal(hA1, hA2, 'Same seed produces bit-identical height');

  setActiveTerrainSeed('MOUNTAIN-77');
  const hB = terrainHeightAt(140);
  assert.notEqual(hA1, hB, 'Different seeds produce distinct elevation profiles');

  // Verify Eco-Fuel spacing reduces fuel density vs standard spacing
  let stdFuels = 0;
  let ecoFuels = 0;
  for (let c = 1; c < 12; c++) {
    stdFuels += generateChunkCollectibles(c, 1.0).filter((x) => x.type === 'fuel').length;
    ecoFuels += generateChunkCollectibles(c, 1.35).filter((x) => x.type === 'fuel').length;
  }
  assert.ok(ecoFuels < stdFuels, `Eco fuel count (${ecoFuels}) < standard (${stdFuels})`);

  // Restore default seed for deterministic state
  setActiveTerrainSeed(DEFAULT_SEED_CODE);
  assert.equal(getActiveTerrainSeedCode(), DEFAULT_SEED_CODE);
  void cA1;
});

test('PostFX chromatic impulse stays zero at rest, pulses on impact, and WearSimulator washes cleanly', () => {
  const cfg = createDefaultPostFxConfig('ultra');
  assert.equal(cfg.casEnabled, true);
  assert.equal(cfg.casStrength, 0.38);

  const state = { strength: 0, decayRate: 0.01 };
  assert.equal(stepChromaticImpulse(state, 1 / 60, false, 1.0), 0, 'Zero CA at rest');
  assert.ok(stepChromaticImpulse(state, 1 / 60, true, 1.0) > 0.001, 'Subtle CA floor during Nitro');

  state.strength = 0.003;
  state.decayRate = 0.003 / 0.25;
  stepChromaticImpulse(state, 0.26, false, 1.0);
  assert.equal(state.strength, 0, 'Impulse decays cleanly back to 0');

  // WearSimulator accumulation, puddle rinse, and 0.8s wash
  const wear = new WearSimulator('monsoon');
  for (let i = 0; i < 120; i++) {
    wear.step(0.1, 18, 0.45, 2, 0);
  }
  const builtWear = wear.wearLevel;
  assert.ok(builtWear > 0.25, `Wear accumulated (${builtWear.toFixed(2)})`);

  const rinse = wear.step(0.05, 14, 0.2, 2, 0.8);
  assert.equal(rinse.justRinsedPuddle, true);
  assert.ok(rinse.wearLevel < builtWear, 'Puddle entry rinses off surface dirt');
  assert.ok(rinse.wetnessLevel > 0.1, 'Puddle raises glossy wetness');

  assert.equal(wear.triggerWash(), true);
  for (let i = 0; i < 10; i++) {
    wear.step(0.1, 0, 0, 0, 0);
  }
  assert.equal(wear.wearLevel, 0, '0.8s Garage wash clears all mud');
});

test('ComboEngine chains all 7 stunts, banks coins at 5.5s, and forfeits on wreck', () => {
  const combo = new ComboEngine();
  combo.triggerStunt('BIG_AIR', 1.0);
  combo.triggerStunt('FRONT_FLIP', 1.5);
  combo.triggerStunt('BACK_FLIP', 2.0);
  combo.triggerStunt('PERFECT_TOUCHDOWN', 2.5);
  combo.triggerStunt('BRIDGE_FLYER', 3.0);
  combo.triggerStunt('WRECKING_BALL', 3.5);
  const cc = combo.checkCloseCall(0.2, 0.92, 0, 2, false, 3.6);
  assert.equal(cc.triggered, false);
  const ccRecover = combo.checkCloseCall(0.05, 0.12, 2, 2, false, 4.0);
  assert.equal(ccRecover.triggered, true, 'CLOSE_CALL triggers when recovering upright after steep danger pitch');

  const st = combo.getState();
  assert.equal(st.active, true);
  assert.equal(st.multiplier, 5, 'Multiplier caps cleanly at x5');
  assert.equal(st.chainCount, 7);

  // Step 5.6s to trigger bank payout
  const banked = combo.step(5.6, false);
  assert.ok(banked !== null && banked.coinsAwarded > 300, 'Banks multiplied coins when window expires');
  assert.equal(combo.getState().active, false);

  // Wreck forfeits active combo
  combo.triggerStunt('BIG_AIR', 10.0);
  const shattered = combo.step(0.1, true);
  assert.equal(shattered, null);
  assert.equal(combo.getState().active, false);
  assert.equal(combo.getState().lastBankBanner, 'COMBO SHATTERED!');
});

test('ChallengeStore handles Sprint medals, Eco-Fuel, all 12 achievements, toasts, and corrupt save fallback', () => {
  const clean = sanitizeChallengeSave({
    seedCode: 'bad!@#123',
    lastMode: 'bogus',
    visitedBiomes: ['alpine', 'fake-biome', 'monsoon'],
    totalPropsShattered: -9,
  });
  assert.equal(clean.lastMode, 'endless');
  assert.deepEqual(clean.visitedBiomes, ['alpine', 'monsoon']);
  assert.equal(clean.totalPropsShattered, 0);

  assert.equal(computeMedalForTime('alpine', 43), 'platinum');
  assert.equal(computeMedalForTime('alpine', 50), 'gold');
  assert.equal(computeMedalForTime('alpine', 65), 'silver');
  assert.equal(computeMedalForTime('alpine', 80), 'bronze');

  const store = new ChallengeStore();
  store.data = sanitizeChallengeSave(null);

  store.reportDistance(1600);
  store.reportAirTime(2.5);
  store.reportFlips(10);
  store.reportPerfectTouchdown();
  store.reportBridgeCrossed();
  store.reportBridgeCrossed();
  store.reportBridgeCrossed();
  store.reportPropsShattered(15);
  store.recordSprintGate(1000, 44.2, 'alpine', 'baja-truck', 'APEX-2026');
  store.reportBiomeVisited('volcanic');
  store.reportBiomeVisited('aurora');
  store.reportBiomeVisited('cyber-canyon');
  store.reportBiomeVisited('monsoon');
  store.reportMaxedStat();
  store.reportPhotoCaptured();

  assert.equal(ACHIEVEMENT_DEFS.length, 12);
  assert.equal(store.getUnlockedCount(), 12, 'All 12 achievements unlock properly');
  assert.ok(store.getActiveToast() !== null, 'Toast banner queued sequentially');

  // Drain toast queue
  for (let i = 0; i < 15; i++) {
    store.stepToasts(TOAST_DURATION_SEC + 0.1);
  }
  assert.equal(store.getActiveToast(), null, 'Sequential toast queue drains cleanly');
});

test('resolveDrivingKeyAction enforces conflict-free keybinds and sanitize helpers clamp corrupt data', () => {
  assert.equal(resolveDrivingKeyAction('KeyA', 'a'), 'brake');
  assert.equal(resolveDrivingKeyAction('KeyS', 's'), 'brake');
  assert.equal(resolveDrivingKeyAction('ArrowLeft', 'ArrowLeft'), 'brake');
  assert.equal(resolveDrivingKeyAction('ArrowDown', 'ArrowDown'), 'brake');
  assert.equal(resolveDrivingKeyAction('KeyE', 'e'), 'autoplay-toggle');
  assert.equal(resolveDrivingKeyAction('Tab', 'Tab'), 'autoplay-toggle');
  assert.equal(resolveDrivingKeyAction('KeyQ', 'q'), 'lean-up');
  assert.equal(resolveDrivingKeyAction('Slash', '?'), 'controls');
  assert.equal(resolveDrivingKeyAction('Escape', 'Escape'), 'escape');

  const prefsNull = sanitizeUserPrefs(null);
  assert.equal(prefsNull.skipIntroScreen, false);
  assert.equal(prefsNull.showGpuMemory, false);
  assert.equal(prefsNull.aiPersonality, 'stunt-showman');

  const prefsBad = sanitizeUserPrefs({
    skipIntroScreen: true,
    showGpuMemory: 'yes',
    aiPersonality: 'reckless-ai',
  });
  assert.equal(prefsBad.skipIntroScreen, true);
  assert.equal(prefsBad.showGpuMemory, false);
  assert.equal(prefsBad.aiPersonality, 'stunt-showman');

  const prefsValid = sanitizeUserPrefs({
    skipIntroScreen: true,
    showGpuMemory: true,
    aiPersonality: 'speedrunner',
  });
  assert.equal(prefsValid.aiPersonality, 'speedrunner');
  assert.equal(prefsValid.showGpuMemory, true);

  const packBad = sanitizePackConfig({
    rivalCount: 99,
    collisionMode: 'ramming',
    pacingMode: 'rubberband',
    showRivalTags: 123,
  });
  assert.equal(packBad.rivalCount, 3);
  assert.equal(packBad.collisionMode, 'parallel-lanes');
  assert.equal(packBad.pacingMode, 'close-pack');
  assert.equal(packBad.showRivalTags, true);

  const packValid = sanitizePackConfig({
    rivalCount: 2,
    collisionMode: 'same-lane-contact',
    pacingMode: 'pure-sim',
    showRivalTags: false,
  });
  assert.equal(packValid.rivalCount, 2);
  assert.equal(packValid.collisionMode, 'same-lane-contact');
  assert.equal(packValid.pacingMode, 'pure-sim');
  assert.equal(packValid.showRivalTags, false);
});

test('benchmark analytics compute accurate percentiles, 120-pt sparkline, and auto-tune recommendations', () => {
  const samples = new Float32Array(1000);
  for (let i = 0; i < 985; i++) samples[i] = 16.0; // ~62.5 FPS
  for (let i = 985; i < 998; i++) samples[i] = 22.0; // ~45.45 FPS (1% low)
  for (let i = 998; i < 1000; i++) samples[i] = 35.0; // ~28.57 FPS (0.1% low)

  const report = analyzeBenchmarkMetrics(
    samples,
    1000,
    58,
    'BENCH-ULTRA',
    'Mock Discrete GPU',
    false,
    'ultra',
    1.5,
    1920,
    1080,
    140,
    250000
  );
  assert.equal(report.sparklineFps.length, 120);
  assert.ok(report.avgFps > 60 && report.avgFps < 64);
  assert.ok(report.onePercentLowFps >= 45 && report.onePercentLowFps <= 46);
  assert.ok(report.pointOnePercentLowFps >= 28 && report.pointOnePercentLowFps <= 29);

  const swRec = recommendAutoTuneSettings(65, 50, true, 'cinema', 2.0);
  assert.equal(swRec.recommendedPreset, 'high');
  assert.equal(swRec.recommendedScale, 1.0);

  const gpuFastRec = recommendAutoTuneSettings(110, 82, false, 'ultra', 1.0);
  assert.equal(gpuFastRec.recommendedPreset, 'cinema');
  assert.equal(gpuFastRec.recommendedScale, 1.5);
});

test('same-lane soft contact solver separates overlapping cars and enforces impulse cooldown', () => {
  const carA = new VehiclePhysics('baja-truck');
  const carB = new VehiclePhysics('rally-buggy');
  carA.x = 0;
  carA.y = terrainHeightAt(0) + 0.9;
  carA.vx = 18;
  carB.x = 3.45;
  carB.y = terrainHeightAt(3.45) + 0.9;
  carB.vx = 8;

  const cooldowns = new Map<string, number>();
  const first = solveSoftContactPair(carA, carB, 0, 1, cooldowns, FIXED_DT);
  assert.equal(first.collided, true);
  assert.ok(first.impulse > 0.35 && first.impulse <= 6.5);
  assert.ok(carB.x - carA.x > 3.45, 'Cars separate along normal');
  assert.ok(carA.vx < 18 && carB.vx > 8, 'Momentum exchanged cleanly');

  // Immediate next step inside 0.18s cooldown must not fire duplicate contact event
  carB.x = carA.x + 3.4;
  carA.vx = 16;
  carB.vx = 10;
  const second = solveSoftContactPair(carA, carB, 0, 1, cooldowns, FIXED_DT);
  assert.equal(second.collided, false);
});

test('pickRivalVehicles, slipstream cone, multi-load bridge sag, and AI personalities work cleanly', () => {
  const lineup = pickRivalVehicles('cyber-rover');
  assert.equal(lineup.length, 3);
  assert.equal(new Set(lineup).size, 3);
  assert.ok(!lineup.includes('cyber-rover'));

  const rivals = [
    { slot: 0, name: 'APEX-1', x: 52, y: 1.5, vx: 16, wrecked: false, invulnTimer: 0 },
    { slot: 1, name: 'VORTEX', x: 47, y: 1.5, vx: 15, wrecked: false, invulnTimer: 0 },
    { slot: 2, name: 'KODIAK', x: 48, y: 7.0, vx: 15, wrecked: false, invulnTimer: 0 },
  ];
  // 40m -> VORTEX at +7m inside [3.5..16] cone beats APEX-1 at +12m; KODIAK rejected by altitude delta > 2.4m
  const hit = evaluateSlipstreamCandidate(40, 1.5, 14, rivals);
  assert.equal(hit.active, true);
  assert.equal(hit.targetName, 'VORTEX');
  assert.equal(hit.distanceMeters, 7);

  // Player too slow (< 8 m/s) -> no slipstream
  const slowMiss = evaluateSlipstreamCandidate(40, 1.5, 5, rivals);
  assert.equal(slowMiss.active, false);

  // Multi-load bridge sag lowers deckY when vehicles occupy span
  let span = null;
  for (let c = 1; c < 10; c++) {
    span = getBridgeSpanForChunk(c);
    if (span) break;
  }
  assert.ok(span !== null);
  const midX = (span.startX + span.endX) * 0.5;
  const emptyDeck = evaluateBridgeDeckAt(span, midX, []);
  const loadedDeck = evaluateBridgeDeckAt(span, midX, [
    { x: midX - 1.5, weight: 1.4 },
    { x: midX + 1.0, weight: 1.8 },
  ]);
  assert.ok(loadedDeck.deckY < emptyDeck.deckY, 'Multi-car load sags bridge deck');

  // All 3 AI personalities compute finite controls and stunt-showman vs safe-explorer react to slipstream
  const physA = new VehiclePhysics('baja-truck');
  physA.x = 25;
  physA.vx = 18;
  physA.groundedCount = 2;
  physA.groundedWheelCount = 2;
  physA.totalWheelCount = 2;
  const aiStunt = new PredictiveAutoplay();
  const aiSafe = new PredictiveAutoplay();
  const aiSpeed = new PredictiveAutoplay();

  const outStunt = aiStunt.compute(physA, [], FIXED_DT, false, 'stunt-showman', {
    inSlipstream: true,
    slipstreamCharge: 0.9,
  });
  const outSafe = aiSafe.compute(physA, [], FIXED_DT, false, 'safe-explorer');
  const outSpeed = aiSpeed.compute(physA, [], FIXED_DT, false, 'speedrunner', {
    inSlipstream: true,
    slipstreamCharge: 0.9,
  });

  assert.equal(outStunt.stateLabel, 'SLIPSTREAM PASS');
  assert.equal(outSpeed.stateLabel, 'SLIPSTREAM PASS');
  assert.ok(Number.isFinite(outSafe.input.throttle));
  assert.ok(Number.isFinite(outStunt.input.lean));
});

test('pack grid placement staggers vehicles cleanly without overlap on parallel or same-lane starts', () => {
  for (const sameLane of [false, true]) {
    const poses = [-1, 0, 1, 2].map((slot) => computePackGridPlacement(0, slot, sameLane));
    for (let i = 0; i < poses.length; i++) {
      assert.ok(Math.abs(poses[i].laneZ) <= 3.0, `Slot ${i} stays on road deck`);
      for (let j = i + 1; j < poses.length; j++) {
        const dx = Math.abs(poses[i].x - poses[j].x);
        const dz = Math.abs(poses[i].laneZ - poses[j].laneZ);
        assert.ok(
          dx >= 4.5 || dz >= 1.5,
          `Slots ${i} and ${j} have clear spacing (dx=${dx.toFixed(2)}, dz=${dz.toFixed(2)})`
        );
      }
    }
  }
});

test('time-of-day dynamic solar arc remains in forward sky hemisphere', () => {
  for (let sec = 0; sec <= 220; sec += 15) {
    const tod = computeTimeOfDayLighting('alpine', 'dynamic', sec);
    assert.ok(
      Math.abs(tod.sunAzimuth) < 0.48,
      `Solar azimuth stays in forward sky hemisphere at t=${sec}s (azimuth=${tod.sunAzimuth.toFixed(3)})`
    );
  }
  const frame0 = computeTimeOfDayLighting('alpine', 'dynamic', 0);
  assert.equal(frame0.label, 'Golden Hour');
  assert.ok(frame0.sunElevation > 0.25);
});

test('sanitizeHazardConfig migrates legacy dynamic weather and guards corrupt values', () => {
  assert.deepEqual(sanitizeHazardConfig(null), DEFAULT_HAZARD_CONFIG);
  assert.equal(normalizeWeatherMode('dynamic'), 'dynamic-fronts');
  assert.equal(normalizeWeatherMode('storm-lock'), 'storm-lock');
  assert.equal(normalizeWeatherMode('clear'), 'clear');

  const cleaned = sanitizeHazardConfig({
    intensity: 'mega-chaos',
    weatherMode: 'dynamic',
    photosensitivitySafe: 1,
  });
  assert.equal(cleaned.intensity, 'standard');
  assert.equal(cleaned.weatherMode, 'dynamic-fronts');
  assert.equal(cleaned.photosensitivitySafe, true);
});

test('deterministic biome hazards respect distance gates, biome exclusivity, and pack trailing hold', () => {
  setActiveTerrainSeed(DEFAULT_SEED_CODE);

  // Collapsing bridges gated past 600m (chunkIndex >= 13)
  assert.equal(isCollapsingBridgeChunk(5, 12345, 'extreme'), false);
  assert.equal(isCollapsingBridgeChunk(13, 12345, 'off'), false);
  let foundCollapsing = false;
  for (let c = 13; c < 30; c++) {
    if (isCollapsingBridgeChunk(c, 12345, 'standard')) {
      foundCollapsing = true;
      break;
    }
  }
  assert.equal(foundCollapsing, true, 'Collapsing bridge appears past 600m');

  // Pack-race trailing hold prevents collapse while rival is within 28m behind leader
  assert.equal(shouldDelayBridgeCollapseForTrailingCar(700, 712, [712, 686]), true);
  assert.equal(shouldDelayBridgeCollapseForTrailingCar(700, 712, [712, 660]), false);

  // Rockslides gated to Alpine & Cyber-Canyon past 300m on downhill slopes
  assert.equal(shouldChunkHaveRockslide(3, 'alpine', 12345, 'extreme'), false);
  assert.equal(shouldChunkHaveRockslide(10, 'volcanic', 12345, 'extreme'), false);
  let rockslide = null;
  for (let c = 7; c < 45; c++) {
    rockslide = getRockslideZoneForChunk(c, 'alpine', 12345, 'extreme');
    if (rockslide) break;
  }
  assert.ok(rockslide !== null && rockslide.slopeX >= 300);

  // Volcanic thermal geysers gated to volcanic past 250m and cycle dormant/telegraph/erupting
  assert.equal(getGeyserVentForChunk(7, 'alpine', 12345, 'standard'), null);
  let vent = null;
  for (let c = 6; c < 25; c++) {
    vent = getGeyserVentForChunk(c, 'volcanic', 12345, 'extreme');
    if (vent) break;
  }
  assert.ok(vent !== null && vent.x >= 250);
  const seenPhases = new Set<string>();
  for (let t = 0; t <= 12; t += 0.3) {
    seenPhases.add(evaluateGeyserPhaseAtTime(t, vent.id, 12345, 'standard').phase);
  }
  assert.equal(seenPhases.has('dormant'), true);
  assert.equal(seenPhases.has('telegraph'), true);
  assert.equal(seenPhases.has('erupting'), true);

  // Aurora black ice gated to aurora past 200m
  assert.deepEqual(getBlackIceZonesForChunk(6, 'monsoon', 12345, 'extreme'), []);
  let iceZones: ReturnType<typeof getBlackIceZonesForChunk> = [];
  for (let c = 5; c < 18; c++) {
    iceZones = getBlackIceZonesForChunk(c, 'aurora', 12345, 'standard');
    if (iceZones.length > 0) break;
  }
  assert.ok(iceZones.length > 0 && iceZones[0].endX - iceZones[0].startX >= 22);
});

test('dynamic weather fronts cycle all 4 storm stages and apply wind and black-ice physics modifiers', () => {
  const seenStages = new Set<string>();
  let minGrip = 1.0;
  let maxWind = 0;
  for (let t = 0; t <= 145; t += 2.0) {
    const ws = computeDynamicWeatherState(t, 'dynamic-fronts', 'monsoon', 98765, 'standard');
    seenStages.add(ws.stage);
    minGrip = Math.min(minGrip, ws.globalGripMult);
    maxWind = Math.max(maxWind, ws.windSpeedMs);
  }
  assert.deepEqual(
    ['clear', 'overcast', 'peak-storm', 'sunbreak'].every((s) => seenStages.has(s)),
    true
  );
  assert.ok(minGrip < 0.9, `Storm front scales grip down (${minGrip.toFixed(2)})`);
  assert.ok(maxWind > 0, 'Wind gust activates during weather cycle');

  const clearWs = computeDynamicWeatherState(75, 'clear', 'monsoon', 98765, 'off');
  assert.equal(clearWs.stage, 'clear');
  assert.equal(clearWs.globalGripMult, 1.0);
  assert.equal(clearWs.precipDensity, 0);

  // Headwind vs tailwind & Black-Ice 0.55x grip test
  const tailCar = new VehiclePhysics('baja-truck');
  const headCar = new VehiclePhysics('baja-truck');
  const iceCar = new VehiclePhysics('baja-truck');
  for (let i = 0; i < 120 * 2.5; i++) {
    tailCar.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT, undefined, {
      windVx: 14,
      globalGripMult: 1.0,
      localGripMult: 1.0,
      externalAccelY: 0,
      externalPitchTorque: 0,
    });
    headCar.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT, undefined, {
      windVx: -14,
      globalGripMult: 1.0,
      localGripMult: 1.0,
      externalAccelY: 0,
      externalPitchTorque: 0,
    });
    iceCar.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT, undefined, {
      windVx: 0,
      globalGripMult: 1.0,
      localGripMult: 0.55,
      externalAccelY: 0,
      externalPitchTorque: 0,
    });
  }
  assert.ok(tailCar.vx > headCar.vx + 1.0, 'Tailwind achieves higher speed than headwind');
  assert.ok(tailCar.distance > iceCar.distance, 'Black-ice 0.55x grip reduces traction drive distance');
});

test('autoplay enters BRIDGE SPRINT, BOULDER EVADE, ICE FEATHER and replay copies hazard snapshots', () => {
  const phys = new VehiclePhysics('baja-truck');
  phys.x = 650;
  phys.vx = 16;
  phys.groundedCount = 2;
  phys.groundedWheelCount = 2;
  phys.totalWheelCount = 2;
  phys.nitro = phys.nitroCapacity;

  const ai = new PredictiveAutoplay();
  const outBridge = ai.compute(phys, [], FIXED_DT, false, 'speedrunner', undefined, {
    boulderAheadDist: null,
    boulderSpeedVx: 0,
    onCollapsingBridge: true,
    collapsingBridgeAheadDist: 0,
    onBlackIce: false,
    blackIceAheadDist: null,
    geyserAheadDist: null,
    geyserPhase: null,
    windSpeedMs: 0,
    windDirection: 0,
  });
  assert.equal(outBridge.stateLabel, 'BRIDGE SPRINT');
  assert.equal(outBridge.input.throttle, 1.0);

  const outBoulder = ai.compute(phys, [], FIXED_DT, false, 'safe-explorer', undefined, {
    boulderAheadDist: 16,
    boulderSpeedVx: -9,
    onCollapsingBridge: false,
    collapsingBridgeAheadDist: null,
    onBlackIce: false,
    blackIceAheadDist: null,
    geyserAheadDist: null,
    geyserPhase: null,
    windSpeedMs: 0,
    windDirection: 0,
  });
  assert.equal(outBoulder.stateLabel, 'BOULDER EVADE');

  const outIce = ai.compute(phys, [], FIXED_DT, false, 'stunt-showman', undefined, {
    boulderAheadDist: null,
    boulderSpeedVx: 0,
    onCollapsingBridge: false,
    collapsingBridgeAheadDist: null,
    onBlackIce: true,
    blackIceAheadDist: 0,
    geyserAheadDist: null,
    geyserPhase: null,
    windSpeedMs: 0,
    windDirection: 0,
  });
  assert.equal(outIce.stateLabel, 'ICE FEATHER');
  assert.ok(outIce.input.throttle <= 0.7);
  assert.equal(classifyWheelSurface(true, 260, 'aurora', false, true), 'ICE');

  // Replay ring buffer preserves hazard boulder and bridge bitmask snapshots
  const buf = new ReplayRingBuffer();
  buf.recordStep(1 / 60, (slot) => {
    slot.t = 12.5;
    slot.hazards.windSpeedMs = 11.5;
    slot.hazards.windDirection = -1;
    slot.hazards.stormIntensity = 0.92;
    slot.hazards.collapsedPlankBits = 0b10110;
    slot.hazards.collapsedSpanStartX = 640;
    slot.hazards.boulders[0].active = true;
    slot.hazards.boulders[0].x = 412;
    slot.hazards.boulders[0].y = 14.2;
  });
  const outFrame = {
    ...buf['frames'][0],
    wheelOffsets: [0, 0, 0] as [number, number, number],
    wheelSpins: [0, 0, 0] as [number, number, number],
    wheelGrounded: [true, true, false] as [boolean, boolean, boolean],
    ghostWheelOffsets: [0, 0, 0] as [number, number, number],
    rivals: [
      { ...buf['frames'][0].rivals[0], wheelOffsets: [0, 0, 0] as [number, number, number], wheelSpins: [0, 0, 0] as [number, number, number] },
      { ...buf['frames'][0].rivals[1], wheelOffsets: [0, 0, 0] as [number, number, number], wheelSpins: [0, 0, 0] as [number, number, number] },
      { ...buf['frames'][0].rivals[2], wheelOffsets: [0, 0, 0] as [number, number, number], wheelSpins: [0, 0, 0] as [number, number, number] },
    ] as [ReplayRingBuffer['frames'][0]['rivals'][0], ReplayRingBuffer['frames'][0]['rivals'][1], ReplayRingBuffer['frames'][0]['rivals'][2]],
    hazards: {
      ...buf['frames'][0].hazards,
      boulders: buf['frames'][0].hazards.boulders.map((b) => ({ ...b })),
    },
  };
  buf.sampleAtOffset(0, outFrame);
  assert.equal(outFrame.hazards.windSpeedMs, 11.5);
  assert.equal(outFrame.hazards.windDirection, -1);
  assert.equal(outFrame.hazards.collapsedPlankBits, 0b10110);
  assert.equal(outFrame.hazards.boulders[0].active, true);
  assert.equal(outFrame.hazards.boulders[0].x, 412);
});

test('Prompt 12.1: TIP_RECOVERY never hijacks fast mid-air flight, STUNT_FLIP handles +-PI wrap, Eco-Fuel avoids flat Nitro, and instances stay isolated', () => {
  setActiveTerrainSeed(DEFAULT_SEED_CODE);

  // 1. Mid-air fast ballistic flight with > 52 deg pitch must stay in AIR ALIGN, never TIP RECOVERY
  const airPhys = new VehiclePhysics('rally-buggy');
  airPhys.x = 120;
  airPhys.y = terrainHeightAt(120) + 5.5;
  airPhys.vx = 16;
  airPhys.vy = 4.2;
  airPhys.angle = 1.35;
  airPhys.relativePitch = 1.35;
  airPhys.groundedCount = 0;
  airPhys.groundedWheelCount = 0;
  airPhys.totalWheelCount = 2;
  airPhys.chassisContactActive = false;
  airPhys.isTippedOnEnd = true;

  const airAi = new PredictiveAutoplay();
  let sawTipRecovery = false;
  for (let i = 0; i < 60; i++) {
    const out = airAi.compute(airPhys, [], FIXED_DT, false, 'speedrunner');
    if (out.mode === 'TIP_RECOVERY') sawTipRecovery = true;
  }
  assert.equal(sawTipRecovery, false, 'Fast mid-air flight must never trigger TIP_RECOVERY');

  // 2. STUNT_FLIP tracks unwrapped angle cleanly across +PI -> -PI boundary without cutting upside down
  const stuntPhys = new VehiclePhysics('rally-buggy');
  stuntPhys.x = 150;
  stuntPhys.y = terrainHeightAt(150) + 7.0;
  stuntPhys.vx = 15;
  stuntPhys.vy = 11.5;
  stuntPhys.angle = 0.1;
  stuntPhys.relativePitch = 0.1;
  stuntPhys.angularVel = -2.2;
  stuntPhys.groundedCount = 0;
  stuntPhys.groundedWheelCount = 0;
  stuntPhys.totalWheelCount = 2;

  const stuntAi = new PredictiveAutoplay();
  let flipModeCount = 0;
  for (let step = 0; step < 90; step++) {
    stuntPhys.vy -= 16.8 * FIXED_DT;
    stuntPhys.x += stuntPhys.vx * FIXED_DT;
    stuntPhys.y += stuntPhys.vy * FIXED_DT;
    const out = stuntAi.compute(stuntPhys, [], FIXED_DT, false, 'stunt-showman');
    if (out.mode === 'STUNT_FLIP') {
      flipModeCount++;
      stuntPhys.angularVel -= 6.5 * FIXED_DT;
    }
    stuntPhys.angle += stuntPhys.angularVel * FIXED_DT;
    while (stuntPhys.angle > Math.PI) stuntPhys.angle -= Math.PI * 2;
    while (stuntPhys.angle < -Math.PI) stuntPhys.angle += Math.PI * 2;
    stuntPhys.relativePitch = stuntPhys.angle;
  }
  assert.ok(flipModeCount >= 20, `Stunt Showman held STUNT_FLIP across PI boundary (${flipModeCount} steps)`);

  // 3. Eco-Fuel mode never engages Nitro on flat/downhill ground even with full tank
  const ecoPhys = new VehiclePhysics('baja-truck');
  ecoPhys.setEcoFuelMode(true);
  ecoPhys.x = 1;
  ecoPhys.y = terrainHeightAt(1) + 0.9;
  ecoPhys.vx = 14;
  ecoPhys.groundedCount = 2;
  ecoPhys.groundedWheelCount = 2;
  ecoPhys.totalWheelCount = 2;
  ecoPhys.nitro = ecoPhys.nitroCapacity;
  const ecoAi = new PredictiveAutoplay();
  const ecoOut = ecoAi.compute(ecoPhys, [], FIXED_DT, true, 'safe-explorer');
  assert.equal(Boolean(ecoOut.input.nitro), false, 'Eco-Fuel must not waste Nitro on flat spawn');

  // 4. Multi-instance isolation + computeSameLaneTrafficContext
  const aiA = new PredictiveAutoplay();
  const aiB = new PredictiveAutoplay();
  const physA = new VehiclePhysics('baja-truck');
  const physB = new VehiclePhysics('armored-6x6');
  physB.x = 25;
  aiA.compute(physA, [], FIXED_DT, false, 'speedrunner');
  aiB.compute(physB, [], FIXED_DT, false, 'safe-explorer');
  assert.notEqual(aiA, aiB);

  const parallelTraffic = computeSameLaneTrafficContext(10, 1.0, false, [
    { x: 13.0, y: 1.0, wrecked: false, invulnTimer: 0 },
  ]);
  assert.equal(parallelTraffic.rivalAheadClose, false);

  const sameLaneTraffic = computeSameLaneTrafficContext(10, 1.0, true, [
    { x: 13.0, y: 1.0, wrecked: false, invulnTimer: 0 },
  ]);
  assert.equal(sameLaneTraffic.rivalAheadClose, true);
  assert.equal(sameLaneTraffic.gapToAheadMeters, 3.0);

  // 5. Key deterministic audit scenarios pass end-to-end
  const subset = STANDARD_AUTOPLAY_SCENARIOS.filter((s) =>
    [
      'vehicle-baja-alpine',
      'personality-speedrunner-sprint-ridge2026',
      'ecofuel-baja-alpine',
      'pack-same-lane-contact',
    ].includes(s.id)
  );
  const report = runAutoplayAuditSuite(subset);
  assert.equal(
    report.allPassed,
    true,
    `Audit subset failed: ${report.results
      .filter((r) => !r.passed)
      .map((r) => `${r.id}: ${r.failures.join(', ')}`)
      .join('; ')}`
  );
});





test('Prompt 13: spline node clamping, monotone Catmull-Rom, and bridge ravine carve compilation', () => {
  const clamped = clampBlueprintNodes([
    { id: 'n0', x: 5, y: 12 },
    { id: 'n1', x: 6.5, y: -9 },
    { id: 'n2', x: 14, y: 8 },
    { id: 'n3', x: 18, y: 0 },
    { id: 'n4', x: 20, y: 4 },
    { id: 'n5', x: 60, y: 10 },
    { id: 'n6', x: 110, y: 10 },
  ]);
  assert.equal(clamped[0].x, 0);
  assert.equal(clamped[0].y, 0);
  for (const n of clamped) {
    if (n.x <= START_PAD_LOCK_X) {
      assert.equal(n.y, 0, `Start pad node at x=${n.x} must stay flat at y=0`);
    }
  }
  for (let i = 1; i < clamped.length; i++) {
    assert.ok(
      clamped[i].x - clamped[i - 1].x >= MIN_NODE_SPACING_X - 1e-6,
      `Monotonic spacing violated between ${clamped[i - 1].x} and ${clamped[i].x}`
    );
  }

  // Monotone Fritsch-Carlson clamping must not overshoot a flat-to-step-to-flat transition
  const stepNodes = [
    { id: 's0', x: 0, y: 0 },
    { id: 's1', x: 20, y: 0 },
    { id: 's2', x: 40, y: 0 },
    { id: 's3', x: 70, y: 12 },
    { id: 's4', x: 100, y: 12 },
    { id: 's5', x: 130, y: 12 },
  ];
  const tangents = computeClampedTangents(stepNodes);
  for (let x = 0; x <= 130; x += 0.5) {
    const { y } = evaluateClampedCatmullRom(stepNodes, tangents, x);
    assert.ok(y >= -1e-6 && y <= 12 + 1e-6, `Overshoot detected at x=${x}: y=${y}`);
  }

  // Compiled LUT (0.5m step) with suspension bridge leaves endpoints flush and carves midpoint
  const bp = createBlankTrackBlueprint('Bridge Test');
  bp.objects.push({
    id: 'br-1',
    kind: 'suspension-bridge',
    x: 120,
    spanM: 36,
  });
  const uncarvedBp = cloneTrackBlueprint(bp);
  uncarvedBp.objects = uncarvedBp.objects.filter((o) => o.kind !== 'suspension-bridge');
  const uncarved = compileCustomTrack(uncarvedBp);
  const compiled = compileCustomTrack(bp);
  assert.equal(compiled.stepM, COMPILE_STEP_M);

  const startBase = sampleCompiledTrackHeight(uncarved, 120);
  const endBase = sampleCompiledTrackHeight(uncarved, 156);
  const midBase = sampleCompiledTrackHeight(uncarved, 138);
  assert.ok(
    Math.abs(sampleCompiledTrackHeight(compiled, 120) - startBase) < 0.05,
    'Bridge start anchor must stay flush'
  );
  assert.ok(
    Math.abs(sampleCompiledTrackHeight(compiled, 156) - endBase) < 0.05,
    'Bridge end anchor must stay flush'
  );
  assert.ok(
    midBase - sampleCompiledTrackHeight(compiled, 138) >= 4.0,
    'Bridge midpoint must carve ravine depth cleanly'
  );
});

test('Prompt 13: validator detects slope tiers, fuel gaps (>240m warn / >340m error), and overlapping bridges', () => {
  assert.equal(classifySlopeDeg(12), 'easy');
  assert.equal(classifySlopeDeg(24), 'steep');
  assert.equal(classifySlopeDeg(37.9), 'steep');
  assert.equal(classifySlopeDeg(38.1), 'extreme');

  const bp = createBlankTrackBlueprint('Validation Test');
  bp.goalX = 760;
  bp.nodes = [
    { id: 'v0', x: 0, y: 0 },
    { id: 'v1', x: 16, y: 0 },
    { id: 'v2', x: 100, y: 0 },
    { id: 'v3', x: 112, y: 16 }, // >45 deg extreme spike
    { id: 'v4', x: 140, y: 16 },
    { id: 'v5', x: 400, y: 16 },
    { id: 'v6', x: 760, y: 16 },
  ];
  bp.objects = [
    { id: 'f1', kind: 'fuel-canister', x: 260 }, // 260m gap from 0 -> warn (>240m)
    // gap 260 -> 760 is 500m -> error (>340m)
    { id: 'b1', kind: 'suspension-bridge', x: 300, spanM: 32 },
    { id: 'b2', kind: 'collapsing-bridge', x: 320, spanM: 28 },
    { id: 'fin', kind: 'finish-arch', x: 760 },
  ];
  const report = validateCustomTrack(bp);
  assert.equal(report.ok, false);
  assert.ok(report.extremePct > 0 && report.extremeSegments.length >= 1);
  assert.ok(report.overlappingBridges.length >= 1, 'Must flag overlapping bridges');
  assert.ok(report.fuelGaps.some((g) => g.severity === 'warn'), 'Must warn on 260m fuel gap');
  assert.ok(report.fuelGaps.some((g) => g.severity === 'error'), 'Must error on 500m fuel gap');
  assert.equal(report.hasFinishArch, true);
});

test('Prompt 13: compact APEX1 blueprint codec round-trips and rejects corrupted checksum/prefix', () => {
  for (const showcase of BUILT_IN_SHOWCASE_TRACKS) {
    const code = encodeTrackBlueprint(showcase);
    assert.ok(code.startsWith('APEX1-'), `Expected APEX1- prefix for ${showcase.name}`);
    const decoded = decodeTrackBlueprint(code);
    assert.equal(decoded.ok, true, `Decode failed for ${showcase.name}: ${decoded.ok ? '' : decoded.error}`);
    if (!decoded.ok) continue;
    assert.equal(decoded.blueprint.name, showcase.name);
    assert.equal(decoded.blueprint.biomeId, showcase.biomeId);
    assert.equal(decoded.blueprint.weatherMode, showcase.weatherMode);
    assert.equal(decoded.blueprint.timeOfDay, showcase.timeOfDay);
    assert.equal(Math.round(decoded.blueprint.goalX), Math.round(showcase.goalX));
    assert.equal(decoded.blueprint.nodes.length, showcase.nodes.length);
    assert.equal(decoded.blueprint.objects.length, showcase.objects.length);
    for (let i = 0; i < showcase.nodes.length; i++) {
      assert.ok(Math.abs(decoded.blueprint.nodes[i].x - showcase.nodes[i].x) <= 0.15);
      assert.ok(Math.abs(decoded.blueprint.nodes[i].y - showcase.nodes[i].y) <= 0.15);
    }
  }

  const sampleCode = encodeTrackBlueprint(BUILT_IN_SHOWCASE_TRACKS[0]);
  const badPrefix = decodeTrackBlueprint('BAD9-' + sampleCode.slice(6));
  assert.equal(badPrefix.ok, false);
  const lastChar = sampleCode[sampleCode.length - 1];
  const flipped = sampleCode.slice(0, -1) + (lastChar === 'A' ? 'B' : 'A');
  const badChecksum = decodeTrackBlueprint(flipped);
  assert.equal(badChecksum.ok, false, 'Flipped payload char must fail FNV-16 checksum');
});

test('Prompt 13: CustomTrackStore enforces 12-slot cap, quota errors, and corrupt JSON recovery', () => {
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };
  mem.set('apex_ridge_custom_tracks_v1', '{not-valid-json');
  const store = new CustomTrackStore(mockStorage);
  assert.equal(store.listSaved().length, 0, 'Corrupt JSON must fall back cleanly');
  assert.equal(store.listBuiltIn().length, 3, 'Must expose 3 built-in showcase tracks');

  for (let i = 0; i < MAX_SAVED_CUSTOM_TRACKS; i++) {
    const bp = createBlankTrackBlueprint(`Track ${i + 1}`);
    const res = store.save(bp, true);
    assert.equal(res.ok, true, `Save #${i + 1} failed: ${res.error}`);
  }
  assert.equal(store.listSaved().length, MAX_SAVED_CUSTOM_TRACKS);

  const overflow = store.save(createBlankTrackBlueprint('Overflow'), true);
  assert.equal(overflow.ok, false, '13th distinct saved track must be rejected');

  const first = store.listSaved()[0];
  first.name = 'Updated Track 1';
  const upd = store.save(first, false);
  assert.equal(upd.ok, true, 'In-place update within 12-slot cap must succeed');
  assert.equal(store.getById(first.id)?.name, 'Updated Track 1');

  const quotaStorage = {
    getItem: () => null,
    setItem: () => {
      const err = new Error('Storage full');
      err.name = 'QuotaExceededError';
      throw err;
    },
  };
  const qStore = new CustomTrackStore(quotaStorage);
  const qRes = qStore.save(createBlankTrackBlueprint('Quota Test'));
  assert.equal(qRes.ok, false);
  assert.ok(qRes.error && /quota/i.test(qRes.error));
});

test('Prompt 13: custom ramp evaluation curve-in, ghost/replay scoping, and KeyB keybind', () => {
  setActiveCustomTrack(null);
  const angleDeg = 22;
  const tanAngle = Math.tan((angleDeg * Math.PI) / 180);
  const ramp = {
    id: 'r1',
    startX: 100,
    endX: 112,
    lengthM: 12,
    angleDeg,
    tanAngle,
    baseY: 5,
  };
  const before = evaluateCustomRampAt(ramp, 99.9);
  assert.equal(before.onRamp, false);
  const entry = evaluateCustomRampAt(ramp, 100);
  assert.equal(entry.onRamp, true);
  assert.ok(Math.abs(entry.slope) < 1e-6, 'Ramp entry slope must curve in smoothly from 0');
  const mid = evaluateCustomRampAt(ramp, 108);
  assert.equal(mid.onRamp, true);
  assert.ok(Math.abs(mid.slope - tanAngle) < 1e-6, 'Ramp slope past 20% must match tan(angleDeg)');

  // GhostStorage CUSTOM- scope never leaks procedural biome ghost
  const gMem = new Map<string, string>();
  const ghostStore = new GhostStorage({
    getItem: (k: string) => gMem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      gMem.set(k, v);
    },
  });
  const sampleFrames: GhostFrame[] = [
    { t: 0, x: 0, y: 0, rot: 0, wheelOffsets: [0, 0], wheelSpin: 0, boost: false },
    { t: 1, x: 15, y: 0, rot: 0, wheelOffsets: [0, 0], wheelSpin: 5, boost: false },
  ];
  ghostStore.maybeSaveRun('alpine', 'baja-truck', 450, sampleFrames, 'RIDGE-2026');
  assert.ok(ghostStore.getGhost('alpine', 'RIDGE-2026') !== null);
  assert.equal(
    ghostStore.getGhost('alpine', 'CUSTOM-my-track'),
    null,
    'CUSTOM- scope must never fall back to procedural biome ghost'
  );

  // ReplayRingBuffer clears when track scope switches
  const ring = new ReplayRingBuffer();
  ring.setTrackScope('proc');
  ring.recordStep(0.05, (slot) => {
    slot.t = 1.0;
  });
  assert.ok(ring.count >= 1);
  ring.setTrackScope('CUSTOM-abc');
  assert.equal(ring.count, 0, 'Switching track scope must clear replay ring buffer');
  assert.equal(ring.customTrackId, 'CUSTOM-abc');

  // KeyB keybind mapped without disturbing existing bindings
  assert.equal(resolveDrivingKeyAction('KeyB', 'b'), 'track-editor');
  assert.equal(resolveDrivingKeyAction('KeyG', 'g'), 'garage');
  assert.equal(resolveDrivingKeyAction('KeyP', 'p'), 'photo');
  assert.equal(resolveDrivingKeyAction('KeyR', 'r'), 'restart');
});

test('Prompt 13: all 3 built-in showcase tracks pass deterministic Autoplay stress-test', () => {
  assert.equal(BUILT_IN_SHOWCASE_TRACKS.length, 3);
  for (const track of BUILT_IN_SHOWCASE_TRACKS) {
    const val = validateCustomTrack(track);
    assert.equal(
      val.errorCount,
      0,
      `Showcase "${track.name}" has validation errors: ${val.messages
        .filter((m) => m.severity === 'error')
        .map((m) => m.text)
        .join('; ')}`
    );
    const res = runCustomTrackAutoplayTest(track, 'baja-truck', 'safe-explorer', 'standard');
    assert.equal(
      res.passed,
      true,
      `Showcase "${track.name}" failed Autoplay: ${res.summary} (endReason=${res.endReason}, maxDist=${res.maxDistanceM.toFixed(
        1
      )}/${res.goalX}m, failX=${res.failX}, fuelLeft=${res.fuelLeftPct.toFixed(1)}%)`
    );
    assert.equal(res.endReason, 'completed');
    assert.ok(res.trace.length > 10, `Showcase "${track.name}" should emit velocity trace points`);
  }
});

// ==================== PROMPT 14: PRO DYNO TUNING & SIMULATION DAMAGE ====================

test('Prompt 14: stock Pro Tune resolves to exact 1.0/0.0 identity and slider bounds map precisely', () => {
  const neutral = resolveProTuneMultipliers(DEFAULT_PRO_TUNE);
  assert.deepEqual(neutral, NEUTRAL_TUNE_MULTIPLIERS);

  const minTune = sanitizeProTune({
    springStiffness: -5,
    damperStrength: -1,
    rideHeight: -1,
    finalDrive: -1,
    tirePressure: -1,
    cogBias: -1,
  });
  const minM = resolveProTuneMultipliers(minTune);
  assert.ok(Math.abs(minM.springMult - 0.65) < 1e-6);
  assert.ok(Math.abs(minM.damperMult - 0.6) < 1e-6);
  assert.ok(Math.abs(minM.rideHeightMult - 0.75) < 1e-6);
  assert.ok(Math.abs(minM.finalDriveRatio - 0.75) < 1e-6);
  assert.ok(Math.abs(minM.pressureMult - 0.75) < 1e-6);
  assert.ok(Math.abs(minM.cogOffsetX - -0.35) < 1e-6);
  assert.ok(minM.tireGripMult > 1.1, 'Low tire pressure boosts off-road grip');
  assert.ok(minM.rollingDragMult > 1.2, 'Low tire pressure raises rolling drag');
  assert.ok(minM.maxSpeedMult > 1.15 && minM.torqueMult < 0.8, 'Tall final drive raises top speed & lowers torque');

  const maxTune = sanitizeProTune({
    springStiffness: 99,
    damperStrength: 1,
    rideHeight: 1,
    finalDrive: 1,
    tirePressure: 1,
    cogBias: 1,
  });
  const maxM = resolveProTuneMultipliers(maxTune);
  assert.ok(Math.abs(maxM.springMult - 1.45) < 1e-6);
  assert.ok(Math.abs(maxM.damperMult - 1.5) < 1e-6);
  assert.ok(Math.abs(maxM.rideHeightMult - 1.3) < 1e-6);
  assert.ok(Math.abs(maxM.finalDriveRatio - 1.3) < 1e-6);
  assert.ok(Math.abs(maxM.pressureMult - 1.25) < 1e-6);
  assert.ok(Math.abs(maxM.cogOffsetX - 0.35) < 1e-6);
  assert.ok(maxM.tireGripMult < 0.95, 'High tire pressure slightly reduces bite');
  assert.ok(maxM.rollingDragMult < 0.9, 'High tire pressure lowers rolling drag');
  assert.ok(maxM.torqueMult > 1.25 && maxM.maxSpeedMult < 0.9, 'Short final drive raises torque & lowers top speed');

  // Corrupt input falls back safely to Stock
  assert.deepEqual(sanitizeProTune(null), DEFAULT_PRO_TUNE);
  assert.deepEqual(sanitizeProTune({ springStiffness: Number.NaN, cogBias: 'bad' }), DEFAULT_PRO_TUNE);

  // Preset detection
  for (const p of TUNE_PRESETS) {
    assert.equal(detectMatchingPresetId(p.tune), p.id);
  }
  assert.equal(
    detectMatchingPresetId({ ...DEFAULT_PRO_TUNE, springStiffness: 0.33 }),
    'custom'
  );
});

test('Prompt 14: TUNE1 share codec round-trips all vehicles/presets and rejects corrupted codes', () => {
  for (const vid of VEHICLE_ORDER) {
    for (const preset of TUNE_PRESETS) {
      const code = encodeTuneCode(vid, preset.tune);
      assert.ok(code.startsWith('TUNE1-'), `Code should start with TUNE1-: ${code}`);
      const decoded = decodeTuneCode(code);
      assert.equal(decoded.ok, true, `Failed decoding ${code}`);
      if (decoded.ok) {
        assert.equal(decoded.vehicleId, vid);
        assert.equal(decoded.tune.presetId, preset.id);
        assert.ok(Math.abs(decoded.tune.springStiffness - preset.tune.springStiffness) <= 0.011);
        assert.ok(Math.abs(decoded.tune.finalDrive - preset.tune.finalDrive) <= 0.011);
        assert.ok(Math.abs(decoded.tune.cogBias - preset.tune.cogBias) <= 0.011);
      }
    }
  }

  // Corrupted prefix & checksum rejection
  assert.equal(decodeTuneCode('TRACK1-abc').ok, false);
  const valid = encodeTuneCode('baja-truck', getPresetTune('big-air-stunt'));
  const tampered = valid.slice(0, -1) + (valid.endsWith('A') ? 'B' : 'A');
  assert.equal(decodeTuneCode(tampered).ok, false, 'Checksum must reject altered byte');
});

test('Prompt 14: TuneStore persists per-vehicle setups and recovers safely from corrupt JSON', () => {
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  const storeA = new TuneStore(mockStorage);
  assert.deepEqual(storeA.getTune('baja-truck'), DEFAULT_PRO_TUNE);
  storeA.setTune('baja-truck', getPresetTune('hill-climber'));
  storeA.setTune('sand-rail', getPresetTune('high-speed-baja'));

  const storeB = new TuneStore(mockStorage);
  assert.equal(storeB.getTune('baja-truck').presetId, 'hill-climber');
  assert.equal(storeB.getTune('sand-rail').presetId, 'high-speed-baja');
  assert.equal(storeB.getTune('rally-buggy').presetId, 'stock');

  storeB.resetVehicle('baja-truck');
  assert.equal(storeB.getTune('baja-truck').presetId, 'stock');

  // Corrupt JSON recovery
  mem.set(PRO_TUNES_STORAGE_KEY, '{broken_json');
  const storeC = new TuneStore(mockStorage);
  assert.equal(storeC.getTune('sand-rail').presetId, 'stock');
});

test('Prompt 14: Dyno metrics, Drop-Test oscillation, and VehiclePhysics gearing trade-off', () => {
  setActiveCustomTrack(null);
  setActiveTerrainSeed(DEFAULT_SEED_CODE);

  const up = computeUpgradeMultipliers({ engine: 2, suspension: 2, tires: 2, turbo: 1 });
  const stockM = computeDynoMetrics(VEHICLES['baja-truck'], up, DEFAULT_PRO_TUNE);
  const climbM = computeDynoMetrics(VEHICLES['baja-truck'], up, getPresetTune('hill-climber'));
  const bajaM = computeDynoMetrics(VEHICLES['baja-truck'], up, getPresetTune('high-speed-baja'));
  assert.ok(climbM.peakTorqueNm > stockM.peakTorqueNm, 'Hill Climber boosts wheel torque');
  assert.ok(bajaM.topSpeedKmh > stockM.topSpeedKmh, 'High-Speed Baja boosts top speed');
  assert.ok(climbM.topSpeedKmh < bajaM.topSpeedKmh);
  assert.equal(stockM.curve.length, 29);

  // Drop-test starts at 0, deflects downward, and damps back near 0
  assert.equal(evaluateDropTestDisplacement(0, stockM.natFreqHz, stockM.dampingRatio), 0);
  const peakDown = evaluateDropTestDisplacement(0.08, stockM.natFreqHz, stockM.dampingRatio, 0.24);
  const settled = evaluateDropTestDisplacement(2.4, stockM.natFreqHz, stockM.dampingRatio, 0.24);
  assert.ok(peakDown < -0.02, `Expected downward deflection on drop, got ${peakDown}`);
  assert.ok(Math.abs(settled) < Math.abs(peakDown) * 0.15, 'Drop-test damps out smoothly');

  // Bit-identical physics when stock tune & arcade damage
  const baseCar = new VehiclePhysics('baja-truck');
  const stockTunedCar = new VehiclePhysics('baja-truck');
  stockTunedCar.setProTune(DEFAULT_PRO_TUNE);
  stockTunedCar.setDamageModifiers(null);
  for (let i = 0; i < 240; i++) {
    baseCar.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
    stockTunedCar.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.equal(stockTunedCar.x, baseCar.x, 'Stock Pro Tune must stay bit-identical to baseline');
  assert.equal(stockTunedCar.vx, baseCar.vx);

  // Short vs Tall final drive ratio trade-off after settling on ground
  const shortGear = new VehiclePhysics('armored-6x6');
  const tallGear = new VehiclePhysics('armored-6x6');
  shortGear.setProTune(sanitizeProTune({ ...DEFAULT_PRO_TUNE, finalDrive: 1.0 }));
  tallGear.setProTune(sanitizeProTune({ ...DEFAULT_PRO_TUNE, finalDrive: -1.0 }));
  for (let i = 0; i < 60; i++) {
    shortGear.step({ throttle: 0, brake: 1, lean: 0 }, [], FIXED_DT);
    tallGear.step({ throttle: 0, brake: 1, lean: 0 }, [], FIXED_DT);
  }
  for (let i = 0; i < 90; i++) {
    shortGear.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
    tallGear.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.ok(
    shortGear.vx > tallGear.vx,
    `Short final drive should accelerate stronger from rest (short=${shortGear.vx.toFixed(2)}, tall=${tallGear.vx.toFixed(2)})`
  );
  // Over a long high-speed pull, tall gear reaches higher top speed
  for (let i = 0; i < 720; i++) {
    shortGear.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
    tallGear.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.ok(
    tallGear.peakSpeedKmh > shortGear.peakSpeedKmh,
    `Tall final drive should achieve higher peak speed (tall=${tallGear.peakSpeedKmh.toFixed(1)}, short=${shortGear.peakSpeedKmh.toFixed(1)})`
  );
});

test('Prompt 14: VehicleDamageModel stays inert in Arcade, enforces limp floors & repairs cleanly in Simulation', () => {
  assert.equal(sanitizeDamageModel('simulation'), 'simulation');
  assert.equal(sanitizeDamageModel('anything-else'), 'arcade');

  // Arcade mode stays 100% inert
  const arcade = new VehicleDamageModel('arcade');
  arcade.applyLandingImpact(1.0, 1.0);
  arcade.applyChassisScrape(0.9);
  arcade.applyBoulderImpact(1.0);
  arcade.applyGeyserBlast(1.0);
  arcade.stepFixed(2.0, 8000, 1, true, 1, 0.9, 25, 1.0);
  assert.equal(arcade.getOverallHealth(), 100);
  assert.equal(arcade.getFieldRepairCost(), 0);
  assert.deepEqual(arcade.getPhysicsModifiers(), NEUTRAL_DAMAGE_MODIFIERS);

  // Simulation mode degrades subsystems & respects tune bump absorption
  const softSim = new VehicleDamageModel('simulation');
  const stiffSim = new VehicleDamageModel('simulation');
  const lostPlush = softSim.applyLandingImpact(0.95, 0.72);
  const lostHarsh = stiffSim.applyLandingImpact(0.95, 1.25);
  assert.ok(lostPlush > 0 && lostHarsh > lostPlush, 'Lower bumpAbsorbMult mitigates landing shock');

  // Heavy repeated abuse must hit bounded limp floors (never 0x deadlock)
  for (let i = 0; i < 20; i++) {
    stiffSim.applyBoulderImpact(1.0);
    stiffSim.applyLandingImpact(1.0, 1.2);
    stiffSim.applyChassisScrape(0.95);
    stiffSim.applyGeyserBlast(1.0);
  }
  const mods = stiffSim.getPhysicsModifiers();
  assert.ok(mods.torqueMult >= 0.6, `Engine limp floor violated: ${mods.torqueMult}`);
  assert.ok(mods.maxSpeedMult >= 0.68, `Speed limp floor violated: ${mods.maxSpeedMult}`);
  assert.ok(mods.springMult >= 0.64, `Spring limp floor violated: ${mods.springMult}`);
  assert.ok(mods.gripMult >= 0.66, `Tire grip limp floor violated: ${mods.gripMult}`);
  assert.ok(stiffSim.getSmokeIntensity() > 0.8, 'Severely damaged engine emits dense smoke');
  assert.equal(stiffSim.getSnapshot().limpActive, true);

  const cost = stiffSim.getFieldRepairCost();
  assert.ok(cost >= 15 && cost <= 95, `Field repair cost out of fair range: ${cost}`);

  // Checkpoint Pit-Stop (+52) & Custom Fuel Patch (+22) & Full Pit Service
  const cpRep = stiffSim.applyCheckpointPitStop(52);
  assert.equal(cpRep.repaired, true);
  assert.ok(stiffSim.engine >= 52 && stiffSim.suspension >= 52);

  const patchRep = stiffSim.applyCustomFuelPatch(22);
  assert.equal(patchRep.repaired, true);
  assert.ok(stiffSim.engine >= 74);

  const fullRep = stiffSim.applyFullPitRepair();
  assert.equal(fullRep.repaired, true);
  assert.equal(stiffSim.getOverallHealth(), 100);
  assert.equal(stiffSim.getFieldRepairCost(), 0);
});

test('Prompt 14: U/F keybinds, damageModel pref persistence, Garage spendCoins & Autoplay damage protection', () => {
  assert.equal(resolveDrivingKeyAction('KeyU', 'u'), 'dyno-tune');
  assert.equal(resolveDrivingKeyAction('KeyF', 'f'), 'field-repair');
  assert.equal(resolveDrivingKeyAction('KeyG', 'g'), 'garage');
  assert.equal(resolveDrivingKeyAction('KeyB', 'b'), 'track-editor');

  assert.equal(sanitizeUserPrefs(null).damageModel, 'arcade');
  assert.equal(sanitizeUserPrefs({ damageModel: 'simulation' }).damageModel, 'simulation');
  assert.equal(sanitizeUserPrefs({ damageModel: 'bogus' }).damageModel, 'arcade');

  // GarageStore spendCoins guards insufficient funds cleanly
  const garage = new GarageStore();
  garage.resetSave();
  garage.addCoins(50);
  const startCoins = garage.getCoins();
  assert.equal(garage.spendCoins(startCoins + 10), false);
  assert.equal(garage.getCoins(), startCoins);
  assert.equal(garage.spendCoins(35), true);
  assert.equal(garage.getCoins(), startCoins - 35);

  // Autoplay Simulation Damage guard suppresses flat-ground Nitro on hurt engine & feathers high-speed hurt suspension
  const phys = new VehiclePhysics('baja-truck');
  phys.x = 22;
  phys.vx = 25;
  phys.nitro = phys.nitroCapacity;
  phys.groundedCount = 2;
  phys.groundedWheelCount = 2;
  phys.totalWheelCount = 2;

  const ai = new PredictiveAutoplay();
  const guarded = ai.compute(
    phys,
    [],
    FIXED_DT,
    false,
    'speedrunner',
    { inSlipstream: true, slipstreamCharge: 0.9 },
    undefined,
    {
      simulationActive: true,
      engine: 28,
      suspension: 26,
      tires: 30,
      chassis: 50,
      overall: 32,
    }
  );
  assert.equal(Boolean(guarded.input.nitro), false, 'Hurt engine suppresses flat-ground Nitro');
  assert.ok(
    guarded.input.throttle <= 0.72,
    `Hurt suspension feathers flat-out throttle at high speed (got ${guarded.input.throttle})`
  );
});

