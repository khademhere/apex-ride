import { ComboState, StuntEvent, StuntType } from './types';

export const COMBO_WINDOW_SEC = 5.5;
export const MAX_COMBO_MULTIPLIER = 5;

const STUNT_SPECS: Record<
  StuntType,
  { label: string; basePoints: number; baseCoins: number; nitroGain: number }
> = {
  BIG_AIR: { label: 'BIG AIR', basePoints: 120, baseCoins: 10, nitroGain: 8 },
  FRONT_FLIP: { label: 'FRONT FLIP', basePoints: 240, baseCoins: 20, nitroGain: 14 },
  BACK_FLIP: { label: 'BACK FLIP', basePoints: 240, baseCoins: 20, nitroGain: 14 },
  PERFECT_TOUCHDOWN: {
    label: 'PERFECT TOUCHDOWN',
    basePoints: 180,
    baseCoins: 15,
    nitroGain: 12,
  },
  BRIDGE_FLYER: { label: 'BRIDGE FLYER', basePoints: 160, baseCoins: 12, nitroGain: 10 },
  WRECKING_BALL: { label: 'WRECKING BALL', basePoints: 110, baseCoins: 8, nitroGain: 6 },
  CLOSE_CALL: { label: 'CLOSE CALL', basePoints: 190, baseCoins: 16, nitroGain: 11 },
};

export interface ComboBankResult {
  coinsAwarded: number;
  nitroAwarded: number;
  multiplier: number;
  chainCount: number;
  banner: string;
}

export class ComboEngine {
  private active = false;
  private multiplier = 1;
  private chainCount = 0;
  private timer = 0;
  private bankCoins = 0;
  private totalStuntPoints = 0;
  private recentStunts: StuntEvent[] = [];
  private lastBankBanner = '';
  private lastBankAge = 99;

  private dangerPitchTimer = 0;
  private closeCallCooldown = 0;

  public reset(): void {
    this.active = false;
    this.multiplier = 1;
    this.chainCount = 0;
    this.timer = 0;
    this.bankCoins = 0;
    this.totalStuntPoints = 0;
    this.recentStunts = [];
    this.lastBankBanner = '';
    this.lastBankAge = 99;
    this.dangerPitchTimer = 0;
    this.closeCallCooldown = 0;
  }

  public triggerStunt(
    type: StuntType,
    timestampSec: number,
    customLabel?: string
  ): { event: StuntEvent; nitroGain: number } {
    const spec = STUNT_SPECS[type];
    this.chainCount += 1;
    this.multiplier = Math.min(MAX_COMBO_MULTIPLIER, this.chainCount);
    this.active = true;
    this.timer = COMBO_WINDOW_SEC;
    this.bankCoins += spec.baseCoins;
    this.totalStuntPoints += spec.basePoints * this.multiplier;

    const event: StuntEvent = {
      type,
      label: customLabel ?? spec.label,
      basePoints: spec.basePoints,
      baseCoins: spec.baseCoins,
      nitroGain: spec.nitroGain,
      timestamp: timestampSec,
    };
    this.recentStunts.unshift(event);
    if (this.recentStunts.length > 4) {
      this.recentStunts.length = 4;
    }
    return { event, nitroGain: spec.nitroGain };
  }

  public checkCloseCall(
    dt: number,
    absRelPitch: number,
    groundedCount: number,
    totalWheels: number,
    wrecked: boolean,
    timestampSec: number
  ): { triggered: boolean; nitroGain: number } {
    if (this.closeCallCooldown > 0) {
      this.closeCallCooldown = Math.max(0, this.closeCallCooldown - dt);
    }
    if (wrecked) {
      this.dangerPitchTimer = 0;
      return { triggered: false, nitroGain: 0 };
    }
    if (absRelPitch > 0.85) {
      this.dangerPitchTimer += dt;
    } else if (
      this.dangerPitchTimer >= 0.16 &&
      absRelPitch < 0.28 &&
      groundedCount >= Math.min(2, totalWheels) &&
      this.closeCallCooldown <= 0
    ) {
      this.dangerPitchTimer = 0;
      this.closeCallCooldown = 3.5;
      const res = this.triggerStunt('CLOSE_CALL', timestampSec);
      return { triggered: true, nitroGain: res.nitroGain };
    } else if (groundedCount === 0) {
      // Hold danger status across brief hop
      this.dangerPitchTimer = Math.max(0, this.dangerPitchTimer - dt * 0.25);
    } else {
      this.dangerPitchTimer = 0;
    }
    return { triggered: false, nitroGain: 0 };
  }

  public step(dt: number, wrecked: boolean): ComboBankResult | null {
    const safeDt = Math.max(0, dt);
    this.lastBankAge += safeDt;

    if (wrecked && this.active) {
      this.active = false;
      this.multiplier = 1;
      this.chainCount = 0;
      this.timer = 0;
      this.bankCoins = 0;
      this.recentStunts = [];
      this.lastBankBanner = 'COMBO SHATTERED!';
      this.lastBankAge = 0;
      return null;
    }

    if (!this.active) return null;

    this.timer -= safeDt;
    if (this.timer <= 0) {
      const coinsAwarded = Math.max(1, Math.round(this.bankCoins * this.multiplier));
      const nitroAwarded = Math.min(35, this.chainCount * 4);
      const mult = this.multiplier;
      const count = this.chainCount;
      const banner = `COMBO BANKED ×${mult} (+${coinsAwarded} COINS)`;

      this.active = false;
      this.multiplier = 1;
      this.chainCount = 0;
      this.timer = 0;
      this.bankCoins = 0;
      this.recentStunts = [];
      this.lastBankBanner = banner;
      this.lastBankAge = 0;

      return {
        coinsAwarded,
        nitroAwarded,
        multiplier: mult,
        chainCount: count,
        banner,
      };
    }

    return null;
  }

  public getState(): ComboState {
    return {
      active: this.active,
      multiplier: this.multiplier,
      maxMultiplier: MAX_COMBO_MULTIPLIER,
      chainCount: this.chainCount,
      timer: Math.max(0, this.timer),
      maxTimer: COMBO_WINDOW_SEC,
      bankCoins: this.bankCoins * this.multiplier,
      totalStuntPoints: this.totalStuntPoints,
      recentStunts: this.recentStunts.slice(),
      lastBankBanner: this.lastBankBanner,
      lastBankAge: this.lastBankAge,
    };
  }
}
