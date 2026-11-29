import { AIStateLabel, CollectibleItem, ControlInput } from './types';
import { terrainHeightAt, terrainSlopeAt } from './terrain';
import { VehiclePhysics } from './physics';

const LOOKAHEAD_DISTANCES = [3, 6, 10, 15, 22, 29, 37, 45];
const GRAVITY = 16.8;

export interface AutoplayOutput {
  input: ControlInput;
  stateLabel: AIStateLabel;
}

export class PredictiveAutoplay {
  private stuckTimer = 0;
  private reverseRockTimer = 0;

  public reset(): void {
    this.stuckTimer = 0;
    this.reverseRockTimer = 0;
  }

  public compute(
    physics: VehiclePhysics,
    collectibles: CollectibleItem[],
    dt: number
  ): AutoplayOutput {
    const x = physics.x;
    const vx = physics.vx;
    const angle = physics.angle;

    // 1. Stuck / Reverse-Rock Recovery
    if (this.reverseRockTimer > 0) {
      this.reverseRockTimer -= dt;
      return {
        input: { throttle: 0, brake: 0.9, lean: -0.6 },
        stateLabel: 'RECOVERING',
      };
    }

    if (physics.groundedCount > 0 && vx < 1.1 && physics.fuel > 0) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 1.15) {
        this.stuckTimer = 0;
        this.reverseRockTimer = 0.65;
        return {
          input: { throttle: 0, brake: 0.9, lean: -0.6 },
          stateLabel: 'RECOVERING',
        };
      }
    } else {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 2);
    }

    // 2. Excess Wheelie / Over-Pitch Guard on Ground
    if (physics.groundedCount > 0 && angle > 0.56) {
      return {
        input: {
          throttle: 0.1,
          brake: angle > 0.72 ? 0.55 : 0.25,
          lean: -1.0,
        },
        stateLabel: 'RECOVERING',
      };
    }

    // 3. In-Air Ballistic Landing-Zone Alignment (PD Pitch Controller)
    if (physics.groundedCount === 0) {
      const landX = this.predictLandingX(physics);
      const landSlope = terrainSlopeAt(landX);
      const targetAngle = Math.max(-0.62, Math.min(0.62, Math.atan(landSlope)));
      let err = targetAngle - angle;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;

      const pd = err * 4.2 - physics.angularVel * 0.78;
      const lean = Math.max(-1, Math.min(1, pd));

      return {
        input: {
          throttle: 0,
          brake: 0,
          lean,
        },
        stateLabel: 'AIR ALIGN',
      };
    }

    // 4. 8-Point Terrain Look-Ahead Scanner
    const slopes: number[] = [];
    const heights: number[] = [];
    for (let i = 0; i < LOOKAHEAD_DISTANCES.length; i++) {
      const lx = x + LOOKAHEAD_DISTANCES[i];
      heights.push(terrainHeightAt(lx));
      slopes.push(terrainSlopeAt(lx));
    }

    const slopeNow = terrainSlopeAt(x);
    const nearSlope = (slopes[0] + slopes[1]) * 0.5;
    const midSlope = (slopes[2] + slopes[3] + slopes[4]) / 3;
    const farSlope = (slopes[5] + slopes[6] + slopes[7]) / 3;

    // Detect sharp convex crest ahead (rising then dropping sharply)
    let sharpCrestRisk = 0;
    for (let i = 0; i < 4; i++) {
      const drop = slopes[i] - slopes[i + 2];
      if (slopes[i] > 0.16 && slopes[i + 2] < -0.14 && drop > 0.44) {
        sharpCrestRisk = Math.max(sharpCrestRisk, drop);
      }
    }
    if (slopeNow > 0.22 && slopes[1] < -0.15) {
      sharpCrestRisk = Math.max(sharpCrestRisk, slopeNow - slopes[1]);
    }

    // 5. Fuel Priority Target Check
    const fuelNorm = physics.fuel / physics.spec.fuelCapacity;
    let upcomingFuelDist = Infinity;
    for (const c of collectibles) {
      if (!c.collected && c.type === 'fuel' && c.x > x - 1 && c.x - x < 52) {
        upcomingFuelDist = Math.min(upcomingFuelDist, c.x - x);
      }
    }

    if (fuelNorm < 0.6 && upcomingFuelDist < 42) {
      const targetFuelSpeed = upcomingFuelDist < 18 ? 12.5 : 15.0;
      const speedErr = targetFuelSpeed - vx;
      const throttle = speedErr > 0 ? Math.min(1, speedErr * 0.35 + 0.3) : 0.12;
      const brake = speedErr < -2.2 ? Math.min(0.65, (-speedErr - 2.2) * 0.18) : 0;
      return {
        input: { throttle, brake, lean: nearSlope > 0.15 ? -0.3 : 0 },
        stateLabel: 'FUEL TARGET',
      };
    }

    // 6. Adaptive Speed & Crest Feathering
    if (sharpCrestRisk > 0.46 && vx > 15.0) {
      const excess = vx - 14.5;
      return {
        input: {
          throttle: excess > 3.5 ? 0 : 0.25,
          brake: excess > 2.5 ? Math.min(0.6, excess * 0.12) : 0,
          lean: -0.45,
        },
        stateLabel: 'CREST FEATHER',
      };
    }

    // 7. Steep Climb Torque vs Full Send
    const climbing = slopeNow > 0.18 || nearSlope > 0.22 || midSlope > 0.22;
    if (climbing) {
      // Lean nose slightly forward to plant front tires on steep climbs
      const lean = slopeNow > 0.26 || angle > 0.28 ? -0.42 : -0.15;
      return {
        input: {
          throttle: 1.0,
          brake: 0,
          lean,
        },
        stateLabel: 'CLIMB TORQUE',
      };
    }

    // Smooth valley / fast cruise control (build momentum before distant hills)
    const maxSafeCruise = farSlope < -0.2 ? 19.5 : 24.5;
    const speedErr = maxSafeCruise - vx;
    const throttle = speedErr > -0.5 ? Math.max(0.45, Math.min(1.0, speedErr * 0.3 + 0.72)) : 0.2;
    const brake = speedErr < -4.0 ? Math.min(0.45, (-speedErr - 4.0) * 0.1) : 0;

    return {
      input: {
        throttle,
        brake,
        lean: midSlope > 0.2 ? -0.2 : 0,
      },
      stateLabel: 'FULL SEND',
    };
  }

  private predictLandingX(physics: VehiclePhysics): number {
    let px = physics.x;
    let py = physics.y;
    let pvx = physics.vx;
    let pvy = physics.vy;
    const dt = 0.05;

    for (let i = 0; i < 40; i++) {
      pvy -= GRAVITY * dt;
      px += pvx * dt;
      py += pvy * dt;
      const gy = terrainHeightAt(px);
      if (py <= gy + 0.65) {
        return px;
      }
    }
    return px;
  }
}
