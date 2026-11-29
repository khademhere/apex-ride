import {
  CollectibleItem,
  ControlInput,
  GameOverReason,
  VEHICLES,
  VehicleId,
  VehicleSpec,
  WheelState,
} from './types';
import { terrainHeightAt, terrainSlopeAt } from './terrain';

export const FIXED_DT = 1 / 120;
const GRAVITY = 16.8;

export interface PhysicsStepEvents {
  collectedCoins: number;
  collectedFuel: number;
  landingImpact: number;
  roofScrape: number;
  comboText: string | null;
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

  private airAccumAngle = 0;
  private roofUpsideDownTimer = 0;
  private outOfFuelStoppedTimer = 0;
  private wasGrounded = true;

  constructor(vehicleId: VehicleId) {
    this.spec = VEHICLES[vehicleId];
    this.reset(vehicleId);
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
    this.fuel = this.spec.fuelCapacity;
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
  }

  public switchVehicleKeepRun(vehicleId: VehicleId): void {
    this.spec = VEHICLES[vehicleId];
    this.fuel = Math.min(this.spec.fuelCapacity, Math.max(this.fuel, 40));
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
  }

  public step(
    input: ControlInput,
    collectibles: CollectibleItem[],
    dt: number = FIXED_DT
  ): PhysicsStepEvents {
    const events: PhysicsStepEvents = {
      collectedCoins: 0,
      collectedFuel: 0,
      landingImpact: 0,
      roofScrape: 0,
      comboText: null,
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

    const hasFuel = this.fuel > 0;
    const effThrottle = hasFuel ? throttle : 0;

    // Consume fuel smoothly
    const burn = (this.spec.fuelBurnIdle + effThrottle * this.spec.fuelBurnThrottle) * dt;
    this.fuel = Math.max(0, this.fuel - burn);

    const cosA = Math.cos(this.angle);
    const sinA = Math.sin(this.angle);

    // Accumulate forces on chassis
    let fx = 0;
    let fy = -this.spec.mass * GRAVITY;
    let torque = 0;

    // Aerodynamic drag
    const speedSq = this.vx * this.vx + this.vy * this.vy;
    const speed = Math.sqrt(speedSq);
    if (speed > 0.01) {
      const drag = 0.014 * speedSq;
      fx -= (this.vx / speed) * drag;
      fy -= (this.vy / speed) * drag;
    }

    // Chassis forward axis in world
    const fwdX = cosA;
    const fwdY = sinA;
    // Suspension local down axis (-up) in world
    const upX = -sinA;
    const upY = cosA;

    let grounded = 0;
    let totalSkid = 0;
    let maxWheelImpact = 0;
    const drivenCount = this.wheels.filter((w) => w.spec.driven).length || 1;

    for (const w of this.wheels) {
      w.prevCompression = w.compression;

      // Wheel mount point in world space
      const mountWX = this.x + w.spec.localX * cosA - w.spec.localY * sinA;
      const mountWY = this.y + w.spec.localX * sinA + w.spec.localY * cosA;

      // Extended hub position at full droop
      const fullHubX = mountWX - upX * w.spec.restLength;
      const fullHubY = mountWY - upY * w.spec.restLength;

      const groundY = terrainHeightAt(fullHubX);
      const slope = terrainSlopeAt(fullHubX);
      const invNorm = 1 / Math.sqrt(slope * slope + 1);
      const normX = -slope * invNorm;
      const normY = invNorm;
      const tangX = invNorm;
      const tangY = slope * invNorm;

      w.groundY = groundY;
      w.groundSlope = slope;

      // Distance from wheel center along surface normal to ground
      // Vertical clearance adjustment for slope contact
      const contactRadius = w.spec.radius * invNorm;
      const bottomY = fullHubY - contactRadius;
      const penetration = groundY - bottomY;

      if (penetration > 0) {
        const wasWheelGrounded = w.grounded;
        w.grounded = true;
        grounded++;

        const comp = Math.min(w.spec.maxCompression + 0.25, penetration);
        w.compression = Math.min(w.spec.maxCompression, comp);

        const compVel = (w.compression - w.prevCompression) / dt;
        // Progressive bump-stop when nearing max suspension travel
        const bumpRatio = Math.max(0, (comp - w.spec.maxCompression * 0.85) / 0.2);
        const bumpForce = bumpRatio * bumpRatio * 140;

        const springForce = w.compression * w.spec.stiffness + compVel * w.spec.damping + bumpForce;
        const clampedNormal = Math.max(0, springForce);
        w.normalForce = clampedNormal;

        if (!wasWheelGrounded && compVel > 1.8) {
          maxWheelImpact = Math.max(maxWheelImpact, Math.min(1, compVel / 10));
        }

        // Apply normal force along terrain normal
        const nfx = normX * clampedNormal;
        const nfy = normY * clampedNormal;
        fx += nfx;
        fy += nfy;

        const rx = fullHubX - this.x;
        const ry = fullHubY - this.y;
        torque += rx * nfy - ry * nfx;

        // Hard bottom-out impulse protection
        if (penetration > w.spec.maxCompression + 0.08) {
          const excess = penetration - (w.spec.maxCompression + 0.08);
          this.y += excess * 0.45;
          if (this.vy < 0) this.vy *= 0.65;
        }

        // Wheel surface tangent velocity
        const velAtContactX = this.vx - this.angularVel * ry;
        const velAtContactY = this.vy + this.angularVel * rx;
        const vLong = velAtContactX * tangX + velAtContactY * tangY;

        // Drivetrain & braking force along terrain tangent
        let driveForce = 0;
        const speedRatio = Math.max(0, Math.min(1, Math.abs(vLong) / this.spec.maxSpeed));
        // Torque curve drops smoothly past 75% maxSpeed
        const torqueMult = speedRatio < 0.75 ? 1.0 : Math.max(0.15, 1.0 - (speedRatio - 0.75) * 3.2);

        if (w.spec.driven && effThrottle > 0) {
          driveForce += (effThrottle * this.spec.engineTorque * torqueMult) / drivenCount;
        }
        if (brake > 0) {
          if (vLong > 0.6) {
            driveForce -= (brake * this.spec.brakeTorque) / this.wheels.length;
          } else {
            // Reverse gear
            driveForce -= (brake * this.spec.engineTorque * 0.58) / drivenCount;
          }
        }

        // Rolling resistance
        driveForce -= vLong * 0.14;

        // Clamp longitudinal force by tire traction cone
        const maxTraction = clampedNormal * this.spec.tireGrip + 1.8;
        const appliedForce = Math.max(-maxTraction, Math.min(maxTraction, driveForce));
        const slip = Math.abs(driveForce - appliedForce) / (maxTraction + 1);

        const tfx = tangX * appliedForce;
        const tfy = tangY * appliedForce;
        fx += tfx;
        fy += tfy;
        torque += rx * tfy - ry * tfx;

        // Update wheel visual position & spin
        const visualComp = Math.min(w.spec.maxCompression, comp);
        w.worldX = mountWX - upX * (w.spec.restLength - visualComp);
        w.worldY = mountWY - upY * (w.spec.restLength - visualComp);

        const targetWheelOmega = vLong / w.spec.radius + (effThrottle - brake * 0.6) * slip * 18;
        w.angularVel += (targetWheelOmega - w.angularVel) * Math.min(1, dt * 25);
        w.spinAngle -= w.angularVel * dt;
        w.slipRatio = slip;
        w.skidIntensity = Math.min(
          1,
          slip * 1.4 + (brake > 0.25 && Math.abs(vLong) > 3 ? 0.65 : 0) + (effThrottle > 0.5 && Math.abs(vLong) > 2 ? 0.28 : 0)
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

    // Air-time & flip combo tracking
    if (grounded === 0) {
      this.airTime += dt;
      this.airAccumAngle += this.angularVel * dt;

      // Air pitch control:
      // Dedicated lean (-1..+1) OR throttle pitches nose up, brake pitches nose down
      const pitchControl =
        Math.abs(lean) > 0.05 ? lean : effThrottle * 0.85 - brake * 0.85;
      torque += pitchControl * this.spec.airPitchTorque;
      // Gentle angular stabilizer
      torque -= this.angularVel * 0.65;
    } else {
      if (!this.wasGrounded && this.airTime > 0.75) {
        const fullFlips = Math.floor((Math.abs(this.airAccumAngle) + 0.55) / (Math.PI * 2));
        if (fullFlips >= 1) {
          this.flips += fullFlips;
          const dir = this.airAccumAngle > 0 ? 'BACKFLIP' : 'FRONTFLIP';
          events.comboText = fullFlips > 1 ? `${fullFlips}× ${dir}! +${fullFlips * 100}` : `${dir}! +100`;
          this.coins += fullFlips * 100;
        } else if (this.airTime > 1.4) {
          events.comboText = `BIG AIR ${this.airTime.toFixed(1)}S`;
        }
        this.bestAirTime = Math.max(this.bestAirTime, this.airTime);
      }
      this.airTime = 0;
      this.airAccumAngle = 0;

      // Subtle lean assist on ground for wheelie balance
      if (Math.abs(lean) > 0.05) {
        torque += lean * this.spec.airPitchTorque * 0.45;
      }
    }
    this.wasGrounded = grounded > 0;
    events.landingImpact = maxWheelImpact;

    // Integrate chassis linear & angular motion
    this.vx += (fx / this.spec.mass) * dt;
    this.vy += (fy / this.spec.mass) * dt;
    this.angularVel += (torque / this.spec.inertia) * dt;
    this.angularVel *= 1 - 0.15 * dt;

    // Left boundary guard (cannot reverse off world start)
    if (this.x < -8 && this.vx < 0) {
      this.x = -8;
      this.vx = 0;
    }

    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.angle += this.angularVel * dt;

    // Normalize angle to [-PI, PI] for safety checks while keeping airAccumAngle continuous
    while (this.angle > Math.PI) this.angle -= Math.PI * 2;
    while (this.angle < -Math.PI) this.angle += Math.PI * 2;

    // Roof / roll-cage collision check
    const cA = Math.cos(this.angle);
    const sA = Math.sin(this.angle);
    let roofHit = false;
    for (const rp of this.spec.roofLocalPoints) {
      const rwx = this.x + rp.x * cA - rp.y * sA;
      const rwy = this.y + rp.x * sA + rp.y * cA;
      const gy = terrainHeightAt(rwx);
      if (rwy < gy + 0.08) {
        roofHit = true;
        const pen = gy + 0.08 - rwy;
        this.y += pen * 0.85;
        if (this.vy < -1.5) {
          events.roofScrape = Math.min(1, Math.abs(this.vy) / 8);
        }
        this.vy = Math.max(0.2, -this.vy * 0.2);
        this.vx *= 0.86;
        this.angularVel *= 0.6;
      }
    }

    if (roofHit && Math.abs(this.angle) > 1.75) {
      this.roofUpsideDownTimer += dt;
      if (this.roofUpsideDownTimer > 0.55) {
        this.wrecked = true;
        this.gameOverReason = 'wreck';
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
    const speedKmh = Math.hypot(this.vx, this.vy) * 3.6;
    this.peakSpeedKmh = Math.max(this.peakSpeedKmh, speedKmh);

    // Realistic RPM curve
    const wheelSpeed = Math.abs(this.vx) / this.spec.maxSpeed;
    const gearWave = (wheelSpeed * 4.5) % 1;
    const targetRpm =
      1150 +
      effThrottle * 2400 +
      Math.min(1, wheelSpeed * 1.15) * 3200 +
      gearWave * 950 +
      (totalSkid > 0.4 ? 850 : 0);
    this.rpm += (Math.min(7900, targetRpm) - this.rpm) * Math.min(1, dt * 10);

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
        } else {
          this.fuel = this.spec.fuelCapacity;
          events.collectedFuel++;
          events.comboText = 'FUEL FULL!';
        }
      }
    }

    // Keep unused fwdX/fwdY referenced cleanly
    void fwdX;
    void fwdY;

    return events;
  }
}
