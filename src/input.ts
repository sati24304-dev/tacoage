import { setTouchControls } from '@pillowfort/web-kit/platform';
import type { SimInput } from './types';

const MIN_PITCH_OFFSET = -0.45;
const MAX_PITCH_OFFSET = 0.75;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

interface TouchTrack {
  startX: number;
  startY: number;
  x: number;
  y: number;
}

export interface InputOptions {
  canvas: HTMLCanvasElement;
  swipePad: HTMLElement | null;
  swipeThumb: HTMLElement | null;
  onResetKey?: () => void;
  onTouchDetected?: () => void;
}

export class InputController {
  private keys = new Set<string>();
  private wheelReelIn = 0;
  private wheelReelOut = 0;

  private cameraYawOffset = 0;
  private cameraPitchOffset = 0;

  // Mouse state (left-click hold/drag = move, right-click drag = rotate camera)
  private mouseMoving = false;
  private mouseX = 0;
  private mouseY = 0;
  private mouseRotating = false;
  private lastMouseX = 0;
  private lastMouseY = 0;

  // Canvas touch state (1-finger = move, 2-finger = rotate camera)
  private canvasTouches = new Map<number, TouchTrack>();
  private twoFingerActive = false;
  private lastTwoFingerMidX = 0;
  private lastTwoFingerMidY = 0;

  // Bottom-left string swipe pad state
  private padActive = false;
  private padTouchId: number | null = null;
  private padPointerId: number | null = null;
  private padStartY = 0;
  private swipeReelIn = 0;
  private swipeReelOut = 0;

  private enabled = false;
  public isTouchDevice = false;

  // Reusable output object (zero per-frame allocations)
  private outInput: SimInput = {
    moveX: 0,
    moveZ: 0,
    reelIn: 0,
    reelOut: 0,
    launchPressed: false,
  };

  constructor(private opts: InputOptions) {
    this.isTouchDevice =
      window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('wheel', this.onWheel, { passive: false });

    const { canvas, swipePad } = opts;
    canvas.addEventListener('contextmenu', this.onContextMenu);
    canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);

    // Native multi-touch on canvas for clean 1-finger move / 2-finger rotate
    canvas.addEventListener('touchstart', this.onCanvasTouchStart, { passive: false });
    canvas.addEventListener('touchmove', this.onCanvasTouchMove, { passive: false });
    canvas.addEventListener('touchend', this.onCanvasTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', this.onCanvasTouchEnd, { passive: false });

    // Bottom-left string swipe area (stops propagation so touches never move the player)
    if (swipePad) {
      swipePad.addEventListener('touchstart', this.onPadTouchStart, { passive: false });
      swipePad.addEventListener('touchmove', this.onPadTouchMove, { passive: false });
      swipePad.addEventListener('touchend', this.onPadTouchEnd, { passive: false });
      swipePad.addEventListener('touchcancel', this.onPadTouchEnd, { passive: false });
      swipePad.addEventListener('pointerdown', this.onPadPointerDown);
      window.addEventListener('pointermove', this.onPadPointerMove);
      window.addEventListener('pointerup', this.onPadPointerUp);
      window.addEventListener('pointercancel', this.onPadPointerUp);
    }

    // Ensure generic platform touch overlay stays hidden in favor of custom touch controls
    setTouchControls(null);
  }

  setGameplayActive(active: boolean): void {
    this.enabled = active;
    setTouchControls(null);
    if (!active) {
      this.clearAllInputs();
    }
  }

  private clearAllInputs(): void {
    this.keys.clear();
    this.wheelReelIn = 0;
    this.wheelReelOut = 0;
    this.mouseMoving = false;
    this.mouseRotating = false;
    this.canvasTouches.clear();
    this.twoFingerActive = false;
    this.resetPadState();
  }

  private markTouchDetected(): void {
    if (!this.isTouchDevice) {
      this.isTouchDevice = true;
      this.opts.onTouchDetected?.();
    }
  }

  getCameraYawOffset(): number {
    return this.cameraYawOffset;
  }

  getCameraPitchOffset(): number {
    return this.cameraPitchOffset;
  }

  resetCamera(): void {
    this.cameraYawOffset = 0;
    this.cameraPitchOffset = 0;
  }

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === 'KeyR' && !e.repeat) {
      this.opts.onResetKey?.();
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onBlur = (): void => {
    this.clearAllInputs();
  };

  private onWheel = (e: WheelEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    // Mouse wheel DOWN (deltaY > 0) => Reel in (糸を引く)
    // Mouse wheel UP (deltaY < 0) => Let out (糸を伸ばす)
    const mag = Math.min(2.2, Math.max(0.45, Math.abs(e.deltaY) / 100));
    if (e.deltaY > 0) {
      this.wheelReelIn = Math.min(2.5, this.wheelReelIn + mag * 0.55);
    } else if (e.deltaY < 0) {
      this.wheelReelOut = Math.min(2.5, this.wheelReelOut + mag * 0.55);
    }
  };

  // --- Mouse Pointer Events (non-touch) ---
  private onCanvasPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    if (e.pointerType === 'touch') {
      this.markTouchDetected();
      return; // Handled by native multi-touch listeners
    }
    if (e.button === 0) {
      this.mouseMoving = true;
      this.mouseX = e.clientX;
      this.mouseY = e.clientY;
    } else if (e.button === 2) {
      this.mouseRotating = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    }
  };

  private onWindowPointerMove = (e: PointerEvent): void => {
    if (!this.enabled || e.pointerType === 'touch') return;
    if (this.mouseMoving) {
      if ((e.buttons & 1) === 0) {
        this.mouseMoving = false;
      } else {
        this.mouseX = e.clientX;
        this.mouseY = e.clientY;
      }
    }
    if (this.mouseRotating) {
      if ((e.buttons & 2) === 0) {
        this.mouseRotating = false;
      } else {
        const dx = e.clientX - this.lastMouseX;
        const dy = e.clientY - this.lastMouseY;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.cameraYawOffset -= dx * 0.005;
        this.cameraPitchOffset = clamp(this.cameraPitchOffset - dy * 0.004, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
      }
    }
  };

  private onWindowPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    if (e.button === 0 || (e.buttons & 1) === 0) {
      this.mouseMoving = false;
    }
    if (e.button === 2 || (e.buttons & 2) === 0) {
      this.mouseRotating = false;
    }
  };

  // --- Multi-Touch Events on Canvas (1 finger = move, 2 fingers = rotate) ---
  private onCanvasTouchStart = (e: TouchEvent): void => {
    this.markTouchDetected();
    if (!this.enabled) return;
    e.preventDefault();

    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      this.canvasTouches.set(t.identifier, {
        startX: t.clientX,
        startY: t.clientY,
        x: t.clientX,
        y: t.clientY,
      });
    }

    if (this.canvasTouches.size >= 2) {
      this.syncTwoFingerMidpoint();
      this.twoFingerActive = true;
    } else {
      this.twoFingerActive = false;
    }
  };

  private onCanvasTouchMove = (e: TouchEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();

    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      const rec = this.canvasTouches.get(t.identifier);
      if (rec) {
        rec.x = t.clientX;
        rec.y = t.clientY;
      }
    }

    if (this.canvasTouches.size >= 2) {
      const iter = this.canvasTouches.values();
      const a = iter.next().value;
      const b = iter.next().value;
      if (a && b) {
        const midX = (a.x + b.x) * 0.5;
        const midY = (a.y + b.y) * 0.5;
        if (this.twoFingerActive) {
          const dx = midX - this.lastTwoFingerMidX;
          const dy = midY - this.lastTwoFingerMidY;
          this.cameraYawOffset -= dx * 0.006;
          this.cameraPitchOffset = clamp(this.cameraPitchOffset - dy * 0.0045, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
        }
        this.lastTwoFingerMidX = midX;
        this.lastTwoFingerMidY = midY;
        this.twoFingerActive = true;
      }
    }
  };

  private onCanvasTouchEnd = (e: TouchEvent): void => {
    if (!this.enabled) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      this.canvasTouches.delete(e.changedTouches[i].identifier);
    }
    if (this.canvasTouches.size < 2) {
      this.twoFingerActive = false;
      // Re-anchor remaining single finger so movement does not jump after lifting 2nd finger
      if (this.canvasTouches.size === 1) {
        const remaining = this.canvasTouches.values().next().value;
        if (remaining) {
          remaining.startX = remaining.x;
          remaining.startY = remaining.y;
        }
      }
    } else {
      this.syncTwoFingerMidpoint();
    }
  };

  private syncTwoFingerMidpoint(): void {
    const iter = this.canvasTouches.values();
    const a = iter.next().value;
    const b = iter.next().value;
    if (a && b) {
      this.lastTwoFingerMidX = (a.x + b.x) * 0.5;
      this.lastTwoFingerMidY = (a.y + b.y) * 0.5;
    }
  }

  // --- Bottom-Left String Swipe Area ---
  private updatePadFromClientY(clientY: number): void {
    const pad = this.opts.swipePad;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    const centerY = rect.top + rect.height * 0.5;
    const dragDelta = clientY - this.padStartY;

    // Supports both swiping up/down from touchstart and sliding to top/bottom of pad
    const norm =
      Math.abs(dragDelta) > 10
        ? clamp(dragDelta / 42, -1, 1)
        : clamp((clientY - centerY) / (rect.height * 0.4), -1, 1);

    if (norm < -0.14) {
      this.swipeReelOut = Math.min(1.25, -norm * 1.15);
      this.swipeReelIn = 0;
      pad.dataset.dir = 'up';
    } else if (norm > 0.14) {
      this.swipeReelIn = Math.min(1.25, norm * 1.15);
      this.swipeReelOut = 0;
      pad.dataset.dir = 'down';
    } else {
      this.swipeReelIn = 0;
      this.swipeReelOut = 0;
      delete pad.dataset.dir;
    }

    if (this.opts.swipeThumb) {
      this.opts.swipeThumb.style.transform = `translateY(${(norm * 36).toFixed(1)}px)`;
    }
  }

  private resetPadState(): void {
    this.padActive = false;
    this.padTouchId = null;
    this.padPointerId = null;
    this.swipeReelIn = 0;
    this.swipeReelOut = 0;
    if (this.opts.swipePad) {
      delete this.opts.swipePad.dataset.dir;
    }
    if (this.opts.swipeThumb) {
      this.opts.swipeThumb.style.transform = 'translateY(0px)';
    }
  }

  private onPadTouchStart = (e: TouchEvent): void => {
    this.markTouchDetected();
    e.stopPropagation();
    if (!this.enabled) return;
    e.preventDefault();
    const t = e.changedTouches[0];
    if (!t) return;
    this.padActive = true;
    this.padTouchId = t.identifier;
    this.padStartY = t.clientY;
    this.updatePadFromClientY(t.clientY);
  };

  private onPadTouchMove = (e: TouchEvent): void => {
    e.stopPropagation();
    if (!this.enabled || !this.padActive || this.padTouchId === null) return;
    e.preventDefault();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier === this.padTouchId) {
        this.updatePadFromClientY(t.clientY);
        break;
      }
    }
  };

  private onPadTouchEnd = (e: TouchEvent): void => {
    e.stopPropagation();
    if (this.padTouchId === null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === this.padTouchId) {
        this.resetPadState();
        break;
      }
    }
  };

  private onPadPointerDown = (e: PointerEvent): void => {
    e.stopPropagation();
    if (!this.enabled || e.pointerType === 'touch') return;
    this.padActive = true;
    this.padPointerId = e.pointerId;
    this.padStartY = e.clientY;
    this.updatePadFromClientY(e.clientY);
  };

  private onPadPointerMove = (e: PointerEvent): void => {
    if (!this.enabled || !this.padActive || e.pointerType === 'touch' || e.pointerId !== this.padPointerId) {
      return;
    }
    this.updatePadFromClientY(e.clientY);
  };

  private onPadPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch' || e.pointerId !== this.padPointerId) return;
    this.resetPadState();
  };

  sample(dt: number): SimInput {
    let moveX = 0;
    let moveZ = 0;

    // Keyboard movement (WASD / Arrows)
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ -= 1;

    // Keyboard camera rotation (IJKL + Z/C for yaw)
    const keyYawSpeed = 1.9;
    const keyPitchSpeed = 1.2;
    if (this.keys.has('KeyJ') || this.keys.has('KeyZ')) this.cameraYawOffset += keyYawSpeed * dt;
    if (this.keys.has('KeyL') || this.keys.has('KeyC')) this.cameraYawOffset -= keyYawSpeed * dt;
    if (this.keys.has('KeyI')) {
      this.cameraPitchOffset = clamp(this.cameraPitchOffset + keyPitchSpeed * dt, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
    }
    if (this.keys.has('KeyK')) {
      this.cameraPitchOffset = clamp(this.cameraPitchOffset - keyPitchSpeed * dt, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
    }

    // Left-click hold/drag movement (camera-relative direction from screen center)
    if (this.mouseMoving) {
      const cx = window.innerWidth * 0.5;
      const cy = window.innerHeight * 0.56;
      const dx = this.mouseX - cx;
      const dy = this.mouseY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < 14) {
        moveZ += 0.65;
      } else {
        const radius = Math.max(60, Math.min(window.innerWidth, window.innerHeight) * 0.18);
        const mag = Math.min(1, dist / radius);
        moveX += (dx / dist) * mag;
        moveZ += (-dy / dist) * mag;
      }
    }

    // 1-finger touch movement on canvas (outside swipe pad, and not during 2-finger rotate)
    if (this.canvasTouches.size === 1 && !this.twoFingerActive) {
      const t = this.canvasTouches.values().next().value;
      if (t) {
        const dx = t.x - t.startX;
        const dy = t.y - t.startY;
        const dragDist = Math.hypot(dx, dy);
        if (dragDist > 10) {
          const mag = Math.min(1, dragDist / 52);
          moveX += (dx / dragDist) * mag;
          moveZ += (-dy / dragDist) * mag;
        } else {
          // Gentle tap-and-hold steering relative to screen center
          const cx = window.innerWidth * 0.5;
          const cy = window.innerHeight * 0.56;
          const sdx = t.x - cx;
          const sdy = t.y - cy;
          const sdist = Math.hypot(sdx, sdy);
          if (sdist > 14) {
            const mag = Math.min(0.85, sdist / 120);
            moveX += (sdx / sdist) * mag;
            moveZ += (-sdy / sdist) * mag;
          } else {
            moveZ += 0.55;
          }
        }
      }
    }

    // String controls (Keyboard + Wheel + Bottom-left Swipe Pad)
    let reelIn = this.swipeReelIn;
    let reelOut = this.swipeReelOut;

    if (this.keys.has('Space') || this.keys.has('KeyQ')) {
      reelIn = Math.max(reelIn, 1);
    }
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('KeyE')) {
      reelOut = Math.max(reelOut, 1);
    }

    // Consume smooth wheel impulses
    if (this.wheelReelIn > 0.01) {
      reelIn = Math.max(reelIn, Math.min(1.4, this.wheelReelIn * 2.2));
      this.wheelReelIn = Math.max(0, this.wheelReelIn - dt * 3.8);
    }
    if (this.wheelReelOut > 0.01) {
      reelOut = Math.max(reelOut, Math.min(1.4, this.wheelReelOut * 2.2));
      this.wheelReelOut = Math.max(0, this.wheelReelOut - dt * 3.8);
    }

    // Hardware Gamepad support (Left stick: move, Right stick + L1/R1 + D-pad: camera rotate, A/X/RT: reel in, B/Y/LT: reel out)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || !pad.connected) continue;
      const lx = Math.abs(pad.axes[0] ?? 0) > 0.16 ? (pad.axes[0] ?? 0) : 0;
      const ly = Math.abs(pad.axes[1] ?? 0) > 0.16 ? -(pad.axes[1] ?? 0) : 0;
      const rx = Math.abs(pad.axes[2] ?? 0) > 0.18 ? (pad.axes[2] ?? 0) : 0;
      const ry = Math.abs(pad.axes[3] ?? 0) > 0.18 ? -(pad.axes[3] ?? 0) : 0;

      if (lx !== 0 || ly !== 0) {
        moveX += lx;
        moveZ += ly;
      }

      // Camera rotation: right stick + LB(4)/RB(5) + D-pad(12..15)
      if (rx !== 0) this.cameraYawOffset -= rx * dt * 2.0;
      if (ry !== 0) {
        this.cameraPitchOffset = clamp(this.cameraPitchOffset + ry * dt * 1.35, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
      }
      if (pad.buttons[4]?.pressed || pad.buttons[14]?.pressed) {
        this.cameraYawOffset += 1.9 * dt;
      }
      if (pad.buttons[5]?.pressed || pad.buttons[15]?.pressed) {
        this.cameraYawOffset -= 1.9 * dt;
      }
      if (pad.buttons[12]?.pressed) {
        this.cameraPitchOffset = clamp(this.cameraPitchOffset + 1.2 * dt, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
      }
      if (pad.buttons[13]?.pressed) {
        this.cameraPitchOffset = clamp(this.cameraPitchOffset - 1.2 * dt, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
      }

      // String controls: A(0), X(2), RT(7) => Reel in | B(1), Y(3), LT(6) => Let out
      if (pad.buttons[0]?.pressed || pad.buttons[2]?.pressed || (pad.buttons[7]?.value ?? 0) > 0.25) {
        reelIn = Math.max(reelIn, 1);
      }
      if (pad.buttons[1]?.pressed || pad.buttons[3]?.pressed || (pad.buttons[6]?.value ?? 0) > 0.25) {
        reelOut = Math.max(reelOut, 1);
      }
      break;
    }

    const len = Math.hypot(moveX, moveZ);
    if (len > 1) {
      moveX /= len;
      moveZ /= len;
    }

    this.outInput.moveX = moveX;
    this.outInput.moveZ = moveZ;
    this.outInput.reelIn = reelIn;
    this.outInput.reelOut = reelOut;
    this.outInput.launchPressed = reelIn > 0.15;
    return this.outInput;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('wheel', this.onWheel);

    const { canvas, swipePad } = this.opts;
    canvas.removeEventListener('contextmenu', this.onContextMenu);
    canvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerUp);

    canvas.removeEventListener('touchstart', this.onCanvasTouchStart);
    canvas.removeEventListener('touchmove', this.onCanvasTouchMove);
    canvas.removeEventListener('touchend', this.onCanvasTouchEnd);
    canvas.removeEventListener('touchcancel', this.onCanvasTouchEnd);

    if (swipePad) {
      swipePad.removeEventListener('touchstart', this.onPadTouchStart);
      swipePad.removeEventListener('touchmove', this.onPadTouchMove);
      swipePad.removeEventListener('touchend', this.onPadTouchEnd);
      swipePad.removeEventListener('touchcancel', this.onPadTouchEnd);
      swipePad.removeEventListener('pointerdown', this.onPadPointerDown);
      window.removeEventListener('pointermove', this.onPadPointerMove);
      window.removeEventListener('pointerup', this.onPadPointerUp);
      window.removeEventListener('pointercancel', this.onPadPointerUp);
    }

    setTouchControls(null);
  }
}
