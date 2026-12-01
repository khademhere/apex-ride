import {
  AchievementDef,
  AchievementId,
  AchievementProgressItem,
  BiomeId,
  ChallengeProgressSave,
  GameModeId,
  MedalTier,
  SprintSplit,
  TimeAttackRecord,
  ToastNotification,
  VehicleId,
} from './types';
import { DEFAULT_SEED_CODE, normalizeSeedCode } from './terrain';

export const CHALLENGES_STORAGE_KEY = 'apex_ridge_challenges_v1';
export const TOAST_DURATION_SEC = 3.6;

export const TIME_ATTACK_MEDAL_TARGETS: Record<
  BiomeId,
  { platinum: number; gold: number; silver: number; bronze: number }
> = {
  alpine: { platinum: 45, gold: 54, silver: 68, bronze: 88 },
  volcanic: { platinum: 48, gold: 58, silver: 72, bronze: 94 },
  aurora: { platinum: 47, gold: 56, silver: 70, bronze: 92 },
  'cyber-canyon': { platinum: 46, gold: 55, silver: 69, bronze: 90 },
  monsoon: { platinum: 47, gold: 57, silver: 71, bronze: 93 },
};

export function computeMedalForTime(biomeId: BiomeId, elapsedSec: number): MedalTier {
  const t = TIME_ATTACK_MEDAL_TARGETS[biomeId] ?? TIME_ATTACK_MEDAL_TARGETS.alpine;
  if (elapsedSec <= t.platinum) return 'platinum';
  if (elapsedSec <= t.gold) return 'gold';
  if (elapsedSec <= t.silver) return 'silver';
  if (elapsedSec <= t.bronze) return 'bronze';
  return 'none';
}

export const ACHIEVEMENT_DEFS: AchievementDef[] = [
  {
    id: 'first-milestone',
    title: 'First Milestone',
    description: 'Reach 250m in a single mountain run',
    target: 250,
    badgeColor: '#38bdf8',
  },
  {
    id: 'ridge-conqueror',
    title: 'Ridge Conqueror',
    description: 'Reach 750m in a single mountain run',
    target: 750,
    badgeColor: '#f59e0b',
  },
  {
    id: 'apex-legend',
    title: 'Apex Legend',
    description: 'Reach 1,500m in a single mountain run',
    target: 1500,
    badgeColor: '#a855f7',
  },
  {
    id: 'zero-gravity',
    title: 'Zero Gravity',
    description: 'Sustain 2.2s+ of continuous Big Air',
    target: 2.2,
    badgeColor: '#22d3ee',
  },
  {
    id: 'acrobat',
    title: 'Acrobat',
    description: 'Complete 10 total front or back flips',
    target: 10,
    badgeColor: '#ec4899',
  },
  {
    id: 'butter-landing',
    title: 'Butter Landing',
    description: 'Stick a flat Perfect Touchdown off a jump',
    target: 1,
    badgeColor: '#10b981',
  },
  {
    id: 'bridge-runner',
    title: 'Bridge Runner',
    description: 'Cross 3 suspension bridges',
    target: 3,
    badgeColor: '#f97316',
  },
  {
    id: 'demolition-crew',
    title: 'Demolition Crew',
    description: 'Shatter 15 trackside crates, barrels or crystals',
    target: 15,
    badgeColor: '#ef4444',
  },
  {
    id: 'gold-sprinter',
    title: 'Gold Sprinter',
    description: 'Earn Gold or Apex Platinum in 1,000m Sprint',
    target: 1,
    badgeColor: '#fbbf24',
  },
  {
    id: 'world-traveler',
    title: 'World Traveler',
    description: 'Drive across all 5 mountain biomes',
    target: 5,
    badgeColor: '#34d399',
  },
  {
    id: 'master-mechanic',
    title: 'Master Mechanic',
    description: 'Upgrade any vehicle stat to Lv. 5',
    target: 1,
    badgeColor: '#60a5fa',
  },
  {
    id: 'shutterbug',
    title: 'Shutterbug',
    description: 'Capture a full-res Photo Mode PNG',
    target: 1,
    badgeColor: '#e879f9',
  },
];

function createEmptyAchievements(): Record<AchievementId, AchievementProgressItem> {
  const out = {} as Record<AchievementId, AchievementProgressItem>;
  for (const def of ACHIEVEMENT_DEFS) {
    out[def.id] = { unlocked: false, progress: 0, unlockedAt: null };
  }
  return out;
}

export function createDefaultChallengeSave(): ChallengeProgressSave {
  return {
    version: 1,
    seedCode: DEFAULT_SEED_CODE,
    lastMode: 'endless',
    sprintRecords: {},
    ecoBestByBiome: {
      alpine: 0,
      volcanic: 0,
      aurora: 0,
      'cyber-canyon': 0,
      monsoon: 0,
    },
    visitedBiomes: ['alpine'],
    achievements: createEmptyAchievements(),
    totalPropsShattered: 0,
    totalBridgesCrossed: 0,
    totalFlips: 0,
  };
}

export function sanitizeChallengeSave(raw: unknown): ChallengeProgressSave {
  const base = createDefaultChallengeSave();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<ChallengeProgressSave>;

  if (typeof obj.seedCode === 'string') {
    base.seedCode = normalizeSeedCode(obj.seedCode);
  }
  if (obj.lastMode === 'endless' || obj.lastMode === 'time-attack' || obj.lastMode === 'eco-fuel') {
    base.lastMode = obj.lastMode;
  }
  if (obj.sprintRecords && typeof obj.sprintRecords === 'object') {
    for (const [k, v] of Object.entries(obj.sprintRecords)) {
      if (v && typeof v === 'object' && typeof v.bestTimeSec === 'number' && Number.isFinite(v.bestTimeSec)) {
        base.sprintRecords[k] = {
          bestTimeSec: Math.max(5, v.bestTimeSec),
          medal: v.medal ?? 'none',
          splits: Array.isArray(v.splits) ? v.splits.slice(0, 4) : [],
          vehicleId: v.vehicleId ?? 'baja-truck',
          seedCode: normalizeSeedCode(v.seedCode ?? DEFAULT_SEED_CODE),
        };
      }
    }
  }
  if (obj.ecoBestByBiome && typeof obj.ecoBestByBiome === 'object') {
    for (const bid of Object.keys(base.ecoBestByBiome) as BiomeId[]) {
      const val = obj.ecoBestByBiome[bid];
      if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
        base.ecoBestByBiome[bid] = val;
      }
    }
  }
  if (Array.isArray(obj.visitedBiomes)) {
    const valid = new Set<BiomeId>(['alpine']);
    for (const b of obj.visitedBiomes) {
      if (b === 'alpine' || b === 'volcanic' || b === 'aurora' || b === 'cyber-canyon' || b === 'monsoon') {
        valid.add(b);
      }
    }
    base.visitedBiomes = Array.from(valid);
  }
  if (obj.achievements && typeof obj.achievements === 'object') {
    for (const def of ACHIEVEMENT_DEFS) {
      const item = (obj.achievements as Record<string, AchievementProgressItem>)[def.id];
      if (item && typeof item === 'object') {
        base.achievements[def.id] = {
          unlocked: Boolean(item.unlocked),
          progress:
            typeof item.progress === 'number' && Number.isFinite(item.progress)
              ? Math.max(0, item.progress)
              : 0,
          unlockedAt: typeof item.unlockedAt === 'number' ? item.unlockedAt : null,
        };
      }
    }
  }
  if (typeof obj.totalPropsShattered === 'number' && Number.isFinite(obj.totalPropsShattered)) {
    base.totalPropsShattered = Math.max(0, Math.floor(obj.totalPropsShattered));
  }
  if (typeof obj.totalBridgesCrossed === 'number' && Number.isFinite(obj.totalBridgesCrossed)) {
    base.totalBridgesCrossed = Math.max(0, Math.floor(obj.totalBridgesCrossed));
  }
  if (typeof obj.totalFlips === 'number' && Number.isFinite(obj.totalFlips)) {
    base.totalFlips = Math.max(0, Math.floor(obj.totalFlips));
  }
  return base;
}

export class ChallengeStore {
  public data: ChallengeProgressSave;

  // Per-run Sprint telemetry
  public sprintElapsedSec = 0;
  public sprintFinished = false;
  public sprintMedal: MedalTier = 'none';
  public sprintSplits: SprintSplit[] = [];
  public bridgesCrossedRun = 0;

  // Sequential toast queue
  private toastSeq = 1;
  private toastQueue: ToastNotification[] = [];
  private activeToast: ToastNotification | null = null;
  private toastTimer = 0;

  constructor() {
    this.data = this.load();
  }

  private load(): ChallengeProgressSave {
    try {
      const raw = localStorage.getItem(CHALLENGES_STORAGE_KEY);
      if (!raw) return createDefaultChallengeSave();
      return sanitizeChallengeSave(JSON.parse(raw));
    } catch {
      return createDefaultChallengeSave();
    }
  }

  public save(): void {
    try {
      localStorage.setItem(CHALLENGES_STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore blocked storage
    }
  }

  public setSeedCode(seedCode: string): void {
    this.data.seedCode = normalizeSeedCode(seedCode);
    this.save();
  }

  public setMode(mode: GameModeId): void {
    this.data.lastMode = mode;
    this.save();
  }

  public resetRunSprint(): void {
    this.sprintElapsedSec = 0;
    this.sprintFinished = false;
    this.sprintMedal = 'none';
    this.sprintSplits = [];
    this.bridgesCrossedRun = 0;
  }

  public getSprintRecordKey(biomeId: BiomeId, seedCode: string): string {
    return `${biomeId}:${normalizeSeedCode(seedCode)}`;
  }

  public getSprintBest(biomeId: BiomeId, seedCode: string): TimeAttackRecord | null {
    return this.data.sprintRecords[this.getSprintRecordKey(biomeId, seedCode)] ?? null;
  }

  public recordSprintGate(
    gateMeters: 250 | 500 | 750 | 1000,
    elapsedSec: number,
    biomeId: BiomeId,
    vehicleId: VehicleId,
    seedCode: string
  ): { isFinish: boolean; newBest: boolean; medal: MedalTier } {
    const existing = this.sprintSplits.find((s) => s.gateMeters === gateMeters);
    if (existing) {
      return { isFinish: gateMeters === 1000, newBest: false, medal: this.sprintMedal };
    }

    const bestRec = this.getSprintBest(biomeId, seedCode);
    const gateIdx = gateMeters === 250 ? 0 : gateMeters === 500 ? 1 : gateMeters === 750 ? 2 : 3;
    const prevSplitTime = bestRec && typeof bestRec.splits[gateIdx] === 'number' ? bestRec.splits[gateIdx] : null;
    const deltaSec = prevSplitTime !== null ? elapsedSec - prevSplitTime : null;

    this.sprintSplits.push({ gateMeters, elapsedSec, deltaSec });

    if (gateMeters < 1000) {
      return { isFinish: false, newBest: false, medal: 'none' };
    }

    this.sprintFinished = true;
    this.sprintElapsedSec = elapsedSec;
    const medal = computeMedalForTime(biomeId, elapsedSec);
    this.sprintMedal = medal;

    const key = this.getSprintRecordKey(biomeId, seedCode);
    const prevBest = this.data.sprintRecords[key];
    const newBest = !prevBest || elapsedSec < prevBest.bestTimeSec;
    if (newBest) {
      this.data.sprintRecords[key] = {
        bestTimeSec: elapsedSec,
        medal,
        splits: this.sprintSplits.map((s) => s.elapsedSec),
        vehicleId,
        seedCode: normalizeSeedCode(seedCode),
      };
      this.save();
    }

    if (medal === 'gold' || medal === 'platinum') {
      this.advanceAchievement('gold-sprinter', 1);
    }
    return { isFinish: true, newBest, medal };
  }

  public recordEcoDistance(biomeId: BiomeId, distance: number): boolean {
    const cur = this.data.ecoBestByBiome[biomeId] ?? 0;
    if (distance > cur) {
      this.data.ecoBestByBiome[biomeId] = distance;
      this.save();
      return true;
    }
    return false;
  }

  public enqueueToast(
    kind: ToastNotification['kind'],
    title: string,
    subtitle: string,
    accent: string
  ): void {
    this.toastQueue.push({
      id: this.toastSeq++,
      kind,
      title,
      subtitle,
      accent,
    });
    if (!this.activeToast) {
      this.activeToast = this.toastQueue.shift() ?? null;
      this.toastTimer = TOAST_DURATION_SEC;
    }
  }

  public stepToasts(dt: number): void {
    if (!this.activeToast) return;
    this.toastTimer -= Math.max(0, dt);
    if (this.toastTimer <= 0) {
      this.activeToast = this.toastQueue.shift() ?? null;
      this.toastTimer = this.activeToast ? TOAST_DURATION_SEC : 0;
    }
  }

  public getActiveToast(): ToastNotification | null {
    return this.activeToast;
  }

  private advanceAchievement(id: AchievementId, value: number, additive = false): boolean {
    const def = ACHIEVEMENT_DEFS.find((d) => d.id === id);
    if (!def) return false;
    const entry = this.data.achievements[id];
    const nextProgress = additive ? entry.progress + value : Math.max(entry.progress, value);
    if (nextProgress === entry.progress && entry.unlocked) return false;

    entry.progress = Math.min(def.target, nextProgress);
    let newlyUnlocked = false;
    if (!entry.unlocked && nextProgress >= def.target) {
      entry.unlocked = true;
      entry.progress = def.target;
      entry.unlockedAt = Date.now();
      newlyUnlocked = true;
      this.enqueueToast('achievement', `ACHIEVEMENT: ${def.title}`, def.description, def.badgeColor);
    }
    this.save();
    return newlyUnlocked;
  }

  public reportDistance(meters: number): boolean {
    let unlocked = false;
    unlocked = this.advanceAchievement('first-milestone', meters) || unlocked;
    unlocked = this.advanceAchievement('ridge-conqueror', meters) || unlocked;
    unlocked = this.advanceAchievement('apex-legend', meters) || unlocked;
    return unlocked;
  }

  public reportAirTime(airSec: number): boolean {
    return this.advanceAchievement('zero-gravity', airSec);
  }

  public reportFlips(delta: number): boolean {
    if (delta <= 0) return false;
    this.data.totalFlips += delta;
    return this.advanceAchievement('acrobat', this.data.totalFlips);
  }

  public reportPerfectTouchdown(): boolean {
    return this.advanceAchievement('butter-landing', 1);
  }

  public reportBridgeCrossed(): boolean {
    this.bridgesCrossedRun += 1;
    this.data.totalBridgesCrossed += 1;
    return this.advanceAchievement('bridge-runner', this.data.totalBridgesCrossed);
  }

  public reportPropsShattered(count: number): boolean {
    if (count <= 0) return false;
    this.data.totalPropsShattered += count;
    return this.advanceAchievement('demolition-crew', this.data.totalPropsShattered);
  }

  public reportBiomeVisited(biomeId: BiomeId): boolean {
    if (!this.data.visitedBiomes.includes(biomeId)) {
      this.data.visitedBiomes.push(biomeId);
    }
    return this.advanceAchievement('world-traveler', this.data.visitedBiomes.length);
  }

  public reportMaxedStat(): boolean {
    return this.advanceAchievement('master-mechanic', 1);
  }

  public reportPhotoCaptured(): boolean {
    return this.advanceAchievement('shutterbug', 1);
  }

  public getAchievementList(): Array<{ def: AchievementDef; item: AchievementProgressItem }> {
    return ACHIEVEMENT_DEFS.map((def) => ({
      def,
      item: this.data.achievements[def.id] ?? { unlocked: false, progress: 0, unlockedAt: null },
    }));
  }

  public getUnlockedCount(): number {
    return ACHIEVEMENT_DEFS.reduce(
      (acc, d) => acc + (this.data.achievements[d.id]?.unlocked ? 1 : 0),
      0
    );
  }
}
