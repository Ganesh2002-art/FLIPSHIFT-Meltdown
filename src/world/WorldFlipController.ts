import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { M1_CONFIG, M2_CONFIG } from '../core/config';
import type { FlipPhase, GravityAxisId } from '../core/types';

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Deterministic Hybrid World Flip gravity controller.
 * Manages one authored axis-aligned shift: -Y (up +Y) -> +X (up -X),
 * plus clean reverse or instant full reset. No randomness.
 */
export class WorldFlipController {
  private readonly gravityMag = M1_CONFIG.physics.gravityMagnitude;

  private phase: FlipPhase = 'idle';
  private activeAxis: GravityAxisId = '-Y';
  private targetAxis: GravityAxisId = '+X';
  private phaseTimer = 0;
  private hitstopTimer = 0;

  private readonly startUp = new Vector3(0, 1, 0);
  private readonly targetUp = new Vector3(0, 1, 0);
  private readonly currentUp = new Vector3(0, 1, 0);
  private readonly currentGravityDir = new Vector3(0, -1, 0);
  private readonly currentGravityVec = new Vector3(0, -M1_CONFIG.physics.gravityMagnitude, 0);

  private readonly startQuat = Quaternion.Identity();
  private readonly targetQuat = Quaternion.Identity();
  private readonly currentUpQuat = Quaternion.Identity();

  private readonly worldBaseUp = new Vector3(0, 1, 0);
  private readonly upPlusY = new Vector3(0, 1, 0);
  private readonly upMinusX = new Vector3(-1, 0, 0);

  public getPhase(): FlipPhase {
    return this.phase;
  }

  public getActiveAxis(): GravityAxisId {
    return this.activeAxis;
  }

  public getTargetAxis(): GravityAxisId {
    return this.targetAxis;
  }

  public getTargetLabel(): string {
    return this.targetAxis === '+X' ? '+X WALL' : '-Y FLOOR';
  }

  public getProgress(): number {
    if (this.phase === 'warning') {
      return Math.min(1, this.phaseTimer / M2_CONFIG.flip.warningSeconds);
    }
    if (this.phase === 'transitioning') {
      return Math.min(1, this.phaseTimer / M2_CONFIG.flip.transitionSeconds);
    }
    if (this.phase === 'stabilizing') {
      return Math.min(1, this.phaseTimer / M2_CONFIG.flip.stabilizeSeconds);
    }
    return 0;
  }

  public getWarningSecondsLeft(): number {
    if (this.phase !== 'warning') return 0;
    return Math.max(0, M2_CONFIG.flip.warningSeconds - this.phaseTimer);
  }

  public getWorldUp(result: Vector3): Vector3 {
    result.copyFrom(this.currentUp);
    return result;
  }

  public getGravityDir(result: Vector3): Vector3 {
    result.copyFrom(this.currentGravityDir);
    return result;
  }

  public getGravityVector(result: Vector3): Vector3 {
    result.copyFrom(this.currentGravityVec);
    return result;
  }

  public getUpQuaternion(result: Quaternion): Quaternion {
    result.copyFrom(this.currentUpQuat);
    return result;
  }

  public isTransitioning(): boolean {
    return this.phase === 'transitioning';
  }

  public isInHitstop(): boolean {
    return this.hitstopTimer > 0;
  }

  public canTrigger(): boolean {
    return this.phase === 'idle';
  }

  /**
   * Starts the deterministic warning -> transitioning -> stabilizing sequence.
   * Alternates between -Y and +X so testers can explicitly test both ways.
   */
  public triggerFlip(explicitTarget?: GravityAxisId): boolean {
    if (this.phase !== 'idle') {
      return false;
    }

    const nextTarget: GravityAxisId =
      explicitTarget ?? (this.activeAxis === '-Y' ? '+X' : '-Y');
    if (nextTarget === this.activeAxis) {
      return false;
    }

    this.targetAxis = nextTarget;
    this.startUp.copyFrom(this.currentUp);
    this.targetUp.copyFrom(nextTarget === '+X' ? this.upMinusX : this.upPlusY);

    this.startQuat.copyFrom(this.currentUpQuat);
    Quaternion.FromUnitVectorsToRef(this.worldBaseUp, this.targetUp, this.targetQuat);

    this.phase = 'warning';
    this.phaseTimer = 0;
    return true;
  }

  /**
   * Returns true on the exact tick when gravity finishes transitioning/snaps to target.
   */
  public step(dt: number): {
    gravityChanged: boolean;
    snappedToTarget: boolean;
    inHitstop: boolean;
  } {
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
      return { gravityChanged: false, snappedToTarget: false, inHitstop: true };
    }

    if (this.phase === 'idle') {
      return { gravityChanged: false, snappedToTarget: false, inHitstop: false };
    }

    this.phaseTimer += dt;

    if (this.phase === 'warning') {
      if (this.phaseTimer >= M2_CONFIG.flip.warningSeconds) {
        this.phase = 'transitioning';
        this.phaseTimer = 0;
        this.hitstopTimer = M2_CONFIG.flip.hitstopSeconds;
      }
      return { gravityChanged: false, snappedToTarget: false, inHitstop: false };
    }

    if (this.phase === 'transitioning') {
      const rawT = Math.min(1, this.phaseTimer / M2_CONFIG.flip.transitionSeconds);
      const eased = easeInOutCubic(rawT);

      Quaternion.SlerpToRef(this.startQuat, this.targetQuat, eased, this.currentUpQuat);
      this.currentUpQuat.normalize();
      this.worldBaseUp.rotateByQuaternionToRef(this.currentUpQuat, this.currentUp);
      this.currentUp.normalize();

      this.currentGravityDir.copyFrom(this.currentUp).scaleInPlace(-1);
      this.currentGravityVec.copyFrom(this.currentGravityDir).scaleInPlace(this.gravityMag);

      if (rawT >= 1) {
        this.currentUp.copyFrom(this.targetUp);
        this.currentUpQuat.copyFrom(this.targetQuat);
        this.currentGravityDir.copyFrom(this.targetUp).scaleInPlace(-1);
        this.currentGravityVec.copyFrom(this.currentGravityDir).scaleInPlace(this.gravityMag);
        this.activeAxis = this.targetAxis;
        this.phase = 'stabilizing';
        this.phaseTimer = 0;
        return { gravityChanged: true, snappedToTarget: true, inHitstop: false };
      }

      return { gravityChanged: true, snappedToTarget: false, inHitstop: false };
    }

    if (this.phase === 'stabilizing') {
      if (this.phaseTimer >= M2_CONFIG.flip.stabilizeSeconds) {
        this.phase = 'idle';
        this.phaseTimer = 0;
      }
      return { gravityChanged: false, snappedToTarget: false, inHitstop: false };
    }

    return { gravityChanged: false, snappedToTarget: false, inHitstop: false };
  }

  public reset(): void {
    this.phase = 'idle';
    this.activeAxis = '-Y';
    this.targetAxis = '+X';
    this.phaseTimer = 0;
    this.hitstopTimer = 0;
    this.startUp.set(0, 1, 0);
    this.targetUp.set(0, 1, 0);
    this.currentUp.set(0, 1, 0);
    this.currentGravityDir.set(0, -1, 0);
    this.currentGravityVec.set(0, -this.gravityMag, 0);
    this.startQuat.set(0, 0, 0, 1);
    this.targetQuat.set(0, 0, 0, 1);
    this.currentUpQuat.set(0, 0, 0, 1);
  }
}
