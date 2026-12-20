import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { MELTDOWN_CONFIG } from '../core/config';
import type { GhostStanding, MedalTier } from '../core/types';

interface Waypoint {
  /** Normalized route progress [0..1] along the ghost's total run time. */
  t: number;
  x: number;
  y: number;
  z: number;
  /** Roll/orientation around Z: 0 = upright (-Y), +Math.PI/2 = sideways (+X wall). */
  flipped: number;
}

interface GhostConfig {
  id: string;
  name: string;
  countryCode: string;
  finishSeconds: number;
  laneOffsetX: number;
  color: Color3;
  colorHex: string;
  drawFlag: (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => void;
}

interface GhostInstance {
  cfg: GhostConfig;
  root: TransformNode;
  body: AbstractMesh;
  tag: AbstractMesh;
  currentZ: number;
  currentProgress: number;
  finished: boolean;
}

const ROUTE_WAYPOINTS: Waypoint[] = [
  { t: 0.0, x: 0, y: 1.1, z: 0, flipped: 0 },
  { t: 0.06, x: 0, y: 1.1, z: 9.2, flipped: 0 },
  { t: 0.09, x: 0, y: 2.9, z: 12.2, flipped: 0 },
  { t: 0.12, x: 0, y: 1.0, z: 18.8, flipped: 0 },
  { t: 0.15, x: 0, y: 1.8, z: 24.5, flipped: 0 },
  { t: 0.25, x: 0, y: 1.7, z: 50.5, flipped: 0 },
  { t: 0.37, x: 0.4, y: 1.7, z: 85.0, flipped: 0 },
  { t: 0.41, x: 3.9, y: 1.5, z: 89.5, flipped: 1 },
  { t: 0.47, x: 3.6, y: 2.3, z: 103.5, flipped: 1 },
  { t: 0.51, x: 3.9, y: 1.5, z: 112.0, flipped: 1 },
  { t: 0.55, x: 3.4, y: 1.7, z: 116.5, flipped: 0 },
  { t: 0.59, x: 0.0, y: 1.7, z: 126.5, flipped: 0 },
  { t: 0.62, x: 0.0, y: 2.2, z: 131.5, flipped: 0 },
  { t: 0.69, x: 0.0, y: 1.7, z: 132.2, flipped: 0 },
  { t: 0.73, x: 0.0, y: 1.7, z: 143.5, flipped: 0 },
  { t: 0.76, x: 3.9, y: 1.5, z: 147.0, flipped: 1 },
  { t: 0.82, x: 3.8, y: 1.6, z: 165.0, flipped: 1 },
  { t: 0.86, x: 0.4, y: 1.7, z: 171.5, flipped: 0 },
  { t: 0.91, x: 0.0, y: 1.7, z: 179.5, flipped: 0 },
  { t: 0.96, x: 0.0, y: 1.7, z: 193.0, flipped: 0 },
  { t: 1.0, x: 0.0, y: 1.7, z: 203.0, flipped: 0 },
];

const GHOST_CONFIGS: GhostConfig[] = [
  {
    id: 'jp',
    name: 'Kira',
    countryCode: 'JP',
    finishSeconds: 36.4,
    laneOffsetX: -2.25,
    color: new Color3(0.16, 0.92, 1.0),
    colorHex: '#22d3ee',
    drawFlag: (ctx, x, y, w, h) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(x + w * 0.5, y + h * 0.5, h * 0.3, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  {
    id: 'br',
    name: 'Luma',
    countryCode: 'BR',
    finishSeconds: 42.2,
    laneOffsetX: 2.25,
    color: new Color3(0.24, 0.94, 0.58),
    colorHex: '#34d399',
    drawFlag: (ctx, x, y, w, h) => {
      ctx.fillStyle = '#15803d';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(x + w * 0.5, y + h * 0.14);
      ctx.lineTo(x + w * 0.88, y + h * 0.5);
      ctx.lineTo(x + w * 0.5, y + h * 0.86);
      ctx.lineTo(x + w * 0.12, y + h * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#1d4ed8';
      ctx.beginPath();
      ctx.arc(x + w * 0.5, y + h * 0.5, h * 0.19, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  {
    id: 'us',
    name: 'Vex',
    countryCode: 'US',
    finishSeconds: 49.8,
    laneOffsetX: -1.15,
    color: new Color3(1.0, 0.56, 0.28),
    colorHex: '#fb923c',
    drawFlag: (ctx, x, y, w, h) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = '#dc2626';
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(x, y + i * (h / 3.6), w, h / 7.2);
      }
      ctx.fillStyle = '#1e3a8a';
      ctx.fillRect(x, y, w * 0.45, h * 0.55);
    },
  },
];

export function computeMedalAndPercentile(timeSeconds: number): {
  medal: MedalTier;
  worldPercentile: number;
} {
  const { goldSeconds, silverSeconds } = MELTDOWN_CONFIG.medals;
  const medal: MedalTier =
    timeSeconds <= goldSeconds ? 'gold' : timeSeconds <= silverSeconds ? 'silver' : 'bronze';

  // Smooth deterministic global percentile curve (top 1% at ~33s, ~12% at 40s, ~38% at 52s)
  let topPct = 50;
  if (timeSeconds <= 34) {
    topPct = 1;
  } else if (timeSeconds <= goldSeconds) {
    topPct = 1 + ((timeSeconds - 34) / (goldSeconds - 34)) * 11;
  } else if (timeSeconds <= silverSeconds) {
    topPct = 12 + ((timeSeconds - goldSeconds) / (silverSeconds - goldSeconds)) * 28;
  } else if (timeSeconds <= 75) {
    topPct = 40 + ((timeSeconds - silverSeconds) / (75 - silverSeconds)) * 42;
  } else {
    topPct = 82 + Math.min(16, (timeSeconds - 75) * 0.4);
  }
  return {
    medal,
    worldPercentile: Math.max(1, Math.min(99, Math.round(topPct))),
  };
}

/**
 * 3 translucent AI "Global Ghost Racers" gliding smoothly along the Meltdown course
 * with procedurally drawn country-flag nameplates (zero external assets or physics bodies).
 */
export class GhostRacers {
  private readonly ghosts: GhostInstance[] = [];
  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly baseUp = new Vector3(0, 1, 0);
  private readonly targetUp = new Vector3(0, 1, 0);
  private readonly quat = Quaternion.Identity();

  constructor(scene: Scene) {
    for (const cfg of GHOST_CONFIGS) {
      const root = new TransformNode(`ghost_${cfg.id}_root`, scene);
      root.rotationQuaternion = Quaternion.Identity();

      const mat = new StandardMaterial(`ghost_${cfg.id}_mat`, scene);
      mat.diffuseColor = cfg.color;
      mat.emissiveColor = cfg.color.scale(0.85);
      mat.alpha = 0.42;
      mat.disableLighting = true;
      this.disposables.push(mat);

      const core = MeshBuilder.CreateCapsule(
        `ghost_${cfg.id}_body`,
        { height: 1.55, radius: 0.36, tessellation: 10, subdivisions: 2 },
        scene,
      );
      core.parent = root;
      core.material = mat;
      core.isPickable = false;

      const visor = MeshBuilder.CreateBox(
        `ghost_${cfg.id}_visor`,
        { width: 0.46, height: 0.16, depth: 0.22 },
        scene,
      );
      visor.parent = core;
      visor.position.set(0, 0.38, 0.26);
      visor.material = mat;
      visor.isPickable = false;

      const ring = MeshBuilder.CreateTorus(
        `ghost_${cfg.id}_ring`,
        { diameter: 0.88, thickness: 0.04, tessellation: 16 },
        scene,
      );
      ring.parent = core;
      ring.position.set(0, -0.05, 0);
      ring.rotation.x = 0.25;
      ring.material = mat;
      ring.isPickable = false;

      // Floating country-flag billboard tag
      const tex = new DynamicTexture(`ghost_${cfg.id}_tag_tex`, { width: 256, height: 64 }, scene, true);
      tex.hasAlpha = true;
      const ctx = tex.getContext() as CanvasRenderingContext2D;
      ctx.clearRect(0, 0, 256, 64);

      ctx.fillStyle = 'rgba(10, 15, 28, 0.82)';
      ctx.beginPath();
      ctx.roundRect(8, 8, 240, 48, 12);
      ctx.fill();
      ctx.strokeStyle = cfg.colorHex;
      ctx.lineWidth = 3;
      ctx.stroke();

      cfg.drawFlag(ctx, 22, 18, 42, 28);

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${cfg.name} · ${cfg.countryCode}`, 78, 33);
      tex.update(true);

      const tagMat = new StandardMaterial(`ghost_${cfg.id}_tag_mat`, scene);
      tagMat.diffuseTexture = tex;
      tagMat.emissiveTexture = tex;
      tagMat.useAlphaFromDiffuseTexture = true;
      tagMat.disableLighting = true;
      tagMat.backFaceCulling = false;
      this.disposables.push(tex, tagMat);

      const tag = MeshBuilder.CreatePlane(`ghost_${cfg.id}_tag`, { width: 1.72, height: 0.43 }, scene);
      tag.parent = root;
      const tagHeight = cfg.id === 'us' ? 1.82 : 1.34;
      tag.position.set(0, tagHeight, 0);
      tag.billboardMode = Mesh.BILLBOARDMODE_ALL;
      tag.material = tagMat;
      tag.isPickable = false;

      this.ghosts.push({
        cfg,
        root,
        body: core,
        tag,
        currentZ: 0,
        currentProgress: 0,
        finished: false,
      });
    }

    this.update(0);
  }

  public update(elapsedSeconds: number): void {
    for (const g of this.ghosts) {
      const progress = Math.max(0, Math.min(1, elapsedSeconds / g.cfg.finishSeconds));
      g.currentProgress = progress;
      g.finished = progress >= 1;

      const sample = this.sampleRoute(progress);
      const isFlipped = sample.flipped > 0.5;
      const x = isFlipped ? sample.x : sample.x + g.cfg.laneOffsetX;
      const bob = g.finished ? 0 : Math.sin(elapsedSeconds * 6 + g.cfg.laneOffsetX) * 0.08;
      const y = isFlipped ? sample.y + g.cfg.laneOffsetX * 0.7 : sample.y + bob;

      g.currentZ = sample.z;
      g.root.position.set(x, y, sample.z);

      this.targetUp.set(-sample.flipped, 1 - sample.flipped, 0).normalize();
      Quaternion.FromUnitVectorsToRef(this.baseUp, this.targetUp, this.quat);
      if (g.root.rotationQuaternion) {
        g.root.rotationQuaternion.copyFrom(this.quat);
      }

      // Gently fade slightly when parked past the finish line
      g.body.visibility = g.finished ? 0.35 : 0.9;
    }
  }

  private sampleRoute(progress: number): Waypoint {
    if (progress <= 0) return ROUTE_WAYPOINTS[0];
    const last = ROUTE_WAYPOINTS[ROUTE_WAYPOINTS.length - 1];
    if (progress >= 1) return last;

    for (let i = 0; i < ROUTE_WAYPOINTS.length - 1; i++) {
      const a = ROUTE_WAYPOINTS[i];
      const b = ROUTE_WAYPOINTS[i + 1];
      if (progress >= a.t && progress <= b.t) {
        const span = Math.max(1e-5, b.t - a.t);
        const u = (progress - a.t) / span;
        return {
          t: progress,
          x: a.x + (b.x - a.x) * u,
          y: a.y + (b.y - a.y) * u,
          z: a.z + (b.z - a.z) * u,
          flipped: a.flipped + (b.flipped - a.flipped) * u,
        };
      }
    }
    return last;
  }

  public getStandings(playerZ: number): { standings: GhostStanding[]; playerRank: number } {
    const standings: GhostStanding[] = this.ghosts.map((g) => ({
      name: g.cfg.name,
      countryCode: g.cfg.countryCode,
      finishSeconds: g.cfg.finishSeconds,
      progress: g.currentProgress,
      finished: g.finished,
      colorHex: g.cfg.colorHex,
    }));
    const aheadCount = this.ghosts.filter((g) => g.currentZ > playerZ + 0.25).length;
    return { standings, playerRank: aheadCount + 1 };
  }

  public reset(): void {
    this.update(0);
  }

  public dispose(): void {
    for (const g of this.ghosts) {
      g.root.dispose(false, true);
    }
    this.ghosts.length = 0;
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
