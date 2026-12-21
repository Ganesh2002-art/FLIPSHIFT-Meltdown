import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Ray } from '@babylonjs/core/Culling/ray';
import '@babylonjs/core/Culling/ray';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Scene } from '@babylonjs/core/scene';
import { M1_CONFIG } from '../core/config';
import type { InputSnapshot } from '../core/types';

/**
 * Smooth quaternion-based third-person follow camera supporting arbitrary worldUp vectors.
 * - During a gravity flip (-Y -> +X), camera basis rotates smoothly via quaternion SLERP
 *   around the shortest arc, preventing sudden spins and gimbal lock.
 * - No pointer lock required: drag mouse/canvas to orbit around the active up axis, wheel to zoom.
 * - Raycasts against arena geometry to pull forward instead of clipping behind walls.
 * - Adapts FOV on narrow portrait viewports so the player and landing surface stay framed.
 */
export class CameraController {
  public readonly camera: FreeCamera;
  private readonly scene: Scene;
  private readonly colliders: Set<AbstractMesh>;

  private yaw = 0;
  private pitch: number = M1_CONFIG.camera.defaultPitchRadians;
  private distance: number = M1_CONFIG.camera.defaultDistance;
  private targetDistance: number = M1_CONFIG.camera.defaultDistance;
  private timeSinceOrbit = 999;

  private readonly worldBaseUp = new Vector3(0, 1, 0);
  private readonly smoothedUpQuat = Quaternion.Identity();
  private readonly targetUpQuat = Quaternion.Identity();
  private readonly smoothedUp = new Vector3(0, 1, 0);

  private readonly smoothedTarget = new Vector3();
  private readonly smoothedPosition = new Vector3();
  private readonly desiredPosition = new Vector3();
  private readonly desiredTarget = new Vector3();
  private readonly localOffset = new Vector3();
  private readonly worldOffset = new Vector3();
  private readonly localForward = new Vector3();
  private readonly worldForward = new Vector3(0, 0, 1);
  private readonly rayDir = new Vector3();
  private readonly ray = new Ray(Vector3.Zero(), new Vector3(0, 0, 1), 10);
  private readonly tmpLocalMove = new Vector3();
  private readonly invUpQuat = Quaternion.Identity();

  private initialized = false;
  private readonly baseFov = M1_CONFIG.camera.fovRadians;
  private currentBaseFov: number = M1_CONFIG.camera.fovRadians;
  private fovPunch = 0;
  private speedFovOffset = 0;
  private strafeRoll = 0;
  private shakeTimer = 0;
  private shakeDuration = 0.36;
  private shakeAmplitude = 0;
  private shakeElapsed = 0;
  private readonly tmpShakeOffset = new Vector3();
  private readonly tmpShakeTarget = new Vector3();
  private readonly tmpCamRight = new Vector3();
  private readonly tmpRolledUp = new Vector3(0, 1, 0);

  constructor(scene: Scene, colliders: AbstractMesh[]) {
    this.scene = scene;
    this.colliders = new Set(colliders);

    this.camera = new FreeCamera('third_person_camera', new Vector3(0, 4, -8), scene);
    this.camera.minZ = 0.2;
    this.camera.maxZ = 320;
    this.camera.fov = this.baseFov;
    this.camera.rotationQuaternion = Quaternion.Identity();
    this.camera.setTarget(new Vector3(0, 1.5, 0));
    this.camera.inputs.clear();
  }

  public setColliders(meshes: AbstractMesh[]): void {
    this.colliders.clear();
    for (const m of meshes) {
      this.colliders.add(m);
    }
  }

  public handleViewportChange(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const aspect = width / height;
    if (aspect < 0.9) {
      const portraitBoost = Math.min(0.32, (0.9 - aspect) * 0.65);
      this.currentBaseFov = this.baseFov + portraitBoost;
    } else {
      this.currentBaseFov = this.baseFov;
    }
    this.camera.fov = this.currentBaseFov + this.fovPunch;
  }

  public triggerFlipJuice(): void {
    this.fovPunch = 0.14;
    this.shakeDuration = 0.32;
    this.shakeTimer = 0.32;
    this.shakeAmplitude = 0.2;
    this.shakeElapsed = 0;
  }

  public triggerLandingShake(intensity: number): void {
    const clamped = Math.max(0, Math.min(1, intensity));
    if (clamped < 0.08) return;
    const amp = 0.04 + 0.15 * clamped;
    const currentRemainingAmp =
      this.shakeTimer > 0
        ? this.shakeAmplitude * Math.pow(this.shakeTimer / Math.max(0.01, this.shakeDuration), 2)
        : 0;
    if (amp >= currentRemainingAmp) {
      this.shakeDuration = 0.14 + 0.12 * clamped;
      this.shakeTimer = this.shakeDuration;
      this.shakeAmplitude = amp;
      this.shakeElapsed = 0;
    }
  }

  public update(
    dt: number,
    playerPosition: Vector3,
    playerMoveDir: Vector3,
    playerIsMoving: boolean,
    input: InputSnapshot,
    worldUpQuat: Quaternion,
    freezeAutoAlign = false,
    playerSpeed = 0,
  ): void {
    const cfg = M1_CONFIG.camera;

    // 1. Smoothly blend camera frame quaternion toward the active worldUp quaternion (zero gimbal lock)
    this.targetUpQuat.copyFrom(worldUpQuat).normalize();
    if (!this.initialized) {
      this.smoothedUpQuat.copyFrom(this.targetUpQuat);
    } else {
      const upT = 1 - Math.exp(-8.5 * dt);
      Quaternion.SlerpToRef(this.smoothedUpQuat, this.targetUpQuat, upT, this.smoothedUpQuat);
      this.smoothedUpQuat.normalize();
    }
    this.worldBaseUp.rotateByQuaternionToRef(this.smoothedUpQuat, this.smoothedUp);
    this.smoothedUp.normalize();

    // 2. User orbit & zoom input (always in local frame around active up vector)
    if (Math.abs(input.lookDeltaX) > 0 || Math.abs(input.lookDeltaY) > 0) {
      this.yaw += input.lookDeltaX * cfg.mouseSensitivityX;
      this.pitch = Math.max(
        cfg.minPitchRadians,
        Math.min(cfg.maxPitchRadians, this.pitch + input.lookDeltaY * cfg.mouseSensitivityY),
      );
      this.timeSinceOrbit = 0;
    } else if (input.isPointerOrbiting) {
      this.timeSinceOrbit = 0;
    } else {
      this.timeSinceOrbit += dt;
    }

    if (Math.abs(input.zoomDelta) > 0.001) {
      this.targetDistance = Math.max(
        cfg.minDistance,
        Math.min(cfg.maxDistance, this.targetDistance + input.zoomDelta * cfg.zoomStep),
      );
    }

    // 3. Gentle auto-align behind movement direction only when steering forward
    //    (pure A/D strafing keeps camera facing forward so W never sends players off edges)
    if (
      !freezeAutoAlign &&
      playerIsMoving &&
      this.timeSinceOrbit > cfg.autoAlignDelaySeconds &&
      Math.abs(input.moveX) > 0.15 &&
      input.moveY > 0.15
    ) {
      Quaternion.InverseToRef(this.smoothedUpQuat, this.invUpQuat);
      playerMoveDir.rotateByQuaternionToRef(this.invUpQuat, this.tmpLocalMove);
      if (Math.hypot(this.tmpLocalMove.x, this.tmpLocalMove.z) > 0.05) {
        const moveYaw = Math.atan2(this.tmpLocalMove.x, this.tmpLocalMove.z);
        let deltaYaw = moveYaw - this.yaw;
        while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
        while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
        const alignT = 1 - Math.exp(-cfg.autoAlignRate * dt);
        this.yaw += deltaYaw * alignT * 0.65;
      }
    }

    while (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    while (this.yaw < -Math.PI) this.yaw += Math.PI * 2;

    // 4. Target focus point offset along smoothedUp
    this.desiredTarget.set(
      playerPosition.x + this.smoothedUp.x * cfg.targetHeightOffset,
      playerPosition.y + this.smoothedUp.y * cfg.targetHeightOffset,
      playerPosition.z + this.smoothedUp.z * cfg.targetHeightOffset,
    );

    if (!this.initialized) {
      this.smoothedTarget.copyFrom(this.desiredTarget);
    } else {
      const targetT = 1 - Math.exp(-cfg.lookAtFollowRate * dt);
      Vector3.LerpToRef(this.smoothedTarget, this.desiredTarget, targetT, this.smoothedTarget);
    }

    // 5. Spherical camera offset rotated by smoothedUpQuat
    const distT = 1 - Math.exp(-10 * dt);
    this.distance += (this.targetDistance - this.distance) * distT;

    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    this.localOffset.set(
      -Math.sin(this.yaw) * cosPitch * this.distance,
      sinPitch * this.distance,
      -Math.cos(this.yaw) * cosPitch * this.distance,
    );
    this.localOffset.rotateByQuaternionToRef(this.smoothedUpQuat, this.worldOffset);

    this.desiredPosition.set(
      this.smoothedTarget.x + this.worldOffset.x,
      this.smoothedTarget.y + this.worldOffset.y,
      this.smoothedTarget.z + this.worldOffset.z,
    );

    // 6. Spring-arm collision pull-in against arena walls/platforms
    this.rayDir.copyFrom(this.desiredPosition).subtractInPlace(this.smoothedTarget);
    const maxRayLen = this.rayDir.length();
    if (maxRayLen > 0.05 && this.colliders.size > 0) {
      this.rayDir.scaleInPlace(1 / maxRayLen);
      this.ray.origin.copyFrom(this.smoothedTarget);
      this.ray.direction.copyFrom(this.rayDir);
      this.ray.length = maxRayLen;

      const hit = this.scene.pickWithRay(this.ray, (mesh) => this.colliders.has(mesh));
      if (hit && hit.hit) {
        const safeDist = Math.max(cfg.collisionMinDistance, hit.distance - cfg.collisionMargin);
        this.desiredPosition.set(
          this.smoothedTarget.x + this.rayDir.x * safeDist,
          this.smoothedTarget.y + this.rayDir.y * safeDist,
          this.smoothedTarget.z + this.rayDir.z * safeDist,
        );
      }
    }

    if (!this.initialized) {
      this.smoothedPosition.copyFrom(this.desiredPosition);
      this.initialized = true;
    } else {
      const posT = 1 - Math.exp(-cfg.positionFollowRate * dt);
      Vector3.LerpToRef(this.smoothedPosition, this.desiredPosition, posT, this.smoothedPosition);
    }

    // Apply exponential FOV punch decay on world flip + sprint speed FOV kick
    if (this.fovPunch > 0.0005) {
      this.fovPunch *= Math.exp(-6.2 * dt);
    } else {
      this.fovPunch = 0;
    }
    const speedRatio = Math.min(1.25, Math.max(0, playerSpeed / M1_CONFIG.player.maxRunSpeed));
    const targetSpeedFov = speedRatio > 0.2 ? (speedRatio - 0.2) * 0.088 : 0;
    const speedFovRate = targetSpeedFov > this.speedFovOffset ? 5.5 : 4.0;
    this.speedFovOffset += (targetSpeedFov - this.speedFovOffset) * (1 - Math.exp(-speedFovRate * dt));
    this.camera.fov = this.currentBaseFov + this.fovPunch + this.speedFovOffset;

    // Subtle strafe roll banking around the active look axis
    const targetRoll = freezeAutoAlign ? 0 : -input.moveX * 0.028 * Math.min(1, speedRatio + 0.25);
    this.strafeRoll += (targetRoll - this.strafeRoll) * (1 - Math.exp(-8.5 * dt));
    if (Math.abs(this.strafeRoll) > 0.0005) {
      this.getForwardWorld(this.worldForward);
      Vector3.CrossToRef(this.smoothedUp, this.worldForward, this.tmpCamRight);
      this.tmpCamRight.normalize();
      const sinR = Math.sin(this.strafeRoll);
      const cosR = Math.cos(this.strafeRoll);
      this.tmpRolledUp.set(
        this.smoothedUp.x * cosR + this.tmpCamRight.x * sinR,
        this.smoothedUp.y * cosR + this.tmpCamRight.y * sinR,
        this.smoothedUp.z * cosR + this.tmpCamRight.z * sinR,
      );
      this.tmpRolledUp.normalize();
    } else {
      this.tmpRolledUp.copyFrom(this.smoothedUp);
    }

    // Apply damped screen-shake offset for world flips and velocity-scaled landings
    this.tmpShakeOffset.set(0, 0, 0);
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      this.shakeElapsed += dt;
      const env = this.shakeTimer / Math.max(0.01, this.shakeDuration);
      const amp = this.shakeAmplitude * env * env;
      this.tmpShakeOffset.set(
        Math.sin(this.shakeElapsed * 56) * amp * 0.85,
        Math.cos(this.shakeElapsed * 48) * amp,
        Math.sin(this.shakeElapsed * 39) * amp * 0.35,
      );
    }

    this.camera.position.copyFrom(this.smoothedPosition).addInPlace(this.tmpShakeOffset);
    this.camera.upVector.copyFrom(this.tmpRolledUp);
    this.tmpShakeTarget.copyFrom(this.smoothedTarget).addInPlace(this.tmpShakeOffset);
    this.camera.setTarget(this.tmpShakeTarget);
  }

  public getForwardWorld(result: Vector3): Vector3 {
    this.localForward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.localForward.rotateByQuaternionToRef(this.smoothedUpQuat, this.worldForward);
    this.worldForward.normalize();
    result.copyFrom(this.worldForward);
    return result;
  }

  public getUpVector(result: Vector3): Vector3 {
    result.copyFrom(this.smoothedUp);
    return result;
  }

  public reset(playerPosition: Vector3): void {
    this.yaw = 0;
    this.pitch = M1_CONFIG.camera.defaultPitchRadians;
    this.distance = M1_CONFIG.camera.defaultDistance;
    this.targetDistance = M1_CONFIG.camera.defaultDistance;
    this.timeSinceOrbit = 999;
    this.smoothedUpQuat.set(0, 0, 0, 1);
    this.targetUpQuat.set(0, 0, 0, 1);
    this.smoothedUp.set(0, 1, 0);
    this.initialized = false;
    this.fovPunch = 0;
    this.speedFovOffset = 0;
    this.strafeRoll = 0;
    this.shakeTimer = 0;
    this.shakeDuration = 0.36;
    this.shakeAmplitude = 0;
    this.shakeElapsed = 0;
    this.camera.fov = this.currentBaseFov;

    const cfg = M1_CONFIG.camera;
    this.smoothedTarget.set(
      playerPosition.x,
      playerPosition.y + cfg.targetHeightOffset,
      playerPosition.z,
    );
    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    this.smoothedPosition.set(
      this.smoothedTarget.x,
      this.smoothedTarget.y + sinPitch * this.distance,
      this.smoothedTarget.z - cosPitch * this.distance,
    );
    this.camera.upVector.set(0, 1, 0);
    this.camera.position.copyFrom(this.smoothedPosition);
    this.camera.setTarget(this.smoothedTarget);
  }

  public dispose(): void {
    this.colliders.clear();
    this.camera.dispose();
  }
}
