import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { PhysicsShapeCapsule } from '@babylonjs/core/Physics/v2/physicsShape';
import {
  CharacterSupportedState,
  PhysicsCharacterController,
  type CharacterSurfaceInfo,
} from '@babylonjs/core/Physics/v2/characterController';
import { M1_CONFIG, M2_CONFIG } from '../core/config';
import type { CharacterSupportSnapshot, SupportKind } from '../core/types';
import type { ICharacterController } from './ICharacterController';

function mapSupportState(state: CharacterSupportedState): SupportKind {
  switch (state) {
    case CharacterSupportedState.SUPPORTED:
      return 'grounded';
    case CharacterSupportedState.SLIDING:
      return 'sliding';
    default:
      return 'airborne';
  }
}

/**
 * Babylon.js PhysicsCharacterController (Havok-backed) implementation of ICharacterController.
 *
 * M2 Verified Adaptation:
 * In Babylon.js 9.40.0, PhysicsCharacterController._orientation is private Identity(),
 * so the default capsule remains vertical along +Y even when `up` changes.
 * Here, whenever `up` changes meaningfully, we construct and assign an explicitly
 * oriented PhysicsShapeCapsule(pointA, pointB, radius, scene) aligned to `up`,
 * and dispose the previous owned shape cleanly so zero physics shapes leak.
 */
export class HavokCharacterController implements ICharacterController {
  public readonly backendName = 'Babylon.js PhysicsCharacterController (Havok + Oriented Capsule)';
  public readonly capsuleHeight: number;
  public readonly capsuleRadius: number;

  private readonly scene: Scene;
  private readonly controller: PhysicsCharacterController;
  private ownedOrientedShape: PhysicsShapeCapsule | null = null;
  private readonly shapeUpAxis = new Vector3(0, 1, 0);
  private readonly halfSegment: number;

  private readonly surfaceInfo: CharacterSurfaceInfo = {
    isSurfaceDynamic: false,
    supportedState: CharacterSupportedState.UNSUPPORTED,
    averageSurfaceNormal: new Vector3(0, 1, 0),
    averageSurfaceVelocity: new Vector3(0, 0, 0),
    averageAngularSurfaceVelocity: new Vector3(0, 0, 0),
  };

  private readonly supportSnapshot: CharacterSupportSnapshot = {
    state: 'airborne',
    normal: { x: 0, y: 1, z: 0 },
    surfaceVelocity: { x: 0, y: 0, z: 0 },
    isSurfaceDynamic: false,
  };

  private readonly tmpVelocity = new Vector3();
  private readonly tmpPointA = new Vector3();
  private readonly tmpPointB = new Vector3();
  private readonly tmpNormUp = new Vector3();

  constructor(
    scene: Scene,
    initialPosition: Vector3,
    capsuleHeight: number,
    capsuleRadius: number,
  ) {
    this.scene = scene;
    this.capsuleHeight = capsuleHeight;
    this.capsuleRadius = capsuleRadius;
    this.halfSegment = Math.max(0.01, capsuleHeight * 0.5 - capsuleRadius);

    this.controller = new PhysicsCharacterController(
      initialPosition.clone(),
      { capsuleHeight, capsuleRadius },
      scene,
    );

    const cfg = M1_CONFIG.physics;
    this.controller.keepDistance = cfg.keepDistance;
    this.controller.keepContactTolerance = cfg.keepContactTolerance;
    this.controller.maxSlopeCosine = Math.cos((cfg.maxSlopeDegrees * Math.PI) / 180);
    this.controller.maxStepHeight = cfg.maxStepHeight;
    this.controller.footOffset = capsuleHeight * 0.5;
    this.controller.penetrationRecoverySpeed = cfg.penetrationRecoverySpeed;
    this.controller.maxCastIterations = cfg.maxCastIterations;
    this.controller.characterMass = cfg.characterMass;
    this.controller.staticFriction = 0;
    this.controller.dynamicFriction = 0.8;
    this.controller.maxCharacterSpeedForSolver = 24;
    this.controller.up = new Vector3(0, 1, 0);
  }

  public checkSupport(dt: number, gravityDir: Vector3): CharacterSupportSnapshot {
    this.controller.checkSupportToRef(dt, gravityDir, this.surfaceInfo);

    this.supportSnapshot.state = mapSupportState(this.surfaceInfo.supportedState);
    this.supportSnapshot.normal.x = this.surfaceInfo.averageSurfaceNormal.x;
    this.supportSnapshot.normal.y = this.surfaceInfo.averageSurfaceNormal.y;
    this.supportSnapshot.normal.z = this.surfaceInfo.averageSurfaceNormal.z;
    this.supportSnapshot.surfaceVelocity.x = this.surfaceInfo.averageSurfaceVelocity.x;
    this.supportSnapshot.surfaceVelocity.y = this.surfaceInfo.averageSurfaceVelocity.y;
    this.supportSnapshot.surfaceVelocity.z = this.surfaceInfo.averageSurfaceVelocity.z;
    this.supportSnapshot.isSurfaceDynamic = this.surfaceInfo.isSurfaceDynamic;

    return this.supportSnapshot;
  }

  public setVelocity(velocity: Vector3): void {
    this.controller.setVelocity(velocity);
  }

  public getVelocity(result: Vector3): Vector3 {
    const v = this.controller.getVelocity();
    result.copyFrom(v);
    return result;
  }

  public integrate(dt: number, gravity: Vector3): void {
    this.controller.integrate(dt, this.surfaceInfo, gravity);
  }

  public getPosition(result: Vector3): Vector3 {
    const p = this.controller.getPosition();
    result.copyFrom(p);
    return result;
  }

  public setPosition(position: Vector3): void {
    this.controller.setPosition(position);
  }

  public setUpVector(up: Vector3, forceShapeRebuild = false): void {
    if (up.lengthSquared() < 1e-6) return;
    this.tmpNormUp.copyFrom(up).normalize();
    this.controller.up.copyFrom(this.tmpNormUp);

    const alignment = Vector3.Dot(this.shapeUpAxis, this.tmpNormUp);
    if (forceShapeRebuild || alignment < M2_CONFIG.flip.capsuleSwapDotThreshold) {
      this.rebuildOrientedCapsule(this.tmpNormUp);
    }
  }

  private readonly tmpNormal = new Vector3();

  private rebuildOrientedCapsule(upAxis: Vector3): void {
    this.tmpPointA.copyFrom(upAxis).scaleInPlace(-this.halfSegment);
    this.tmpPointB.copyFrom(upAxis).scaleInPlace(this.halfSegment);

    const newShape = new PhysicsShapeCapsule(
      this.tmpPointA,
      this.tmpPointB,
      this.capsuleRadius,
      this.scene,
    );

    // If the capsule is resting against or sliding on a surface, compensate for any growth
    // in projected capsule half-extent along the contact normal so rotating near a corner
    // never embeds the newly oriented hemisphere inside static geometry.
    if (this.surfaceInfo.supportedState !== CharacterSupportedState.UNSUPPORTED) {
      this.tmpNormal.copyFrom(this.surfaceInfo.averageSurfaceNormal);
      if (this.tmpNormal.lengthSquared() > 1e-4) {
        this.tmpNormal.normalize();
        const oldExtent =
          Math.abs(Vector3.Dot(this.shapeUpAxis, this.tmpNormal)) * this.halfSegment +
          this.capsuleRadius;
        const newExtent =
          Math.abs(Vector3.Dot(upAxis, this.tmpNormal)) * this.halfSegment + this.capsuleRadius;
        const growth = newExtent - oldExtent;
        if (growth > 1e-4) {
          const curPos = this.controller.getPosition();
          curPos.addInPlace(this.tmpNormal.scale(growth + 0.01));
          this.controller.setPosition(curPos);
        }
      }
    }

    const prevOwned = this.ownedOrientedShape;
    this.controller.shape = newShape;
    this.ownedOrientedShape = newShape;
    this.shapeUpAxis.copyFrom(upAxis);

    if (prevOwned) {
      prevOwned.dispose();
    }
  }

  public reset(position: Vector3): void {
    this.tmpVelocity.set(0, 0, 0);
    this.controller.setVelocity(this.tmpVelocity);
    this.controller.setPosition(position);
    this.controller.up.set(0, 1, 0);

    // Ensure capsule segment returns exactly to vertical +Y on reset
    if (Vector3.Dot(this.shapeUpAxis, Vector3.UpReadOnly) < 0.9999) {
      this.rebuildOrientedCapsule(Vector3.UpReadOnly);
    }

    this.surfaceInfo.supportedState = CharacterSupportedState.UNSUPPORTED;
    this.surfaceInfo.isSurfaceDynamic = false;
    this.surfaceInfo.averageSurfaceNormal.set(0, 1, 0);
    this.surfaceInfo.averageSurfaceVelocity.set(0, 0, 0);
    this.surfaceInfo.averageAngularSurfaceVelocity.set(0, 0, 0);
    this.supportSnapshot.state = 'airborne';
    this.supportSnapshot.normal = { x: 0, y: 1, z: 0 };
    this.supportSnapshot.surfaceVelocity = { x: 0, y: 0, z: 0 };
    this.supportSnapshot.isSurfaceDynamic = false;
  }

  public dispose(): void {
    this.controller.dispose();
    if (this.ownedOrientedShape) {
      this.ownedOrientedShape.dispose();
      this.ownedOrientedShape = null;
    }
  }
}
