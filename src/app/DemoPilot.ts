import type { FlipPhase, GravityAxisId, InputSnapshot, RotatingPhase, Vec3 } from '../core/types';

export interface DemoPilotState {
  playerPos: Vec3;
  grounded: boolean;
  gravityAxis: GravityAxisId;
  flipPhase: FlipPhase;
  rotatingPhase: RotatingPhase;
  rotatingAngleDeg: number;
}

/**
 * Pure input-based autopilot that plays all 7 Meltdown zones through the exact
 * same movement and jump controls a player uses (zero teleports or physics overrides).
 */
export class DemoPilot {
  private sawFirstWall = false;
  private sawFirstCatch = false;
  private sawChaosWall = false;
  private sawChaosCatch = false;
  private wasJumpWanted = false;

  public reset(): void {
    this.sawFirstWall = false;
    this.sawFirstCatch = false;
    this.sawChaosWall = false;
    this.sawChaosCatch = false;
    this.wasJumpWanted = false;
  }

  public step(state: DemoPilotState, manualCameraInput: InputSnapshot): InputSnapshot {
    const { playerPos, gravityAxis, flipPhase, rotatingAngleDeg } = state;
    const z = playerPos.z;
    const x = playerPos.x;
    const flipping = flipPhase !== 'idle';

    // Track authored gravity-flip progression cleanly
    if (!flipping) {
      if (!this.sawFirstWall && z >= 85 && z < 120 && gravityAxis === '+X') {
        this.sawFirstWall = true;
      }
      if (this.sawFirstWall && !this.sawFirstCatch && z >= 108 && gravityAxis === '-Y') {
        this.sawFirstCatch = true;
      }
      if (this.sawFirstCatch && !this.sawChaosWall && z >= 142 && gravityAxis === '+X') {
        this.sawChaosWall = true;
      }
      if (this.sawChaosWall && !this.sawChaosCatch && z >= 162 && gravityAxis === '-Y') {
        this.sawChaosCatch = true;
      }
    }

    let moveX = 0;
    let moveY = 0;
    let wantJump = false;

    if (flipping) {
      // Wait smoothly in place during warning, transition, and stabilize
      moveX = 0;
      moveY = 0;
    } else if (z < 26) {
      // 1. Training Zone: clear 2.6m jump gap and 0.7m raised step
      moveY = 1;
      wantJump = (z >= 8.2 && z <= 10.2) || (z >= 19.0 && z <= 20.6);
    } else if (z < 56) {
      // 2. Crumbling Bridge: keep running across all 4 tiles
      moveY = 1;
      moveX = this.centerSteer(x, 0.25);
    } else if (z < 84) {
      // 3. Heat Vent Canyon: follow downhill drop -> banked curve apex (+2.6 at z=70) -> climb out
      moveY = 1;
      let targetX = 0;
      if (z >= 64 && z < 70) {
        targetX = ((z - 64) / 6) * 2.6;
      } else if (z >= 70 && z < 76) {
        targetX = ((76 - z) / 6) * 2.6;
      }
      moveX = this.centerSteer(x - targetX, 0.9);
    } else if (z < 127.3) {
      // 4. First Flip Chamber
      if (this.sawFirstCatch) {
        // Landed near right edge (+X ~ 4.1); strafe toward center before turntable jump
        if (Math.abs(x) > 0.45 && z >= 122.0) {
          moveX = this.centerSteer(x, 1.0);
          moveY = 0;
        } else {
          moveY = 1;
          moveX = this.centerSteer(x, 0.75);
        }
        wantJump = z >= 125.6 && z <= 127.8 && Math.abs(x) <= 1.2;
      } else if (this.sawFirstWall) {
        // Walk forward along the +X wall and hop the sideways hurdle at z = 103.5
        moveY = 1;
        wantJump = z >= 100.6 && z <= 103.2;
      } else {
        moveY = 1;
      }
    } else if (z < 149) {
      // 5. Rotating Chamber: wait on turntable until locked at 90°, then cross
      if (z >= 130.6 && z <= 135.5 && rotatingAngleDeg < 88) {
        moveX = 0;
        moveY = 0;
      } else {
        moveY = 1;
        if (z < 128.0) {
          wantJump = true;
        }
      }
    } else if (z < 195.8) {
      // 6. Chaos Corridor
      if (this.sawChaosCatch) {
        if (z < 176.0 && Math.abs(x) > 0.45) {
          // Strafe cleanly left to x = 0 (safe with fixed camera auto-align)
          moveX = this.centerSteer(x, 1.0);
          moveY = 0;
        } else if (z < 175.6 && rotatingAngleDeg < 88) {
          // Wait briefly on catch deck edge until rotating bridge aligns
          moveX = 0;
          moveY = 0;
        } else {
          moveY = 1;
          if (z < 185.0) {
            moveX = this.centerSteer(x, 0.55);
          }
        }
      } else if (this.sawChaosWall) {
        // Run along the +X thermal wall
        moveY = 1;
      } else {
        moveY = 1;
      }
    } else {
      // 7. Final Escape: straight into the exit gate at z = 203.0
      moveY = 1;
      moveX = this.centerSteer(x, 0.5);
    }

    const jumpPressed = wantJump && !this.wasJumpWanted;
    this.wasJumpWanted = wantJump;

    return {
      moveX,
      moveY,
      jumpHeld: wantJump,
      jumpPressed,
      lookDeltaX: manualCameraInput.lookDeltaX,
      lookDeltaY: manualCameraInput.lookDeltaY,
      zoomDelta: manualCameraInput.zoomDelta,
      isPointerOrbiting: manualCameraInput.isPointerOrbiting,
    };
  }

  private centerSteer(x: number, strength: number): number {
    if (Math.abs(x) < 0.15) return 0;
    const raw = -x * 1.15 * strength;
    return Math.max(-1, Math.min(1, raw));
  }
}
