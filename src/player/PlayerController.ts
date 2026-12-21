import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { M1_CONFIG } from '../core/config';
import type { InputSnapshot, SupportKind, WorldBounds } from '../core/types';
import type { ICharacterController } from './ICharacterController';
import { buildSHIFTlingModel, type SHIFTlingModelResult } from './SHIFTlingModel';

const PLAYER_TRAIL_SEGMENTS = 14;
const PLAYER_TRAIL_INTERVAL = 0.032;

interface LandingSpark {
  mesh: AbstractMesh;
  vel: Vector3;
  age: number;
  life: number;
  active: boolean;
}

export interface PlayerStepResult {
  fellOut: boolean;
  landed: boolean;
  jumped: boolean;
  landingIntensity: number;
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
  private lastLandingIntensity = 0;
  private polarityBlend = 0;
  private visualLeanPitch = 0;
  private visualBankRoll = 0;
  private visualTuckAmount = 0;
  private stridePhase = 0;
  private trailSpawnTimer = 0;
  private trailActive = false;
  private currentSpeed = 0;
  private currentVerticalSpeed = 0;
  private hasMoveIntent = false;
  private pendingCarryJumpVel = new Vector3();
  private pendingExternalPushVel = new Vector3();

  private readonly model: SHIFTlingModelResult;
  private readonly trailMat: StandardMaterial;
  private readonly trailRibbon: Mesh;
  private readonly trailPoints: Vector3[] = [];
  private readonly trailUps: Vector3[] = [];
  private readonly trailLeft: Vector3[] = [];
  private readonly trailRight: Vector3[] = [];
  private readonly sparkPool: LandingSpark[] = [];
  private readonly sparkMat: StandardMaterial;
  private readonly contactRing: AbstractMesh;
  private readonly contactRingMat: StandardMaterial;
  private readonly materials: StandardMaterial[] = [];
  private readonly trailCyan = new Color3(0.14, 0.92, 1.0);
  private readonly trailCoral = new Color3(1.0, 0.36, 0.25);
  private readonly tmpTrailColor = new Color3(0.14, 0.92, 1.0);
  private readonly tmpTrailDir = new Vector3();
  private readonly tmpTrailSide = new Vector3();
  private readonly tmpSparkTangentA = new Vector3();
  private readonly tmpSparkTangentB = new Vector3();
  private readonly tmpSparkLook = new Vector3();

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

    // Single shared-material tapered ribbon trail (1 draw call, zero per-frame allocations)
    this.trailMat = new StandardMaterial('shiftling_trail_shared_mat', scene);
    this.trailMat.emissiveColor = this.trailCyan.clone();
    this.trailMat.diffuseColor = this.trailCyan.clone();
    this.trailMat.disableLighting = true;
    this.trailMat.backFaceCulling = false;
    this.trailMat.alpha = 0.44;
    this.materials.push(this.trailMat);

    for (let i = 0; i < PLAYER_TRAIL_SEGMENTS; i++) {
      this.trailPoints.push(this.spawnPosition.clone());
      this.trailUps.push(new Vector3(0, 1, 0));
      this.trailLeft.push(new Vector3(this.spawnPosition.x - 0.18, this.spawnPosition.y, this.spawnPosition.z));
      this.trailRight.push(new Vector3(this.spawnPosition.x + 0.18, this.spawnPosition.y, this.spawnPosition.z));
    }

    this.trailRibbon = MeshBuilder.CreateRibbon(
      'shiftling_trail_ribbon',
      {
        pathArray: [this.trailLeft, this.trailRight],
        updatable: true,
        sideOrientation: Mesh.DOUBLESIDE,
      },
      scene,
    );
    this.trailRibbon.material = this.trailMat;
    this.trailRibbon.isPickable = false;
    this.trailRibbon.receiveShadows = false;
    this.trailRibbon.setEnabled(false);

    // Lightweight pooled landing sparks sharing a single emissive material
    this.sparkMat = new StandardMaterial('shiftling_landing_spark_mat', scene);
    this.sparkMat.emissiveColor = this.trailCyan.clone();
    this.sparkMat.diffuseColor = this.trailCyan.clone();
    this.sparkMat.disableLighting = true;
    this.sparkMat.alpha = 0.9;
    this.materials.push(this.sparkMat);

    for (let i = 0; i < 12; i++) {
      const mesh = MeshBuilder.CreateBox(
        `shiftling_spark_${i}`,
        { width: 0.09, height: 0.09, depth: 0.22 },
        scene,
      );
      mesh.material = this.sparkMat;
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      mesh.setEnabled(false);
      this.sparkPool.push({ mesh, vel: new Vector3(), age: 0, life: 0.28, active: false });
    }

    // Lightweight grounded contact ring (single shared material; hides cleanly over gaps/air)
    this.contactRingMat = new StandardMaterial('shiftling_contact_ring_mat', scene);
    this.contactRingMat.emissiveColor = this.trailCyan.clone();
    this.contactRingMat.diffuseColor = this.trailCyan.clone();
    this.contactRingMat.disableLighting = true;
    this.contactRingMat.backFaceCulling = false;
    this.contactRingMat.alpha = 0.78;
    this.materials.push(this.contactRingMat);

    this.contactRing = MeshBuilder.CreateTorus(
      'shiftling_contact_ring',
      { diameter: 1.06, thickness: 0.085, tessellation: 24 },
      scene,
    );
    this.contactRing.parent = this.rootNode;
    this.contactRing.position.set(0, -(this.controller.capsuleHeight * 0.5) + 0.045, 0);
    this.contactRing.scaling.set(1, 0.12, 1);
    this.contactRing.material = this.contactRingMat;
    this.contactRing.isPickable = false;
    this.contactRing.receiveShadows = false;
    this.contactRing.setEnabled(false);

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
    speedMultiplier = 1,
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
    // Capture vertical impact speed BEFORE ground clamping and integrate() zero it.
    this.controller.getVelocity(this.tmpVel);
    let upSpeed = Vector3.Dot(this.tmpVel, this.currentUp);
    const impactDownSpeed = landed ? Math.max(0, -upSpeed) : 0;
    const landingIntensity = landed
      ? Math.min(1, Math.max(0, (impactDownSpeed - 1.5) / 13.5))
      : 0;
    this.tmpPlanarVel.set(
      this.tmpVel.x - this.currentUp.x * upSpeed,
      this.tmpVel.y - this.currentUp.y * upSpeed,
      this.tmpVel.z - this.currentUp.z * upSpeed,
    );

    if (this.hasMoveIntent) {
      this.tmpTargetPlanarVel
        .copyFrom(this.tmpDesiredDir)
        .scaleInPlace(cfg.maxRunSpeed * speedMultiplier * inputMag);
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

    if (landed && impactDownSpeed > 1.5) {
      this.lastLandingIntensity = landingIntensity;
      this.squashTimer = cfg.landingSquashDuration;
      this.stretchTimer = 0;
      this.spawnLandingSparks(landingIntensity);
    } else if (this.squashTimer > 0) {
      this.squashTimer = Math.max(0, this.squashTimer - dt);
    }

    // Smooth visor polarity blend (0 = Electric Cyan normal -Y, 1 = Solar Coral flipped +X)
    const targetPolarity = this.currentUp.y < 0.35 ? 1 : 0;
    const blendT = 1 - Math.exp(-10 * dt);
    this.polarityBlend += (targetPolarity - this.polarityBlend) * blendT;
    this.model.setGravityPolarity(this.polarityBlend);

    // Subtle sprint lean, strafe bank, air/flip tuck, and light stride swing
    const poseSpeedRatio = Math.min(1.25, this.currentSpeed / cfg.maxRunSpeed);
    const isFlipping = Math.abs(this.polarityBlend - targetPolarity) > 0.08;
    if (poseSpeedRatio > 0.08 && grounded) {
      this.stridePhase += dt * (4.5 + poseSpeedRatio * 9.5);
    } else if (!grounded) {
      this.stridePhase += dt * 3.0;
    }
    const targetPitch = grounded
      ? poseSpeedRatio * 0.24
      : 0.16 + Math.min(0.22, Math.abs(postUpSpeed) * 0.018) + (isFlipping ? 0.18 : 0);
    const targetBank = -input.moveX * 0.24 * (0.45 + 0.55 * poseSpeedRatio);
    const targetTuck = !grounded || isFlipping ? (isFlipping ? 1 : 0.55) : 0;
    const poseLerp = 1 - Math.exp(-11 * dt);
    this.visualLeanPitch += (targetPitch - this.visualLeanPitch) * poseLerp;
    this.visualBankRoll += (targetBank - this.visualBankRoll) * poseLerp;
    this.visualTuckAmount += (targetTuck - this.visualTuckAmount) * poseLerp;
    this.model.updatePose(this.stridePhase, poseSpeedRatio, !grounded || isFlipping);

    // Toggle grounded contact ring so solid decks vs. open gaps read instantaneously
    this.contactRing.setEnabled(grounded);
    if (grounded) {
      Color3.LerpToRef(this.trailCyan, this.trailCoral, this.polarityBlend, this.tmpTrailColor);
      this.contactRingMat.emissiveColor.copyFrom(this.tmpTrailColor);
      this.contactRingMat.diffuseColor.copyFrom(this.tmpTrailColor);
    }

    this.syncVisualPosition();
    this.updateMotionTrail(dt, grounded);
    this.updateLandingSparks(dt);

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

    return { fellOut, landed, jumped, landingIntensity };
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

    this.visualPivot.rotation.set(
      this.visualLeanPitch + this.visualTuckAmount * 0.14,
      0,
      this.visualBankRoll,
    );

    const tuckScale = 1 - this.visualTuckAmount * 0.08;
    if (this.squashTimer > 0) {
      const phase = this.squashTimer / M1_CONFIG.player.landingSquashDuration;
      const intensityScale = 0.45 + 1.2 * this.lastLandingIntensity;
      const s = Math.sin(phase * Math.PI) * M1_CONFIG.player.landingSquashAmount * intensityScale;
      const scaleY = (1 - s) * tuckScale;
      const scaleXZ = (1 + s * 0.58) * (1 + this.visualTuckAmount * 0.04);
      this.visualPivot.scaling.set(scaleXZ, scaleY, scaleXZ);
      this.visualPivot.position.y = -(this.controller.capsuleHeight * 0.5) * s;
    } else if (this.stretchTimer > 0) {
      const phase = this.stretchTimer / 0.17;
      const s = Math.sin(phase * Math.PI) * 0.22;
      const scaleY = (1 + s) * tuckScale;
      const scaleXZ = (1 - s * 0.42) * (1 + this.visualTuckAmount * 0.04);
      this.visualPivot.scaling.set(scaleXZ, scaleY, scaleXZ);
      this.visualPivot.position.y = (this.controller.capsuleHeight * 0.5) * s * 0.25;
    } else {
      this.visualPivot.scaling.set(
        1 + this.visualTuckAmount * 0.04,
        tuckScale,
        1 + this.visualTuckAmount * 0.04,
      );
      this.visualPivot.position.y = 0;
    }
  }

  private updateMotionTrail(dt: number, grounded: boolean): void {
    const movingFast = this.currentSpeed > 2.4 || !grounded || Math.abs(this.currentVerticalSpeed) > 2.0;
    this.trailSpawnTimer += dt;
    const shifted = this.trailSpawnTimer >= PLAYER_TRAIL_INTERVAL;
    if (shifted) {
      this.trailSpawnTimer = 0;
      for (let i = PLAYER_TRAIL_SEGMENTS - 1; i > 0; i--) {
        this.trailPoints[i].copyFrom(this.trailPoints[i - 1]);
        this.trailUps[i].copyFrom(this.trailUps[i - 1]);
      }
    }

    const headX = this.rootNode.position.x - this.currentUp.x * 0.14;
    const headY = this.rootNode.position.y - this.currentUp.y * 0.14;
    const headZ = this.rootNode.position.z - this.currentUp.z * 0.14;
    this.trailPoints[0].set(headX, headY, headZ);
    this.trailUps[0].copyFrom(this.currentUp);

    const tail = this.trailPoints[PLAYER_TRAIL_SEGMENTS - 1];
    const spanSq =
      (headX - tail.x) * (headX - tail.x) +
      (headY - tail.y) * (headY - tail.y) +
      (headZ - tail.z) * (headZ - tail.z);
    if (!movingFast && spanSq < 0.06) {
      if (this.trailActive) {
        this.trailActive = false;
        this.trailRibbon.setEnabled(false);
      }
      return;
    }

    Color3.LerpToRef(this.trailCyan, this.trailCoral, this.polarityBlend, this.tmpTrailColor);
    this.trailMat.emissiveColor.copyFrom(this.tmpTrailColor);
    this.trailMat.diffuseColor.copyFrom(this.tmpTrailColor);
    const targetAlpha = movingFast ? Math.min(0.52, 0.24 + (this.currentSpeed / M1_CONFIG.player.maxRunSpeed) * 0.26) : 0.18;
    this.trailMat.alpha = targetAlpha;

    // Throttle vertex buffer rebuilds to sample intervals (~31Hz max) to prevent low-end GPU stutter
    if (!shifted && this.trailActive) {
      return;
    }

    for (let i = 0; i < PLAYER_TRAIL_SEGMENTS; i++) {
      const p = this.trailPoints[i];
      const next = this.trailPoints[Math.min(PLAYER_TRAIL_SEGMENTS - 1, i + 1)];
      const prev = this.trailPoints[Math.max(0, i - 1)];
      this.tmpTrailDir.set(prev.x - next.x, prev.y - next.y, prev.z - next.z);
      if (this.tmpTrailDir.lengthSquared() < 1e-6) {
        this.tmpTrailDir.set(0, 0, 1);
      } else {
        this.tmpTrailDir.normalize();
      }
      Vector3.CrossToRef(this.trailUps[i], this.tmpTrailDir, this.tmpTrailSide);
      if (this.tmpTrailSide.lengthSquared() < 1e-6) {
        this.tmpTrailSide.set(1, 0, 0);
      } else {
        this.tmpTrailSide.normalize();
      }
      const taper = 1 - i / (PLAYER_TRAIL_SEGMENTS - 1);
      const halfWidth = 0.03 + 0.25 * taper * taper;
      this.trailLeft[i].set(
        p.x - this.tmpTrailSide.x * halfWidth,
        p.y - this.tmpTrailSide.y * halfWidth,
        p.z - this.tmpTrailSide.z * halfWidth,
      );
      this.trailRight[i].set(
        p.x + this.tmpTrailSide.x * halfWidth,
        p.y + this.tmpTrailSide.y * halfWidth,
        p.z + this.tmpTrailSide.z * halfWidth,
      );
    }

    MeshBuilder.CreateRibbon('shiftling_trail_ribbon', {
      pathArray: [this.trailLeft, this.trailRight],
      instance: this.trailRibbon,
      sideOrientation: Mesh.DOUBLESIDE,
    });
    if (!this.trailActive) {
      this.trailActive = true;
      this.trailRibbon.setEnabled(true);
    }
  }

  private spawnLandingSparks(intensity: number): void {
    const count = Math.min(this.sparkPool.length, Math.round(4 + 8 * intensity));
    if (count <= 0) return;

    Color3.LerpToRef(this.trailCyan, this.trailCoral, this.polarityBlend, this.tmpTrailColor);
    this.sparkMat.emissiveColor.copyFrom(this.tmpTrailColor);
    this.sparkMat.diffuseColor.copyFrom(this.tmpTrailColor);

    // Build tangent basis perpendicular to currentUp
    if (Math.abs(this.currentUp.z) < 0.85) {
      this.tmpSparkTangentA.set(0, 0, 1);
    } else {
      this.tmpSparkTangentA.set(1, 0, 0);
    }
    const dotUp = Vector3.Dot(this.tmpSparkTangentA, this.currentUp);
    this.tmpSparkTangentA.set(
      this.tmpSparkTangentA.x - this.currentUp.x * dotUp,
      this.tmpSparkTangentA.y - this.currentUp.y * dotUp,
      this.tmpSparkTangentA.z - this.currentUp.z * dotUp,
    );
    this.tmpSparkTangentA.normalize();
    Vector3.CrossToRef(this.currentUp, this.tmpSparkTangentA, this.tmpSparkTangentB);
    this.tmpSparkTangentB.normalize();

    const footOffset = this.controller.capsuleHeight * 0.5 - 0.08;
    const baseSpeed = 2.6 + 4.4 * intensity;
    const liftSpeed = 1.6 + 2.8 * intensity;

    for (let i = 0; i < count; i++) {
      const spark = this.sparkPool[i];
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const speed = baseSpeed * (0.7 + Math.random() * 0.55);

      const dirX = this.tmpSparkTangentA.x * cosA + this.tmpSparkTangentB.x * sinA;
      const dirY = this.tmpSparkTangentA.y * cosA + this.tmpSparkTangentB.y * sinA;
      const dirZ = this.tmpSparkTangentA.z * cosA + this.tmpSparkTangentB.z * sinA;

      spark.mesh.position.set(
        this.rootNode.position.x - this.currentUp.x * footOffset + dirX * 0.2,
        this.rootNode.position.y - this.currentUp.y * footOffset + dirY * 0.2,
        this.rootNode.position.z - this.currentUp.z * footOffset + dirZ * 0.2,
      );
      spark.vel.set(
        dirX * speed + this.currentUp.x * liftSpeed * (0.7 + Math.random() * 0.6),
        dirY * speed + this.currentUp.y * liftSpeed * (0.7 + Math.random() * 0.6),
        dirZ * speed + this.currentUp.z * liftSpeed * (0.7 + Math.random() * 0.6),
      );
      spark.age = 0;
      spark.life = 0.2 + 0.16 * intensity;
      spark.active = true;
      spark.mesh.scaling.set(1, 1, 1 + intensity * 0.8);
      this.tmpSparkLook.set(
        spark.mesh.position.x + spark.vel.x,
        spark.mesh.position.y + spark.vel.y,
        spark.mesh.position.z + spark.vel.z,
      );
      spark.mesh.lookAt(this.tmpSparkLook);
      spark.mesh.setEnabled(true);
    }
  }

  private updateLandingSparks(dt: number): void {
    for (const spark of this.sparkPool) {
      if (!spark.active) continue;
      spark.age += dt;
      if (spark.age >= spark.life) {
        spark.active = false;
        spark.mesh.setEnabled(false);
        continue;
      }
      // Pull sparks gently back toward the active floor direction
      spark.vel.x += this.currentGravityDir.x * 11 * dt;
      spark.vel.y += this.currentGravityDir.y * 11 * dt;
      spark.vel.z += this.currentGravityDir.z * 11 * dt;
      spark.mesh.position.x += spark.vel.x * dt;
      spark.mesh.position.y += spark.vel.y * dt;
      spark.mesh.position.z += spark.vel.z * dt;
      const u = 1 - spark.age / spark.life;
      spark.mesh.scaling.set(u, u, u * 1.4);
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
    this.lastLandingIntensity = 0;
    this.polarityBlend = 0;
    this.visualLeanPitch = 0;
    this.visualBankRoll = 0;
    this.visualTuckAmount = 0;
    this.stridePhase = 0;
    this.visualPivot.rotation.set(0, 0, 0);
    this.model.setGravityPolarity(0);
    this.model.updatePose(0, 0, false);
    this.contactRing.setEnabled(false);
    this.trailSpawnTimer = 0;
    this.trailActive = false;
    this.trailRibbon.setEnabled(false);
    for (let i = 0; i < PLAYER_TRAIL_SEGMENTS; i++) {
      this.trailPoints[i].copyFrom(this.spawnPosition);
      this.trailUps[i].set(0, 1, 0);
    }
    for (const spark of this.sparkPool) {
      spark.active = false;
      spark.age = 0;
      spark.mesh.setEnabled(false);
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
    this.trailRibbon.dispose();
    for (const spark of this.sparkPool) {
      spark.mesh.dispose();
    }
    this.sparkPool.length = 0;
    this.rootNode.dispose(false, true);
    for (const mat of this.materials) {
      mat.dispose();
    }
  }
}
