import {
  AIStateLabel,
  AiPersonalityId,
  AutoplayDamageContext,
  CollectibleItem,
  ControlInput,
  HazardTelemetryForAI,
  LookAheadSample,
} from './types';
import { terrainHeightAt, terrainSlopeAt } from './terrain';
import { VehiclePhysics } from './physics';
import { PROP_CHUNK_WIDTH, getBridgeSpanForChunk } from './props';

const LOOKAHEAD_DISTANCES = [5, 10, 15, 21, 27, 33, 39, 45];
const GRAVITY = 16.8;
const DEG50_RAD = (50 * Math.PI) / 180;

function normalizeAngleDelta(d: number): number {
  let out = d;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

export type AutoplayMode =
  | 'CRUISE'
  | 'MOMENTUM_CHARGE'
  | 'CREST_FEATHER'
  | 'AIR_ALIGN'
  | 'STUNT_FLIP'
  | 'RUNUP_BACKUP'
  | 'RUNUP_CHARGE'
  | 'TIP_RECOVERY';

export interface AutoplayPackContext {
  inSlipstream?: boolean;
  slipstreamCharge?: number;
  rivalAheadClose?: boolean;
  gapToAheadMeters?: number;
}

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

  // Stunt Showman air-flip commitment tracker (unwrapped angle!)
  private stuntFlipDir: -1 | 0 | 1 = 0;
  private stuntFlipPrevAngle = 0;
  private stuntFlipAccumRad = 0;

  // Anti-thrashing hysteresis & micro-hop debounce timers
  private airborneTimer = 0;
  private momentumHoldTimer = 0;
  private crestHoldTimer = 0;
  private hazardHoldTimer = 0;
  private slipstreamHoldTimer = 0;
  private slipstreamCooldownTimer = 0;
  private lastTacticalTag: 'BOULDER' | 'ICE' | 'BRIDGE' | 'GEYSER' | null = null;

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
    this.stuntFlipDir = 0;
    this.stuntFlipPrevAngle = 0;
    this.stuntFlipAccumRad = 0;
    this.airborneTimer = 0;
    this.momentumHoldTimer = 0;
    this.crestHoldTimer = 0;
    this.hazardHoldTimer = 0;
    this.slipstreamHoldTimer = 0;
    this.slipstreamCooldownTimer = 0;
    this.lastTacticalTag = null;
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
    ecoMode = false,
    personality: AiPersonalityId = 'safe-explorer',
    packContext?: AutoplayPackContext,
    hazardContext?: HazardTelemetryForAI,
    damageContext?: AutoplayDamageContext
  ): AutoplayOutput {
    const out = this.computeCore(
      physics,
      collectibles,
      dt,
      ecoMode,
      personality,
      packContext,
      hazardContext
    );
    if (!damageContext || !damageContext.simulationActive) {
      return out;
    }
    // Mechanical preservation under Simulation Damage: hold off hot Nitro on flat ground
    // when Engine < 42%, and soften over-crest flat-out speed when Suspension/Tires < 38%.
    // Never hinder collapsing-bridge sprints or steep hill climbs.
    const urgentBridge = Boolean(
      hazardContext?.onCollapsingBridge ||
        (hazardContext?.collapsingBridgeAheadDist !== null &&
          hazardContext?.collapsingBridgeAheadDist !== undefined &&
          hazardContext.collapsingBridgeAheadDist < 36)
    );
    const slopeNow = terrainSlopeAt(physics.x);
    if (!urgentBridge) {
      if (damageContext.engine < 42 && out.input.nitro && slopeNow < 0.24) {
        out.input.nitro = false;
      }
      if (
        (damageContext.suspension < 38 || damageContext.tires < 35) &&
        physics.groundedWheelCount > 0 &&
        physics.vx > 20 &&
        slopeNow < 0.1
      ) {
        out.input.throttle = Math.min(out.input.throttle, 0.72);
        out.input.nitro = false;
      }
    }
    return out;
  }

  private computeCore(
    physics: VehiclePhysics,
    collectibles: CollectibleItem[],
    dt: number,
    ecoMode = false,
    personality: AiPersonalityId = 'safe-explorer',
    packContext?: AutoplayPackContext,
    hazardContext?: HazardTelemetryForAI
  ): AutoplayOutput {
    const x = physics.x;
    const vx = physics.vx;
    const speed = Math.hypot(vx, physics.vy);
    const slopeNow = terrainSlopeAt(x);
    const relPitch = physics.relativePitch;
    const groundYNow = terrainHeightAt(x);
    const altitudeNow = Math.max(0, physics.y - groundYNow);

    if (physics.groundedWheelCount > 0) {
      this.airborneTimer = 0;
      this.stuntFlipDir = 0;
      this.stuntFlipAccumRad = 0;
    } else {
      this.airborneTimer += dt;
    }

    this.momentumHoldTimer = Math.max(0, this.momentumHoldTimer - dt);
    this.crestHoldTimer = Math.max(0, this.crestHoldTimer - dt);
    this.hazardHoldTimer = Math.max(0, this.hazardHoldTimer - dt);
    this.slipstreamHoldTimer = Math.max(0, this.slipstreamHoldTimer - dt);
    this.slipstreamCooldownTimer = Math.max(0, this.slipstreamCooldownTimer - dt);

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
    // CRITICAL: NEVER engage mid-air during fast ballistic jumps!
    // Only engage when stopped/near-stopped OR actively scraping chassis/roof.
    // ------------------------------------------------------------------
    const nearStoppedOrContact = speed < 2.2 || physics.chassisContactActive;
    const tippedByPitch = nearStoppedOrContact && Math.abs(relPitch) > DEG50_RAD;
    const tippedByChassis =
      physics.chassisContactActive &&
      physics.groundedWheelCount < physics.totalWheelCount &&
      speed < 3.4;
    const tippedByEnd = nearStoppedOrContact && physics.isTippedOnEnd;
    const currentlyTipped = tippedByPitch || tippedByChassis || tippedByEnd;

    if (this.mode === 'TIP_RECOVERY') {
      this.tipRecoveryTimer += dt;
      this.nitroEngaged = false;

      // Hard anti-freeze failsafe: pinned > 3.5s at same spot OR > 4.4s upside-down without righting
      if (
        (this.tipRecoveryTimer > 3.5 && Math.abs(x - this.tipStartX) < 1.2) ||
        this.tipRecoveryTimer > 4.4
      ) {
        physics.triggerWreck();
        return {
          input: { throttle: 0, brake: 0, lean: 0 },
          stateLabel: 'TIP RECOVERY',
          mode: 'TIP_RECOVERY',
        };
      }

      // Settled cleanly back onto wheels!
      if (
        !currentlyTipped &&
        physics.groundedWheelCount >= Math.ceil(physics.totalWheelCount * 0.5) &&
        Math.abs(relPitch) < 0.58
      ) {
        this.tipDetectTimer = 0;
        this.tipRecoveryTimer = 0;
        this.mode = 'CRUISE';
      } else {
        // Directional self-righting; only pulse opposite if stalled and NOT already rotating back toward upright
        const movingTowardUpright =
          this.tipInitialSign >= 0 ? physics.angularVel < -0.15 : physics.angularVel > 0.15;
        let leanDir = this.tipInitialSign >= 0 ? -1.0 : 1.0;
        let throttle = this.tipInitialSign >= 0 ? 0 : 0.72;
        let brake = this.tipInitialSign >= 0 ? 0.72 : 0;

        if (
          this.tipRecoveryTimer > 1.1 &&
          !movingTowardUpright &&
          Math.abs(physics.angularVel) < 0.45
        ) {
          const cycle = Math.floor((this.tipRecoveryTimer - 1.1) / 0.35) % 2;
          if (cycle === 0) {
            leanDir = this.tipInitialSign >= 0 ? -1.0 : 1.0;
            throttle = this.tipInitialSign >= 0 ? 0 : 0.88;
            brake = this.tipInitialSign >= 0 ? 0.88 : 0;
          } else {
            leanDir = this.tipInitialSign >= 0 ? 1.0 : -1.0;
            throttle = this.tipInitialSign >= 0 ? 0.76 : 0;
            brake = this.tipInitialSign >= 0 ? 0 : 0.76;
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
        this.nitroEngaged = false;
        const leanDir = this.tipInitialSign >= 0 ? -1.0 : 1.0;
        const throttle = this.tipInitialSign >= 0 ? 0 : 0.48;
        const brake = this.tipInitialSign >= 0 ? 0.48 : 0;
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
    // 2. RUNUP_BACKUP State (Escalating Reverse Run-Up with Bridge/Hazard Guard)
    // ------------------------------------------------------------------
    if (this.mode === 'RUNUP_BACKUP') {
      this.backupTimer += dt;
      this.nitroEngaged = false;
      const backedDist = this.backupStartX - x;

      const slopeBehindNear = terrainSlopeAt(x - 3);
      const slopeBehindMid = terrainSlopeAt(x - 7);
      const slopeBehindFar = terrainSlopeAt(x - 11);
      const steepWallBehind =
        slopeBehindNear < -0.56 || slopeBehindMid < -0.62 || slopeBehindFar < -0.66;
      const reachedValleyBottom =
        backedDist >= 4.5 && slopeNow < 0.05 && slopeBehindNear <= 0.04;
      const unsafeBackwardPitch = relPitch < -0.65 || relPitch > 0.72;
      const hitLeftBound = x <= -5.0;

      // Never back onto a collapsing bridge or while an active boulder threatens immediately ahead
      const bridgeBehindSpan = getBridgeSpanForChunk(Math.floor((x - 6) / PROP_CHUNK_WIDTH));
      const reversingOntoBridge =
        Boolean(hazardContext?.onCollapsingBridge) ||
        Boolean(bridgeBehindSpan && x - 4 <= bridgeBehindSpan.endX && x >= bridgeBehindSpan.startX - 2);
      const boulderThreat =
        hazardContext?.boulderAheadDist !== null &&
        hazardContext?.boulderAheadDist !== undefined &&
        hazardContext.boulderAheadDist <= 14;

      if (
        backedDist >= this.backupTargetDist ||
        this.backupTimer >= this.backupMaxTime ||
        steepWallBehind ||
        reachedValleyBottom ||
        unsafeBackwardPitch ||
        hitLeftBound ||
        reversingOntoBridge ||
        boulderThreat
      ) {
        this.mode = 'RUNUP_CHARGE';
        this.chargeTimer = 0;
        this.chargeOriginMaxX = this.maxX;
        this.progressWindowTimer = 0;
        this.progressWindowStartX = x;
      } else {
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
    // 3. RUNUP_CHARGE State (Full Send + Anti-Wheelie + Eco-Fuel Discipline)
    // ------------------------------------------------------------------
    if (this.mode === 'RUNUP_CHARGE') {
      this.chargeTimer += dt;

      if (physics.groundedWheelCount === 0 && (this.airborneTimer >= 0.08 || altitudeNow > 0.42)) {
        this.nitroEngaged = false;
        return this.computeAirAlign(physics, 'RUNUP_CHARGE');
      }

      const clearedHill =
        x >= this.chargeOriginMaxX + 6.0 ||
        (this.chargeTimer > 1.2 && slopeNow < 0.02 && vx > 8);
      if (clearedHill) {
        this.mode = 'CRUISE';
        this.nitroEngaged = false;
        this.progressWindowTimer = 0;
        this.progressWindowStartX = x;
      } else {
        if (this.chargeTimer > 2.2 && vx < 1.8 && slopeNow > 0.14 && physics.fuel > 0 && !hazardContext?.onCollapsingBridge) {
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
        if (
          crestImmediate ||
          nitroNorm < 8 ||
          Math.abs(relPitch) > 0.40 ||
          (ecoMode && slopeNow < 0.24)
        ) {
          this.nitroEngaged = false;
        } else if (
          (!ecoMode || slopeNow >= 0.28) &&
          nitroNorm > (ecoMode ? 45 : 30) &&
          physics.groundedWheelCount > 0
        ) {
          this.nitroEngaged = true;
        }

        const targetAngle = Math.max(-0.55, Math.min(0.58, Math.atan(slopeNow) - 0.07));
        const err = targetAngle - physics.angle;
        const antiWheelieLean = Math.max(
          -1.0,
          Math.min(0.35, err * 3.2 - physics.angularVel * 0.55 - (relPitch > 0.26 ? 0.55 : 0))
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

      if (vx < -0.75 && slopeNow > 0.14) {
        this.slipBackTimer += dt;
      } else {
        this.slipBackTimer = Math.max(0, this.slipBackTimer - dt * 2);
      }

      if (this.slipBackTimer > 0.7 && !hazardContext?.onCollapsingBridge) {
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
        if (stalledOnHill && !hazardContext?.onCollapsingBridge) {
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
    // 5. AIR_ALIGN / STUNT_FLIP (Debounced for micro-hops; instant for real air)
    // ------------------------------------------------------------------
    const trulyAirborne =
      physics.groundedWheelCount === 0 &&
      (this.airborneTimer >= 0.09 || altitudeNow > 0.45);
    if (trulyAirborne) {
      this.nitroEngaged = false;
      if (
        hazardContext?.geyserAheadDist !== null &&
        hazardContext?.geyserAheadDist !== undefined &&
        Math.abs(hazardContext.geyserAheadDist) < 3.5 &&
        hazardContext.geyserPhase === 'erupting' &&
        personality === 'safe-explorer'
      ) {
        return this.computeAirAlign(physics, 'AIR_ALIGN');
      }
      return this.computeAirControl(physics, personality, ecoMode, 'AIR_ALIGN', hazardContext);
    }

    // ------------------------------------------------------------------
    // 5.5. Prompt 12 Hazard Tactical Overrides (with dwell hysteresis)
    // ------------------------------------------------------------------
    if (hazardContext) {
      // A. Collapsing Bridge Sprint: maintain 100% throttle + Nitro (!ecoMode & >= 18%)
      const onOrNearCollapsing =
        hazardContext.onCollapsingBridge ||
        (hazardContext.collapsingBridgeAheadDist !== null &&
          hazardContext.collapsingBridgeAheadDist < (this.lastTacticalTag === 'BRIDGE' ? 21 : 18));
      if (onOrNearCollapsing) {
        this.mode = 'MOMENTUM_CHARGE';
        this.lastTacticalTag = 'BRIDGE';
        this.hazardHoldTimer = 0.28;
        const canNitro = !ecoMode && physics.getNitroNorm() >= 18 && Math.abs(relPitch) < 0.34;
        const targetAngle = Math.max(-0.42, Math.min(0.42, Math.atan(slopeNow) - 0.03));
        const err = targetAngle - physics.angle;
        const lean = Math.max(-0.75, Math.min(0.3, err * 3.0 - physics.angularVel * 0.48));
        return {
          input: { throttle: 1.0, brake: 0, lean, nitro: canNitro },
          stateLabel: 'BRIDGE SPRINT',
          mode: 'MOMENTUM_CHARGE',
        };
      }

      // B. Rockslide Boulder Evade: time entry or clear downhill rockfall safely
      const boulderEnter =
        hazardContext.boulderAheadDist !== null &&
        hazardContext.boulderAheadDist >= 0.6 &&
        hazardContext.boulderAheadDist <= (this.lastTacticalTag === 'BOULDER' ? 29 : 25);
      if (boulderEnter && hazardContext.boulderAheadDist !== null) {
        this.mode = 'CREST_FEATHER';
        this.lastTacticalTag = 'BOULDER';
        this.hazardHoldTimer = 0.25;
        const bDist = hazardContext.boulderAheadDist;
        const closingVel = Math.max(2, vx - hazardContext.boulderSpeedVx);
        const tti = bDist / closingVel;
        const canBurstClear =
          bDist < 7.2 && vx > 12.5 && !ecoMode && physics.getNitroNorm() >= 22 && Math.abs(relPitch) < 0.28;
        const shouldYieldBrake = !canBurstClear && bDist < 12.5 && tti < 0.85 && vx > 7.5;
        const targetAngle = Math.max(-0.4, Math.min(0.45, Math.atan(slopeNow) - 0.02));
        const lean = Math.max(
          -0.65,
          Math.min(0.35, (targetAngle - physics.angle) * 2.6 - physics.angularVel * 0.45)
        );
        return {
          input: {
            throttle: canBurstClear ? 1.0 : shouldYieldBrake ? 0.12 : vx < 8.5 ? 0.68 : 0.42,
            brake: shouldYieldBrake ? 0.48 : 0,
            lean,
            nitro: canBurstClear,
          },
          stateLabel: 'BOULDER EVADE',
          mode: 'CREST_FEATHER',
        };
      }

      // C. Aurora Black Ice Feather: smooth throttle cap & gentle pitch damping
      const iceEnter =
        hazardContext.onBlackIce ||
        (hazardContext.blackIceAheadDist !== null &&
          hazardContext.blackIceAheadDist < (this.lastTacticalTag === 'ICE' ? 15 : 12));
      if (iceEnter) {
        this.mode = 'CRUISE';
        this.lastTacticalTag = 'ICE';
        this.hazardHoldTimer = 0.25;
        const maxIceSpeed = personality === 'speedrunner' ? 23.0 : 18.5;
        const climbNeed = slopeNow > 0.24 ? 0.22 : 0;
        const throttle = vx > maxIceSpeed ? 0.25 : Math.min(1.0, 0.7 + climbNeed);
        const brake = vx > maxIceSpeed + 4.2 ? 0.22 : 0;
        const targetAngle = Math.max(-0.35, Math.min(0.35, Math.atan(slopeNow)));
        const lean = Math.max(
          -0.65,
          Math.min(0.45, (targetAngle - physics.angle) * 2.5 - physics.angularVel * 0.45)
        );
        return {
          input: { throttle, brake, lean, nitro: false },
          stateLabel: 'ICE FEATHER',
          mode: 'CRUISE',
        };
      }

      // D. Volcanic Geyser tactical decision
      if (
        hazardContext.geyserAheadDist !== null &&
        hazardContext.geyserAheadDist > 1.5 &&
        hazardContext.geyserAheadDist < (this.lastTacticalTag === 'GEYSER' ? 19 : 16) &&
        hazardContext.geyserPhase === 'telegraph'
      ) {
        this.lastTacticalTag = 'GEYSER';
        if (personality === 'safe-explorer' && vx > 10.5) {
          this.crestHoldTimer = Math.max(this.crestHoldTimer, 0.25);
          return {
            input: { throttle: 0.2, brake: 0.48, lean: -0.1, nitro: false },
            stateLabel: 'CREST FEATHER',
            mode: 'CREST_FEATHER',
          };
        } else if (personality === 'stunt-showman') {
          this.momentumHoldTimer = Math.max(this.momentumHoldTimer, 0.28);
          return {
            input: {
              throttle: 1.0,
              brake: 0,
              lean: 0.08,
              nitro: !ecoMode && physics.getNitroNorm() > 30 && Math.abs(relPitch) < 0.28,
            },
            stateLabel: 'MOMENTUM CHARGE',
            mode: 'MOMENTUM_CHARGE',
          };
        }
      }
    }
    this.lastTacticalTag = null;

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

    const baseHeight = groundYNow;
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

    // Fuel Priority Target Check: hug crests smoothly so car never vaults OVER fuel canisters
    const fuelNorm = physics.fuel / physics.getEffectiveFuelCapacity();
    let upcomingFuelDist = Infinity;
    for (const c of collectibles) {
      if (!c.collected && c.type === 'fuel' && c.x > x - 1 && c.x - x < 52) {
        upcomingFuelDist = Math.min(upcomingFuelDist, c.x - x);
      }
    }

    if (fuelNorm < (ecoMode ? 0.78 : 0.60) && upcomingFuelDist < (ecoMode ? 50 : 42)) {
      this.mode = 'CRUISE';
      this.nitroEngaged = false;
      const crestAheadSoon = sharpCrestRisk > 0.36 && upcomingFuelDist < 22;
      const targetFuelSpeed = crestAheadSoon ? 11.2 : upcomingFuelDist < 18 ? 13.0 : 15.2;
      const speedErr = targetFuelSpeed - vx;
      const throttle = speedErr > 0 ? Math.min(1, speedErr * 0.35 + 0.35) : 0.14;
      const brake = speedErr < -2.0 ? Math.min(0.6, (-speedErr - 2.0) * 0.2) : 0;
      const pitchFollow = Math.max(
        -0.5,
        Math.min(0.35, (Math.atan(slopeNow) - physics.angle) * 2.2 - physics.angularVel * 0.4)
      );
      return {
        input: { throttle, brake, lean: pitchFollow, nitro: false },
        stateLabel: 'FUEL TARGET',
        mode: 'CRUISE',
      };
    }

    // Pack Slipstream Pass: hysteresis hold + cooldown prevents 60ms chatter while overtaking
    const slipCharge = packContext?.slipstreamCharge ?? 0;
    const nitroNormNow = physics.getNitroNorm();
    const enterSlipPass =
      !ecoMode &&
      this.slipstreamCooldownTimer <= 0 &&
      Boolean(packContext?.inSlipstream) &&
      slipCharge >= 0.65 &&
      nitroNormNow > 24 &&
      sharpCrestRisk < 0.42 &&
      Math.abs(relPitch) < 0.30;
    const staySlipPass =
      !ecoMode &&
      this.slipstreamHoldTimer > 0 &&
      nitroNormNow > 10 &&
      sharpCrestRisk < 0.54 &&
      Math.abs(relPitch) < 0.40;

    if (enterSlipPass || staySlipPass) {
      if (enterSlipPass && this.slipstreamHoldTimer <= 0) {
        this.slipstreamHoldTimer = 0.72;
      }
      this.mode = 'MOMENTUM_CHARGE';
      this.momentumHoldTimer = Math.max(this.momentumHoldTimer, 0.28);
      this.nitroEngaged = true;
      const targetAngle = Math.max(-0.5, Math.min(0.55, Math.atan(slopeNow) - 0.06));
      const err = targetAngle - physics.angle;
      const lean = Math.max(-0.9, Math.min(0.3, err * 3.0 - physics.angularVel * 0.48));
      return {
        input: { throttle: 1.0, brake: 0, lean, nitro: true },
        stateLabel: 'SLIPSTREAM PASS',
        mode: 'MOMENTUM_CHARGE',
      };
    } else if (this.slipstreamHoldTimer > 0) {
      this.slipstreamHoldTimer = 0;
      this.slipstreamCooldownTimer = 0.55;
    }

    // Anti-wheelie calibration across ALL rigs (especially high-torque / multi-axle launch)
    const isHighWheelieRig =
      physics.spec.id === 'sand-rail' ||
      physics.spec.id === 'cyber-rover' ||
      physics.spec.id === 'rally-buggy';
    const wheelieGuardPitch =
      physics.spec.id === 'sand-rail' || physics.spec.id === 'cyber-rover' ? 0.18 : 0.24;
    const throttleClamp =
      relPitch > 0.52
        ? 0.15
        : relPitch > 0.38
          ? 0.48
          : isHighWheelieRig && relPitch > 0.32
            ? 0.62
            : 1.0;

    // Crest Feathering check BEFORE Momentum Charge when hitting fast sharp blind crests
    const crestRiskMin =
      personality === 'speedrunner' ? 0.62 : personality === 'stunt-showman' ? 0.58 : 0.46;
    const crestVelMin =
      personality === 'speedrunner' ? 20.0 : personality === 'stunt-showman' ? 18.5 : 15.2;
    const crestActive =
      (sharpCrestRisk > crestRiskMin && vx > crestVelMin) ||
      (this.mode === 'CREST_FEATHER' && this.crestHoldTimer > 0 && vx > crestVelMin - 2.0 && sharpCrestRisk > 0.28);

    if (crestActive) {
      if (this.mode !== 'CREST_FEATHER') {
        this.crestHoldTimer = 0.22;
      }
      this.mode = 'CREST_FEATHER';
      this.nitroEngaged = false;
      const excess = vx - (crestVelMin - 1.0);
      const targetAngle = Math.max(-0.45, Math.min(0.4, Math.atan(nearSlope) - 0.08));
      const crestLean = Math.max(
        -0.65,
        Math.min(0.2, (targetAngle - physics.angle) * 2.5 - physics.angularVel * 0.45)
      );
      return {
        input: {
          throttle: excess > 3.5 ? 0 : 0.3,
          brake: excess > 2.5 ? Math.min(0.5, excess * 0.11) : 0,
          lean: crestLean,
          nitro: false,
        },
        stateLabel: 'CREST FEATHER',
        mode: 'CREST_FEATHER',
      };
    }

    // Proactive Steep-Hill Pre-Charge (MOMENTUM_CHARGE) with hysteresis against chatter
    const enterBigHill =
      cumulativeClimb >= 3.4 ||
      peakForwardSlope >= 0.34 ||
      nearSlope >= 0.22 ||
      midSlope >= 0.24 ||
      slopeNow >= 0.18;
    const stayBigHill =
      this.mode === 'MOMENTUM_CHARGE' &&
      (this.momentumHoldTimer > 0 ||
        cumulativeClimb >= 2.4 ||
        peakForwardSlope >= 0.24 ||
        nearSlope >= 0.13 ||
        slopeNow >= 0.09);

    if (enterBigHill || stayBigHill) {
      if (this.mode !== 'MOMENTUM_CHARGE') {
        this.momentumHoldTimer = 0.28;
      }
      this.mode = 'MOMENTUM_CHARGE';
      const nitroNorm = physics.getNitroNorm();
      const steepClimbNeed = ecoMode
        ? peakForwardSlope >= 0.42 && slopeNow >= 0.28
        : personality === 'speedrunner'
          ? slopeNow >= 0.14 || nearSlope >= 0.20 || cumulativeClimb >= 3.6
          : personality === 'stunt-showman'
            ? slopeNow >= 0.18 || nearSlope >= 0.24 || sharpCrestRisk > 0.32
            : slopeNow >= 0.22 || nearSlope >= 0.28 || cumulativeClimb >= 5.2;

      if (ecoMode) {
        // Strict Eco-Fuel rule: ONLY fire Nitro while actively climbing a steep grade (>= 0.28 slope)
        this.nitroEngaged =
          steepClimbNeed &&
          nitroNorm > 42 &&
          Math.abs(relPitch) < 0.36 &&
          physics.groundedWheelCount > 0;
      } else {
        if (
          (personality === 'safe-explorer' && sharpCrestRisk >= 0.42) ||
          nitroNorm < 10 ||
          Math.abs(relPitch) > 0.36 ||
          (slopeNow < 0.08 && nearSlope < 0.14)
        ) {
          this.nitroEngaged = false;
        } else if (steepClimbNeed && nitroNorm > 25 && physics.groundedWheelCount > 0) {
          this.nitroEngaged = true;
        }
      }

      const targetAngle = Math.max(
        -0.5,
        Math.min(0.55, Math.atan(slopeNow) - (isHighWheelieRig ? 0.09 : 0.05))
      );
      const err = targetAngle - physics.angle;
      const lean = Math.max(
        -0.95,
        Math.min(
          0.3,
          err * 3.0 - physics.angularVel * 0.48 - (relPitch > wheelieGuardPitch ? 0.5 : 0)
        )
      );
      return {
        input: { throttle: throttleClamp, brake: 0, lean, nitro: this.nitroEngaged },
        stateLabel: 'MOMENTUM CHARGE',
        mode: 'MOMENTUM_CHARGE',
      };
    }

    // Bridge Cross indicator check
    const bridgeSpan = getBridgeSpanForChunk(Math.floor(x / PROP_CHUNK_WIDTH));
    const onBridge = Boolean(bridgeSpan && x >= bridgeSpan.startX && x <= bridgeSpan.endX);

    // Speedrunner / Showman flat-out Nitro burst when holding high tank (>52%) and never in ecoMode
    const straightBurst =
      !ecoMode &&
      personality !== 'safe-explorer' &&
      nitroNormNow > (personality === 'speedrunner' ? 46 : 62) &&
      sharpCrestRisk < 0.32 &&
      Math.abs(relPitch) < 0.24 &&
      vx > 11;
    this.nitroEngaged = straightBurst;

    // Gentle same-lane traffic yield on non-steep sections to avoid grinding nose-to-tail
    const trafficYield =
      Boolean(packContext?.rivalAheadClose) &&
      (packContext?.gapToAheadMeters ?? 99) < 4.5 &&
      !packContext?.inSlipstream &&
      slopeNow < 0.15;

    // Normal Rolling Cruise (CRUISE)
    this.mode = 'CRUISE';
    const baseCruiseMax =
      personality === 'speedrunner' ? 29.5 : personality === 'stunt-showman' ? 27.0 : 24.5;
    const maxSafeCruise = ecoMode
      ? farSlope < -0.25
        ? 17.5
        : 20.5
      : farSlope < -0.25
        ? baseCruiseMax - 3.5
        : baseCruiseMax;
    const effTargetCruise = trafficYield ? Math.min(maxSafeCruise, vx * 0.85) : maxSafeCruise;
    const speedErr = effTargetCruise - vx;
    let throttle =
      speedErr > -0.5
        ? Math.max(
            0.42,
            Math.min(ecoMode && slopeNow < 0.08 ? 0.78 : 1.0, speedErr * 0.3 + 0.74)
          )
        : 0.25;
    if (trafficYield) {
      throttle = Math.min(throttle, 0.38);
    }
    if (relPitch > 0.52) {
      throttle = Math.min(throttle, 0.15);
    } else if (relPitch > 0.38) {
      throttle = Math.min(throttle, 0.48);
    } else if (isHighWheelieRig && relPitch > 0.30) {
      throttle = Math.min(throttle, 0.56);
    }
    const brake = speedErr < -4.5 ? Math.min(0.38, (-speedErr - 4.5) * 0.1) : 0;
    const cruiseLean =
      relPitch > wheelieGuardPitch
        ? Math.max(-1.0, Math.min(-0.35, (Math.atan(slopeNow) - physics.angle) * 2.8 - physics.angularVel * 0.55 - 0.45))
        : midSlope > 0.18
          ? -0.18
          : 0;

    return {
      input: {
        throttle,
        brake,
        lean: cruiseLean,
        nitro: trafficYield ? false : straightBurst,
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
      this.backupTargetDist = 12;
      this.backupMaxTime = 1.6;
    } else if (this.hillRetryCount === 2) {
      this.backupTargetDist = 21;
      this.backupMaxTime = 2.4;
    } else {
      this.backupTargetDist = 30;
      this.backupMaxTime = 3.2;
    }
  }

  private computeAirControl(
    physics: VehiclePhysics,
    personality: AiPersonalityId,
    ecoMode: boolean,
    activeMode: AutoplayMode,
    hazardContext?: HazardTelemetryForAI
  ): AutoplayOutput {
    const airPrediction = this.predictLanding(physics);
    const altitude = Math.max(0, physics.y - terrainHeightAt(physics.x));
    const speed = Math.hypot(physics.vx, physics.vy);
    const angularAccel = physics.spec.airPitchTorque / Math.max(0.5, physics.spec.inertia);
    const landSlope = terrainSlopeAt(airPrediction.landX);
    const uphillCatchRisk = landSlope > 0.42;

    // Stunt Showman initiates a clean full-rotation backflip/frontflip only when verified ballistic clearance exists
    const minFlipAirTime = angularAccel >= 3.2 ? 1.12 : 1.65;
    if (
      personality === 'stunt-showman' &&
      !ecoMode &&
      activeMode === 'AIR_ALIGN' &&
      this.stuntFlipDir === 0 &&
      !hazardContext?.onCollapsingBridge &&
      !uphillCatchRisk &&
      altitude >= 2.15 &&
      airPrediction.remainingTime >= minFlipAirTime &&
      physics.vy > 0.35 &&
      speed > 10.0 &&
      Math.abs(physics.relativePitch) < 0.75
    ) {
      if (Math.abs(physics.angularVel) > 0.55) {
        this.stuntFlipDir = physics.angularVel > 0 ? 1 : -1;
      } else {
        this.stuntFlipDir = physics.vx >= 16.5 ? -1 : 1; // -1 = frontflip, +1 = backflip
      }
      this.stuntFlipPrevAngle = physics.angle;
      this.stuntFlipAccumRad = 0;
    }

    if (this.stuntFlipDir !== 0) {
      const dAngle = normalizeAngleDelta(physics.angle - this.stuntFlipPrevAngle);
      this.stuntFlipAccumRad += dAngle;
      this.stuntFlipPrevAngle = physics.angle;

      const turned = Math.abs(this.stuntFlipAccumRad);
      const timeLeft = airPrediction.remainingTime;

      // Finish commitment cleanly at ~262 deg OR abort early if drop window shrank while upright-ish
      const emergencyAbort =
        timeLeft <= 0.46 && (turned >= Math.PI * 1.18 || turned < Math.PI * 0.55);
      const completedSpin = turned >= Math.PI * 1.46;
      const unsafeLateFloor = timeLeft <= 0.36;

      if (!completedSpin && !emergencyAbort && !unsafeLateFloor) {
        this.mode = 'STUNT_FLIP';
        return {
          input: {
            throttle: 0,
            brake: 0,
            lean: this.stuntFlipDir,
            nitro: false,
          },
          stateLabel: 'STUNT FLIP',
          mode: 'STUNT_FLIP',
        };
      }
      this.stuntFlipDir = 0;
    }

    this.mode = activeMode;
    return this.computeAirAlign(physics, activeMode, airPrediction.landX, airPrediction.remainingTime);
  }

  private computeAirAlign(
    physics: VehiclePhysics,
    activeMode: AutoplayMode,
    precomputedLandX?: number,
    precomputedTimeLeft?: number
  ): AutoplayOutput {
    const pred =
      precomputedLandX !== undefined && precomputedTimeLeft !== undefined
        ? { landX: precomputedLandX, remainingTime: precomputedTimeLeft }
        : this.predictLanding(physics);
    const landSlope = terrainSlopeAt(pred.landX);
    const targetAngle = Math.max(-0.56, Math.min(0.56, Math.atan(landSlope)));
    const err = normalizeAngleDelta(targetAngle - physics.angle);

    // Stronger late-air catch so steep flips finish upright cleanly before touchdown
    const urgent = pred.remainingTime < 0.38 && Math.abs(err) > 0.22;
    const kp = urgent ? 5.6 : 4.3;
    const kd = urgent ? 0.88 : 0.78;
    const pd = err * kp - physics.angularVel * kd;
    const lean = Math.max(-1, Math.min(1, pd));

    return {
      input: {
        throttle: 0,
        brake: 0,
        lean,
        nitro: false,
      },
      stateLabel: 'AIR ALIGN',
      mode: activeMode,
    };
  }

  private predictLanding(physics: VehiclePhysics): { landX: number; remainingTime: number } {
    let px = physics.x;
    let py = physics.y;
    const pvx = physics.vx;
    let pvy = physics.vy;
    const dt = 0.04;
    // Wheel bottom sits ~0.95m below chassis center
    const clearance = 0.96;

    for (let i = 1; i <= 75; i++) {
      pvy -= GRAVITY * dt;
      px += pvx * dt;
      py += pvy * dt;
      const gy = terrainHeightAt(px);
      if (py <= gy + clearance) {
        return { landX: px, remainingTime: i * dt };
      }
    }
    return { landX: px, remainingTime: 3.0 };
  }
}
