import type { Camera } from '@babylonjs/core/Cameras/camera';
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
import type { GhostMarker, GhostStanding, MedalTier } from '../core/types';

export const SECTOR_CHECKPOINTS = [30, 58, 86, 128, 152, 178] as const;

const TRAIL_SEGMENTS = 12;
const TRAIL_SAMPLE_INTERVAL = 0.055;
const PB_STORAGE_KEY = 'flipshift_meltdown_pb_v1';
const PB_GHOST_ENABLED_KEY = 'flipshift_meltdown_pb_ghost_enabled';

export interface PersonalBestSample {
  t: number;
  x: number;
  y: number;
  z: number;
  flipped: number;
}

export interface PersonalBestRecord {
  finishSeconds: number;
  samples: PersonalBestSample[];
  sectorTimes: number[];
}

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
  takesShortcut?: boolean;
  drawFlag: (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => void;
}

interface GhostInstance {
  cfg: GhostConfig;
  root: TransformNode;
  body: AbstractMesh;
  tag: AbstractMesh;
  tagBaseY: number;
  trailRibbon: Mesh;
  trailLeft: Vector3[];
  trailRight: Vector3[];
  trailPoints: Vector3[];
  trailUps: Vector3[];
  trailTimer: number;
  currentX: number;
  currentY: number;
  currentZ: number;
  prevX: number;
  prevZ: number;
  leanPitch: number;
  bankRoll: number;
  currentProgress: number;
  effectiveFinishSeconds: number;
  finished: boolean;
  isPb?: boolean;
}

const ROUTE_WAYPOINTS: Waypoint[] = [
  { t: 0.0, x: 0, y: 1.1, z: 0, flipped: 0 },
  { t: 0.06, x: 0, y: 1.1, z: 9.2, flipped: 0 },
  { t: 0.09, x: 0, y: 2.9, z: 12.2, flipped: 0 },
  { t: 0.12, x: 0, y: 1.0, z: 18.8, flipped: 0 },
  { t: 0.15, x: 0, y: 1.8, z: 24.5, flipped: 0 },
  { t: 0.25, x: 0, y: 1.7, z: 50.5, flipped: 0 },
  { t: 0.275, x: 0, y: 1.7, z: 56.0, flipped: 0 },
  { t: 0.305, x: 0, y: -0.65, z: 64.0, flipped: 0 },
  { t: 0.33, x: 2.6, y: -0.65, z: 70.0, flipped: 0 },
  { t: 0.352, x: 0, y: -0.05, z: 76.0, flipped: 0 },
  { t: 0.375, x: 0.2, y: 1.7, z: 84.5, flipped: 0 },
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
    laneOffsetX: -1.6,
    color: new Color3(0.16, 0.92, 1.0),
    colorHex: '#22d3ee',
    takesShortcut: true,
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
    laneOffsetX: 1.5,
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
    laneOffsetX: -1.4,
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
  private readonly tmpCamRight = new Vector3();
  private readonly tmpCamUp = new Vector3();
  private readonly tmpDelta = new Vector3();
  private readonly tmpTrailSide = new Vector3();
  private readonly tmpTrailDir = new Vector3();
  private lastElapsed = 0;
  private pbGhost: GhostInstance | null = null;
  private pbRecord: PersonalBestRecord | null = null;
  private pbGhostEnabled = true;
  private tagsVisible = false;

  constructor(scene: Scene) {
    this.pbRecord = this.loadPersonalBest();
    this.pbGhostEnabled = this.loadPbGhostEnabled();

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

      const trailBundle = this.createTrailRibbon(scene, `ghost_${cfg.id}`, cfg.color, 0.28);

      this.ghosts.push({
        cfg,
        root,
        body: core,
        tag,
        tagBaseY: tagHeight,
        trailRibbon: trailBundle.ribbon,
        trailLeft: trailBundle.left,
        trailRight: trailBundle.right,
        trailPoints: trailBundle.points,
        trailUps: trailBundle.ups,
        trailTimer: 0,
        currentX: 0,
        currentY: 1.1,
        currentZ: 0,
        prevX: 0,
        prevZ: 0,
        leanPitch: 0,
        bankRoll: 0,
        currentProgress: 0,
        effectiveFinishSeconds: cfg.finishSeconds,
        finished: false,
      });
    }

    // Optional 4th translucent gold Personal Best (PB) ghost
    this.pbGhost = this.createPbGhost(scene);
    this.syncPbGhostVisibility();
    this.update(0);
  }

  private createTrailRibbon(
    scene: Scene,
    prefix: string,
    color: Color3,
    alpha: number,
  ): {
    ribbon: Mesh;
    left: Vector3[];
    right: Vector3[];
    points: Vector3[];
    ups: Vector3[];
  } {
    const mat = new StandardMaterial(`${prefix}_trail_mat`, scene);
    mat.diffuseColor = color;
    mat.emissiveColor = color.scale(0.95);
    mat.alpha = alpha;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    this.disposables.push(mat);

    const points: Vector3[] = [];
    const ups: Vector3[] = [];
    const left: Vector3[] = [];
    const right: Vector3[] = [];
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      points.push(new Vector3(0, 1.1, 0));
      ups.push(new Vector3(0, 1, 0));
      left.push(new Vector3(-0.22, 1.1, 0));
      right.push(new Vector3(0.22, 1.1, 0));
    }

    const ribbon = MeshBuilder.CreateRibbon(
      `${prefix}_trail_ribbon`,
      {
        pathArray: [left, right],
        updatable: true,
        sideOrientation: Mesh.DOUBLESIDE,
      },
      scene,
    );
    ribbon.material = mat;
    ribbon.isPickable = false;
    ribbon.alwaysSelectAsActiveMesh = false;
    ribbon.setEnabled(false);
    this.disposables.push(ribbon);

    return { ribbon, left, right, points, ups };
  }

  private createPbGhost(scene: Scene): GhostInstance {
    const color = new Color3(0.98, 0.8, 0.16);
    const cfg: GhostConfig = {
      id: 'pb',
      name: 'PB',
      countryCode: 'BEST',
      finishSeconds: this.pbRecord?.finishSeconds ?? 0,
      laneOffsetX: 0,
      color,
      colorHex: '#facc15',
      drawFlag: (ctx, x, y, w, h) => {
        ctx.fillStyle = '#422006';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.moveTo(x + w * 0.18, y + h * 0.78);
        ctx.lineTo(x + w * 0.24, y + h * 0.26);
        ctx.lineTo(x + w * 0.5, y + h * 0.5);
        ctx.lineTo(x + w * 0.76, y + h * 0.26);
        ctx.lineTo(x + w * 0.82, y + h * 0.78);
        ctx.closePath();
        ctx.fill();
      },
    };

    const root = new TransformNode('ghost_pb_root', scene);
    root.rotationQuaternion = Quaternion.Identity();

    const mat = new StandardMaterial('ghost_pb_mat', scene);
    mat.diffuseColor = color;
    mat.emissiveColor = color.scale(0.9);
    mat.alpha = 0.48;
    mat.disableLighting = true;
    this.disposables.push(mat);

    const core = MeshBuilder.CreateCapsule(
      'ghost_pb_body',
      { height: 1.6, radius: 0.37, tessellation: 10, subdivisions: 2 },
      scene,
    );
    core.parent = root;
    core.material = mat;
    core.isPickable = false;

    const visor = MeshBuilder.CreateBox(
      'ghost_pb_visor',
      { width: 0.48, height: 0.16, depth: 0.22 },
      scene,
    );
    visor.parent = core;
    visor.position.set(0, 0.38, 0.27);
    visor.material = mat;
    visor.isPickable = false;

    const ring = MeshBuilder.CreateTorus(
      'ghost_pb_ring',
      { diameter: 0.94, thickness: 0.045, tessellation: 16 },
      scene,
    );
    ring.parent = core;
    ring.position.set(0, -0.05, 0);
    ring.rotation.x = 0.25;
    ring.material = mat;
    ring.isPickable = false;

    const tex = new DynamicTexture('ghost_pb_tag_tex', { width: 256, height: 64 }, scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 256, 64);
    ctx.fillStyle = 'rgba(20, 14, 4, 0.88)';
    ctx.beginPath();
    ctx.roundRect(8, 8, 240, 48, 12);
    ctx.fill();
    ctx.strokeStyle = cfg.colorHex;
    ctx.lineWidth = 3;
    ctx.stroke();
    cfg.drawFlag(ctx, 22, 18, 42, 28);
    ctx.fillStyle = '#fef08a';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('PB · BEST', 78, 33);
    tex.update(true);

    const tagMat = new StandardMaterial('ghost_pb_tag_mat', scene);
    tagMat.diffuseTexture = tex;
    tagMat.emissiveTexture = tex;
    tagMat.useAlphaFromDiffuseTexture = true;
    tagMat.disableLighting = true;
    tagMat.backFaceCulling = false;
    this.disposables.push(tex, tagMat);

    const tag = MeshBuilder.CreatePlane('ghost_pb_tag', { width: 1.72, height: 0.43 }, scene);
    tag.parent = root;
    tag.position.set(0, 1.56, 0);
    tag.billboardMode = Mesh.BILLBOARDMODE_ALL;
    tag.material = tagMat;
    tag.isPickable = false;

    const trailBundle = this.createTrailRibbon(scene, 'ghost_pb', color, 0.34);

    return {
      cfg,
      root,
      body: core,
      tag,
      tagBaseY: 1.56,
      trailRibbon: trailBundle.ribbon,
      trailLeft: trailBundle.left,
      trailRight: trailBundle.right,
      trailPoints: trailBundle.points,
      trailUps: trailBundle.ups,
      trailTimer: 0,
      currentX: 0,
      currentY: 1.1,
      currentZ: 0,
      prevX: 0,
      prevZ: 0,
      leanPitch: 0,
      bankRoll: 0,
      currentProgress: 0,
      effectiveFinishSeconds: cfg.finishSeconds,
      finished: false,
      isPb: true,
    };
  }

  private loadPersonalBest(): PersonalBestRecord | null {
    try {
      const raw = window.localStorage.getItem(PB_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PersonalBestRecord>;
      if (
        typeof parsed.finishSeconds !== 'number' ||
        !Number.isFinite(parsed.finishSeconds) ||
        parsed.finishSeconds <= 0 ||
        !Array.isArray(parsed.samples) ||
        parsed.samples.length < 2 ||
        !Array.isArray(parsed.sectorTimes)
      ) {
        return null;
      }
      return {
        finishSeconds: parsed.finishSeconds,
        samples: parsed.samples,
        sectorTimes: parsed.sectorTimes,
      };
    } catch {
      return null;
    }
  }

  private loadPbGhostEnabled(): boolean {
    try {
      return window.localStorage.getItem(PB_GHOST_ENABLED_KEY) !== '0';
    } catch {
      return true;
    }
  }

  private syncPbGhostVisibility(): void {
    if (!this.pbGhost) return;
    const active = Boolean(this.pbRecord && this.pbGhostEnabled);
    this.pbGhost.root.setEnabled(active);
    this.pbGhost.tag.setEnabled(active && this.tagsVisible);
    if (!active) {
      this.pbGhost.trailRibbon.setEnabled(false);
    }
  }

  public hasPersonalBest(): boolean {
    return this.pbRecord !== null;
  }

  public getPbSeconds(): number | null {
    return this.pbRecord ? this.pbRecord.finishSeconds : null;
  }

  public isPbGhostEnabled(): boolean {
    return this.pbGhostEnabled;
  }

  public setPbGhostEnabled(enabled: boolean): void {
    this.pbGhostEnabled = enabled;
    try {
      window.localStorage.setItem(PB_GHOST_ENABLED_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage access failures inside restricted iframes
    }
    this.syncPbGhostVisibility();
  }

  public savePersonalBestIfFaster(
    finishSeconds: number,
    samples: PersonalBestSample[],
    sectorTimes: number[],
  ): boolean {
    if (!Number.isFinite(finishSeconds) || finishSeconds <= 0 || samples.length < 2) {
      return false;
    }
    if (this.pbRecord && finishSeconds >= this.pbRecord.finishSeconds - 0.001) {
      return false;
    }
    const compactSamples = samples.map((s) => ({
      t: Number(s.t.toFixed(2)),
      x: Number(s.x.toFixed(2)),
      y: Number(s.y.toFixed(2)),
      z: Number(s.z.toFixed(2)),
      flipped: s.flipped > 0.5 ? 1 : 0,
    }));
    const record: PersonalBestRecord = {
      finishSeconds: Number(finishSeconds.toFixed(3)),
      samples: compactSamples,
      sectorTimes: sectorTimes.map((t) => Number(t.toFixed(3))),
    };
    this.pbRecord = record;
    if (this.pbGhost) {
      this.pbGhost.cfg.finishSeconds = record.finishSeconds;
    }
    try {
      window.localStorage.setItem(PB_STORAGE_KEY, JSON.stringify(record));
    } catch {
      // Ignore quota or restricted iframe errors
    }
    this.syncPbGhostVisibility();
    return true;
  }

  public update(elapsedSeconds: number, playerPos?: Vector3, cameraPos?: Vector3): void {
    const dt =
      elapsedSeconds < this.lastElapsed
        ? 0
        : Math.min(0.1, Math.max(0, elapsedSeconds - this.lastElapsed));
    const resetTrail = elapsedSeconds <= 0.01 || elapsedSeconds < this.lastElapsed;
    this.lastElapsed = elapsedSeconds;

    for (const g of this.ghosts) {
      if (resetTrail) {
        g.currentProgress = 0;
        g.effectiveFinishSeconds = g.cfg.finishSeconds;
      }

      // Gentle, fair soft rubber-banding (never affects PB ghost)
      if (dt > 0 && !g.finished) {
        let paceMult = 1.0;
        if (playerPos) {
          const gap = g.currentZ - playerPos.z;
          if (gap > 16) {
            paceMult = Math.max(0.9, 1 - (gap - 16) * 0.0028);
          } else if (gap < -18) {
            paceMult = Math.min(1.08, 1 + (-18 - gap) * 0.0022);
          }
        }
        g.currentProgress = Math.min(1, g.currentProgress + (dt / g.cfg.finishSeconds) * paceMult);
        if (g.currentProgress >= 1) {
          g.effectiveFinishSeconds = elapsedSeconds;
        }
      } else if (elapsedSeconds <= 0) {
        g.currentProgress = 0;
      }

      const progress = g.currentProgress;
      g.finished = progress >= 1;

      const sample = this.sampleRoute(progress);
      const isFlipped = sample.flipped > 0.5;
      const onShortcut = Boolean(g.cfg.takesShortcut) && sample.z >= 54.0 && sample.z <= 84.5;
      let x = isFlipped ? sample.x : sample.x + g.cfg.laneOffsetX;
      const bob = g.finished ? 0 : Math.sin(elapsedSeconds * 6 + g.cfg.laneOffsetX) * 0.08;
      let y = isFlipped ? sample.y + g.cfg.laneOffsetX * 0.7 : sample.y + bob;
      if (onShortcut) {
        // Blend Kira smoothly onto the elevated Cyan polarity shortcut lane (x=-6.2, top y=1.9 -> body y=2.9)
        const enterT = Math.min(1, Math.max(0, (sample.z - 54.0) / 3.8));
        const exitT = Math.min(1, Math.max(0, (84.5 - sample.z) / 3.5));
        const blend = Math.min(enterT, exitT);
        const smooth = blend * blend * (3 - 2 * blend);
        x = x + (-6.2 - x) * smooth;
        y = y + (2.9 + bob - y) * smooth;
      } else if (!isFlipped && sample.z >= 64.0 && sample.z <= 76.0) {
        // Match subtle banked curve cross-slope so lower-route rivals never clip or float
        const bankSlope = sample.z <= 70.0 ? -0.11 : 0.1;
        y += g.cfg.laneOffsetX * bankSlope;
      }

      g.prevX = g.currentX;
      g.prevZ = g.currentZ;
      g.currentX = x;
      g.currentY = y;
      g.currentZ = sample.z;
      g.root.position.set(x, y, sample.z);

      this.targetUp.set(-sample.flipped, 1 - sample.flipped, 0).normalize();
      Quaternion.FromUnitVectorsToRef(this.baseUp, this.targetUp, this.quat);
      if (g.root.rotationQuaternion) {
        g.root.rotationQuaternion.copyFrom(this.quat);
      }

      this.updateGhostTilt(g, dt, resetTrail, sample.flipped);
      // Gently fade slightly when parked past the finish line
      g.body.visibility = g.finished ? 0.35 : 0.9;
      this.updateTagScale(g, cameraPos);
      this.updateTrailRibbon(g, dt, resetTrail, this.targetUp, cameraPos);
    }

    if (this.pbGhost && this.pbRecord && this.pbGhostEnabled) {
      const sample = this.samplePb(elapsedSeconds, this.pbRecord.samples);
      const progress = Math.max(0, Math.min(1, elapsedSeconds / this.pbRecord.finishSeconds));
      this.pbGhost.prevX = this.pbGhost.currentX;
      this.pbGhost.prevZ = this.pbGhost.currentZ;
      this.pbGhost.currentProgress = progress;
      this.pbGhost.effectiveFinishSeconds = this.pbRecord.finishSeconds;
      this.pbGhost.finished = elapsedSeconds >= this.pbRecord.finishSeconds;
      this.pbGhost.currentX = sample.x;
      this.pbGhost.currentY = sample.y;
      this.pbGhost.currentZ = sample.z;
      this.pbGhost.root.position.set(sample.x, sample.y, sample.z);

      this.targetUp.set(-sample.flipped, 1 - sample.flipped, 0).normalize();
      Quaternion.FromUnitVectorsToRef(this.baseUp, this.targetUp, this.quat);
      if (this.pbGhost.root.rotationQuaternion) {
        this.pbGhost.root.rotationQuaternion.copyFrom(this.quat);
      }
      this.updateGhostTilt(this.pbGhost, dt, resetTrail, sample.flipped);
      this.pbGhost.body.visibility = this.pbGhost.finished ? 0.35 : 0.92;
      this.updateTagScale(this.pbGhost, cameraPos);
      this.updateTrailRibbon(this.pbGhost, dt, resetTrail, this.targetUp, cameraPos);
    }
  }

  /** Applies subtle speed-driven forward lean and lateral banking tilt to rival/PB meshes. */
  private updateGhostTilt(
    g: GhostInstance,
    dt: number,
    resetTrail: boolean,
    flippedAmount: number,
  ): void {
    if (resetTrail || g.finished || dt <= 0) {
      g.leanPitch = 0;
      g.bankRoll = 0;
      g.body.rotation.set(0, 0, 0);
      return;
    }
    const vx = (g.currentX - g.prevX) / dt;
    const vz = (g.currentZ - g.prevZ) / dt;
    const speed = Math.hypot(vx, vz);
    const flippingTuck = flippedAmount > 0.08 && flippedAmount < 0.92 ? 0.14 : 0;
    const targetPitch = Math.min(0.32, 0.05 + speed * 0.036 + flippingTuck);
    const targetBank = Math.max(-0.26, Math.min(0.26, -vx * 0.055));
    const lerp = 1 - Math.exp(-8.5 * dt);
    g.leanPitch += (targetPitch - g.leanPitch) * lerp;
    g.bankRoll += (targetBank - g.bankRoll) * lerp;
    g.body.rotation.set(g.leanPitch, 0, g.bankRoll);
  }

  /** Keeps rival nameplates crisp up close and legible downrange via distance clamping. */
  private updateTagScale(g: GhostInstance, cameraPos?: Vector3): void {
    if (!cameraPos) {
      g.tag.scaling.set(1, 1, 1);
      g.tag.position.y = g.tagBaseY;
      return;
    }
    const dist = Math.hypot(
      g.currentX - cameraPos.x,
      g.currentY - cameraPos.y,
      g.currentZ - cameraPos.z,
    );
    const scale = Math.max(0.85, Math.min(2.65, dist / 11.5));
    g.tag.scaling.set(scale, scale, 1);
    g.tag.position.y = g.tagBaseY + (scale - 1) * 0.36;
  }

  /** Updates the ghost's tapered ribbon trail mesh in-place (throttled + distance culled). */
  private updateTrailRibbon(
    g: GhostInstance,
    dt: number,
    resetTrail: boolean,
    up: Vector3,
    cameraPos?: Vector3,
  ): void {
    if (resetTrail) {
      g.trailTimer = 0;
      for (let i = 0; i < TRAIL_SEGMENTS; i++) {
        g.trailPoints[i].set(g.currentX, g.currentY, g.currentZ);
        g.trailUps[i].copyFrom(up);
      }
      g.trailRibbon.setEnabled(false);
      return;
    }

    g.trailTimer += dt;
    const shifted = g.trailTimer >= TRAIL_SAMPLE_INTERVAL;
    if (shifted) {
      g.trailTimer = 0;
      for (let i = TRAIL_SEGMENTS - 1; i > 0; i--) {
        g.trailPoints[i].copyFrom(g.trailPoints[i - 1]);
        g.trailUps[i].copyFrom(g.trailUps[i - 1]);
      }
    }
    g.trailPoints[0].set(g.currentX, g.currentY, g.currentZ);
    g.trailUps[0].copyFrom(up);

    // Hide ribbon when stationary at start, finished, or too far away from camera
    const head = g.trailPoints[0];
    const tail = g.trailPoints[TRAIL_SEGMENTS - 1];
    const spanSq =
      (head.x - tail.x) * (head.x - tail.x) +
      (head.y - tail.y) * (head.y - tail.y) +
      (head.z - tail.z) * (head.z - tail.z);
    const farOrBehind =
      cameraPos !== undefined &&
      (g.currentZ < cameraPos.z - 12 ||
        (g.currentX - cameraPos.x) * (g.currentX - cameraPos.x) +
          (g.currentY - cameraPos.y) * (g.currentY - cameraPos.y) +
          (g.currentZ - cameraPos.z) * (g.currentZ - cameraPos.z) >
          110 * 110);
    if (g.finished || spanSq < 0.08 || farOrBehind) {
      if (g.trailRibbon.isEnabled()) {
        g.trailRibbon.setEnabled(false);
      }
      return;
    }

    // Throttle CreateRibbon buffer rebuilds to sample ticks (~18Hz) instead of every frame
    if (!shifted && g.trailRibbon.isEnabled()) {
      return;
    }

    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      const p = g.trailPoints[i];
      const next = g.trailPoints[Math.min(TRAIL_SEGMENTS - 1, i + 1)];
      const prev = g.trailPoints[Math.max(0, i - 1)];
      this.tmpTrailDir.set(prev.x - next.x, prev.y - next.y, prev.z - next.z);
      if (this.tmpTrailDir.lengthSquared() < 1e-6) {
        this.tmpTrailDir.set(0, 0, 1);
      } else {
        this.tmpTrailDir.normalize();
      }
      Vector3.CrossToRef(g.trailUps[i], this.tmpTrailDir, this.tmpTrailSide);
      if (this.tmpTrailSide.lengthSquared() < 1e-6) {
        this.tmpTrailSide.set(1, 0, 0);
      } else {
        this.tmpTrailSide.normalize();
      }
      const taper = 1 - i / (TRAIL_SEGMENTS - 1);
      const halfWidth = 0.04 + 0.28 * taper;
      const offsetY = g.trailUps[i];
      g.trailLeft[i].set(
        p.x - this.tmpTrailSide.x * halfWidth - offsetY.x * 0.22,
        p.y - this.tmpTrailSide.y * halfWidth - offsetY.y * 0.22,
        p.z - this.tmpTrailSide.z * halfWidth - offsetY.z * 0.22,
      );
      g.trailRight[i].set(
        p.x + this.tmpTrailSide.x * halfWidth - offsetY.x * 0.22,
        p.y + this.tmpTrailSide.y * halfWidth - offsetY.y * 0.22,
        p.z + this.tmpTrailSide.z * halfWidth - offsetY.z * 0.22,
      );
    }

    MeshBuilder.CreateRibbon(
      `${g.cfg.id}_trail_ribbon`,
      {
        pathArray: [g.trailLeft, g.trailRight],
        instance: g.trailRibbon,
        sideOrientation: Mesh.DOUBLESIDE,
      },
    );
    g.trailRibbon.setEnabled(true);
  }

  private samplePb(elapsedSeconds: number, samples: PersonalBestSample[]): PersonalBestSample {
    if (elapsedSeconds <= samples[0].t) return samples[0];
    const last = samples[samples.length - 1];
    if (elapsedSeconds >= last.t) return last;

    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      if (elapsedSeconds >= a.t && elapsedSeconds <= b.t) {
        const span = Math.max(1e-5, b.t - a.t);
        const u = (elapsedSeconds - a.t) / span;
        return {
          t: elapsedSeconds,
          x: a.x + (b.x - a.x) * u,
          y: a.y + (b.y - a.y) * u,
          z: a.z + (b.z - a.z) * u,
          flipped: a.flipped + (b.flipped - a.flipped) * u,
        };
      }
    }
    return last;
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

  /** Returns the target time & label (PB when active, else leading AI rival Kira) for a sector checkpoint. */
  public getReferenceTimeAtSector(
    sectorIndex: number,
    checkpointZ: number,
  ): { time: number; label: string } {
    if (
      this.pbRecord &&
      this.pbGhostEnabled &&
      typeof this.pbRecord.sectorTimes[sectorIndex] === 'number' &&
      Number.isFinite(this.pbRecord.sectorTimes[sectorIndex])
    ) {
      return { time: this.pbRecord.sectorTimes[sectorIndex], label: 'PB' };
    }
    const leader = GHOST_CONFIGS[0];
    const progress = this.progressForZ(checkpointZ);
    return { time: progress * leader.finishSeconds, label: leader.name };
  }

  private progressForZ(targetZ: number): number {
    if (targetZ <= ROUTE_WAYPOINTS[0].z) return 0;
    const last = ROUTE_WAYPOINTS[ROUTE_WAYPOINTS.length - 1];
    if (targetZ >= last.z) return 1;
    for (let i = 0; i < ROUTE_WAYPOINTS.length - 1; i++) {
      const a = ROUTE_WAYPOINTS[i];
      const b = ROUTE_WAYPOINTS[i + 1];
      if (targetZ >= a.z && targetZ <= b.z) {
        const span = Math.max(1e-5, b.z - a.z);
        const u = (targetZ - a.z) / span;
        return a.t + (b.t - a.t) * u;
      }
    }
    return 1;
  }

  private getActiveRacers(): GhostInstance[] {
    if (this.pbGhost && this.pbRecord && this.pbGhostEnabled) {
      return [...this.ghosts, this.pbGhost];
    }
    return this.ghosts;
  }

  /** Returns the closest active rival/PB ghost directly ahead inside the slipstream draft cone. */
  public findSlipstreamTarget(playerPos: Vector3): string | null {
    let bestName: string | null = null;
    let bestDz = Infinity;
    for (const g of this.getActiveRacers()) {
      if (g.finished) continue;
      const dz = g.currentZ - playerPos.z;
      if (dz < 1.3 || dz > 9.0) continue;
      const dx = Math.abs(g.currentX - playerPos.x);
      const dy = Math.abs(g.currentY - playerPos.y);
      if (dx <= 2.35 && dy <= 2.5 && dz < bestDz) {
        bestDz = dz;
        bestName = g.cfg.name;
      }
    }
    return bestName;
  }

  /** Returns active rival/PB names keyed by id for those currently ahead of the player. */
  public getAheadRacers(playerZ: number): Map<string, string> {
    const map = new Map<string, string>();
    for (const g of this.getActiveRacers()) {
      if (g.currentZ > playerZ + 0.25) {
        map.set(g.cfg.id, g.cfg.name);
      }
    }
    return map;
  }

  /** Computes subtle off-screen directional chevrons for ahead/flanking rivals out of camera view. */
  public getOffscreenMarkers(
    camera: Camera,
    playerPos: Vector3,
    viewportWidth: number,
    viewportHeight: number,
  ): GhostMarker[] {
    if (viewportWidth <= 0 || viewportHeight <= 0) return [];
    const markers: GhostMarker[] = [];
    const fwd = camera.getForwardRay(1).direction;
    this.tmpCamUp.copyFrom(camera.upVector).normalize();
    Vector3.CrossToRef(this.tmpCamUp, fwd, this.tmpCamRight);
    if (this.tmpCamRight.lengthSquared() < 1e-6) {
      this.tmpCamRight.set(1, 0, 0);
    } else {
      this.tmpCamRight.normalize();
    }
    const aspect = viewportWidth / viewportHeight;
    const halfTanY = Math.tan(camera.fov * 0.5);
    const halfTanX = halfTanY * aspect;

    for (const g of this.getActiveRacers()) {
      if (g.finished) continue;
      // Show rivals ahead or closely flanking within 130m
      if (g.currentZ < playerPos.z - 2.5) continue;
      const dist = Math.hypot(
        g.currentX - playerPos.x,
        g.currentY - playerPos.y,
        g.currentZ - playerPos.z,
      );
      if (dist > 130 || dist < 1.5) continue;

      this.tmpDelta.set(
        g.currentX - camera.position.x,
        g.currentY + 0.9 - camera.position.y,
        g.currentZ - camera.position.z,
      );
      const cx = Vector3.Dot(this.tmpDelta, this.tmpCamRight);
      const cy = Vector3.Dot(this.tmpDelta, this.tmpCamUp);
      const cz = Vector3.Dot(this.tmpDelta, fwd);

      if (cz > 0.25) {
        const nx = cx / (cz * halfTanX);
        const ny = -cy / (cz * halfTanY);
        if (Math.abs(nx) <= 0.92 && Math.abs(ny) <= 0.86) {
          continue; // Clearly visible on screen
        }
      }

      let dirX = cx;
      let dirY = -cy;
      if (Math.hypot(dirX, dirY) < 0.001) {
        dirX = 0;
        dirY = -1;
      }
      const scaleX = Math.abs(dirX) > 1e-5 ? 0.86 / Math.abs(dirX) : Infinity;
      const scaleY = Math.abs(dirY) > 1e-5 ? 0.74 / Math.abs(dirY) : Infinity;
      const edgeScale = Math.min(scaleX, scaleY);
      const clampedX = Math.max(-0.88, Math.min(0.88, dirX * edgeScale));
      const clampedY = Math.max(-0.72, Math.min(0.42, dirY * edgeScale));

      markers.push({
        id: g.cfg.id,
        name: g.cfg.name,
        colorHex: g.cfg.colorHex,
        x: 0.5 + clampedX * 0.5,
        y: 0.5 + clampedY * 0.5,
        angleDeg: (Math.atan2(dirY, dirX) * 180) / Math.PI,
        distanceMeters: Math.round(dist),
      });
    }
    return markers;
  }

  public getStandings(playerZ: number): {
    standings: GhostStanding[];
    playerRank: number;
    totalRacers: number;
  } {
    const active = this.getActiveRacers();
    const standings: GhostStanding[] = active.map((g) => ({
      id: g.cfg.id,
      name: g.cfg.name,
      countryCode: g.cfg.countryCode,
      finishSeconds: g.effectiveFinishSeconds,
      progress: g.currentProgress,
      finished: g.finished,
      colorHex: g.cfg.colorHex,
      isPb: g.isPb,
    }));
    const aheadCount = active.filter((g) => g.currentZ > playerZ + 0.25).length;
    return {
      standings,
      playerRank: aheadCount + 1,
      totalRacers: active.length + 1,
    };
  }

  /** Shows or hides the floating country-flag nameplates above the ghost runners. */
  public setTagsVisible(visible: boolean): void {
    this.tagsVisible = visible;
    for (const g of this.ghosts) {
      g.tag.setEnabled(visible);
    }
    this.syncPbGhostVisibility();
  }

  public reset(): void {
    this.lastElapsed = 0;
    this.update(0);
  }

  public dispose(): void {
    for (const g of this.ghosts) {
      g.root.dispose(false, true);
    }
    this.ghosts.length = 0;
    if (this.pbGhost) {
      this.pbGhost.root.dispose(false, true);
      this.pbGhost = null;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
