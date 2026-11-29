import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_WIDTH,
  generateChunkCollectibles,
  terrainHeightAt,
  terrainSlopeAt,
} from './terrain';
import { FIXED_DT, VehiclePhysics } from './physics';
import { PredictiveAutoplay } from './autoplay';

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
  const airOut = ai.compute(airPhys, [], FIXED_DT);
  assert.equal(airOut.stateLabel, 'AIR ALIGN');
  assert.ok(airOut.input.lean < 0, 'AI applies nose-down torque to level pitch');

  // Verify FUEL TARGET triggers when fuel < 55% near fuel canister
  const fuelPhys = new VehiclePhysics('trophy');
  fuelPhys.x = 150;
  fuelPhys.vx = 18;
  fuelPhys.fuel = 35;
  fuelPhys.groundedCount = 2;
  const fuelOut = ai.compute(
    fuelPhys,
    [{ id: 999, type: 'fuel', x: 165, y: terrainHeightAt(165) + 1, collected: false }],
    FIXED_DT
  );
  assert.equal(fuelOut.stateLabel, 'FUEL TARGET');
});
