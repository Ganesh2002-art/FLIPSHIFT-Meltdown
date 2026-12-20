import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { PhysicsAggregate } from '@babylonjs/core/Physics/v2/physicsAggregate';
import { PhysicsShapeType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin';
import type { Scene } from '@babylonjs/core/scene';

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

interface FloatingProp {
  mesh: AbstractMesh;
  baseY: number;
  amp: number;
  speed: number;
  phase: number;
  rotYSpeed: number;
}

export interface MeltdownStepResult {
  requestedFlipAxis: GravityAxisId | null;
  requestedRotate: boolean;
  exitReached: boolean;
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
  private readonly floatingProps: FloatingProp[] = [];
  private readonly triggers: TriggerZone[] = [];
  private readonly callbacks: MeltdownLevelCallbacks;

  private emberParticles: ParticleSystem | null = null;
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

  constructor(
    scene: Scene,
    shadowGenerator: ShadowGenerator | null,
    callbacks: MeltdownLevelCallbacks = {},
  ) {
    this.shadowGenerator = shadowGenerator;
    this.callbacks = callbacks;
    this.build(scene);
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

    const mat = new StandardMaterial(name, scene);
    mat.diffuseTexture = tex;
    mat.specularColor = new Color3(0.32, 0.38, 0.48);
    mat.specularPower = 38;
    if (emissiveBoost > 0) {
      mat.emissiveTexture = tex;
      mat.emissiveColor = new Color3(emissiveBoost, emissiveBoost, emissiveBoost);
    }
    this.disposables.push(tex, mat);
    return mat;
  }

  private buildAtmosphere(scene: Scene): void {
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
      const sx = ((i * 73) % 256);
      const sy = ((i * 41) % 210);
      const r = (i % 5 === 0) ? 1.5 : 0.9;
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

    // 2. Floating background obsidian monoliths & rings flanking the corridor
    const monoMat = new StandardMaterial('md_bg_mono_mat', scene);
    monoMat.diffuseColor = new Color3(0.06, 0.08, 0.13);
    monoMat.emissiveColor = new Color3(0.02, 0.03, 0.06);
    monoMat.specularColor = new Color3(0.18, 0.24, 0.34);
    this.disposables.push(monoMat);

    const bgCyanMat = new StandardMaterial('md_bg_cyan_mat', scene);
    bgCyanMat.emissiveColor = new Color3(0.12, 0.68, 0.85);
    bgCyanMat.disableLighting = true;
    this.disposables.push(bgCyanMat);

    const bgAmberMat = new StandardMaterial('md_bg_amber_mat', scene);
    bgAmberMat.emissiveColor = new Color3(0.95, 0.38, 0.16);
    bgAmberMat.disableLighting = true;
    this.disposables.push(bgAmberMat);

    for (let i = 0; i < 16; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const distX = 20 + (i % 3) * 8.5;
      const z = 8 + i * 13.5;
      const baseY = -6 + ((i * 7) % 24);
      const h = 10 + (i % 4) * 6;
      const w = 2.6 + (i % 3) * 1.4;
      const pillar = MeshBuilder.CreateBox(
        `md_bg_monolith_${i}`,
        { width: w, height: h, depth: w * 0.9 },
        scene,
      );
      pillar.position.set(side * distX, baseY, z);
      pillar.rotation.set(0.08 * side, (i * 0.4) % 3, 0.05 * side);
      pillar.material = monoMat;
      pillar.isPickable = false;
      this.disposables.push(pillar);

      // Subtle beacon band wrapping every silhouette
      const band = MeshBuilder.CreateBox(
        `md_bg_band_${i}`,
        { width: w + 0.16, height: 0.24, depth: w * 0.9 + 0.16 },
        scene,
      );
      band.parent = pillar;
      band.position.set(0, h * 0.28, 0);
      band.material = i % 2 === 0 ? bgCyanMat : bgAmberMat;
      band.isPickable = false;

      this.floatingProps.push({
        mesh: pillar,
        baseY,
        amp: 0.9 + (i % 3) * 0.45,
        speed: 0.55 + (i % 4) * 0.15,
        phase: i * 1.1,
        rotYSpeed: side * (0.04 + (i % 3) * 0.02),
      });
    }

    // 3. Rising ember particles using lightweight procedural radial texture
    const emberTex = new DynamicTexture('md_ember_tex', { width: 32, height: 32 }, scene, false);
    const eCtx = emberTex.getContext() as CanvasRenderingContext2D;
    const eGrad = eCtx.createRadialGradient(16, 16, 1, 16, 16, 15);
    eGrad.addColorStop(0, 'rgba(255, 220, 140, 1)');
    eGrad.addColorStop(0.45, 'rgba(255, 110, 42, 0.85)');
    eGrad.addColorStop(1, 'rgba(255, 45, 10, 0)');
    eCtx.fillStyle = eGrad;
    eCtx.fillRect(0, 0, 32, 32);
    emberTex.hasAlpha = true;
    emberTex.update(false);
    this.disposables.push(emberTex);

    const embers = new ParticleSystem('md_rising_embers', 110, scene);
    embers.particleTexture = emberTex;
    embers.emitter = new Vector3(0, -6.5, 98);
    embers.minEmitBox = new Vector3(-24, 0, -108);
    embers.maxEmitBox = new Vector3(24, 0, 112);
    embers.color1 = new Color4(1.0, 0.55, 0.18, 0.95);
    embers.color2 = new Color4(1.0, 0.28, 0.12, 0.85);
    embers.colorDead = new Color4(0.4, 0.08, 0.04, 0);
    embers.minSize = 0.18;
    embers.maxSize = 0.42;
    embers.minLifeTime = 2.8;
    embers.maxLifeTime = 5.4;
    embers.emitRate = 24;
    embers.blendMode = ParticleSystem.BLENDMODE_ADD;
    embers.direction1 = new Vector3(-0.8, 3.2, -0.5);
    embers.direction2 = new Vector3(0.8, 5.4, 0.5);
    embers.gravity = new Vector3(0, 0.4, 0);
    embers.start();
    this.emberParticles = embers;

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

    // Molten volcanic fissure pit plane far beneath the obsidian course
    const pitTex = new DynamicTexture('md_pit_tex', { width: 512, height: 512 }, scene, true);
    const pCtx = pitTex.getContext() as CanvasRenderingContext2D;
    const baseGrad = pCtx.createLinearGradient(0, 0, 512, 512);
    baseGrad.addColorStop(0, '#120508');
    baseGrad.addColorStop(0.5, '#1d0709');
    baseGrad.addColorStop(1, '#100407');
    pCtx.fillStyle = baseGrad;
    pCtx.fillRect(0, 0, 512, 512);

    // Subtle organic glowing volcanic magma pools
    const pools = [
      { x: 110, y: 120, r: 95 },
      { x: 380, y: 200, r: 115 },
      { x: 210, y: 390, r: 110 },
      { x: 450, y: 450, r: 85 },
    ];
    for (const p of pools) {
      const rg = pCtx.createRadialGradient(p.x, p.y, 6, p.x, p.y, p.r);
      rg.addColorStop(0, 'rgba(255, 108, 28, 0.35)');
      rg.addColorStop(0.5, 'rgba(155, 34, 14, 0.22)');
      rg.addColorStop(1, 'rgba(18, 5, 8, 0)');
      pCtx.fillStyle = rg;
      pCtx.beginPath();
      pCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      pCtx.fill();
    }

    // Sparse organic glowing fissures
    pCtx.strokeStyle = 'rgba(235, 76, 20, 0.55)';
    pCtx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      const sy = i * 86 + 18;
      pCtx.beginPath();
      pCtx.moveTo(0, sy);
      pCtx.bezierCurveTo(140, sy + ((i % 2 === 0 ? 1 : -1) * 44), 340, sy - ((i % 2 === 0 ? 1 : -1) * 38), 512, sy);
      pCtx.stroke();
    }
    pCtx.strokeStyle = 'rgba(255, 148, 52, 0.42)';
    pCtx.lineWidth = 1.5;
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
    hazardFloorMat.emissiveColor = new Color3(0.75, 0.36, 0.22);
    hazardFloorMat.disableLighting = true;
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

    // =========================================================================
    // 1. TRAINING ZONE (z: -4.0 → 26.0)
    // =========================================================================
    this.addStaticBox(scene, 'train_spawn_deck', { w: 9, h: T, d: 14 }, { x: 0, y: -T / 2, z: 3 }, floorMat);
    // Low side curb rails for leading-line readability
    this.addStaticBox(scene, 'train_curb_l', { w: 0.35, h: 0.42, d: 13.8 }, { x: -4.32, y: 0.21, z: 3 }, railMat, true);
    this.addStaticBox(scene, 'train_curb_r', { w: 0.35, h: 0.42, d: 13.8 }, { x: 4.32, y: 0.21, z: 3 }, railMat, true);
    // Forward arrow on spawn deck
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

    // Basic jump gap: z ∈ [10.0, 12.6] (2.6m)
    this.addStaticBox(scene, 'train_landing_deck', { w: 8, h: T, d: 8 }, { x: 0, y: -T / 2, z: 16.6 }, floorMat);
    addSideEdges('train_landing', 8, 8, 0, 0, 16.6, cyanTrimMat);
    // Step-up ledge (+0.7m) connecting cleanly into Crumbling Bridge height (y = 0.7)
    this.addStaticBox(scene, 'train_step_deck', { w: 7, h: T, d: 5.4 }, { x: 0, y: 0.2, z: 23.3 }, floorMat, true);
    addSideEdges('train_step', 7, 5.4, 0, 0.7, 23.3, cyanTrimMat);

    // Additive flanking Polarity Platforms introducing Cyan (-Y) vs Solar Coral (+X) phase mechanic
    this.polarityPlatforms.push(
      new PolarityPlatform(scene, {
        name: 'pol_train_cyan',
        solidAxis: '-Y',
        position: { x: -6.2, y: -0.25, z: 16.6 },
        size: { w: 2.8, h: 0.5, d: 5.0 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_train_coral',
        solidAxis: '+X',
        position: { x: 6.2, y: -0.25, z: 16.6 },
        size: { w: 2.8, h: 0.5, d: 5.0 },
      }),
    );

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
      if (this.shadowGenerator) {
        this.shadowGenerator.addShadowCaster(tile.mesh);
      }
    });

    this.addStaticBox(scene, 'bridge_landing_deck', { w: 9, h: T, d: 6.4 }, { x: 0, y: 0.2, z: 52.8 }, floorMat);
    addSideEdges('bridge_landing', 9, 6.4, 0, 0.7, 52.8, amberTrimMat);

    // =========================================================================
    // 3. HEAT VENT CORRIDOR (z: 56.0 → 84.0, top y = 0.7)
    // =========================================================================
    this.addStaticBox(scene, 'vent_corridor_deck', { w: 9, h: T, d: 28 }, { x: 0, y: 0.2, z: 70.0 }, ventDeckMat);
    addSideEdges('vent_corridor', 9, 28, 0, 0.7, 70.0, amberTrimMat);

    const ventConfigs = [
      { name: 'heat_vent_1', z: 61.5, dirX: 1, offset: 0.0 },
      { name: 'heat_vent_2', z: 69.5, dirX: -1, offset: 1.6 },
      { name: 'heat_vent_3', z: 77.5, dirX: 1, offset: 3.1 },
    ];
    for (const v of ventConfigs) {
      const hazard = new HeatVentHazard(scene, {
        name: v.name,
        volumeCenter: { x: 0, y: 2.0, z: v.z },
        volumeSize: { w: 9.0, h: 2.6, d: 3.4 },
        pushDirection: { x: v.dirX, y: 0, z: 0 },
        phaseOffsetSeconds: v.offset,
        onErupt: (center) => this.callbacks.onVentErupt?.(center),
      });
      this.heatVents.push(hazard);
    }

    this.polarityPlatforms.push(
      new PolarityPlatform(scene, {
        name: 'pol_vent_cyan',
        solidAxis: '-Y',
        position: { x: -6.4, y: 0.45, z: 65.5 },
        size: { w: 2.6, h: 0.5, d: 4.8 },
      }),
      new PolarityPlatform(scene, {
        name: 'pol_vent_coral',
        solidAxis: '+X',
        position: { x: 6.4, y: 0.45, z: 73.5 },
        size: { w: 2.6, h: 0.5, d: 4.8 },
      }),
    );

    // =========================================================================
    // 4. FIRST FLIP CHAMBER (z: 84.0 → 127.3)
    // =========================================================================
    this.addStaticBox(scene, 'flip_entry_deck', { w: 10, h: T, d: 12 }, { x: 0, y: 0.2, z: 90.0 }, floorMat);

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
    // Low forgiving safety lip beneath the turntable sweep plane (bottom of rotating deck is y = -0.10)
    this.addStaticBox(scene, 'rot_safety_lip', { w: 6.0, h: 0.6, d: 3.0 }, { x: 0, y: -0.9, z: 128.8 }, railMat);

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
      if (this.shadowGenerator) {
        this.shadowGenerator.addShadowCaster(tile.mesh);
      }
    });

    this.triggers.push(this.chaosEvent1Trigger, this.chaosEvent2Trigger);

    // =========================================================================
    // 7. FINAL ESCAPE (z: 195.8 → 208.0)
    // =========================================================================
    this.addStaticBox(scene, 'exit_deck', { w: 11, h: T, d: 12.2 }, { x: 0, y: 0.2, z: 201.9 }, exitMat);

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
    if (this.exitBeaconMat) {
      const pulse = 0.5 + 0.5 * Math.sin(this.exitBeaconTime * 4.5);
      this.exitBeaconMat.emissiveColor.set(0.1 + pulse * 0.16, 0.55 + pulse * 0.38, 0.25 + pulse * 0.2);
    }

    // Gentle floating background monoliths
    for (const prop of this.floatingProps) {
      prop.mesh.position.y =
        prop.baseY + Math.sin(this.exitBeaconTime * prop.speed + prop.phase) * prop.amp;
      prop.mesh.rotation.y += prop.rotYSpeed * dt;
    }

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

    const levelProgress = Math.max(0, Math.min(1, playerPos.z / MELTDOWN_CONFIG.exitZ));

    return {
      requestedFlipAxis,
      requestedRotate,
      exitReached,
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

  private showBanner(text: string): void {
    this.eventBanner = text;
    this.eventBannerTimer = MELTDOWN_CONFIG.chaosBannerDurationSeconds;
  }

  public reset(): void {
    for (const tile of this.crumblingPlatforms) {
      tile.reset();
    }
    for (const vent of this.heatVents) {
      vent.reset();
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
    this.shockwaveAge = 99;
    this.shockwaveMesh?.setEnabled(false);
    this.resetLooseCube();
    this.sectionLabel = '1 · Training Zone';
    this.eventBanner = null;
    this.eventBannerTimer = 0;
    this.exitBeaconTime = 0;
  }

  public dispose(): void {
    this.emberParticles?.dispose(true);
    this.emberParticles = null;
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
    this.floatingProps.length = 0;
    this.triggers.length = 0;

    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
    this.colliders.length = 0;
    this.looseCubeMesh = null;
    this.looseCubeAgg = null;
    this.exitBeaconMat = null;
    this.shockwaveMesh = null;
    this.shockwaveMat = null;
  }
}
