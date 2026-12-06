import {
  AutoplayDamageContext,
  DamageModelId,
  DamagePhysicsModifiers,
  DamageSubsystemId,
  VehicleDamageSnapshot,
} from './types';

export const NEUTRAL_DAMAGE_MODIFIERS: DamagePhysicsModifiers = {
  torqueMult: 1.0,
  maxSpeedMult: 1.0,
  fuelBurnMult: 1.0,
  springMult: 1.0,
  damperMult: 1.0,
  rideHeightMult: 1.0,
  gripMult: 1.0,
  chassisBleedMult: 1.0,
  sputterDrop: 0.0,
};

export interface DamageRepairReport {
  repaired: boolean;
  totalPointsRestored: number;
  engineDelta: number;
  suspensionDelta: number;
  tiresDelta: number;
  chassisDelta: number;
  label: string;
}

export interface ReplayDamageSnapshot {
  engine: number;
  suspension: number;
  tires: number;
  chassis: number;
  smokeIntensity: number;
  rideHeightScale: number;
}

export function createEmptyReplayDamageSnapshot(): ReplayDamageSnapshot {
  return {
    engine: 100,
    suspension: 100,
    tires: 100,
    chassis: 100,
    smokeIntensity: 0,
    rideHeightScale: 1.0,
  };
}

export function sanitizeDamageModel(raw: unknown): DamageModelId {
  return raw === 'simulation' ? 'simulation' : 'arcade';
}

function clampHealth(v: number): number {
  if (!Number.isFinite(v)) return 100;
  return Math.max(0, Math.min(100, v));
}

/**
 * Pure, deterministic 4-Subsystem Mechanical Damage & Pit-Stop Repair engine.
 * - In `'arcade'` mode (default), all health stays at 100 and modifiers remain exact 1.0 identity.
 * - In `'simulation'` mode, hard landings, roof/bumper scrapes, redline/nitro heat, extreme tire
 *   skid, rockslide boulders, and geyser blasts gradually degrade Engine, Suspension, Tires, and
 *   Chassis—while never deadlocking the vehicle (bounded limp floors) and rewarding Checkpoint
 *   Pit-Stop services and Field Repairs.
 */
export class VehicleDamageModel {
  private model: DamageModelId;
  public engine = 100;
  public suspension = 100;
  public tires = 100;
  public chassis = 100;

  private lastHitSubsystem: DamageSubsystemId | null = null;
  private lastHitTimer = 0;
  private pitStopFlashTimer = 0;
  private totalRepairs = 0;
  private simClock = 0;
  private sputterCooldown = 0;
  private lastSputterAudioFired = false;

  // Scratch modifier object to avoid per-step heap allocations
  private readonly modScratch: DamagePhysicsModifiers = { ...NEUTRAL_DAMAGE_MODIFIERS };

  constructor(model: DamageModelId = 'arcade') {
    this.model = sanitizeDamageModel(model);
  }

  public getModel(): DamageModelId {
    return this.model;
  }

  public setModel(model: DamageModelId): void {
    const next = sanitizeDamageModel(model);
    if (next === this.model) return;
    this.model = next;
    if (this.model === 'arcade') {
      this.reset();
    }
  }

  public isSimulation(): boolean {
    return this.model === 'simulation';
  }

  public reset(): void {
    this.engine = 100;
    this.suspension = 100;
    this.tires = 100;
    this.chassis = 100;
    this.lastHitSubsystem = null;
    this.lastHitTimer = 0;
    this.pitStopFlashTimer = 0;
    this.totalRepairs = 0;
    this.simClock = 0;
    this.sputterCooldown = 0;
    this.lastSputterAudioFired = false;
  }

  public getOverallHealth(): number {
    return Math.round(
      this.engine * 0.3 +
        this.suspension * 0.28 +
        this.tires * 0.22 +
        this.chassis * 0.2
    );
  }

  public getMissingHealthTotal(): number {
    return (100 - this.engine) + (100 - this.suspension) + (100 - this.tires) + (100 - this.chassis);
  }

  /**
   * Computes fair coin cost for an on-demand Field Emergency Repair (`KeyF` / Garage Quick Pit).
   * Returns 0 if already near-pristine (< 12 total missing points) or in Arcade mode.
   */
  public getFieldRepairCost(): number {
    if (this.model !== 'simulation') return 0;
    const missing = this.getMissingHealthTotal();
    if (missing < 12) return 0;
    return Math.max(15, Math.min(95, Math.round(missing * 0.26)));
  }

  private getChassisBleedMultiplier(): number {
    if (this.chassis >= 45) return 1.0;
    return 1.0 + ((45 - this.chassis) / 45) * 0.38;
  }

  private applyRawDamage(sub: DamageSubsystemId, amount: number, allowBleed = true): number {
    if (this.model !== 'simulation' || amount <= 0.0001) return 0;
    const mult = allowBleed && sub !== 'chassis' ? this.getChassisBleedMultiplier() : 1.0;
    const delta = amount * mult;
    let prev = 100;
    if (sub === 'engine') {
      prev = this.engine;
      this.engine = clampHealth(this.engine - delta);
    } else if (sub === 'suspension') {
      prev = this.suspension;
      this.suspension = clampHealth(this.suspension - delta);
    } else if (sub === 'tires') {
      prev = this.tires;
      this.tires = clampHealth(this.tires - delta);
    } else {
      prev = this.chassis;
      this.chassis = clampHealth(this.chassis - delta);
    }
    const lost = prev - this[sub];
    if (lost >= 1.2) {
      this.lastHitSubsystem = sub;
      this.lastHitTimer = 1.15;
    }
    return lost;
  }

  /**
   * Continuous fixed-timestep thermal/skid wear + timer decay.
   * Returns `{ sputterTriggered: boolean }` so audio can emit an occasional subtle engine cough.
   */
  public stepFixed(
    dt: number,
    rpm: number,
    throttle: number,
    nitroActive: boolean,
    turboHeat: number,
    avgSkidIntensity: number,
    speedMs: number,
    tirePressureMult = 1.0
  ): { sputterTriggered: boolean } {
    this.simClock += dt;
    this.lastSputterAudioFired = false;
    if (this.lastHitTimer > 0) this.lastHitTimer = Math.max(0, this.lastHitTimer - dt);
    if (this.pitStopFlashTimer > 0) {
      this.pitStopFlashTimer = Math.max(0, this.pitStopFlashTimer - dt);
    }
    if (this.sputterCooldown > 0) {
      this.sputterCooldown = Math.max(0, this.sputterCooldown - dt);
    }

    if (this.model !== 'simulation' || dt <= 0) {
      return { sputterTriggered: false };
    }

    // Gentle thermal engine wear only when pushing prolonged redline or hot Nitro
    const redlineRatio = Math.max(0, (rpm - 6400) / 1800);
    const nitroWear = nitroActive ? 0.42 + turboHeat * 0.28 : 0;
    const engWear = (redlineRatio * throttle * 0.34 + nitroWear) * dt;
    if (engWear > 0) {
      this.engine = clampHealth(this.engine - engWear);
    }

    // Tire wear from aggressive prolonged wheelspin/skidding at speed
    if (avgSkidIntensity > 0.32 && speedMs > 2.5) {
      // Very high or very low tire pressure wears slightly faster during heavy slide
      const pressureFactor = 1.0 + Math.abs(tirePressureMult - 1.0) * 0.45;
      const tireWear = (avgSkidIntensity - 0.32) * 0.58 * pressureFactor * dt;
      this.tires = clampHealth(this.tires - tireWear);
    }

    // Engine sputter pulse audio cue when critically low (< 22%) and under throttle
    if (this.engine < 22 && throttle > 0.35 && this.sputterCooldown <= 0) {
      const wave = Math.sin(this.simClock * 11.4) * Math.sin(this.simClock * 4.3);
      if (wave > 0.72) {
        this.sputterCooldown = 1.45;
        this.lastSputterAudioFired = true;
      }
    }

    return { sputterTriggered: this.lastSputterAudioFired };
  }

  /**
   * Called when physics emits a landing impact (0..1 normalized).
   * `bumpAbsorbMult` comes from the player's Pro Suspension Tune (< 1 mitigates shock!).
   */
  public applyLandingImpact(impactNorm: number, bumpAbsorbMult = 1.0): number {
    if (this.model !== 'simulation' || impactNorm < 0.38) return 0;
    const excess = (impactNorm - 0.38) / 0.62; // 0..1
    const severity = excess * excess * 18.5 * Math.max(0.55, Math.min(1.5, bumpAbsorbMult));
    const susLost = this.applyRawDamage('suspension', severity);
    const tireLost = this.applyRawDamage('tires', severity * 0.42);
    const chsLost = excess > 0.45 ? this.applyRawDamage('chassis', (excess - 0.45) * 9.5, false) : 0;
    return susLost + tireLost + chsLost;
  }

  /**
   * Called on roof/bumper terrain contact (`scrapeNorm` 0..1).
   */
  public applyChassisScrape(scrapeNorm: number): number {
    if (this.model !== 'simulation' || scrapeNorm < 0.14) return 0;
    const chsLost = this.applyRawDamage('chassis', scrapeNorm * 11.5, false);
    const engLost = scrapeNorm > 0.4 ? this.applyRawDamage('engine', (scrapeNorm - 0.4) * 6.0) : 0;
    return chsLost + engLost;
  }

  /**
   * Called when a rolling rockslide boulder hits the player vehicle.
   */
  public applyBoulderImpact(strength: number): number {
    if (this.model !== 'simulation' || strength <= 0.05) return 0;
    const s = Math.min(1.2, strength);
    const chsLost = this.applyRawDamage('chassis', 10.5 * s, false);
    const engLost = this.applyRawDamage('engine', 7.5 * s);
    const susLost = this.applyRawDamage('suspension', 6.0 * s);
    const tireLost = this.applyRawDamage('tires', 5.0 * s);
    return chsLost + engLost + susLost + tireLost;
  }

  /**
   * Called when a volcanic thermal geyser erupts directly beneath the player vehicle.
   */
  public applyGeyserBlast(intensity = 0.7): number {
    if (this.model !== 'simulation' || intensity <= 0.05) return 0;
    const s = Math.min(1.2, intensity);
    const engLost = this.applyRawDamage('engine', 5.2 * s);
    const susLost = this.applyRawDamage('suspension', 3.4 * s);
    return engLost + susLost;
  }

  /**
   * Called on same-lane pack soft contact bump (gentle wear only on hard hits).
   */
  public applySoftContactBump(impulse: number): number {
    if (this.model !== 'simulation' || impulse < 0.55) return 0;
    const excess = Math.min(1, (impulse - 0.55) * 0.9);
    return this.applyRawDamage('chassis', excess * 3.8, false);
  }

  /**
   * Free Checkpoint Pit-Stop Service at every 250m milestone gate (restores up to +52% per subsystem).
   */
  public applyCheckpointPitStop(restorePoints = 52): DamageRepairReport {
    return this.applyRepair(restorePoints, 'CHECKPOINT PIT-STOP');
  }

  /**
   * Partial field patch when collecting a Fuel Canister on custom tracks (no 250m gates).
   */
  public applyCustomFuelPatch(restorePoints = 22): DamageRepairReport {
    return this.applyRepair(restorePoints, 'FIELD PATCH');
  }

  /**
   * Full 100% rebuild used by paid Field Emergency Repair (`KeyF`) or Garage Quick Pit.
   */
  public applyFullPitRepair(label = 'FULL PIT SERVICE'): DamageRepairReport {
    return this.applyRepair(100, label);
  }

  private applyRepair(points: number, label: string): DamageRepairReport {
    if (this.model !== 'simulation' || points <= 0) {
      return {
        repaired: false,
        totalPointsRestored: 0,
        engineDelta: 0,
        suspensionDelta: 0,
        tiresDelta: 0,
        chassisDelta: 0,
        label,
      };
    }
    const prevE = this.engine;
    const prevS = this.suspension;
    const prevT = this.tires;
    const prevC = this.chassis;

    this.engine = clampHealth(this.engine + points);
    this.suspension = clampHealth(this.suspension + points);
    this.tires = clampHealth(this.tires + points);
    this.chassis = clampHealth(this.chassis + points);

    const engineDelta = Math.round(this.engine - prevE);
    const suspensionDelta = Math.round(this.suspension - prevS);
    const tiresDelta = Math.round(this.tires - prevT);
    const chassisDelta = Math.round(this.chassis - prevC);
    const totalPointsRestored = engineDelta + suspensionDelta + tiresDelta + chassisDelta;

    if (totalPointsRestored > 0) {
      this.pitStopFlashTimer = 1.6;
      this.totalRepairs++;
      this.lastHitTimer = 0;
    }

    return {
      repaired: totalPointsRestored > 0,
      totalPointsRestored,
      engineDelta,
      suspensionDelta,
      tiresDelta,
      chassisDelta,
      label,
    };
  }

  /**
   * Computes bounded physics modifiers for VehiclePhysics.step().
   * Exact 1.0 identity in Arcade mode or when all subsystems >= 75%.
   */
  public getPhysicsModifiers(): DamagePhysicsModifiers {
    if (this.model !== 'simulation') {
      return NEUTRAL_DAMAGE_MODIFIERS;
    }

    // Progressive smooth degradation starting below 75% health, bounded limp floors
    const engLoss = Math.max(0, (75 - this.engine) / 75);
    const susLoss = Math.max(0, (75 - this.suspension) / 75);
    const tireLoss = Math.max(0, (75 - this.tires) / 75);

    let sputterDrop = 0;
    if (this.engine < 22) {
      const wave = Math.sin(this.simClock * 11.4) * Math.sin(this.simClock * 4.3);
      if (wave > 0.65) {
        sputterDrop = ((22 - this.engine) / 22) * 0.28;
      }
    }

    const out = this.modScratch;
    out.torqueMult = Math.max(0.6, (1.0 - engLoss * 0.36) * (1.0 - sputterDrop));
    out.maxSpeedMult = Math.max(0.68, 1.0 - engLoss * 0.22 - tireLoss * 0.12);
    out.fuelBurnMult = 1.0 + engLoss * 0.22;
    out.springMult = Math.max(0.64, 1.0 - susLoss * 0.36);
    out.damperMult = Math.max(0.55, 1.0 - susLoss * 0.45);
    out.rideHeightMult = Math.max(0.8, 1.0 - susLoss * 0.2);
    out.gripMult = Math.max(0.66, 1.0 - tireLoss * 0.34);
    out.chassisBleedMult = this.getChassisBleedMultiplier();
    out.sputterDrop = sputterDrop;
    return out;
  }

  public getSmokeIntensity(): number {
    if (this.model !== 'simulation' || this.engine >= 45) return 0;
    return Math.min(1, (45 - this.engine) / 45);
  }

  public getSnapshot(): VehicleDamageSnapshot {
    const overall = this.getOverallHealth();
    const smokeIntensity = this.getSmokeIntensity();
    const limpActive =
      this.model === 'simulation' &&
      (this.engine < 25 || this.suspension < 25 || this.tires < 25);
    return {
      model: this.model,
      engine: Math.round(this.engine),
      suspension: Math.round(this.suspension),
      tires: Math.round(this.tires),
      chassis: Math.round(this.chassis),
      overall,
      lastHitSubsystem: this.lastHitTimer > 0 ? this.lastHitSubsystem : null,
      lastHitTimer: this.lastHitTimer,
      pitStopFlashTimer: this.pitStopFlashTimer,
      totalRepairs: this.totalRepairs,
      smokeIntensity,
      sputtering: this.model === 'simulation' && this.engine < 22 && this.lastSputterAudioFired,
      limpActive,
    };
  }

  public getAutoplayContext(): AutoplayDamageContext {
    return {
      simulationActive: this.model === 'simulation',
      engine: this.engine,
      suspension: this.suspension,
      tires: this.tires,
      chassis: this.chassis,
      overall: this.getOverallHealth(),
    };
  }

  public writeReplaySnapshot(out: ReplayDamageSnapshot, tuneRideHeightMult: number): void {
    const mods = this.getPhysicsModifiers();
    out.engine = this.engine;
    out.suspension = this.suspension;
    out.tires = this.tires;
    out.chassis = this.chassis;
    out.smokeIntensity = this.getSmokeIntensity();
    out.rideHeightScale = tuneRideHeightMult * mods.rideHeightMult;
  }
}
