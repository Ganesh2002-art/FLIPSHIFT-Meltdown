import type { InputSnapshot } from '../core/types';

export interface InputActionCallbacks {
  onTogglePause: () => void;
  onRetry: () => void;
  onStart?: () => void;
  onTriggerFlip?: () => void;
  onTriggerRotate?: () => void;
}

/**
 * Unified input layer combining:
 * - Desktop keyboard (WASD / Arrow keys, Space jump, F gravity flip, G rotate platform, R retry, P/Esc pause)
 * - Desktop mouse (left/right drag to orbit smoothly without pointer lock, wheel to zoom)
 * - Mobile touch (virtual joystick + jump button via imperative setters, plus right-side canvas drag look)
 */
export class InputManager {
  private readonly element: HTMLCanvasElement;
  private readonly callbacks: InputActionCallbacks;

  private readonly keys = new Set<string>();
  private keyboardJumpHeld = false;
  private touchJumpHeld = false;
  private jumpPressedQueued = false;

  private touchMoveX = 0;
  private touchMoveY = 0;

  private activePointerId: number | null = null;
  private activePointerType: string | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private zoomDelta = 0;

  private disposed = false;

  constructor(element: HTMLCanvasElement, callbacks: InputActionCallbacks) {
    this.element = element;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;

    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    if (e.repeat) {
      return;
    }

    if (code === 'Escape' || code === 'KeyP') {
      this.callbacks.onTogglePause();
      return;
    }

    if (code === 'KeyR') {
      this.callbacks.onRetry();
      return;
    }

    if (code === 'KeyF' && this.callbacks.onTriggerFlip) {
      this.callbacks.onTriggerFlip();
      return;
    }

    if (code === 'KeyG' && this.callbacks.onTriggerRotate) {
      this.callbacks.onTriggerRotate();
      return;
    }

    if (code === 'Enter' && this.callbacks.onStart) {
      this.callbacks.onStart();
    }

    if (code === 'Space') {
      this.keyboardJumpHeld = true;
      this.jumpPressedQueued = true;
    }

    this.keys.add(code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    const code = e.code;
    if (code === 'Space') {
      this.keyboardJumpHeld = false;
    }
    this.keys.delete(code);
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) {
      return;
    }
    if (this.activePointerId !== null) {
      return;
    }
    this.activePointerId = e.pointerId;
    this.activePointerType = e.pointerType;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    try {
      this.element.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }
    this.element.focus({ preventScroll: true });
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) {
      return;
    }
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    const multiplier = this.activePointerType === 'touch' ? 1.35 : 1.0;
    this.lookDeltaX += dx * multiplier;
    this.lookDeltaY += dy * multiplier;
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) {
      return;
    }
    try {
      this.element.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors
    }
    this.activePointerId = null;
    this.activePointerType = null;
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const clamped = Math.max(-1, Math.min(1, e.deltaY / 100));
    this.zoomDelta += clamped;
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly handleWindowBlur = (): void => {
    this.clearHeldInputs();
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    this.element.addEventListener('pointerdown', this.handlePointerDown);
    this.element.addEventListener('pointermove', this.handlePointerMove);
    this.element.addEventListener('pointerup', this.handlePointerUp);
    this.element.addEventListener('pointercancel', this.handlePointerUp);
    this.element.addEventListener('wheel', this.handleWheel, { passive: false });
    this.element.addEventListener('contextmenu', this.handleContextMenu);
  }

  public setTouchMove(x: number, y: number): void {
    const lenSq = x * x + y * y;
    if (lenSq > 1) {
      const inv = 1 / Math.sqrt(lenSq);
      this.touchMoveX = x * inv;
      this.touchMoveY = y * inv;
    } else {
      this.touchMoveX = x;
      this.touchMoveY = y;
    }
  }

  public setTouchJump(held: boolean): void {
    if (held && !this.touchJumpHeld) {
      this.jumpPressedQueued = true;
    }
    this.touchJumpHeld = held;
  }

  public clearHeldInputs(): void {
    this.keys.clear();
    this.keyboardJumpHeld = false;
    this.touchJumpHeld = false;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.jumpPressedQueued = false;
    this.activePointerId = null;
    this.activePointerType = null;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    this.zoomDelta = 0;
  }

  public consumeSnapshot(): InputSnapshot {
    let kbX = 0;
    let kbY = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kbX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kbX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kbY += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kbY -= 1;

    let moveX = kbX + this.touchMoveX;
    let moveY = kbY + this.touchMoveY;
    const lenSq = moveX * moveX + moveY * moveY;
    if (lenSq > 1) {
      const inv = 1 / Math.sqrt(lenSq);
      moveX *= inv;
      moveY *= inv;
    }

    const snapshot: InputSnapshot = {
      moveX,
      moveY,
      jumpHeld: this.keyboardJumpHeld || this.touchJumpHeld,
      jumpPressed: this.jumpPressedQueued,
      lookDeltaX: this.lookDeltaX,
      lookDeltaY: this.lookDeltaY,
      zoomDelta: this.zoomDelta,
      isPointerOrbiting: this.activePointerId !== null,
    };

    this.jumpPressedQueued = false;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    this.zoomDelta = 0;

    return snapshot;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.element.removeEventListener('pointerdown', this.handlePointerDown);
    this.element.removeEventListener('pointermove', this.handlePointerMove);
    this.element.removeEventListener('pointerup', this.handlePointerUp);
    this.element.removeEventListener('pointercancel', this.handlePointerUp);
    this.element.removeEventListener('wheel', this.handleWheel);
    this.element.removeEventListener('contextmenu', this.handleContextMenu);
  }
}
