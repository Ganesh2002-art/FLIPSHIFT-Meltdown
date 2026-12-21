import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import type { Scene } from '@babylonjs/core/scene';
import { MELTDOWN_CONFIG } from '../core/config';

export type HeatVentPhase = 'idle' | 'warning' | 'active';

export interface HeatVentOptions {
  name: string;
  /** World-space center of the active airflow push volume. */
  volumeCenter: { x: number; y: number; z: number };
  /** Full extents of the active airflow push volume. */
  volumeSize: { w: number; h: number; d: number };
  /** Unit world-space push direction. */
  pushDirection: { x: number; y: number; z: number };
  /** Deterministic starting offset inside the idle->warning->active loop (seconds). */
  phaseOffsetSeconds: number;
  idleSeconds?: number;
  warningSeconds?: number;
  activeSeconds?: number;
  pushSpeed?: number;
  onErupt?: (center: Vector3) => void;
}

/**
 * Deterministic, telegraphed heat vent hazard with readable greybox airflow volume.
 * Cycles strictly through idle -> warning -> active using fixed time and phase offset.
 */
export class HeatVentHazard {
  public readonly nozzleMesh: AbstractMesh;
  public readonly beamMesh: AbstractMesh;
  public readonly laneGuideMesh: AbstractMesh;

  private readonly nozzleMat: StandardMaterial;
  private readonly beamMat: StandardMaterial;
  private readonly laneMat: StandardMaterial;
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly min: Vector3;
  private readonly max: Vector3;
  private readonly pushDir: Vector3;
  private readonly idleSeconds: number;
  private readonly warningSeconds: number;
  private readonly activeSeconds: number;
  private readonly cycleSeconds: number;
  private readonly basePhaseOffsetSeconds: number;
  private dynamicPhaseOffsetSeconds = 0;
  private readonly pushSpeed: number;
  private readonly volumeCenter: Vector3;
  private readonly onErupt?: (center: Vector3) => void;

  private elapsed = 0;
  private phase: HeatVentPhase = 'idle';

  constructor(scene: Scene, options: HeatVentOptions) {
    this.idleSeconds = options.idleSeconds ?? MELTDOWN_CONFIG.heatVent.idleSeconds;
    this.warningSeconds = options.warningSeconds ?? MELTDOWN_CONFIG.heatVent.warningSeconds;
    this.activeSeconds = options.activeSeconds ?? MELTDOWN_CONFIG.heatVent.activeSeconds;
    this.cycleSeconds = this.idleSeconds + this.warningSeconds + this.activeSeconds;
    this.basePhaseOffsetSeconds =
      ((options.phaseOffsetSeconds % this.cycleSeconds) + this.cycleSeconds) % this.cycleSeconds;
    this.pushSpeed = options.pushSpeed ?? MELTDOWN_CONFIG.heatVent.pushSpeed;
    this.volumeCenter = new Vector3(
      options.volumeCenter.x,
      options.volumeCenter.y,
      options.volumeCenter.z,
    );
    this.onErupt = options.onErupt;

    this.pushDir = new Vector3(
      options.pushDirection.x,
      options.pushDirection.y,
      options.pushDirection.z,
    ).normalize();

    this.min = new Vector3(
      options.volumeCenter.x - options.volumeSize.w * 0.5,
      options.volumeCenter.y - options.volumeSize.h * 0.5,
      options.volumeCenter.z - options.volumeSize.d * 0.5,
    );
    this.max = new Vector3(
      options.volumeCenter.x + options.volumeSize.w * 0.5,
      options.volumeCenter.y + options.volumeSize.h * 0.5,
      options.volumeCenter.z + options.volumeSize.d * 0.5,
    );

    this.nozzleMat = new StandardMaterial(`${options.name}_nozzle_mat`, scene);
    this.nozzleMat.diffuseColor = new Color3(0.11, 0.14, 0.2);
    this.nozzleMat.specularColor = new Color3(0.42, 0.48, 0.58);
    this.nozzleMat.specularPower = 48;
    this.disposables.push(this.nozzleMat);

    this.beamMat = new StandardMaterial(`${options.name}_beam_mat`, scene);
    this.beamMat.diffuseColor = new Color3(1.0, 0.42, 0.14);
    this.beamMat.emissiveColor = new Color3(1.0, 0.34, 0.08);
    this.beamMat.disableLighting = true;
    this.beamMat.alpha = 0.0;
    this.disposables.push(this.beamMat);

    this.laneMat = new StandardMaterial(`${options.name}_lane_mat`, scene);
    this.laneMat.diffuseColor = new Color3(0.14, 0.12, 0.14);
    this.laneMat.emissiveColor = new Color3(0.14, 0.06, 0.02);
    this.disposables.push(this.laneMat);

    // Vent nozzle box sitting flush on the upstream edge of the push volume
    const nozzlePos = new Vector3(
      options.volumeCenter.x - this.pushDir.x * (options.volumeSize.w * 0.5 + 0.25),
      options.volumeCenter.y - this.pushDir.y * (options.volumeSize.h * 0.5 + 0.25),
      options.volumeCenter.z - this.pushDir.z * (options.volumeSize.d * 0.5 + 0.25),
    );
    const isHorizontalX = Math.abs(this.pushDir.x) > 0.7;
    this.nozzleMesh = MeshBuilder.CreateBox(
      `${options.name}_nozzle`,
      isHorizontalX
        ? { width: 0.65, height: 1.6, depth: options.volumeSize.d * 0.92 }
        : { width: options.volumeSize.w * 0.92, height: 0.65, depth: options.volumeSize.d * 0.92 },
      scene,
    );
    this.nozzleMesh.position.copyFrom(nozzlePos);
    this.nozzleMesh.material = this.nozzleMat;

    // Painted warning lane strip flush on the supporting floor/wall underneath the jet
    this.laneGuideMesh = MeshBuilder.CreateBox(
      `${options.name}_lane`,
      isHorizontalX
        ? { width: options.volumeSize.w, height: 0.03, depth: options.volumeSize.d }
        : { width: 0.04, height: options.volumeSize.h, depth: options.volumeSize.d },
      scene,
    );
    if (isHorizontalX) {
      this.laneGuideMesh.position.set(
        options.volumeCenter.x,
        this.min.y + 0.02,
        options.volumeCenter.z,
      );
    } else {
      // Wall-mounted vent along +X wall (x = max.x)
      this.laneGuideMesh.position.set(
        this.max.x - 0.025,
        options.volumeCenter.y,
        options.volumeCenter.z,
      );
    }
    this.laneGuideMesh.material = this.laneMat;

    // Translucent greybox airflow jet beam
    this.beamMesh = MeshBuilder.CreateBox(
      `${options.name}_beam`,
      {
        width: options.volumeSize.w * 0.98,
        height: options.volumeSize.h * 0.65,
        depth: options.volumeSize.d * 0.82,
      },
      scene,
    );
    this.beamMesh.position.set(
      options.volumeCenter.x,
      options.volumeCenter.y,
      options.volumeCenter.z,
    );
    this.beamMesh.material = this.beamMat;
    this.beamMesh.isPickable = false;
    this.beamMesh.setEnabled(false);

    this.evaluatePhase(0);
  }

  public getPhase(): HeatVentPhase {
    return this.phase;
  }

  public isActive(): boolean {
    return this.phase === 'active';
  }

  /**
   * Advances the deterministic vent cycle and writes velocity delta into outPush
   * if the player is inside the active airflow volume.
   */
  public step(dt: number, playerCenter: Vector3, outPush: Vector3): boolean {
    this.elapsed += dt;
    this.evaluatePhase(this.elapsed);

    if (this.phase !== 'active') {
      return false;
    }

    const inside =
      playerCenter.x >= this.min.x &&
      playerCenter.x <= this.max.x &&
      playerCenter.y >= this.min.y &&
      playerCenter.y <= this.max.y &&
      playerCenter.z >= this.min.z &&
      playerCenter.z <= this.max.z;

    if (inside) {
      outPush.x += this.pushDir.x * this.pushSpeed;
      outPush.y += this.pushDir.y * this.pushSpeed;
      outPush.z += this.pushDir.z * this.pushSpeed;
      return true;
    }
    return false;
  }

  private evaluatePhase(simTime: number): void {
    const prevPhase = this.phase;
    const totalOffset = this.basePhaseOffsetSeconds + this.dynamicPhaseOffsetSeconds;
    const t = (((simTime + totalOffset) % this.cycleSeconds) + this.cycleSeconds) % this.cycleSeconds;
    if (t < this.idleSeconds) {
      this.phase = 'idle';
      this.nozzleMat.diffuseColor.set(0.11, 0.14, 0.2);
      this.nozzleMat.emissiveColor.set(0.02, 0.02, 0.04);
      this.laneMat.diffuseColor.set(0.14, 0.12, 0.14);
      this.laneMat.emissiveColor.set(0.08, 0.04, 0.02);
      this.beamMesh.setEnabled(false);
    } else if (t < this.idleSeconds + this.warningSeconds) {
      this.phase = 'warning';
      const warnProgress = (t - this.idleSeconds) / Math.max(0.01, this.warningSeconds);
      const pulse = 0.5 + 0.5 * Math.sin(warnProgress * Math.PI * 10);
      const intensity = 0.45 + warnProgress * 0.55;
      this.nozzleMat.diffuseColor.set(0.98, 0.62, 0.14);
      this.nozzleMat.emissiveColor.set(0.95 * intensity * (0.6 + 0.4 * pulse), 0.48 * intensity, 0.06);
      this.laneMat.diffuseColor.set(0.95, 0.58, 0.14);
      this.laneMat.emissiveColor.set(0.85 * intensity * (0.55 + 0.45 * pulse), 0.36 * intensity, 0.04);
      // Soft faint telegraph shimmer preview inside the nozzle lane during the 0.8s charge
      this.beamMesh.setEnabled(true);
      this.beamMat.alpha = 0.06 + warnProgress * 0.14 * pulse;
      this.beamMat.emissiveColor.set(1.0, 0.72, 0.2);
    } else {
      this.phase = 'active';
      const shimmer = 0.5 + 0.5 * Math.sin((t - this.idleSeconds - this.warningSeconds) * 38);
      this.nozzleMat.diffuseColor.set(1.0, 0.32, 0.14);
      this.nozzleMat.emissiveColor.set(0.98, 0.24, 0.06);
      this.laneMat.diffuseColor.set(1.0, 0.34, 0.14);
      this.laneMat.emissiveColor.set(0.75, 0.18, 0.04);
      this.beamMesh.setEnabled(true);
      this.beamMat.alpha = 0.42 + shimmer * 0.24;
      this.beamMat.emissiveColor.set(1.0, 0.36 + shimmer * 0.22, 0.08);
      if (prevPhase === 'warning' && simTime > 0) {
        this.onErupt?.(this.volumeCenter);
      }
    }
  }

  public reset(randomizePhase = false): void {
    this.elapsed = 0;
    this.dynamicPhaseOffsetSeconds = randomizePhase ? Math.random() * this.cycleSeconds : 0;
    this.evaluatePhase(0);
  }

  public dispose(): void {
    this.nozzleMesh.dispose();
    this.beamMesh.dispose();
    this.laneGuideMesh.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
