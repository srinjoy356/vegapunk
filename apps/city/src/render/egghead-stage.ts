import { Application, Container, Graphics, Text } from "pixi.js";
import { BUILDING_IDS, BUILDING_LAYOUT, EGGHEAD_PALETTE } from "../state/theme.js";
import type { BuildingId, CityState, DroneState } from "../state/types.js";

export type SelectionTarget =
  | { kind: "building"; id: BuildingId }
  | { kind: "drone"; issueKey: string };

interface DroneSprite {
  container: Container;
  body: Graphics;
  label: Text;
  x: number;
  y: number;
}

interface Snowflake {
  x: number;
  y: number;
  r: number;
  speed: number;
}

const LOGICAL_WIDTH = 960;
const LOGICAL_HEIGHT = 540;

export class EggheadStage {
  private app: Application;
  private world = new Container();
  private snowLayer = new Graphics();
  private radarArm = new Graphics();
  private buildingBoxes = new Map<BuildingId, Graphics>();
  private droneLayer = new Container();
  private droneSprites = new Map<string, DroneSprite>();
  private blackoutLayer = new Graphics();
  private snowflakes: Snowflake[] = [];
  private latestState: CityState | null = null;
  private onSelect: (target: SelectionTarget) => void;

  private constructor(app: Application, onSelect: (target: SelectionTarget) => void) {
    this.app = app;
    this.onSelect = onSelect;
  }

  static async create(
    host: HTMLElement,
    onSelect: (target: SelectionTarget) => void
  ): Promise<EggheadStage> {
    const app = new Application();
    await app.init({
      resizeTo: host,
      backgroundColor: EGGHEAD_PALETTE.nightSky,
      antialias: true,
    });
    host.appendChild(app.canvas);

    const stage = new EggheadStage(app, onSelect);
    stage.buildScene();
    app.ticker.add((ticker) => stage.tick(ticker.deltaMS));
    return stage;
  }

  private buildScene(): void {
    this.app.stage.addChild(this.world);
    this.drawIslandBackdrop();
    this.drawBuildings();
    this.world.addChild(this.droneLayer);

    this.initSnow();
    this.world.addChild(this.snowLayer);

    this.blackoutLayer.rect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT).fill({
      color: EGGHEAD_PALETTE.blackoutOverlay,
      alpha: 0.72,
    });
    this.blackoutLayer.visible = false;
    this.world.addChild(this.blackoutLayer);

    this.fitToViewport();
    window.addEventListener("resize", () => this.fitToViewport());
  }

  private fitToViewport(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const scale = Math.min(w / LOGICAL_WIDTH, h / LOGICAL_HEIGHT);
    this.world.scale.set(scale);
    this.world.x = (w - LOGICAL_WIDTH * scale) / 2;
    this.world.y = (h - LOGICAL_HEIGHT * scale) / 2;
  }

  private drawIslandBackdrop(): void {
    const bg = new Graphics();
    bg.rect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT).fill(EGGHEAD_PALETTE.harborWater);

    // Egghead winter island mass
    bg.roundRect(45, 55, 620, 445, 48)
      .fill(EGGHEAD_PALETTE.islandSnow)
      .stroke({ color: EGGHEAD_PALETTE.islandBorder, width: 2 });

    // Mainland (target repo main branch)
    bg.roundRect(710, 60, 215, 290, 24)
      .fill(0x102038)
      .stroke({ color: EGGHEAD_PALETTE.emerald, width: 2, alpha: 0.65 });

    // Quality Gate Bridge connecting Labophase to Mainland
    bg.rect(640, 200, 85, 32)
      .fill(0x1e293b)
      .stroke({ color: EGGHEAD_PALETTE.emerald, width: 2 });

    // Connecting transit lanes
    const lanes: [BuildingId, BuildingId][] = [
      ["sonar_harbor", "shaka_dome"],
      ["shaka_dome", "edison_workshop"],
      ["edison_workshop", "pythagoras_lab"],
      ["pythagoras_lab", "mainland_bridge"],
      ["shaka_dome", "york_vault"],
      ["shaka_dome", "punk_records"],
      ["mainland_bridge", "atlas_dock"],
    ];
    for (const [fromId, toId] of lanes) {
      const from = BUILDING_LAYOUT[fromId];
      const to = BUILDING_LAYOUT[toId];
      bg.moveTo(from.x, from.y)
        .lineTo(to.x, to.y)
        .stroke({ color: 0x334155, width: 2, alpha: 0.6 });
    }
    this.world.addChild(bg);

    // Radar sweep at SonarQube Harbor
    const harbor = BUILDING_LAYOUT.sonar_harbor;
    this.radarArm.x = harbor.x;
    this.radarArm.y = harbor.y;
    this.radarArm
      .moveTo(0, 0)
      .lineTo(68, -14)
      .lineTo(68, 14)
      .closePath()
      .fill({ color: EGGHEAD_PALETTE.cyan, alpha: 0.18 });
    this.world.addChild(this.radarArm);
  }

  private drawBuildings(): void {
    for (const id of BUILDING_IDS) {
      const spec = BUILDING_LAYOUT[id];
      const group = new Container();
      group.x = spec.x;
      group.y = spec.y;
      group.eventMode = "static";
      group.cursor = "pointer";
      group.on("pointertap", () => this.onSelect({ kind: "building", id }));

      const box = new Graphics();
      this.paintBuildingBox(box, spec.width, spec.height, spec.accentHex, false, false);
      group.addChild(box);
      this.buildingBoxes.set(id, box);

      const title = new Text({
        text: spec.label,
        style: {
          fill: EGGHEAD_PALETTE.snowWhite,
          fontSize: 11,
          fontWeight: "bold",
          fontFamily: "monospace",
        },
      });
      title.anchor.set(0.5);
      title.y = -8;
      group.addChild(title);

      const sub = new Text({
        text: spec.subtitle,
        style: {
          fill: EGGHEAD_PALETTE.slate,
          fontSize: 9,
          fontFamily: "monospace",
        },
      });
      sub.anchor.set(0.5);
      sub.y = 10;
      group.addChild(sub);

      this.world.addChild(group);
    }
  }

  private paintBuildingBox(
    box: Graphics,
    w: number,
    h: number,
    accent: number,
    active: boolean,
    alert: boolean
  ): void {
    box.clear();
    const borderColor = alert ? EGGHEAD_PALETTE.crimson : accent;
    box.roundRect(-w / 2, -h / 2, w, h, 12)
      .fill({ color: active ? 0x172a4a : 0x0d172a, alpha: 0.94 })
      .stroke({ color: borderColor, width: active || alert ? 3 : 1.5 });
  }

  private initSnow(): void {
    for (let i = 0; i < 65; i += 1) {
      this.snowflakes.push({
        x: Math.random() * LOGICAL_WIDTH,
        y: Math.random() * LOGICAL_HEIGHT,
        r: 1 + Math.random() * 1.5,
        speed: 12 + Math.random() * 20,
      });
    }
  }

  public updateState(state: CityState): void {
    this.latestState = state;
    this.blackoutLayer.visible = state.blackout;

    for (const id of BUILDING_IDS) {
      const box = this.buildingBoxes.get(id);
      const spec = BUILDING_LAYOUT[id];
      const bState = state.buildings[id];
      if (box) {
        this.paintBuildingBox(
          box,
          spec.width,
          spec.height,
          spec.accentHex,
          bState.active,
          bState.alert
        );
      }
    }

    const activeKeys = new Set(Object.keys(state.drones));
    for (const [key, sprite] of this.droneSprites.entries()) {
      if (!activeKeys.has(key)) {
        this.droneLayer.removeChild(sprite.container);
        this.droneSprites.delete(key);
      }
    }

    const drones = Object.values(state.drones);
    drones.forEach((drone, idx) => {
      this.syncDroneSprite(drone, idx);
    });
  }

  private syncDroneSprite(drone: DroneState, index: number): void {
    let sprite = this.droneSprites.get(drone.issueKey);
    const target = BUILDING_LAYOUT[drone.buildingId];
    const offsetAngle = (index % 8) * (Math.PI / 4);
    const targetX = target.x + Math.cos(offsetAngle) * 28;
    const targetY = target.y + Math.sin(offsetAngle) * 24;

    if (!sprite) {
      const container = new Container();
      container.x = targetX;
      container.y = targetY;
      container.eventMode = "static";
      container.cursor = "pointer";
      container.on("pointertap", () =>
        this.onSelect({ kind: "drone", issueKey: drone.issueKey })
      );

      const body = new Graphics();
      const label = new Text({
        text: drone.issueKey,
        style: {
          fill: EGGHEAD_PALETTE.snowWhite,
          fontSize: 9,
          fontWeight: "bold",
          fontFamily: "monospace",
        },
      });
      label.anchor.set(0.5, 1.5);
      container.addChild(body, label);
      this.droneLayer.addChild(container);
      sprite = { container, body, label, x: targetX, y: targetY };
      this.droneSprites.set(drone.issueKey, sprite);
    }

    sprite.x = targetX;
    sprite.y = targetY;
    const color = this.colorForDroneState(drone.state);
    sprite.body.clear();
    sprite.body
      .circle(0, 0, 7)
      .fill(color)
      .stroke({ color: EGGHEAD_PALETTE.snowWhite, width: 1.5 });
  }

  private colorForDroneState(state: DroneState["state"]): number {
    switch (state) {
      case "MERGED":
        return EGGHEAD_PALETTE.emerald;
      case "REJECTED":
      case "ROLLED_BACK":
        return EGGHEAD_PALETTE.crimson;
      case "NEEDS_HUMAN":
        return EGGHEAD_PALETTE.amber;
      case "FIXING":
      case "FIXED_LOCAL":
        return EGGHEAD_PALETTE.purple;
      default:
        return EGGHEAD_PALETTE.cyan;
    }
  }

  private tick(deltaMs: number): void {
    const dt = deltaMs / 1000;
    if (!this.latestState?.blackout) {
      this.radarArm.rotation += dt * 1.1;
    }

    // Smoothly move drones toward their ledger-derived building coordinates
    for (const sprite of this.droneSprites.values()) {
      sprite.container.x += (sprite.x - sprite.container.x) * Math.min(1, dt * 6);
      sprite.container.y += (sprite.y - sprite.container.y) * Math.min(1, dt * 6);
    }

    // Winter island snowfall
    this.snowLayer.clear();
    for (const flake of this.snowflakes) {
      flake.y += flake.speed * dt;
      if (flake.y > LOGICAL_HEIGHT) {
        flake.y = 0;
        flake.x = Math.random() * LOGICAL_WIDTH;
      }
      this.snowLayer.circle(flake.x, flake.y, flake.r).fill({
        color: EGGHEAD_PALETTE.snowWhite,
        alpha: 0.35,
      });
    }
  }

  public destroy(): void {
    this.app.destroy(true, { children: true });
  }
}
