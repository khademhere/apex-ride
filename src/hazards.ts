import * as THREE from 'three';
import {
  BiomeId,
  BlackIceZone,
  BoulderState,
  CollapsingBridgePlank,
  GeyserVentState,
  HazardConfig,
  HazardIntensity,
  HazardTelemetryForAI,
  ReplayHazardSnapshot,
  WindGustState,
} from './types';
import {
  CHUNK_WIDTH,
  createMulberry32,
  getActiveCustomTrack,
  getActiveTerrainSeedUint,
  mixSeed,
  roadSurfaceY,
  terrainHeightAt,
  terrainSlopeAt,
} from './terrain';
import {
  BridgeSpan,
  PROP_CHUNK_WIDTH,
  evaluateBridgeDeckAt,
  evaluateCustomRampAt,
  getBridgeSpanForChunk,
  getCustomBridgeSpans,
  getCustomRampSpans,
} from './props';
import { PhysicsEnvModifiers, VehiclePhysics } from './physics';
import { disposeHierarchy } from './diagnostics';

export interface HazardParticleSink {
  spawnDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    intensity: number,
    isPlayer?: boolean
  ): void;
  spawnFlameOrSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    isSpark: boolean,
    nitroBoost?: boolean,
    isPlayer?: boolean
  ): void;
}

export interface RockslideZoneDef {
  zoneId: number;
  triggerX: number;
  slopeX: number;
  slopeY: number;
  spawnCount: number;
}

export interface HazardCarQuery {
  carIndex: number;
  physics: VehiclePhysics;
  laneZ: number;
  active: boolean;
}

export interface HazardStepEvents {
  boulderHitPlayer: boolean;
  boulderImpactStrength: number;
  boulderContactX: number;
  boulderContactY: number;
  boulderRumbleGain: number;
  bridgeSnapCount: number;
  geyserTelegraphStarted: boolean;
  geyserEruptionStarted: boolean;
  iceSlipActive: boolean;
  rockslideWarningActive: boolean;
  activeHazardTag: string;
}

const MAX_BOULDER_POOL = 8;
const MAX_ACTIVE_PLANKS = 28;
const GEYSER_DORMANT_SEC = 4.5;
const GEYSER_TELEGRAPH_SEC = 1.5;
const BRIDGE_RESTORE_SEC = 8.0;
const PACK_TRAILING_HOLD_DIST = 28.0;

/**
 * Deterministically marks collapsing bridge spans past 600m (chunkIndex >= 13, startX >= 624m).
 */
export function isCollapsingBridgeChunk(
  chunkIndex: number,
  seedUint: number = getActiveTerrainSeedUint(),
  intensity: HazardIntensity = 'standard'
): boolean {
  if (intensity === 'off') return false;
  const custom = getActiveCustomTrack();
  if (custom) {
    const startX = chunkIndex * PROP_CHUNK_WIDTH;
    const endX = startX + PROP_CHUNK_WIDTH;
    return custom.blueprint.objects.some(
      (o) => o.kind === 'collapsing-bridge' && o.x >= startX && o.x < endX
    );
  }
  if (chunkIndex < 13) return false;
  const span = getBridgeSpanForChunk(chunkIndex, seedUint);
  if (!span) return false;
  const rng = createMulberry32(mixSeed(seedUint, chunkIndex, 0x627263));
  const threshold = intensity === 'extreme' ? 0.72 : 0.48;
  return chunkIndex === 13 || rng() < threshold;
}

/**
 * Pure seeded check for boulder rockslide eligibility on downhill slopes past 300m
 * in Alpine & Cyber-Neon Canyon.
 */
export function shouldChunkHaveRockslide(
  chunkIndex: number,
  biomeId: BiomeId,
  seedUint: number = getActiveTerrainSeedUint(),
  intensity: HazardIntensity = 'standard'
): boolean {
  if (intensity === 'off') return false;
  if (biomeId !== 'alpine' && biomeId !== 'cyber-canyon') return false;
  const startX = chunkIndex * CHUNK_WIDTH;
  if (startX < 300) return false;

  const stride = intensity === 'extreme' ? 6 : 9; // ~288m Extreme / ~432m Standard
  const phase = mixSeed(seedUint, biomeId.length, 0x726f63) % stride;
  if ((chunkIndex % stride) !== phase && chunkIndex !== 7) return false;

  // Check downhill slope >= 0.25 (i.e. terrainSlopeAt <= -0.25) and avoid bridges
  const span = getBridgeSpanForChunk(chunkIndex, seedUint);
  const sampleX = startX + 26;
  if (span && sampleX >= span.startX - 4 && sampleX <= span.endX + 4) {
    return false;
  }
  return terrainSlopeAt(sampleX) <= -0.25;
}

export function getRockslideZoneForChunk(
  chunkIndex: number,
  biomeId: BiomeId,
  seedUint: number = getActiveTerrainSeedUint(),
  intensity: HazardIntensity = 'standard'
): RockslideZoneDef | null {
  if (intensity === 'off') return null;
  const custom = getActiveCustomTrack();
  if (custom) {
    const startX = chunkIndex * CHUNK_WIDTH;
    const endX = startX + CHUNK_WIDTH;
    const found = custom.blueprint.objects.find(
      (o) => o.kind === 'hazard-boulder' && o.x >= startX && o.x < endX
    );
    if (!found) return null;
    const slopeX = found.x;
    return {
      zoneId: chunkIndex,
      triggerX: slopeX - 55,
      slopeX,
      slopeY: terrainHeightAt(slopeX),
      spawnCount: intensity === 'extreme' ? 3 : 2,
    };
  }
  if (!shouldChunkHaveRockslide(chunkIndex, biomeId, seedUint, intensity)) {
    return null;
  }
  const rng = createMulberry32(mixSeed(seedUint, chunkIndex, 0x72736c));
  const startX = chunkIndex * CHUNK_WIDTH;
  const slopeX = startX + 24 + rng() * 8;
  const slopeY = terrainHeightAt(slopeX);
  const spawnCount =
    intensity === 'extreme' ? 3 + (rng() < 0.55 ? 1 : 0) : 2 + (rng() < 0.5 ? 1 : 0);

  return {
    zoneId: chunkIndex,
    triggerX: slopeX - 55,
    slopeX,
    slopeY,
    spawnCount,
  };
}

/**
 * Pure deterministic volcanic thermal geyser vent placement past 250m inside valley dips.
 */
export function getGeyserVentForChunk(
  chunkIndex: number,
  biomeId: BiomeId,
  seedUint: number = getActiveTerrainSeedUint(),
  intensity: HazardIntensity = 'standard'
): GeyserVentState | null {
  if (intensity === 'off') return null;
  const custom = getActiveCustomTrack();
  if (custom) {
    const startX = chunkIndex * CHUNK_WIDTH;
    const endX = startX + CHUNK_WIDTH;
    const found = custom.blueprint.objects.find(
      (o) => o.kind === 'hazard-geyser' && o.x >= startX && o.x < endX
    );
    if (!found) return null;
    return {
      id: chunkIndex,
      x: found.x,
      y: terrainHeightAt(found.x),
      phase: 'dormant',
      phaseTimer: 1.5,
      intensity: 0,
    };
  }
  if (biomeId !== 'volcanic') return null;
  const startX = chunkIndex * CHUNK_WIDTH;
  if (startX < 240) return null;

  const span = getBridgeSpanForChunk(chunkIndex, seedUint);
  const rng = createMulberry32(mixSeed(seedUint, chunkIndex, 0x676579));
  const chance = intensity === 'extreme' ? 0.72 : 0.48;
  if (chunkIndex !== 6 && rng() > chance) return null;

  const x = startX + 14 + rng() * 20;
  if (x < 250) return null;
  if (span && x >= span.startX - 3 && x <= span.endX + 3) return null;

  // Prefer flatter valley dips
  const s = Math.abs(terrainSlopeAt(x));
  if (s > 0.34 && chunkIndex !== 6) return null;

  return {
    id: chunkIndex,
    x,
    y: terrainHeightAt(x),
    phase: 'dormant',
    phaseTimer: rng() * 3.5,
    intensity: 0,
  };
}

export function evaluateGeyserPhaseAtTime(
  simTime: number,
  ventId: number,
  seedUint: number,
  intensity: HazardIntensity
): { phase: 'dormant' | 'telegraph' | 'erupting'; intensity: number } {
  const eruptSec = intensity === 'extreme' ? 2.8 : 2.2;
  const cycleSec = GEYSER_DORMANT_SEC + GEYSER_TELEGRAPH_SEC + eruptSec;
  const rng = createMulberry32(mixSeed(seedUint, ventId, 0x677974));
  const offset = rng() * cycleSec;
  const t = (Math.max(0, simTime) + offset) % cycleSec;

  if (t < GEYSER_DORMANT_SEC) {
    return { phase: 'dormant', intensity: 0 };
  }
  if (t < GEYSER_DORMANT_SEC + GEYSER_TELEGRAPH_SEC) {
    const u = (t - GEYSER_DORMANT_SEC) / GEYSER_TELEGRAPH_SEC;
    return { phase: 'telegraph', intensity: u };
  }
  const u = (t - GEYSER_DORMANT_SEC - GEYSER_TELEGRAPH_SEC) / eruptSec;
  const pulse = Math.sin(Math.min(1, u) * Math.PI);
  return { phase: 'erupting', intensity: 0.45 + 0.55 * pulse };
}

/**
 * Pure deterministic Aurora Black-Ice mirror strips past 200m (22m–40m length).
 */
export function getBlackIceZonesForChunk(
  chunkIndex: number,
  biomeId: BiomeId,
  seedUint: number = getActiveTerrainSeedUint(),
  intensity: HazardIntensity = 'standard'
): BlackIceZone[] {
  if (intensity === 'off') return [];
  const custom = getActiveCustomTrack();
  if (custom) {
    const startChunkX = chunkIndex * CHUNK_WIDTH;
    const endChunkX = startChunkX + CHUNK_WIDTH;
    const zones: BlackIceZone[] = [];
    let seq = 0;
    for (const o of custom.blueprint.objects) {
      if (o.kind !== 'hazard-black-ice') continue;
      if (o.x >= startChunkX && o.x < endChunkX) {
        const w = Math.max(20, Math.min(40, o.zoneWidthM ?? 28));
        zones.push({ id: chunkIndex * 10 + seq++, startX: o.x, endX: o.x + w });
      }
    }
    return zones;
  }
  if (biomeId !== 'aurora') return [];
  const startChunkX = chunkIndex * CHUNK_WIDTH;
  if (startChunkX < 192) return [];

  const rng = createMulberry32(mixSeed(seedUint, chunkIndex, 0x696365));
  const chance = intensity === 'extreme' ? 0.68 : 0.42;
  if (chunkIndex !== 5 && rng() > chance) return [];

  const len = 22 + rng() * 18; // 22m..40m
  const startX = Math.max(200, startChunkX + 4 + rng() * 14);
  const endX = startX + len;

  const span = getBridgeSpanForChunk(chunkIndex, seedUint);
  if (span && startX < span.endX + 2 && endX > span.startX - 2) {
    return [];
  }

  return [{ id: chunkIndex, startX, endX }];
}

/**
 * Pack-Race bridge collapse fairness rule:
 * Delay final detachment while any active rival car is within 28m behind the leader on/approaching that plank.
 */
export function shouldDelayBridgeCollapseForTrailingCar(
  plankX: number,
  leaderX: number,
  carPositionsX: readonly number[]
): boolean {
  for (let i = 0; i < carPositionsX.length; i++) {
    const cx = carPositionsX[i];
    if (cx >= leaderX - 0.5) continue;
    const behindPlank = plankX - cx;
    if (behindPlank >= -2.5 && behindPlank <= PACK_TRAILING_HOLD_DIST) {
      return true;
    }
  }
  return false;
}

interface BoulderSlot {
  state: BoulderState;
  mesh: THREE.Mesh;
  carCooldowns: number[];
}

interface CollapsingBridgeInstance {
  chunkIndex: number;
  span: BridgeSpan;
  group: THREE.Group;
  planks: CollapsingBridgePlank[];
  plankMeshes: THREE.Mesh[];
  beaconMats: THREE.MeshStandardMaterial[];
}

interface GeyserVisual {
  vent: GeyserVentState;
  group: THREE.Group;
  fissureMat: THREE.MeshBasicMaterial;
  columnMesh: THREE.Mesh;
  columnMat: THREE.MeshBasicMaterial;
}

interface BlackIceVisual {
  chunkIndex: number;
  zones: BlackIceZone[];
  mesh: THREE.Mesh;
}

export class HazardManager {
  public readonly root = new THREE.Group();

  private biomeId: BiomeId;
  private config: HazardConfig;
  private frozen = false;
  private suspended = false;

  // Shared materials & pre-allocated boulder PBR meshes (pool = 8)
  private readonly boulderGeo: THREE.BufferGeometry;
  private readonly boulderMat: THREE.MeshStandardMaterial;
  private readonly boulderSlots: BoulderSlot[] = [];
  private readonly triggeredRockslideZones = new Set<number>();
  private readonly pendingBoulderSpawns: Array<{
    delay: number;
    zone: RockslideZoneDef;
    idxInBurst: number;
  }> = [];

  // Collapsing bridges
  private readonly bridgeGroup = new THREE.Group();
  private readonly collapsingBridges = new Map<number, CollapsingBridgeInstance>();
  private readonly corrodedPlankGeo: THREE.BoxGeometry;
  private readonly corrodedPlankMat: THREE.MeshStandardMaterial;
  private readonly towerMat: THREE.MeshStandardMaterial;
  private readonly cableMat: THREE.MeshStandardMaterial;

  // Volcanic geysers
  private readonly geyserGroup = new THREE.Group();
  private readonly geyserVisuals = new Map<number, GeyserVisual>();
  private readonly upLiftUsedThisPass = new Map<string, number>();

  // Aurora black-ice mirror strips
  private readonly iceGroup = new THREE.Group();
  private readonly iceVisuals = new Map<number, BlackIceVisual>();
  private readonly iceMat: THREE.MeshPhysicalMaterial;

  // Current weather wind state passed from engine
  private currentWindSpeedMs = 0;
  private currentWindDirection: -1 | 0 | 1 = 0;
  private currentGlobalGripMult = 1.0;

  // Reusable scratch output to keep AI & env queries zero-GC
  private readonly bridgeEvalOut = {
    onBridge: false,
    deckY: 0,
    slope: 0,
    collapsed: false,
  };

  constructor(initialBiome: BiomeId, initialConfig: HazardConfig) {
    this.biomeId = initialBiome;
    this.config = { ...initialConfig };

    // Procedural displaced icosahedron boulder geometry (shared, 0 runtime allocations)
    this.boulderGeo = this.buildBoulderGeometry();
    this.boulderMat = new THREE.MeshStandardMaterial({
      color: 0x6f6860,
      roughness: 0.88,
      metalness: 0.12,
    });

    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const mesh = new THREE.Mesh(this.boulderGeo, this.boulderMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.visible = false;
      this.root.add(mesh);

      this.boulderSlots.push({
        state: {
          active: false,
          zoneId: -1,
          x: 0,
          y: -9999,
          vx: 0,
          vy: 0,
          rot: 0,
          omega: 0,
          radius: 0.88,
          bouncedOnce: false,
        },
        mesh,
        carCooldowns: [0, 0, 0, 0],
      });
    }

    // Corroded bridge geometry & materials
    this.corrodedPlankGeo = new THREE.BoxGeometry(0.76, 0.16, 4.4);
    this.corrodedPlankMat = new THREE.MeshStandardMaterial({
      color: 0x5c3824,
      roughness: 0.92,
      metalness: 0.12,
    });
    this.towerMat = new THREE.MeshStandardMaterial({
      color: 0x3b3532,
      roughness: 0.65,
      metalness: 0.55,
    });
    this.cableMat = new THREE.MeshStandardMaterial({
      color: 0x78716c,
      roughness: 0.45,
      metalness: 0.78,
    });

    // Black ice mirror strip material
    this.iceMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b2640,
      roughness: 0.03,
      metalness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 2.6,
      transparent: true,
      opacity: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.root.add(this.bridgeGroup, this.geyserGroup, this.iceGroup);
    this.applyBiomeMaterials();
  }

  private buildBoulderGeometry(): THREE.BufferGeometry {
    const geo = new THREE.IcosahedronGeometry(1.0, 1);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const n =
        Math.sin(v.x * 4.1 + v.y * 2.7) * 0.12 +
        Math.cos(v.z * 5.3 - v.x * 2.1) * 0.1;
      v.multiplyScalar(1 + n);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
    return geo;
  }

  private applyBiomeMaterials(): void {
    if (this.biomeId === 'cyber-canyon') {
      this.boulderMat.color.setHex(0x9a482d);
      this.boulderMat.emissive.setHex(0x1f0a12);
      this.boulderMat.emissiveIntensity = 0.25;
    } else {
      this.boulderMat.color.setHex(0x6e6a64);
      this.boulderMat.emissive.setHex(0x000000);
      this.boulderMat.emissiveIntensity = 0;
    }
  }

  public setBiome(biomeId: BiomeId): void {
    if (this.biomeId === biomeId) return;
    this.biomeId = biomeId;
    this.applyBiomeMaterials();
    this.reset();
  }

  public setConfig(config: HazardConfig): void {
    const changedIntensity = this.config.intensity !== config.intensity;
    this.config = { ...config };
    if (changedIntensity) {
      this.reset();
    }
  }

  public setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    this.root.visible = !suspended;
    if (suspended) {
      this.clearActiveDynamicHazards();
    }
  }

  public setFrozen(frozen: boolean): void {
    this.frozen = frozen;
  }

  public setWeatherModifiers(
    windSpeedMs: number,
    windDirection: -1 | 0 | 1,
    globalGripMult: number
  ): void {
    this.currentWindSpeedMs = windSpeedMs;
    this.currentWindDirection = windDirection;
    this.currentGlobalGripMult = globalGripMult;
  }

  private clearActiveDynamicHazards(): void {
    this.pendingBoulderSpawns.length = 0;
    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const slot = this.boulderSlots[i];
      slot.state.active = false;
      slot.mesh.visible = false;
      for (let c = 0; c < slot.carCooldowns.length; c++) {
        slot.carCooldowns[c] = 0;
      }
    }
  }

  public reset(): void {
    this.clearActiveDynamicHazards();
    this.triggeredRockslideZones.clear();
    this.upLiftUsedThisPass.clear();

    for (const br of this.collapsingBridges.values()) {
      this.bridgeGroup.remove(br.group);
      disposeHierarchy(br.group);
    }
    this.collapsingBridges.clear();

    for (const gv of this.geyserVisuals.values()) {
      this.geyserGroup.remove(gv.group);
      disposeHierarchy(gv.group);
    }
    this.geyserVisuals.clear();

    for (const iv of this.iceVisuals.values()) {
      this.iceGroup.remove(iv.mesh);
      iv.mesh.geometry.dispose();
    }
    this.iceVisuals.clear();
  }

  private buildCollapsingBridgeVisual(chunkIndex: number, span: BridgeSpan): CollapsingBridgeInstance {
    const group = new THREE.Group();
    const len = span.endX - span.startX;
    const plankCount = Math.min(MAX_ACTIVE_PLANKS, Math.max(12, Math.round(len / 0.85)));
    const planks: CollapsingBridgePlank[] = [];
    const plankMeshes: THREE.Mesh[] = [];
    const beaconMats: THREE.MeshStandardMaterial[] = [];

    for (let i = 0; i < plankCount; i++) {
      const u = (i + 0.5) / plankCount;
      const px = span.startX + u * len;
      const ev = evaluateBridgeDeckAt(span, px);
      const mesh = new THREE.Mesh(this.corrodedPlankGeo, this.corrodedPlankMat);
      mesh.position.set(px, ev.deckY - 0.08, 0);
      mesh.rotation.z = Math.atan(ev.slope);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      group.add(mesh);

      plankMeshes.push(mesh);
      planks.push({
        index: i,
        x: px,
        baseY: ev.deckY - 0.08,
        slope: ev.slope,
        y: ev.deckY - 0.08,
        vy: 0,
        rot: Math.atan(ev.slope),
        vRot: 0,
        loadTimer: 0,
        detached: false,
        restoreTimer: 0,
      });
    }

    // End towers with flickering amber warning beacons + sagging cables
    for (const endX of [span.startX, span.endX]) {
      const ey = evaluateBridgeDeckAt(span, endX).deckY;
      for (const zSide of [-2.2, 2.2]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.3, 0.28), this.towerMat);
        post.position.set(endX, ey + 1.5, zSide);
        post.castShadow = true;
        group.add(post);

        const beaconMat = new THREE.MeshStandardMaterial({
          color: 0xf59e0b,
          emissive: 0xf59e0b,
          emissiveIntensity: 1.6,
          roughness: 0.2,
          metalness: 0.3,
        });
        beaconMats.push(beaconMat);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), beaconMat);
        cap.position.set(endX, ey + 3.28, zSide);
        group.add(cap);
      }
    }

    const cableSegs = 12;
    const yTop0 = evaluateBridgeDeckAt(span, span.startX).deckY + 3.0;
    const yTop1 = evaluateBridgeDeckAt(span, span.endX).deckY + 3.0;
    for (const zSide of [-2.2, 2.2]) {
      for (let s = 0; s < cableSegs; s++) {
        const u0 = s / cableSegs;
        const u1 = (s + 1) / cableSegs;
        const x0 = span.startX + u0 * len;
        const x1 = span.startX + u1 * len;
        const cy0 = yTop0 + (yTop1 - yTop0) * u0 - Math.sin(u0 * Math.PI) * 1.45;
        const cy1 = yTop0 + (yTop1 - yTop0) * u1 - Math.sin(u1 * Math.PI) * 1.45;
        const dx = x1 - x0;
        const dy = cy1 - cy0;
        const segLen = Math.hypot(dx, dy);
        const cable = new THREE.Mesh(
          new THREE.CylinderGeometry(0.04, 0.04, segLen, 6),
          this.cableMat
        );
        cable.position.set((x0 + x1) * 0.5, (cy0 + cy1) * 0.5, zSide);
        cable.rotation.z = Math.atan2(dy, dx) + Math.PI / 2;
        group.add(cable);
      }
    }

    return { chunkIndex, span, group, planks, plankMeshes, beaconMats };
  }

  private buildGeyserVisual(vent: GeyserVentState): GeyserVisual {
    const group = new THREE.Group();
    group.position.set(vent.x, vent.y + 0.03, 0);

    const fissureMat = new THREE.MeshBasicMaterial({
      color: 0xff5a1f,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const fissure = new THREE.Mesh(new THREE.RingGeometry(0.5, 1.9, 18), fissureMat);
    fissure.rotation.x = -Math.PI / 2;
    group.add(fissure);

    const columnMat = new THREE.MeshBasicMaterial({
      color: 0xff9a3c,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const columnMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.45, 9.5, 14, 1, true), columnMat);
    columnMesh.position.y = 4.75;
    columnMesh.visible = false;
    group.add(columnMesh);

    return { vent, group, fissureMat, columnMesh, columnMat };
  }

  private buildBlackIceChunk(chunkIndex: number, zones: BlackIceZone[]): BlackIceVisual {
    const positions: number[] = [];
    const indices: number[] = [];
    let vOff = 0;

    for (const zZone of zones) {
      const len = zZone.endX - zZone.startX;
      const xSegs = Math.max(16, Math.round(len / 1.4));
      const zSegs = 2;
      for (let ix = 0; ix <= xSegs; ix++) {
        const u = ix / xSegs;
        const wx = zZone.startX + u * len;
        for (let iz = 0; iz <= zSegs; iz++) {
          const wz = -2.25 + (iz / zSegs) * 4.5;
          const wy = roadSurfaceY(wx, wz) + 0.028;
          positions.push(wx, wy, wz);
        }
      }
      const stride = zSegs + 1;
      for (let ix = 0; ix < xSegs; ix++) {
        for (let iz = 0; iz < zSegs; iz++) {
          const a = vOff + ix * stride + iz;
          const b = a + 1;
          const c = vOff + (ix + 1) * stride + iz;
          const d = c + 1;
          indices.push(a, b, c, c, b, d);
        }
      }
      vOff += (xSegs + 1) * (zSegs + 1);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.iceMat);
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    return { chunkIndex, zones, mesh };
  }

  private ensureChunksAround(focusX: number, seedUint: number): void {
    const curChunk = Math.floor(focusX / PROP_CHUNK_WIDTH);
    const minChunk = curChunk - 1;
    const maxChunk = curChunk + 3;

    // Collapsing bridges (supports multiple custom bridges per chunk cleanly)
    const customTrack = getActiveCustomTrack();
    if (customTrack) {
      const minX = minChunk * PROP_CHUNK_WIDTH;
      const maxX = (maxChunk + 1) * PROP_CHUNK_WIDTH;
      const customSpans = getCustomBridgeSpans();
      const wantedKeys = new Set<number>();
      for (let i = 0; i < customSpans.length; i++) {
        const s = customSpans[i];
        if (!s.collapsing) continue;
        if (s.endX < minX || s.startX > maxX) continue;
        const key = 100000 + i;
        wantedKeys.add(key);
        if (!this.collapsingBridges.has(key) && this.config.intensity !== 'off') {
          const inst = this.buildCollapsingBridgeVisual(key, s);
          this.collapsingBridges.set(key, inst);
          this.bridgeGroup.add(inst.group);
        }
      }
      for (const [key, br] of this.collapsingBridges.entries()) {
        if (!wantedKeys.has(key)) {
          this.bridgeGroup.remove(br.group);
          disposeHierarchy(br.group);
          this.collapsingBridges.delete(key);
        }
      }
    } else {
      for (const [idx, br] of this.collapsingBridges.entries()) {
        if (idx < minChunk || idx > maxChunk || idx >= 100000) {
          this.bridgeGroup.remove(br.group);
          disposeHierarchy(br.group);
          this.collapsingBridges.delete(idx);
        }
      }
      for (let idx = minChunk; idx <= maxChunk; idx++) {
        if (!this.collapsingBridges.has(idx) && isCollapsingBridgeChunk(idx, seedUint, this.config.intensity)) {
          const span = getBridgeSpanForChunk(idx, seedUint);
          if (span) {
            const inst = this.buildCollapsingBridgeVisual(idx, span);
            this.collapsingBridges.set(idx, inst);
            this.bridgeGroup.add(inst.group);
          }
        }
      }
    }

    // Volcanic thermal geysers
    for (const [idx, gv] of this.geyserVisuals.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.geyserGroup.remove(gv.group);
        disposeHierarchy(gv.group);
        this.geyserVisuals.delete(idx);
      }
    }
    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.geyserVisuals.has(idx)) {
        const vent = getGeyserVentForChunk(idx, this.biomeId, seedUint, this.config.intensity);
        if (vent) {
          const gv = this.buildGeyserVisual(vent);
          this.geyserVisuals.set(idx, gv);
          this.geyserGroup.add(gv.group);
        }
      }
    }

    // Aurora black-ice zones
    for (const [idx, iv] of this.iceVisuals.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.iceGroup.remove(iv.mesh);
        iv.mesh.geometry.dispose();
        this.iceVisuals.delete(idx);
      }
    }
    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.iceVisuals.has(idx)) {
        const zones = getBlackIceZonesForChunk(idx, this.biomeId, seedUint, this.config.intensity);
        if (zones.length > 0) {
          const iv = this.buildBlackIceChunk(idx, zones);
          this.iceVisuals.set(idx, iv);
          this.iceGroup.add(iv.mesh);
        }
      }
    }
  }

  private spawnBoulder(zone: RockslideZoneDef, idxInBurst: number): void {
    let targetSlot: BoulderSlot | null = null;
    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      if (!this.boulderSlots[i].state.active) {
        targetSlot = this.boulderSlots[i];
        break;
      }
    }
    if (!targetSlot) {
      // Recycle oldest boulder far behind if pool saturated
      targetSlot = this.boulderSlots[0];
    }

    const rng = createMulberry32(mixSeed(getActiveTerrainSeedUint(), zone.zoneId, idxInBurst + 19));
    const radius = 0.72 + rng() * 0.34;
    const spawnX = zone.slopeX + idxInBurst * 2.2;
    const spawnY = terrainHeightAt(spawnX) + 5.8 + rng() * 1.4;

    targetSlot.state.active = true;
    targetSlot.state.zoneId = zone.zoneId;
    targetSlot.state.x = spawnX;
    targetSlot.state.y = spawnY;
    targetSlot.state.vx = -(7.5 + rng() * 4.5); // Rolls downhill toward oncoming vehicles
    targetSlot.state.vy = -1.2;
    targetSlot.state.rot = rng() * Math.PI * 2;
    targetSlot.state.omega = -targetSlot.state.vx / radius;
    targetSlot.state.radius = radius;
    targetSlot.state.bouncedOnce = false;
    for (let c = 0; c < targetSlot.carCooldowns.length; c++) {
      targetSlot.carCooldowns[c] = 0;
    }

    targetSlot.mesh.visible = true;
    targetSlot.mesh.scale.setScalar(radius);
    targetSlot.mesh.position.set(spawnX, spawnY, (rng() - 0.5) * 0.6);
  }

  public isPointOnBlackIce(x: number): boolean {
    if (
      this.suspended ||
      this.config.intensity === 'off' ||
      (this.biomeId !== 'aurora' && this.iceVisuals.size === 0)
    ) {
      return false;
    }
    const cIdx = Math.floor(x / CHUNK_WIDTH);
    const iv = this.iceVisuals.get(cIdx);
    if (iv) {
      for (let i = 0; i < iv.zones.length; i++) {
        if (x >= iv.zones[i].startX && x <= iv.zones[i].endX) return true;
      }
    }
    // Check adjacent chunk since strips can extend slightly past chunk boundary
    const prev = this.iceVisuals.get(cIdx - 1);
    if (prev) {
      for (let i = 0; i < prev.zones.length; i++) {
        if (x >= prev.zones[i].startX && x <= prev.zones[i].endX) return true;
      }
    }
    return false;
  }

  private evaluateCustomStaticSurface(
    x: number
  ): { onBridge: boolean; deckY: number; slope: number; collapsed: boolean } | null {
    const spans = getCustomBridgeSpans();
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (x >= s.startX && x <= s.endX) {
        const base = evaluateBridgeDeckAt(s, x);
        this.bridgeEvalOut.onBridge = true;
        this.bridgeEvalOut.deckY = base.deckY;
        this.bridgeEvalOut.slope = base.slope;
        this.bridgeEvalOut.collapsed = false;
        return this.bridgeEvalOut;
      }
    }
    const ramps = getCustomRampSpans();
    for (let i = 0; i < ramps.length; i++) {
      const r = ramps[i];
      if (x >= r.startX && x <= r.endX) {
        const ev = evaluateCustomRampAt(r, x);
        this.bridgeEvalOut.onBridge = true;
        this.bridgeEvalOut.deckY = ev.deckY;
        this.bridgeEvalOut.slope = ev.slope;
        this.bridgeEvalOut.collapsed = false;
        return this.bridgeEvalOut;
      }
    }
    return null;
  }

  private evaluateBridgeSurfaceForChunk(
    chunkIdx: number,
    x: number
  ): { onBridge: boolean; deckY: number; slope: number; collapsed: boolean } | null {
    if (getActiveCustomTrack()) {
      for (const inst of this.collapsingBridges.values()) {
        if (x < inst.span.startX || x > inst.span.endX) continue;
        const len = Math.max(0.1, inst.span.endX - inst.span.startX);
        const u = Math.max(0, Math.min(1, (x - inst.span.startX) / len));
        const pIdx = Math.min(inst.planks.length - 1, Math.max(0, Math.floor(u * inst.planks.length)));
        const plank = inst.planks[pIdx];
        const base = evaluateBridgeDeckAt(inst.span, x);
        this.bridgeEvalOut.onBridge = true;
        this.bridgeEvalOut.deckY = base.deckY;
        this.bridgeEvalOut.slope = base.slope;
        this.bridgeEvalOut.collapsed = plank.detached;
        return this.bridgeEvalOut;
      }
      return this.evaluateCustomStaticSurface(x);
    }

    const inst = this.collapsingBridges.get(chunkIdx);
    if (!inst) return null;
    if (x < inst.span.startX || x > inst.span.endX) return null;

    const len = Math.max(0.1, inst.span.endX - inst.span.startX);
    const u = Math.max(0, Math.min(1, (x - inst.span.startX) / len));
    const pIdx = Math.min(inst.planks.length - 1, Math.max(0, Math.floor(u * inst.planks.length)));
    const plank = inst.planks[pIdx];
    const base = evaluateBridgeDeckAt(inst.span, x);
    this.bridgeEvalOut.onBridge = true;
    this.bridgeEvalOut.deckY = base.deckY;
    this.bridgeEvalOut.slope = base.slope;
    this.bridgeEvalOut.collapsed = plank.detached;
    return this.bridgeEvalOut;
  }

  public getEnvModifiersForCar(carIndex: number, phys: VehiclePhysics): PhysicsEnvModifiers {
    const windVx = this.currentWindDirection * this.currentWindSpeedMs;
    const hasCustom = Boolean(getActiveCustomTrack());
    if (this.suspended || this.config.intensity === 'off') {
      return {
        windVx,
        globalGripMult: this.currentGlobalGripMult,
        localGripMult: 1.0,
        externalAccelY: 0,
        externalPitchTorque: 0,
        evaluateBridgeSurface: hasCustom
          ? (wx: number) => this.evaluateCustomStaticSurface(wx)
          : undefined,
      };
    }

    const onIce = this.isPointOnBlackIce(phys.x);
    let externalAccelY = 0;
    let externalPitchTorque = 0;

    // Check active thermal geyser updrafts (Volcanic biome or custom-placed geysers)
    if (this.biomeId === 'volcanic' || this.geyserVisuals.size > 0) {
      const cIdx = Math.floor(phys.x / CHUNK_WIDTH);
      for (let idx = cIdx - 1; idx <= cIdx + 1; idx++) {
        const gv = this.geyserVisuals.get(idx);
        if (!gv) continue;
        const vent = gv.vent;
        if (vent.phase !== 'erupting') continue;
        const groundY = terrainHeightAt(phys.x);
        if (Math.abs(phys.x - vent.x) <= 2.4 && phys.y - groundY <= 9.5) {
          const key = `${carIndex}:${vent.id}`;
          const used = this.upLiftUsedThisPass.get(key) ?? 0;
          if (used < 0.6) {
            externalAccelY = 18.0;
            externalPitchTorque = 1.45;
          }
        }
      }
    }

    return {
      windVx,
      globalGripMult: this.currentGlobalGripMult,
      localGripMult: onIce ? 0.55 : 1.0,
      externalAccelY,
      externalPitchTorque,
      evaluateBridgeSurface: (wx: number) => {
        const cIdx = Math.floor(wx / PROP_CHUNK_WIDTH);
        return this.evaluateBridgeSurfaceForChunk(cIdx, wx);
      },
    };
  }

  public getAIHazardTelemetryForCar(phys: VehiclePhysics): HazardTelemetryForAI {
    const empty: HazardTelemetryForAI = {
      boulderAheadDist: null,
      boulderSpeedVx: 0,
      onCollapsingBridge: false,
      collapsingBridgeAheadDist: null,
      onBlackIce: false,
      blackIceAheadDist: null,
      geyserAheadDist: null,
      geyserPhase: null,
      windSpeedMs: this.currentWindSpeedMs,
      windDirection: this.currentWindDirection,
    };

    if (this.suspended || this.config.intensity === 'off') {
      return empty;
    }

    // Nearest boulder ahead within 45m
    let bestBoulderDist = Infinity;
    let bestBoulderVx = 0;
    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const b = this.boulderSlots[i].state;
      if (!b.active) continue;
      const dx = b.x - phys.x;
      if (dx >= -2 && dx <= 45 && dx < bestBoulderDist) {
        bestBoulderDist = dx;
        bestBoulderVx = b.vx;
      }
    }
    if (bestBoulderDist < Infinity) {
      empty.boulderAheadDist = bestBoulderDist;
      empty.boulderSpeedVx = bestBoulderVx;
    }

    // Collapsing bridge on or ahead within 40m
    for (const br of this.collapsingBridges.values()) {
      if (phys.x >= br.span.startX - 1 && phys.x <= br.span.endX + 1) {
        empty.onCollapsingBridge = true;
        empty.collapsingBridgeAheadDist = 0;
      } else {
        const dist = br.span.startX - phys.x;
        if (dist > 0 && dist <= 40) {
          empty.collapsingBridgeAheadDist =
            empty.collapsingBridgeAheadDist === null
              ? dist
              : Math.min(empty.collapsingBridgeAheadDist, dist);
        }
      }
    }

    // Black ice on or ahead within 30m
    if (this.biomeId === 'aurora' || this.iceVisuals.size > 0) {
      if (this.isPointOnBlackIce(phys.x)) {
        empty.onBlackIce = true;
        empty.blackIceAheadDist = 0;
      } else {
        for (const iv of this.iceVisuals.values()) {
          for (const z of iv.zones) {
            const dist = z.startX - phys.x;
            if (dist > 0 && dist <= 30) {
              empty.blackIceAheadDist =
                empty.blackIceAheadDist === null
                  ? dist
                  : Math.min(empty.blackIceAheadDist, dist);
            }
          }
        }
      }
    }

    // Geyser ahead within 35m
    if (this.biomeId === 'volcanic' || this.geyserVisuals.size > 0) {
      let bestGD = Infinity;
      let bestPhase: GeyserVentState['phase'] | null = null;
      for (const gv of this.geyserVisuals.values()) {
        const dx = gv.vent.x - phys.x;
        if (dx >= -3 && dx <= 35 && dx < bestGD) {
          bestGD = dx;
          bestPhase = gv.vent.phase;
        }
      }
      if (bestGD < Infinity) {
        empty.geyserAheadDist = bestGD;
        empty.geyserPhase = bestPhase;
      }
    }

    return empty;
  }

  public stepFixed(
    dt: number,
    simTime: number,
    cars: readonly HazardCarQuery[],
    particles: HazardParticleSink,
    onOut: HazardStepEvents
  ): void {
    onOut.boulderHitPlayer = false;
    onOut.boulderImpactStrength = 0;
    onOut.boulderRumbleGain = 0;
    onOut.bridgeSnapCount = 0;
    onOut.geyserTelegraphStarted = false;
    onOut.geyserEruptionStarted = false;
    onOut.iceSlipActive = false;
    onOut.rockslideWarningActive = false;
    onOut.activeHazardTag = '';

    if (this.frozen || this.suspended || this.config.intensity === 'off' || cars.length === 0) {
      return;
    }

    const seedUint = getActiveTerrainSeedUint();
    const playerCar = cars[0];
    let leaderX = playerCar.physics.x;
    for (let i = 1; i < cars.length; i++) {
      if (cars[i].active && !cars[i].physics.wrecked && cars[i].physics.x > leaderX) {
        leaderX = cars[i].physics.x;
      }
    }

    this.ensureChunksAround(playerCar.physics.x, seedUint);

    // 1. Check rockslide triggers within 55m of leading car + queued staggered boulders
    const leadChunk = Math.floor(leaderX / CHUNK_WIDTH);
    for (let idx = leadChunk; idx <= leadChunk + 2; idx++) {
      if (this.triggeredRockslideZones.has(idx)) continue;
      const zone = getRockslideZoneForChunk(idx, this.biomeId, seedUint, this.config.intensity);
      if (!zone) continue;

      const distToSlope = zone.slopeX - leaderX;
      if (distToSlope <= 85 && distToSlope > 12) {
        // 2.0s warning window (~55-85m out)
        if (zone.slopeX - playerCar.physics.x > 0 && zone.slopeX - playerCar.physics.x <= 85) {
          onOut.rockslideWarningActive = true;
          onOut.activeHazardTag = 'ROCKSLIDE AHEAD';
        }
      }
      if (leaderX >= zone.triggerX) {
        this.triggeredRockslideZones.add(idx);
        for (let b = 0; b < zone.spawnCount; b++) {
          this.pendingBoulderSpawns.push({
            delay: b * 0.55,
            zone,
            idxInBurst: b,
          });
        }
      }
    }

    for (let i = this.pendingBoulderSpawns.length - 1; i >= 0; i--) {
      const item = this.pendingBoulderSpawns[i];
      item.delay -= dt;
      if (item.delay <= 0) {
        this.spawnBoulder(item.zone, item.idxInBurst);
        this.pendingBoulderSpawns.splice(i, 1);
      } else if (item.zone.slopeX - playerCar.physics.x > 0) {
        onOut.rockslideWarningActive = true;
        onOut.activeHazardTag = 'ROCKSLIDE AHEAD';
      }
    }

    // 2. Simulate active boulders at 120 Hz + check non-snagging car impacts
    let nearestBoulderDist = Infinity;
    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const slot = this.boulderSlots[i];
      const b = slot.state;
      if (!b.active) continue;

      for (let c = 0; c < slot.carCooldowns.length; c++) {
        if (slot.carCooldowns[c] > 0) {
          slot.carCooldowns[c] = Math.max(0, slot.carCooldowns[c] - dt);
        }
      }

      b.vy -= 16.8 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.rot += b.omega * dt;

      const gy = terrainHeightAt(b.x);
      if (b.y - b.radius <= gy) {
        const slope = terrainSlopeAt(b.x);
        const invN = 1 / Math.sqrt(slope * slope + 1);
        const nx = -slope * invN;
        const ny = invN;
        const tx = invN;
        const ty = slope * invN;

        b.y = gy + b.radius;
        const vn = b.vx * nx + b.vy * ny;
        const vt = b.vx * tx + b.vy * ty;
        if (vn < -0.5) {
          const bouncedVn = -vn * 0.42; // restitution = 0.42
          b.vx = nx * bouncedVn + tx * (vt * 0.96);
          b.vy = ny * bouncedVn + ty * (vt * 0.96);
          if (!b.bouncedOnce) {
            b.bouncedOnce = true;
            for (let p = 0; p < 5; p++) {
              particles.spawnDust(b.x, gy + 0.1, (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 4, 2.2, 0.85, false);
            }
          }
        } else {
          // Rolling down slope
          b.vx = tx * (vt - 16.8 * ty * dt * 0.65);
          b.vy = ty * vt;
        }
        b.omega = -b.vx / b.radius;
      }

      // Despawn far behind player or stalled out
      if (b.x < playerCar.physics.x - 36 || Math.abs(b.vx) < 0.2 && b.bouncedOnce) {
        b.active = false;
        slot.mesh.visible = false;
        continue;
      }

      const dToPlayer = Math.abs(b.x - playerCar.physics.x);
      if (dToPlayer < nearestBoulderDist) {
        nearestBoulderDist = dToPlayer;
      }

      // Car collisions (non-snagging chassis impulse capped <= 8.5 m/s, angVel <= 1.6 rad/s, 0.35s cooldown)
      for (let c = 0; c < cars.length; c++) {
        const car = cars[c];
        if (!car.active || car.physics.wrecked) continue;
        if (c < slot.carCooldowns.length && slot.carCooldowns[c] > 0) continue;

        const phys = car.physics;
        const dx = phys.x - b.x;
        const dy = phys.y - b.y;
        const hitR = b.radius + Math.max(phys.spec.chassisLength, phys.spec.chassisHeight) * 0.38;
        const distSq = dx * dx + dy * dy;
        if (distSq <= hitR * hitR) {
          const dist = Math.max(0.05, Math.sqrt(distSq));
          const nx = dx / dist;
          const ny = dy / dist;

          // Push separation so boulders never clip/snag inside the vehicle
          const pen = hitR - dist;
          b.x -= nx * pen * 0.4;
          b.y -= ny * pen * 0.4;
          phys.x += nx * pen * 0.6;
          phys.y += ny * pen * 0.6;

          const relVx = b.vx - phys.vx;
          const deltaV = Math.max(3.5, Math.min(8.5, Math.abs(relVx) * 0.45 + 3.2));
          phys.vx += nx * deltaV * 0.72;
          phys.vy += Math.max(1.4, Math.abs(ny) * deltaV * 0.45);
          phys.angularVel += Math.max(-1.6, Math.min(1.6, -nx * 1.15));

          // Deflect boulder slightly upward/back so it clears smoothly
          b.vx = -b.vx * 0.35;
          b.vy = Math.max(b.vy, 3.8);

          if (c < slot.carCooldowns.length) {
            slot.carCooldowns[c] = 0.35;
          }
          for (let sp = 0; sp < 8; sp++) {
            particles.spawnFlameOrSpark(
              (phys.x + b.x) * 0.5,
              (phys.y + b.y) * 0.5,
              car.laneZ,
              (Math.random() - 0.5) * 4,
              2.5,
              true,
              false,
              car.carIndex === 0
            );
          }

          if (car.carIndex === 0) {
            onOut.boulderHitPlayer = true;
            onOut.boulderImpactStrength = Math.min(1, deltaV / 8.5);
            onOut.boulderContactX = (phys.x + b.x) * 0.5;
            onOut.boulderContactY = (phys.y + b.y) * 0.5;
          }
        }
      }
    }

    if (nearestBoulderDist < 52) {
      onOut.boulderRumbleGain = Math.max(0, 1 - nearestBoulderDist / 52);
      if (nearestBoulderDist < 42 && !onOut.rockslideWarningActive) {
        onOut.rockslideWarningActive = true;
        onOut.activeHazardTag = 'ROCKSLIDE AHEAD';
      }
    }

    // 3. Simulate Collapsing Bridges
    const loadLimitSec = this.config.intensity === 'extreme' ? 0.48 : 0.65;
    const carPositionsX: number[] = [];
    for (let i = 0; i < cars.length; i++) {
      if (cars[i].active && !cars[i].physics.wrecked) {
        carPositionsX.push(cars[i].physics.x);
      }
    }

    for (const br of this.collapsingBridges.values()) {
      for (let p = 0; p < br.planks.length; p++) {
        const plank = br.planks[p];
        if (plank.detached) {
          plank.vy -= 18.0 * dt;
          plank.y += plank.vy * dt;
          plank.rot += plank.vRot * dt;
          plank.restoreTimer -= dt;
          if (plank.restoreTimer <= 0) {
            plank.detached = false;
            plank.loadTimer = 0;
            plank.y = plank.baseY;
            plank.vy = 0;
            plank.rot = Math.atan(plank.slope);
            plank.vRot = 0;
          }
          continue;
        }

        // Check if any car wheel is over this plank
        let anyCarOnPlank = false;
        let rearAxleCleared = false;
        for (let c = 0; c < cars.length; c++) {
          const car = cars[c];
          if (!car.active || car.physics.wrecked) continue;
          const phys = car.physics;
          if (Math.abs(phys.x - plank.x) < 1.35) {
            anyCarOnPlank = true;
          }
          if (phys.x - 1.45 > plank.x + 0.4 && phys.x - plank.x < 3.6) {
            rearAxleCleared = true;
          }
        }

        if (anyCarOnPlank) {
          plank.loadTimer += dt;
        }

        if (plank.loadTimer >= loadLimitSec || (rearAxleCleared && plank.loadTimer > 0.05)) {
          const delayForTrail = shouldDelayBridgeCollapseForTrailingCar(
            plank.x,
            leaderX,
            carPositionsX
          );
          if (!delayForTrail) {
            plank.detached = true;
            plank.vy = -1.2;
            plank.vRot = (p % 2 === 0 ? 1 : -1) * 2.8;
            plank.restoreTimer = BRIDGE_RESTORE_SEC;
            onOut.bridgeSnapCount++;
            particles.spawnDust(plank.x, plank.baseY, (Math.random() - 0.5) * 1.4, -1.5, 1.5, 0.7, false);
          }
        }
      }
    }

    // 4. Simulate Thermal Geysers + track per-pass updraft time cap (0.6s)
    if (this.biomeId === 'volcanic' || this.geyserVisuals.size > 0) {
      for (const gv of this.geyserVisuals.values()) {
        const prevPhase = gv.vent.phase;
        const evalRes = evaluateGeyserPhaseAtTime(
          simTime,
          gv.vent.id,
          seedUint,
          this.config.intensity
        );
        gv.vent.phase = evalRes.phase;
        gv.vent.intensity = evalRes.intensity;

        if (prevPhase !== 'telegraph' && evalRes.phase === 'telegraph') {
          if (Math.abs(gv.vent.x - playerCar.physics.x) < 42) {
            onOut.geyserTelegraphStarted = true;
          }
        } else if (prevPhase !== 'erupting' && evalRes.phase === 'erupting') {
          if (Math.abs(gv.vent.x - playerCar.physics.x) < 45) {
            onOut.geyserEruptionStarted = true;
          }
        }

        if (evalRes.phase === 'telegraph' && Math.random() < 0.35) {
          particles.spawnDust(gv.vent.x + (Math.random() - 0.5) * 1.2, gv.vent.y + 0.15, 0, 0, 3.2, 0.7, false);
        } else if (evalRes.phase === 'erupting' && Math.random() < 0.65) {
          particles.spawnFlameOrSpark(
            gv.vent.x + (Math.random() - 0.5) * 0.9,
            gv.vent.y + 0.5,
            0,
            0,
            6.5,
            true,
            false,
            false
          );
        }

        // Accumulate updraft pass timer & reset when car exits vent
        for (let c = 0; c < cars.length; c++) {
          const car = cars[c];
          const key = `${car.carIndex}:${gv.vent.id}`;
          if (
            car.active &&
            evalRes.phase === 'erupting' &&
            Math.abs(car.physics.x - gv.vent.x) <= 2.4 &&
            car.physics.y - terrainHeightAt(car.physics.x) <= 9.5
          ) {
            const prev = this.upLiftUsedThisPass.get(key) ?? 0;
            this.upLiftUsedThisPass.set(key, prev + dt);
          } else if (Math.abs(car.physics.x - gv.vent.x) > 4.0) {
            this.upLiftUsedThisPass.delete(key);
          }
        }
      }
    }

    // 5. Black-Ice wheel frost spray
    if ((this.biomeId === 'aurora' || this.iceVisuals.size > 0) && this.isPointOnBlackIce(playerCar.physics.x)) {
      if (playerCar.physics.groundedWheelCount > 0 && Math.abs(playerCar.physics.vx) > 2.5) {
        onOut.iceSlipActive = true;
        if (!onOut.activeHazardTag) onOut.activeHazardTag = 'BLACK ICE';
        if (Math.random() < 0.45) {
          particles.spawnDust(
            playerCar.physics.x - 0.9,
            playerCar.physics.y - 0.4,
            (Math.random() - 0.5) * 1.5,
            -playerCar.physics.vx * 0.3,
            1.4,
            0.55,
            false
          );
        }
      }
    }
  }

  public syncVisuals(simTime: number): void {
    // Sync boulder meshes
    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const slot = this.boulderSlots[i];
      if (!slot.state.active) {
        slot.mesh.visible = false;
        continue;
      }
      slot.mesh.visible = true;
      slot.mesh.position.x = slot.state.x;
      slot.mesh.position.y = slot.state.y;
      slot.mesh.rotation.z = slot.state.rot;
      slot.mesh.rotation.x = slot.state.rot * 0.42;
      slot.mesh.scale.setScalar(slot.state.radius);
    }

    // Sync collapsing bridges (pre-creak ±0.025m vibration + beacon flicker + detached drop)
    const flicker = 1.0 + 0.85 * Math.sin(simTime * 19.0);
    for (const br of this.collapsingBridges.values()) {
      for (let m = 0; m < br.beaconMats.length; m++) {
        br.beaconMats[m].emissiveIntensity = flicker;
      }
      for (let p = 0; p < br.planks.length; p++) {
        const plank = br.planks[p];
        const mesh = br.plankMeshes[p];
        if (!mesh) continue;
        if (plank.detached) {
          mesh.visible = plank.y > plank.baseY - 16;
          mesh.position.y = plank.y;
          mesh.rotation.z = plank.rot;
        } else {
          mesh.visible = true;
          const jitter =
            plank.loadTimer > 0.02
              ? Math.sin(simTime * 48 + p * 1.7) * 0.025
              : 0;
          mesh.position.y = plank.baseY + jitter;
          mesh.rotation.z = Math.atan(plank.slope);
        }
      }
    }

    // Sync volcanic geysers
    for (const gv of this.geyserVisuals.values()) {
      const v = gv.vent;
      if (v.phase === 'dormant') {
        gv.fissureMat.opacity = 0.22 + Math.sin(simTime * 2.2) * 0.08;
        gv.columnMesh.visible = false;
      } else if (v.phase === 'telegraph') {
        gv.fissureMat.opacity = 0.45 + 0.45 * Math.sin(simTime * 16.0);
        gv.columnMesh.visible = true;
        gv.columnMesh.scale.set(0.55, 0.22 + v.intensity * 0.25, 0.55);
        gv.columnMesh.position.y = gv.columnMesh.scale.y * 4.75;
        gv.columnMat.opacity = 0.22;
      } else {
        gv.fissureMat.opacity = 0.92;
        gv.columnMesh.visible = true;
        const throb = 0.94 + Math.sin(simTime * 28.0) * 0.08;
        gv.columnMesh.scale.set(throb, v.intensity, throb);
        gv.columnMesh.position.y = v.intensity * 4.75;
        gv.columnMat.opacity = 0.55 * v.intensity;
      }
    }
  }

  public captureReplaySnapshot(out: ReplayHazardSnapshot): void {
    out.windSpeedMs = this.currentWindSpeedMs;
    out.windDirection = this.currentWindDirection;

    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const dst = out.boulders[i];
      const src = this.boulderSlots[i].state;
      dst.active = src.active;
      dst.x = src.x;
      dst.y = src.y;
      dst.rot = src.rot;
      dst.radius = src.radius;
    }

    // Encode nearest bridge plank collapse bitmask (up to 28 bits)
    let bits = 0;
    let spanStartX = -9999;
    let geyserPulse = 0;
    for (const br of this.collapsingBridges.values()) {
      spanStartX = br.span.startX;
      for (let p = 0; p < Math.min(28, br.planks.length); p++) {
        if (br.planks[p].detached) bits |= 1 << p;
      }
      break;
    }
    for (const gv of this.geyserVisuals.values()) {
      if (gv.vent.phase === 'erupting') {
        geyserPulse = Math.max(geyserPulse, gv.vent.intensity);
      } else if (gv.vent.phase === 'telegraph') {
        geyserPulse = Math.max(geyserPulse, 0.25);
      }
    }
    out.collapsedPlankBits = bits;
    out.collapsedSpanStartX = spanStartX;
    out.geyserPulse = geyserPulse;
  }

  public applyReplaySnapshot(snap: ReplayHazardSnapshot, simTime: number): void {
    for (let i = 0; i < MAX_BOULDER_POOL; i++) {
      const src = snap.boulders[i];
      const slot = this.boulderSlots[i];
      slot.state.active = src ? src.active : false;
      if (src && src.active) {
        slot.state.x = src.x;
        slot.state.y = src.y;
        slot.state.rot = src.rot;
        slot.state.radius = src.radius;
      }
    }

    if (snap.collapsedSpanStartX > -9000) {
      for (const br of this.collapsingBridges.values()) {
        if (Math.abs(br.span.startX - snap.collapsedSpanStartX) < 1.0) {
          for (let p = 0; p < Math.min(28, br.planks.length); p++) {
            const det = (snap.collapsedPlankBits & (1 << p)) !== 0;
            br.planks[p].detached = det;
            if (det && br.planks[p].y >= br.planks[p].baseY - 0.1) {
              br.planks[p].y = br.planks[p].baseY - 4.0;
            }
          }
        }
      }
    }

    this.syncVisuals(simTime);
  }

  public dispose(): void {
    this.reset();
    this.boulderGeo.dispose();
    this.boulderMat.dispose();
    this.corrodedPlankGeo.dispose();
    this.corrodedPlankMat.dispose();
    this.towerMat.dispose();
    this.cableMat.dispose();
    this.iceMat.dispose();
  }
}
