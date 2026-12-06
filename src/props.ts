import * as THREE from 'three';
import { BIOMES, BiomeId, BridgeLoadPoint, GameModeId, HazardIntensity } from './types';
import {
  CHUNK_WIDTH,
  createMulberry32,
  getActiveCustomTrack,
  getActiveTerrainSeedUint,
  mixSeed,
  terrainHeightAt,
  terrainSlopeAt,
} from './terrain';
import { ParticleSystem } from './particles';
import { isCollapsingBridgeChunk } from './hazards';

export const PROP_CHUNK_WIDTH = CHUNK_WIDTH;

export interface BridgeSpan {
  chunkIndex: number;
  startX: number;
  endX: number;
  anchorY0: number;
  anchorY1: number;
  /** Negative values bow gently upward above terrain; positive values sag slightly. */
  sag: number;
}

export interface CustomRampSpan {
  id: string;
  startX: number;
  endX: number;
  lengthM: number;
  angleDeg: number;
  baseY: number;
  tanAngle: number;
}

export interface CustomBridgeSpan extends BridgeSpan {
  id: string;
  collapsing: boolean;
}

export function getCustomBridgeSpans(): CustomBridgeSpan[] {
  const custom = getActiveCustomTrack();
  if (!custom) return [];
  const out: CustomBridgeSpan[] = [];
  const objs = custom.blueprint.objects;
  for (let i = 0; i < objs.length; i++) {
    const o = objs[i];
    if (o.kind !== 'suspension-bridge' && o.kind !== 'collapsing-bridge') continue;
    const spanM = Math.max(20, Math.min(36, o.spanM ?? 26));
    const startX = o.x;
    const endX = startX + spanM;
    const y0 = terrainHeightAt(startX);
    const y1 = terrainHeightAt(endX);
    out.push({
      id: o.id,
      chunkIndex: Math.floor(startX / PROP_CHUNK_WIDTH),
      startX,
      endX,
      anchorY0: y0 + 0.04,
      anchorY1: y1 + 0.04,
      sag: -0.65,
      collapsing: o.kind === 'collapsing-bridge',
    });
  }
  return out;
}

export function getCustomRampSpans(): CustomRampSpan[] {
  const custom = getActiveCustomTrack();
  if (!custom) return [];
  const out: CustomRampSpan[] = [];
  const objs = custom.blueprint.objects;
  for (let i = 0; i < objs.length; i++) {
    const o = objs[i];
    if (o.kind !== 'launch-ramp') continue;
    const lengthM = Math.max(6, Math.min(14, o.lengthM ?? 9));
    const angleDeg = Math.max(10, Math.min(26, o.angleDeg ?? 16));
    const rad = (angleDeg * Math.PI) / 180;
    const startX = o.x;
    out.push({
      id: o.id,
      startX,
      endX: startX + lengthM,
      lengthM,
      angleDeg,
      baseY: terrainHeightAt(startX),
      tanAngle: Math.tan(rad),
    });
  }
  return out;
}

/**
 * Evaluates a smooth curve-in launch ramp deck (first 20% parabolic blend prevents
 * front-bumper snagging; sharp ballistic drop-off at startX + lengthM).
 */
export function evaluateCustomRampAt(
  ramp: CustomRampSpan,
  x: number
): { onRamp: boolean; deckY: number; slope: number } {
  if (x < ramp.startX || x > ramp.endX) {
    return { onRamp: false, deckY: terrainHeightAt(x), slope: terrainSlopeAt(x) };
  }
  const u = Math.max(0, Math.min(1, (x - ramp.startX) / Math.max(0.1, ramp.lengthM)));
  const scale = ramp.lengthM * ramp.tanAngle;
  let relY: number;
  let relSlope: number;
  if (u < 0.2) {
    // f(u) = u^2 / 0.4 => f(0)=0, f'(0)=0, f(0.2)=0.1, f'(0.2)=1.0
    relY = ((u * u) / 0.4) * scale;
    relSlope = (u / 0.2) * ramp.tanAngle;
  } else {
    relY = (u - 0.1) * scale;
    relSlope = ramp.tanAngle;
  }
  const deckY = Math.max(terrainHeightAt(x) + 0.02, ramp.baseY + relY);
  return { onRamp: true, deckY, slope: relSlope };
}

export function getCustomFinishX(): number | null {
  const custom = getActiveCustomTrack();
  if (!custom) return null;
  const arch = custom.blueprint.objects.find((o) => o.kind === 'finish-arch');
  return arch ? arch.x : custom.blueprint.goalX;
}

export function getBridgeSpanForChunk(
  chunkIndex: number,
  seedUint: number = getActiveTerrainSeedUint()
): BridgeSpan | null {
  const custom = getActiveCustomTrack();
  if (custom) {
    const chunkStart = chunkIndex * PROP_CHUNK_WIDTH;
    const chunkEnd = chunkStart + PROP_CHUNK_WIDTH;
    const spans = getCustomBridgeSpans();
    // Prefer a bridge anchored in this chunk, otherwise any bridge overlapping it
    const owned = spans.find((s) => s.startX >= chunkStart && s.startX < chunkEnd);
    if (owned) return owned;
    const overlapping = spans.find((s) => s.startX < chunkEnd && s.endX > chunkStart);
    return overlapping ?? null;
  }
  if (chunkIndex < 1) return null;
  const rng = createMulberry32(mixSeed(seedUint, chunkIndex, 53));
  const roll = rng();

  // Guarantee deterministic bridge span early (chunk 2) plus ~34% of subsequent chunks
  const shouldSpawn = chunkIndex === 2 || (chunkIndex > 2 && roll < 0.34);
  if (!shouldSpawn) return null;

  const chunkStart = chunkIndex * PROP_CHUNK_WIDTH;
  const startOffset = 8 + rng() * 10;
  const length = 15 + rng() * 6;
  const startX = chunkStart + startOffset;
  const endX = startX + length;
  const midX = (startX + endX) * 0.5;

  const y0 = terrainHeightAt(startX);
  const y1 = terrainHeightAt(endX);
  const midTerr = terrainHeightAt(midX);
  const avgEnd = (y0 + y1) * 0.5;

  // Ensure smooth entry/exit plus positive clearance over underlying terrain at midpoint
  const minClearance = Math.max(0.75, midTerr - avgEnd + 0.95);
  const sag = -Math.min(2.6, minClearance);

  return {
    chunkIndex,
    startX,
    endX,
    anchorY0: y0 + 0.04,
    anchorY1: y1 + 0.04,
    sag,
  };
}

export function evaluateBridgeDeckAt(
  span: BridgeSpan,
  x: number,
  loads?: readonly BridgeLoadPoint[]
): { onBridge: boolean; deckY: number; slope: number } {
  if (x < span.startX || x > span.endX) {
    return { onBridge: false, deckY: terrainHeightAt(x), slope: terrainSlopeAt(x) };
  }
  const len = Math.max(0.1, span.endX - span.startX);
  const u = Math.max(0, Math.min(1, (x - span.startX) / len));
  const linearY = span.anchorY0 + (span.anchorY1 - span.anchorY0) * u;
  let deckY = linearY - Math.sin(u * Math.PI) * span.sag;
  let slope =
    (span.anchorY1 - span.anchorY0) / len -
    (Math.PI / len) * Math.cos(u * Math.PI) * span.sag;

  if (loads && loads.length > 0) {
    for (let i = 0; i < loads.length; i++) {
      const ld = loads[i];
      if (ld.x < span.startX || ld.x > span.endX) continue;
      const uLoad = Math.max(0, Math.min(1, (ld.x - span.startX) / len));
      const envelope = Math.sin(uLoad * Math.PI);
      const dx = x - ld.x;
      const gauss = Math.exp(-(dx * dx) / 16);
      const sagAmp = 0.24 * ld.weight * envelope;
      deckY -= sagAmp * gauss;
      // d(-sagAmp * exp(-dx^2/16))/dx = sagAmp * gauss * (dx / 8)
      slope += sagAmp * gauss * (dx / 8);
    }
  }

  return { onBridge: true, deckY, slope };
}

interface DestructibleProp {
  id: number;
  x: number;
  y: number;
  hit: boolean;
  mesh: THREE.Group;
  kind: 'crate' | 'barrel' | 'crystal';
}

interface PropChunk {
  index: number;
  group: THREE.Group;
  bridge: BridgeSpan | null;
  destructibles: DestructibleProp[];
}

export interface PropUpdateCallbacks {
  onCheckpoint?: (meters: number) => void;
  onFinishLine?: () => void;
  onBridgeCrossed?: (span: BridgeSpan) => void;
}

export class WorldPropsManager {
  public readonly root = new THREE.Group();
  private readonly chunks = new Map<number, PropChunk>();
  private biomeId: BiomeId;
  private gameMode: GameModeId = 'endless';
  private hazardsIntensity: HazardIntensity = 'standard';
  private pitStopMode = false;
  private pitStopMat: THREE.MeshStandardMaterial;

  private bridgeMat: THREE.MeshStandardMaterial;
  private towerMat: THREE.MeshStandardMaterial;
  private cableMat: THREE.MeshStandardMaterial;
  private crateMat: THREE.MeshStandardMaterial;
  private barrelMat: THREE.MeshStandardMaterial;
  private accentMat: THREE.MeshStandardMaterial;
  private finishMat: THREE.MeshStandardMaterial;
  private crystalMat: THREE.MeshStandardMaterial;

  private finishArchGroup: THREE.Group | null = null;
  private triggeredCheckpoints = new Set<number>();
  private enteredBridges = new Set<number>();
  private crossedBridges = new Set<number>();
  private finishTriggered = false;

  constructor(initialBiome: BiomeId) {
    this.biomeId = initialBiome;

    this.bridgeMat = new THREE.MeshStandardMaterial({
      color: 0x7c5838,
      roughness: 0.85,
      metalness: 0.08,
    });
    this.towerMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.55,
      metalness: 0.65,
    });
    this.cableMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.35,
      metalness: 0.85,
    });
    this.crateMat = new THREE.MeshStandardMaterial({
      color: 0xb47b44,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.barrelMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      roughness: 0.42,
      metalness: 0.52,
    });
    this.accentMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.75,
      roughness: 0.3,
      metalness: 0.5,
    });
    this.pitStopMat = new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: 0x059669,
      emissiveIntensity: 1.15,
      roughness: 0.25,
      metalness: 0.35,
    });
    this.finishMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.9,
      roughness: 0.25,
      metalness: 0.6,
    });
    this.crystalMat = new THREE.MeshStandardMaterial({
      color: 0x67e8f9,
      emissive: 0x06b6d4,
      emissiveIntensity: 0.55,
      roughness: 0.16,
      metalness: 0.25,
    });

    this.setBiome(initialBiome);
  }

  public setBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    const b = BIOMES[biomeId];
    if (biomeId === 'volcanic') {
      this.bridgeMat.color.setHex(0x3f2e2b);
      this.towerMat.color.setHex(0x27272a);
      this.accentMat.color.setHex(0xff5a14);
      this.accentMat.emissive.setHex(0xea580c);
    } else if (biomeId === 'aurora') {
      this.bridgeMat.color.setHex(0x64748b);
      this.towerMat.color.setHex(0x94a3b8);
      this.accentMat.color.setHex(0x38bdf8);
      this.accentMat.emissive.setHex(0x0ea5e9);
    } else if (biomeId === 'cyber-canyon') {
      this.bridgeMat.color.setHex(0x6b3a2e);
      this.towerMat.color.setHex(0x312e81);
      this.accentMat.color.setHex(0xf472b6);
      this.accentMat.emissive.setHex(0xdb2777);
    } else if (biomeId === 'monsoon') {
      this.bridgeMat.color.setHex(0x5c4028);
      this.towerMat.color.setHex(0x334155);
      this.accentMat.color.setHex(0x34d399);
      this.accentMat.emissive.setHex(0x059669);
    } else {
      this.bridgeMat.color.setHex(0x7c5838);
      this.towerMat.color.setHex(0x475569);
      this.accentMat.color.set(b.emissiveIntensity > 0 ? b.emissiveColor : '#38bdf8');
      this.accentMat.emissive.setHex(0x0284c7);
    }
    this.reset();
  }

  public setGameMode(mode: GameModeId): void {
    if (this.gameMode === mode) return;
    this.gameMode = mode;
    this.rebuildFinishArch();
  }

  public setHazardsIntensity(intensity: HazardIntensity): void {
    if (this.hazardsIntensity === intensity) return;
    this.hazardsIntensity = intensity;
    this.reset();
  }

  private rebuildFinishArch(): void {
    if (this.finishArchGroup) {
      this.root.remove(this.finishArchGroup);
      this.finishArchGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mm) => mm.dispose());
          }
        }
      });
      this.finishArchGroup = null;
    }

    const customFinishX = getCustomFinishX();
    if (customFinishX === null && this.gameMode !== 'time-attack') return;

    const arch = new THREE.Group();
    const fx = customFinishX !== null ? customFinishX : 1000;
    const fy = terrainHeightAt(fx);

    for (const side of [-3.4, 3.4]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 6.2, 0.42), this.towerMat);
      pillar.position.set(0, 3.1, side);
      pillar.castShadow = true;
      arch.add(pillar);
    }

    const header = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.05, 7.6), this.finishMat);
    header.position.set(0, 5.9, 0);
    arch.add(header);

    // Checkered banner canvas
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    const cols = 16;
    const rows = 3;
    const cw = canvas.width / cols;
    const ch = canvas.height / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#0f172a' : '#f8fafc';
        ctx.fillRect(c * cw, r * ch, cw, ch);
      }
    }
    ctx.fillStyle = 'rgba(245, 158, 11, 0.86)';
    ctx.fillRect(146, 20, 220, 56);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${Math.round(fx)}M FINISH`, 256, 49);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const bannerMat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.0), bannerMat);
    banner.position.set(-0.34, 5.9, 0);
    banner.rotation.y = -Math.PI / 2;
    arch.add(banner);

    arch.position.set(fx, fy - 0.1, 0);
    this.finishArchGroup = arch;
    this.root.add(arch);
  }

  public reset(): void {
    for (const chunk of this.chunks.values()) {
      this.disposeChunk(chunk);
    }
    this.chunks.clear();
    this.triggeredCheckpoints.clear();
    this.enteredBridges.clear();
    this.crossedBridges.clear();
    this.finishTriggered = false;
    this.rebuildFinishArch();
  }

  private disposeChunk(chunk: PropChunk): void {
    this.root.remove(chunk.group);
    chunk.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).geometry.dispose();
      }
    });
  }

  private buildBridgeMesh(span: BridgeSpan): THREE.Group {
    const g = new THREE.Group();
    const len = span.endX - span.startX;
    const plankCount = Math.max(12, Math.round(len / 0.85));
    const plankGeo = new THREE.BoxGeometry(0.76, 0.16, 4.4);

    for (let i = 0; i < plankCount; i++) {
      const u = (i + 0.5) / plankCount;
      const px = span.startX + u * len;
      const ev = evaluateBridgeDeckAt(span, px);
      const plank = new THREE.Mesh(plankGeo, this.bridgeMat);
      plank.position.set(px, ev.deckY - 0.08, 0);
      plank.rotation.z = Math.atan(ev.slope);
      plank.receiveShadow = true;
      plank.castShadow = true;
      g.add(plank);
    }

    // End towers + suspension cables
    for (const endX of [span.startX, span.endX]) {
      const ey = evaluateBridgeDeckAt(span, endX).deckY;
      for (const zSide of [-2.2, 2.2]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.3, 0.28), this.towerMat);
        post.position.set(endX, ey + 1.5, zSide);
        post.castShadow = true;
        g.add(post);

        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.22, 0.36), this.accentMat);
        cap.position.set(endX, ey + 3.2, zSide);
        g.add(cap);
      }
    }

    // Suspension side cables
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
        g.add(cable);
      }
    }

    return g;
  }

  private buildCheckpointGate(meters: number): THREE.Group {
    const g = new THREE.Group();
    const gy = terrainHeightAt(meters);

    for (const side of [-2.85, 2.85]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 4.4, 8), this.towerMat);
      post.position.set(0, 2.1, side);
      post.castShadow = true;
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), this.accentMat);
      beacon.position.set(0, 4.35, side);
      g.add(post, beacon);
    }

    const crossbar = new THREE.Mesh(
      new THREE.BoxGeometry(0.26, 0.36, 6.0),
      this.pitStopMode ? this.pitStopMat : this.accentMat
    );
    crossbar.position.set(0, 4.1, 0);
    g.add(crossbar);

    if (this.pitStopMode) {
      // Glowing emerald pit-stop service apron strip across the track bed
      const pad = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.08, 5.4), this.pitStopMat);
      pad.position.set(0, 0.14, 0);
      g.add(pad);
    }

    g.position.set(meters, gy - 0.1, 0);
    return g;
  }

  public setPitStopMode(enabled: boolean): void {
    if (this.pitStopMode === enabled) return;
    this.pitStopMode = enabled;
    this.reset();
  }

  private buildDestructible(kind: 'crate' | 'barrel' | 'crystal', x: number, y: number): THREE.Group {
    const g = new THREE.Group();
    if (kind === 'crate') {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.76, 0.76), this.crateMat);
      box.position.y = 0.38;
      box.castShadow = true;
      g.add(box);
    } else if (kind === 'barrel') {
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.88, 12), this.barrelMat);
      cyl.position.y = 0.44;
      cyl.castShadow = true;
      g.add(cyl);
    } else {
      const oct = new THREE.Mesh(new THREE.OctahedronGeometry(0.48, 0), this.crystalMat);
      oct.scale.set(0.85, 1.35, 0.85);
      oct.position.y = 0.56;
      oct.castShadow = true;
      g.add(oct);
    }
    g.position.set(x, y, 0);
    return g;
  }

  private buildRampMesh(ramp: CustomRampSpan): THREE.Group {
    const g = new THREE.Group();
    const segs = 12;
    const deckW = 4.6;
    const halfW = deckW * 0.5;
    const positions: number[] = [];
    const indices: number[] = [];

    // Build solid extruded wedge matching evaluateCustomRampAt exactly
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const wx = ramp.startX + u * ramp.lengthM;
      const topY = evaluateCustomRampAt(ramp, wx).deckY;
      const botY = Math.min(terrainHeightAt(wx) - 0.65, ramp.baseY - 0.5);
      // 4 verts per slice: topL, topR, botL, botR
      positions.push(
        wx, topY, -halfW,
        wx, topY, halfW,
        wx, botY, -halfW,
        wx, botY, halfW
      );
      if (i < segs) {
        const a = i * 4;
        const b = (i + 1) * 4;
        // Top deck
        indices.push(a, a + 1, b, b, a + 1, b + 1);
        // Back side (-Z)
        indices.push(a, b, a + 2, b, b + 2, a + 2);
        // Front side (+Z)
        indices.push(a + 1, a + 3, b + 1, b + 1, a + 3, b + 3);
      }
    }
    // End drop-off wall at u=1
    const last = segs * 4;
    indices.push(last, last + 2, last + 1, last + 1, last + 2, last + 3);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const body = new THREE.Mesh(geo, this.towerMat);
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // High-visibility glowing chevron deck rails & takeoff lip bar
    for (let i = 1; i < segs; i += 2) {
      const wx = ramp.startX + (i / segs) * ramp.lengthM;
      const ev = evaluateCustomRampAt(ramp, wx);
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.06, deckW - 0.4),
        this.accentMat
      );
      strip.position.set(wx, ev.deckY + 0.02, 0);
      strip.rotation.z = Math.atan(ev.slope);
      g.add(strip);
    }
    const lipEv = evaluateCustomRampAt(ramp, ramp.endX);
    const lipBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.16, deckW + 0.18),
      this.finishMat
    );
    lipBar.position.set(ramp.endX - 0.14, lipEv.deckY - 0.02, 0);
    g.add(lipBar);

    for (const zSide of [-halfW + 0.1, halfW - 0.1]) {
      const railPost = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.9, 0.18),
        this.accentMat
      );
      railPost.position.set(ramp.endX - 0.18, lipEv.deckY + 0.42, zSide);
      g.add(railPost);
    }
    return g;
  }

  private buildChunk(chunkIndex: number): PropChunk {
    const group = new THREE.Group();
    const custom = getActiveCustomTrack();
    const startX = chunkIndex * PROP_CHUNK_WIDTH;
    const endX = startX + PROP_CHUNK_WIDTH;
    const destructibles: DestructibleProp[] = [];

    if (custom) {
      const bridges = getCustomBridgeSpans().filter(
        (b) => b.startX >= startX && b.startX < endX
      );
      let primaryBridge: BridgeSpan | null = null;
      for (const b of bridges) {
        if (!primaryBridge) primaryBridge = b;
        // Render solid suspension bridge mesh here; collapsing bridges are rendered by HazardManager
        // (or rendered as solid fallback if hazards are turned OFF).
        if (!b.collapsing || this.hazardsIntensity === 'off') {
          group.add(this.buildBridgeMesh(b));
        }
      }

      const ramps = getCustomRampSpans().filter(
        (r) => r.startX >= startX && r.startX < endX
      );
      for (const r of ramps) {
        group.add(this.buildRampMesh(r));
      }

      let propSeq = 0;
      for (const o of custom.blueprint.objects) {
        if (o.kind !== 'prop-cluster') continue;
        if (o.x < startX || o.x >= endX) continue;
        const kind: 'crate' | 'barrel' | 'crystal' =
          this.biomeId === 'aurora'
            ? 'crystal'
            : propSeq % 2 === 0
            ? 'crate'
            : 'barrel';
        for (let s = 0; s < 2; s++) {
          const sx = o.x + s * 0.85;
          const sy = terrainHeightAt(sx);
          const mesh = this.buildDestructible(kind, sx, sy);
          group.add(mesh);
          destructibles.push({
            id: chunkIndex * 40 + propSeq * 4 + s,
            x: sx,
            y: sy + 0.4,
            hit: false,
            mesh,
            kind,
          });
        }
        propSeq++;
      }

      return { index: chunkIndex, group, bridge: primaryBridge, destructibles };
    }

    const seedUint = getActiveTerrainSeedUint();
    const rng = createMulberry32(mixSeed(seedUint, chunkIndex, 71));
    const bridge = getBridgeSpanForChunk(chunkIndex, seedUint);

    if (bridge && !isCollapsingBridgeChunk(chunkIndex, seedUint, this.hazardsIntensity)) {
      group.add(this.buildBridgeMesh(bridge));
    }

    // 250m Milestone Checkpoints (procedural tracks only so custom track Fuel-Gap Validator stays accurate)
    const firstCheckpoint = Math.ceil(startX / 250) * 250;
    if (firstCheckpoint >= 250 && firstCheckpoint < endX) {
      group.add(this.buildCheckpointGate(firstCheckpoint));
    }

    // Destructible clusters (1-2 per chunk outside first 28m and clear of bridge towers)
    if (chunkIndex >= 1) {
      const clusterCount = rng() < 0.65 ? 2 : 1;
      for (let c = 0; c < clusterCount; c++) {
        const px = startX + 10 + c * 19 + rng() * 8;
        if (px < 28) continue;
        if (bridge && px >= bridge.startX - 2 && px <= bridge.endX + 2) continue;
        const kind: 'crate' | 'barrel' | 'crystal' =
          this.biomeId === 'aurora'
            ? 'crystal'
            : rng() < 0.55
            ? 'crate'
            : 'barrel';

        const stackCount = rng() < 0.45 ? 2 : 1;
        for (let s = 0; s < stackCount; s++) {
          const sx = px + s * 0.85;
          const sy = terrainHeightAt(sx);
          const mesh = this.buildDestructible(kind, sx, sy);
          group.add(mesh);
          destructibles.push({
            id: chunkIndex * 20 + c * 4 + s,
            x: sx,
            y: sy + 0.4,
            hit: false,
            mesh,
            kind,
          });
        }
      }
    }

    return { index: chunkIndex, group, bridge, destructibles };
  }

  public isOnBridge(x: number): boolean {
    if (getActiveCustomTrack()) {
      const spans = getCustomBridgeSpans();
      return spans.some((s) => x >= s.startX && x <= s.endX);
    }
    const span = getBridgeSpanForChunk(Math.floor(x / PROP_CHUNK_WIDTH));
    return Boolean(span && x >= span.startX && x <= span.endX);
  }

  public update(
    x: number,
    y: number,
    vx: number,
    _dt: number,
    _simTime: number,
    particles: ParticleSystem,
    onPropShatter?: (count: number, wx: number, wy: number) => void,
    callbacks?: PropUpdateCallbacks
  ): void {
    const curChunk = Math.floor(x / PROP_CHUNK_WIDTH);
    const minChunk = curChunk - 1;
    const maxChunk = curChunk + 3;

    for (const [idx, chunk] of this.chunks.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.disposeChunk(chunk);
        this.chunks.delete(idx);
      }
    }

    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.chunks.has(idx)) {
        const chunk = this.buildChunk(idx);
        this.chunks.set(idx, chunk);
        this.root.add(chunk.group);
      }
    }

    const customFinishX = getCustomFinishX();

    // Check 250m milestone gates (procedural tracks only — custom tracks rely on placed fuel canisters)
    if (customFinishX === null && callbacks?.onCheckpoint && x >= 250) {
      const latestGate = Math.floor(x / 250) * 250;
      if (latestGate >= 250 && !this.triggeredCheckpoints.has(latestGate)) {
        this.triggeredCheckpoints.add(latestGate);
        callbacks.onCheckpoint(latestGate);
      }
    }

    // Check Finish Arch (custom track goalX or Time Attack 1,000m)
    const finishTargetX =
      customFinishX !== null ? customFinishX : this.gameMode === 'time-attack' ? 1000 : null;
    if (finishTargetX !== null && !this.finishTriggered && x >= finishTargetX) {
      this.finishTriggered = true;
      callbacks?.onFinishLine?.();
    }

    // Bridge crossing detection
    for (let idx = curChunk - 1; idx <= curChunk + 1; idx++) {
      const chunk = this.chunks.get(idx);
      const b = chunk?.bridge;
      if (!b) continue;
      if (x >= b.startX && x <= b.endX) {
        this.enteredBridges.add(b.chunkIndex);
      } else if (
        this.enteredBridges.has(b.chunkIndex) &&
        !this.crossedBridges.has(b.chunkIndex) &&
        x > b.endX
      ) {
        this.crossedBridges.add(b.chunkIndex);
        callbacks?.onBridgeCrossed?.(b);
      }
    }

    // Destructible collisions
    let shatteredNow = 0;
    let lastShatterX = x;
    let lastShatterY = y;
    for (let idx = curChunk - 1; idx <= curChunk + 1; idx++) {
      const chunk = this.chunks.get(idx);
      if (!chunk) continue;
      for (const prop of chunk.destructibles) {
        if (prop.hit) continue;
        if (Math.abs(x - prop.x) < 1.85 && Math.abs(y - prop.y) < 1.65) {
          prop.hit = true;
          prop.mesh.visible = false;
          shatteredNow++;
          lastShatterX = prop.x;
          lastShatterY = prop.y;
          for (let p = 0; p < 8; p++) {
            particles.spawnDust(
              prop.x,
              prop.y + 0.25,
              (Math.random() - 0.5) * 0.8,
              vx * 0.45 + (Math.random() - 0.3) * 4.5,
              2.2 + Math.random() * 3.5,
              0.85
            );
          }
        }
      }
    }
    if (shatteredNow > 0 && onPropShatter) {
      onPropShatter(shatteredNow, lastShatterX, lastShatterY);
    }
  }

  public checkRivalShatter(
    x: number,
    y: number,
    vx: number,
    laneZ: number,
    particles: ParticleSystem
  ): number {
    if (Math.abs(laneZ) > 1.15) return 0; // Only cars near lane center shatter central crates
    const curChunk = Math.floor(x / PROP_CHUNK_WIDTH);
    let shatteredNow = 0;
    for (let idx = curChunk - 1; idx <= curChunk + 1; idx++) {
      const chunk = this.chunks.get(idx);
      if (!chunk) continue;
      for (const prop of chunk.destructibles) {
        if (prop.hit) continue;
        if (Math.abs(x - prop.x) < 1.85 && Math.abs(y - prop.y) < 1.65) {
          prop.hit = true;
          prop.mesh.visible = false;
          shatteredNow++;
          for (let p = 0; p < 5; p++) {
            particles.spawnDust(
              prop.x,
              prop.y + 0.25,
              laneZ + (Math.random() - 0.5) * 0.7,
              vx * 0.42 + (Math.random() - 0.3) * 4.0,
              2.0 + Math.random() * 3.0,
              0.8,
              false
            );
          }
        }
      }
    }
    return shatteredNow;
  }

  public dispose(): void {
    this.reset();
    if (this.finishArchGroup) {
      this.root.remove(this.finishArchGroup);
      this.finishArchGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
        }
      });
      this.finishArchGroup = null;
    }
    this.bridgeMat.dispose();
    this.towerMat.dispose();
    this.cableMat.dispose();
    this.crateMat.dispose();
    this.barrelMat.dispose();
    this.accentMat.dispose();
    this.pitStopMat.dispose();
    this.finishMat.dispose();
    this.crystalMat.dispose();
  }
}
