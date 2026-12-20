import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Flag,
  Gamepad2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { HudSnapshot } from '../core/types';

export interface HudOverlayProps {
  hud: HudSnapshot;
  onStart: () => void;
  onStartDemo: () => void;
  onStopDemo: () => void;
  onPause: () => void;
  onResume: () => void;
  onRetry: () => void;
  onTriggerFlip: () => void;
  onTriggerRotate: () => void;
  onRunCycleTest: () => void;
  onToggleMute: () => void;
  onTouchMove: (x: number, y: number) => void;
  onTouchJump: (held: boolean) => void;
}

const JOYSTICK_RADIUS_PX = 44;

function formatTimeMs(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const millis = Math.floor((safe % 1) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function HudOverlay({
  hud,
  onStart,
  onStartDemo,
  onStopDemo,
  onPause,
  onResume,
  onRetry,
  onTriggerFlip,
  onTriggerRotate,
  onRunCycleTest,
  onToggleMute,
  onTouchMove,
  onTouchJump,
}: HudOverlayProps) {
  const [showStats, setShowStats] = useState(false);
  const [showTouchControls, setShowTouchControls] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(pointer: coarse)').matches;
  });
  const [jumpActive, setJumpActive] = useState(false);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  const padRef = useRef<HTMLDivElement | null>(null);
  const joystickPointerId = useRef<number | null>(null);
  const jumpPointerId = useRef<number | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)');
    const onChange = () => {
      if (mq.matches) setShowTouchControls(true);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (hud.phase !== 'playing') {
      joystickPointerId.current = null;
      jumpPointerId.current = null;
      setKnob({ x: 0, y: 0 });
      setJumpActive(false);
      onTouchMove(0, 0);
      onTouchJump(false);
    }
  }, [hud.phase, onTouchMove, onTouchJump]);

  const updateJoystickFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = padRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const rawDx = clientX - cx;
      const rawDy = clientY - cy;
      const dist = Math.hypot(rawDx, rawDy);
      const clampedDist = Math.min(dist, JOYSTICK_RADIUS_PX);
      const scale = dist > 0.001 ? clampedDist / dist : 0;
      const kx = rawDx * scale;
      const ky = rawDy * scale;

      setKnob({ x: kx, y: ky });
      onTouchMove(kx / JOYSTICK_RADIUS_PX, -ky / JOYSTICK_RADIUS_PX);
    },
    [onTouchMove],
  );

  const handleJoystickDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (joystickPointerId.current !== null) return;
    joystickPointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateJoystickFromPointer(e.clientX, e.clientY);
  };

  const handleJoystickMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joystickPointerId.current !== e.pointerId) return;
    e.stopPropagation();
    updateJoystickFromPointer(e.clientX, e.clientY);
  };

  const handleJoystickUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joystickPointerId.current !== e.pointerId) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore synthetic release failures
    }
    joystickPointerId.current = null;
    setKnob({ x: 0, y: 0 });
    onTouchMove(0, 0);
  };

  const handleJumpDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (jumpPointerId.current !== null) return;
    jumpPointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setJumpActive(true);
    onTouchJump(true);
  };

  const handleJumpUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (jumpPointerId.current !== e.pointerId) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    jumpPointerId.current = null;
    setJumpActive(false);
    onTouchJump(false);
  };

  const supportColor =
    hud.supportState === 'grounded'
      ? 'bg-emerald-500/90 text-white'
      : hud.supportState === 'sliding'
        ? 'bg-amber-500/90 text-slate-950'
        : 'bg-sky-500/90 text-white';

  const wasmSizeMb =
    hud.havokWasmBytes !== null ? (hud.havokWasmBytes / (1024 * 1024)).toFixed(2) : '—';

  const showFlipWarning = hud.phase === 'playing' && hud.flipPhase !== 'idle';
  const showRotateWarning =
    hud.phase === 'playing' &&
    (hud.rotatingPhase === 'warning' || hud.rotatingPhase === 'rotating');
  const showEventBanner = hud.phase === 'playing' && Boolean(hud.eventBanner);
  const targetIsPlusX = hud.flipTargetLabel.includes('+X');

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between select-none">
      {/* Top Bar */}
      {hud.phase !== 'loading' && hud.phase !== 'error' && (
        <div
          className="flex items-start justify-between gap-2 p-3 sm:p-4"
          style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
        >
          {/* Left: Compact level/section state + optional stats readout */}
          <div className="pointer-events-auto flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-900/82 px-2.5 py-1.5 text-slate-100 shadow-lg backdrop-blur-md lg:px-3">
              <span className="shrink-0 text-xs font-bold tracking-wider text-cyan-300 sm:text-sm">
                MELTDOWN
              </span>
              {hud.phase === 'playing' && (
                <>
                  <span className="shrink-0 rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-white">
                    {hud.sectionLabel}
                  </span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                      hud.gravityAxis === '+X'
                        ? 'bg-orange-500/20 text-orange-300'
                        : 'bg-cyan-500/20 text-cyan-200'
                    }`}
                  >
                    {hud.gravityAxis === '+X' ? (
                      <ArrowRight className="h-3 w-3" />
                    ) : (
                      <ArrowDown className="h-3 w-3" />
                    )}
                    {hud.gravityAxis}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-white">
                    {formatTimeMs(hud.elapsedSeconds)}
                  </span>
                  <span className="shrink-0 rounded-md bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-amber-300">
                    #{hud.playerRank}/4
                  </span>
                  <span
                    className={`hidden shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide sm:inline ${supportColor}`}
                  >
                    {hud.supportState}
                  </span>
                </>
              )}
              <button
                type="button"
                onClick={() => setShowStats((prev) => !prev)}
                className="ml-0.5 inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-800 px-1.5 py-0.5 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
                aria-expanded={showStats}
                aria-label="Toggle diagnostics"
              >
                <SlidersHorizontal className="h-3 w-3" />
                {showStats ? (
                  <ChevronUp className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
              </button>
            </div>

            {hud.phase === 'playing' && (
              <div className="h-1.5 w-full max-w-[260px] overflow-hidden rounded-full bg-slate-900/60 backdrop-blur-sm">
                <div
                  className="h-full bg-emerald-400 transition-all duration-100"
                  style={{ width: `${Math.round(hud.levelProgress * 100)}%` }}
                />
              </div>
            )}

            {showStats && (
              <div className="flex flex-col gap-2 rounded-xl bg-slate-900/86 px-3 py-2 font-mono text-[11px] text-slate-200 shadow-lg backdrop-blur-md">
                <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
                  <span className="text-slate-400">FPS</span>
                  <span className="text-right font-semibold text-white">{hud.fps}</span>
                  <span className="text-slate-400">Player Pos</span>
                  <span className="text-right">
                    {hud.position.x}, {hud.position.y}, {hud.position.z}
                  </span>
                  <span className="text-slate-400">Gravity</span>
                  <span className="text-right">
                    {hud.gravityVector.x}, {hud.gravityVector.y}, {hud.gravityVector.z}
                  </span>
                  <span className="text-slate-400">Flip Phase</span>
                  <span className="text-right uppercase">{hud.flipPhase}</span>
                  <span className="text-slate-400">Platform</span>
                  <span className="text-right uppercase">
                    {hud.rotatingPhase} ({hud.rotatingAngleDeg}°)
                  </span>
                  <span className="text-slate-400">Crumbling</span>
                  <span className="text-right">{hud.crumblingActiveCount} active</span>
                  <span className="text-slate-400">Heat Vents</span>
                  <span className="text-right">{hud.heatVentActiveCount} active</span>
                  <span className="text-slate-400">Viewport</span>
                  <span className="text-right">
                    {hud.viewportWidth}×{hud.viewportHeight} ({hud.isPortrait ? 'P' : 'L'})
                  </span>
                  <span className="text-slate-400">WASM</span>
                  <span className="text-right">
                    {wasmSizeMb} MiB / {hud.havokInitMs ?? '—'} ms
                  </span>
                  <span className="text-slate-400">10× Cycles</span>
                  <span className="text-right">
                    {hud.cycleTestCount > 0
                      ? `${hud.cycleTestCount} ok (drift ${hud.cycleMaxDrift})`
                      : 'Not run'}
                  </span>
                </div>
                {hud.phase === 'playing' && (
                  <button
                    type="button"
                    onClick={onRunCycleTest}
                    className="rounded-lg bg-slate-800 px-2.5 py-1.5 font-sans text-[11px] font-semibold text-cyan-200 transition hover:bg-slate-700"
                  >
                    Run 10× Flip/Reset Cycle Check
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right: Audio Mute, Touch toggle, Retry, Pause */}
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={onToggleMute}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900/82 text-slate-100 shadow-lg backdrop-blur-md transition hover:bg-slate-800 active:scale-95"
              aria-label={hud.audioMuted ? 'Unmute sound effects' : 'Mute sound effects'}
              title={hud.audioMuted ? 'Unmute audio' : 'Mute audio'}
            >
              {hud.audioMuted ? (
                <VolumeX className="h-4 w-4 text-slate-400" />
              ) : (
                <Volume2 className="h-4 w-4 text-cyan-300" />
              )}
            </button>
            {hud.phase === 'playing' && (
              <button
                type="button"
                onClick={() => setShowTouchControls((prev) => !prev)}
                className={`inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold shadow-lg backdrop-blur-md transition ${
                  showTouchControls
                    ? 'bg-cyan-500/90 text-slate-950 hover:bg-cyan-400'
                    : 'bg-slate-900/82 text-slate-100 hover:bg-slate-800'
                }`}
                aria-label="Toggle virtual touch controls"
                title="Toggle on-screen touch controls"
              >
                <Gamepad2 className="h-4 w-4" />
                <span className="hidden lg:inline">Touch</span>
              </button>
            )}
            {(hud.phase === 'playing' || hud.phase === 'paused') && (
              <>
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-slate-900/82 px-2.5 text-xs font-semibold text-slate-100 shadow-lg backdrop-blur-md transition hover:bg-slate-800 active:scale-95 lg:px-3"
                  aria-label="Restart level"
                  title="Restart Meltdown (R)"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span className="hidden lg:inline">Retry</span>
                </button>
                <button
                  type="button"
                  onClick={hud.phase === 'paused' ? onResume : onPause}
                  className="inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-slate-900/82 px-2.5 text-xs font-semibold text-slate-100 shadow-lg backdrop-blur-md transition hover:bg-slate-800 active:scale-95 lg:px-3"
                  aria-label={hud.phase === 'paused' ? 'Resume game' : 'Pause game'}
                  title="Pause / Resume (P or Esc)"
                >
                  {hud.phase === 'paused' ? (
                    <Play className="h-4 w-4" />
                  ) : (
                    <Pause className="h-4 w-4" />
                  )}
                  <span className="hidden lg:inline">
                    {hud.phase === 'paused' ? 'Resume' : 'Pause'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Authored Event, Gravity Flip & Rotating Platform Accessible Banners */}
      {(showEventBanner || showFlipWarning || showRotateWarning) && (
        <div className="pointer-events-none fixed inset-x-0 top-16 flex flex-col items-center gap-2 px-4 sm:top-20">
          {showEventBanner && (
            <div
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/60 bg-slate-950/88 px-3.5 py-1.5 text-xs font-bold uppercase tracking-wide text-amber-200 shadow-xl backdrop-blur-md"
              role="status"
              aria-live="polite"
            >
              <Flag className="h-3.5 w-3.5 text-amber-300" />
              {hud.eventBanner}
            </div>
          )}

          {showFlipWarning && (
            <div
              className="flex w-full max-w-xs flex-col gap-1.5 rounded-xl border border-amber-300/70 bg-slate-950/88 px-3.5 py-2 text-amber-200 shadow-xl backdrop-blur-md"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wide">
                <span className="inline-flex items-center gap-1.5">
                  {targetIsPlusX ? (
                    <ArrowRight className="h-4 w-4 text-amber-300" />
                  ) : (
                    <ArrowDown className="h-4 w-4 text-cyan-300" />
                  )}
                  {hud.flipPhase === 'warning'
                    ? `Flip Warning → ${hud.flipTargetLabel}`
                    : hud.flipPhase === 'transitioning'
                      ? `Gravity Shifting → ${hud.flipTargetLabel}`
                      : `Stabilizing on ${hud.flipTargetLabel}`}
                </span>
                {hud.flipPhase === 'warning' && (
                  <span className="font-mono text-[11px] text-white">
                    {hud.flipWarningSecondsLeft.toFixed(1)}s
                  </span>
                )}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-700">
                <div
                  className={`h-full transition-all duration-75 ${
                    hud.flipPhase === 'warning'
                      ? 'bg-amber-400'
                      : hud.flipPhase === 'transitioning'
                        ? 'bg-cyan-400'
                        : 'bg-emerald-400'
                  }`}
                  style={{ width: `${Math.round(hud.flipProgress * 100)}%` }}
                />
              </div>
            </div>
          )}

          {showRotateWarning && (
            <div
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300/60 bg-slate-950/85 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-sky-200 shadow-lg backdrop-blur-md"
              role="status"
              aria-live="polite"
            >
              <RotateCw
                className={`h-3.5 w-3.5 ${hud.rotatingPhase === 'rotating' ? 'animate-spin' : ''}`}
              />
              {hud.rotatingPhase === 'warning'
                ? `Platform Rotating Soon (${hud.rotatingWarningSecondsLeft.toFixed(1)}s)`
                : `Platform Rotating · ${hud.rotatingAngleDeg}°`}
            </div>
          )}
        </div>
      )}

      {/* Center Overlays */}
      {hud.phase === 'loading' && (
        <div className="pointer-events-auto flex flex-1 items-center justify-center p-4">
          <div className="flex flex-col items-center gap-3 rounded-2xl bg-slate-900/90 px-6 py-5 text-center text-slate-100 shadow-2xl backdrop-blur-md">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-cyan-400 border-t-transparent" />
            <div className="text-sm font-semibold">Loading Meltdown Facility…</div>
          </div>
        </div>
      )}

      {hud.phase === 'error' && (
        <div className="pointer-events-auto flex flex-1 items-center justify-center p-4">
          <div className="max-w-md rounded-2xl border border-rose-500/40 bg-slate-900/95 p-6 text-slate-100 shadow-2xl backdrop-blur-md">
            <h1 className="text-lg font-bold text-rose-400">Initialization Failed</h1>
            <p className="mt-2 text-sm text-slate-200">{hud.errorMessage}</p>
            <p className="mt-3 text-xs text-slate-400">
              Controller backend: {hud.controllerBackend}
            </p>
          </div>
        </div>
      )}

      {hud.phase === 'menu' && (
        <div className="pointer-events-none flex flex-1 items-end justify-center p-4 pb-6 sm:pb-10">
          <div className="pointer-events-auto w-full max-w-md rounded-2xl border border-slate-700/70 bg-slate-900/88 p-5 text-slate-100 shadow-2xl backdrop-blur-md sm:p-6">
            <div className="text-xs font-semibold uppercase tracking-widest text-amber-300">
              Obsidian Sector · Global Time Trial
            </div>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
              FLIPSHIFT: MELTDOWN
            </h1>
            <p className="mt-1.5 text-sm text-slate-300">
              Race 3 global ghost runners across crumbling obsidian bridges, heat vents, gravity
              flips, rotating platforms, and polarity plates to clear the Escape Gate.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-slate-800/70 p-3 text-xs text-slate-200">
              <div>
                <div className="font-semibold text-white">Move / Jump</div>
                <div className="text-slate-300">WASD / Joystick · Space</div>
              </div>
              <div>
                <div className="font-semibold text-white">Camera</div>
                <div className="text-slate-300">Drag Orbit · Wheel Zoom</div>
              </div>
              <div>
                <div className="font-semibold text-amber-300">World Flips</div>
                <div className="text-slate-300">Authored Gates (F debug)</div>
              </div>
              <div>
                <div className="font-semibold text-sky-300">Restart / Pause</div>
                <div className="text-slate-300">R · P or Esc</div>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                onClick={onStart}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-cyan-400 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg transition hover:bg-cyan-300 active:scale-[0.99]"
              >
                <Play className="h-4 w-4 fill-current" />
                Play Meltdown
              </button>
              <button
                type="button"
                onClick={onStartDemo}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-400/50 bg-slate-800/90 px-4 py-3 text-sm font-bold text-emerald-300 shadow-lg transition hover:bg-slate-700 active:scale-[0.99]"
              >
                <Play className="h-4 w-4" />
                Watch Demo
              </button>
            </div>
          </div>
        </div>
      )}

      {hud.phase === 'paused' && (
        <div className="pointer-events-auto flex flex-1 items-center justify-center bg-slate-950/35 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-xs rounded-2xl border border-slate-700/80 bg-slate-900/92 p-5 text-center text-slate-100 shadow-2xl backdrop-blur-md">
            <h2 className="text-xl font-bold text-white">Paused</h2>
            <p className="mt-1 text-xs text-slate-400">
              {hud.sectionLabel} · Gravity {hud.gravityAxis}
            </p>
            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={onResume}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-cyan-300 active:scale-[0.99]"
              >
                <Play className="h-4 w-4 fill-current" />
                Resume
              </button>
              <button
                type="button"
                onClick={onRetry}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:bg-slate-700 active:scale-[0.99]"
              >
                <RotateCcw className="h-4 w-4" />
                Restart Level
              </button>
            </div>
          </div>
        </div>
      )}

      {hud.phase === 'failed' && (
        <div className="pointer-events-auto fixed inset-0 z-20 flex items-center justify-center overflow-y-auto bg-slate-950/35 p-4 backdrop-blur-[2px]">
          <div className="my-auto w-full max-w-xs rounded-2xl border border-amber-500/40 bg-slate-900/92 p-5 text-center text-slate-100 shadow-2xl backdrop-blur-md">
            <h2 className="text-xl font-bold text-amber-300">
              {hud.lastFallReason ?? 'Fell Out of Bounds'}
            </h2>
            <p className="mt-1 text-xs text-slate-300">
              {hud.sectionLabel} · Attempt #{hud.attempts}
            </p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-300 active:scale-[0.99]"
            >
              <RotateCcw className="h-4 w-4" />
              Retry (R)
            </button>
          </div>
        </div>
      )}

      {hud.phase === 'completed' && (() => {
        const finalTime = hud.completionSeconds ?? hud.elapsedSeconds;
        const medalStyle =
          hud.medal === 'gold'
            ? {
                label: 'Gold Medal',
                iconWrap: 'bg-amber-400/20 text-amber-300 border border-amber-400/40',
                accent: 'text-amber-300',
              }
            : hud.medal === 'silver'
              ? {
                  label: 'Silver Medal',
                  iconWrap: 'bg-slate-300/20 text-slate-200 border border-slate-300/40',
                  accent: 'text-slate-200',
                }
              : {
                  label: 'Bronze Medal',
                  iconWrap: 'bg-orange-500/20 text-orange-300 border border-orange-500/40',
                  accent: 'text-orange-300',
                };

        const rows = [
          {
            key: 'player',
            label: 'YOU',
            country: 'RUN',
            time: finalTime,
            color: '#22d3ee',
            isPlayer: true,
          },
          ...hud.ghostStandings.map((g) => ({
            key: g.name,
            label: g.name,
            country: g.countryCode,
            time: g.finishSeconds,
            color: g.colorHex,
            isPlayer: false,
          })),
        ].sort((a, b) => a.time - b.time);

        return (
          <div className="pointer-events-auto fixed inset-0 z-20 flex items-center justify-center overflow-y-auto bg-slate-950/55 p-4 backdrop-blur-[3px]">
            <div className="my-auto w-full max-w-sm rounded-2xl border border-cyan-400/35 bg-slate-900/95 p-5 text-center text-slate-100 shadow-2xl backdrop-blur-md sm:p-6">
              <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full ${medalStyle.iconWrap}`}>
                <Trophy className="h-6 w-6" />
              </div>
              <h2 className="mt-2.5 text-2xl font-extrabold text-white">Escape Complete</h2>
              <p className={`mt-0.5 text-xs font-bold uppercase tracking-wider ${medalStyle.accent}`}>
                {medalStyle.label} · Top {hud.worldPercentile}% Worldwide
              </p>

              <div className="mt-3.5 grid grid-cols-2 gap-2 rounded-xl bg-slate-800/80 p-3 text-sm">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Time</div>
                  <div className="font-mono font-bold tabular-nums text-white">
                    {formatTimeMs(finalTime)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Attempts</div>
                  <div className="font-mono font-bold tabular-nums text-white">#{hud.attempts}</div>
                </div>
              </div>

              {rows.length > 1 && (
                <div className="mt-3 flex flex-col gap-1 rounded-xl bg-slate-950/60 p-2.5 text-left text-xs">
                  {rows.map((r, idx) => (
                    <div
                      key={r.key}
                      className={`flex items-center justify-between rounded-lg px-2 py-1 ${
                        r.isPlayer ? 'bg-cyan-500/15 text-white font-semibold' : 'text-slate-300'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className="w-4 font-mono text-[11px] text-slate-400">#{idx + 1}</span>
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ backgroundColor: r.color }}
                        />
                        <span>{r.label}</span>
                        <span className="font-mono text-[10px] text-slate-400">{r.country}</span>
                      </span>
                      <span className="font-mono tabular-nums">{formatTimeMs(r.time)}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-4 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={onRetry}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-400 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg transition hover:bg-emerald-300 active:scale-[0.99]"
                >
                  <RotateCcw className="h-4 w-4" />
                  Play Again (R)
                </button>
                <button
                  type="button"
                  onClick={onStartDemo}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-600 bg-slate-800/90 px-4 py-2.5 text-xs font-semibold text-emerald-300 transition hover:bg-slate-700 active:scale-[0.99]"
                >
                  <Play className="h-3.5 w-3.5" />
                  Watch Demo Again
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bottom Area: Touch Controls / Minimal Hint */}
      {hud.phase === 'playing' && (
        <div
          className="flex flex-col gap-2 px-3 pb-3 sm:px-5 sm:pb-5"
          style={{
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
            paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
            paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
          }}
        >
          {showStats && (
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={onTriggerFlip}
                disabled={hud.flipPhase !== 'idle'}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 shadow-lg transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Flip (F)
              </button>
              <button
                type="button"
                onClick={onTriggerRotate}
                disabled={hud.rotatingPhase === 'warning' || hud.rotatingPhase === 'rotating'}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3 py-1.5 text-xs font-bold text-white shadow-lg transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Rotate (G)
              </button>
            </div>
          )}

          {hud.demoActive ? (
            <div className="flex items-center justify-center">
              <div className="pointer-events-auto inline-flex items-center gap-2.5 rounded-xl border border-emerald-400/50 bg-slate-900/88 px-3.5 py-2 text-xs text-slate-100 shadow-xl backdrop-blur-md">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                <span className="font-semibold text-emerald-300">Auto-Play Demo</span>
                <span className="hidden text-slate-400 sm:inline">
                  Drag to orbit · Press WASD to take over
                </span>
                <button
                  type="button"
                  onClick={onStopDemo}
                  className="rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-slate-700"
                >
                  Take Control
                </button>
              </div>
            </div>
          ) : showTouchControls ? (
            <div className="flex items-end justify-between">
              <div
                ref={padRef}
                onPointerDown={handleJoystickDown}
                onPointerMove={handleJoystickMove}
                onPointerUp={handleJoystickUp}
                onPointerCancel={handleJoystickUp}
                className="pointer-events-auto relative flex h-28 w-28 touch-none items-center justify-center rounded-full border-2 border-white/35 bg-slate-900/35 shadow-lg backdrop-blur-xs sm:h-32 sm:w-32"
                role="application"
                aria-label="Virtual movement joystick"
              >
                <div className="h-2 w-2 rounded-full bg-white/30" />
                <div
                  className="pointer-events-none absolute h-12 w-12 rounded-full border border-white/60 bg-cyan-400/75 shadow-md"
                  style={{
                    transform: `translate(${knob.x}px, ${knob.y}px)`,
                  }}
                />
              </div>

              <button
                type="button"
                onPointerDown={handleJumpDown}
                onPointerUp={handleJumpUp}
                onPointerCancel={handleJumpUp}
                className={`pointer-events-auto flex h-24 w-24 touch-none items-center justify-center rounded-full border-2 text-sm font-extrabold uppercase tracking-wider shadow-xl backdrop-blur-xs transition-transform sm:h-28 sm:w-28 ${
                  jumpActive
                    ? 'scale-95 border-amber-200 bg-amber-400 text-slate-950'
                    : 'border-white/40 bg-slate-900/45 text-white'
                }`}
                aria-label="Jump"
              >
                Jump
              </button>
            </div>
          ) : (
            <div className="text-center">
              <span className="inline-block rounded-lg bg-slate-900/60 px-2.5 py-1 text-[11px] font-medium text-slate-100 backdrop-blur-xs">
                WASD: Move · Space: Jump · Drag: Orbit · R: Retry · P: Pause
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
