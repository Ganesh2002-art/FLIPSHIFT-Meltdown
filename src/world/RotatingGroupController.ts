import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { PhysicsBody } from '@babylonjs/core/Physics/v2/physicsBody';
import { PhysicsShapeBox } from '@babylonjs/core/Physics/v2/physicsShape';
import { PhysicsMotionType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin';
import type { Scene } from '@babylonjs/core/scene';
import { M2_CONFIG } from '../core/config';
import type { RotatingPhase } from '../core/types';

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export interface CarryResult {
  isRiding: boolean;
  deltaPos: Vector3;
  deltaYaw: number;
  pointVelocity: Vector3;
}

export interface RotatingPlatformOptions {
  namePrefix?: string;
  pivot: { x: number; y: number; z: number };
  deckWidth: number;
  deckHeight: number;
  deckDepth: number;
  deckLocalOffset?: { x: number; y: number; z: number };
  warningSeconds?: number;
  rotateSeconds?: number;
  targetAngleRadians?: number;
}

/**
 * Independent rotating platform group with an explicit world-space pivot.
 * State sequence: idle -> warning -> rotating -> locked (and reverse/reset).
 *
 * NOTE (Babylon.js 9.40.0 PhysicsCharacterController limitation):
 * Empirical testing showed characterController.js lacks velocity prediction for
 * ANIMATED bodies (line 469 TODO), causing ~4.24m slip over a 90° off-center swing.
 * Therefore this controller owns BOTH the Havok ANIMATED body (solid collision/blocking)
 * AND exact per-tick geometric pivot carry (computeCarryDelta) for grounded riders.
 */
export class RotatingGroupController {
  public readonly pivotNode: TransformNode;
  public readonly deckMesh: AbstractMesh;
  public readonly body: PhysicsBody;
  private readonly shape: PhysicsShapeBox;
  private readonly edgeMat: StandardMaterial;
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly pivotPos: Vector3;
  private readonly deckWidth: number;
  private readonly deckHeight: number;
  private readonly deckDepth: number;
  private readonly warningSeconds: number;
  private readonly rotateSeconds: number;
  private readonly targetAngleMagnitude: number;

  private phase: RotatingPhase = 'idle';
  private phaseTimer = 0;
  private currentAngle = 0;
  private prevAngle = 0;
  private startAngle = 0;
  private targetAngle = 0;
  private angularVelocityY = 0;
  private isAtTarget = false;

  private readonly rotQuat = Quaternion.Identity();
  private readonly deltaQuat = Quaternion.Identity();
  private readonly tmpRel = new Vector3();
  private readonly tmpRotated = new Vector3();
  private readonly tmpDeltaPos = new Vector3();
  private readonly tmpPointVel = new Vector3();
  private readonly tmpOmega = new Vector3();
  private readonly tmpAngularVel = new Vector3();
  private readonly tmpUp = new Vector3(0, 1, 0);

  private readonly carryResult: CarryResult = {
    isRiding: false,
    deltaPos: new Vector3(),
    deltaYaw: 0,
    pointVelocity: new Vector3(),
  };

  constructor(
    scene: Scene,
    deckMaterial: StandardMaterial,
    options?: RotatingPlatformOptions,
  ) {
    const fallback = M2_CONFIG.rotatingPlatform;
    const prefix = options?.namePrefix ?? 'rotating';
    const pivotCfg = options?.pivot ?? fallback.pivot;
    const offsetCfg = options?.deckLocalOffset ?? fallback.deckLocalOffset;

    this.pivotPos = new Vector3(pivotCfg.x, pivotCfg.y, pivotCfg.z);
    this.deckWidth = options?.deckWidth ?? fallback.deckWidth;
    this.deckHeight = options?.deckHeight ?? fallback.deckHeight;
    this.deckDepth = options?.deckDepth ?? fallback.deckDepth;
    this.warningSeconds = options?.warningSeconds ?? fallback.warningSeconds;
    this.rotateSeconds = options?.rotateSeconds ?? fallback.rotateSeconds;
    this.targetAngleMagnitude = options?.targetAngleRadians ?? fallback.targetAngleRadians;

    this.pivotNode = new TransformNode(`${prefix}_group_pivot`, scene);
    this.pivotNode.position.copyFrom(this.pivotPos);
    this.pivotNode.rotationQuaternion = Quaternion.Identity();

    this.deckMesh = MeshBuilder.CreateBox(
      `${prefix}_platform_deck`,
      { width: this.deckWidth, height: this.deckHeight, depth: this.deckDepth },
      scene,
    );
    this.deckMesh.parent = this.pivotNode;
    this.deckMesh.position.set(offsetCfg.x, offsetCfg.y, offsetCfg.z);
    this.deckMesh.material = deckMaterial;
    this.deckMesh.receiveShadows = true;

    // Visual warning trim strip along outer edges (never relies on color alone; HUD shows icon+text)
    this.edgeMat = new StandardMaterial(`${prefix}_mat_edge`, scene);
    this.edgeMat.diffuseColor = new Color3(0.14, 0.92, 1.0);
    this.edgeMat.emissiveColor = new Color3(0.1, 0.68, 0.85);
    this.disposables.push(this.edgeMat);

    const trimFront = MeshBuilder.CreateBox(
      `${prefix}_trim_front`,
      { width: this.deckWidth + 0.08, height: 0.16, depth: 0.16 },
      scene,
    );
    trimFront.parent = this.deckMesh;
    trimFront.position.set(0, this.deckHeight * 0.5 - 0.06, this.deckDepth * 0.5 - 0.06);
    trimFront.material = this.edgeMat;

    const trimBack = MeshBuilder.CreateBox(
      `${prefix}_trim_back`,
      { width: this.deckWidth + 0.08, height: 0.16, depth: 0.16 },
      scene,
    );
    trimBack.parent = this.deckMesh;
    trimBack.position.set(0, this.deckHeight * 0.5 - 0.06, -this.deckDepth * 0.5 + 0.06);
    trimBack.material = this.edgeMat;

    // Explicit Pivot Axle Marker (center)
    const pivotMat = new StandardMaterial(`${prefix}_mat_pivot`, scene);
    pivotMat.diffuseColor = new Color3(1.0, 0.68, 0.18);
    pivotMat.emissiveColor = new Color3(0.85, 0.45, 0.08);
    this.disposables.push(pivotMat);

    const axle = MeshBuilder.CreateCylinder(
      `${prefix}_pivot_marker`,
      { diameter: 0.65, height: this.deckHeight + 0.12, tessellation: 16 },
      scene,
    );
    axle.parent = this.deckMesh;
    axle.position.set(0, 0.02, 0);
    axle.material = pivotMat;

    // Off-center test markers near both tips (scaled inside half-width)
    const tipMat = new StandardMaterial(`${prefix}_mat_offcenter`, scene);
    tipMat.diffuseColor = new Color3(0.14, 0.92, 1.0);
    tipMat.emissiveColor = new Color3(0.12, 0.65, 0.78);
    this.disposables.push(tipMat);

    const markerOffsetX = Math.min(2.8, Math.max(1.2, this.deckWidth * 0.5 - 1.0));
    const tipDisc = MeshBuilder.CreateCylinder(
      `${prefix}_offcenter_marker_e`,
      { diameter: 0.9, height: 0.04, tessellation: 16 },
      scene,
    );
    tipDisc.parent = this.deckMesh;
    tipDisc.position.set(markerOffsetX, this.deckHeight * 0.5 + 0.015, 0);
    tipDisc.material = tipMat;

    const tipDiscWest = MeshBuilder.CreateCylinder(
      `${prefix}_offcenter_marker_w`,
      { diameter: 0.9, height: 0.04, tessellation: 16 },
      scene,
    );
    tipDiscWest.parent = this.deckMesh;
    tipDiscWest.position.set(-markerOffsetX, this.deckHeight * 0.5 + 0.015, 0);
    tipDiscWest.material = tipMat;

    // Havok ANIMATED body synced directly to pivot transform for stable solid collision
    this.shape = new PhysicsShapeBox(
      new Vector3(0, 0, 0),
      Quaternion.Identity(),
      new Vector3(this.deckWidth, this.deckHeight, this.deckDepth),
      scene,
    );
    this.body = new PhysicsBody(this.pivotNode, PhysicsMotionType.ANIMATED, false, scene);
    this.body.shape = this.shape;
    this.body.disablePreStep = false;
    this.body.setTargetTransform(this.pivotPos, Quaternion.Identity());
  }

  public getPhase(): RotatingPhase {
    return this.phase;
  }

  public getAngleDegrees(): number {
    return Math.round((this.currentAngle * 180) / Math.PI);
  }

  public getAngleRadians(): number {
    return this.currentAngle;
  }

  public getWarningSecondsLeft(): number {
    if (this.phase !== 'warning') return 0;
    return Math.max(0, this.warningSeconds - this.phaseTimer);
  }

  public getAngularVelocityY(): number {
    return this.angularVelocityY;
  }

  public triggerRotation(): boolean {
    if (this.phase === 'warning' || this.phase === 'rotating') {
      return false;
    }
    this.startAngle = this.currentAngle;
    this.targetAngle = this.isAtTarget ? 0 : this.targetAngleMagnitude;
    this.phase = 'warning';
    this.phaseTimer = 0;
    return true;
  }

  public step(dt: number): void {
    this.prevAngle = this.currentAngle;
    this.angularVelocityY = 0;

    if (this.phase === 'warning') {
      this.phaseTimer += dt;
      // Visual pulse on edge trim
      const pulse = 0.5 + 0.5 * Math.sin(this.phaseTimer * 18);
      this.edgeMat.diffuseColor.set(0.95, 0.55 + pulse * 0.25, 0.12);
      this.edgeMat.emissiveColor.set(0.45 * pulse, 0.22 * pulse, 0.02);

      if (this.phaseTimer >= this.warningSeconds) {
        this.phase = 'rotating';
        this.phaseTimer = 0;
      }
      this.syncPhysicsBody();
      return;
    }

    if (this.phase === 'rotating') {
      this.phaseTimer += dt;
      const rawT = Math.min(1, this.phaseTimer / this.rotateSeconds);
      const eased = easeInOutCubic(rawT);
      this.currentAngle = this.startAngle + (this.targetAngle - this.startAngle) * eased;
      this.angularVelocityY = dt > 1e-6 ? (this.currentAngle - this.prevAngle) / dt : 0;

      this.edgeMat.diffuseColor.set(0.95, 0.62, 0.1);
      this.edgeMat.emissiveColor.set(0.38, 0.2, 0.02);

      this.syncPhysicsBody();

      if (rawT >= 1) {
        this.currentAngle = this.targetAngle;
        this.isAtTarget = Math.abs(this.targetAngle) > 0.01;
        this.phase = 'locked';
        this.phaseTimer = 0;
        this.angularVelocityY = 0;
        this.edgeMat.diffuseColor.set(0.22, 0.72, 0.56);
        this.edgeMat.emissiveColor.set(0.04, 0.22, 0.16);
      }
      return;
    }

    if (this.phase === 'locked') {
      this.edgeMat.diffuseColor.set(0.2, 0.9, 0.62);
      this.edgeMat.emissiveColor.set(0.1, 0.62, 0.42);
    } else {
      this.edgeMat.diffuseColor.set(0.14, 0.92, 1.0);
      this.edgeMat.emissiveColor.set(0.1, 0.68, 0.85);
    }
    this.syncPhysicsBody();
  }

  private syncPhysicsBody(): void {
    Quaternion.FromEulerAnglesToRef(0, this.currentAngle, 0, this.rotQuat);
    if (this.pivotNode.rotationQuaternion) {
      this.pivotNode.rotationQuaternion.copyFrom(this.rotQuat);
    }
    this.body.setTargetTransform(this.pivotPos, this.rotQuat);
    this.tmpAngularVel.set(0, this.angularVelocityY, 0);
    this.body.setAngularVelocity(this.tmpAngularVel);
    this.body.setLinearVelocity(Vector3.ZeroReadOnly);
  }

  /**
   * Computes exact geometric carry displacement for a grounded player standing on the deck.
   * Works accurately both at the center axle and at the far off-center tips.
   */
  public computeCarryDelta(
    playerCenter: Vector3,
    playerHalfHeight: number,
    playerRadius: number,
    playerIsGrounded: boolean,
    worldUp: Vector3,
  ): CarryResult {
    this.carryResult.isRiding = false;
    this.carryResult.deltaPos.set(0, 0, 0);
    this.carryResult.deltaYaw = 0;
    this.carryResult.pointVelocity.set(0, 0, 0);

    // Only carry when gravity is aligned near -Y (deck is horizontal)
    if (!playerIsGrounded || worldUp.y < 0.85) {
      return this.carryResult;
    }

    const footY = playerCenter.y - playerHalfHeight;
    const deckTopY = this.pivotPos.y + this.deckHeight * 0.5;
    if (footY < deckTopY - 0.35 || footY > deckTopY + 0.3) {
      return this.carryResult;
    }

    // Transform player XZ relative to pivot into the platform's previous-tick local frame
    const relX = playerCenter.x - this.pivotPos.x;
    const relZ = playerCenter.z - this.pivotPos.z;
    const cosPrev = Math.cos(this.prevAngle);
    const sinPrev = Math.sin(this.prevAngle);
    // Left-handed inverse Y rotation (transpose of rotation matrix)
    const localX = cosPrev * relX - sinPrev * relZ;
    const localZ = sinPrev * relX + cosPrev * relZ;

    const halfW = this.deckWidth * 0.5 + playerRadius * 0.55;
    const halfD = this.deckDepth * 0.5 + playerRadius * 0.55;
    if (Math.abs(localX) > halfW || Math.abs(localZ) > halfD) {
      return this.carryResult;
    }

    this.carryResult.isRiding = true;
    const deltaAngle = this.currentAngle - this.prevAngle;
    if (Math.abs(deltaAngle) > 1e-7) {
      Quaternion.FromEulerAnglesToRef(0, deltaAngle, 0, this.deltaQuat);
      this.tmpRel.set(relX, 0, relZ);
      this.tmpRel.rotateByQuaternionToRef(this.deltaQuat, this.tmpRotated);
      this.tmpDeltaPos.copyFrom(this.tmpRotated).subtractInPlace(this.tmpRel);

      this.carryResult.deltaPos.copyFrom(this.tmpDeltaPos);
      this.carryResult.deltaYaw = deltaAngle;

      // Tangential velocity v = ω × r for momentum preservation when jumping off
      this.tmpOmega.set(0, this.angularVelocityY, 0);
      Vector3.CrossToRef(this.tmpOmega, this.tmpRel, this.tmpPointVel);
      this.carryResult.pointVelocity.copyFrom(this.tmpPointVel);
    }

    return this.carryResult;
  }

  /**
   * Returns a gentle outward push vector if the rotating deck sweeps sideways into an airborne/off-edge player
   * near a fixed wall, preventing clipping or getting trapped.
   */
  public computeSideClearancePush(playerCenter: Vector3, playerRadius: number): Vector3 | null {
    if (Math.abs(this.angularVelocityY) < 1e-5) return null;

    const deckTopY = this.pivotPos.y + this.deckHeight * 0.5;
    const deckBottomY = this.pivotPos.y - this.deckHeight * 0.5;
    // Only consider side overlap
    if (playerCenter.y - 0.85 > deckTopY - 0.08 || playerCenter.y + 0.85 < deckBottomY + 0.08) {
      return null;
    }

    const relX = playerCenter.x - this.pivotPos.x;
    const relZ = playerCenter.z - this.pivotPos.z;
    const cosA = Math.cos(this.currentAngle);
    const sinA = Math.sin(this.currentAngle);
    const localX = cosA * relX - sinA * relZ;
    const localZ = sinA * relX + cosA * relZ;

    const halfW = this.deckWidth * 0.5;
    const halfD = this.deckDepth * 0.5;
    const pad = playerRadius + 0.08;

    if (Math.abs(localX) < halfW + pad && Math.abs(localZ) < halfD + pad) {
      // Lift cleanly onto the deck top edge rather than trapping horizontally
      const lift = deckTopY + 0.96 - playerCenter.y;
      if (lift > 0 && lift < 1.35) {
        return new Vector3(0, lift, 0);
      }
      // Otherwise push outward along the nearest horizontal deck normal
      const penX = halfW + pad - Math.abs(localX);
      const penZ = halfD + pad - Math.abs(localZ);
      const localPush =
        penX < penZ
          ? new Vector3(Math.sign(localX || 1) * penX, 0, 0)
          : new Vector3(0, 0, Math.sign(localZ || 1) * penZ);
      const worldPush = new Vector3();
      localPush.rotateByQuaternionToRef(this.rotQuat, worldPush);
      return worldPush;
    }

    return null;
  }

  public reset(): void {
    this.phase = 'idle';
    this.phaseTimer = 0;
    this.currentAngle = 0;
    this.prevAngle = 0;
    this.startAngle = 0;
    this.targetAngle = 0;
    this.angularVelocityY = 0;
    this.isAtTarget = false;
    this.edgeMat.diffuseColor.set(0.14, 0.92, 1.0);
    this.edgeMat.emissiveColor.set(0.1, 0.68, 0.85);
    this.syncPhysicsBody();
  }

  public dispose(): void {
    this.body.dispose();
    this.shape.dispose();
    this.pivotNode.dispose(false, true);
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
