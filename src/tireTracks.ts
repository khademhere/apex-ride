import * as THREE from 'three';
import { BiomeId, GraphicsPreset } from './types';
import { VehiclePhysics } from './physics';
import { roadSurfaceY, terrainSlopeAt } from './terrain';

const MAX_TRACK_STAMPS = 800;
const HIGH_TRACK_STAMPS = 400;
const STAMP_MIN_DIST = 0.28;
const NORMAL_OFFSET = 0.024;

const _dummy = new THREE.Object3D();
const _col = new THREE.Color();

export interface TrackStampPlacement {
  x: number;
  y: number;
  z: number;
  rotZ: number;
}

export function computeTrackStampPlacement(
  worldX: number,
  z: number,
  roadY: number,
  slope: number
): TrackStampPlacement {
  const invNorm = 1 / Math.sqrt(slope * slope + 1);
  const nx = -slope * invNorm;
  const ny = invNorm;
  return {
    x: worldX + nx * NORMAL_OFFSET,
    y: roadY + ny * NORMAL_OFFSET,
    z,
    rotZ: Math.atan(slope),
  };
}

interface BiomeTrackStyle {
  albedo: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture | null;
  roughness: number;
  metalness: number;
  baseColor: THREE.Color;
  slipColor: THREE.Color;
  emissiveColor: THREE.Color;
  emissiveIntensity: number;
}

export class TireTrackSystem {
  public readonly root = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly styles = new Map<BiomeId, BiomeTrackStyle>();
  private readonly anisotropy: number;

  private activeLimit = MAX_TRACK_STAMPS;
  private cursor = 0;
  private activeCount = 0;
  private lastStampXBySlot = new Map<number, number>();
  private biomeId: BiomeId = 'alpine';

  constructor(renderer: THREE.WebGLRenderer, isSoftwareGl: boolean, initialBiome: BiomeId) {
    this.anisotropy = isSoftwareGl ? 1 : renderer.capabilities.getMaxAnisotropy();
    this.biomeId = initialBiome;

    // 0.52m length x 0.44m width plane in XZ (normal +Y)
    const geo = new THREE.PlaneGeometry(0.52, 0.44);
    geo.rotateX(-Math.PI / 2);

    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      roughness: 0.48,
      metalness: 0.06,
      envMapIntensity: 0.9,
    });

    this.mesh = new THREE.InstancedMesh(geo, this.material, MAX_TRACK_STAMPS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;

    // Pre-initialize all instance matrices & colors (zero GC in loop)
    _col.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_TRACK_STAMPS; i++) {
      _dummy.position.set(0, -9999, 0);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(0.001, 0.001, 0.001);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      this.mesh.setColorAt(i, _col);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    this.root.add(this.mesh);
    this.setBiome(initialBiome);
  }

  private getStyle(biomeId: BiomeId): BiomeTrackStyle {
    const existing = this.styles.get(biomeId);
    if (existing) return existing;

    const S = 256;
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d')!;

    let emCanvas: HTMLCanvasElement | null = null;
    let eCtx: CanvasRenderingContext2D | null = null;
    if (biomeId === 'volcanic' || biomeId === 'cyber-canyon') {
      emCanvas = document.createElement('canvas');
      emCanvas.width = S;
      emCanvas.height = S;
      eCtx = emCanvas.getContext('2d')!;
      eCtx.fillStyle = '#000000';
      eCtx.fillRect(0, 0, S, S);
    }

    ctx.clearRect(0, 0, S, S);

    // Rich tire rut base footprint
    const bgGrad = ctx.createLinearGradient(0, 0, 0, S);
    if (biomeId === 'alpine') {
      bgGrad.addColorStop(0.0, 'rgba(30, 18, 10, 0.0)');
      bgGrad.addColorStop(0.14, 'rgba(34, 21, 12, 0.84)');
      bgGrad.addColorStop(0.5, 'rgba(20, 12, 7, 0.94)');
      bgGrad.addColorStop(0.86, 'rgba(34, 21, 12, 0.84)');
      bgGrad.addColorStop(1.0, 'rgba(30, 18, 10, 0.0)');
    } else if (biomeId === 'volcanic') {
      bgGrad.addColorStop(0.0, 'rgba(10, 8, 9, 0.0)');
      bgGrad.addColorStop(0.14, 'rgba(14, 11, 13, 0.86)');
      bgGrad.addColorStop(0.5, 'rgba(6, 5, 6, 0.95)');
      bgGrad.addColorStop(0.86, 'rgba(14, 11, 13, 0.86)');
      bgGrad.addColorStop(1.0, 'rgba(10, 8, 9, 0.0)');
    } else if (biomeId === 'cyber-canyon') {
      bgGrad.addColorStop(0.0, 'rgba(142, 62, 40, 0.0)');
      bgGrad.addColorStop(0.14, 'rgba(165, 86, 62, 0.78)');
      bgGrad.addColorStop(0.32, 'rgba(20, 18, 36, 0.92)');
      bgGrad.addColorStop(0.68, 'rgba(20, 18, 36, 0.92)');
      bgGrad.addColorStop(0.86, 'rgba(165, 86, 62, 0.78)');
      bgGrad.addColorStop(1.0, 'rgba(142, 62, 40, 0.0)');
    } else if (biomeId === 'monsoon') {
      bgGrad.addColorStop(0.0, 'rgba(26, 38, 28, 0.0)');
      bgGrad.addColorStop(0.14, 'rgba(28, 42, 30, 0.88)');
      bgGrad.addColorStop(0.5, 'rgba(12, 20, 14, 0.96)');
      bgGrad.addColorStop(0.86, 'rgba(28, 42, 30, 0.88)');
      bgGrad.addColorStop(1.0, 'rgba(26, 38, 28, 0.0)');
    } else {
      bgGrad.addColorStop(0.0, 'rgba(95, 145, 190, 0.0)');
      bgGrad.addColorStop(0.14, 'rgba(175, 218, 250, 0.72)');
      bgGrad.addColorStop(0.32, 'rgba(58, 104, 152, 0.92)');
      bgGrad.addColorStop(0.68, 'rgba(58, 104, 152, 0.92)');
      bgGrad.addColorStop(0.86, 'rgba(175, 218, 250, 0.72)');
      bgGrad.addColorStop(1.0, 'rgba(95, 145, 190, 0.0)');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(4, 0, S - 8, S);

    // Knobby chevron tire lug imprints along X (u) across Z (v)
    const rows = 5;
    for (let r = 0; r < rows; r++) {
      const cx = (r + 0.5) * (S / rows);
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(cx, S * 0.5 + side * (S * 0.21));
        ctx.rotate(side * 0.42);
        if (biomeId === 'alpine') {
          ctx.fillStyle = 'rgba(10, 6, 3, 0.92)';
          ctx.fillRect(-17, -26, 30, 52);
          ctx.fillStyle = 'rgba(98, 68, 44, 0.55)';
          ctx.fillRect(11, -26, 6, 52);
        } else if (biomeId === 'volcanic') {
          ctx.fillStyle = 'rgba(3, 2, 4, 0.95)';
          ctx.fillRect(-17, -26, 30, 52);
          ctx.fillStyle = 'rgba(72, 62, 64, 0.48)';
          ctx.fillRect(11, -26, 6, 52);
          if (eCtx && r % 2 === 0) {
            eCtx.save();
            eCtx.translate(cx, S * 0.5 + side * (S * 0.21));
            eCtx.rotate(side * 0.42);
            eCtx.fillStyle = 'rgba(255, 96, 20, 0.9)';
            eCtx.fillRect(-6, -12, 7, 22);
            eCtx.restore();
          }
        } else if (biomeId === 'cyber-canyon') {
          ctx.fillStyle = 'rgba(14, 12, 26, 0.94)';
          ctx.fillRect(-17, -26, 30, 52);
          ctx.fillStyle = 'rgba(196, 98, 62, 0.65)';
          ctx.fillRect(11, -26, 6, 52);
          if (eCtx && r % 2 === 0) {
            eCtx.save();
            eCtx.translate(cx, S * 0.5 + side * (S * 0.21));
            eCtx.rotate(side * 0.42);
            eCtx.fillStyle = 'rgba(165, 102, 139, 0.6)';
            eCtx.fillRect(-4, -14, 5, 24);
            eCtx.restore();
          }
        } else if (biomeId === 'monsoon') {
          ctx.fillStyle = 'rgba(8, 14, 10, 0.95)';
          ctx.fillRect(-17, -26, 30, 52);
          ctx.fillStyle = 'rgba(64, 118, 86, 0.62)';
          ctx.fillRect(11, -26, 6, 52);
        } else {
          ctx.fillStyle = 'rgba(38, 82, 128, 0.92)';
          ctx.fillRect(-17, -26, 30, 52);
          ctx.fillStyle = 'rgba(235, 248, 255, 0.85)';
          ctx.fillRect(11, -26, 6, 52);
        }
        ctx.restore();
      }
    }

    // Center tread rib line
    ctx.fillStyle =
      biomeId === 'aurora'
        ? 'rgba(225, 244, 255, 0.65)'
        : biomeId === 'cyber-canyon'
          ? 'rgba(165, 102, 139, 0.45)'
          : 'rgba(12, 8, 5, 0.72)';
    ctx.fillRect(4, S * 0.46, S - 8, S * 0.08);

    const albedo = new THREE.CanvasTexture(canvas);
    albedo.colorSpace = THREE.SRGBColorSpace;
    albedo.anisotropy = this.anisotropy;
    albedo.wrapS = THREE.ClampToEdgeWrapping;
    albedo.wrapT = THREE.ClampToEdgeWrapping;

    let emissiveMap: THREE.CanvasTexture | null = null;
    if (emCanvas) {
      emissiveMap = new THREE.CanvasTexture(emCanvas);
      emissiveMap.colorSpace = THREE.SRGBColorSpace;
      emissiveMap.anisotropy = this.anisotropy;
    }

    const style: BiomeTrackStyle =
      biomeId === 'alpine'
        ? {
            albedo,
            emissiveMap: null,
            roughness: 0.42,
            metalness: 0.06,
            baseColor: new THREE.Color(0xffffff),
            slipColor: new THREE.Color(0x9e7d64),
            emissiveColor: new THREE.Color(0x000000),
            emissiveIntensity: 0.0,
          }
        : biomeId === 'volcanic'
          ? {
              albedo,
              emissiveMap,
              roughness: 0.78,
              metalness: 0.12,
              baseColor: new THREE.Color(0xffffff),
              slipColor: new THREE.Color(0xff9a62),
              emissiveColor: new THREE.Color(0xff4d0a),
              emissiveIntensity: 0.65,
            }
          : biomeId === 'cyber-canyon'
            ? {
                albedo,
                emissiveMap,
                roughness: 0.34,
                metalness: 0.24,
                baseColor: new THREE.Color(0xffffff),
                slipColor: new THREE.Color(0xf2d7ee),
                emissiveColor: new THREE.Color(0xa5668b),
                emissiveIntensity: 0.38,
              }
            : biomeId === 'monsoon'
              ? {
                  albedo,
                  emissiveMap: null,
                  roughness: 0.2,
                  metalness: 0.14,
                  baseColor: new THREE.Color(0xffffff),
                  slipColor: new THREE.Color(0x5a7f68),
                  emissiveColor: new THREE.Color(0x000000),
                  emissiveIntensity: 0.0,
                }
              : {
                  albedo,
                  emissiveMap: null,
                  roughness: 0.36,
                  metalness: 0.06,
                  baseColor: new THREE.Color(0xffffff),
                  slipColor: new THREE.Color(0x9ec8ed),
                  emissiveColor: new THREE.Color(0x000000),
                  emissiveIntensity: 0.0,
                };

    this.styles.set(biomeId, style);
    return style;
  }

  public setPreset(preset: GraphicsPreset): void {
    const targetLimit = preset === 'high' ? HIGH_TRACK_STAMPS : MAX_TRACK_STAMPS;
    if (targetLimit === this.activeLimit) return;
    this.activeLimit = targetLimit;
    if (this.cursor >= this.activeLimit) {
      this.cursor = 0;
    }
    if (this.activeCount > this.activeLimit) {
      this.activeCount = this.activeLimit;
    }
    // Hide any extra slots above activeLimit
    for (let i = this.activeLimit; i < MAX_TRACK_STAMPS; i++) {
      _dummy.position.set(0, -9999, 0);
      _dummy.scale.set(0.001, 0.001, 0.001);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public setBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    const st = this.getStyle(biomeId);
    this.material.map = st.albedo;
    this.material.emissiveMap = st.emissiveMap;
    this.material.emissive.copy(st.emissiveColor);
    this.material.emissiveIntensity = st.emissiveIntensity;
    this.material.roughness = st.roughness;
    this.material.metalness = st.metalness;
    this.material.needsUpdate = true;
    this.reset();
  }

  public reset(): void {
    this.cursor = 0;
    this.activeCount = 0;
    this.lastStampXBySlot.clear();
    _col.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_TRACK_STAMPS; i++) {
      _dummy.position.set(0, -9999, 0);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(0.001, 0.001, 0.001);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      this.mesh.setColorAt(i, _col);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public update(physics: VehiclePhysics, carSlot = 0, laneZ = 0): void {
    const trackHalf = physics.spec.chassisWidth * 0.48;
    const style = this.getStyle(this.biomeId);
    let dirty = false;

    for (let i = 0; i < physics.wheels.length; i++) {
      const w = physics.wheels[i];
      if (!w.grounded) continue;

      const slotKey = carSlot * 4 + i;
      const prevX = this.lastStampXBySlot.get(slotKey);
      if (prevX !== undefined && Math.abs(w.worldX - prevX) < STAMP_MIN_DIST) {
        continue;
      }
      this.lastStampXBySlot.set(slotKey, w.worldX);

      const slope = terrainSlopeAt(w.worldX);
      const slipT = Math.max(0, Math.min(1, w.slipRatio));
      const scaleX = 1 + slipT * 0.25;
      const scaleZ = 1 + slipT * 0.34;

      if (this.biomeId === 'volcanic') {
        _col.copy(style.baseColor).lerp(style.slipColor, Math.max(0, (slipT - 0.25) / 0.75));
      } else {
        _col.copy(style.baseColor).lerp(style.slipColor, slipT);
      }

      for (const side of [-1, 1]) {
        const zLane = laneZ + side * trackHalf;
        const roadY = roadSurfaceY(w.worldX, zLane);
        const place = computeTrackStampPlacement(w.worldX, zLane, roadY, slope);

        const idx = this.cursor;
        this.cursor = (this.cursor + 1) % this.activeLimit;
        if (this.activeCount < this.activeLimit) this.activeCount++;

        _dummy.position.set(place.x, place.y, place.z);
        _dummy.rotation.set(0, 0, place.rotZ);
        _dummy.scale.set(scaleX, 1, scaleZ);
        _dummy.updateMatrix();

        this.mesh.setMatrixAt(idx, _dummy.matrix);
        this.mesh.setColorAt(idx, _col);
        dirty = true;
      }
    }

    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    for (const st of this.styles.values()) {
      st.albedo.dispose();
      st.emissiveMap?.dispose();
    }
    this.styles.clear();
  }
}
