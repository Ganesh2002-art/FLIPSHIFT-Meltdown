import { Color3 } from '@babylonjs/core/Maths/math.color';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';

export interface SHIFTlingModelResult {
  root: TransformNode;
  materials: StandardMaterial[];
  meshes: AbstractMesh[];
  setGravityPolarity: (blend: number) => void;
  updatePose: (stridePhase: number, speedRatio: number, airborne: boolean) => void;
}

/**
 * Procedural visual-only model builder for SHIFTling — an original compact
 * gravity creature attached as a child of PlayerController.visualPivot.
 *
 * Dimensions are authored strictly inside the existing collider footprint
 * (capsuleHeight = 1.8m -> y in [-0.90, +0.90], capsuleRadius = 0.42m),
 * facing +Z with +Y up. No physics bodies or colliders are created here.
 */
export function buildSHIFTlingModel(scene: Scene, parent: TransformNode): SHIFTlingModelResult {
  const root = new TransformNode('shiftling_visual_root', scene);
  root.parent = parent;

  const materials: StandardMaterial[] = [];
  const meshes: AbstractMesh[] = [];
  const earPivots: Array<{ node: TransformNode; side: number }> = [];
  const armPivots: Array<{ node: TransformNode; side: number }> = [];
  const legPivots: Array<{ node: TransformNode; side: number }> = [];

  const registerMesh = (mesh: AbstractMesh, mat: StandardMaterial, receiveShadows = true): AbstractMesh => {
    mesh.material = mat;
    mesh.receiveShadows = receiveShadows;
    mesh.isPickable = false;
    meshes.push(mesh);
    return mesh;
  };

  // --- Shared reusable materials (6 total for low mobile draw/state overhead) ---
  const bodyMat = new StandardMaterial('mat_shiftling_body', scene);
  bodyMat.diffuseColor = new Color3(0.08, 0.62, 0.62);
  bodyMat.specularColor = new Color3(0.32, 0.48, 0.48);
  bodyMat.specularPower = 28;
  bodyMat.emissiveColor = new Color3(0.015, 0.1, 0.11);
  materials.push(bodyMat);

  const bellyMat = new StandardMaterial('mat_shiftling_belly', scene);
  bellyMat.diffuseColor = new Color3(0.14, 0.74, 0.72);
  bellyMat.specularColor = new Color3(0.28, 0.42, 0.42);
  bellyMat.specularPower = 24;
  bellyMat.emissiveColor = new Color3(0.02, 0.12, 0.12);
  materials.push(bellyMat);

  const darkMat = new StandardMaterial('mat_shiftling_dark', scene);
  darkMat.diffuseColor = new Color3(0.09, 0.14, 0.19);
  darkMat.specularColor = new Color3(0.55, 0.65, 0.72);
  darkMat.specularPower = 48;
  darkMat.emissiveColor = new Color3(0.02, 0.04, 0.06);
  materials.push(darkMat);

  const accentMat = new StandardMaterial('mat_shiftling_accent', scene);
  accentMat.diffuseColor = new Color3(0.96, 0.49, 0.16);
  accentMat.specularColor = new Color3(0.35, 0.25, 0.18);
  accentMat.specularPower = 24;
  accentMat.emissiveColor = new Color3(0.22, 0.08, 0.015);
  materials.push(accentMat);

  const cyanGlowMat = new StandardMaterial('mat_shiftling_cyan_glow', scene);
  cyanGlowMat.diffuseColor = new Color3(0.14, 0.92, 1.0);
  cyanGlowMat.specularColor = new Color3(0.85, 0.98, 1.0);
  cyanGlowMat.emissiveColor = new Color3(0.18, 0.95, 1.0);
  materials.push(cyanGlowMat);

  const normalDiffuse = new Color3(0.14, 0.92, 1.0);
  const normalEmissive = new Color3(0.18, 0.95, 1.0);
  const flippedDiffuse = new Color3(1.0, 0.36, 0.25);
  const flippedEmissive = new Color3(1.0, 0.32, 0.18);
  const setGravityPolarity = (blend: number): void => {
    const t = Math.max(0, Math.min(1, blend));
    Color3.LerpToRef(normalDiffuse, flippedDiffuse, t, cyanGlowMat.diffuseColor);
    Color3.LerpToRef(normalEmissive, flippedEmissive, t, cyanGlowMat.emissiveColor);
  };

  const highlightMat = new StandardMaterial('mat_shiftling_highlight', scene);
  highlightMat.diffuseColor = new Color3(0.96, 0.99, 1.0);
  highlightMat.emissiveColor = new Color3(0.85, 0.95, 1.0);
  highlightMat.disableLighting = true;
  materials.push(highlightMat);

  // --- 1. Compact rounded body & head dome ---
  const torso = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_torso',
      { diameterX: 0.84, diameterY: 0.82, diameterZ: 0.76, segments: 10 },
      scene,
    ),
    bodyMat,
  );
  torso.parent = root;
  torso.position.set(0, -0.1, 0);

  // Soft lighter turquoise front chest shell for friendly toy-like shading
  const chestPlate = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_chest_shell',
      { diameterX: 0.64, diameterY: 0.56, diameterZ: 0.34, segments: 8 },
      scene,
    ),
    bellyMat,
  );
  chestPlate.parent = root;
  chestPlate.position.set(0, -0.1, 0.23);

  // Rounded oversized creature head overlapping seamlessly into torso
  const head = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_head',
      { diameterX: 0.8, diameterY: 0.68, diameterZ: 0.74, segments: 10 },
      scene,
    ),
    bodyMat,
  );
  head.parent = root;
  head.position.set(0, 0.35, 0.01);

  // Subtle orange neck collar trim linking head & torso cleanly
  const collar = registerMesh(
    MeshBuilder.CreateTorus(
      'shiftling_collar',
      { diameter: 0.71, thickness: 0.052, tessellation: 14 },
      scene,
    ),
    accentMat,
  );
  collar.parent = root;
  collar.position.set(0, 0.12, 0.01);
  collar.scaling.set(1, 1, 0.92);

  // Cute rounded antenna-fin ears with orange tips (memorable silhouette from front & back)
  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'l' : 'r';
    const earPivot = new TransformNode(`shiftling_ear_${label}_pivot`, scene);
    earPivot.parent = root;
    earPivot.position.set(side * 0.24, 0.61, -0.02);
    earPivot.rotation.set(-0.18, 0, -side * 0.42);
    earPivots.push({ node: earPivot, side });

    const earStem = registerMesh(
      MeshBuilder.CreateCapsule(
        `shiftling_ear_${label}`,
        { height: 0.24, radius: 0.078, tessellation: 10, subdivisions: 2 },
        scene,
      ),
      bodyMat,
    );
    earStem.parent = earPivot;
    earStem.position.set(0, 0.1, 0);

    const earTip = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_ear_tip_${label}`,
        { diameter: 0.12, segments: 10 },
        scene,
      ),
      accentMat,
    );
    earTip.parent = earPivot;
    earTip.position.set(0, 0.22, 0);
  }

  // --- 2. Face visor + large expressive cyan eyes (+Z forward) ---
  const faceMask = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_face_mask',
      { diameterX: 0.64, diameterY: 0.36, diameterZ: 0.24, segments: 12 },
      scene,
    ),
    darkMat,
    false,
  );
  faceMask.parent = root;
  faceMask.position.set(0, 0.35, 0.295);

  // Luminous visor rim band framing the face mask (shifts Electric Cyan <-> Solar Coral)
  const visorBand = registerMesh(
    MeshBuilder.CreateTorus(
      'shiftling_visor_band',
      { diameter: 0.56, thickness: 0.036, tessellation: 18 },
      scene,
    ),
    cyanGlowMat,
    false,
  );
  visorBand.parent = root;
  visorBand.position.set(0, 0.35, 0.345);
  visorBand.rotation.x = Math.PI / 2;
  visorBand.scaling.set(1.16, 0.42, 0.68);

  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'l' : 'r';

    // Large luminous cyan eye
    const eye = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_eye_${label}`,
        { diameterX: 0.19, diameterY: 0.22, diameterZ: 0.1, segments: 12 },
        scene,
      ),
      cyanGlowMat,
      false,
    );
    eye.parent = root;
    eye.position.set(side * 0.155, 0.365, 0.368);
    eye.rotation.set(0, side * 0.22, -side * 0.08);

    // Inner expressive pupil
    const pupil = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_pupil_${label}`,
        { diameterX: 0.075, diameterY: 0.095, diameterZ: 0.05, segments: 8 },
        scene,
      ),
      darkMat,
      false,
    );
    pupil.parent = eye;
    pupil.position.set(-side * 0.015, -0.01, 0.032);

    // Bright catchlight glint for lively, cute appeal
    const glint = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_eye_glint_${label}`,
        { diameter: 0.045, segments: 6 },
        scene,
      ),
      highlightMat,
      false,
    );
    glint.parent = eye;
    glint.position.set(side * 0.035, 0.05, 0.042);

    // Subtle warm orange cheek accent
    const cheek = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_cheek_${label}`,
        { diameterX: 0.095, diameterY: 0.055, diameterZ: 0.05, segments: 8 },
        scene,
      ),
      accentMat,
      false,
    );
    cheek.parent = root;
    cheek.position.set(side * 0.255, 0.24, 0.315);
  }

  // --- 3. Glowing circular gravity core (front torso + echoed dorsal node for 3rd-person view) ---
  const frontCorePivot = new TransformNode('shiftling_core_front_pivot', scene);
  frontCorePivot.parent = root;
  frontCorePivot.position.set(0, -0.1, 0.395);

  const coreHousing = registerMesh(
    MeshBuilder.CreateTorus(
      'shiftling_core_housing',
      { diameter: 0.28, thickness: 0.046, tessellation: 14 },
      scene,
    ),
    darkMat,
  );
  coreHousing.parent = frontCorePivot;
  coreHousing.rotation.x = Math.PI / 2;

  const coreAccentRing = registerMesh(
    MeshBuilder.CreateTorus(
      'shiftling_core_accent_ring',
      { diameter: 0.215, thickness: 0.02, tessellation: 12 },
      scene,
    ),
    accentMat,
    false,
  );
  coreAccentRing.parent = frontCorePivot;
  coreAccentRing.rotation.x = Math.PI / 2;
  coreAccentRing.position.z = 0.012;

  const coreOrb = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_core_orb',
      { diameter: 0.17, segments: 8 },
      scene,
    ),
    cyanGlowMat,
    false,
  );
  coreOrb.parent = frontCorePivot;
  coreOrb.scaling.set(1, 1, 0.55);
  coreOrb.position.z = 0.012;

  // Rear dorsal stabilizer pack so behind-the-back camera clearly sees forward orientation & core glow
  const backPack = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_back_pod',
      { diameterX: 0.48, diameterY: 0.44, diameterZ: 0.24, segments: 8 },
      scene,
    ),
    darkMat,
  );
  backPack.parent = root;
  backPack.position.set(0, -0.02, -0.32);

  const backCoreRing = registerMesh(
    MeshBuilder.CreateTorus(
      'shiftling_back_core_ring',
      { diameter: 0.24, thickness: 0.03, tessellation: 12 },
      scene,
    ),
    accentMat,
    false,
  );
  backCoreRing.parent = root;
  backCoreRing.rotation.x = Math.PI / 2;
  backCoreRing.position.set(0, -0.02, -0.43);

  const backCoreOrb = registerMesh(
    MeshBuilder.CreateSphere(
      'shiftling_back_core_orb',
      { diameter: 0.16, segments: 8 },
      scene,
    ),
    cyanGlowMat,
    false,
  );
  backCoreOrb.parent = root;
  backCoreOrb.scaling.set(1, 1, 0.45);
  backCoreOrb.position.set(0, -0.02, -0.44);

  // Subtle tilted orbital gravity ring framing the torso (tight inside silhouette)
  const orbitRing = registerMesh(
    MeshBuilder.CreateTorus(
      'shiftling_orbit_ring',
      { diameter: 0.96, thickness: 0.028, tessellation: 18 },
      scene,
    ),
    cyanGlowMat,
    false,
  );
  orbitRing.parent = root;
  orbitRing.position.set(0, -0.08, 0);
  orbitRing.rotation.set(0.24, 0, -0.22);

  // --- 4. Small articulated arms ---
  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'l' : 'r';

    const shoulderPivot = new TransformNode(`shiftling_arm_${label}_shoulder`, scene);
    shoulderPivot.parent = root;
    shoulderPivot.position.set(side * 0.39, 0.03, 0.02);
    // Positive Z rotation for +X right arm tilts -Y outward away from rounded torso
    shoulderPivot.rotation.set(0.08, 0, side * 0.42);
    armPivots.push({ node: shoulderPivot, side });

    const shoulderCap = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_shoulder_${label}`,
        { diameter: 0.155, segments: 7 },
        scene,
      ),
      accentMat,
    );
    shoulderCap.parent = shoulderPivot;

    const upperArm = registerMesh(
      MeshBuilder.CreateCapsule(
        `shiftling_upper_arm_${label}`,
        { height: 0.24, radius: 0.078, tessellation: 8, subdivisions: 1 },
        scene,
      ),
      bodyMat,
    );
    upperArm.parent = shoulderPivot;
    upperArm.position.set(0, -0.13, 0);

    const elbowPivot = new TransformNode(`shiftling_arm_${label}_elbow`, scene);
    elbowPivot.parent = shoulderPivot;
    elbowPivot.position.set(0, -0.24, 0.01);
    elbowPivot.rotation.set(-0.34, 0, -side * 0.18);

    const cuff = registerMesh(
      MeshBuilder.CreateTorus(
        `shiftling_cuff_${label}`,
        { diameter: 0.155, thickness: 0.028, tessellation: 10 },
        scene,
      ),
      accentMat,
    );
    cuff.parent = elbowPivot;
    cuff.position.set(0, -0.02, 0);

    const hand = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_hand_${label}`,
        { diameterX: 0.16, diameterY: 0.15, diameterZ: 0.17, segments: 7 },
        scene,
      ),
      darkMat,
    );
    hand.parent = elbowPivot;
    hand.position.set(0, -0.09, 0.01);

    const palmDot = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_palm_dot_${label}`,
        { diameter: 0.055, segments: 6 },
        scene,
      ),
      cyanGlowMat,
      false,
    );
    palmDot.parent = hand;
    palmDot.position.set(-side * 0.03, -0.05, 0.04);
  }

  // --- 5. Short magnetic feet (bottom strictly flush at local y = -0.90) ---
  for (const side of [-1, 1] as const) {
    const label = side < 0 ? 'l' : 'r';

    const hipPivot = new TransformNode(`shiftling_leg_${label}_hip`, scene);
    hipPivot.parent = root;
    hipPivot.position.set(side * 0.185, -0.45, 0);
    legPivots.push({ node: hipPivot, side });

    const leg = registerMesh(
      MeshBuilder.CreateCylinder(
        `shiftling_leg_${label}`,
        { diameterTop: 0.2, diameterBottom: 0.18, height: 0.31, tessellation: 12 },
        scene,
      ),
      bodyMat,
    );
    leg.parent = hipPivot;
    leg.position.set(0, -0.155, 0);

    // Rounded magnetic boot shell: height 0.16 centered at -0.37 -> bottom y = -0.45 - 0.37 - 0.08 = -0.90
    const boot = registerMesh(
      MeshBuilder.CreateBox(
        `shiftling_boot_${label}`,
        { width: 0.23, height: 0.14, depth: 0.32 },
        scene,
      ),
      darkMat,
    );
    boot.parent = hipPivot;
    boot.position.set(0, -0.36, 0.045);

    const bootToe = registerMesh(
      MeshBuilder.CreateSphere(
        `shiftling_boot_toe_${label}`,
        { diameterX: 0.23, diameterY: 0.14, diameterZ: 0.18, segments: 10 },
        scene,
      ),
      darkMat,
    );
    bootToe.parent = hipPivot;
    bootToe.position.set(0, -0.36, 0.18);

    const toeStrap = registerMesh(
      MeshBuilder.CreateBox(
        `shiftling_boot_strap_${label}`,
        { width: 0.245, height: 0.048, depth: 0.1 },
        scene,
      ),
      accentMat,
    );
    toeStrap.parent = hipPivot;
    toeStrap.position.set(0, -0.295, 0.09);

    // Glowing cyan magnetic sole pad flush at y = -0.90
    const sole = registerMesh(
      MeshBuilder.CreateBox(
        `shiftling_mag_sole_${label}`,
        { width: 0.21, height: 0.025, depth: 0.31 },
        scene,
      ),
      cyanGlowMat,
      false,
    );
    sole.parent = hipPivot;
    sole.position.set(0, -0.4375, 0.055);
  }

  const updatePose = (stridePhase: number, speedRatio: number, airborne: boolean): void => {
    const clampedSpeed = Math.max(0, Math.min(1.25, speedRatio));
    const swing = Math.sin(stridePhase);
    for (const { node, side } of legPivots) {
      node.rotation.x = airborne ? side * 0.28 : swing * side * 0.56 * clampedSpeed;
    }
    for (const { node, side } of armPivots) {
      node.rotation.x = airborne ? -0.35 : 0.08 - swing * side * 0.5 * clampedSpeed;
      node.rotation.z = side * (airborne ? 0.62 : 0.42 + clampedSpeed * 0.08);
    }
    for (const { node, side } of earPivots) {
      node.rotation.x = -0.18 - clampedSpeed * 0.34 - (airborne ? 0.18 : 0);
      node.rotation.z = -side * (0.42 + clampedSpeed * 0.08);
    }
  };

  // Ensure initial local matrices compute cleanly for bounding/shadow checks
  root.computeWorldMatrix(true);

  return { root, materials, meshes, setGravityPolarity, updatePose };
}
