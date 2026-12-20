import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { PhysicsBody } from '@babylonjs/core/Physics/v2/physicsBody';
import { PhysicsShapeBox } from '@babylonjs/core/Physics/v2/physicsShape';
import { PhysicsMotionType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin';
import type { Scene } from '@babylonjs/core/scene';
import { MELTDOWN_CONFIG } from '../core/config';

export type CrumblingPhase = 'idle' | 'warning' | 'falling' | 'hidden';

export interface CrumblingPlatformOptions {
  name: string;
  position: { x: number; y: number; z: number };
  size: { w: number; h: number; d: number };
  warningSeconds?: number;
  fallSeconds?: number;
  respawnSeconds?: number;
  onCrack?: () => void;
}

interface DebrisCube {
  mesh: AbstractMesh;
  active: boolean;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  startOffsetX: number;
  startOffsetZ: number;
  triggerAt: number;
}

/**
 * Deterministic collapsing platform hazard:
 * idle -> warning (visual shake + amber crack pulse) -> falling -> hidden -> idle.
 * Uses a single Havok ANIMATED body moved cleanly via setTargetTransform so no
 * physics shapes are destroyed or leaked across collapses or resets.
 */
export class CrumblingPlatform {
  public readonly mesh: AbstractMesh;
  private readonly body: PhysicsBody;
  private readonly shape: PhysicsShapeBox;
  private readonly deckMat: StandardMaterial;
  private readonly stripeMat: StandardMaterial;
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly restPos: Vector3;
  private readonly hiddenPos: Vector3;
  private readonly currentPos = new Vector3();
  private readonly identityQuat = Quaternion.Identity();
  private readonly halfW: number;
  private readonly halfH: number;
  private readonly halfD: number;
  private readonly warningSeconds: number;
  private readonly fallSeconds: number;
  private readonly respawnSeconds: number;

  private readonly onCrack?: () => void;
  private readonly debris: DebrisCube[] = [];
  private readonly debrisMat: StandardMaterial;
  private phase: CrumblingPhase = 'idle';
  private timer = 0;

  constructor(scene: Scene, options: CrumblingPlatformOptions) {
    this.restPos = new Vector3(options.position.x, options.position.y, options.position.z);
    this.hiddenPos = new Vector3(options.position.x, -180, options.position.z);
    this.currentPos.copyFrom(this.restPos);

    this.halfW = options.size.w * 0.5;
    this.halfH = options.size.h * 0.5;
    this.halfD = options.size.d * 0.5;
    this.warningSeconds = options.warningSeconds ?? MELTDOWN_CONFIG.crumbling.warningSeconds;
    this.fallSeconds = options.fallSeconds ?? MELTDOWN_CONFIG.crumbling.fallSeconds;
    this.respawnSeconds = options.respawnSeconds ?? MELTDOWN_CONFIG.crumbling.respawnSeconds;

    this.onCrack = options.onCrack;

    this.deckMat = new StandardMaterial(`${options.name}_mat`, scene);
    this.deckMat.diffuseColor = new Color3(0.11, 0.14, 0.2);
    this.deckMat.specularColor = new Color3(0.28, 0.34, 0.44);
    this.deckMat.specularPower = 36;
    this.deckMat.emissiveColor = new Color3(0.02, 0.03, 0.05);
    this.disposables.push(this.deckMat);

    this.stripeMat = new StandardMaterial(`${options.name}_stripe_mat`, scene);
    this.stripeMat.diffuseColor = new Color3(1.0, 0.24, 0.18);
    this.stripeMat.emissiveColor = new Color3(0.55, 0.08, 0.04);
    this.disposables.push(this.stripeMat);

    this.debrisMat = new StandardMaterial(`${options.name}_debris_mat`, scene);
    this.debrisMat.diffuseColor = new Color3(0.14, 0.16, 0.22);
    this.debrisMat.emissiveColor = new Color3(0.22, 0.05, 0.03);
    this.disposables.push(this.debrisMat);

    this.mesh = MeshBuilder.CreateBox(
      options.name,
      { width: options.size.w, height: options.size.h, depth: options.size.d },
      scene,
    );
    this.mesh.position.copyFrom(this.restPos);
    this.mesh.rotationQuaternion = Quaternion.Identity();
    this.mesh.material = this.deckMat;
    this.mesh.receiveShadows = true;

    // Glowing fracture warning cracks flush on top surface (angled + cross pattern)
    const crackSpecs = [
      { w: options.size.w * 0.88, d: 0.16, x: 0, z: -options.size.d * 0.24, ry: 0.08 },
      { w: options.size.w * 0.84, d: 0.14, x: 0, z: options.size.d * 0.24, ry: -0.09 },
      { w: options.size.w * 0.62, d: 0.12, x: 0.2, z: 0, ry: 0.42 },
    ];
    crackSpecs.forEach((c, i) => {
      const bar = MeshBuilder.CreateBox(
        `${options.name}_crack_${i}`,
        { width: c.w, height: 0.035, depth: c.d },
        scene,
      );
      bar.parent = this.mesh;
      bar.position.set(c.x, this.halfH + 0.016, c.z);
      bar.rotation.y = c.ry;
      bar.material = this.stripeMat;
      bar.isPickable = false;
    });

    // Subtle perimeter amber warning trim
    const trim = MeshBuilder.CreateBox(
      `${options.name}_rim`,
      { width: options.size.w + 0.06, height: 0.08, depth: options.size.d + 0.06 },
      scene,
    );
    trim.parent = this.mesh;
    trim.position.set(0, this.halfH - 0.04, 0);
    trim.material = this.stripeMat;
    trim.isPickable = false;

    // Pooled tumbling debris cubes released during warning shake / collapse
    for (let i = 0; i < 6; i++) {
      const cube = MeshBuilder.CreateBox(
        `${options.name}_debris_${i}`,
        { size: 0.24 + (i % 3) * 0.08 },
        scene,
      );
      cube.material = this.debrisMat;
      cube.isPickable = false;
      cube.receiveShadows = false;
      cube.setEnabled(false);
      const angle = (i / 6) * Math.PI * 2;
      this.debris.push({
        mesh: cube,
        active: false,
        vx: Math.cos(angle) * (0.9 + (i % 2) * 0.5),
        vy: -0.6 - (i % 3) * 0.4,
        vz: Math.sin(angle) * (0.8 + (i % 2) * 0.4),
        rx: (i % 2 === 0 ? 1 : -1) * 5.5,
        ry: 4.2 + i * 0.5,
        startOffsetX: Math.cos(angle) * (this.halfW * 0.72),
        startOffsetZ: Math.sin(angle) * (this.halfD * 0.72),
        triggerAt: i * 0.09,
      });
    }

    this.shape = new PhysicsShapeBox(
      Vector3.Zero(),
      Quaternion.Identity(),
      new Vector3(options.size.w, options.size.h, options.size.d),
      scene,
    );
    this.body = new PhysicsBody(this.mesh, PhysicsMotionType.ANIMATED, false, scene);
    this.body.shape = this.shape;
    this.body.disablePreStep = false;
    this.syncTransform(this.restPos);
  }

  public getPhase(): CrumblingPhase {
    return this.phase;
  }

  public isActive(): boolean {
    return this.phase === 'warning' || this.phase === 'falling';
  }

  public step(
    dt: number,
    playerCenter: Vector3,
    playerHalfHeight: number,
    playerRadius: number,
    playerGrounded: boolean,
    worldUp: Vector3,
  ): void {
    if (this.phase === 'idle') {
      if (
        playerGrounded &&
        worldUp.y > 0.75 &&
        this.isPlayerStandingOn(playerCenter, playerHalfHeight, playerRadius)
      ) {
        this.phase = 'warning';
        this.timer = 0;
        this.onCrack?.();
      }
      return;
    }

    this.timer += dt;

    if (this.phase === 'warning') {
      const p = Math.min(1, this.timer / this.warningSeconds);
      const pulse = 0.5 + 0.5 * Math.sin(this.timer * (24 + p * 28));
      const shake =
        Math.sin(this.timer * 68) * MELTDOWN_CONFIG.crumbling.shakeAmplitude * (0.65 + 1.15 * p);
      const shakeZ =
        Math.cos(this.timer * 57) * MELTDOWN_CONFIG.crumbling.shakeAmplitude * (0.35 + 0.65 * p);

      this.currentPos.set(this.restPos.x + shake, this.restPos.y, this.restPos.z + shakeZ);
      this.syncTransform(this.currentPos);

      this.deckMat.diffuseColor.set(0.28 + p * 0.22, 0.1, 0.1);
      this.deckMat.emissiveColor.set((0.4 + p * 0.45) * pulse, 0.06 * pulse, 0.03);
      this.stripeMat.emissiveColor.set(1.0 * (0.55 + 0.45 * pulse), 0.12 * pulse, 0.06);

      this.stepDebris(dt, this.timer, false);

      if (this.timer >= this.warningSeconds) {
        this.phase = 'falling';
        this.timer = 0;
      }
      return;
    }

    if (this.phase === 'falling') {
      const drop = 0.5 * MELTDOWN_CONFIG.crumbling.fallSpeed * this.timer * this.timer * 2.2;
      this.currentPos.set(this.restPos.x, this.restPos.y - drop, this.restPos.z);
      this.syncTransform(this.currentPos);
      this.stepDebris(dt, this.warningSeconds + this.timer, true);

      if (this.timer >= this.fallSeconds) {
        this.phase = 'hidden';
        this.timer = 0;
        this.mesh.setEnabled(false);
        this.body.setTargetTransform(this.hiddenPos, this.identityQuat);
        this.body.setLinearVelocity(Vector3.ZeroReadOnly);
        this.body.setAngularVelocity(Vector3.ZeroReadOnly);
      }
      return;
    }

    if (this.phase === 'hidden') {
      this.stepDebris(dt, this.warningSeconds + this.fallSeconds + this.timer, true);
      if (this.timer >= this.respawnSeconds) {
        this.reset();
      }
    }
  }

  private stepDebris(dt: number, elapsedSinceCrack: number, releaseAll: boolean): void {
    for (const d of this.debris) {
      if (!d.active && (releaseAll || elapsedSinceCrack >= d.triggerAt)) {
        d.active = true;
        d.mesh.position.set(
          this.restPos.x + d.startOffsetX,
          this.restPos.y - this.halfH + 0.1,
          this.restPos.z + d.startOffsetZ,
        );
        d.mesh.rotation.set(0, 0, 0);
        d.mesh.setEnabled(true);
      }
      if (!d.active) continue;
      d.vy -= 18 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y += d.vy * dt;
      d.mesh.position.z += d.vz * dt;
      d.mesh.rotation.x += d.rx * dt;
      d.mesh.rotation.y += d.ry * dt;
      if (d.mesh.position.y < -12) {
        d.mesh.setEnabled(false);
      }
    }
  }

  private isPlayerStandingOn(
    playerCenter: Vector3,
    playerHalfHeight: number,
    playerRadius: number,
  ): boolean {
    const footY = playerCenter.y - playerHalfHeight;
    const topY = this.restPos.y + this.halfH;
    if (footY < topY - 0.3 || footY > topY + 0.35) {
      return false;
    }
    const dx = Math.abs(playerCenter.x - this.restPos.x);
    const dz = Math.abs(playerCenter.z - this.restPos.z);
    return dx <= this.halfW + playerRadius * 0.4 && dz <= this.halfD + playerRadius * 0.4;
  }

  private syncTransform(pos: Vector3): void {
    this.mesh.position.copyFrom(pos);
    if (this.mesh.rotationQuaternion) {
      this.mesh.rotationQuaternion.copyFrom(this.identityQuat);
    }
    this.body.setTargetTransform(pos, this.identityQuat);
    this.body.setLinearVelocity(Vector3.ZeroReadOnly);
    this.body.setAngularVelocity(Vector3.ZeroReadOnly);
  }

  public reset(): void {
    this.phase = 'idle';
    this.timer = 0;
    this.currentPos.copyFrom(this.restPos);
    this.mesh.setEnabled(true);
    this.deckMat.diffuseColor.set(0.11, 0.14, 0.2);
    this.deckMat.emissiveColor.set(0.02, 0.03, 0.05);
    this.stripeMat.diffuseColor.set(1.0, 0.24, 0.18);
    this.stripeMat.emissiveColor.set(0.55, 0.08, 0.04);
    for (const d of this.debris) {
      d.active = false;
      d.vy = -0.6;
      d.mesh.setEnabled(false);
    }
    this.syncTransform(this.restPos);
  }

  public dispose(): void {
    this.body.dispose();
    this.shape.dispose();
    for (const d of this.debris) {
      d.mesh.dispose();
    }
    this.debris.length = 0;
    this.mesh.dispose(false, true);
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
