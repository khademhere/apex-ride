import * as THREE from 'three';
import { PackTelemetrySummary, RivalRuntimeState } from './types';

function rankOrdinal(rank: number): string {
  if (rank === 1) return '1ST';
  if (rank === 2) return '2ND';
  if (rank === 3) return '3RD';
  return `${rank}TH`;
}

const _projVec = new THREE.Vector3();

export class RaceHud {
  private readonly topStripEl: HTMLElement;
  private readonly rankBadgeEl: HTMLElement;
  private readonly pipsContainer: HTMLElement;
  private readonly slipstreamBannerEl: HTMLElement;
  private readonly slipstreamFillEl: HTMLElement;
  private readonly slipstreamLabelEl: HTMLElement;
  private readonly tagsRootEl: HTMLElement;
  private readonly tagEls: HTMLElement[] = [];

  constructor(container: HTMLElement) {
    // Top-center compact live race strip (position badge + 280px live track pips + slipstream meter)
    this.topStripEl = document.createElement('div');
    this.topStripEl.dataset.el = 'race-hud-strip';
    this.topStripEl.className =
      'fixed top-[180px] sm:top-[72px] left-1/2 -translate-x-1/2 z-10 hidden flex-col items-center gap-1 pointer-events-none select-none';
    this.topStripEl.innerHTML = `
      <div class="hud-glass rounded-full px-2.5 sm:px-3.5 py-1 sm:py-1.5 flex items-center gap-2 sm:gap-3 shadow-lg">
        <span data-race="rank" class="text-[11px] sm:text-xs font-black tracking-wider text-amber-300 tabular-nums">1ST/4</span>
        <div data-race="track" class="relative w-[160px] sm:w-[280px] h-2 rounded-full bg-slate-900/90 border border-white/15"></div>
      </div>
      <div data-race="slipstream" class="hidden hud-glass rounded-full px-3 py-1 items-center gap-2 border-cyan-400/50">
        <span data-race="slip-label" class="text-[10px] font-black tracking-[0.16em] uppercase text-cyan-300">SLIPSTREAM</span>
        <div class="w-24 h-1.5 rounded-full bg-slate-900 overflow-hidden">
          <div data-race="slip-fill" class="h-full bg-cyan-400 transition-[width] duration-75" style="width:0%"></div>
        </div>
      </div>
    `;
    container.appendChild(this.topStripEl);

    this.rankBadgeEl = this.topStripEl.querySelector('[data-race="rank"]')!;
    this.pipsContainer = this.topStripEl.querySelector('[data-race="track"]')!;
    this.slipstreamBannerEl = this.topStripEl.querySelector('[data-race="slipstream"]')!;
    this.slipstreamFillEl = this.topStripEl.querySelector('[data-race="slip-fill"]')!;
    this.slipstreamLabelEl = this.topStripEl.querySelector('[data-race="slip-label"]')!;

    // Floating camera-projected rival tags layer (pointer-events-none)
    this.tagsRootEl = document.createElement('div');
    this.tagsRootEl.dataset.el = 'rival-tags';
    this.tagsRootEl.className = 'fixed inset-0 z-10 pointer-events-none overflow-hidden';
    container.appendChild(this.tagsRootEl);

    for (let i = 0; i < 3; i++) {
      const tag = document.createElement('div');
      tag.className =
        'absolute hidden -translate-x-1/2 -translate-y-full px-2 py-0.5 rounded-md bg-slate-950/85 border border-white/15 text-[10px] font-black tracking-wider whitespace-nowrap shadow';
      this.tagsRootEl.appendChild(tag);
      this.tagEls.push(tag);
    }
  }

  public update(
    summary: PackTelemetrySummary,
    rivals: readonly RivalRuntimeState[],
    playerX: number,
    camera: THREE.PerspectiveCamera,
    viewportW: number,
    viewportH: number,
    visible: boolean,
    showTags: boolean
  ): void {
    const activePack = visible && summary.totalCars > 1;
    this.topStripEl.classList.toggle('hidden', !activePack);
    this.topStripEl.classList.toggle('flex', activePack);

    if (!activePack) {
      for (const t of this.tagEls) t.classList.add('hidden');
      return;
    }

    this.rankBadgeEl.textContent = `${rankOrdinal(summary.playerRank)}/${summary.totalCars}`;

    // Render 280px relative pack progress bar centered around pack window
    const standings = summary.standings;
    const minX = Math.min(...standings.map((s) => s.distance));
    const maxX = Math.max(...standings.map((s) => s.distance));
    const span = Math.max(45, maxX - minX + 12);

    this.pipsContainer.innerHTML = standings
      .map((s) => {
        const pct = Math.max(4, Math.min(96, ((s.distance - minX + 6) / span) * 100));
        const sizeClass = s.isPlayer ? 'w-3 h-3 -top-0.5 ring-2 ring-white' : 'w-2.5 h-2.5 -top-[1px]';
        return `<span style="left:${pct.toFixed(1)}%;background:${s.colorHex}" class="absolute -translate-x-1/2 rounded-full ${sizeClass}"></span>`;
      })
      .join('');

    // Slipstream indicator
    const draft = summary.slipstream;
    const showDraft = draft.charge > 0.04;
    this.slipstreamBannerEl.classList.toggle('hidden', !showDraft);
    this.slipstreamBannerEl.classList.toggle('flex', showDraft);
    if (showDraft) {
      this.slipstreamFillEl.style.width = `${Math.round(draft.charge * 100)}%`;
      this.slipstreamLabelEl.textContent =
        draft.active && draft.targetName ? `SLIPSTREAM · ${draft.targetName}` : 'SLIPSTREAM';
    }

    // Update camera-projected world tags with screen-space anti-overlap separation
    const placedTags: Array<{ sx: number; sy: number }> = [];
    for (let i = 0; i < this.tagEls.length; i++) {
      const el = this.tagEls[i];
      const r = rivals[i];
      if (!showTags || !r || r.fadeAlpha < 0.35) {
        el.classList.add('hidden');
        continue;
      }

      _projVec.set(r.x, r.y + 1.9, r.identity.laneZ);
      _projVec.project(camera);

      // Clip guard: behind camera or far out of frustum
      if (_projVec.z < -1 || _projVec.z > 1 || _projVec.x < -1.08 || _projVec.x > 1.08) {
        el.classList.add('hidden');
        continue;
      }

      const sx = Math.max(52, Math.min(viewportW - 52, (_projVec.x * 0.5 + 0.5) * viewportW));
      let sy = (-_projVec.y * 0.5 + 0.5) * viewportH;
      if (sy < 30 || sy > viewportH - 40) {
        el.classList.add('hidden');
        continue;
      }

      // Nudge vertically if overlapping an already-placed tag
      for (let attempt = 0; attempt < 3; attempt++) {
        const overlaps = placedTags.some(
          (p) => Math.abs(sx - p.sx) < 96 && Math.abs(sy - p.sy) < 22
        );
        if (!overlaps) break;
        sy = sy > 110 ? sy - 24 : sy + 24;
      }
      placedTags.push({ sx, sy });

      const rel = r.x - playerX;
      const gapStr = `${rel >= 0 ? '+' : ''}${Math.round(rel)}m`;
      el.style.left = `${sx.toFixed(0)}px`;
      el.style.top = `${sy.toFixed(0)}px`;
      el.style.borderColor = `${r.identity.colorHex}88`;
      el.style.color = r.identity.colorHex;
      el.textContent = `${r.identity.name} ${gapStr}`;
      el.classList.remove('hidden');
    }
  }

  public renderStandingsHtml(summary: PackTelemetrySummary): string {
    if (summary.totalCars <= 1) return '';
    return `
      <div class="mt-3 rounded-xl bg-slate-900/75 border border-white/10 p-3 text-left">
        <div class="text-[10px] font-extrabold uppercase tracking-[0.18em] text-cyan-300 mb-2">Pack Finish Standings</div>
        <div class="flex flex-col gap-1">
          ${summary.standings
            .map(
              (s) => `
            <div class="flex items-center justify-between text-xs px-2 py-1 rounded-lg ${s.isPlayer ? 'bg-cyan-500/15 border border-cyan-400/35 font-bold text-white' : 'text-slate-300'}">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-6 font-black text-amber-300">${rankOrdinal(s.rank)}</span>
                <span class="w-2 h-2 rounded-full shrink-0" style="background:${s.colorHex}"></span>
                <span class="truncate">${s.name}</span>
                <span class="text-[10px] text-slate-400 hidden sm:inline">(${s.vehicleName})</span>
              </div>
              <div class="flex items-center gap-3 tabular-nums shrink-0">
                <span>${Math.round(s.distance)}m</span>
                <span class="text-slate-400">${s.rank === 1 ? 'LEADER' : `-${Math.round(s.gapMeters)}m`}</span>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  public dispose(): void {
    this.topStripEl.remove();
    this.tagsRootEl.remove();
  }
}
