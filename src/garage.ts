import {
  BiomeId,
  GarageSaveData,
  UpgradeMultipliers,
  UpgradeStatKey,
  VEHICLES,
  VehicleId,
  VehicleUpgrades,
  normalizeVehicleId,
} from './types';

export const GARAGE_STORAGE_KEY = 'apex_ridge_garage_v1';
export const MAX_UPGRADE_LEVEL = 5;
export const STARTER_COINS = 150;

export interface UpgradeStatDefinition {
  key: UpgradeStatKey;
  label: string;
  description: string;
  costs: [number, number, number, number]; // Lv1->2, 2->3, 3->4, 4->5
}

export const UPGRADE_DEFINITIONS: UpgradeStatDefinition[] = [
  {
    key: 'engine',
    label: 'Engine',
    description: '+9% wheel torque & +6% top RPM speed per level',
    costs: [120, 260, 480, 800],
  },
  {
    key: 'suspension',
    label: 'Suspension',
    description: 'Stiffer coilovers, cleaner landings & bump damping',
    costs: [100, 220, 420, 720],
  },
  {
    key: 'tires',
    label: 'Tires',
    description: '+10% steep ridge & wet/black-ice traction per level',
    costs: [110, 240, 450, 760],
  },
  {
    key: 'turbo',
    label: 'Turbo & Tank',
    description: '+9% fuel tank, +12% nitro capacity & faster spool',
    costs: [130, 280, 520, 860],
  },
];

export const DEFAULT_UPGRADES: VehicleUpgrades = {
  engine: 1,
  suspension: 1,
  tires: 1,
  turbo: 1,
};

export const DEFAULT_UPGRADE_MULTIPLIERS: UpgradeMultipliers = {
  torqueMult: 1,
  maxSpeedMult: 1,
  stiffnessMult: 1,
  dampingMult: 1,
  gripMult: 1,
  fuelCapMult: 1,
  nitroCapMult: 1,
  nitroRegenMult: 1,
};

function clampLevel(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(MAX_UPGRADE_LEVEL, Math.round(n)));
}

function sanitizeUpgrades(raw: unknown): VehicleUpgrades {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    engine: clampLevel(obj.engine),
    suspension: clampLevel(obj.suspension),
    tires: clampLevel(obj.tires),
    turbo: clampLevel(obj.turbo),
  };
}

export function createDefaultSaveData(legacyBest = 0): GarageSaveData {
  const safeLegacy = Number.isFinite(legacyBest) && legacyBest > 0 ? Math.round(legacyBest) : 0;
  return {
    version: 1,
    coins: STARTER_COINS,
    selectedVehicle: 'baja-truck',
    bestByBiome: {
      alpine: safeLegacy,
      volcanic: 0,
      aurora: 0,
      'cyber-canyon': 0,
      monsoon: 0,
    },
    upgrades: {
      'baja-truck': { ...DEFAULT_UPGRADES },
      'rally-buggy': { ...DEFAULT_UPGRADES },
      'armored-6x6': { ...DEFAULT_UPGRADES },
      'cyber-rover': { ...DEFAULT_UPGRADES },
      'sand-rail': { ...DEFAULT_UPGRADES },
    },
  };
}

export function sanitizeSaveData(raw: unknown, legacyBest = 0): GarageSaveData {
  const fallback = createDefaultSaveData(legacyBest);
  if (!raw || typeof raw !== 'object') return fallback;

  const obj = raw as Record<string, unknown>;
  const selectedVehicle = normalizeVehicleId(obj.selectedVehicle);

  const coinsRaw = Number(obj.coins);
  const coins = Number.isFinite(coinsRaw) && coinsRaw >= 0 ? Math.round(coinsRaw) : fallback.coins;

  const rawBest =
    obj.bestByBiome && typeof obj.bestByBiome === 'object'
      ? (obj.bestByBiome as Record<string, unknown>)
      : {};
  const cleanDist = (v: unknown, minFallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.max(minFallback, Math.round(n)) : minFallback;
  };

  const rawUpgrades =
    obj.upgrades && typeof obj.upgrades === 'object'
      ? (obj.upgrades as Record<string, unknown>)
      : {};

  return {
    version: 1,
    coins,
    selectedVehicle,
    bestByBiome: {
      alpine: cleanDist(rawBest.alpine, fallback.bestByBiome.alpine),
      volcanic: cleanDist(rawBest.volcanic, 0),
      aurora: Math.max(cleanDist(rawBest.aurora, 0), cleanDist(rawBest.glacial, 0)),
      'cyber-canyon': cleanDist(rawBest['cyber-canyon'], 0),
      monsoon: cleanDist(rawBest.monsoon, 0),
    },
    upgrades: {
      'baja-truck': sanitizeUpgrades(rawUpgrades['baja-truck'] ?? rawUpgrades.trophy),
      'rally-buggy': sanitizeUpgrades(rawUpgrades['rally-buggy'] ?? rawUpgrades.buggy),
      'armored-6x6': sanitizeUpgrades(rawUpgrades['armored-6x6'] ?? rawUpgrades.crawler),
      'cyber-rover': sanitizeUpgrades(rawUpgrades['cyber-rover']),
      'sand-rail': sanitizeUpgrades(rawUpgrades['sand-rail']),
    },
  };
}

export function getUpgradeCost(stat: UpgradeStatKey, currentLevel: number): number | null {
  if (currentLevel >= MAX_UPGRADE_LEVEL || currentLevel < 1) return null;
  const def = UPGRADE_DEFINITIONS.find((d) => d.key === stat);
  if (!def) return null;
  return def.costs[currentLevel - 1] ?? null;
}

export function computeUpgradeMultipliers(upgrades: VehicleUpgrades): UpgradeMultipliers {
  const eng = clampLevel(upgrades.engine) - 1;
  const susp = clampLevel(upgrades.suspension) - 1;
  const tire = clampLevel(upgrades.tires) - 1;
  const turb = clampLevel(upgrades.turbo) - 1;

  return {
    torqueMult: 1 + eng * 0.09,
    maxSpeedMult: 1 + eng * 0.06,
    stiffnessMult: 1 + susp * 0.065,
    dampingMult: 1 + susp * 0.09,
    gripMult: 1 + tire * 0.1,
    fuelCapMult: 1 + turb * 0.09,
    nitroCapMult: 1 + turb * 0.12,
    nitroRegenMult: 1 + turb * 0.16,
  };
}

export interface VehicleStatBarSnapshot {
  power: number; // 0..100
  suspension: number; // 0..100
  traction: number; // 0..100
  turboTank: number; // 0..100
}

export function computeVehicleStatBars(
  vehicleId: VehicleId,
  upgrades: VehicleUpgrades
): VehicleStatBarSnapshot {
  const spec = VEHICLES[vehicleId];
  const m = computeUpgradeMultipliers(upgrades);

  const powerRaw = ((spec.engineTorque * m.torqueMult) / spec.mass / 36) * 65 +
    ((spec.maxSpeed * m.maxSpeedMult) / 42) * 35;
  const avgStiff =
    spec.wheels.reduce((acc, w) => acc + w.stiffness, 0) / Math.max(1, spec.wheels.length);
  const suspRaw = ((avgStiff * m.stiffnessMult) / 135) * 60 + m.dampingMult * 26;
  const tractionRaw = ((spec.tireGrip * m.gripMult) / 2.1) * 86 + (spec.wheels.length >= 3 ? 10 : 0);
  const turboRaw = ((spec.fuelCapacity * m.fuelCapMult) / 160) * 45 + (m.nitroCapMult / 1.55) * 55;

  const clampPct = (v: number) => Math.max(18, Math.min(100, Math.round(v)));
  return {
    power: clampPct(powerRaw),
    suspension: clampPct(suspRaw),
    traction: clampPct(tractionRaw),
    turboTank: clampPct(turboRaw),
  };
}

export class GarageStore {
  private data: GarageSaveData;

  constructor(initialData?: GarageSaveData) {
    if (initialData) {
      this.data = sanitizeSaveData(initialData);
    } else {
      this.data = this.loadFromStorage();
    }
  }

  private getLegacyBest(): number {
    try {
      if (typeof localStorage === 'undefined') return 0;
      return Number(localStorage.getItem('apex_ridge_best') || '0') || 0;
    } catch {
      return 0;
    }
  }

  private loadFromStorage(): GarageSaveData {
    const legacyBest = this.getLegacyBest();
    try {
      if (typeof localStorage === 'undefined') {
        return createDefaultSaveData(legacyBest);
      }
      const raw = localStorage.getItem(GARAGE_STORAGE_KEY);
      if (!raw) {
        const fresh = createDefaultSaveData(legacyBest);
        this.persistToStorage(fresh);
        return fresh;
      }
      const parsed = JSON.parse(raw) as unknown;
      return sanitizeSaveData(parsed, legacyBest);
    } catch {
      return createDefaultSaveData(legacyBest);
    }
  }

  private persistToStorage(data: GarageSaveData = this.data): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(GARAGE_STORAGE_KEY, JSON.stringify(data));
      const alpineBest = Math.round(data.bestByBiome.alpine);
      localStorage.setItem('apex_ridge_best', String(alpineBest));
    } catch {
      // Storage blocked or quota exceeded: keep running seamlessly in memory
    }
  }

  public getSnapshot(): GarageSaveData {
    return {
      version: 1,
      coins: this.data.coins,
      selectedVehicle: this.data.selectedVehicle,
      bestByBiome: { ...this.data.bestByBiome },
      upgrades: {
        'baja-truck': { ...this.data.upgrades['baja-truck'] },
        'rally-buggy': { ...this.data.upgrades['rally-buggy'] },
        'armored-6x6': { ...this.data.upgrades['armored-6x6'] },
        'cyber-rover': { ...this.data.upgrades['cyber-rover'] },
        'sand-rail': { ...this.data.upgrades['sand-rail'] },
      },
    };
  }

  public getCoins(): number {
    return this.data.coins;
  }

  public addCoins(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.data.coins += Math.round(amount);
    this.persistToStorage();
  }

  public spendCoins(amount: number): boolean {
    if (!Number.isFinite(amount) || amount <= 0) return false;
    const cost = Math.round(amount);
    if (this.data.coins < cost) return false;
    this.data.coins -= cost;
    this.persistToStorage();
    return true;
  }

  public getSelectedVehicle(): VehicleId {
    return this.data.selectedVehicle;
  }

  public setSelectedVehicle(id: VehicleId): void {
    this.data.selectedVehicle = id;
    this.persistToStorage();
  }

  public getVehicleUpgrades(id: VehicleId): VehicleUpgrades {
    return { ...this.data.upgrades[id] };
  }

  public getMultipliers(id: VehicleId): UpgradeMultipliers {
    return computeUpgradeMultipliers(this.data.upgrades[id]);
  }

  public getBestDistance(biomeId: BiomeId): number {
    return this.data.bestByBiome[biomeId] || 0;
  }

  public recordBestDistance(biomeId: BiomeId, distance: number): boolean {
    const rounded = Math.round(distance);
    if (!Number.isFinite(rounded) || rounded <= this.data.bestByBiome[biomeId]) {
      return false;
    }
    this.data.bestByBiome[biomeId] = rounded;
    this.persistToStorage();
    return true;
  }

  public purchaseUpgrade(vehicleId: VehicleId, stat: UpgradeStatKey): {
    ok: boolean;
    newLevel: number;
    coinsLeft: number;
  } {
    const current = this.data.upgrades[vehicleId][stat];
    const cost = getUpgradeCost(stat, current);
    if (cost === null || this.data.coins < cost) {
      return { ok: false, newLevel: current, coinsLeft: this.data.coins };
    }

    this.data.coins -= cost;
    this.data.upgrades[vehicleId][stat] = current + 1;
    this.persistToStorage();
    return {
      ok: true,
      newLevel: current + 1,
      coinsLeft: this.data.coins,
    };
  }

  public hasAnyMaxedStat(): boolean {
    for (const u of Object.values(this.data.upgrades)) {
      if (
        u.engine >= MAX_UPGRADE_LEVEL ||
        u.suspension >= MAX_UPGRADE_LEVEL ||
        u.tires >= MAX_UPGRADE_LEVEL ||
        u.turbo >= MAX_UPGRADE_LEVEL
      ) {
        return true;
      }
    }
    return false;
  }

  public resetSave(): void {
    this.data = createDefaultSaveData(0);
    this.persistToStorage();
  }
}
