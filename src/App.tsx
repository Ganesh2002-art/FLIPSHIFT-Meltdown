import { useCallback, useEffect, useRef, useState } from 'react';
import { GameApp } from './app/GameApp';
import type { HudSnapshot } from './core/types';
import { HudOverlay } from './ui/HudOverlay';

const INITIAL_HUD: HudSnapshot = {
  phase: 'loading',
  supportState: 'airborne',
  speed: 0,
  verticalSpeed: 0,
  position: { x: 0, y: 0, z: 0 },
  fps: 0,
  attempts: 1,
  elapsedSeconds: 0,
  completionSeconds: null,
  lastFallReason: null,
  havokInitMs: null,
  havokWasmBytes: null,
  simdSupported: false,
  controllerBackend: 'Initializing...',
  viewportWidth: 0,
  viewportHeight: 0,
  isPortrait: false,
  errorMessage: null,

  gravityAxis: '-Y',
  gravityVector: { x: 0, y: -24, z: 0 },
  playerUp: { x: 0, y: 1, z: 0 },
  flipPhase: 'idle',
  flipTargetLabel: '+X WALL',
  flipProgress: 0,
  flipWarningSecondsLeft: 0,
  rotatingPhase: 'idle',
  rotatingAngleDeg: 0,
  rotatingWarningSecondsLeft: 0,
  ridingRotatingPlatform: false,
  looseCubePos: { x: 2.4, y: 1.2, z: 92.2 },
  cycleTestCount: 0,
  cycleMaxDrift: null,

  sectionLabel: '1 · Training Zone',
  levelProgress: 0,
  eventBanner: null,
  crumblingActiveCount: 0,
  heatVentActiveCount: 0,
  demoActive: false,

  audioMuted: false,
  medal: 'gold',
  worldPercentile: 10,
  playerRank: 1,
  totalRacers: 4,
  ghostStandings: [],
  ghostMarkers: [],
  sectorSplit: null,
  overtakeCue: null,
  slipstreamActive: false,
  slipstreamRival: null,
  speedBoostActive: false,
  meltdownWallDistance: 99,
  pbSeconds: null,
  pbGhostEnabled: true,
  newPb: false,
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameRef = useRef<GameApp | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const app = new GameApp(canvas, (snapshot) => {
      setHud(snapshot);
    });
    gameRef.current = app;
    void app.start();

    return () => {
      app.dispose();
      gameRef.current = null;
    };
  }, []);

  const handleStart = useCallback(() => gameRef.current?.beginPlay(), []);
  const handleStartDemo = useCallback(() => gameRef.current?.startDemo(), []);
  const handleStopDemo = useCallback(() => gameRef.current?.stopDemo(), []);
  const handlePause = useCallback(() => gameRef.current?.pause(), []);
  const handleResume = useCallback(() => gameRef.current?.resume(), []);
  const handleRetry = useCallback(() => gameRef.current?.retry(), []);
  const handleTriggerFlip = useCallback(() => gameRef.current?.triggerGravityFlip(), []);
  const handleTriggerRotate = useCallback(() => gameRef.current?.triggerPlatformRotation(), []);
  const handleRunCycleTest = useCallback(() => gameRef.current?.runTenCycleResetTest(), []);
  const handleToggleMute = useCallback(() => gameRef.current?.toggleMute(), []);
  const handleTogglePbGhost = useCallback(() => gameRef.current?.togglePbGhost(), []);
  const handleTouchMove = useCallback(
    (x: number, y: number) => gameRef.current?.setTouchMove(x, y),
    [],
  );
  const handleTouchJump = useCallback(
    (held: boolean) => gameRef.current?.setTouchJump(held),
    [],
  );

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-[#090d16]">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="FLIPSHIFT 3D Game Canvas"
        className="block h-full w-full touch-none outline-none"
      />
      <HudOverlay
        hud={hud}
        onStart={handleStart}
        onStartDemo={handleStartDemo}
        onStopDemo={handleStopDemo}
        onPause={handlePause}
        onResume={handleResume}
        onRetry={handleRetry}
        onTriggerFlip={handleTriggerFlip}
        onTriggerRotate={handleTriggerRotate}
        onRunCycleTest={handleRunCycleTest}
        onToggleMute={handleToggleMute}
        onTogglePbGhost={handleTogglePbGhost}
        onTouchMove={handleTouchMove}
        onTouchJump={handleTouchJump}
      />
    </main>
  );
}
