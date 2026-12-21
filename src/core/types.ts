export type GamePhase =
  | 'loading'
  | 'menu'
  | 'playing'
  | 'paused'
  | 'failed'
  | 'completed'
  | 'error';

export type SupportKind = 'grounded' | 'sliding' | 'airborne';

export type FlipPhase = 'idle' | 'warning' | 'transitioning' | 'stabilizing';

export type GravityAxisId = '-Y' | '+X';

export type RotatingPhase = 'idle' | 'warning' | 'rotating' | 'locked';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface InputSnapshot {
  /** Normalized horizontal movement intent: x = right (-1..1), y = forward (-1..1). */
  moveX: number;
  moveY: number;
  /** True while jump button/key is currently held. */
  jumpHeld: boolean;
  /** Edge-triggered jump press consumed on fixed tick. */
  jumpPressed: boolean;
  /** Accumulated camera yaw delta (radians) from mouse drag this frame. */
  lookDeltaX: number;
  /** Accumulated camera pitch delta (radians) from mouse drag this frame. */
  lookDeltaY: number;
  /** Accumulated zoom delta from mouse wheel this frame. */
  zoomDelta: number;
  /** True when the user is actively dragging the mouse to orbit the camera. */
  isPointerOrbiting: boolean;
}

export interface CharacterSupportSnapshot {
  state: SupportKind;
  normal: Vec3;
  surfaceVelocity: Vec3;
  isSurfaceDynamic: boolean;
}

export interface HudSnapshot {
  phase: GamePhase;
  supportState: SupportKind;
  speed: number;
  verticalSpeed: number;
  position: Vec3;
  fps: number;
  attempts: number;
  elapsedSeconds: number;
  completionSeconds: number | null;
  lastFallReason: string | null;
  havokInitMs: number | null;
  havokWasmBytes: number | null;
  simdSupported: boolean;
  controllerBackend: string;
  viewportWidth: number;
  viewportHeight: number;
  isPortrait: boolean;
  errorMessage: string | null;

  // M2 Hybrid World Flip state
  gravityAxis: GravityAxisId;
  gravityVector: Vec3;
  playerUp: Vec3;
  flipPhase: FlipPhase;
  flipTargetLabel: string;
  flipProgress: number;
  flipWarningSecondsLeft: number;
  rotatingPhase: RotatingPhase;
  rotatingAngleDeg: number;
  rotatingWarningSecondsLeft: number;
  ridingRotatingPlatform: boolean;
  looseCubePos: Vec3;
  cycleTestCount: number;
  cycleMaxDrift: number | null;

  // M3 Meltdown Greybox state
  sectionLabel: string;
  levelProgress: number;
  eventBanner: string | null;
  crumblingActiveCount: number;
  heatVentActiveCount: number;
  demoActive: boolean;

  // Audio & Competitive state
  audioMuted: boolean;
  medal: MedalTier;
  worldPercentile: number;
  playerRank: number;
  totalRacers: number;
  ghostStandings: GhostStanding[];
  ghostMarkers: GhostMarker[];
  sectorSplit: SectorSplitSnapshot | null;
  overtakeCue: OvertakeCueSnapshot | null;
  slipstreamActive: boolean;
  slipstreamRival: string | null;
  speedBoostActive: boolean;
  meltdownWallDistance: number;
  pbSeconds: number | null;
  pbGhostEnabled: boolean;
  newPb: boolean;
}

export type MedalTier = 'gold' | 'silver' | 'bronze';

export interface SectorSplitSnapshot {
  sectorLabel: string;
  deltaSeconds: number;
  referenceLabel: string;
  ahead: boolean;
}

export interface OvertakeCueSnapshot {
  rivalName: string;
  passed: boolean;
}

export interface GhostStanding {
  id: string;
  name: string;
  countryCode: string;
  finishSeconds: number;
  progress: number;
  finished: boolean;
  colorHex: string;
  isPb?: boolean;
}

export interface GhostMarker {
  id: string;
  name: string;
  colorHex: string;
  /** Viewport-normalized edge position [0..1] */
  x: number;
  y: number;
  /** Arrow rotation in degrees (0 = right, -90 = up, 90 = down, 180 = left) */
  angleDeg: number;
  distanceMeters: number;
}

export interface SimdCheckResult {
  wasmSupported: boolean;
  simdSupported: boolean;
  reason: string | null;
}
