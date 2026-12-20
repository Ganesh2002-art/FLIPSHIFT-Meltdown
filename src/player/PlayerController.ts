import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { M1_CONFIG } from '../core/config';
import type { InputSnapshot, SupportKind, WorldBounds } from '../core/types';
import type { ICharacterController } from './ICharacterController';
import { buildSHIFTlingModel, type SHIFTlingModelResult } from './SHIFTlingModel';

interface TrailDot {
  mesh: AbstractMesh;
  mat: StandardMaterial;
  age: number;
  life: number;
  active: boolean;
}

export interface PlayerStepResult {
  fellOut: boolean;
  landed: boolean;
  jumped: boolean;
}

/**
 * Gravity-agnostic platformer movement & visual capsule wrapper layered over ICharacterController.
 * Supports arbitrary unit worldUp vectors (M2 tests -Y -> +X smoothly via shortest-arc quaternion).
 */
export class PlayerController {
  public readonly rootNode: TransformNode;
  private readonly visualPivot: TransformNode;
  private readonly controller: ICharacterController;
  private readonly spawnPosition: Vector3;
  private readonly jumpSpeed: number;

  private readonly tmpPos = new Vector3();
  private readonly tmpVel = new Vector3();
  private readonly tmpPlanarVel = new Vector3();
  private readonly tmpTargetPlanarVel = new Vector3();
  private readonly tmpDelta = new Vector3();
  private readonly tmpDesiredDir = new Vector3();
  private readonly tmpRight = new Vector3();
  private readonly tmpForward = new Vector3();
  private readonly tmpMoveWorldDir = new Vector3(0, 0, 1);

  private readonly currentUp = new Vector3(0, 1, 0);
  private readonly currentGravityDir = new Vector3(0, -1, 0);
  private readonly baseUp = new Vector3(0, 1, 0);
  private readonly tmpUpQuat = Quaternion.Identity();
  private readonly tmpYawQuat = Quaternion.Identity();
  private readonly tmpVisualQuat = Quaternion.Identity();

  private facingYaw = 0;
  private lastSupportState: SupportKind = 'airborne';
  private wasGrounded = false;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private squashTimer = 0;
  private stretchTimer = 0;
  private polarityBlend = 0;
  private trailSpawnTimer = 0;
  private trailCursor = 0;
  private currentSpeed = 0;
  private currentVerticalSpeed = 0;
  private hasMoveIntent = false;
  private pendingCarryJumpVel = new Vector3();
  private pendingExternalPushVel = new Vector3();

  private readonly model: SHIFTlingModelResult;
  private readonly trailPool: TrailDot[] = [];
  private readonly materials: StandardMaterial[] = [];
  private readonly trailCyan = new Color3(0.14, 0.92, 1.0);
  private readonly trailCoral = new Color3(1.0, 0.36, 0.25);
  private readonly tmpTrailColor = new Color3(0.14, 0.92, 1.0);

  constructor(scene: Scene, controller: ICharacterController) {
    this.controller = controller;
    const { spawnPosition, jumpHeight } = M1_CONFIG.player;
    this.spawnPosition = new Vector3(spawnPosition.x, spawnPosition.y, spawnPosition.z);
    this.jumpSpeed = Math.sqrt(2 * M1_CONFIG.physics.gravityMagnitude * jumpHeight);

    this.rootNode = new TransformNode('player_root', scene);
    this.rootNode.position.copyFrom(this.spawnPosition);
    this.rootNode.rotationQuaternion = Quaternion.Identity();

    this.visualPivot = new TransformNode('player_visual_pivot', scene);
    this.visualPivot.parent = this.rootNode;

    this.model = buildSHIFTlingModel(scene, this.visualPivot);
    this.materials.push(...this.model.materials);

    // Lightweight pooled motion trail (12 fading glowing orbs, zero per-frame allocations)
    for (let i = 0; i < 12; i++) {
      const mat = new StandardMaterial(`shiftling_trail_mat_${i}`, scene);
      mat.emissiveColor = new Color3(0.14, 0.92, 1.0);
      mat.diffuseColor = new Color3(0.14, 0.92, 1.0);
      mat.disableLighting = true;
      mat.alpha = 0;
      const mesh = MeshBuilder.CreateSphere(
        `shiftling_trail_${i}`,
        { diameter: 0.44, segments: 6 },
        scene,
      );
      mesh.material = mat;
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      mesh.setEnabled(false);
      this.trailPool.push({ mesh, mat, age: 0, life: 0.36, active: false });
    }

    this.syncVisualPosition();
  }

  /**
   * Applies exact geometric carry displacement when grounded on a rotating platform.
   */
  public applyCarryDelta(deltaPos: Vector3, deltaYaw: number, pointVelocity: Vector3): void {
    this.controller.getPosition(this.tmpPos);
    this.tmpPos.addInPlace(deltaPos);
    this.controller.setPosition(this.tmpPos);
    this.facingYaw += deltaYaw;
    this.pendingCarryJumpVel.copyFrom(pointVelocity);
    this.syncVisualPosition();
  }

  public clearCarryVelocity(): void {
    this.pendingCarryJumpVel.set(0, 0, 0);
  }

  /**
   * Applies a clean outward/upward safety push if rotating geometry sweeps into the player.
   */
  public applyClearancePush(pushWorld: Vector3): void {
    this.controller.getPosition(this.tmpPos);
    this.tmpPos.addInPlace(pushWorld);
    this.controller.setPosition(this.tmpPos);
    this.syncVisualPosition();
  }

  /**
   * Queues a deterministic external velocity delta (e.g. scripted heat vent airflow).
   */
  public applyExternalPush(pushVelDelta: Vector3): void {
    this.pendingExternalPushVel.addInPlace(pushVelDelta);
  }

  public step(
    dt: number,
    input: InputSnapshot,
    cameraForwardWorld: Vector3,
    gravityVector: Vector3,
    worldUp: Vector3,
    forceCapsuleRebuild = false,
    bounds?: WorldBounds,
  ): PlayerStepResult {
    const cfg = M1_CONFIG.player;

    this.currentUp.copyFrom(worldUp).normalize();
    this.currentGravityDir.copyFrom(this.currentUp).scaleInPlace(-1);
    this.controller.setUpVector(this.currentUp, forceCapsuleRebuild);

    const support = this.controller.checkSupport(dt, this.currentGravityDir);
    this.lastSupportState = support.state;

    const grounded = support.state === 'grounded';
    const landed = grounded && !this.wasGrounded;
    this.wasGrounded = grounded;

    if (grounded) {
      this.coyoteTimer = cfg.coyoteTimeSeconds;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (input.jumpPressed) {
      this.jumpBufferTimer = cfg.jumpBufferSeconds;
    } else {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    // Build orthonormal movement basis tangent to current worldUp
    const camDotUp = Vector3.Dot(cameraForwardWorld, this.currentUp);
    this.tmpForward.set(
      cameraForwardWorld.x - this.currentUp.x * camDotUp,
      cameraForwardWorld.y - this.currentUp.y * camDotUp,
      cameraForwardWorld.z - this.currentUp.z * camDotUp,
    );
    if (this.tmpForward.lengthSquared() < 1e-5) {
      // Fallback orthogonal axis when camera looks straight along worldUp
      if (Math.abs(this.currentUp.z) < 0.9) {
        this.tmpForward.set(0, 0, 1);
      } else {
        this.tmpForward.set(1, 0, 0);
      }
      const fallbackDot = Vector3.Dot(this.tmpForward, this.currentUp);
      this.tmpForward.set(
        this.tmpForward.x - this.currentUp.x * fallbackDot,
        this.tmpForward.y - this.currentUp.y * fallbackDot,
        this.tmpForward.z - this.currentUp.z * fallbackDot,
      );
    }
    this.tmpForward.normalize();

    // Left-handed Babylon basis: Right = Up × Forward
    Vector3.CrossToRef(this.currentUp, this.tmpForward, this.tmpRight);
    this.tmpRight.normalize();

    this.tmpDesiredDir.set(
      this.tmpRight.x * input.moveX + this.tmpForward.x * input.moveY,
      this.tmpRight.y * input.moveX + this.tmpForward.y * input.moveY,
      this.tmpRight.z * input.moveX + this.tmpForward.z * input.moveY,
    );
    const inputMag = Math.min(1, this.tmpDesiredDir.length());
    this.hasMoveIntent = inputMag > 0.01;
    if (this.hasMoveIntent) {
      this.tmpDesiredDir.scaleInPlace(1 / Math.max(1e-6, this.tmpDesiredDir.length()));
      this.tmpMoveWorldDir.copyFrom(this.tmpDesiredDir);
    }

    // Decompose current world velocity into vertical (along worldUp) + planar tangent
    this.controller.getVelocity(this.tmpVel);
    let upSpeed = Vector3.Dot(this.tmpVel, this.currentUp);
    this.tmpPlanarVel.set(
      this.tmpVel.x - this.currentUp.x * upSpeed,
      this.tmpVel.y - this.currentUp.y * upSpeed,
      this.tmpVel.z - this.currentUp.z * upSpeed,
    );

    if (this.hasMoveIntent) {
      this.tmpTargetPlanarVel.copyFrom(this.tmpDesiredDir).scaleInPlace(cfg.maxRunSpeed * inputMag);
    } else {
      this.tmpTargetPlanarVel.set(0, 0, 0);
    }
    if (this.pendingExternalPushVel.lengthSquared() > 1e-8) {
      this.tmpTargetPlanarVel.addInPlace(this.pendingExternalPushVel);
      this.pendingExternalPushVel.set(0, 0, 0);
    }

    if (grounded) {
      const rate = this.hasMoveIntent ? cfg.groundAcceleration : cfg.groundDeceleration;
      const maxDelta = rate * dt;
      this.tmpDelta.copyFrom(this.tmpTargetPlanarVel).subtractInPlace(this.tmpPlanarVel);
      const dvLen = this.tmpDelta.length();
      if (dvLen <= maxDelta || dvLen < 1e-5) {
        this.tmpPlanarVel.copyFrom(this.tmpTargetPlanarVel);
      } else {
        this.tmpDelta.scaleInPlace(maxDelta / dvLen);
        this.tmpPlanarVel.addInPlace(this.tmpDelta);
      }
      if (upSpeed < 0) {
        upSpeed = -0.5;
      }
    } else {
      if (this.hasMoveIntent) {
        const maxDelta = cfg.airAcceleration * dt;
        this.tmpDelta.copyFrom(this.tmpTargetPlanarVel).subtractInPlace(this.tmpPlanarVel);
        const dvLen = this.tmpDelta.length();
        if (dvLen <= maxDelta || dvLen < 1e-5) {
          this.tmpPlanarVel.copyFrom(this.tmpTargetPlanarVel);
        } else {
          this.tmpDelta.scaleInPlace(maxDelta / dvLen);
          this.tmpPlanarVel.addInPlace(this.tmpDelta);
        }
      } else {
        const drag = Math.max(0, 1 - cfg.airDrag * dt);
        this.tmpPlanarVel.scaleInPlace(drag);
      }
    }

    // Jump execution along current worldUp (+ tangential momentum from rotating platform if jumping off)
    let jumped = false;
    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
      upSpeed = this.jumpSpeed;
      if (this.pendingCarryJumpVel.lengthSquared() > 1e-4) {
        this.tmpPlanarVel.addInPlace(this.pendingCarryJumpVel);
      }
      this.jumpBufferTimer = 0;
      this.coyoteTimer = 0;
      this.wasGrounded = false;
      jumped = true;
    }

    // Variable jump height along worldUp
    const gMag = gravityVector.length();
    if (!input.jumpHeld && upSpeed > this.jumpSpeed * 0.45 && !grounded) {
      upSpeed -= gMag * 0.75 * dt;
    }

    // Gravity acceleration along -worldUp (gravityVector)
    this.tmpVel.set(
      this.tmpPlanarVel.x + this.currentUp.x * upSpeed + gravityVector.x * dt,
      this.tmpPlanarVel.y + this.currentUp.y * upSpeed + gravityVector.y * dt,
      this.tmpPlanarVel.z + this.currentUp.z * upSpeed + gravityVector.z * dt,
    );

    this.controller.setVelocity(this.tmpVel);
    this.controller.integrate(dt, gravityVector);

    // Measure post-integration speeds in current up frame
    this.controller.getVelocity(this.tmpVel);
    const postUpSpeed = Vector3.Dot(this.tmpVel, this.currentUp);
    this.currentVerticalSpeed = postUpSpeed;
    const planarX = this.tmpVel.x - this.currentUp.x * postUpSpeed;
    const planarY = this.tmpVel.y - this.currentUp.y * postUpSpeed;
    const planarZ = this.tmpVel.z - this.currentUp.z * postUpSpeed;
    this.currentSpeed = Math.hypot(planarX, planarY, planarZ);

    // Compute facing yaw inside the frame aligned to currentUp
    if (this.hasMoveIntent) {
      Quaternion.FromUnitVectorsToRef(this.baseUp, this.currentUp, this.tmpUpQuat);
      const invUpQuat = Quaternion.Inverse(this.tmpUpQuat);
      const localDir = this.tmpDesiredDir.rotateByQuaternionToRef(invUpQuat, this.tmpDelta);
      const targetYaw = Math.atan2(localDir.x, localDir.z);
      let deltaYaw = targetYaw - this.facingYaw;
      while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
      while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
      const t = 1 - Math.exp(-cfg.turnSpeedRadians * dt);
      this.facingYaw += deltaYaw * t;
    }

    if (jumped) {
      this.stretchTimer = 0.17;
      this.squashTimer = 0;
    } else if (this.stretchTimer > 0) {
      this.stretchTimer = Math.max(0, this.stretchTimer - dt);
    }

    if (landed && this.currentVerticalSpeed < 2) {
      this.squashTimer = cfg.landingSquashDuration;
      this.stretchTimer = 0;
    } else if (this.squashTimer > 0) {
      this.squashTimer = Math.max(0, this.squashTimer - dt);
    }

    // Smooth visor polarity blend (0 = Electric Cyan normal -Y, 1 = Solar Coral flipped +X)
    const targetPolarity = this.currentUp.y < 0.35 ? 1 : 0;
    const blendT = 1 - Math.exp(-10 * dt);
    this.polarityBlend += (targetPolarity - this.polarityBlend) * blendT;
    this.model.setGravityPolarity(this.polarityBlend);

    this.syncVisualPosition();
    this.updateMotionTrail(dt, grounded);

    const p = this.rootNode.position;
    const fellOut = bounds
      ? p.y < bounds.minY ||
        p.y > bounds.maxY ||
        p.x < bounds.minX ||
        p.x > bounds.maxX ||
        p.z < bounds.minZ ||
        p.z > bounds.maxZ
      : p.y < cfg.fallOutY ||
        p.x > cfg.fallOutX ||
        Math.abs(p.z) > cfg.fallOutZ ||
        p.x < -cfg.fallOutX;

    return { fellOut, landed, jumped };
  }

  private syncVisualPosition(): void {
    this.controller.getPosition(this.tmpPos);
    this.rootNode.position.copyFrom(this.tmpPos);

    // Compose shortest-arc worldUp rotation with local yaw around up (zero gimbal lock)
    Quaternion.FromUnitVectorsToRef(this.baseUp, this.currentUp, this.tmpUpQuat);
    Quaternion.RotationAxisToRef(this.baseUp, this.facingYaw, this.tmpYawQuat);
    this.tmpUpQuat.multiplyToRef(this.tmpYawQuat, this.tmpVisualQuat);
    if (this.rootNode.rotationQuaternion) {
      this.rootNode.rotationQuaternion.copyFrom(this.tmpVisualQuat);
    }

    if (this.squashTimer > 0) {
      const phase = this.squashTimer / M1_CONFIG.player.landingSquashDuration;
      const s = Math.sin(phase * Math.PI) * M1_CONFIG.player.landingSquashAmount;
      const scaleY = 1 - s;
      const scaleXZ = 1 + s * 0.55;
      this.visualPivot.scaling.set(scaleXZ, scaleY, scaleXZ);
      this.visualPivot.position.y = -(this.controller.capsuleHeight * 0.5) * s;
    } else if (this.stretchTimer > 0) {
      const phase = this.stretchTimer / 0.17;
      const s = Math.sin(phase * Math.PI) * 0.22;
      const scaleY = 1 + s;
      const scaleXZ = 1 - s * 0.42;
      this.visualPivot.scaling.set(scaleXZ, scaleY, scaleXZ);
      this.visualPivot.position.y = (this.controller.capsuleHeight * 0.5) * s * 0.25;
    } else {
      this.visualPivot.scaling.set(1, 1, 1);
      this.visualPivot.position.y = 0;
    }
  }

  private updateMotionTrail(dt: number, grounded: boolean): void {
    const movingFast = this.currentSpeed > 3.2 || !grounded || Math.abs(this.currentVerticalSpeed) > 2.2;
    this.trailSpawnTimer += dt;
    if (movingFast && this.trailSpawnTimer >= 0.038) {
      this.trailSpawnTimer = 0;
      const dot = this.trailPool[this.trailCursor];
      this.trailCursor = (this.trailCursor + 1) % this.trailPool.length;
      dot.active = true;
      dot.age = 0;
      dot.life = 0.34;
      dot.mesh.position.set(
        this.rootNode.position.x,
        this.rootNode.position.y - this.currentUp.y * 0.12,
        this.rootNode.position.z,
      );
      Color3.LerpToRef(this.trailCyan, this.trailCoral, this.polarityBlend, this.tmpTrailColor);
      dot.mat.emissiveColor.copyFrom(this.tmpTrailColor);
      dot.mat.diffuseColor.copyFrom(this.tmpTrailColor);
      dot.mat.alpha = 0.45;
      dot.mesh.scaling.set(1, 1, 1);
      dot.mesh.setEnabled(true);
    }

    for (const dot of this.trailPool) {
      if (!dot.active) continue;
      dot.age += dt;
      if (dot.age >= dot.life) {
        dot.active = false;
        dot.mesh.setEnabled(false);
        continue;
      }
      const u = 1 - dot.age / dot.life;
      const sc = 0.25 + u * 0.85;
      dot.mesh.scaling.set(sc, sc, sc);
      dot.mat.alpha = u * u * 0.42;
    }
  }

  public getPosition(result: Vector3): Vector3 {
    result.copyFrom(this.rootNode.position);
    return result;
  }

  public getHalfHeight(): number {
    return this.controller.capsuleHeight * 0.5;
  }

  public getRadius(): number {
    return this.controller.capsuleRadius;
  }

  public getSpeed(): number {
    return this.currentSpeed;
  }

  public getVerticalSpeed(): number {
    return this.currentVerticalSpeed;
  }

  public getSupportState(): SupportKind {
    return this.lastSupportState;
  }

  public getWorldUp(result: Vector3): Vector3 {
    result.copyFrom(this.currentUp);
    return result;
  }

  public getVelocity(result: Vector3): Vector3 {
    return this.controller.getVelocity(result);
  }

  public isMoving(): boolean {
    return this.hasMoveIntent && this.currentSpeed > 0.4;
  }

  public getMoveWorldDirection(result: Vector3): Vector3 {
    result.copyFrom(this.tmpMoveWorldDir);
    return result;
  }

  public getShadowMeshes() {
    return this.visualPivot.getChildMeshes(false);
  }

  public reset(): void {
    this.controller.reset(this.spawnPosition);
    this.currentUp.set(0, 1, 0);
    this.currentGravityDir.set(0, -1, 0);
    this.facingYaw = 0;
    this.lastSupportState = 'airborne';
    this.wasGrounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.squashTimer = 0;
    this.stretchTimer = 0;
    this.polarityBlend = 0;
    this.model.setGravityPolarity(0);
    this.trailSpawnTimer = 0;
    for (const dot of this.trailPool) {
      dot.active = false;
      dot.age = 0;
      dot.mat.alpha = 0;
      dot.mesh.setEnabled(false);
    }
    this.currentSpeed = 0;
    this.currentVerticalSpeed = 0;
    this.hasMoveIntent = false;
    this.pendingCarryJumpVel.set(0, 0, 0);
    this.pendingExternalPushVel.set(0, 0, 0);
    this.tmpMoveWorldDir.set(0, 0, 1);
    this.syncVisualPosition();
  }

  public dispose(): void {
    this.controller.dispose();
    for (const dot of this.trailPool) {
      dot.mesh.dispose();
      dot.mat.dispose();
    }
    this.trailPool.length = 0;
    this.rootNode.dispose(false, true);
    for (const mat of this.materials) {
      mat.dispose();
    }
  }
}
