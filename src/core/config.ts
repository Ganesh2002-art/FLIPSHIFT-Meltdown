/**
 * Centralized tunable parameters for FLIPSHIFT M2 Hybrid World Flip Technical Spike.
 * Strictly deterministic: no randomness, no Meltdown hazards, no scoring or collectibles.
 */
export const M1_CONFIG = {
  sim: {
    fixedStepSeconds: 1 / 60,
    maxFrameDeltaSeconds: 0.05,
    maxSubStepsPerFrame: 5,
    hudPublishIntervalMs: 33,
  },
  physics: {
    gravityMagnitude: 24,
    gravityY: -24,
    keepDistance: 0.05,
    keepContactTolerance: 0.12,
    maxSlopeDegrees: 52,
    maxStepHeight: 0.36,
    penetrationRecoverySpeed: 1.5,
    maxCastIterations: 10,
    characterMass: 1,
  },
  player: {
    capsuleHeight: 1.8,
    capsuleRadius: 0.42,
    spawnPosition: { x: 0, y: 1.35, z: 0 },
    maxRunSpeed: 7.4,
    groundAcceleration: 52,
    groundDeceleration: 44,
    airAcceleration: 18,
    airDrag: 1.2,
    jumpHeight: 2.35,
    coyoteTimeSeconds: 0.12,
    jumpBufferSeconds: 0.14,
    turnSpeedRadians: 14,
    fallOutY: -12,
    fallOutX: 20,
    fallOutZ: 28,
    landingSquashDuration: 0.14,
    landingSquashAmount: 0.16,
  },
  camera: {
    fovRadians: 0.92,
    defaultDistance: 8.2,
    minDistance: 4.0,
    maxDistance: 14.5,
    zoomStep: 0.75,
    defaultPitchRadians: 0.36,
    minPitchRadians: 0.08,
    maxPitchRadians: 1.18,
    targetHeightOffset: 0.55,
    positionFollowRate: 11,
    lookAtFollowRate: 15,
    autoAlignRate: 1.9,
    autoAlignDelaySeconds: 1.35,
    mouseSensitivityX: 0.0062,
    mouseSensitivityY: 0.0052,
    collisionMargin: 0.45,
    collisionMinDistance: 1.6,
  },
  arena: {
    floorThickness: 1.0,
    wallHeight: 3.2,
    wallThickness: 0.8,
  },
} as const;

export const M2_CONFIG = {
  flip: {
    warningSeconds: 0.45,
    transitionSeconds: 0.42,
    stabilizeSeconds: 0.18,
    hitstopSeconds: 0.055,
    /** Dot product threshold (~30° steps, 3 rebuilds per 90° flip) reducing WASM shape churn while preserving intermediate collision orientation. */
    capsuleSwapDotThreshold: 0.86,
  },
  rotatingPlatform: {
    /** Explicit world-space pivot axle position (flush with spawn bridge at 90°). */
    pivot: { x: -4.2, y: -0.4, z: 10.6 },
    /** Platform deck dimensions extending outward from the pivot toward +Z/+X. */
    deckWidth: 7.2,
    deckHeight: 0.8,
    deckDepth: 3.8,
    /** Deck local offset from pivot so centered (0) and far off-center (+3.0m) are clear. */
    deckLocalOffset: { x: 0, y: 0, z: 0 },
    warningSeconds: 0.9,
    rotateSeconds: 1.8,
    targetAngleRadians: Math.PI / 2,
  },
  looseCube: {
    size: 0.9,
    mass: 2.0,
    restitution: 0.06,
    friction: 0.65,
    spawnPosition: { x: 3.5, y: 0.55, z: 2.0 },
  },
} as const;

export const MELTDOWN_CONFIG = {
  spawnPosition: { x: 0, y: 1.35, z: 0 },
  exitZ: 203.0,
  bounds: {
    minX: -16,
    maxX: 16,
    minY: -10,
    maxY: 20,
    minZ: -12,
    maxZ: 222,
  },
  crumbling: {
    warningSeconds: 0.75,
    fallSeconds: 0.75,
    respawnSeconds: 2.2,
    fallSpeed: 14.0,
    shakeAmplitude: 0.065,
  },
  heatVent: {
    idleSeconds: 2.0,
    warningSeconds: 0.8,
    activeSeconds: 1.2,
    pushSpeed: 5.5,
  },
  rotating: {
    warningSeconds: 0.9,
    rotateSeconds: 1.8,
    targetAngleRadians: Math.PI / 2,
  },
  medals: {
    goldSeconds: 40.0,
    silverSeconds: 52.0,
  },
  chaosBannerDurationSeconds: 2.4,
  looseCube: {
    size: 0.9,
    mass: 2.0,
    restitution: 0.06,
    friction: 0.65,
    spawnPosition: { x: 2.4, y: 1.18, z: 92.2 },
  },
} as const;
