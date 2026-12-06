import * as THREE from 'three';
import { VEHICLES, VehicleId, VehicleLivery, VehicleSpec, normalizeVehicleId } from './types';
import {
  DEFAULT_LIVERIES,
  HEADLIGHT_TINT_SPECS,
  PAINT_FINISH_SPECS,
  RIM_FINISH_SPECS,
} from './liveries';
import { SharedVehicleTextures } from './textures';
import { VehiclePhysics } from './physics';
import { terrainHeightAt, terrainSlopeAt } from './terrain';
import {
  SharedWearUniforms,
  attachWearToMaterial,
  createWearSplatterTexture,
  getWearProfileForBiome,
} from './vehicleWear';
import { BiomeId } from './types';
import {
  DriverRigHandle,
  MudflapHandle,
  buildMechanicalSubassemblies,
} from './vehicleRig';

export interface VehicleRigOptions {
  isGhost?: boolean;
  disableSpotLight?: boolean;
}

interface WheelVisualPair {
  localX: number;
  localY: number;
  radius: number;
  hubGroupLeft: THREE.Group;
  hubGroupRight: THREE.Group;
  spinGroupLeft: THREE.Group;
  spinGroupRight: THREE.Group;
  springLeft: THREE.Mesh;
  springRight: THREE.Mesh;
  damperTopLeft: THREE.Mesh;
  damperTopRight: THREE.Mesh;
  damperRodLeft: THREE.Mesh;
  damperRodRight: THREE.Mesh;
  armLeft: THREE.Mesh;
  armRight: THREE.Mesh;
  upperArmLeft: THREE.Mesh;
  upperArmRight: THREE.Mesh;
  reservoirLeft: THREE.Mesh;
  reservoirRight: THREE.Mesh;
  upperMountLocal: THREE.Vector3;
  armPivotLocal: THREE.Vector3;
  upperArmPivotLocal: THREE.Vector3;
}

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _colCool = new THREE.Color(0x3a1004);
const _colHot = new THREE.Color(0xff4500);

export class VehicleRig {
  public readonly root = new THREE.Group();
  public readonly chassisGroup = new THREE.Group();
  public readonly suspensionGroup = new THREE.Group();
  public readonly contactShadow: THREE.Mesh;
  public readonly headlightSpot: THREE.SpotLight;
  public readonly headlightTarget = new THREE.Object3D();
  public readonly underglowLight: THREE.PointLight;
  public readonly underglowQuad: THREE.Mesh;

  private readonly textures: SharedVehicleTextures;
  private readonly beamAlphaTex: THREE.CanvasTexture;
  private readonly underglowTex: THREE.CanvasTexture;
  private readonly underglowQuadMat: THREE.MeshBasicMaterial;
  private wheelPairs: WheelVisualPair[] = [];
  private paintMat: THREE.MeshPhysicalMaterial | null = null;
  private rimMat: THREE.MeshStandardMaterial | null = null;
  private neonRimMat: THREE.MeshStandardMaterial | null = null;
  private neonRimRings: THREE.Mesh[] = [];
  private turboHeatMat: THREE.MeshStandardMaterial | null = null;
  private taillightMat!: THREE.MeshStandardMaterial;
  private headlightLedMat!: THREE.MeshStandardMaterial;
  private brakeRotorGlowMat!: THREE.MeshStandardMaterial;
  private rotorHeat = 0;
  private turboHeat = 0;
  private underglowEnabled = false;
  private isHologram = false;
  private isGhostRig = false;
  private spotLightDisabled = false;
  private laneZ = 0;
  private fadeOpacity = 1;
  private prevVx = 0;
  private prevVy = 0;
  private driverRig: DriverRigHandle | null = null;
  private mudflapHandle: MudflapHandle | null = null;
  private simTimeAccum = 0;
  private currentLivery: VehicleLivery | null = null;
  private baseClearcoat = 1.0;
  private baseClearcoatRoughness = 0.08;
  private readonly wearTex: THREE.CanvasTexture;
  private readonly wearUniforms: SharedWearUniforms;
  private beamMeshes: THREE.Mesh[] = [];
  private exhaustTips: THREE.Vector3[] = [];
  private spec: VehicleSpec;

  private readonly springBaseLen = 0.65;

  constructor(
    textures: SharedVehicleTextures,
    initialVehicle: VehicleId,
    options: VehicleRigOptions = {}
  ) {
    this.textures = textures;
    this.isGhostRig = Boolean(options.isGhost);
    this.spotLightDisabled = Boolean(options.disableSpotLight);
    const vid = normalizeVehicleId(initialVehicle);
    this.spec = VEHICLES[vid];

    this.root.add(this.chassisGroup);
    this.root.add(this.suspensionGroup);

    // Soft radial contact shadow beneath vehicle
    const shadowGeo = new THREE.PlaneGeometry(5.6, 3.2);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.textures.contactShadow,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.root.add(this.contactShadow);

    // Underglow radial ground decal + dynamic PointLight
    const ugCanvas = document.createElement('canvas');
    ugCanvas.width = 128;
    ugCanvas.height = 128;
    const uCtx = ugCanvas.getContext('2d')!;
    const uGrad = uCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
    uGrad.addColorStop(0.0, 'rgba(255,255,255,0.92)');
    uGrad.addColorStop(0.45, 'rgba(255,255,255,0.45)');
    uGrad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    uCtx.fillStyle = uGrad;
    uCtx.fillRect(0, 0, 128, 128);
    this.underglowTex = new THREE.CanvasTexture(ugCanvas);

    const ugGeo = new THREE.PlaneGeometry(5.4, 3.3);
    ugGeo.rotateX(-Math.PI / 2);
    this.underglowQuadMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      map: this.underglowTex,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.underglowQuad = new THREE.Mesh(ugGeo, this.underglowQuadMat);
    this.underglowQuad.visible = false;
    this.root.add(this.underglowQuad);

    this.underglowLight = new THREE.PointLight(0x22d3ee, 0, 7.5, 1.5);
    this.underglowLight.visible = false;
    this.root.add(this.underglowLight);

    // Precompute volumetric beam alpha texture once
    const beamCanvas = document.createElement('canvas');
    beamCanvas.width = 64;
    beamCanvas.height = 128;
    const bCtx = beamCanvas.getContext('2d')!;
    const bGrad = bCtx.createLinearGradient(0, 0, 0, 128);
    bGrad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
    bGrad.addColorStop(0.55, 'rgba(255,255,255,0.22)');
    bGrad.addColorStop(1.0, 'rgba(255,255,255,0.75)');
    bCtx.fillStyle = bGrad;
    bCtx.fillRect(0, 0, 64, 128);
    this.beamAlphaTex = new THREE.CanvasTexture(beamCanvas);

    // Dynamic headlight SpotLight attached to chassis
    this.headlightSpot = new THREE.SpotLight(0xfff1d6, 18, 42, Math.PI / 5.5, 0.55, 1.35);
    this.headlightSpot.castShadow = false;
    this.chassisGroup.add(this.headlightSpot);
    this.chassisGroup.add(this.headlightTarget);
    this.headlightSpot.target = this.headlightTarget;

    this.wearTex = createWearSplatterTexture();
    this.wearUniforms = {
      uWearLevel: { value: 0 },
      uWetnessLevel: { value: 0 },
      uWearColor: { value: new THREE.Color('#594734') },
      uWearFrost: { value: 0 },
      uWearMap: { value: this.wearTex },
    };

    this.buildVehicle(vid);
  }

  public setLaneZ(z: number): void {
    this.laneZ = z;
  }

  public getLaneZ(): number {
    return this.laneZ;
  }

  public setSpotLightEnabled(enabled: boolean): void {
    this.spotLightDisabled = !enabled;
    if (!enabled) {
      this.headlightSpot.visible = false;
      this.headlightSpot.intensity = 0;
    } else if (!this.isHologram) {
      this.headlightSpot.visible = true;
    }
  }

  public setFadeOpacity(alpha: number): void {
    const clamped = Math.max(0.05, Math.min(1, alpha));
    if (Math.abs(clamped - this.fadeOpacity) < 0.01) return;
    this.fadeOpacity = clamped;
    const isFaded = clamped < 0.99;
    const applyGroup = (grp: THREE.Group) => {
      grp.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          if (this.beamMeshes.includes(m)) return;
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) {
            if (!mat) continue;
            mat.transparent = isFaded;
            mat.opacity = clamped;
          }
        }
      });
    };
    applyGroup(this.chassisGroup);
    applyGroup(this.suspensionGroup);
  }

  public setVehicle(vehicleId: VehicleId): void {
    const vid = normalizeVehicleId(vehicleId);
    this.spec = VEHICLES[vid];
    this.buildVehicle(vid);
    if (this.currentLivery) {
      this.applyLivery(this.currentLivery);
    } else {
      this.applyLivery(DEFAULT_LIVERIES[vid]);
    }
  }

  public setTurboHeat(heat: number): void {
    this.turboHeat = Math.max(0, Math.min(1, heat));
    if (this.turboHeatMat && !this.isHologram) {
      this.turboHeatMat.emissive.lerpColors(_colCool, _colHot, this.turboHeat);
      this.turboHeatMat.emissiveIntensity = this.turboHeat * 2.8;
    }
  }

  public applyLivery(livery: VehicleLivery): void {
    this.currentLivery = { ...livery };
    if (this.isHologram) return;

    const finish = PAINT_FINISH_SPECS[livery.paintFinish] ?? PAINT_FINISH_SPECS['gloss-clearcoat'];
    if (this.paintMat) {
      this.paintMat.color.set(livery.bodyColor);
      this.paintMat.metalness = finish.metalness;
      this.paintMat.roughness = finish.roughness;
      this.paintMat.clearcoat = finish.clearcoat;
      this.paintMat.clearcoatRoughness = finish.clearcoatRoughness;
      this.baseClearcoat = finish.clearcoat;
      this.baseClearcoatRoughness = finish.clearcoatRoughness;
      if (finish.useCarbonPattern) {
        this.paintMat.map = this.textures.carbonAlbedo;
        this.paintMat.normalMap = this.textures.carbonNormal;
        this.paintMat.roughnessMap = this.textures.carbonRoughness;
      } else {
        this.paintMat.map = null;
        this.paintMat.normalMap = null;
        this.paintMat.roughnessMap = null;
      }
      this.paintMat.needsUpdate = true;
    }

    const rim = RIM_FINISH_SPECS[livery.rimFinish] ?? RIM_FINISH_SPECS['brushed-alloy'];
    if (this.rimMat) {
      this.rimMat.color.set(rim.color);
      this.rimMat.metalness = rim.metalness;
      this.rimMat.roughness = rim.roughness;
      this.rimMat.needsUpdate = true;
    }

    if (this.neonRimMat) {
      const neonColor = livery.underglowColor || '#22d3ee';
      this.neonRimMat.color.set(neonColor);
      this.neonRimMat.emissive.set(neonColor);
      this.neonRimMat.emissiveIntensity = rim.neonLip ? 2.4 : 0;
    }
    for (const ring of this.neonRimRings) {
      ring.visible = rim.neonLip;
    }

    const hlSpec = HEADLIGHT_TINT_SPECS[livery.headlightTint] ?? HEADLIGHT_TINT_SPECS['rally-amber'];
    this.headlightSpot.color.set(hlSpec.beamHex);
    if (this.headlightLedMat) {
      this.headlightLedMat.color.set(hlSpec.hex);
      this.headlightLedMat.emissive.set(hlSpec.hex);
    }
    for (const beam of this.beamMeshes) {
      (beam.material as THREE.MeshBasicMaterial).color.set(hlSpec.beamHex);
    }

    this.underglowEnabled = livery.underglowEnabled;
    this.underglowLight.color.set(livery.underglowColor);
    this.underglowQuadMat.color.set(livery.underglowColor);
    this.underglowLight.visible = this.underglowEnabled;
    this.underglowQuad.visible = this.underglowEnabled;
    if (!this.underglowEnabled) {
      this.underglowLight.intensity = 0;
    }
  }

  public applyHologramMaterial(holoMat: THREE.Material): void {
    this.isHologram = true;
    this.headlightSpot.visible = false;
    this.headlightSpot.intensity = 0;
    this.contactShadow.visible = false;
    this.underglowEnabled = false;
    this.underglowLight.visible = false;
    this.underglowLight.intensity = 0;
    this.underglowQuad.visible = false;
    for (const beam of this.beamMeshes) {
      beam.visible = false;
    }
    for (const ring of this.neonRimRings) {
      ring.visible = false;
    }

    const disposed = new Set<THREE.Material>();
    const swapGroup = (grp: THREE.Group) => {
      grp.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          if (!this.beamMeshes.includes(m)) {
            m.castShadow = false;
            m.receiveShadow = false;
            const prev = m.material;
            if (Array.isArray(prev)) {
              for (const p of prev) {
                if (p && p !== holoMat && !disposed.has(p)) {
                  disposed.add(p);
                  p.dispose();
                }
              }
            } else if (prev && prev !== holoMat && !disposed.has(prev)) {
              disposed.add(prev);
              prev.dispose();
            }
            m.material = holoMat;
          }
        }
      });
    };

    swapGroup(this.chassisGroup);
    swapGroup(this.suspensionGroup);
  }

  public setWearState(wearLevel: number, wetnessLevel: number, biomeId: BiomeId): void {
    if (this.isHologram) return;
    const w = Math.max(0, Math.min(1, wearLevel));
    const wet = Math.max(0, Math.min(1, wetnessLevel));
    const profile = getWearProfileForBiome(biomeId);
    this.wearUniforms.uWearLevel.value = w;
    this.wearUniforms.uWetnessLevel.value = wet;
    this.wearUniforms.uWearColor.value.set(profile.colorHex);
    this.wearUniforms.uWearFrost.value = profile.kind === 'frost' ? 1.0 : 0.0;

    if (this.paintMat) {
      this.paintMat.clearcoat = Math.min(1.0, this.baseClearcoat + wet * 0.45);
      this.paintMat.clearcoatRoughness = Math.max(
        0.03,
        this.baseClearcoatRoughness * (1 - wet * 0.65)
      );
      this.paintMat.envMapIntensity = 1.0 + wet * 1.15;
    }
  }

  public dispose(): void {
    this.clearChassis();
    this.contactShadow.geometry.dispose();
    (this.contactShadow.material as THREE.Material).dispose();
    this.underglowQuad.geometry.dispose();
    this.underglowQuadMat.dispose();
    this.underglowTex.dispose();
    this.beamAlphaTex.dispose();
    this.wearTex.dispose();
  }

  public setNightBeamStrength(nightStrength: boolean | number): void {
    if (this.isHologram) return;
    const s =
      typeof nightStrength === 'boolean'
        ? nightStrength
          ? 1
          : 0
        : Math.max(0, Math.min(1, nightStrength));
    if (this.spotLightDisabled) {
      this.headlightSpot.visible = false;
      this.headlightSpot.intensity = 0;
    } else {
      this.headlightSpot.visible = true;
      this.headlightSpot.intensity = 2.6 + s * 22.0;
    }
    for (const beam of this.beamMeshes) {
      const mat = beam.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.015 + s * 0.065;
    }
    if (this.headlightLedMat) {
      this.headlightLedMat.emissiveIntensity = 1.2 + s * 2.8;
    }
  }

  public getExhaustWorldPositions(out: THREE.Vector3[]): void {
    out.length = 0;
    for (const tip of this.exhaustTips) {
      const v = tip.clone();
      this.chassisGroup.localToWorld(v);
      out.push(v);
    }
  }

  private clearChassis(): void {
    const keep = new Set<THREE.Object3D>([this.headlightSpot, this.headlightTarget]);
    const disposedMats = new Set<THREE.Material>();
    const disposeGroupChildren = (grp: THREE.Group, skipKeep: boolean) => {
      for (let i = grp.children.length - 1; i >= 0; i--) {
        const child = grp.children[i];
        if (skipKeep && keep.has(child)) continue;
        grp.remove(child);
        child.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            m.geometry.dispose();
            const mat = m.material;
            if (Array.isArray(mat)) {
              for (const mm of mat) {
                if (mm && !disposedMats.has(mm)) {
                  disposedMats.add(mm);
                  mm.dispose();
                }
              }
            } else if (mat && !disposedMats.has(mat)) {
              disposedMats.add(mat);
              mat.dispose();
            }
          }
        });
      }
    };
    disposeGroupChildren(this.chassisGroup, true);
    disposeGroupChildren(this.suspensionGroup, false);

    this.wheelPairs = [];
    this.beamMeshes = [];
    this.exhaustTips = [];
    this.neonRimRings = [];
    this.paintMat = null;
    this.rimMat = null;
    this.neonRimMat = null;
    this.turboHeatMat = null;
    this.driverRig = null;
    this.mudflapHandle = null;
  }

  private buildVehicle(vehicleId: VehicleId): void {
    this.clearChassis();
    const spec = VEHICLES[vehicleId];
    const trackHalf = spec.chassisWidth * 0.48;

    const paintMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(spec.paintColor),
      metalness: 0.42,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    attachWearToMaterial(paintMat, this.wearUniforms, { wearScale: 1.0 });
    this.paintMat = paintMat;

    const accentMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(spec.accentColor),
      metalness: 0.25,
      roughness: 0.35,
      clearcoat: 0.75,
    });
    attachWearToMaterial(accentMat, this.wearUniforms, { wearScale: 0.95 });

    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.carbonAlbedo,
      normalMap: this.textures.carbonNormal,
      roughnessMap: this.textures.carbonRoughness,
      metalness: 0.18,
      roughness: 0.42,
    });
    attachWearToMaterial(carbonMat, this.wearUniforms, { wearScale: 0.85 });

    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x262b33,
      roughnessMap: this.textures.brushedMetalRoughness,
      metalness: 0.82,
      roughness: 0.4,
    });

    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.96,
      roughness: 0.12,
    });

    const springMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.caliperColor),
      metalness: 0.55,
      roughness: 0.25,
    });

    const damperBodyMat = new THREE.MeshStandardMaterial({
      color: 0xd9a13b,
      roughnessMap: this.textures.brushedMetalRoughness,
      metalness: 0.9,
      roughness: 0.22,
    });

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x101c2b,
      metalness: 0.15,
      roughness: 0.06,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.76,
    });

    const headlightLedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff3d1,
      emissiveIntensity: 3.2,
      roughness: 0.15,
    });
    this.headlightLedMat = headlightLedMat;

    this.taillightMat = new THREE.MeshStandardMaterial({
      color: 0x7f1d1d,
      emissive: 0xff1e1e,
      emissiveIntensity: 0.7,
      roughness: 0.2,
    });

    this.brakeRotorGlowMat = new THREE.MeshStandardMaterial({
      color: 0x7a808a,
      emissive: 0xff4500,
      emissiveIntensity: 0.0,
      metalness: 0.85,
      roughness: 0.35,
    });

    this.turboHeatMat = new THREE.MeshStandardMaterial({
      color: 0x52525b,
      emissive: 0xff4500,
      emissiveIntensity: 0.0,
      metalness: 0.88,
      roughness: 0.28,
    });

    if (vehicleId === 'baja-truck') {
      this.buildTrophyTruckBody(paintMat, accentMat, carbonMat, steelMat, glassMat, headlightLedMat);
    } else if (vehicleId === 'rally-buggy') {
      this.buildRallyBuggyBody(paintMat, accentMat, carbonMat, steelMat, glassMat, headlightLedMat);
    } else if (vehicleId === 'armored-6x6') {
      this.buildArmoredCrawlerBody(paintMat, accentMat, carbonMat, steelMat, glassMat, headlightLedMat);
    } else if (vehicleId === 'cyber-rover') {
      this.buildCyberRoverBody(paintMat, accentMat, carbonMat, steelMat, glassMat, headlightLedMat);
    } else {
      this.buildSandRailBody(paintMat, accentMat, carbonMat, steelMat, chromeMat, glassMat, headlightLedMat);
    }

    // Build all wheel + live coilover suspension assemblies
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.textures.tireAlbedo,
      normalMap: this.textures.tireNormal,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughness: 0.86,
      metalness: 0.04,
    });
    attachWearToMaterial(tireMat, this.wearUniforms, { isTire: true, wearScale: 1.2 });
    const sidewallMat = new THREE.MeshStandardMaterial({
      color: 0x191c20,
      roughness: 0.88,
      metalness: 0.05,
    });
    attachWearToMaterial(sidewallMat, this.wearUniforms, { isTire: true, wearScale: 1.1 });
    const rimMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.rimColor),
      roughnessMap: this.textures.brushedMetalRoughness,
      metalness: 0.9,
      roughness: 0.24,
    });
    this.rimMat = rimMat;

    const neonRimMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x22d3ee,
      emissiveIntensity: 0,
      roughness: 0.2,
    });
    this.neonRimMat = neonRimMat;

    const caliperMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.caliperColor),
      metalness: 0.4,
      roughness: 0.3,
    });

    const springGeo = this.createHelixGeometry(0.068, this.springBaseLen, 6, 0.017);

    for (const ws of spec.wheels) {
      const pair = this.buildWheelAssemblyPair(
        ws.localX,
        ws.localY,
        ws.radius,
        ws.widthScale ?? 1.0,
        trackHalf,
        tireMat,
        sidewallMat,
        rimMat,
        neonRimMat,
        caliperMat,
        springGeo,
        springMat,
        damperBodyMat,
        chromeMat,
        steelMat
      );
      this.wheelPairs.push(pair);
    }

    // Mechanical sub-assemblies, fluttering mudflaps, and live 3D driver
    const mech = buildMechanicalSubassemblies(
      spec,
      this.chassisGroup,
      steelMat,
      chromeMat,
      accentMat,
      this.isGhostRig
    );
    this.driverRig = mech.driver;
    this.mudflapHandle = mech.mudflaps;

    // Headlight spot orientation (soft wide falloff, no harsh polygon edge)
    const frontX = spec.chassisLength * 0.48;
    this.headlightSpot.position.set(frontX, 0.36, 0);
    this.headlightSpot.penumbra = 0.92;
    this.headlightTarget.position.set(frontX + 12, -1.8, 0);

    const coneGeo = new THREE.ConeGeometry(1.9, 10.5, 20, 1, true);
    coneGeo.rotateZ(Math.PI / 2);
    coneGeo.translate(5.25, 0, 0);
    for (const zSide of [-0.52, 0.52]) {
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0xfff3cf,
        alphaMap: this.beamAlphaTex,
        transparent: true,
        opacity: 0.03,
        depthWrite: false,
        side: THREE.FrontSide,
        blending: THREE.AdditiveBlending,
      });
      const beam = new THREE.Mesh(coneGeo, beamMat);
      beam.position.set(frontX, 0.3, zSide);
      beam.rotation.z = -0.11;
      this.chassisGroup.add(beam);
      this.beamMeshes.push(beam);
    }
  }

  private buildTrophyTruckBody(
    paintMat: THREE.Material,
    accentMat: THREE.Material,
    carbonMat: THREE.Material,
    steelMat: THREE.Material,
    glassMat: THREE.Material,
    ledMat: THREE.Material
  ): void {
    // 1. Primary sculpted fiberglass trophy silhouette via beveled ExtrudeGeometry
    const profile = new THREE.Shape();
    profile.moveTo(-2.08, -0.12);
    profile.lineTo(-2.12, 0.45);
    profile.lineTo(-1.12, 0.48);
    profile.lineTo(-0.62, 1.06);
    profile.lineTo(0.44, 1.04);
    profile.lineTo(1.12, 0.54);
    profile.lineTo(2.05, 0.42);
    profile.lineTo(2.14, 0.04);
    profile.lineTo(1.88, -0.18);
    profile.lineTo(-1.95, -0.18);
    profile.closePath();

    const bodyGeo = new THREE.ExtrudeGeometry(profile, {
      depth: 1.54,
      bevelEnabled: true,
      bevelThickness: 0.1,
      bevelSize: 0.08,
      bevelSegments: 3,
    });
    bodyGeo.translate(0, 0, -0.77);
    const bodyMesh = new THREE.Mesh(bodyGeo, paintMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    this.chassisGroup.add(bodyMesh);

    // Lower skid plate & steel chassis rail
    const rail = new THREE.Mesh(new THREE.BoxGeometry(3.85, 0.24, 1.1), steelMat);
    rail.position.set(0, -0.22, 0);
    rail.castShadow = true;
    this.chassisGroup.add(rail);

    // Racing livery side stripe
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.14, 1.72), accentMat);
    stripe.position.set(0.05, 0.24, 0);
    this.chassisGroup.add(stripe);

    // Carbon fiber hood bulge & air intake scoop
    const hood = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.1, 1.08), carbonMat);
    hood.position.set(1.52, 0.51, 0);
    hood.rotation.z = -0.11;
    this.chassisGroup.add(hood);

    // Windshield & side windows
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.46, 1.38), glassMat);
    windshield.position.set(0.68, 0.78, 0);
    windshield.rotation.z = -0.68;
    this.chassisGroup.add(windshield);

    // Tubular rear roll cage
    for (const zSide of [-0.56, 0.56]) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.62, 1.0, zSide),
        new THREE.Vector3(-1.35, 0.85, zSide * 0.9),
        new THREE.Vector3(-1.95, 0.46, zSide * 0.85),
      ]);
      const bar = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.045, 8, false), steelMat);
      bar.castShadow = true;
      this.chassisGroup.add(bar);
    }

    // Mounted spare tire in rear bed
    const spareTire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.45, 0.34, 18),
      new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.88 })
    );
    spareTire.rotation.z = 0.55;
    spareTire.position.set(-1.38, 0.58, 0);
    spareTire.castShadow = true;
    this.chassisGroup.add(spareTire);

    // Front tubular bull bar + roof LED lightbar
    const bullBar = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.56, 10), steelMat);
    bullBar.rotation.x = Math.PI / 2;
    bullBar.position.set(2.2, 0.05, 0);
    this.chassisGroup.add(bullBar);

    const lightbarHousing = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 1.24), steelMat);
    lightbarHousing.position.set(0.32, 1.14, 0);
    const lightbarLens = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 1.14), ledMat);
    lightbarLens.position.set(0.39, 1.14, 0);
    this.chassisGroup.add(lightbarHousing, lightbarLens);

    // Headlights & Taillights
    for (const zSide of [-0.56, 0.56]) {
      const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.08, 12), ledMat);
      hl.rotation.z = Math.PI / 2;
      hl.position.set(2.14, 0.28, zSide);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.24), this.taillightMat);
      tl.position.set(-2.14, 0.3, zSide);
      this.chassisGroup.add(hl, tl);
    }

    // Dual Exhaust Tips
    for (const zSide of [-0.42, 0.42]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.35, 10), steelMat);
      pipe.rotation.z = Math.PI / 2 - 0.15;
      pipe.position.set(-2.1, -0.08, zSide);
      this.chassisGroup.add(pipe);
      this.exhaustTips.push(new THREE.Vector3(-2.28, -0.1, zSide));
    }
  }

  private buildRallyBuggyBody(
    paintMat: THREE.Material,
    accentMat: THREE.Material,
    carbonMat: THREE.Material,
    steelMat: THREE.Material,
    glassMat: THREE.Material,
    ledMat: THREE.Material
  ): void {
    // Sleek buggy wedge tub
    const profile = new THREE.Shape();
    profile.moveTo(-1.72, -0.1);
    profile.lineTo(-1.82, 0.36);
    profile.lineTo(-0.7, 0.44);
    profile.lineTo(0.3, 0.42);
    profile.lineTo(1.55, 0.26);
    profile.lineTo(1.85, 0.02);
    profile.lineTo(1.62, -0.18);
    profile.lineTo(-1.62, -0.18);
    profile.closePath();

    const tubGeo = new THREE.ExtrudeGeometry(profile, {
      depth: 1.24,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    tubGeo.translate(0, 0, -0.62);
    const tub = new THREE.Mesh(tubGeo, paintMat);
    tub.castShadow = true;
    tub.receiveShadow = true;
    this.chassisGroup.add(tub);

    // Carbon side pods
    for (const zSide of [-0.66, 0.66]) {
      const pod = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.32, 0.24), carbonMat);
      pod.position.set(-0.08, 0.14, zSide);
      pod.castShadow = true;
      this.chassisGroup.add(pod);
    }

    // Exposed tubular spaceframe roll-cage
    for (const zSide of [-0.52, 0.52]) {
      const cageCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(1.1, 0.3, zSide),
        new THREE.Vector3(0.35, 0.92, zSide * 0.9),
        new THREE.Vector3(-0.55, 0.96, zSide * 0.9),
        new THREE.Vector3(-1.45, 0.44, zSide),
      ]);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(cageCurve, 18, 0.042, 8, false), accentMat);
      tube.castShadow = true;
      this.chassisGroup.add(tube);
    }

    // Roof carbon scoop & visor
    const roofPanel = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.06, 1.0), carbonMat);
    roofPanel.position.set(-0.1, 0.96, 0);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.35, 0.96), glassMat);
    visor.position.set(0.55, 0.68, 0);
    visor.rotation.z = -0.75;
    this.chassisGroup.add(roofPanel, visor);

    // High-downforce rear carbon wing
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.06, 1.56), carbonMat);
    wing.position.set(-1.68, 0.88, 0);
    wing.rotation.z = 0.22;
    wing.castShadow = true;
    this.chassisGroup.add(wing);
    for (const zSide of [-0.42, 0.42]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.52, 0.05), steelMat);
      strut.position.set(-1.55, 0.62, zSide);
      this.chassisGroup.add(strut);
    }

    // Twin nose LED pods + taillight bar
    for (const zSide of [-0.4, 0.4]) {
      const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.08, 12), ledMat);
      hl.rotation.z = Math.PI / 2;
      hl.position.set(1.76, 0.22, zSide);
      this.chassisGroup.add(hl);
    }
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 0.96), this.taillightMat);
    tail.position.set(-1.82, 0.32, 0);
    this.chassisGroup.add(tail);

    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.32, 10), steelMat);
    pipe.rotation.z = Math.PI / 2 - 0.1;
    pipe.position.set(-1.82, 0.06, 0);
    this.chassisGroup.add(pipe);
    this.exhaustTips.push(new THREE.Vector3(-2.0, 0.06, 0));
  }

  private buildArmoredCrawlerBody(
    paintMat: THREE.Material,
    accentMat: THREE.Material,
    carbonMat: THREE.Material,
    steelMat: THREE.Material,
    glassMat: THREE.Material,
    ledMat: THREE.Material
  ): void {
    // Armored angular cab
    const cabProfile = new THREE.Shape();
    cabProfile.moveTo(-0.55, -0.15);
    cabProfile.lineTo(-0.55, 1.24);
    cabProfile.lineTo(0.85, 1.24);
    cabProfile.lineTo(1.38, 0.65);
    cabProfile.lineTo(2.35, 0.52);
    cabProfile.lineTo(2.48, 0.05);
    cabProfile.lineTo(2.2, -0.18);
    cabProfile.closePath();

    const cabGeo = new THREE.ExtrudeGeometry(cabProfile, {
      depth: 1.72,
      bevelEnabled: true,
      bevelThickness: 0.07,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    cabGeo.translate(0, 0, -0.86);
    const cab = new THREE.Mesh(cabGeo, paintMat);
    cab.castShadow = true;
    cab.receiveShadow = true;
    this.chassisGroup.add(cab);

    // Heavy flatbed + twin-axle side fenders
    const bed = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.42, 1.88), steelMat);
    bed.position.set(-1.52, 0.16, 0);
    bed.castShadow = true;
    bed.receiveShadow = true;
    this.chassisGroup.add(bed);

    const rack = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.52, 1.65), carbonMat);
    rack.position.set(-1.45, 0.58, 0);
    rack.castShadow = true;
    this.chassisGroup.add(rack);

    // Tactical amber stripe & armored windshield
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.14, 1.88), accentMat);
    stripe.position.set(1.35, 0.34, 0);
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.48, 1.48), glassMat);
    windshield.position.set(1.12, 0.92, 0);
    windshield.rotation.z = 0.62;
    this.chassisGroup.add(stripe, windshield);

    // Roof floodlight rack + front heavy winch bumper
    const roofBar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 1.4), steelMat);
    roofBar.position.set(0.75, 1.34, 0);
    const roofLed = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09, 1.28), ledMat);
    roofLed.position.set(0.84, 1.34, 0);
    this.chassisGroup.add(roofBar, roofLed);

    const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.28, 1.98), steelMat);
    bumper.position.set(2.48, 0.04, 0);
    this.chassisGroup.add(bumper);

    for (const zSide of [-0.62, 0.62]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.28), ledMat);
      hl.position.set(2.48, 0.32, zSide);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.26), this.taillightMat);
      tl.position.set(-2.55, 0.24, zSide);
      this.chassisGroup.add(hl, tl);
    }

    // Twin vertical smokestack exhausts behind cab
    for (const zSide of [-0.72, 0.72]) {
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 1.15, 10), steelMat);
      stack.position.set(-0.62, 0.85, zSide);
      this.chassisGroup.add(stack);
      this.exhaustTips.push(new THREE.Vector3(-0.62, 1.45, zSide));
    }
  }

  private buildCyberRoverBody(
    paintMat: THREE.Material,
    accentMat: THREE.Material,
    carbonMat: THREE.Material,
    steelMat: THREE.Material,
    glassMat: THREE.Material,
    ledMat: THREE.Material
  ): void {
    // Faceted stealth cyber-wedge exoskeleton
    const profile = new THREE.Shape();
    profile.moveTo(-2.0, -0.12);
    profile.lineTo(-2.05, 0.42);
    profile.lineTo(-1.42, 0.72);
    profile.lineTo(-0.35, 1.06);
    profile.lineTo(0.45, 1.08);
    profile.lineTo(1.38, 0.52);
    profile.lineTo(2.04, 0.36);
    profile.lineTo(2.08, 0.02);
    profile.lineTo(1.8, -0.18);
    profile.lineTo(-1.82, -0.18);
    profile.closePath();

    const bodyGeo = new THREE.ExtrudeGeometry(profile, {
      depth: 1.62,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.05,
      bevelSegments: 2,
    });
    bodyGeo.translate(0, 0, -0.81);
    const bodyMesh = new THREE.Mesh(bodyGeo, paintMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    this.chassisGroup.add(bodyMesh);

    // Armored battery floor skid pack
    const batteryPack = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.22, 1.38), carbonMat);
    batteryPack.position.set(0, -0.22, 0);
    batteryPack.castShadow = true;
    this.chassisGroup.add(batteryPack);

    // Sloped futuristic canopy & panoramic visor glass
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.1, 1.36), glassMat);
    canopy.position.set(0.86, 0.78, 0);
    canopy.rotation.z = -0.52;
    this.chassisGroup.add(canopy);

    const rearLouver = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.14, 1.32), carbonMat);
    rearLouver.position.set(-1.12, 0.76, 0);
    rearLouver.rotation.z = 0.28;
    this.chassisGroup.add(rearLouver);

    // Side cantilever rocker-arm shrouds & accent trim
    for (const zSide of [-0.88, 0.88]) {
      const trim = new THREE.Mesh(new THREE.BoxGeometry(2.85, 0.1, 0.08), accentMat);
      trim.position.set(0, 0.16, zSide);
      const archFront = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.18, 0.18), carbonMat);
      archFront.position.set(1.38, 0.26, zSide * 0.94);
      const archRear = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.18, 0.18), carbonMat);
      archRear.position.set(-1.38, 0.26, zSide * 0.94);
      this.chassisGroup.add(trim, archFront, archRear);
    }

    // Continuous front LED blade & roof auxiliary bar
    const frontBlade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, 1.54), ledMat);
    frontBlade.position.set(2.08, 0.26, 0);
    const roofPod = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.11, 1.24), steelMat);
    roofPod.position.set(0.28, 1.13, 0);
    const roofLed = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 1.14), ledMat);
    roofLed.position.set(0.36, 1.13, 0);
    this.chassisGroup.add(frontBlade, roofPod, roofLed);

    // Full-width rear brake lightbar
    const tailBar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 1.56), this.taillightMat);
    tailBar.position.set(-2.06, 0.36, 0);
    this.chassisGroup.add(tailBar);
    // EV has zero tailpipes (no exhaustTips pushed)
  }

  private buildSandRailBody(
    paintMat: THREE.Material,
    accentMat: THREE.Material,
    carbonMat: THREE.Material,
    steelMat: THREE.Material,
    chromeMat: THREE.Material,
    glassMat: THREE.Material,
    ledMat: THREE.Material
  ): void {
    // Low desert skid tub + painted nose cowl
    const noseProfile = new THREE.Shape();
    noseProfile.moveTo(-1.1, -0.14);
    noseProfile.lineTo(0.85, -0.14);
    noseProfile.lineTo(1.98, 0.04);
    noseProfile.lineTo(1.78, 0.26);
    noseProfile.lineTo(0.75, 0.34);
    noseProfile.lineTo(-1.1, 0.24);
    noseProfile.closePath();

    const noseGeo = new THREE.ExtrudeGeometry(noseProfile, {
      depth: 1.05,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: 2,
    });
    noseGeo.translate(0, 0, -0.525);
    const noseMesh = new THREE.Mesh(noseGeo, paintMat);
    noseMesh.castShadow = true;
    noseMesh.receiveShadow = true;
    this.chassisGroup.add(noseMesh);

    // Side body panels & skid plate
    const skidPan = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.14, 1.18), steelMat);
    skidPan.position.set(-0.05, -0.2, 0);
    this.chassisGroup.add(skidPan);

    for (const zSide of [-0.58, 0.58]) {
      const sidePanel = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.32, 0.08), paintMat);
      sidePanel.position.set(0.08, 0.14, zSide);
      sidePanel.castShadow = true;
      this.chassisGroup.add(sidePanel);
    }

    // Exposed chromoly tubular cage
    for (const zSide of [-0.5, 0.5]) {
      const cageCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(1.55, 0.18, zSide * 0.72),
        new THREE.Vector3(0.75, 0.55, zSide),
        new THREE.Vector3(0.32, 1.02, zSide * 0.92),
        new THREE.Vector3(-0.55, 1.04, zSide * 0.92),
        new THREE.Vector3(-1.35, 0.62, zSide * 0.88),
        new THREE.Vector3(-1.95, 0.16, zSide * 0.78),
      ]);
      const railTube = new THREE.Mesh(new THREE.TubeGeometry(cageCurve, 22, 0.042, 8, false), accentMat);
      railTube.castShadow = true;
      this.chassisGroup.add(railTube);

      // Lower chassis brace
      const lowerBrace = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 2.2, 8), steelMat);
      lowerBrace.rotation.z = Math.PI / 2;
      lowerBrace.position.set(-0.55, -0.05, zSide);
      this.chassisGroup.add(lowerBrace);
    }

    // Roof scoop & visor
    const roofPlate = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.05, 0.98), paintMat);
    roofPlate.position.set(-0.12, 1.04, 0);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.24, 0.88), glassMat);
    visor.position.set(0.6, 0.68, 0);
    visor.rotation.z = -0.82;
    this.chassisGroup.add(roofPlate, visor);

    // Interior bucket seat & steering wheel
    const seatBack = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.64, 0.56), carbonMat);
    seatBack.position.set(-0.32, 0.42, 0);
    seatBack.rotation.z = 0.26;
    const steering = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.024, 8, 16), steelMat);
    steering.rotation.y = Math.PI / 2 - 0.35;
    steering.position.set(0.45, 0.48, 0);
    this.chassisGroup.add(seatBack, steering);

    // Exposed rear V8 engine block + twin turbos + glowing exhaust headers
    const engineBlock = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.52, 0.66), steelMat);
    engineBlock.position.set(-1.38, 0.22, 0);
    engineBlock.castShadow = true;
    const intakePlenum = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.16, 0.46), carbonMat);
    intakePlenum.position.set(-1.35, 0.54, 0);
    this.chassisGroup.add(engineBlock, intakePlenum);

    for (const zSide of [-0.36, 0.36]) {
      const turboHousing = new THREE.Mesh(
        new THREE.TorusGeometry(0.14, 0.065, 10, 18),
        chromeMat
      );
      turboHousing.position.set(-1.72, 0.44, zSide);
      this.chassisGroup.add(turboHousing);

      const headerCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-1.26, 0.24, zSide * 0.9),
        new THREE.Vector3(-1.58, 0.18, zSide * 1.15),
        new THREE.Vector3(-1.72, 0.44, zSide),
      ]);
      const headerMesh = new THREE.Mesh(
        new THREE.TubeGeometry(headerCurve, 12, 0.044, 8, false),
        this.turboHeatMat ?? steelMat
      );
      this.chassisGroup.add(headerMesh);

      const exhaustOut = new THREE.Mesh(
        new THREE.CylinderGeometry(0.052, 0.042, 0.38, 10),
        this.turboHeatMat ?? steelMat
      );
      exhaustOut.rotation.z = Math.PI / 2 - 0.35;
      exhaustOut.position.set(-1.95, 0.56, zSide);
      this.chassisGroup.add(exhaustOut);
      this.exhaustTips.push(new THREE.Vector3(-2.12, 0.62, zSide));
    }

    // Twin front LED pods + rear taillight strip
    for (const zSide of [-0.36, 0.36]) {
      const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.08, 12), ledMat);
      hl.rotation.z = Math.PI / 2;
      hl.position.set(1.94, 0.18, zSide);
      this.chassisGroup.add(hl);
    }
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.88), this.taillightMat);
    tail.position.set(-1.96, 0.22, 0);
    this.chassisGroup.add(tail);
  }

  private buildWheelAssemblyPair(
    localX: number,
    localY: number,
    radius: number,
    widthScale: number,
    trackHalf: number,
    tireMat: THREE.Material,
    sidewallMat: THREE.Material,
    rimMat: THREE.Material,
    neonRimMat: THREE.Material,
    caliperMat: THREE.Material,
    springGeo: THREE.BufferGeometry,
    springMat: THREE.Material,
    damperBodyMat: THREE.Material,
    chromeMat: THREE.Material,
    steelMat: THREE.Material
  ): WheelVisualPair {
    const createSideWheel = (zPos: number) => {
      const hubGroup = new THREE.Group();
      const spinGroup = new THREE.Group();
      hubGroup.add(spinGroup);

      // Tire outer tread cylinder (scaled by widthScale for staggered desert paddle setups)
      const width = radius * 0.76 * widthScale;
      const tread = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius, width, 28, 1, true),
        tireMat
      );
      tread.rotation.x = Math.PI / 2;
      tread.castShadow = true;
      tread.receiveShadow = true;
      spinGroup.add(tread);

      // Transverse sand paddle scoops on wide rear paddle tires
      if (widthScale > 1.2) {
        const paddleGeo = new THREE.BoxGeometry(0.055, 0.048, width * 0.94);
        const paddleCount = 10;
        for (let p = 0; p < paddleCount; p++) {
          const ang = (p / paddleCount) * Math.PI * 2;
          const paddle = new THREE.Mesh(paddleGeo, sidewallMat);
          paddle.position.set(Math.cos(ang) * (radius + 0.014), Math.sin(ang) * (radius + 0.014), 0);
          paddle.rotation.z = ang + Math.PI / 2;
          spinGroup.add(paddle);
        }
      }

      // Tire sidewalls
      const sideGeo = new THREE.RingGeometry(radius * 0.56, radius, 24);
      const sideOuter = new THREE.Mesh(sideGeo, sidewallMat);
      sideOuter.position.z = width * 0.5;
      const sideInner = new THREE.Mesh(sideGeo, sidewallMat);
      sideInner.position.z = -width * 0.5;
      sideInner.rotation.y = Math.PI;
      spinGroup.add(sideOuter, sideInner);

      // Alloy rim barrel + 6 spokes
      const rimBarrel = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, width * 0.84, 20),
        rimMat
      );
      rimBarrel.rotation.x = Math.PI / 2;
      spinGroup.add(rimBarrel);

      for (let s = 0; s < 6; s++) {
        const spoke = new THREE.Mesh(
          new THREE.BoxGeometry(radius * 0.96, radius * 0.11, 0.05),
          rimMat
        );
        spoke.rotation.z = (s * Math.PI) / 3;
        spoke.position.z = zPos > 0 ? width * 0.42 : -width * 0.42;
        spinGroup.add(spoke);
      }

      // Optional glowing Neon Rim Lip ring (toggled via Livery Studio)
      const neonRing = new THREE.Mesh(
        new THREE.TorusGeometry(radius * 0.54, 0.022, 8, 24),
        neonRimMat
      );
      neonRing.position.z = zPos > 0 ? width * 0.44 : -width * 0.44;
      neonRing.visible = false;
      spinGroup.add(neonRing);
      this.neonRimRings.push(neonRing);

      const centerCap = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.18, radius * 0.18, width * 0.92, 12),
        caliperMat
      );
      centerCap.rotation.x = Math.PI / 2;
      spinGroup.add(centerCap);

      // Stationary brake rotor & caliper inside wheel
      const rotor = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.44, radius * 0.44, 0.06, 18),
        this.brakeRotorGlowMat
      );
      rotor.rotation.x = Math.PI / 2;
      hubGroup.add(rotor);

      const caliper = new THREE.Mesh(
        new THREE.BoxGeometry(radius * 0.26, radius * 0.34, 0.14),
        caliperMat
      );
      caliper.position.set(-radius * 0.32, radius * 0.16, zPos > 0 ? 0.05 : -0.05);
      hubGroup.add(caliper);

      hubGroup.position.set(localX, localY - 0.4, zPos);
      this.suspensionGroup.add(hubGroup);

      // Coilover spring & telescoping damper attached to suspensionGroup (updated in world space each frame)
      const spring = new THREE.Mesh(springGeo, springMat);
      const damperTop = new THREE.Mesh(
        new THREE.CylinderGeometry(0.036, 0.036, 0.42, 10),
        damperBodyMat
      );
      const damperRod = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 0.42, 8),
        chromeMat
      );
      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 1.0, 0.07),
        steelMat
      );

      const upperArm = new THREE.Mesh(
        new THREE.CylinderGeometry(0.024, 0.024, 1.0, 6),
        steelMat
      );
      const reservoir = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.032, 0.20, 8),
        springMat
      );
      if (this.isGhostRig) {
        reservoir.visible = false;
      }

      this.suspensionGroup.add(spring, damperTop, damperRod, arm, upperArm, reservoir);

      return { hubGroup, spinGroup, spring, damperTop, damperRod, arm, upperArm, reservoir };
    };

    const left = createSideWheel(trackHalf);
    const right = createSideWheel(-trackHalf);

    return {
      localX,
      localY,
      radius,
      hubGroupLeft: left.hubGroup,
      hubGroupRight: right.hubGroup,
      spinGroupLeft: left.spinGroup,
      spinGroupRight: right.spinGroup,
      springLeft: left.spring,
      springRight: right.spring,
      damperTopLeft: left.damperTop,
      damperTopRight: right.damperTop,
      damperRodLeft: left.damperRod,
      damperRodRight: right.damperRod,
      armLeft: left.arm,
      armRight: right.arm,
      upperArmLeft: left.upperArm,
      upperArmRight: right.upperArm,
      reservoirLeft: left.reservoir,
      reservoirRight: right.reservoir,
      upperMountLocal: new THREE.Vector3(localX * 0.9, localY + 0.62, 0),
      armPivotLocal: new THREE.Vector3(localX * 0.48, localY - 0.05, 0),
      upperArmPivotLocal: new THREE.Vector3(localX * 0.60, localY + 0.24, 0),
    };
  }

  private createHelixGeometry(
    radius: number,
    height: number,
    turns: number,
    tubeRadius: number
  ): THREE.TubeGeometry {
    const pts: THREE.Vector3[] = [];
    const steps = turns * 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const ang = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(ang) * radius, (t - 0.5) * height, Math.sin(ang) * radius));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    return new THREE.TubeGeometry(curve, steps, tubeRadius, 6, false);
  }

  public sync(
    physics: VehiclePhysics,
    alpha: number,
    brakeInput: number,
    previewLiftOffsetM = 0,
    previewPitchRad = 0
  ): void {
    const cx = physics.prevX + (physics.x - physics.prevX) * alpha;
    const cy = physics.prevY + (physics.y - physics.prevY) * alpha + previewLiftOffsetM;
    const cAngle = physics.prevAngle + (physics.angle - physics.prevAngle) * alpha + previewPitchRad;
    const lz = this.laneZ;

    this.chassisGroup.position.set(cx, cy, lz);
    this.chassisGroup.rotation.set(0, 0, cAngle);
    this.chassisGroup.updateMatrixWorld(true);

    // Driver G-force response & mudflap velocity flutter
    const dtApprox = 1 / 60;
    this.simTimeAccum += dtApprox;
    const ax = (physics.vx - this.prevVx) * 18;
    const ay = (physics.vy - this.prevVy) * 18;
    this.prevVx = physics.vx;
    this.prevVy = physics.vy;
    const speedMs = Math.hypot(physics.vx, physics.vy);
    this.driverRig?.updateGForce(
      ax,
      ay,
      physics.nitroActive ? 1 : 0.4,
      brakeInput,
      dtApprox
    );
    this.mudflapHandle?.updateFlutter(speedMs, physics.groundedWheelCount, this.simTimeAccum);

    // Braking visual glow on taillights and thermal brake rotors
    this.taillightMat.emissiveIntensity = brakeInput > 0.1 ? 3.8 : 0.75;
    const speedKmh = speedMs * 3.6;
    const slope = terrainSlopeAt(cx);
    const downhillFactor = slope < -0.08 ? 1 + Math.min(1.2, Math.abs(slope) * 2.2) : 1.0;
    const brakingHeatTarget =
      brakeInput > 0.15 && speedKmh > 10
        ? Math.min(1.0, brakeInput * (speedKmh / 48) * downhillFactor)
        : 0;
    const heatRate = brakingHeatTarget > this.rotorHeat ? 0.085 : 0.025;
    this.rotorHeat += (brakingHeatTarget - this.rotorHeat) * heatRate;
    this.brakeRotorGlowMat.emissiveIntensity = this.rotorHeat * 2.4;
    if (this.rotorHeat > 0.45) {
      this.brakeRotorGlowMat.emissive.setHex(0xff5a14);
    } else {
      this.brakeRotorGlowMat.emissive.setHex(0xff3800);
    }

    // Contact shadow & underglow grounded flush on terrain directly under chassis
    const gy = terrainHeightAt(cx);
    const clearance = Math.max(0, cy - gy - 0.5);
    this.contactShadow.position.set(cx, gy + 0.05, lz);
    this.contactShadow.rotation.z = Math.atan(slope);
    const shadowOpacity = Math.max(0.05, 0.56 - clearance * 0.11);
    (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowOpacity * this.fadeOpacity;
    const shadowScale = 1 + clearance * 0.12;
    this.contactShadow.scale.set(shadowScale, shadowScale, 1);

    if (this.underglowEnabled && !this.isHologram) {
      const ugFade = Math.max(0.15, 1.0 - clearance * 0.25) * this.fadeOpacity;
      this.underglowQuad.visible = true;
      this.underglowQuad.position.set(cx, gy + 0.068, lz);
      this.underglowQuad.rotation.z = Math.atan(slope);
      this.underglowQuadMat.opacity = 0.65 * ugFade;
      this.underglowLight.visible = true;
      this.underglowLight.position.set(cx, Math.max(gy + 0.35, cy - 0.35), lz);
      this.underglowLight.intensity = 4.6 * ugFade;
    }

    // Sync each wheel hub, spin, coilover spring, hydraulic damper, upper/lower A-arm & reservoir
    const trackHalf = this.spec.chassisWidth * 0.48;
    for (let i = 0; i < this.wheelPairs.length; i++) {
      const pair = this.wheelPairs[i];
      const w = physics.wheels[i];
      if (!w) continue;

      pair.hubGroupLeft.position.set(w.worldX, w.worldY, lz + trackHalf);
      pair.hubGroupRight.position.set(w.worldX, w.worldY, lz - trackHalf);
      pair.spinGroupLeft.rotation.z = w.spinAngle;
      pair.spinGroupRight.rotation.z = w.spinAngle;

      this.updateShockPair(
        pair,
        w.worldX,
        w.worldY,
        trackHalf * 0.84,
        pair.springLeft,
        pair.damperTopLeft,
        pair.damperRodLeft,
        pair.armLeft,
        pair.upperArmLeft,
        pair.reservoirLeft
      );
      this.updateShockPair(
        pair,
        w.worldX,
        w.worldY,
        -trackHalf * 0.84,
        pair.springRight,
        pair.damperTopRight,
        pair.damperRodRight,
        pair.armRight,
        pair.upperArmRight,
        pair.reservoirRight
      );
    }
  }

  public syncPose(
    cx: number,
    cy: number,
    cAngle: number,
    wheelOffsets: readonly number[],
    wheelSpins: readonly number[],
    brakeInput: number,
    contactShadowVisible = true,
    rideHeightScale = 1.0
  ): void {
    const lz = this.laneZ;
    this.chassisGroup.position.set(cx, cy, lz);
    this.chassisGroup.rotation.set(0, 0, cAngle);
    this.chassisGroup.updateMatrixWorld(true);

    if (this.taillightMat) {
      this.taillightMat.emissiveIntensity = brakeInput > 0.1 ? 3.8 : 0.75;
    }
    if (this.brakeRotorGlowMat) {
      this.brakeRotorGlowMat.emissiveIntensity = Math.min(2.2, brakeInput * 1.8);
    }

    if (contactShadowVisible && this.contactShadow.visible) {
      const slope = terrainSlopeAt(cx);
      const gy = terrainHeightAt(cx);
      const clearance = Math.max(0, cy - gy - 0.5);
      this.contactShadow.position.set(cx, gy + 0.05, lz);
      this.contactShadow.rotation.z = Math.atan(slope);
      const shadowOpacity = Math.max(0.05, 0.56 - clearance * 0.11);
      (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowOpacity * this.fadeOpacity;
      const shadowScale = 1 + clearance * 0.12;
      this.contactShadow.scale.set(shadowScale, shadowScale, 1);

      if (this.underglowEnabled && !this.isHologram) {
        const ugFade = Math.max(0.15, 1.0 - clearance * 0.25) * this.fadeOpacity;
        this.underglowQuad.visible = true;
        this.underglowQuad.position.set(cx, gy + 0.068, lz);
        this.underglowQuad.rotation.z = Math.atan(slope);
        this.underglowQuadMat.opacity = 0.65 * ugFade;
        this.underglowLight.visible = true;
        this.underglowLight.position.set(cx, Math.max(gy + 0.35, cy - 0.35), lz);
        this.underglowLight.intensity = 4.6 * ugFade;
      }
    }

    const cosA = Math.cos(cAngle);
    const sinA = Math.sin(cAngle);
    const upX = -sinA;
    const upY = cosA;
    const trackHalf = this.spec.chassisWidth * 0.48;

    for (let i = 0; i < this.wheelPairs.length; i++) {
      const pair = this.wheelPairs[i];
      const wSpec = this.spec.wheels[i];
      if (!wSpec) continue;

      const comp = wheelOffsets[i] ?? 0;
      const spin = wheelSpins[i] ?? wheelSpins[0] ?? 0;
      const mountWX = cx + wSpec.localX * cosA - wSpec.localY * sinA;
      const mountWY = cy + wSpec.localX * sinA + wSpec.localY * cosA;
      const effRest = wSpec.restLength * rideHeightScale;
      const hubX = mountWX - upX * (effRest - comp);
      const hubY = mountWY - upY * (effRest - comp);

      pair.hubGroupLeft.position.set(hubX, hubY, lz + trackHalf);
      pair.hubGroupRight.position.set(hubX, hubY, lz - trackHalf);
      pair.spinGroupLeft.rotation.z = spin;
      pair.spinGroupRight.rotation.z = spin;

      this.updateShockPair(
        pair,
        hubX,
        hubY,
        trackHalf * 0.84,
        pair.springLeft,
        pair.damperTopLeft,
        pair.damperRodLeft,
        pair.armLeft,
        pair.upperArmLeft,
        pair.reservoirLeft
      );
      this.updateShockPair(
        pair,
        hubX,
        hubY,
        -trackHalf * 0.84,
        pair.springRight,
        pair.damperTopRight,
        pair.damperRodRight,
        pair.armRight,
        pair.upperArmRight,
        pair.reservoirRight
      );
    }
  }

  private updateShockPair(
    pair: WheelVisualPair,
    hubX: number,
    hubY: number,
    zOff: number,
    spring: THREE.Mesh,
    damperTop: THREE.Mesh,
    damperRod: THREE.Mesh,
    arm: THREE.Mesh,
    upperArm: THREE.Mesh,
    reservoir: THREE.Mesh
  ): void {
    const worldZ = this.laneZ + zOff;

    // Upper chassis shock mount in world space
    _vA.set(pair.upperMountLocal.x, pair.upperMountLocal.y, zOff);
    this.chassisGroup.localToWorld(_vA);

    // Lower shock mount at wheel hub
    _vB.set(hubX, hubY + 0.08, worldZ);

    _vDir.subVectors(_vB, _vA);
    const dist = Math.max(0.2, _vDir.length());
    _vDir.normalize();

    // Orient & scale coilover spring between mounts
    spring.position.copy(_vA).addScaledVector(_vDir, dist * 0.5);
    spring.quaternion.setFromUnitVectors(_upVec, _vDir);
    spring.scale.set(1, dist / this.springBaseLen, 1);

    // Telescoping damper cylinder (upper) & chrome piston rod (lower)
    damperTop.position.copy(_vA).addScaledVector(_vDir, 0.21);
    damperTop.quaternion.copy(spring.quaternion);

    damperRod.position.copy(_vB).addScaledVector(_vDir, -0.21);
    damperRod.quaternion.copy(spring.quaternion);

    // Piggyback remote shock reservoir offset slightly from upper shock tower
    reservoir.position.copy(_vA).addScaledVector(_vDir, 0.14);
    reservoir.position.x -= 0.07;
    reservoir.quaternion.copy(spring.quaternion);

    // Lower control / trailing arm from chassis pivot to wheel hub
    _vA.set(pair.armPivotLocal.x, pair.armPivotLocal.y, zOff * 0.88);
    this.chassisGroup.localToWorld(_vA);
    _vB.set(hubX, hubY, this.laneZ + zOff * 0.96);
    _vDir.subVectors(_vB, _vA);
    const armLen = Math.max(0.2, _vDir.length());
    _vDir.normalize();
    arm.position.copy(_vA).addScaledVector(_vDir, armLen * 0.5);
    arm.quaternion.setFromUnitVectors(_upVec, _vDir);
    arm.scale.set(1, armLen, 1);

    // Upper A-arm link from upper chassis pivot to knuckle top
    _vA.set(pair.upperArmPivotLocal.x, pair.upperArmPivotLocal.y, zOff * 0.85);
    this.chassisGroup.localToWorld(_vA);
    _vB.set(hubX, hubY + 0.18, this.laneZ + zOff * 0.95);
    _vDir.subVectors(_vB, _vA);
    const upperLen = Math.max(0.18, _vDir.length());
    _vDir.normalize();
    upperArm.position.copy(_vA).addScaledVector(_vDir, upperLen * 0.5);
    upperArm.quaternion.setFromUnitVectors(_upVec, _vDir);
    upperArm.scale.set(1, upperLen, 1);
  }
}
