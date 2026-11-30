import { AIStateLabel, CollectibleItem, ControlInput, LookAheadSample } from './types';
import { terrainHeightAt, terrainSlopeAt } from './terrain';
import { VehiclePhysics } from './physics';
import { PROP_CHUNK_WIDTH, getBridgeSpanForChunk } from './props';

const LOOKAHEAD_DISTANCES = [5, 10, 15, 21, 27, 33, 39, 45];
const GRAVITY = 16.8;
const DEG50_RAD = (50 * Math.PI) / 180;

export type AutoplayMode =
  | 'CRUISE'
  | 'MOMENTUM_CHARGE'
  | 'CREST_FEATHER'
  | 'AIR_ALIGN'
  | 'RUNUP_BACKUP'
  | 'RUNUP_CHARGE'
  | 'TIP_RECOVERY';

export interface AutoplayOutput {
  input: ControlInput;
  stateLabel: AIStateLabel;
  mode: AutoplayMode;
}

export class PredictiveAutoplay {
  public mode: AutoplayMode = 'CRUISE';
  public hillRetryCount = 0;

  // Rolling 2.5s stall-window progress tracker
  private windowInitialized = false;
  private maxX = 0;
  private progressWindowTimer = 0;
  private progressWindowStartX = 0;
  private slipBackTimer = 0;

  // Run-up backup / charge state
  private backupStartX = 0;
  private backupTimer = 0;
  private backupTargetDist = 12;
  private backupMaxTime = 1.6;
  private chargeOriginMaxX = 0;
  private chargeTimer = 0;

  // Tip-over / anti-freeze recovery state
  private tipDetectTimer = 0;
  private tipRecoveryTimer = 0;
  private tipStartX = 0;
  private tipInitialSign = 1; // +1 = rear tail tipped, -1 = front nose tipped
  private nitroEngaged = false;

  public reset(): void {
    this.mode = 'CRUISE';
    this.hillRetryCount = 0;
    this.windowInitialized = false;
    this.maxX = 0;
    this.progressWindowTimer = 0;
    this.progressWindowStartX = 0;
    this.slipBackTimer = 0;
    this.backupStartX = 0;
    this.backupTimer = 0;
    this.backupTargetDist = 12;
    this.backupMaxTime = 1.6;
    this.chargeOriginMaxX = 0;
    this.chargeTimer = 0;
    this.tipDetectTimer = 0;
    this.tipRecoveryTimer = 0;
    this.tipStartX = 0;
    this.tipInitialSign = 1;
    this.nitroEngaged = false;
  }

  public sampleLookAheadPoints(x: number, out?: LookAheadSample[]): LookAheadSample[] {
    const target = out ?? [];
    target.length = 0;
    for (let i = 0; i < LOOKAHEAD_DISTANCES.length; i++) {
      const dx = LOOKAHEAD_DISTANCES[i];
      const lx = x + dx;
      target.push({
        dx,
        x: lx,
        y: terrainHeightAt(lx),
        slope: terrainSlopeAt(lx),
      });
    }
    return target;
  }

  public compute(
    physics: VehiclePhysics,
    collectibles: CollectibleItem[],
    dt: number,
    ecoMode = false
  ): AutoplayOutput {
    const x = physics.x;
    const vx = physics.vx;
    const speed = Math.hypot(vx, physics.vy);
    const slopeNow = terrainSlopeAt(x);
    const relPitch = physics.relativePitch;

    if (!this.windowInitialized) {
      this.windowInitialized = true;
      this.maxX = x;
      this.progressWindowStartX = x;
      this.progressWindowTimer = 0;
    }

    // Reset hill retry counter once vehicle advances > 8m past its previous high-water mark
    if (x > this.maxX + 8.0) {
      this.hillRetryCount = 0;
    }
    if (x > this.maxX) {
      this.maxX = x;
    }

    // ------------------------------------------------------------------
    // 1. TIP_RECOVERY Detection & Active Self-Righting / Anti-Freeze
    // ------------------------------------------------------------------
    const tippedByPitch = Math.abs(relPitch) > DEG50_RAD && speed < 1.5;
    const tippedByChassis =
      physics.chassisContactActive &&
      physics.groundedWheelCount < physics.totalWheelCount &&
      speed < 1.6;
    const currentlyTipped = tippedByPitch || tippedByChassis || physics.isTippedOnEnd;

    if (this.mode === 'TIP_RECOVERY') {
      this.tipRecoveryTimer += dt;

      // Hard anti-freeze failsafe: if pinned > 3.5s with zero meaningful progress, trigger clean wreck
      if (this.tipRecoveryTimer > 3.5 && Math.abs(x - this.tipStartX) < 1.2) {
        physics.triggerWreck();
        return {
          input: { throttle: 0, brake: 0, lean: 0 },
          stateLabel: 'TIP RECOVERY',
          mode: 'TIP_RECOVERY',
        };
      }

      // Settled cleanly back onto all wheels!
      if (
        !currentlyTipped &&
        physics.groundedWheelCount >= Math.ceil(physics.totalWheelCount * 0.5) &&
        Math.abs(relPitch) < 0.62
      ) {
        this.tipDetectTimer = 0;
        this.tipRecoveryTimer = 0;
        this.mode = 'CRUISE';
      } else {
        // Directional self-righting + 1.5s oscillating rock cycle
        // Tail-stand (+1): lean=-1 + brake (rear tire pulls backward -> nose-down torque)
        // Nose-stand (-1): lean=+1 + throttle (front tire pushes forward -> nose-up torque)
        let leanDir = this.tipInitialSign >= 0 ? -1.0 : 1.0;
        let throttle = this.tipInitialSign >= 0 ? 0 : 0.45;
        let brake = this.tipInitialSign >= 0 ? 0.45 : 0;

        if (this.tipRecoveryTimer > 1.5) {
          const cycle = Math.floor((this.tipRecoveryTimer - 1.5) / 0.35) % 2;
          if (cycle === 0) {
            leanDir = this.tipInitialSign >= 0 ? -1.0 : 1.0;
            throttle = this.tipInitialSign >= 0 ? 0 : 0.75;
            brake = this.tipInitialSign >= 0 ? 0.75 : 0;
          } else {
            leanDir = this.tipInitialSign >= 0 ? 1.0 : -1.0;
            throttle = this.tipInitialSign >= 0 ? 0.65 : 0;
            brake = this.tipInitialSign >= 0 ? 0 : 0.65;
          }
        }

        return {
          input: { throttle, brake, lean: leanDir },
          stateLabel: 'TIP RECOVERY',
          mode: 'TIP_RECOVERY',
        };
      }
    } else if (currentlyTipped) {
      this.tipDetectTimer += dt;
      const threshold = tippedByChassis ? 0.25 : 0.35;
      if (this.tipDetectTimer >= threshold) {
        this.mode = 'TIP_RECOVERY';
        this.tipRecoveryTimer = 0;
        this.tipStartX = x;
        this.tipInitialSign = relPitch >= 0 ? 1 : -1;
        const leanDir = this.tipInitialSign >= 0 ? -1.0 : 1.0;
        const throttle = this.tipInitialSign >= 0 ? 0 : 0.45;
        const brake = this.tipInitialSign >= 0 ? 0.45 : 0;
        return {
          input: { throttle, brake, lean: leanDir },
          stateLabel: 'TIP RECOVERY',
          mode: 'TIP_RECOVERY',
        };
      }
    } else {
      this.tipDetectTimer = Math.max(0, this.tipDetectTimer - dt * 3);
    }

    // ------------------------------------------------------------------
    // 2. RUNUP_BACKUP State (Escalating Reverse Run-Up with Safety Guard)
    // ------------------------------------------------------------------
    if (this.mode === 'RUNUP_BACKUP') {
      this.backupTimer += dt;
      const backedDist = this.backupStartX - x;

      // Monitor terrain behind (-2m to -12m) & chassis pitch
      const slopeBehindNear = terrainSlopeAt(x - 3);
      const slopeBehindMid = terrainSlopeAt(x - 7);
      const slopeBehindFar = terrainSlopeAt(x - 11);
      const steepWallBehind =
        slopeBehindNear < -0.56 || slopeBehindMid < -0.62 || slopeBehindFar < -0.66;
      const reachedValleyBottom =
        backedDist >= 4.5 && slopeNow < 0.05 && slopeBehindNear <= 0.04;
      const unsafeBackwardPitch = relPitch < -0.65 || relPitch > 0.72;
      const hitLeftBound = x <= -5.0;

      if (
        backedDist >= this.backupTargetDist ||
        this.backupTimer >= this.backupMaxTime ||
        steepWallBehind ||
        reachedValleyBottom ||
        unsafeBackwardPitch ||
        hitLeftBound
      ) {
        this.mode = 'RUNUP_CHARGE';
        this.chargeTimer = 0;
        this.chargeOriginMaxX = this.maxX;
        this.progressWindowTimer = 0;
        this.progressWindowStartX = x;
      } else {
        // Keep chassis stable while reversing smoothly
        const pitchErr = Math.atan(slopeNow) - physics.angle;
        const lean = Math.max(-0.8, Math.min(0.8, pitchErr * 2.2 - physics.angularVel * 0.45));
        const attemptBadge = Math.min(3, Math.max(1, this.hillRetryCount));
        return {
          input: { throttle: 0, brake: 1.0, lean },
          stateLabel: `RUN-UP BACKUP (${attemptBadge}/3)`,
          mode: 'RUNUP_BACKUP',
        };
      }
    }

    // ------------------------------------------------------------------
    // 3. RUNUP_CHARGE State (Full Send + Anti-Wheelie Nose-Down Control)
    // ------------------------------------------------------------------
    if (this.mode === 'RUNUP_CHARGE') {
      this.chargeTimer += dt;

      // If airborne during charge, cut nitro and align smoothly for landing
      if (physics.groundedWheelCount === 0) {
        this.nitroEngaged = false;
        return this.computeAirAlign(physics, 'RUNUP_CHARGE');
      }

      const clearedHill = x >= this.chargeOriginMaxX + 6.0 || (this.chargeTimer > 1.2 && slopeNow < 0.02 && vx > 8);
      if (clearedHill) {
        this.mode = 'CRUISE';
        this.nitroEngaged = false;
        this.progressWindowTimer = 0;
        this.progressWindowStartX = x;
      } else {
        // Check if stalled again during this charge (after initial acceleration window)
        if (this.chargeTimer > 2.2 && vx < 1.8 && slopeNow > 0.14 && physics.fuel > 0) {
          this.nitroEngaged = false;
          this.enterRunupBackup(x);
          const attemptBadge = Math.min(3, Math.max(1, this.hillRetryCount));
          return {
            input: { throttle: 0, brake: 1.0, lean: -0.3, nitro: false },
            stateLabel: `RUN-UP BACKUP (${attemptBadge}/3)`,
            mode: 'RUNUP_BACKUP',
          };
        }

        const nitroNorm = physics.getNitroNorm();
        const slopeAheadNear = terrainSlopeAt(x + 6);
        const crestImmediate = slopeNow > 0.22 && slopeAheadNear < -0.15;
        if (crestImmediate || nitroNorm < 8 || Math.abs(relPitch) > 0.42) {
          this.nitroEngaged = false;
        } else if (nitroNorm > 30 && physics.groundedWheelCount > 0) {
          this.nitroEngaged = true;
        }

        // 100% Full Throttle + Active Anti-Wheelie Nose-Down Alignment
        const targetAngle = Math.max(-0.55, Math.min(0.58, Math.atan(slopeNow) - 0.07));
        const err = targetAngle - physics.angle;
        const antiWheelieLean = Math.max(
          -1.0,
          Math.min(0.35, err * 3.2 - physics.angularVel * 0.55 - (relPitch > 0.28 ? 0.5 : 0))
        );
        return {
          input: { throttle: 1.0, brake: 0, lean: antiWheelieLean, nitro: this.nitroEngaged },
          stateLabel: 'FULL SEND',
          mode: 'RUNUP_CHARGE',
        };
      }
    }

    // ------------------------------------------------------------------
    // 4. Rolling 2.5s Stall Detection (while grounded)
    // ------------------------------------------------------------------
    if (physics.groundedWheelCount > 0 && physics.fuel > 0) {
      this.progressWindowTimer += dt;

      // Fast slip-back trigger if sliding backward down an uphill slope
      if (vx < -0.75 && slopeNow > 0.14) {
        this.slipBackTimer += dt;
      } else {
        this.slipBackTimer = Math.max(0, this.slipBackTimer - dt * 2);
      }

      if (this.slipBackTimer > 0.7) {
        this.slipBackTimer = 0;
        this.enterRunupBackup(x);
        const attemptBadge = Math.min(3, Math.max(1, this.hillRetryCount));
        return {
          input: { throttle: 0, brake: 1.0, lean: -0.3 },
          stateLabel: `RUN-UP BACKUP (${attemptBadge}/3)`,
          mode: 'RUNUP_BACKUP',
        };
      }

      if (this.progressWindowTimer >= 2.5) {
        const windowProgress = x - this.progressWindowStartX;
        this.progressWindowTimer = 0;
        this.progressWindowStartX = x;

        const stalledOnHill =
          windowProgress < 2.0 || (vx < 2.5 && slopeNow > 0.10);
        if (stalledOnHill) {
          this.enterRunupBackup(x);
          const attemptBadge = Math.min(3, Math.max(1, this.hillRetryCount));
          return {
            input: { throttle: 0, brake: 1.0, lean: -0.3 },
            stateLabel: `RUN-UP BACKUP (${attemptBadge}/3)`,
            mode: 'RUNUP_BACKUP',
          };
        }
      }
    } else {
      this.progressWindowTimer = 0;
      this.progressWindowStartX = x;
      this.slipBackTimer = 0;
    }

    // ------------------------------------------------------------------
    // 5. AIR_ALIGN (Ballistic Landing-Zone PD Controller)
    // ------------------------------------------------------------------
    if (physics.groundedWheelCount === 0) {
      this.mode = 'AIR_ALIGN';
      return this.computeAirAlign(physics, 'AIR_ALIGN');
    }

    // ------------------------------------------------------------------
    // 6. 8-Point Terrain Look-Ahead Scanner (5m to 45m)
    // ------------------------------------------------------------------
    const heights: number[] = [];
    const slopes: number[] = [];
    for (let i = 0; i < LOOKAHEAD_DISTANCES.length; i++) {
      const lx = x + LOOKAHEAD_DISTANCES[i];
      heights.push(terrainHeightAt(lx));
      slopes.push(terrainSlopeAt(lx));
    }

    const baseHeight = terrainHeightAt(x);
    const maxLookHeight = Math.max(...heights);
    const cumulativeClimb = maxLookHeight - baseHeight;
    const nearSlope = (slopes[0] + slopes[1]) * 0.5;
    const midSlope = (slopes[2] + slopes[3] + slopes[4]) / 3;
    const farSlope = (slopes[5] + slopes[6] + slopes[7]) / 3;
    const peakForwardSlope = Math.max(slopeNow, ...slopes.slice(0, 5));

    // Detect sharp blind convex crest immediately ahead
    let sharpCrestRisk = 0;
    for (let i = 0; i < 4; i++) {
      const drop = slopes[i] - slopes[i + 2];
      if (slopes[i] > 0.22 && slopes[i + 2] < -0.18 && drop > 0.5) {
        sharpCrestRisk = Math.max(sharpCrestRisk, drop);
      }
    }
    if (slopeNow > 0.24 && slopes[0] < -0.18) {
      sharpCrestRisk = Math.max(sharpCrestRisk, slopeNow - slopes[0]);
    }

    // Fuel Priority Target Check
    const fuelNorm = physics.fuel / physics.getEffectiveFuelCapacity();
    let upcomingFuelDist = Infinity;
    for (const c of collectibles) {
      if (!c.collected && c.type === 'fuel' && c.x > x - 1 && c.x - x < 52) {
        upcomingFuelDist = Math.min(upcomingFuelDist, c.x - x);
      }
    }

    if (fuelNorm < (ecoMode ? 0.75 : 0.58) && upcomingFuelDist < (ecoMode ? 50 : 42)) {
      this.mode = 'CRUISE';
      this.nitroEngaged = false;
      const targetFuelSpeed = upcomingFuelDist < 18 ? 13.0 : 15.5;
      const speedErr = targetFuelSpeed - vx;
      const throttle = speedErr > 0 ? Math.min(1, speedErr * 0.35 + 0.35) : 0.15;
      const brake = speedErr < -2.4 ? Math.min(0.6, (-speedErr - 2.4) * 0.18) : 0;
      return {
        input: { throttle, brake, lean: nearSlope > 0.15 ? -0.3 : 0, nitro: false },
        stateLabel: 'FUEL TARGET',
        mode: 'CRUISE',
      };
    }

    // Proactive Steep-Hill Pre-Charge (MOMENTUM_CHARGE)
    // Never brake in a valley before a big climb — hold 100% throttle early!
    const bigHillAhead =
      cumulativeClimb >= 3.2 ||
      peakForwardSlope >= 0.32 ||
      nearSlope >= 0.20 ||
      midSlope >= 0.22 ||
      slopeNow >= 0.16;

    // Anti-wheelie calibration for high-torque EV & lightweight Twin-Turbo sand rail
    const isHighWheelieRig =
      physics.spec.id === 'sand-rail' || physics.spec.id === 'cyber-rover';
    const wheelieGuardPitch = isHighWheelieRig ? 0.18 : 0.26;
    const throttleClamp =
      isHighWheelieRig && relPitch > 0.34 ? 0.62 : 1.0;

    if (bigHillAhead && !(sharpCrestRisk > 0.54 && vx > 17.5 && slopeNow > 0.24)) {
      this.mode = 'MOMENTUM_CHARGE';
      const nitroNorm = physics.getNitroNorm();
      const steepClimbNeed = ecoMode
        ? peakForwardSlope >= 0.42 && slopeNow >= 0.28
        : slopeNow >= 0.22 || nearSlope >= 0.28 || cumulativeClimb >= 5.2;
      if (sharpCrestRisk >= 0.42 || nitroNorm < (ecoMode ? 30 : 10) || Math.abs(relPitch) > 0.36) {
        this.nitroEngaged = false;
      } else if (steepClimbNeed && nitroNorm > (ecoMode ? 45 : 30) && physics.groundedWheelCount > 0) {
        this.nitroEngaged = true;
      }

      const targetAngle = Math.max(-0.5, Math.min(0.55, Math.atan(slopeNow) - (isHighWheelieRig ? 0.08 : 0.05)));
      const err = targetAngle - physics.angle;
      const lean = Math.max(
        -0.95,
        Math.min(0.3, err * 3.0 - physics.angularVel * 0.48 - (relPitch > wheelieGuardPitch ? 0.48 : 0))
      );
      return {
        input: { throttle: throttleClamp, brake: 0, lean, nitro: this.nitroEngaged },
        stateLabel: 'MOMENTUM CHARGE',
        mode: 'MOMENTUM_CHARGE',
      };
    }

    this.nitroEngaged = false;

    // Crest Feathering (only on sharp crests without a major follow-up climb)
    if (sharpCrestRisk > 0.5 && vx > 15.5) {
      this.mode = 'CREST_FEATHER';
      const excess = vx - 14.5;
      return {
        input: {
          throttle: excess > 3.5 ? 0 : 0.28,
          brake: excess > 2.5 ? Math.min(0.55, excess * 0.12) : 0,
          lean: -0.45,
          nitro: false,
        },
        stateLabel: 'CREST FEATHER',
        mode: 'CREST_FEATHER',
      };
    }

    // Bridge Cross indicator check
    const bridgeSpan = getBridgeSpanForChunk(Math.floor(x / PROP_CHUNK_WIDTH));
    const onBridge = Boolean(bridgeSpan && x >= bridgeSpan.startX && x <= bridgeSpan.endX);

    // Normal Rolling Cruise (CRUISE)
    this.mode = 'CRUISE';
    const maxSafeCruise = ecoMode
      ? farSlope < -0.25
        ? 17.5
        : 20.5
      : farSlope < -0.25
      ? 20.5
      : 25.0;
    const speedErr = maxSafeCruise - vx;
    let throttle =
      speedErr > -0.5 ? Math.max(0.42, Math.min(ecoMode && slopeNow < 0.08 ? 0.78 : 1.0, speedErr * 0.3 + 0.72)) : 0.22;
    if (isHighWheelieRig && relPitch > 0.32) {
      throttle = Math.min(throttle, 0.58);
    }
    const brake = speedErr < -4.2 ? Math.min(0.4, (-speedErr - 4.2) * 0.1) : 0;

    return {
      input: {
        throttle,
        brake,
        lean: relPitch > wheelieGuardPitch ? -0.45 : midSlope > 0.18 ? -0.2 : 0,
      },
      stateLabel: onBridge ? 'BRIDGE CROSS' : 'CRUISE',
      mode: 'CRUISE',
    };
  }

  private enterRunupBackup(currentX: number): void {
    this.hillRetryCount++;
    this.mode = 'RUNUP_BACKUP';
    this.backupStartX = currentX;
    this.backupTimer = 0;

    if (this.hillRetryCount === 1) {
      this.backupTargetDist = 12; // Attempt 1: 10-14m
      this.backupMaxTime = 1.6;
    } else if (this.hillRetryCount === 2) {
      this.backupTargetDist = 21; // Attempt 2: 18-24m
      this.backupMaxTime = 2.4;
    } else {
      this.backupTargetDist = 30; // Attempt 3+: 26-34m
      this.backupMaxTime = 3.2;
    }
  }

  private computeAirAlign(
    physics: VehiclePhysics,
    activeMode: AutoplayMode
  ): AutoplayOutput {
    const landX = this.predictLandingX(physics);
    const landSlope = terrainSlopeAt(landX);
    const targetAngle = Math.max(-0.62, Math.min(0.62, Math.atan(landSlope)));
    let err = targetAngle - physics.angle;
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
      mode: activeMode,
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
