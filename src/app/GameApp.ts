import { Engine } from '@babylonjs/core/Engines/engine';
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { HavokPlugin } from '@babylonjs/core/Physics/v2/Plugins/havokPlugin';
import '@babylonjs/core/Physics/joinedPhysicsEngineComponent';
import '@babylonjs/core/Physics/v2/physicsEngineComponent';
import { Scene } from '@babylonjs/core/scene';
import HavokPhysics from '@babylonjs/havok';
import havokWasmUrl from '@babylonjs/havok/lib/esm/HavokPhysics.wasm?url';

import { SoundEngine } from '../audio/SoundEngine';
import { CameraController } from '../camera/CameraController';
import { M1_CONFIG, MELTDOWN_CONFIG } from '../core/config';
import { checkWebAssemblySimd } from '../core/simd';
import type { FlipPhase, GamePhase, GravityAxisId, HudSnapshot, RotatingPhase } from '../core/types';
import { InputManager } from '../input/InputManager';
import { MeltdownLevel } from '../levels/meltdown/MeltdownLevel';
import { HavokCharacterController } from '../player/HavokCharacterController';
import { PlayerController } from '../player/PlayerController';
import { computeMedalAndPercentile, GhostRacers } from '../world/GhostRacers';
import { WorldFlipController } from '../world/WorldFlipController';
import { DemoPilot } from './DemoPilot';

/**
 * Pure TypeScript Babylon.js application shell for FLIPSHIFT Milestone 3.
 * Orchestrates the continuous MELTDOWN greybox level on top of the validated M1/M2
 * Havok character, gravity-flip, camera, and rotating-platform controllers.
 */
export class GameApp {
  private readonly canvas: HTMLCanvasElement;
  private readonly onHudUpdate: (snapshot: HudSnapshot) => void;

  private engine: Engine | null = null;
  private scene: Scene | null = null;
  private havokPlugin: HavokPlugin | null = null;
  private inputManager: InputManager | null = null;
  private player: PlayerController | null = null;
  private cameraController: CameraController | null = null;
  private shadowGenerator: ShadowGenerator | null = null;
  private glowLayer: GlowLayer | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly sound = new SoundEngine();
  private readonly worldFlip = new WorldFlipController();
  private readonly demoPilot = new DemoPilot();
  private ghostRacers: GhostRacers | null = null;
  private level: MeltdownLevel | null = null;
  private prevFlipPhase: FlipPhase = 'idle';

  private phase: GamePhase = 'loading';
  private demoActive = false;
  private attempts = 1;
  private elapsedSeconds = 0;
  private completionSeconds: number | null = null;
  private lastFallReason: string | null = null;
  private havokInitMs: number | null = null;
  private havokWasmBytes: number | null = null;
  private simdSupported = false;
  private controllerBackend = 'Initializing...';
  private errorMessage: string | null = null;

  private ridingRotatingPlatform = false;
  private rotatingPhase: RotatingPhase = 'idle';
  private rotatingAngleDeg = 0;
  private rotatingWarningSecondsLeft = 0;
  private sectionLabel = '1 · Training Zone';
  private levelProgress = 0;
  private eventBanner: string | null = null;
  private crumblingActiveCount = 0;
  private heatVentActiveCount = 0;
  private pendingFlipAxis: GravityAxisId | null = null;

  private cycleTestCount = 0;
  private cycleMaxDrift: number | null = null;

  private accumulator = 0;
  private pendingJumpPressed = false;
  private lastFrameTimeMs = 0;
  private lastHudPublishMs = 0;
  private viewportWidth = 0;
  private viewportHeight = 0;

  private readonly tmpPlayerPos = new Vector3();
  private readonly tmpPlayerVel = new Vector3();
  private readonly tmpCamForward = new Vector3();
  private readonly tmpMoveDir = new Vector3();
  private readonly tmpGravityVec = new Vector3(0, M1_CONFIG.physics.gravityY, 0);
  private readonly tmpWorldUp = new Vector3(0, 1, 0);
  private readonly tmpUpQuat = Quaternion.Identity();

  private disposed = false;

  constructor(canvas: HTMLCanvasElement, onHudUpdate: (snapshot: HudSnapshot) => void) {
    this.canvas = canvas;
    this.onHudUpdate = onHudUpdate;
  }

  public async start(): Promise<void> {
    this.updateViewportMetrics();
    this.publishHud(true);

    const simdCheck = checkWebAssemblySimd();
    this.simdSupported = simdCheck.simdSupported;

    if (!simdCheck.wasmSupported || !simdCheck.simdSupported) {
      this.phase = 'error';
      this.errorMessage =
        simdCheck.reason ??
        'WebAssembly SIMD is required to run the Havok physics engine.';
      this.publishHud(true);
      return;
    }

    try {
      // 1. Create Babylon Engine and Scene
      this.engine = new Engine(this.canvas, true, {
        preserveDrawingBuffer: false,
        stencil: false,
        antialias: true,
        powerPreference: 'high-performance',
      });
      this.engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 2));

      this.scene = new Scene(this.engine);
      this.scene.clearColor = new Color4(0.035, 0.045, 0.095, 1);
      this.scene.fogMode = Scene.FOGMODE_EXP2;
      this.scene.fogDensity = 0.0042;
      this.scene.fogColor = new Color3(0.09, 0.08, 0.16);

      // 2. Fetch and initialize Havok Physics WASM
      const initStart = performance.now();
      const wasmResponse = await fetch(havokWasmUrl);
      if (!wasmResponse.ok) {
        throw new Error(`Failed to fetch HavokPhysics.wasm (HTTP ${wasmResponse.status})`);
      }
      const wasmBinary = await wasmResponse.arrayBuffer();
      this.havokWasmBytes = wasmBinary.byteLength;

      const havokInstance = await HavokPhysics({ wasmBinary });
      this.havokInitMs = Math.round(performance.now() - initStart);

      if (this.disposed) {
        this.scene.dispose();
        this.engine.dispose();
        this.scene = null;
        this.engine = null;
        return;
      }

      // 3. Create HavokPlugin
      const havokPlugin = new HavokPlugin(true, havokInstance);
      this.havokPlugin = havokPlugin;

      // 4. Enable scene physics
      const physicsEnabled = this.scene.enablePhysics(
        new Vector3(0, M1_CONFIG.physics.gravityY, 0),
        havokPlugin,
      );

      // 5. Verify scene.getPhysicsEngine() is active before building shapes/bodies
      const activePhysicsEngine = this.scene.getPhysicsEngine();
      if (!physicsEnabled || !activePhysicsEngine) {
        throw new Error(
          'Babylon.js scene physics failed to activate (joinedPhysicsEngineComponent missing or enablePhysics returned false).',
        );
      }

      // 6. Create lighting, Meltdown obsidian level, ghost racers, player, and camera
      this.setupLighting(this.scene);
      this.level = new MeltdownLevel(this.scene, this.shadowGenerator, {
        onCrumbleCrack: () => {
          if (this.phase === 'playing') this.sound.playCrumbleCrack();
        },
        onVentErupt: (center) => {
          if (this.phase === 'playing' && this.player) {
            this.player.getPosition(this.tmpPlayerPos);
            if (Vector3.DistanceSquared(this.tmpPlayerPos, center) <= 28 * 28) {
              this.sound.playVentBlast();
            }
          }
        },
      });
      this.ghostRacers = new GhostRacers(this.scene);

      const spawn = MELTDOWN_CONFIG.spawnPosition;
      const charController = new HavokCharacterController(
        this.scene,
        new Vector3(spawn.x, spawn.y, spawn.z),
        M1_CONFIG.player.capsuleHeight,
        M1_CONFIG.player.capsuleRadius,
      );
      this.controllerBackend = charController.backendName;

      this.player = new PlayerController(this.scene, charController);
      if (this.shadowGenerator) {
        for (const mesh of this.player.getShadowMeshes()) {
          this.shadowGenerator.addShadowCaster(mesh);
        }
      }

      this.cameraController = new CameraController(this.scene, this.level.colliders);
      this.cameraController.handleViewportChange(this.viewportWidth, this.viewportHeight);
      this.player.getPosition(this.tmpPlayerPos);
      this.cameraController.reset(this.tmpPlayerPos);

      this.inputManager = new InputManager(this.canvas, {
        onTogglePause: () => this.togglePause(),
        onRetry: () => this.retry(),
        onStart: () => {
          if (this.phase === 'menu') this.beginPlay();
        },
        onTriggerFlip: () => this.triggerGravityFlip(),
        onTriggerRotate: () => this.triggerPlatformRotation(),
      });

      this.bindViewportListeners();

      this.phase = 'menu';
      this.lastFrameTimeMs = performance.now();
      this.publishHud(true);

      this.engine.runRenderLoop(this.tick);
    } catch (err) {
      if (this.disposed) return;
      this.scene?.dispose();
      this.engine?.dispose();
      this.scene = null;
      this.engine = null;
      this.havokPlugin = null;
      this.phase = 'error';
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.publishHud(true);
    }
  }

  private setupLighting(scene: Scene): void {
    const hemi = new HemisphericLight('hemi_light', new Vector3(0.2, 1, 0.1), scene);
    hemi.intensity = 0.56;
    hemi.diffuse = new Color3(0.62, 0.78, 1.0);
    hemi.groundColor = new Color3(0.32, 0.16, 0.14);

    const sun = new DirectionalLight('sun_light', new Vector3(-0.48, -0.82, -0.32), scene);
    sun.position = new Vector3(24, 52, 80);
    sun.intensity = 1.05;
    sun.diffuse = new Color3(1.0, 0.94, 0.86);

    const sg = new ShadowGenerator(1024, sun);
    sg.useBlurExponentialShadowMap = true;
    sg.blurKernel = 12;
    sg.darkness = 0.42;
    this.shadowGenerator = sg;

    // Lightweight subtle bloom highlighting cyan/coral visors, edge strips, cracks & exit gate
    const glow = new GlowLayer('md_glow_layer', scene, {
      mainTextureFixedSize: 256,
      blurKernelSize: 32,
    });
    glow.intensity = 0.42;
    this.glowLayer = glow;
  }

  private readonly handleAudioUnlock = (): void => {
    this.sound.unlock();
  };

  private readonly handleResize = (): void => {
    this.updateViewportMetrics();
    if (this.engine) {
      this.engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 2));
      this.engine.resize();
    }
    if (this.cameraController) {
      this.cameraController.handleViewportChange(this.viewportWidth, this.viewportHeight);
    }
    this.publishHud(true);
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden && this.phase === 'playing') {
      this.pause();
    }
  };

  private bindViewportListeners(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleResize);
    window.addEventListener('pointerdown', this.handleAudioUnlock, { passive: true });
    window.addEventListener('keydown', this.handleAudioUnlock, { passive: true });
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.handleResize();
      });
      this.resizeObserver.observe(this.canvas);
    }
  }

  private updateViewportMetrics(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.viewportWidth = Math.max(1, Math.round(rect.width || window.innerWidth));
    this.viewportHeight = Math.max(1, Math.round(rect.height || window.innerHeight));
  }

  private readonly tick = (): void => {
    if (this.disposed || !this.scene || !this.player || !this.cameraController || !this.inputManager) {
      return;
    }

    const nowMs = performance.now();
    const rawDt = Math.max(0, (nowMs - this.lastFrameTimeMs) / 1000);
    this.lastFrameTimeMs = nowMs;
    const clampedDt = Math.min(rawDt, M1_CONFIG.sim.maxFrameDeltaSeconds);

    const input = this.inputManager.consumeSnapshot();

    let cameraInput = input;

    if (this.phase === 'playing') {
      // Allow immediate manual takeover if player touches movement or jump during demo
      if (
        this.demoActive &&
        (Math.abs(input.moveX) > 0.1 || Math.abs(input.moveY) > 0.1 || input.jumpPressed)
      ) {
        this.demoActive = false;
        this.publishHud(true);
      }

      if (!this.demoActive && input.jumpPressed) {
        this.pendingJumpPressed = true;
      }
      this.elapsedSeconds += clampedDt;
      this.accumulator += clampedDt;

      const fixedStep = M1_CONFIG.sim.fixedStepSeconds;
      let steps = 0;

      while (
        this.accumulator >= fixedStep &&
        steps < M1_CONFIG.sim.maxSubStepsPerFrame &&
        this.phase === 'playing'
      ) {
        // 1. Fire any queued authored flip as soon as WorldFlipController is idle
        if (this.pendingFlipAxis && this.worldFlip.canTrigger()) {
          if (this.worldFlip.triggerFlip(this.pendingFlipAxis)) {
            this.pendingFlipAxis = null;
          }
        }

        // 2. Advance World Flip gravity state machine
        const flipResult = this.worldFlip.step(fixedStep);
        this.worldFlip.getGravityVector(this.tmpGravityVec);
        this.worldFlip.getWorldUp(this.tmpWorldUp);

        const nextFlipPhase = this.worldFlip.getPhase();
        if (nextFlipPhase === 'transitioning' && this.prevFlipPhase !== 'transitioning') {
          const toFlipped = this.worldFlip.getTargetLabel().includes('+X');
          this.cameraController.triggerFlipJuice();
          this.player.getPosition(this.tmpPlayerPos);
          this.level?.triggerShockwave(this.tmpPlayerPos, toFlipped);
          this.sound.playFlipWhoosh(toFlipped);
        }
        this.prevFlipPhase = nextFlipPhase;

        if (flipResult.gravityChanged && this.havokPlugin) {
          this.havokPlugin.setGravity(this.tmpGravityVec);
          this.level?.wakeLooseCube();
          this.level?.applyPolarityAxis(this.worldFlip.getActiveAxis());
        }

        // 3. Step Meltdown level hazards, rotating platforms, and authored triggers
        if (this.level) {
          this.player.getPosition(this.tmpPlayerPos);
          const levelRes = this.level.step(
            fixedStep,
            this.tmpPlayerPos,
            this.player.getHalfHeight(),
            this.player.getRadius(),
            this.player.getSupportState() === 'grounded',
            this.tmpWorldUp,
          );

          this.sectionLabel = levelRes.sectionLabel;
          this.eventBanner = levelRes.eventBanner;
          this.levelProgress = levelRes.levelProgress;
          this.rotatingPhase = levelRes.activeRotatingPhase;
          this.rotatingAngleDeg = levelRes.activeRotatingAngleDeg;
          this.rotatingWarningSecondsLeft = levelRes.activeRotatingWarningSecondsLeft;
          this.crumblingActiveCount = levelRes.crumblingActiveCount;
          this.heatVentActiveCount = levelRes.heatVentActiveCount;
          this.ridingRotatingPlatform = levelRes.carry.isRiding;

          if (levelRes.requestedFlipAxis) {
            if (!this.worldFlip.triggerFlip(levelRes.requestedFlipAxis)) {
              this.pendingFlipAxis = levelRes.requestedFlipAxis;
            }
          }

          if (levelRes.carry.isRiding) {
            this.player.applyCarryDelta(
              levelRes.carry.deltaPos,
              levelRes.carry.deltaYaw,
              levelRes.carry.pointVelocity,
            );
          } else {
            this.player.clearCarryVelocity();
            if (levelRes.clearancePush) {
              this.player.applyClearancePush(levelRes.clearancePush);
            }
          }

          if (levelRes.pushDelta.lengthSquared() > 1e-8) {
            this.player.applyExternalPush(levelRes.pushDelta);
          }

          if (levelRes.exitReached) {
            this.phase = 'completed';
            this.demoActive = false;
            this.completionSeconds = this.elapsedSeconds;
            this.sound.playWinChime();
            this.inputManager.clearHeldInputs();
            this.pendingJumpPressed = false;
            this.accumulator = 0;
            this.publishHud(true);
            break;
          }
        }

        // 4. Step player inside active gravity/up basis and Meltdown bounds
        this.cameraController.getForwardWorld(this.tmpCamForward);
        let stepInput = input;
        if (this.demoActive) {
          this.player.getPosition(this.tmpPlayerPos);
          const demoInput = this.demoPilot.step(
            {
              playerPos: {
                x: this.tmpPlayerPos.x,
                y: this.tmpPlayerPos.y,
                z: this.tmpPlayerPos.z,
              },
              grounded: this.player.getSupportState() === 'grounded',
              gravityAxis: this.worldFlip.getActiveAxis(),
              flipPhase: this.worldFlip.getPhase(),
              rotatingPhase: this.rotatingPhase,
              rotatingAngleDeg: this.rotatingAngleDeg,
            },
            input,
          );
          stepInput =
            steps === 0
              ? demoInput
              : { ...demoInput, lookDeltaX: 0, lookDeltaY: 0, zoomDelta: 0 };
          cameraInput = demoInput;
        } else {
          const stepJumpPressed = this.pendingJumpPressed;
          this.pendingJumpPressed = false;
          stepInput =
            steps === 0
              ? { ...input, jumpPressed: stepJumpPressed }
              : { ...input, jumpPressed: stepJumpPressed, lookDeltaX: 0, lookDeltaY: 0, zoomDelta: 0 };
        }

        const result = this.player.step(
          fixedStep,
          stepInput,
          this.tmpCamForward,
          this.tmpGravityVec,
          this.tmpWorldUp,
          flipResult.snappedToTarget,
          MELTDOWN_CONFIG.bounds,
        );
        if (result.jumped) {
          this.sound.playJump();
        } else if (result.landed && !this.demoActive) {
          this.sound.playLand();
        }
        this.accumulator -= fixedStep;
        steps++;

        if (result.fellOut) {
          this.phase = 'failed';
          this.demoActive = false;
          this.lastFallReason = 'Fell out of bounds';
          this.inputManager.clearHeldInputs();
          this.pendingJumpPressed = false;
          this.accumulator = 0;
          this.publishHud(true);
          break;
        }
      }

      // 5. Update global AI ghost racers & smooth quaternion camera
      this.ghostRacers?.update(this.elapsedSeconds);
      this.worldFlip.getUpQuaternion(this.tmpUpQuat);
      this.player.getPosition(this.tmpPlayerPos);
      this.player.getMoveWorldDirection(this.tmpMoveDir);
      this.cameraController.update(
        clampedDt,
        this.tmpPlayerPos,
        this.tmpMoveDir,
        this.player.isMoving(),
        cameraInput,
        this.tmpUpQuat,
        this.worldFlip.isTransitioning(),
      );
    } else if (this.phase === 'menu' || this.phase === 'failed' || this.phase === 'completed') {
      this.worldFlip.getUpQuaternion(this.tmpUpQuat);
      this.player.getPosition(this.tmpPlayerPos);
      this.player.getMoveWorldDirection(this.tmpMoveDir);
      this.cameraController.update(
        clampedDt,
        this.tmpPlayerPos,
        this.tmpMoveDir,
        false,
        {
          ...input,
          moveX: 0,
          moveY: 0,
          jumpHeld: false,
          jumpPressed: false,
        },
        this.tmpUpQuat,
        true,
      );
    }

    this.scene.render();

    if (nowMs - this.lastHudPublishMs >= M1_CONFIG.sim.hudPublishIntervalMs) {
      this.publishHud(false);
    }
  };

  private publishHud(force: boolean): void {
    const nowMs = performance.now();
    if (!force && nowMs - this.lastHudPublishMs < M1_CONFIG.sim.hudPublishIntervalMs) {
      return;
    }
    this.lastHudPublishMs = nowMs;

    if (this.player) {
      this.player.getPosition(this.tmpPlayerPos);
    } else {
      this.tmpPlayerPos.set(0, 0, 0);
    }

    this.worldFlip.getGravityVector(this.tmpGravityVec);
    this.worldFlip.getWorldUp(this.tmpWorldUp);

    const cubePos = this.level?.getLooseCubePosition() ?? Vector3.ZeroReadOnly;
    const rankInfo = this.ghostRacers
      ? this.ghostRacers.getStandings(this.tmpPlayerPos.z)
      : { standings: [], playerRank: 1 };
    const finalTime = this.completionSeconds ?? this.elapsedSeconds;
    const { medal, worldPercentile } = computeMedalAndPercentile(finalTime);

    this.onHudUpdate({
      phase: this.phase,
      supportState: this.player ? this.player.getSupportState() : 'airborne',
      speed: this.player ? Number(this.player.getSpeed().toFixed(1)) : 0,
      verticalSpeed: this.player ? Number(this.player.getVerticalSpeed().toFixed(1)) : 0,
      position: {
        x: Number(this.tmpPlayerPos.x.toFixed(1)),
        y: Number(this.tmpPlayerPos.y.toFixed(1)),
        z: Number(this.tmpPlayerPos.z.toFixed(1)),
      },
      fps: this.engine ? Math.round(this.engine.getFps()) : 0,
      attempts: this.attempts,
      elapsedSeconds: this.elapsedSeconds,
      completionSeconds: this.completionSeconds,
      lastFallReason: this.lastFallReason,
      havokInitMs: this.havokInitMs,
      havokWasmBytes: this.havokWasmBytes,
      simdSupported: this.simdSupported,
      controllerBackend: this.controllerBackend,
      viewportWidth: this.viewportWidth,
      viewportHeight: this.viewportHeight,
      isPortrait: this.viewportHeight > this.viewportWidth,
      errorMessage: this.errorMessage,

      gravityAxis: this.worldFlip.getActiveAxis(),
      gravityVector: {
        x: Number(this.tmpGravityVec.x.toFixed(1)),
        y: Number(this.tmpGravityVec.y.toFixed(1)),
        z: Number(this.tmpGravityVec.z.toFixed(1)),
      },
      playerUp: {
        x: Number(this.tmpWorldUp.x.toFixed(2)),
        y: Number(this.tmpWorldUp.y.toFixed(2)),
        z: Number(this.tmpWorldUp.z.toFixed(2)),
      },
      flipPhase: this.worldFlip.getPhase(),
      flipTargetLabel: this.worldFlip.getTargetLabel(),
      flipProgress: this.worldFlip.getProgress(),
      flipWarningSecondsLeft: this.worldFlip.getWarningSecondsLeft(),
      rotatingPhase: this.rotatingPhase,
      rotatingAngleDeg: this.rotatingAngleDeg,
      rotatingWarningSecondsLeft: this.rotatingWarningSecondsLeft,
      ridingRotatingPlatform: this.ridingRotatingPlatform,
      looseCubePos: {
        x: Number(cubePos.x.toFixed(1)),
        y: Number(cubePos.y.toFixed(1)),
        z: Number(cubePos.z.toFixed(1)),
      },
      cycleTestCount: this.cycleTestCount,
      cycleMaxDrift: this.cycleMaxDrift,

      sectionLabel: this.sectionLabel,
      levelProgress: this.levelProgress,
      eventBanner: this.eventBanner,
      crumblingActiveCount: this.crumblingActiveCount,
      heatVentActiveCount: this.heatVentActiveCount,
      demoActive: this.demoActive,

      audioMuted: this.sound.isMuted(),
      medal,
      worldPercentile,
      playerRank: rankInfo.playerRank,
      ghostStandings: rankInfo.standings,
    });
  }

  public toggleMute(): void {
    this.sound.unlock();
    this.sound.toggleMute();
    this.publishHud(true);
  }

  public triggerGravityFlip(): void {
    if (this.phase !== 'playing') return;
    if (this.worldFlip.triggerFlip()) {
      this.publishHud(true);
    }
  }

  public triggerPlatformRotation(): void {
    if (this.phase !== 'playing' || !this.player || !this.level) return;
    this.player.getPosition(this.tmpPlayerPos);
    if (this.level.triggerNearestRotation(this.tmpPlayerPos.z)) {
      this.publishHud(true);
    }
  }

  /**
   * Executes 10 consecutive deterministic flip + reset cycles to verify zero stale state.
   */
  public runTenCycleResetTest(): void {
    if (!this.player || !this.level || !this.havokPlugin) {
      return;
    }

    const spawn = MELTDOWN_CONFIG.spawnPosition;
    const expectedPlayer = new Vector3(spawn.x, spawn.y, spawn.z);
    const expectedCube = new Vector3(
      MELTDOWN_CONFIG.looseCube.spawnPosition.x,
      MELTDOWN_CONFIG.looseCube.spawnPosition.y,
      MELTDOWN_CONFIG.looseCube.spawnPosition.z,
    );
    let maxDrift = 0;

    for (let cycle = 1; cycle <= 10; cycle++) {
      this.worldFlip.triggerFlip('+X');
      const dt = M1_CONFIG.sim.fixedStepSeconds;
      for (let i = 0; i < 140; i++) {
        const res = this.worldFlip.step(dt);
        this.worldFlip.getGravityVector(this.tmpGravityVec);
        this.worldFlip.getWorldUp(this.tmpWorldUp);
        if (res.gravityChanged) {
          this.havokPlugin.setGravity(this.tmpGravityVec);
          this.level.wakeLooseCube();
        }
        if (i === 0) {
          this.level.triggerNearestRotation(132);
        }
        this.player.getPosition(this.tmpPlayerPos);
        this.level.step(
          dt,
          this.tmpPlayerPos,
          this.player.getHalfHeight(),
          this.player.getRadius(),
          this.player.getSupportState() === 'grounded',
          this.tmpWorldUp,
        );
        this.player.step(
          dt,
          {
            moveX: 0,
            moveY: 0,
            jumpHeld: false,
            jumpPressed: false,
            lookDeltaX: 0,
            lookDeltaY: 0,
            zoomDelta: 0,
            isPointerOrbiting: false,
          },
          new Vector3(0, 0, 1),
          this.tmpGravityVec,
          this.tmpWorldUp,
          res.snappedToTarget,
          MELTDOWN_CONFIG.bounds,
        );
      }

      this.resetSimulationState();

      this.player.getPosition(this.tmpPlayerPos);
      this.player.getVelocity(this.tmpPlayerVel);
      const posDrift = Vector3.Distance(this.tmpPlayerPos, expectedPlayer);
      const velDrift = this.tmpPlayerVel.length();
      const cubeDrift = Vector3.Distance(this.level.getLooseCubePosition(), expectedCube);
      maxDrift = Math.max(maxDrift, posDrift, velDrift, cubeDrift);
    }

    this.cycleTestCount = 10;
    this.cycleMaxDrift = Number(maxDrift.toFixed(5));
    this.publishHud(true);
  }

  private resetSimulationState(): void {
    this.worldFlip.reset();
    this.prevFlipPhase = 'idle';
    this.pendingFlipAxis = null;
    this.havokPlugin?.setGravity(new Vector3(0, M1_CONFIG.physics.gravityY, 0));
    this.level?.reset();
    this.ghostRacers?.reset();
    this.player?.reset();
    if (this.player && this.cameraController) {
      this.player.getPosition(this.tmpPlayerPos);
      this.cameraController.reset(this.tmpPlayerPos);
    }
    this.ridingRotatingPlatform = false;
    this.rotatingPhase = 'idle';
    this.rotatingAngleDeg = 0;
    this.rotatingWarningSecondsLeft = 0;
    this.sectionLabel = '1 · Training Zone';
    this.eventBanner = null;
    this.levelProgress = 0;
    this.crumblingActiveCount = 0;
    this.heatVentActiveCount = 0;
    this.accumulator = 0;
    this.pendingJumpPressed = false;
    this.demoPilot.reset();
  }

  public beginPlay(): void {
    if (this.phase !== 'menu' && this.phase !== 'paused') return;
    this.demoActive = false;
    this.phase = 'playing';
    this.lastFrameTimeMs = performance.now();
    this.accumulator = 0;
    this.pendingJumpPressed = false;
    this.canvas.focus({ preventScroll: true });
    this.publishHud(true);
  }

  public startDemo(): void {
    if (!this.player || !this.cameraController || !this.inputManager) return;
    if (this.phase === 'loading' || this.phase === 'error') return;

    this.inputManager.clearHeldInputs();
    this.resetSimulationState();
    this.demoPilot.reset();
    this.demoActive = true;
    this.elapsedSeconds = 0;
    this.completionSeconds = null;
    this.lastFallReason = null;
    this.phase = 'playing';
    this.lastFrameTimeMs = performance.now();
    this.canvas.focus({ preventScroll: true });
    this.publishHud(true);
  }

  public stopDemo(): void {
    if (!this.demoActive) return;
    this.demoActive = false;
    this.inputManager?.clearHeldInputs();
    this.pendingJumpPressed = false;
    this.publishHud(true);
  }

  public pause(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'paused';
    this.pendingJumpPressed = false;
    this.inputManager?.clearHeldInputs();
    this.publishHud(true);
  }

  public resume(): void {
    if (this.phase !== 'paused') return;
    this.phase = 'playing';
    this.lastFrameTimeMs = performance.now();
    this.accumulator = 0;
    this.pendingJumpPressed = false;
    this.canvas.focus({ preventScroll: true });
    this.publishHud(true);
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.pause();
    } else if (this.phase === 'paused') {
      this.resume();
    }
  }

  public retry(): void {
    if (!this.player || !this.cameraController || !this.inputManager) return;
    if (this.phase === 'loading' || this.phase === 'error') return;

    this.demoActive = false;
    this.inputManager.clearHeldInputs();
    this.resetSimulationState();

    this.elapsedSeconds = 0;
    this.completionSeconds = null;
    this.lastFallReason = null;
    this.attempts += 1;
    this.phase = 'playing';
    this.lastFrameTimeMs = performance.now();
    this.canvas.focus({ preventScroll: true });
    this.publishHud(true);
  }

  public setTouchMove(x: number, y: number): void {
    this.inputManager?.setTouchMove(x, y);
  }

  public setTouchJump(held: boolean): void {
    this.inputManager?.setTouchJump(held);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleResize);
    window.removeEventListener('pointerdown', this.handleAudioUnlock);
    window.removeEventListener('keydown', this.handleAudioUnlock);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.engine?.stopRenderLoop(this.tick);
    this.inputManager?.dispose();
    this.cameraController?.dispose();
    this.ghostRacers?.dispose();
    this.level?.dispose();
    this.player?.dispose();
    this.glowLayer?.dispose();
    this.shadowGenerator?.dispose();
    this.sound.dispose();

    this.ghostRacers = null;
    this.level = null;
    this.havokPlugin = null;

    this.scene?.dispose();
    this.engine?.dispose();

    this.inputManager = null;
    this.cameraController = null;
    this.player = null;
    this.glowLayer = null;
    this.shadowGenerator = null;
    this.scene = null;
    this.engine = null;
  }
}
