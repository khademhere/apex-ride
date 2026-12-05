import * as THREE from 'three';
import {
  AIStateLabel,
  AiPersonalityId,
  BiomeId,
  BridgeLoadPoint,
  CollectibleItem,
  GameModeId,
  GraphicsPreset,
  PackPacingMode,
  PackRaceConfig,
  PackTelemetrySummary,
  RaceStandingsEntry,
  ReplayRivalSnapshot,
  RivalCollisionMode,
  RivalCount,
  RivalIdentity,
  RivalRuntimeState,
  SlipstreamTelemetry,
  VEHICLES,
  VehicleId,
} from './types';
import { PhysicsEnvModifiers, VehiclePhysics, solveSoftContactPair } from './physics';
import { PredictiveAutoplay } from './autoplay';
import type { HazardCarQuery, HazardManager } from './hazards';
import { VehicleRig } from './vehicleMesh';
import { ProceduralTextureLibrary } from './textures';
import { terrainHeightAt, terrainSlopeAt } from './terrain';
import { ParticleSystem } from './particles';
import { TireTrackSystem } from './tireTracks';
import { PROP_CHUNK_WIDTH, WorldPropsManager, getBridgeSpanForChunk } from './props';
import { DEFAULT_UPGRADE_MULTIPLIERS } from './garage';
import { disposeHierarchy } from './diagnostics';

export const PACK_STORAGE_KEY = 'apex_ridge_pack_v1';

const RIVAL_SLOTS: Array<{
  id: string;
  name: string;
  colorHex: string;
  personality: AiPersonalityId;
}> = [
  { id: 'apex-1', name: 'APEX-1', colorHex: '#38BDF8', personality: 'speedrunner' },
  { id: 'vortex', name: 'VORTEX', colorHex: '#C084FC', personality: 'stunt-showman' },
  { id: 'kodiak', name: 'KODIAK', colorHex: '#F59E0B', personality: 'safe-explorer' },
];

const ALL_VEHICLES: VehicleId[] = [
  'baja-truck',
  'rally-buggy',
  'armored-6x6',
  'cyber-rover',
  'sand-rail',
];

const PARALLEL_LANE_Z_PLAYER = 1.15;
const PARALLEL_LANE_Z_RIVALS = [-1.15, 2.75, -2.75];
const PARALLEL_GRID_X_OFFSETS = [5.2, -5.2, 10.4];
const SAME_LANE_GRID_X_OFFSETS = [5.5, -5.0, 11.0];

export function computePackGridPlacement(
  playerX: number,
  slot: number,
  sameLane: boolean
): { x: number; laneZ: number } {
  const xOffset = sameLane
    ? (SAME_LANE_GRID_X_OFFSETS[slot] ?? -(slot + 1) * 5.5)
    : (PARALLEL_GRID_X_OFFSETS[slot] ?? 0);
  const laneZ = sameLane ? 0 : (PARALLEL_LANE_Z_RIVALS[slot] ?? 0);
  return { x: playerX + xOffset, laneZ };
}

export function createDefaultPackConfig(): PackRaceConfig {
  return {
    version: 1,
    rivalCount: 3,
    collisionMode: 'parallel-lanes',
    pacingMode: 'close-pack',
    showRivalTags: true,
  };
}

export function sanitizePackConfig(raw: unknown): PackRaceConfig {
  const def = createDefaultPackConfig();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Partial<PackRaceConfig>;
  const rc: RivalCount =
    obj.rivalCount === 0 || obj.rivalCount === 1 || obj.rivalCount === 2 || obj.rivalCount === 3
      ? obj.rivalCount
      : def.rivalCount;
  const cm: RivalCollisionMode =
    obj.collisionMode === 'parallel-lanes' || obj.collisionMode === 'same-lane-contact'
      ? obj.collisionMode
      : def.collisionMode;
  const pm: PackPacingMode =
    obj.pacingMode === 'pure-sim' || obj.pacingMode === 'close-pack'
      ? obj.pacingMode
      : def.pacingMode;
  return {
    version: 1,
    rivalCount: rc,
    collisionMode: cm,
    pacingMode: pm,
    showRivalTags: typeof obj.showRivalTags === 'boolean' ? obj.showRivalTags : def.showRivalTags,
  };
}

export function loadPackConfig(): PackRaceConfig {
  try {
    if (typeof localStorage === 'undefined') return createDefaultPackConfig();
    const raw = localStorage.getItem(PACK_STORAGE_KEY);
    if (!raw) return createDefaultPackConfig();
    return sanitizePackConfig(JSON.parse(raw));
  } catch {
    return createDefaultPackConfig();
  }
}

export function savePackConfig(cfg: PackRaceConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(PACK_STORAGE_KEY, JSON.stringify(sanitizePackConfig(cfg)));
  } catch {
    // Ignore storage restriction
  }
}

export function pickRivalVehicles(playerVehicle: VehicleId): [VehicleId, VehicleId, VehicleId] {
  const pool = ALL_VEHICLES.filter((v) => v !== playerVehicle);
  // Deterministic sporty lineup for the 3 slots
  return [
    pool[0] ?? 'rally-buggy',
    pool[2] ?? pool[1] ?? 'sand-rail',
    pool[1] ?? 'armored-6x6',
  ];
}

export interface SlipstreamEvalResult {
  active: boolean;
  targetSlot: number | null;
  targetName: string | null;
  distanceMeters: number | null;
}

export function evaluateSlipstreamCandidate(
  playerX: number,
  playerY: number,
  playerVx: number,
  rivals: ReadonlyArray<{
    slot: number;
    name: string;
    x: number;
    y: number;
    vx: number;
    wrecked: boolean;
    invulnTimer: number;
  }>
): SlipstreamEvalResult {
  if (playerVx < 8.0) {
    return { active: false, targetSlot: null, targetName: null, distanceMeters: null };
  }
  let bestDist = Infinity;
  let bestSlot: number | null = null;
  let bestName: string | null = null;

  for (let i = 0; i < rivals.length; i++) {
    const r = rivals[i];
    if (r.wrecked || r.invulnTimer > 0) continue;
    const dx = r.x - playerX;
    if (dx < 3.5 || dx > 16.0) continue;
    if (r.vx < 12.0) continue;
    if (Math.abs(r.y - playerY) > 2.4) continue;
    if (dx < bestDist) {
      bestDist = dx;
      bestSlot = r.slot;
      bestName = r.name;
    }
  }

  return bestSlot !== null
    ? { active: true, targetSlot: bestSlot, targetName: bestName, distanceMeters: bestDist }
    : { active: false, targetSlot: null, targetName: null, distanceMeters: null };
}

export interface SameLaneTrafficContext {
  rivalAheadClose: boolean;
  gapToAheadMeters?: number;
}

export function computeSameLaneTrafficContext(
  egoX: number,
  egoY: number,
  sameLane: boolean,
  others: ReadonlyArray<{
    x: number;
    y: number;
    wrecked: boolean;
    invulnTimer: number;
  }>
): SameLaneTrafficContext {
  if (!sameLane) {
    return { rivalAheadClose: false };
  }
  let minDx = Infinity;
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (o.wrecked || o.invulnTimer > 0) continue;
    const dx = o.x - egoX;
    if (dx > 0.1 && dx <= 6.5 && Math.abs(o.y - egoY) <= 2.4 && dx < minDx) {
      minDx = dx;
    }
  }
  if (Number.isFinite(minDx)) {
    return { rivalAheadClose: true, gapToAheadMeters: minDx };
  }
  return { rivalAheadClose: false };
}

interface RivalInstance {
  slot: number;
  identity: RivalIdentity;
  physics: VehiclePhysics;
  ai: PredictiveAutoplay;
  rig: VehicleRig;
  aiState: AIStateLabel;
  throttle: number;
  brake: number;
  wreckTimer: number;
  stallTimer: number;
  stallRefX: number;
  invulnTimer: number;
  fadeTimer: number;
  respawning: boolean;
  fadeAlpha: number;
  wasAheadOfPlayer: boolean;
  overtakeCount: number;
  airTimeTotal: number;
  wasAirborne: boolean;
  bridgesCrossed: number;
  enteredBridges: Set<number>;
  crossedBridges: Set<number>;
  finishedSprint: boolean;
  sprintFinishSec: number | null;
}

export interface RivalContactEvent {
  x: number;
  y: number;
  impulse: number;
}

export class RivalManager {
  public readonly root = new THREE.Group();
  private readonly textures: ProceduralTextureLibrary;
  private readonly rivals: RivalInstance[] = [];
  private readonly contactCooldowns = new Map<string, number>();

  // Zero-GC aerodynamic airflow ribbons (2 additive strips between rival & player)
  private readonly ribbonGroup = new THREE.Group();
  private readonly ribbonMeshes: THREE.Mesh[] = [];
  private readonly ribbonMats: THREE.MeshBasicMaterial[] = [];

  public slipstreamCharge = 0;
  public slipstream: SlipstreamTelemetry = {
    active: false,
    charge: 0,
    targetName: null,
    distanceMeters: null,
  };
  public playerOvertakes = 0;
  public playerTotalAirTime = 0;
  public playerBridgesCrossed = 0;
  private playerWasAirborne = false;
  private lastPlayerRank = 1;
  private sprintFinishedPlayerTime: number | null = null;

  constructor(textures: ProceduralTextureLibrary) {
    this.textures = textures;
    this.root.add(this.ribbonGroup);

    // Build 2 zero-GC additive slipstream airflow ribbons
    for (let i = 0; i < 2; i++) {
      const geo = new THREE.PlaneGeometry(1, 0.14, 10, 1);
      const mat = new THREE.MeshBasicMaterial({
        color: i === 0 ? 0x38bdf8 : 0xe0f2fe,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(geo, mat);
      m.frustumCulled = false;
      m.visible = false;
      this.ribbonMeshes.push(m);
      this.ribbonMats.push(mat);
      this.ribbonGroup.add(m);
    }
  }

  public getActiveCount(): number {
    return this.rivals.length;
  }

  public getPlayerLaneZ(cfg: PackRaceConfig, disabled: boolean): number {
    if (disabled || cfg.rivalCount === 0 || cfg.collisionMode === 'same-lane-contact') {
      return 0;
    }
    return PARALLEL_LANE_Z_PLAYER;
  }

  public getPlayerTrafficContext(
    playerPhysics: VehiclePhysics,
    sameLane: boolean
  ): SameLaneTrafficContext {
    if (!sameLane || this.rivals.length === 0) {
      return { rivalAheadClose: false };
    }
    return computeSameLaneTrafficContext(
      playerPhysics.x,
      playerPhysics.y,
      true,
      this.rivals.map((r) => ({
        x: r.physics.x,
        y: r.physics.y,
        wrecked: r.physics.wrecked,
        invulnTimer: r.invulnTimer,
      }))
    );
  }

  public rebuildPack(
    playerVehicle: VehicleId,
    cfg: PackRaceConfig,
    biomeId: BiomeId,
    disabled: boolean
  ): void {
    // Cleanly dispose any existing rival rigs
    for (const r of this.rivals) {
      this.root.remove(r.rig.root);
      disposeHierarchy(r.rig.root, this.textures.sharedTextureSet);
    }
    this.rivals.length = 0;
    this.contactCooldowns.clear();
    this.slipstreamCharge = 0;
    this.slipstream = { active: false, charge: 0, targetName: null, distanceMeters: null };
    this.playerOvertakes = 0;
    this.playerTotalAirTime = 0;
    this.playerBridgesCrossed = 0;
    this.playerWasAirborne = false;
    this.lastPlayerRank = 1;
    this.sprintFinishedPlayerTime = null;

    if (disabled || cfg.rivalCount === 0) {
      this.ribbonMeshes.forEach((m) => (m.visible = false));
      return;
    }

    const picked = pickRivalVehicles(playerVehicle);
    const sameLane = cfg.collisionMode === 'same-lane-contact';

    for (let i = 0; i < cfg.rivalCount; i++) {
      const slotMeta = RIVAL_SLOTS[i];
      const vehicleId = picked[i];
      const placement = computePackGridPlacement(0, i, sameLane);
      const laneZ = placement.laneZ;

      const phys = new VehiclePhysics(vehicleId, DEFAULT_UPGRADE_MULTIPLIERS);
      // Stagger starting grid across X & Z and match local road slope so cars settle smoothly
      phys.x = placement.x;
      phys.y = terrainHeightAt(phys.x) + 0.92;
      phys.angle = Math.max(-0.55, Math.min(0.55, Math.atan(terrainSlopeAt(phys.x))));
      phys.prevX = phys.x;
      phys.prevY = phys.y;
      phys.prevAngle = phys.angle;

      const rig = new VehicleRig(this.textures.vehicle, vehicleId, { disableSpotLight: false });
      rig.setLaneZ(laneZ);
      rig.applyLivery({
        bodyColor: slotMeta.colorHex,
        paintFinish: 'gloss-clearcoat',
        rimFinish: 'brushed-alloy',
        headlightTint: 'xenon-white',
        underglowEnabled: false,
        underglowColor: slotMeta.colorHex,
      });
      rig.setWearState(0, 0, biomeId);

      this.root.add(rig.root);

      this.rivals.push({
        slot: i,
        identity: {
          slot: i,
          id: slotMeta.id,
          name: slotMeta.name,
          colorHex: slotMeta.colorHex,
          vehicleId,
          personality: slotMeta.personality,
          laneZ,
        },
        physics: phys,
        ai: new PredictiveAutoplay(),
        rig,
        aiState: 'CRUISE',
        throttle: 0,
        brake: 0,
        wreckTimer: 0,
        stallTimer: 0,
        stallRefX: phys.x,
        invulnTimer: 0,
        fadeTimer: 0,
        respawning: false,
        fadeAlpha: 1,
        wasAheadOfPlayer: phys.x > 0,
        overtakeCount: 0,
        airTimeTotal: 0,
        wasAirborne: false,
        bridgesCrossed: 0,
        enteredBridges: new Set<number>(),
        crossedBridges: new Set<number>(),
        finishedSprint: false,
        sprintFinishSec: null,
      });
    }
  }

  public resetPositions(playerX: number, cfg: PackRaceConfig, biomeId: BiomeId): void {
    const sameLane = cfg.collisionMode === 'same-lane-contact';
    this.contactCooldowns.clear();
    this.slipstreamCharge = 0;
    this.slipstream = { active: false, charge: 0, targetName: null, distanceMeters: null };
    this.playerOvertakes = 0;
    this.playerTotalAirTime = 0;
    this.playerBridgesCrossed = 0;
    this.playerWasAirborne = false;
    this.lastPlayerRank = 1;
    this.sprintFinishedPlayerTime = null;

    for (const r of this.rivals) {
      r.physics.reset(r.identity.vehicleId);
      const placement = computePackGridPlacement(playerX, r.slot, sameLane);
      r.physics.x = placement.x;
      r.physics.y = terrainHeightAt(r.physics.x) + 0.92;
      r.physics.angle = Math.max(-0.55, Math.min(0.55, Math.atan(terrainSlopeAt(r.physics.x))));
      r.physics.prevX = r.physics.x;
      r.physics.prevY = r.physics.y;
      r.physics.prevAngle = r.physics.angle;
      r.ai.reset();
      r.identity.laneZ = placement.laneZ;
      r.rig.setLaneZ(r.identity.laneZ);
      r.rig.setFadeOpacity(1);
      r.rig.setWearState(0, 0, biomeId);
      r.aiState = 'CRUISE';
      r.wreckTimer = 0;
      r.stallTimer = 0;
      r.stallRefX = r.physics.x;
      r.invulnTimer = 0;
      r.fadeTimer = 0;
      r.respawning = false;
      r.fadeAlpha = 1;
      r.wasAheadOfPlayer = r.physics.x > playerX;
      r.overtakeCount = 0;
      r.airTimeTotal = 0;
      r.wasAirborne = false;
      r.bridgesCrossed = 0;
      r.enteredBridges.clear();
      r.crossedBridges.clear();
      r.finishedSprint = false;
      r.sprintFinishSec = null;
    }
  }

  public setBiome(biomeId: BiomeId): void {
    for (const r of this.rivals) {
      r.rig.setWearState(0, 0, biomeId);
    }
  }

  public getBridgeLoadPoints(playerPhysics: VehiclePhysics): BridgeLoadPoint[] {
    const loads: BridgeLoadPoint[] = [{ x: playerPhysics.x, weight: playerPhysics.spec.mass }];
    for (const r of this.rivals) {
      if (!r.physics.wrecked && !r.respawning) {
        loads.push({ x: r.physics.x, weight: r.physics.spec.mass });
      }
    }
    return loads;
  }

  /**
   * Deterministic fixed-step update (120 Hz): runs Rival AI + Physics + Close-Pack pacing +
   * Same-Lane Soft-Contact Solver + Slipstream calculation + Holographic Respawns.
   */
  public stepFixed(
    dt: number,
    playerPhysics: VehiclePhysics,
    collectibles: CollectibleItem[],
    cfg: PackRaceConfig,
    gameMode: GameModeId,
    sprintElapsedSec: number,
    sprintFinished: boolean,
    bridgeLoads: readonly BridgeLoadPoint[],
    outContacts: RivalContactEvent[],
    hazardManager?: HazardManager,
    globalEnv?: PhysicsEnvModifiers,
    goalDistanceM = 1000
  ): { playerOvertakeEvent: boolean; playerTookLead: boolean } {
    let playerOvertakeEvent = false;
    let playerTookLead = false;

    if (sprintFinished && this.sprintFinishedPlayerTime === null) {
      this.sprintFinishedPlayerTime = sprintElapsedSec;
    }

    // Track player air time accumulation
    if (playerPhysics.groundedCount === 0) {
      this.playerTotalAirTime += dt;
      this.playerWasAirborne = true;
    } else {
      this.playerWasAirborne = false;
      void this.playerWasAirborne;
    }

    if (this.rivals.length === 0) {
      playerPhysics.setSlipstreamState(false, 0);
      this.slipstreamCharge = 0;
      this.slipstream = { active: false, charge: 0, targetName: null, distanceMeters: null };
      return { playerOvertakeEvent: false, playerTookLead: false };
    }

    const sameLane = cfg.collisionMode === 'same-lane-contact';
    const closePack = cfg.pacingMode === 'close-pack';

    for (const r of this.rivals) {
      // Keep rivals fueled cleanly so they race endlessly without random DNF starvation
      if (r.physics.fuel < r.physics.getEffectiveFuelCapacity() * 0.25) {
        r.physics.fuel = r.physics.getEffectiveFuelCapacity() * 0.8;
      }

      if (r.invulnTimer > 0) {
        r.invulnTimer = Math.max(0, r.invulnTimer - dt);
      }
      if (r.fadeTimer > 0) {
        r.fadeTimer = Math.max(0, r.fadeTimer - dt);
        r.fadeAlpha = Math.max(0.25, 1 - r.fadeTimer / 0.8);
      } else {
        r.fadeAlpha = 1;
        r.respawning = false;
      }

      const hazCtx = hazardManager?.getAIHazardTelemetryForCar(r.physics);
      const rivalPackCtx = sameLane
        ? computeSameLaneTrafficContext(r.physics.x, r.physics.y, true, [
            {
              x: playerPhysics.x,
              y: playerPhysics.y,
              wrecked: playerPhysics.wrecked,
              invulnTimer: 0,
            },
            ...this.rivals
              .filter((other) => other.slot !== r.slot)
              .map((other) => ({
                x: other.physics.x,
                y: other.physics.y,
                wrecked: other.physics.wrecked,
                invulnTimer: other.invulnTimer,
              })),
          ])
        : undefined;
      const aiOut = r.ai.compute(
        r.physics,
        collectibles,
        dt,
        false,
        r.identity.personality,
        rivalPackCtx,
        hazCtx
      );

      // Gentle close-pack pacing that fades cleanly past 850m in Sprint so true skill settles finishes
      const adjustedInput = { ...aiOut.input };
      if (closePack && !r.physics.wrecked) {
        const sprintFade =
          gameMode === 'time-attack'
            ? Math.max(0, Math.min(1, (goalDistanceM - Math.max(playerPhysics.x, r.physics.x)) / 150))
            : 1.0;
        const gap = r.physics.x - playerPhysics.x; // + = rival ahead, - = rival behind
        if (sprintFade > 0.05) {
          if (gap < -18 && r.physics.groundedWheelCount > 0) {
            adjustedInput.throttle = 1.0;
            if (gap < -28 && r.physics.getNitroNorm() > 25 && Math.abs(r.physics.relativePitch) < 0.35) {
              adjustedInput.nitro = true;
            }
          } else if (gap > 26 && adjustedInput.throttle > 0.55) {
            adjustedInput.throttle *= 1 - 0.26 * sprintFade;
            adjustedInput.nitro = false;
          }
        }
      }

      r.throttle = adjustedInput.throttle;
      r.brake = adjustedInput.brake;
      r.aiState = aiOut.stateLabel;

      const rivalEnv = hazardManager
        ? hazardManager.getEnvModifiersForCar(r.slot + 1, r.physics)
        : globalEnv;
      r.physics.step(adjustedInput, collectibles, dt, bridgeLoads, rivalEnv);

      // Rival Sprint finish timestamp
      if (gameMode === 'time-attack' && !r.finishedSprint && r.physics.x >= goalDistanceM) {
        r.finishedSprint = true;
        r.sprintFinishSec = sprintElapsedSec;
      }

      // Rival air & bridge counters
      if (r.physics.groundedCount === 0) {
        r.airTimeTotal += dt;
        r.wasAirborne = true;
      } else {
        r.wasAirborne = false;
      }
      const chunkIdx = Math.floor(r.physics.x / PROP_CHUNK_WIDTH);
      const bSpan = getBridgeSpanForChunk(chunkIdx);
      if (bSpan) {
        if (r.physics.x >= bSpan.startX && r.physics.x <= bSpan.endX) {
          r.enteredBridges.add(bSpan.chunkIndex);
        } else if (
          r.enteredBridges.has(bSpan.chunkIndex) &&
          !r.crossedBridges.has(bSpan.chunkIndex) &&
          r.physics.x > bSpan.endX
        ) {
          r.crossedBridges.add(bSpan.chunkIndex);
          r.bridgesCrossed++;
        }
      }

      // Track overtake crossings between player & rival
      const aheadNow = r.physics.x > playerPhysics.x;
      if (r.wasAheadOfPlayer && !aheadNow && playerPhysics.x > 12) {
        this.playerOvertakes++;
        playerOvertakeEvent = true;
      } else if (!r.wasAheadOfPlayer && aheadNow && r.physics.x > 12) {
        r.overtakeCount++;
      }
      r.wasAheadOfPlayer = aheadNow;

      // Holographic respawn checks (>3.0s wrecked, >6.5s stalled, >140m behind in Endless)
      if (r.physics.wrecked || r.physics.gameOverReason !== null) {
        r.wreckTimer += dt;
      } else {
        r.wreckTimer = 0;
      }

      if (Math.abs(r.physics.x - r.stallRefX) < 1.8) {
        r.stallTimer += dt;
      } else {
        r.stallTimer = 0;
        r.stallRefX = r.physics.x;
      }

      const farBehindEndless =
        gameMode !== 'time-attack' && playerPhysics.x - r.physics.x > 140;

      if (r.wreckTimer > 3.0 || r.stallTimer > 6.5 || farBehindEndless) {
        const spawnX = Math.max(0, playerPhysics.x - (16 + r.slot * 5));
        const laneZ = sameLane ? 0 : PARALLEL_LANE_Z_RIVALS[r.slot] ?? 0;
        r.physics.reset(r.identity.vehicleId);
        r.physics.x = spawnX;
        r.physics.y = terrainHeightAt(spawnX) + 0.92;
        r.physics.angle = Math.max(-0.55, Math.min(0.55, Math.atan(terrainSlopeAt(spawnX))));
        r.physics.vx = Math.max(8, playerPhysics.vx * 0.85);
        r.physics.prevX = r.physics.x;
        r.physics.prevY = r.physics.y;
        r.physics.prevAngle = r.physics.angle;
        r.ai.reset();
        r.identity.laneZ = laneZ;
        r.rig.setLaneZ(laneZ);
        r.wreckTimer = 0;
        r.stallTimer = 0;
        r.stallRefX = spawnX;
        r.invulnTimer = 2.0;
        r.fadeTimer = 0.8;
        r.respawning = true;
        r.fadeAlpha = 0.25;
        r.wasAheadOfPlayer = r.physics.x > playerPhysics.x;
      }
    }

    // Same-Lane 2D Soft Contact Solver across all active cars
    if (sameLane) {
      const cars: Array<{ phys: VehiclePhysics; idx: number; invuln: number }> = [
        { phys: playerPhysics, idx: 0, invuln: 0 },
      ];
      for (const r of this.rivals) {
        cars.push({ phys: r.physics, idx: r.slot + 1, invuln: r.invulnTimer });
      }
      for (let i = 0; i < cars.length; i++) {
        for (let j = i + 1; j < cars.length; j++) {
          if (cars[i].invuln > 0 || cars[j].invuln > 0) continue;
          const res = solveSoftContactPair(
            cars[i].phys,
            cars[j].phys,
            cars[i].idx,
            cars[j].idx,
            this.contactCooldowns,
            dt
          );
          if (res.collided) {
            outContacts.push({ x: res.contactX, y: res.contactY, impulse: res.impulse });
          }
        }
      }
    }

    // Evaluate Aerodynamic Slipstream (3.5m..16m behind moving rival)
    const slipCand = evaluateSlipstreamCandidate(
      playerPhysics.x,
      playerPhysics.y,
      playerPhysics.vx,
      this.rivals.map((r) => ({
        slot: r.slot,
        name: r.identity.name,
        x: r.physics.x,
        y: r.physics.y,
        vx: r.physics.vx,
        wrecked: r.physics.wrecked,
        invulnTimer: r.invulnTimer,
      }))
    );

    if (slipCand.active) {
      this.slipstreamCharge = Math.min(1, this.slipstreamCharge + 0.72 * dt);
    } else {
      this.slipstreamCharge = Math.max(0, this.slipstreamCharge - 1.4 * dt);
    }
    playerPhysics.setSlipstreamState(slipCand.active, this.slipstreamCharge);
    this.slipstream = {
      active: slipCand.active,
      charge: this.slipstreamCharge,
      targetName: slipCand.targetName,
      distanceMeters: slipCand.distanceMeters,
    };

    // Detect player rank change to rank 1
    let rank = 1;
    for (const r of this.rivals) {
      if (r.physics.x > playerPhysics.x) rank++;
    }
    if (rank === 1 && this.lastPlayerRank > 1 && playerPhysics.x > 15) {
      playerTookLead = true;
    }
    this.lastPlayerRank = rank;

    return { playerOvertakeEvent, playerTookLead };
  }

  /**
   * Visual frame sync: animates rival rigs, fades respawns, culls SpotLights on High preset,
   * emits capped rival particles/tracks, shatters crates, and updates slipstream ribbons.
   */
  public syncVisuals(
    _dt: number,
    simTime: number,
    playerPhysics: VehiclePhysics,
    playerLaneZ: number,
    nightFactor: number,
    preset: GraphicsPreset,
    particles: ParticleSystem,
    tireTracks: TireTrackSystem,
    props: WorldPropsManager,
    alpha = 1
  ): void {
    // Sort distance to player for High-preset SpotLight culling (2 closest SpotLights active)
    let closestIndices: Set<number> | null = null;
    if (preset === 'high' && this.rivals.length > 2) {
      const sorted = [...this.rivals].sort(
        (a, b) => Math.abs(a.physics.x - playerPhysics.x) - Math.abs(b.physics.x - playerPhysics.x)
      );
      closestIndices = new Set([sorted[0].slot, sorted[1].slot]);
    }

    for (const r of this.rivals) {
      const spotOn = nightFactor >= 0.2 && (closestIndices ? closestIndices.has(r.slot) : true);
      r.rig.setSpotLightEnabled(spotOn);
      r.rig.setFadeOpacity(r.fadeAlpha);
      r.rig.setNightBeamStrength(nightFactor);
      r.rig.sync(r.physics, alpha, r.brake);

      // Update rival tire tracks in its own slot
      tireTracks.update(r.physics, r.slot + 1, r.rig.getLaneZ());

      // Check central crate shattering for same-lane or close-lane rivals
      props.checkRivalShatter(
        r.physics.x,
        r.physics.y,
        r.physics.vx,
        r.rig.getLaneZ(),
        particles
      );

      // Capped rival dust/exhaust particles (player reservation + >42m cull handled in ParticleSystem)
      const spd = Math.hypot(r.physics.vx, r.physics.vy);
      for (const w of r.physics.wheels) {
        if (
          w.grounded &&
          ((Math.abs(r.physics.vx) > 2.2 && w.skidIntensity > 0.22) || spd > 8.5)
        ) {
          if (Math.random() < 0.35) {
            const dirSign = r.physics.vx >= 0 ? 1 : -1;
            particles.spawnDust(
              w.worldX - dirSign * (w.spec.radius * 0.9),
              w.groundY + 0.16,
              r.rig.getLaneZ(),
              -r.physics.vx * 0.24,
              0.48,
              0.35 + w.skidIntensity * 0.45,
              false
            );
          }
        }
      }
      if (r.physics.nitroActive) {
        const tips: THREE.Vector3[] = [];
        r.rig.getExhaustWorldPositions(tips);
        for (const t of tips) {
          particles.spawnFlameOrSpark(
            t.x,
            t.y,
            t.z,
            r.physics.vx - 5.5,
            r.physics.vy,
            false,
            true,
            false
          );
        }
      }
    }

    // Update 2 additive slipstream airflow ribbons cleanly without allocation
    let targetRival: RivalInstance | null = null;
    if (this.slipstreamCharge > 0.04) {
      const cand = this.rivals.find((r) => r.identity.name === this.slipstream.targetName);
      if (cand) targetRival = cand;
    }

    if (!targetRival || this.slipstreamCharge <= 0.04) {
      for (let i = 0; i < this.ribbonMeshes.length; i++) {
        this.ribbonMeshes[i].visible = false;
      }
      return;
    }

    const rX = targetRival.physics.x - 1.3;
    const rY = targetRival.physics.y + 0.45;
    const rZ = targetRival.rig.getLaneZ();
    const pX = playerPhysics.x + 1.3;
    const pY = playerPhysics.y + 0.45;
    const pZ = playerLaneZ;

    const spanX = Math.max(1.2, rX - pX);
    const spanY = rY - pY;
    const spanZ = rZ - pZ;
    const len = Math.hypot(spanX, spanY, spanZ);
    const midX = (rX + pX) * 0.5;
    const midY = (rY + pY) * 0.5;
    const midZ = (rZ + pZ) * 0.5;
    const pitchZ = Math.atan2(spanY, spanX);
    const yawY = -Math.atan2(spanZ, spanX);

    for (let i = 0; i < this.ribbonMeshes.length; i++) {
      const m = this.ribbonMeshes[i];
      const mat = this.ribbonMats[i];
      m.visible = true;
      const laneOffset = i === 0 ? 0.34 : -0.34;
      const waveY = Math.sin(simTime * 11 + i * 2.1) * 0.14;
      m.position.set(midX, midY + 0.18 + waveY, midZ + laneOffset);
      m.rotation.set(0.28 * (i === 0 ? 1 : -1), yawY, pitchZ);
      m.scale.set(len, 1 + this.slipstreamCharge * 0.65, 1);
      mat.opacity = Math.min(0.62, this.slipstreamCharge * (0.48 + 0.12 * Math.sin(simTime * 15 + i)));
    }
  }

  public getRuntimeStates(playerX: number): RivalRuntimeState[] {
    return this.rivals.map((r) => ({
      slot: r.slot,
      identity: { ...r.identity },
      x: r.physics.x,
      y: r.physics.y,
      vx: r.physics.vx,
      vy: r.physics.vy,
      speedKmh: Math.hypot(r.physics.vx, r.physics.vy) * 3.6,
      angle: r.physics.angle,
      nitroActive: r.physics.nitroActive,
      brakeInput: r.brake,
      aiState: r.aiState,
      distance: r.physics.distance,
      gapToPlayerMeters: r.physics.x - playerX,
      wrecked: r.physics.wrecked,
      respawning: r.respawning,
      fadeAlpha: r.fadeAlpha,
      overtakeCount: r.overtakeCount,
      peakSpeedKmh: r.physics.peakSpeedKmh,
      airTimeTotal: r.airTimeTotal,
      bridgesCrossed: r.bridgesCrossed,
      wheelCount: r.physics.wheels.length,
      wheelOffsets: [
        r.physics.wheels[0]?.compression ?? 0,
        r.physics.wheels[1]?.compression ?? 0,
        r.physics.wheels[2]?.compression ?? 0,
      ],
      wheelSpins: [
        r.physics.wheels[0]?.spinAngle ?? 0,
        r.physics.wheels[1]?.spinAngle ?? 0,
        r.physics.wheels[2]?.spinAngle ?? 0,
      ],
    }));
  }

  public getNearestBattleTarget(playerX: number): { closeRivalX: number; closeRivalGap: number } | null {
    let bestGap = Infinity;
    let bestX = playerX;
    for (const r of this.rivals) {
      if (r.physics.wrecked || r.respawning) continue;
      const gap = Math.abs(r.physics.x - playerX);
      if (gap < bestGap) {
        bestGap = gap;
        bestX = r.physics.x;
      }
    }
    return bestGap < 16 ? { closeRivalX: bestX, closeRivalGap: bestGap } : null;
  }

  public writeReplayRivals(out: [ReplayRivalSnapshot, ReplayRivalSnapshot, ReplayRivalSnapshot]): void {
    for (let i = 0; i < 3; i++) {
      const r = this.rivals[i];
      const dst = out[i];
      if (!r) {
        dst.active = false;
        continue;
      }
      dst.active = true;
      dst.vehicleId = r.identity.vehicleId;
      dst.colorHex = r.identity.colorHex;
      dst.x = r.physics.x;
      dst.y = r.physics.y;
      dst.rot = r.physics.angle;
      dst.laneZ = r.rig.getLaneZ();
      dst.wheelCount = r.physics.wheels.length;
      for (let w = 0; w < 3; w++) {
        dst.wheelOffsets[w] = r.physics.wheels[w]?.compression ?? 0;
        dst.wheelSpins[w] = r.physics.wheels[w]?.spinAngle ?? 0;
      }
      dst.nitroIntensity = r.physics.nitroActive ? 1 : 0;
    }
  }

  public applyReplayRivals(
    frames: readonly ReplayRivalSnapshot[],
    nightFactor: number
  ): void {
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      const snap = frames[i];
      if (!snap || !snap.active) {
        r.rig.root.visible = false;
        continue;
      }
      r.rig.root.visible = true;
      r.rig.setLaneZ(snap.laneZ);
      r.rig.setFadeOpacity(1);
      r.rig.setNightBeamStrength(nightFactor);
      r.rig.syncPose(
        snap.x,
        snap.y,
        snap.rot,
        snap.wheelOffsets,
        snap.wheelSpins,
        0,
        true
      );
    }
  }

  public getPhotoFocusTargets(playerX: number, playerY: number, playerLaneZ: number): Array<{
    label: string;
    x: number;
    y: number;
    z: number;
  }> {
    const list = [
      { label: 'Focus: Player', x: playerX, y: playerY, z: playerLaneZ },
    ];
    for (const r of this.rivals) {
      list.push({
        label: `Focus: ${r.identity.name}`,
        x: r.physics.x,
        y: r.physics.y,
        z: r.rig.getLaneZ(),
      });
    }
    return list;
  }

  public fillHazardCarQueries(
    out: HazardCarQuery[],
    playerPhysics: VehiclePhysics,
    playerLaneZ: number
  ): void {
    if (out.length === 0) return;
    out[0].carIndex = 0;
    out[0].physics = playerPhysics;
    out[0].laneZ = playerLaneZ;
    out[0].active = !playerPhysics.wrecked;

    for (let i = 0; i < 3; i++) {
      const slot = out[i + 1];
      if (!slot) continue;
      const r = this.rivals[i];
      if (r) {
        slot.carIndex = i + 1;
        slot.physics = r.physics;
        slot.laneZ = r.rig.getLaneZ();
        slot.active = !r.physics.wrecked && !r.respawning;
      } else {
        slot.carIndex = i + 1;
        slot.physics = playerPhysics;
        slot.laneZ = 0;
        slot.active = false;
      }
    }
  }

  public getPackTelemetrySummary(
    playerPhysics: VehiclePhysics,
    playerAiState: AIStateLabel,
    playerBridgesCrossed: number,
    sprintFinished: boolean,
    sprintElapsedSec: number
  ): PackTelemetrySummary {
    this.playerBridgesCrossed = playerBridgesCrossed;
    const playerSpeedKmh = Math.hypot(playerPhysics.vx, playerPhysics.vy) * 3.6;

    const rawEntries: RaceStandingsEntry[] = [
      {
        isPlayer: true,
        slot: -1,
        rank: 1,
        name: 'YOU',
        colorHex: '#22D3EE',
        vehicleName: VEHICLES[playerPhysics.spec.id].name,
        distance: playerPhysics.x,
        gapMeters: 0,
        gapSec: 0,
        speedKmh: playerSpeedKmh,
        peakSpeedKmh: playerPhysics.peakSpeedKmh,
        airTimeTotal: this.playerTotalAirTime,
        bridgesCrossed: playerBridgesCrossed,
        overtakes: this.playerOvertakes,
        nitroActive: playerPhysics.nitroActive,
        statusTag:
          playerAiState === 'MANUAL'
            ? this.slipstream.active
              ? 'DRAFT'
              : playerPhysics.nitroActive
                ? 'BOOST'
                : 'DRIVE'
            : playerAiState === 'BRIDGE SPRINT'
              ? 'SPRINT'
              : playerAiState === 'BOULDER EVADE'
                ? 'EVADE'
                : playerAiState === 'ICE FEATHER'
                  ? 'ICE'
                  : playerAiState === 'SLIPSTREAM PASS'
                    ? 'SLIP PASS'
                    : playerAiState.startsWith('RUN-UP')
                      ? 'RUNUP'
                      : playerAiState === 'AIR ALIGN' || playerAiState === 'STUNT FLIP'
                        ? 'AIR'
                        : playerPhysics.nitroActive
                          ? 'BOOST'
                          : 'AI',
        finished: sprintFinished,
        finishTimeSec: sprintFinished ? (this.sprintFinishedPlayerTime ?? sprintElapsedSec) : null,
      },
    ];

    for (const r of this.rivals) {
      const rSpdKmh = Math.hypot(r.physics.vx, r.physics.vy) * 3.6;
      const microTag = r.respawning
        ? 'RESPAWN'
        : r.aiState === 'BRIDGE SPRINT'
          ? 'SPRINT'
          : r.aiState === 'BOULDER EVADE'
            ? 'EVADE'
            : r.aiState === 'ICE FEATHER'
              ? 'ICE'
              : r.aiState === 'SLIPSTREAM PASS'
                ? 'SLIP PASS'
                : r.aiState.startsWith('RUN-UP')
                  ? 'RUNUP'
                  : r.physics.groundedCount === 0
                    ? 'AIR'
                    : r.physics.nitroActive
                      ? 'BOOST'
                      : 'PACE';

      rawEntries.push({
        isPlayer: false,
        slot: r.slot,
        rank: 1,
        name: r.identity.name,
        colorHex: r.identity.colorHex,
        vehicleName: VEHICLES[r.identity.vehicleId].name,
        distance: r.physics.x,
        gapMeters: 0,
        gapSec: 0,
        speedKmh: rSpdKmh,
        peakSpeedKmh: r.physics.peakSpeedKmh,
        airTimeTotal: r.airTimeTotal,
        bridgesCrossed: r.bridgesCrossed,
        overtakes: r.overtakeCount,
        nitroActive: r.physics.nitroActive,
        statusTag: microTag,
        finished: r.finishedSprint,
        finishTimeSec: r.sprintFinishSec,
      });
    }

    // Sort finishers first by earliest time, then remaining cars by furthest distance
    rawEntries.sort((a, b) => {
      if (a.finished && b.finished) {
        return (a.finishTimeSec ?? 9999) - (b.finishTimeSec ?? 9999);
      }
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.distance - a.distance;
    });

    const leaderDist = rawEntries[0]?.distance ?? 0;
    let playerRank = 1;
    for (let i = 0; i < rawEntries.length; i++) {
      const e = rawEntries[i];
      e.rank = i + 1;
      e.gapMeters = Math.max(0, leaderDist - e.distance);
      const refVel = Math.max(8, e.speedKmh / 3.6);
      e.gapSec = i === 0 ? 0 : e.gapMeters / refVel;
      if (e.isPlayer) playerRank = e.rank;
    }

    return {
      playerRank,
      totalCars: rawEntries.length,
      slipstream: { ...this.slipstream },
      standings: rawEntries,
      overtakes: this.playerOvertakes,
      peakSpeedKmh: playerPhysics.peakSpeedKmh,
      airTimeTotal: this.playerTotalAirTime,
      bridgesCrossed: playerBridgesCrossed,
    };
  }

  public dispose(): void {
    for (const r of this.rivals) {
      this.root.remove(r.rig.root);
      disposeHierarchy(r.rig.root, this.textures.sharedTextureSet);
    }
    this.rivals.length = 0;
    for (let i = 0; i < this.ribbonMeshes.length; i++) {
      this.ribbonMeshes[i].geometry.dispose();
      this.ribbonMats[i].dispose();
    }
  }
}
