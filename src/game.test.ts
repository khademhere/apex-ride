import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_WIDTH,
  generateChunkCollectibles,
  roadSurfaceY,
  terrainHeightAt,
  terrainSlopeAt,
} from './terrain';
import { FIXED_DT, VehiclePhysics } from './physics';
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
  const phys = new VehiclePhysics('trophy');
  for (let i = 0; i < 120 * 3; i++) {
    phys.step({ throttle: 0, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.equal(phys.wrecked, false);
  assert.equal(phys.gameOverReason, null);
  assert.ok(phys.groundedCount >= 2, 'Both axles settle on ground');
  assert.ok(Math.abs(phys.angle) < 0.2, 'Chassis remains level at rest');
});

test('6x6 crawler initializes 3 independent axles and climbs with throttle', () => {
  const phys = new VehiclePhysics('crawler');
  assert.equal(phys.wheels.length, 3);
  for (let i = 0; i < 120 * 4; i++) {
    phys.step({ throttle: 1, brake: 0, lean: 0 }, [], FIXED_DT);
  }
  assert.ok(phys.distance > 25, `Crawler drove ${phys.distance.toFixed(1)}m`);
  assert.ok(phys.fuel < phys.spec.fuelCapacity, 'Fuel burned under throttle');
});

test('collectible pickup awards coins and refills fuel', () => {
  const phys = new VehiclePhysics('buggy');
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
  const phys = new VehiclePhysics('trophy');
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
  const airPhys = new VehiclePhysics('buggy');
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
  const fuelPhys = new VehiclePhysics('trophy');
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
  const phys = new VehiclePhysics('trophy');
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
    const phys = new VehiclePhysics('trophy');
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
  const pinnedPhys = new VehiclePhysics('buggy');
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
  const sanitized = sanitizeSaveData({ coins: -50, selectedVehicle: 'invalid', upgrades: { trophy: { engine: 99 } } }, 240);
  assert.equal(sanitized.selectedVehicle, 'trophy');
  assert.equal(sanitized.bestByBiome.alpine, 240);
  assert.equal(sanitized.upgrades.trophy.engine, 5);
  assert.ok(sanitized.coins >= 150);

  const store = new GarageStore(sanitizeSaveData(null));
  const initialCoins = store.getCoins();
  const engineCost = getUpgradeCost('engine', 1);
  assert.ok(engineCost !== null && initialCoins >= engineCost);

  const purchase = store.purchaseUpgrade('trophy', 'engine');
  assert.equal(purchase.ok, true);
  assert.equal(purchase.newLevel, 2);
  assert.equal(store.getCoins(), initialCoins - engineCost);

  const multLv1 = computeUpgradeMultipliers({ engine: 1, suspension: 1, tires: 1, turbo: 1 });
  const multLv2 = store.getMultipliers('trophy');
  assert.ok(multLv2.torqueMult > multLv1.torqueMult);
  assert.ok(multLv2.maxSpeedMult > multLv1.maxSpeedMult);

  store.resetSave();
  assert.equal(store.getVehicleUpgrades('trophy').engine, 1);
  assert.equal(store.getCoins(), initialCoins);
});

test('nitro boost increases speed, drains gauge, and autoplay engages nitro in RUNUP_CHARGE', () => {
  const basePhys = new VehiclePhysics('trophy');
  const nitroPhys = new VehiclePhysics('trophy');
  for (let i = 0; i < 120 * 2; i++) {
    basePhys.step({ throttle: 1, brake: 0, lean: 0, nitro: false }, [], FIXED_DT);
    nitroPhys.step({ throttle: 1, brake: 0, lean: 0, nitro: true }, [], FIXED_DT);
  }
  assert.ok(nitroPhys.vx > basePhys.vx + 2.5, `Nitro speed ${nitroPhys.vx.toFixed(1)} > base ${basePhys.vx.toFixed(1)}`);
  assert.ok(nitroPhys.getNitroNorm() < basePhys.getNitroNorm(), 'Nitro gauge drains while boosting');

  // Autoplay enters RUNUP_BACKUP then transitions to RUNUP_CHARGE and fires Nitro when nitro > 30%
  const aiPhys = new VehiclePhysics('trophy');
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
  const midnight = computeTimeOfDayLighting('glacial', 'midnight', 0);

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

