import {
  HeadlightTintId,
  LiverySaveData,
  PaintFinishId,
  RimFinishId,
  VehicleId,
  VehicleLivery,
  VEHICLES,
} from './types';

export const LIVERY_STORAGE_KEY = 'apex_ridge_liveries_v1';

export interface SwatchOption {
  id: string;
  label: string;
  hex: string;
}

export const BODY_PAINT_SWATCHES: SwatchOption[] = [
  { id: 'sunset-orange', label: 'Baja Blaze', hex: '#e84a27' },
  { id: 'cobalt-cyan', label: 'Apex Cyan', hex: '#0ea5e9' },
  { id: 'crimson-red', label: 'Inferno Red', hex: '#dc2626' },
  { id: 'emerald-pearl', label: 'Emerald GT', hex: '#10b981' },
  { id: 'stealth-graphite', label: 'Stealth Slate', hex: '#334155' },
  { id: 'solar-gold', label: 'Solar Amber', hex: '#f59e0b' },
  { id: 'cyber-violet', label: 'Cyber Magenta', hex: '#d946ef' },
  { id: 'glacier-white', label: 'Glacier White', hex: '#e2e8f0' },
];

export const UNDERGLOW_SWATCHES: SwatchOption[] = [
  { id: 'ug-cyan', label: 'Cyan', hex: '#22d3ee' },
  { id: 'ug-magenta', label: 'Magenta', hex: '#e879f9' },
  { id: 'ug-emerald', label: 'Emerald', hex: '#34d399' },
  { id: 'ug-amber', label: 'Amber', hex: '#fbbf24' },
  { id: 'ug-crimson', label: 'Crimson', hex: '#f43f5e' },
  { id: 'ug-violet', label: 'Violet', hex: '#a78bfa' },
];

export interface PaintFinishSpec {
  label: string;
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  useCarbonPattern?: boolean;
}

export const PAINT_FINISH_SPECS: Record<PaintFinishId, PaintFinishSpec> = {
  'gloss-clearcoat': {
    label: 'Gloss Clearcoat',
    metalness: 0.42,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
  },
  'satin-metallic': {
    label: 'Satin Metallic',
    metalness: 0.68,
    roughness: 0.38,
    clearcoat: 0.42,
    clearcoatRoughness: 0.28,
  },
  'matte-carbon': {
    label: 'Matte Carbon',
    metalness: 0.16,
    roughness: 0.56,
    clearcoat: 0.12,
    clearcoatRoughness: 0.45,
    useCarbonPattern: true,
  },
  'anodized-chrome': {
    label: 'Anodized Chrome',
    metalness: 0.94,
    roughness: 0.14,
    clearcoat: 0.85,
    clearcoatRoughness: 0.06,
  },
};

export interface RimFinishSpec {
  label: string;
  color: string;
  metalness: number;
  roughness: number;
  neonLip: boolean;
}

export const RIM_FINISH_SPECS: Record<RimFinishId, RimFinishSpec> = {
  'brushed-alloy': {
    label: 'Brushed Alloy',
    color: '#cbd5e1',
    metalness: 0.88,
    roughness: 0.24,
    neonLip: false,
  },
  'gold-bronze': {
    label: 'Rally Bronze',
    color: '#c7a45a',
    metalness: 0.86,
    roughness: 0.26,
    neonLip: false,
  },
  'gloss-black': {
    label: 'Gloss Black',
    color: '#181c24',
    metalness: 0.55,
    roughness: 0.18,
    neonLip: false,
  },
  'neon-trim': {
    label: 'Neon Lip',
    color: '#1e2430',
    metalness: 0.65,
    roughness: 0.2,
    neonLip: true,
  },
};

export interface HeadlightTintSpec {
  label: string;
  hex: string;
  beamHex: string;
}

export const HEADLIGHT_TINT_SPECS: Record<HeadlightTintId, HeadlightTintSpec> = {
  'rally-amber': {
    label: 'Rally Amber',
    hex: '#fbbf24',
    beamHex: '#ffe5a3',
  },
  'xenon-white': {
    label: 'Xenon White',
    hex: '#f8fafc',
    beamHex: '#f8fafc',
  },
  'ice-cyan': {
    label: 'Ice Cyan',
    hex: '#38bdf8',
    beamHex: '#bae6fd',
  },
  'neon-violet': {
    label: 'Neon Violet',
    hex: '#c084fc',
    beamHex: '#e9d5ff',
  },
};

export const DEFAULT_LIVERIES: Record<VehicleId, VehicleLivery> = {
  'baja-truck': {
    bodyColor: VEHICLES['baja-truck'].paintColor,
    paintFinish: 'gloss-clearcoat',
    rimFinish: 'gold-bronze',
    headlightTint: 'rally-amber',
    underglowEnabled: false,
    underglowColor: '#fbbf24',
  },
  'rally-buggy': {
    bodyColor: VEHICLES['rally-buggy'].paintColor,
    paintFinish: 'gloss-clearcoat',
    rimFinish: 'brushed-alloy',
    headlightTint: 'xenon-white',
    underglowEnabled: false,
    underglowColor: '#22d3ee',
  },
  'armored-6x6': {
    bodyColor: '#334155',
    paintFinish: 'satin-metallic',
    rimFinish: 'gloss-black',
    headlightTint: 'rally-amber',
    underglowEnabled: false,
    underglowColor: '#fbbf24',
  },
  'cyber-rover': {
    bodyColor: '#334155',
    paintFinish: 'matte-carbon',
    rimFinish: 'neon-trim',
    headlightTint: 'ice-cyan',
    underglowEnabled: true,
    underglowColor: '#22d3ee',
  },
  'sand-rail': {
    bodyColor: VEHICLES['sand-rail'].paintColor,
    paintFinish: 'anodized-chrome',
    rimFinish: 'brushed-alloy',
    headlightTint: 'neon-violet',
    underglowEnabled: true,
    underglowColor: '#e879f9',
  },
};

function isHexColor(raw: unknown): raw is string {
  return typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw);
}

function sanitizeVehicleLivery(raw: unknown, fallback: VehicleLivery): VehicleLivery {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const obj = raw as Record<string, unknown>;
  const paintFinish: PaintFinishId =
    typeof obj.paintFinish === 'string' && obj.paintFinish in PAINT_FINISH_SPECS
      ? (obj.paintFinish as PaintFinishId)
      : fallback.paintFinish;
  const rimFinish: RimFinishId =
    typeof obj.rimFinish === 'string' && obj.rimFinish in RIM_FINISH_SPECS
      ? (obj.rimFinish as RimFinishId)
      : fallback.rimFinish;
  const headlightTint: HeadlightTintId =
    typeof obj.headlightTint === 'string' && obj.headlightTint in HEADLIGHT_TINT_SPECS
      ? (obj.headlightTint as HeadlightTintId)
      : fallback.headlightTint;

  return {
    bodyColor: isHexColor(obj.bodyColor) ? obj.bodyColor.toLowerCase() : fallback.bodyColor,
    paintFinish,
    rimFinish,
    headlightTint,
    underglowEnabled:
      typeof obj.underglowEnabled === 'boolean' ? obj.underglowEnabled : fallback.underglowEnabled,
    underglowColor: isHexColor(obj.underglowColor)
      ? obj.underglowColor.toLowerCase()
      : fallback.underglowColor,
  };
}

export function createDefaultLiveryData(): LiverySaveData {
  return {
    version: 1,
    vehicles: {
      'baja-truck': { ...DEFAULT_LIVERIES['baja-truck'] },
      'rally-buggy': { ...DEFAULT_LIVERIES['rally-buggy'] },
      'armored-6x6': { ...DEFAULT_LIVERIES['armored-6x6'] },
      'cyber-rover': { ...DEFAULT_LIVERIES['cyber-rover'] },
      'sand-rail': { ...DEFAULT_LIVERIES['sand-rail'] },
    },
  };
}

export function sanitizeLiveryData(raw: unknown): LiverySaveData {
  const fallback = createDefaultLiveryData();
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  const rawVehicles =
    obj.vehicles && typeof obj.vehicles === 'object'
      ? (obj.vehicles as Record<string, unknown>)
      : {};

  return {
    version: 1,
    vehicles: {
      'baja-truck': sanitizeVehicleLivery(
        rawVehicles['baja-truck'] ?? rawVehicles.trophy,
        fallback.vehicles['baja-truck']
      ),
      'rally-buggy': sanitizeVehicleLivery(
        rawVehicles['rally-buggy'] ?? rawVehicles.buggy,
        fallback.vehicles['rally-buggy']
      ),
      'armored-6x6': sanitizeVehicleLivery(
        rawVehicles['armored-6x6'] ?? rawVehicles.crawler,
        fallback.vehicles['armored-6x6']
      ),
      'cyber-rover': sanitizeVehicleLivery(
        rawVehicles['cyber-rover'],
        fallback.vehicles['cyber-rover']
      ),
      'sand-rail': sanitizeVehicleLivery(
        rawVehicles['sand-rail'],
        fallback.vehicles['sand-rail']
      ),
    },
  };
}

export class LiveryStore {
  private data: LiverySaveData;

  constructor(initialData?: LiverySaveData) {
    if (initialData) {
      this.data = sanitizeLiveryData(initialData);
    } else {
      this.data = this.load();
    }
  }

  private load(): LiverySaveData {
    try {
      if (typeof localStorage === 'undefined') return createDefaultLiveryData();
      const raw = localStorage.getItem(LIVERY_STORAGE_KEY);
      if (!raw) return createDefaultLiveryData();
      return sanitizeLiveryData(JSON.parse(raw));
    } catch {
      return createDefaultLiveryData();
    }
  }

  private persist(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(LIVERY_STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore storage block or quota error
    }
  }

  public getLivery(vehicleId: VehicleId): VehicleLivery {
    return { ...this.data.vehicles[vehicleId] };
  }

  public updateLivery(vehicleId: VehicleId, patch: Partial<VehicleLivery>): VehicleLivery {
    const merged = sanitizeVehicleLivery(
      { ...this.data.vehicles[vehicleId], ...patch },
      DEFAULT_LIVERIES[vehicleId]
    );
    this.data.vehicles[vehicleId] = merged;
    this.persist();
    return { ...merged };
  }

  public resetVehicleLivery(vehicleId: VehicleId): VehicleLivery {
    const def = { ...DEFAULT_LIVERIES[vehicleId] };
    this.data.vehicles[vehicleId] = def;
    this.persist();
    return { ...def };
  }

  public resetAll(): void {
    this.data = createDefaultLiveryData();
    this.persist();
  }
}
