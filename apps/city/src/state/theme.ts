import type { BuildingId } from "./types.js";

export interface BuildingSpec {
  id: BuildingId;
  label: string;
  subtitle: string;
  x: number;
  y: number;
  width: number;
  height: number;
  accentHex: number;
  accentCss: string;
}

/**
 * Egghead City Winter Island Palette (nighttime Labophase + Harbor).
 * Original procedural art direction only.
 */
export const EGGHEAD_PALETTE = {
  nightSky: 0x070b14,
  harborWater: 0x0b162a,
  islandSnow: 0x16243d,
  islandBorder: 0x2a456b,
  cyan: 0x38bdf8,
  emerald: 0x34d399,
  amber: 0xfbbf24,
  crimson: 0xf87171,
  purple: 0xa78bfa,
  slate: 0x94a3b8,
  snowWhite: 0xe2e8f0,
  blackoutOverlay: 0x03050a,
} as const;

/**
 * Normalized 960x540 logical stage layout for Egghead City.
 * 8 landmarks arranged across Harbor -> Labophase -> Mainland Bridge.
 */
export const BUILDING_LAYOUT: Record<BuildingId, BuildingSpec> = {
  sonar_harbor: {
    id: "sonar_harbor",
    label: "SonarQube Harbor",
    subtitle: "Issue Radar & Queue",
    x: 110,
    y: 350,
    width: 110,
    height: 110,
    accentHex: EGGHEAD_PALETTE.cyan,
    accentCss: "#38bdf8",
  },
  shaka_dome: {
    id: "shaka_dome",
    label: "Shaka Dome",
    subtitle: "Labophase Chief",
    x: 300,
    y: 170,
    width: 130,
    height: 110,
    accentHex: EGGHEAD_PALETTE.cyan,
    accentCss: "#38bdf8",
  },
  edison_workshop: {
    id: "edison_workshop",
    label: "Edison Workshop",
    subtitle: "Tirion Fixer Bay",
    x: 300,
    y: 370,
    width: 130,
    height: 100,
    accentHex: EGGHEAD_PALETTE.amber,
    accentCss: "#fbbf24",
  },
  pythagoras_lab: {
    id: "pythagoras_lab",
    label: "Pythagoras Lab",
    subtitle: "Test & Gate Chamber",
    x: 520,
    y: 270,
    width: 130,
    height: 105,
    accentHex: EGGHEAD_PALETTE.emerald,
    accentCss: "#34d399",
  },
  york_vault: {
    id: "york_vault",
    label: "York Vault",
    subtitle: "Budget & Governor",
    x: 520,
    y: 105,
    width: 115,
    height: 85,
    accentHex: EGGHEAD_PALETTE.amber,
    accentCss: "#fbbf24",
  },
  punk_records: {
    id: "punk_records",
    label: "Punk Records",
    subtitle: "Ledger Archive",
    x: 115,
    y: 120,
    width: 115,
    height: 90,
    accentHex: EGGHEAD_PALETTE.purple,
    accentCss: "#a78bfa",
  },
  atlas_dock: {
    id: "atlas_dock",
    label: "Atlas Dock",
    subtitle: "Patrol & Revert",
    x: 730,
    y: 410,
    width: 120,
    height: 90,
    accentHex: EGGHEAD_PALETTE.crimson,
    accentCss: "#f87171",
  },
  mainland_bridge: {
    id: "mainland_bridge",
    label: "Mainland Gate",
    subtitle: "PR & Main Branch",
    x: 775,
    y: 215,
    width: 135,
    height: 115,
    accentHex: EGGHEAD_PALETTE.emerald,
    accentCss: "#34d399",
  },
};

export const BUILDING_IDS = Object.keys(BUILDING_LAYOUT) as BuildingId[];
