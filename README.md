# APEX RIDGE

A browser-based 2.5D off-road hill-climb racing game built with Three.js and TypeScript. It combines a fixed 120Hz rigid-body suspension simulation, procedural PBR biomes, predictive Autoplay AI, a 2D spline Track Studio, a Pro Dyno Tuning Workshop, and 4-car pack racing — running entirely client-side with zero backend required.

## Key Features

- **120Hz Suspension & Drivetrain Physics (`src/physics.ts`)** — Fixed-timestep (`1/120 s`) multi-wheel spring-damper simulation, terrain slope & surface grip modeling (dry, wet, black ice), nitro boost, mid-air pitch control, and stunt combo chaining (`src/combos.ts`).
- **5 Procedural PBR Biomes (`src/types.ts`, `src/textures.ts`, `src/terrain.ts`)** — *Golden Alpine Ridge*, *Obsidian Volcanic Canyon*, *Glacial Aurora Pass*, *Cyber-Neon Red Rock Canyon*, and *Emerald Monsoon Highlands* with deterministic seeded tracks, instanced scenery (`src/scenery.ts`), volumetric sky dome & lightning (`src/skyDome.ts`, `src/dynamicWeather.ts`), and 3D tire tracks (`src/tireTracks.ts`).
- **5 Distinct Vehicles (`src/types.ts`, `src/vehicleMesh.ts`, `src/vehicleRig.ts`)** — *Baja Trophy Truck*, *Carbon Rally Buggy*, *6×6 Armored Crawler*, *Cyber-Rover Electric 4×4*, and *Twin-Turbo Sand Rail Monster* spanning combustion, EV, and twin-turbo drivetrains.
- **3 Game Modes & 12 Achievements (`src/challenges.ts`)** — Endless Expedition, Time Attack 1,000m Sprint (with splits and Bronze–Platinum medals), and Eco-Fuel Mastery, plus 12 trackable achievements.
- **Predictive Autoplay AI (`src/autoplay.ts`)** — Three selectable personalities (*Safe Explorer*, *Stunt Showman*, *Speedrunner*) with hill-climb run-up backups, tip recovery, bridge sprinting, boulder evasion, ice feathering, and slipstream overtaking.
- **4-Car Pack Racing (`src/rivals.ts`, `src/raceHud.ts`, `src/raceTelemetry.ts`)** — Up to 3 AI rivals with parallel-lane or same-lane soft contact, slipstream drafting, live standings, and split timing.
- **Dynamic Weather Fronts & Environmental Hazards (`src/weather.ts`, `src/dynamicWeather.ts`, `src/hazards.ts`)** — Multi-stage weather transitions (`clear`, `overcast`, `peak-storm`, `sunbreak`), wind gusts, lightning (with photosensitivity-safe option), falling boulders, collapsing bridge planks, thermal geysers, and black-ice zones.
- **Interactive 2D Spline Track Studio (`src/trackEditor.ts`, `src/trackSerializer.ts`)** — Sculpt terrain curves, place bridges, launch ramps, fuel canisters, coin arcs, destructible props, and hazards, run 1-click Autoplay stress-tests, and export/import compact shareable `APEX1` blueprint codes. Includes 3 built-in showcase tracks: *Skybridge Canyon*, *Magma Gauntlet*, and *Neon Velocity*.
- **Garage, Upgrades & Custom Livery Studio (`src/garage.ts`, `src/liveries.ts`)** — Persistent coin economy, Lv. 1–5 upgrades (Engine, Suspension, Tires, Turbo), body paints, metallic/carbon/chrome finishes, rim finishes, headlight tints, and underglow lighting.
- **Pro Dyno Tuning & Simulation Damage (`src/tuningDyno.ts`, `src/damage.ts`)** — Six real-time tuning sliders (Spring Stiffness, Damper Rebound, Ride Height, Final Drive Ratio, Tire Pressure, Center of Gravity) with presets (*Stock*, *Hill Climber*, *Big-Air Stunt*, *High-Speed Baja*), plus optional 4-subsystem Simulation Damage (Engine, Suspension, Tires, Chassis) with field repairs and checkpoint pit stops.
- **Cinematics, Telemetry & Tools** — Holographic Ghost Car (`src/ghost.ts`), Pro Telemetry canvas (`src/telemetry.ts`), 10-second Action Replay (`src/replay.ts`), 360° Photo Mode with PNG export (`src/photoMode.ts`), Auto-Director camera & Dynamic Time-of-Day (`src/director.ts`), Post-FX shader stack (`src/postfx.ts`), progressive vehicle wear (`src/vehicleWear.ts`), Web Audio spatial mixer (`src/audio.ts`), 60-second Graphics Benchmark (`src/benchmark.ts`), and WebGL context recovery (`src/diagnostics.ts`).
- **Client-Side Persistence** — Progress, liveries, tunes, custom tracks, ghosts, audio, post-FX, pack settings, hazard configs, and preferences persist automatically in `localStorage`.

### Controls

| Action | Key(s) |
| --- | --- |
| Gas / Accelerate | `W`, `D`, `↑`, `→` |
| Brake / Reverse | `A`, `S`, `↓`, `←` |
| Nitro Boost | `Shift`, `Space` |
| Lean Nose Up | `Q` |
| Toggle Autoplay AI | `E`, `Tab` |
| Cycle Camera | `C` |
| Garage & Livery Studio | `G` |
| Pro Dyno Tuning Workshop | `U` |
| Field Repair (Simulation Damage) | `F` |
| Track Studio | `B` |
| Pro Telemetry | `T` |
| Action Replay | `V` |
| Photo Mode | `P` |
| Mute Audio | `M` |
| Instant Restart | `R` |
| Controls Help | `?` |
| Pause / Close Overlay | `Esc` |

## Tech Stack

Matching `package.json`:

- **Core Engine & UI:** Three.js (`three` `^0.187.0`), TypeScript (`typescript` `^7.0.2`), Tailwind CSS v4 (`tailwindcss` `^4.3.3`, `@tailwindcss/vite` `^4.3.3`), Web Audio API, HTML5 Canvas 2D
- **Build & Tooling:** Vite (`vite` `^8.3.0`), `tsx` (`^4.21.0`), `esbuild` (`^0.25.0`), `autoprefixer` (`^10.4.21`), `@types/three` (`^0.187.0`), `@types/node` (`^22.14.0`)
- **Additional Packages in `package.json` (template defaults, not imported by `src/main.ts`):** `react`, `react-dom`, `@vitejs/plugin-react`, `lucide-react`, `motion`, `express`, `dotenv`, `@google/genai`, `@types/react`, `@types/react-dom`, `@types/express`

> Note: `index.html` loads `/src/main.ts` directly. `src/App.tsx` and `src/main.tsx` are unused scaffold files.

## Environment Variables

No environment variables are required to run APEX RIDGE locally — all gameplay, physics, audio, and persistence run in the browser.

Variables referenced in `.env.example` and `vite.config.ts`:

| Name | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Placeholder from `.env.example` for optional Gemini API integration; unused by the current client-side runtime. |
| `APP_URL` | Placeholder from `.env.example` for hosted deployment URL metadata; unused by the current client-side runtime. |
| `DISABLE_HMR` | Optional Vite config flag (`vite.config.ts`); set to `true` to disable HMR and file watching during automated edits. |

## Local Setup

### Prerequisites

- **Node.js** (v20+ recommended) and **npm** (or **Bun**, since `bun.lock` is included)

### Steps

1. **Clone the repository**
   ```bash
   git clone <your-repo-url>
   cd <your-repo-directory>
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Start the development server**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000` in a WebGL-capable browser.

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts Vite dev server on `http://localhost:3000` (`--host=0.0.0.0`) |
| `npm run build` | Builds the production bundle to `dist/` |
| `npm run preview` | Previews the production build locally |
| `npm run lint` | Runs TypeScript type checking (`tsc --noEmit`) |
| `npm run test:autoplay` | Runs the automated Autoplay AI audit suite (`src/autoplayAudit.ts`) |
| `npm run clean` | Removes `dist` and `server.js` |

You can also run the unit test suite directly with:

```bash
npx tsx --test src/game.test.ts
```
