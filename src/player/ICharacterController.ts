import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { CharacterSupportSnapshot } from '../core/types';

/**
 * Abstraction over the underlying character physics implementation.
 * M2 keeps HavokCharacterController behind this contract so a pure-TS kinematic
 * controller can still be swapped in later if platform requirements demand it.
 */
export interface ICharacterController {
  readonly backendName: string;
  readonly capsuleHeight: number;
  readonly capsuleRadius: number;

  /** Check supporting surface below the character along gravity direction. */
  checkSupport(dt: number, gravityDir: Vector3): CharacterSupportSnapshot;

  /** Set target linear velocity in world space before integration. */
  setVelocity(velocity: Vector3): void;

  /** Current linear velocity in world space. */
  getVelocity(result: Vector3): Vector3;

  /** Integrate character movement with collision sweeping for one fixed timestep. */
  integrate(dt: number, gravity: Vector3): void;

  /** Current world-space center position of the character capsule. */
  getPosition(result: Vector3): Vector3;

  /** Directly update world-space position (used by rotating platform carry / clearance push). */
  setPosition(position: Vector3): void;

  /** Update the character's logical up reference vector and capsule segment orientation. */
  setUpVector(up: Vector3, forceShapeRebuild?: boolean): void;

  /** Teleport and clear velocity/state/orientation cleanly on retry/reset. */
  reset(position: Vector3): void;

  /** Release physics resources. */
  dispose(): void;
}
