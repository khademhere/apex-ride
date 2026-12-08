import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import './index.css';

import {
  AIStateLabel,
  AiPersonalityId,
  AudioMixerConfig,
  BIOMES,
  BiomeId,
  CameraMode,
  ControlInput,
  CustomTrackBlueprint,
  DamageModelId,
  DynamicWeatherState,
  GameModeId,
  GamePhase,
  GraphicsPreset,
  HazardConfig,
  LookAheadSample,
  MemorySnapshot,
  PackRaceConfig,
  PackTelemetrySummary,
  ResolutionScale,
  TelemetrySnapshot,
  TimeOfDayMode,
  UpgradeStatKey,
  UserAppPrefs,
  VEHICLES,
  VehicleId,
  VehicleLivery,
  VehicleProTune,
  WeatherModeId,
} from './types';
import { ProceduralTextureLibrary } from './textures';
import {
  TerrainManager,
  generateRandomSeedCode,
  getActiveTerrainSeedUint,
  setActiveCustomTrack,
  setActiveTerrainSeed,
  terrainHeightAt,
} from './terrain';
import { FIXED_DT, VehiclePhysics } from './physics';
import { AutoplayPackContext, PredictiveAutoplay } from './autoplay';
import { VehicleRig } from './vehicleMesh';
import { ParticleSystem } from './particles';
import { ProceduralAudioEngine } from './audio';
import { GameHud } from './hud';
import { TireTrackSystem } from './tireTracks';
import { WeatherSystem, getWetPatchSpansForChunk, isPointOnWetPatch } from './weather';
import {
  SkyLightningSystem,
  computeDynamicWeatherState,
  loadHazardConfig,
  saveHazardConfig,
} from './dynamicWeather';
import { HazardCarQuery, HazardManager, HazardStepEvents } from './hazards';
import { PhotoModeController } from './photoMode';
import { GarageStore } from './garage';
import { LiveryStore } from './liveries';
import { WorldPropsManager } from './props';
import {
  DirectorController,
  TimeOfDayLightingState,
  computeTimeOfDayLighting,
} from './director';
import { GhostController } from './ghost';
import { ProTelemetryHud, buildProTelemetryFrame } from './telemetry';
import { LiveStateSnapshot, ReplayController, ReplayFrame } from './replay';
import { PostFxController } from './postfx';
import { WearSimulator } from './vehicleWear';
import { ComboEngine } from './combos';
import { ChallengeStore } from './challenges';
import { SkyDome } from './skyDome';
import { SceneryManager } from './scenery';
import { RivalContactEvent, RivalManager, loadPackConfig, savePackConfig } from './rivals';
import { RaceHud } from './raceHud';
import { RaceTelemetryTower } from './raceTelemetry';
import { BENCHMARK_SEED, BenchmarkController, BenchmarkSnapshotState } from './benchmark';
import {
  WebGLContextGuard,
  captureMemorySnapshot,
  detectGpuRendererName,
  loadUserPrefs,
  resolveDrivingKeyAction,
  saveUserPrefs,
} from './diagnostics';
import { runAutoplayAuditSuite } from './autoplayAudit';
import { compileCustomTrack } from './trackSerializer';
import { TrackEditorController } from './trackEditor';
import {
  TuneStore,
  computeDynoMetrics,
  evaluateDropTestDisplacement,
  resolveProTuneMultipliers,
} from './tuningDyno';
import { VehicleDamageModel } from './damage';

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

class ApexRidgeApp {
  private readonly isSoftwareGl: boolean;
  private readonly mountEl: HTMLDivElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer | null = null;
  private readonly bloomPass: UnrealBloomPass | null = null;

  private readonly skyDome: SkyDome;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;

  private readonly textures: ProceduralTextureLibrary;
  private readonly terrain: TerrainManager;
  private readonly scenery: SceneryManager;
  private readonly worldProps: WorldPropsManager;
  private readonly tireTracks: TireTrackSystem;
  private readonly weather: WeatherSystem;
  private readonly hazards: HazardManager;
  private readonly skyLightning: SkyLightningSystem;
  private readonly physics: VehiclePhysics;
  private readonly autoplayAI: PredictiveAutoplay;
  private readonly vehicleRig: VehicleRig;
  private readonly rivals: RivalManager;
  private readonly particles: ParticleSystem;
  private readonly audio: ProceduralAudioEngine;
  private readonly hud: GameHud;
  private readonly raceHud: RaceHud;
  private readonly raceTelemetry: RaceTelemetryTower;
  private readonly benchmark: BenchmarkController;
  private readonly contextGuard: WebGLContextGuard;
  private readonly photoMode: PhotoModeController;
  private readonly trackEditor: TrackEditorController;
  private readonly garage: GarageStore;
  private readonly liveryStore: LiveryStore;
  private readonly tuneStore: TuneStore;
  private readonly damageModel: VehicleDamageModel;
  private readonly director = new DirectorController();
  private readonly ghost: GhostController;
  private readonly proTelemetry: ProTelemetryHud;
  private readonly replay: ReplayController;
  private readonly postFx: PostFxController;
  private readonly wear: WearSimulator;
  private readonly combos = new ComboEngine();
  private readonly challenges = new ChallengeStore();
  private readonly garageSpotlight: THREE.SpotLight;
  private readonly garageSpotlightTarget = new THREE.Object3D();
  private readonly gpuName: string;

  // Volumetric atmospheric sun shafts (Dawn / Golden Hour)
  private readonly sunShaftGroup = new THREE.Group();
  private readonly sunShaftTex: THREE.CanvasTexture;
  private readonly sunShaftMeshes: Array<{
    mesh: THREE.Mesh;
    mat: THREE.MeshBasicMaterial;
    offsetX: number;
    baseRot: number;
    baseOpacity: number;
  }> = [];

  private phase: GamePhase = 'title';
  private biomeId: BiomeId = 'alpine';
  private vehicleId: VehicleId = 'baja-truck';
  private gameMode: GameModeId = 'endless';
  private seedCode = 'APEX-2026';
  private cameraMode: CameraMode = 'action';
  private graphicsPreset: GraphicsPreset = 'ultra';
  private resolutionScale: ResolutionScale = 1.0;
  private timeOfDayMode: TimeOfDayMode = 'dynamic';
  private timeOfDayState!: TimeOfDayLightingState;
  private timeOfDayElapsed = 0;
  private activeCustomBlueprint: CustomTrackBlueprint | null = null;

  private prefs: UserAppPrefs;
  private packConfig: PackRaceConfig;
  private hazardConfig: HazardConfig;
  private readonly weatherStateScratch: DynamicWeatherState = {
    mode: 'dynamic-fronts',
    stage: 'clear',
    stormIntensity: 0,
    cloudDensityMult: 1.0,
    cloudDarken: 0,
    puddleRoughness: 0.22,
    puddleOpacity: 0.6,
    globalGripMult: 1.0,
    precipDensity: 0,
    windSpeedMs: 0,
    windDirection: 0,
    lightningFlashDue: false,
    lightningGlow: 0,
    thunderDelaySec: 1.0,
  };
  private readonly hazardEventsScratch: HazardStepEvents = {
    boulderHitPlayer: false,
    boulderImpactStrength: 0,
    boulderContactX: 0,
    boulderContactY: 0,
    boulderRumbleGain: 0,
    bridgeSnapCount: 0,
    geyserTelegraphStarted: false,
    geyserEruptionStarted: false,
    iceSlipActive: false,
    rockslideWarningActive: false,
    activeHazardTag: '',
  };
  private readonly hazardCarsScratch: HazardCarQuery[] = [];
  private rockslideWarningActive = false;
  private activeHazardTag = '';
  private boulderRumbleCooldown = 0;
  private iceSlipSfxCooldown = 0;
  private lightningCooldown = 0;
  private autoplayEnabled = false;
  private autoRestartEnabled = true;
  private slowMoEnabled = true;
  private slowMoActive = false;
  private garageOpen = false;
  private proTelemetryOpen = false;
  private visibilityPaused = false;
  private aiStateLabel: AIStateLabel = 'MANUAL';
  private runElapsed = 0;
  private lastBrakeInput = 0;
  private photoFocusIdx = 0;
  private readonly lookAheadScratch: LookAheadSample[] = [];
  private readonly rivalContactsScratch: RivalContactEvent[] = [];
  private replaySavedFov = 48;

  private lastComboText = '';
  private lastComboAge = 99;
  private gameOverTimer = 0;

  private readonly keysHeld = new Set<string>();
  private pedalGasHeld = false;
  private pedalBrakeHeld = false;
  private pedalNitroHeld = false;

  private accumulator = 0;
  private lastTimestamp = performance.now();
  private simTime = 0;
  private fpsSmooth = 60;
  private frameId = 0;
  private hudThrottle = 0;
  private memorySnapTimer = 0;
  private gpuMemorySnap: MemorySnapshot = {
    geometries: 0,
    textures: 0,
    programs: 0,
    calls: 0,
    triangles: 0,
  };

  // Camera state, FOV surge, bloom baseline & trauma shake
  private camPos = new THREE.Vector3(-4, 4, 17);
  private camTarget = new THREE.Vector3(3, 1.5, 0);
  private baseFov = 48;
  private currentFov = 48;
  private baseBloomStrength = 0.36;
  private nitroBloomBoost = 0;
  private shakeTrauma = 0;
  private readonly scratchExhaust: THREE.Vector3[] = [];
  private exhaustTimer = 0;

  // Live Garage 3D Showcase Turntable state
  private garageSavedCamPos = new THREE.Vector3();
  private garageSavedCamTarget = new THREE.Vector3();
  private garageSavedFov = 48;
  private garageYaw = 0.72;
  private garagePitch = 0.22;
  private garageZoom = 8.4;
  private garageDragging = false;
  private garageDragLastX = 0;
  private garageDragLastY = 0;
  private garageAutoSpin = true;
  private dropTestElapsed: number | null = null;
  private damageSmokeTimer = 0;
  private geyserDamageCooldown = 0;

  // Throttled PMREM guard
  private pmremEnvTex: THREE.Texture | null = null;
  private envBakeCooldown = 5.5;
  private lastEnvBrightness = 0.85;

  constructor(rootEl: HTMLElement) {
    this.isSoftwareGl = detectSoftwareWebGL();
    this.garage = new GarageStore();
    this.liveryStore = new LiveryStore();
    this.tuneStore = new TuneStore();
    this.prefs = loadUserPrefs();
    this.damageModel = new VehicleDamageModel(this.prefs.damageModel ?? 'arcade');
    this.packConfig = loadPackConfig();
    this.hazardConfig = loadHazardConfig();
    this.vehicleId = this.garage.getSelectedVehicle();
    this.seedCode = setActiveTerrainSeed(this.challenges.data.seedCode);
    this.gameMode = this.challenges.data.lastMode;
    this.postFx = new PostFxController(this.graphicsPreset, this.biomeId);
    this.wear = new WearSimulator(this.biomeId);

    // Isolated canvas mount container
    this.mountEl = document.createElement('div');
    this.mountEl.className = 'webgl-mount';
    this.mountEl.dataset.testid = 'webgl-canvas-mount';
    rootEl.appendChild(this.mountEl);

    // WebGLRenderer with ACESFilmic + SRGBColorSpace
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.mountEl.appendChild(this.renderer.domElement);
    this.gpuName = detectGpuRendererName(this.renderer);
    this.contextGuard = new WebGLContextGuard(
      rootEl,
      this.renderer.domElement,
      () => {
        this.audio.setPaused(true);
      },
      () => {
        this.lastTimestamp = performance.now();
        this.accumulator = 0;
        this.audio.setPaused(
          this.phase !== 'playing' || this.garageOpen || this.photoMode.active || this.replay.active
        );
      }
    );

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(BIOMES.alpine.fogColor, BIOMES.alpine.fogDensity);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(
      48,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.2,
      520
    );

    // Procedural Studio + Sky Environment Reflections via PMREMGenerator (baked once at boot)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmremEnvTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.pmremEnvTex;
    pmrem.dispose();

    // Ray-Marched Volumetric Cloud Sky Dome + Terrain Bounce Light
    this.skyDome = new SkyDome(this.isSoftwareGl);
    this.scene.add(this.skyDome.mesh);
    this.scene.add(this.skyDome.bounceLight);
    this.scene.add(this.skyDome.bounceLight.target);

    // Volumetric Sun Shafts (soft additive gradient quads anchored between mid/far ridges)
    const shaftCanvas = document.createElement('canvas');
    shaftCanvas.width = 128;
    shaftCanvas.height = 256;
    const sCtx = shaftCanvas.getContext('2d')!;
    const hGrad = sCtx.createLinearGradient(0, 0, 128, 0);
    hGrad.addColorStop(0.0, 'rgba(255,255,255,0)');
    hGrad.addColorStop(0.28, 'rgba(255,255,255,0.45)');
    hGrad.addColorStop(0.5, 'rgba(255,255,255,1)');
    hGrad.addColorStop(0.72, 'rgba(255,255,255,0.45)');
    hGrad.addColorStop(1.0, 'rgba(255,255,255,0)');
    sCtx.fillStyle = hGrad;
    sCtx.fillRect(0, 0, 128, 256);
    sCtx.globalCompositeOperation = 'destination-in';
    const vGrad = sCtx.createLinearGradient(0, 0, 0, 256);
    vGrad.addColorStop(0.0, 'rgba(255,255,255,0)');
    vGrad.addColorStop(0.22, 'rgba(255,255,255,0.85)');
    vGrad.addColorStop(0.65, 'rgba(255,255,255,0.42)');
    vGrad.addColorStop(1.0, 'rgba(255,255,255,0)');
    sCtx.fillStyle = vGrad;
    sCtx.fillRect(0, 0, 128, 256);
    this.sunShaftTex = new THREE.CanvasTexture(shaftCanvas);

    const shaftSpecs = [
      { ox: -36, z: -56, w: 18, h: 68, rot: -0.06, op: 0.085 },
      { ox: -12, z: -48, w: 22, h: 74, rot: -0.02, op: 0.105 },
      { ox: 14, z: -62, w: 26, h: 80, rot: 0.03, op: 0.095 },
      { ox: 38, z: -52, w: 20, h: 70, rot: 0.07, op: 0.08 },
      { ox: 60, z: -66, w: 24, h: 76, rot: 0.09, op: 0.07 },
    ];
    for (const sp of shaftSpecs) {
      const geo = new THREE.PlaneGeometry(sp.w, sp.h);
      const mat = new THREE.MeshBasicMaterial({
        map: this.sunShaftTex,
        color: 0xffd59a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(sp.ox, 0, sp.z);
      this.sunShaftGroup.add(mesh);
      this.sunShaftMeshes.push({
        mesh,
        mat,
        offsetX: sp.ox,
        baseRot: sp.rot,
        baseOpacity: sp.op,
      });
    }
    this.scene.add(this.sunShaftGroup);

    // 3-Point PBR Lighting Rig (1 shadow-casting key + hemisphere + rim)
    this.hemiLight = new THREE.HemisphereLight(
      BIOMES.alpine.hemiSkyColor,
      BIOMES.alpine.hemiGroundColor,
      BIOMES.alpine.hemiIntensity
    );
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(
      BIOMES.alpine.keyLightColor,
      BIOMES.alpine.keyLightIntensity
    );
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 90;
    const d = 22;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.025;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(
      BIOMES.alpine.rimLightColor,
      BIOMES.alpine.rimLightIntensity
    );
    this.rimLight.position.set(-18, 12, -24);
    this.scene.add(this.rimLight);

    // Subsystems
    this.textures = new ProceduralTextureLibrary(this.renderer, this.isSoftwareGl);
    this.terrain = new TerrainManager(this.textures, this.biomeId);
    this.terrain.setFuelSpacing(this.gameMode === 'eco-fuel' ? 1.35 : 1);
    this.scene.add(this.terrain.root);

    this.scenery = new SceneryManager(this.biomeId, this.graphicsPreset);
    this.scene.add(this.scenery.root);

    this.worldProps = new WorldPropsManager(this.biomeId);
    this.worldProps.setGameMode(this.gameMode);
    this.worldProps.setHazardsIntensity(this.hazardConfig.intensity);
    this.worldProps.setPitStopMode(this.damageModel.isSimulation());
    this.scene.add(this.worldProps.root);

    this.weather = new WeatherSystem(this.renderer, this.isSoftwareGl, this.biomeId);
    this.weather.setWeatherMode(this.hazardConfig.weatherMode);
    this.scene.add(this.weather.root);

    this.skyLightning = new SkyLightningSystem();
    this.skyLightning.setPhotosensitivitySafe(this.hazardConfig.photosensitivitySafe);
    this.scene.add(this.skyLightning.root);

    this.hazards = new HazardManager(this.biomeId, this.hazardConfig);
    this.scene.add(this.hazards.root);

    this.tireTracks = new TireTrackSystem(this.renderer, this.isSoftwareGl, this.biomeId);
    this.scene.add(this.tireTracks.root);

    this.physics = new VehiclePhysics(
      this.vehicleId,
      this.garage.getMultipliers(this.vehicleId)
    );
    this.physics.setEcoFuelMode(this.gameMode === 'eco-fuel');
    this.physics.setProTune(this.tuneStore.getTune(this.vehicleId));
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.autoplayAI = new PredictiveAutoplay();
    this.vehicleRig = new VehicleRig(this.textures.vehicle, this.vehicleId);
    this.vehicleRig.applyLivery(this.liveryStore.getLivery(this.vehicleId));
    this.scene.add(this.vehicleRig.root);

    this.rivals = new RivalManager(this.textures);
    this.scene.add(this.rivals.root);
    for (let i = 0; i < 4; i++) {
      this.hazardCarsScratch.push({
        carIndex: i,
        physics: this.physics,
        laneZ: 0,
        active: false,
      });
    }

    // Subtle studio spotlight used only during Garage 3D Turntable Showcase
    this.garageSpotlight = new THREE.SpotLight(0xfff4e0, 0, 26, Math.PI / 4.2, 0.72, 1.2);
    this.garageSpotlight.castShadow = false;
    this.scene.add(this.garageSpotlight);
    this.scene.add(this.garageSpotlightTarget);
    this.garageSpotlight.target = this.garageSpotlightTarget;

    this.ghost = new GhostController(this.textures.vehicle);
    this.scene.add(this.ghost.root);

    this.particles = new ParticleSystem();
    this.scene.add(this.particles.root);

    this.audio = new ProceduralAudioEngine();
    this.audio.setDrivetrain(VEHICLES[this.vehicleId].drivetrain);
    this.audio.setBiome(this.biomeId);

    // Post-processing pipeline (GPU only; Software WebGL renders direct for crisp non-blocking frame times)
    // Strict order: RenderPass -> UnrealBloomPass -> PostFxPass -> OutputPass
    if (!this.isSoftwareGl) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        0.38,
        0.45,
        0.88
      );
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(this.postFx.createPass());
      this.composer.addPass(new OutputPass());
    }

    // HUD, Pack Race HUD, Pro Telemetry, Benchmark, Action Replay & 360° Photo Mode
    this.proTelemetry = new ProTelemetryHud(rootEl);
    this.raceHud = new RaceHud(rootEl);
    this.raceTelemetry = new RaceTelemetryTower(rootEl);
    this.benchmark = new BenchmarkController(rootEl, {
      onApplyAutoTune: (preset, scale) => {
        this.applyGraphicsSettings(preset, scale);
        this.pushHudSnapshot();
      },
      onAbort: () => this.abortBenchmark(),
      onReportClose: () => this.pushHudSnapshot(),
    });

    this.replay = new ReplayController(rootEl, {
      onOpenPhotoMode: () => this.togglePhotoMode(true),
      onExitReplay: () => this.exitReplay(),
      onStateChange: () => this.pushHudSnapshot(),
    });

    this.hud = new GameHud(rootEl, {
      onStart: (withAutoplay) => this.startGame(withAutoplay),
      onRestart: () => this.restartRun(),
      onResume: () => this.setPhase('playing'),
      onReturnTitle: () => this.returnToTitle(),
      onTogglePause: () => this.togglePause(),
      onToggleAutoplay: () => this.toggleAutoplay(),
      onSelectAiPersonality: (id) => this.selectAiPersonality(id),
      onToggleAutoRestart: () => {
        this.autoRestartEnabled = !this.autoRestartEnabled;
      },
      onToggleSlowMo: () => {
        this.slowMoEnabled = !this.slowMoEnabled;
        this.pushHudSnapshot();
      },
      onCycleCamera: () => this.cycleCamera(),
      onToggleWeather: () => this.toggleWeather(),
      onTogglePhotoMode: () => this.togglePhotoMode(),
      onToggleGarage: (force) => this.toggleGarage(force),
      onToggleGhost: () => this.toggleGhost(),
      onToggleTelemetry: () => this.toggleProTelemetry(),
      onEnterReplay: (fromGameOver) => this.enterReplay(fromGameOver),
      onToggleMute: () => this.toggleMute(),
      onSelectVehicle: (id) => this.selectVehicle(id),
      onSelectBiome: (id) => this.selectBiome(id),
      onSelectPreset: (p) => this.applyGraphicsSettings(p, this.resolutionScale),
      onSelectScale: (s) => this.applyGraphicsSettings(this.graphicsPreset, s),
      onSelectTimeOfDay: (mode) => this.selectTimeOfDay(mode),
      onPurchaseUpgrade: (vid, stat) => this.purchaseUpgrade(vid, stat),
      onUpdateLivery: (vid, patch) => this.updateVehicleLivery(vid, patch),
      onResetLivery: (vid) => this.resetVehicleLivery(vid),
      onUpdateProTune: (vid, tune) => this.updateVehicleProTune(vid, tune),
      onResetProTune: (vid) => this.resetVehicleProTune(vid),
      onTriggerDropTest: () => this.triggerDynoDropTest(),
      onSelectDamageModel: (dm) => this.selectDamageModel(dm),
      onFieldRepair: () => this.performFieldRepair(),
      onGarageTabChange: (tab) => {
        if (tab === 'achievements') this.syncAchievementsHud();
        if (tab === 'dyno') {
          this.hud.syncDynoData(
            this.vehicleId,
            this.tuneStore.getTune(this.vehicleId),
            this.garage.getSnapshot(),
            this.dropTestElapsed
          );
        }
      },
      onWashVehicle: () => this.washVehicle(),
      onSelectMode: (mode) => this.selectGameMode(mode),
      onApplySeed: (seed) => this.applySeed(seed),
      onRandomSeed: () => this.applySeed(generateRandomSeedCode()),
      onCopySeed: () => this.copySeedCode(),
      onToggleCas: () => this.toggleCas(),
      onToggleSkipIntro: () => this.toggleSkipIntro(),
      onToggleShowGpuMemory: () => this.toggleShowGpuMemory(),
      onStartBenchmark: () => this.startBenchmark(),
      onUpdatePackConfig: (patch) => this.updatePackConfig(patch),
      onUpdateHazardConfig: (patch) => this.updateHazardConfig(patch),
      onUpdateAudioMixer: (patch) => this.updateAudioMixer(patch),
      onResetSave: () => this.resetGarageSave(),
      onOpenTrackEditor: () => this.openTrackEditor(),
      onExitCustomTrack: () => this.exitCustomTrack(),
      onPedalChange: (pedal, pressed) => {
        this.audio.unlock();
        if (pedal === 'gas') this.pedalGasHeld = pressed;
        else if (pedal === 'brake') this.pedalBrakeHeld = pressed;
        else this.pedalNitroHeld = pressed;
      },
    });

    this.trackEditor = new TrackEditorController(rootEl, {
      onOpenStateChange: (open) => {
        this.keysHeld.clear();
        this.pedalGasHeld = false;
        this.pedalBrakeHeld = false;
        this.pedalNitroHeld = false;
        if (open) {
          this.audio.setPaused(true);
        } else {
          this.lastTimestamp = performance.now();
          this.accumulator = 0;
          this.audio.setPaused(
            this.phase === 'title' ||
              this.phase === 'paused' ||
              this.phase === 'gameover' ||
              this.photoMode.active ||
              this.garageOpen ||
              this.replay.active ||
              this.visibilityPaused
          );
        }
        this.pushHudSnapshot();
      },
      onPlayTrack: (bp, withAutoplay) => this.playCustomTrack(bp, withAutoplay),
      onReturnToProcedural: () => this.exitCustomTrack(),
    });

    this.photoMode = new PhotoModeController(rootEl, {
      camera: this.camera,
      renderer: this.renderer,
      scene: this.scene,
      composer: this.composer,
      bloomPass: this.bloomPass,
      isSoftwareGl: this.isSoftwareGl,
      onExit: () => this.togglePhotoMode(false),
      onPhotoPostFxBegin: () => this.postFx.beginPhotoPreview(),
      onPhotoPostFxChange: (v, g) => this.postFx.setPhotoPreview(v, g),
      onPhotoPostFxExit: () => this.postFx.restoreFromPhotoPreview(),
      onCycleFocus: () => this.cyclePhotoFocusTarget(),
      onPhotoCaptured: () => {
        if (this.challenges.reportPhotoCaptured()) {
          this.audio.playAchievementChime();
          this.syncAchievementsHud();
        }
        this.pushHudSnapshot();
      },
    });

    if (this.garage.hasAnyMaxedStat()) {
      this.challenges.reportMaxedStat();
    }
    this.challenges.reportBiomeVisited(this.biomeId);
    this.syncAchievementsHud();

    this.applyBiome('alpine');
    this.applyGraphicsSettings('ultra', 1.0);
    this.bindEvents();

    // Check ?autostart=1 or user Skip-Intro pref
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1' || this.prefs.skipIntroScreen) {
      this.startGame(false);
    } else {
      this.setPhase('title');
      this.rebuildPackForState();
    }

    // Warm up chunks, micro-scenery & initial camera immediately so frame 0 is lush and ready
    this.terrain.update(this.physics.x, 0);
    this.scenery.update(this.physics.x, 0);
    this.worldProps.update(this.physics.x, this.physics.y, 0, 0, 0, this.particles);
    this.updateDynamicWeather(0, false);
    this.vehicleRig.sync(this.physics, 1, 0);
    this.updateCameraAndLights(0.016);
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
    if (this.isSoftwareGl || !this.composer) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
    this.gpuMemorySnap = captureMemorySnapshot(this.renderer);
    this.pushHudSnapshot();

    this.scheduleNextTick();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.handleResize());

    // Live Garage 3D Turntable drag-to-spin & wheel-zoom handlers
    this.mountEl.addEventListener('pointerdown', (e) => {
      if (!this.garageOpen) return;
      this.garageDragging = true;
      this.garageAutoSpin = false;
      this.garageDragLastX = e.clientX;
      this.garageDragLastY = e.clientY;
      try {
        this.mountEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic events
      }
    });
    this.mountEl.addEventListener('pointermove', (e) => {
      if (!this.garageOpen || !this.garageDragging) return;
      const dx = e.clientX - this.garageDragLastX;
      const dy = e.clientY - this.garageDragLastY;
      this.garageDragLastX = e.clientX;
      this.garageDragLastY = e.clientY;
      this.garageYaw -= dx * 0.0085;
      this.garagePitch = Math.max(-0.04, Math.min(0.68, this.garagePitch + dy * 0.0065));
    });
    const endGarageDrag = () => {
      this.garageDragging = false;
    };
    this.mountEl.addEventListener('pointerup', endGarageDrag);
    this.mountEl.addEventListener('pointercancel', endGarageDrag);
    this.mountEl.addEventListener(
      'wheel',
      (e) => {
        if (!this.garageOpen) return;
        e.preventDefault();
        this.garageZoom = Math.max(5.8, Math.min(12.0, this.garageZoom + e.deltaY * 0.0045));
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const isTyping =
        activeEl !== null &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable);
      if (isTyping) {
        if (e.code === 'Escape') {
          activeEl.blur();
        }
        return;
      }

      if (this.trackEditor.isOpen()) {
        return;
      }

      const code = e.code;
      const action = resolveDrivingKeyAction(code, e.key);

      if (action === 'track-editor') {
        if (!this.benchmark.running && !this.hud.isControlsOpen() && !this.benchmark.scorecardOpen) {
          e.preventDefault();
          this.openTrackEditor();
          return;
        }
      }

      if (action === 'controls') {
        e.preventDefault();
        this.hud.toggleControlsModal();
        this.pushHudSnapshot();
        return;
      }

      if (action === 'escape') {
        e.preventDefault();
        if (this.benchmark.running) {
          this.abortBenchmark();
          return;
        }
        if (this.benchmark.scorecardOpen) {
          this.benchmark.closeScorecard(true);
          return;
        }
        if (this.hud.isControlsOpen()) {
          this.hud.toggleControlsModal(false);
          return;
        }
        if (this.photoMode.active) {
          this.togglePhotoMode(false);
          return;
        }
        if (this.replay.active) {
          this.exitReplay();
          return;
        }
        if (this.garageOpen) {
          this.toggleGarage(false);
          return;
        }
        if (this.hud.isDrawerOpen()) {
          this.hud.toggleDrawer(false);
          return;
        }
        if (this.phase === 'playing' || this.phase === 'paused') {
          this.togglePause();
          return;
        }
        return;
      }

      if (this.hud.isControlsOpen() || this.benchmark.scorecardOpen) {
        return;
      }

      if (this.phase === 'title') {
        if (code === 'Enter' || code === 'Space') {
          e.preventDefault();
          this.audio.unlock();
          this.startGame(false);
          return;
        }
        return;
      }

      this.audio.unlock();

      if (code === 'KeyP') {
        if (
          !this.benchmark.running &&
          (this.phase === 'playing' || this.replay.active || this.photoMode.active)
        ) {
          e.preventDefault();
          this.togglePhotoMode();
          return;
        }
      }

      if (code === 'KeyH') {
        if (this.photoMode.active) {
          e.preventDefault();
          this.photoMode.toggleUiHidden();
          return;
        }
      }

      if (code === 'KeyV') {
        if (
          !this.benchmark.running &&
          !this.photoMode.active &&
          !this.garageOpen &&
          (this.phase === 'playing' || this.phase === 'gameover')
        ) {
          e.preventDefault();
          if (this.replay.active) {
            this.exitReplay();
          } else {
            this.enterReplay(this.phase === 'gameover');
          }
          return;
        }
      }

      if (code === 'KeyT') {
        if (
          this.phase === 'playing' &&
          !this.photoMode.active &&
          !this.replay.active &&
          !this.garageOpen
        ) {
          e.preventDefault();
          this.toggleProTelemetry();
          return;
        }
      }

      if (code === 'KeyG') {
        if (
          !this.benchmark.running &&
          this.phase === 'playing' &&
          !this.photoMode.active &&
          !this.replay.active
        ) {
          e.preventDefault();
          this.toggleGarage();
          return;
        }
      }

      if (action === 'dyno-tune') {
        if (
          !this.benchmark.running &&
          this.phase === 'playing' &&
          !this.photoMode.active &&
          !this.replay.active
        ) {
          e.preventDefault();
          if (this.garageOpen && this.hud.getActiveGarageTab() === 'dyno') {
            this.toggleGarage(false);
          } else {
            if (!this.garageOpen) this.toggleGarage(true);
            this.hud.setGarageTab('dyno');
            this.hud.syncDynoData(
              this.vehicleId,
              this.tuneStore.getTune(this.vehicleId),
              this.garage.getSnapshot(),
              this.dropTestElapsed
            );
          }
          return;
        }
      }

      if (action === 'field-repair') {
        if (
          !this.benchmark.running &&
          this.phase === 'playing' &&
          !this.photoMode.active &&
          !this.replay.active &&
          this.damageModel.isSimulation()
        ) {
          e.preventDefault();
          this.performFieldRepair();
          return;
        }
      }

      if (this.replay.active && !this.photoMode.active) {
        if (code === 'Space') {
          e.preventDefault();
          this.replay.togglePlayPause();
        } else if (code === 'Digit1' || code === 'Numpad1') {
          e.preventDefault();
          this.replay.setSpeed(0.25);
        } else if (code === 'Digit2' || code === 'Numpad2') {
          e.preventDefault();
          this.replay.setSpeed(0.5);
        } else if (code === 'Digit3' || code === 'Numpad3') {
          e.preventDefault();
          this.replay.setSpeed(1.0);
        } else if (code === 'ArrowLeft' && !this.replay.playing) {
          e.preventDefault();
          this.replay.stepPausedFrames(-1);
        } else if (code === 'ArrowRight' && !this.replay.playing) {
          e.preventDefault();
          this.replay.stepPausedFrames(1);
        }
        return;
      }

      if (this.photoMode.active || this.garageOpen) {
        return;
      }

      if (
        (code === 'Space' ||
          code === 'ArrowUp' ||
          code === 'ArrowDown' ||
          code === 'ArrowLeft' ||
          code === 'ArrowRight') &&
        this.phase === 'playing'
      ) {
        e.preventDefault();
      }

      if (action === 'autoplay-toggle') {
        if (this.phase === 'playing') {
          e.preventDefault();
          this.toggleAutoplay();
          this.pushHudSnapshot();
          return;
        }
      }

      if (code === 'KeyC') {
        if (this.phase === 'playing') {
          e.preventDefault();
          this.cycleCamera();
          return;
        }
      }

      if (code === 'KeyR') {
        if (
          !this.benchmark.running &&
          (this.phase === 'playing' || this.phase === 'gameover' || this.phase === 'paused')
        ) {
          e.preventDefault();
          this.restartRun();
          return;
        }
      }

      if (code === 'KeyM') {
        e.preventDefault();
        this.toggleMute();
        return;
      }

      this.keysHeld.add(code);
    });

    window.addEventListener('keyup', (e) => {
      this.keysHeld.delete(e.code);
    });

    const clearInputs = () => {
      this.keysHeld.clear();
      this.pedalGasHeld = false;
      this.pedalBrakeHeld = false;
      this.pedalNitroHeld = false;
    };
    window.addEventListener('blur', clearInputs);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearInputs();
        this.visibilityPaused = true;
        this.audio.setPaused(true);
      } else {
        this.visibilityPaused = false;
        this.lastTimestamp = performance.now();
        this.accumulator = 0;
        this.audio.setPaused(
          this.phase === 'title' ||
            this.phase === 'paused' ||
            this.phase === 'gameover' ||
            this.photoMode.active ||
            this.garageOpen ||
            this.replay.active ||
            this.trackEditor.isOpen()
        );
      }
    });
  }

  private handleResize(): void {
    this.applyGraphicsSettings(this.graphicsPreset, this.resolutionScale);
    if (this.isSoftwareGl || !this.composer) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }

  private applyGraphicsSettings(preset: GraphicsPreset, scale: ResolutionScale): void {
    this.graphicsPreset = preset;
    this.resolutionScale = scale;

    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    const nativeDpr = Math.min(window.devicePixelRatio || 1, 3.0);
    const targetPr = this.isSoftwareGl ? 1 : Math.min(3.5, nativeDpr * scale);
    this.renderer.setPixelRatio(targetPr);
    this.renderer.setSize(w, h, false);

    if (this.composer && this.bloomPass) {
      this.composer.setPixelRatio(targetPr);
      this.composer.setSize(w, h);
      this.bloomPass.resolution.set(w, h);
      this.baseBloomStrength = preset === 'cinema' ? 0.42 : preset === 'ultra' ? 0.36 : 0.24;
      if (!this.photoMode.active) {
        this.bloomPass.strength = this.baseBloomStrength + this.nitroBloomBoost;
      }
      this.bloomPass.radius = preset === 'cinema' ? 0.5 : 0.44;
      this.bloomPass.threshold = 0.88;
    }

    if (!this.isSoftwareGl) {
      const shadowRes = preset === 'high' ? 2048 : 4096;
      if (this.keyLight.shadow.mapSize.width !== shadowRes) {
        this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
        this.keyLight.shadow.map?.dispose();
        this.keyLight.shadow.map = null;
      }
    }

    if (this.textures?.setPreset(preset)) {
      this.terrain.refreshTextures();
    }
    this.skyDome?.setPreset(preset, this.isSoftwareGl);
    this.scenery?.setPreset(preset);
    this.tireTracks?.setPreset(preset);
    this.weather?.setPreset(preset);
    this.postFx.setPreset(preset);
    this.postFx.setResolution(Math.round(w * targetPr), Math.round(h * targetPr));
  }

  private updateTimeOfDayLighting(dt: number, advanceCycle: boolean): void {
    if (advanceCycle && this.timeOfDayMode === 'dynamic') {
      this.timeOfDayElapsed += dt;
    }
    const tod = computeTimeOfDayLighting(this.biomeId, this.timeOfDayMode, this.timeOfDayElapsed);
    this.timeOfDayState = tod;

    this.skyDome.updateLighting(tod, this.simTime, this.camera.position, this.physics.x, this.physics.y);

    this.fog.color.set(tod.fogColor);
    this.fog.density = tod.fogDensity;

    this.keyLight.color.set(tod.keyLightColor);
    this.keyLight.intensity = tod.keyLightIntensity;
    this.hemiLight.color.set(tod.hemiSkyColor);
    this.hemiLight.groundColor.set(tod.hemiGroundColor);
    this.hemiLight.intensity = tod.hemiIntensity;
    this.rimLight.color.set(tod.rimLightColor);
    this.rimLight.intensity = tod.rimLightIntensity;

    this.vehicleRig.setNightBeamStrength(tod.nightFactor);

    // Volumetric Sun Shafts synced cleanly to Dawn/Golden sun angle
    const showShafts = !this.isSoftwareGl && this.graphicsPreset !== 'high';
    this.sunShaftGroup.visible = showShafts;
    if (showShafts) {
      const sunDir = this.skyDome.uniforms.uSunDir.value;
      const sunWarmth = Math.max(0, Math.min(1, (1 - tod.nightFactor * 1.35) * (1 - Math.abs(tod.sunElevation - 0.24) * 1.4)));
      const tilt = Math.atan2(sunDir.x, Math.max(0.25, sunDir.y)) * 0.45;
      for (let i = 0; i < this.sunShaftMeshes.length; i++) {
        const s = this.sunShaftMeshes[i];
        s.mat.color.set(tod.sunColor);
        s.mat.opacity = s.baseOpacity * sunWarmth;
        s.mesh.rotation.z = s.baseRot + tilt;
      }
    }

    // Performance-guarded PMREM reflection update (GPU only, at most once every 5.5s on big brightness shifts)
    if (!this.isSoftwareGl) {
      this.envBakeCooldown = Math.max(0, this.envBakeCooldown - dt);
      if (this.envBakeCooldown <= 0 && Math.abs(tod.brightness - this.lastEnvBrightness) > 0.34) {
        this.envBakeCooldown = 5.5;
        this.lastEnvBrightness = tod.brightness;
        const envScene = new THREE.Scene();
        envScene.background = new THREE.Color(tod.skyHorizon).lerp(
          new THREE.Color(tod.skyZenith),
          0.45
        );
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const nextEnv = pmrem.fromScene(envScene, 0.06).texture;
        pmrem.dispose();
        this.pmremEnvTex?.dispose();
        this.pmremEnvTex = nextEnv;
        this.scene.environment = nextEnv;
      }
    }
  }

  private updateDynamicWeather(dt: number, advanceLightning: boolean): void {
    const ws = computeDynamicWeatherState(
      this.simTime,
      this.hazardConfig.weatherMode,
      this.biomeId,
      getActiveTerrainSeedUint(),
      this.hazardConfig.intensity,
      this.weatherStateScratch
    );

    if (advanceLightning) {
      this.lightningCooldown = Math.max(0, this.lightningCooldown - dt);
      if (ws.lightningFlashDue && this.lightningCooldown <= 0) {
        this.lightningCooldown = 2.2;
        this.skyLightning.triggerStrike(
          this.camera.position.x,
          this.camera.position.y,
          getActiveTerrainSeedUint() + Math.floor(this.simTime * 10)
        );
        this.audio.playThunderRoll(ws.thunderDelaySec, 0.85);
        if (!this.hazardConfig.photosensitivitySafe) {
          this.postFx.triggerChromaticImpulse(0.0012);
        }
      }
    }

    const boltGlow = advanceLightning
      ? this.skyLightning.update(dt, this.camera.position.x, this.camera.position.y)
      : this.skyLightning.getCurrentGlow();
    const combinedLightning = Math.max(ws.lightningGlow, boltGlow);

    this.skyDome.setWeatherVisuals(ws.cloudDensityMult, ws.cloudDarken, combinedLightning);
    this.scenery.setWindStrength(ws.windSpeedMs, ws.windDirection);
    this.weather.applyDynamicFront(ws);
    this.hazards.setWeatherModifiers(ws.windSpeedMs, ws.windDirection, ws.globalGripMult);
  }

  private isPackDisabled(): boolean {
    return this.gameMode === 'eco-fuel' || this.benchmark.running;
  }

  private rebuildPackForState(): void {
    const disabled = this.isPackDisabled() || this.phase === 'title';
    this.rivals.rebuildPack(this.vehicleId, this.packConfig, this.biomeId, disabled);
    this.vehicleRig.setLaneZ(this.rivals.getPlayerLaneZ(this.packConfig, disabled));
  }

  private applyBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    this.skyDome.setBiome(biomeId);
    this.terrain.setBiome(biomeId);
    this.scenery.setBiome(biomeId);
    this.worldProps.setBiome(biomeId);
    this.tireTracks.setBiome(biomeId);
    this.weather.setBiome(biomeId);
    this.hazards.setBiome(biomeId);
    this.skyLightning.reset();
    this.rivals.setBiome(biomeId);
    this.particles.setBiome(biomeId);
    this.postFx.setBiome(biomeId);
    this.wear.setBiome(biomeId);
    this.audio.setBiome(biomeId);
    this.replay.buffer.reset();
    this.ghost.loadBiomeGhost(biomeId, this.seedCode);
    if (this.challenges.reportBiomeVisited(biomeId)) {
      this.audio.playAchievementChime();
      this.syncAchievementsHud();
    }
    this.updateTimeOfDayLighting(0, false);
    this.updateDynamicWeather(0, false);
  }

  private selectTimeOfDay(mode: TimeOfDayMode): void {
    this.timeOfDayMode = mode;
    this.updateTimeOfDayLighting(0, false);
    this.pushHudSnapshot();
  }

  private selectVehicle(id: VehicleId): void {
    this.vehicleId = id;
    this.garage.setSelectedVehicle(id);
    this.vehicleRig.setVehicle(id);
    this.vehicleRig.applyLivery(this.liveryStore.getLivery(id));
    this.vehicleRig.setNightBeamStrength(this.timeOfDayState?.nightFactor ?? 0);
    this.audio.setDrivetrain(VEHICLES[id].drivetrain);
    this.physics.switchVehicleKeepRun(id, this.garage.getMultipliers(id));
    const activeTune = this.tuneStore.getTune(id);
    this.physics.setProTune(activeTune);
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.dropTestElapsed = null;
    this.rebuildPackForState();
    this.syncGaragePreviewRig(0);
    this.vehicleRig.setWearState(this.wear.wearLevel, this.wear.wetnessLevel, this.biomeId);
    this.autoplayAI.reset();
    if (this.garageOpen) {
      this.hud.syncDynoData(id, activeTune, this.garage.getSnapshot(), this.dropTestElapsed);
    }
    this.pushHudSnapshot();
  }

  private syncAchievementsHud(): void {
    this.hud.syncAchievements(this.challenges.getAchievementList());
  }

  private washVehicle(): void {
    this.audio.unlock();
    if (this.wear.triggerWash()) {
      this.audio.playWashSpray();
      this.particles.spawnWashMistRing(this.physics.x, this.physics.y);
      this.vehicleRig.setWearState(this.wear.wearLevel, this.wear.wetnessLevel, this.biomeId);
      this.pushHudSnapshot();
    }
  }

  private selectGameMode(mode: GameModeId): void {
    if (this.gameMode === mode) return;
    this.gameMode = mode;
    this.challenges.setMode(mode);
    this.worldProps.setGameMode(mode);
    this.physics.setEcoFuelMode(mode === 'eco-fuel');
    this.terrain.setFuelSpacing(mode === 'eco-fuel' ? 1.35 : 1);
    const label =
      mode === 'time-attack'
        ? '1,000M SPRINT ARMED'
        : mode === 'eco-fuel'
        ? 'ECO-FUEL ENDURANCE ARMED'
        : 'ENDLESS CLIMB ARMED';
    this.challenges.enqueueToast('mode', label, `Seed ${this.seedCode} · ${BIOMES[this.biomeId].name}`, '#f59e0b');
    this.restartRun();
  }

  private applySeed(rawSeed: string): void {
    const nextSeed = setActiveTerrainSeed(rawSeed);
    this.seedCode = nextSeed;
    this.challenges.setSeedCode(nextSeed);
    this.challenges.enqueueToast(
      'mode',
      `TRACK SEED: ${nextSeed}`,
      'Deterministic mountain geometry & ghost updated',
      '#38bdf8'
    );
    this.restartRun();
  }

  private copySeedCode(): void {
    try {
      void navigator.clipboard?.writeText(this.seedCode);
    } catch {
      // Ignore restricted clipboard contexts
    }
    this.challenges.enqueueToast(
      'mode',
      `SEED COPIED: ${this.seedCode}`,
      'Share this code to race identical ridges',
      '#38bdf8'
    );
    this.pushHudSnapshot();
  }

  private toggleCas(): void {
    const cur = this.postFx.getConfig().casEnabled;
    this.postFx.setCasEnabled(!cur);
    this.pushHudSnapshot();
  }

  private updateAudioMixer(patch: Partial<AudioMixerConfig>): void {
    this.audio.unlock();
    this.audio.setMixer(patch);
    this.pushHudSnapshot();
  }

  private updateVehicleLivery(vehicleId: VehicleId, patch: Partial<VehicleLivery>): void {
    const updated = this.liveryStore.updateLivery(vehicleId, patch);
    if (vehicleId === this.vehicleId) {
      this.vehicleRig.applyLivery(updated);
      this.vehicleRig.setNightBeamStrength(this.timeOfDayState?.nightFactor ?? 0);
    }
    this.pushHudSnapshot();
  }

  private resetVehicleLivery(vehicleId: VehicleId): void {
    const reset = this.liveryStore.resetVehicleLivery(vehicleId);
    if (vehicleId === this.vehicleId) {
      this.vehicleRig.applyLivery(reset);
      this.vehicleRig.setNightBeamStrength(this.timeOfDayState?.nightFactor ?? 0);
    }
    this.pushHudSnapshot();
  }

  private updateVehicleProTune(vehicleId: VehicleId, tune: VehicleProTune): void {
    const saved = this.tuneStore.setTune(vehicleId, tune);
    if (vehicleId === this.vehicleId) {
      this.physics.setProTune(saved);
      if (this.garageOpen) {
        this.syncGaragePreviewRig(0);
      }
    }
    this.hud.syncDynoData(vehicleId, saved, this.garage.getSnapshot(), this.dropTestElapsed);
    this.pushHudSnapshot();
  }

  private resetVehicleProTune(vehicleId: VehicleId): void {
    const reset = this.tuneStore.resetVehicle(vehicleId);
    if (vehicleId === this.vehicleId) {
      this.physics.setProTune(reset);
      this.dropTestElapsed = 0;
      if (this.garageOpen) {
        this.syncGaragePreviewRig(0);
      }
    }
    this.hud.syncDynoData(vehicleId, reset, this.garage.getSnapshot(), this.dropTestElapsed);
    this.challenges.enqueueToast(
      'mode',
      'DYNO RESET TO STOCK',
      `${VEHICLES[vehicleId].name} · 1.00× Factory Baseline`,
      '#94a3b8'
    );
    this.pushHudSnapshot();
  }

  private triggerDynoDropTest(): void {
    this.audio.unlock();
    this.dropTestElapsed = 0.001;
    this.audio.playImpact(0.28);
    if (this.garageOpen) {
      this.hud.syncDynoData(
        this.vehicleId,
        this.tuneStore.getTune(this.vehicleId),
        this.garage.getSnapshot(),
        this.dropTestElapsed
      );
    }
  }

  private selectDamageModel(model: DamageModelId): void {
    if (this.damageModel.getModel() === model) return;
    this.damageModel.setModel(model);
    this.prefs.damageModel = model;
    saveUserPrefs(this.prefs);
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.worldProps.setPitStopMode(this.damageModel.isSimulation());
    this.worldProps.update(this.physics.x, this.physics.y, 0, 0, this.simTime, this.particles);
    this.challenges.enqueueToast(
      'mode',
      model === 'simulation' ? 'SIMULATION DAMAGE ARMED' : 'ARCADE DAMAGE MODE',
      model === 'simulation'
        ? '4-Subsystem wear active · Pit-Stops every 250m [F to Field Repair]'
        : 'Mechanical wear disabled · Unlimited chassis durability',
      model === 'simulation' ? '#f59e0b' : '#38bdf8'
    );
    this.pushHudSnapshot();
  }

  private performFieldRepair(): void {
    if (!this.damageModel.isSimulation()) return;
    const cost = this.damageModel.getFieldRepairCost();
    if (cost <= 0) {
      this.challenges.enqueueToast(
        'mode',
        'VEHICLE SYSTEMS OPTIMAL',
        'No emergency pit-stop service needed',
        '#10b981'
      );
      this.pushHudSnapshot();
      return;
    }
    if (!this.garage.spendCoins(cost)) {
      this.challenges.enqueueToast(
        'mode',
        `NEED ${cost} COINS FOR PIT REPAIR`,
        'Reach the next 250m Checkpoint gate for a free Pit-Stop',
        '#f43f5e'
      );
      this.pushHudSnapshot();
      return;
    }
    this.audio.unlock();
    const rep = this.damageModel.applyFullPitRepair('FIELD EMERGENCY REPAIR');
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.audio.playPitStopWrench();
    this.particles.spawnPitStopBurst(this.physics.x, this.physics.y, this.vehicleRig.getLaneZ());
    this.challenges.enqueueToast(
      'mode',
      `FIELD PIT REPAIR · -${cost} COINS`,
      `Restored +${rep.totalPointsRestored} pts across all 4 subsystems`,
      '#10b981'
    );
    this.pushHudSnapshot();
  }

  private syncGaragePreviewRig(realDt: number): void {
    if (!this.garageOpen) {
      this.vehicleRig.sync(this.physics, 1, 0);
      return;
    }
    const tune = this.tuneStore.getTune(this.vehicleId);
    const mults = resolveProTuneMultipliers(tune);
    let dropOffset = 0;
    if (this.dropTestElapsed !== null) {
      this.dropTestElapsed += realDt;
      if (this.dropTestElapsed > 2.6) {
        this.dropTestElapsed = null;
      } else {
        const metrics = computeDynoMetrics(
          VEHICLES[this.vehicleId],
          this.garage.getMultipliers(this.vehicleId),
          tune
        );
        dropOffset = evaluateDropTestDisplacement(
          this.dropTestElapsed,
          metrics.natFreqHz,
          metrics.dampingRatio,
          0.26
        );
      }
      if (this.hud.getActiveGarageTab() === 'dyno') {
        this.hud.redrawDynoCanvas(this.dropTestElapsed);
      }
    }
    const stanceLift = (mults.rideHeightMult - 1.0) * 0.45 + dropOffset;
    const stancePitch = -tune.cogBias * 0.055;
    this.vehicleRig.sync(this.physics, 1, 0, stanceLift, stancePitch);
  }

  private purchaseUpgrade(vehicleId: VehicleId, stat: UpgradeStatKey): void {
    const res = this.garage.purchaseUpgrade(vehicleId, stat);
    if (res.ok) {
      this.audio.unlock();
      this.audio.playCoin();
      if (vehicleId === this.vehicleId) {
        this.physics.setUpgrades(this.garage.getMultipliers(vehicleId));
      }
      if (this.garage.hasAnyMaxedStat() && this.challenges.reportMaxedStat()) {
        this.audio.playAchievementChime();
        this.syncAchievementsHud();
      }
      this.pushHudSnapshot();
    }
  }

  private selectAiPersonality(id: AiPersonalityId): void {
    this.prefs.aiPersonality = id;
    saveUserPrefs(this.prefs);
    this.pushHudSnapshot();
  }

  private toggleSkipIntro(): void {
    this.prefs.skipIntroScreen = !this.prefs.skipIntroScreen;
    saveUserPrefs(this.prefs);
    this.pushHudSnapshot();
  }

  private toggleShowGpuMemory(): void {
    this.prefs.showGpuMemory = !this.prefs.showGpuMemory;
    saveUserPrefs(this.prefs);
    if (this.prefs.showGpuMemory) {
      this.gpuMemorySnap = captureMemorySnapshot(this.renderer);
    }
    this.pushHudSnapshot();
  }

  private updatePackConfig(patch: Partial<PackRaceConfig>): void {
    const prevCount = this.packConfig.rivalCount;
    const prevCollision = this.packConfig.collisionMode;
    this.packConfig = { ...this.packConfig, ...patch, version: 1 };
    savePackConfig(this.packConfig);
    if (
      patch.rivalCount !== undefined && patch.rivalCount !== prevCount ||
      patch.collisionMode !== undefined && patch.collisionMode !== prevCollision
    ) {
      this.rebuildPackForState();
      if (this.phase === 'playing') {
        this.rivals.resetPositions(this.physics.x, this.packConfig, this.biomeId);
      }
    }
    this.pushHudSnapshot();
  }

  private updateHazardConfig(patch: Partial<HazardConfig>): void {
    const prevIntensity = this.hazardConfig.intensity;
    this.hazardConfig = { ...this.hazardConfig, ...patch };
    saveHazardConfig(this.hazardConfig);
    this.weather.setWeatherMode(this.hazardConfig.weatherMode);
    this.hazards.setConfig(this.hazardConfig);
    this.skyLightning.setPhotosensitivitySafe(this.hazardConfig.photosensitivitySafe);
    if (prevIntensity !== this.hazardConfig.intensity) {
      this.worldProps.setHazardsIntensity(this.hazardConfig.intensity);
      this.worldProps.reset();
      this.worldProps.update(this.physics.x, this.physics.y, 0, 0, this.simTime, this.particles);
      this.rockslideWarningActive = false;
      this.activeHazardTag = '';
    }
    this.updateDynamicWeather(0, false);
    this.pushHudSnapshot();
  }

  private startBenchmark(): void {
    if (this.benchmark.running) return;
    if (this.photoMode.active) this.togglePhotoMode(false);
    if (this.replay.active) this.replay.exit();
    this.garageOpen = false;
    this.hud.toggleDrawer(false);
    this.hud.toggleControlsModal(false);

    this.benchmark.start({
      biomeId: this.biomeId,
      gameMode: this.gameMode,
      seedCode: this.seedCode,
      weatherMode: this.weather.getWeatherMode(),
      timeOfDayMode: this.timeOfDayMode,
      packConfig: { ...this.packConfig },
      hazardConfig: { ...this.hazardConfig },
      cameraMode: this.cameraMode,
      autoplay: this.autoplayEnabled,
      damageModel: this.damageModel.getModel(),
    });

    this.seedCode = setActiveTerrainSeed(BENCHMARK_SEED);
    this.gameMode = 'endless';
    this.cameraMode = 'director';
    this.damageModel.setModel('arcade');
    this.physics.setDamageModifiers(null);
    this.worldProps.setPitStopMode(false);
    this.hazardConfig = {
      intensity: 'off',
      weatherMode: 'dynamic-fronts',
      photosensitivitySafe: this.hazardConfig.photosensitivitySafe,
    };
    this.hazards.setSuspended(true);
    this.worldProps.setHazardsIntensity('off');
    this.weather.setWeatherMode('dynamic-fronts');
    this.timeOfDayMode = 'dynamic';
    this.timeOfDayElapsed = 0;
    this.autoplayEnabled = true;
    this.restartRun();
  }

  private restoreBenchmarkSnapshot(snap: BenchmarkSnapshotState | null): void {
    if (!snap) return;
    this.seedCode = setActiveTerrainSeed(snap.seedCode);
    this.gameMode = snap.gameMode;
    this.hazardConfig = { ...snap.hazardConfig };
    saveHazardConfig(this.hazardConfig);
    this.hazards.setSuspended(false);
    this.hazards.setConfig(this.hazardConfig);
    this.worldProps.setHazardsIntensity(this.hazardConfig.intensity);
    this.skyLightning.setPhotosensitivitySafe(this.hazardConfig.photosensitivitySafe);
    this.weather.setWeatherMode(this.hazardConfig.weatherMode);
    this.timeOfDayMode = snap.timeOfDayMode;
    this.cameraMode = snap.cameraMode;
    this.autoplayEnabled = snap.autoplay;
    this.packConfig = snap.packConfig;
    const restoredDm = snap.damageModel ?? this.prefs.damageModel ?? 'arcade';
    this.damageModel.setModel(restoredDm);
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.worldProps.setPitStopMode(this.damageModel.isSimulation());
    if (snap.biomeId !== this.biomeId) {
      this.applyBiome(snap.biomeId);
    }
    this.restartRun();
  }

  private finishBenchmark(): void {
    const info = this.renderer.info.render;
    const report = this.benchmark.finalizeReport(
      this.gpuName,
      this.isSoftwareGl,
      this.graphicsPreset,
      this.resolutionScale,
      this.renderer.domElement.width,
      this.renderer.domElement.height,
      info.calls,
      info.triangles
    );
    const snap = this.benchmark.stop();
    this.restoreBenchmarkSnapshot(snap);
    this.benchmark.openScorecard(report);
    this.pushHudSnapshot();
  }

  private abortBenchmark(): void {
    if (!this.benchmark.running) return;
    const snap = this.benchmark.stop();
    this.restoreBenchmarkSnapshot(snap);
    this.pushHudSnapshot();
  }

  private resetGarageSave(): void {
    this.garage.resetSave();
    this.liveryStore.resetAll();
    this.vehicleId = this.garage.getSelectedVehicle();
    this.vehicleRig.setVehicle(this.vehicleId);
    this.vehicleRig.applyLivery(this.liveryStore.getLivery(this.vehicleId));
    this.vehicleRig.setNightBeamStrength(this.timeOfDayState?.nightFactor ?? 0);
    this.audio.setDrivetrain(VEHICLES[this.vehicleId].drivetrain);
    this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
    this.physics.setProTune(this.tuneStore.getTune(this.vehicleId));
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.rebuildPackForState();
    this.vehicleRig.sync(this.physics, 1, 0);
    this.pushHudSnapshot();
  }

  private getGhostScopeKey(): string {
    return this.activeCustomBlueprint
      ? `CUSTOM-${this.activeCustomBlueprint.id}`
      : this.seedCode;
  }

  private openTrackEditor(): void {
    if (this.benchmark.running) return;
    if (this.photoMode.active) this.togglePhotoMode(false);
    if (this.replay.active) this.exitReplay();
    if (this.garageOpen) this.toggleGarage(false);
    this.hud.toggleDrawer(false);
    this.hud.toggleControlsModal(false);
    if (this.activeCustomBlueprint && (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'gameover')) {
      this.trackEditor.setLastRunPin(this.physics.distance, this.activeCustomBlueprint.id);
    }
    this.trackEditor.open();
  }

  private playCustomTrack(blueprint: CustomTrackBlueprint, withAutoplay: boolean): void {
    const compiled = compileCustomTrack(blueprint);
    this.activeCustomBlueprint = compiled.blueprint;
    setActiveCustomTrack(compiled);
    this.replay.buffer.setTrackScope(compiled.blueprint.id);

    if (compiled.blueprint.biomeId !== this.biomeId) {
      this.applyBiome(compiled.blueprint.biomeId);
    }
    this.timeOfDayMode = compiled.blueprint.timeOfDay;
    this.hazardConfig = {
      ...this.hazardConfig,
      weatherMode: compiled.blueprint.weatherMode,
    };
    this.hazards.setConfig(this.hazardConfig);
    this.weather.setWeatherMode(compiled.blueprint.weatherMode);

    this.autoplayEnabled = withAutoplay;
    this.restartRun();
    this.challenges.enqueueToast(
      'mode',
      `CUSTOM TRACK · ${compiled.blueprint.name.toUpperCase()}`,
      `Goal ${Math.round(compiled.blueprint.goalX)}m · ${withAutoplay ? 'Live AI Drive' : 'Manual Test-Drive'}`,
      '#F2D7EE'
    );
    this.pushHudSnapshot();
  }

  private exitCustomTrack(): void {
    if (!this.activeCustomBlueprint) return;
    this.activeCustomBlueprint = null;
    setActiveCustomTrack(null);
    this.replay.buffer.setTrackScope(null);
    this.trackEditor.setLastRunPin(null, null);
    this.restartRun();
    this.challenges.enqueueToast(
      'mode',
      'PROCEDURAL WORLD RESTORED',
      `Seed ${this.seedCode}`,
      '#38bdf8'
    );
    this.pushHudSnapshot();
  }

  private selectBiome(id: BiomeId): void {
    const ghostScope = this.getGhostScopeKey();
    if (this.phase === 'playing') {
      this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance, ghostScope);
    }
    this.applyBiome(id);
    this.ghost.startNewRun(id, ghostScope);
    this.pushHudSnapshot();
  }

  private startGame(withAutoplay: boolean): void {
    this.autoplayEnabled = withAutoplay;
    this.restartRun();
  }

  private restartRun(): void {
    if (this.photoMode.active) {
      this.togglePhotoMode(false);
    }
    if (this.replay.active) {
      this.replay.exit();
    }
    const ghostScope = this.getGhostScopeKey();
    if (this.phase === 'playing' || this.phase === 'gameover') {
      this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance, ghostScope);
    }
    this.garageOpen = false;
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.pedalNitroHeld = false;
    this.physics.setEcoFuelMode(this.gameMode === 'eco-fuel');
    this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
    this.physics.setProTune(this.tuneStore.getTune(this.vehicleId));
    this.damageModel.reset();
    this.damageSmokeTimer = 0;
    this.geyserDamageCooldown = 0;
    this.dropTestElapsed = null;
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.physics.reset(this.vehicleId);
    this.autoplayAI.reset();
    this.director.reset();
    this.combos.reset();
    this.challenges.resetRunSprint();
    this.wear.resetRun();
    this.vehicleRig.setWearState(0, 0, this.biomeId);
    this.slowMoActive = false;
    this.runElapsed = 0;
    this.lastBrakeInput = 0;
    this.replay.buffer.setTrackScope(this.activeCustomBlueprint?.id ?? null);
    this.replay.buffer.reset();
    this.proTelemetry.resetHistory();
    this.ghost.startNewRun(this.biomeId, ghostScope);
    this.terrain.setFuelSpacing(this.gameMode === 'eco-fuel' ? 1.35 : 1);
    this.terrain.resetCollectibles();
    this.terrain.update(0, this.simTime);
    this.scenery.update(0, this.simTime);
    this.worldProps.setGameMode(this.gameMode);
    this.worldProps.reset();
    this.hazards.reset();
    this.skyLightning.reset();
    this.rockslideWarningActive = false;
    this.activeHazardTag = '';
    this.boulderRumbleCooldown = 0;
    this.iceSlipSfxCooldown = 0;
    this.lightningCooldown = 0;
    this.tireTracks.reset();
    this.weather.reset();
    this.lastComboText = '';
    this.lastComboAge = 99;
    this.gameOverTimer = 0;
    this.shakeTrauma = 0;
    this.setPhase('playing');
    this.rebuildPackForState();
    this.rivals.resetPositions(this.physics.x, this.packConfig, this.biomeId);
    this.audio.setSlipstreamLevel(0);
    this.updateDynamicWeather(0, false);
    this.pushHudSnapshot();
  }

  private returnToTitle(): void {
    if (this.benchmark.running) {
      this.abortBenchmark();
      return;
    }
    if (this.photoMode.active) {
      this.togglePhotoMode(false);
    }
    if (this.replay.active) {
      this.replay.exit();
    }
    if (this.phase === 'playing' || this.phase === 'gameover') {
      this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance, this.seedCode);
    }
    this.garageOpen = false;
    this.autoplayEnabled = false;
    this.physics.setEcoFuelMode(this.gameMode === 'eco-fuel');
    this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
    this.physics.setProTune(this.tuneStore.getTune(this.vehicleId));
    this.damageModel.reset();
    this.damageSmokeTimer = 0;
    this.geyserDamageCooldown = 0;
    this.dropTestElapsed = null;
    this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
    this.physics.reset(this.vehicleId);
    this.autoplayAI.reset();
    this.director.reset();
    this.combos.reset();
    this.challenges.resetRunSprint();
    this.wear.resetRun();
    this.vehicleRig.setWearState(0, 0, this.biomeId);
    this.slowMoActive = false;
    this.runElapsed = 0;
    this.lastBrakeInput = 0;
    this.replay.buffer.reset();
    this.proTelemetry.resetHistory();
    this.ghost.startNewRun(this.biomeId, this.seedCode);
    this.terrain.resetCollectibles();
    this.worldProps.reset();
    this.hazards.reset();
    this.skyLightning.reset();
    this.rockslideWarningActive = false;
    this.activeHazardTag = '';
    this.tireTracks.reset();
    this.weather.reset();
    this.setPhase('title');
    this.rebuildPackForState();
    this.audio.setSlipstreamLevel(0);
    this.updateDynamicWeather(0, false);
  }

  private togglePause(): void {
    if (this.photoMode.active) {
      this.togglePhotoMode(false);
      return;
    }
    if (this.garageOpen) {
      this.toggleGarage(false);
      return;
    }
    if (this.phase === 'playing') {
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      this.setPhase('playing');
    }
  }

  private toggleGarage(force?: boolean): void {
    const next = force !== undefined ? force : !this.garageOpen;
    if (next === this.garageOpen) return;
    if (next && this.phase !== 'playing') return;

    this.garageOpen = next;
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.pedalNitroHeld = false;
    this.garageDragging = false;

    if (next) {
      this.garageSavedCamPos.copy(this.camPos);
      this.garageSavedCamTarget.copy(this.camTarget);
      this.garageSavedFov = this.currentFov;
      this.garageYaw = 0.72;
      this.garagePitch = 0.22;
      this.garageZoom = 8.4;
      this.garageAutoSpin = true;
      this.hud.toggleDrawer(false);
      this.audio.setPaused(true);
      this.dropTestElapsed = null;
      this.syncGaragePreviewRig(0);
      this.hud.syncDynoData(
        this.vehicleId,
        this.tuneStore.getTune(this.vehicleId),
        this.garage.getSnapshot(),
        this.dropTestElapsed
      );
      this.proTelemetry.update(null, 0, this.resolutionScale, false);
      const packSnap = this.getCurrentPackSummary();
      this.raceHud.update(
        packSnap,
        [],
        this.physics.x,
        this.camera,
        window.innerWidth,
        window.innerHeight,
        false,
        false
      );
      this.raceTelemetry.update(packSnap, false);
    } else {
      // Restore exact gameplay camera framing & apply upgrades/tune immediately
      this.dropTestElapsed = null;
      this.camPos.copy(this.garageSavedCamPos);
      this.camTarget.copy(this.garageSavedCamTarget);
      this.currentFov = this.garageSavedFov;
      this.camera.fov = this.garageSavedFov;
      this.camera.updateProjectionMatrix();
      this.garageSpotlight.intensity = 0;
      this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
      this.physics.setProTune(this.tuneStore.getTune(this.vehicleId));
      this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
      this.vehicleRig.sync(this.physics, 1, 0);
      this.accumulator = 0;
      this.lastTimestamp = performance.now();
      this.audio.setPaused(this.phase === 'paused' || this.phase === 'gameover');
    }
    this.pushHudSnapshot();
  }

  private setPhase(next: GamePhase): void {
    this.phase = next;
    document.body.dataset.state = next;
    this.audio.setPaused(
      next === 'title' ||
        next === 'paused' ||
        next === 'gameover' ||
        this.photoMode.active ||
        this.garageOpen ||
        this.visibilityPaused
    );
    if (next !== 'playing') {
      this.garageOpen = false;
      this.hud.toggleDrawer(false);
    }
  }

  private toggleAutoplay(): void {
    this.autoplayEnabled = !this.autoplayEnabled;
    this.autoplayAI.reset();
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['action', 'chase', 'side', 'director'];
    const idx = order.indexOf(this.cameraMode);
    this.cameraMode = order[(idx + 1) % order.length];
    if (this.cameraMode === 'director') {
      this.director.reset();
      this.slowMoEnabled = true;
    }
    this.pushHudSnapshot();
  }

  private toggleWeather(): void {
    const order: WeatherModeId[] = ['clear', 'dynamic-fronts', 'storm-lock'];
    const cur = this.hazardConfig.weatherMode;
    const next = order[(order.indexOf(cur) + 1) % order.length] ?? 'dynamic-fronts';
    this.updateHazardConfig({ weatherMode: next });
  }

  private toggleGhost(): void {
    this.ghost.setEnabled(!this.ghost.enabled, this.biomeId, this.seedCode);
    this.pushHudSnapshot();
  }

  private toggleProTelemetry(): void {
    this.proTelemetryOpen = !this.proTelemetryOpen;
    this.proTelemetry.setVisible(this.proTelemetryOpen);
    this.pushHudSnapshot();
  }

  private enterReplay(fromGameOver: boolean): void {
    if (this.replay.active || !this.replay.canEnter()) return;
    if (this.photoMode.active) {
      this.photoMode.exit();
    }
    this.garageOpen = false;
    this.hud.toggleDrawer(false);
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.pedalNitroHeld = false;
    this.audio.setPaused(true);

    const liveSnapshot: LiveStateSnapshot = {
      x: this.physics.x,
      y: this.physics.y,
      angle: this.physics.angle,
      wheelOffsets: this.physics.wheels.map((w) => w.compression),
      wheelSpins: this.physics.wheels.map((w) => w.spinAngle),
      camPos: this.camPos.clone(),
      camTarget: this.camTarget.clone(),
      camFov: this.currentFov,
      nightFactor: this.timeOfDayState?.nightFactor ?? 0,
    };

    if (this.replay.enter(liveSnapshot, fromGameOver)) {
      this.audio.setReplayAttenuation(true);
      this.pushHudSnapshot();
    }
  }

  private exitReplay(): void {
    if (!this.replay.active) return;
    if (this.photoMode.active) {
      this.photoMode.exit();
    }
    this.audio.setReplayAttenuation(false);
    const live = this.replay.exit();
    if (live) {
      this.vehicleRig.syncPose(
        live.x,
        live.y,
        live.angle,
        live.wheelOffsets,
        live.wheelSpins,
        0,
        true
      );
      this.vehicleRig.setNightBeamStrength(live.nightFactor);
      this.camPos.copy(live.camPos);
      this.camTarget.copy(live.camTarget);
      this.currentFov = live.camFov;
      this.camera.position.copy(live.camPos);
      this.camera.lookAt(live.camTarget);
      this.camera.fov = live.camFov;
      this.camera.updateProjectionMatrix();
      this.terrain.update(live.x, this.simTime);
      this.ghost.updatePlayback(
        live.x,
        live.y,
        this.runElapsed,
        this.simTime,
        this.phase === 'playing'
      );
    }
    this.accumulator = 0;
    this.lastTimestamp = performance.now();
    this.updateDynamicWeather(0, false);
    this.hazards.syncVisuals(this.simTime);
    this.audio.setPaused(this.phase === 'paused' || this.phase === 'gameover' || this.garageOpen);
    this.pushHudSnapshot();
  }

  private cyclePhotoFocusTarget(): { label: string; x: number; y: number; z: number } | null {
    const targets = this.replay.active
      ? (() => {
          const f = this.replay.sampleCurrent();
          const list = [
            { label: 'Focus: Player', x: f.chassisX, y: f.chassisY, z: f.playerLaneZ },
          ];
          const states = this.rivals.getRuntimeStates(f.chassisX);
          for (let i = 0; i < states.length; i++) {
            const snap = f.rivals[i];
            if (snap && snap.active) {
              list.push({
                label: `Focus: ${states[i].identity.name}`,
                x: snap.x,
                y: snap.y,
                z: snap.laneZ,
              });
            }
          }
          return list;
        })()
      : this.rivals.getPhotoFocusTargets(
          this.physics.x,
          this.physics.y,
          this.vehicleRig.getLaneZ()
        );
    if (targets.length === 0) return null;
    this.photoFocusIdx = (this.photoFocusIdx + 1) % targets.length;
    return targets[this.photoFocusIdx];
  }

  private togglePhotoMode(force?: boolean): void {
    const next = force !== undefined ? force : !this.photoMode.active;
    if (next === this.photoMode.active) return;

    if (next) {
      if (this.phase !== 'playing' && !this.replay.active) return;
      this.hazards.setFrozen(true);
      this.garageOpen = false;
      this.photoFocusIdx = 0;
      this.keysHeld.clear();
      this.pedalGasHeld = false;
      this.pedalBrakeHeld = false;
      this.pedalNitroHeld = false;
      this.hud.toggleDrawer(false);
      this.shakeTrauma = 0;
      this.audio.setPaused(true);

      if (this.replay.active) {
        this.replay.playing = false;
        this.replay.showBar(false);
        const f = this.replay.sampleCurrent();
        this.replaySavedFov = this.camera.fov;
        this.photoMode.enter(
          f.chassisX,
          f.chassisY,
          new THREE.Vector3(f.camTargetX, f.camTargetY, f.camTargetZ),
          f.playerLaneZ
        );
      } else {
        this.camera.fov = this.baseFov;
        this.camera.updateProjectionMatrix();
        this.photoMode.enter(
          this.physics.x,
          this.physics.y,
          this.camTarget,
          this.vehicleRig.getLaneZ()
        );
      }
    } else {
      const restored = this.photoMode.exit();
      this.camPos.copy(restored.pos);
      this.camTarget.copy(restored.target);
      if (this.replay.active) {
        this.camera.fov = this.replaySavedFov;
        this.camera.updateProjectionMatrix();
        this.replay.showBar(true);
      } else {
        this.currentFov = this.baseFov;
        this.camera.fov = this.baseFov;
        this.camera.updateProjectionMatrix();
        this.accumulator = 0;
        this.lastTimestamp = performance.now();
        this.audio.setPaused(this.phase === 'paused' || this.phase === 'gameover');
      }
      this.hazards.setFrozen(false);
    }
    this.pushHudSnapshot();
  }

  private toggleMute(): void {
    this.audio.unlock();
    this.audio.setMixer({ muted: !this.audio.muted });
    this.pushHudSnapshot();
  }

  private readManualInput(): ControlInput {
    const gas =
      this.pedalGasHeld ||
      this.keysHeld.has('KeyD') ||
      this.keysHeld.has('KeyW') ||
      this.keysHeld.has('ArrowRight') ||
      this.keysHeld.has('ArrowUp');

    const brake =
      this.pedalBrakeHeld ||
      this.keysHeld.has('KeyA') ||
      this.keysHeld.has('KeyS') ||
      this.keysHeld.has('ArrowLeft') ||
      this.keysHeld.has('ArrowDown');

    const nitro =
      this.pedalNitroHeld ||
      this.keysHeld.has('ShiftLeft') ||
      this.keysHeld.has('ShiftRight') ||
      this.keysHeld.has('Space');

    const lean = this.keysHeld.has('KeyQ') ? 1 : 0;

    this.hud.setPedalVisual(gas, brake, nitro);

    return {
      throttle: gas ? 1 : 0,
      brake: brake ? 1 : 0,
      lean,
      nitro,
    };
  }

  private stepSimulation(dt: number, realDt: number): void {
    if (this.phase === 'paused' || this.garageOpen) {
      this.audio.updateContinuous(1100, 0, 0, false, false);
      if (this.garageOpen) {
        if (this.wear.washTimer > 0) {
          const wRes = this.wear.step(realDt, 0, 0, 0, 0);
          this.vehicleRig.setWearState(wRes.wearLevel, wRes.wetnessLevel, this.biomeId);
        }
        this.syncGaragePreviewRig(realDt);
      }
      return;
    }

    if (this.phase === 'gameover') {
      this.audio.updateContinuous(1100, 0, 0, false);
      if (this.autoplayEnabled && this.autoRestartEnabled) {
        this.gameOverTimer += dt;
        if (this.gameOverTimer > 2.2) {
          this.restartRun();
        }
      }
      return;
    }

    // In 'title' phase, run live AI demo cruise seamlessly across the terrain!
    const isTitleDemo = this.phase === 'title';
    const useAI = isTitleDemo || this.autoplayEnabled;

    this.boulderRumbleCooldown = Math.max(0, this.boulderRumbleCooldown - dt);
    this.iceSlipSfxCooldown = Math.max(0, this.iceSlipSfxCooldown - dt);

    this.accumulator += dt;
    let activeInput: ControlInput = { throttle: 0, brake: 0, lean: 0 };
    const aiStyle: AiPersonalityId = isTitleDemo
      ? 'stunt-showman'
      : this.benchmark.running
        ? 'stunt-showman'
        : this.prefs.aiPersonality;

    while (this.accumulator >= FIXED_DT) {
      this.accumulator -= FIXED_DT;
      const nearby = this.terrain.getNearbyCollectibles(this.physics.x);
      const bridgeLoads =
        !isTitleDemo && this.rivals.getActiveCount() > 0
          ? this.rivals.getBridgeLoadPoints(this.physics)
          : undefined;

      const playerLaneZNow = this.vehicleRig.getLaneZ();
      if (!isTitleDemo) {
        this.rivals.fillHazardCarQueries(this.hazardCarsScratch, this.physics, playerLaneZNow);
        this.hazards.stepFixed(
          FIXED_DT,
          this.simTime,
          this.hazardCarsScratch,
          this.particles,
          this.hazardEventsScratch
        );
        const hEv = this.hazardEventsScratch;
        this.rockslideWarningActive = hEv.rockslideWarningActive;
        this.activeHazardTag = hEv.activeHazardTag;
        if (hEv.boulderHitPlayer) {
          this.audio.playImpact(0.45 + hEv.boulderImpactStrength * 0.5);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.35);
          this.postFx.triggerChromaticImpulse(0.0028);
          if (this.damageModel.isSimulation()) {
            const lost = this.damageModel.applyBoulderImpact(0.5 + hEv.boulderImpactStrength * 0.65);
            if (lost > 3) this.audio.playDamageCrunch(Math.min(1, lost / 22));
          }
        }
        if (hEv.boulderRumbleGain > 0.12 && this.boulderRumbleCooldown <= 0) {
          this.boulderRumbleCooldown = 0.45;
          this.audio.playRockslideRumble(hEv.boulderRumbleGain);
        }
        if (hEv.bridgeSnapCount > 0) {
          this.audio.playBridgeSnap();
        }
        if (hEv.geyserTelegraphStarted) {
          this.audio.playGeyserHiss();
        }
        if (hEv.geyserEruptionStarted) {
          this.audio.playGeyserRoar();
        }
        if (hEv.iceSlipActive && this.iceSlipSfxCooldown <= 0) {
          this.iceSlipSfxCooldown = 0.28;
          this.audio.playIceSlipTick();
        }
      } else {
        this.rockslideWarningActive = false;
        this.activeHazardTag = '';
      }

      const playerEnv = this.hazards.getEnvModifiersForCar(0, this.physics);
      if (this.geyserDamageCooldown > 0) {
        this.geyserDamageCooldown = Math.max(0, this.geyserDamageCooldown - FIXED_DT);
      }
      if (
        !isTitleDemo &&
        this.damageModel.isSimulation() &&
        (playerEnv.externalAccelY ?? 0) > 6 &&
        this.geyserDamageCooldown <= 0
      ) {
        this.geyserDamageCooldown = 1.6;
        const gLost = this.damageModel.applyGeyserBlast(0.75);
        if (gLost > 2.5) this.audio.playDamageCrunch(Math.min(0.85, gLost / 14));
      }

      if (useAI) {
        const slipInfo = this.rivals.slipstream;
        const closeTraffic = this.rivals.getPlayerTrafficContext(
          this.physics,
          this.packConfig.collisionMode === 'same-lane-contact'
        );
        const packCtx: AutoplayPackContext | undefined =
          this.rivals.getActiveCount() > 0
            ? {
                inSlipstream: slipInfo.active,
                slipstreamCharge: slipInfo.charge,
                rivalAheadClose:
                  closeTraffic.rivalAheadClose ||
                  (slipInfo.active &&
                    slipInfo.distanceMeters !== null &&
                    slipInfo.distanceMeters < 11),
                gapToAheadMeters: slipInfo.distanceMeters ?? closeTraffic.gapToAheadMeters,
              }
            : undefined;
        const hazCtx = !isTitleDemo
          ? this.hazards.getAIHazardTelemetryForCar(this.physics)
          : undefined;
        const dmgCtx =
          !isTitleDemo && this.damageModel.isSimulation()
            ? this.damageModel.getAutoplayContext()
            : undefined;
        const ai = this.autoplayAI.compute(
          this.physics,
          nearby,
          FIXED_DT,
          this.gameMode === 'eco-fuel',
          aiStyle,
          packCtx,
          hazCtx,
          dmgCtx
        );
        activeInput = ai.input;
        this.aiStateLabel = ai.stateLabel;
      } else {
        activeInput = this.readManualInput();
        this.aiStateLabel = 'MANUAL';
      }

      this.physics.setDamageModifiers(
        isTitleDemo ? null : this.damageModel.getPhysicsModifiers()
      );
      const prevRunCoins = this.physics.coins;
      const events = this.physics.step(activeInput, nearby, FIXED_DT, bridgeLoads, playerEnv);

      if (!isTitleDemo) {
        this.rivalContactsScratch.length = 0;
        const packEvents = this.rivals.stepFixed(
          FIXED_DT,
          this.physics,
          nearby,
          this.packConfig,
          this.gameMode,
          this.runElapsed,
          this.challenges.sprintFinished,
          bridgeLoads ?? [],
          this.rivalContactsScratch,
          this.hazards,
          playerEnv,
          this.activeCustomBlueprint ? this.activeCustomBlueprint.goalX : 1000
        );
        if (packEvents.playerTookLead || packEvents.playerOvertakeEvent) {
          this.audio.playPositionOvertake(packEvents.playerTookLead);
        }
        for (let c = 0; c < this.rivalContactsScratch.length; c++) {
          const ev = this.rivalContactsScratch[c];
          this.particles.spawnFlameOrSpark(ev.x, ev.y, 0, 0, 1.5, true);
          this.audio.playSoftBump(ev.impulse);
          this.postFx.triggerChromaticImpulse(0.0018);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.16);
          if (this.damageModel.isSimulation()) {
            this.damageModel.applySoftContactBump(ev.impulse);
          }
        }
      }

      if (isTitleDemo && (this.physics.wrecked || this.physics.fuel < 15)) {
        // Keep title showcase endlessly alive
        this.physics.fuel = this.physics.getEffectiveFuelCapacity();
        if (this.physics.wrecked) {
          this.physics.reset(this.vehicleId);
          this.terrain.resetCollectibles();
        }
      }

      if (!isTitleDemo) {
        this.runElapsed += FIXED_DT;
        this.ghost.recordStep(this.physics, FIXED_DT);
        if (this.gameMode === 'time-attack' && !this.challenges.sprintFinished) {
          this.challenges.sprintElapsedSec = this.runElapsed;
        }

        const gainedCoins = this.physics.coins - prevRunCoins;
        if (gainedCoins > 0) {
          this.garage.addCoins(gainedCoins);
        }
        if (events.collectedCoins > 0) this.audio.playCoin();
        if (events.collectedFuel > 0) {
          this.audio.playFuel();
          if (this.damageModel.isSimulation() && this.activeCustomBlueprint) {
            const patchRep = this.damageModel.applyCustomFuelPatch(22);
            if (patchRep.repaired) {
              this.audio.playPitStopWrench();
              this.particles.spawnPitStopBurst(this.physics.x, this.physics.y, playerLaneZNow);
              this.challenges.enqueueToast(
                'mode',
                'FIELD PATCH APPLIED',
                `+${patchRep.totalPointsRestored} pts mechanical integrity restored`,
                '#10b981'
              );
            }
          }
        }
        if (this.damageModel.isSimulation()) {
          const dmgTick = this.damageModel.stepFixed(
            FIXED_DT,
            this.physics.rpm,
            activeInput.throttle,
            this.physics.nitroActive,
            this.physics.turboHeat,
            this.physics.lastAvgSkid,
            Math.hypot(this.physics.vx, this.physics.vy),
            this.physics.tuneMults.pressureMult
          );
          if (dmgTick.sputterTriggered) {
            this.audio.playEngineSputter();
          }
        }
        if (events.landingImpact > 0.25) {
          this.audio.playImpact(events.landingImpact);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + events.landingImpact * 0.48);
          if (events.landingImpact > 0.45) {
            this.postFx.triggerLandingImpact(events.landingImpact);
          }
          if (this.damageModel.isSimulation() && events.landingImpact > 0.38) {
            const lost = this.damageModel.applyLandingImpact(
              events.landingImpact,
              this.physics.tuneMults.bumpAbsorbMult
            );
            if (lost > 4.5) {
              this.audio.playDamageCrunch(Math.min(1, lost / 18));
            }
          }
        }
        if (events.roofScrape > 0.15) {
          this.audio.playImpact(events.roofScrape);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.45);
          this.particles.spawnFlameOrSpark(this.physics.x, this.physics.y + 0.8, 0, -this.physics.vx * 0.4, 2, true);
          if (this.damageModel.isSimulation()) {
            const sLost = this.damageModel.applyChassisScrape(events.roofScrape);
            if (sLost > 3.5) {
              this.audio.playDamageCrunch(Math.min(0.85, sLost / 14));
            }
          }
        }
        if (events.comboText) {
          this.lastComboText = events.comboText;
          this.lastComboAge = 0;
        }

        // Prompt 9: Stunt Combo Engine & Achievements
        if (events.flipsLanded > 0) {
          for (let f = 0; f < events.flipsLanded; f++) {
            const fRes = this.combos.triggerStunt(
              events.flipDir > 0 ? 'BACK_FLIP' : 'FRONT_FLIP',
              this.runElapsed
            );
            this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + fRes.nitroGain);
          }
          if (this.challenges.reportFlips(events.flipsLanded)) {
            this.audio.playAchievementChime();
            this.syncAchievementsHud();
          }
        }

        if (events.airLanded) {
          if (events.landedAirTime >= 1.2) {
            const aRes = this.combos.triggerStunt('BIG_AIR', this.runElapsed);
            this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + aRes.nitroGain);
          }
          if (
            events.landedAirTime >= 0.75 &&
            Math.abs(events.landedRelPitch) <= 0.19 &&
            events.landingImpact < 1.1
          ) {
            const pRes = this.combos.triggerStunt('PERFECT_TOUCHDOWN', this.runElapsed);
            this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + pRes.nitroGain);
            if (this.challenges.reportPerfectTouchdown()) {
              this.audio.playAchievementChime();
              this.syncAchievementsHud();
            }
          }
        }

        const cc = this.combos.checkCloseCall(
          FIXED_DT,
          Math.abs(this.physics.relativePitch),
          this.physics.groundedWheelCount,
          this.physics.totalWheelCount,
          this.physics.wrecked,
          this.runElapsed
        );
        if (cc.triggered) {
          this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + cc.nitroGain);
        }

        const bankRes = this.combos.step(FIXED_DT, this.physics.wrecked);
        if (bankRes) {
          this.garage.addCoins(bankRes.coinsAwarded);
          this.physics.coins += bankRes.coinsAwarded;
          this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + bankRes.nitroAwarded);
          this.audio.playStuntBank(bankRes.multiplier);
        }

        if (this.challenges.reportDistance(this.physics.distance)) {
          this.audio.playAchievementChime();
          this.syncAchievementsHud();
        }
        if (this.challenges.reportAirTime(this.physics.airTime)) {
          this.audio.playAchievementChime();
          this.syncAchievementsHud();
        }

        this.garage.recordBestDistance(this.biomeId, this.physics.distance);

        if (this.physics.gameOverReason !== null) {
          if (this.benchmark.running) {
            // During 60s hardware benchmark, reset cleanly instead of ending run
            this.physics.reset(this.vehicleId);
            this.terrain.resetCollectibles();
            this.worldProps.reset();
            this.autoplayAI.reset();
          } else {
            if (this.gameMode === 'eco-fuel' && !this.activeCustomBlueprint) {
              this.challenges.recordEcoDistance(this.biomeId, this.physics.distance);
            }
            if (this.activeCustomBlueprint) {
              this.trackEditor.setLastRunPin(this.physics.distance, this.activeCustomBlueprint.id);
            }
            this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance, this.getGhostScopeKey());
            this.setPhase('gameover');
            break;
          }
        }
      }
    }
    this.lastBrakeInput = activeInput.brake;
    this.audio.setSlipstreamLevel(this.rivals.slipstreamCharge);

    if (useAI) {
      this.hud.setPedalVisual(
        activeInput.throttle > 0.15,
        activeInput.brake > 0.15,
        this.physics.nitroActive
      );
    }

    // Spawn dust plumes & exhaust flames scaled to wheel slip, throttle & Nitro boost
    let maxSkid = 0;
    let maxSlip = 0;
    let maxWet = 0;
    const playerLaneZ = this.vehicleRig.getLaneZ();
    const chunkIdx = Math.floor(this.physics.x / 48);
    const wetDynamic = this.weather.getWeatherMode() !== 'clear';
    const wetSpans = wetDynamic
      ? [...getWetPatchSpansForChunk(chunkIdx), ...getWetPatchSpansForChunk(chunkIdx + 1)]
      : [];

    for (const w of this.physics.wheels) {
      maxSkid = Math.max(maxSkid, w.skidIntensity);
      maxSlip = Math.max(maxSlip, Math.abs(w.slipRatio));
      if (w.grounded && wetSpans.length > 0) {
        const wetHere = isPointOnWetPatch(w.worldX, 0, wetSpans);
        if (wetHere > maxWet) maxWet = wetHere;
      }
      if (
        w.grounded &&
        ((Math.abs(this.physics.vx) > 2.2 && w.skidIntensity > 0.14) ||
          Math.abs(this.physics.vx) > 6.5)
      ) {
        if (Math.random() < 0.42 + w.skidIntensity * 0.45) {
          const zSide = playerLaneZ + (Math.random() < 0.5 ? 0.85 : -0.85);
          const dirSign = this.physics.vx >= 0 ? 1 : -1;
          this.particles.spawnDust(
            w.worldX - dirSign * (w.spec.radius * 0.92),
            w.groundY + 0.18,
            zSide,
            -this.physics.vx * 0.28,
            0.55,
            0.35 + w.skidIntensity * 0.65
          );
        }
      }
      // Brake sparks on heavy braking at speed
      if (w.grounded && activeInput.brake > 0.4 && Math.abs(this.physics.vx) > 10 && Math.random() < 0.3) {
        this.particles.spawnFlameOrSpark(
          w.worldX,
          w.groundY + 0.15,
          playerLaneZ + 0.9,
          -this.physics.vx * 0.5,
          2.2,
          true
        );
      }
    }

    // Step Progressive Vehicle Wear & Puddle Rinsing
    const speed = Math.hypot(this.physics.vx, this.physics.vy);
    const wearRes = this.wear.step(dt, speed, maxSlip, this.physics.groundedWheelCount, maxWet);
    if (wearRes.justRinsedPuddle) {
      this.particles.spawnWetSplash(this.physics.x, this.physics.y - 0.3, playerLaneZ, this.physics.vx);
    }
    this.vehicleRig.setWearState(wearRes.wearLevel, wearRes.wetnessLevel, this.biomeId);
    this.audio.updateAmbientSpeed(
      speed,
      this.weatherStateScratch.windSpeedMs,
      this.weatherStateScratch.stormIntensity
    );

    const nitroActive = this.physics.nitroActive;
    const exhaustInterval = nitroActive ? 0.028 : 0.055;
    this.exhaustTimer += dt;
    if (
      (nitroActive || (activeInput.throttle > 0.72 && this.physics.rpm > 4500)) &&
      this.exhaustTimer > exhaustInterval
    ) {
      this.exhaustTimer = 0;
      this.vehicleRig.getExhaustWorldPositions(this.scratchExhaust);
      for (const tip of this.scratchExhaust) {
        this.particles.spawnFlameOrSpark(
          tip.x,
          tip.y,
          tip.z,
          this.physics.vx - Math.cos(this.physics.angle) * (nitroActive ? 10.5 : 5.5),
          this.physics.vy - Math.sin(this.physics.angle) * (nitroActive ? 10.5 : 5.5),
          false,
          nitroActive
        );
        if (nitroActive && Math.random() < 0.35) {
          this.particles.spawnFlameOrSpark(
            tip.x,
            tip.y,
            tip.z,
            this.physics.vx - Math.cos(this.physics.angle) * 12.5,
            this.physics.vy - Math.sin(this.physics.angle) * 12.5,
            true,
            true
          );
        }
      }
    }

    // Prompt 14: Engine damage hood smoke plume & embers when Simulation Engine health < 45%
    if (!isTitleDemo) {
      const smokeInt = this.damageModel.getSmokeIntensity();
      if (smokeInt > 0.04) {
        this.damageSmokeTimer += dt;
        const interval = Math.max(0.055, 0.22 - smokeInt * 0.15);
        if (this.damageSmokeTimer >= interval) {
          this.damageSmokeTimer = 0;
          const c = Math.cos(this.physics.angle);
          const s = Math.sin(this.physics.angle);
          const hoodX = this.physics.x + c * 1.15 - s * 0.58;
          const hoodY = this.physics.y + s * 1.15 + c * 0.58;
          this.particles.spawnDamageSmoke(hoodX, hoodY, playerLaneZ, this.physics.vx, smokeInt);
        }
      } else {
        this.damageSmokeTimer = 0;
      }
    }

    this.audio.updateContinuous(
      this.physics.rpm,
      activeInput.throttle,
      maxSkid,
      this.phase === 'playing' && !this.garageOpen && !this.visibilityPaused && !this.trackEditor.isOpen(),
      nitroActive
    );

    const alpha = Math.min(1, this.accumulator / FIXED_DT);
    this.vehicleRig.setTurboHeat(this.physics.turboHeat);
    this.vehicleRig.sync(this.physics, alpha, activeInput.brake);

    if (!isTitleDemo) {
      this.hazards.syncVisuals(this.simTime);
      this.rivals.syncVisuals(
        dt,
        this.simTime,
        this.physics,
        playerLaneZ,
        this.timeOfDayState?.nightFactor ?? 0,
        this.graphicsPreset,
        this.particles,
        this.tireTracks,
        this.worldProps,
        alpha
      );
    }
  }

  private updateCameraAndLights(dt: number): void {
    if (this.garageOpen) {
      if (this.garageAutoSpin && !this.garageDragging) {
        this.garageYaw += dt * 0.42;
      }
      const horiz = Math.cos(this.garagePitch) * this.garageZoom;
      const desiredX = this.physics.x + Math.cos(this.garageYaw) * horiz;
      const desiredZ = Math.sin(this.garageYaw) * horiz;
      const groundAtCam = terrainHeightAt(desiredX);
      const desiredY = Math.max(
        groundAtCam + 0.5,
        this.physics.y + 0.35 + Math.sin(this.garagePitch) * this.garageZoom
      );

      // Offset camera target left of screen center on desktop so left Garage drawer never covers the 3D rig
      const desktopOffset = window.innerWidth >= 768 ? 1.85 : 0;
      const viewDirX = this.physics.x - desiredX;
      const viewDirZ = -desiredZ;
      const lenXZ = Math.max(0.001, Math.hypot(viewDirX, viewDirZ));
      const rightX = -viewDirZ / lenXZ;
      const rightZ = viewDirX / lenXZ;

      const targetX = this.physics.x - rightX * desktopOffset;
      const targetY = this.physics.y + 0.35;
      const targetZ = -rightZ * desktopOffset;

      const damp = 1 - Math.exp(-8.5 * dt);
      this.camPos.x += (desiredX - this.camPos.x) * damp;
      this.camPos.y += (desiredY - this.camPos.y) * damp;
      this.camPos.z += (desiredZ - this.camPos.z) * damp;
      this.camTarget.x += (targetX - this.camTarget.x) * damp;
      this.camTarget.y += (targetY - this.camTarget.y) * damp;
      this.camTarget.z += (targetZ - this.camTarget.z) * damp;

      this.currentFov += (44 - this.currentFov) * damp;
      if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }

      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camTarget);
      if (this.timeOfDayState) {
        this.skyDome.updateLighting(
          this.timeOfDayState,
          this.simTime,
          this.camera.position,
          this.physics.x,
          this.physics.y
        );
      }
      this.sunShaftGroup.position.set(this.camera.position.x + 12, this.camera.position.y + 18, 0);

      // Studio showcase spotlight illuminating metallic/clearcoat highlights
      this.garageSpotlight.position.set(desiredX + 1.2, desiredY + 3.2, desiredZ + 1.8);
      this.garageSpotlight.intensity = 28;
      this.garageSpotlightTarget.position.set(
        this.physics.x,
        this.physics.y + 0.3,
        this.vehicleRig.getLaneZ()
      );
      this.garageSpotlightTarget.updateMatrixWorld();

      const sunDir = this.skyDome.uniforms.uSunDir.value;
      this.keyLight.position.set(
        this.physics.x + sunDir.x * 36 + 8,
        this.physics.y + Math.max(16, sunDir.y * 42),
        18
      );
      this.keyLight.target.position.set(this.physics.x + 2, this.physics.y, 0);
      this.keyLight.target.updateMatrixWorld();
      this.rimLight.position.set(this.physics.x - 16, this.physics.y + 10, -20);
      return;
    }

    this.garageSpotlight.intensity = 0;

    const vx = this.physics.vx;
    const vy = this.physics.vy;
    const speed = Math.hypot(vx, vy);
    const groundUnder = terrainHeightAt(this.physics.x);
    const altitude = Math.max(0, this.physics.y - groundUnder);

    const lookAhead = Math.max(-2, Math.min(7.5, vx * 0.28));
    const speedZoom = Math.min(6.5, speed * 0.22 + altitude * 0.65);

    let desiredX = this.physics.x - 3.8 + lookAhead;
    let desiredY = this.physics.y + 3.2 + altitude * 0.35;
    let desiredZ = 16.5 + speedZoom;
    let targetX = this.physics.x + lookAhead;
    let targetY = this.physics.y + 0.55;
    let directorFovBias = 0;
    let camPosRate = 6.5;

    if (this.phase === 'title') {
      const dirPose = this.director.updateCamera(this.physics, dt, null);
      desiredX = dirPose.desiredPos.x;
      desiredY = dirPose.desiredPos.y;
      desiredZ = dirPose.desiredPos.z;
      targetX = dirPose.desiredTarget.x;
      targetY = dirPose.desiredTarget.y - 0.35;
      directorFovBias = dirPose.fovBias;
      camPosRate = 3.2;
    } else if (this.cameraMode === 'director') {
      const battleCtx = this.rivals.getNearestBattleTarget(this.physics.x);
      const dirPose = this.director.updateCamera(this.physics, dt, battleCtx);
      desiredX = dirPose.desiredPos.x;
      desiredY = dirPose.desiredPos.y;
      desiredZ = dirPose.desiredPos.z;
      targetX = dirPose.desiredTarget.x;
      targetY = dirPose.desiredTarget.y;
      directorFovBias = dirPose.fovBias;
      camPosRate = 3.4; // Silky smooth gliding between curated angles, never hard-cut
    } else if (this.cameraMode === 'chase') {
      desiredX = this.physics.x - 6.4 + lookAhead * 0.35;
      desiredY = this.physics.y + 2.3 + altitude * 0.3;
      desiredZ = 10.6 + speedZoom * 0.65;
      targetX = this.physics.x + 2.2;
      targetY = this.physics.y + 0.45;
    } else if (this.cameraMode === 'side') {
      desiredX = this.physics.x + lookAhead * 0.75;
      desiredY = this.physics.y + 1.7 + altitude * 0.35;
      desiredZ = 19.5 + speedZoom;
      targetX = this.physics.x + lookAhead * 0.75;
      targetY = this.physics.y + 0.55;
    }

    const damp = 1 - Math.exp(-camPosRate * dt);
    this.camPos.x += (desiredX - this.camPos.x) * damp;
    this.camPos.y += (desiredY - this.camPos.y) * damp;
    this.camPos.z += (desiredZ - this.camPos.z) * damp;

    // Terrain floor safety check so camera glide never dips below slope
    const camFloor = terrainHeightAt(this.camPos.x) + 0.85;
    if (this.camPos.y < camFloor) {
      this.camPos.y = camFloor;
    }

    const tdamp = 1 - Math.exp(-9.0 * dt);
    this.camTarget.x += (targetX - this.camTarget.x) * tdamp;
    this.camTarget.y += (targetY - this.camTarget.y) * tdamp;

    // Smooth Nitro FOV kick (+6.2 deg) & bloom surge
    const nitroFovKick = this.physics.nitroActive ? 6.2 : 0;
    const targetFov = this.baseFov + nitroFovKick + directorFovBias;
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-7.5 * dt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const targetBloomBoost = this.physics.nitroActive ? 0.24 : 0;
    this.nitroBloomBoost += (targetBloomBoost - this.nitroBloomBoost) * (1 - Math.exp(-8 * dt));
    if (this.bloomPass && !this.photoMode.active) {
      this.bloomPass.strength = this.baseBloomStrength + this.nitroBloomBoost;
    }

    // Trauma-squared impact shake
    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 1.9);
    const shake = this.shakeTrauma * this.shakeTrauma;
    const sx = (Math.random() - 0.5) * shake * 0.75;
    const sy = (Math.random() - 0.5) * shake * 0.75;

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camTarget.x, this.camTarget.y, 0);

    // Keep sky dome & sun shafts centered on camera
    if (this.timeOfDayState) {
      this.skyDome.updateLighting(
        this.timeOfDayState,
        this.simTime,
        this.camera.position,
        this.physics.x,
        this.physics.y
      );
    }
    this.sunShaftGroup.position.set(this.camera.position.x + 12, this.camera.position.y + 18, 0);

    // Keep tight directional shadow frustum locked smoothly on vehicle
    const sunDir = this.skyDome.uniforms.uSunDir.value;
    this.keyLight.position.set(
      this.physics.x + sunDir.x * 36 + 8,
      this.physics.y + Math.max(16, sunDir.y * 42),
      18
    );
    this.keyLight.target.position.set(this.physics.x + 2, this.physics.y, 0);
    this.keyLight.target.updateMatrixWorld();

    this.rimLight.position.set(this.physics.x - 16, this.physics.y + 10, -20);
  }

  private getCurrentPackSummary(): PackTelemetrySummary {
    return this.rivals.getPackTelemetrySummary(
      this.physics,
      this.aiStateLabel,
      this.challenges.bridgesCrossedRun,
      this.challenges.sprintFinished,
      this.challenges.sprintElapsedSec
    );
  }

  private pushHudSnapshot(): void {
    const fuelCap = this.physics.getEffectiveFuelCapacity();
    const wearTel = this.wear.getTelemetry();
    const sprintBest = this.challenges.getSprintBest(this.biomeId, this.seedCode);
    const ecoEff =
      this.physics.fuelBurnedTotalPct > 0.25
        ? this.physics.distance / this.physics.fuelBurnedTotalPct
        : 0;
    const packSummary = this.getCurrentPackSummary();

    const snap: TelemetrySnapshot = {
      phase: this.phase,
      gameOverReason: this.physics.gameOverReason,
      distance: this.physics.distance,
      bestDistance: this.garage.getBestDistance(this.biomeId),
      speedKmh: Math.hypot(this.physics.vx, this.physics.vy) * 3.6,
      peakSpeedKmh: this.physics.peakSpeedKmh,
      rpm: this.physics.rpm,
      rpmNorm: Math.max(0, Math.min(1, (this.physics.rpm - 1100) / 7100)),
      fuel: fuelCap > 0 ? (this.physics.fuel / fuelCap) * 100 : 0,
      nitro: this.physics.getNitroNorm(),
      nitroActive: this.physics.nitroActive,
      coins: this.garage.getCoins(),
      runCoins: this.physics.coins,
      airTime: this.physics.airTime,
      bestAirTime: this.physics.bestAirTime,
      flips: this.physics.flips,
      lastComboText: this.lastComboText,
      lastComboAge: this.lastComboAge,
      autoplay: this.autoplayEnabled,
      autoRestart: this.autoRestartEnabled,
      aiState: this.aiStateLabel,
      biomeId: this.biomeId,
      vehicleId: this.vehicleId,
      cameraMode: this.cameraMode,
      graphicsPreset: this.graphicsPreset,
      resolutionScale: this.resolutionScale,
      weatherMode: this.weather.getWeatherMode(),
      timeOfDayMode: this.timeOfDayMode,
      timeOfDayLabel: this.timeOfDayState?.label ?? 'Golden Hour',
      slowMoEnabled: this.slowMoEnabled,
      slowMoActive: this.slowMoActive,
      directorShotName: this.director.getCurrentShotName(),
      garageOpen: this.garageOpen,
      photoMode: this.photoMode.active,
      fps: this.fpsSmooth,
      renderWidth: this.renderer.domElement.width,
      renderHeight: this.renderer.domElement.height,
      muted: this.audio.muted,
      ghostEnabled: this.ghost.enabled,
      ghostActive: this.ghost.currentActive,
      ghostDeltaMeters: this.ghost.currentDeltaMeters,
      ghostRecordDistance: this.ghost.getRecordDistance(),
      proTelemetryOpen: this.proTelemetryOpen,
      replayActive: this.replay.active,
      replayPlaying: this.replay.playing,
      replaySpeed: this.replay.speed,
      replayOffsetSec: this.replay.offsetSec,
      replayMinOffsetSec: this.replay.buffer.getMinOffsetSec(),
      replayCameraMode: this.replay.cameraMode,
      replayFromGameOver: this.replay.openedFromGameOver,
      wearLevel: wearTel.wearLevel,
      wetnessLevel: wearTel.wetnessLevel,
      wearKind: wearTel.kind,
      casEnabled: this.postFx.getConfig().casEnabled,
      audioMixer: this.audio.getMixerConfig(),
      gameMode: this.gameMode,
      seedCode: this.seedCode,
      sprintElapsedSec: this.challenges.sprintElapsedSec,
      sprintFinished: this.challenges.sprintFinished,
      sprintMedal: this.challenges.sprintMedal,
      sprintBestSec: sprintBest ? sprintBest.bestTimeSec : null,
      sprintSplits: this.challenges.sprintSplits.slice(),
      ecoEfficiencyMPerPct: ecoEff,
      fuelBurnedTotalPct: this.physics.fuelBurnedTotalPct,
      combo: this.combos.getState(),
      activeToast: this.challenges.getActiveToast(),
      aiPersonality: this.prefs.aiPersonality,
      skipIntroScreen: this.prefs.skipIntroScreen,
      showGpuMemory: this.prefs.showGpuMemory,
      gpuMemory: this.gpuMemorySnap,
      benchmarkRunning: this.benchmark.running,
      benchmarkProgressSec: this.benchmark.elapsedSec,
      packConfig: { ...this.packConfig },
      packSummary,
      photoFocusLabel: this.photoMode.focusLabel,
      hazardConfig: { ...this.hazardConfig },
      stormStage: this.weatherStateScratch.stage,
      stormIntensity: this.weatherStateScratch.stormIntensity,
      windSpeedMs: this.weatherStateScratch.windSpeedMs,
      windDirection: this.weatherStateScratch.windDirection,
      rockslideWarningActive: this.rockslideWarningActive,
      activeHazardTag: this.activeHazardTag,
      trackEditorOpen: this.trackEditor.isOpen(),
      activeCustomTrackName: this.activeCustomBlueprint?.name ?? null,
      activeCustomTrackGoalX: this.activeCustomBlueprint?.goalX ?? null,
      damageModel: this.damageModel.getModel(),
      damageState: this.damageModel.getSnapshot(),
      activeTunePreset: this.tuneStore.getTune(this.vehicleId).presetId,
      activeFieldRepairCost: this.damageModel.getFieldRepairCost(),
    };
    this.hud.update(snap, this.garage.getSnapshot(), this.liveryStore.getLivery(this.vehicleId));
  }

  private applyReplayFrameToScene(f: ReplayFrame, applyCamera: boolean): void {
    this.vehicleRig.setLaneZ(f.playerLaneZ);
    this.vehicleRig.syncPose(
      f.chassisX,
      f.chassisY,
      f.chassisRot,
      f.wheelOffsets,
      f.wheelSpins,
      f.brakeGlow,
      true,
      f.damage?.rideHeightScale ?? 1.0
    );
    if (this.replay.playing && f.damage && f.damage.smokeIntensity > 0.08 && Math.random() < 0.25) {
      const c = Math.cos(f.chassisRot);
      const s = Math.sin(f.chassisRot);
      this.particles.spawnDamageSmoke(
        f.chassisX + c * 1.15 - s * 0.58,
        f.chassisY + s * 1.15 + c * 0.58,
        f.playerLaneZ,
        0,
        f.damage.smokeIntensity
      );
    }
    this.vehicleRig.setNightBeamStrength(f.headlightIntensity);
    this.rivals.applyReplayRivals(f.rivals, f.headlightIntensity);
    this.ghost.applyReplayPose(
      f.hasGhost,
      f.ghostX,
      f.ghostY,
      f.ghostRot,
      f.ghostWheelOffsets,
      f.ghostWheelSpin,
      f.ghostBoost,
      f.chassisX,
      f.chassisY,
      this.simTime
    );
    this.terrain.update(f.chassisX, f.t);
    this.scenery.update(f.chassisX, f.t);
    this.hazards.applyReplaySnapshot(f.hazards, f.t);
    this.skyDome.setWeatherVisuals(
      0.85 + f.hazards.stormIntensity * 0.7,
      f.hazards.stormIntensity * 0.72,
      this.hazardConfig.photosensitivitySafe ? Math.min(0.28, f.hazards.lightningGlow * 0.35) : f.hazards.lightningGlow
    );
    this.scenery.setWindStrength(f.hazards.windSpeedMs, f.hazards.windDirection);
    this.weather.update(this.physics, 0, f.t, this.camera.position.x, this.camera.position.y, true);
    this.particles.update(0, this.camera.position.x, this.camera.position.y);

    if (applyCamera) {
      const gy = terrainHeightAt(f.chassisX);
      if (this.replay.cameraMode === 'recorded') {
        this.camera.position.set(f.camPosX, f.camPosY, f.camPosZ);
        this.camera.lookAt(f.camTargetX, f.camTargetY, f.camTargetZ);
        if (Math.abs(this.camera.fov - f.camFov) > 0.02) {
          this.camera.fov = f.camFov;
          this.camera.updateProjectionMatrix();
        }
      } else if (this.replay.cameraMode === 'action') {
        this.camera.position.set(f.chassisX - 2.2, Math.max(gy + 1.0, f.chassisY + 3.4), 17.2);
        this.camera.lookAt(f.chassisX + 2.2, f.chassisY + 0.5, 0);
      } else if (this.replay.cameraMode === 'chase') {
        this.camera.position.set(f.chassisX - 5.8, Math.max(gy + 0.9, f.chassisY + 2.0), 10.2);
        this.camera.lookAt(f.chassisX + 1.8, f.chassisY + 0.45, 0);
      } else {
        const ang = (f.t * 0.65) % (Math.PI * 2);
        const dx = Math.cos(ang) * 7.5;
        const dz = 8.5 + Math.sin(ang) * 3.8;
        const cy = Math.max(gy + 1.15, f.chassisY + 2.4 + Math.sin(f.t * 0.9) * 0.8);
        this.camera.position.set(f.chassisX + dx, cy, dz);
        this.camera.lookAt(f.chassisX + 0.6, f.chassisY + 0.45, 0);
      }
    }

    if (this.timeOfDayState) {
      this.skyDome.updateLighting(
        this.timeOfDayState,
        f.t,
        this.camera.position,
        f.chassisX,
        f.chassisY
      );
    }
    this.sunShaftGroup.position.set(this.camera.position.x + 12, this.camera.position.y + 18, 0);
    const sunDir = this.skyDome.uniforms.uSunDir.value;
    this.keyLight.position.set(
      f.chassisX + sunDir.x * 36 + 8,
      f.chassisY + Math.max(16, sunDir.y * 42),
      18
    );
    this.keyLight.target.position.set(f.chassisX + 2, f.chassisY, 0);
    this.keyLight.target.updateMatrixWorld();
    this.rimLight.position.set(f.chassisX - 16, f.chassisY + 10, -20);
  }

  private tick = (): void => {
    const now = performance.now();
    const rawDt = (now - this.lastTimestamp) / 1000;
    this.lastTimestamp = now;

    if (this.contextGuard.isLost() || this.visibilityPaused) {
      this.scheduleNextTick();
      return;
    }

    if (this.trackEditor.isOpen()) {
      this.audio.updateContinuous(0, 0, 0, false, false);
      this.scheduleNextTick();
      return;
    }

    const maxDt = this.isSoftwareGl ? 0.085 : 0.05;
    const dt = Math.min(Math.max(rawDt, 0.001), maxDt);

    if (rawDt > 0.0001) {
      const instFps = Math.min(240, 1 / rawDt);
      this.fpsSmooth += (instFps - this.fpsSmooth) * 0.1;
    }

    this.challenges.stepToasts(dt);

    if (this.photoMode.active) {
      // Exact freeze: keep physics, wheels, particles, slow-mo, and AI frozen while allowing smooth 360° orbit
      this.shakeTrauma = 0;
      this.slowMoActive = false;
      this.photoMode.update();
      this.postFx.update(dt, 0, false, this.simTime);
      this.proTelemetry.update(null, 0, this.resolutionScale, false);
      this.raceHud.update(
        this.getCurrentPackSummary(),
        [],
        this.physics.x,
        this.camera,
        window.innerWidth,
        window.innerHeight,
        false,
        false
      );
      this.raceTelemetry.update(this.getCurrentPackSummary(), false);

      if (this.replay.active) {
        this.applyReplayFrameToScene(this.replay.sampleCurrent(), false);
      } else {
        if (this.timeOfDayState) {
          this.skyDome.updateLighting(
            this.timeOfDayState,
            this.simTime,
            this.camera.position,
            this.physics.x,
            this.physics.y
          );
        }
        this.sunShaftGroup.position.set(this.camera.position.x + 12, this.camera.position.y + 18, 0);
        this.weather.update(
          this.physics,
          0,
          this.simTime,
          this.camera.position.x,
          this.camera.position.y,
          true
        );
        const sunDir = this.skyDome.uniforms.uSunDir.value;
        this.keyLight.position.set(
          this.physics.x + sunDir.x * 36 + 8,
          this.physics.y + Math.max(16, sunDir.y * 42),
          18
        );
        this.keyLight.target.position.set(this.physics.x + 2, this.physics.y, 0);
        this.keyLight.target.updateMatrixWorld();
        this.rimLight.position.set(this.physics.x - 16, this.physics.y + 10, -20);
      }
    } else if (this.replay.active) {
      this.shakeTrauma = 0;
      this.slowMoActive = false;
      this.postFx.update(dt, 0, false, this.simTime);
      this.proTelemetry.update(null, 0, this.resolutionScale, false);
      this.raceHud.update(
        this.getCurrentPackSummary(),
        [],
        this.physics.x,
        this.camera,
        window.innerWidth,
        window.innerHeight,
        false,
        false
      );
      this.raceTelemetry.update(this.getCurrentPackSummary(), false);
      const f = this.replay.step(dt);
      this.applyReplayFrameToScene(f, true);
    } else {
      const worldPaused =
        this.phase === 'paused' ||
        this.garageOpen ||
        this.benchmark.scorecardOpen ||
        this.trackEditor.isOpen();
      const slowMo =
        !worldPaused && this.phase === 'playing' && !this.benchmark.running
          ? this.director.updateSlowMo(this.slowMoEnabled, this.physics, dt)
          : { timeScale: 1.0, active: false };
      this.slowMoActive = slowMo.active;
      const simDt = worldPaused ? 0 : dt * slowMo.timeScale;

      this.simTime += simDt;
      this.lastComboAge += simDt;

      if (this.benchmark.running && !worldPaused) {
        this.timeOfDayElapsed = this.benchmark.getSweepTimeSec();
      }
      this.updateTimeOfDayLighting(dt, !worldPaused && !this.benchmark.running);
      this.updateDynamicWeather(dt, !worldPaused);
      this.stepSimulation(simDt, dt);
      if ((this.phase === 'playing' || this.phase === 'title') && !worldPaused) {
        this.tireTracks.update(this.physics, 0, this.vehicleRig.getLaneZ());
      }
      this.terrain.update(this.physics.x, this.simTime);
      this.scenery.update(this.physics.x, this.simTime);
      this.worldProps.update(
        this.physics.x,
        this.physics.y,
        this.physics.vx,
        simDt,
        this.simTime,
        this.particles,
        (count) => {
          this.audio.playImpact(0.35);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.14);
          this.postFx.triggerPropShatter();
          if (this.phase === 'playing') {
            const wRes = this.combos.triggerStunt('WRECKING_BALL', this.runElapsed);
            this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + wRes.nitroGain);
            if (this.challenges.reportPropsShattered(count)) {
              this.audio.playAchievementChime();
              this.syncAchievementsHud();
            }
          }
        },
        {
          onCheckpoint: (meters) => {
            if (this.phase !== 'playing') return;
            const refilled = this.physics.refillCheckpointFuel();
            this.audio.playFuel();
            let pitSuffix = '';
            if (this.damageModel.isSimulation()) {
              const rep = this.damageModel.applyCheckpointPitStop(52);
              this.physics.setDamageModifiers(this.damageModel.getPhysicsModifiers());
              if (rep.repaired) {
                this.audio.playPitStopWrench();
                this.particles.spawnPitStopBurst(
                  this.physics.x,
                  this.physics.y,
                  this.vehicleRig.getLaneZ()
                );
                pitSuffix = ` · Pit-Stop +${rep.totalPointsRestored} pts`;
              } else {
                pitSuffix = ' · Pit-Stop OK';
              }
            }
            if (
              this.gameMode === 'time-attack' &&
              (meters === 250 || meters === 500 || meters === 750)
            ) {
              this.challenges.recordSprintGate(
                meters,
                this.runElapsed,
                this.biomeId,
                this.vehicleId,
                this.seedCode
              );
              this.challenges.enqueueToast(
                'mode',
                `${meters}M SPLIT · ${this.runElapsed.toFixed(2)}s`,
                `+${refilled}% Checkpoint Fuel${pitSuffix}`,
                '#38bdf8'
              );
            } else {
              this.challenges.enqueueToast(
                'mode',
                pitSuffix.includes('+') ? `PIT-STOP REPAIRED (${meters}M)` : `CHECKPOINT ${meters}M`,
                `+${refilled}% Fuel Refill${pitSuffix}`,
                '#10b981'
              );
            }
          },
          onFinishLine: () => {
            if (this.phase !== 'playing') return;
            if (this.activeCustomBlueprint) {
              this.audio.playStuntBank(5);
              this.trackEditor.setLastRunPin(
                this.activeCustomBlueprint.goalX,
                this.activeCustomBlueprint.id
              );
              this.challenges.enqueueToast(
                'mode',
                `${this.activeCustomBlueprint.name.toUpperCase()} CLEARED · ${this.runElapsed.toFixed(2)}s`,
                `${Math.round(this.activeCustomBlueprint.goalX)}m Custom Finish · Press [B] to Edit`,
                '#F2D7EE'
              );
              this.ghost.finalizeRun(
                this.biomeId,
                this.vehicleId,
                this.physics.distance,
                this.getGhostScopeKey()
              );
              this.setPhase('gameover');
              return;
            }
            if (this.gameMode !== 'time-attack') return;
            const prevAch = this.challenges.getUnlockedCount();
            const res = this.challenges.recordSprintGate(
              1000,
              this.runElapsed,
              this.biomeId,
              this.vehicleId,
              this.seedCode
            );
            if (this.challenges.getUnlockedCount() > prevAch) {
              this.audio.playAchievementChime();
              this.syncAchievementsHud();
            }
            this.audio.playStuntBank(5);
            this.challenges.enqueueToast(
              'mode',
              `1,000M SPRINT FINISHED · ${this.runElapsed.toFixed(2)}s`,
              `${res.medal.toUpperCase()} MEDAL${res.newBest ? ' · NEW RECORD!' : ''}`,
              '#fbbf24'
            );
            this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance, this.seedCode);
            this.setPhase('gameover');
          },
          onBridgeCrossed: () => {
            if (this.phase !== 'playing') return;
            const bRes = this.combos.triggerStunt('BRIDGE_FLYER', this.runElapsed);
            this.physics.nitro = Math.min(this.physics.nitroCapacity, this.physics.nitro + bRes.nitroGain);
            if (this.challenges.reportBridgeCrossed()) {
              this.audio.playAchievementChime();
              this.syncAchievementsHud();
            }
          },
        }
      );
      this.updateCameraAndLights(dt);
      this.weather.update(
        this.physics,
        simDt,
        this.simTime,
        this.camera.position.x,
        this.camera.position.y,
        worldPaused
      );
      this.particles.update(this.garageOpen ? dt : simDt, this.camera.position.x, this.camera.position.y);
      this.postFx.update(
        dt,
        Math.hypot(this.physics.vx, this.physics.vy),
        this.physics.nitroActive,
        this.simTime
      );

      this.ghost.updatePlayback(
        this.physics.x,
        this.physics.y,
        this.runElapsed,
        this.simTime,
        this.phase === 'playing'
      );

      if (this.phase === 'playing' && !worldPaused && simDt > 0) {
        this.replay.buffer.recordStep(simDt, (slot) => {
          slot.t = this.simTime;
          slot.chassisX = this.physics.x;
          slot.chassisY = this.physics.y;
          slot.chassisRot = this.physics.angle;
          slot.playerLaneZ = this.vehicleRig.getLaneZ();
          slot.wheelCount = this.physics.wheels.length;
          for (let i = 0; i < 3; i++) {
            const w = this.physics.wheels[i];
            slot.wheelOffsets[i] = w ? w.compression : 0;
            slot.wheelSpins[i] = w ? w.spinAngle : 0;
            slot.wheelGrounded[i] = w ? w.grounded : false;
            slot.ghostWheelOffsets[i] = this.ghost.currentWheelOffsets[i] ?? 0;
          }
          slot.nitroIntensity = this.physics.nitroActive ? 1 : 0;
          slot.brakeGlow = this.lastBrakeInput;
          slot.headlightIntensity = this.timeOfDayState?.nightFactor ?? 0;
          slot.camPosX = this.camera.position.x;
          slot.camPosY = this.camera.position.y;
          slot.camPosZ = this.camera.position.z;
          slot.camTargetX = this.camTarget.x;
          slot.camTargetY = this.camTarget.y;
          slot.camTargetZ = this.camTarget.z;
          slot.camFov = this.camera.fov;
          slot.hasGhost = this.ghost.currentActive;
          slot.ghostX = this.ghost.currentX;
          slot.ghostY = this.ghost.currentY;
          slot.ghostRot = this.ghost.currentRot;
          slot.ghostWheelSpin = this.ghost.currentWheelSpin;
          slot.ghostBoost = this.ghost.currentBoost;
          this.rivals.writeReplayRivals(slot.rivals);
          this.hazards.captureReplaySnapshot(slot.hazards);
          slot.hazards.stormIntensity = this.weatherStateScratch.stormIntensity;
          slot.hazards.lightningGlow = Math.max(
            this.weatherStateScratch.lightningGlow,
            this.skyLightning.getCurrentGlow()
          );
          this.damageModel.writeReplaySnapshot(slot.damage, this.physics.tuneMults.rideHeightMult);
        });
      }

      const showPro = this.proTelemetryOpen && this.phase === 'playing' && !this.garageOpen;
      const proFrame = showPro
        ? buildProTelemetryFrame(
            this.physics,
            this.autoplayAI,
            this.aiStateLabel,
            this.biomeId,
            this.weather.getWeatherMode() !== 'clear',
            this.terrain.getNearbyCollectibles(this.physics.x),
            this.lookAheadScratch,
            this.prefs.aiPersonality,
            this.hazards.isPointOnBlackIce(this.physics.x)
          )
        : null;
      this.proTelemetry.update(
        proFrame,
        dt,
        this.resolutionScale,
        showPro,
        this.damageModel.isSimulation() && !this.benchmark.running
      );

      const packSummary = this.getCurrentPackSummary();
      const showRaceHud =
        this.phase === 'playing' && !this.garageOpen && !this.benchmark.running;
      this.raceHud.update(
        packSummary,
        this.rivals.getRuntimeStates(this.physics.x),
        this.physics.x,
        this.camera,
        window.innerWidth,
        window.innerHeight,
        showRaceHud,
        this.packConfig.showRivalTags
      );
      this.raceTelemetry.update(packSummary, showPro);
    }

    // Render frame
    if (this.isSoftwareGl || !this.composer) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }

    if (this.benchmark.running && rawDt > 0.0002) {
      const done = this.benchmark.recordFrame(rawDt);
      if (done) {
        this.finishBenchmark();
      }
    }

    if (this.prefs.showGpuMemory) {
      this.memorySnapTimer += dt;
      if (this.memorySnapTimer >= 0.45) {
        this.memorySnapTimer = 0;
        this.gpuMemorySnap = captureMemorySnapshot(this.renderer);
      }
    }

    // Update HUD at ~20Hz or immediately on phase change
    this.hudThrottle += dt;
    if (this.hudThrottle >= 0.05 || document.body.dataset.state !== this.phase) {
      this.hudThrottle = 0;
      this.pushHudSnapshot();
    }

    this.scheduleNextTick();
  };

  private scheduleNextTick(): void {
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      let polls = 0;
      const maxPolls = 8;
      const poll = () => {
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED && polls < maxPolls) {
          polls++;
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          const cooldownMs = state === gl.UNSIGNALED ? 105 : 80;
          this.frameId = window.setTimeout(cb, cooldownMs);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 80);
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.pmremEnvTex?.dispose();
    this.sunShaftTex.dispose();
    for (const s of this.sunShaftMeshes) {
      s.mesh.geometry.dispose();
      s.mat.dispose();
    }
    this.skyDome.dispose();
    this.postFx.dispose();
    this.terrain.dispose();
    this.scenery.dispose();
    this.worldProps.dispose();
    this.particles.dispose();
    this.rivals.dispose();
    this.vehicleRig.dispose();
    this.textures.dispose();
    this.ghost.dispose();
    this.tireTracks.dispose();
    this.hazards.dispose();
    this.skyLightning.dispose();
    this.weather.dispose();
    this.photoMode.dispose();
    this.trackEditor.dispose();
    this.raceHud.dispose();
    this.raceTelemetry.dispose();
    this.benchmark.dispose();
    this.contextGuard.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new ApexRidgeApp(appRoot);
}
(
  window as unknown as {
    __APEX_AUTOPLAY_AUDIT__?: typeof runAutoplayAuditSuite;
  }
).__APEX_AUTOPLAY_AUDIT__ = runAutoplayAuditSuite;
