import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import { PhysicsAggregate } from '@babylonjs/core/Physics/v2/physicsAggregate';
import { PhysicsShapeType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin';
import { Scene } from '@babylonjs/core/scene';

import { M1_CONFIG, MELTDOWN_CONFIG } from '../../core/config';
import type { GravityAxisId, RotatingPhase } from '../../core/types';
import { CrumblingPlatform } from '../../hazards/CrumblingPlatform';
import { HeatVentHazard } from '../../hazards/HeatVentHazard';
import { PolarityPlatform } from '../../world/PolarityPlatform';
import { RotatingGroupController, type CarryResult } from '../../world/RotatingGroupController';
import { TriggerZone } from '../../world/TriggerZone';

export interface MeltdownLevelCallbacks {
  onCrumbleCrack?: () => void;
  onVentErupt?: (center: Vector3) => void;
}

interface MonolithInstance {
  x: number;
  z: number;
  baseY: number;
  w: number;
  h: number;
  d: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  amp: number;
  speed: number;
  phase: number;
  rotYSpeed: number;
  isCyan: boolean;
  bandSlot: number;
}

interface EmberInstance {
  x: number;
  y: number;
  z: number;
  speedY: number;
  driftX: number;
  phase: number;
  scale: number;
}

const EMBER_COUNT = 64;
const MELTDOWN_WALL_START_Z = -26.0;
const MELTDOWN_WALL_GRACE_SECONDS = 2.0;

interface SpeedPad {
  x: number;
  y: number;
  z: number;
  halfW: number;
  halfD: number;
  cooldown: number;
}

export interface MeltdownStepResult {
  requestedFlipAxis: GravityAxisId | null;
  requestedRotate: boolean;
  exitReached: boolean;
  speedBoostTriggered: boolean;
  meltdownWallZ: number;
  meltdownCaught: boolean;
  pushDelta: Vector3;
  carry: CarryResult;
  clearancePush: Vector3 | null;
  sectionLabel: string;
  eventBanner: string | null;
  levelProgress: number;
  activeRotatingPhase: RotatingPhase;
  activeRotatingAngleDeg: number;
  activeRotatingWarningSecondsLeft: number;
  crumblingActiveCount: number;
  heatVentActiveCount: number;
}

const EMPTY_CARRY: CarryResult = {
  isRiding: false,
  deltaPos: new Vector3(),
  deltaYaw: 0,
  pointVelocity: new Vector3(),
};

/**
 * Connected 7-section greybox prototype of FLIPSHIFT's first level:
 * MELTDOWN — Experimental Facility.
 *
 * Sections (continuous route along +Z, target 45–90 s):
 * 1. Training Zone (z: -4 → 26)
 * 2. Crumbling Bridge (z: 26 → 56)
 * 3. Heat Vent Corridor (z: 56 → 84)
 * 4. First Flip Chamber (z: 84 → 127.3, authored -Y → +X → -Y)
 * 5. Rotating Chamber (z: 127.3 → 149, turntable carry)
 * 6. Chaos Corridor (z: 149 → 195.8, two authored deterministic events)
 * 7. Final Escape (z: 195.8 → 208, exit gate & completion trigger)
 */
export class MeltdownLevel {
  public readonly colliders: AbstractMesh[] = [];
  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly shadowGenerator: ShadowGenerator | null;

  private readonly crumblingPlatforms: CrumblingPlatform[] = [];
  private readonly heatVents: HeatVentHazard[] = [];
  private readonly rotatingPlatforms: RotatingGroupController[] = [];
  private readonly polarityPlatforms: PolarityPlatform[] = [];
  private readonly triggers: TriggerZone[] = [];
  private readonly callbacks: MeltdownLevelCallbacks;

  private readonly monoliths: MonolithInstance[] = [];
  private monolithMesh: Mesh | null = null;
  private cyanBandMesh: Mesh | null = null;
  private amberBandMesh: Mesh | null = null;
  private monolithMatrices: Float32Array | null = null;
  private cyanBandMatrices: Float32Array | null = null;
  private amberBandMatrices: Float32Array | null = null;

  private readonly embers: EmberInstance[] = [];
  private emberMesh: Mesh | null = null;
  private emberMatrices: Float32Array | null = null;

  private readonly speedPads: SpeedPad[] = [];
  private speedPadMat: StandardMaterial | null = null;

  private meltdownWallMesh: AbstractMesh | null = null;
  private meltdownWallEdgeMesh: AbstractMesh | null = null;
  private meltdownWallMat: StandardMaterial | null = null;
  private meltdownWallZ = MELTDOWN_WALL_START_Z;
  private meltdownElapsed = 0;

  private sharedBumpTex: DynamicTexture | null = null;
  private sharedRoughnessTex: DynamicTexture | null = null;

  private shockwaveMesh: AbstractMesh | null = null;
  private shockwaveMat: StandardMaterial | null = null;
  private shockwaveAge = 99;
  private readonly shockwaveDuration = 0.48;

  private flipToPlusXTrigger!: TriggerZone;
  private flipToMinusYTrigger!: TriggerZone;
  private rotChamberTrigger!: TriggerZone;
  private chaosEvent1Trigger!: TriggerZone;
  private chaosEvent2Trigger!: TriggerZone;
  private exitTrigger!: TriggerZone;

  private rotChamberPlatform!: RotatingGroupController;
  private chaosRotatorPlatform!: RotatingGroupController;

  private looseCubeMesh: AbstractMesh | null = null;
  private looseCubeAgg: PhysicsAggregate | null = null;
  private exitBeaconMat: StandardMaterial | null = null;

  private sectionLabel = '1 · Training Zone';
  private eventBanner: string | null = null;
  private eventBannerTimer = 0;
  private exitBeaconTime = 0;

  private readonly tmpIdentityQuat = Quaternion.Identity();
  private readonly tmpPushDelta = new Vector3();
  private readonly tmpScale = new Vector3();
  private readonly tmpPos = new Vector3();
  private readonly tmpQuat = Quaternion.Identity();
  private readonly tmpMatrix = Matrix.Identity();
  private readonly tmpBandOffset = new Vector3();

  constructor(
    scene: Scene,
    shadowGenerator: ShadowGenerator | null,
    callbacks: MeltdownLevelCallbacks = {},
  ) {
    this.shadowGenerator = shadowGenerator;
    this.callbacks = callbacks;
    this.build(scene);
  }

  private ensureSurfaceDetailMaps(scene: Scene): {
    bump: DynamicTexture;
    roughness: DynamicTexture;
  } {
    if (this.sharedBumpTex && this.sharedRoughnessTex) {
      return { bump: this.sharedBumpTex, roughness: this.sharedRoughnessTex };
    }

    const size = 256;
    // Procedural obsidian panel bump map (recessed tile seams + subtle hammered grain)
    const bump = new DynamicTexture('md_shared_bump_tex', { width: size, height: size }, scene, true);
    const bCtx = bump.getContext() as CanvasRenderingContext2D;
    bCtx.fillStyle = '#909090';
    bCtx.fillRect(0, 0, size, size);
    for (let i = 0; i < 420; i++) {
      const gx = (i * 53) % size;
      const gy = (i * 97) % size;
      const shade = 126 + ((i * 19) % 36);
      bCtx.fillStyle = `rgb(${shade},${shade},${shade})`;
      bCtx.fillRect(gx, gy, 3 + (i % 4), 2 + (i % 3));
    }
    bCtx.strokeStyle = '#383838';
    bCtx.lineWidth = 4;
    for (let i = 0; i <= 4; i++) {
      const p = Math.round((i * size) / 4);
      bCtx.beginPath();
      bCtx.moveTo(p, 0);
      bCtx.lineTo(p, size);
      bCtx.stroke();
      bCtx.beginPath();
      bCtx.moveTo(0, p);
      bCtx.lineTo(size, p);
      bCtx.stroke();
    }
    bCtx.strokeStyle = '#dcdcdc';
    bCtx.lineWidth = 2;
    bCtx.strokeRect(4, 4, size - 8, size - 8);
    bump.update(false);
    bump.wrapU = 1;
    bump.wrapV = 1;
    bump.uScale = 4;
    bump.vScale = 4;
    bump.level = 0.55;

    // Procedural specular/roughness variation map (glossy worn obsidian centers, matte seams)
    const roughness = new DynamicTexture('md_shared_rough_tex', { width: size, height: size }, scene, true);
    const rCtx = roughness.getContext() as CanvasRenderingContext2D;
    const rGrad = rCtx.createRadialGradient(size * 0.5, size * 0.5, 16, size * 0.5, size * 0.5, size * 0.72);
    rGrad.addColorStop(0, '#c8d6e8');
    rGrad.addColorStop(0.7, '#7c8ca0');
    rGrad.addColorStop(1, '#343c4a');
    rCtx.fillStyle = rGrad;
    rCtx.fillRect(0, 0, size, size);
    rCtx.strokeStyle = '#181c24';
    rCtx.lineWidth = 7;
    for (let i = 0; i <= 4; i++) {
      const p = Math.round((i * size) / 4);
      rCtx.beginPath();
      rCtx.moveTo(p, 0);
      rCtx.lineTo(p, size);
      rCtx.stroke();
      rCtx.beginPath();
      rCtx.moveTo(0, p);
      rCtx.lineTo(size, p);
      rCtx.stroke();
    }
    roughness.update(false);
    roughness.wrapU = 1;
    roughness.wrapV = 1;
    roughness.uScale = 4;
    roughness.vScale = 4;

    this.sharedBumpTex = bump;
    this.sharedRoughnessTex = roughness;
    this.disposables.push(bump, roughness);
    return { bump, roughness };
  }

  private createGridMaterial(
    scene: Scene,
    name: string,
    baseHex: string,
    lineHex: string,
    majorLineHex: string,
    uScale: number,
    vScale: number,
    emissiveBoost = 0.0,
  ): StandardMaterial {
    const size = 256;
    const tex = new DynamicTexture(`${name}_tex`, { width: size, height: size }, scene, true);
    const ctx = tex.getContext();
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = lineHex;
    ctx.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      const p = Math.round((i * size) / 4);
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    ctx.strokeStyle = majorLineHex;
    ctx.lineWidth = 5;
    ctx.strokeRect(2, 2, size - 4, size - 4);
    tex.update(false);

    tex.uScale = uScale;
    tex.vScale = vScale;
    tex.wrapU = 1;
    tex.wrapV = 1;

    const detail = this.ensureSurfaceDetailMaps(scene);

    const mat = new StandardMaterial(name, scene);
    mat.diffuseTexture = tex;
    mat.bumpTexture = detail.bump;
    mat.specularTexture = detail.roughness;
    mat.specularColor = new Color3(0.42, 0.5, 0.64);
    mat.specularPower = 48;
    if (emissiveBoost > 0) {
      mat.emissiveTexture = tex;
      mat.emissiveColor = new Color3(emissiveBoost, emissiveBoost, emissiveBoost);
    }
    this.disposables.push(tex, mat);
    return mat;
  }

  private buildAtmosphere(scene: Scene): void {
    // Subtle dark obsidian-crimson exponential distance fog for atmospheric depth
    scene.fogMode = Scene.FOGMODE_EXP2;
    scene.fogDensity = 0.0068;
    scene.fogColor = new Color3(0.11, 0.045, 0.065);

    // 1. Vertical gradient skybox dome (midnight indigo zenith -> violet-slate horizon -> volcanic base)
    const skyTex = new DynamicTexture('md_sky_tex', { width: 256, height: 512 }, scene, true);
    const ctx = skyTex.getContext() as CanvasRenderingContext2D;
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0.0, '#050812');
    grad.addColorStop(0.34, '#0f162c');
    grad.addColorStop(0.5, '#1e1b38');
    grad.addColorStop(0.64, '#3a1a2a');
    grad.addColorStop(0.82, '#5a1e18');
    grad.addColorStop(1.0, '#1a0708');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 512);

    // Subtle crisp distant starfield near upper sky dome
    ctx.fillStyle = 'rgba(215, 240, 255, 0.65)';
    for (let i = 0; i < 65; i++) {
      const sx = (i * 73) % 256;
      const sy = (i * 41) % 210;
      const r = i % 5 === 0 ? 1.5 : 0.9;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    skyTex.update(false);

    const skyMat = new StandardMaterial('md_sky_mat', scene);
    skyMat.emissiveTexture = skyTex;
    skyMat.disableLighting = true;
    skyMat.backFaceCulling = false;
    skyMat.fogEnabled = false;
    this.disposables.push(skyTex, skyMat);

    const skyDome = MeshBuilder.CreateSphere(
      'md_sky_dome',
      { diameter: 520, segments: 18 },
      scene,
    );
    skyDome.position.set(0, 0, 100);
    skyDome.material = skyMat;
    skyDome.isPickable = false;
    skyDome.infiniteDistance = true;
    this.disposables.push(skyDome);

    // 2. Thin-instanced background obsidian monoliths & beacon bands (32 objects -> 3 draw calls!)
    const monoMat = new StandardMaterial('md_bg_mono_mat', scene);
    monoMat.diffuseColor = new Color3(0.06, 0.08, 0.13);
    monoMat.emissiveColor = new Color3(0.02, 0.03, 0.06);
    monoMat.specularColor = new Color3(0.28, 0.34, 0.46);
    monoMat.specularPower = 42;
    this.disposables.push(monoMat);

    const bgCyanMat = new StandardMaterial('md_bg_cyan_mat', scene);
    bgCyanMat.emissiveColor = new Color3(0.12, 0.68, 0.85);
    bgCyanMat.disableLighting = true;
    this.disposables.push(bgCyanMat);

    const bgAmberMat = new StandardMaterial('md_bg_amber_mat', scene);
    bgAmberMat.emissiveColor = new Color3(0.95, 0.38, 0.16);
    bgAmberMat.disableLighting = true;
    this.disposables.push(bgAmberMat);

    const monolithBase = MeshBuilder.CreateBox('md_bg_monoliths_inst', { size: 1 }, scene);
    monolithBase.material = monoMat;
    monolithBase.isPickable = false;
    monolithBase.receiveShadows = false;
    monolithBase.alwaysSelectAsActiveMesh = true;

    const cyanBandBase = MeshBuilder.CreateBox('md_bg_bands_cyan_inst', { size: 1 }, scene);
    cyanBandBase.material = bgCyanMat;
    cyanBandBase.isPickable = false;
    cyanBandBase.receiveShadows = false;
    cyanBandBase.alwaysSelectAsActiveMesh = true;

    const amberBandBase = MeshBuilder.CreateBox('md_bg_bands_amber_inst', { size: 1 }, scene);
    amberBandBase.material = bgAmberMat;
    amberBandBase.isPickable = false;
    amberBandBase.receiveShadows = false;
    amberBandBase.alwaysSelectAsActiveMesh = true;

    let cyanCount = 0;
    let amberCount = 0;
    for (let i = 0; i < 16; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const distX = 20 + (i % 3) * 8.5;
      const z = 8 + i * 13.5;
      const baseY = -6 + ((i * 7) % 24);
      const h = 10 + (i % 4) * 6;
      const w = 2.6 + (i % 3) * 1.4;
      const isCyan = i % 2 === 0;
      const bandSlot = isCyan ? cyanCount++ : amberCount++;

      this.monoliths.push({
        x: side * distX,
        z,
        baseY,
        w,
        h,
        d: w * 0.9,
        rotX: 0.08 * side,
        rotY: (i * 0.4) % 3,
        rotZ: 0.05 * side,
        amp: 0.9 + (i % 3) * 0.45,
        speed: 0.55 + (i % 4) * 0.15,
        phase: i * 1.1,
        rotYSpeed: side * (0.04 + (i % 3) * 0.02),
        isCyan,
        bandSlot,
      });
    }

    this.monolithMatrices = new Float32Array(this.monoliths.length * 16);
    this.cyanBandMatrices = new Float32Array(Math.max(1, cyanCount) * 16);
    this.amberBandMatrices = new Float32Array(Math.max(1, amberCount) * 16);
    this.monolithMesh = monolithBase;
    this.cyanBandMesh = cyanBandBase;
    this.amberBandMesh = amberBandBase;
    this.updateMonolithInstances(0);
    monolithBase.thinInstanceSetBuffer('matrix', this.monolithMatrices, 16, false);
    cyanBandBase.thinInstanceSetBuffer('matrix', this.cyanBandMatrices, 16, false);
    amberBandBase.thinInstanceSetBuffer('matrix', this.amberBandMatrices, 16, false);
    this.disposables.push(monolithBase, cyanBandBase, amberBandBase);

    // 3. Thin-instanced rising ember shards (64 embers -> 1 draw call, zero CPU billboard sorting)
    const emberMat = new StandardMaterial('md_ember_inst_mat', scene);
    emberMat.emissiveColor = new Color3(1.0, 0.46, 0.16);
    emberMat.diffuseColor = new Color3(1.0, 0.34, 0.1);
    emberMat.disableLighting = true;
    emberMat.alpha = 0.88;
    this.disposables.push(emberMat);

    const emberBase = MeshBuilder.CreateBox('md_rising_embers_inst', { width: 0.18, height: 0.42, depth: 0.18 }, scene);
    emberBase.material = emberMat;
    emberBase.isPickable = false;
    emberBase.receiveShadows = false;
    emberBase.alwaysSelectAsActiveMesh = true;

    for (let i = 0; i < EMBER_COUNT; i++) {
      // Deterministic spread covering the entire 203m Meltdown corridor
      const h1 = ((i * 73) % 100) / 100;
      const h2 = ((i * 41) % 100) / 100;
      const h3 = ((i * 29) % 100) / 100;
      this.embers.push({
        x: -22 + h1 * 44,
        y: -7 + h2 * 30,
        z: -6 + h3 * 224,
        speedY: 2.2 + (i % 5) * 0.72,
        driftX: 0.35 + (i % 4) * 0.18,
        phase: i * 0.9,
        scale: 0.55 + (i % 4) * 0.25,
      });
    }
    this.emberMatrices = new Float32Array(EMBER_COUNT * 16);
    this.emberMesh = emberBase;
    this.updateEmberInstances(0);
    emberBase.thinInstanceSetBuffer('matrix', this.emberMatrices, 16, false);
    this.disposables.push(emberBase);

    // 4. Radial shockwave torus ring triggered on world flips
    this.shockwaveMat = new StandardMaterial('md_shockwave_mat', scene);
    this.shockwaveMat.emissiveColor = new Color3(0.14, 0.92, 1.0);
    this.shockwaveMat.diffuseColor = new Color3(0.14, 0.92, 1.0);
    this.shockwaveMat.disableLighting = true;
    this.shockwaveMat.alpha = 0;
    this.shockwaveMesh = MeshBuilder.CreateTorus(
      'md_flip_shockwave',
      { diameter: 2.2, thickness: 0.14, tessellation: 32 },
      scene,
    );
    this.shockwaveMesh.material = this.shockwaveMat;
    this.shockwaveMesh.isPickable = false;
    this.shockwaveMesh.setEnabled(false);
    this.disposables.push(this.shockwaveMat, this.shockwaveMesh);

    // 5. Closing Reactor Meltdown Wall advancing behind the pack
    const wallTex = new DynamicTexture('md_wall_tex', { width: 256, height: 256 }, scene, true);
    const wCtx = wallTex.getContext() as CanvasRenderingContext2D;
    const wGrad = wCtx.createLinearGradient(0, 0, 0, 256);
    wGrad.addColorStop(0.0, 'rgba(220, 38, 38, 0.35)');
    wGrad.addColorStop(0.5, 'rgba(249, 115, 22, 0.62)');
    wGrad.addColorStop(1.0, 'rgba(185, 28, 28, 0.42)');
    wCtx.fillStyle = wGrad;
    wCtx.fillRect(0, 0, 256, 256);
    wCtx.fillStyle = 'rgba(255, 210, 120, 0.38)';
    for (let i = 0; i < 12; i++) {
      const lx = i * 22 + 4;
      wCtx.fillRect(lx, 0, 6, 256);
    }
    wallTex.hasAlpha = true;
    wallTex.update(false);

    this.meltdownWallMat = new StandardMaterial('md_meltdown_wall_mat', scene);
    this.meltdownWallMat.diffuseTexture = wallTex;
    this.meltdownWallMat.emissiveTexture = wallTex;
    this.meltdownWallMat.emissiveColor = new Color3(1.0, 0.32, 0.12);
    this.meltdownWallMat.disableLighting = true;
    this.meltdownWallMat.backFaceCulling = false;
    this.meltdownWallMat.alpha = 0.68;

    const wallMesh = MeshBuilder.CreateBox(
      'md_meltdown_wall',
      { width: 34, height: 26, depth: 1.2 },
      scene,
    );
    wallMesh.position.set(0, 4.5, MELTDOWN_WALL_START_Z);
    wallMesh.material = this.meltdownWallMat;
    wallMesh.isPickable = false;
    wallMesh.receiveShadows = false;
    this.meltdownWallMesh = wallMesh;

    const edgeMat = new StandardMaterial('md_meltdown_wall_edge_mat', scene);
    edgeMat.emissiveColor = new Color3(1.0, 0.72, 0.24);
    edgeMat.disableLighting = true;
    const edgeMesh = MeshBuilder.CreateBox(
      'md_meltdown_wall_edge',
      { width: 34.4, height: 0.45, depth: 1.6 },
      scene,
    );
    edgeMesh.position.set(0, 0.9, MELTDOWN_WALL_START_Z + 0.2);
    edgeMesh.material = edgeMat;
    edgeMesh.isPickable = false;
    edgeMesh.receiveShadows = false;
    this.meltdownWallEdgeMesh = edgeMesh;

    this.disposables.push(wallTex, this.meltdownWallMat, wallMesh, edgeMat, edgeMesh);
  }

  public triggerShockwave(center: Vector3, toFlipped: boolean): void {
    if (!this.shockwaveMesh || !this.shockwaveMat) return;
    this.shockwaveAge = 0;
    this.shockwaveMesh.position.copyFrom(center);
    this.shockwaveMesh.rotation.set(toFlipped ? Math.PI * 0.5 : 0, 0, toFlipped ? Math.PI * 0.5 : 0);
    this.shockwaveMesh.scaling.set(0.35, 0.35, 0.35);
    if (toFlipped) {
      this.shockwaveMat.emissiveColor.set(1.0, 0.36, 0.25);
      this.shockwaveMat.diffuseColor.set(1.0, 0.36, 0.25);
    } else {
      this.shockwaveMat.emissiveColor.set(0.14, 0.92, 1.0);
      this.shockwaveMat.diffuseColor.set(0.14, 0.92, 1.0);
    }
    this.shockwaveMat.alpha = 0.92;
    this.shockwaveMesh.setEnabled(true);
  }

  public applyPolarityAxis(axis: GravityAxisId): void {
    for (const plat of this.polarityPlatforms) {
      plat.applyAxis(axis);
    }
  }

  private addStaticBox(
    scene: Scene,
    name: string,
    size: { w: number; h: number; d: number },
    pos: { x: number; y: number; z: number },
    material: StandardMaterial,
    castShadow = false,
  ): AbstractMesh {
    const mesh = MeshBuilder.CreateBox(
      name,
      { width: size.w, height: size.h, depth: size.d },
      scene,
    );
    mesh.position.set(pos.x, pos.y, pos.z);
    mesh.material = material;
    mesh.receiveShadows = true;

    const agg = new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass: 0 }, scene);
    this.disposables.push(agg);
    this.colliders.push(mesh);

    if (castShadow && this.shadowGenerator) {
      this.shadowGenerator.addShadowCaster(mesh);
    }
    return mesh;
  }

  /** Creates a static sloped/banked deck with explicit quaternion sync for Havok + child trim/chevrons. */
  private addSlopedDeck(
    scene: Scene,
    name: string,
    size: { w: number; h: number; d: number },
    pos: { x: number; y: number; z: number },
    rot: { yaw: number; pitch: number; roll: number },
    material: StandardMaterial,
    edgeMat: StandardMaterial,
    chevronMat: StandardMaterial,
    outerCurbSide: -1 | 0 | 1 = 0,
    curbMat?: StandardMaterial,
  ): AbstractMesh {
    const mesh = MeshBuilder.CreateBox(
      name,
      { width: size.w, height: size.h, depth: size.d },
      scene,
    );
    mesh.position.set(pos.x, pos.y, pos.z);
    mesh.rotationQuaternion = Quaternion.RotationYawPitchRoll(rot.yaw, rot.pitch, rot.roll);
    mesh.material = material;
    mesh.receiveShadows = true;

    const agg = new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass: 0 }, scene);
    this.disposables.push(agg);
    this.colliders.push(mesh);

    const topY = size.h * 0.5;
    for (const side of [-1, 1] as const) {
      const strip = MeshBuilder.CreateBox(
        `${name}_edge_${side < 0 ? 'l' : 'r'}`,
        { width: 0.16, height: 0.08, depth: size.d - 0.1 },
        scene,
      );
      strip.parent = mesh;
      strip.position.set(side * (size.w * 0.5 - 0.08), topY + 0.025, 0);
      strip.material = edgeMat;
      strip.isPickable = false;
      strip.receiveShadows = false;
      this.disposables.push(strip);
    }

    // Center directional chevrons so curve/drop direction reads instantly at full sprint
    for (const cz of [-size.d * 0.22, size.d * 0.22]) {
      const chev = MeshBuilder.CreateCylinder(
        `${name}_chev_${cz.toFixed(1)}`,
        { diameterTop: 0, diameterBottom: 1.75, height: 1.15, tessellation: 4 },
        scene,
      );
      chev.parent = mesh;
      chev.rotation.x = Math.PI / 2;
      chev.rotation.z = Math.PI / 4;
      chev.scaling.y = 0.035;
      chev.position.set(0, topY + 0.028, cz);
      chev.material = chevronMat;
      chev.isPickable = false;
      this.disposables.push(chev);
    }

    if (outerCurbSide !== 0 && curbMat) {
      const curb = MeshBuilder.CreateBox(
        `${name}_curb`,
        { width: 0.42, height: 0.62, depth: size.d },
        scene,
      );
      curb.parent = mesh;
      curb.position.set(outerCurbSide * (size.w * 0.5 - 0.21), topY + 0.31, 0);
      curb.material = curbMat;
      curb.receiveShadows = false;
      mesh.computeWorldMatrix(true);
      curb.computeWorldMatrix(true);
      curb.setParent(null);
      const curbAgg = new PhysicsAggregate(curb, PhysicsShapeType.BOX, { mass: 0 }, scene);
      this.disposables.push(curbAgg, curb);
      this.colliders.push(curb);
    }

    return mesh;
  }

  private addVisualBox(
    scene: Scene,
    name: string,
    size: { w: number; h: number; d: number },
    pos: { x: number; y: number; z: number },
    material: StandardMaterial,
  ): AbstractMesh {
    const mesh = MeshBuilder.CreateBox(
      name,
      { width: size.w, height: size.h, depth: size.d },
      scene,
    );
    mesh.position.set(pos.x, pos.y, pos.z);
    mesh.material = material;
    mesh.isPickable = false;
    this.disposables.push(mesh);
    return mesh;
  }

  private build(scene: Scene): void {
    this.buildAtmosphere(scene);
    const T = M1_CONFIG.arena.floorThickness;

    const floorMat = this.createGridMaterial(scene, 'md_floor', '#101724', '#1a2c40', '#22d3ee', 4, 4, 0.28);
    const ventDeckMat = this.createGridMaterial(scene, 'md_vent_deck', '#181216', '#2e1f24', '#f97316', 4, 12, 0.26);
    const flipWallMat = this.createGridMaterial(scene, 'md_flip_wall', '#0e1d26', '#163f4e', '#22d3ee', 14, 6, 0.34);
    const chaosWallMat = this.createGridMaterial(scene, 'md_chaos_wall', '#1c121b', '#3b1e2e', '#fb7185', 14, 6, 0.32);
    const rotMat = this.createGridMaterial(scene, 'md_rot_deck', '#101c2e', '#1c3a59', '#38bdf8', 4, 2, 0.32);
    const railMat = this.createGridMaterial(scene, 'md_rail', '#0c111a', '#182334', '#2c415e', 1, 6, 0.14);
    const exitMat = this.createGridMaterial(scene, 'md_exit_deck', '#0e201b', '#174736', '#34d399', 4, 4, 0.36);

    const arrowMat = new StandardMaterial('md_arrow_mat', scene);
    arrowMat.diffuseColor = new Color3(0.14, 0.92, 1.0);
    arrowMat.emissiveColor = new Color3(0.16, 0.85, 0.95);
    arrowMat.disableLighting = true;
    this.disposables.push(arrowMat);

    const wallGuideMat = new StandardMaterial('md_wall_guide_mat', scene);
    wallGuideMat.diffuseColor = new Color3(1.0, 0.42, 0.26);
    wallGuideMat.emissiveColor = new Color3(0.95, 0.36, 0.2);
    wallGuideMat.disableLighting = true;
    this.disposables.push(wallGuideMat);

    const hurdleMat = new StandardMaterial('md_hurdle_mat', scene);
    hurdleMat.diffuseColor = new Color3(1.0, 0.56, 0.16);
    hurdleMat.emissiveColor = new Color3(0.8, 0.34, 0.08);
    this.disposables.push(hurdleMat);

    const cyanTrimMat = new StandardMaterial('md_cyan_trim_mat', scene);
    cyanTrimMat.emissiveColor = new Color3(0.14, 0.88, 1.0);
    cyanTrimMat.disableLighting = true;
    this.disposables.push(cyanTrimMat);

    const amberTrimMat = new StandardMaterial('md_amber_trim_mat', scene);
    amberTrimMat.emissiveColor = new Color3(1.0, 0.48, 0.16);
    amberTrimMat.disableLighting = true;
    this.disposables.push(amberTrimMat);

    const hazardLipMat = new StandardMaterial('md_hazard_lip_mat', scene);
    hazardLipMat.emissiveColor = new Color3(1.0, 0.74, 0.14);
    hazardLipMat.diffuseColor = new Color3(1.0, 0.74, 0.14);
    hazardLipMat.disableLighting = true;
    this.disposables.push(hazardLipMat);

    // Molten volcanic fissure pit plane far beneath the obsidian course
    const pitTex = new DynamicTexture('md_pit_tex', { width: 512, height: 512 }, scene, true);
    const pCtx = pitTex.getContext() as CanvasRenderingContext2D;
    const baseGrad = pCtx.createLinearGradient(0, 0, 512, 512);
    baseGrad.addColorStop(0, '#2c0b0c');
    baseGrad.addColorStop(0.5, '#46120e');
    baseGrad.addColorStop(1, '#26090a');
    pCtx.fillStyle = baseGrad;
    pCtx.fillRect(0, 0, 512, 512);

    // High-contrast glowing volcanic magma pools beneath gaps
    const pools = [
      { x: 110, y: 120, r: 105 },
      { x: 380, y: 200, r: 125 },
      { x: 210, y: 390, r: 120 },
      { x: 450, y: 450, r: 95 },
    ];
    for (const p of pools) {
      const rg = pCtx.createRadialGradient(p.x, p.y, 10, p.x, p.y, p.r);
      rg.addColorStop(0, 'rgba(255, 148, 44, 0.78)');
      rg.addColorStop(0.45, 'rgba(218, 62, 18, 0.52)');
      rg.addColorStop(1, 'rgba(44, 11, 12, 0)');
      pCtx.fillStyle = rg;
      pCtx.beginPath();
      pCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      pCtx.fill();
    }

    // Crisp glowing fissures so open chasms clearly separate from obsidian decks
    pCtx.strokeStyle = 'rgba(255, 104, 26, 0.9)';
    pCtx.lineWidth = 5;
    for (let i = 0; i < 6; i++) {
      const sy = i * 86 + 18;
      pCtx.beginPath();
      pCtx.moveTo(0, sy);
      pCtx.bezierCurveTo(140, sy + ((i % 2 === 0 ? 1 : -1) * 44), 340, sy - ((i % 2 === 0 ? 1 : -1) * 38), 512, sy);
      pCtx.stroke();
    }
    pCtx.strokeStyle = 'rgba(255, 208, 92, 0.78)';
    pCtx.lineWidth = 2.2;
    for (let i = 0; i < 4; i++) {
      const sx = i * 130 + 36;
      pCtx.beginPath();
      pCtx.moveTo(sx, 0);
      pCtx.bezierCurveTo(sx + 32, 180, sx - 28, 340, sx + 12, 512);
      pCtx.stroke();
    }
    pitTex.update(false);
    pitTex.uScale = 3;
    pitTex.vScale = 7;
    pitTex.wrapU = 1;
    pitTex.wrapV = 1;
    const hazardFloorMat = new StandardMaterial('md_hazard_backdrop_mat', scene);
    hazardFloorMat.diffuseTexture = pitTex;
    hazardFloorMat.emissiveTexture = pitTex;
    hazardFloorMat.emissiveColor = new Color3(1.15, 0.62, 0.36);
    hazardFloorMat.disableLighting = true;
    hazardFloorMat.fogEnabled = false;
    this.disposables.push(pitTex, hazardFloorMat);

    const pitPlane = this.addVisualBox(
      scene,
      'md_pit_backdrop',
      { w: 96, h: 0.4, d: 260 },
      { x: 0, y: -9.2, z: 104 },
      hazardFloorMat,
    );
    pitPlane.receiveShadows = false;

    // Subtle glowing side edge highlights helper
    const addSideEdges = (
      name: string,
      w: number,
      d: number,
      x: number,
      topY: number,
      z: number,
      mat: StandardMaterial,
    ) => {
      this.addVisualBox(scene, `${name}_edge_l`, { w: 0.12, h: 0.06, d }, { x: x - w * 0.5 + 0.06, y: topY + 0.015, z }, mat);
      this.addVisualBox(scene, `${name}_edge_r`, { w: 0.12, h: 0.06, d }, { x: x + w * 0.5 - 0.06, y: topY + 0.015, z }, mat);
    };

    // High-contrast front/back hazard lip strips marking drop-offs and landing edges
    const addGapLips = (
      name: string,
      w: number,
      d: number,
      x: number,
      topY: number,
      z: number,
      mat: StandardMaterial,
      includeFront = true,
      includeBack = true,
    ) => {
      if (includeBack) {
        this.addVisualBox(
          scene,
          `${name}_lip_back`,
          { w: w - 0.08, h: 0.075, d: 0.28 },
          { x, y: topY + 0.022, z: z - d * 0.5 + 0.14 },
          mat,
        );
      }
      if (includeFront) {
        this.addVisualBox(
          scene,
          `${name}_lip_front`,
          { w: w - 0.08, h: 0.075, d: 0.28 },
          { x, y: topY + 0.022, z: z + d * 0.5 - 0.14 },
          mat,
        );
      }
    };

    // Child front/back lip strips for moving/crumbling decks
    const addChildGapLips = (
      parent: AbstractMesh,
      name: string,
      w: number,
      d: number,
      topLocalY: number,
      mat: StandardMaterial,
    ) => {
      for (const side of ['back', 'front'] as const) {
        const sign = side === 'front' ? 1 : -1;
        const bar = MeshBuilder.CreateBox(
          `${name}_lip_${side}`,
          { width: w - 0.08, height: 0.075, depth: 0.26 },
          scene,
        );
        bar.parent = parent;
        bar.position.set(0, topLocalY + 0.022, sign * (d * 0.5 - 0.13));
        bar.material = mat;
        bar.isPickable = false;
        bar.receiveShadows = false;
        this.disposables.push(bar);
      }
    };

    // =========================================================================
    // 1. TRAINING ZONE (z: -4.0 → 26.0)
    // =========================================================================
    this.addStaticBox(scene, 'train_spawn_deck', { w: 9, h: T, d: 14 }, { x: 0, y: -T / 2, z: 3 }, floorMat);
    addSideEdges('train_spawn', 9, 14, 0, 0, 3, cyanTrimMat);
    addGapLips('train_spawn', 9, 14, 0, 0, 3, hazardLipMat, true, false);
    // Low side curb rails for leading-line readability
    this.addStaticBox(scene, 'train_curb_l', { w: 0.35, h: 0.42, d: 13.8 }, { x: -4.32, y: 0.21, z: 3 }, railMat, true);
    this.addStaticBox(scene, 'train_curb_r', { w: 0.35, h: 0.42, d: 13.8 }, { x: 4.32, y: 0.21, z: 3 }, railMat, true);
    // Forward arrow + glowing jump-edge chevron on spawn deck for instant frame-1 goal clarity
    this.addVisualBox(scene, 'train_arrow_stem', { w: 0.55, h: 0.03, d: 3.4 }, { x: 0, y: 0.015, z: 5.2 }, arrowMat);
    const arrowTip = MeshBuilder.CreateCylinder(
      'train_arrow_tip',
      { diameterTop: 0, diameterBottom: 1.5, height: 1.2, tessellation: 4 },
      scene,
    );
    arrowTip.rotation.x = Math.PI / 2;
    arrowTip.rotation.z = Math.PI / 4;
    arrowTip.scaling.y = 0.03;
    arrowTip.position.set(0, 0.018, 7.4);
    arrowTip.material = arrowMat;
    this.disposables.push(arrowTip);

    const spawnGoalChevron = MeshBuilder.CreateCylinder(
      'train_goal_chevron',
      { diameterTop: 0, diameterBottom: 1.85, height: 1.35, tessellation: 4 },
      scene,
    );
    spawnGoalChevron.rotation.x = Math.PI / 2;
    spawnGoalChevron.rotation.z = Math.PI / 4;
    spawnGoalChevron.scaling.y = 0.035;
    spawnGoalChevron.position.set(0, 0.024, 9.0);
    spawnGoalChevron.material = cyanTrimMat;
    spawnGoalChevron.isPickable = false;
    this.disposables.push(spawnGoalChevron);

    // Basic jump gap: z ∈ [10.0, 12.6] (2.6m)
    this.addStaticBox(scene, 'train_landing_deck', { w: 8, h: T, d: 8 }, { x: 0, y: -T / 2, z: 16.6 }, floorMat);
    addSideEdges('train_landing', 8, 8, 0, 0, 16.6, cyanTrimMat);
    addGapLips('train_landing', 8, 8, 0, 0, 16.6, hazardLipMat, true, true);
    // Step-up ledge (+0.7m) connecting cleanly into Crumbling Bridge height (y = 0.7)
    this.addStaticBox(scene, 'train_step_deck', { w: 7, h: T, d: 5.4 }, { x: 0, y: 0.2, z: 23.3 }, floorMat, true);
    addSideEdges('train_step', 7, 5.4, 0, 0.7, 23.3, cyanTrimMat);
    addGapLips('train_step', 7, 5.4, 0, 0.7, 23.3, hazardLipMat, true, true);

    // Elevated glowing speed-pad helper (rewarding upper risk/reward polarity shortcut lanes)
    this.speedPadMat = new StandardMaterial('md_speed_pad_mat', scene);
    this.speedPadMat.diffuseColor = new Color3(0.18, 0.96, 0.88);
    this.speedPadMat.emissiveColor = new Color3(0.18, 0.92, 0.85);
    this.speedPadMat.disableLighting = true;
    this.disposables.push(this.speedPadMat);

    const addSpeedPad = (name: string, x: number, topY: number, z: number, w = 2.0, d = 3.2) => {
      this.addVisualBox(
        scene,
        name,
        { w, h: 0.08, d },
        { x, y: topY + 0.04, z },
        this.speedPadMat!,
      );
      this.speedPads.push({
        x,
        y: topY + 0.8,
        z,
        halfW: w * 0.65,
        halfD: d * 0.6,
        cooldown: 0,
      });
    };

    // Elevated risk/reward Cyan (-Y) shortcut lane bypassing Training jump gap & step-up
    this.polarityPlatforms.push(
      new PolarityPlatform(scene, {
        name: 'pol_train_cyan_entry',
        solidAxis: '-Y',
        position: { x: -6.2, y: 0.75, z: 10.6 },
        size: { w: 2.8, h: 0.5, d: 5.4 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_train_cyan',
        solidAxis: '-Y',
        position: { x: -6.2, y: 1.35, z: 18.2 },
        size: { w: 2.8, h: 0.5, d: 7.4 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_train_coral',
        solidAxis: '+X',
        position: { x: 6.2, y: 1.65, z: 16.6 },
        size: { w: 2.8, h: 0.5, d: 5.4 },
      }),
    );
    addSpeedPad('spd_train_shortcut', -6.2, 1.6, 18.2);

    // =========================================================================
    // 2. CRUMBLING BRIDGE (z: 26.0 → 56.0, top y = 0.7)
    // =========================================================================
    const crumblingZs = [29.4, 35.0, 40.6, 46.2];
    crumblingZs.forEach((z, idx) => {
      const tile = new CrumblingPlatform(scene, {
        name: `bridge_crumble_${idx + 1}`,
        position: { x: 0, y: 0.35, z },
        size: { w: 5.2, h: 0.7, d: 4.4 },
        onCrack: () => this.callbacks.onCrumbleCrack?.(),
      });
      this.crumblingPlatforms.push(tile);
      this.colliders.push(tile.mesh);
      addChildGapLips(tile.mesh, `bridge_crumble_${idx + 1}`, 5.2, 4.4, 0.35, hazardLipMat);
      if (this.shadowGenerator) {
        this.shadowGenerator.addShadowCaster(tile.mesh);
      }
    });

    // Elevated flanking Cyan shortcut plates bypassing the crumbling tiles
    this.polarityPlatforms.push(
      new PolarityPlatform(scene, {
        name: 'pol_bridge_cyan_1',
        solidAxis: '-Y',
        position: { x: -5.8, y: 1.55, z: 33.0 },
        size: { w: 2.6, h: 0.5, d: 8.6 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_bridge_cyan_2',
        solidAxis: '-Y',
        position: { x: -5.8, y: 1.85, z: 45.0 },
        size: { w: 2.6, h: 0.5, d: 8.8 },
      }),
    );
    addSpeedPad('spd_bridge_shortcut', -5.8, 2.1, 45.0);

    this.addStaticBox(scene, 'bridge_landing_deck', { w: 9, h: T, d: 6.4 }, { x: 0, y: 0.2, z: 52.8 }, floorMat);
    addSideEdges('bridge_landing', 9, 6.4, 0, 0.7, 52.8, amberTrimMat);
    addGapLips('bridge_landing', 9, 6.4, 0, 0.7, 52.8, hazardLipMat, false, true);

    // Bold dual-lane fork signposting: LEFT = Elevated Cyan Shortcut (+Boost), RIGHT/CENTER = Safe Lower Drop
    this.addVisualBox(scene, 'fork_safe_stem', { w: 0.48, h: 0.035, d: 2.8 }, { x: 0.3, y: 0.722, z: 53.6 }, amberTrimMat);
    const forkSafeTip = MeshBuilder.CreateCylinder(
      'fork_safe_tip',
      { diameterTop: 0, diameterBottom: 1.5, height: 1.1, tessellation: 4 },
      scene,
    );
    forkSafeTip.rotation.x = Math.PI / 2;
    forkSafeTip.rotation.z = Math.PI / 4;
    forkSafeTip.scaling.y = 0.035;
    forkSafeTip.position.set(0.3, 0.725, 55.15);
    forkSafeTip.material = amberTrimMat;
    forkSafeTip.isPickable = false;
    this.disposables.push(forkSafeTip);

    const forkShortcutStem = this.addVisualBox(
      scene,
      'fork_shortcut_stem',
      { w: 0.52, h: 0.04, d: 3.4 },
      { x: -2.9, y: 0.728, z: 53.8 },
      cyanTrimMat,
    );
    forkShortcutStem.rotation.y = -0.68;
    const forkShortcutTip = MeshBuilder.CreateCylinder(
      'fork_shortcut_tip',
      { diameterTop: 0, diameterBottom: 1.6, height: 1.15, tessellation: 4 },
      scene,
    );
    forkShortcutTip.rotation.set(Math.PI / 2, -0.68, Math.PI / 4);
    forkShortcutTip.scaling.y = 0.035;
    forkShortcutTip.position.set(-4.05, 0.732, 55.1);
    forkShortcutTip.material = cyanTrimMat;
    forkShortcutTip.isPickable = false;
    this.disposables.push(forkShortcutTip);

    // Subtle elevated cyan beacon arch marking the shortcut split entrance
    this.addVisualBox(scene, 'fork_shortcut_pillar_l', { w: 0.28, h: 3.4, d: 0.28 }, { x: -7.75, y: 2.6, z: 57.5 }, cyanTrimMat);
    this.addVisualBox(scene, 'fork_shortcut_pillar_r', { w: 0.28, h: 3.4, d: 0.28 }, { x: -4.65, y: 2.6, z: 57.5 }, cyanTrimMat);
    this.addVisualBox(scene, 'fork_shortcut_bar', { w: 3.38, h: 0.28, d: 0.28 }, { x: -6.2, y: 4.3, z: 57.5 }, cyanTrimMat);

    // =========================================================================
    // 3. NON-FLAT HEAT VENT CANYON (z: 56.0 → 84.0)
    //    Downhill ramp drop -> Banked S-curve -> Uphill return ramp
    // =========================================================================
    // 3a. Downhill Drop Ramp (z: 56.0 -> 64.0, top y: +0.7 -> -1.7)
    const dropPitch = Math.atan2(2.4, 8.0);
    this.addSlopedDeck(
      scene,
      'vent_drop_ramp',
      { w: 9.4, h: T, d: Math.hypot(8.0, 2.4) + 0.6 },
      { x: 0, y: -0.5 - 0.5 * Math.cos(dropPitch), z: 60.0 - 0.5 * Math.sin(dropPitch) },
      { yaw: 0, pitch: dropPitch, roll: 0 },
      ventDeckMat,
      amberTrimMat,
      cyanTrimMat,
    );
    addSpeedPad('spd_drop_trough', 0.2, -1.66, 63.1, 2.8, 2.6);

    // 3b. Banked Right Curve (z: 64.0 -> 70.0, x: 0 -> +2.6, top y ~ -1.7)
    const curveYaw = Math.atan2(2.6, 6.0);
    const curveLen = Math.hypot(2.6, 6.0) + 1.3;
    this.addSlopedDeck(
      scene,
      'vent_curve_in',
      { w: 9.8, h: T, d: curveLen },
      { x: 1.3, y: -1.7 - 0.5 * Math.cos(0.11), z: 67.0 },
      { yaw: curveYaw, pitch: 0, roll: -0.11 },
      ventDeckMat,
      cyanTrimMat,
      amberTrimMat,
      -1,
      railMat,
    );

    // 3c. Banked Return Curve (z: 70.0 -> 76.0, x: +2.6 -> 0, top y: -1.7 -> -1.1)
    const curveOutPitch = -Math.atan2(0.6, Math.hypot(2.6, 6.0));
    this.addSlopedDeck(
      scene,
      'vent_curve_out',
      { w: 9.8, h: T, d: curveLen + 0.2 },
      { x: 1.3, y: -1.4 - 0.5 * Math.cos(0.1), z: 73.0 },
      { yaw: -curveYaw, pitch: curveOutPitch, roll: 0.1 },
      ventDeckMat,
      cyanTrimMat,
      amberTrimMat,
      1,
      railMat,
    );

    // 3d. Uphill Climb Ramp (z: 76.0 -> 84.0, top y: -1.1 -> +0.7 flush with flip_entry_deck)
    const climbPitch = -Math.atan2(1.8, 8.0);
    this.addSlopedDeck(
      scene,
      'vent_climb_ramp',
      { w: 9.6, h: T, d: Math.hypot(8.0, 1.8) + 0.6 },
      { x: 0, y: -0.2 - 0.5 * Math.cos(climbPitch), z: 80.0 - 0.5 * Math.sin(climbPitch) },
      { yaw: 0, pitch: climbPitch, roll: 0 },
      ventDeckMat,
      amberTrimMat,
      cyanTrimMat,
    );

    const ventConfigs = [
      { name: 'heat_vent_1', x: 0.3, y: -0.35, z: 63.4, dirX: 1, offset: 0.0 },
      { name: 'heat_vent_2', x: 2.5, y: -0.3, z: 70.0, dirX: -1, offset: 1.6 },
      { name: 'heat_vent_3', x: 0.3, y: 0.65, z: 77.6, dirX: 1, offset: 3.1 },
    ];
    for (const v of ventConfigs) {
      const hazard = new HeatVentHazard(scene, {
        name: v.name,
        volumeCenter: { x: v.x, y: v.y, z: v.z },
        volumeSize: { w: 9.2, h: 2.6, d: 3.4 },
        pushDirection: { x: v.dirX, y: 0, z: 0 },
        phaseOffsetSeconds: v.offset,
        onErupt: (center) => this.callbacks.onVentErupt?.(center),
      });
      this.heatVents.push(hazard);
    }

    // Bold elevated upper Cyan (-Y) shortcut lane bypassing the downhill canyon + vents with dual boost pads
    this.polarityPlatforms.push(
      new PolarityPlatform(scene, {
        name: 'pol_vent_cyan',
        solidAxis: '-Y',
        position: { x: -6.2, y: 1.65, z: 63.8 },
        size: { w: 2.8, h: 0.5, d: 13.0 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_vent_cyan_exit',
        solidAxis: '-Y',
        position: { x: -6.2, y: 1.65, z: 77.2 },
        size: { w: 2.8, h: 0.5, d: 11.8 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_vent_coral',
        solidAxis: '+X',
        position: { x: 8.6, y: 1.45, z: 70.0 },
        size: { w: 2.6, h: 0.5, d: 5.4 },
      }),
    );
    addSpeedPad('spd_vent_shortcut_1', -6.2, 1.9, 63.8, 2.2, 3.6);
    addSpeedPad('spd_vent_shortcut_2', -6.2, 1.9, 77.2, 2.2, 3.6);

    // =========================================================================
    // 4. FIRST FLIP CHAMBER (z: 84.0 → 127.3)
    // =========================================================================
    this.addStaticBox(scene, 'flip_entry_deck', { w: 10, h: T, d: 12 }, { x: 0, y: 0.2, z: 90.0 }, floorMat);
    addSideEdges('flip_entry', 10, 12, 0, 0.7, 90.0, cyanTrimMat);
    addGapLips('flip_entry', 10, 12, 0, 0.7, 90.0, hazardLipMat, true, false);

    // Sideways arrow painted on entry deck pointing +X toward the orthogonal target wall
    this.addVisualBox(scene, 'flip_arrow_stem', { w: 2.8, h: 0.03, d: 0.5 }, { x: 2.1, y: 0.715, z: 91.0 }, arrowMat);
    const flipArrowHead = MeshBuilder.CreateCylinder(
      'flip_arrow_head',
      { diameterTop: 0, diameterBottom: 1.35, height: 1.0, tessellation: 4 },
      scene,
    );
    flipArrowHead.rotation.z = -Math.PI / 2;
    flipArrowHead.rotation.x = Math.PI / 4;
    flipArrowHead.scaling.y = 0.03;
    flipArrowHead.position.set(3.9, 0.718, 91.0);
    flipArrowHead.material = arrowMat;
    this.disposables.push(flipArrowHead);

    // Loose dynamic cube showing physical gravity response during the authored flip
    this.buildLooseCube(scene);

    // Orthogonal +X target wall-floor (inner walkable face strictly at x = 5.0)
    this.addStaticBox(scene, 'flip_plus_x_wall', { w: T, h: 13, d: 32 }, { x: 5.5, y: 5.0, z: 100.0 }, flipWallMat, true);
    // Lower edge safety rail keeping flipped players safely on the wall-floor
    this.addStaticBox(scene, 'flip_plus_x_rail', { w: 0.85, h: 0.45, d: 32 }, { x: 4.58, y: -1.28, z: 100.0 }, railMat);
    // Wall lane guide strip
    this.addVisualBox(scene, 'flip_wall_strip', { w: 0.04, h: 0.65, d: 29 }, { x: 4.97, y: 2.2, z: 100.0 }, wallGuideMat);
    // Jumpable sideways hurdle on the +X wall (protrudes 0.7m in -X)
    this.addStaticBox(scene, 'flip_wall_hurdle', { w: 0.7, h: 10.0, d: 0.9 }, { x: 4.65, y: 4.5, z: 103.5 }, hurdleMat, true);

    // Wide reverse-flip catch deck running underneath the wall end & into Rotating Chamber
    // x in [-6.5, 5.5] embeds flush into +X wall at x=5.0
    this.addStaticBox(scene, 'flip_catch_deck', { w: 12, h: T, d: 18.3 }, { x: -0.5, y: 0.2, z: 118.15 }, floorMat);
    addSideEdges('flip_catch', 12, 18.3, -0.5, 0.7, 118.15, cyanTrimMat);
    addGapLips('flip_catch', 12, 18.3, -0.5, 0.7, 118.15, hazardLipMat, true, true);

    // Bright landing chevron & guide strip aiming players straight at the rotating bridge gap
    this.addVisualBox(scene, 'rot_entry_guide_stem', { w: 0.55, h: 0.035, d: 4.8 }, { x: 0, y: 0.722, z: 123.3 }, cyanTrimMat);
    for (const cz of [124.9, 126.15]) {
      const rotChevron = MeshBuilder.CreateCylinder(
        `rot_entry_chevron_${cz}`,
        { diameterTop: 0, diameterBottom: 1.9, height: 1.25, tessellation: 4 },
        scene,
      );
      rotChevron.rotation.x = Math.PI / 2;
      rotChevron.rotation.z = Math.PI / 4;
      rotChevron.scaling.y = 0.035;
      rotChevron.position.set(0, 0.726, cz);
      rotChevron.material = cyanTrimMat;
      rotChevron.isPickable = false;
      this.disposables.push(rotChevron);
    }

    this.flipToPlusXTrigger = new TriggerZone(scene, {
      name: 'trg_flip_to_plus_x',
      center: { x: 0, y: 3.1, z: 89.5 },
      size: { w: 10.4, h: 5.0, d: 3.4 },
      oneShot: true,
      showGate: true,
      markerColor: { r: 0.14, g: 0.86, b: 0.64 },
    });
    this.flipToMinusYTrigger = new TriggerZone(scene, {
      name: 'trg_flip_to_minus_y',
      center: { x: -0.2, y: 4.5, z: 112.5 },
      size: { w: 11.0, h: 10.0, d: 3.4 },
      oneShot: true,
      showGate: true,
      markerColor: { r: 0.24, g: 0.78, b: 0.98 },
    });
    this.triggers.push(this.flipToPlusXTrigger, this.flipToMinusYTrigger);

    // =========================================================================
    // 5. ROTATING CHAMBER (z: 127.3 → 149.0)
    // =========================================================================
    // Wider forgiving safety lip clearing the 90° rotating deck underside (y = -0.10 -> top y = -0.16)
    this.addStaticBox(scene, 'rot_safety_lip', { w: 8.8, h: 0.6, d: 3.2 }, { x: 0, y: -0.46, z: 128.7 }, railMat);

    this.rotChamberPlatform = new RotatingGroupController(scene, rotMat, {
      namePrefix: 'md_rot_chamber',
      pivot: { x: 0, y: 0.3, z: 132.0 },
      deckWidth: 8.4,
      deckHeight: 0.8,
      deckDepth: 3.6,
      warningSeconds: MELTDOWN_CONFIG.rotating.warningSeconds,
      rotateSeconds: MELTDOWN_CONFIG.rotating.rotateSeconds,
      targetAngleRadians: MELTDOWN_CONFIG.rotating.targetAngleRadians,
    });
    this.rotatingPlatforms.push(this.rotChamberPlatform);
    this.colliders.push(this.rotChamberPlatform.deckMesh);
    addChildGapLips(this.rotChamberPlatform.deckMesh, 'md_rot_chamber', 8.4, 3.6, 0.4, hazardLipMat);
    if (this.shadowGenerator) {
      this.shadowGenerator.addShadowCaster(this.rotChamberPlatform.deckMesh);
    }

    this.rotChamberTrigger = new TriggerZone(scene, {
      name: 'trg_rot_chamber',
      center: { x: 0, y: 2.0, z: 132.0 },
      size: { w: 8.8, h: 3.0, d: 4.0 },
      oneShot: true,
      showGate: false,
    });
    this.triggers.push(this.rotChamberTrigger);

    // Exit deck leading into Chaos Corridor (z=136.6 clears 90° rotating tip at z=136.2 by 0.4m)
    this.addStaticBox(scene, 'rot_exit_deck', { w: 10, h: T, d: 12.4 }, { x: 0, y: 0.2, z: 142.8 }, floorMat);
    addSideEdges('rot_exit', 10, 12.4, 0, 0.7, 142.8, cyanTrimMat);
    addGapLips('rot_exit', 10, 12.4, 0, 0.7, 142.8, hazardLipMat, true, true);

    // =========================================================================
    // 6. CHAOS CORRIDOR (z: 149.0 → 195.8) — TWO AUTHORED EVENTS
    // =========================================================================
    // Chaos Event 1: Authored -Y -> +X Gravity Flip + Wall-Mounted Heat Vent
    this.addStaticBox(scene, 'chaos_plus_x_wall', { w: T, h: 13, d: 32 }, { x: 5.5, y: 5.0, z: 158.0 }, chaosWallMat, true);
    this.addStaticBox(scene, 'chaos_plus_x_rail', { w: 0.85, h: 0.45, d: 32 }, { x: 4.58, y: -1.28, z: 158.0 }, railMat);
    this.addVisualBox(scene, 'chaos_wall_strip', { w: 0.04, h: 0.65, d: 29 }, { x: 4.97, y: 2.2, z: 158.0 }, wallGuideMat);

    // Wall-mounted heat vent pushing upward (+Y) along the +X wall-floor
    const chaosWallVent = new HeatVentHazard(scene, {
      name: 'chaos_wall_vent',
      volumeCenter: { x: 3.8, y: 5.2, z: 158.0 },
      volumeSize: { w: 2.4, h: 9.6, d: 3.6 },
      pushDirection: { x: 0, y: 1, z: 0 },
      phaseOffsetSeconds: 0.8,
      idleSeconds: 1.9,
      warningSeconds: MELTDOWN_CONFIG.heatVent.warningSeconds,
      activeSeconds: 1.2,
      pushSpeed: 4.6,
      onErupt: (center) => this.callbacks.onVentErupt?.(center),
    });
    this.heatVents.push(chaosWallVent);

    // Additional additive polarity showcase plates in Flip & Chaos zones
    this.polarityPlatforms.push(
      new PolarityPlatform(scene, {
        name: 'pol_flip_coral_pad',
        solidAxis: '+X',
        position: { x: 7.4, y: 6.0, z: 98.5 },
        size: { w: 0.55, h: 4.5, d: 5.2 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_chaos_coral_pad',
        solidAxis: '+X',
        position: { x: 7.4, y: 6.0, z: 153.0 },
        size: { w: 0.55, h: 4.5, d: 5.2 },
      }),
    );

    this.chaosEvent1Trigger = new TriggerZone(scene, {
      name: 'trg_chaos_1',
      center: { x: 0, y: 3.1, z: 146.5 },
      size: { w: 10.4, h: 5.2, d: 3.4 },
      oneShot: true,
      showGate: true,
      markerColor: { r: 0.98, g: 0.56, b: 0.16 },
    });

    // Chaos Event 2: Reverse Flip (+X -> -Y) + Synchronized Rotating Bridge + Crumbling Exit
    this.addStaticBox(scene, 'chaos_catch_deck', { w: 12, h: T, d: 12.7 }, { x: -0.5, y: 0.2, z: 168.85 }, floorMat);
    addSideEdges('chaos_catch', 12, 12.7, -0.5, 0.7, 168.85, cyanTrimMat);
    addGapLips('chaos_catch', 12, 12.7, -0.5, 0.7, 168.85, hazardLipMat, true, true);

    this.chaosEvent2Trigger = new TriggerZone(scene, {
      name: 'trg_chaos_2',
      center: { x: -0.2, y: 4.5, z: 166.5 },
      size: { w: 11.0, h: 10.0, d: 3.4 },
      oneShot: true,
      showGate: true,
      markerColor: { r: 0.95, g: 0.34, b: 0.56 },
    });

    this.chaosRotatorPlatform = new RotatingGroupController(scene, rotMat, {
      namePrefix: 'md_chaos_rotator',
      pivot: { x: 0, y: 0.3, z: 180.0 },
      deckWidth: 8.4,
      deckHeight: 0.8,
      deckDepth: 3.6,
      warningSeconds: MELTDOWN_CONFIG.rotating.warningSeconds,
      rotateSeconds: MELTDOWN_CONFIG.rotating.rotateSeconds,
      targetAngleRadians: MELTDOWN_CONFIG.rotating.targetAngleRadians,
    });
    this.rotatingPlatforms.push(this.chaosRotatorPlatform);
    this.colliders.push(this.chaosRotatorPlatform.deckMesh);
    addChildGapLips(this.chaosRotatorPlatform.deckMesh, 'md_chaos_rotator', 8.4, 3.6, 0.4, hazardLipMat);
    if (this.shadowGenerator) {
      this.shadowGenerator.addShadowCaster(this.chaosRotatorPlatform.deckMesh);
    }

    // Two final crumbling stepping tiles connecting the rotating bridge to Final Escape
    const exitCrumbles = [187.1, 192.5];
    exitCrumbles.forEach((z, idx) => {
      const tile = new CrumblingPlatform(scene, {
        name: `chaos_crumble_${idx + 1}`,
        position: { x: 0, y: 0.35, z },
        size: { w: 5.2, h: 0.7, d: 4.2 },
        onCrack: () => this.callbacks.onCrumbleCrack?.(),
      });
      this.crumblingPlatforms.push(tile);
      this.colliders.push(tile.mesh);
      addChildGapLips(tile.mesh, `chaos_crumble_${idx + 1}`, 5.2, 4.2, 0.35, hazardLipMat);
      if (this.shadowGenerator) {
        this.shadowGenerator.addShadowCaster(tile.mesh);
      }
    });

    this.triggers.push(this.chaosEvent1Trigger, this.chaosEvent2Trigger);

    // =========================================================================
    // 7. FINAL ESCAPE (z: 195.8 → 208.0)
    // =========================================================================
    this.addStaticBox(scene, 'exit_deck', { w: 11, h: T, d: 12.2 }, { x: 0, y: 0.2, z: 201.9 }, exitMat);
    addSideEdges('exit_deck', 11, 12.2, 0, 0.7, 201.9, cyanTrimMat);
    addGapLips('exit_deck', 11, 12.2, 0, 0.7, 201.9, hazardLipMat, false, true);

    this.exitBeaconMat = new StandardMaterial('md_exit_beacon_mat', scene);
    this.exitBeaconMat.diffuseColor = new Color3(0.16, 0.9, 0.48);
    this.exitBeaconMat.emissiveColor = new Color3(0.14, 0.65, 0.32);
    this.disposables.push(this.exitBeaconMat);

    // Tall readable beacon spires flanking the exit gate
    this.addVisualBox(scene, 'exit_spire_l', { w: 0.65, h: 12, d: 0.65 }, { x: -3.5, y: 6.7, z: 203.0 }, this.exitBeaconMat);
    this.addVisualBox(scene, 'exit_spire_r', { w: 0.65, h: 12, d: 0.65 }, { x: 3.5, y: 6.7, z: 203.0 }, this.exitBeaconMat);
    this.addVisualBox(scene, 'exit_pad_glow', { w: 6.4, h: 0.06, d: 3.2 }, { x: 0, y: 0.73, z: 203.0 }, this.exitBeaconMat);

    this.exitTrigger = new TriggerZone(scene, {
      name: 'trg_exit_gate',
      center: { x: 0, y: 2.8, z: 203.0 },
      size: { w: 7.2, h: 4.8, d: 3.6 },
      oneShot: true,
      showGate: true,
      markerColor: { r: 0.16, g: 0.94, b: 0.5 },
    });
    this.triggers.push(this.exitTrigger);
  }

  private buildLooseCube(scene: Scene): void {
    const cfg = MELTDOWN_CONFIG.looseCube;
    const mat = new StandardMaterial('md_loose_cube_mat', scene);
    mat.diffuseColor = new Color3(0.92, 0.34, 0.28);
    mat.specularColor = new Color3(0.25, 0.2, 0.2);
    mat.emissiveColor = new Color3(0.16, 0.05, 0.03);
    this.disposables.push(mat);

    const mesh = MeshBuilder.CreateBox('md_loose_cube', { size: cfg.size }, scene);
    mesh.position.set(cfg.spawnPosition.x, cfg.spawnPosition.y, cfg.spawnPosition.z);
    mesh.rotationQuaternion = Quaternion.Identity();
    mesh.material = mat;
    mesh.receiveShadows = true;

    const agg = new PhysicsAggregate(
      mesh,
      PhysicsShapeType.BOX,
      { mass: cfg.mass, restitution: cfg.restitution, friction: cfg.friction },
      scene,
    );
    agg.body.disablePreStep = false;
    this.looseCubeMesh = mesh;
    this.looseCubeAgg = agg;
    this.disposables.push(agg);

    if (this.shadowGenerator) {
      this.shadowGenerator.addShadowCaster(mesh);
    }
  }

  public getLooseCubePosition(): Vector3 {
    return this.looseCubeMesh?.position ?? Vector3.Zero();
  }

  public wakeLooseCube(): void {
    if (!this.looseCubeAgg) return;
    const v = this.looseCubeAgg.body.getLinearVelocity();
    if (v.lengthSquared() < 1e-4) {
      this.looseCubeAgg.body.setLinearVelocity(new Vector3(0.02, 0.02, 0));
    }
  }

  private resetLooseCube(): void {
    if (!this.looseCubeMesh || !this.looseCubeAgg) return;
    const s = MELTDOWN_CONFIG.looseCube.spawnPosition;
    const body = this.looseCubeAgg.body;

    // Reposition transform first, then clear linear & angular velocities last
    this.looseCubeMesh.position.set(s.x, s.y, s.z);
    if (this.looseCubeMesh.rotationQuaternion) {
      this.looseCubeMesh.rotationQuaternion.copyFrom(this.tmpIdentityQuat);
    }
    this.looseCubeMesh.computeWorldMatrix(true);
    body.disablePreStep = false;
    body.setTargetTransform(new Vector3(s.x, s.y, s.z), this.tmpIdentityQuat);
    body.setLinearVelocity(Vector3.ZeroReadOnly);
    body.setAngularVelocity(Vector3.ZeroReadOnly);
  }

  /** Triggers the active rotating platform closest to the player (supports debug G key). */
  public triggerNearestRotation(playerZ: number): boolean {
    if (playerZ < 160) {
      return this.rotChamberPlatform.triggerRotation();
    }
    return this.chaosRotatorPlatform.triggerRotation();
  }

  public step(
    dt: number,
    playerPos: Vector3,
    playerHalfHeight: number,
    playerRadius: number,
    playerGrounded: boolean,
    worldUp: Vector3,
  ): MeltdownStepResult {
    this.exitBeaconTime += dt;
    this.meltdownElapsed += dt;
    if (this.exitBeaconMat) {
      const pulse = 0.5 + 0.5 * Math.sin(this.exitBeaconTime * 4.5);
      this.exitBeaconMat.emissiveColor.set(0.1 + pulse * 0.16, 0.55 + pulse * 0.38, 0.25 + pulse * 0.2);
    }
    if (this.speedPadMat) {
      const sPulse = 0.5 + 0.5 * Math.sin(this.exitBeaconTime * 8.0);
      this.speedPadMat.emissiveColor.set(0.12 + sPulse * 0.18, 0.72 + sPulse * 0.28, 0.68 + sPulse * 0.28);
    }

    // Advance closing Reactor Meltdown Wall steadily behind the pack after brief launch grace
    if (this.meltdownElapsed > MELTDOWN_WALL_GRACE_SECONDS) {
      const gapAhead = playerPos.z - this.meltdownWallZ;
      const wallSpeed = gapAhead > 44 ? 4.35 : 3.45;
      this.meltdownWallZ = Math.min(MELTDOWN_CONFIG.exitZ + 2, this.meltdownWallZ + wallSpeed * dt);
    }
    if (this.meltdownWallMesh) {
      this.meltdownWallMesh.position.z = this.meltdownWallZ;
    }
    if (this.meltdownWallEdgeMesh) {
      this.meltdownWallEdgeMesh.position.z = this.meltdownWallZ + 0.2;
      this.meltdownWallEdgeMesh.position.y = 0.9 + Math.sin(this.exitBeaconTime * 7.5) * 0.28;
    }
    if (this.meltdownWallMat) {
      this.meltdownWallMat.alpha = 0.6 + 0.12 * Math.sin(this.exitBeaconTime * 6.0);
    }
    const meltdownCaught = this.meltdownWallZ >= playerPos.z - 0.55 && playerPos.z > 0.5;

    // Update thin-instanced background monoliths/bands & rising ember shards
    this.updateMonolithInstances(dt);
    this.monolithMesh?.thinInstanceBufferUpdated('matrix');
    this.cyanBandMesh?.thinInstanceBufferUpdated('matrix');
    this.amberBandMesh?.thinInstanceBufferUpdated('matrix');

    this.updateEmberInstances(dt);
    this.emberMesh?.thinInstanceBufferUpdated('matrix');

    // Expanding radial shockwave ring on gravity flip
    if (this.shockwaveMesh && this.shockwaveMat && this.shockwaveAge < this.shockwaveDuration) {
      this.shockwaveAge += dt;
      const u = Math.min(1, this.shockwaveAge / this.shockwaveDuration);
      const easeOut = 1 - (1 - u) * (1 - u);
      const sc = 0.35 + easeOut * 6.0;
      this.shockwaveMesh.scaling.set(sc, sc, sc);
      this.shockwaveMat.alpha = (1 - u) * 0.88;
      if (u >= 1) {
        this.shockwaveMesh.setEnabled(false);
      }
    }

    if (this.eventBannerTimer > 0) {
      this.eventBannerTimer = Math.max(0, this.eventBannerTimer - dt);
      if (this.eventBannerTimer === 0) {
        this.eventBanner = null;
      }
    }

    // Update current section readout from continuous route Z position
    if (playerPos.z < 26) {
      this.sectionLabel = '1 · Training Zone';
    } else if (playerPos.z < 56) {
      this.sectionLabel = '2 · Crumbling Bridge';
    } else if (playerPos.z < 84) {
      this.sectionLabel = '3 · Heat Vent Corridor';
    } else if (playerPos.z < 126) {
      this.sectionLabel = '4 · First Flip Chamber';
    } else if (playerPos.z < 144) {
      this.sectionLabel = '5 · Rotating Chamber';
    } else if (playerPos.z < 195.8) {
      this.sectionLabel = '6 · Chaos Corridor';
    } else {
      this.sectionLabel = '7 · Final Escape';
    }

    // Check authored gameplay triggers
    let requestedFlipAxis: GravityAxisId | null = null;
    let requestedRotate = false;
    let exitReached = false;

    if (this.flipToPlusXTrigger.check(playerPos)) {
      requestedFlipAxis = '+X';
      this.showBanner('FLIP CHAMBER: Gravity → +X Wall');
    }
    if (this.flipToMinusYTrigger.check(playerPos)) {
      requestedFlipAxis = '-Y';
      this.showBanner('STABILIZE: Gravity → -Y Floor');
    }
    if (this.rotChamberTrigger.check(playerPos)) {
      requestedRotate = this.rotChamberPlatform.triggerRotation() || requestedRotate;
      this.showBanner('ROTATING CHAMBER: Hold Position');
    }
    if (this.chaosEvent1Trigger.check(playerPos)) {
      requestedFlipAxis = '+X';
      this.showBanner('CHAOS EVENT 1: Thermal Wall Flip');
    }
    if (this.chaosEvent2Trigger.check(playerPos)) {
      requestedFlipAxis = '-Y';
      requestedRotate = this.chaosRotatorPlatform.triggerRotation() || requestedRotate;
      this.showBanner('CHAOS EVENT 2: Reverse Flip + Bridge Turn');
    }
    if (this.exitTrigger.check(playerPos)) {
      exitReached = true;
    }

    // Step crumbling platforms
    let crumblingActiveCount = 0;
    for (const tile of this.crumblingPlatforms) {
      tile.step(dt, playerPos, playerHalfHeight, playerRadius, playerGrounded, worldUp);
      if (tile.isActive()) crumblingActiveCount++;
    }

    // Step scripted heat vents & accumulate velocity push delta
    this.tmpPushDelta.set(0, 0, 0);
    let heatVentActiveCount = 0;
    for (const vent of this.heatVents) {
      vent.step(dt, playerPos, this.tmpPushDelta);
      if (vent.isActive()) heatVentActiveCount++;
    }

    // Step rotating platforms and compute carry / clearance for the player
    let carry: CarryResult = EMPTY_CARRY;
    let clearancePush: Vector3 | null = null;
    let activeRot = playerPos.z >= 158 ? this.chaosRotatorPlatform : this.rotChamberPlatform;

    for (const plat of this.rotatingPlatforms) {
      plat.step(dt);
      const res = plat.computeCarryDelta(
        playerPos,
        playerHalfHeight,
        playerRadius,
        playerGrounded,
        worldUp,
      );
      if (res.isRiding) {
        carry = res;
        activeRot = plat;
      } else if (!clearancePush) {
        const push = plat.computeSideClearancePush(playerPos, playerRadius);
        if (push) {
          clearancePush = push;
          activeRot = plat;
        }
      }
      if (plat.getPhase() === 'warning' || plat.getPhase() === 'rotating') {
        activeRot = plat;
      }
    }

    // Check shortcut speed pads
    let speedBoostTriggered = false;
    for (const pad of this.speedPads) {
      if (pad.cooldown > 0) {
        pad.cooldown = Math.max(0, pad.cooldown - dt);
        continue;
      }
      if (
        Math.abs(playerPos.x - pad.x) <= pad.halfW &&
        Math.abs(playerPos.z - pad.z) <= pad.halfD &&
        Math.abs(playerPos.y - pad.y) <= 1.85
      ) {
        pad.cooldown = 1.4;
        speedBoostTriggered = true;
        this.showBanner('SHORTCUT BOOST · +42%');
      }
    }

    const levelProgress = Math.max(0, Math.min(1, playerPos.z / MELTDOWN_CONFIG.exitZ));

    return {
      requestedFlipAxis,
      requestedRotate,
      exitReached,
      speedBoostTriggered,
      meltdownWallZ: this.meltdownWallZ,
      meltdownCaught,
      pushDelta: this.tmpPushDelta,
      carry,
      clearancePush,
      sectionLabel: this.sectionLabel,
      eventBanner: this.eventBanner,
      levelProgress,
      activeRotatingPhase: activeRot.getPhase(),
      activeRotatingAngleDeg: activeRot.getAngleDegrees(),
      activeRotatingWarningSecondsLeft: activeRot.getWarningSecondsLeft(),
      crumblingActiveCount,
      heatVentActiveCount,
    };
  }

  private updateMonolithInstances(dt: number): void {
    if (!this.monolithMatrices || !this.cyanBandMatrices || !this.amberBandMatrices) return;
    for (let i = 0; i < this.monoliths.length; i++) {
      const m = this.monoliths[i];
      m.rotY += m.rotYSpeed * dt;
      const y = m.baseY + Math.sin(this.exitBeaconTime * m.speed + m.phase) * m.amp;
      Quaternion.RotationYawPitchRollToRef(m.rotY, m.rotX, m.rotZ, this.tmpQuat);

      this.tmpScale.set(m.w, m.h, m.d);
      this.tmpPos.set(m.x, y, m.z);
      Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, this.tmpPos, this.tmpMatrix);
      this.tmpMatrix.copyToArray(this.monolithMatrices, i * 16);

      // Position beacon band at local (0, h * 0.28, 0) rotated by monolith orientation
      this.tmpBandOffset.set(0, m.h * 0.28, 0);
      this.tmpBandOffset.rotateByQuaternionToRef(this.tmpQuat, this.tmpBandOffset);
      this.tmpPos.set(
        m.x + this.tmpBandOffset.x,
        y + this.tmpBandOffset.y,
        m.z + this.tmpBandOffset.z,
      );
      this.tmpScale.set(m.w + 0.16, 0.24, m.d + 0.16);
      Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, this.tmpPos, this.tmpMatrix);
      if (m.isCyan) {
        this.tmpMatrix.copyToArray(this.cyanBandMatrices, m.bandSlot * 16);
      } else {
        this.tmpMatrix.copyToArray(this.amberBandMatrices, m.bandSlot * 16);
      }
    }
  }

  private updateEmberInstances(dt: number): void {
    if (!this.emberMatrices) return;
    for (let i = 0; i < this.embers.length; i++) {
      const e = this.embers[i];
      e.y += e.speedY * dt;
      if (e.y > 23) {
        e.y = -7;
      }
      const x = e.x + Math.sin(this.exitBeaconTime * 1.4 + e.phase) * e.driftX;
      const sway = Math.sin(this.exitBeaconTime * 2.5 + e.phase) * 0.35;
      Quaternion.RotationYawPitchRollToRef(e.phase + this.exitBeaconTime * 0.8, sway, sway * 0.5, this.tmpQuat);
      this.tmpScale.set(e.scale, e.scale * (0.9 + 0.35 * Math.sin(this.exitBeaconTime * 4 + e.phase)), e.scale);
      this.tmpPos.set(x, e.y, e.z);
      Matrix.ComposeToRef(this.tmpScale, this.tmpQuat, this.tmpPos, this.tmpMatrix);
      this.tmpMatrix.copyToArray(this.emberMatrices, i * 16);
    }
  }

  private showBanner(text: string): void {
    this.eventBanner = text;
    this.eventBannerTimer = MELTDOWN_CONFIG.chaosBannerDurationSeconds;
  }

  public reset(randomizeHazards = true): void {
    for (const tile of this.crumblingPlatforms) {
      tile.reset();
    }
    for (const vent of this.heatVents) {
      vent.reset(randomizeHazards);
    }
    for (const plat of this.rotatingPlatforms) {
      plat.reset();
    }
    for (const pol of this.polarityPlatforms) {
      pol.reset();
    }
    for (const trg of this.triggers) {
      trg.reset();
    }
    for (const pad of this.speedPads) {
      pad.cooldown = 0;
    }
    this.meltdownWallZ = MELTDOWN_WALL_START_Z;
    this.meltdownElapsed = 0;
    if (this.meltdownWallMesh) {
      this.meltdownWallMesh.position.z = MELTDOWN_WALL_START_Z;
    }
    if (this.meltdownWallEdgeMesh) {
      this.meltdownWallEdgeMesh.position.z = MELTDOWN_WALL_START_Z + 0.2;
    }
    this.shockwaveAge = 99;
    this.shockwaveMesh?.setEnabled(false);
    this.resetLooseCube();
    this.sectionLabel = '1 · Training Zone';
    this.eventBanner = null;
    this.eventBannerTimer = 0;
    this.exitBeaconTime = 0;
  }

  public dispose(): void {
    for (const tile of this.crumblingPlatforms) {
      tile.dispose();
    }
    for (const vent of this.heatVents) {
      vent.dispose();
    }
    for (const plat of this.rotatingPlatforms) {
      plat.dispose();
    }
    for (const pol of this.polarityPlatforms) {
      pol.dispose();
    }
    for (const trg of this.triggers) {
      trg.dispose();
    }
    this.crumblingPlatforms.length = 0;
    this.heatVents.length = 0;
    this.rotatingPlatforms.length = 0;
    this.polarityPlatforms.length = 0;
    this.speedPads.length = 0;
    this.monoliths.length = 0;
    this.embers.length = 0;
    this.triggers.length = 0;

    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
    this.colliders.length = 0;
    this.looseCubeMesh = null;
    this.looseCubeAgg = null;
    this.exitBeaconMat = null;
    this.speedPadMat = null;
    this.meltdownWallMesh = null;
    this.meltdownWallEdgeMesh = null;
    this.meltdownWallMat = null;
    this.shockwaveMesh = null;
    this.shockwaveMat = null;
    this.monolithMesh = null;
    this.cyanBandMesh = null;
    this.amberBandMesh = null;
    this.emberMesh = null;
    this.monolithMatrices = null;
    this.cyanBandMatrices = null;
    this.amberBandMatrices = null;
    this.emberMatrices = null;
    this.sharedBumpTex = null;
    this.sharedRoughnessTex = null;
  }
}
