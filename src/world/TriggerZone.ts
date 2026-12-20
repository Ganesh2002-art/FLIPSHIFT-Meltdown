import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { Scene } from '@babylonjs/core/scene';

export interface TriggerZoneOptions {
  name: string;
  center: { x: number; y: number; z: number };
  size: { w: number; h: number; d: number };
  oneShot?: boolean;
  /** Optional glowing floor/frame visual marker color (greybox telegraph). */
  markerColor?: { r: number; g: number; b: number };
  showGate?: boolean;
}

/**
 * Deterministic axis-aligned gameplay trigger volume with optional greybox gate frame.
 */
export class TriggerZone {
  public readonly name: string;
  private readonly min: Vector3;
  private readonly max: Vector3;
  private readonly oneShot: boolean;
  private fired = false;
  private wasInside = false;

  private readonly gateMeshes: AbstractMesh[] = [];
  private gateMat: StandardMaterial | null = null;
  private readonly baseColor: Color3 | null = null;

  constructor(scene: Scene, options: TriggerZoneOptions) {
    this.name = options.name;
    this.oneShot = options.oneShot ?? true;
    this.min = new Vector3(
      options.center.x - options.size.w * 0.5,
      options.center.y - options.size.h * 0.5,
      options.center.z - options.size.d * 0.5,
    );
    this.max = new Vector3(
      options.center.x + options.size.w * 0.5,
      options.center.y + options.size.h * 0.5,
      options.center.z + options.size.d * 0.5,
    );

    if (options.showGate && options.markerColor) {
      const c = options.markerColor;
      this.baseColor = new Color3(c.r, c.g, c.b);
      this.gateMat = new StandardMaterial(`${options.name}_gate_mat`, scene);
      this.gateMat.diffuseColor = this.baseColor.clone();
      this.gateMat.emissiveColor = new Color3(c.r * 0.45, c.g * 0.45, c.b * 0.45);
      this.gateMat.alpha = 0.72;

      const leftPillar = MeshBuilder.CreateBox(
        `${options.name}_pillar_l`,
        { width: 0.28, height: options.size.h, depth: 0.28 },
        scene,
      );
      leftPillar.position.set(this.min.x + 0.14, options.center.y, options.center.z);
      leftPillar.material = this.gateMat;
      leftPillar.isPickable = false;

      const rightPillar = MeshBuilder.CreateBox(
        `${options.name}_pillar_r`,
        { width: 0.28, height: options.size.h, depth: 0.28 },
        scene,
      );
      rightPillar.position.set(this.max.x - 0.14, options.center.y, options.center.z);
      rightPillar.material = this.gateMat;
      rightPillar.isPickable = false;

      const topBar = MeshBuilder.CreateBox(
        `${options.name}_top_bar`,
        { width: options.size.w, height: 0.28, depth: 0.28 },
        scene,
      );
      topBar.position.set(options.center.x, this.max.y - 0.14, options.center.z);
      topBar.material = this.gateMat;
      topBar.isPickable = false;

      this.gateMeshes.push(leftPillar, rightPillar, topBar);
    }
  }

  public check(point: Vector3): boolean {
    const inside =
      point.x >= this.min.x &&
      point.x <= this.max.x &&
      point.y >= this.min.y &&
      point.y <= this.max.y &&
      point.z >= this.min.z &&
      point.z <= this.max.z;

    if (this.oneShot) {
      if (inside && !this.fired) {
        this.fired = true;
        this.wasInside = true;
        if (this.gateMat && this.baseColor) {
          this.gateMat.alpha = 0.22;
          this.gateMat.emissiveColor.set(
            this.baseColor.r * 0.1,
            this.baseColor.g * 0.1,
            this.baseColor.b * 0.1,
          );
        }
        return true;
      }
      this.wasInside = inside;
      return false;
    }

    const entered = inside && !this.wasInside;
    this.wasInside = inside;
    return entered;
  }

  public hasFired(): boolean {
    return this.fired;
  }

  public reset(): void {
    this.fired = false;
    this.wasInside = false;
    if (this.gateMat && this.baseColor) {
      this.gateMat.alpha = 0.72;
      this.gateMat.emissiveColor.set(
        this.baseColor.r * 0.45,
        this.baseColor.g * 0.45,
        this.baseColor.b * 0.45,
      );
    }
  }

  public dispose(): void {
    for (const m of this.gateMeshes) {
      m.dispose();
    }
    this.gateMeshes.length = 0;
    this.gateMat?.dispose();
    this.gateMat = null;
  }
}
