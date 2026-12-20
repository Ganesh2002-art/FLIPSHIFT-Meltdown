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
import type { GravityAxisId } from '../core/types';

export interface PolarityPlatformOptions {
  name: string;
  /** Gravity axis where this platform is physically solid ('-Y' = Cyan, '+X' = Solar Coral). */
  solidAxis: GravityAxisId;
  position: { x: number; y: number; z: number };
  size: { w: number; h: number; d: number };
}

/**
 * Gravity-reactive polarity platform:
 * - '-Y' (Electric Cyan): solid in normal gravity, translucent ghost when flipped.
 * - '+X' (Solar Coral): translucent ghost in normal gravity, solid when flipped.
 *
 * Uses a single reusable Havok ANIMATED body moved far out of bounds when inactive
 * so zero physics shapes are destroyed or recreated during gravity flips.
 */
export class PolarityPlatform {
  public readonly mesh: AbstractMesh;
  public readonly solidAxis: GravityAxisId;

  private readonly colliderNode: TransformNode;
  private readonly body: PhysicsBody;
  private readonly shape: PhysicsShapeBox;
  private readonly deckMat: StandardMaterial;
  private readonly edgeMat: StandardMaterial;
  private readonly disposables: Array<{ dispose(): void }> = [];

  private readonly restPos: Vector3;
  private readonly hiddenPos: Vector3;
  private readonly identityQuat = Quaternion.Identity();
  private readonly isCyan: boolean;
  private active = false;

  constructor(scene: Scene, options: PolarityPlatformOptions) {
    this.solidAxis = options.solidAxis;
    this.isCyan = options.solidAxis === '-Y';
    this.restPos = new Vector3(options.position.x, options.position.y, options.position.z);
    this.hiddenPos = new Vector3(options.position.x, -220, options.position.z);

    this.deckMat = new StandardMaterial(`${options.name}_deck_mat`, scene);
    this.deckMat.specularColor = new Color3(0.4, 0.45, 0.55);
    this.deckMat.specularPower = 40;
    this.disposables.push(this.deckMat);

    this.edgeMat = new StandardMaterial(`${options.name}_edge_mat`, scene);
    this.edgeMat.disableLighting = true;
    this.disposables.push(this.edgeMat);

    this.mesh = MeshBuilder.CreateBox(
      options.name,
      { width: options.size.w, height: options.size.h, depth: options.size.d },
      scene,
    );
    this.mesh.position.copyFrom(this.restPos);
    this.mesh.rotationQuaternion = Quaternion.Identity();
    this.mesh.material = this.deckMat;
    this.mesh.receiveShadows = true;

    // Glowing perimeter frame strips so polarity stays unmistakable whether solid or ghosted
    const t = 0.14;
    const h = options.size.h + 0.05;
    const frameSpecs = [
      { w: options.size.w + 0.08, h, d: t, x: 0, y: 0, z: options.size.d * 0.5 },
      { w: options.size.w + 0.08, h, d: t, x: 0, y: 0, z: -options.size.d * 0.5 },
      { w: t, h, d: options.size.d + 0.08, x: options.size.w * 0.5, y: 0, z: 0 },
      { w: t, h, d: options.size.d + 0.08, x: -options.size.w * 0.5, y: 0, z: 0 },
    ];
    frameSpecs.forEach((f, idx) => {
      const strip = MeshBuilder.CreateBox(
        `${options.name}_edge_${idx}`,
        { width: f.w, height: f.h, depth: f.d },
        scene,
      );
      strip.parent = this.mesh;
      strip.position.set(f.x, f.y, f.z);
      strip.material = this.edgeMat;
      strip.isPickable = false;
    });

    // Separate invisible collider proxy node so the visual hologram stays visible when phased out
    this.colliderNode = new TransformNode(`${options.name}_collider`, scene);
    this.colliderNode.position.copyFrom(this.restPos);
    this.colliderNode.rotationQuaternion = Quaternion.Identity();

    this.shape = new PhysicsShapeBox(
      Vector3.Zero(),
      Quaternion.Identity(),
      new Vector3(options.size.w, options.size.h, options.size.d),
      scene,
    );
    this.body = new PhysicsBody(this.colliderNode, PhysicsMotionType.ANIMATED, false, scene);
    this.body.shape = this.shape;
    this.body.disablePreStep = false;

    this.applyAxis('-Y', true);
  }

  public isSolid(): boolean {
    return this.active;
  }

  public applyAxis(activeAxis: GravityAxisId, force = false): boolean {
    const shouldBeSolid = activeAxis === this.solidAxis;
    if (!force && shouldBeSolid === this.active) {
      return false;
    }
    this.active = shouldBeSolid;

    if (this.isCyan) {
      if (this.active) {
        this.deckMat.diffuseColor.set(0.05, 0.16, 0.24);
        this.deckMat.emissiveColor.set(0.03, 0.2, 0.28);
        this.deckMat.alpha = 0.96;
        this.edgeMat.emissiveColor.set(0.14, 0.92, 1.0);
        this.edgeMat.alpha = 1.0;
        this.colliderNode.position.copyFrom(this.restPos);
        this.body.shape = this.shape;
        this.body.setTargetTransform(this.restPos, this.identityQuat);
      } else {
        this.deckMat.diffuseColor.set(0.06, 0.18, 0.24);
        this.deckMat.emissiveColor.set(0.04, 0.26, 0.34);
        this.deckMat.alpha = 0.18;
        this.edgeMat.emissiveColor.set(0.12, 0.72, 0.85);
        this.edgeMat.alpha = 0.42;
        this.colliderNode.position.copyFrom(this.hiddenPos);
        this.body.setTargetTransform(this.hiddenPos, this.identityQuat);
      }
    } else {
      if (this.active) {
        this.deckMat.diffuseColor.set(0.24, 0.09, 0.08);
        this.deckMat.emissiveColor.set(0.32, 0.1, 0.06);
        this.deckMat.alpha = 0.96;
        this.edgeMat.emissiveColor.set(1.0, 0.4, 0.26);
        this.edgeMat.alpha = 1.0;
        this.colliderNode.position.copyFrom(this.restPos);
        this.body.shape = this.shape;
        this.body.setTargetTransform(this.restPos, this.identityQuat);
      } else {
        this.deckMat.diffuseColor.set(0.24, 0.09, 0.08);
        this.deckMat.emissiveColor.set(0.3, 0.08, 0.05);
        this.deckMat.alpha = 0.16;
        this.edgeMat.emissiveColor.set(0.88, 0.32, 0.22);
        this.edgeMat.alpha = 0.4;
        this.colliderNode.position.copyFrom(this.hiddenPos);
        this.body.setTargetTransform(this.hiddenPos, this.identityQuat);
      }
    }
    this.body.setLinearVelocity(Vector3.ZeroReadOnly);
    this.body.setAngularVelocity(Vector3.ZeroReadOnly);
    return true;
  }

  public reset(): void {
    this.applyAxis('-Y', true);
  }

  public dispose(): void {
    this.body.dispose();
    this.shape.dispose();
    this.colliderNode.dispose();
    this.mesh.dispose(false, true);
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
