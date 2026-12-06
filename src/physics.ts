import {
  BridgeLoadPoint,
  CollectibleItem,
  ControlInput,
  DamagePhysicsModifiers,
  GameOverReason,
  ResolvedTuneMultipliers,
  UpgradeMultipliers,
  VEHICLES,
  VehicleId,
  VehicleProTune,
  VehicleSpec,
  WheelState,
} from './types';
import { DEFAULT_UPGRADE_MULTIPLIERS } from './garage';
import {
  DEFAULT_PRO_TUNE,
  NEUTRAL_TUNE_MULTIPLIERS,
  resolveProTuneMultipliers,
  sanitizeProTune,
} from './tuningDyno';
import { NEUTRAL_DAMAGE_MODIFIERS } from './damage';
import { terrainHeightAt, terrainSlopeAt } from './terrain';
import { PROP_CHUNK_WIDTH, evaluateBridgeDeckAt, getBridgeSpanForChunk } from './props';

export interface PhysicsEnvModifiers {
  windVx?: number;
  globalGripMult?: number;
  localGripMult?: number;
  externalAccelY?: number;
  externalPitchTorque?: number;
  evaluateBridgeSurface?: (x: number) => {
    onBridge: boolean;
    deckY: number;
    slope: number;
    collapsed: boolean;
  } | null;
}

function surfaceHeightAndSlope(
  x: number,
  bridgeLoads?: readonly BridgeLoadPoint[],
  env?: PhysicsEnvModifiers
): { y: number; slope: number } {
  const collapsing = env?.evaluateBridgeSurface?.(x);
  if (collapsing && collapsing.onBridge) {
    if (!collapsing.collapsed) {
      return { y: collapsing.deckY, slope: collapsing.slope };
    }
    // Collapsed plank: wheels drop cleanly through to underlying terrain
    return { y: terrainHeightAt(x), slope: terrainSlopeAt(x) };
  }
  const cIdx = Math.floor(x / PROP_CHUNK_WIDTH);
  const span = getBridgeSpanForChunk(cIdx);
  if (span && x >= span.startX && x <= span.endX) {
    const d = evaluateBridgeDeckAt(span, x, bridgeLoads);
    return { y: d.deckY, slope: d.slope };
  }
  return { y: terrainHeightAt(x), slope: terrainSlopeAt(x) };
}

export const FIXED_DT = 1 / 120;
const GRAVITY = 16.8;
const DEG40_RAD = (40 * Math.PI) / 180;
const DEG52_RAD = (52 * Math.PI) / 180;

function normalizeAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

export interface PhysicsStepEvents {
  collectedCoins: number;
  collectedFuel: number;
  landingImpact: number;
  roofScrape: number;
  comboText: string | null;
  airLanded: boolean;
  landedAirTime: number;
  landedRelPitch: number;
  flipsLanded: number;
  flipDir: -1 | 0 | 1;
}

export class VehiclePhysics {
  public spec: VehicleSpec;
  public x = 0;
  public y = 1.15;
  public vx = 0;
  public vy = 0;
  public angle = 0;
  public angularVel = 0;

  public prevX = 0;
  public prevY = 1.15;
  public prevAngle = 0;

  public rpm = 1150;
  public fuel = 100;
  public ecoFuelMode = false;
  public fuelBurnedTotalPct = 0;
  public nitro = 65;
  public nitroCapacity = 100;
  public nitroActive = false;
  public upgrades: UpgradeMultipliers = { ...DEFAULT_UPGRADE_MULTIPLIERS };
  public proTune: VehicleProTune = { ...DEFAULT_PRO_TUNE };
  public tuneMults: ResolvedTuneMultipliers = { ...NEUTRAL_TUNE_MULTIPLIERS };
  public damageMods: DamagePhysicsModifiers = { ...NEUTRAL_DAMAGE_MODIFIERS };
  public lastAvgSkid = 0;
  public coins = 0;
  public distance = 0;
  public peakSpeedKmh = 0;
  public airTime = 0;
  public bestAirTime = 0;
  public flips = 0;
  public wrecked = false;
  public gameOverReason: GameOverReason = null;

  public wheels: WheelState[] = [];
  public groundedCount = 0;
  public groundedWheelCount = 0;
  public totalWheelCount = 2;
  public relativePitch = 0;
  public chassisContactActive = false;
  public isTippedOnEnd = false;

  // Read-only telemetry exports (never affect simulation)
  public lastLongG = 0;
  public lastVertG = 1;
  public lastTorquePct = 0;
  public turboHeat = 0;
  public turboBoostLevel = 0;

  // Aerodynamic slipstream state (driven by RivalManager)
  public slipstreamActive = false;
  public slipstreamCharge = 0;

  private airAccumAngle = 0;
  private roofUpsideDownTimer = 0;
  private outOfFuelStoppedTimer = 0;
  private wasGrounded = true;
  private coinStreakCount = 0;
  private coinStreakTimer = 0;

  constructor(vehicleId: VehicleId, upgrades: UpgradeMultipliers = DEFAULT_UPGRADE_MULTIPLIERS) {
    this.spec = VEHICLES[vehicleId];
    this.upgrades = { ...upgrades };
    this.reset(vehicleId);
  }

  public setSlipstreamState(active: boolean, charge: number): void {
    this.slipstreamActive = active;
    this.slipstreamCharge = Math.max(0, Math.min(1, charge));
  }

  public getEffectiveFuelCapacity(): number {
    return this.spec.fuelCapacity * this.upgrades.fuelCapMult;
  }

  public setEcoFuelMode(enabled: boolean): void {
    this.ecoFuelMode = enabled;
  }

  public refillCheckpointFuel(): number {
    const cap = this.getEffectiveFuelCapacity();
    const pct = this.ecoFuelMode ? 0.05 : 0.15;
    const prev = this.fuel;
    this.fuel = Math.min(cap, this.fuel + cap * pct);
    return Math.round(pct * 100);
    void prev;
  }

  public getNitroNorm(): number {
    return this.nitroCapacity > 0 ? Math.max(0, Math.min(100, (this.nitro / this.nitroCapacity) * 100)) : 0;
  }

  public setUpgrades(upgrades: UpgradeMultipliers): void {
    const prevFuelCap = this.getEffectiveFuelCapacity();
    const prevNitroCap = this.nitroCapacity;
    this.upgrades = { ...upgrades };
    const nextFuelCap = this.getEffectiveFuelCapacity();
    const nextNitroCap = 100 * this.upgrades.nitroCapMult;
    this.nitroCapacity = nextNitroCap;
    if (prevFuelCap > 0) {
      this.fuel = Math.min(nextFuelCap, this.fuel + Math.max(0, nextFuelCap - prevFuelCap));
    }
    if (prevNitroCap > 0) {
      this.nitro = Math.min(nextNitroCap, this.nitro + Math.max(0, nextNitroCap - prevNitroCap));
    }
  }

  public setProTune(tune: VehicleProTune): void {
    this.proTune = sanitizeProTune(tune);
    this.tuneMults = resolveProTuneMultipliers(this.proTune);
  }

  public setDamageModifiers(mods: DamagePhysicsModifiers | null): void {
    if (!mods) {
      this.damageMods = { ...NEUTRAL_DAMAGE_MODIFIERS };
      return;
    }
    this.damageMods = mods;
  }

  public getEffectiveRideHeightScale(): number {
    return this.tuneMults.rideHeightMult * this.damageMods.rideHeightMult;
  }

  public reset(vehicleId: VehicleId = this.spec.id): void {
    this.spec = VEHICLES[vehicleId];
    this.x = 0;
    this.y = terrainHeightAt(0) + 1.05;
    this.vx = 0;
    this.vy = 0;
    this.angle = 0;
    this.angularVel = 0;
    this.prevX = this.x;
    this.prevY = this.y;
    this.prevAngle = this.angle;

    this.rpm = 1150;
    this.fuel = this.getEffectiveFuelCapacity();
    this.fuelBurnedTotalPct = 0;
    this.nitroCapacity = 100 * this.upgrades.nitroCapMult;
    this.nitro = this.nitroCapacity * 0.65;
    this.nitroActive = false;
    this.coins = 0;
    this.distance = 0;
    this.peakSpeedKmh = 0;
    this.airTime = 0;
    this.bestAirTime = 0;
    this.flips = 0;
    this.wrecked = false;
    this.gameOverReason = null;
    this.airAccumAngle = 0;
    this.roofUpsideDownTimer = 0;
    this.outOfFuelStoppedTimer = 0;
    this.wasGrounded = true;
    this.coinStreakCount = 0;
    this.coinStreakTimer = 0;

    this.wheels = this.spec.wheels.map((ws) => ({
      spec: ws,
      worldX: this.x + ws.localX,
      worldY: this.y + ws.localY - ws.restLength,
      compression: 0.1,
      prevCompression: 0.1,
      grounded: true,
      groundY: terrainHeightAt(ws.localX),
      groundSlope: 0,
      spinAngle: 0,
      angularVel: 0,
      slipRatio: 0,
      skidIntensity: 0,
      normalForce: 0,
    }));

    this.totalWheelCount = this.wheels.length;
    this.groundedCount = this.wheels.length;
    this.groundedWheelCount = this.wheels.length;
    this.relativePitch = 0;
    this.chassisContactActive = false;
    this.isTippedOnEnd = false;
    this.lastLongG = 0;
    this.lastVertG = 1;
    this.lastTorquePct = 0;
    this.turboHeat = 0;
    this.turboBoostLevel = 0;
    this.slipstreamActive = false;
    this.slipstreamCharge = 0;
  }

  public switchVehicleKeepRun(vehicleId: VehicleId, upgrades: UpgradeMultipliers = this.upgrades): void {
    this.spec = VEHICLES[vehicleId];
    this.upgrades = { ...upgrades };
    const fuelCap = this.getEffectiveFuelCapacity();
    this.nitroCapacity = 100 * this.upgrades.nitroCapMult;
    this.nitro = Math.min(this.nitroCapacity, Math.max(this.nitro, this.nitroCapacity * 0.4));
    this.fuel = Math.min(fuelCap, Math.max(this.fuel, 40));
    this.y = Math.max(this.y, terrainHeightAt(this.x) + 1.15);
    this.angle = Math.max(-0.5, Math.min(0.5, this.angle));
    this.angularVel *= 0.25;
    this.wheels = this.spec.wheels.map((ws) => ({
      spec: ws,
      worldX: this.x + ws.localX,
      worldY: this.y + ws.localY - ws.restLength,
      compression: 0.1,
      prevCompression: 0.1,
      grounded: false,
      groundY: terrainHeightAt(this.x + ws.localX),
      groundSlope: 0,
      spinAngle: 0,
      angularVel: this.vx / ws.radius,
      slipRatio: 0,
      skidIntensity: 0,
      normalForce: 0,
    }));
    this.totalWheelCount = this.wheels.length;
    this.groundedCount = 0;
    this.groundedWheelCount = 0;
    this.chassisContactActive = false;
    this.isTippedOnEnd = false;
    this.turboHeat = 0;
    this.turboBoostLevel = 0;
  }

  public triggerWreck(): void {
    this.wrecked = true;
    this.gameOverReason = 'wreck';
  }

  public step(
    input: ControlInput,
    collectibles: CollectibleItem[],
    dt: number = FIXED_DT,
    bridgeLoads?: readonly BridgeLoadPoint[],
    env?: PhysicsEnvModifiers
  ): PhysicsStepEvents {
    const events: PhysicsStepEvents = {
      collectedCoins: 0,
      collectedFuel: 0,
      landingImpact: 0,
      roofScrape: 0,
      comboText: null,
      airLanded: false,
      landedAirTime: 0,
      landedRelPitch: 0,
      flipsLanded: 0,
      flipDir: 0,
    };

    this.prevX = this.x;
    this.prevY = this.y;
    this.prevAngle = this.angle;

    if (this.wrecked || this.gameOverReason !== null) {
      return events;
    }

    const throttle = Math.max(0, Math.min(1, input.throttle));
    const brake = Math.max(0, Math.min(1, input.brake));
    const lean = Math.max(-1, Math.min(1, input.lean));
    if (this.coinStreakTimer > 0) {
      this.coinStreakTimer = Math.max(0, this.coinStreakTimer - dt);
      if (this.coinStreakTimer === 0) this.coinStreakCount = 0;
    }

    const hasFuel = this.fuel > 0;
    const effThrottle = hasFuel ? throttle : 0;
    const wantsNitro = Boolean(input.nitro) && hasFuel && this.nitro > 0.5;
    this.nitroActive = wantsNitro;

    // Consume fuel smoothly (+2.2%/s extra fuel burn on Nitro in Eco-Fuel mode)
    const cap = Math.max(1, this.getEffectiveFuelCapacity());
    const nitroFuelPenalty = this.ecoFuelMode && wantsNitro ? (cap * 0.022) * dt : 0;
    const burn =
      (this.spec.fuelBurnIdle + effThrottle * this.spec.fuelBurnThrottle) *
        this.damageMods.fuelBurnMult *
        dt +
      nitroFuelPenalty;
    const actualBurn = Math.min(this.fuel, burn);
    this.fuel = Math.max(0, this.fuel - burn);
    this.fuelBurnedTotalPct += (actualBurn / cap) * 100;

    const cosA = Math.cos(this.angle);
    const sinA = Math.sin(this.angle);

    // Accumulate forces on chassis
    let fx = 0;
    let fy = -this.spec.mass * GRAVITY;
    let torque = 0;

    if (wantsNitro) {
      this.nitro = Math.max(0, this.nitro - 24 * dt);
      const boostThrust = this.spec.mass * (15.5 + this.upgrades.torqueMult * 2.5);
      fx += cosA * boostThrust;
      fy += sinA * boostThrust;
    } else if (this.groundedWheelCount > 0 && this.vx > 2.2) {
      this.nitro = Math.min(
        this.nitroCapacity,
        this.nitro + 2.6 * this.upgrades.nitroRegenMult * dt
      );
    }

    // Passive Nitro trickle while drafting inside rival slipstream
    if (this.slipstreamActive && this.slipstreamCharge > 0.02 && !wantsNitro) {
      this.nitro = Math.min(
        this.nitroCapacity,
        this.nitro + 10.0 * this.slipstreamCharge * dt
      );
    }

    // External vertical geyser lift + mild nose-up torque
    if (env?.externalAccelY) {
      fy += this.spec.mass * env.externalAccelY;
    }
    if (env?.externalPitchTorque) {
      torque += env.externalPitchTorque;
    }

    // Aerodynamic drag relative to ambient headwind/tailwind (-28% scaled by slipstreamCharge)
    const windVx = env?.windVx ?? 0;
    const relVx = this.vx - windVx;
    const relSpeedSq = relVx * relVx + this.vy * this.vy;
    const relSpeed = Math.sqrt(relSpeedSq);
    if (relSpeed > 0.01) {
      const dragReduction = this.slipstreamCharge > 0 ? 0.28 * this.slipstreamCharge : 0;
      const drag = 0.014 * (1 - dragReduction) * relSpeedSq;
      fx -= (relVx / relSpeed) * drag;
      fy -= (this.vy / relSpeed) * drag;
    }

    // Suspension local up axis in world
    const upX = -sinA;
    const upY = cosA;

    let grounded = 0;
    let totalSkid = 0;
    let maxWheelImpact = 0;
    const drivenCount = this.wheels.filter((w) => w.spec.driven).length || 1;

    const tune = this.tuneMults;
    const dmg = this.damageMods;
    const rideScale = tune.rideHeightMult * dmg.rideHeightMult;
    const cogWorldX = this.x + tune.cogOffsetX * cosA;
    const cogWorldY = this.y + tune.cogOffsetX * sinA;

    for (const w of this.wheels) {
      w.prevCompression = w.compression;
      const effRestLen = w.spec.restLength * rideScale;
      const effMaxComp = w.spec.maxCompression * tune.rideHeightMult;

      const mountWX = this.x + w.spec.localX * cosA - w.spec.localY * sinA;
      const mountWY = this.y + w.spec.localX * sinA + w.spec.localY * cosA;

      const fullHubX = mountWX - upX * effRestLen;
      const fullHubY = mountWY - upY * effRestLen;

      const surf = surfaceHeightAndSlope(fullHubX, bridgeLoads, env);
      const groundY = surf.y;
      const slope = surf.slope;
      const invNorm = 1 / Math.sqrt(slope * slope + 1);
      const normX = -slope * invNorm;
      const normY = invNorm;
      const tangX = invNorm;
      const tangY = slope * invNorm;

      w.groundY = groundY;
      w.groundSlope = slope;

      const contactRadius = w.spec.radius * invNorm;
      const bottomY = fullHubY - contactRadius;
      const penetration = groundY - bottomY;

      if (penetration > 0) {
        const wasWheelGrounded = w.grounded;
        w.grounded = true;
        grounded++;

        const comp = Math.min(effMaxComp + 0.25, penetration);
        w.compression = Math.min(effMaxComp, comp);

        const compVel = (w.compression - w.prevCompression) / dt;
        const bumpRatio = Math.max(0, (comp - effMaxComp * 0.85) / 0.2);
        const bumpForce = bumpRatio * bumpRatio * 140;

        const springForce =
          w.compression * (w.spec.stiffness * this.upgrades.stiffnessMult * tune.springMult * dmg.springMult) +
          compVel * (w.spec.damping * this.upgrades.dampingMult * tune.damperMult * dmg.damperMult) +
          bumpForce;
        const clampedNormal = Math.max(0, springForce);
        w.normalForce = clampedNormal;

        if (!wasWheelGrounded && compVel > 1.8) {
          maxWheelImpact = Math.max(maxWheelImpact, Math.min(1, compVel / 10));
        }

        const nfx = normX * clampedNormal;
        const nfy = normY * clampedNormal;
        fx += nfx;
        fy += nfy;

        const rx = fullHubX - cogWorldX;
        const ry = fullHubY - cogWorldY;
        torque += rx * nfy - ry * nfx;

        if (penetration > effMaxComp + 0.08) {
          const excess = penetration - (effMaxComp + 0.08);
          this.y += excess * 0.45;
          if (this.vy < 0) this.vy *= 0.65;
        }

        const velAtContactX = this.vx - this.angularVel * ry;
        const velAtContactY = this.vy + this.angularVel * rx;
        const vLong = velAtContactX * tangX + velAtContactY * tangY;

        let driveForce = 0;
        const effMaxSpeed =
          this.spec.maxSpeed * this.upgrades.maxSpeedMult * tune.maxSpeedMult * dmg.maxSpeedMult;
        const effEngineTorque =
          this.spec.engineTorque * this.upgrades.torqueMult * tune.torqueMult * dmg.torqueMult;
        const speedRatio = Math.max(0, Math.min(1, Math.abs(vLong) / effMaxSpeed));

        let torqueMult = 1.0;
        if (this.spec.drivetrain === 'ev') {
          // Flat 95% peak torque from 0 RPM across most of the speed range
          torqueMult =
            speedRatio < 0.78 ? 0.95 : Math.max(0.22, 0.95 - (speedRatio - 0.78) * 3.1);
        } else if (this.spec.drivetrain === 'twin-turbo') {
          // Smooth off-boost torque low down, explosive mid-to-high RPM turbo surge
          const spool = wantsNitro
            ? 1.0
            : Math.max(0, Math.min(1, (speedRatio - 0.14) / 0.28));
          const baseCurve =
            speedRatio < 0.8 ? 0.84 + spool * 0.4 : Math.max(0.24, 1.24 - (speedRatio - 0.8) * 4.2);
          torqueMult = baseCurve;
        } else {
          torqueMult =
            speedRatio < 0.75 ? 1.0 : Math.max(0.15, 1.0 - (speedRatio - 0.75) * 3.2);
        }

        if (w.spec.driven && effThrottle > 0) {
          driveForce += (effThrottle * effEngineTorque * torqueMult) / drivenCount;
        }
        if (brake > 0) {
          if (vLong > 0.6) {
            driveForce -= (brake * this.spec.brakeTorque) / this.wheels.length;
            if (this.spec.drivetrain === 'ev' && hasFuel) {
              // Smooth EV regenerative braking trickle
              this.fuel = Math.min(this.getEffectiveFuelCapacity(), this.fuel + 0.35 * brake * dt);
            }
          } else {
            driveForce -= (brake * effEngineTorque * 0.58) / drivenCount;
          }
        }

        driveForce -= vLong * (0.14 * tune.rollingDragMult);

        const envGripMult = (env?.globalGripMult ?? 1.0) * (env?.localGripMult ?? 1.0);
        const maxTraction =
          clampedNormal *
            (this.spec.tireGrip *
              this.upgrades.gripMult *
              tune.tireGripMult *
              dmg.gripMult *
              envGripMult) +
          1.8;
        const appliedForce = Math.max(-maxTraction, Math.min(maxTraction, driveForce));
        const slip = Math.abs(driveForce - appliedForce) / (maxTraction + 1);

        const tfx = tangX * appliedForce;
        const tfy = tangY * appliedForce;
        fx += tfx;
        fy += tfy;
        torque += rx * tfy - ry * tfx;

        const visualComp = Math.min(effMaxComp, comp);
        w.worldX = mountWX - upX * (effRestLen - visualComp);
        w.worldY = mountWY - upY * (effRestLen - visualComp);

        const targetWheelOmega = vLong / w.spec.radius + (effThrottle - brake * 0.6) * slip * 18;
        w.angularVel += (targetWheelOmega - w.angularVel) * Math.min(1, dt * 25);
        w.spinAngle -= w.angularVel * dt;
        w.slipRatio = slip;
        w.skidIntensity = Math.min(
          1,
          slip * 1.4 +
            (brake > 0.25 && Math.abs(vLong) > 3 ? 0.65 : 0) +
            (effThrottle > 0.5 && Math.abs(vLong) > 2 ? 0.28 : 0)
        );
        totalSkid += w.skidIntensity;
      } else {
        w.grounded = false;
        w.normalForce = 0;
        w.compression += (0 - w.compression) * Math.min(1, dt * 16);
        w.worldX = fullHubX;
        w.worldY = fullHubY;
        const freeSpin = w.angularVel + (effThrottle * 28 - brake * 35) * dt;
        w.angularVel = Math.max(-50, Math.min(85, freeSpin * (1 - dt * 1.6)));
        w.spinAngle -= w.angularVel * dt;
        w.slipRatio = 0;
        w.skidIntensity = 0;
      }
    }

    this.groundedCount = grounded;
    this.groundedWheelCount = grounded;
    this.totalWheelCount = this.wheels.length;
    this.lastAvgSkid = grounded > 0 ? totalSkid / grounded : 0;

    const groundSlopeCenter = terrainSlopeAt(this.x);
    const groundAngleCenter = Math.atan(groundSlopeCenter);
    const relPitchPre = normalizeAngle(this.angle - groundAngleCenter);
    const halfWheels = this.wheels.length * 0.5;
    const tippedOrLowContact = grounded < halfWheels || Math.abs(relPitchPre) > DEG40_RAD;

    // Air-time, flip tracking, and chassis pitch torque (also enabled when tipped on end!)
    if (grounded === 0) {
      this.airTime += dt;
      this.airAccumAngle += this.angularVel * dt;
      if (this.airTime > 0.45) {
        this.nitro = Math.min(
          this.nitroCapacity,
          this.nitro + 5.5 * this.upgrades.nitroRegenMult * dt
        );
      }

      const pitchControl =
        Math.abs(lean) > 0.05 ? lean : effThrottle * 0.85 - brake * 0.85;
      torque += pitchControl * this.spec.airPitchTorque;
      if (Math.abs(windVx) > 0.5) {
        torque -= windVx * 0.008;
      }
      torque -= this.angularVel * 0.65;
    } else {
      if (!this.wasGrounded && this.airTime > 0.25) {
        events.airLanded = true;
        events.landedAirTime = this.airTime;
        events.landedRelPitch = relPitchPre;
      }
      if (!this.wasGrounded && this.airTime > 0.75) {
        const fullFlips = Math.floor((Math.abs(this.airAccumAngle) + 0.55) / (Math.PI * 2));
        if (fullFlips >= 1) {
          this.flips += fullFlips;
          const dir = this.airAccumAngle > 0 ? 'BACKFLIP' : 'FRONTFLIP';
          events.flipsLanded = fullFlips;
          events.flipDir = this.airAccumAngle > 0 ? -1 : 1;
          events.comboText =
            fullFlips > 1 ? `${fullFlips}× ${dir}! +${fullFlips * 100}` : `${dir}! +100`;
          this.coins += fullFlips * 100;
          this.nitro = Math.min(this.nitroCapacity, this.nitro + fullFlips * 28);
        } else if (Math.abs(relPitchPre) < 0.42 && this.airTime > 0.9) {
          this.nitro = Math.min(this.nitroCapacity, this.nitro + 16);
          events.comboText =
            this.airTime > 1.4
              ? `BIG AIR ${this.airTime.toFixed(1)}S +NITRO`
              : 'CLEAN LANDING +NITRO';
        } else if (this.airTime > 1.4) {
          events.comboText = `BIG AIR ${this.airTime.toFixed(1)}S`;
        }
        this.bestAirTime = Math.max(this.bestAirTime, this.airTime);
      }
      this.airTime = 0;
      this.airAccumAngle = 0;

      if (wantsNitro && relPitchPre > 0.14) {
        // Mild pitch stabilization so Nitro climbs hills cleanly instead of backflipping
        torque -= (relPitchPre - 0.14) * 11.5 + this.angularVel * 1.4;
      }

      if (tippedOrLowContact) {
        // Strong recovery pitch torque when fewer than half wheels touch or chassis pitch > +-40 deg
        const recoveryLean =
          Math.abs(lean) > 0.05 ? lean : effThrottle * 0.9 - brake * 0.9;
        torque += recoveryLean * this.spec.airPitchTorque * 1.45;
        torque -= this.angularVel * 0.45;
      } else if (Math.abs(lean) > 0.05) {
        torque += lean * this.spec.airPitchTorque * 0.45;
      }
    }
    this.wasGrounded = grounded > 0;
    events.landingImpact = maxWheelImpact;

    // Read-only felt G-forces (world X acceleration & vertical contact G, smoothed lightly)
    const rawLongG = (fx / this.spec.mass) / 9.81;
    const rawVertG = (fy / this.spec.mass + GRAVITY) / 9.81;
    this.lastLongG += (Math.max(-3.5, Math.min(3.5, rawLongG)) - this.lastLongG) * Math.min(1, dt * 18);
    this.lastVertG += (Math.max(-2.5, Math.min(4.0, rawVertG)) - this.lastVertG) * Math.min(1, dt * 18);
    this.lastTorquePct = Math.max(
      0,
      Math.min(100, (wantsNitro ? 100 : Math.max(effThrottle, brake * 0.7) * 100))
    );

    // Integrate chassis linear & angular motion
    this.vx += (fx / this.spec.mass) * dt;
    this.vy += (fy / this.spec.mass) * dt;
    this.angularVel += (torque / this.spec.inertia) * dt;
    this.angularVel *= 1 - 0.15 * dt;

    if (this.x < -8 && this.vx < 0) {
      this.x = -8;
      this.vx = 0;
    }

    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.angle = normalizeAngle(this.angle + this.angularVel * dt);

    // Low-friction rounded bumper / chassis contacts so nose/tail slides instead of wedging
    const cA = Math.cos(this.angle);
    const sA = Math.sin(this.angle);
    let chassisHit = false;

    for (const bp of this.spec.bumperLocalPoints) {
      const bwx = this.x + bp.x * cA - bp.y * sA;
      const bwy = this.y + bp.x * sA + bp.y * cA;
      const gy = terrainHeightAt(bwx);
      if (bwy < gy + 0.06) {
        chassisHit = true;
        const slope = terrainSlopeAt(bwx);
        const invN = 1 / Math.sqrt(slope * slope + 1);
        const nx = -slope * invN;
        const ny = invN;
        const tx = invN;
        const ty = slope * invN;

        const pen = gy + 0.06 - bwy;
        this.x += nx * pen * 0.72;
        this.y += ny * pen * 0.72;

        // Decompose velocity along terrain normal & tangent with low tangential friction
        const vn = this.vx * nx + this.vy * ny;
        const vt = (this.vx * tx + this.vy * ty) * 0.985;
        const newVn = vn < 0 ? -vn * 0.14 : vn;
        this.vx = nx * newVn + tx * vt;
        this.vy = ny * newVn + ty * vt;

        // Gentle normal restoring torque to help rounded bumper slide off vertical equilibrium
        const rx = bwx - this.x;
        const ry = bwy - this.y;
        const tipMoment = rx * ny - ry * nx;
        this.angularVel += (tipMoment * 2.4) * dt;
      }
    }

    if (chassisHit) {
      this.angularVel *= Math.max(0.9, 1 - 1.5 * dt);
    }

    // Roof / roll-cage collision check
    let roofHit = false;
    for (const rp of this.spec.roofLocalPoints) {
      const rwx = this.x + rp.x * cA - rp.y * sA;
      const rwy = this.y + rp.x * sA + rp.y * cA;
      const gy = terrainHeightAt(rwx);
      if (rwy < gy + 0.08) {
        roofHit = true;
        chassisHit = true;
        const pen = gy + 0.08 - rwy;
        this.y += pen * 0.85;
        if (this.vy < -1.5) {
          events.roofScrape = Math.min(1, Math.abs(this.vy) / 8);
        }
        this.vy = Math.max(0.2, -this.vy * 0.2);
        this.vx *= 0.9;
        this.angularVel *= 0.65;
      }
    }

    this.chassisContactActive = chassisHit;
    this.relativePitch = normalizeAngle(this.angle - Math.atan(terrainSlopeAt(this.x)));
    const curSpeed = Math.hypot(this.vx, this.vy);
    this.isTippedOnEnd =
      Math.abs(this.relativePitch) > DEG52_RAD &&
      (this.groundedWheelCount < this.totalWheelCount || curSpeed < 1.8);

    if (roofHit && Math.abs(this.angle) > 1.82) {
      this.roofUpsideDownTimer += dt;
      if (this.roofUpsideDownTimer > 0.55) {
        this.triggerWreck();
      }
    } else {
      this.roofUpsideDownTimer = Math.max(0, this.roofUpsideDownTimer - dt * 2);
    }

    // Out-of-fuel check
    if (this.fuel <= 0 && Math.abs(this.vx) < 0.8 && grounded > 0) {
      this.outOfFuelStoppedTimer += dt;
      if (this.outOfFuelStoppedTimer > 1.35) {
        this.gameOverReason = 'fuel';
      }
    } else {
      this.outOfFuelStoppedTimer = 0;
    }

    // Telemetry metrics
    this.distance = Math.max(this.distance, Math.max(0, this.x));
    const speedKmh = curSpeed * 3.6;
    this.peakSpeedKmh = Math.max(this.peakSpeedKmh, speedKmh);

    const effMaxSpeed =
      this.spec.maxSpeed *
      this.upgrades.maxSpeedMult *
      this.tuneMults.maxSpeedMult *
      this.damageMods.maxSpeedMult;
    const wheelSpeed = Math.abs(this.vx) / effMaxSpeed;
    const gearWave = this.spec.drivetrain === 'ev' ? 0 : (wheelSpeed * 4.5) % 1;
    const targetRpm =
      this.spec.drivetrain === 'ev'
        ? 1200 + Math.min(1, wheelSpeed * 1.1) * 5800 + effThrottle * 800 + (wantsNitro ? 900 : 0)
        : 1150 +
          effThrottle * 2400 +
          (wantsNitro ? 1350 : 0) +
          Math.min(1, wheelSpeed * 1.15) * 3200 +
          gearWave * 950 +
          (totalSkid > 0.4 ? 850 : 0);
    this.rpm += (Math.min(8200, targetRpm) - this.rpm) * Math.min(1, dt * 10);

    // Track twin-turbo boost & header heat (cools gradually on lift)
    const boostTarget =
      this.spec.drivetrain === 'twin-turbo'
        ? wantsNitro
          ? 1.0
          : effThrottle > 0.55 && this.rpm > 3500
            ? Math.min(1, ((this.rpm - 3500) / 4000) * effThrottle)
            : 0
        : wantsNitro
          ? 0.9
          : 0;
    this.turboBoostLevel += (boostTarget - this.turboBoostLevel) * Math.min(1, dt * 6);
    const heatTarget = wantsNitro
      ? 1.0
      : this.spec.drivetrain === 'twin-turbo' && effThrottle > 0.72 && this.rpm > 4200
        ? 0.78
        : 0;
    const heatRate = heatTarget > this.turboHeat ? 0.55 : 0.28;
    this.turboHeat += (heatTarget - this.turboHeat) * Math.min(1, dt * heatRate);

    // Collectible collision
    const pickupRadiusSq = 2.05 * 2.05;
    for (const item of collectibles) {
      if (item.collected) continue;
      const dx = item.x - this.x;
      const dy = item.y - this.y;
      if (dx * dx + dy * dy <= pickupRadiusSq) {
        item.collected = true;
        if (item.type === 'coin') {
          this.coins += 25;
          events.collectedCoins++;
          this.coinStreakCount++;
          this.coinStreakTimer = 1.8;
          const bonus = this.coinStreakCount >= 3 ? 8 : 4;
          this.nitro = Math.min(this.nitroCapacity, this.nitro + bonus);
        } else {
          this.fuel = this.getEffectiveFuelCapacity();
          events.collectedFuel++;
          events.comboText = 'FUEL FULL!';
        }
      }
    }

    return events;
  }
}

export interface SoftContactResult {
  collided: boolean;
  impulse: number;
  contactX: number;
  contactY: number;
}

/**
 * 120 Hz 2D OBB/capsule soft-contact solver for Same-Lane pack racing.
 * Enforces restitution = 0.25, per-car impulse cap <= 6.5 m/s, and 0.18s cooldown per pair.
 */
export function solveSoftContactPair(
  carA: VehiclePhysics,
  carB: VehiclePhysics,
  idxA: number,
  idxB: number,
  cooldownMap: Map<string, number>,
  dt: number
): SoftContactResult {
  const pairKey = idxA < idxB ? `${idxA}:${idxB}` : `${idxB}:${idxA}`;
  const prevCooldown = cooldownMap.get(pairKey) ?? 0;
  if (prevCooldown > 0) {
    cooldownMap.set(pairKey, Math.max(0, prevCooldown - dt));
  }

  if (carA.wrecked || carB.wrecked) {
    return { collided: false, impulse: 0, contactX: 0, contactY: 0 };
  }

  const dx = carB.x - carA.x;
  const dy = carB.y - carA.y;
  // Quick broadphase circle reject
  const maxReach = (carA.spec.chassisLength + carB.spec.chassisLength) * 0.52;
  if (dx * dx + dy * dy > maxReach * maxReach) {
    return { collided: false, impulse: 0, contactX: 0, contactY: 0 };
  }

  const cosA = Math.cos(carA.angle);
  const sinA = Math.sin(carA.angle);
  const cosB = Math.cos(carB.angle);
  const sinB = Math.sin(carB.angle);

  const hLA = carA.spec.chassisLength * 0.46;
  const hHA = carA.spec.chassisHeight * 0.48 + 0.12;
  const hLB = carB.spec.chassisLength * 0.46;
  const hHB = carB.spec.chassisHeight * 0.48 + 0.12;

  // 4 SAT candidate normals (2 from carA, 2 from carB)
  const axesX = [cosA, -sinA, cosB, -sinB];
  const axesY = [sinA, cosA, sinB, cosB];

  let minPen = Infinity;
  let bestNx = 1;
  let bestNy = 0;

  for (let i = 0; i < 4; i++) {
    const ax = axesX[i];
    const ay = axesY[i];
    const projA =
      Math.abs(ax * cosA + ay * sinA) * hLA +
      Math.abs(ax * -sinA + ay * cosA) * hHA;
    const projB =
      Math.abs(ax * cosB + ay * sinB) * hLB +
      Math.abs(ax * -sinB + ay * cosB) * hHB;
    const dist = Math.abs(dx * ax + dy * ay);
    const pen = projA + projB - dist;
    if (pen <= 0) {
      return { collided: false, impulse: 0, contactX: 0, contactY: 0 };
    }
    if (pen < minPen) {
      minPen = pen;
      const sign = dx * ax + dy * ay >= 0 ? 1 : -1;
      bestNx = ax * sign;
      bestNy = ay * sign;
    }
  }

  // Separate along minimum translation vector
  const invMassA = 1 / Math.max(0.25, carA.spec.mass);
  const invMassB = 1 / Math.max(0.25, carB.spec.mass);
  const invSum = invMassA + invMassB;

  const sep = Math.min(0.65, minPen * 0.85);
  carA.x -= bestNx * sep * (invMassA / invSum);
  carA.y -= bestNy * sep * (invMassA / invSum);
  carB.x += bestNx * sep * (invMassB / invSum);
  carB.y += bestNy * sep * (invMassB / invSum);

  // Relative velocity along normal from A -> B
  const rvx = carB.vx - carA.vx;
  const rvy = carB.vy - carA.vy;
  const velAlongNormal = rvx * bestNx + rvy * bestNy;

  if (velAlongNormal >= 0) {
    return {
      collided: false,
      impulse: 0,
      contactX: (carA.x + carB.x) * 0.5,
      contactY: (carA.y + carB.y) * 0.5,
    };
  }

  const restitution = 0.25;
  const rawJ = (-(1 + restitution) * velAlongNormal) / invSum;
  // Cap per-car velocity delta <= 6.5 m/s
  const maxJ = 6.5 / Math.max(invMassA, invMassB);
  const j = Math.max(0, Math.min(maxJ, rawJ));

  carA.vx -= j * invMassA * bestNx;
  carA.vy -= j * invMassA * bestNy;
  carB.vx += j * invMassB * bestNx;
  carB.vy += j * invMassB * bestNy;

  // Mild pitch disturbance on bumper tap
  carA.angularVel -= bestNx * j * 0.08;
  carB.angularVel += bestNx * j * 0.08;

  const currentCd = cooldownMap.get(pairKey) ?? 0;
  const peakDeltaV = j * Math.max(invMassA, invMassB);
  if (currentCd <= 0 && peakDeltaV > 0.35) {
    cooldownMap.set(pairKey, 0.18);
    return {
      collided: true,
      impulse: Math.min(6.5, peakDeltaV),
      contactX: (carA.x + carB.x) * 0.5,
      contactY: (carA.y + carB.y) * 0.5,
    };
  }

  return {
    collided: false,
    impulse: 0,
    contactX: (carA.x + carB.x) * 0.5,
    contactY: (carA.y + carB.y) * 0.5,
  };
}

