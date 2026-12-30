// src/main.ts
import * as THREE3 from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

// ../opt/pillowfort/web-kit/platform.ts
var HOST_STORAGE_TIMEOUT_MS = 2e3;
var timedOutStorages = /* @__PURE__ */ new WeakSet();
function getPillowfort() {
  return globalThis.pillowfort;
}
function callHostStorage(storage, fn) {
  if (timedOutStorages.has(storage)) {
    return Promise.reject(new Error("Host storage timed out"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOutStorages.add(storage);
      console.warn(
        "[web-kit] host storage timed out; falling back to localStorage for this session."
      );
      reject(new Error("Host storage timed out"));
    }, HOST_STORAGE_TIMEOUT_MS);
    Promise.resolve().then(fn).then(
      (value) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}
function readLocalStorage(key, defaultValue) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === null || raw === void 0) return defaultValue;
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}
function writeLocalStorage(key, value) {
  try {
    if (value === void 0) {
      globalThis.localStorage?.removeItem(key);
      return;
    }
    const serialized = JSON.stringify(value);
    if (serialized !== void 0) {
      globalThis.localStorage?.setItem(key, serialized);
    }
  } catch {
  }
}
async function loadState(key, defaultValue) {
  const storage = getPillowfort()?.storage;
  if (storage?.get) {
    try {
      const value = await callHostStorage(
        storage,
        () => storage.get(key, defaultValue)
      );
      return value === null || value === void 0 ? defaultValue : value;
    } catch {
    }
  }
  return readLocalStorage(key, defaultValue);
}
async function saveState(key, value) {
  const storage = getPillowfort()?.storage;
  if (storage?.set) {
    try {
      return await callHostStorage(storage, () => storage.set(key, value));
    } catch {
    }
  }
  writeLocalStorage(key, value);
  return value;
}
function setTouchControls(controls) {
  try {
    globalThis.pillowfort?.gamepad?.setControls(controls);
  } catch {
  }
}

// ../opt/pillowfort/web-kit/audio.ts
function clamp01(v) {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
async function readSavedMute(key) {
  const val = await loadState(key, null);
  return typeof val === "boolean" ? val : null;
}
function writeSavedMute(key, muted) {
  void saveState(key, muted);
}
function createAudio(options = {}) {
  let bgmVolume = clamp01(options.bgmVolume ?? 0.5);
  let sfxVolume = clamp01(options.sfxVolume ?? 0.8);
  let muted = Boolean(options.muted ?? false);
  const muteStorageKey = options.muteStorageKey;
  const defaultSfxMinGapMs = Math.max(0, options.defaultSfxMinGapMs ?? 40);
  const now = options.now ?? (() => performance.now());
  let ctx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let disposed = false;
  let muteExplicitlySet = false;
  const rawBytes = /* @__PURE__ */ new Map();
  const decoded = /* @__PURE__ */ new Map();
  const pendingLoads = /* @__PURE__ */ new Map();
  const registeredKeys = /* @__PURE__ */ new Set();
  const pendingDecodes = /* @__PURE__ */ new Map();
  const lastSfxAt = /* @__PURE__ */ new Map();
  let currentBgm = null;
  let pendingBgm = null;
  let loadingBgmKey = null;
  let bgmGeneration = 0;
  if (muteStorageKey) {
    void readSavedMute(muteStorageKey).then((saved) => {
      if (!disposed && !muteExplicitlySet && saved !== null) {
        muted = saved;
        syncGains();
      }
    });
  }
  function syncGains() {
    if (masterGain) masterGain.gain.value = muted ? 0 : 1;
    if (bgmGain) bgmGain.gain.value = bgmVolume;
    if (sfxGain) sfxGain.gain.value = sfxVolume;
  }
  function ensureContext() {
    if (disposed) return null;
    if (ctx) return ctx;
    const ctor = options.createContext ?? (() => {
      const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AudioCtx) throw new Error("AudioContext unavailable");
      return new AudioCtx();
    });
    try {
      ctx = ctor();
      masterGain = ctx.createGain();
      bgmGain = ctx.createGain();
      sfxGain = ctx.createGain();
      bgmGain.connect(masterGain);
      sfxGain.connect(masterGain);
      masterGain.connect(ctx.destination);
      syncGains();
      return ctx;
    } catch {
      ctx = null;
      return null;
    }
  }
  async function fetchBytes(url) {
    try {
      const res = await fetch(String(url));
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }
  async function resolveBuffer(keyOrUrl) {
    if (disposed) return null;
    const cached = decoded.get(keyOrUrl);
    if (cached) return cached;
    const inflight = pendingDecodes.get(keyOrUrl);
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const pendingLoad = pendingLoads.get(keyOrUrl);
        if (pendingLoad) {
          await pendingLoad;
          if (disposed) return null;
          const afterLoad = decoded.get(keyOrUrl);
          if (afterLoad) return afterLoad;
        }
        const audioCtx = ensureContext();
        if (!audioCtx) return null;
        let bytes = rawBytes.get(keyOrUrl);
        if (!bytes) {
          if (registeredKeys.has(keyOrUrl)) return null;
          const fetched = await fetchBytes(keyOrUrl);
          if (!fetched || disposed) return null;
          bytes = fetched;
        }
        const buf = await audioCtx.decodeAudioData(bytes.slice(0));
        if (disposed) return null;
        rawBytes.delete(keyOrUrl);
        decoded.set(keyOrUrl, buf);
        return buf;
      } catch {
        rawBytes.delete(keyOrUrl);
        return null;
      } finally {
        pendingDecodes.delete(keyOrUrl);
      }
    })();
    pendingDecodes.set(keyOrUrl, task);
    return task;
  }
  function stopBgm(fadeMs = 0) {
    bgmGeneration++;
    pendingBgm = null;
    loadingBgmKey = null;
    if (!currentBgm) return;
    const active = currentBgm;
    currentBgm = null;
    try {
      if (fadeMs > 0 && ctx && active.gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        active.gain.gain.cancelScheduledValues?.(t);
        active.gain.gain.setValueAtTime?.(active.gain.gain.value, t);
        active.gain.gain.linearRampToValueAtTime(0, t + fadeMs / 1e3);
        active.source.stop(t + fadeMs / 1e3);
      } else {
        active.source.stop();
      }
    } catch {
    }
  }
  function startBgmNow(key, opts, gen) {
    loadingBgmKey = key;
    void resolveBuffer(key).then((buffer) => {
      if (gen === bgmGeneration && loadingBgmKey === key) {
        loadingBgmKey = null;
      }
      if (disposed || gen !== bgmGeneration || !buffer || !ctx || !bgmGain) {
        return;
      }
      if (ctx.state === "suspended") {
        pendingBgm = { key, opts };
        return;
      }
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      const targetVol = clamp01(opts.volume ?? 1);
      source.buffer = buffer;
      source.loop = opts.loop ?? true;
      source.connect(gain);
      gain.connect(bgmGain);
      const fadeMs = Math.max(0, opts.fadeMs ?? 0);
      if (fadeMs > 0 && gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        gain.gain.setValueAtTime?.(0, t);
        gain.gain.linearRampToValueAtTime(targetVol, t + fadeMs / 1e3);
      } else {
        gain.gain.value = targetVol;
      }
      source.onended = () => {
        if (currentBgm?.source === source) {
          currentBgm = null;
        }
      };
      source.start();
      currentBgm = { key, source, gain };
    });
  }
  function playBgm(keyOrUrl, opts = {}) {
    if (disposed) return;
    if (currentBgm?.key === keyOrUrl || loadingBgmKey === keyOrUrl) return;
    stopBgm(opts.fadeMs ?? 0);
    const gen = ++bgmGeneration;
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state === "suspended") {
      pendingBgm = { key: keyOrUrl, opts };
      return;
    }
    startBgmNow(keyOrUrl, opts, gen);
  }
  async function unlock() {
    if (disposed) return;
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {
        return;
      }
    }
    if (audioCtx.state === "running") {
      abort.abort();
      if (pendingBgm && !disposed) {
        const { key, opts } = pendingBgm;
        pendingBgm = null;
        startBgmNow(key, opts, bgmGeneration);
      }
    }
  }
  const abort = new AbortController();
  const win = globalThis.window;
  if (win?.addEventListener) {
    const onGesture = () => {
      void unlock();
    };
    win.addEventListener("pointerdown", onGesture, { signal: abort.signal });
    win.addEventListener("keydown", onGesture, { signal: abort.signal });
  }
  return {
    get context() {
      return ctx;
    },
    get bgmGain() {
      return bgmGain;
    },
    get sfxGain() {
      return sfxGain;
    },
    unlock,
    async load(tracks) {
      if (disposed) return { loaded: [], failed: Object.keys(tracks) };
      const loaded = [];
      const failed = [];
      await Promise.all(
        Object.entries(tracks).map(([key, url]) => {
          registeredKeys.add(key);
          const task = (async () => {
            const bytes = await fetchBytes(url);
            if (!bytes || disposed) {
              failed.push(key);
              return;
            }
            if (ctx) {
              try {
                const buf = await ctx.decodeAudioData(bytes.slice(0));
                if (disposed) {
                  failed.push(key);
                  return;
                }
                decoded.set(key, buf);
                loaded.push(key);
                return;
              } catch {
                failed.push(key);
                return;
              }
            }
            rawBytes.set(key, bytes);
            loaded.push(key);
          })();
          const tracked = task.finally(() => {
            if (pendingLoads.get(key) === tracked) {
              pendingLoads.delete(key);
            }
          });
          pendingLoads.set(key, tracked);
          return tracked;
        })
      );
      return { loaded, failed };
    },
    playBgm,
    stopBgm,
    playSfx(keyOrUrl, opts = {}) {
      if (disposed || muted) return;
      const audioCtx = ensureContext();
      if (!audioCtx || audioCtx.state === "suspended" || !sfxGain) return;
      const minGap = opts.minGapMs ?? defaultSfxMinGapMs;
      const t = now();
      const prev = lastSfxAt.get(keyOrUrl);
      if (minGap > 0 && prev !== void 0 && t - prev < minGap) return;
      lastSfxAt.set(keyOrUrl, t);
      void resolveBuffer(keyOrUrl).then((buffer) => {
        if (disposed || muted || !buffer || !ctx || !sfxGain) return;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        const baseRate = opts.rate ?? 1;
        const jitter = opts.jitter ?? 0;
        if (source.playbackRate) {
          source.playbackRate.value = jitter > 0 ? Math.max(0.25, baseRate + (Math.random() * 2 - 1) * jitter) : baseRate;
        }
        gain.gain.value = clamp01(opts.volume ?? 1);
        source.connect(gain);
        gain.connect(sfxGain);
        source.start();
      });
    },
    setMuted(next) {
      muteExplicitlySet = true;
      muted = Boolean(next);
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
    },
    toggleMute() {
      muteExplicitlySet = true;
      muted = !muted;
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
      return muted;
    },
    isMuted: () => muted,
    setBgmVolume(volume) {
      bgmVolume = clamp01(volume);
      syncGains();
    },
    setSfxVolume(volume) {
      sfxVolume = clamp01(volume);
      syncGains();
    },
    dispose() {
      disposed = true;
      stopBgm();
      abort.abort();
      const toClose = ctx;
      ctx = null;
      masterGain = null;
      bgmGain = null;
      sfxGain = null;
      void toClose?.close?.().catch(() => {
      });
    }
  };
}

// src/audio.ts
var KiteAudio = class {
  audio = createAudio({
    bgmVolume: 0.38,
    sfxVolume: 0.65,
    muteStorageKey: "koutei_kite_muted",
    defaultSfxMinGapMs: 55
  });
  loaded = false;
  windNodeStarted = false;
  windGain = null;
  windFilter = null;
  lastWindTarget = -1;
  async preload() {
    if (this.loaded) return;
    await this.audio.load({
      bgm: "assets/audio/bgm_sky.mp3",
      launch: "assets/audio/sfx_launch.wav",
      reelIn: "assets/audio/sfx_reel_in.wav",
      reelOut: "assets/audio/sfx_reel_out.wav",
      gust: "assets/audio/sfx_gust.wav",
      cloud: "assets/audio/sfx_cloud.wav",
      clear: "assets/audio/sfx_clear.wav",
      click: "assets/audio/sfx_click.wav"
    });
    this.loaded = true;
  }
  unlockAndStartBgm() {
    this.audio.unlock();
    this.audio.playBgm("bgm", { loop: true, volume: 0.4, fadeMs: 600 });
    this.ensureWindLoop();
  }
  ensureWindLoop() {
    if (this.windNodeStarted) return;
    const ctx = this.audio.context;
    const sfxGain = this.audio.sfxGain;
    if (!ctx || !sfxGain) return;
    const bufLen = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = last * 2.2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 360;
    filter.Q.value = 1.4;
    const gain = ctx.createGain();
    gain.gain.value = 0.02;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);
    src.start();
    this.windFilter = filter;
    this.windGain = gain;
    this.windNodeStarted = true;
  }
  updateWindAmbience(windSpeed, altitude, active) {
    if (!this.windGain || !this.windFilter || !this.audio.context) return;
    const targetGain = active ? Math.min(0.22, 0.025 + windSpeed / 18 * 0.08 + altitude / 100 * 0.09) : 0.015;
    if (Math.abs(targetGain - this.lastWindTarget) < 8e-3) return;
    this.lastWindTarget = targetGain;
    const now = this.audio.context.currentTime;
    this.windGain.gain.setTargetAtTime(targetGain, now, 0.15);
    const freq = 260 + Math.min(900, windSpeed * 28 + altitude * 4.5);
    this.windFilter.frequency.setTargetAtTime(freq, now, 0.18);
  }
  playKotoNote(freq, startOffset, duration, peakGain) {
    const ctx = this.audio.context;
    const sfxGain = this.audio.sfxGain;
    if (!ctx || !sfxGain || this.audio.isMuted()) return;
    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, t0);
    harm.type = "sine";
    harm.frequency.setValueAtTime(freq * 2, t0);
    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.35, t0);
    harmGain.gain.exponentialRampToValueAtTime(0.02, t0 + duration * 0.45);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(5200, freq * 6.5), t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(450, freq * 1.4), t0 + duration);
    gain.gain.setValueAtTime(1e-4, t0);
    gain.gain.linearRampToValueAtTime(peakGain, t0 + 8e-3);
    gain.gain.exponentialRampToValueAtTime(1e-4, t0 + duration);
    osc.connect(filter);
    harm.connect(harmGain);
    harmGain.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);
    osc.start(t0);
    harm.start(t0);
    osc.stop(t0 + duration + 0.04);
    harm.stop(t0 + duration + 0.04);
  }
  playTaikoAccent(startOffset = 0, peakGain = 0.28) {
    const ctx = this.audio.context;
    const sfxGain = this.audio.sfxGain;
    if (!ctx || !sfxGain || this.audio.isMuted()) return;
    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(128, t0);
    osc.frequency.exponentialRampToValueAtTime(56, t0 + 0.26);
    gain.gain.setValueAtTime(1e-4, t0);
    gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(1e-4, t0 + 0.42);
    osc.connect(gain);
    gain.connect(sfxGain);
    osc.start(t0);
    osc.stop(t0 + 0.46);
  }
  playLaunch() {
    this.audio.playSfx("launch", { volume: 0.85, minGapMs: 300 });
    const notes = [587.33, 783.99, 880];
    notes.forEach((freq, i) => {
      this.playKotoNote(freq, i * 0.065, 0.55, 0.14);
    });
  }
  playReelIn() {
    this.audio.playSfx("reelIn", { volume: 0.42, jitter: 0.08, minGapMs: 80 });
  }
  playReelOut() {
    this.audio.playSfx("reelOut", { volume: 0.36, jitter: 0.08, minGapMs: 85 });
  }
  playGust() {
    this.audio.playSfx("gust", { volume: 0.68, minGapMs: 1200 });
  }
  playCloud() {
    this.audio.playSfx("cloud", { volume: 0.72, minGapMs: 2e3 });
  }
  playClear() {
    this.audio.playSfx("clear", { volume: 0.9, minGapMs: 500 });
    this.playTaikoAccent(0, 0.26);
    this.playTaikoAccent(0.22, 0.18);
    const gliss = [293.66, 329.63, 392, 440, 587.33, 659.25, 783.99, 880, 1174.66];
    gliss.forEach((freq, i) => {
      this.playKotoNote(freq, 0.08 + i * 0.055, 0.95, 0.13);
    });
  }
  playClick() {
    this.audio.playSfx("click", { volume: 0.5, minGapMs: 60 });
  }
  toggleMute() {
    this.audio.toggleMute();
    return this.audio.isMuted();
  }
  isMuted() {
    return this.audio.isMuted();
  }
  suspend() {
    if (this.audio.context && this.audio.context.state === "running") {
      void this.audio.context.suspend();
    }
  }
  resume() {
    if (this.audio.context && this.audio.context.state === "suspended" && !this.audio.isMuted()) {
      void this.audio.context.resume();
    }
  }
};

// src/input.ts
var MIN_PITCH_OFFSET = -0.45;
var MAX_PITCH_OFFSET = 0.75;
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
var InputController = class {
  constructor(opts) {
    this.opts = opts;
    this.isTouchDevice = window.matchMedia?.("(pointer: coarse)").matches || "ontouchstart" in window;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    window.addEventListener("wheel", this.onWheel, { passive: false });
    const { canvas: canvas2, swipePad } = opts;
    canvas2.addEventListener("contextmenu", this.onContextMenu);
    canvas2.addEventListener("pointerdown", this.onCanvasPointerDown);
    window.addEventListener("pointermove", this.onWindowPointerMove);
    window.addEventListener("pointerup", this.onWindowPointerUp);
    window.addEventListener("pointercancel", this.onWindowPointerUp);
    canvas2.addEventListener("touchstart", this.onCanvasTouchStart, { passive: false });
    canvas2.addEventListener("touchmove", this.onCanvasTouchMove, { passive: false });
    canvas2.addEventListener("touchend", this.onCanvasTouchEnd, { passive: false });
    canvas2.addEventListener("touchcancel", this.onCanvasTouchEnd, { passive: false });
    if (swipePad) {
      swipePad.addEventListener("touchstart", this.onPadTouchStart, { passive: false });
      swipePad.addEventListener("touchmove", this.onPadTouchMove, { passive: false });
      swipePad.addEventListener("touchend", this.onPadTouchEnd, { passive: false });
      swipePad.addEventListener("touchcancel", this.onPadTouchEnd, { passive: false });
      swipePad.addEventListener("pointerdown", this.onPadPointerDown);
      window.addEventListener("pointermove", this.onPadPointerMove);
      window.addEventListener("pointerup", this.onPadPointerUp);
      window.addEventListener("pointercancel", this.onPadPointerUp);
    }
    setTouchControls(null);
  }
  opts;
  keys = /* @__PURE__ */ new Set();
  wheelReelIn = 0;
  wheelReelOut = 0;
  cameraYawOffset = 0;
  cameraPitchOffset = 0;
  // Mouse state (left-click hold/drag = move, right-click drag = rotate camera)
  mouseMoving = false;
  mouseX = 0;
  mouseY = 0;
  mouseRotating = false;
  lastMouseX = 0;
  lastMouseY = 0;
  // Canvas touch state (1-finger = move, 2-finger = rotate camera)
  canvasTouches = /* @__PURE__ */ new Map();
  twoFingerActive = false;
  lastTwoFingerMidX = 0;
  lastTwoFingerMidY = 0;
  // Bottom-left string swipe pad state
  padActive = false;
  padTouchId = null;
  padPointerId = null;
  padStartY = 0;
  swipeReelIn = 0;
  swipeReelOut = 0;
  enabled = false;
  isTouchDevice = false;
  // Reusable output object (zero per-frame allocations)
  outInput = {
    moveX: 0,
    moveZ: 0,
    reelIn: 0,
    reelOut: 0,
    launchPressed: false
  };
  setGameplayActive(active) {
    this.enabled = active;
    setTouchControls(null);
    if (!active) {
      this.clearAllInputs();
    }
  }
  clearAllInputs() {
    this.keys.clear();
    this.wheelReelIn = 0;
    this.wheelReelOut = 0;
    this.mouseMoving = false;
    this.mouseRotating = false;
    this.canvasTouches.clear();
    this.twoFingerActive = false;
    this.resetPadState();
  }
  markTouchDetected() {
    if (!this.isTouchDevice) {
      this.isTouchDevice = true;
      this.opts.onTouchDetected?.();
    }
  }
  getCameraYawOffset() {
    return this.cameraYawOffset;
  }
  getCameraPitchOffset() {
    return this.cameraPitchOffset;
  }
  resetCamera() {
    this.cameraYawOffset = 0;
    this.cameraPitchOffset = 0;
  }
  onContextMenu = (e) => {
    e.preventDefault();
  };
  onKeyDown = (e) => {
    if (!this.enabled) return;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === "KeyR" && !e.repeat) {
      this.opts.onResetKey?.();
      return;
    }
    this.keys.add(e.code);
  };
  onKeyUp = (e) => {
    this.keys.delete(e.code);
  };
  onBlur = () => {
    this.clearAllInputs();
  };
  onWheel = (e) => {
    if (!this.enabled) return;
    e.preventDefault();
    const mag = Math.min(2.2, Math.max(0.45, Math.abs(e.deltaY) / 100));
    if (e.deltaY > 0) {
      this.wheelReelIn = Math.min(2.5, this.wheelReelIn + mag * 0.55);
    } else if (e.deltaY < 0) {
      this.wheelReelOut = Math.min(2.5, this.wheelReelOut + mag * 0.55);
    }
  };
  // --- Mouse Pointer Events (non-touch) ---
  onCanvasPointerDown = (e) => {
    if (!this.enabled) return;
    if (e.pointerType === "touch") {
      this.markTouchDetected();
      return;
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
  onWindowPointerMove = (e) => {
    if (!this.enabled || e.pointerType === "touch") return;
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
        this.cameraYawOffset -= dx * 5e-3;
        this.cameraPitchOffset = clamp(this.cameraPitchOffset - dy * 4e-3, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
      }
    }
  };
  onWindowPointerUp = (e) => {
    if (e.pointerType === "touch") return;
    if (e.button === 0 || (e.buttons & 1) === 0) {
      this.mouseMoving = false;
    }
    if (e.button === 2 || (e.buttons & 2) === 0) {
      this.mouseRotating = false;
    }
  };
  // --- Multi-Touch Events on Canvas (1 finger = move, 2 fingers = rotate) ---
  onCanvasTouchStart = (e) => {
    this.markTouchDetected();
    if (!this.enabled) return;
    e.preventDefault();
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      this.canvasTouches.set(t.identifier, {
        startX: t.clientX,
        startY: t.clientY,
        x: t.clientX,
        y: t.clientY
      });
    }
    if (this.canvasTouches.size >= 2) {
      this.syncTwoFingerMidpoint();
      this.twoFingerActive = true;
    } else {
      this.twoFingerActive = false;
    }
  };
  onCanvasTouchMove = (e) => {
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
          this.cameraYawOffset -= dx * 6e-3;
          this.cameraPitchOffset = clamp(this.cameraPitchOffset - dy * 45e-4, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
        }
        this.lastTwoFingerMidX = midX;
        this.lastTwoFingerMidY = midY;
        this.twoFingerActive = true;
      }
    }
  };
  onCanvasTouchEnd = (e) => {
    if (!this.enabled) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      this.canvasTouches.delete(e.changedTouches[i].identifier);
    }
    if (this.canvasTouches.size < 2) {
      this.twoFingerActive = false;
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
  syncTwoFingerMidpoint() {
    const iter = this.canvasTouches.values();
    const a = iter.next().value;
    const b = iter.next().value;
    if (a && b) {
      this.lastTwoFingerMidX = (a.x + b.x) * 0.5;
      this.lastTwoFingerMidY = (a.y + b.y) * 0.5;
    }
  }
  // --- Bottom-Left String Swipe Area ---
  updatePadFromClientY(clientY) {
    const pad = this.opts.swipePad;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    const centerY = rect.top + rect.height * 0.5;
    const dragDelta = clientY - this.padStartY;
    const norm = Math.abs(dragDelta) > 10 ? clamp(dragDelta / 42, -1, 1) : clamp((clientY - centerY) / (rect.height * 0.4), -1, 1);
    if (norm < -0.14) {
      this.swipeReelOut = Math.min(1.25, -norm * 1.15);
      this.swipeReelIn = 0;
      pad.dataset.dir = "up";
    } else if (norm > 0.14) {
      this.swipeReelIn = Math.min(1.25, norm * 1.15);
      this.swipeReelOut = 0;
      pad.dataset.dir = "down";
    } else {
      this.swipeReelIn = 0;
      this.swipeReelOut = 0;
      delete pad.dataset.dir;
    }
    if (this.opts.swipeThumb) {
      this.opts.swipeThumb.style.transform = `translateY(${(norm * 36).toFixed(1)}px)`;
    }
  }
  resetPadState() {
    this.padActive = false;
    this.padTouchId = null;
    this.padPointerId = null;
    this.swipeReelIn = 0;
    this.swipeReelOut = 0;
    if (this.opts.swipePad) {
      delete this.opts.swipePad.dataset.dir;
    }
    if (this.opts.swipeThumb) {
      this.opts.swipeThumb.style.transform = "translateY(0px)";
    }
  }
  onPadTouchStart = (e) => {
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
  onPadTouchMove = (e) => {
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
  onPadTouchEnd = (e) => {
    e.stopPropagation();
    if (this.padTouchId === null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === this.padTouchId) {
        this.resetPadState();
        break;
      }
    }
  };
  onPadPointerDown = (e) => {
    e.stopPropagation();
    if (!this.enabled || e.pointerType === "touch") return;
    this.padActive = true;
    this.padPointerId = e.pointerId;
    this.padStartY = e.clientY;
    this.updatePadFromClientY(e.clientY);
  };
  onPadPointerMove = (e) => {
    if (!this.enabled || !this.padActive || e.pointerType === "touch" || e.pointerId !== this.padPointerId) {
      return;
    }
    this.updatePadFromClientY(e.clientY);
  };
  onPadPointerUp = (e) => {
    if (e.pointerType === "touch" || e.pointerId !== this.padPointerId) return;
    this.resetPadState();
  };
  sample(dt) {
    let moveX = 0;
    let moveZ = 0;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) moveX -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) moveX += 1;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) moveZ += 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) moveZ -= 1;
    const keyYawSpeed = 1.9;
    const keyPitchSpeed = 1.2;
    if (this.keys.has("KeyJ") || this.keys.has("KeyZ")) this.cameraYawOffset += keyYawSpeed * dt;
    if (this.keys.has("KeyL") || this.keys.has("KeyC")) this.cameraYawOffset -= keyYawSpeed * dt;
    if (this.keys.has("KeyI")) {
      this.cameraPitchOffset = clamp(this.cameraPitchOffset + keyPitchSpeed * dt, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
    }
    if (this.keys.has("KeyK")) {
      this.cameraPitchOffset = clamp(this.cameraPitchOffset - keyPitchSpeed * dt, MIN_PITCH_OFFSET, MAX_PITCH_OFFSET);
    }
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
        moveX += dx / dist * mag;
        moveZ += -dy / dist * mag;
      }
    }
    if (this.canvasTouches.size === 1 && !this.twoFingerActive) {
      const t = this.canvasTouches.values().next().value;
      if (t) {
        const dx = t.x - t.startX;
        const dy = t.y - t.startY;
        const dragDist = Math.hypot(dx, dy);
        if (dragDist > 10) {
          const mag = Math.min(1, dragDist / 52);
          moveX += dx / dragDist * mag;
          moveZ += -dy / dragDist * mag;
        } else {
          const cx = window.innerWidth * 0.5;
          const cy = window.innerHeight * 0.56;
          const sdx = t.x - cx;
          const sdy = t.y - cy;
          const sdist = Math.hypot(sdx, sdy);
          if (sdist > 14) {
            const mag = Math.min(0.85, sdist / 120);
            moveX += sdx / sdist * mag;
            moveZ += -sdy / sdist * mag;
          } else {
            moveZ += 0.55;
          }
        }
      }
    }
    let reelIn = this.swipeReelIn;
    let reelOut = this.swipeReelOut;
    if (this.keys.has("Space") || this.keys.has("KeyQ")) {
      reelIn = Math.max(reelIn, 1);
    }
    if (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") || this.keys.has("KeyE")) {
      reelOut = Math.max(reelOut, 1);
    }
    if (this.wheelReelIn > 0.01) {
      reelIn = Math.max(reelIn, Math.min(1.4, this.wheelReelIn * 2.2));
      this.wheelReelIn = Math.max(0, this.wheelReelIn - dt * 3.8);
    }
    if (this.wheelReelOut > 0.01) {
      reelOut = Math.max(reelOut, Math.min(1.4, this.wheelReelOut * 2.2));
      this.wheelReelOut = Math.max(0, this.wheelReelOut - dt * 3.8);
    }
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || !pad.connected) continue;
      const lx = Math.abs(pad.axes[0] ?? 0) > 0.16 ? pad.axes[0] ?? 0 : 0;
      const ly = Math.abs(pad.axes[1] ?? 0) > 0.16 ? -(pad.axes[1] ?? 0) : 0;
      const rx = Math.abs(pad.axes[2] ?? 0) > 0.18 ? pad.axes[2] ?? 0 : 0;
      const ry = Math.abs(pad.axes[3] ?? 0) > 0.18 ? -(pad.axes[3] ?? 0) : 0;
      if (lx !== 0 || ly !== 0) {
        moveX += lx;
        moveZ += ly;
      }
      if (rx !== 0) this.cameraYawOffset -= rx * dt * 2;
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
  dispose() {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("wheel", this.onWheel);
    const { canvas: canvas2, swipePad } = this.opts;
    canvas2.removeEventListener("contextmenu", this.onContextMenu);
    canvas2.removeEventListener("pointerdown", this.onCanvasPointerDown);
    window.removeEventListener("pointermove", this.onWindowPointerMove);
    window.removeEventListener("pointerup", this.onWindowPointerUp);
    window.removeEventListener("pointercancel", this.onWindowPointerUp);
    canvas2.removeEventListener("touchstart", this.onCanvasTouchStart);
    canvas2.removeEventListener("touchmove", this.onCanvasTouchMove);
    canvas2.removeEventListener("touchend", this.onCanvasTouchEnd);
    canvas2.removeEventListener("touchcancel", this.onCanvasTouchEnd);
    if (swipePad) {
      swipePad.removeEventListener("touchstart", this.onPadTouchStart);
      swipePad.removeEventListener("touchmove", this.onPadTouchMove);
      swipePad.removeEventListener("touchend", this.onPadTouchEnd);
      swipePad.removeEventListener("touchcancel", this.onPadTouchEnd);
      swipePad.removeEventListener("pointerdown", this.onPadPointerDown);
      window.removeEventListener("pointermove", this.onPadPointerMove);
      window.removeEventListener("pointerup", this.onPadPointerUp);
      window.removeEventListener("pointercancel", this.onPadPointerUp);
    }
    setTouchControls(null);
  }
};

// src/kites.ts
var KITE_SPECS = {
  wadako: {
    id: "wadako",
    name: "\u548C\u51E7",
    shortName: "\u548C\u51E7",
    archetype: "\u30D0\u30E9\u30F3\u30B9\u578B",
    shortArchetype: "\u30D0\u30E9\u30F3\u30B9",
    description: "\u63DA\u529B\u3068\u5B89\u5B9A\u6027\u306E\u30D0\u30E9\u30F3\u30B9\u304C\u826F\u304F\u6271\u3044\u3084\u3059\u3044\u6A19\u6E96\u30BF\u30A4\u30D7",
    selectBanner: "\u548C\u51E7\uFF08\u30D0\u30E9\u30F3\u30B9\u578B\uFF09\u3092\u9078\u629E\uFF01\u6271\u3044\u3084\u3059\u304F\u5B89\u5B9A\u3057\u305F\u98DB\u884C\uFF01",
    accentColor: "#ff5b4d",
    modelPath: "assets/models/kite.glb",
    modelYOffset: -0.92,
    tails: [
      { color: 16765503, width: 0.16, length: 3.6, x: -0.22, y: -0.88, z: -0.02, phase: 0 },
      { color: 16731469, width: 0.14, length: 3.2, x: 0.22, y: -0.88, z: -0.02, phase: 1.4 }
    ],
    physics: {
      liftCoeff: 0.92,
      thermalMul: 1,
      gravity: 6.2,
      runLiftBonus: 1.85,
      reelLiftBonus: 11.5,
      windPush: 1.15,
      airDamp: 0.95,
      maxSpeed: 24,
      climbTransfer: 0.42,
      swayAmp: 1.2,
      rollSens: 0.045,
      reelInSpeed: 18,
      reelOutSpeed: 20,
      minTautFactor: 0.45,
      tensionStability: 1,
      launchVy: 8.8
    }
  },
  delta: {
    id: "delta",
    name: "\u30C7\u30EB\u30BF\u30AB\u30A4\u30C8",
    shortName: "\u30C7\u30EB\u30BF",
    archetype: "\u4E0A\u6607\u30FB\u30B9\u30D4\u30FC\u30C9\u578B",
    shortArchetype: "\u4E0A\u6607\u30FB\u901F",
    description: "\u98A8\u3084\u4E0A\u6607\u6C17\u6D41\u3067\u4E00\u6C17\u306B\u6025\u4E0A\u6607\uFF01\u6A2A\u98A8\u3084\u6025\u64CD\u4F5C\u306B\u306F\u3084\u3084\u654F\u611F",
    selectBanner: "\u30C7\u30EB\u30BF\u30AB\u30A4\u30C8\uFF08\u4E0A\u6607\u30FB\u30B9\u30D4\u30FC\u30C9\u578B\uFF09\u3092\u9078\u629E\uFF01\u4E00\u6C17\u306B\u9AD8\u5EA6\u3092\u7A3C\u3054\u3046\uFF01",
    accentColor: "#29c7ff",
    modelPath: "assets/models/kite_delta.glb",
    modelYOffset: -0.86,
    tails: [
      { color: 3725055, width: 0.13, length: 4.3, x: -0.14, y: -0.8, z: -0.02, phase: 0.3 },
      { color: 16751150, width: 0.13, length: 4, x: 0.14, y: -0.8, z: -0.02, phase: 1.9 }
    ],
    physics: {
      liftCoeff: 1.14,
      thermalMul: 1.42,
      gravity: 6.45,
      runLiftBonus: 2.25,
      reelLiftBonus: 14.5,
      windPush: 1.42,
      airDamp: 0.78,
      maxSpeed: 31,
      climbTransfer: 0.54,
      swayAmp: 1.95,
      rollSens: 0.072,
      reelInSpeed: 21,
      reelOutSpeed: 23.5,
      minTautFactor: 0.36,
      tensionStability: 0.85,
      launchVy: 10.4
    }
  },
  parafoil: {
    id: "parafoil",
    name: "\u3075\u308F\u3063\u3068\u30AB\u30A4\u30C8",
    shortName: "\u3075\u308F\u3063\u3068",
    archetype: "\u5B89\u5B9A\u30FB\u5FAE\u98A8\u578B",
    shortArchetype: "\u5B89\u5B9A\u30FB\u5FAE\u98A8",
    description: "\u5FAE\u98A8\u3067\u3082\u843D\u3061\u306B\u304F\u304F\u3001\u7CF8\u306E\u5F35\u308A\u304C\u5B89\u5B9A\u3059\u308B\u5B89\u5FC3\u30BF\u30A4\u30D7",
    selectBanner: "\u3075\u308F\u3063\u3068\u30AB\u30A4\u30C8\uFF08\u5B89\u5B9A\u30FB\u5FAE\u98A8\u578B\uFF09\u3092\u9078\u629E\uFF01\u5FAE\u98A8\u3067\u3082\u3075\u308F\u3075\u308F\u5B89\u5B9A\uFF01",
    accentColor: "#43e096",
    modelPath: "assets/models/kite_parafoil.glb",
    modelYOffset: -0.74,
    tails: [
      { color: 16744118, width: 0.15, length: 3.4, x: -0.48, y: -0.62, z: -0.04, phase: 0 },
      { color: 16769106, width: 0.17, length: 3.9, x: 0, y: -0.72, z: -0.04, phase: 1.1 },
      { color: 4448406, width: 0.15, length: 3.4, x: 0.48, y: -0.62, z: -0.04, phase: 2.2 }
    ],
    physics: {
      liftCoeff: 0.98,
      thermalMul: 1.12,
      gravity: 4.6,
      runLiftBonus: 1.65,
      reelLiftBonus: 10,
      windPush: 0.95,
      airDamp: 1.22,
      maxSpeed: 20,
      climbTransfer: 0.38,
      swayAmp: 0.55,
      rollSens: 0.024,
      reelInSpeed: 16.5,
      reelOutSpeed: 18.5,
      minTautFactor: 0.68,
      tensionStability: 1.35,
      launchVy: 8.2
    }
  }
};
var KITE_IDS = ["wadako", "delta", "parafoil"];

// src/kiteSim.ts
var GOAL_ALTITUDE = 100;
var CLOUD_LAYER_Y = 70;
var MIN_STRING = 7;
var MAX_STRING = 165;
var YARD_X_LIMIT = 160;
var YARD_Z_MIN = -104;
var YARD_Z_MAX = 120;
var START_PLAYER_Z = 14;
var START_HELPER_Z = 7.5;
var KiteSimulation = class {
  constructor(events = {}) {
    this.events = events;
    this.resetRun();
  }
  events;
  screen = "title";
  phase = "ready";
  kiteType = "wadako";
  playerPos = { x: 0, y: 0, z: START_PLAYER_Z };
  playerVel = { x: 0, y: 0, z: 0 };
  playerFacing = Math.PI;
  // Facing -Z (toward helper & schoolyard)
  walkCycle = 0;
  helperPos = { x: 0, y: 0, z: START_HELPER_Z };
  helperCheerTime = 0;
  kitePos = { x: 0, y: 1.9, z: START_HELPER_Z };
  kiteVel = { x: 0, y: 0, z: 0 };
  kitePitch = 0.45;
  kiteRoll = 0;
  kiteYaw = 0;
  stringLength = 12;
  tension = 0;
  windAngle = -Math.PI * 0.5;
  // Blowing toward -Z initially (away from player into open sky)
  baseWindSpeed = 6.8;
  currentWindSpeed = 6.8;
  maxWindSpeed = 6.8;
  simTime = 0;
  flightTime = 0;
  inThermal = false;
  passedCloudLine = false;
  thermals = [
    { x: -18, z: -18, yMin: 18, yMax: 78, radius: 18, phase: 0.4 },
    { x: 52, z: -42, yMin: 26, yMax: 92, radius: 19, phase: 1.9 },
    { x: -64, z: 24, yMin: 24, yMax: 88, radius: 18, phase: 3.2 },
    { x: 74, z: 36, yMin: 32, yMax: 96, radius: 20, phase: 4.5 },
    { x: 0, z: -64, yMin: 40, yMax: 99, radius: 20, phase: 5.7 }
  ];
  reelSoundCooldown = 0;
  spoolPos = { x: 0, y: 0, z: 0 };
  setKiteType(id) {
    if (id in KITE_SPECS) {
      this.kiteType = id;
    }
  }
  resetRun() {
    this.phase = "ready";
    this.playerPos = { x: 0, y: 0, z: START_PLAYER_Z };
    this.playerVel = { x: 0, y: 0, z: 0 };
    this.playerFacing = Math.PI;
    this.walkCycle = 0;
    this.helperPos = { x: 0, y: 0, z: START_HELPER_Z };
    this.helperCheerTime = 0;
    this.kitePos = { x: 0, y: 1.95, z: START_HELPER_Z };
    this.kiteVel = { x: 0, y: 0, z: 0 };
    this.kitePitch = 0.55;
    this.kiteRoll = 0;
    this.kiteYaw = 0;
    this.stringLength = 11;
    this.tension = 0.25;
    this.windAngle = -Math.PI * 0.5;
    this.baseWindSpeed = 6.8;
    this.currentWindSpeed = 6.8;
    this.maxWindSpeed = 6.8;
    this.flightTime = 0;
    this.inThermal = false;
    this.passedCloudLine = false;
  }
  launchKite() {
    if (this.phase !== "ready") return;
    const phys = KITE_SPECS[this.kiteType].physics;
    this.phase = "flying";
    this.helperCheerTime = 3.2;
    const wx = Math.cos(this.windAngle);
    const wz = Math.sin(this.windAngle);
    this.kiteVel.x = wx * 3.5;
    this.kiteVel.y = phys.launchVy;
    this.kiteVel.z = wz * 3.5;
    this.stringLength = Math.max(this.stringLength, 14);
    this.events.onLaunch?.();
  }
  getSpoolWorldPos() {
    this.spoolPos.x = this.playerPos.x + Math.sin(this.playerFacing) * 0.28 + Math.cos(this.playerFacing) * 0.22;
    this.spoolPos.y = this.playerPos.y + 1.05;
    this.spoolPos.z = this.playerPos.z + Math.cos(this.playerFacing) * 0.28 - Math.sin(this.playerFacing) * 0.22;
    return this.spoolPos;
  }
  step(dt, input, cameraYaw) {
    this.simTime += dt;
    this.reelSoundCooldown = Math.max(0, this.reelSoundCooldown - dt);
    this.windAngle = -Math.PI * 0.5 + Math.sin(this.simTime * 0.14) * 0.42 + Math.sin(this.simTime * 0.055) * 0.22;
    this.baseWindSpeed = 6.8 + Math.sin(this.simTime * 0.37) * 1.1 + Math.cos(this.simTime * 0.19) * 0.7;
    const altFactor = 1 + Math.min(1.4, Math.max(0, this.kitePos.y) * 0.0125);
    this.currentWindSpeed = this.baseWindSpeed * altFactor;
    if (this.phase === "flying" && this.currentWindSpeed > this.maxWindSpeed) {
      this.maxWindSpeed = this.currentWindSpeed;
    }
    for (let i = 0; i < this.thermals.length; i++) {
      const th = this.thermals[i];
      th.phase += dt * 0.16;
      if (i === 0) {
        th.x = Math.sin(th.phase) * 42;
        th.z = -12 + Math.cos(th.phase * 0.8) * 36;
      } else {
        th.x = Math.sin(th.phase + i * 1.6) * 108;
        th.z = 8 + Math.cos(th.phase * 0.75 + i * 1.4) * 76;
      }
    }
    if (this.helperCheerTime > 0) {
      this.helperCheerTime = Math.max(0, this.helperCheerTime - dt);
    }
    const canControl = this.screen === "playing" && this.phase !== "cleared";
    const moveSpeed = 7.6;
    if (canControl) {
      const fwdX = -Math.sin(cameraYaw);
      const fwdZ = -Math.cos(cameraYaw);
      const rightX = Math.cos(cameraYaw);
      const rightZ = -Math.sin(cameraYaw);
      const targetVx = (rightX * input.moveX + fwdX * input.moveZ) * moveSpeed;
      const targetVz = (rightZ * input.moveX + fwdZ * input.moveZ) * moveSpeed;
      const accel = 10;
      this.playerVel.x += (targetVx - this.playerVel.x) * Math.min(1, accel * dt);
      this.playerVel.z += (targetVz - this.playerVel.z) * Math.min(1, accel * dt);
    } else {
      this.playerVel.x *= Math.exp(-8 * dt);
      this.playerVel.z *= Math.exp(-8 * dt);
    }
    this.playerPos.x = Math.max(-YARD_X_LIMIT, Math.min(YARD_X_LIMIT, this.playerPos.x + this.playerVel.x * dt));
    this.playerPos.z = Math.max(YARD_Z_MIN, Math.min(YARD_Z_MAX, this.playerPos.z + this.playerVel.z * dt));
    const horizSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
    if (horizSpeed > 0.35) {
      const targetFace = Math.atan2(this.playerVel.x, this.playerVel.z);
      let diff = targetFace - this.playerFacing;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.playerFacing += diff * Math.min(1, 10 * dt);
      this.walkCycle += horizSpeed * dt * 2.1;
    } else if (this.phase === "flying") {
      const dx = this.kitePos.x - this.playerPos.x;
      const dz = this.kitePos.z - this.playerPos.z;
      const targetFace = Math.atan2(dx, dz);
      let diff = targetFace - this.playerFacing;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.playerFacing += diff * Math.min(1, 3.5 * dt);
    }
    if (this.phase === "ready") {
      this.kitePos.x = this.helperPos.x + Math.sin(this.simTime * 2.4) * 0.08;
      this.kitePos.y = 1.95 + Math.sin(this.simTime * 3.1) * 0.06;
      this.kitePos.z = this.helperPos.z;
      this.kitePitch = 0.45 + Math.sin(this.simTime * 2.2) * 0.06;
      this.kiteRoll = Math.sin(this.simTime * 2.7) * 0.08;
      this.kiteYaw = Math.atan2(this.playerPos.x - this.helperPos.x, this.playerPos.z - this.helperPos.z);
      if (canControl) {
        const distFromStart = Math.hypot(this.playerPos.x, this.playerPos.z - START_PLAYER_Z);
        if (input.launchPressed || distFromStart > 1.15 || horizSpeed > 1.8) {
          this.launchKite();
        }
      }
      return;
    }
    const phys = KITE_SPECS[this.kiteType].physics;
    if (this.phase === "flying") {
      this.flightTime += dt;
    }
    let reelingInNow = false;
    let reelingOutNow = false;
    if (canControl) {
      if (input.reelIn > 0.05) {
        this.stringLength = Math.max(MIN_STRING, this.stringLength - phys.reelInSpeed * input.reelIn * dt);
        reelingInNow = true;
        if (this.reelSoundCooldown <= 0) {
          this.events.onReelInTick?.();
          this.reelSoundCooldown = 0.095;
        }
      }
      if (input.reelOut > 0.05) {
        this.stringLength = Math.min(MAX_STRING, this.stringLength + phys.reelOutSpeed * input.reelOut * dt);
        reelingOutNow = true;
        if (this.reelSoundCooldown <= 0) {
          this.events.onReelOutTick?.();
          this.reelSoundCooldown = 0.105;
        }
      }
    }
    const spool = this.getSpoolWorldPos();
    const wx = Math.cos(this.windAngle) * this.currentWindSpeed;
    const wz = Math.sin(this.windAngle) * this.currentWindSpeed;
    const relX = wx - this.kiteVel.x;
    const relY = -this.kiteVel.y;
    const relZ = wz - this.kiteVel.z;
    const relSpeed = Math.hypot(relX, relY, relZ);
    const toKiteX = this.kitePos.x - spool.x;
    const toKiteY = this.kitePos.y - spool.y;
    const toKiteZ = this.kitePos.z - spool.z;
    const dist = Math.max(1e-3, Math.hypot(toKiteX, toKiteY, toKiteZ));
    const dirX = toKiteX / dist;
    const dirY = toKiteY / dist;
    const dirZ = toKiteZ / dist;
    let thermalBoost = 0;
    let nowInThermal = false;
    for (const th of this.thermals) {
      if (this.kitePos.y >= th.yMin && this.kitePos.y <= th.yMax) {
        const dHoriz = Math.hypot(this.kitePos.x - th.x, this.kitePos.z - th.z);
        if (dHoriz < th.radius) {
          nowInThermal = true;
          thermalBoost = (9 * (1 - dHoriz / th.radius) + 3.5) * phys.thermalMul;
          break;
        }
      }
    }
    if (nowInThermal && !this.inThermal) {
      this.events.onThermalEnter?.();
    }
    this.inThermal = nowInThermal;
    const playerPullSpeed = -(this.playerVel.x * dirX + this.playerVel.z * dirZ);
    const runLiftBonus = Math.max(0, playerPullSpeed) * phys.runLiftBonus;
    const reelLiftBonus = reelingInNow ? phys.reelLiftBonus * input.reelIn : 0;
    const tautness = Math.min(1, Math.max(0, (dist - (this.stringLength - 2.2)) / 2.4));
    const tautScale = phys.minTautFactor + (1 - phys.minTautFactor) * tautness;
    const aeroLift = (relSpeed * phys.liftCoeff + runLiftBonus + reelLiftBonus) * tautScale + thermalBoost;
    const gravity = phys.gravity;
    const windPushX = (wx - this.kiteVel.x) * phys.windPush;
    const windPushZ = (wz - this.kiteVel.z) * phys.windPush;
    const swayX = Math.sin(this.simTime * 1.9) * phys.swayAmp;
    const swayZ = Math.cos(this.simTime * 1.5) * phys.swayAmp;
    this.kiteVel.x += (windPushX + swayX) * dt;
    this.kiteVel.z += (windPushZ + swayZ) * dt;
    this.kiteVel.y += (aeroLift - gravity) * dt;
    const damp = Math.exp(-phys.airDamp * dt);
    this.kiteVel.x *= damp;
    this.kiteVel.y *= damp;
    this.kiteVel.z *= damp;
    const kSpd = Math.hypot(this.kiteVel.x, this.kiteVel.y, this.kiteVel.z);
    if (kSpd > phys.maxSpeed) {
      const s = phys.maxSpeed / kSpd;
      this.kiteVel.x *= s;
      this.kiteVel.y *= s;
      this.kiteVel.z *= s;
    }
    this.kitePos.x += this.kiteVel.x * dt;
    this.kitePos.y += this.kiteVel.y * dt;
    this.kitePos.z += this.kiteVel.z * dt;
    const nx = this.kitePos.x - spool.x;
    const ny = this.kitePos.y - spool.y;
    const nz = this.kitePos.z - spool.z;
    const newDist = Math.max(1e-3, Math.hypot(nx, ny, nz));
    let rawTension;
    if (newDist > this.stringLength) {
      const ux = nx / newDist;
      const uy = ny / newDist;
      const uz = nz / newDist;
      const excess = newDist - this.stringLength;
      this.kitePos.x = spool.x + ux * this.stringLength;
      this.kitePos.y = spool.y + uy * this.stringLength;
      this.kitePos.z = spool.z + uz * this.stringLength;
      const radialVel = this.kiteVel.x * ux + this.kiteVel.y * uy + this.kiteVel.z * uz;
      if (radialVel > 0) {
        this.kiteVel.x -= ux * radialVel;
        this.kiteVel.y -= uy * radialVel;
        this.kiteVel.z -= uz * radialVel;
        const climbFactor = Math.max(0, 1 - uy);
        this.kiteVel.y += Math.min(9.5, (radialVel + excess * 6) * phys.climbTransfer * climbFactor);
      }
      rawTension = Math.min(
        1,
        0.42 + excess * 0.4 + (reelingInNow ? 0.35 : 0) + Math.max(0, playerPullSpeed) * 0.05
      );
    } else {
      const slack = Math.max(0, 1 - (this.stringLength - newDist) / 4);
      rawTension = Math.max(0.05, slack * 0.38 - (reelingOutNow ? 0.1 : 0));
    }
    const tensionLerp = Math.min(1, 10 / phys.tensionStability * dt);
    this.tension += (rawTension - this.tension) * tensionLerp;
    if (this.kitePos.y < 1.1) {
      this.kitePos.y = 1.1;
      if (this.kiteVel.y < 0) this.kiteVel.y = -this.kiteVel.y * 0.25;
      this.kiteVel.x *= 0.85;
      this.kiteVel.z *= 0.85;
    }
    if (this.phase === "flying" && !this.passedCloudLine && this.kitePos.y >= CLOUD_LAYER_Y) {
      this.passedCloudLine = true;
      this.events.onCloudEnter?.();
    }
    if (this.phase === "flying" && this.kitePos.y >= GOAL_ALTITUDE) {
      this.phase = "cleared";
      this.screen = "gameover";
      this.events.onClear?.();
    }
    const targetYaw = Math.atan2(-wx, -wz);
    let dyaw = targetYaw - this.kiteYaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.kiteYaw += dyaw * Math.min(1, 5 * dt);
    const climbAngle = Math.atan2(this.kitePos.y - spool.y, Math.hypot(this.kitePos.x - spool.x, this.kitePos.z - spool.z));
    this.kitePitch = 0.35 + climbAngle * 0.48 + Math.sin(this.simTime * 3.2) * (0.04 * (phys.swayAmp / 1.2));
    this.kiteRoll = Math.max(
      -0.65,
      Math.min(0.65, -this.kiteVel.x * phys.rollSens + Math.sin(this.simTime * 2.5) * (0.08 * (phys.swayAmp / 1.2)))
    );
  }
  getSnapshot() {
    return {
      screen: this.screen,
      phase: this.phase,
      kiteType: this.kiteType,
      score: Math.round(Math.max(0, this.kitePos.y) * 10),
      lives: 1,
      altitude: Math.max(0, this.kitePos.y),
      goalAltitude: GOAL_ALTITUDE,
      stringLength: this.stringLength,
      tension: this.tension,
      windSpeed: this.currentWindSpeed,
      windAngle: this.windAngle,
      flightTime: this.flightTime,
      maxWindSpeed: this.maxWindSpeed,
      inThermal: this.inThermal,
      player: { ...this.playerPos },
      kite: { ...this.kitePos }
    };
  }
};

// src/minimap.ts
var COMPASS_LABELS = ["\u6771", "\u5357\u6771", "\u5357", "\u5357\u897F", "\u897F", "\u5317\u897F", "\u5317", "\u5317\u6771"];
var MAP_MIN_X = -196;
var MAP_MAX_X = 196;
var MAP_MIN_Z = -146;
var MAP_MAX_Z = 158;
var MAP_SPAN_X = MAP_MAX_X - MAP_MIN_X;
var MAP_SPAN_Z = MAP_MAX_Z - MAP_MIN_Z;
function getWindFromLabel(windAngle) {
  const fromX = -Math.cos(windAngle);
  const fromZ = -Math.sin(windAngle);
  const deg = Math.atan2(fromZ, fromX) * 180 / Math.PI;
  const idx = (Math.round(deg / 45) % 8 + 8) % 8;
  return `${COMPASS_LABELS[idx]}\u304B\u3089`;
}
var SchoolyardMinimap = class {
  constructor(canvas2, windLabelEl) {
    this.canvas = canvas2;
    this.windLabelEl = windLabelEl;
    this.ctx = canvas2.getContext("2d");
    this.resize();
  }
  canvas;
  windLabelEl;
  ctx;
  cssW = 164;
  cssH = 128;
  dpr = 1;
  lastWindLabel = "";
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(96, Math.round(rect.width || this.canvas.width || 164));
    const h = Math.max(76, Math.round(rect.height || this.canvas.height || 128));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w !== this.cssW || h !== this.cssH || dpr !== this.dpr) {
      this.cssW = w;
      this.cssH = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
  }
  toMapX(worldX) {
    return (worldX - MAP_MIN_X) / MAP_SPAN_X * this.cssW;
  }
  toMapY(worldZ) {
    return (worldZ - MAP_MIN_Z) / MAP_SPAN_Z * this.cssH;
  }
  render(data) {
    const ctx = this.ctx;
    if (!ctx) return;
    const windLabel = getWindFromLabel(data.windAngle);
    if (this.windLabelEl && windLabel !== this.lastWindLabel) {
      this.lastWindLabel = windLabel;
      this.windLabelEl.textContent = `\u98A8: ${windLabel}`;
    }
    const w = this.cssW;
    const h = this.cssH;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#315d46";
    ctx.fillRect(0, 0, w, h);
    const yardL = this.toMapX(-192);
    const yardT = this.toMapY(-136);
    const yardR = this.toMapX(192);
    const yardB = this.toMapY(152);
    ctx.fillStyle = "#c8aa79";
    ctx.fillRect(yardL, yardT, yardR - yardL, yardB - yardT);
    const playL = this.toMapX(-YARD_X_LIMIT);
    const playT = this.toMapY(YARD_Z_MIN);
    const playR = this.toMapX(YARD_X_LIMIT);
    const playB = this.toMapY(YARD_Z_MAX);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(playL, playT, playR - playL, playB - playT);
    const fL = this.toMapX(-176);
    const fT = this.toMapY(-120);
    const fR = this.toMapX(176);
    const fB = this.toMapY(136);
    const fNorthL = this.toMapX(-36);
    const fNorthR = this.toMapX(36);
    ctx.strokeStyle = "rgba(232, 244, 255, 0.72)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(fNorthL, fT);
    ctx.lineTo(fL, fT);
    ctx.lineTo(fL, fB);
    ctx.lineTo(fR, fB);
    ctx.lineTo(fR, fT);
    ctx.lineTo(fNorthR, fT);
    ctx.stroke();
    const trackCx = this.toMapX(0);
    const trackCy = this.toMapY(8);
    const scaleX = w / MAP_SPAN_X;
    const scaleY = h / MAP_SPAN_Z;
    const rx = (44 + 57.2) * scaleX;
    const ry = 57.2 * scaleY;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.58)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(trackCx, trackCy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(trackCx, trackCy, 14.2 * scaleX, 14.2 * scaleY, 0, 0, Math.PI * 2);
    ctx.stroke();
    const schL = this.toMapX(-34);
    const schT = this.toMapY(-136);
    const schW = this.toMapX(34) - schL;
    const schH = this.toMapY(-114) - schT;
    ctx.fillStyle = "#e7edf5";
    ctx.fillRect(schL, schT, schW, schH);
    ctx.strokeStyle = "#5c728a";
    ctx.lineWidth = 1;
    ctx.strokeRect(schL, schT, schW, schH);
    ctx.fillStyle = "#1a324d";
    ctx.font = 'bold 8.5px "VarelaRound", "Hiragino Maru Gothic ProN", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("\u6821\u820E", schL + schW * 0.5, schT + schH * 0.5 + 0.5);
    const wsX = this.toMapX(72);
    const wsY = this.toMapY(-56);
    ctx.fillStyle = "#ff6b4a";
    ctx.beginPath();
    ctx.arc(wsX, wsY, 2.3, 0, Math.PI * 2);
    ctx.fill();
    this.drawWindOverlay(ctx, w, h, data.windAngle, data.windSpeed, data.simTime);
    const px = this.toMapX(data.playerPos.x);
    const py = this.toMapY(data.playerPos.z);
    const rawKx = this.toMapX(data.kitePos.x);
    const rawKy = this.toMapY(data.kitePos.z);
    const pad = 6;
    const kx = Math.max(pad, Math.min(w - pad, rawKx));
    const ky = Math.max(pad, Math.min(h - pad, rawKy));
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 240, 0.85)";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 2.5]);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(kx, ky);
    ctx.stroke();
    ctx.restore();
    const camFwdX = -Math.sin(data.cameraYaw);
    const camFwdZ = -Math.cos(data.cameraYaw);
    const camAng = Math.atan2(camFwdZ, camFwdX);
    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, 16, camAng - 0.45, camAng + 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.translate(kx, ky);
    ctx.fillStyle = data.kiteColor ?? "#ff4d5a";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(0, -4.8);
    ctx.lineTo(4.2, 0);
    ctx.lineTo(0, 4.8);
    ctx.lineTo(-4.2, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    const faceX = Math.sin(data.playerFacing);
    const faceZ = Math.cos(data.playerFacing);
    const faceAng = Math.atan2(faceZ, faceX);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(faceAng);
    ctx.fillStyle = "#ffd84d";
    ctx.strokeStyle = "#182438";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(6.2, 0);
    ctx.lineTo(-4.2, -4.4);
    ctx.lineTo(-2.2, 0);
    ctx.lineTo(-4.2, 4.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "rgba(12, 28, 56, 0.72)";
    ctx.fillRect(4, 4, 15, 14);
    ctx.fillStyle = "#ffffff";
    ctx.font = 'bold 9px "SpaceMono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", 11.5, 11.5);
    ctx.restore();
  }
  drawWindOverlay(ctx, w, h, windAngle, windSpeed, simTime) {
    const wx = Math.cos(windAngle);
    const wz = Math.sin(windAngle);
    const perpX = -wz;
    const perpY = wx;
    const cx = w * 0.5;
    const cy = h * 0.52;
    const drift = simTime * (10 + windSpeed * 1.4) % 24 - 12;
    ctx.save();
    for (const lane of [-26, 0, 26]) {
      const baseX = cx + perpX * lane + wx * drift;
      const baseY = cy + perpY * lane + wz * drift;
      const halfLen = 11;
      const x0 = baseX - wx * halfLen;
      const y0 = baseY - wz * halfLen;
      const x1 = baseX + wx * halfLen;
      const y1 = baseY + wz * halfLen;
      ctx.strokeStyle = "rgba(30, 130, 235, 0.72)";
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      const head = 5.2;
      ctx.fillStyle = "rgba(30, 130, 235, 0.85)";
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - wx * head + perpX * (head * 0.6), y1 - wz * head + perpY * (head * 0.6));
      ctx.lineTo(x1 - wx * head - perpX * (head * 0.6), y1 - wz * head - perpY * (head * 0.6));
      ctx.closePath();
      ctx.fill();
    }
    const edgeRx = w * 0.43;
    const edgeRy = h * 0.42;
    const fromX = -wx;
    const fromY = -wz;
    const tEdge = 1 / Math.max(Math.abs(fromX) / edgeRx, Math.abs(fromY) / edgeRy, 1e-3);
    const tailX = cx + fromX * tEdge;
    const tailY = cy + fromY * tEdge;
    const tipX = tailX + wx * 22;
    const tipY = tailY + wz * 22;
    ctx.strokeStyle = "rgba(10, 24, 52, 0.85)";
    ctx.lineWidth = 5.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.strokeStyle = "#5ce6ff";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.fillStyle = "#0c2344";
    ctx.strokeStyle = "#5ce6ff";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(tailX, tailY, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const ah = 8;
    ctx.fillStyle = "#5ce6ff";
    ctx.strokeStyle = "rgba(10, 24, 52, 0.85)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(tipX + wx * 3, tipY + wz * 3);
    ctx.lineTo(tipX - wx * ah + perpX * (ah * 0.65), tipY - wz * ah + perpY * (ah * 0.65));
    ctx.lineTo(tipX - wx * ah - perpX * (ah * 0.65), tipY - wz * ah - perpY * (ah * 0.65));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
};

// src/shaderWarmup.ts
import * as THREE from "three";
async function warmupShaders({
  renderer,
  scene,
  camera,
  composer,
  textures = []
}) {
  const saved = [];
  const liveLights = /* @__PURE__ */ new Set();
  scene.traverseVisible((obj) => {
    if (obj instanceof THREE.Light) liveLights.add(obj);
  });
  const prevTarget = renderer.getRenderTarget();
  const usesOffscreenPass = composer !== void 0 && composer.passes.filter((pass) => pass.enabled).length > 1;
  try {
    scene.traverse((obj) => {
      if (obj instanceof THREE.Light) {
        if (obj.visible && !liveLights.has(obj)) {
          saved.push({ obj, visible: obj.visible, frustumCulled: obj.frustumCulled });
          obj.visible = false;
        }
        return;
      }
      if (obj instanceof THREE.Camera) return;
      if (!obj.visible || obj.frustumCulled) {
        saved.push({ obj, visible: obj.visible, frustumCulled: obj.frustumCulled });
        obj.visible = true;
        obj.frustumCulled = false;
      }
    });
    for (const tex of textures) {
      renderer.initTexture(tex);
    }
    if (usesOffscreenPass && composer) {
      renderer.setRenderTarget(composer.readBuffer);
    }
    await renderer.compileAsync(scene, camera);
    if (usesOffscreenPass) {
      renderer.setRenderTarget(prevTarget);
    }
    if (composer) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  } finally {
    if (usesOffscreenPass) {
      renderer.setRenderTarget(prevTarget);
    }
    for (const entry of saved) {
      entry.obj.visible = entry.visible;
      entry.obj.frustumCulled = entry.frustumCulled;
    }
  }
}

// src/world.ts
import * as THREE2 from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
function createContactShadow(radius) {
  const geo = new THREE2.PlaneGeometry(radius * 2, radius * 2);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE2.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    uniforms: { uOpacity: { value: 0.42 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float alpha = (1.0 - smoothstep(0.15, 1.0, d)) * uOpacity;
        gl_FragColor = vec4(0.05, 0.08, 0.14, alpha);
      }
    `
  });
  const mesh = new THREE2.Mesh(geo, mat);
  mesh.position.y = 0.025;
  return mesh;
}
function createSunHalo() {
  const group = new THREE2.Group();
  const coreMat = new THREE2.MeshBasicMaterial({
    color: new THREE2.Color(1.52, 1.28, 0.88),
    fog: false,
    toneMapped: false
  });
  const core = new THREE2.Mesh(new THREE2.SphereGeometry(20, 16, 12), coreMat);
  group.add(core);
  const haloMat = new THREE2.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE2.AdditiveBlending,
    fog: false,
    uniforms: {
      uColor: { value: new THREE2.Color("#ffe4ad") }
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvCenter = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mvCenter.xy += position.xy;
        gl_Position = projectionMatrix * mvCenter;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float glow = exp(-d * d * 3.6) * 0.44 + exp(-d * d * 13.0) * 0.48;
        float alpha = clamp(glow * (1.0 - smoothstep(0.75, 1.0, d)), 0.0, 1.0);
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `
  });
  const halo = new THREE2.Mesh(new THREE2.PlaneGeometry(185, 185), haloMat);
  group.add(halo);
  group.position.set(285, 185, -340);
  group.matrixAutoUpdate = false;
  group.updateMatrix();
  return group;
}
function createMtFuji() {
  const radialSegs = 64;
  const heightSegs = 24;
  const baseRadius = 560;
  const topRadius = 52;
  const height = 385;
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let iy = 0; iy <= heightSegs; iy++) {
    const t = iy / heightSegs;
    const rBase = topRadius + (baseRadius - topRadius) * Math.pow(1 - t, 1.82);
    const yBase = t * height;
    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const ang = u * Math.PI * 2;
      const ridge = Math.sin(ang * 7 + 0.6) * 0.024 + Math.sin(ang * 13 - 1.1) * 0.012 + Math.cos(ang * 5 + 2.2) * 0.016;
      const r = rBase * (1 + ridge * (1 - t * 0.55));
      const rimDip = t > 0.92 ? Math.sin(ang * 3 + 0.4) * 5.4 * ((t - 0.92) / 0.08) : 0;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      positions.push(x, yBase + rimDip, z);
      uvs.push(u, t);
    }
  }
  const stride = radialSegs + 1;
  for (let iy = 0; iy < heightSegs; iy++) {
    for (let ix = 0; ix < radialSegs; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }
  const centerIdx = positions.length / 3;
  positions.push(0, height - 5, 0);
  uvs.push(0.5, 1);
  const topRowStart = heightSegs * stride;
  for (let ix = 0; ix < radialSegs; ix++) {
    indices.push(topRowStart + ix, centerIdx, topRowStart + ix + 1);
  }
  const geo = new THREE2.BufferGeometry();
  geo.setAttribute("position", new THREE2.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE2.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE2.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE2.Vector3(0.62, 0.56, -0.54).normalize() },
      uFogColor: { value: new THREE2.Color("#d6ebff") }
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vLocalPos = position;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying vec2 vUv;
      void main() {
        vec3 N = normalize(vWorldNormal);
        float h = clamp(vUv.y, 0.0, 1.0);
        float ang = atan(vLocalPos.z, vLocalPos.x);

        // Jagged natural snow-cap fingers descending into volcanic gullies
        float snowLine = 0.56
          + sin(ang * 9.0 + 0.5) * 0.075
          + sin(ang * 17.0 - 1.2) * 0.042
          + cos(ang * 5.0 + 2.0) * 0.032;
        float snowMask = smoothstep(snowLine - 0.035, snowLine + 0.035, h);

        // Distant indigo-blue mountain slope transitioning to paler misty foothills
        vec3 slopeDeep = vec3(0.26, 0.42, 0.68);
        vec3 slopeMid = vec3(0.44, 0.60, 0.82);
        vec3 slopeCol = mix(slopeMid, slopeDeep, smoothstep(0.08, 0.68, h));

        // Crisp sunlit snow with warm morning sunlight & cool sky shadows
        float ndl = dot(N, uSunDir);
        float sunLit = smoothstep(-0.18, 0.78, ndl);
        vec3 snowLit = vec3(1.0, 0.99, 0.96);
        vec3 snowShade = vec3(0.72, 0.84, 0.98);
        vec3 snowCol = mix(snowShade, snowLit, sunLit);

        // Warm morning peach-gold sheen on sunlit slopes
        vec3 slopeShaded = slopeCol * (0.78 + 0.34 * sunLit) + vec3(0.08, 0.05, 0.02) * max(ndl, 0.0);
        vec3 col = mix(slopeShaded, snowCol, snowMask);

        // Distant atmospheric aerial perspective so Mt. Fuji sits far behind the green foreground hills
        float baseHaze = (1.0 - smoothstep(0.0, 0.52, h)) * 0.56;
        float distHaze = 0.24;
        col = mix(col, uFogColor, clamp(baseHaze + distHaze, 0.0, 0.74));

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  const mesh = new THREE2.Mesh(geo, mat);
  mesh.position.set(-240, -18, -1560);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}
function addSubtleClothGrain(ctx, w, h) {
  ctx.fillStyle = "rgba(0, 0, 0, 0.03)";
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 1);
  }
  const hoistGrad = ctx.createLinearGradient(0, 0, 26, 0);
  hoistGrad.addColorStop(0, "rgba(0, 0, 0, 0.14)");
  hoistGrad.addColorStop(1, "rgba(0, 0, 0, 0.0)");
  ctx.fillStyle = hoistGrad;
  ctx.fillRect(0, 0, 26, h);
}
function createHinomaruTexture() {
  const w = 512;
  const h = 342;
  const canvas2 = document.createElement("canvas");
  canvas2.width = w;
  canvas2.height = h;
  const ctx = canvas2.getContext("2d");
  ctx.fillStyle = "#fcfcfa";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#bc002d";
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, h * 0.3, 0, Math.PI * 2);
  ctx.fill();
  addSubtleClothGrain(ctx, w, h);
  const tex = new THREE2.CanvasTexture(canvas2);
  tex.colorSpace = THREE2.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function createKyokujitsukiTexture() {
  const w = 512;
  const h = 342;
  const canvas2 = document.createElement("canvas");
  canvas2.width = w;
  canvas2.height = h;
  const ctx = canvas2.getContext("2d");
  ctx.fillStyle = "#fcfcfa";
  ctx.fillRect(0, 0, w, h);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const outerR = Math.hypot(w, h);
  const rays = 16;
  const step = Math.PI * 2 / rays;
  const halfRay = step * 0.25;
  ctx.fillStyle = "#bc002d";
  for (let i = 0; i < rays; i++) {
    const a = i * step;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a - halfRay) * outerR, cy + Math.sin(a - halfRay) * outerR);
    ctx.lineTo(cx + Math.cos(a + halfRay) * outerR, cy + Math.sin(a + halfRay) * outerR);
    ctx.closePath();
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, h * 0.25, 0, Math.PI * 2);
  ctx.fill();
  addSubtleClothGrain(ctx, w, h);
  const tex = new THREE2.CanvasTexture(canvas2);
  tex.colorSpace = THREE2.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function createFlagMaterial(tex, sharedUniforms, phase) {
  const mat = new THREE2.MeshLambertMaterial({
    map: tex,
    side: THREE2.DoubleSide
  });
  mat.customProgramCacheKey = () => "school-flag-flutter-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWindSpeed = sharedUniforms.uWindSpeed;
    shader.uniforms.uPhase = { value: phase };
    shader.vertexShader = `uniform float uTime;
uniform float uWindSpeed;
uniform float uPhase;
` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `
      #include <begin_vertex>
      // Left edge (uv.x = 0) is pinned to the flagpole; fly end (uv.x = 1) billows in the wind
      float fly = pow(uv.x, 1.15);
      float spd = 4.2 + uWindSpeed * 0.48;
      float wave1 = sin(uTime * spd - uv.x * 5.2 + uv.y * 1.4 + uPhase);
      float wave2 = sin(uTime * (spd * 1.65) - uv.x * 9.0 - uv.y * 2.2 + uPhase * 1.7);
      transformed.z += (wave1 * 0.28 + wave2 * 0.08) * fly;
      transformed.y += cos(uTime * (spd * 0.85) - uv.x * 3.8 + uPhase) * 0.08 * fly - 0.14 * fly * (1.0 - clamp(uWindSpeed / 14.0, 0.2, 1.0));
      `
    );
  };
  return mat;
}
function makeTrackMarkings() {
  const group = new THREE2.Group();
  const lineMat = new THREE2.MeshBasicMaterial({
    color: 16448503,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1
  });
  const rz = 52;
  const straightHalf = 44;
  const centerZ = 8;
  const ribbonVerts = [];
  const width = 0.38;
  const pDir = new THREE2.Vector3();
  const pSide = new THREE2.Vector3();
  for (const laneOffset of [0, 5.2, 10.4]) {
    const pts = [];
    const r = rz + laneOffset;
    const segs = 44;
    for (let i = 0; i <= segs; i++) {
      const a = -Math.PI / 2 + Math.PI * i / segs;
      pts.push(new THREE2.Vector3(straightHalf + Math.cos(a) * r, 0.03, Math.sin(a) * r + centerZ));
    }
    for (let i = 0; i <= segs; i++) {
      const a = Math.PI / 2 + Math.PI * i / segs;
      pts.push(new THREE2.Vector3(-straightHalf + Math.cos(a) * r, 0.03, Math.sin(a) * r + centerZ));
    }
    pts.push(pts[0]);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      pDir.subVectors(p1, p0).normalize();
      pSide.set(-pDir.z * width * 0.5, 0, pDir.x * width * 0.5);
      const ax = p0.x + pSide.x, az = p0.z + pSide.z;
      const bx = p0.x - pSide.x, bz = p0.z - pSide.z;
      const cx = p1.x + pSide.x, cz = p1.z + pSide.z;
      const dx = p1.x - pSide.x, dz = p1.z - pSide.z;
      ribbonVerts.push(ax, 0.03, az, bx, 0.03, bz, cx, 0.03, cz);
      ribbonVerts.push(bx, 0.03, bz, dx, 0.03, dz, cx, 0.03, cz);
    }
  }
  const mergedGeo = new THREE2.BufferGeometry();
  mergedGeo.setAttribute("position", new THREE2.Float32BufferAttribute(ribbonVerts, 3));
  const lanesMesh = new THREE2.Mesh(mergedGeo, lineMat);
  lanesMesh.matrixAutoUpdate = false;
  lanesMesh.updateMatrix();
  group.add(lanesMesh);
  const finishGeo = new THREE2.PlaneGeometry(0.7, 11.4);
  finishGeo.rotateX(-Math.PI / 2);
  const finishMesh = new THREE2.Mesh(finishGeo, lineMat);
  finishMesh.position.set(0, 0.032, centerZ + rz + 5.2);
  finishMesh.matrixAutoUpdate = false;
  finishMesh.updateMatrix();
  group.add(finishMesh);
  const circleGeo = new THREE2.RingGeometry(14, 14.48, 56);
  circleGeo.rotateX(-Math.PI / 2);
  const circleMesh = new THREE2.Mesh(circleGeo, lineMat);
  circleMesh.position.set(0, 0.03, centerZ);
  circleMesh.matrixAutoUpdate = false;
  circleMesh.updateMatrix();
  group.add(circleMesh);
  group.matrixAutoUpdate = false;
  group.updateMatrix();
  return group;
}
function createKiteTailMaterial(colorHex, sharedUniforms, phase) {
  const mat = new THREE2.MeshLambertMaterial({
    color: colorHex,
    side: THREE2.DoubleSide
  });
  mat.customProgramCacheKey = () => "kite-tail-wave-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWindSpeed = sharedUniforms.uWindSpeed;
    shader.uniforms.uPhase = { value: phase };
    shader.vertexShader = `uniform float uTime;
uniform float uWindSpeed;
uniform float uPhase;
` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `
      #include <begin_vertex>
      float tailT = max(0.0, -transformed.y / 3.5);
      float wSpd = 6.0 + uWindSpeed * 0.7;
      transformed.z += sin(uTime * wSpd - tailT * 6.5 + uPhase) * 0.34 * tailT;
      transformed.x += cos(uTime * (wSpd * 0.7) - tailT * 4.5 + uPhase) * 0.16 * tailT;
      `
    );
  };
  return mat;
}
function extractRig(sceneObj) {
  const root = new THREE2.Group();
  root.add(sceneObj);
  sceneObj.traverse((child) => {
    if (child instanceof THREE2.Mesh) {
      child.castShadow = true;
      child.receiveShadow = false;
    }
  });
  return {
    root,
    head: sceneObj.getObjectByName("HeadPivot") ?? void 0,
    armL: sceneObj.getObjectByName("ArmLPivot") ?? void 0,
    armR: sceneObj.getObjectByName("ArmRPivot") ?? void 0,
    legL: sceneObj.getObjectByName("LegLPivot") ?? void 0,
    legR: sceneObj.getObjectByName("LegRPivot") ?? void 0
  };
}
async function buildWorld(scene, renderer, isMobile = false) {
  const loader = new GLTFLoader();
  const texLoader = new THREE2.TextureLoader();
  scene.fog = new THREE2.Fog("#d6ebff", 290, 980);
  const hemiLight = new THREE2.HemisphereLight(13363455, 13940364, 1.14);
  scene.add(hemiLight);
  const sunLight = new THREE2.DirectionalLight(16771518, 2.45);
  sunLight.position.set(42, 48, 28);
  sunLight.castShadow = true;
  const shadowRes = isMobile ? 1024 : 2048;
  sunLight.shadow.mapSize.set(shadowRes, shadowRes);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 145;
  const d = 30;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -4e-4;
  sunLight.shadow.normalBias = 0.03;
  scene.add(sunLight);
  scene.add(sunLight.target);
  const fillLight = new THREE2.DirectionalLight(9357055, 0.56);
  fillLight.position.set(-42, 30, -34);
  scene.add(fillLight);
  scene.add(createSunHalo());
  scene.add(createMtFuji());
  const [
    skyTex,
    clayTex,
    clayNormalTex,
    clayRoughTex,
    grassTex,
    playerGltf,
    helperGltf,
    wadakoGltf,
    deltaGltf,
    parafoilGltf,
    schoolGltf,
    treeGltf,
    windsockGltf,
    choureidaiGltf,
    flagpoleGltf
  ] = await Promise.all([
    texLoader.loadAsync("assets/textures/sky_equirect.png"),
    texLoader.loadAsync("assets/textures/ground_clay.png"),
    texLoader.loadAsync("assets/textures/ground_clay_normal.data.png"),
    texLoader.loadAsync("assets/textures/ground_clay_roughness.data.png"),
    texLoader.loadAsync("assets/textures/meadow_grass.png"),
    loader.loadAsync("assets/models/player.glb"),
    loader.loadAsync("assets/models/helper.glb"),
    loader.loadAsync(KITE_SPECS.wadako.modelPath),
    loader.loadAsync(KITE_SPECS.delta.modelPath),
    loader.loadAsync(KITE_SPECS.parafoil.modelPath),
    loader.loadAsync("assets/models/school_building.glb"),
    loader.loadAsync("assets/models/tree.glb"),
    loader.loadAsync("assets/models/windsock.glb"),
    loader.loadAsync("assets/models/choureidai.glb"),
    loader.loadAsync("assets/models/flagpole.glb")
  ]);
  skyTex.colorSpace = THREE2.SRGBColorSpace;
  skyTex.mapping = THREE2.EquirectangularReflectionMapping;
  scene.background = skyTex;
  const pmrem = new THREE2.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envTex = pmrem.fromEquirectangular(skyTex).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.58;
  pmrem.dispose();
  const maxAniso = isMobile ? 4 : 8;
  const configureTileTex = (tex, rx, ry, isColor) => {
    if (isColor) tex.colorSpace = THREE2.SRGBColorSpace;
    tex.wrapS = THREE2.RepeatWrapping;
    tex.wrapT = THREE2.RepeatWrapping;
    tex.repeat.set(rx, ry);
    tex.anisotropy = maxAniso;
  };
  configureTileTex(clayTex, 42, 32, true);
  configureTileTex(clayNormalTex, 42, 32, false);
  configureTileTex(clayRoughTex, 42, 32, false);
  configureTileTex(grassTex, 72, 72, true);
  const yardGeo = new THREE2.PlaneGeometry(384, 288);
  yardGeo.rotateX(-Math.PI / 2);
  const yardMat = new THREE2.MeshStandardMaterial({
    map: clayTex,
    color: 16772303,
    normalMap: clayNormalTex,
    normalScale: new THREE2.Vector2(0.42, 0.42),
    roughnessMap: clayRoughTex,
    roughness: 0.94,
    metalness: 0,
    envMapIntensity: 0.32
  });
  const yardMesh = new THREE2.Mesh(yardGeo, yardMat);
  yardMesh.position.set(0, 0, 8);
  yardMesh.receiveShadow = true;
  yardMesh.matrixAutoUpdate = false;
  yardMesh.updateMatrix();
  scene.add(yardMesh);
  const grassGeo = new THREE2.CircleGeometry(880, 40);
  grassGeo.rotateX(-Math.PI / 2);
  const grassMat = new THREE2.MeshStandardMaterial({
    map: grassTex,
    color: 14610384,
    roughness: 0.92,
    metalness: 0
  });
  const grassMesh = new THREE2.Mesh(grassGeo, grassMat);
  grassMesh.position.y = -0.05;
  grassMesh.matrixAutoUpdate = false;
  grassMesh.updateMatrix();
  scene.add(grassMesh);
  const tmpMat = new THREE2.Matrix4();
  const tmpPos = new THREE2.Vector3();
  const tmpQuat = new THREE2.Quaternion();
  const tmpScale = new THREE2.Vector3();
  const tmpEuler = new THREE2.Euler();
  const hillGrassTex = grassTex.clone();
  hillGrassTex.needsUpdate = true;
  configureTileTex(hillGrassTex, 6, 3, true);
  const hillGeo = new THREE2.SphereGeometry(1, 16, 10);
  const hillMat = new THREE2.MeshStandardMaterial({
    map: hillGrassTex,
    color: 9355928,
    roughness: 0.94,
    metalness: 0
  });
  const hillInst = new THREE2.InstancedMesh(hillGeo, hillMat, 16);
  for (let i = 0; i < 16; i++) {
    const ang = i / 16 * Math.PI * 2;
    const dist = 460 + i % 3 * 65;
    tmpPos.set(Math.cos(ang) * dist, -10, Math.sin(ang) * dist);
    tmpQuat.identity();
    tmpScale.set(110 + i % 4 * 32, 38 + i % 3 * 18, 95 + i % 2 * 36);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    hillInst.setMatrixAt(i, tmpMat);
  }
  hillInst.instanceMatrix.needsUpdate = true;
  hillInst.matrixAutoUpdate = false;
  hillInst.updateMatrix();
  scene.add(hillInst);
  scene.add(makeTrackMarkings());
  const fenceTransforms = [
    // Rails: [x, y, z, sx, sy, sz]
    [0, 2.1, 136, 352, 0.14, 0.14],
    // South rail
    [176, 2.1, 8, 0.14, 0.14, 256],
    // East rail
    [-176, 2.1, 8, 0.14, 0.14, 256],
    // West rail
    [-106, 2.1, -120, 140, 0.14, 0.14],
    // North-West flank rail beside school
    [106, 2.1, -120, 140, 0.14, 0.14]
    // North-East flank rail beside school
  ];
  for (let x = -176; x <= 176; x += 16) {
    fenceTransforms.push([x, 1.1, 136, 0.18, 2.2, 0.18]);
  }
  for (let z = -120; z <= 136; z += 16) {
    fenceTransforms.push([-176, 1.1, z, 0.18, 2.2, 0.18]);
    fenceTransforms.push([176, 1.1, z, 0.18, 2.2, 0.18]);
  }
  for (let x = -160; x <= -40; x += 16) {
    fenceTransforms.push([x, 1.1, -120, 0.18, 2.2, 0.18]);
    fenceTransforms.push([-x, 1.1, -120, 0.18, 2.2, 0.18]);
  }
  const fenceInst = new THREE2.InstancedMesh(
    new THREE2.BoxGeometry(1, 1, 1),
    new THREE2.MeshStandardMaterial({ color: 14871282, roughness: 0.38, metalness: 0.45 }),
    fenceTransforms.length
  );
  tmpQuat.identity();
  for (let i = 0; i < fenceTransforms.length; i++) {
    const [x, y, z, sx, sy, sz] = fenceTransforms[i];
    tmpPos.set(x, y, z);
    tmpScale.set(sx, sy, sz);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    fenceInst.setMatrixAt(i, tmpMat);
  }
  fenceInst.instanceMatrix.needsUpdate = true;
  fenceInst.matrixAutoUpdate = false;
  fenceInst.updateMatrix();
  scene.add(fenceInst);
  const schoolObj = schoolGltf.scene;
  schoolObj.position.set(0, 0, -126);
  schoolObj.scale.setScalar(1.35);
  schoolObj.traverse((c) => {
    if (c instanceof THREE2.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  schoolObj.updateMatrixWorld(true);
  scene.add(schoolObj);
  const treeCoords = [
    // North flanks beside school building
    [-168, -114, 1.3],
    [-144, -116, 1.15],
    [-120, -114, 1.25],
    [-96, -116, 1.1],
    [-72, -114, 1.2],
    [-48, -116, 1.15],
    [48, -116, 1.15],
    [72, -114, 1.2],
    [96, -116, 1.1],
    [120, -114, 1.25],
    [144, -116, 1.15],
    [168, -114, 1.3],
    // West perimeter
    [-184, -96, 1.25],
    [-184, -68, 1.15],
    [-184, -40, 1.3],
    [-184, -12, 1.1],
    [-184, 16, 1.25],
    [-184, 44, 1.15],
    [-184, 72, 1.25],
    [-184, 100, 1.15],
    [-184, 124, 1.3],
    // East perimeter
    [184, -96, 1.2],
    [184, -68, 1.3],
    [184, -40, 1.15],
    [184, -12, 1.25],
    [184, 16, 1.1],
    [184, 44, 1.25],
    [184, 72, 1.15],
    [184, 100, 1.3],
    [184, 124, 1.2],
    // South perimeter
    [-156, 142, 1.25],
    [-128, 143, 1.15],
    [-100, 142, 1.25],
    [-72, 143, 1.1],
    [-44, 142, 1.2],
    [-16, 143, 1.15],
    [16, 143, 1.15],
    [44, 142, 1.2],
    [72, 143, 1.1],
    [100, 142, 1.25],
    [128, 143, 1.15],
    [156, 142, 1.25]
  ];
  treeGltf.scene.updateMatrixWorld(true);
  const treeParts = [];
  treeGltf.scene.traverse((c) => {
    if (c instanceof THREE2.Mesh) {
      treeParts.push({
        geometry: c.geometry,
        material: c.material,
        localMat: c.matrixWorld.clone()
      });
    }
  });
  const treeRootMat = new THREE2.Matrix4();
  const finalPartMat = new THREE2.Matrix4();
  for (const part of treeParts) {
    const inst = new THREE2.InstancedMesh(part.geometry, part.material, treeCoords.length);
    for (let i = 0; i < treeCoords.length; i++) {
      const [tx, tz, sc] = treeCoords[i];
      tmpPos.set(tx, 0, tz);
      tmpEuler.set(0, (tx * 1.7 + tz * 0.9) % (Math.PI * 2), 0);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.setScalar(sc);
      treeRootMat.compose(tmpPos, tmpQuat, tmpScale);
      finalPartMat.multiplyMatrices(treeRootMat, part.localMat);
      inst.setMatrixAt(i, finalPartMat);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.matrixAutoUpdate = false;
    inst.updateMatrix();
    scene.add(inst);
  }
  const windsockObj = windsockGltf.scene;
  windsockObj.position.set(72, 0, -56);
  windsockObj.traverse((c) => {
    if (c instanceof THREE2.Mesh) c.castShadow = true;
  });
  scene.add(windsockObj);
  const windsockPivot = windsockObj.getObjectByName("SockPivot") ?? null;
  const playerRig = extractRig(playerGltf.scene);
  playerRig.root.add(createContactShadow(0.45));
  scene.add(playerRig.root);
  const helperRig = extractRig(helperGltf.scene);
  helperRig.root.add(createContactShadow(0.45));
  scene.add(helperRig.root);
  const kiteGroup = new THREE2.Group();
  const tailUniforms = {
    uTime: { value: 0 },
    uWindSpeed: { value: 6.8 }
  };
  const kiteScenes = {
    wadako: wadakoGltf.scene,
    delta: deltaGltf.scene,
    parafoil: parafoilGltf.scene
  };
  const kiteVariants = {};
  for (const id of KITE_IDS) {
    const spec = KITE_SPECS[id];
    const variantGroup = new THREE2.Group();
    variantGroup.name = `KiteVariant_${id}`;
    const model = kiteScenes[id];
    model.position.y = spec.modelYOffset;
    model.traverse((c) => {
      if (c instanceof THREE2.Mesh) c.castShadow = true;
    });
    variantGroup.add(model);
    for (const tail of spec.tails) {
      const tailGeo = new THREE2.PlaneGeometry(tail.width, tail.length, 1, 10);
      tailGeo.translate(0, -tail.length * 0.5, 0);
      const tailMesh = new THREE2.Mesh(tailGeo, createKiteTailMaterial(tail.color, tailUniforms, tail.phase));
      tailMesh.position.set(tail.x, tail.y, tail.z);
      variantGroup.add(tailMesh);
    }
    variantGroup.visible = id === "wadako";
    kiteVariants[id] = variantGroup;
    kiteGroup.add(variantGroup);
  }
  const setKiteType = (id) => {
    for (const kid of KITE_IDS) {
      kiteVariants[kid].visible = kid === id;
    }
  };
  scene.add(kiteGroup);
  const linePts = Array.from({ length: 18 }, () => new THREE2.Vector3());
  const lineGeo = new THREE2.BufferGeometry().setFromPoints(linePts);
  const lineMat = new THREE2.LineBasicMaterial({ color: 16776949 });
  const kiteLine = new THREE2.Line(lineGeo, lineMat);
  kiteLine.frustumCulled = false;
  scene.add(kiteLine);
  const choureidaiObj = choureidaiGltf.scene;
  choureidaiObj.position.set(0, 0, -108.5);
  choureidaiObj.scale.setScalar(1.15);
  choureidaiObj.traverse((c) => {
    if (c instanceof THREE2.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  choureidaiObj.matrixAutoUpdate = false;
  choureidaiObj.updateMatrix();
  scene.add(choureidaiObj);
  const hinomaruTex = createHinomaruTexture();
  const kyokujitsuTex = createKyokujitsukiTexture();
  const flagUniforms = {
    uTime: { value: 0 },
    uWindSpeed: { value: 6.8 }
  };
  const flagGeo = new THREE2.PlaneGeometry(4.5, 3, 14, 6);
  flagGeo.translate(2.33, 0, 0);
  const flagSpecs = [
    { x: -8, z: -108.5, tex: hinomaruTex, phase: 0 },
    // Left pole: 日本国旗 (Hinomaru)
    { x: 8, z: -108.5, tex: kyokujitsuTex, phase: 1.75 }
    // Right pole: 旭日旗 (16-ray Kyokujitsuki)
  ];
  const flagPivots = [];
  for (let i = 0; i < flagSpecs.length; i++) {
    const spec = flagSpecs[i];
    const poleObj = i === 0 ? flagpoleGltf.scene : flagpoleGltf.scene.clone(true);
    poleObj.position.set(spec.x, 0, spec.z);
    poleObj.traverse((c) => {
      if (c instanceof THREE2.Mesh) {
        c.castShadow = true;
        c.receiveShadow = true;
      }
    });
    poleObj.matrixAutoUpdate = false;
    poleObj.updateMatrix();
    scene.add(poleObj);
    const pivot = new THREE2.Group();
    pivot.position.set(spec.x, 8.55, spec.z);
    const flagMesh = new THREE2.Mesh(flagGeo, createFlagMaterial(spec.tex, flagUniforms, spec.phase));
    flagMesh.castShadow = true;
    pivot.add(flagMesh);
    scene.add(pivot);
    flagPivots.push({ pivot, phase: spec.phase });
  }
  const cloudSpecs = [
    // Mid-altitude clouds across expanded yard
    [-115, 42, -92, 4.2, true],
    [118, 48, -74, 4.5, true],
    [-48, 52, -135, 4.8, true],
    [42, 56, 72, 4.4, true],
    [-145, 54, 48, 4.6, false],
    [142, 58, 62, 4.8, true],
    [-15, 46, -42, 3.6, true],
    // Main cloud deck (70..96m) covering the full 4x sky
    [-82, 72, -48, 6, true],
    [0, 75, -36, 6.4, true],
    [78, 74, -26, 5.8, true],
    [-44, 81, 28, 6.2, false],
    [48, 83, 38, 6, true],
    [-112, 84, -104, 6.8, false],
    [108, 86, -108, 7, true],
    [0, 90, -78, 7.2, true],
    [-34, 93, 2, 6.2, true],
    [38, 92, -12, 6.2, true],
    [-148, 78, -12, 6.4, true],
    [152, 80, 14, 6.5, false],
    [-96, 88, 96, 6.6, true],
    [98, 89, 102, 6.8, false],
    [0, 86, 118, 6.4, true],
    [-168, 92, -88, 7, true],
    [168, 94, -76, 7.2, true]
  ];
  const puffOffsets = [
    [0, 0.2, 0, 2.3],
    [-2, -0.1, 0.3, 1.7],
    [2.1, -0.15, -0.2, 1.85],
    [-0.9, 0.85, -0.4, 1.55],
    [1.1, 0.75, 0.5, 1.5],
    [0.2, -0.35, 1.3, 1.4]
  ];
  const totalCloudPuffs = cloudSpecs.length * puffOffsets.length;
  const cloudGeo = new THREE2.SphereGeometry(1, 14, 10);
  const clusterMeta = new Float32Array(totalCloudPuffs * 3);
  const cloudDriftUniform = { value: new THREE2.Vector2(0, 0) };
  const cloudMat = new THREE2.ShaderMaterial({
    uniforms: {
      uCloudDrift: cloudDriftUniform,
      uSunDir: { value: new THREE2.Vector3(0.62, 0.56, -0.54).normalize() },
      uTopColor: { value: new THREE2.Color("#fffcf2") },
      uShadowColor: { value: new THREE2.Color("#a9ccf0") },
      uRimColor: { value: new THREE2.Color("#ffe4b0") },
      uFogColor: { value: new THREE2.Color("#d6ebff") },
      uFogNear: { value: 290 },
      uFogFar: { value: 980 }
    },
    vertexShader: `
      attribute vec3 aCloudCluster;
      uniform vec2 uCloudDrift;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vTint;
      varying float vFogDepth;
      void main() {
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif
        vec4 localPos = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          localPos = instanceMatrix * localPos;
          n = mat3(instanceMatrix) * n;
        #endif
        float cSpeed = aCloudCluster.z;
        float wrappedX = mod(aCloudCluster.x + uCloudDrift.x * cSpeed + 240.0, 480.0) - 240.0;
        float wrappedZ = mod(aCloudCluster.y + uCloudDrift.y * cSpeed + 210.0, 420.0) - 210.0;
        localPos.x += (wrappedX - aCloudCluster.x);
        localPos.z += (wrappedZ - aCloudCluster.y);
        vec4 worldPos = modelMatrix * localPos;
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * n);
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uTopColor;
      uniform vec3 uShadowColor;
      uniform vec3 uRimColor;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vTint;
      varying float vFogDepth;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        // Soft wrap diffuse + upward sky hemisphere lighting so undersides glow pale sky-blue instead of muddy grey
        float ndl = dot(N, uSunDir) * 0.5 + 0.5;
        float upFactor = N.y * 0.5 + 0.5;
        float lightMix = smoothstep(0.18, 0.88, ndl * 0.65 + upFactor * 0.35);
        vec3 col = mix(uShadowColor, uTopColor, lightMix) * vTint;
        // Subtle sunlit silver-lining Fresnel rim
        float rim = pow(max(1.0 - max(dot(N, V), 0.0), 0.0), 2.6);
        float sunAlign = smoothstep(-0.2, 0.9, dot(-V, uSunDir));
        col += uRimColor * rim * (0.12 + 0.22 * sunAlign);
        // Linear horizon fog blend
        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor * 0.72);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  const cloudInst = new THREE2.InstancedMesh(cloudGeo, cloudMat, totalCloudPuffs);
  const brightCol = new THREE2.Color(16777215);
  const softCol = new THREE2.Color(15923199);
  tmpQuat.identity();
  let puffIdx = 0;
  for (let c = 0; c < cloudSpecs.length; c++) {
    const [cx, cy, cz, sc, bright] = cloudSpecs[c];
    const cSpeed = 0.35 + sc % 1 * 0.4;
    const col = bright ? brightCol : softCol;
    for (let p = 0; p < puffOffsets.length; p++) {
      const [ox, oy, oz, r] = puffOffsets[p];
      tmpPos.set(cx + ox * sc, cy + oy * sc, cz + oz * sc);
      tmpScale.set(r * sc * 1.15, r * sc * 0.78, r * sc * 1.05);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      cloudInst.setMatrixAt(puffIdx, tmpMat);
      cloudInst.setColorAt(puffIdx, col);
      clusterMeta[puffIdx * 3] = cx;
      clusterMeta[puffIdx * 3 + 1] = cz;
      clusterMeta[puffIdx * 3 + 2] = cSpeed;
      puffIdx++;
    }
  }
  cloudGeo.setAttribute("aCloudCluster", new THREE2.InstancedBufferAttribute(clusterMeta, 3));
  cloudInst.instanceMatrix.needsUpdate = true;
  if (cloudInst.instanceColor) cloudInst.instanceColor.needsUpdate = true;
  cloudInst.frustumCulled = false;
  cloudInst.matrixAutoUpdate = false;
  cloudInst.updateMatrix();
  scene.add(cloudInst);
  const goalBeacon = new THREE2.Group();
  const ringMat = new THREE2.MeshStandardMaterial({
    color: 16770168,
    emissive: 16760612,
    emissiveIntensity: 1.55,
    roughness: 0.25,
    metalness: 0.35,
    transparent: true,
    opacity: 0.85
  });
  const mainRing = new THREE2.Mesh(new THREE2.TorusGeometry(32, 0.72, 10, 48), ringMat);
  mainRing.rotation.x = Math.PI / 2;
  goalBeacon.add(mainRing);
  goalBeacon.position.set(0, GOAL_ALTITUDE, -12);
  scene.add(goalBeacon);
  const THERMAL_RING_COUNT = 20;
  const thermalRingGeo = new THREE2.RingGeometry(4.6, 5.5, 28);
  thermalRingGeo.rotateX(-Math.PI / 2);
  const thermalMat = new THREE2.MeshBasicMaterial({
    color: new THREE2.Color(1.35, 1.25, 0.68),
    transparent: true,
    opacity: 0.44,
    side: THREE2.DoubleSide,
    depthWrite: false,
    toneMapped: false
  });
  const thermalInst = new THREE2.InstancedMesh(thermalRingGeo, thermalMat, THERMAL_RING_COUNT);
  thermalInst.frustumCulled = false;
  scene.add(thermalInst);
  const STREAK_COUNT = 40;
  const streakGeo = new THREE2.PlaneGeometry(4.6, 0.15);
  const streakMat = new THREE2.MeshBasicMaterial({
    color: 16777215,
    transparent: true,
    opacity: 0.48,
    side: THREE2.DoubleSide,
    depthWrite: false
  });
  const streakInst = new THREE2.InstancedMesh(streakGeo, streakMat, STREAK_COUNT);
  streakInst.frustumCulled = false;
  const streakOffsets = [];
  for (let i = 0; i < STREAK_COUNT; i++) {
    streakOffsets.push({
      x: (Math.random() - 0.5) * 150,
      y: 4 + Math.random() * 98,
      z: (Math.random() - 0.5) * 150,
      speedMul: 0.8 + Math.random() * 0.6
    });
  }
  scene.add(streakInst);
  const CONFETTI_COUNT = 48;
  const confGeo = new THREE2.PlaneGeometry(0.45, 0.25);
  const confMat = new THREE2.MeshBasicMaterial({ color: 16777215, side: THREE2.DoubleSide });
  const confettiInst = new THREE2.InstancedMesh(confGeo, confMat, CONFETTI_COUNT);
  const confColors = [15087942, 16765286, 16777215, 2792847, 16752315];
  const confColorObj = new THREE2.Color();
  const confettiData = [];
  for (let i = 0; i < CONFETTI_COUNT; i++) {
    confColorObj.setHex(confColors[i % confColors.length]);
    confettiInst.setColorAt(i, confColorObj);
    confettiData.push({
      x: 0,
      y: -100,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      vrx: 0,
      vry: 0,
      vrz: 0
    });
  }
  if (confettiInst.instanceColor) confettiInst.instanceColor.needsUpdate = true;
  confettiInst.visible = false;
  confettiInst.frustumCulled = false;
  scene.add(confettiInst);
  const updMat = new THREE2.Matrix4();
  const updPos = new THREE2.Vector3();
  const updQuat = new THREE2.Quaternion();
  const updScale = new THREE2.Vector3(1, 1, 1);
  const updEuler = new THREE2.Euler();
  const updateWindStreaks = (dt, windAngle, windSpeed, centerPos) => {
    const wx = Math.cos(windAngle);
    const wz = Math.sin(windAngle);
    updEuler.set(0, -windAngle, 0);
    updQuat.setFromEuler(updEuler);
    updScale.set(1, 1, 1);
    for (let i = 0; i < STREAK_COUNT; i++) {
      const s = streakOffsets[i];
      s.x += wx * windSpeed * s.speedMul * 1.4 * dt;
      s.z += wz * windSpeed * s.speedMul * 1.4 * dt;
      const dx = s.x - centerPos.x;
      const dz = s.z - centerPos.z;
      if (dx > 80) s.x -= 160;
      else if (dx < -80) s.x += 160;
      if (dz > 80) s.z -= 160;
      else if (dz < -80) s.z += 160;
      updPos.set(s.x, s.y, s.z);
      updMat.compose(updPos, updQuat, updScale);
      streakInst.setMatrixAt(i, updMat);
    }
    streakInst.instanceMatrix.needsUpdate = true;
  };
  const updateClouds = (dt, windAngle, windSpeed) => {
    cloudDriftUniform.value.x += Math.cos(windAngle) * windSpeed * 0.16 * dt;
    cloudDriftUniform.value.y += Math.sin(windAngle) * windSpeed * 0.16 * dt;
  };
  const updateThermals = (thermals, time) => {
    updQuat.identity();
    let idx = 0;
    for (let i = 0; i < thermals.length && idx < THERMAL_RING_COUNT; i++) {
      const th = thermals[i];
      const span = th.yMax - th.yMin;
      for (let k = 0; k < 4 && idx < THERMAL_RING_COUNT; k++) {
        const yOff = (time * 11 + k * (span / 4)) % span;
        const pulse = 0.85 + Math.sin(yOff / span * Math.PI) * 0.45;
        updPos.set(th.x, th.yMin + yOff, th.z);
        updScale.setScalar(pulse);
        updMat.compose(updPos, updQuat, updScale);
        thermalInst.setMatrixAt(idx, updMat);
        idx++;
      }
    }
    thermalInst.instanceMatrix.needsUpdate = true;
  };
  const updateKiteTails = (time, windSpeed) => {
    tailUniforms.uTime.value = time;
    tailUniforms.uWindSpeed.value = windSpeed;
  };
  const updateFlags = (time, windAngle, windSpeed) => {
    flagUniforms.uTime.value = time;
    flagUniforms.uWindSpeed.value = windSpeed;
    const wx = Math.cos(windAngle);
    const wz = Math.sin(windAngle);
    const deflectedX = wx + (wz < 0 ? 0.68 * -wz : 0.25);
    const deflectedZ = wz * 0.42;
    const baseYaw = -Math.atan2(deflectedZ, deflectedX);
    for (const fp of flagPivots) {
      fp.pivot.rotation.y = baseYaw + Math.sin(time * 2.1 + fp.phase) * 0.06;
    }
  };
  const spawnConfetti = (origin) => {
    confettiInst.visible = true;
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const p = confettiData[i];
      p.x = origin.x + (Math.random() - 0.5) * 8;
      p.y = origin.y + (Math.random() - 0.5) * 4;
      p.z = origin.z + (Math.random() - 0.5) * 8;
      p.vx = (Math.random() - 0.5) * 12;
      p.vy = 4 + Math.random() * 8;
      p.vz = (Math.random() - 0.5) * 12;
      p.rx = Math.random() * 6;
      p.ry = Math.random() * 6;
      p.rz = Math.random() * 6;
      p.vrx = Math.random() * 6;
      p.vry = Math.random() * 6;
      p.vrz = Math.random() * 6;
    }
  };
  const hideConfetti = () => {
    confettiInst.visible = false;
  };
  const updateConfetti = (dt) => {
    if (!confettiInst.visible) return;
    updScale.set(1, 1, 1);
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const p = confettiData[i];
      p.vy -= 5.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rx += p.vrx * dt;
      p.ry += p.vry * dt;
      p.rz += p.vrz * dt;
      updPos.set(p.x, p.y, p.z);
      updEuler.set(p.rx, p.ry, p.rz);
      updQuat.setFromEuler(updEuler);
      updMat.compose(updPos, updQuat, updScale);
      confettiInst.setMatrixAt(i, updMat);
    }
    confettiInst.instanceMatrix.needsUpdate = true;
  };
  return {
    playerRig,
    helperRig,
    kiteGroup,
    kiteLine,
    windsockPivot,
    sunLight,
    goalBeacon,
    textures: [skyTex, clayTex, clayNormalTex, clayRoughTex, grassTex, hillGrassTex, hinomaruTex, kyokujitsuTex],
    setKiteType,
    updateWindStreaks,
    updateClouds,
    updateThermals,
    updateKiteTails,
    updateFlags,
    spawnConfetti,
    hideConfetti,
    updateConfetti
  };
}

// src/main.ts
var canvas = document.getElementById("game-canvas");
var titleOverlay = document.getElementById("title-overlay");
var startBtn = document.getElementById("start-btn");
var titleControlsCopy = document.getElementById("title-controls-copy");
var hudEl = document.getElementById("hud");
var hudAlt = document.getElementById("hud-alt");
var hudAltFill = document.getElementById("hud-alt-fill");
var hudWind = document.getElementById("hud-wind");
var windArrow = document.getElementById("wind-arrow");
var hudString = document.getElementById("hud-string");
var hudTension = document.getElementById("hud-tension");
var hudTime = document.getElementById("hud-time");
var hudKiteName = document.getElementById("hud-kite-name");
var hudKiteDot = document.getElementById("hud-kite-dot");
var statusBanner = document.getElementById("status-banner");
var hudControlsHint = document.getElementById("hud-controls-hint");
var muteBtn = document.getElementById("mute-btn");
var resetBtn = document.getElementById("reset-btn");
var swipePadEl = document.getElementById("string-swipe-pad");
var swipeThumbEl = document.getElementById("string-swipe-thumb");
var minimapCanvas = document.getElementById("minimap-canvas");
var minimapWindTag = document.getElementById("minimap-wind-from");
var minimapKiteDot = document.getElementById("minimap-kite-dot");
var ingameKitePicker = document.getElementById("ingame-kite-picker");
var ingameKiteTrait = document.getElementById("ingame-kite-trait");
var kiteSelectBtns = Array.from(document.querySelectorAll("[data-kite-select]"));
var clearOverlay = document.getElementById("clear-overlay");
var clearSub = document.getElementById("clear-sub");
var clearTime = document.getElementById("clear-time");
var clearAlt = document.getElementById("clear-alt");
var clearWind = document.getElementById("clear-wind");
var clearString = document.getElementById("clear-string");
var replayBtn = document.getElementById("replay-btn");
function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}
async function bootstrap() {
  const renderer = new THREE3.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance"
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE3.SRGBColorSpace;
  renderer.toneMapping = THREE3.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE3.PCFShadowMap;
  const scene = new THREE3.Scene();
  const camera = new THREE3.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.2, 3200);
  camera.position.set(0, 4.2, START_PLAYER_Z + 8.5);
  camera.lookAt(0, 3.2, 4);
  const minimap = minimapCanvas ? new SchoolyardMinimap(minimapCanvas, minimapWindTag) : null;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    paused = true;
  });
  const audio = new KiteAudio();
  let bannerTimer = 0;
  const showBanner = (text, duration = 2.6) => {
    statusBanner.textContent = text;
    statusBanner.classList.remove("hidden");
    bannerTimer = duration;
  };
  let world = null;
  let paused = false;
  let ready = false;
  let currentCameraYaw = 0;
  let currentCameraPitch = 0;
  const confettiOrigin = new THREE3.Vector3();
  let lastShadowX = Number.NaN;
  let lastShadowZ = Number.NaN;
  const applyTouchUiMode = () => {
    hudEl.classList.add("touch-mode");
    if (swipePadEl) swipePadEl.classList.add("touch-visible");
    titleControlsCopy.innerHTML = "<div><strong>\u79FB\u52D5\uFF1A</strong>1\u672C\u6307\u3067\u30BF\u30C3\u30C1\u30FB\u30C9\u30E9\u30C3\u30B0</div><div><strong>\u30AB\u30E1\u30E9\u56DE\u8EE2\uFF1A</strong>2\u672C\u6307\u3067\u30C9\u30E9\u30C3\u30B0</div><div><strong>\u7CF8\u306E\u64CD\u4F5C\uFF1A</strong>\u5DE6\u4E0B\u30D1\u30C3\u30C9\u3092\u4E0A\u4E0B\u30B9\u30EF\u30A4\u30D7\uFF08\u4E0A: \u4F38\u3070\u3059 / \u4E0B: \u5F15\u304F\uFF09</div>";
    hudControlsHint.textContent = "1\u672C\u6307: \u79FB\u52D5 \uFF5C 2\u672C\u6307: \u30AB\u30E1\u30E9\u56DE\u8EE2 \uFF5C \u5DE6\u4E0B\u30B9\u30EF\u30A4\u30D7: \u7CF8\u64CD\u4F5C";
  };
  const syncInGamePickerVisibility = () => {
    if (!ingameKitePicker) return;
    const show = sim.screen === "playing" && sim.phase === "ready";
    ingameKitePicker.classList.toggle("visible", show);
  };
  const sim = new KiteSimulation({
    onLaunch: () => {
      audio.playLaunch();
      syncInGamePickerVisibility();
      showBanner("\u521D\u6625\u306E\u7A7A\u3078\u30C6\u30A4\u30AF\u30AA\u30D5\uFF01\u7CF8\u3092\u5F15\u3044\u3066\u4E0A\u6607\u3001\u4F38\u3070\u3057\u3066\u9AD8\u304F\uFF01", 3.4);
    },
    onThermalEnter: () => {
      audio.playGust();
      showBanner("\u4E0A\u6607\u6C17\u6D41\u30AD\u30E3\u30C3\u30C1\uFF01\u3050\u3093\u3050\u3093\u4E0A\u304C\u308B\uFF01", 2.4);
    },
    onCloudEnter: () => {
      audio.playCloud();
      showBanner("\u96F2\u306E\u5C64\u306B\u7A81\u5165\uFF01\u3042\u3068\u5C11\u3057\u3067\u96F2\u306E\u4E0A\uFF01", 3.2);
    },
    onClear: () => {
      audio.playClear();
      input.setGameplayActive(false);
      syncInGamePickerVisibility();
      if (world) {
        confettiOrigin.set(sim.kitePos.x, sim.kitePos.y, sim.kitePos.z);
        world.spawnConfetti(confettiOrigin);
      }
      const spec = KITE_SPECS[sim.kiteType];
      if (clearSub) {
        clearSub.textContent = `${spec.name}\uFF08${spec.archetype}\uFF09\u304C\u521D\u6625\u306E\u767D\u3044\u96F2\u3092\u7A81\u304D\u629C\u3051\u3066\u5927\u7A7A\u306B\u821E\u3044\u4E0A\u304C\u3063\u305F\uFF01`;
      }
      clearTime.textContent = formatTime(sim.flightTime);
      clearAlt.textContent = `${sim.kitePos.y.toFixed(1)} m`;
      clearWind.textContent = `${sim.maxWindSpeed.toFixed(1)} m/s`;
      clearString.textContent = `${sim.stringLength.toFixed(1)} m`;
      clearOverlay.classList.add("visible");
      statusBanner.classList.add("hidden");
    },
    onReelInTick: () => audio.playReelIn(),
    onReelOutTick: () => audio.playReelOut()
  });
  const selectKite = (id, playFeedback = true) => {
    if (!(id in KITE_SPECS)) return;
    sim.setKiteType(id);
    world?.setKiteType(id);
    const spec = KITE_SPECS[id];
    for (const btn of kiteSelectBtns) {
      const isSelected = btn.dataset.kiteSelect === id;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-pressed", String(isSelected));
    }
    if (ingameKiteTrait) ingameKiteTrait.textContent = spec.description;
    if (hudKiteName) hudKiteName.textContent = spec.shortName;
    if (hudKiteDot) hudKiteDot.style.background = spec.accentColor;
    if (minimapKiteDot) minimapKiteDot.style.background = spec.accentColor;
    if (playFeedback) {
      audio.playClick();
      if (sim.screen === "playing" && sim.phase === "ready") {
        showBanner(spec.selectBanner, 2.8);
      }
    }
  };
  for (const btn of kiteSelectBtns) {
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.kiteSelect;
      if (id) selectKite(id, true);
    });
  }
  selectKite("wadako", false);
  const resetRun = () => {
    audio.playClick();
    sim.resetRun();
    sim.screen = "playing";
    input.resetCamera();
    currentCameraPitch = 0;
    input.setGameplayActive(true);
    clearOverlay.classList.remove("visible");
    hudEl.classList.add("visible");
    syncInGamePickerVisibility();
    minimap?.resize();
    updateHud(0, true);
    showBanner("\u521D\u6625\u306E\u98A8\u306B\u4E57\u305B\u3066\uFF01\u8D70\u3063\u3066\u96E2\u9678\u3001\u307E\u305F\u306F\u7CF8\u3092\u5F15\u3044\u3066\u30B9\u30BF\u30FC\u30C8\uFF01", 999);
    if (world) {
      world.setKiteType(sim.kiteType);
      world.hideConfetti();
    }
  };
  const input = new InputController({
    canvas,
    swipePad: swipePadEl,
    swipeThumb: swipeThumbEl,
    onResetKey: () => {
      if (sim.screen === "playing") resetRun();
    },
    onTouchDetected: applyTouchUiMode
  });
  if (input.isTouchDevice) {
    applyTouchUiMode();
  }
  const startGame = () => {
    if (!ready) return;
    audio.unlockAndStartBgm();
    audio.playClick();
    titleOverlay.classList.add("hidden");
    clearOverlay.classList.remove("visible");
    hudEl.classList.add("visible");
    sim.resetRun();
    sim.screen = "playing";
    world?.setKiteType(sim.kiteType);
    input.resetCamera();
    currentCameraPitch = 0;
    input.setGameplayActive(true);
    syncInGamePickerVisibility();
    minimap?.resize();
    updateHud(0, true);
    showBanner("\u521D\u6625\u306E\u98A8\u306B\u4E57\u305B\u3066\uFF01\u8D70\u3063\u3066\u96E2\u9678\u3001\u307E\u305F\u306F\u7CF8\u3092\u5F15\u3044\u3066\u30B9\u30BF\u30FC\u30C8\uFF01", 999);
  };
  const setMuteIcon = (muted) => {
    muteBtn.innerHTML = muted ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>' : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  };
  setMuteIcon(audio.isMuted());
  startBtn.addEventListener("click", startGame);
  replayBtn.addEventListener("click", resetRun);
  resetBtn.addEventListener("click", resetRun);
  muteBtn.addEventListener("click", () => {
    setMuteIcon(audio.toggleMute());
  });
  const [loadedWorld] = await Promise.all([buildWorld(scene, renderer, input.isTouchDevice), audio.preload()]);
  world = loadedWorld;
  world.setKiteType(sim.kiteType);
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE3.Vector2(Math.max(1, Math.floor(window.innerWidth / 2)), Math.max(1, Math.floor(window.innerHeight / 2))),
    0.26,
    0.42,
    0.88
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  const camPos = new THREE3.Vector3(0, 4.2, START_PLAYER_Z + 8.5);
  const camTarget = new THREE3.Vector3(0, 3.2, 4);
  const desiredCamPos = new THREE3.Vector3();
  const desiredTarget = new THREE3.Vector3();
  const centerForStreaks = new THREE3.Vector3();
  syncVisuals(world, sim, 0);
  await warmupShaders({ renderer, scene, camera, composer, textures: world.textures });
  ready = true;
  startBtn.dataset.gate = "ready";
  startBtn.textContent = "\u305D\u3089\u3078\u63DA\u3052\u3088\u3046\uFF01";
  const onResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    camera.aspect = w / h;
    camera.fov = w < h ? 68 : 56;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloomPass.resolution.set(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
    minimap?.resize();
  };
  window.addEventListener("resize", onResize);
  onResize();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      paused = true;
      audio.suspend();
    } else {
      paused = false;
      audio.resume();
    }
  });
  function syncVisuals(w, s, dt) {
    w.playerRig.root.position.set(s.playerPos.x, s.playerPos.y, s.playerPos.z);
    w.playerRig.root.rotation.y = s.playerFacing;
    const moveMag = Math.min(1, Math.hypot(s.playerVel.x, s.playerVel.z) / 7.5);
    const swing = Math.sin(s.walkCycle) * 0.65 * moveMag;
    if (w.playerRig.legL) w.playerRig.legL.rotation.x = swing;
    if (w.playerRig.legR) w.playerRig.legR.rotation.x = -swing;
    if (w.playerRig.armL) w.playerRig.armL.rotation.x = -swing * 0.8;
    if (w.playerRig.armR) {
      w.playerRig.armR.rotation.x = s.phase === "flying" ? -1.15 - Math.min(0.65, s.kitePos.y * 8e-3) : -0.65;
    }
    if (w.playerRig.head) {
      const lookUp = s.phase === "flying" ? -Math.min(0.75, Math.atan2(s.kitePos.y, 18)) : -0.1;
      w.playerRig.head.rotation.x = lookUp;
    }
    w.helperRig.root.position.set(s.helperPos.x, s.helperPos.y, s.helperPos.z);
    const hdx = s.playerPos.x - s.helperPos.x;
    const hdz = s.playerPos.z - s.helperPos.z;
    w.helperRig.root.rotation.y = Math.atan2(hdx, hdz);
    if (s.phase === "ready") {
      if (w.helperRig.armL) w.helperRig.armL.rotation.x = -2.35;
      if (w.helperRig.armR) w.helperRig.armR.rotation.x = -2.35;
      if (w.helperRig.head) w.helperRig.head.rotation.x = -0.25;
      w.helperRig.root.position.y = 0;
    } else if (s.helperCheerTime > 0) {
      const wave = Math.sin(s.simTime * 12) * 0.45;
      if (w.helperRig.armL) w.helperRig.armL.rotation.x = -2.4 + wave;
      if (w.helperRig.armR) w.helperRig.armR.rotation.x = -2.4 - wave;
      w.helperRig.root.position.y = Math.abs(Math.sin(s.simTime * 8)) * 0.35;
    } else {
      if (w.helperRig.armL) w.helperRig.armL.rotation.x = -0.2;
      if (w.helperRig.armR) w.helperRig.armR.rotation.x = -0.2;
      if (w.helperRig.head) w.helperRig.head.rotation.x = -Math.min(0.8, s.kitePos.y * 0.015);
      w.helperRig.root.position.y = 0;
    }
    w.kiteGroup.position.set(s.kitePos.x, s.kitePos.y, s.kitePos.z);
    w.kiteGroup.rotation.order = "YXZ";
    w.kiteGroup.rotation.set(s.kitePitch, s.kiteYaw, s.kiteRoll);
    w.updateKiteTails(s.simTime, s.currentWindSpeed);
    const spool = s.getSpoolWorldPos();
    const posAttr = w.kiteLine.geometry.attributes.position;
    const sagAmount = Math.max(0.15, (1 - s.tension) * Math.min(8, s.stringLength * 0.14));
    const count = posAttr.count;
    const invCount = 1 / (count - 1);
    for (let i = 0; i < count; i++) {
      const t = i * invCount;
      const x = spool.x + (s.kitePos.x - spool.x) * t;
      const z = spool.z + (s.kitePos.z - spool.z) * t;
      const linearY = spool.y + (s.kitePos.y - spool.y) * t;
      const sag = Math.sin(t * Math.PI) * sagAmount;
      posAttr.setXYZ(i, x, Math.max(0.08, linearY - sag), z);
    }
    posAttr.needsUpdate = true;
    if (w.windsockPivot) {
      w.windsockPivot.rotation.y = -s.windAngle + Math.sin(s.simTime * 7.5) * 0.08;
      const droop = Math.max(-0.55, -0.45 + s.currentWindSpeed / 16 * 0.42);
      w.windsockPivot.rotation.z = droop + Math.sin(s.simTime * 10.5) * 0.05;
    }
    w.updateFlags(s.simTime, s.windAngle, s.currentWindSpeed);
    if (Number.isNaN(lastShadowX) || Math.abs(s.playerPos.x - lastShadowX) > 0.5 || Math.abs(s.playerPos.z - lastShadowZ) > 0.5) {
      lastShadowX = s.playerPos.x;
      lastShadowZ = s.playerPos.z;
      w.sunLight.position.set(lastShadowX + 42, 48, lastShadowZ + 28);
      w.sunLight.target.position.set(lastShadowX, 0, lastShadowZ);
      w.sunLight.target.updateMatrixWorld();
    }
    centerForStreaks.set(
      (s.playerPos.x + s.kitePos.x) * 0.5,
      Math.max(10, s.kitePos.y * 0.65),
      (s.playerPos.z + s.kitePos.z) * 0.5
    );
    w.updateWindStreaks(dt, s.windAngle, s.currentWindSpeed, centerForStreaks);
    w.updateClouds(dt, s.windAngle, s.currentWindSpeed);
    w.updateThermals(s.thermals, s.simTime);
    w.goalBeacon.rotation.y = s.simTime * 0.25;
    w.updateConfetti(dt);
  }
  function updateCamera(dt) {
    if (sim.screen === "title") {
      const a = Math.sin(sim.simTime * 0.28) * 0.26;
      desiredCamPos.set(Math.sin(a) * 11.5, 4, START_PLAYER_Z + Math.cos(a) * 9.5);
      desiredTarget.set(0, 3.4, 4);
    } else if (sim.phase === "cleared") {
      const a = sim.simTime * 0.45;
      desiredCamPos.set(
        sim.kitePos.x + Math.sin(a) * 10.5,
        sim.kitePos.y + 2.2,
        sim.kitePos.z + Math.cos(a) * 10.5
      );
      desiredTarget.set(sim.kitePos.x, sim.kitePos.y - 0.5, sim.kitePos.z);
    } else {
      const toKiteX = sim.kitePos.x - sim.playerPos.x;
      const toKiteZ = sim.kitePos.z - sim.playerPos.z;
      const autoYaw = Math.atan2(-toKiteX, -toKiteZ);
      const targetYaw = autoYaw + input.getCameraYawOffset();
      let dy = targetYaw - currentCameraYaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      currentCameraYaw += dy * Math.min(1, 5 * dt);
      const targetPitch = input.getCameraPitchOffset();
      currentCameraPitch += (targetPitch - currentCameraPitch) * Math.min(1, 6.5 * dt);
      const altRatio = Math.min(1, sim.kitePos.y / GOAL_ALTITUDE);
      const camBack = (9.5 + altRatio * 7) * Math.cos(currentCameraPitch * 0.45);
      const camHeight = Math.max(1.25, 3.6 - altRatio * 1.1 - Math.sin(currentCameraPitch) * 3.6);
      desiredCamPos.set(
        sim.playerPos.x + Math.sin(currentCameraYaw) * camBack,
        camHeight,
        sim.playerPos.z + Math.cos(currentCameraYaw) * camBack
      );
      const kiteWeight = sim.phase === "ready" ? 0.55 : 0.42 + altRatio * 0.26;
      const baseLookY = Math.min(sim.kitePos.y * 0.72 + 1.8, 1.5 + sim.kitePos.y * 0.65);
      const pitchLookY = Math.sin(currentCameraPitch) * 14;
      desiredTarget.set(
        sim.playerPos.x + toKiteX * kiteWeight,
        Math.max(1.2, baseLookY + pitchLookY),
        sim.playerPos.z + toKiteZ * kiteWeight
      );
    }
    const lerp = Math.min(1, 7 * dt);
    camPos.lerp(desiredCamPos, lerp);
    camTarget.lerp(desiredTarget, lerp);
    camera.position.copy(camPos);
    camera.lookAt(camTarget);
  }
  let hudAccum = 0;
  let lastAltStr = "";
  let lastAltPct = -1;
  let lastWindStr = "";
  let lastWindDeg = Number.NaN;
  let lastStringStr = "";
  let lastTensionPct = -1;
  let lastTimeStr = "";
  function updateHud(dt, force = false) {
    if (bannerTimer > 0 && bannerTimer < 500) {
      bannerTimer -= dt;
      if (bannerTimer <= 0) {
        statusBanner.classList.add("hidden");
      }
    }
    hudAccum += dt;
    if (!force && hudAccum < 0.065) return;
    hudAccum = 0;
    const alt = Math.max(0, sim.kitePos.y);
    const altStr = `${alt.toFixed(1)} m`;
    if (altStr !== lastAltStr) {
      lastAltStr = altStr;
      hudAlt.textContent = altStr;
    }
    const pct = Math.min(100, Math.round(alt / GOAL_ALTITUDE * 200) * 0.5);
    if (pct !== lastAltPct) {
      lastAltPct = pct;
      hudAltFill.style.width = `${pct}%`;
    }
    const windStr = `${sim.currentWindSpeed.toFixed(1)} m/s`;
    if (windStr !== lastWindStr) {
      lastWindStr = windStr;
      hudWind.textContent = windStr;
    }
    const relWindDeg = Math.round((sim.windAngle + Math.PI * 0.5 - currentCameraYaw) * 180 / Math.PI);
    if (relWindDeg !== lastWindDeg) {
      lastWindDeg = relWindDeg;
      windArrow.style.transform = `rotate(${relWindDeg}deg)`;
    }
    const strLen = `${sim.stringLength.toFixed(1)} m`;
    if (strLen !== lastStringStr) {
      lastStringStr = strLen;
      hudString.textContent = strLen;
    }
    const tenPct = Math.round(sim.tension * 100);
    if (tenPct !== lastTensionPct) {
      lastTensionPct = tenPct;
      hudTension.style.width = `${tenPct}%`;
    }
    const tStr = formatTime(sim.flightTime);
    if (tStr !== lastTimeStr) {
      lastTimeStr = tStr;
      hudTime.textContent = tStr;
    }
    if (minimap && sim.screen === "playing") {
      minimap.render({
        playerPos: sim.playerPos,
        playerFacing: sim.playerFacing,
        cameraYaw: currentCameraYaw,
        kitePos: sim.kitePos,
        kiteColor: KITE_SPECS[sim.kiteType].accentColor,
        windAngle: sim.windAngle,
        windSpeed: sim.currentWindSpeed,
        simTime: sim.simTime
      });
    }
  }
  const neutralInput = { moveX: 0, moveZ: 0, reelIn: 0, reelOut: 0, launchPressed: false };
  const handle = {
    get state() {
      return sim.getSnapshot();
    },
    sim(seconds) {
      const steps = Math.max(1, Math.round(seconds * 60));
      const stepDt = seconds / steps;
      for (let i = 0; i < steps; i++) {
        sim.step(stepDt, neutralInput, currentCameraYaw);
      }
      if (world) {
        syncVisuals(world, sim, stepDt);
        updateCamera(stepDt);
        updateHud(stepDt, true);
        composer.render();
      }
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    startGame,
    resetRun,
    launchKite() {
      sim.launchKite();
    },
    selectKite(id) {
      selectKite(id, false);
      if (world) {
        syncVisuals(world, sim, 0.016);
        updateHud(0.016, true);
        composer.render();
      }
    },
    setKiteAltitude(y) {
      if (sim.phase === "ready") sim.launchKite();
      sim.kitePos.y = y;
      sim.stringLength = Math.max(sim.stringLength, y + 14);
      if (world) {
        syncVisuals(world, sim, 0.016);
        updateCamera(0.016);
        updateHud(0.016, true);
        composer.render();
      }
    }
  };
  window.game = handle;
  const timer = new THREE3.Timer();
  let accum = 0;
  const FIXED_DT = 1 / 60;
  function tick(time) {
    requestAnimationFrame(tick);
    timer.update(time);
    const rawDt = Math.min(0.05, timer.getDelta());
    if (paused || !world) return;
    accum += rawDt;
    while (accum >= FIXED_DT) {
      const sampled = input.sample(FIXED_DT);
      sim.step(FIXED_DT, sampled, currentCameraYaw);
      accum -= FIXED_DT;
    }
    syncVisuals(world, sim, rawDt);
    updateCamera(rawDt);
    updateHud(rawDt);
    audio.updateWindAmbience(sim.currentWindSpeed, sim.kitePos.y, sim.screen === "playing");
    composer.render();
  }
  requestAnimationFrame(tick);
}
bootstrap().catch((err) => {
  console.error("Failed to bootstrap game:", err);
});
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL21haW4udHMiLCAiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9hdWRpby50cyIsICIuLi9zcmMvaW5wdXQudHMiLCAiLi4vc3JjL2tpdGVzLnRzIiwgIi4uL3NyYy9raXRlU2ltLnRzIiwgIi4uL3NyYy9taW5pbWFwLnRzIiwgIi4uL3NyYy9zaGFkZXJXYXJtdXAudHMiLCAiLi4vc3JjL3dvcmxkLnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgKiBhcyBUSFJFRSBmcm9tICd0aHJlZSc7XG5pbXBvcnQgeyBFZmZlY3RDb21wb3NlciB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9FZmZlY3RDb21wb3Nlci5qcyc7XG5pbXBvcnQgeyBPdXRwdXRQYXNzIH0gZnJvbSAndGhyZWUvYWRkb25zL3Bvc3Rwcm9jZXNzaW5nL091dHB1dFBhc3MuanMnO1xuaW1wb3J0IHsgUmVuZGVyUGFzcyB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9SZW5kZXJQYXNzLmpzJztcbmltcG9ydCB7IFVucmVhbEJsb29tUGFzcyB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9VbnJlYWxCbG9vbVBhc3MuanMnO1xuaW1wb3J0IHsgS2l0ZUF1ZGlvIH0gZnJvbSAnLi9hdWRpbyc7XG5pbXBvcnQgeyBJbnB1dENvbnRyb2xsZXIgfSBmcm9tICcuL2lucHV0JztcbmltcG9ydCB7IEtJVEVfU1BFQ1MgfSBmcm9tICcuL2tpdGVzJztcbmltcG9ydCB7IEdPQUxfQUxUSVRVREUsIEtpdGVTaW11bGF0aW9uLCBTVEFSVF9QTEFZRVJfWiB9IGZyb20gJy4va2l0ZVNpbSc7XG5pbXBvcnQgeyBTY2hvb2x5YXJkTWluaW1hcCB9IGZyb20gJy4vbWluaW1hcCc7XG5pbXBvcnQgeyB3YXJtdXBTaGFkZXJzIH0gZnJvbSAnLi9zaGFkZXJXYXJtdXAnO1xuaW1wb3J0IHR5cGUgeyBLaXRlSWQgfSBmcm9tICcuL3R5cGVzJztcbmltcG9ydCB7IGJ1aWxkV29ybGQsIHR5cGUgV29ybGRIYW5kbGVzIH0gZnJvbSAnLi93b3JsZCc7XG5cbmNvbnN0IGNhbnZhcyA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdnYW1lLWNhbnZhcycpIGFzIEhUTUxDYW52YXNFbGVtZW50O1xuY29uc3QgdGl0bGVPdmVybGF5ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3RpdGxlLW92ZXJsYXknKSBhcyBIVE1MRGl2RWxlbWVudDtcbmNvbnN0IHN0YXJ0QnRuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3N0YXJ0LWJ0bicpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuY29uc3QgdGl0bGVDb250cm9sc0NvcHkgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndGl0bGUtY29udHJvbHMtY29weScpIGFzIEhUTUxEaXZFbGVtZW50O1xuXG5jb25zdCBodWRFbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQnKSBhcyBIVE1MRGl2RWxlbWVudDtcbmNvbnN0IGh1ZEFsdCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtYWx0JykgYXMgSFRNTFNwYW5FbGVtZW50O1xuY29uc3QgaHVkQWx0RmlsbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtYWx0LWZpbGwnKSBhcyBIVE1MRGl2RWxlbWVudDtcbmNvbnN0IGh1ZFdpbmQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXdpbmQnKSBhcyBIVE1MU3BhbkVsZW1lbnQ7XG5jb25zdCB3aW5kQXJyb3cgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnd2luZC1hcnJvdycpIGFzIHVua25vd24gYXMgU1ZHU1ZHRWxlbWVudDtcbmNvbnN0IGh1ZFN0cmluZyA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtc3RyaW5nJykgYXMgSFRNTFNwYW5FbGVtZW50O1xuY29uc3QgaHVkVGVuc2lvbiA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtdGVuc2lvbicpIGFzIEhUTUxEaXZFbGVtZW50O1xuY29uc3QgaHVkVGltZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtdGltZScpIGFzIEhUTUxTcGFuRWxlbWVudDtcbmNvbnN0IGh1ZEtpdGVOYW1lID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1raXRlLW5hbWUnKSBhcyBIVE1MU3BhbkVsZW1lbnQgfCBudWxsO1xuY29uc3QgaHVkS2l0ZURvdCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQta2l0ZS1kb3QnKSBhcyBIVE1MU3BhbkVsZW1lbnQgfCBudWxsO1xuY29uc3Qgc3RhdHVzQmFubmVyID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3N0YXR1cy1iYW5uZXInKSBhcyBIVE1MRGl2RWxlbWVudDtcbmNvbnN0IGh1ZENvbnRyb2xzSGludCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtY29udHJvbHMtaGludCcpIGFzIEhUTUxEaXZFbGVtZW50O1xuY29uc3QgbXV0ZUJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdtdXRlLWJ0bicpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuY29uc3QgcmVzZXRCdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncmVzZXQtYnRuJykgYXMgSFRNTEJ1dHRvbkVsZW1lbnQ7XG5jb25zdCBzd2lwZVBhZEVsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3N0cmluZy1zd2lwZS1wYWQnKSBhcyBIVE1MRGl2RWxlbWVudCB8IG51bGw7XG5jb25zdCBzd2lwZVRodW1iRWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc3RyaW5nLXN3aXBlLXRodW1iJykgYXMgSFRNTERpdkVsZW1lbnQgfCBudWxsO1xuY29uc3QgbWluaW1hcENhbnZhcyA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdtaW5pbWFwLWNhbnZhcycpIGFzIEhUTUxDYW52YXNFbGVtZW50IHwgbnVsbDtcbmNvbnN0IG1pbmltYXBXaW5kVGFnID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ21pbmltYXAtd2luZC1mcm9tJykgYXMgSFRNTFNwYW5FbGVtZW50IHwgbnVsbDtcbmNvbnN0IG1pbmltYXBLaXRlRG90ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ21pbmltYXAta2l0ZS1kb3QnKSBhcyBIVE1MRWxlbWVudCB8IG51bGw7XG5cbmNvbnN0IGluZ2FtZUtpdGVQaWNrZXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaW5nYW1lLWtpdGUtcGlja2VyJykgYXMgSFRNTERpdkVsZW1lbnQgfCBudWxsO1xuY29uc3QgaW5nYW1lS2l0ZVRyYWl0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2luZ2FtZS1raXRlLXRyYWl0JykgYXMgSFRNTFNwYW5FbGVtZW50IHwgbnVsbDtcbmNvbnN0IGtpdGVTZWxlY3RCdG5zID0gQXJyYXkuZnJvbShkb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxCdXR0b25FbGVtZW50PignW2RhdGEta2l0ZS1zZWxlY3RdJykpO1xuXG5jb25zdCBjbGVhck92ZXJsYXkgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnY2xlYXItb3ZlcmxheScpIGFzIEhUTUxEaXZFbGVtZW50O1xuY29uc3QgY2xlYXJTdWIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnY2xlYXItc3ViJykgYXMgSFRNTFBhcmFncmFwaEVsZW1lbnQgfCBudWxsO1xuY29uc3QgY2xlYXJUaW1lID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NsZWFyLXRpbWUnKSBhcyBIVE1MRGl2RWxlbWVudDtcbmNvbnN0IGNsZWFyQWx0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NsZWFyLWFsdCcpIGFzIEhUTUxEaXZFbGVtZW50O1xuY29uc3QgY2xlYXJXaW5kID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NsZWFyLXdpbmQnKSBhcyBIVE1MRGl2RWxlbWVudDtcbmNvbnN0IGNsZWFyU3RyaW5nID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NsZWFyLXN0cmluZycpIGFzIEhUTUxEaXZFbGVtZW50O1xuY29uc3QgcmVwbGF5QnRuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3JlcGxheS1idG4nKSBhcyBIVE1MQnV0dG9uRWxlbWVudDtcblxuZnVuY3Rpb24gZm9ybWF0VGltZShzZWM6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IHMgPSBNYXRoLm1heCgwLCBNYXRoLmZsb29yKHNlYykpO1xuICBjb25zdCBtID0gTWF0aC5mbG9vcihzIC8gNjApO1xuICBjb25zdCByID0gcyAlIDYwO1xuICByZXR1cm4gYCR7U3RyaW5nKG0pLnBhZFN0YXJ0KDIsICcwJyl9OiR7U3RyaW5nKHIpLnBhZFN0YXJ0KDIsICcwJyl9YDtcbn1cblxuYXN5bmMgZnVuY3Rpb24gYm9vdHN0cmFwKCkge1xuICBjb25zdCByZW5kZXJlciA9IG5ldyBUSFJFRS5XZWJHTFJlbmRlcmVyKHtcbiAgICBjYW52YXMsXG4gICAgYW50aWFsaWFzOiB0cnVlLFxuICAgIHBvd2VyUHJlZmVyZW5jZTogJ2hpZ2gtcGVyZm9ybWFuY2UnLFxuICB9KTtcbiAgLy8gQ2FwIERQUiBhdCAxLjUgdG8ga2VlcCBmcmFnbWVudCBmaWxsIHJhdGUgZmFzdCBvbiBSZXRpbmEgJiBoaWdoLURQSSBwaG9uZXNcbiAgcmVuZGVyZXIuc2V0UGl4ZWxSYXRpbyhNYXRoLm1pbih3aW5kb3cuZGV2aWNlUGl4ZWxSYXRpbyB8fCAxLCAxLjUpKTtcbiAgcmVuZGVyZXIuc2V0U2l6ZSh3aW5kb3cuaW5uZXJXaWR0aCwgd2luZG93LmlubmVySGVpZ2h0LCBmYWxzZSk7XG4gIHJlbmRlcmVyLm91dHB1dENvbG9yU3BhY2UgPSBUSFJFRS5TUkdCQ29sb3JTcGFjZTtcbiAgcmVuZGVyZXIudG9uZU1hcHBpbmcgPSBUSFJFRS5BQ0VTRmlsbWljVG9uZU1hcHBpbmc7XG4gIHJlbmRlcmVyLnRvbmVNYXBwaW5nRXhwb3N1cmUgPSAxLjA1O1xuICByZW5kZXJlci5zaGFkb3dNYXAuZW5hYmxlZCA9IHRydWU7XG4gIHJlbmRlcmVyLnNoYWRvd01hcC50eXBlID0gVEhSRUUuUENGU2hhZG93TWFwO1xuXG4gIGNvbnN0IHNjZW5lID0gbmV3IFRIUkVFLlNjZW5lKCk7XG4gIGNvbnN0IGNhbWVyYSA9IG5ldyBUSFJFRS5QZXJzcGVjdGl2ZUNhbWVyYSg1OCwgd2luZG93LmlubmVyV2lkdGggLyB3aW5kb3cuaW5uZXJIZWlnaHQsIDAuMiwgMzIwMCk7XG4gIGNhbWVyYS5wb3NpdGlvbi5zZXQoMCwgNC4yLCBTVEFSVF9QTEFZRVJfWiArIDguNSk7XG4gIGNhbWVyYS5sb29rQXQoMCwgMy4yLCA0KTtcblxuICBjb25zdCBtaW5pbWFwID0gbWluaW1hcENhbnZhcyA/IG5ldyBTY2hvb2x5YXJkTWluaW1hcChtaW5pbWFwQ2FudmFzLCBtaW5pbWFwV2luZFRhZykgOiBudWxsO1xuXG4gIGNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCd3ZWJnbGNvbnRleHRsb3N0JywgKGUpID0+IHtcbiAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgcGF1c2VkID0gdHJ1ZTtcbiAgfSk7XG5cbiAgY29uc3QgYXVkaW8gPSBuZXcgS2l0ZUF1ZGlvKCk7XG4gIGxldCBiYW5uZXJUaW1lciA9IDA7XG5cbiAgY29uc3Qgc2hvd0Jhbm5lciA9ICh0ZXh0OiBzdHJpbmcsIGR1cmF0aW9uID0gMi42KSA9PiB7XG4gICAgc3RhdHVzQmFubmVyLnRleHRDb250ZW50ID0gdGV4dDtcbiAgICBzdGF0dXNCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgYmFubmVyVGltZXIgPSBkdXJhdGlvbjtcbiAgfTtcblxuICBsZXQgd29ybGQ6IFdvcmxkSGFuZGxlcyB8IG51bGwgPSBudWxsO1xuICBsZXQgcGF1c2VkID0gZmFsc2U7XG4gIGxldCByZWFkeSA9IGZhbHNlO1xuICBsZXQgY3VycmVudENhbWVyYVlhdyA9IDA7XG4gIGxldCBjdXJyZW50Q2FtZXJhUGl0Y2ggPSAwO1xuXG4gIC8vIFJldXNhYmxlIHNjcmF0Y2ggdmVjdG9ycyAoemVybyBwZXItZnJhbWUgYWxsb2NhdGlvbnMpXG4gIGNvbnN0IGNvbmZldHRpT3JpZ2luID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgbGV0IGxhc3RTaGFkb3dYID0gTnVtYmVyLk5hTjtcbiAgbGV0IGxhc3RTaGFkb3daID0gTnVtYmVyLk5hTjtcblxuICBjb25zdCBhcHBseVRvdWNoVWlNb2RlID0gKCkgPT4ge1xuICAgIGh1ZEVsLmNsYXNzTGlzdC5hZGQoJ3RvdWNoLW1vZGUnKTtcbiAgICBpZiAoc3dpcGVQYWRFbCkgc3dpcGVQYWRFbC5jbGFzc0xpc3QuYWRkKCd0b3VjaC12aXNpYmxlJyk7XG4gICAgdGl0bGVDb250cm9sc0NvcHkuaW5uZXJIVE1MID1cbiAgICAgICc8ZGl2PjxzdHJvbmc+XHU3OUZCXHU1MkQ1XHVGRjFBPC9zdHJvbmc+MVx1NjcyQ1x1NjMwN1x1MzA2N1x1MzBCRlx1MzBDM1x1MzBDMVx1MzBGQlx1MzBDOVx1MzBFOVx1MzBDM1x1MzBCMDwvZGl2PicgK1xuICAgICAgJzxkaXY+PHN0cm9uZz5cdTMwQUJcdTMwRTFcdTMwRTlcdTU2REVcdThFRTJcdUZGMUE8L3N0cm9uZz4yXHU2NzJDXHU2MzA3XHUzMDY3XHUzMEM5XHUzMEU5XHUzMEMzXHUzMEIwPC9kaXY+JyArXG4gICAgICAnPGRpdj48c3Ryb25nPlx1N0NGOFx1MzA2RVx1NjRDRFx1NEY1Q1x1RkYxQTwvc3Ryb25nPlx1NURFNlx1NEUwQlx1MzBEMVx1MzBDM1x1MzBDOVx1MzA5Mlx1NEUwQVx1NEUwQlx1MzBCOVx1MzBFRlx1MzBBNFx1MzBEN1x1RkYwOFx1NEUwQTogXHU0RjM4XHUzMDcwXHUzMDU5IC8gXHU0RTBCOiBcdTVGMTVcdTMwNEZcdUZGMDk8L2Rpdj4nO1xuICAgIGh1ZENvbnRyb2xzSGludC50ZXh0Q29udGVudCA9ICcxXHU2NzJDXHU2MzA3OiBcdTc5RkJcdTUyRDUgXHVGRjVDIDJcdTY3MkNcdTYzMDc6IFx1MzBBQlx1MzBFMVx1MzBFOVx1NTZERVx1OEVFMiBcdUZGNUMgXHU1REU2XHU0RTBCXHUzMEI5XHUzMEVGXHUzMEE0XHUzMEQ3OiBcdTdDRjhcdTY0Q0RcdTRGNUMnO1xuICB9O1xuXG4gIGNvbnN0IHN5bmNJbkdhbWVQaWNrZXJWaXNpYmlsaXR5ID0gKCkgPT4ge1xuICAgIGlmICghaW5nYW1lS2l0ZVBpY2tlcikgcmV0dXJuO1xuICAgIGNvbnN0IHNob3cgPSBzaW0uc2NyZWVuID09PSAncGxheWluZycgJiYgc2ltLnBoYXNlID09PSAncmVhZHknO1xuICAgIGluZ2FtZUtpdGVQaWNrZXIuY2xhc3NMaXN0LnRvZ2dsZSgndmlzaWJsZScsIHNob3cpO1xuICB9O1xuXG4gIGNvbnN0IHNpbSA9IG5ldyBLaXRlU2ltdWxhdGlvbih7XG4gICAgb25MYXVuY2g6ICgpID0+IHtcbiAgICAgIGF1ZGlvLnBsYXlMYXVuY2goKTtcbiAgICAgIHN5bmNJbkdhbWVQaWNrZXJWaXNpYmlsaXR5KCk7XG4gICAgICBzaG93QmFubmVyKCdcdTUyMURcdTY2MjVcdTMwNkVcdTdBN0FcdTMwNzhcdTMwQzZcdTMwQTRcdTMwQUZcdTMwQUFcdTMwRDVcdUZGMDFcdTdDRjhcdTMwOTJcdTVGMTVcdTMwNDRcdTMwNjZcdTRFMEFcdTY2MDdcdTMwMDFcdTRGMzhcdTMwNzBcdTMwNTdcdTMwNjZcdTlBRDhcdTMwNEZcdUZGMDEnLCAzLjQpO1xuICAgIH0sXG4gICAgb25UaGVybWFsRW50ZXI6ICgpID0+IHtcbiAgICAgIGF1ZGlvLnBsYXlHdXN0KCk7XG4gICAgICBzaG93QmFubmVyKCdcdTRFMEFcdTY2MDdcdTZDMTdcdTZENDFcdTMwQURcdTMwRTNcdTMwQzNcdTMwQzFcdUZGMDFcdTMwNTBcdTMwOTNcdTMwNTBcdTMwOTNcdTRFMEFcdTMwNENcdTMwOEJcdUZGMDEnLCAyLjQpO1xuICAgIH0sXG4gICAgb25DbG91ZEVudGVyOiAoKSA9PiB7XG4gICAgICBhdWRpby5wbGF5Q2xvdWQoKTtcbiAgICAgIHNob3dCYW5uZXIoJ1x1OTZGMlx1MzA2RVx1NUM2NFx1MzA2Qlx1N0E4MVx1NTE2NVx1RkYwMVx1MzA0Mlx1MzA2OFx1NUMxMVx1MzA1N1x1MzA2N1x1OTZGMlx1MzA2RVx1NEUwQVx1RkYwMScsIDMuMik7XG4gICAgfSxcbiAgICBvbkNsZWFyOiAoKSA9PiB7XG4gICAgICBhdWRpby5wbGF5Q2xlYXIoKTtcbiAgICAgIGlucHV0LnNldEdhbWVwbGF5QWN0aXZlKGZhbHNlKTtcbiAgICAgIHN5bmNJbkdhbWVQaWNrZXJWaXNpYmlsaXR5KCk7XG4gICAgICBpZiAod29ybGQpIHtcbiAgICAgICAgY29uZmV0dGlPcmlnaW4uc2V0KHNpbS5raXRlUG9zLngsIHNpbS5raXRlUG9zLnksIHNpbS5raXRlUG9zLnopO1xuICAgICAgICB3b3JsZC5zcGF3bkNvbmZldHRpKGNvbmZldHRpT3JpZ2luKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNwZWMgPSBLSVRFX1NQRUNTW3NpbS5raXRlVHlwZV07XG4gICAgICBpZiAoY2xlYXJTdWIpIHtcbiAgICAgICAgY2xlYXJTdWIudGV4dENvbnRlbnQgPSBgJHtzcGVjLm5hbWV9XHVGRjA4JHtzcGVjLmFyY2hldHlwZX1cdUZGMDlcdTMwNENcdTUyMURcdTY2MjVcdTMwNkVcdTc2N0RcdTMwNDRcdTk2RjJcdTMwOTJcdTdBODFcdTMwNERcdTYyOUNcdTMwNTFcdTMwNjZcdTU5MjdcdTdBN0FcdTMwNkJcdTgyMUVcdTMwNDRcdTRFMEFcdTMwNENcdTMwNjNcdTMwNUZcdUZGMDFgO1xuICAgICAgfVxuICAgICAgY2xlYXJUaW1lLnRleHRDb250ZW50ID0gZm9ybWF0VGltZShzaW0uZmxpZ2h0VGltZSk7XG4gICAgICBjbGVhckFsdC50ZXh0Q29udGVudCA9IGAke3NpbS5raXRlUG9zLnkudG9GaXhlZCgxKX0gbWA7XG4gICAgICBjbGVhcldpbmQudGV4dENvbnRlbnQgPSBgJHtzaW0ubWF4V2luZFNwZWVkLnRvRml4ZWQoMSl9IG0vc2A7XG4gICAgICBjbGVhclN0cmluZy50ZXh0Q29udGVudCA9IGAke3NpbS5zdHJpbmdMZW5ndGgudG9GaXhlZCgxKX0gbWA7XG4gICAgICBjbGVhck92ZXJsYXkuY2xhc3NMaXN0LmFkZCgndmlzaWJsZScpO1xuICAgICAgc3RhdHVzQmFubmVyLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIH0sXG4gICAgb25SZWVsSW5UaWNrOiAoKSA9PiBhdWRpby5wbGF5UmVlbEluKCksXG4gICAgb25SZWVsT3V0VGljazogKCkgPT4gYXVkaW8ucGxheVJlZWxPdXQoKSxcbiAgfSk7XG5cbiAgY29uc3Qgc2VsZWN0S2l0ZSA9IChpZDogS2l0ZUlkLCBwbGF5RmVlZGJhY2sgPSB0cnVlKSA9PiB7XG4gICAgaWYgKCEoaWQgaW4gS0lURV9TUEVDUykpIHJldHVybjtcbiAgICBzaW0uc2V0S2l0ZVR5cGUoaWQpO1xuICAgIHdvcmxkPy5zZXRLaXRlVHlwZShpZCk7XG4gICAgY29uc3Qgc3BlYyA9IEtJVEVfU1BFQ1NbaWRdO1xuXG4gICAgZm9yIChjb25zdCBidG4gb2Yga2l0ZVNlbGVjdEJ0bnMpIHtcbiAgICAgIGNvbnN0IGlzU2VsZWN0ZWQgPSBidG4uZGF0YXNldC5raXRlU2VsZWN0ID09PSBpZDtcbiAgICAgIGJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBpc1NlbGVjdGVkKTtcbiAgICAgIGJ0bi5zZXRBdHRyaWJ1dGUoJ2FyaWEtcHJlc3NlZCcsIFN0cmluZyhpc1NlbGVjdGVkKSk7XG4gICAgfVxuICAgIGlmIChpbmdhbWVLaXRlVHJhaXQpIGluZ2FtZUtpdGVUcmFpdC50ZXh0Q29udGVudCA9IHNwZWMuZGVzY3JpcHRpb247XG4gICAgaWYgKGh1ZEtpdGVOYW1lKSBodWRLaXRlTmFtZS50ZXh0Q29udGVudCA9IHNwZWMuc2hvcnROYW1lO1xuICAgIGlmIChodWRLaXRlRG90KSBodWRLaXRlRG90LnN0eWxlLmJhY2tncm91bmQgPSBzcGVjLmFjY2VudENvbG9yO1xuICAgIGlmIChtaW5pbWFwS2l0ZURvdCkgbWluaW1hcEtpdGVEb3Quc3R5bGUuYmFja2dyb3VuZCA9IHNwZWMuYWNjZW50Q29sb3I7XG5cbiAgICBpZiAocGxheUZlZWRiYWNrKSB7XG4gICAgICBhdWRpby5wbGF5Q2xpY2soKTtcbiAgICAgIGlmIChzaW0uc2NyZWVuID09PSAncGxheWluZycgJiYgc2ltLnBoYXNlID09PSAncmVhZHknKSB7XG4gICAgICAgIHNob3dCYW5uZXIoc3BlYy5zZWxlY3RCYW5uZXIsIDIuOCk7XG4gICAgICB9XG4gICAgfVxuICB9O1xuXG4gIGZvciAoY29uc3QgYnRuIG9mIGtpdGVTZWxlY3RCdG5zKSB7XG4gICAgLy8gUHJldmVudCBwb2ludGVyIGV2ZW50cyBvbiBpbi1nYW1lIGtpdGUgYnV0dG9ucyBmcm9tIHN0YXJ0aW5nIGNhbnZhcyBtb3ZlbWVudFxuICAgIGJ0bi5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIChlKSA9PiBlLnN0b3BQcm9wYWdhdGlvbigpKTtcbiAgICBidG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoZSkgPT4ge1xuICAgICAgZS5zdG9wUHJvcGFnYXRpb24oKTtcbiAgICAgIGNvbnN0IGlkID0gYnRuLmRhdGFzZXQua2l0ZVNlbGVjdCBhcyBLaXRlSWQgfCB1bmRlZmluZWQ7XG4gICAgICBpZiAoaWQpIHNlbGVjdEtpdGUoaWQsIHRydWUpO1xuICAgIH0pO1xuICB9XG4gIHNlbGVjdEtpdGUoJ3dhZGFrbycsIGZhbHNlKTtcblxuICBjb25zdCByZXNldFJ1biA9ICgpID0+IHtcbiAgICBhdWRpby5wbGF5Q2xpY2soKTtcbiAgICBzaW0ucmVzZXRSdW4oKTtcbiAgICBzaW0uc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIGlucHV0LnJlc2V0Q2FtZXJhKCk7XG4gICAgY3VycmVudENhbWVyYVBpdGNoID0gMDtcbiAgICBpbnB1dC5zZXRHYW1lcGxheUFjdGl2ZSh0cnVlKTtcbiAgICBjbGVhck92ZXJsYXkuY2xhc3NMaXN0LnJlbW92ZSgndmlzaWJsZScpO1xuICAgIGh1ZEVsLmNsYXNzTGlzdC5hZGQoJ3Zpc2libGUnKTtcbiAgICBzeW5jSW5HYW1lUGlja2VyVmlzaWJpbGl0eSgpO1xuICAgIG1pbmltYXA/LnJlc2l6ZSgpO1xuICAgIHVwZGF0ZUh1ZCgwLCB0cnVlKTtcbiAgICBzaG93QmFubmVyKCdcdTUyMURcdTY2MjVcdTMwNkVcdTk4QThcdTMwNkJcdTRFNTdcdTMwNUJcdTMwNjZcdUZGMDFcdThENzBcdTMwNjNcdTMwNjZcdTk2RTJcdTk2NzhcdTMwMDFcdTMwN0VcdTMwNUZcdTMwNkZcdTdDRjhcdTMwOTJcdTVGMTVcdTMwNDRcdTMwNjZcdTMwQjlcdTMwQkZcdTMwRkNcdTMwQzhcdUZGMDEnLCA5OTkpO1xuICAgIGlmICh3b3JsZCkge1xuICAgICAgd29ybGQuc2V0S2l0ZVR5cGUoc2ltLmtpdGVUeXBlKTtcbiAgICAgIHdvcmxkLmhpZGVDb25mZXR0aSgpO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBpbnB1dCA9IG5ldyBJbnB1dENvbnRyb2xsZXIoe1xuICAgIGNhbnZhcyxcbiAgICBzd2lwZVBhZDogc3dpcGVQYWRFbCxcbiAgICBzd2lwZVRodW1iOiBzd2lwZVRodW1iRWwsXG4gICAgb25SZXNldEtleTogKCkgPT4ge1xuICAgICAgaWYgKHNpbS5zY3JlZW4gPT09ICdwbGF5aW5nJykgcmVzZXRSdW4oKTtcbiAgICB9LFxuICAgIG9uVG91Y2hEZXRlY3RlZDogYXBwbHlUb3VjaFVpTW9kZSxcbiAgfSk7XG5cbiAgaWYgKGlucHV0LmlzVG91Y2hEZXZpY2UpIHtcbiAgICBhcHBseVRvdWNoVWlNb2RlKCk7XG4gIH1cblxuICBjb25zdCBzdGFydEdhbWUgPSAoKSA9PiB7XG4gICAgaWYgKCFyZWFkeSkgcmV0dXJuO1xuICAgIGF1ZGlvLnVubG9ja0FuZFN0YXJ0QmdtKCk7XG4gICAgYXVkaW8ucGxheUNsaWNrKCk7XG4gICAgdGl0bGVPdmVybGF5LmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIGNsZWFyT3ZlcmxheS5jbGFzc0xpc3QucmVtb3ZlKCd2aXNpYmxlJyk7XG4gICAgaHVkRWwuY2xhc3NMaXN0LmFkZCgndmlzaWJsZScpO1xuICAgIHNpbS5yZXNldFJ1bigpO1xuICAgIHNpbS5zY3JlZW4gPSAncGxheWluZyc7XG4gICAgd29ybGQ/LnNldEtpdGVUeXBlKHNpbS5raXRlVHlwZSk7XG4gICAgaW5wdXQucmVzZXRDYW1lcmEoKTtcbiAgICBjdXJyZW50Q2FtZXJhUGl0Y2ggPSAwO1xuICAgIGlucHV0LnNldEdhbWVwbGF5QWN0aXZlKHRydWUpO1xuICAgIHN5bmNJbkdhbWVQaWNrZXJWaXNpYmlsaXR5KCk7XG4gICAgbWluaW1hcD8ucmVzaXplKCk7XG4gICAgdXBkYXRlSHVkKDAsIHRydWUpO1xuICAgIHNob3dCYW5uZXIoJ1x1NTIxRFx1NjYyNVx1MzA2RVx1OThBOFx1MzA2Qlx1NEU1N1x1MzA1Qlx1MzA2Nlx1RkYwMVx1OEQ3MFx1MzA2M1x1MzA2Nlx1OTZFMlx1OTY3OFx1MzAwMVx1MzA3RVx1MzA1Rlx1MzA2Rlx1N0NGOFx1MzA5Mlx1NUYxNVx1MzA0NFx1MzA2Nlx1MzBCOVx1MzBCRlx1MzBGQ1x1MzBDOFx1RkYwMScsIDk5OSk7XG4gIH07XG5cbiAgY29uc3Qgc2V0TXV0ZUljb24gPSAobXV0ZWQ6IGJvb2xlYW4pID0+IHtcbiAgICBtdXRlQnRuLmlubmVySFRNTCA9IG11dGVkXG4gICAgICA/ICc8c3ZnIHdpZHRoPVwiMjBcIiBoZWlnaHQ9XCIyMFwiIHZpZXdCb3g9XCIwIDAgMjQgMjRcIiBmaWxsPVwibm9uZVwiIHN0cm9rZT1cImN1cnJlbnRDb2xvclwiIHN0cm9rZS13aWR0aD1cIjIuMlwiIHN0cm9rZS1saW5lY2FwPVwicm91bmRcIiBzdHJva2UtbGluZWpvaW49XCJyb3VuZFwiPjxwYXRoIGQ9XCJNMTEgNUw2IDlIMnY2aDRsNSA0VjV6XCIvPjxsaW5lIHgxPVwiMjNcIiB5MT1cIjlcIiB4Mj1cIjE3XCIgeTI9XCIxNVwiLz48bGluZSB4MT1cIjE3XCIgeTE9XCI5XCIgeDI9XCIyM1wiIHkyPVwiMTVcIi8+PC9zdmc+J1xuICAgICAgOiAnPHN2ZyB3aWR0aD1cIjIwXCIgaGVpZ2h0PVwiMjBcIiB2aWV3Qm94PVwiMCAwIDI0IDI0XCIgZmlsbD1cIm5vbmVcIiBzdHJva2U9XCJjdXJyZW50Q29sb3JcIiBzdHJva2Utd2lkdGg9XCIyLjJcIiBzdHJva2UtbGluZWNhcD1cInJvdW5kXCIgc3Ryb2tlLWxpbmVqb2luPVwicm91bmRcIj48cGF0aCBkPVwiTTExIDVMNiA5SDJ2Nmg0bDUgNFY1elwiLz48cGF0aCBkPVwiTTE1LjU0IDguNDZhNSA1IDAgMCAxIDAgNy4wN1wiLz48cGF0aCBkPVwiTTE5LjA3IDQuOTNhMTAgMTAgMCAwIDEgMCAxNC4xNFwiLz48L3N2Zz4nO1xuICB9O1xuICBzZXRNdXRlSWNvbihhdWRpby5pc011dGVkKCkpO1xuXG4gIHN0YXJ0QnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgc3RhcnRHYW1lKTtcbiAgcmVwbGF5QnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgcmVzZXRSdW4pO1xuICByZXNldEJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsIHJlc2V0UnVuKTtcbiAgbXV0ZUJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICBzZXRNdXRlSWNvbihhdWRpby50b2dnbGVNdXRlKCkpO1xuICB9KTtcblxuICAvLyBMb2FkIDNEIHdvcmxkICsgYXVkaW8gaW4gcGFyYWxsZWxcbiAgY29uc3QgW2xvYWRlZFdvcmxkXSA9IGF3YWl0IFByb21pc2UuYWxsKFtidWlsZFdvcmxkKHNjZW5lLCByZW5kZXJlciwgaW5wdXQuaXNUb3VjaERldmljZSksIGF1ZGlvLnByZWxvYWQoKV0pO1xuICB3b3JsZCA9IGxvYWRlZFdvcmxkO1xuICB3b3JsZC5zZXRLaXRlVHlwZShzaW0ua2l0ZVR5cGUpO1xuXG4gIC8vIFRhc3RlZnVsIHBvc3QtcHJvY2Vzc2luZzogUmVuZGVyUGFzcyArIGhhbGYtcmVzIHNlbGVjdGl2ZSBVbnJlYWxCbG9vbVBhc3MgKyBBQ0VTIE91dHB1dFBhc3NcbiAgY29uc3QgY29tcG9zZXIgPSBuZXcgRWZmZWN0Q29tcG9zZXIocmVuZGVyZXIpO1xuICBjb21wb3Nlci5zZXRQaXhlbFJhdGlvKE1hdGgubWluKHdpbmRvdy5kZXZpY2VQaXhlbFJhdGlvIHx8IDEsIDEuNSkpO1xuICBjb21wb3Nlci5zZXRTaXplKHdpbmRvdy5pbm5lcldpZHRoLCB3aW5kb3cuaW5uZXJIZWlnaHQpO1xuICBjb21wb3Nlci5hZGRQYXNzKG5ldyBSZW5kZXJQYXNzKHNjZW5lLCBjYW1lcmEpKTtcbiAgY29uc3QgYmxvb21QYXNzID0gbmV3IFVucmVhbEJsb29tUGFzcyhcbiAgICBuZXcgVEhSRUUuVmVjdG9yMihNYXRoLm1heCgxLCBNYXRoLmZsb29yKHdpbmRvdy5pbm5lcldpZHRoIC8gMikpLCBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHdpbmRvdy5pbm5lckhlaWdodCAvIDIpKSksXG4gICAgMC4yNixcbiAgICAwLjQyLFxuICAgIDAuODhcbiAgKTtcbiAgY29tcG9zZXIuYWRkUGFzcyhibG9vbVBhc3MpO1xuICBjb21wb3Nlci5hZGRQYXNzKG5ldyBPdXRwdXRQYXNzKCkpO1xuXG4gIC8vIENhbWVyYSBzbW9vdGhpbmcgJiBoZWxwZXIgdmVjdG9yc1xuICBjb25zdCBjYW1Qb3MgPSBuZXcgVEhSRUUuVmVjdG9yMygwLCA0LjIsIFNUQVJUX1BMQVlFUl9aICsgOC41KTtcbiAgY29uc3QgY2FtVGFyZ2V0ID0gbmV3IFRIUkVFLlZlY3RvcjMoMCwgMy4yLCA0LjApO1xuICBjb25zdCBkZXNpcmVkQ2FtUG9zID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgY29uc3QgZGVzaXJlZFRhcmdldCA9IG5ldyBUSFJFRS5WZWN0b3IzKCk7XG4gIGNvbnN0IGNlbnRlckZvclN0cmVha3MgPSBuZXcgVEhSRUUuVmVjdG9yMygpO1xuXG4gIC8vIFBvc2l0aW9uIGluaXRpYWwgdmlzdWFscyBiZWZvcmUgc2hhZGVyIHdhcm11cFxuICBzeW5jVmlzdWFscyh3b3JsZCwgc2ltLCAwKTtcbiAgYXdhaXQgd2FybXVwU2hhZGVycyh7IHJlbmRlcmVyLCBzY2VuZSwgY2FtZXJhLCBjb21wb3NlciwgdGV4dHVyZXM6IHdvcmxkLnRleHR1cmVzIH0pO1xuXG4gIHJlYWR5ID0gdHJ1ZTtcbiAgc3RhcnRCdG4uZGF0YXNldC5nYXRlID0gJ3JlYWR5JztcbiAgc3RhcnRCdG4udGV4dENvbnRlbnQgPSAnXHUzMDVEXHUzMDg5XHUzMDc4XHU2M0RBXHUzMDUyXHUzMDg4XHUzMDQ2XHVGRjAxJztcblxuICBjb25zdCBvblJlc2l6ZSA9ICgpID0+IHtcbiAgICBjb25zdCB3ID0gd2luZG93LmlubmVyV2lkdGg7XG4gICAgY29uc3QgaCA9IHdpbmRvdy5pbm5lckhlaWdodDtcbiAgICBjb25zdCBkcHIgPSBNYXRoLm1pbih3aW5kb3cuZGV2aWNlUGl4ZWxSYXRpbyB8fCAxLCAxLjUpO1xuICAgIGNhbWVyYS5hc3BlY3QgPSB3IC8gaDtcbiAgICBjYW1lcmEuZm92ID0gdyA8IGggPyA2OCA6IDU2O1xuICAgIGNhbWVyYS51cGRhdGVQcm9qZWN0aW9uTWF0cml4KCk7XG4gICAgcmVuZGVyZXIuc2V0UGl4ZWxSYXRpbyhkcHIpO1xuICAgIHJlbmRlcmVyLnNldFNpemUodywgaCwgZmFsc2UpO1xuICAgIGNvbXBvc2VyLnNldFBpeGVsUmF0aW8oZHByKTtcbiAgICBjb21wb3Nlci5zZXRTaXplKHcsIGgpO1xuICAgIGJsb29tUGFzcy5yZXNvbHV0aW9uLnNldChNYXRoLm1heCgxLCBNYXRoLmZsb29yKHcgLyAyKSksIE1hdGgubWF4KDEsIE1hdGguZmxvb3IoaCAvIDIpKSk7XG4gICAgbWluaW1hcD8ucmVzaXplKCk7XG4gIH07XG4gIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdyZXNpemUnLCBvblJlc2l6ZSk7XG4gIG9uUmVzaXplKCk7XG5cbiAgZG9jdW1lbnQuYWRkRXZlbnRMaXN0ZW5lcigndmlzaWJpbGl0eWNoYW5nZScsICgpID0+IHtcbiAgICBpZiAoZG9jdW1lbnQuaGlkZGVuKSB7XG4gICAgICBwYXVzZWQgPSB0cnVlO1xuICAgICAgYXVkaW8uc3VzcGVuZCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICBwYXVzZWQgPSBmYWxzZTtcbiAgICAgIGF1ZGlvLnJlc3VtZSgpO1xuICAgIH1cbiAgfSk7XG5cbiAgZnVuY3Rpb24gc3luY1Zpc3VhbHModzogV29ybGRIYW5kbGVzLCBzOiBLaXRlU2ltdWxhdGlvbiwgZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIC8vIFBsYXllciByaWdcbiAgICB3LnBsYXllclJpZy5yb290LnBvc2l0aW9uLnNldChzLnBsYXllclBvcy54LCBzLnBsYXllclBvcy55LCBzLnBsYXllclBvcy56KTtcbiAgICB3LnBsYXllclJpZy5yb290LnJvdGF0aW9uLnkgPSBzLnBsYXllckZhY2luZztcblxuICAgIGNvbnN0IG1vdmVNYWcgPSBNYXRoLm1pbigxLCBNYXRoLmh5cG90KHMucGxheWVyVmVsLngsIHMucGxheWVyVmVsLnopIC8gNy41KTtcbiAgICBjb25zdCBzd2luZyA9IE1hdGguc2luKHMud2Fsa0N5Y2xlKSAqIDAuNjUgKiBtb3ZlTWFnO1xuICAgIGlmICh3LnBsYXllclJpZy5sZWdMKSB3LnBsYXllclJpZy5sZWdMLnJvdGF0aW9uLnggPSBzd2luZztcbiAgICBpZiAody5wbGF5ZXJSaWcubGVnUikgdy5wbGF5ZXJSaWcubGVnUi5yb3RhdGlvbi54ID0gLXN3aW5nO1xuICAgIGlmICh3LnBsYXllclJpZy5hcm1MKSB3LnBsYXllclJpZy5hcm1MLnJvdGF0aW9uLnggPSAtc3dpbmcgKiAwLjg7XG4gICAgaWYgKHcucGxheWVyUmlnLmFybVIpIHtcbiAgICAgIHcucGxheWVyUmlnLmFybVIucm90YXRpb24ueCA9IHMucGhhc2UgPT09ICdmbHlpbmcnID8gLTEuMTUgLSBNYXRoLm1pbigwLjY1LCBzLmtpdGVQb3MueSAqIDAuMDA4KSA6IC0wLjY1O1xuICAgIH1cbiAgICBpZiAody5wbGF5ZXJSaWcuaGVhZCkge1xuICAgICAgY29uc3QgbG9va1VwID0gcy5waGFzZSA9PT0gJ2ZseWluZycgPyAtTWF0aC5taW4oMC43NSwgTWF0aC5hdGFuMihzLmtpdGVQb3MueSwgMTgpKSA6IC0wLjE7XG4gICAgICB3LnBsYXllclJpZy5oZWFkLnJvdGF0aW9uLnggPSBsb29rVXA7XG4gICAgfVxuXG4gICAgLy8gSGVscGVyIHJpZ1xuICAgIHcuaGVscGVyUmlnLnJvb3QucG9zaXRpb24uc2V0KHMuaGVscGVyUG9zLngsIHMuaGVscGVyUG9zLnksIHMuaGVscGVyUG9zLnopO1xuICAgIGNvbnN0IGhkeCA9IHMucGxheWVyUG9zLnggLSBzLmhlbHBlclBvcy54O1xuICAgIGNvbnN0IGhkeiA9IHMucGxheWVyUG9zLnogLSBzLmhlbHBlclBvcy56O1xuICAgIHcuaGVscGVyUmlnLnJvb3Qucm90YXRpb24ueSA9IE1hdGguYXRhbjIoaGR4LCBoZHopO1xuXG4gICAgaWYgKHMucGhhc2UgPT09ICdyZWFkeScpIHtcbiAgICAgIGlmICh3LmhlbHBlclJpZy5hcm1MKSB3LmhlbHBlclJpZy5hcm1MLnJvdGF0aW9uLnggPSAtMi4zNTtcbiAgICAgIGlmICh3LmhlbHBlclJpZy5hcm1SKSB3LmhlbHBlclJpZy5hcm1SLnJvdGF0aW9uLnggPSAtMi4zNTtcbiAgICAgIGlmICh3LmhlbHBlclJpZy5oZWFkKSB3LmhlbHBlclJpZy5oZWFkLnJvdGF0aW9uLnggPSAtMC4yNTtcbiAgICAgIHcuaGVscGVyUmlnLnJvb3QucG9zaXRpb24ueSA9IDA7XG4gICAgfSBlbHNlIGlmIChzLmhlbHBlckNoZWVyVGltZSA+IDApIHtcbiAgICAgIGNvbnN0IHdhdmUgPSBNYXRoLnNpbihzLnNpbVRpbWUgKiAxMikgKiAwLjQ1O1xuICAgICAgaWYgKHcuaGVscGVyUmlnLmFybUwpIHcuaGVscGVyUmlnLmFybUwucm90YXRpb24ueCA9IC0yLjQgKyB3YXZlO1xuICAgICAgaWYgKHcuaGVscGVyUmlnLmFybVIpIHcuaGVscGVyUmlnLmFybVIucm90YXRpb24ueCA9IC0yLjQgLSB3YXZlO1xuICAgICAgdy5oZWxwZXJSaWcucm9vdC5wb3NpdGlvbi55ID0gTWF0aC5hYnMoTWF0aC5zaW4ocy5zaW1UaW1lICogOCkpICogMC4zNTtcbiAgICB9IGVsc2Uge1xuICAgICAgaWYgKHcuaGVscGVyUmlnLmFybUwpIHcuaGVscGVyUmlnLmFybUwucm90YXRpb24ueCA9IC0wLjI7XG4gICAgICBpZiAody5oZWxwZXJSaWcuYXJtUikgdy5oZWxwZXJSaWcuYXJtUi5yb3RhdGlvbi54ID0gLTAuMjtcbiAgICAgIGlmICh3LmhlbHBlclJpZy5oZWFkKSB3LmhlbHBlclJpZy5oZWFkLnJvdGF0aW9uLnggPSAtTWF0aC5taW4oMC44LCBzLmtpdGVQb3MueSAqIDAuMDE1KTtcbiAgICAgIHcuaGVscGVyUmlnLnJvb3QucG9zaXRpb24ueSA9IDA7XG4gICAgfVxuXG4gICAgLy8gS2l0ZSB0cmFuc2Zvcm0gKyBHUFUgdGFpbCB1bmlmb3Jtc1xuICAgIHcua2l0ZUdyb3VwLnBvc2l0aW9uLnNldChzLmtpdGVQb3MueCwgcy5raXRlUG9zLnksIHMua2l0ZVBvcy56KTtcbiAgICB3LmtpdGVHcm91cC5yb3RhdGlvbi5vcmRlciA9ICdZWFonO1xuICAgIHcua2l0ZUdyb3VwLnJvdGF0aW9uLnNldChzLmtpdGVQaXRjaCwgcy5raXRlWWF3LCBzLmtpdGVSb2xsKTtcbiAgICB3LnVwZGF0ZUtpdGVUYWlscyhzLnNpbVRpbWUsIHMuY3VycmVudFdpbmRTcGVlZCk7XG5cbiAgICAvLyBEeW5hbWljIGNhdGVuYXJ5IHN0cmluZyBmcm9tIHBsYXllciBzcG9vbCB0byBraXRlXG4gICAgY29uc3Qgc3Bvb2wgPSBzLmdldFNwb29sV29ybGRQb3MoKTtcbiAgICBjb25zdCBwb3NBdHRyID0gdy5raXRlTGluZS5nZW9tZXRyeS5hdHRyaWJ1dGVzLnBvc2l0aW9uIGFzIFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZTtcbiAgICBjb25zdCBzYWdBbW91bnQgPSBNYXRoLm1heCgwLjE1LCAoMS4wIC0gcy50ZW5zaW9uKSAqIE1hdGgubWluKDguMCwgcy5zdHJpbmdMZW5ndGggKiAwLjE0KSk7XG4gICAgY29uc3QgY291bnQgPSBwb3NBdHRyLmNvdW50O1xuICAgIGNvbnN0IGludkNvdW50ID0gMSAvIChjb3VudCAtIDEpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgY291bnQ7IGkrKykge1xuICAgICAgY29uc3QgdCA9IGkgKiBpbnZDb3VudDtcbiAgICAgIGNvbnN0IHggPSBzcG9vbC54ICsgKHMua2l0ZVBvcy54IC0gc3Bvb2wueCkgKiB0O1xuICAgICAgY29uc3QgeiA9IHNwb29sLnogKyAocy5raXRlUG9zLnogLSBzcG9vbC56KSAqIHQ7XG4gICAgICBjb25zdCBsaW5lYXJZID0gc3Bvb2wueSArIChzLmtpdGVQb3MueSAtIHNwb29sLnkpICogdDtcbiAgICAgIGNvbnN0IHNhZyA9IE1hdGguc2luKHQgKiBNYXRoLlBJKSAqIHNhZ0Ftb3VudDtcbiAgICAgIHBvc0F0dHIuc2V0WFlaKGksIHgsIE1hdGgubWF4KDAuMDgsIGxpbmVhclkgLSBzYWcpLCB6KTtcbiAgICB9XG4gICAgcG9zQXR0ci5uZWVkc1VwZGF0ZSA9IHRydWU7XG5cbiAgICAvLyBXaW5kc29jayBsaXZlIGRpcmVjdGlvbiAmIGZsdXR0ZXJcbiAgICBpZiAody53aW5kc29ja1Bpdm90KSB7XG4gICAgICB3LndpbmRzb2NrUGl2b3Qucm90YXRpb24ueSA9IC1zLndpbmRBbmdsZSArIE1hdGguc2luKHMuc2ltVGltZSAqIDcuNSkgKiAwLjA4O1xuICAgICAgY29uc3QgZHJvb3AgPSBNYXRoLm1heCgtMC41NSwgLTAuNDUgKyAocy5jdXJyZW50V2luZFNwZWVkIC8gMTYpICogMC40Mik7XG4gICAgICB3LndpbmRzb2NrUGl2b3Qucm90YXRpb24ueiA9IGRyb29wICsgTWF0aC5zaW4ocy5zaW1UaW1lICogMTAuNSkgKiAwLjA1O1xuICAgIH1cblxuICAgIC8vIFNjaG9vbHlhcmQgZmxhZ3Mgd2luZCBkaXJlY3Rpb24gJiBmbHV0dGVyXG4gICAgdy51cGRhdGVGbGFncyhzLnNpbVRpbWUsIHMud2luZEFuZ2xlLCBzLmN1cnJlbnRXaW5kU3BlZWQpO1xuXG4gICAgLy8gVXBkYXRlIHNoYWRvdyBmcnVzdHVtIG9ubHkgd2hlbiBwbGF5ZXIgbW92ZXMgbWVhbmluZ2Z1bGx5IChyZWR1Y2VzIHNoYWRvdyBzaGltbWVyICYgbWF0cml4IHdvcmspXG4gICAgaWYgKFxuICAgICAgTnVtYmVyLmlzTmFOKGxhc3RTaGFkb3dYKSB8fFxuICAgICAgTWF0aC5hYnMocy5wbGF5ZXJQb3MueCAtIGxhc3RTaGFkb3dYKSA+IDAuNSB8fFxuICAgICAgTWF0aC5hYnMocy5wbGF5ZXJQb3MueiAtIGxhc3RTaGFkb3daKSA+IDAuNVxuICAgICkge1xuICAgICAgbGFzdFNoYWRvd1ggPSBzLnBsYXllclBvcy54O1xuICAgICAgbGFzdFNoYWRvd1ogPSBzLnBsYXllclBvcy56O1xuICAgICAgdy5zdW5MaWdodC5wb3NpdGlvbi5zZXQobGFzdFNoYWRvd1ggKyA0MiwgNDgsIGxhc3RTaGFkb3daICsgMjgpO1xuICAgICAgdy5zdW5MaWdodC50YXJnZXQucG9zaXRpb24uc2V0KGxhc3RTaGFkb3dYLCAwLCBsYXN0U2hhZG93Wik7XG4gICAgICB3LnN1bkxpZ2h0LnRhcmdldC51cGRhdGVNYXRyaXhXb3JsZCgpO1xuICAgIH1cblxuICAgIC8vIENsb3VkcyAoR1BVIHVuaWZvcm0pLCB3aW5kIHN0cmVha3MsIHRoZXJtYWxzLCBnb2FsIGJlYWNvbiwgY29uZmV0dGlcbiAgICBjZW50ZXJGb3JTdHJlYWtzLnNldChcbiAgICAgIChzLnBsYXllclBvcy54ICsgcy5raXRlUG9zLngpICogMC41LFxuICAgICAgTWF0aC5tYXgoMTAsIHMua2l0ZVBvcy55ICogMC42NSksXG4gICAgICAocy5wbGF5ZXJQb3MueiArIHMua2l0ZVBvcy56KSAqIDAuNVxuICAgICk7XG4gICAgdy51cGRhdGVXaW5kU3RyZWFrcyhkdCwgcy53aW5kQW5nbGUsIHMuY3VycmVudFdpbmRTcGVlZCwgY2VudGVyRm9yU3RyZWFrcyk7XG4gICAgdy51cGRhdGVDbG91ZHMoZHQsIHMud2luZEFuZ2xlLCBzLmN1cnJlbnRXaW5kU3BlZWQpO1xuICAgIHcudXBkYXRlVGhlcm1hbHMocy50aGVybWFscywgcy5zaW1UaW1lKTtcbiAgICB3LmdvYWxCZWFjb24ucm90YXRpb24ueSA9IHMuc2ltVGltZSAqIDAuMjU7XG4gICAgdy51cGRhdGVDb25mZXR0aShkdCk7XG4gIH1cblxuICBmdW5jdGlvbiB1cGRhdGVDYW1lcmEoZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGlmIChzaW0uc2NyZWVuID09PSAndGl0bGUnKSB7XG4gICAgICBjb25zdCBhID0gTWF0aC5zaW4oc2ltLnNpbVRpbWUgKiAwLjI4KSAqIDAuMjY7XG4gICAgICBkZXNpcmVkQ2FtUG9zLnNldChNYXRoLnNpbihhKSAqIDExLjUsIDQuMCwgU1RBUlRfUExBWUVSX1ogKyBNYXRoLmNvcyhhKSAqIDkuNSk7XG4gICAgICBkZXNpcmVkVGFyZ2V0LnNldCgwLCAzLjQsIDQuMCk7XG4gICAgfSBlbHNlIGlmIChzaW0ucGhhc2UgPT09ICdjbGVhcmVkJykge1xuICAgICAgY29uc3QgYSA9IHNpbS5zaW1UaW1lICogMC40NTtcbiAgICAgIGRlc2lyZWRDYW1Qb3Muc2V0KFxuICAgICAgICBzaW0ua2l0ZVBvcy54ICsgTWF0aC5zaW4oYSkgKiAxMC41LFxuICAgICAgICBzaW0ua2l0ZVBvcy55ICsgMi4yLFxuICAgICAgICBzaW0ua2l0ZVBvcy56ICsgTWF0aC5jb3MoYSkgKiAxMC41XG4gICAgICApO1xuICAgICAgZGVzaXJlZFRhcmdldC5zZXQoc2ltLmtpdGVQb3MueCwgc2ltLmtpdGVQb3MueSAtIDAuNSwgc2ltLmtpdGVQb3Mueik7XG4gICAgfSBlbHNlIHtcbiAgICAgIGNvbnN0IHRvS2l0ZVggPSBzaW0ua2l0ZVBvcy54IC0gc2ltLnBsYXllclBvcy54O1xuICAgICAgY29uc3QgdG9LaXRlWiA9IHNpbS5raXRlUG9zLnogLSBzaW0ucGxheWVyUG9zLno7XG4gICAgICBjb25zdCBhdXRvWWF3ID0gTWF0aC5hdGFuMigtdG9LaXRlWCwgLXRvS2l0ZVopO1xuICAgICAgY29uc3QgdGFyZ2V0WWF3ID0gYXV0b1lhdyArIGlucHV0LmdldENhbWVyYVlhd09mZnNldCgpO1xuICAgICAgbGV0IGR5ID0gdGFyZ2V0WWF3IC0gY3VycmVudENhbWVyYVlhdztcbiAgICAgIHdoaWxlIChkeSA+IE1hdGguUEkpIGR5IC09IE1hdGguUEkgKiAyO1xuICAgICAgd2hpbGUgKGR5IDwgLU1hdGguUEkpIGR5ICs9IE1hdGguUEkgKiAyO1xuICAgICAgY3VycmVudENhbWVyYVlhdyArPSBkeSAqIE1hdGgubWluKDEsIDUuMCAqIGR0KTtcblxuICAgICAgY29uc3QgdGFyZ2V0UGl0Y2ggPSBpbnB1dC5nZXRDYW1lcmFQaXRjaE9mZnNldCgpO1xuICAgICAgY3VycmVudENhbWVyYVBpdGNoICs9ICh0YXJnZXRQaXRjaCAtIGN1cnJlbnRDYW1lcmFQaXRjaCkgKiBNYXRoLm1pbigxLCA2LjUgKiBkdCk7XG5cbiAgICAgIGNvbnN0IGFsdFJhdGlvID0gTWF0aC5taW4oMSwgc2ltLmtpdGVQb3MueSAvIEdPQUxfQUxUSVRVREUpO1xuICAgICAgY29uc3QgY2FtQmFjayA9ICg5LjUgKyBhbHRSYXRpbyAqIDcuMCkgKiBNYXRoLmNvcyhjdXJyZW50Q2FtZXJhUGl0Y2ggKiAwLjQ1KTtcbiAgICAgIGNvbnN0IGNhbUhlaWdodCA9IE1hdGgubWF4KDEuMjUsIDMuNiAtIGFsdFJhdGlvICogMS4xIC0gTWF0aC5zaW4oY3VycmVudENhbWVyYVBpdGNoKSAqIDMuNik7XG5cbiAgICAgIGRlc2lyZWRDYW1Qb3Muc2V0KFxuICAgICAgICBzaW0ucGxheWVyUG9zLnggKyBNYXRoLnNpbihjdXJyZW50Q2FtZXJhWWF3KSAqIGNhbUJhY2ssXG4gICAgICAgIGNhbUhlaWdodCxcbiAgICAgICAgc2ltLnBsYXllclBvcy56ICsgTWF0aC5jb3MoY3VycmVudENhbWVyYVlhdykgKiBjYW1CYWNrXG4gICAgICApO1xuXG4gICAgICBjb25zdCBraXRlV2VpZ2h0ID0gc2ltLnBoYXNlID09PSAncmVhZHknID8gMC41NSA6IDAuNDIgKyBhbHRSYXRpbyAqIDAuMjY7XG4gICAgICBjb25zdCBiYXNlTG9va1kgPSBNYXRoLm1pbihzaW0ua2l0ZVBvcy55ICogMC43MiArIDEuOCwgMS41ICsgc2ltLmtpdGVQb3MueSAqIDAuNjUpO1xuICAgICAgY29uc3QgcGl0Y2hMb29rWSA9IE1hdGguc2luKGN1cnJlbnRDYW1lcmFQaXRjaCkgKiAxNC4wO1xuICAgICAgZGVzaXJlZFRhcmdldC5zZXQoXG4gICAgICAgIHNpbS5wbGF5ZXJQb3MueCArIHRvS2l0ZVggKiBraXRlV2VpZ2h0LFxuICAgICAgICBNYXRoLm1heCgxLjIsIGJhc2VMb29rWSArIHBpdGNoTG9va1kpLFxuICAgICAgICBzaW0ucGxheWVyUG9zLnogKyB0b0tpdGVaICoga2l0ZVdlaWdodFxuICAgICAgKTtcbiAgICB9XG5cbiAgICBjb25zdCBsZXJwID0gTWF0aC5taW4oMSwgNy4wICogZHQpO1xuICAgIGNhbVBvcy5sZXJwKGRlc2lyZWRDYW1Qb3MsIGxlcnApO1xuICAgIGNhbVRhcmdldC5sZXJwKGRlc2lyZWRUYXJnZXQsIGxlcnApO1xuICAgIGNhbWVyYS5wb3NpdGlvbi5jb3B5KGNhbVBvcyk7XG4gICAgY2FtZXJhLmxvb2tBdChjYW1UYXJnZXQpO1xuICB9XG5cbiAgLy8gRGlydHktY2hlY2tlZCwgemVyby1hbGxvY2F0aW9uIEhVRCB1cGRhdGVyXG4gIGxldCBodWRBY2N1bSA9IDA7XG4gIGxldCBsYXN0QWx0U3RyID0gJyc7XG4gIGxldCBsYXN0QWx0UGN0ID0gLTE7XG4gIGxldCBsYXN0V2luZFN0ciA9ICcnO1xuICBsZXQgbGFzdFdpbmREZWcgPSBOdW1iZXIuTmFOO1xuICBsZXQgbGFzdFN0cmluZ1N0ciA9ICcnO1xuICBsZXQgbGFzdFRlbnNpb25QY3QgPSAtMTtcbiAgbGV0IGxhc3RUaW1lU3RyID0gJyc7XG5cbiAgZnVuY3Rpb24gdXBkYXRlSHVkKGR0OiBudW1iZXIsIGZvcmNlID0gZmFsc2UpOiB2b2lkIHtcbiAgICBpZiAoYmFubmVyVGltZXIgPiAwICYmIGJhbm5lclRpbWVyIDwgNTAwKSB7XG4gICAgICBiYW5uZXJUaW1lciAtPSBkdDtcbiAgICAgIGlmIChiYW5uZXJUaW1lciA8PSAwKSB7XG4gICAgICAgIHN0YXR1c0Jhbm5lci5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBodWRBY2N1bSArPSBkdDtcbiAgICBpZiAoIWZvcmNlICYmIGh1ZEFjY3VtIDwgMC4wNjUpIHJldHVybjsgLy8gfjE1SHogRE9NIHVwZGF0ZXMgYXZvaWRzIGxheW91dCB0aHJhc2hpbmdcbiAgICBodWRBY2N1bSA9IDA7XG5cbiAgICBjb25zdCBhbHQgPSBNYXRoLm1heCgwLCBzaW0ua2l0ZVBvcy55KTtcbiAgICBjb25zdCBhbHRTdHIgPSBgJHthbHQudG9GaXhlZCgxKX0gbWA7XG4gICAgaWYgKGFsdFN0ciAhPT0gbGFzdEFsdFN0cikge1xuICAgICAgbGFzdEFsdFN0ciA9IGFsdFN0cjtcbiAgICAgIGh1ZEFsdC50ZXh0Q29udGVudCA9IGFsdFN0cjtcbiAgICB9XG5cbiAgICBjb25zdCBwY3QgPSBNYXRoLm1pbigxMDAsIE1hdGgucm91bmQoKGFsdCAvIEdPQUxfQUxUSVRVREUpICogMjAwKSAqIDAuNSk7XG4gICAgaWYgKHBjdCAhPT0gbGFzdEFsdFBjdCkge1xuICAgICAgbGFzdEFsdFBjdCA9IHBjdDtcbiAgICAgIGh1ZEFsdEZpbGwuc3R5bGUud2lkdGggPSBgJHtwY3R9JWA7XG4gICAgfVxuXG4gICAgY29uc3Qgd2luZFN0ciA9IGAke3NpbS5jdXJyZW50V2luZFNwZWVkLnRvRml4ZWQoMSl9IG0vc2A7XG4gICAgaWYgKHdpbmRTdHIgIT09IGxhc3RXaW5kU3RyKSB7XG4gICAgICBsYXN0V2luZFN0ciA9IHdpbmRTdHI7XG4gICAgICBodWRXaW5kLnRleHRDb250ZW50ID0gd2luZFN0cjtcbiAgICB9XG5cbiAgICBjb25zdCByZWxXaW5kRGVnID0gTWF0aC5yb3VuZCgoKHNpbS53aW5kQW5nbGUgKyBNYXRoLlBJICogMC41IC0gY3VycmVudENhbWVyYVlhdykgKiAxODApIC8gTWF0aC5QSSk7XG4gICAgaWYgKHJlbFdpbmREZWcgIT09IGxhc3RXaW5kRGVnKSB7XG4gICAgICBsYXN0V2luZERlZyA9IHJlbFdpbmREZWc7XG4gICAgICB3aW5kQXJyb3cuc3R5bGUudHJhbnNmb3JtID0gYHJvdGF0ZSgke3JlbFdpbmREZWd9ZGVnKWA7XG4gICAgfVxuXG4gICAgY29uc3Qgc3RyTGVuID0gYCR7c2ltLnN0cmluZ0xlbmd0aC50b0ZpeGVkKDEpfSBtYDtcbiAgICBpZiAoc3RyTGVuICE9PSBsYXN0U3RyaW5nU3RyKSB7XG4gICAgICBsYXN0U3RyaW5nU3RyID0gc3RyTGVuO1xuICAgICAgaHVkU3RyaW5nLnRleHRDb250ZW50ID0gc3RyTGVuO1xuICAgIH1cblxuICAgIGNvbnN0IHRlblBjdCA9IE1hdGgucm91bmQoc2ltLnRlbnNpb24gKiAxMDApO1xuICAgIGlmICh0ZW5QY3QgIT09IGxhc3RUZW5zaW9uUGN0KSB7XG4gICAgICBsYXN0VGVuc2lvblBjdCA9IHRlblBjdDtcbiAgICAgIGh1ZFRlbnNpb24uc3R5bGUud2lkdGggPSBgJHt0ZW5QY3R9JWA7XG4gICAgfVxuXG4gICAgY29uc3QgdFN0ciA9IGZvcm1hdFRpbWUoc2ltLmZsaWdodFRpbWUpO1xuICAgIGlmICh0U3RyICE9PSBsYXN0VGltZVN0cikge1xuICAgICAgbGFzdFRpbWVTdHIgPSB0U3RyO1xuICAgICAgaHVkVGltZS50ZXh0Q29udGVudCA9IHRTdHI7XG4gICAgfVxuXG4gICAgaWYgKG1pbmltYXAgJiYgc2ltLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB7XG4gICAgICBtaW5pbWFwLnJlbmRlcih7XG4gICAgICAgIHBsYXllclBvczogc2ltLnBsYXllclBvcyxcbiAgICAgICAgcGxheWVyRmFjaW5nOiBzaW0ucGxheWVyRmFjaW5nLFxuICAgICAgICBjYW1lcmFZYXc6IGN1cnJlbnRDYW1lcmFZYXcsXG4gICAgICAgIGtpdGVQb3M6IHNpbS5raXRlUG9zLFxuICAgICAgICBraXRlQ29sb3I6IEtJVEVfU1BFQ1Nbc2ltLmtpdGVUeXBlXS5hY2NlbnRDb2xvcixcbiAgICAgICAgd2luZEFuZ2xlOiBzaW0ud2luZEFuZ2xlLFxuICAgICAgICB3aW5kU3BlZWQ6IHNpbS5jdXJyZW50V2luZFNwZWVkLFxuICAgICAgICBzaW1UaW1lOiBzaW0uc2ltVGltZSxcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuXG4gIC8vIEV4cG9zZSBkZXRlcm1pbmlzdGljIHdpbmRvdy5nYW1lIGhhbmRsZSBmb3IgcGxheXRlc3RpbmcgJiBkZWJ1Z2dpbmdcbiAgY29uc3QgbmV1dHJhbElucHV0ID0geyBtb3ZlWDogMCwgbW92ZVo6IDAsIHJlZWxJbjogMCwgcmVlbE91dDogMCwgbGF1bmNoUHJlc3NlZDogZmFsc2UgfTtcbiAgY29uc3QgaGFuZGxlID0ge1xuICAgIGdldCBzdGF0ZSgpIHtcbiAgICAgIHJldHVybiBzaW0uZ2V0U25hcHNob3QoKTtcbiAgICB9LFxuICAgIHNpbShzZWNvbmRzOiBudW1iZXIpIHtcbiAgICAgIGNvbnN0IHN0ZXBzID0gTWF0aC5tYXgoMSwgTWF0aC5yb3VuZChzZWNvbmRzICogNjApKTtcbiAgICAgIGNvbnN0IHN0ZXBEdCA9IHNlY29uZHMgLyBzdGVwcztcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3RlcHM7IGkrKykge1xuICAgICAgICBzaW0uc3RlcChzdGVwRHQsIG5ldXRyYWxJbnB1dCwgY3VycmVudENhbWVyYVlhdyk7XG4gICAgICB9XG4gICAgICBpZiAod29ybGQpIHtcbiAgICAgICAgc3luY1Zpc3VhbHMod29ybGQsIHNpbSwgc3RlcER0KTtcbiAgICAgICAgdXBkYXRlQ2FtZXJhKHN0ZXBEdCk7XG4gICAgICAgIHVwZGF0ZUh1ZChzdGVwRHQsIHRydWUpO1xuICAgICAgICBjb21wb3Nlci5yZW5kZXIoKTtcbiAgICAgIH1cbiAgICB9LFxuICAgIHBhdXNlKCkge1xuICAgICAgcGF1c2VkID0gdHJ1ZTtcbiAgICB9LFxuICAgIHJlc3VtZSgpIHtcbiAgICAgIHBhdXNlZCA9IGZhbHNlO1xuICAgIH0sXG4gICAgc3RhcnRHYW1lLFxuICAgIHJlc2V0UnVuLFxuICAgIGxhdW5jaEtpdGUoKSB7XG4gICAgICBzaW0ubGF1bmNoS2l0ZSgpO1xuICAgIH0sXG4gICAgc2VsZWN0S2l0ZShpZDogS2l0ZUlkKSB7XG4gICAgICBzZWxlY3RLaXRlKGlkLCBmYWxzZSk7XG4gICAgICBpZiAod29ybGQpIHtcbiAgICAgICAgc3luY1Zpc3VhbHMod29ybGQsIHNpbSwgMC4wMTYpO1xuICAgICAgICB1cGRhdGVIdWQoMC4wMTYsIHRydWUpO1xuICAgICAgICBjb21wb3Nlci5yZW5kZXIoKTtcbiAgICAgIH1cbiAgICB9LFxuICAgIHNldEtpdGVBbHRpdHVkZSh5OiBudW1iZXIpIHtcbiAgICAgIGlmIChzaW0ucGhhc2UgPT09ICdyZWFkeScpIHNpbS5sYXVuY2hLaXRlKCk7XG4gICAgICBzaW0ua2l0ZVBvcy55ID0geTtcbiAgICAgIHNpbS5zdHJpbmdMZW5ndGggPSBNYXRoLm1heChzaW0uc3RyaW5nTGVuZ3RoLCB5ICsgMTQpO1xuICAgICAgaWYgKHdvcmxkKSB7XG4gICAgICAgIHN5bmNWaXN1YWxzKHdvcmxkLCBzaW0sIDAuMDE2KTtcbiAgICAgICAgdXBkYXRlQ2FtZXJhKDAuMDE2KTtcbiAgICAgICAgdXBkYXRlSHVkKDAuMDE2LCB0cnVlKTtcbiAgICAgICAgY29tcG9zZXIucmVuZGVyKCk7XG4gICAgICB9XG4gICAgfSxcbiAgfTtcbiAgd2luZG93LmdhbWUgPSBoYW5kbGU7XG5cbiAgLy8gTWFpbiBhbmltYXRpb24gbG9vcCB3aXRoIFRIUkVFLlRpbWVyXG4gIGNvbnN0IHRpbWVyID0gbmV3IFRIUkVFLlRpbWVyKCk7XG4gIGxldCBhY2N1bSA9IDA7XG4gIGNvbnN0IEZJWEVEX0RUID0gMSAvIDYwO1xuXG4gIGZ1bmN0aW9uIHRpY2sodGltZTogbnVtYmVyKSB7XG4gICAgcmVxdWVzdEFuaW1hdGlvbkZyYW1lKHRpY2spO1xuICAgIHRpbWVyLnVwZGF0ZSh0aW1lKTtcbiAgICBjb25zdCByYXdEdCA9IE1hdGgubWluKDAuMDUsIHRpbWVyLmdldERlbHRhKCkpO1xuICAgIGlmIChwYXVzZWQgfHwgIXdvcmxkKSByZXR1cm47XG5cbiAgICBhY2N1bSArPSByYXdEdDtcbiAgICB3aGlsZSAoYWNjdW0gPj0gRklYRURfRFQpIHtcbiAgICAgIGNvbnN0IHNhbXBsZWQgPSBpbnB1dC5zYW1wbGUoRklYRURfRFQpO1xuICAgICAgc2ltLnN0ZXAoRklYRURfRFQsIHNhbXBsZWQsIGN1cnJlbnRDYW1lcmFZYXcpO1xuICAgICAgYWNjdW0gLT0gRklYRURfRFQ7XG4gICAgfVxuXG4gICAgc3luY1Zpc3VhbHMod29ybGQsIHNpbSwgcmF3RHQpO1xuICAgIHVwZGF0ZUNhbWVyYShyYXdEdCk7XG4gICAgdXBkYXRlSHVkKHJhd0R0KTtcbiAgICBhdWRpby51cGRhdGVXaW5kQW1iaWVuY2Uoc2ltLmN1cnJlbnRXaW5kU3BlZWQsIHNpbS5raXRlUG9zLnksIHNpbS5zY3JlZW4gPT09ICdwbGF5aW5nJyk7XG4gICAgY29tcG9zZXIucmVuZGVyKCk7XG4gIH1cblxuICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUodGljayk7XG59XG5cbmJvb3RzdHJhcCgpLmNhdGNoKChlcnIpID0+IHtcbiAgY29uc29sZS5lcnJvcignRmFpbGVkIHRvIGJvb3RzdHJhcCBnYW1lOicsIGVycik7XG59KTtcbiIsICIvKipcbiAqIEBmaWxlb3ZlcnZpZXcgUGxhdGZvcm0gc3RvcmFnZSwgYXV0by1zYXZlLCBhbmQgdG91Y2gtZ2FtZXBhZCBoZWxwZXJzIGZvclxuICogUGlsbG93Zm9ydCBXZWIgZ2FtZXMuXG4gKlxuICogV3JhcHMgYHdpbmRvdy5waWxsb3dmb3J0Py5zdG9yYWdlYCAod2l0aCBhIHNhZmUgYGxvY2FsU3RvcmFnZWAgZmFsbGJhY2sgZm9yXG4gKiBsb2NhbCBwbGF5dGVzdHMgYW5kIHN0YW5kYWxvbmUgcHJldmlld3MpIGFuZCBgd2luZG93LnBpbGxvd2ZvcnQ/LmdhbWVwYWRgXG4gKiBzbyBnYW1lcyBkbyBub3QgbmVlZCB0byByZS1pbXBsZW1lbnQgcGVyc2lzdGVuY2UgcGx1bWJpbmcgb3IgcmVhZCBTREsgYC5kLnRzYFxuICogZmlsZXMgb24gZXZlcnkgYnVpbGQuXG4gKi9cblxuLyoqIEEgdG91Y2gtZ2FtZXBhZCBidXR0b24gc3BlYyBtYXRjaGluZyBgcGlsbG93Zm9ydC9nYW1lcGFkLmQudHNgLiAqL1xuZXhwb3J0IHR5cGUgR2FtZXBhZEJ1dHRvbiA9IHRydWUgfCBzdHJpbmcgfCB7bGFiZWw6IHN0cmluZzsga2V5OiBzdHJpbmd9O1xuXG4vKiogVG91Y2gtZ2FtZXBhZCBjb250cm9sIGxheW91dCBtYXRjaGluZyBgcGlsbG93Zm9ydC9nYW1lcGFkLmQudHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYW1lcGFkQ29udHJvbHMge1xuICBkcGFkPzogdHJ1ZSB8ICdhcnJvd3MnIHwgJ3dhc2QnO1xuICBhPzogR2FtZXBhZEJ1dHRvbjtcbiAgYj86IEdhbWVwYWRCdXR0b247XG4gIHg/OiBHYW1lcGFkQnV0dG9uO1xuICB5PzogR2FtZXBhZEJ1dHRvbjtcbiAgbG9vaz86IChkeDogbnVtYmVyLCBkeTogbnVtYmVyKSA9PiB2b2lkO1xuICB6b29tPzogdHJ1ZTtcbn1cblxuLyoqIE9wdGlvbnMgZm9yIHJlZ2lzdGVyQXV0b1NhdmUoKSwgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvc3RvcmFnZS5kLnRzYC4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXV0b1NhdmVPcHRpb25zIHtcbiAgLyoqIFBlcmlvZGljIHNhdmUgaW50ZXJ2YWwgaW4gbXMgKGRlZmF1bHQgMTAwMDAsIG1pbiAxMDAwOyAwIGRpc2FibGVzKS4gKi9cbiAgaW50ZXJ2YWxNcz86IG51bWJlcjtcbiAgLyoqIFdoZW4gc2V0LCBwZXJzaXN0cyB0aGUgY2FsbGJhY2sncyByZXR1cm4gdmFsdWUgdW5kZXIgdGhpcyBzaW5nbGUga2V5LiAqL1xuICBrZXk/OiBzdHJpbmc7XG59XG5cbi8qKiBDYWxsYmFjayBwYXNzZWQgdG8gcmVnaXN0ZXJBdXRvU2F2ZSgpLiAqL1xuZXhwb3J0IHR5cGUgQXV0b1NhdmVDYWxsYmFjayA9IChcbiAgcmVhc29uOiBzdHJpbmcsXG4pID0+XG4gIHwgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgfCB1bmtub3duXG4gIHwgdm9pZFxuICB8IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCB1bmtub3duIHwgdm9pZD47XG5cbmludGVyZmFjZSBQaWxsb3dmb3J0U3RvcmFnZSB7XG4gIGdldDxUID0gdW5rbm93bj4oa2V5OiBzdHJpbmcsIGRlZmF1bHRWYWx1ZT86IFQpOiBQcm9taXNlPFQgfCBudWxsPjtcbiAgc2V0PFQ+KGtleTogc3RyaW5nLCB2YWx1ZTogVCk6IFByb21pc2U8VD47XG4gIGRlbGV0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8dm9pZD47XG4gIG9uQXV0b1NhdmUoY2FsbGJhY2s6IEF1dG9TYXZlQ2FsbGJhY2ssIG9wdGlvbnM/OiBBdXRvU2F2ZU9wdGlvbnMpOiAoKSA9PiB2b2lkO1xufVxuXG5pbnRlcmZhY2UgUGlsbG93Zm9ydEdsb2JhbCB7XG4gIHN0b3JhZ2U/OiBQaWxsb3dmb3J0U3RvcmFnZTtcbiAgZ2FtZXBhZD86IHtcbiAgICBzZXRDb250cm9scyhjb250cm9sczogR2FtZXBhZENvbnRyb2xzIHwgbnVsbCk6IHZvaWQ7XG4gIH07XG59XG5cbi8qKlxuICogTWF4IHRpbWUgKG1zKSB0byB3YWl0IGZvciB0aGUgcGFyZW50LWZyYW1lIHN0b3JhZ2UgYnJpZGdlIGJlZm9yZSBmYWxsaW5nIGJhY2tcbiAqIHRvIGBsb2NhbFN0b3JhZ2VgLiBQcmV2ZW50cyAxNXMgZnJlZXplcyB3aGVuIGEgZ2FtZSBpcyBlbWJlZGRlZCBpbiBhbiBpZnJhbWVcbiAqIHdpdGhvdXQgUGlsbG93Zm9ydCdzIHN0b3JhZ2UgaG9zdCAoZS5nLiBaaXBsaW5lIFN4UyBvciBDcm93ZFBpeCkuXG4gKi9cbmNvbnN0IEhPU1RfU1RPUkFHRV9USU1FT1VUX01TID0gMjAwMDtcblxuLyoqIFN0b3JhZ2UgaW5zdGFuY2VzIHRoYXQgdGltZWQgb3V0IHdpdGggbm8gaG9zdCByZXNwb25kZXIgKGNpcmN1aXQgYnJlYWtlcikuICovXG5jb25zdCB0aW1lZE91dFN0b3JhZ2VzID0gbmV3IFdlYWtTZXQ8UGlsbG93Zm9ydFN0b3JhZ2U+KCk7XG5cbmZ1bmN0aW9uIGdldFBpbGxvd2ZvcnQoKTogUGlsbG93Zm9ydEdsb2JhbCB8IHVuZGVmaW5lZCB7XG4gIHJldHVybiAoZ2xvYmFsVGhpcyBhcyB7cGlsbG93Zm9ydD86IFBpbGxvd2ZvcnRHbG9iYWx9KS5waWxsb3dmb3J0O1xufVxuXG5mdW5jdGlvbiBjYWxsSG9zdFN0b3JhZ2U8VD4oXG4gIHN0b3JhZ2U6IFBpbGxvd2ZvcnRTdG9yYWdlLFxuICBmbjogKCkgPT4gUHJvbWlzZTxUPixcbik6IFByb21pc2U8VD4ge1xuICBpZiAodGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICByZXR1cm4gUHJvbWlzZS5yZWplY3QobmV3IEVycm9yKCdIb3N0IHN0b3JhZ2UgdGltZWQgb3V0JykpO1xuICB9XG4gIHJldHVybiBuZXcgUHJvbWlzZTxUPigocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgbGV0IHNldHRsZWQgPSBmYWxzZTtcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgaWYgKHNldHRsZWQpIHJldHVybjtcbiAgICAgIHNldHRsZWQgPSB0cnVlO1xuICAgICAgdGltZWRPdXRTdG9yYWdlcy5hZGQoc3RvcmFnZSk7XG4gICAgICBjb25zb2xlLndhcm4oXG4gICAgICAgICdbd2ViLWtpdF0gaG9zdCBzdG9yYWdlIHRpbWVkIG91dDsgZmFsbGluZyBiYWNrIHRvIGxvY2FsU3RvcmFnZSBmb3IgdGhpcyBzZXNzaW9uLicsXG4gICAgICApO1xuICAgICAgcmVqZWN0KG5ldyBFcnJvcignSG9zdCBzdG9yYWdlIHRpbWVkIG91dCcpKTtcbiAgICB9LCBIT1NUX1NUT1JBR0VfVElNRU9VVF9NUyk7XG5cbiAgICBQcm9taXNlLnJlc29sdmUoKVxuICAgICAgLnRoZW4oZm4pXG4gICAgICAudGhlbihcbiAgICAgICAgKHZhbHVlKSA9PiB7XG4gICAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgICAgICAgICBpZiAoIXNldHRsZWQpIHtcbiAgICAgICAgICAgIHNldHRsZWQgPSB0cnVlO1xuICAgICAgICAgICAgcmVzb2x2ZSh2YWx1ZSk7XG4gICAgICAgICAgfVxuICAgICAgICB9LFxuICAgICAgICAoZXJyKSA9PiB7XG4gICAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgICAgICAgICBpZiAoIXNldHRsZWQpIHtcbiAgICAgICAgICAgIHNldHRsZWQgPSB0cnVlO1xuICAgICAgICAgICAgcmVqZWN0KGVycik7XG4gICAgICAgICAgfVxuICAgICAgICB9LFxuICAgICAgKTtcbiAgfSk7XG59XG5cbmZ1bmN0aW9uIHJlYWRMb2NhbFN0b3JhZ2U8VD4oa2V5OiBzdHJpbmcsIGRlZmF1bHRWYWx1ZTogVCk6IFQge1xuICB0cnkge1xuICAgIGNvbnN0IHJhdyA9IGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5nZXRJdGVtKGtleSk7XG4gICAgaWYgKHJhdyA9PT0gbnVsbCB8fCByYXcgPT09IHVuZGVmaW5lZCkgcmV0dXJuIGRlZmF1bHRWYWx1ZTtcbiAgICByZXR1cm4gSlNPTi5wYXJzZShyYXcpIGFzIFQ7XG4gIH0gY2F0Y2gge1xuICAgIHJldHVybiBkZWZhdWx0VmFsdWU7XG4gIH1cbn1cblxuZnVuY3Rpb24gd3JpdGVMb2NhbFN0b3JhZ2Uoa2V5OiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XG4gIHRyeSB7XG4gICAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHtcbiAgICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5yZW1vdmVJdGVtKGtleSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IHNlcmlhbGl6ZWQgPSBKU09OLnN0cmluZ2lmeSh2YWx1ZSk7XG4gICAgaWYgKHNlcmlhbGl6ZWQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnNldEl0ZW0oa2V5LCBzZXJpYWxpemVkKTtcbiAgICB9XG4gIH0gY2F0Y2gge1xuICAgIC8vIE9wYXF1ZSBibG9iOiBpZnJhbWVzIGFuZCBxdW90YSBlcnJvcnMgdGhyb3c7IGlnbm9yZSBzYWZlbHkuXG4gIH1cbn1cblxuLyoqXG4gKiBSZWFkcyBwZXJzaXN0ZWQgSlNPTiBmb3IgYGtleWAsIGZhbGxpbmcgYmFjayB0byBgbG9jYWxTdG9yYWdlYCBhbmQgdGhlblxuICogYGRlZmF1bHRWYWx1ZWAgd2hlbiBtaXNzaW5nIG9yIHVucmVhZGFibGUuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkU3RhdGU8VD4oa2V5OiBzdHJpbmcsIGRlZmF1bHRWYWx1ZTogVCk6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uZ2V0KSB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHZhbHVlID0gYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+XG4gICAgICAgIHN0b3JhZ2UuZ2V0PFQ+KGtleSwgZGVmYXVsdFZhbHVlKSxcbiAgICAgICk7XG4gICAgICByZXR1cm4gdmFsdWUgPT09IG51bGwgfHwgdmFsdWUgPT09IHVuZGVmaW5lZCA/IGRlZmF1bHRWYWx1ZSA6IHZhbHVlO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgcmV0dXJuIHJlYWRMb2NhbFN0b3JhZ2Uoa2V5LCBkZWZhdWx0VmFsdWUpO1xufVxuXG4vKipcbiAqIFBlcnNpc3RzIEpTT04tc2VyaWFsaXphYmxlIGB2YWx1ZWAgdW5kZXIgYGtleWAgdmlhIHBsYXRmb3JtIHN0b3JhZ2UsIGZhbGxpbmdcbiAqIGJhY2sgdG8gYGxvY2FsU3RvcmFnZWAuIE5ldmVyIHRocm93cyBvbiBzdG9yYWdlIHVuYXZhaWxhYmlsaXR5LlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2F2ZVN0YXRlPFQ+KGtleTogc3RyaW5nLCB2YWx1ZTogVCk6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uc2V0KSB7XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT4gc3RvcmFnZS5zZXQoa2V5LCB2YWx1ZSkpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgd3JpdGVMb2NhbFN0b3JhZ2Uoa2V5LCB2YWx1ZSk7XG4gIHJldHVybiB2YWx1ZTtcbn1cblxuLyoqIERlbGV0ZXMgYGtleWAgZnJvbSBwbGF0Zm9ybSBzdG9yYWdlIChvciBgbG9jYWxTdG9yYWdlYCBmYWxsYmFjaykuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZGVsZXRlU3RhdGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LmRlbGV0ZSkge1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT4gc3RvcmFnZS5kZWxldGUoa2V5KSk7XG4gICAgICByZXR1cm47XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICB0cnkge1xuICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5yZW1vdmVJdGVtKGtleSk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBpbiBvcGFxdWUgaWZyYW1lcy5cbiAgfVxufVxuXG5mdW5jdGlvbiBtaXJyb3JBdXRvU2F2ZVRvTG9jYWxTdG9yYWdlKFxuICBkYXRhOiB1bmtub3duLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMsXG4pOiB2b2lkIHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCB8fCBkYXRhID09PSBudWxsKSByZXR1cm47XG4gIGlmIChvcHRpb25zLmtleSkge1xuICAgIHdyaXRlTG9jYWxTdG9yYWdlKG9wdGlvbnMua2V5LCBkYXRhKTtcbiAgfSBlbHNlIGlmICh0eXBlb2YgZGF0YSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoZGF0YSkpIHtcbiAgICBmb3IgKGNvbnN0IFtrLCB2XSBvZiBPYmplY3QuZW50cmllcyhkYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSkge1xuICAgICAgaWYgKHYgIT09IHVuZGVmaW5lZCkgd3JpdGVMb2NhbFN0b3JhZ2Uoaywgdik7XG4gICAgfVxuICB9XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChcbiAgZGF0YTogdW5rbm93bixcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zLFxuKTogUHJvbWlzZTx2b2lkPiB7XG4gIGlmIChkYXRhID09PSB1bmRlZmluZWQgfHwgZGF0YSA9PT0gbnVsbCkgcmV0dXJuO1xuICBpZiAob3B0aW9ucy5rZXkpIHtcbiAgICBhd2FpdCBzYXZlU3RhdGUob3B0aW9ucy5rZXksIGRhdGEpO1xuICB9IGVsc2UgaWYgKHR5cGVvZiBkYXRhID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShkYXRhKSkge1xuICAgIGF3YWl0IFByb21pc2UuYWxsKFxuICAgICAgT2JqZWN0LmVudHJpZXMoZGF0YSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilcbiAgICAgICAgLmZpbHRlcigoWywgdl0pID0+IHYgIT09IHVuZGVmaW5lZClcbiAgICAgICAgLm1hcCgoW2ssIHZdKSA9PiBzYXZlU3RhdGUoaywgdikpLFxuICAgICk7XG4gIH1cbn1cblxuLyoqXG4gKiBSZWdpc3RlcnMgYW4gYXV0by1zYXZlIGNhbGxiYWNrIHVzaW5nIGBwaWxsb3dmb3J0LnN0b3JhZ2Uub25BdXRvU2F2ZWAgd2hlblxuICogYXZhaWxhYmxlLCBvciBmYWxscyBiYWNrIHRvIGB2aXNpYmlsaXR5Y2hhbmdlYCwgYHBhZ2VoaWRlYCwgYW5kIGEgcGVyaW9kaWNcbiAqIHRpbWVyIHdyaXRpbmcgdGhyb3VnaCBgc2F2ZVN0YXRlYC4gUmV0dXJucyBgdW5zdWJzY3JpYmUoKWAuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlckF1dG9TYXZlKFxuICBjYWxsYmFjazogQXV0b1NhdmVDYWxsYmFjayxcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zID0ge30sXG4pOiAoKSA9PiB2b2lkIHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/Lm9uQXV0b1NhdmUgJiYgIXRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgcmV0dXJuIHN0b3JhZ2Uub25BdXRvU2F2ZShhc3luYyAocmVhc29uKSA9PiB7XG4gICAgICBjb25zdCBkYXRhID0gYXdhaXQgY2FsbGJhY2socmVhc29uKTtcbiAgICAgIGlmICh0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgICAgICBhd2FpdCBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoZGF0YSwgb3B0aW9ucyk7XG4gICAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgICB9XG4gICAgICAvLyBNaXJyb3IgdG8gbG9jYWxTdG9yYWdlIChjYXVnaHQgbm8tb3AgaW4gcmVhbCBQaWxsb3dmb3J0IGdhbWUgaWZyYW1lcylcbiAgICAgIC8vIHNvIGhvc3RsZXNzIGlmcmFtZXMgc3RpbGwgcGVyc2lzdCBpZiBubyBlYXJsaWVyIHJlYWQgdGltZWQgb3V0LCB3aGlsZVxuICAgICAgLy8gcmV0dXJuaW5nIGBkYXRhYCBwcmVzZXJ2ZXMgc3RvcmFnZS5qcydzIHNldEJhdGNoICsgZmx1c2hJbW1lZGlhdGUuXG4gICAgICBtaXJyb3JBdXRvU2F2ZVRvTG9jYWxTdG9yYWdlKGRhdGEsIG9wdGlvbnMpO1xuICAgICAgcmV0dXJuIGRhdGE7XG4gICAgfSwgb3B0aW9ucyk7XG4gIH1cblxuICBsZXQgZGlzcG9zZWQgPSBmYWxzZTtcbiAgY29uc3QgcnVuID0gYXN5bmMgKHJlYXNvbjogc3RyaW5nKSA9PiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm47XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBjYWxsYmFjayhyZWFzb24pO1xuICAgICAgYXdhaXQgcGVyc2lzdEF1dG9TYXZlUmVzdWx0KGRhdGEsIG9wdGlvbnMpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBjb25zb2xlLmVycm9yKCdbd2ViLWtpdF0gYXV0by1zYXZlOicsIGVycm9yKTtcbiAgICB9XG4gIH07XG5cbiAgY29uc3QgYWJvcnQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IGxpc3RlbmVyT3B0cyA9IHtzaWduYWw6IGFib3J0LnNpZ25hbH07XG4gIGNvbnN0IGRvYyA9IChnbG9iYWxUaGlzIGFzIHtkb2N1bWVudD86IERvY3VtZW50fSkuZG9jdW1lbnQ7XG4gIGNvbnN0IHdpbiA9IChnbG9iYWxUaGlzIGFzIHt3aW5kb3c/OiBXaW5kb3d9KS53aW5kb3c7XG4gIGRvYz8uYWRkRXZlbnRMaXN0ZW5lcihcbiAgICAndmlzaWJpbGl0eWNoYW5nZScsXG4gICAgKCkgPT4ge1xuICAgICAgaWYgKGRvYz8udmlzaWJpbGl0eVN0YXRlID09PSAnaGlkZGVuJykgdm9pZCBydW4oJ3Zpc2liaWxpdHljaGFuZ2UnKTtcbiAgICB9LFxuICAgIGxpc3RlbmVyT3B0cyxcbiAgKTtcbiAgd2luPy5hZGRFdmVudExpc3RlbmVyKCdwYWdlaGlkZScsICgpID0+IHZvaWQgcnVuKCdwYWdlaGlkZScpLCBsaXN0ZW5lck9wdHMpO1xuXG4gIGNvbnN0IHJhd0ludGVydmFsID0gb3B0aW9ucy5pbnRlcnZhbE1zID8/IDEwMDAwO1xuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldEludGVydmFsPiB8IG51bGwgPSBudWxsO1xuICBpZiAoTnVtYmVyLmlzRmluaXRlKHJhd0ludGVydmFsKSAmJiByYXdJbnRlcnZhbCA+IDApIHtcbiAgICBjb25zdCBjbGFtcGVkTXMgPSBNYXRoLm1heCgxMDAwLCByYXdJbnRlcnZhbCk7XG4gICAgdGltZXIgPSBzZXRJbnRlcnZhbCgoKSA9PiB2b2lkIHJ1bignaW50ZXJ2YWwnKSwgY2xhbXBlZE1zKTtcbiAgfVxuXG4gIHJldHVybiAoKSA9PiB7XG4gICAgZGlzcG9zZWQgPSB0cnVlO1xuICAgIGFib3J0LmFib3J0KCk7XG4gICAgaWYgKHRpbWVyICE9PSBudWxsKSBjbGVhckludGVydmFsKHRpbWVyKTtcbiAgfTtcbn1cblxuLyoqXG4gKiBTaG93cyBvciB1cGRhdGVzIHRvdWNoIGNvbnRyb2xzIG9uIHBob25lcywgb3IgaGlkZXMgdGhlbSB3aGVuIGBudWxsYC5cbiAqIFNhZmUgbm8tb3Agd2hlbiB0aGUgdG91Y2gtZ2FtZXBhZCBzY3JpcHQgaXMgbm90IGxvYWRlZC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNldFRvdWNoQ29udHJvbHMoY29udHJvbHM6IEdhbWVwYWRDb250cm9scyB8IG51bGwpOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICAoXG4gICAgICBnbG9iYWxUaGlzIGFzIHtwaWxsb3dmb3J0PzogUGlsbG93Zm9ydEdsb2JhbH1cbiAgICApLnBpbGxvd2ZvcnQ/LmdhbWVwYWQ/LnNldENvbnRyb2xzKGNvbnRyb2xzKTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIGlmIHRvdWNoLWdhbWVwYWQgaG9zdCBzY3JpcHQgaXMgdW5hdmFpbGFibGUuXG4gIH1cbn1cbiIsICIvKipcbiAqIEBmaWxlb3ZlcnZpZXcgRW5naW5lLWFnbm9zdGljIFdlYiBBdWRpbyBwbHVtYmluZyBmb3IgUGlsbG93Zm9ydCBXZWIgZ2FtZXMuXG4gKlxuICogSGFuZGxlcyBmaXJzdC1nZXN0dXJlIEF1ZGlvQ29udGV4dCB1bmxvY2ssIGlmcmFtZS1zYWZlIGBmZXRjaChzdHJpbmcpYCBhdWRpb1xuICogbG9hZGluZywgbG9vcGluZyBCR00gd2l0aCBjcm9zc2ZhZGUvc3RvcCwgcmF0ZS1saW1pdGVkIG9uZS1zaG90IFNGWCwgdm9sdW1lXG4gKiBidXNlcywgYW5kIG9wdGlvbmFsIG11dGUgcGVyc2lzdGVuY2UuIENvbnRhaW5zIG5vIHByZXNldCBzb3VuZHM7IGV4cG9zZXNcbiAqIGBjb250ZXh0YCBhbmQgYHNmeEdhaW5gL2BiZ21HYWluYCBzbyBnYW1lcyB3aXRoIGN1c3RvbSBXZWIgQXVkaW8gc3ludGhzIGNhblxuICogY29ubmVjdCBpbnRvIHRoZSBzYW1lIHVubG9ja2VkLCBtdXRlLWF3YXJlIGJ1cy5cbiAqL1xuXG5pbXBvcnQge2xvYWRTdGF0ZSwgc2F2ZVN0YXRlfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L3BsYXRmb3JtJztcblxuLyoqIE9wdGlvbnMgZm9yIGNyZWF0ZUF1ZGlvKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGlvT3B0aW9ucyB7XG4gIC8qKiBJbml0aWFsIEJHTSBidXMgZ2FpbiBpbiBbMCwgMV0uIERlZmF1bHQgMC41LiAqL1xuICBiZ21Wb2x1bWU/OiBudW1iZXI7XG4gIC8qKiBJbml0aWFsIFNGWCBidXMgZ2FpbiBpbiBbMCwgMV0uIERlZmF1bHQgMC44LiAqL1xuICBzZnhWb2x1bWU/OiBudW1iZXI7XG4gIC8qKiBJbml0aWFsIG11dGUgc3RhdGUgKG92ZXJyaWRkZW4gaWYgYG11dGVTdG9yYWdlS2V5YCBoYXMgYSBzYXZlZCB2YWx1ZSkuICovXG4gIG11dGVkPzogYm9vbGVhbjtcbiAgLyoqIFdoZW4gc2V0LCBsb2FkcyBhbmQgcGVyc2lzdHMgdGhlIG11dGUgYm9vbGVhbiB1bmRlciB0aGlzIHN0b3JhZ2Uga2V5LiAqL1xuICBtdXRlU3RvcmFnZUtleT86IHN0cmluZztcbiAgLyoqIERlZmF1bHQgbWluaW11bSBtcyBiZXR3ZWVuIGlkZW50aWNhbCBTRlggcGxheXMuIERlZmF1bHQgNDAuICovXG4gIGRlZmF1bHRTZnhNaW5HYXBNcz86IG51bWJlcjtcbiAgLyoqIFRlc3QgaG9vayBmb3Igc3VwcGx5aW5nIGEgZmFrZSBBdWRpb0NvbnRleHQuICovXG4gIGNyZWF0ZUNvbnRleHQ/OiAoKSA9PiBBdWRpb0NvbnRleHQ7XG4gIC8qKiBUZXN0IGhvb2sgZm9yIHRoZSBtb25vdG9uaWMgY2xvY2sgKG1zKS4gRGVmYXVsdHMgdG8gYHBlcmZvcm1hbmNlLm5vd2AuICovXG4gIG5vdz86ICgpID0+IG51bWJlcjtcbn1cblxuLyoqIE9wdGlvbnMgZm9yIHBsYXlCZ20oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQmdtUGxheU9wdGlvbnMge1xuICBsb29wPzogYm9vbGVhbjtcbiAgLyoqIFBlci10cmFjayBnYWluIG11bHRpcGxpZXIgaW4gWzAsIDFdLiBEZWZhdWx0IDEuICovXG4gIHZvbHVtZT86IG51bWJlcjtcbiAgLyoqIE9wdGlvbmFsIGZhZGUtaW4vb3V0IGR1cmF0aW9uIGluIG1zLiBEZWZhdWx0IDAuICovXG4gIGZhZGVNcz86IG51bWJlcjtcbn1cblxuLyoqIE9wdGlvbnMgZm9yIHBsYXlTZngoKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgU2Z4UGxheU9wdGlvbnMge1xuICAvKiogUGVyLXBsYXkgZ2FpbiBtdWx0aXBsaWVyIGluIFswLCAxXS4gRGVmYXVsdCAxLiAqL1xuICB2b2x1bWU/OiBudW1iZXI7XG4gIC8qKiBCYXNlIHBsYXliYWNrIHJhdGUuIERlZmF1bHQgMS4gKi9cbiAgcmF0ZT86IG51bWJlcjtcbiAgLyoqIFJhbmRvbSBcdTAwQjEgcGxheWJhY2sgcmF0ZSBzcHJlYWQgKGUuZy4gMC4wOCBcdTIxOTIgW3JhdGUtMC4wOCwgcmF0ZSswLjA4XSkuICovXG4gIGppdHRlcj86IG51bWJlcjtcbiAgLyoqIE1pbmltdW0gbXMgYmV0d2VlbiBwbGF5cyBvZiB0aGUgc2FtZSBrZXkuIERlZmF1bHRzIHRvIGBkZWZhdWx0U2Z4TWluR2FwTXNgLiAqL1xuICBtaW5HYXBNcz86IG51bWJlcjtcbn1cblxuLyoqIEhhbmRsZSByZXR1cm5lZCBieSBjcmVhdGVBdWRpbygpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpb01hbmFnZXIge1xuICAvKiogVW5sb2NrZWQgQXVkaW9Db250ZXh0IChudWxsIGJlZm9yZSBmaXJzdCB1bmxvY2sgb3Igd2hlbiB1bnN1cHBvcnRlZCkuICovXG4gIHJlYWRvbmx5IGNvbnRleHQ6IEF1ZGlvQ29udGV4dCB8IG51bGw7XG4gIC8qKiBCR00gZ2FpbiBidXMgZm9yIGN1c3RvbSByb3V0aW5nLiAqL1xuICByZWFkb25seSBiZ21HYWluOiBHYWluTm9kZSB8IG51bGw7XG4gIC8qKiBTRlggZ2FpbiBidXMgZm9yIGN1c3RvbSBXZWIgQXVkaW8gc3ludGhzLiAqL1xuICByZWFkb25seSBzZnhHYWluOiBHYWluTm9kZSB8IG51bGw7XG4gIC8qKiBMYXppbHkgY3JlYXRlcyBhbmQgcmVzdW1lcyB0aGUgQXVkaW9Db250ZXh0OyBzYWZlIHRvIGNhbGwgcmVwZWF0ZWRseS4gKi9cbiAgdW5sb2NrKCk6IFByb21pc2U8dm9pZD47XG4gIC8qKiBQcmVsb2FkcyBuYW1lZCBhdWRpbyBVUkxzIGluIHBhcmFsbGVsOyBuZXZlciByZWplY3RzIG9uIG1pc3NpbmcgZmlsZXMuICovXG4gIGxvYWQoXG4gICAgdHJhY2tzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmcgfCBVUkw+LFxuICApOiBQcm9taXNlPHtsb2FkZWQ6IHN0cmluZ1tdOyBmYWlsZWQ6IHN0cmluZ1tdfT47XG4gIC8qKiBQbGF5cyBhIHByZWxvYWRlZCBrZXkgb3IgVVJMIGFzIGxvb3BpbmcgQkdNLiAqL1xuICBwbGF5QmdtKGtleU9yVXJsOiBzdHJpbmcsIG9wdGlvbnM/OiBCZ21QbGF5T3B0aW9ucyk6IHZvaWQ7XG4gIC8qKiBTdG9wcyBhY3RpdmUgQkdNICh3aXRoIG9wdGlvbmFsIGZhZGUtb3V0IGluIG1zKS4gKi9cbiAgc3RvcEJnbShmYWRlTXM/OiBudW1iZXIpOiB2b2lkO1xuICAvKiogUGxheXMgYSBwcmVsb2FkZWQga2V5IG9yIFVSTCBhcyBhIG9uZS1zaG90IFNGWC4gKi9cbiAgcGxheVNmeChrZXlPclVybDogc3RyaW5nLCBvcHRpb25zPzogU2Z4UGxheU9wdGlvbnMpOiB2b2lkO1xuICBzZXRNdXRlZChtdXRlZDogYm9vbGVhbik6IHZvaWQ7XG4gIHRvZ2dsZU11dGUoKTogYm9vbGVhbjtcbiAgaXNNdXRlZCgpOiBib29sZWFuO1xuICBzZXRCZ21Wb2x1bWUodm9sdW1lOiBudW1iZXIpOiB2b2lkO1xuICBzZXRTZnhWb2x1bWUodm9sdW1lOiBudW1iZXIpOiB2b2lkO1xuICAvKiogU3RvcHMgYXVkaW8sIHJlbW92ZXMgZ2VzdHVyZSBsaXN0ZW5lcnMsIGFuZCBjbG9zZXMgdGhlIEF1ZGlvQ29udGV4dC4gKi9cbiAgZGlzcG9zZSgpOiB2b2lkO1xufVxuXG5mdW5jdGlvbiBjbGFtcDAxKHY6IG51bWJlcik6IG51bWJlciB7XG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUodikgPyBNYXRoLm1pbigxLCBNYXRoLm1heCgwLCB2KSkgOiAwO1xufVxuXG5hc3luYyBmdW5jdGlvbiByZWFkU2F2ZWRNdXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuIHwgbnVsbD4ge1xuICBjb25zdCB2YWwgPSBhd2FpdCBsb2FkU3RhdGU8Ym9vbGVhbiB8IG51bGw+KGtleSwgbnVsbCk7XG4gIHJldHVybiB0eXBlb2YgdmFsID09PSAnYm9vbGVhbicgPyB2YWwgOiBudWxsO1xufVxuXG5mdW5jdGlvbiB3cml0ZVNhdmVkTXV0ZShrZXk6IHN0cmluZywgbXV0ZWQ6IGJvb2xlYW4pOiB2b2lkIHtcbiAgdm9pZCBzYXZlU3RhdGUoa2V5LCBtdXRlZCk7XG59XG5cbi8qKiBDcmVhdGVzIGFuIGVuZ2luZS1hZ25vc3RpYyBXZWIgQXVkaW8gbWFuYWdlciB3aXRoIGF1dG9tYXRpYyBnZXN0dXJlIHVubG9jay4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVBdWRpbyhvcHRpb25zOiBBdWRpb09wdGlvbnMgPSB7fSk6IEF1ZGlvTWFuYWdlciB7XG4gIGxldCBiZ21Wb2x1bWUgPSBjbGFtcDAxKG9wdGlvbnMuYmdtVm9sdW1lID8/IDAuNSk7XG4gIGxldCBzZnhWb2x1bWUgPSBjbGFtcDAxKG9wdGlvbnMuc2Z4Vm9sdW1lID8/IDAuOCk7XG4gIGxldCBtdXRlZCA9IEJvb2xlYW4ob3B0aW9ucy5tdXRlZCA/PyBmYWxzZSk7XG4gIGNvbnN0IG11dGVTdG9yYWdlS2V5ID0gb3B0aW9ucy5tdXRlU3RvcmFnZUtleTtcbiAgY29uc3QgZGVmYXVsdFNmeE1pbkdhcE1zID0gTWF0aC5tYXgoMCwgb3B0aW9ucy5kZWZhdWx0U2Z4TWluR2FwTXMgPz8gNDApO1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyAoKCkgPT4gcGVyZm9ybWFuY2Uubm93KCkpO1xuXG4gIGxldCBjdHg6IEF1ZGlvQ29udGV4dCB8IG51bGwgPSBudWxsO1xuICBsZXQgbWFzdGVyR2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IGJnbUdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBzZnhHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgZGlzcG9zZWQgPSBmYWxzZTtcbiAgbGV0IG11dGVFeHBsaWNpdGx5U2V0ID0gZmFsc2U7XG5cbiAgY29uc3QgcmF3Qnl0ZXMgPSBuZXcgTWFwPHN0cmluZywgQXJyYXlCdWZmZXI+KCk7XG4gIGNvbnN0IGRlY29kZWQgPSBuZXcgTWFwPHN0cmluZywgQXVkaW9CdWZmZXI+KCk7XG4gIGNvbnN0IHBlbmRpbmdMb2FkcyA9IG5ldyBNYXA8c3RyaW5nLCBQcm9taXNlPHZvaWQ+PigpO1xuICBjb25zdCByZWdpc3RlcmVkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCBwZW5kaW5nRGVjb2RlcyA9IG5ldyBNYXA8c3RyaW5nLCBQcm9taXNlPEF1ZGlvQnVmZmVyIHwgbnVsbD4+KCk7XG4gIGNvbnN0IGxhc3RTZnhBdCA9IG5ldyBNYXA8c3RyaW5nLCBudW1iZXI+KCk7XG5cbiAgbGV0IGN1cnJlbnRCZ206IHtcbiAgICBrZXk6IHN0cmluZztcbiAgICBzb3VyY2U6IEF1ZGlvQnVmZmVyU291cmNlTm9kZTtcbiAgICBnYWluOiBHYWluTm9kZTtcbiAgfSB8IG51bGwgPSBudWxsO1xuICBsZXQgcGVuZGluZ0JnbToge2tleTogc3RyaW5nOyBvcHRzOiBCZ21QbGF5T3B0aW9uc30gfCBudWxsID0gbnVsbDtcbiAgbGV0IGxvYWRpbmdCZ21LZXk6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICBsZXQgYmdtR2VuZXJhdGlvbiA9IDA7XG5cbiAgaWYgKG11dGVTdG9yYWdlS2V5KSB7XG4gICAgdm9pZCByZWFkU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5KS50aGVuKChzYXZlZCkgPT4ge1xuICAgICAgaWYgKCFkaXNwb3NlZCAmJiAhbXV0ZUV4cGxpY2l0bHlTZXQgJiYgc2F2ZWQgIT09IG51bGwpIHtcbiAgICAgICAgbXV0ZWQgPSBzYXZlZDtcbiAgICAgICAgc3luY0dhaW5zKCk7XG4gICAgICB9XG4gICAgfSk7XG4gIH1cblxuICBmdW5jdGlvbiBzeW5jR2FpbnMoKTogdm9pZCB7XG4gICAgaWYgKG1hc3RlckdhaW4pIG1hc3RlckdhaW4uZ2Fpbi52YWx1ZSA9IG11dGVkID8gMCA6IDE7XG4gICAgaWYgKGJnbUdhaW4pIGJnbUdhaW4uZ2Fpbi52YWx1ZSA9IGJnbVZvbHVtZTtcbiAgICBpZiAoc2Z4R2Fpbikgc2Z4R2Fpbi5nYWluLnZhbHVlID0gc2Z4Vm9sdW1lO1xuICB9XG5cbiAgZnVuY3Rpb24gZW5zdXJlQ29udGV4dCgpOiBBdWRpb0NvbnRleHQgfCBudWxsIHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgIGlmIChjdHgpIHJldHVybiBjdHg7XG4gICAgY29uc3QgY3RvciA9XG4gICAgICBvcHRpb25zLmNyZWF0ZUNvbnRleHQgPz9cbiAgICAgICgoKSA9PiB7XG4gICAgICAgIGNvbnN0IEF1ZGlvQ3R4ID1cbiAgICAgICAgICBnbG9iYWxUaGlzLkF1ZGlvQ29udGV4dCA/P1xuICAgICAgICAgIChnbG9iYWxUaGlzIGFzIHt3ZWJraXRBdWRpb0NvbnRleHQ/OiB0eXBlb2YgQXVkaW9Db250ZXh0fSlcbiAgICAgICAgICAgIC53ZWJraXRBdWRpb0NvbnRleHQ7XG4gICAgICAgIGlmICghQXVkaW9DdHgpIHRocm93IG5ldyBFcnJvcignQXVkaW9Db250ZXh0IHVuYXZhaWxhYmxlJyk7XG4gICAgICAgIHJldHVybiBuZXcgQXVkaW9DdHgoKTtcbiAgICAgIH0pO1xuICAgIHRyeSB7XG4gICAgICBjdHggPSBjdG9yKCk7XG4gICAgICBtYXN0ZXJHYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGJnbUdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgc2Z4R2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBiZ21HYWluLmNvbm5lY3QobWFzdGVyR2Fpbik7XG4gICAgICBzZnhHYWluLmNvbm5lY3QobWFzdGVyR2Fpbik7XG4gICAgICBtYXN0ZXJHYWluLmNvbm5lY3QoY3R4LmRlc3RpbmF0aW9uKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgcmV0dXJuIGN0eDtcbiAgICB9IGNhdGNoIHtcbiAgICAgIGN0eCA9IG51bGw7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiBmZXRjaEJ5dGVzKHVybDogc3RyaW5nIHwgVVJMKTogUHJvbWlzZTxBcnJheUJ1ZmZlciB8IG51bGw+IHtcbiAgICB0cnkge1xuICAgICAgLy8gUGxhaW4gc3RyaW5nIGZldGNoKCkgd29ya3MgaW5zaWRlIHRoZSBibG9iOiBwcmV2aWV3IGlmcmFtZSBicmlkZ2UuXG4gICAgICBjb25zdCByZXMgPSBhd2FpdCBmZXRjaChTdHJpbmcodXJsKSk7XG4gICAgICBpZiAoIXJlcy5vaykgcmV0dXJuIG51bGw7XG4gICAgICByZXR1cm4gYXdhaXQgcmVzLmFycmF5QnVmZmVyKCk7XG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiByZXNvbHZlQnVmZmVyKGtleU9yVXJsOiBzdHJpbmcpOiBQcm9taXNlPEF1ZGlvQnVmZmVyIHwgbnVsbD4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgY29uc3QgY2FjaGVkID0gZGVjb2RlZC5nZXQoa2V5T3JVcmwpO1xuICAgIGlmIChjYWNoZWQpIHJldHVybiBjYWNoZWQ7XG4gICAgY29uc3QgaW5mbGlnaHQgPSBwZW5kaW5nRGVjb2Rlcy5nZXQoa2V5T3JVcmwpO1xuICAgIGlmIChpbmZsaWdodCkgcmV0dXJuIGluZmxpZ2h0O1xuXG4gICAgY29uc3QgdGFzayA9IChhc3luYyAoKSA9PiB7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBwZW5kaW5nTG9hZCA9IHBlbmRpbmdMb2Fkcy5nZXQoa2V5T3JVcmwpO1xuICAgICAgICBpZiAocGVuZGluZ0xvYWQpIHtcbiAgICAgICAgICBhd2FpdCBwZW5kaW5nTG9hZDtcbiAgICAgICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICAgIGNvbnN0IGFmdGVyTG9hZCA9IGRlY29kZWQuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgICBpZiAoYWZ0ZXJMb2FkKSByZXR1cm4gYWZ0ZXJMb2FkO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgICAgICBpZiAoIWF1ZGlvQ3R4KSByZXR1cm4gbnVsbDtcbiAgICAgICAgbGV0IGJ5dGVzID0gcmF3Qnl0ZXMuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgaWYgKCFieXRlcykge1xuICAgICAgICAgIGlmIChyZWdpc3RlcmVkS2V5cy5oYXMoa2V5T3JVcmwpKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBjb25zdCBmZXRjaGVkID0gYXdhaXQgZmV0Y2hCeXRlcyhrZXlPclVybCk7XG4gICAgICAgICAgaWYgKCFmZXRjaGVkIHx8IGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBieXRlcyA9IGZldGNoZWQ7XG4gICAgICAgIH1cbiAgICAgICAgLy8gU2xpY2Ugc28gZGVjb2RlQXVkaW9EYXRhIGRldGFjaGluZyB0aGUgYnVmZmVyIGRvZXMgbm90IGNvcnJ1cHQgY2FjaGUuXG4gICAgICAgIGNvbnN0IGJ1ZiA9IGF3YWl0IGF1ZGlvQ3R4LmRlY29kZUF1ZGlvRGF0YShieXRlcy5zbGljZSgwKSk7XG4gICAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgIHJhd0J5dGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICAgIGRlY29kZWQuc2V0KGtleU9yVXJsLCBidWYpO1xuICAgICAgICByZXR1cm4gYnVmO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJhd0J5dGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICAgIHJldHVybiBudWxsO1xuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcGVuZGluZ0RlY29kZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgIH1cbiAgICB9KSgpO1xuICAgIHBlbmRpbmdEZWNvZGVzLnNldChrZXlPclVybCwgdGFzayk7XG4gICAgcmV0dXJuIHRhc2s7XG4gIH1cblxuICBmdW5jdGlvbiBzdG9wQmdtKGZhZGVNcyA9IDApOiB2b2lkIHtcbiAgICBiZ21HZW5lcmF0aW9uKys7XG4gICAgcGVuZGluZ0JnbSA9IG51bGw7XG4gICAgbG9hZGluZ0JnbUtleSA9IG51bGw7XG4gICAgaWYgKCFjdXJyZW50QmdtKSByZXR1cm47XG4gICAgY29uc3QgYWN0aXZlID0gY3VycmVudEJnbTtcbiAgICBjdXJyZW50QmdtID0gbnVsbDtcbiAgICB0cnkge1xuICAgICAgaWYgKGZhZGVNcyA+IDAgJiYgY3R4ICYmIGFjdGl2ZS5nYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUpIHtcbiAgICAgICAgY29uc3QgdCA9IGN0eC5jdXJyZW50VGltZTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5jYW5jZWxTY2hlZHVsZWRWYWx1ZXM/Lih0KTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5zZXRWYWx1ZUF0VGltZT8uKGFjdGl2ZS5nYWluLmdhaW4udmFsdWUsIHQpO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKDAsIHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgICAgYWN0aXZlLnNvdXJjZS5zdG9wKHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGFjdGl2ZS5zb3VyY2Uuc3RvcCgpO1xuICAgICAgfVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gU291cmNlIG1heSBhbHJlYWR5IGhhdmUgZW5kZWQuXG4gICAgfVxuICB9XG5cbiAgZnVuY3Rpb24gc3RhcnRCZ21Ob3coa2V5OiBzdHJpbmcsIG9wdHM6IEJnbVBsYXlPcHRpb25zLCBnZW46IG51bWJlcik6IHZvaWQge1xuICAgIGxvYWRpbmdCZ21LZXkgPSBrZXk7XG4gICAgdm9pZCByZXNvbHZlQnVmZmVyKGtleSkudGhlbigoYnVmZmVyKSA9PiB7XG4gICAgICBpZiAoZ2VuID09PSBiZ21HZW5lcmF0aW9uICYmIGxvYWRpbmdCZ21LZXkgPT09IGtleSkge1xuICAgICAgICBsb2FkaW5nQmdtS2V5ID0gbnVsbDtcbiAgICAgIH1cbiAgICAgIGlmIChkaXNwb3NlZCB8fCBnZW4gIT09IGJnbUdlbmVyYXRpb24gfHwgIWJ1ZmZlciB8fCAhY3R4IHx8ICFiZ21HYWluKSB7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGlmIChjdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICAgIHBlbmRpbmdCZ20gPSB7a2V5LCBvcHRzfTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgY29uc3Qgc291cmNlID0gY3R4LmNyZWF0ZUJ1ZmZlclNvdXJjZSgpO1xuICAgICAgY29uc3QgZ2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBjb25zdCB0YXJnZXRWb2wgPSBjbGFtcDAxKG9wdHMudm9sdW1lID8/IDEpO1xuICAgICAgc291cmNlLmJ1ZmZlciA9IGJ1ZmZlcjtcbiAgICAgIHNvdXJjZS5sb29wID0gb3B0cy5sb29wID8/IHRydWU7XG4gICAgICBzb3VyY2UuY29ubmVjdChnYWluKTtcbiAgICAgIGdhaW4uY29ubmVjdChiZ21HYWluKTtcbiAgICAgIGNvbnN0IGZhZGVNcyA9IE1hdGgubWF4KDAsIG9wdHMuZmFkZU1zID8/IDApO1xuICAgICAgaWYgKGZhZGVNcyA+IDAgJiYgZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKSB7XG4gICAgICAgIGNvbnN0IHQgPSBjdHguY3VycmVudFRpbWU7XG4gICAgICAgIGdhaW4uZ2Fpbi5zZXRWYWx1ZUF0VGltZT8uKDAsIHQpO1xuICAgICAgICBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUodGFyZ2V0Vm9sLCB0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBnYWluLmdhaW4udmFsdWUgPSB0YXJnZXRWb2w7XG4gICAgICB9XG4gICAgICBzb3VyY2Uub25lbmRlZCA9ICgpID0+IHtcbiAgICAgICAgaWYgKGN1cnJlbnRCZ20/LnNvdXJjZSA9PT0gc291cmNlKSB7XG4gICAgICAgICAgY3VycmVudEJnbSA9IG51bGw7XG4gICAgICAgIH1cbiAgICAgIH07XG4gICAgICBzb3VyY2Uuc3RhcnQoKTtcbiAgICAgIGN1cnJlbnRCZ20gPSB7a2V5LCBzb3VyY2UsIGdhaW59O1xuICAgIH0pO1xuICB9XG5cbiAgZnVuY3Rpb24gcGxheUJnbShrZXlPclVybDogc3RyaW5nLCBvcHRzOiBCZ21QbGF5T3B0aW9ucyA9IHt9KTogdm9pZCB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm47XG4gICAgaWYgKGN1cnJlbnRCZ20/LmtleSA9PT0ga2V5T3JVcmwgfHwgbG9hZGluZ0JnbUtleSA9PT0ga2V5T3JVcmwpIHJldHVybjtcbiAgICBzdG9wQmdtKG9wdHMuZmFkZU1zID8/IDApO1xuICAgIGNvbnN0IGdlbiA9ICsrYmdtR2VuZXJhdGlvbjtcbiAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICBpZiAoIWF1ZGlvQ3R4IHx8IGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgcGVuZGluZ0JnbSA9IHtrZXk6IGtleU9yVXJsLCBvcHRzfTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgc3RhcnRCZ21Ob3coa2V5T3JVcmwsIG9wdHMsIGdlbik7XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiB1bmxvY2soKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm47XG4gICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgaWYgKCFhdWRpb0N0eCkgcmV0dXJuO1xuICAgIGlmIChhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IGF1ZGlvQ3R4LnJlc3VtZSgpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKGF1ZGlvQ3R4LnN0YXRlID09PSAncnVubmluZycpIHtcbiAgICAgIGFib3J0LmFib3J0KCk7XG4gICAgICBpZiAocGVuZGluZ0JnbSAmJiAhZGlzcG9zZWQpIHtcbiAgICAgICAgY29uc3Qge2tleSwgb3B0c30gPSBwZW5kaW5nQmdtO1xuICAgICAgICBwZW5kaW5nQmdtID0gbnVsbDtcbiAgICAgICAgc3RhcnRCZ21Ob3coa2V5LCBvcHRzLCBiZ21HZW5lcmF0aW9uKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3Qgd2luID0gKGdsb2JhbFRoaXMgYXMge3dpbmRvdz86IFdpbmRvd30pLndpbmRvdztcbiAgaWYgKHdpbj8uYWRkRXZlbnRMaXN0ZW5lcikge1xuICAgIGNvbnN0IG9uR2VzdHVyZSA9ICgpID0+IHtcbiAgICAgIHZvaWQgdW5sb2NrKCk7XG4gICAgfTtcbiAgICB3aW4uYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCBvbkdlc3R1cmUsIHtzaWduYWw6IGFib3J0LnNpZ25hbH0pO1xuICAgIHdpbi5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgb25HZXN0dXJlLCB7c2lnbmFsOiBhYm9ydC5zaWduYWx9KTtcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgZ2V0IGNvbnRleHQoKSB7XG4gICAgICByZXR1cm4gY3R4O1xuICAgIH0sXG4gICAgZ2V0IGJnbUdhaW4oKSB7XG4gICAgICByZXR1cm4gYmdtR2FpbjtcbiAgICB9LFxuICAgIGdldCBzZnhHYWluKCkge1xuICAgICAgcmV0dXJuIHNmeEdhaW47XG4gICAgfSxcbiAgICB1bmxvY2ssXG4gICAgYXN5bmMgbG9hZCh0cmFja3MpIHtcbiAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIHtsb2FkZWQ6IFtdLCBmYWlsZWQ6IE9iamVjdC5rZXlzKHRyYWNrcyl9O1xuICAgICAgY29uc3QgbG9hZGVkOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgY29uc3QgZmFpbGVkOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICAgIE9iamVjdC5lbnRyaWVzKHRyYWNrcykubWFwKChba2V5LCB1cmxdKSA9PiB7XG4gICAgICAgICAgcmVnaXN0ZXJlZEtleXMuYWRkKGtleSk7XG4gICAgICAgICAgY29uc3QgdGFzayA9IChhc3luYyAoKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBieXRlcyA9IGF3YWl0IGZldGNoQnl0ZXModXJsKTtcbiAgICAgICAgICAgIGlmICghYnl0ZXMgfHwgZGlzcG9zZWQpIHtcbiAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgaWYgKGN0eCkge1xuICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGNvbnN0IGJ1ZiA9IGF3YWl0IGN0eC5kZWNvZGVBdWRpb0RhdGEoYnl0ZXMuc2xpY2UoMCkpO1xuICAgICAgICAgICAgICAgIGlmIChkaXNwb3NlZCkge1xuICAgICAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgZGVjb2RlZC5zZXQoa2V5LCBidWYpO1xuICAgICAgICAgICAgICAgIGxvYWRlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgcmF3Qnl0ZXMuc2V0KGtleSwgYnl0ZXMpO1xuICAgICAgICAgICAgbG9hZGVkLnB1c2goa2V5KTtcbiAgICAgICAgICB9KSgpO1xuICAgICAgICAgIGNvbnN0IHRyYWNrZWQgPSB0YXNrLmZpbmFsbHkoKCkgPT4ge1xuICAgICAgICAgICAgaWYgKHBlbmRpbmdMb2Fkcy5nZXQoa2V5KSA9PT0gdHJhY2tlZCkge1xuICAgICAgICAgICAgICBwZW5kaW5nTG9hZHMuZGVsZXRlKGtleSk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfSk7XG4gICAgICAgICAgcGVuZGluZ0xvYWRzLnNldChrZXksIHRyYWNrZWQpO1xuICAgICAgICAgIHJldHVybiB0cmFja2VkO1xuICAgICAgICB9KSxcbiAgICAgICk7XG4gICAgICByZXR1cm4ge2xvYWRlZCwgZmFpbGVkfTtcbiAgICB9LFxuICAgIHBsYXlCZ20sXG4gICAgc3RvcEJnbSxcbiAgICBwbGF5U2Z4KGtleU9yVXJsLCBvcHRzID0ge30pIHtcbiAgICAgIGlmIChkaXNwb3NlZCB8fCBtdXRlZCkgcmV0dXJuO1xuICAgICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgICBpZiAoIWF1ZGlvQ3R4IHx8IGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJyB8fCAhc2Z4R2FpbikgcmV0dXJuO1xuICAgICAgY29uc3QgbWluR2FwID0gb3B0cy5taW5HYXBNcyA/PyBkZWZhdWx0U2Z4TWluR2FwTXM7XG4gICAgICBjb25zdCB0ID0gbm93KCk7XG4gICAgICBjb25zdCBwcmV2ID0gbGFzdFNmeEF0LmdldChrZXlPclVybCk7XG4gICAgICBpZiAobWluR2FwID4gMCAmJiBwcmV2ICE9PSB1bmRlZmluZWQgJiYgdCAtIHByZXYgPCBtaW5HYXApIHJldHVybjtcbiAgICAgIGxhc3RTZnhBdC5zZXQoa2V5T3JVcmwsIHQpO1xuXG4gICAgICB2b2lkIHJlc29sdmVCdWZmZXIoa2V5T3JVcmwpLnRoZW4oKGJ1ZmZlcikgPT4ge1xuICAgICAgICBpZiAoZGlzcG9zZWQgfHwgbXV0ZWQgfHwgIWJ1ZmZlciB8fCAhY3R4IHx8ICFzZnhHYWluKSByZXR1cm47XG4gICAgICAgIGNvbnN0IHNvdXJjZSA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICAgICAgY29uc3QgZ2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICAgIHNvdXJjZS5idWZmZXIgPSBidWZmZXI7XG4gICAgICAgIGNvbnN0IGJhc2VSYXRlID0gb3B0cy5yYXRlID8/IDE7XG4gICAgICAgIGNvbnN0IGppdHRlciA9IG9wdHMuaml0dGVyID8/IDA7XG4gICAgICAgIGlmIChzb3VyY2UucGxheWJhY2tSYXRlKSB7XG4gICAgICAgICAgc291cmNlLnBsYXliYWNrUmF0ZS52YWx1ZSA9XG4gICAgICAgICAgICBqaXR0ZXIgPiAwXG4gICAgICAgICAgICAgID8gTWF0aC5tYXgoMC4yNSwgYmFzZVJhdGUgKyAoTWF0aC5yYW5kb20oKSAqIDIgLSAxKSAqIGppdHRlcilcbiAgICAgICAgICAgICAgOiBiYXNlUmF0ZTtcbiAgICAgICAgfVxuICAgICAgICBnYWluLmdhaW4udmFsdWUgPSBjbGFtcDAxKG9wdHMudm9sdW1lID8/IDEpO1xuICAgICAgICBzb3VyY2UuY29ubmVjdChnYWluKTtcbiAgICAgICAgZ2Fpbi5jb25uZWN0KHNmeEdhaW4pO1xuICAgICAgICBzb3VyY2Uuc3RhcnQoKTtcbiAgICAgIH0pO1xuICAgIH0sXG4gICAgc2V0TXV0ZWQobmV4dCkge1xuICAgICAgbXV0ZUV4cGxpY2l0bHlTZXQgPSB0cnVlO1xuICAgICAgbXV0ZWQgPSBCb29sZWFuKG5leHQpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHdyaXRlU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5LCBtdXRlZCk7XG4gICAgfSxcbiAgICB0b2dnbGVNdXRlKCkge1xuICAgICAgbXV0ZUV4cGxpY2l0bHlTZXQgPSB0cnVlO1xuICAgICAgbXV0ZWQgPSAhbXV0ZWQ7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIGlmIChtdXRlU3RvcmFnZUtleSkgd3JpdGVTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXksIG11dGVkKTtcbiAgICAgIHJldHVybiBtdXRlZDtcbiAgICB9LFxuICAgIGlzTXV0ZWQ6ICgpID0+IG11dGVkLFxuICAgIHNldEJnbVZvbHVtZSh2b2x1bWUpIHtcbiAgICAgIGJnbVZvbHVtZSA9IGNsYW1wMDEodm9sdW1lKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgIH0sXG4gICAgc2V0U2Z4Vm9sdW1lKHZvbHVtZSkge1xuICAgICAgc2Z4Vm9sdW1lID0gY2xhbXAwMSh2b2x1bWUpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgfSxcbiAgICBkaXNwb3NlKCkge1xuICAgICAgZGlzcG9zZWQgPSB0cnVlO1xuICAgICAgc3RvcEJnbSgpO1xuICAgICAgYWJvcnQuYWJvcnQoKTtcbiAgICAgIGNvbnN0IHRvQ2xvc2UgPSBjdHg7XG4gICAgICBjdHggPSBudWxsO1xuICAgICAgbWFzdGVyR2FpbiA9IG51bGw7XG4gICAgICBiZ21HYWluID0gbnVsbDtcbiAgICAgIHNmeEdhaW4gPSBudWxsO1xuICAgICAgdm9pZCB0b0Nsb3NlPy5jbG9zZT8uKCkuY2F0Y2goKCkgPT4ge30pO1xuICAgIH0sXG4gIH07XG59XG4iLCAiaW1wb3J0IHsgY3JlYXRlQXVkaW8gfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvJztcblxuZXhwb3J0IGNsYXNzIEtpdGVBdWRpbyB7XG4gIHByaXZhdGUgYXVkaW8gPSBjcmVhdGVBdWRpbyh7XG4gICAgYmdtVm9sdW1lOiAwLjM4LFxuICAgIHNmeFZvbHVtZTogMC42NSxcbiAgICBtdXRlU3RvcmFnZUtleTogJ2tvdXRlaV9raXRlX211dGVkJyxcbiAgICBkZWZhdWx0U2Z4TWluR2FwTXM6IDU1LFxuICB9KTtcblxuICBwcml2YXRlIGxvYWRlZCA9IGZhbHNlO1xuICBwcml2YXRlIHdpbmROb2RlU3RhcnRlZCA9IGZhbHNlO1xuICBwcml2YXRlIHdpbmRHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHdpbmRGaWx0ZXI6IEJpcXVhZEZpbHRlck5vZGUgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsYXN0V2luZFRhcmdldCA9IC0xO1xuXG4gIGFzeW5jIHByZWxvYWQoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKHRoaXMubG9hZGVkKSByZXR1cm47XG4gICAgYXdhaXQgdGhpcy5hdWRpby5sb2FkKHtcbiAgICAgIGJnbTogJ2Fzc2V0cy9hdWRpby9iZ21fc2t5Lm1wMycsXG4gICAgICBsYXVuY2g6ICdhc3NldHMvYXVkaW8vc2Z4X2xhdW5jaC53YXYnLFxuICAgICAgcmVlbEluOiAnYXNzZXRzL2F1ZGlvL3NmeF9yZWVsX2luLndhdicsXG4gICAgICByZWVsT3V0OiAnYXNzZXRzL2F1ZGlvL3NmeF9yZWVsX291dC53YXYnLFxuICAgICAgZ3VzdDogJ2Fzc2V0cy9hdWRpby9zZnhfZ3VzdC53YXYnLFxuICAgICAgY2xvdWQ6ICdhc3NldHMvYXVkaW8vc2Z4X2Nsb3VkLndhdicsXG4gICAgICBjbGVhcjogJ2Fzc2V0cy9hdWRpby9zZnhfY2xlYXIud2F2JyxcbiAgICAgIGNsaWNrOiAnYXNzZXRzL2F1ZGlvL3NmeF9jbGljay53YXYnLFxuICAgIH0pO1xuICAgIHRoaXMubG9hZGVkID0gdHJ1ZTtcbiAgfVxuXG4gIHVubG9ja0FuZFN0YXJ0QmdtKCk6IHZvaWQge1xuICAgIHRoaXMuYXVkaW8udW5sb2NrKCk7XG4gICAgdGhpcy5hdWRpby5wbGF5QmdtKCdiZ20nLCB7IGxvb3A6IHRydWUsIHZvbHVtZTogMC40LCBmYWRlTXM6IDYwMCB9KTtcbiAgICB0aGlzLmVuc3VyZVdpbmRMb29wKCk7XG4gIH1cblxuICBwcml2YXRlIGVuc3VyZVdpbmRMb29wKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLndpbmROb2RlU3RhcnRlZCkgcmV0dXJuO1xuICAgIGNvbnN0IGN0eCA9IHRoaXMuYXVkaW8uY29udGV4dDtcbiAgICBjb25zdCBzZnhHYWluID0gdGhpcy5hdWRpby5zZnhHYWluO1xuICAgIGlmICghY3R4IHx8ICFzZnhHYWluKSByZXR1cm47XG5cbiAgICAvLyBTeW50aGVzaXplIGEgZ2VudGxlIGxvb3BpbmcgZmlsdGVyZWQtbm9pc2UgYnJlZXplIG9uIHRoZSBzaGFyZWQgQXVkaW9Db250ZXh0XG4gICAgY29uc3QgYnVmTGVuID0gY3R4LnNhbXBsZVJhdGUgKiAyO1xuICAgIGNvbnN0IGJ1ZiA9IGN0eC5jcmVhdGVCdWZmZXIoMSwgYnVmTGVuLCBjdHguc2FtcGxlUmF0ZSk7XG4gICAgY29uc3QgZGF0YSA9IGJ1Zi5nZXRDaGFubmVsRGF0YSgwKTtcbiAgICBsZXQgbGFzdCA9IDA7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBidWZMZW47IGkrKykge1xuICAgICAgY29uc3Qgd2hpdGUgPSBNYXRoLnJhbmRvbSgpICogMiAtIDE7XG4gICAgICBsYXN0ID0gKGxhc3QgKyAwLjA0ICogd2hpdGUpIC8gMS4wNDtcbiAgICAgIGRhdGFbaV0gPSBsYXN0ICogMi4yO1xuICAgIH1cblxuICAgIGNvbnN0IHNyYyA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICBzcmMuYnVmZmVyID0gYnVmO1xuICAgIHNyYy5sb29wID0gdHJ1ZTtcblxuICAgIGNvbnN0IGZpbHRlciA9IGN0eC5jcmVhdGVCaXF1YWRGaWx0ZXIoKTtcbiAgICBmaWx0ZXIudHlwZSA9ICdiYW5kcGFzcyc7XG4gICAgZmlsdGVyLmZyZXF1ZW5jeS52YWx1ZSA9IDM2MDtcbiAgICBmaWx0ZXIuUS52YWx1ZSA9IDEuNDtcblxuICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IDAuMDI7XG5cbiAgICBzcmMuY29ubmVjdChmaWx0ZXIpO1xuICAgIGZpbHRlci5jb25uZWN0KGdhaW4pO1xuICAgIGdhaW4uY29ubmVjdChzZnhHYWluKTtcbiAgICBzcmMuc3RhcnQoKTtcblxuICAgIHRoaXMud2luZEZpbHRlciA9IGZpbHRlcjtcbiAgICB0aGlzLndpbmRHYWluID0gZ2FpbjtcbiAgICB0aGlzLndpbmROb2RlU3RhcnRlZCA9IHRydWU7XG4gIH1cblxuICB1cGRhdGVXaW5kQW1iaWVuY2Uod2luZFNwZWVkOiBudW1iZXIsIGFsdGl0dWRlOiBudW1iZXIsIGFjdGl2ZTogYm9vbGVhbik6IHZvaWQge1xuICAgIGlmICghdGhpcy53aW5kR2FpbiB8fCAhdGhpcy53aW5kRmlsdGVyIHx8ICF0aGlzLmF1ZGlvLmNvbnRleHQpIHJldHVybjtcbiAgICBjb25zdCB0YXJnZXRHYWluID0gYWN0aXZlID8gTWF0aC5taW4oMC4yMiwgMC4wMjUgKyAod2luZFNwZWVkIC8gMTgpICogMC4wOCArIChhbHRpdHVkZSAvIDEwMCkgKiAwLjA5KSA6IDAuMDE1O1xuICAgIGlmIChNYXRoLmFicyh0YXJnZXRHYWluIC0gdGhpcy5sYXN0V2luZFRhcmdldCkgPCAwLjAwOCkgcmV0dXJuO1xuICAgIHRoaXMubGFzdFdpbmRUYXJnZXQgPSB0YXJnZXRHYWluO1xuICAgIGNvbnN0IG5vdyA9IHRoaXMuYXVkaW8uY29udGV4dC5jdXJyZW50VGltZTtcbiAgICB0aGlzLndpbmRHYWluLmdhaW4uc2V0VGFyZ2V0QXRUaW1lKHRhcmdldEdhaW4sIG5vdywgMC4xNSk7XG4gICAgY29uc3QgZnJlcSA9IDI2MCArIE1hdGgubWluKDkwMCwgd2luZFNwZWVkICogMjggKyBhbHRpdHVkZSAqIDQuNSk7XG4gICAgdGhpcy53aW5kRmlsdGVyLmZyZXF1ZW5jeS5zZXRUYXJnZXRBdFRpbWUoZnJlcSwgbm93LCAwLjE4KTtcbiAgfVxuXG4gIHByaXZhdGUgcGxheUtvdG9Ob3RlKGZyZXE6IG51bWJlciwgc3RhcnRPZmZzZXQ6IG51bWJlciwgZHVyYXRpb246IG51bWJlciwgcGVha0dhaW46IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IGN0eCA9IHRoaXMuYXVkaW8uY29udGV4dDtcbiAgICBjb25zdCBzZnhHYWluID0gdGhpcy5hdWRpby5zZnhHYWluO1xuICAgIGlmICghY3R4IHx8ICFzZnhHYWluIHx8IHRoaXMuYXVkaW8uaXNNdXRlZCgpKSByZXR1cm47XG5cbiAgICBjb25zdCB0MCA9IGN0eC5jdXJyZW50VGltZSArIHN0YXJ0T2Zmc2V0O1xuICAgIGNvbnN0IG9zYyA9IGN0eC5jcmVhdGVPc2NpbGxhdG9yKCk7XG4gICAgY29uc3QgaGFybSA9IGN0eC5jcmVhdGVPc2NpbGxhdG9yKCk7XG4gICAgY29uc3QgZmlsdGVyID0gY3R4LmNyZWF0ZUJpcXVhZEZpbHRlcigpO1xuICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuXG4gICAgLy8gUGx1Y2tlZCBrb3RvIHRpbWJyZTogdHJpYW5nbGUgZnVuZGFtZW50YWwgKyBicmlnaHQgMm5kIGhhcm1vbmljIHRocm91Z2ggZGVjYXlpbmcgbG93cGFzc1xuICAgIG9zYy50eXBlID0gJ3RyaWFuZ2xlJztcbiAgICBvc2MuZnJlcXVlbmN5LnNldFZhbHVlQXRUaW1lKGZyZXEsIHQwKTtcbiAgICBoYXJtLnR5cGUgPSAnc2luZSc7XG4gICAgaGFybS5mcmVxdWVuY3kuc2V0VmFsdWVBdFRpbWUoZnJlcSAqIDIuMCwgdDApO1xuXG4gICAgY29uc3QgaGFybUdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgIGhhcm1HYWluLmdhaW4uc2V0VmFsdWVBdFRpbWUoMC4zNSwgdDApO1xuICAgIGhhcm1HYWluLmdhaW4uZXhwb25lbnRpYWxSYW1wVG9WYWx1ZUF0VGltZSgwLjAyLCB0MCArIGR1cmF0aW9uICogMC40NSk7XG5cbiAgICBmaWx0ZXIudHlwZSA9ICdsb3dwYXNzJztcbiAgICBmaWx0ZXIuZnJlcXVlbmN5LnNldFZhbHVlQXRUaW1lKE1hdGgubWluKDUyMDAsIGZyZXEgKiA2LjUpLCB0MCk7XG4gICAgZmlsdGVyLmZyZXF1ZW5jeS5leHBvbmVudGlhbFJhbXBUb1ZhbHVlQXRUaW1lKE1hdGgubWF4KDQ1MCwgZnJlcSAqIDEuNCksIHQwICsgZHVyYXRpb24pO1xuXG4gICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lKDAuMDAwMSwgdDApO1xuICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZShwZWFrR2FpbiwgdDAgKyAwLjAwOCk7XG4gICAgZ2Fpbi5nYWluLmV4cG9uZW50aWFsUmFtcFRvVmFsdWVBdFRpbWUoMC4wMDAxLCB0MCArIGR1cmF0aW9uKTtcblxuICAgIG9zYy5jb25uZWN0KGZpbHRlcik7XG4gICAgaGFybS5jb25uZWN0KGhhcm1HYWluKTtcbiAgICBoYXJtR2Fpbi5jb25uZWN0KGZpbHRlcik7XG4gICAgZmlsdGVyLmNvbm5lY3QoZ2Fpbik7XG4gICAgZ2Fpbi5jb25uZWN0KHNmeEdhaW4pO1xuXG4gICAgb3NjLnN0YXJ0KHQwKTtcbiAgICBoYXJtLnN0YXJ0KHQwKTtcbiAgICBvc2Muc3RvcCh0MCArIGR1cmF0aW9uICsgMC4wNCk7XG4gICAgaGFybS5zdG9wKHQwICsgZHVyYXRpb24gKyAwLjA0KTtcbiAgfVxuXG4gIHByaXZhdGUgcGxheVRhaWtvQWNjZW50KHN0YXJ0T2Zmc2V0ID0gMCwgcGVha0dhaW4gPSAwLjI4KTogdm9pZCB7XG4gICAgY29uc3QgY3R4ID0gdGhpcy5hdWRpby5jb250ZXh0O1xuICAgIGNvbnN0IHNmeEdhaW4gPSB0aGlzLmF1ZGlvLnNmeEdhaW47XG4gICAgaWYgKCFjdHggfHwgIXNmeEdhaW4gfHwgdGhpcy5hdWRpby5pc011dGVkKCkpIHJldHVybjtcblxuICAgIGNvbnN0IHQwID0gY3R4LmN1cnJlbnRUaW1lICsgc3RhcnRPZmZzZXQ7XG4gICAgY29uc3Qgb3NjID0gY3R4LmNyZWF0ZU9zY2lsbGF0b3IoKTtcbiAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcblxuICAgIG9zYy50eXBlID0gJ3NpbmUnO1xuICAgIG9zYy5mcmVxdWVuY3kuc2V0VmFsdWVBdFRpbWUoMTI4LCB0MCk7XG4gICAgb3NjLmZyZXF1ZW5jeS5leHBvbmVudGlhbFJhbXBUb1ZhbHVlQXRUaW1lKDU2LCB0MCArIDAuMjYpO1xuXG4gICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lKDAuMDAwMSwgdDApO1xuICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZShwZWFrR2FpbiwgdDAgKyAwLjAxKTtcbiAgICBnYWluLmdhaW4uZXhwb25lbnRpYWxSYW1wVG9WYWx1ZUF0VGltZSgwLjAwMDEsIHQwICsgMC40Mik7XG5cbiAgICBvc2MuY29ubmVjdChnYWluKTtcbiAgICBnYWluLmNvbm5lY3Qoc2Z4R2Fpbik7XG4gICAgb3NjLnN0YXJ0KHQwKTtcbiAgICBvc2Muc3RvcCh0MCArIDAuNDYpO1xuICB9XG5cbiAgcGxheUxhdW5jaCgpOiB2b2lkIHtcbiAgICB0aGlzLmF1ZGlvLnBsYXlTZngoJ2xhdW5jaCcsIHsgdm9sdW1lOiAwLjg1LCBtaW5HYXBNczogMzAwIH0pO1xuICAgIC8vIENyaXNwIEphcGFuZXNlIHBlbnRhdG9uaWMgKFlvIHNjYWxlKSBrb3RvIGNoaW1lIGFjY2VudCBvbiB0YWtlb2ZmXG4gICAgY29uc3Qgbm90ZXMgPSBbNTg3LjMzLCA3ODMuOTksIDg4MC4wXTsgLy8gRDUgLT4gRzUgLT4gQTVcbiAgICBub3Rlcy5mb3JFYWNoKChmcmVxLCBpKSA9PiB7XG4gICAgICB0aGlzLnBsYXlLb3RvTm90ZShmcmVxLCBpICogMC4wNjUsIDAuNTUsIDAuMTQpO1xuICAgIH0pO1xuICB9XG5cbiAgcGxheVJlZWxJbigpOiB2b2lkIHtcbiAgICB0aGlzLmF1ZGlvLnBsYXlTZngoJ3JlZWxJbicsIHsgdm9sdW1lOiAwLjQyLCBqaXR0ZXI6IDAuMDgsIG1pbkdhcE1zOiA4MCB9KTtcbiAgfVxuXG4gIHBsYXlSZWVsT3V0KCk6IHZvaWQge1xuICAgIHRoaXMuYXVkaW8ucGxheVNmeCgncmVlbE91dCcsIHsgdm9sdW1lOiAwLjM2LCBqaXR0ZXI6IDAuMDgsIG1pbkdhcE1zOiA4NSB9KTtcbiAgfVxuXG4gIHBsYXlHdXN0KCk6IHZvaWQge1xuICAgIHRoaXMuYXVkaW8ucGxheVNmeCgnZ3VzdCcsIHsgdm9sdW1lOiAwLjY4LCBtaW5HYXBNczogMTIwMCB9KTtcbiAgfVxuXG4gIHBsYXlDbG91ZCgpOiB2b2lkIHtcbiAgICB0aGlzLmF1ZGlvLnBsYXlTZngoJ2Nsb3VkJywgeyB2b2x1bWU6IDAuNzIsIG1pbkdhcE1zOiAyMDAwIH0pO1xuICB9XG5cbiAgcGxheUNsZWFyKCk6IHZvaWQge1xuICAgIHRoaXMuYXVkaW8ucGxheVNmeCgnY2xlYXInLCB7IHZvbHVtZTogMC45LCBtaW5HYXBNczogNTAwIH0pO1xuICAgIC8vIENlbGVicmF0b3J5IEphcGFuZXNlIE5ldyBZZWFyIHRhaWtvICsgYXNjZW5kaW5nIGtvdG8gZ2xpc3NhbmRvXG4gICAgdGhpcy5wbGF5VGFpa29BY2NlbnQoMC4wLCAwLjI2KTtcbiAgICB0aGlzLnBsYXlUYWlrb0FjY2VudCgwLjIyLCAwLjE4KTtcbiAgICBjb25zdCBnbGlzcyA9IFsyOTMuNjYsIDMyOS42MywgMzkyLjAsIDQ0MC4wLCA1ODcuMzMsIDY1OS4yNSwgNzgzLjk5LCA4ODAuMCwgMTE3NC42Nl07XG4gICAgZ2xpc3MuZm9yRWFjaCgoZnJlcSwgaSkgPT4ge1xuICAgICAgdGhpcy5wbGF5S290b05vdGUoZnJlcSwgMC4wOCArIGkgKiAwLjA1NSwgMC45NSwgMC4xMyk7XG4gICAgfSk7XG4gIH1cblxuICBwbGF5Q2xpY2soKTogdm9pZCB7XG4gICAgdGhpcy5hdWRpby5wbGF5U2Z4KCdjbGljaycsIHsgdm9sdW1lOiAwLjUsIG1pbkdhcE1zOiA2MCB9KTtcbiAgfVxuXG4gIHRvZ2dsZU11dGUoKTogYm9vbGVhbiB7XG4gICAgdGhpcy5hdWRpby50b2dnbGVNdXRlKCk7XG4gICAgcmV0dXJuIHRoaXMuYXVkaW8uaXNNdXRlZCgpO1xuICB9XG5cbiAgaXNNdXRlZCgpOiBib29sZWFuIHtcbiAgICByZXR1cm4gdGhpcy5hdWRpby5pc011dGVkKCk7XG4gIH1cblxuICBzdXNwZW5kKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLmF1ZGlvLmNvbnRleHQgJiYgdGhpcy5hdWRpby5jb250ZXh0LnN0YXRlID09PSAncnVubmluZycpIHtcbiAgICAgIHZvaWQgdGhpcy5hdWRpby5jb250ZXh0LnN1c3BlbmQoKTtcbiAgICB9XG4gIH1cblxuICByZXN1bWUoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuYXVkaW8uY29udGV4dCAmJiB0aGlzLmF1ZGlvLmNvbnRleHQuc3RhdGUgPT09ICdzdXNwZW5kZWQnICYmICF0aGlzLmF1ZGlvLmlzTXV0ZWQoKSkge1xuICAgICAgdm9pZCB0aGlzLmF1ZGlvLmNvbnRleHQucmVzdW1lKCk7XG4gICAgfVxuICB9XG59XG4iLCAiaW1wb3J0IHsgc2V0VG91Y2hDb250cm9scyB9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuaW1wb3J0IHR5cGUgeyBTaW1JbnB1dCB9IGZyb20gJy4vdHlwZXMnO1xuXG5jb25zdCBNSU5fUElUQ0hfT0ZGU0VUID0gLTAuNDU7XG5jb25zdCBNQVhfUElUQ0hfT0ZGU0VUID0gMC43NTtcblxuZnVuY3Rpb24gY2xhbXAodjogbnVtYmVyLCBsbzogbnVtYmVyLCBoaTogbnVtYmVyKTogbnVtYmVyIHtcbiAgcmV0dXJuIHYgPCBsbyA/IGxvIDogdiA+IGhpID8gaGkgOiB2O1xufVxuXG5pbnRlcmZhY2UgVG91Y2hUcmFjayB7XG4gIHN0YXJ0WDogbnVtYmVyO1xuICBzdGFydFk6IG51bWJlcjtcbiAgeDogbnVtYmVyO1xuICB5OiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgSW5wdXRPcHRpb25zIHtcbiAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudDtcbiAgc3dpcGVQYWQ6IEhUTUxFbGVtZW50IHwgbnVsbDtcbiAgc3dpcGVUaHVtYjogSFRNTEVsZW1lbnQgfCBudWxsO1xuICBvblJlc2V0S2V5PzogKCkgPT4gdm9pZDtcbiAgb25Ub3VjaERldGVjdGVkPzogKCkgPT4gdm9pZDtcbn1cblxuZXhwb3J0IGNsYXNzIElucHV0Q29udHJvbGxlciB7XG4gIHByaXZhdGUga2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBwcml2YXRlIHdoZWVsUmVlbEluID0gMDtcbiAgcHJpdmF0ZSB3aGVlbFJlZWxPdXQgPSAwO1xuXG4gIHByaXZhdGUgY2FtZXJhWWF3T2Zmc2V0ID0gMDtcbiAgcHJpdmF0ZSBjYW1lcmFQaXRjaE9mZnNldCA9IDA7XG5cbiAgLy8gTW91c2Ugc3RhdGUgKGxlZnQtY2xpY2sgaG9sZC9kcmFnID0gbW92ZSwgcmlnaHQtY2xpY2sgZHJhZyA9IHJvdGF0ZSBjYW1lcmEpXG4gIHByaXZhdGUgbW91c2VNb3ZpbmcgPSBmYWxzZTtcbiAgcHJpdmF0ZSBtb3VzZVggPSAwO1xuICBwcml2YXRlIG1vdXNlWSA9IDA7XG4gIHByaXZhdGUgbW91c2VSb3RhdGluZyA9IGZhbHNlO1xuICBwcml2YXRlIGxhc3RNb3VzZVggPSAwO1xuICBwcml2YXRlIGxhc3RNb3VzZVkgPSAwO1xuXG4gIC8vIENhbnZhcyB0b3VjaCBzdGF0ZSAoMS1maW5nZXIgPSBtb3ZlLCAyLWZpbmdlciA9IHJvdGF0ZSBjYW1lcmEpXG4gIHByaXZhdGUgY2FudmFzVG91Y2hlcyA9IG5ldyBNYXA8bnVtYmVyLCBUb3VjaFRyYWNrPigpO1xuICBwcml2YXRlIHR3b0ZpbmdlckFjdGl2ZSA9IGZhbHNlO1xuICBwcml2YXRlIGxhc3RUd29GaW5nZXJNaWRYID0gMDtcbiAgcHJpdmF0ZSBsYXN0VHdvRmluZ2VyTWlkWSA9IDA7XG5cbiAgLy8gQm90dG9tLWxlZnQgc3RyaW5nIHN3aXBlIHBhZCBzdGF0ZVxuICBwcml2YXRlIHBhZEFjdGl2ZSA9IGZhbHNlO1xuICBwcml2YXRlIHBhZFRvdWNoSWQ6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHBhZFBvaW50ZXJJZDogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgcGFkU3RhcnRZID0gMDtcbiAgcHJpdmF0ZSBzd2lwZVJlZWxJbiA9IDA7XG4gIHByaXZhdGUgc3dpcGVSZWVsT3V0ID0gMDtcblxuICBwcml2YXRlIGVuYWJsZWQgPSBmYWxzZTtcbiAgcHVibGljIGlzVG91Y2hEZXZpY2UgPSBmYWxzZTtcblxuICAvLyBSZXVzYWJsZSBvdXRwdXQgb2JqZWN0ICh6ZXJvIHBlci1mcmFtZSBhbGxvY2F0aW9ucylcbiAgcHJpdmF0ZSBvdXRJbnB1dDogU2ltSW5wdXQgPSB7XG4gICAgbW92ZVg6IDAsXG4gICAgbW92ZVo6IDAsXG4gICAgcmVlbEluOiAwLFxuICAgIHJlZWxPdXQ6IDAsXG4gICAgbGF1bmNoUHJlc3NlZDogZmFsc2UsXG4gIH07XG5cbiAgY29uc3RydWN0b3IocHJpdmF0ZSBvcHRzOiBJbnB1dE9wdGlvbnMpIHtcbiAgICB0aGlzLmlzVG91Y2hEZXZpY2UgPVxuICAgICAgd2luZG93Lm1hdGNoTWVkaWE/LignKHBvaW50ZXI6IGNvYXJzZSknKS5tYXRjaGVzIHx8ICdvbnRvdWNoc3RhcnQnIGluIHdpbmRvdztcblxuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgdGhpcy5vbktleURvd24pO1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdrZXl1cCcsIHRoaXMub25LZXlVcCk7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2JsdXInLCB0aGlzLm9uQmx1cik7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3doZWVsJywgdGhpcy5vbldoZWVsLCB7IHBhc3NpdmU6IGZhbHNlIH0pO1xuXG4gICAgY29uc3QgeyBjYW52YXMsIHN3aXBlUGFkIH0gPSBvcHRzO1xuICAgIGNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdjb250ZXh0bWVudScsIHRoaXMub25Db250ZXh0TWVudSk7XG4gICAgY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgdGhpcy5vbkNhbnZhc1BvaW50ZXJEb3duKTtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcm1vdmUnLCB0aGlzLm9uV2luZG93UG9pbnRlck1vdmUpO1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVydXAnLCB0aGlzLm9uV2luZG93UG9pbnRlclVwKTtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmNhbmNlbCcsIHRoaXMub25XaW5kb3dQb2ludGVyVXApO1xuXG4gICAgLy8gTmF0aXZlIG11bHRpLXRvdWNoIG9uIGNhbnZhcyBmb3IgY2xlYW4gMS1maW5nZXIgbW92ZSAvIDItZmluZ2VyIHJvdGF0ZVxuICAgIGNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCd0b3VjaHN0YXJ0JywgdGhpcy5vbkNhbnZhc1RvdWNoU3RhcnQsIHsgcGFzc2l2ZTogZmFsc2UgfSk7XG4gICAgY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3RvdWNobW92ZScsIHRoaXMub25DYW52YXNUb3VjaE1vdmUsIHsgcGFzc2l2ZTogZmFsc2UgfSk7XG4gICAgY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3RvdWNoZW5kJywgdGhpcy5vbkNhbnZhc1RvdWNoRW5kLCB7IHBhc3NpdmU6IGZhbHNlIH0pO1xuICAgIGNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCd0b3VjaGNhbmNlbCcsIHRoaXMub25DYW52YXNUb3VjaEVuZCwgeyBwYXNzaXZlOiBmYWxzZSB9KTtcblxuICAgIC8vIEJvdHRvbS1sZWZ0IHN0cmluZyBzd2lwZSBhcmVhIChzdG9wcyBwcm9wYWdhdGlvbiBzbyB0b3VjaGVzIG5ldmVyIG1vdmUgdGhlIHBsYXllcilcbiAgICBpZiAoc3dpcGVQYWQpIHtcbiAgICAgIHN3aXBlUGFkLmFkZEV2ZW50TGlzdGVuZXIoJ3RvdWNoc3RhcnQnLCB0aGlzLm9uUGFkVG91Y2hTdGFydCwgeyBwYXNzaXZlOiBmYWxzZSB9KTtcbiAgICAgIHN3aXBlUGFkLmFkZEV2ZW50TGlzdGVuZXIoJ3RvdWNobW92ZScsIHRoaXMub25QYWRUb3VjaE1vdmUsIHsgcGFzc2l2ZTogZmFsc2UgfSk7XG4gICAgICBzd2lwZVBhZC5hZGRFdmVudExpc3RlbmVyKCd0b3VjaGVuZCcsIHRoaXMub25QYWRUb3VjaEVuZCwgeyBwYXNzaXZlOiBmYWxzZSB9KTtcbiAgICAgIHN3aXBlUGFkLmFkZEV2ZW50TGlzdGVuZXIoJ3RvdWNoY2FuY2VsJywgdGhpcy5vblBhZFRvdWNoRW5kLCB7IHBhc3NpdmU6IGZhbHNlIH0pO1xuICAgICAgc3dpcGVQYWQuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLm9uUGFkUG9pbnRlckRvd24pO1xuICAgICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJtb3ZlJywgdGhpcy5vblBhZFBvaW50ZXJNb3ZlKTtcbiAgICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVydXAnLCB0aGlzLm9uUGFkUG9pbnRlclVwKTtcbiAgICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyY2FuY2VsJywgdGhpcy5vblBhZFBvaW50ZXJVcCk7XG4gICAgfVxuXG4gICAgLy8gRW5zdXJlIGdlbmVyaWMgcGxhdGZvcm0gdG91Y2ggb3ZlcmxheSBzdGF5cyBoaWRkZW4gaW4gZmF2b3Igb2YgY3VzdG9tIHRvdWNoIGNvbnRyb2xzXG4gICAgc2V0VG91Y2hDb250cm9scyhudWxsKTtcbiAgfVxuXG4gIHNldEdhbWVwbGF5QWN0aXZlKGFjdGl2ZTogYm9vbGVhbik6IHZvaWQge1xuICAgIHRoaXMuZW5hYmxlZCA9IGFjdGl2ZTtcbiAgICBzZXRUb3VjaENvbnRyb2xzKG51bGwpO1xuICAgIGlmICghYWN0aXZlKSB7XG4gICAgICB0aGlzLmNsZWFyQWxsSW5wdXRzKCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBjbGVhckFsbElucHV0cygpOiB2b2lkIHtcbiAgICB0aGlzLmtleXMuY2xlYXIoKTtcbiAgICB0aGlzLndoZWVsUmVlbEluID0gMDtcbiAgICB0aGlzLndoZWVsUmVlbE91dCA9IDA7XG4gICAgdGhpcy5tb3VzZU1vdmluZyA9IGZhbHNlO1xuICAgIHRoaXMubW91c2VSb3RhdGluZyA9IGZhbHNlO1xuICAgIHRoaXMuY2FudmFzVG91Y2hlcy5jbGVhcigpO1xuICAgIHRoaXMudHdvRmluZ2VyQWN0aXZlID0gZmFsc2U7XG4gICAgdGhpcy5yZXNldFBhZFN0YXRlKCk7XG4gIH1cblxuICBwcml2YXRlIG1hcmtUb3VjaERldGVjdGVkKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5pc1RvdWNoRGV2aWNlKSB7XG4gICAgICB0aGlzLmlzVG91Y2hEZXZpY2UgPSB0cnVlO1xuICAgICAgdGhpcy5vcHRzLm9uVG91Y2hEZXRlY3RlZD8uKCk7XG4gICAgfVxuICB9XG5cbiAgZ2V0Q2FtZXJhWWF3T2Zmc2V0KCk6IG51bWJlciB7XG4gICAgcmV0dXJuIHRoaXMuY2FtZXJhWWF3T2Zmc2V0O1xuICB9XG5cbiAgZ2V0Q2FtZXJhUGl0Y2hPZmZzZXQoKTogbnVtYmVyIHtcbiAgICByZXR1cm4gdGhpcy5jYW1lcmFQaXRjaE9mZnNldDtcbiAgfVxuXG4gIHJlc2V0Q2FtZXJhKCk6IHZvaWQge1xuICAgIHRoaXMuY2FtZXJhWWF3T2Zmc2V0ID0gMDtcbiAgICB0aGlzLmNhbWVyYVBpdGNoT2Zmc2V0ID0gMDtcbiAgfVxuXG4gIHByaXZhdGUgb25Db250ZXh0TWVudSA9IChlOiBNb3VzZUV2ZW50KTogdm9pZCA9PiB7XG4gICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICB9O1xuXG4gIHByaXZhdGUgb25LZXlEb3duID0gKGU6IEtleWJvYXJkRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZW5hYmxlZCkgcmV0dXJuO1xuICAgIGlmIChbJ0Fycm93VXAnLCAnQXJyb3dEb3duJywgJ0Fycm93TGVmdCcsICdBcnJvd1JpZ2h0JywgJ1NwYWNlJ10uaW5jbHVkZXMoZS5jb2RlKSkge1xuICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgIH1cbiAgICBpZiAoZS5jb2RlID09PSAnS2V5UicgJiYgIWUucmVwZWF0KSB7XG4gICAgICB0aGlzLm9wdHMub25SZXNldEtleT8uKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRoaXMua2V5cy5hZGQoZS5jb2RlKTtcbiAgfTtcblxuICBwcml2YXRlIG9uS2V5VXAgPSAoZTogS2V5Ym9hcmRFdmVudCk6IHZvaWQgPT4ge1xuICAgIHRoaXMua2V5cy5kZWxldGUoZS5jb2RlKTtcbiAgfTtcblxuICBwcml2YXRlIG9uQmx1ciA9ICgpOiB2b2lkID0+IHtcbiAgICB0aGlzLmNsZWFyQWxsSW5wdXRzKCk7XG4gIH07XG5cbiAgcHJpdmF0ZSBvbldoZWVsID0gKGU6IFdoZWVsRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZW5hYmxlZCkgcmV0dXJuO1xuICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAvLyBNb3VzZSB3aGVlbCBET1dOIChkZWx0YVkgPiAwKSA9PiBSZWVsIGluIChcdTdDRjhcdTMwOTJcdTVGMTVcdTMwNEYpXG4gICAgLy8gTW91c2Ugd2hlZWwgVVAgKGRlbHRhWSA8IDApID0+IExldCBvdXQgKFx1N0NGOFx1MzA5Mlx1NEYzOFx1MzA3MFx1MzA1OSlcbiAgICBjb25zdCBtYWcgPSBNYXRoLm1pbigyLjIsIE1hdGgubWF4KDAuNDUsIE1hdGguYWJzKGUuZGVsdGFZKSAvIDEwMCkpO1xuICAgIGlmIChlLmRlbHRhWSA+IDApIHtcbiAgICAgIHRoaXMud2hlZWxSZWVsSW4gPSBNYXRoLm1pbigyLjUsIHRoaXMud2hlZWxSZWVsSW4gKyBtYWcgKiAwLjU1KTtcbiAgICB9IGVsc2UgaWYgKGUuZGVsdGFZIDwgMCkge1xuICAgICAgdGhpcy53aGVlbFJlZWxPdXQgPSBNYXRoLm1pbigyLjUsIHRoaXMud2hlZWxSZWVsT3V0ICsgbWFnICogMC41NSk7XG4gICAgfVxuICB9O1xuXG4gIC8vIC0tLSBNb3VzZSBQb2ludGVyIEV2ZW50cyAobm9uLXRvdWNoKSAtLS1cbiAgcHJpdmF0ZSBvbkNhbnZhc1BvaW50ZXJEb3duID0gKGU6IFBvaW50ZXJFdmVudCk6IHZvaWQgPT4ge1xuICAgIGlmICghdGhpcy5lbmFibGVkKSByZXR1cm47XG4gICAgaWYgKGUucG9pbnRlclR5cGUgPT09ICd0b3VjaCcpIHtcbiAgICAgIHRoaXMubWFya1RvdWNoRGV0ZWN0ZWQoKTtcbiAgICAgIHJldHVybjsgLy8gSGFuZGxlZCBieSBuYXRpdmUgbXVsdGktdG91Y2ggbGlzdGVuZXJzXG4gICAgfVxuICAgIGlmIChlLmJ1dHRvbiA9PT0gMCkge1xuICAgICAgdGhpcy5tb3VzZU1vdmluZyA9IHRydWU7XG4gICAgICB0aGlzLm1vdXNlWCA9IGUuY2xpZW50WDtcbiAgICAgIHRoaXMubW91c2VZID0gZS5jbGllbnRZO1xuICAgIH0gZWxzZSBpZiAoZS5idXR0b24gPT09IDIpIHtcbiAgICAgIHRoaXMubW91c2VSb3RhdGluZyA9IHRydWU7XG4gICAgICB0aGlzLmxhc3RNb3VzZVggPSBlLmNsaWVudFg7XG4gICAgICB0aGlzLmxhc3RNb3VzZVkgPSBlLmNsaWVudFk7XG4gICAgfVxuICB9O1xuXG4gIHByaXZhdGUgb25XaW5kb3dQb2ludGVyTW92ZSA9IChlOiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZW5hYmxlZCB8fCBlLnBvaW50ZXJUeXBlID09PSAndG91Y2gnKSByZXR1cm47XG4gICAgaWYgKHRoaXMubW91c2VNb3ZpbmcpIHtcbiAgICAgIGlmICgoZS5idXR0b25zICYgMSkgPT09IDApIHtcbiAgICAgICAgdGhpcy5tb3VzZU1vdmluZyA9IGZhbHNlO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5tb3VzZVggPSBlLmNsaWVudFg7XG4gICAgICAgIHRoaXMubW91c2VZID0gZS5jbGllbnRZO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAodGhpcy5tb3VzZVJvdGF0aW5nKSB7XG4gICAgICBpZiAoKGUuYnV0dG9ucyAmIDIpID09PSAwKSB7XG4gICAgICAgIHRoaXMubW91c2VSb3RhdGluZyA9IGZhbHNlO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgY29uc3QgZHggPSBlLmNsaWVudFggLSB0aGlzLmxhc3RNb3VzZVg7XG4gICAgICAgIGNvbnN0IGR5ID0gZS5jbGllbnRZIC0gdGhpcy5sYXN0TW91c2VZO1xuICAgICAgICB0aGlzLmxhc3RNb3VzZVggPSBlLmNsaWVudFg7XG4gICAgICAgIHRoaXMubGFzdE1vdXNlWSA9IGUuY2xpZW50WTtcbiAgICAgICAgdGhpcy5jYW1lcmFZYXdPZmZzZXQgLT0gZHggKiAwLjAwNTtcbiAgICAgICAgdGhpcy5jYW1lcmFQaXRjaE9mZnNldCA9IGNsYW1wKHRoaXMuY2FtZXJhUGl0Y2hPZmZzZXQgLSBkeSAqIDAuMDA0LCBNSU5fUElUQ0hfT0ZGU0VULCBNQVhfUElUQ0hfT0ZGU0VUKTtcbiAgICAgIH1cbiAgICB9XG4gIH07XG5cbiAgcHJpdmF0ZSBvbldpbmRvd1BvaW50ZXJVcCA9IChlOiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoZS5wb2ludGVyVHlwZSA9PT0gJ3RvdWNoJykgcmV0dXJuO1xuICAgIGlmIChlLmJ1dHRvbiA9PT0gMCB8fCAoZS5idXR0b25zICYgMSkgPT09IDApIHtcbiAgICAgIHRoaXMubW91c2VNb3ZpbmcgPSBmYWxzZTtcbiAgICB9XG4gICAgaWYgKGUuYnV0dG9uID09PSAyIHx8IChlLmJ1dHRvbnMgJiAyKSA9PT0gMCkge1xuICAgICAgdGhpcy5tb3VzZVJvdGF0aW5nID0gZmFsc2U7XG4gICAgfVxuICB9O1xuXG4gIC8vIC0tLSBNdWx0aS1Ub3VjaCBFdmVudHMgb24gQ2FudmFzICgxIGZpbmdlciA9IG1vdmUsIDIgZmluZ2VycyA9IHJvdGF0ZSkgLS0tXG4gIHByaXZhdGUgb25DYW52YXNUb3VjaFN0YXJ0ID0gKGU6IFRvdWNoRXZlbnQpOiB2b2lkID0+IHtcbiAgICB0aGlzLm1hcmtUb3VjaERldGVjdGVkKCk7XG4gICAgaWYgKCF0aGlzLmVuYWJsZWQpIHJldHVybjtcbiAgICBlLnByZXZlbnREZWZhdWx0KCk7XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGUuY2hhbmdlZFRvdWNoZXMubGVuZ3RoOyBpKyspIHtcbiAgICAgIGNvbnN0IHQgPSBlLmNoYW5nZWRUb3VjaGVzW2ldO1xuICAgICAgdGhpcy5jYW52YXNUb3VjaGVzLnNldCh0LmlkZW50aWZpZXIsIHtcbiAgICAgICAgc3RhcnRYOiB0LmNsaWVudFgsXG4gICAgICAgIHN0YXJ0WTogdC5jbGllbnRZLFxuICAgICAgICB4OiB0LmNsaWVudFgsXG4gICAgICAgIHk6IHQuY2xpZW50WSxcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIGlmICh0aGlzLmNhbnZhc1RvdWNoZXMuc2l6ZSA+PSAyKSB7XG4gICAgICB0aGlzLnN5bmNUd29GaW5nZXJNaWRwb2ludCgpO1xuICAgICAgdGhpcy50d29GaW5nZXJBY3RpdmUgPSB0cnVlO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnR3b0ZpbmdlckFjdGl2ZSA9IGZhbHNlO1xuICAgIH1cbiAgfTtcblxuICBwcml2YXRlIG9uQ2FudmFzVG91Y2hNb3ZlID0gKGU6IFRvdWNoRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZW5hYmxlZCkgcmV0dXJuO1xuICAgIGUucHJldmVudERlZmF1bHQoKTtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgZS5jaGFuZ2VkVG91Y2hlcy5sZW5ndGg7IGkrKykge1xuICAgICAgY29uc3QgdCA9IGUuY2hhbmdlZFRvdWNoZXNbaV07XG4gICAgICBjb25zdCByZWMgPSB0aGlzLmNhbnZhc1RvdWNoZXMuZ2V0KHQuaWRlbnRpZmllcik7XG4gICAgICBpZiAocmVjKSB7XG4gICAgICAgIHJlYy54ID0gdC5jbGllbnRYO1xuICAgICAgICByZWMueSA9IHQuY2xpZW50WTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAodGhpcy5jYW52YXNUb3VjaGVzLnNpemUgPj0gMikge1xuICAgICAgY29uc3QgaXRlciA9IHRoaXMuY2FudmFzVG91Y2hlcy52YWx1ZXMoKTtcbiAgICAgIGNvbnN0IGEgPSBpdGVyLm5leHQoKS52YWx1ZTtcbiAgICAgIGNvbnN0IGIgPSBpdGVyLm5leHQoKS52YWx1ZTtcbiAgICAgIGlmIChhICYmIGIpIHtcbiAgICAgICAgY29uc3QgbWlkWCA9IChhLnggKyBiLngpICogMC41O1xuICAgICAgICBjb25zdCBtaWRZID0gKGEueSArIGIueSkgKiAwLjU7XG4gICAgICAgIGlmICh0aGlzLnR3b0ZpbmdlckFjdGl2ZSkge1xuICAgICAgICAgIGNvbnN0IGR4ID0gbWlkWCAtIHRoaXMubGFzdFR3b0Zpbmdlck1pZFg7XG4gICAgICAgICAgY29uc3QgZHkgPSBtaWRZIC0gdGhpcy5sYXN0VHdvRmluZ2VyTWlkWTtcbiAgICAgICAgICB0aGlzLmNhbWVyYVlhd09mZnNldCAtPSBkeCAqIDAuMDA2O1xuICAgICAgICAgIHRoaXMuY2FtZXJhUGl0Y2hPZmZzZXQgPSBjbGFtcCh0aGlzLmNhbWVyYVBpdGNoT2Zmc2V0IC0gZHkgKiAwLjAwNDUsIE1JTl9QSVRDSF9PRkZTRVQsIE1BWF9QSVRDSF9PRkZTRVQpO1xuICAgICAgICB9XG4gICAgICAgIHRoaXMubGFzdFR3b0Zpbmdlck1pZFggPSBtaWRYO1xuICAgICAgICB0aGlzLmxhc3RUd29GaW5nZXJNaWRZID0gbWlkWTtcbiAgICAgICAgdGhpcy50d29GaW5nZXJBY3RpdmUgPSB0cnVlO1xuICAgICAgfVxuICAgIH1cbiAgfTtcblxuICBwcml2YXRlIG9uQ2FudmFzVG91Y2hFbmQgPSAoZTogVG91Y2hFdmVudCk6IHZvaWQgPT4ge1xuICAgIGlmICghdGhpcy5lbmFibGVkKSByZXR1cm47XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBlLmNoYW5nZWRUb3VjaGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgICB0aGlzLmNhbnZhc1RvdWNoZXMuZGVsZXRlKGUuY2hhbmdlZFRvdWNoZXNbaV0uaWRlbnRpZmllcik7XG4gICAgfVxuICAgIGlmICh0aGlzLmNhbnZhc1RvdWNoZXMuc2l6ZSA8IDIpIHtcbiAgICAgIHRoaXMudHdvRmluZ2VyQWN0aXZlID0gZmFsc2U7XG4gICAgICAvLyBSZS1hbmNob3IgcmVtYWluaW5nIHNpbmdsZSBmaW5nZXIgc28gbW92ZW1lbnQgZG9lcyBub3QganVtcCBhZnRlciBsaWZ0aW5nIDJuZCBmaW5nZXJcbiAgICAgIGlmICh0aGlzLmNhbnZhc1RvdWNoZXMuc2l6ZSA9PT0gMSkge1xuICAgICAgICBjb25zdCByZW1haW5pbmcgPSB0aGlzLmNhbnZhc1RvdWNoZXMudmFsdWVzKCkubmV4dCgpLnZhbHVlO1xuICAgICAgICBpZiAocmVtYWluaW5nKSB7XG4gICAgICAgICAgcmVtYWluaW5nLnN0YXJ0WCA9IHJlbWFpbmluZy54O1xuICAgICAgICAgIHJlbWFpbmluZy5zdGFydFkgPSByZW1haW5pbmcueTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnN5bmNUd29GaW5nZXJNaWRwb2ludCgpO1xuICAgIH1cbiAgfTtcblxuICBwcml2YXRlIHN5bmNUd29GaW5nZXJNaWRwb2ludCgpOiB2b2lkIHtcbiAgICBjb25zdCBpdGVyID0gdGhpcy5jYW52YXNUb3VjaGVzLnZhbHVlcygpO1xuICAgIGNvbnN0IGEgPSBpdGVyLm5leHQoKS52YWx1ZTtcbiAgICBjb25zdCBiID0gaXRlci5uZXh0KCkudmFsdWU7XG4gICAgaWYgKGEgJiYgYikge1xuICAgICAgdGhpcy5sYXN0VHdvRmluZ2VyTWlkWCA9IChhLnggKyBiLngpICogMC41O1xuICAgICAgdGhpcy5sYXN0VHdvRmluZ2VyTWlkWSA9IChhLnkgKyBiLnkpICogMC41O1xuICAgIH1cbiAgfVxuXG4gIC8vIC0tLSBCb3R0b20tTGVmdCBTdHJpbmcgU3dpcGUgQXJlYSAtLS1cbiAgcHJpdmF0ZSB1cGRhdGVQYWRGcm9tQ2xpZW50WShjbGllbnRZOiBudW1iZXIpOiB2b2lkIHtcbiAgICBjb25zdCBwYWQgPSB0aGlzLm9wdHMuc3dpcGVQYWQ7XG4gICAgaWYgKCFwYWQpIHJldHVybjtcbiAgICBjb25zdCByZWN0ID0gcGFkLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGNvbnN0IGNlbnRlclkgPSByZWN0LnRvcCArIHJlY3QuaGVpZ2h0ICogMC41O1xuICAgIGNvbnN0IGRyYWdEZWx0YSA9IGNsaWVudFkgLSB0aGlzLnBhZFN0YXJ0WTtcblxuICAgIC8vIFN1cHBvcnRzIGJvdGggc3dpcGluZyB1cC9kb3duIGZyb20gdG91Y2hzdGFydCBhbmQgc2xpZGluZyB0byB0b3AvYm90dG9tIG9mIHBhZFxuICAgIGNvbnN0IG5vcm0gPVxuICAgICAgTWF0aC5hYnMoZHJhZ0RlbHRhKSA+IDEwXG4gICAgICAgID8gY2xhbXAoZHJhZ0RlbHRhIC8gNDIsIC0xLCAxKVxuICAgICAgICA6IGNsYW1wKChjbGllbnRZIC0gY2VudGVyWSkgLyAocmVjdC5oZWlnaHQgKiAwLjQpLCAtMSwgMSk7XG5cbiAgICBpZiAobm9ybSA8IC0wLjE0KSB7XG4gICAgICB0aGlzLnN3aXBlUmVlbE91dCA9IE1hdGgubWluKDEuMjUsIC1ub3JtICogMS4xNSk7XG4gICAgICB0aGlzLnN3aXBlUmVlbEluID0gMDtcbiAgICAgIHBhZC5kYXRhc2V0LmRpciA9ICd1cCc7XG4gICAgfSBlbHNlIGlmIChub3JtID4gMC4xNCkge1xuICAgICAgdGhpcy5zd2lwZVJlZWxJbiA9IE1hdGgubWluKDEuMjUsIG5vcm0gKiAxLjE1KTtcbiAgICAgIHRoaXMuc3dpcGVSZWVsT3V0ID0gMDtcbiAgICAgIHBhZC5kYXRhc2V0LmRpciA9ICdkb3duJztcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5zd2lwZVJlZWxJbiA9IDA7XG4gICAgICB0aGlzLnN3aXBlUmVlbE91dCA9IDA7XG4gICAgICBkZWxldGUgcGFkLmRhdGFzZXQuZGlyO1xuICAgIH1cblxuICAgIGlmICh0aGlzLm9wdHMuc3dpcGVUaHVtYikge1xuICAgICAgdGhpcy5vcHRzLnN3aXBlVGh1bWIuc3R5bGUudHJhbnNmb3JtID0gYHRyYW5zbGF0ZVkoJHsobm9ybSAqIDM2KS50b0ZpeGVkKDEpfXB4KWA7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZXNldFBhZFN0YXRlKCk6IHZvaWQge1xuICAgIHRoaXMucGFkQWN0aXZlID0gZmFsc2U7XG4gICAgdGhpcy5wYWRUb3VjaElkID0gbnVsbDtcbiAgICB0aGlzLnBhZFBvaW50ZXJJZCA9IG51bGw7XG4gICAgdGhpcy5zd2lwZVJlZWxJbiA9IDA7XG4gICAgdGhpcy5zd2lwZVJlZWxPdXQgPSAwO1xuICAgIGlmICh0aGlzLm9wdHMuc3dpcGVQYWQpIHtcbiAgICAgIGRlbGV0ZSB0aGlzLm9wdHMuc3dpcGVQYWQuZGF0YXNldC5kaXI7XG4gICAgfVxuICAgIGlmICh0aGlzLm9wdHMuc3dpcGVUaHVtYikge1xuICAgICAgdGhpcy5vcHRzLnN3aXBlVGh1bWIuc3R5bGUudHJhbnNmb3JtID0gJ3RyYW5zbGF0ZVkoMHB4KSc7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBvblBhZFRvdWNoU3RhcnQgPSAoZTogVG91Y2hFdmVudCk6IHZvaWQgPT4ge1xuICAgIHRoaXMubWFya1RvdWNoRGV0ZWN0ZWQoKTtcbiAgICBlLnN0b3BQcm9wYWdhdGlvbigpO1xuICAgIGlmICghdGhpcy5lbmFibGVkKSByZXR1cm47XG4gICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgIGNvbnN0IHQgPSBlLmNoYW5nZWRUb3VjaGVzWzBdO1xuICAgIGlmICghdCkgcmV0dXJuO1xuICAgIHRoaXMucGFkQWN0aXZlID0gdHJ1ZTtcbiAgICB0aGlzLnBhZFRvdWNoSWQgPSB0LmlkZW50aWZpZXI7XG4gICAgdGhpcy5wYWRTdGFydFkgPSB0LmNsaWVudFk7XG4gICAgdGhpcy51cGRhdGVQYWRGcm9tQ2xpZW50WSh0LmNsaWVudFkpO1xuICB9O1xuXG4gIHByaXZhdGUgb25QYWRUb3VjaE1vdmUgPSAoZTogVG91Y2hFdmVudCk6IHZvaWQgPT4ge1xuICAgIGUuc3RvcFByb3BhZ2F0aW9uKCk7XG4gICAgaWYgKCF0aGlzLmVuYWJsZWQgfHwgIXRoaXMucGFkQWN0aXZlIHx8IHRoaXMucGFkVG91Y2hJZCA9PT0gbnVsbCkgcmV0dXJuO1xuICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGUuY2hhbmdlZFRvdWNoZXMubGVuZ3RoOyBpKyspIHtcbiAgICAgIGNvbnN0IHQgPSBlLmNoYW5nZWRUb3VjaGVzW2ldO1xuICAgICAgaWYgKHQuaWRlbnRpZmllciA9PT0gdGhpcy5wYWRUb3VjaElkKSB7XG4gICAgICAgIHRoaXMudXBkYXRlUGFkRnJvbUNsaWVudFkodC5jbGllbnRZKTtcbiAgICAgICAgYnJlYWs7XG4gICAgICB9XG4gICAgfVxuICB9O1xuXG4gIHByaXZhdGUgb25QYWRUb3VjaEVuZCA9IChlOiBUb3VjaEV2ZW50KTogdm9pZCA9PiB7XG4gICAgZS5zdG9wUHJvcGFnYXRpb24oKTtcbiAgICBpZiAodGhpcy5wYWRUb3VjaElkID09PSBudWxsKSByZXR1cm47XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBlLmNoYW5nZWRUb3VjaGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgICBpZiAoZS5jaGFuZ2VkVG91Y2hlc1tpXS5pZGVudGlmaWVyID09PSB0aGlzLnBhZFRvdWNoSWQpIHtcbiAgICAgICAgdGhpcy5yZXNldFBhZFN0YXRlKCk7XG4gICAgICAgIGJyZWFrO1xuICAgICAgfVxuICAgIH1cbiAgfTtcblxuICBwcml2YXRlIG9uUGFkUG9pbnRlckRvd24gPSAoZTogUG9pbnRlckV2ZW50KTogdm9pZCA9PiB7XG4gICAgZS5zdG9wUHJvcGFnYXRpb24oKTtcbiAgICBpZiAoIXRoaXMuZW5hYmxlZCB8fCBlLnBvaW50ZXJUeXBlID09PSAndG91Y2gnKSByZXR1cm47XG4gICAgdGhpcy5wYWRBY3RpdmUgPSB0cnVlO1xuICAgIHRoaXMucGFkUG9pbnRlcklkID0gZS5wb2ludGVySWQ7XG4gICAgdGhpcy5wYWRTdGFydFkgPSBlLmNsaWVudFk7XG4gICAgdGhpcy51cGRhdGVQYWRGcm9tQ2xpZW50WShlLmNsaWVudFkpO1xuICB9O1xuXG4gIHByaXZhdGUgb25QYWRQb2ludGVyTW92ZSA9IChlOiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICBpZiAoIXRoaXMuZW5hYmxlZCB8fCAhdGhpcy5wYWRBY3RpdmUgfHwgZS5wb2ludGVyVHlwZSA9PT0gJ3RvdWNoJyB8fCBlLnBvaW50ZXJJZCAhPT0gdGhpcy5wYWRQb2ludGVySWQpIHtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgdGhpcy51cGRhdGVQYWRGcm9tQ2xpZW50WShlLmNsaWVudFkpO1xuICB9O1xuXG4gIHByaXZhdGUgb25QYWRQb2ludGVyVXAgPSAoZTogUG9pbnRlckV2ZW50KTogdm9pZCA9PiB7XG4gICAgaWYgKGUucG9pbnRlclR5cGUgPT09ICd0b3VjaCcgfHwgZS5wb2ludGVySWQgIT09IHRoaXMucGFkUG9pbnRlcklkKSByZXR1cm47XG4gICAgdGhpcy5yZXNldFBhZFN0YXRlKCk7XG4gIH07XG5cbiAgc2FtcGxlKGR0OiBudW1iZXIpOiBTaW1JbnB1dCB7XG4gICAgbGV0IG1vdmVYID0gMDtcbiAgICBsZXQgbW92ZVogPSAwO1xuXG4gICAgLy8gS2V5Ym9hcmQgbW92ZW1lbnQgKFdBU0QgLyBBcnJvd3MpXG4gICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleUEnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd0xlZnQnKSkgbW92ZVggLT0gMTtcbiAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5RCcpIHx8IHRoaXMua2V5cy5oYXMoJ0Fycm93UmlnaHQnKSkgbW92ZVggKz0gMTtcbiAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5VycpIHx8IHRoaXMua2V5cy5oYXMoJ0Fycm93VXAnKSkgbW92ZVogKz0gMTtcbiAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5UycpIHx8IHRoaXMua2V5cy5oYXMoJ0Fycm93RG93bicpKSBtb3ZlWiAtPSAxO1xuXG4gICAgLy8gS2V5Ym9hcmQgY2FtZXJhIHJvdGF0aW9uIChJSktMICsgWi9DIGZvciB5YXcpXG4gICAgY29uc3Qga2V5WWF3U3BlZWQgPSAxLjk7XG4gICAgY29uc3Qga2V5UGl0Y2hTcGVlZCA9IDEuMjtcbiAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5SicpIHx8IHRoaXMua2V5cy5oYXMoJ0tleVonKSkgdGhpcy5jYW1lcmFZYXdPZmZzZXQgKz0ga2V5WWF3U3BlZWQgKiBkdDtcbiAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5TCcpIHx8IHRoaXMua2V5cy5oYXMoJ0tleUMnKSkgdGhpcy5jYW1lcmFZYXdPZmZzZXQgLT0ga2V5WWF3U3BlZWQgKiBkdDtcbiAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5SScpKSB7XG4gICAgICB0aGlzLmNhbWVyYVBpdGNoT2Zmc2V0ID0gY2xhbXAodGhpcy5jYW1lcmFQaXRjaE9mZnNldCArIGtleVBpdGNoU3BlZWQgKiBkdCwgTUlOX1BJVENIX09GRlNFVCwgTUFYX1BJVENIX09GRlNFVCk7XG4gICAgfVxuICAgIGlmICh0aGlzLmtleXMuaGFzKCdLZXlLJykpIHtcbiAgICAgIHRoaXMuY2FtZXJhUGl0Y2hPZmZzZXQgPSBjbGFtcCh0aGlzLmNhbWVyYVBpdGNoT2Zmc2V0IC0ga2V5UGl0Y2hTcGVlZCAqIGR0LCBNSU5fUElUQ0hfT0ZGU0VULCBNQVhfUElUQ0hfT0ZGU0VUKTtcbiAgICB9XG5cbiAgICAvLyBMZWZ0LWNsaWNrIGhvbGQvZHJhZyBtb3ZlbWVudCAoY2FtZXJhLXJlbGF0aXZlIGRpcmVjdGlvbiBmcm9tIHNjcmVlbiBjZW50ZXIpXG4gICAgaWYgKHRoaXMubW91c2VNb3ZpbmcpIHtcbiAgICAgIGNvbnN0IGN4ID0gd2luZG93LmlubmVyV2lkdGggKiAwLjU7XG4gICAgICBjb25zdCBjeSA9IHdpbmRvdy5pbm5lckhlaWdodCAqIDAuNTY7XG4gICAgICBjb25zdCBkeCA9IHRoaXMubW91c2VYIC0gY3g7XG4gICAgICBjb25zdCBkeSA9IHRoaXMubW91c2VZIC0gY3k7XG4gICAgICBjb25zdCBkaXN0ID0gTWF0aC5oeXBvdChkeCwgZHkpO1xuICAgICAgaWYgKGRpc3QgPCAxNCkge1xuICAgICAgICBtb3ZlWiArPSAwLjY1O1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgY29uc3QgcmFkaXVzID0gTWF0aC5tYXgoNjAsIE1hdGgubWluKHdpbmRvdy5pbm5lcldpZHRoLCB3aW5kb3cuaW5uZXJIZWlnaHQpICogMC4xOCk7XG4gICAgICAgIGNvbnN0IG1hZyA9IE1hdGgubWluKDEsIGRpc3QgLyByYWRpdXMpO1xuICAgICAgICBtb3ZlWCArPSAoZHggLyBkaXN0KSAqIG1hZztcbiAgICAgICAgbW92ZVogKz0gKC1keSAvIGRpc3QpICogbWFnO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIDEtZmluZ2VyIHRvdWNoIG1vdmVtZW50IG9uIGNhbnZhcyAob3V0c2lkZSBzd2lwZSBwYWQsIGFuZCBub3QgZHVyaW5nIDItZmluZ2VyIHJvdGF0ZSlcbiAgICBpZiAodGhpcy5jYW52YXNUb3VjaGVzLnNpemUgPT09IDEgJiYgIXRoaXMudHdvRmluZ2VyQWN0aXZlKSB7XG4gICAgICBjb25zdCB0ID0gdGhpcy5jYW52YXNUb3VjaGVzLnZhbHVlcygpLm5leHQoKS52YWx1ZTtcbiAgICAgIGlmICh0KSB7XG4gICAgICAgIGNvbnN0IGR4ID0gdC54IC0gdC5zdGFydFg7XG4gICAgICAgIGNvbnN0IGR5ID0gdC55IC0gdC5zdGFydFk7XG4gICAgICAgIGNvbnN0IGRyYWdEaXN0ID0gTWF0aC5oeXBvdChkeCwgZHkpO1xuICAgICAgICBpZiAoZHJhZ0Rpc3QgPiAxMCkge1xuICAgICAgICAgIGNvbnN0IG1hZyA9IE1hdGgubWluKDEsIGRyYWdEaXN0IC8gNTIpO1xuICAgICAgICAgIG1vdmVYICs9IChkeCAvIGRyYWdEaXN0KSAqIG1hZztcbiAgICAgICAgICBtb3ZlWiArPSAoLWR5IC8gZHJhZ0Rpc3QpICogbWFnO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIC8vIEdlbnRsZSB0YXAtYW5kLWhvbGQgc3RlZXJpbmcgcmVsYXRpdmUgdG8gc2NyZWVuIGNlbnRlclxuICAgICAgICAgIGNvbnN0IGN4ID0gd2luZG93LmlubmVyV2lkdGggKiAwLjU7XG4gICAgICAgICAgY29uc3QgY3kgPSB3aW5kb3cuaW5uZXJIZWlnaHQgKiAwLjU2O1xuICAgICAgICAgIGNvbnN0IHNkeCA9IHQueCAtIGN4O1xuICAgICAgICAgIGNvbnN0IHNkeSA9IHQueSAtIGN5O1xuICAgICAgICAgIGNvbnN0IHNkaXN0ID0gTWF0aC5oeXBvdChzZHgsIHNkeSk7XG4gICAgICAgICAgaWYgKHNkaXN0ID4gMTQpIHtcbiAgICAgICAgICAgIGNvbnN0IG1hZyA9IE1hdGgubWluKDAuODUsIHNkaXN0IC8gMTIwKTtcbiAgICAgICAgICAgIG1vdmVYICs9IChzZHggLyBzZGlzdCkgKiBtYWc7XG4gICAgICAgICAgICBtb3ZlWiArPSAoLXNkeSAvIHNkaXN0KSAqIG1hZztcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgbW92ZVogKz0gMC41NTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBTdHJpbmcgY29udHJvbHMgKEtleWJvYXJkICsgV2hlZWwgKyBCb3R0b20tbGVmdCBTd2lwZSBQYWQpXG4gICAgbGV0IHJlZWxJbiA9IHRoaXMuc3dpcGVSZWVsSW47XG4gICAgbGV0IHJlZWxPdXQgPSB0aGlzLnN3aXBlUmVlbE91dDtcblxuICAgIGlmICh0aGlzLmtleXMuaGFzKCdTcGFjZScpIHx8IHRoaXMua2V5cy5oYXMoJ0tleVEnKSkge1xuICAgICAgcmVlbEluID0gTWF0aC5tYXgocmVlbEluLCAxKTtcbiAgICB9XG4gICAgaWYgKHRoaXMua2V5cy5oYXMoJ1NoaWZ0TGVmdCcpIHx8IHRoaXMua2V5cy5oYXMoJ1NoaWZ0UmlnaHQnKSB8fCB0aGlzLmtleXMuaGFzKCdLZXlFJykpIHtcbiAgICAgIHJlZWxPdXQgPSBNYXRoLm1heChyZWVsT3V0LCAxKTtcbiAgICB9XG5cbiAgICAvLyBDb25zdW1lIHNtb290aCB3aGVlbCBpbXB1bHNlc1xuICAgIGlmICh0aGlzLndoZWVsUmVlbEluID4gMC4wMSkge1xuICAgICAgcmVlbEluID0gTWF0aC5tYXgocmVlbEluLCBNYXRoLm1pbigxLjQsIHRoaXMud2hlZWxSZWVsSW4gKiAyLjIpKTtcbiAgICAgIHRoaXMud2hlZWxSZWVsSW4gPSBNYXRoLm1heCgwLCB0aGlzLndoZWVsUmVlbEluIC0gZHQgKiAzLjgpO1xuICAgIH1cbiAgICBpZiAodGhpcy53aGVlbFJlZWxPdXQgPiAwLjAxKSB7XG4gICAgICByZWVsT3V0ID0gTWF0aC5tYXgocmVlbE91dCwgTWF0aC5taW4oMS40LCB0aGlzLndoZWVsUmVlbE91dCAqIDIuMikpO1xuICAgICAgdGhpcy53aGVlbFJlZWxPdXQgPSBNYXRoLm1heCgwLCB0aGlzLndoZWVsUmVlbE91dCAtIGR0ICogMy44KTtcbiAgICB9XG5cbiAgICAvLyBIYXJkd2FyZSBHYW1lcGFkIHN1cHBvcnQgKExlZnQgc3RpY2s6IG1vdmUsIFJpZ2h0IHN0aWNrICsgTDEvUjEgKyBELXBhZDogY2FtZXJhIHJvdGF0ZSwgQS9YL1JUOiByZWVsIGluLCBCL1kvTFQ6IHJlZWwgb3V0KVxuICAgIGNvbnN0IHBhZHMgPSBuYXZpZ2F0b3IuZ2V0R2FtZXBhZHMgPyBuYXZpZ2F0b3IuZ2V0R2FtZXBhZHMoKSA6IFtdO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgcGFkcy5sZW5ndGg7IGkrKykge1xuICAgICAgY29uc3QgcGFkID0gcGFkc1tpXTtcbiAgICAgIGlmICghcGFkIHx8ICFwYWQuY29ubmVjdGVkKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IGx4ID0gTWF0aC5hYnMocGFkLmF4ZXNbMF0gPz8gMCkgPiAwLjE2ID8gKHBhZC5heGVzWzBdID8/IDApIDogMDtcbiAgICAgIGNvbnN0IGx5ID0gTWF0aC5hYnMocGFkLmF4ZXNbMV0gPz8gMCkgPiAwLjE2ID8gLShwYWQuYXhlc1sxXSA/PyAwKSA6IDA7XG4gICAgICBjb25zdCByeCA9IE1hdGguYWJzKHBhZC5heGVzWzJdID8/IDApID4gMC4xOCA/IChwYWQuYXhlc1syXSA/PyAwKSA6IDA7XG4gICAgICBjb25zdCByeSA9IE1hdGguYWJzKHBhZC5heGVzWzNdID8/IDApID4gMC4xOCA/IC0ocGFkLmF4ZXNbM10gPz8gMCkgOiAwO1xuXG4gICAgICBpZiAobHggIT09IDAgfHwgbHkgIT09IDApIHtcbiAgICAgICAgbW92ZVggKz0gbHg7XG4gICAgICAgIG1vdmVaICs9IGx5O1xuICAgICAgfVxuXG4gICAgICAvLyBDYW1lcmEgcm90YXRpb246IHJpZ2h0IHN0aWNrICsgTEIoNCkvUkIoNSkgKyBELXBhZCgxMi4uMTUpXG4gICAgICBpZiAocnggIT09IDApIHRoaXMuY2FtZXJhWWF3T2Zmc2V0IC09IHJ4ICogZHQgKiAyLjA7XG4gICAgICBpZiAocnkgIT09IDApIHtcbiAgICAgICAgdGhpcy5jYW1lcmFQaXRjaE9mZnNldCA9IGNsYW1wKHRoaXMuY2FtZXJhUGl0Y2hPZmZzZXQgKyByeSAqIGR0ICogMS4zNSwgTUlOX1BJVENIX09GRlNFVCwgTUFYX1BJVENIX09GRlNFVCk7XG4gICAgICB9XG4gICAgICBpZiAocGFkLmJ1dHRvbnNbNF0/LnByZXNzZWQgfHwgcGFkLmJ1dHRvbnNbMTRdPy5wcmVzc2VkKSB7XG4gICAgICAgIHRoaXMuY2FtZXJhWWF3T2Zmc2V0ICs9IDEuOSAqIGR0O1xuICAgICAgfVxuICAgICAgaWYgKHBhZC5idXR0b25zWzVdPy5wcmVzc2VkIHx8IHBhZC5idXR0b25zWzE1XT8ucHJlc3NlZCkge1xuICAgICAgICB0aGlzLmNhbWVyYVlhd09mZnNldCAtPSAxLjkgKiBkdDtcbiAgICAgIH1cbiAgICAgIGlmIChwYWQuYnV0dG9uc1sxMl0/LnByZXNzZWQpIHtcbiAgICAgICAgdGhpcy5jYW1lcmFQaXRjaE9mZnNldCA9IGNsYW1wKHRoaXMuY2FtZXJhUGl0Y2hPZmZzZXQgKyAxLjIgKiBkdCwgTUlOX1BJVENIX09GRlNFVCwgTUFYX1BJVENIX09GRlNFVCk7XG4gICAgICB9XG4gICAgICBpZiAocGFkLmJ1dHRvbnNbMTNdPy5wcmVzc2VkKSB7XG4gICAgICAgIHRoaXMuY2FtZXJhUGl0Y2hPZmZzZXQgPSBjbGFtcCh0aGlzLmNhbWVyYVBpdGNoT2Zmc2V0IC0gMS4yICogZHQsIE1JTl9QSVRDSF9PRkZTRVQsIE1BWF9QSVRDSF9PRkZTRVQpO1xuICAgICAgfVxuXG4gICAgICAvLyBTdHJpbmcgY29udHJvbHM6IEEoMCksIFgoMiksIFJUKDcpID0+IFJlZWwgaW4gfCBCKDEpLCBZKDMpLCBMVCg2KSA9PiBMZXQgb3V0XG4gICAgICBpZiAocGFkLmJ1dHRvbnNbMF0/LnByZXNzZWQgfHwgcGFkLmJ1dHRvbnNbMl0/LnByZXNzZWQgfHwgKHBhZC5idXR0b25zWzddPy52YWx1ZSA/PyAwKSA+IDAuMjUpIHtcbiAgICAgICAgcmVlbEluID0gTWF0aC5tYXgocmVlbEluLCAxKTtcbiAgICAgIH1cbiAgICAgIGlmIChwYWQuYnV0dG9uc1sxXT8ucHJlc3NlZCB8fCBwYWQuYnV0dG9uc1szXT8ucHJlc3NlZCB8fCAocGFkLmJ1dHRvbnNbNl0/LnZhbHVlID8/IDApID4gMC4yNSkge1xuICAgICAgICByZWVsT3V0ID0gTWF0aC5tYXgocmVlbE91dCwgMSk7XG4gICAgICB9XG4gICAgICBicmVhaztcbiAgICB9XG5cbiAgICBjb25zdCBsZW4gPSBNYXRoLmh5cG90KG1vdmVYLCBtb3ZlWik7XG4gICAgaWYgKGxlbiA+IDEpIHtcbiAgICAgIG1vdmVYIC89IGxlbjtcbiAgICAgIG1vdmVaIC89IGxlbjtcbiAgICB9XG5cbiAgICB0aGlzLm91dElucHV0Lm1vdmVYID0gbW92ZVg7XG4gICAgdGhpcy5vdXRJbnB1dC5tb3ZlWiA9IG1vdmVaO1xuICAgIHRoaXMub3V0SW5wdXQucmVlbEluID0gcmVlbEluO1xuICAgIHRoaXMub3V0SW5wdXQucmVlbE91dCA9IHJlZWxPdXQ7XG4gICAgdGhpcy5vdXRJbnB1dC5sYXVuY2hQcmVzc2VkID0gcmVlbEluID4gMC4xNTtcbiAgICByZXR1cm4gdGhpcy5vdXRJbnB1dDtcbiAgfVxuXG4gIGRpc3Bvc2UoKTogdm9pZCB7XG4gICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCB0aGlzLm9uS2V5RG93bik7XG4gICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ2tleXVwJywgdGhpcy5vbktleVVwKTtcbiAgICB3aW5kb3cucmVtb3ZlRXZlbnRMaXN0ZW5lcignYmx1cicsIHRoaXMub25CbHVyKTtcbiAgICB3aW5kb3cucmVtb3ZlRXZlbnRMaXN0ZW5lcignd2hlZWwnLCB0aGlzLm9uV2hlZWwpO1xuXG4gICAgY29uc3QgeyBjYW52YXMsIHN3aXBlUGFkIH0gPSB0aGlzLm9wdHM7XG4gICAgY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ2NvbnRleHRtZW51JywgdGhpcy5vbkNvbnRleHRNZW51KTtcbiAgICBjYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLm9uQ2FudmFzUG9pbnRlckRvd24pO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMub25XaW5kb3dQb2ludGVyTW92ZSk7XG4gICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHRoaXMub25XaW5kb3dQb2ludGVyVXApO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVyY2FuY2VsJywgdGhpcy5vbldpbmRvd1BvaW50ZXJVcCk7XG5cbiAgICBjYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigndG91Y2hzdGFydCcsIHRoaXMub25DYW52YXNUb3VjaFN0YXJ0KTtcbiAgICBjYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigndG91Y2htb3ZlJywgdGhpcy5vbkNhbnZhc1RvdWNoTW92ZSk7XG4gICAgY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3RvdWNoZW5kJywgdGhpcy5vbkNhbnZhc1RvdWNoRW5kKTtcbiAgICBjYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigndG91Y2hjYW5jZWwnLCB0aGlzLm9uQ2FudmFzVG91Y2hFbmQpO1xuXG4gICAgaWYgKHN3aXBlUGFkKSB7XG4gICAgICBzd2lwZVBhZC5yZW1vdmVFdmVudExpc3RlbmVyKCd0b3VjaHN0YXJ0JywgdGhpcy5vblBhZFRvdWNoU3RhcnQpO1xuICAgICAgc3dpcGVQYWQucmVtb3ZlRXZlbnRMaXN0ZW5lcigndG91Y2htb3ZlJywgdGhpcy5vblBhZFRvdWNoTW92ZSk7XG4gICAgICBzd2lwZVBhZC5yZW1vdmVFdmVudExpc3RlbmVyKCd0b3VjaGVuZCcsIHRoaXMub25QYWRUb3VjaEVuZCk7XG4gICAgICBzd2lwZVBhZC5yZW1vdmVFdmVudExpc3RlbmVyKCd0b3VjaGNhbmNlbCcsIHRoaXMub25QYWRUb3VjaEVuZCk7XG4gICAgICBzd2lwZVBhZC5yZW1vdmVFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIHRoaXMub25QYWRQb2ludGVyRG93bik7XG4gICAgICB3aW5kb3cucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcm1vdmUnLCB0aGlzLm9uUGFkUG9pbnRlck1vdmUpO1xuICAgICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHRoaXMub25QYWRQb2ludGVyVXApO1xuICAgICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJjYW5jZWwnLCB0aGlzLm9uUGFkUG9pbnRlclVwKTtcbiAgICB9XG5cbiAgICBzZXRUb3VjaENvbnRyb2xzKG51bGwpO1xuICB9XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBLaXRlSWQgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBLaXRlUGh5c2ljc1BhcmFtcyB7XG4gIGxpZnRDb2VmZjogbnVtYmVyO1xuICB0aGVybWFsTXVsOiBudW1iZXI7XG4gIGdyYXZpdHk6IG51bWJlcjtcbiAgcnVuTGlmdEJvbnVzOiBudW1iZXI7XG4gIHJlZWxMaWZ0Qm9udXM6IG51bWJlcjtcbiAgd2luZFB1c2g6IG51bWJlcjtcbiAgYWlyRGFtcDogbnVtYmVyO1xuICBtYXhTcGVlZDogbnVtYmVyO1xuICBjbGltYlRyYW5zZmVyOiBudW1iZXI7XG4gIHN3YXlBbXA6IG51bWJlcjtcbiAgcm9sbFNlbnM6IG51bWJlcjtcbiAgcmVlbEluU3BlZWQ6IG51bWJlcjtcbiAgcmVlbE91dFNwZWVkOiBudW1iZXI7XG4gIG1pblRhdXRGYWN0b3I6IG51bWJlcjtcbiAgdGVuc2lvblN0YWJpbGl0eTogbnVtYmVyO1xuICBsYXVuY2hWeTogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEtpdGVUYWlsU3BlYyB7XG4gIGNvbG9yOiBudW1iZXI7XG4gIHdpZHRoOiBudW1iZXI7XG4gIGxlbmd0aDogbnVtYmVyO1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgejogbnVtYmVyO1xuICBwaGFzZTogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEtpdGVTcGVjIHtcbiAgaWQ6IEtpdGVJZDtcbiAgbmFtZTogc3RyaW5nO1xuICBzaG9ydE5hbWU6IHN0cmluZztcbiAgYXJjaGV0eXBlOiBzdHJpbmc7XG4gIHNob3J0QXJjaGV0eXBlOiBzdHJpbmc7XG4gIGRlc2NyaXB0aW9uOiBzdHJpbmc7XG4gIHNlbGVjdEJhbm5lcjogc3RyaW5nO1xuICBhY2NlbnRDb2xvcjogc3RyaW5nO1xuICBtb2RlbFBhdGg6IHN0cmluZztcbiAgbW9kZWxZT2Zmc2V0OiBudW1iZXI7XG4gIHRhaWxzOiBLaXRlVGFpbFNwZWNbXTtcbiAgcGh5c2ljczogS2l0ZVBoeXNpY3NQYXJhbXM7XG59XG5cbmV4cG9ydCBjb25zdCBLSVRFX1NQRUNTOiBSZWNvcmQ8S2l0ZUlkLCBLaXRlU3BlYz4gPSB7XG4gIHdhZGFrbzoge1xuICAgIGlkOiAnd2FkYWtvJyxcbiAgICBuYW1lOiAnXHU1NDhDXHU1MUU3JyxcbiAgICBzaG9ydE5hbWU6ICdcdTU0OENcdTUxRTcnLFxuICAgIGFyY2hldHlwZTogJ1x1MzBEMFx1MzBFOVx1MzBGM1x1MzBCOVx1NTc4QicsXG4gICAgc2hvcnRBcmNoZXR5cGU6ICdcdTMwRDBcdTMwRTlcdTMwRjNcdTMwQjknLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU2M0RBXHU1MjlCXHUzMDY4XHU1Qjg5XHU1QjlBXHU2MDI3XHUzMDZFXHUzMEQwXHUzMEU5XHUzMEYzXHUzMEI5XHUzMDRDXHU4MjZGXHUzMDRGXHU2MjcxXHUzMDQ0XHUzMDg0XHUzMDU5XHUzMDQ0XHU2QTE5XHU2RTk2XHUzMEJGXHUzMEE0XHUzMEQ3JyxcbiAgICBzZWxlY3RCYW5uZXI6ICdcdTU0OENcdTUxRTdcdUZGMDhcdTMwRDBcdTMwRTlcdTMwRjNcdTMwQjlcdTU3OEJcdUZGMDlcdTMwOTJcdTkwNzhcdTYyOUVcdUZGMDFcdTYyNzFcdTMwNDRcdTMwODRcdTMwNTlcdTMwNEZcdTVCODlcdTVCOUFcdTMwNTdcdTMwNUZcdTk4REJcdTg4NENcdUZGMDEnLFxuICAgIGFjY2VudENvbG9yOiAnI2ZmNWI0ZCcsXG4gICAgbW9kZWxQYXRoOiAnYXNzZXRzL21vZGVscy9raXRlLmdsYicsXG4gICAgbW9kZWxZT2Zmc2V0OiAtMC45MixcbiAgICB0YWlsczogW1xuICAgICAgeyBjb2xvcjogMHhmZmQyM2YsIHdpZHRoOiAwLjE2LCBsZW5ndGg6IDMuNiwgeDogLTAuMjIsIHk6IC0wLjg4LCB6OiAtMC4wMiwgcGhhc2U6IDAuMCB9LFxuICAgICAgeyBjb2xvcjogMHhmZjRkNGQsIHdpZHRoOiAwLjE0LCBsZW5ndGg6IDMuMiwgeDogMC4yMiwgeTogLTAuODgsIHo6IC0wLjAyLCBwaGFzZTogMS40IH0sXG4gICAgXSxcbiAgICBwaHlzaWNzOiB7XG4gICAgICBsaWZ0Q29lZmY6IDAuOTIsXG4gICAgICB0aGVybWFsTXVsOiAxLjAsXG4gICAgICBncmF2aXR5OiA2LjIsXG4gICAgICBydW5MaWZ0Qm9udXM6IDEuODUsXG4gICAgICByZWVsTGlmdEJvbnVzOiAxMS41LFxuICAgICAgd2luZFB1c2g6IDEuMTUsXG4gICAgICBhaXJEYW1wOiAwLjk1LFxuICAgICAgbWF4U3BlZWQ6IDI0LjAsXG4gICAgICBjbGltYlRyYW5zZmVyOiAwLjQyLFxuICAgICAgc3dheUFtcDogMS4yLFxuICAgICAgcm9sbFNlbnM6IDAuMDQ1LFxuICAgICAgcmVlbEluU3BlZWQ6IDE4LjAsXG4gICAgICByZWVsT3V0U3BlZWQ6IDIwLjAsXG4gICAgICBtaW5UYXV0RmFjdG9yOiAwLjQ1LFxuICAgICAgdGVuc2lvblN0YWJpbGl0eTogMS4wLFxuICAgICAgbGF1bmNoVnk6IDguOCxcbiAgICB9LFxuICB9LFxuICBkZWx0YToge1xuICAgIGlkOiAnZGVsdGEnLFxuICAgIG5hbWU6ICdcdTMwQzdcdTMwRUJcdTMwQkZcdTMwQUJcdTMwQTRcdTMwQzgnLFxuICAgIHNob3J0TmFtZTogJ1x1MzBDN1x1MzBFQlx1MzBCRicsXG4gICAgYXJjaGV0eXBlOiAnXHU0RTBBXHU2NjA3XHUzMEZCXHUzMEI5XHUzMEQ0XHUzMEZDXHUzMEM5XHU1NzhCJyxcbiAgICBzaG9ydEFyY2hldHlwZTogJ1x1NEUwQVx1NjYwN1x1MzBGQlx1OTAxRicsXG4gICAgZGVzY3JpcHRpb246ICdcdTk4QThcdTMwODRcdTRFMEFcdTY2MDdcdTZDMTdcdTZENDFcdTMwNjdcdTRFMDBcdTZDMTdcdTMwNkJcdTYwMjVcdTRFMEFcdTY2MDdcdUZGMDFcdTZBMkFcdTk4QThcdTMwODRcdTYwMjVcdTY0Q0RcdTRGNUNcdTMwNkJcdTMwNkZcdTMwODRcdTMwODRcdTY1NEZcdTYxMUYnLFxuICAgIHNlbGVjdEJhbm5lcjogJ1x1MzBDN1x1MzBFQlx1MzBCRlx1MzBBQlx1MzBBNFx1MzBDOFx1RkYwOFx1NEUwQVx1NjYwN1x1MzBGQlx1MzBCOVx1MzBENFx1MzBGQ1x1MzBDOVx1NTc4Qlx1RkYwOVx1MzA5Mlx1OTA3OFx1NjI5RVx1RkYwMVx1NEUwMFx1NkMxN1x1MzA2Qlx1OUFEOFx1NUVBNlx1MzA5Mlx1N0EzQ1x1MzA1NFx1MzA0Nlx1RkYwMScsXG4gICAgYWNjZW50Q29sb3I6ICcjMjljN2ZmJyxcbiAgICBtb2RlbFBhdGg6ICdhc3NldHMvbW9kZWxzL2tpdGVfZGVsdGEuZ2xiJyxcbiAgICBtb2RlbFlPZmZzZXQ6IC0wLjg2LFxuICAgIHRhaWxzOiBbXG4gICAgICB7IGNvbG9yOiAweDM4ZDZmZiwgd2lkdGg6IDAuMTMsIGxlbmd0aDogNC4zLCB4OiAtMC4xNCwgeTogLTAuODAsIHo6IC0wLjAyLCBwaGFzZTogMC4zIH0sXG4gICAgICB7IGNvbG9yOiAweGZmOWEyZSwgd2lkdGg6IDAuMTMsIGxlbmd0aDogNC4wLCB4OiAwLjE0LCB5OiAtMC44MCwgejogLTAuMDIsIHBoYXNlOiAxLjkgfSxcbiAgICBdLFxuICAgIHBoeXNpY3M6IHtcbiAgICAgIGxpZnRDb2VmZjogMS4xNCxcbiAgICAgIHRoZXJtYWxNdWw6IDEuNDIsXG4gICAgICBncmF2aXR5OiA2LjQ1LFxuICAgICAgcnVuTGlmdEJvbnVzOiAyLjI1LFxuICAgICAgcmVlbExpZnRCb251czogMTQuNSxcbiAgICAgIHdpbmRQdXNoOiAxLjQyLFxuICAgICAgYWlyRGFtcDogMC43OCxcbiAgICAgIG1heFNwZWVkOiAzMS4wLFxuICAgICAgY2xpbWJUcmFuc2ZlcjogMC41NCxcbiAgICAgIHN3YXlBbXA6IDEuOTUsXG4gICAgICByb2xsU2VuczogMC4wNzIsXG4gICAgICByZWVsSW5TcGVlZDogMjEuMCxcbiAgICAgIHJlZWxPdXRTcGVlZDogMjMuNSxcbiAgICAgIG1pblRhdXRGYWN0b3I6IDAuMzYsXG4gICAgICB0ZW5zaW9uU3RhYmlsaXR5OiAwLjg1LFxuICAgICAgbGF1bmNoVnk6IDEwLjQsXG4gICAgfSxcbiAgfSxcbiAgcGFyYWZvaWw6IHtcbiAgICBpZDogJ3BhcmFmb2lsJyxcbiAgICBuYW1lOiAnXHUzMDc1XHUzMDhGXHUzMDYzXHUzMDY4XHUzMEFCXHUzMEE0XHUzMEM4JyxcbiAgICBzaG9ydE5hbWU6ICdcdTMwNzVcdTMwOEZcdTMwNjNcdTMwNjgnLFxuICAgIGFyY2hldHlwZTogJ1x1NUI4OVx1NUI5QVx1MzBGQlx1NUZBRVx1OThBOFx1NTc4QicsXG4gICAgc2hvcnRBcmNoZXR5cGU6ICdcdTVCODlcdTVCOUFcdTMwRkJcdTVGQUVcdTk4QTgnLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU1RkFFXHU5OEE4XHUzMDY3XHUzMDgyXHU4NDNEXHUzMDYxXHUzMDZCXHUzMDRGXHUzMDRGXHUzMDAxXHU3Q0Y4XHUzMDZFXHU1RjM1XHUzMDhBXHUzMDRDXHU1Qjg5XHU1QjlBXHUzMDU5XHUzMDhCXHU1Qjg5XHU1RkMzXHUzMEJGXHUzMEE0XHUzMEQ3JyxcbiAgICBzZWxlY3RCYW5uZXI6ICdcdTMwNzVcdTMwOEZcdTMwNjNcdTMwNjhcdTMwQUJcdTMwQTRcdTMwQzhcdUZGMDhcdTVCODlcdTVCOUFcdTMwRkJcdTVGQUVcdTk4QThcdTU3OEJcdUZGMDlcdTMwOTJcdTkwNzhcdTYyOUVcdUZGMDFcdTVGQUVcdTk4QThcdTMwNjdcdTMwODJcdTMwNzVcdTMwOEZcdTMwNzVcdTMwOEZcdTVCODlcdTVCOUFcdUZGMDEnLFxuICAgIGFjY2VudENvbG9yOiAnIzQzZTA5NicsXG4gICAgbW9kZWxQYXRoOiAnYXNzZXRzL21vZGVscy9raXRlX3BhcmFmb2lsLmdsYicsXG4gICAgbW9kZWxZT2Zmc2V0OiAtMC43NCxcbiAgICB0YWlsczogW1xuICAgICAgeyBjb2xvcjogMHhmZjdlYjYsIHdpZHRoOiAwLjE1LCBsZW5ndGg6IDMuNCwgeDogLTAuNDgsIHk6IC0wLjYyLCB6OiAtMC4wNCwgcGhhc2U6IDAuMCB9LFxuICAgICAgeyBjb2xvcjogMHhmZmUwNTIsIHdpZHRoOiAwLjE3LCBsZW5ndGg6IDMuOSwgeDogMC4wLCB5OiAtMC43MiwgejogLTAuMDQsIHBoYXNlOiAxLjEgfSxcbiAgICAgIHsgY29sb3I6IDB4NDNlMDk2LCB3aWR0aDogMC4xNSwgbGVuZ3RoOiAzLjQsIHg6IDAuNDgsIHk6IC0wLjYyLCB6OiAtMC4wNCwgcGhhc2U6IDIuMiB9LFxuICAgIF0sXG4gICAgcGh5c2ljczoge1xuICAgICAgbGlmdENvZWZmOiAwLjk4LFxuICAgICAgdGhlcm1hbE11bDogMS4xMixcbiAgICAgIGdyYXZpdHk6IDQuNixcbiAgICAgIHJ1bkxpZnRCb251czogMS42NSxcbiAgICAgIHJlZWxMaWZ0Qm9udXM6IDEwLjAsXG4gICAgICB3aW5kUHVzaDogMC45NSxcbiAgICAgIGFpckRhbXA6IDEuMjIsXG4gICAgICBtYXhTcGVlZDogMjAuMCxcbiAgICAgIGNsaW1iVHJhbnNmZXI6IDAuMzgsXG4gICAgICBzd2F5QW1wOiAwLjU1LFxuICAgICAgcm9sbFNlbnM6IDAuMDI0LFxuICAgICAgcmVlbEluU3BlZWQ6IDE2LjUsXG4gICAgICByZWVsT3V0U3BlZWQ6IDE4LjUsXG4gICAgICBtaW5UYXV0RmFjdG9yOiAwLjY4LFxuICAgICAgdGVuc2lvblN0YWJpbGl0eTogMS4zNSxcbiAgICAgIGxhdW5jaFZ5OiA4LjIsXG4gICAgfSxcbiAgfSxcbn07XG5cbmV4cG9ydCBjb25zdCBLSVRFX0lEUzogS2l0ZUlkW10gPSBbJ3dhZGFrbycsICdkZWx0YScsICdwYXJhZm9pbCddO1xuIiwgImltcG9ydCB7IEtJVEVfU1BFQ1MgfSBmcm9tICcuL2tpdGVzJztcbmltcG9ydCB0eXBlIHsgRmxpZ2h0UGhhc2UsIEdhbWVTdGF0ZVNuYXBzaG90LCBLaXRlSWQsIFNjcmVlblN0YXRlLCBTaW1JbnB1dCwgVGhlcm1hbFpvbmUsIFZlYzMgfSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGludGVyZmFjZSBTaW1FdmVudHMge1xuICBvbkxhdW5jaD86ICgpID0+IHZvaWQ7XG4gIG9uVGhlcm1hbEVudGVyPzogKCkgPT4gdm9pZDtcbiAgb25DbG91ZEVudGVyPzogKCkgPT4gdm9pZDtcbiAgb25DbGVhcj86ICgpID0+IHZvaWQ7XG4gIG9uUmVlbEluVGljaz86ICgpID0+IHZvaWQ7XG4gIG9uUmVlbE91dFRpY2s/OiAoKSA9PiB2b2lkO1xufVxuXG5leHBvcnQgY29uc3QgR09BTF9BTFRJVFVERSA9IDEwMC4wO1xuZXhwb3J0IGNvbnN0IENMT1VEX0xBWUVSX1kgPSA3MC4wO1xuY29uc3QgTUlOX1NUUklORyA9IDcuMDtcbmNvbnN0IE1BWF9TVFJJTkcgPSAxNjUuMDtcbmV4cG9ydCBjb25zdCBZQVJEX1hfTElNSVQgPSAxNjAuMDtcbmV4cG9ydCBjb25zdCBZQVJEX1pfTUlOID0gLTEwNC4wOyAvLyBTdGF5IGluIGZyb250IG9mIHNjaG9vbCBidWlsZGluZ1xuZXhwb3J0IGNvbnN0IFlBUkRfWl9NQVggPSAxMjAuMDtcbmV4cG9ydCBjb25zdCBTVEFSVF9QTEFZRVJfWiA9IDE0LjA7XG5leHBvcnQgY29uc3QgU1RBUlRfSEVMUEVSX1ogPSA3LjU7XG5cbmV4cG9ydCBjbGFzcyBLaXRlU2ltdWxhdGlvbiB7XG4gIHB1YmxpYyBzY3JlZW46IFNjcmVlblN0YXRlID0gJ3RpdGxlJztcbiAgcHVibGljIHBoYXNlOiBGbGlnaHRQaGFzZSA9ICdyZWFkeSc7XG4gIHB1YmxpYyBraXRlVHlwZTogS2l0ZUlkID0gJ3dhZGFrbyc7XG5cbiAgcHVibGljIHBsYXllclBvczogVmVjMyA9IHsgeDogMCwgeTogMCwgejogU1RBUlRfUExBWUVSX1ogfTtcbiAgcHVibGljIHBsYXllclZlbDogVmVjMyA9IHsgeDogMCwgeTogMCwgejogMCB9O1xuICBwdWJsaWMgcGxheWVyRmFjaW5nID0gTWF0aC5QSTsgLy8gRmFjaW5nIC1aICh0b3dhcmQgaGVscGVyICYgc2Nob29seWFyZClcbiAgcHVibGljIHdhbGtDeWNsZSA9IDA7XG5cbiAgcHVibGljIGhlbHBlclBvczogVmVjMyA9IHsgeDogMCwgeTogMCwgejogU1RBUlRfSEVMUEVSX1ogfTtcbiAgcHVibGljIGhlbHBlckNoZWVyVGltZSA9IDA7XG5cbiAgcHVibGljIGtpdGVQb3M6IFZlYzMgPSB7IHg6IDAsIHk6IDEuOSwgejogU1RBUlRfSEVMUEVSX1ogfTtcbiAgcHVibGljIGtpdGVWZWw6IFZlYzMgPSB7IHg6IDAsIHk6IDAsIHo6IDAgfTtcbiAgcHVibGljIGtpdGVQaXRjaCA9IDAuNDU7XG4gIHB1YmxpYyBraXRlUm9sbCA9IDA7XG4gIHB1YmxpYyBraXRlWWF3ID0gMDtcblxuICBwdWJsaWMgc3RyaW5nTGVuZ3RoID0gMTIuMDtcbiAgcHVibGljIHRlbnNpb24gPSAwO1xuICBwdWJsaWMgd2luZEFuZ2xlID0gLU1hdGguUEkgKiAwLjU7IC8vIEJsb3dpbmcgdG93YXJkIC1aIGluaXRpYWxseSAoYXdheSBmcm9tIHBsYXllciBpbnRvIG9wZW4gc2t5KVxuICBwdWJsaWMgYmFzZVdpbmRTcGVlZCA9IDYuODtcbiAgcHVibGljIGN1cnJlbnRXaW5kU3BlZWQgPSA2Ljg7XG4gIHB1YmxpYyBtYXhXaW5kU3BlZWQgPSA2Ljg7XG5cbiAgcHVibGljIHNpbVRpbWUgPSAwO1xuICBwdWJsaWMgZmxpZ2h0VGltZSA9IDA7XG4gIHB1YmxpYyBpblRoZXJtYWwgPSBmYWxzZTtcbiAgcHVibGljIHBhc3NlZENsb3VkTGluZSA9IGZhbHNlO1xuXG4gIHB1YmxpYyB0aGVybWFsczogVGhlcm1hbFpvbmVbXSA9IFtcbiAgICB7IHg6IC0xOCwgejogLTE4LCB5TWluOiAxOCwgeU1heDogNzgsIHJhZGl1czogMTgsIHBoYXNlOiAwLjQgfSxcbiAgICB7IHg6IDUyLCB6OiAtNDIsIHlNaW46IDI2LCB5TWF4OiA5MiwgcmFkaXVzOiAxOSwgcGhhc2U6IDEuOSB9LFxuICAgIHsgeDogLTY0LCB6OiAyNCwgeU1pbjogMjQsIHlNYXg6IDg4LCByYWRpdXM6IDE4LCBwaGFzZTogMy4yIH0sXG4gICAgeyB4OiA3NCwgejogMzYsIHlNaW46IDMyLCB5TWF4OiA5NiwgcmFkaXVzOiAyMCwgcGhhc2U6IDQuNSB9LFxuICAgIHsgeDogMCwgejogLTY0LCB5TWluOiA0MCwgeU1heDogOTksIHJhZGl1czogMjAsIHBoYXNlOiA1LjcgfSxcbiAgXTtcblxuICBwcml2YXRlIHJlZWxTb3VuZENvb2xkb3duID0gMDtcbiAgcHJpdmF0ZSBzcG9vbFBvczogVmVjMyA9IHsgeDogMCwgeTogMCwgejogMCB9O1xuXG4gIGNvbnN0cnVjdG9yKHByaXZhdGUgZXZlbnRzOiBTaW1FdmVudHMgPSB7fSkge1xuICAgIHRoaXMucmVzZXRSdW4oKTtcbiAgfVxuXG4gIHNldEtpdGVUeXBlKGlkOiBLaXRlSWQpOiB2b2lkIHtcbiAgICBpZiAoaWQgaW4gS0lURV9TUEVDUykge1xuICAgICAgdGhpcy5raXRlVHlwZSA9IGlkO1xuICAgIH1cbiAgfVxuXG4gIHJlc2V0UnVuKCk6IHZvaWQge1xuICAgIHRoaXMucGhhc2UgPSAncmVhZHknO1xuICAgIHRoaXMucGxheWVyUG9zID0geyB4OiAwLCB5OiAwLCB6OiBTVEFSVF9QTEFZRVJfWiB9O1xuICAgIHRoaXMucGxheWVyVmVsID0geyB4OiAwLCB5OiAwLCB6OiAwIH07XG4gICAgdGhpcy5wbGF5ZXJGYWNpbmcgPSBNYXRoLlBJO1xuICAgIHRoaXMud2Fsa0N5Y2xlID0gMDtcblxuICAgIHRoaXMuaGVscGVyUG9zID0geyB4OiAwLCB5OiAwLCB6OiBTVEFSVF9IRUxQRVJfWiB9O1xuICAgIHRoaXMuaGVscGVyQ2hlZXJUaW1lID0gMDtcblxuICAgIHRoaXMua2l0ZVBvcyA9IHsgeDogMCwgeTogMS45NSwgejogU1RBUlRfSEVMUEVSX1ogfTtcbiAgICB0aGlzLmtpdGVWZWwgPSB7IHg6IDAsIHk6IDAsIHo6IDAgfTtcbiAgICB0aGlzLmtpdGVQaXRjaCA9IDAuNTU7XG4gICAgdGhpcy5raXRlUm9sbCA9IDA7XG4gICAgdGhpcy5raXRlWWF3ID0gMDtcblxuICAgIHRoaXMuc3RyaW5nTGVuZ3RoID0gMTEuMDtcbiAgICB0aGlzLnRlbnNpb24gPSAwLjI1O1xuICAgIHRoaXMud2luZEFuZ2xlID0gLU1hdGguUEkgKiAwLjU7XG4gICAgdGhpcy5iYXNlV2luZFNwZWVkID0gNi44O1xuICAgIHRoaXMuY3VycmVudFdpbmRTcGVlZCA9IDYuODtcbiAgICB0aGlzLm1heFdpbmRTcGVlZCA9IDYuODtcbiAgICB0aGlzLmZsaWdodFRpbWUgPSAwO1xuICAgIHRoaXMuaW5UaGVybWFsID0gZmFsc2U7XG4gICAgdGhpcy5wYXNzZWRDbG91ZExpbmUgPSBmYWxzZTtcbiAgfVxuXG4gIGxhdW5jaEtpdGUoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMucGhhc2UgIT09ICdyZWFkeScpIHJldHVybjtcbiAgICBjb25zdCBwaHlzID0gS0lURV9TUEVDU1t0aGlzLmtpdGVUeXBlXS5waHlzaWNzO1xuICAgIHRoaXMucGhhc2UgPSAnZmx5aW5nJztcbiAgICB0aGlzLmhlbHBlckNoZWVyVGltZSA9IDMuMjtcbiAgICBjb25zdCB3eCA9IE1hdGguY29zKHRoaXMud2luZEFuZ2xlKTtcbiAgICBjb25zdCB3eiA9IE1hdGguc2luKHRoaXMud2luZEFuZ2xlKTtcbiAgICB0aGlzLmtpdGVWZWwueCA9IHd4ICogMy41O1xuICAgIHRoaXMua2l0ZVZlbC55ID0gcGh5cy5sYXVuY2hWeTtcbiAgICB0aGlzLmtpdGVWZWwueiA9IHd6ICogMy41O1xuICAgIHRoaXMuc3RyaW5nTGVuZ3RoID0gTWF0aC5tYXgodGhpcy5zdHJpbmdMZW5ndGgsIDE0LjApO1xuICAgIHRoaXMuZXZlbnRzLm9uTGF1bmNoPy4oKTtcbiAgfVxuXG4gIGdldFNwb29sV29ybGRQb3MoKTogVmVjMyB7XG4gICAgdGhpcy5zcG9vbFBvcy54ID0gdGhpcy5wbGF5ZXJQb3MueCArIE1hdGguc2luKHRoaXMucGxheWVyRmFjaW5nKSAqIDAuMjggKyBNYXRoLmNvcyh0aGlzLnBsYXllckZhY2luZykgKiAwLjIyO1xuICAgIHRoaXMuc3Bvb2xQb3MueSA9IHRoaXMucGxheWVyUG9zLnkgKyAxLjA1O1xuICAgIHRoaXMuc3Bvb2xQb3MueiA9IHRoaXMucGxheWVyUG9zLnogKyBNYXRoLmNvcyh0aGlzLnBsYXllckZhY2luZykgKiAwLjI4IC0gTWF0aC5zaW4odGhpcy5wbGF5ZXJGYWNpbmcpICogMC4yMjtcbiAgICByZXR1cm4gdGhpcy5zcG9vbFBvcztcbiAgfVxuXG4gIHN0ZXAoZHQ6IG51bWJlciwgaW5wdXQ6IFNpbUlucHV0LCBjYW1lcmFZYXc6IG51bWJlcik6IHZvaWQge1xuICAgIHRoaXMuc2ltVGltZSArPSBkdDtcbiAgICB0aGlzLnJlZWxTb3VuZENvb2xkb3duID0gTWF0aC5tYXgoMCwgdGhpcy5yZWVsU291bmRDb29sZG93biAtIGR0KTtcblxuICAgIC8vIEdlbnRsZSBtZWFuZGVyaW5nIHdpbmQgZGlyZWN0aW9uICYgc3BlZWRcbiAgICB0aGlzLndpbmRBbmdsZSA9XG4gICAgICAtTWF0aC5QSSAqIDAuNSArIE1hdGguc2luKHRoaXMuc2ltVGltZSAqIDAuMTQpICogMC40MiArIE1hdGguc2luKHRoaXMuc2ltVGltZSAqIDAuMDU1KSAqIDAuMjI7XG4gICAgdGhpcy5iYXNlV2luZFNwZWVkID1cbiAgICAgIDYuOCArIE1hdGguc2luKHRoaXMuc2ltVGltZSAqIDAuMzcpICogMS4xICsgTWF0aC5jb3ModGhpcy5zaW1UaW1lICogMC4xOSkgKiAwLjc7XG5cbiAgICAvLyBBbHRpdHVkZS1ib29zdGVkIHdpbmQgc3BlZWRcbiAgICBjb25zdCBhbHRGYWN0b3IgPSAxLjAgKyBNYXRoLm1pbigxLjQsIE1hdGgubWF4KDAsIHRoaXMua2l0ZVBvcy55KSAqIDAuMDEyNSk7XG4gICAgdGhpcy5jdXJyZW50V2luZFNwZWVkID0gdGhpcy5iYXNlV2luZFNwZWVkICogYWx0RmFjdG9yO1xuICAgIGlmICh0aGlzLnBoYXNlID09PSAnZmx5aW5nJyAmJiB0aGlzLmN1cnJlbnRXaW5kU3BlZWQgPiB0aGlzLm1heFdpbmRTcGVlZCkge1xuICAgICAgdGhpcy5tYXhXaW5kU3BlZWQgPSB0aGlzLmN1cnJlbnRXaW5kU3BlZWQ7XG4gICAgfVxuXG4gICAgLy8gRHJpZnQgdGhlcm1hbHMgZ2VudGx5IGFjcm9zcyB0aGUgZXhwYW5kZWQgNHgtYXJlYSBzY2hvb2x5YXJkXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCB0aGlzLnRoZXJtYWxzLmxlbmd0aDsgaSsrKSB7XG4gICAgICBjb25zdCB0aCA9IHRoaXMudGhlcm1hbHNbaV07XG4gICAgICB0aC5waGFzZSArPSBkdCAqIDAuMTY7XG4gICAgICBpZiAoaSA9PT0gMCkge1xuICAgICAgICAvLyBLZWVwIG9uZSB0aGVybWFsIGRyaWZ0aW5nIG5lYXIgdGhlIGNlbnRyYWwgbGF1bmNoIGNvcnJpZG9yXG4gICAgICAgIHRoLnggPSBNYXRoLnNpbih0aC5waGFzZSkgKiA0MjtcbiAgICAgICAgdGgueiA9IC0xMiArIE1hdGguY29zKHRoLnBoYXNlICogMC44KSAqIDM2O1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGgueCA9IE1hdGguc2luKHRoLnBoYXNlICsgaSAqIDEuNikgKiAxMDg7XG4gICAgICAgIHRoLnogPSA4ICsgTWF0aC5jb3ModGgucGhhc2UgKiAwLjc1ICsgaSAqIDEuNCkgKiA3NjtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAodGhpcy5oZWxwZXJDaGVlclRpbWUgPiAwKSB7XG4gICAgICB0aGlzLmhlbHBlckNoZWVyVGltZSA9IE1hdGgubWF4KDAsIHRoaXMuaGVscGVyQ2hlZXJUaW1lIC0gZHQpO1xuICAgIH1cblxuICAgIC8vIFBsYXllciBtb3ZlbWVudCAob25seSBkdXJpbmcgcGxheWluZyBzY3JlZW4pXG4gICAgY29uc3QgY2FuQ29udHJvbCA9IHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgdGhpcy5waGFzZSAhPT0gJ2NsZWFyZWQnO1xuICAgIGNvbnN0IG1vdmVTcGVlZCA9IDcuNjtcbiAgICBpZiAoY2FuQ29udHJvbCkge1xuICAgICAgLy8gQ2FtZXJhIGZvcndhcmQgaXMgKC1zaW4oY2FtZXJhWWF3KSwgLWNvcyhjYW1lcmFZYXcpKSwgcmlnaHQgaXMgKGNvcyhjYW1lcmFZYXcpLCAtc2luKGNhbWVyYVlhdykpXG4gICAgICBjb25zdCBmd2RYID0gLU1hdGguc2luKGNhbWVyYVlhdyk7XG4gICAgICBjb25zdCBmd2RaID0gLU1hdGguY29zKGNhbWVyYVlhdyk7XG4gICAgICBjb25zdCByaWdodFggPSBNYXRoLmNvcyhjYW1lcmFZYXcpO1xuICAgICAgY29uc3QgcmlnaHRaID0gLU1hdGguc2luKGNhbWVyYVlhdyk7XG5cbiAgICAgIGNvbnN0IHRhcmdldFZ4ID0gKHJpZ2h0WCAqIGlucHV0Lm1vdmVYICsgZndkWCAqIGlucHV0Lm1vdmVaKSAqIG1vdmVTcGVlZDtcbiAgICAgIGNvbnN0IHRhcmdldFZ6ID0gKHJpZ2h0WiAqIGlucHV0Lm1vdmVYICsgZndkWiAqIGlucHV0Lm1vdmVaKSAqIG1vdmVTcGVlZDtcblxuICAgICAgY29uc3QgYWNjZWwgPSAxMC4wO1xuICAgICAgdGhpcy5wbGF5ZXJWZWwueCArPSAodGFyZ2V0VnggLSB0aGlzLnBsYXllclZlbC54KSAqIE1hdGgubWluKDEsIGFjY2VsICogZHQpO1xuICAgICAgdGhpcy5wbGF5ZXJWZWwueiArPSAodGFyZ2V0VnogLSB0aGlzLnBsYXllclZlbC56KSAqIE1hdGgubWluKDEsIGFjY2VsICogZHQpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnBsYXllclZlbC54ICo9IE1hdGguZXhwKC04ICogZHQpO1xuICAgICAgdGhpcy5wbGF5ZXJWZWwueiAqPSBNYXRoLmV4cCgtOCAqIGR0KTtcbiAgICB9XG5cbiAgICB0aGlzLnBsYXllclBvcy54ID0gTWF0aC5tYXgoLVlBUkRfWF9MSU1JVCwgTWF0aC5taW4oWUFSRF9YX0xJTUlULCB0aGlzLnBsYXllclBvcy54ICsgdGhpcy5wbGF5ZXJWZWwueCAqIGR0KSk7XG4gICAgdGhpcy5wbGF5ZXJQb3MueiA9IE1hdGgubWF4KFlBUkRfWl9NSU4sIE1hdGgubWluKFlBUkRfWl9NQVgsIHRoaXMucGxheWVyUG9zLnogKyB0aGlzLnBsYXllclZlbC56ICogZHQpKTtcblxuICAgIGNvbnN0IGhvcml6U3BlZWQgPSBNYXRoLmh5cG90KHRoaXMucGxheWVyVmVsLngsIHRoaXMucGxheWVyVmVsLnopO1xuICAgIGlmIChob3JpelNwZWVkID4gMC4zNSkge1xuICAgICAgY29uc3QgdGFyZ2V0RmFjZSA9IE1hdGguYXRhbjIodGhpcy5wbGF5ZXJWZWwueCwgdGhpcy5wbGF5ZXJWZWwueik7XG4gICAgICBsZXQgZGlmZiA9IHRhcmdldEZhY2UgLSB0aGlzLnBsYXllckZhY2luZztcbiAgICAgIHdoaWxlIChkaWZmID4gTWF0aC5QSSkgZGlmZiAtPSBNYXRoLlBJICogMjtcbiAgICAgIHdoaWxlIChkaWZmIDwgLU1hdGguUEkpIGRpZmYgKz0gTWF0aC5QSSAqIDI7XG4gICAgICB0aGlzLnBsYXllckZhY2luZyArPSBkaWZmICogTWF0aC5taW4oMSwgMTAgKiBkdCk7XG4gICAgICB0aGlzLndhbGtDeWNsZSArPSBob3JpelNwZWVkICogZHQgKiAyLjE7XG4gICAgfSBlbHNlIGlmICh0aGlzLnBoYXNlID09PSAnZmx5aW5nJykge1xuICAgICAgLy8gVHVybiBnZW50bHkgdG8gZmFjZSB0aGUga2l0ZSB3aGVuIHN0YW5kaW5nIHN0aWxsXG4gICAgICBjb25zdCBkeCA9IHRoaXMua2l0ZVBvcy54IC0gdGhpcy5wbGF5ZXJQb3MueDtcbiAgICAgIGNvbnN0IGR6ID0gdGhpcy5raXRlUG9zLnogLSB0aGlzLnBsYXllclBvcy56O1xuICAgICAgY29uc3QgdGFyZ2V0RmFjZSA9IE1hdGguYXRhbjIoZHgsIGR6KTtcbiAgICAgIGxldCBkaWZmID0gdGFyZ2V0RmFjZSAtIHRoaXMucGxheWVyRmFjaW5nO1xuICAgICAgd2hpbGUgKGRpZmYgPiBNYXRoLlBJKSBkaWZmIC09IE1hdGguUEkgKiAyO1xuICAgICAgd2hpbGUgKGRpZmYgPCAtTWF0aC5QSSkgZGlmZiArPSBNYXRoLlBJICogMjtcbiAgICAgIHRoaXMucGxheWVyRmFjaW5nICs9IGRpZmYgKiBNYXRoLm1pbigxLCAzLjUgKiBkdCk7XG4gICAgfVxuXG4gICAgLy8gUmVhZHkgcGhhc2U6IGhlbHBlciBob2xkcyB0aGUga2l0ZSB1bnRpbCBwbGF5ZXIgcnVucyBvciByZWVscyBpblxuICAgIGlmICh0aGlzLnBoYXNlID09PSAncmVhZHknKSB7XG4gICAgICB0aGlzLmtpdGVQb3MueCA9IHRoaXMuaGVscGVyUG9zLnggKyBNYXRoLnNpbih0aGlzLnNpbVRpbWUgKiAyLjQpICogMC4wODtcbiAgICAgIHRoaXMua2l0ZVBvcy55ID0gMS45NSArIE1hdGguc2luKHRoaXMuc2ltVGltZSAqIDMuMSkgKiAwLjA2O1xuICAgICAgdGhpcy5raXRlUG9zLnogPSB0aGlzLmhlbHBlclBvcy56O1xuICAgICAgdGhpcy5raXRlUGl0Y2ggPSAwLjQ1ICsgTWF0aC5zaW4odGhpcy5zaW1UaW1lICogMi4yKSAqIDAuMDY7XG4gICAgICB0aGlzLmtpdGVSb2xsID0gTWF0aC5zaW4odGhpcy5zaW1UaW1lICogMi43KSAqIDAuMDg7XG4gICAgICB0aGlzLmtpdGVZYXcgPSBNYXRoLmF0YW4yKHRoaXMucGxheWVyUG9zLnggLSB0aGlzLmhlbHBlclBvcy54LCB0aGlzLnBsYXllclBvcy56IC0gdGhpcy5oZWxwZXJQb3Mueik7XG5cbiAgICAgIGlmIChjYW5Db250cm9sKSB7XG4gICAgICAgIGNvbnN0IGRpc3RGcm9tU3RhcnQgPSBNYXRoLmh5cG90KHRoaXMucGxheWVyUG9zLngsIHRoaXMucGxheWVyUG9zLnogLSBTVEFSVF9QTEFZRVJfWik7XG4gICAgICAgIGlmIChpbnB1dC5sYXVuY2hQcmVzc2VkIHx8IGRpc3RGcm9tU3RhcnQgPiAxLjE1IHx8IGhvcml6U3BlZWQgPiAxLjgpIHtcbiAgICAgICAgICB0aGlzLmxhdW5jaEtpdGUoKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIC8vIEZseWluZyBvciBDbGVhcmVkIHBoYXNlXG4gICAgY29uc3QgcGh5cyA9IEtJVEVfU1BFQ1NbdGhpcy5raXRlVHlwZV0ucGh5c2ljcztcbiAgICBpZiAodGhpcy5waGFzZSA9PT0gJ2ZseWluZycpIHtcbiAgICAgIHRoaXMuZmxpZ2h0VGltZSArPSBkdDtcbiAgICB9XG5cbiAgICAvLyBTdHJpbmcgcmVlbCBpbiAvIGxldCBvdXRcbiAgICBsZXQgcmVlbGluZ0luTm93ID0gZmFsc2U7XG4gICAgbGV0IHJlZWxpbmdPdXROb3cgPSBmYWxzZTtcbiAgICBpZiAoY2FuQ29udHJvbCkge1xuICAgICAgaWYgKGlucHV0LnJlZWxJbiA+IDAuMDUpIHtcbiAgICAgICAgdGhpcy5zdHJpbmdMZW5ndGggPSBNYXRoLm1heChNSU5fU1RSSU5HLCB0aGlzLnN0cmluZ0xlbmd0aCAtIHBoeXMucmVlbEluU3BlZWQgKiBpbnB1dC5yZWVsSW4gKiBkdCk7XG4gICAgICAgIHJlZWxpbmdJbk5vdyA9IHRydWU7XG4gICAgICAgIGlmICh0aGlzLnJlZWxTb3VuZENvb2xkb3duIDw9IDApIHtcbiAgICAgICAgICB0aGlzLmV2ZW50cy5vblJlZWxJblRpY2s/LigpO1xuICAgICAgICAgIHRoaXMucmVlbFNvdW5kQ29vbGRvd24gPSAwLjA5NTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKGlucHV0LnJlZWxPdXQgPiAwLjA1KSB7XG4gICAgICAgIHRoaXMuc3RyaW5nTGVuZ3RoID0gTWF0aC5taW4oTUFYX1NUUklORywgdGhpcy5zdHJpbmdMZW5ndGggKyBwaHlzLnJlZWxPdXRTcGVlZCAqIGlucHV0LnJlZWxPdXQgKiBkdCk7XG4gICAgICAgIHJlZWxpbmdPdXROb3cgPSB0cnVlO1xuICAgICAgICBpZiAodGhpcy5yZWVsU291bmRDb29sZG93biA8PSAwKSB7XG4gICAgICAgICAgdGhpcy5ldmVudHMub25SZWVsT3V0VGljaz8uKCk7XG4gICAgICAgICAgdGhpcy5yZWVsU291bmRDb29sZG93biA9IDAuMTA1O1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgY29uc3Qgc3Bvb2wgPSB0aGlzLmdldFNwb29sV29ybGRQb3MoKTtcbiAgICBjb25zdCB3eCA9IE1hdGguY29zKHRoaXMud2luZEFuZ2xlKSAqIHRoaXMuY3VycmVudFdpbmRTcGVlZDtcbiAgICBjb25zdCB3eiA9IE1hdGguc2luKHRoaXMud2luZEFuZ2xlKSAqIHRoaXMuY3VycmVudFdpbmRTcGVlZDtcblxuICAgIC8vIEFwcGFyZW50IHdpbmQgcmVsYXRpdmUgdG8ga2l0ZVxuICAgIGNvbnN0IHJlbFggPSB3eCAtIHRoaXMua2l0ZVZlbC54O1xuICAgIGNvbnN0IHJlbFkgPSAtdGhpcy5raXRlVmVsLnk7XG4gICAgY29uc3QgcmVsWiA9IHd6IC0gdGhpcy5raXRlVmVsLno7XG4gICAgY29uc3QgcmVsU3BlZWQgPSBNYXRoLmh5cG90KHJlbFgsIHJlbFksIHJlbFopO1xuXG4gICAgLy8gVmVjdG9yIGZyb20gc3Bvb2wgdG8ga2l0ZVxuICAgIGNvbnN0IHRvS2l0ZVggPSB0aGlzLmtpdGVQb3MueCAtIHNwb29sLng7XG4gICAgY29uc3QgdG9LaXRlWSA9IHRoaXMua2l0ZVBvcy55IC0gc3Bvb2wueTtcbiAgICBjb25zdCB0b0tpdGVaID0gdGhpcy5raXRlUG9zLnogLSBzcG9vbC56O1xuICAgIGNvbnN0IGRpc3QgPSBNYXRoLm1heCgwLjAwMSwgTWF0aC5oeXBvdCh0b0tpdGVYLCB0b0tpdGVZLCB0b0tpdGVaKSk7XG4gICAgY29uc3QgZGlyWCA9IHRvS2l0ZVggLyBkaXN0O1xuICAgIGNvbnN0IGRpclkgPSB0b0tpdGVZIC8gZGlzdDtcbiAgICBjb25zdCBkaXJaID0gdG9LaXRlWiAvIGRpc3Q7XG5cbiAgICAvLyBDaGVjayB0aGVybWFsIHVwZHJhZnRzXG4gICAgbGV0IHRoZXJtYWxCb29zdCA9IDA7XG4gICAgbGV0IG5vd0luVGhlcm1hbCA9IGZhbHNlO1xuICAgIGZvciAoY29uc3QgdGggb2YgdGhpcy50aGVybWFscykge1xuICAgICAgaWYgKHRoaXMua2l0ZVBvcy55ID49IHRoLnlNaW4gJiYgdGhpcy5raXRlUG9zLnkgPD0gdGgueU1heCkge1xuICAgICAgICBjb25zdCBkSG9yaXogPSBNYXRoLmh5cG90KHRoaXMua2l0ZVBvcy54IC0gdGgueCwgdGhpcy5raXRlUG9zLnogLSB0aC56KTtcbiAgICAgICAgaWYgKGRIb3JpeiA8IHRoLnJhZGl1cykge1xuICAgICAgICAgIG5vd0luVGhlcm1hbCA9IHRydWU7XG4gICAgICAgICAgdGhlcm1hbEJvb3N0ID0gKDkuMCAqICgxIC0gZEhvcml6IC8gdGgucmFkaXVzKSArIDMuNSkgKiBwaHlzLnRoZXJtYWxNdWw7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKG5vd0luVGhlcm1hbCAmJiAhdGhpcy5pblRoZXJtYWwpIHtcbiAgICAgIHRoaXMuZXZlbnRzLm9uVGhlcm1hbEVudGVyPy4oKTtcbiAgICB9XG4gICAgdGhpcy5pblRoZXJtYWwgPSBub3dJblRoZXJtYWw7XG5cbiAgICAvLyBQbGF5ZXIgcnVubmluZyBwdWxsIGJvbnVzOiBydW5uaW5nIGF3YXkgZnJvbSBraXRlIGluY3JlYXNlcyBsaW5lIHRlbnNpb24gJiBsaWZ0XG4gICAgY29uc3QgcGxheWVyUHVsbFNwZWVkID0gLSh0aGlzLnBsYXllclZlbC54ICogZGlyWCArIHRoaXMucGxheWVyVmVsLnogKiBkaXJaKTtcbiAgICBjb25zdCBydW5MaWZ0Qm9udXMgPSBNYXRoLm1heCgwLCBwbGF5ZXJQdWxsU3BlZWQpICogcGh5cy5ydW5MaWZ0Qm9udXM7XG4gICAgY29uc3QgcmVlbExpZnRCb251cyA9IHJlZWxpbmdJbk5vdyA/IHBoeXMucmVlbExpZnRCb251cyAqIGlucHV0LnJlZWxJbiA6IDA7XG5cbiAgICAvLyBBZXJvZHluYW1pYyBsaWZ0ICYgZHJhZyAoZGlmZmVyZW50aWF0ZWQgcGVyIGtpdGUgYXJjaGV0eXBlKVxuICAgIGNvbnN0IHRhdXRuZXNzID0gTWF0aC5taW4oMS4wLCBNYXRoLm1heCgwLjAsIChkaXN0IC0gKHRoaXMuc3RyaW5nTGVuZ3RoIC0gMi4yKSkgLyAyLjQpKTtcbiAgICBjb25zdCB0YXV0U2NhbGUgPSBwaHlzLm1pblRhdXRGYWN0b3IgKyAoMS4wIC0gcGh5cy5taW5UYXV0RmFjdG9yKSAqIHRhdXRuZXNzO1xuICAgIGNvbnN0IGFlcm9MaWZ0ID0gKHJlbFNwZWVkICogcGh5cy5saWZ0Q29lZmYgKyBydW5MaWZ0Qm9udXMgKyByZWVsTGlmdEJvbnVzKSAqIHRhdXRTY2FsZSArIHRoZXJtYWxCb29zdDtcbiAgICBjb25zdCBncmF2aXR5ID0gcGh5cy5ncmF2aXR5O1xuXG4gICAgLy8gV2luZCBwdXNoIGRvd253aW5kICsgaG9yaXpvbnRhbCByZXNwb25zaXZlbmVzc1xuICAgIGNvbnN0IHdpbmRQdXNoWCA9ICh3eCAtIHRoaXMua2l0ZVZlbC54KSAqIHBoeXMud2luZFB1c2g7XG4gICAgY29uc3Qgd2luZFB1c2haID0gKHd6IC0gdGhpcy5raXRlVmVsLnopICogcGh5cy53aW5kUHVzaDtcblxuICAgIC8vIEtpdGUgc3dheSAoZGVsdGEgaXMgbGl2ZWxpZXIvc2Vuc2l0aXZlLCBwYXJhZm9pbCBpcyBjYWxtL3N0ZWFkeSlcbiAgICBjb25zdCBzd2F5WCA9IE1hdGguc2luKHRoaXMuc2ltVGltZSAqIDEuOSkgKiBwaHlzLnN3YXlBbXA7XG4gICAgY29uc3Qgc3dheVogPSBNYXRoLmNvcyh0aGlzLnNpbVRpbWUgKiAxLjUpICogcGh5cy5zd2F5QW1wO1xuXG4gICAgdGhpcy5raXRlVmVsLnggKz0gKHdpbmRQdXNoWCArIHN3YXlYKSAqIGR0O1xuICAgIHRoaXMua2l0ZVZlbC56ICs9ICh3aW5kUHVzaFogKyBzd2F5WikgKiBkdDtcbiAgICB0aGlzLmtpdGVWZWwueSArPSAoYWVyb0xpZnQgLSBncmF2aXR5KSAqIGR0O1xuXG4gICAgLy8gQWlyIGRhbXBpbmdcbiAgICBjb25zdCBkYW1wID0gTWF0aC5leHAoLXBoeXMuYWlyRGFtcCAqIGR0KTtcbiAgICB0aGlzLmtpdGVWZWwueCAqPSBkYW1wO1xuICAgIHRoaXMua2l0ZVZlbC55ICo9IGRhbXA7XG4gICAgdGhpcy5raXRlVmVsLnogKj0gZGFtcDtcblxuICAgIC8vIENsYW1wIG1heCBraXRlIHNwZWVkIGZvciBzbW9vdGggZmxpZ2h0XG4gICAgY29uc3Qga1NwZCA9IE1hdGguaHlwb3QodGhpcy5raXRlVmVsLngsIHRoaXMua2l0ZVZlbC55LCB0aGlzLmtpdGVWZWwueik7XG4gICAgaWYgKGtTcGQgPiBwaHlzLm1heFNwZWVkKSB7XG4gICAgICBjb25zdCBzID0gcGh5cy5tYXhTcGVlZCAvIGtTcGQ7XG4gICAgICB0aGlzLmtpdGVWZWwueCAqPSBzO1xuICAgICAgdGhpcy5raXRlVmVsLnkgKj0gcztcbiAgICAgIHRoaXMua2l0ZVZlbC56ICo9IHM7XG4gICAgfVxuXG4gICAgLy8gSW50ZWdyYXRlIGtpdGUgcG9zaXRpb25cbiAgICB0aGlzLmtpdGVQb3MueCArPSB0aGlzLmtpdGVWZWwueCAqIGR0O1xuICAgIHRoaXMua2l0ZVBvcy55ICs9IHRoaXMua2l0ZVZlbC55ICogZHQ7XG4gICAgdGhpcy5raXRlUG9zLnogKz0gdGhpcy5raXRlVmVsLnogKiBkdDtcblxuICAgIC8vIEVuZm9yY2UgdGF1dCBzdHJpbmcgY29uc3RyYWludCAoc3BoZXJpY2FsIHRldGhlciBhcm91bmQgcGxheWVyJ3Mgc3Bvb2wpXG4gICAgY29uc3QgbnggPSB0aGlzLmtpdGVQb3MueCAtIHNwb29sLng7XG4gICAgY29uc3QgbnkgPSB0aGlzLmtpdGVQb3MueSAtIHNwb29sLnk7XG4gICAgY29uc3QgbnogPSB0aGlzLmtpdGVQb3MueiAtIHNwb29sLno7XG4gICAgY29uc3QgbmV3RGlzdCA9IE1hdGgubWF4KDAuMDAxLCBNYXRoLmh5cG90KG54LCBueSwgbnopKTtcblxuICAgIGxldCByYXdUZW5zaW9uOiBudW1iZXI7XG4gICAgaWYgKG5ld0Rpc3QgPiB0aGlzLnN0cmluZ0xlbmd0aCkge1xuICAgICAgY29uc3QgdXggPSBueCAvIG5ld0Rpc3Q7XG4gICAgICBjb25zdCB1eSA9IG55IC8gbmV3RGlzdDtcbiAgICAgIGNvbnN0IHV6ID0gbnogLyBuZXdEaXN0O1xuICAgICAgY29uc3QgZXhjZXNzID0gbmV3RGlzdCAtIHRoaXMuc3RyaW5nTGVuZ3RoO1xuXG4gICAgICB0aGlzLmtpdGVQb3MueCA9IHNwb29sLnggKyB1eCAqIHRoaXMuc3RyaW5nTGVuZ3RoO1xuICAgICAgdGhpcy5raXRlUG9zLnkgPSBzcG9vbC55ICsgdXkgKiB0aGlzLnN0cmluZ0xlbmd0aDtcbiAgICAgIHRoaXMua2l0ZVBvcy56ID0gc3Bvb2wueiArIHV6ICogdGhpcy5zdHJpbmdMZW5ndGg7XG5cbiAgICAgIC8vIFJlbW92ZSBvdXR3YXJkIHJhZGlhbCB2ZWxvY2l0eSAmIHJlZGlyZWN0IHBhcnQgb2YgcHVsbCBpbnRvIHVwd2FyZCBsaWZ0IChraXRlIGJyaWRsZSBwaHlzaWNzISlcbiAgICAgIGNvbnN0IHJhZGlhbFZlbCA9IHRoaXMua2l0ZVZlbC54ICogdXggKyB0aGlzLmtpdGVWZWwueSAqIHV5ICsgdGhpcy5raXRlVmVsLnogKiB1ejtcbiAgICAgIGlmIChyYWRpYWxWZWwgPiAwKSB7XG4gICAgICAgIHRoaXMua2l0ZVZlbC54IC09IHV4ICogcmFkaWFsVmVsO1xuICAgICAgICB0aGlzLmtpdGVWZWwueSAtPSB1eSAqIHJhZGlhbFZlbDtcbiAgICAgICAgdGhpcy5raXRlVmVsLnogLT0gdXogKiByYWRpYWxWZWw7XG4gICAgICAgIC8vIFB1bGxpbmcgdGF1dCBjb252ZXJ0cyB0ZW5zaW9uIGludG8gdXB3YXJkIGNsaW1iIHdoZW4gYmVsb3cgdmVydGljYWxcbiAgICAgICAgY29uc3QgY2xpbWJGYWN0b3IgPSBNYXRoLm1heCgwLCAxLjAgLSB1eSk7XG4gICAgICAgIHRoaXMua2l0ZVZlbC55ICs9IE1hdGgubWluKDkuNSwgKHJhZGlhbFZlbCArIGV4Y2VzcyAqIDYuMCkgKiBwaHlzLmNsaW1iVHJhbnNmZXIgKiBjbGltYkZhY3Rvcik7XG4gICAgICB9XG5cbiAgICAgIHJhd1RlbnNpb24gPSBNYXRoLm1pbihcbiAgICAgICAgMS4wLFxuICAgICAgICAwLjQyICsgZXhjZXNzICogMC40ICsgKHJlZWxpbmdJbk5vdyA/IDAuMzUgOiAwKSArIE1hdGgubWF4KDAsIHBsYXllclB1bGxTcGVlZCkgKiAwLjA1XG4gICAgICApO1xuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCBzbGFjayA9IE1hdGgubWF4KDAsIDEgLSAodGhpcy5zdHJpbmdMZW5ndGggLSBuZXdEaXN0KSAvIDQuMCk7XG4gICAgICByYXdUZW5zaW9uID0gTWF0aC5tYXgoMC4wNSwgc2xhY2sgKiAwLjM4IC0gKHJlZWxpbmdPdXROb3cgPyAwLjEgOiAwKSk7XG4gICAgfVxuXG4gICAgLy8gU21vb3RoIHRlbnNpb24gYWNjb3JkaW5nIHRvIGtpdGUncyB0ZW5zaW9uU3RhYmlsaXR5IChwYXJhZm9pbCBzdGF5cyBzdGVhZGllciwgZGVsdGEgcmVhY3RzIGNyaXNwbHkpXG4gICAgY29uc3QgdGVuc2lvbkxlcnAgPSBNYXRoLm1pbigxLjAsICgxMC4wIC8gcGh5cy50ZW5zaW9uU3RhYmlsaXR5KSAqIGR0KTtcbiAgICB0aGlzLnRlbnNpb24gKz0gKHJhd1RlbnNpb24gLSB0aGlzLnRlbnNpb24pICogdGVuc2lvbkxlcnA7XG5cbiAgICAvLyBTb2Z0IGdyb3VuZCBib3VuY2Ugc28ga2l0ZSBuZXZlciBjbGlwcyBiZWxvdyB0aGUgc2Nob29seWFyZFxuICAgIGlmICh0aGlzLmtpdGVQb3MueSA8IDEuMSkge1xuICAgICAgdGhpcy5raXRlUG9zLnkgPSAxLjE7XG4gICAgICBpZiAodGhpcy5raXRlVmVsLnkgPCAwKSB0aGlzLmtpdGVWZWwueSA9IC10aGlzLmtpdGVWZWwueSAqIDAuMjU7XG4gICAgICB0aGlzLmtpdGVWZWwueCAqPSAwLjg1O1xuICAgICAgdGhpcy5raXRlVmVsLnogKj0gMC44NTtcbiAgICB9XG5cbiAgICAvLyBDbG91ZCBlbnRyeSBmZWVkYmFja1xuICAgIGlmICh0aGlzLnBoYXNlID09PSAnZmx5aW5nJyAmJiAhdGhpcy5wYXNzZWRDbG91ZExpbmUgJiYgdGhpcy5raXRlUG9zLnkgPj0gQ0xPVURfTEFZRVJfWSkge1xuICAgICAgdGhpcy5wYXNzZWRDbG91ZExpbmUgPSB0cnVlO1xuICAgICAgdGhpcy5ldmVudHMub25DbG91ZEVudGVyPy4oKTtcbiAgICB9XG5cbiAgICAvLyBHb2FsIGNoZWNrOiBhYm92ZSB0aGUgY2xvdWRzIVxuICAgIGlmICh0aGlzLnBoYXNlID09PSAnZmx5aW5nJyAmJiB0aGlzLmtpdGVQb3MueSA+PSBHT0FMX0FMVElUVURFKSB7XG4gICAgICB0aGlzLnBoYXNlID0gJ2NsZWFyZWQnO1xuICAgICAgdGhpcy5zY3JlZW4gPSAnZ2FtZW92ZXInO1xuICAgICAgdGhpcy5ldmVudHMub25DbGVhcj8uKCk7XG4gICAgfVxuXG4gICAgLy8gS2l0ZSB2aXN1YWwgb3JpZW50YXRpb246IG5vc2UgcG9pbnRzIHVwd2FyZC9pbnRvIHdpbmQsIHRpbHRzIGJhY2sgd2l0aCBjbGltYiBhbmdsZVxuICAgIGNvbnN0IHRhcmdldFlhdyA9IE1hdGguYXRhbjIoLXd4LCAtd3opO1xuICAgIGxldCBkeWF3ID0gdGFyZ2V0WWF3IC0gdGhpcy5raXRlWWF3O1xuICAgIHdoaWxlIChkeWF3ID4gTWF0aC5QSSkgZHlhdyAtPSBNYXRoLlBJICogMjtcbiAgICB3aGlsZSAoZHlhdyA8IC1NYXRoLlBJKSBkeWF3ICs9IE1hdGguUEkgKiAyO1xuICAgIHRoaXMua2l0ZVlhdyArPSBkeWF3ICogTWF0aC5taW4oMSwgNSAqIGR0KTtcblxuICAgIGNvbnN0IGNsaW1iQW5nbGUgPSBNYXRoLmF0YW4yKHRoaXMua2l0ZVBvcy55IC0gc3Bvb2wueSwgTWF0aC5oeXBvdCh0aGlzLmtpdGVQb3MueCAtIHNwb29sLngsIHRoaXMua2l0ZVBvcy56IC0gc3Bvb2wueikpO1xuICAgIHRoaXMua2l0ZVBpdGNoID0gMC4zNSArIGNsaW1iQW5nbGUgKiAwLjQ4ICsgTWF0aC5zaW4odGhpcy5zaW1UaW1lICogMy4yKSAqICgwLjA0ICogKHBoeXMuc3dheUFtcCAvIDEuMikpO1xuICAgIHRoaXMua2l0ZVJvbGwgPSBNYXRoLm1heChcbiAgICAgIC0wLjY1LFxuICAgICAgTWF0aC5taW4oMC42NSwgLXRoaXMua2l0ZVZlbC54ICogcGh5cy5yb2xsU2VucyArIE1hdGguc2luKHRoaXMuc2ltVGltZSAqIDIuNSkgKiAoMC4wOCAqIChwaHlzLnN3YXlBbXAgLyAxLjIpKSlcbiAgICApO1xuICB9XG5cbiAgZ2V0U25hcHNob3QoKTogR2FtZVN0YXRlU25hcHNob3Qge1xuICAgIHJldHVybiB7XG4gICAgICBzY3JlZW46IHRoaXMuc2NyZWVuLFxuICAgICAgcGhhc2U6IHRoaXMucGhhc2UsXG4gICAgICBraXRlVHlwZTogdGhpcy5raXRlVHlwZSxcbiAgICAgIHNjb3JlOiBNYXRoLnJvdW5kKE1hdGgubWF4KDAsIHRoaXMua2l0ZVBvcy55KSAqIDEwKSxcbiAgICAgIGxpdmVzOiAxLFxuICAgICAgYWx0aXR1ZGU6IE1hdGgubWF4KDAsIHRoaXMua2l0ZVBvcy55KSxcbiAgICAgIGdvYWxBbHRpdHVkZTogR09BTF9BTFRJVFVERSxcbiAgICAgIHN0cmluZ0xlbmd0aDogdGhpcy5zdHJpbmdMZW5ndGgsXG4gICAgICB0ZW5zaW9uOiB0aGlzLnRlbnNpb24sXG4gICAgICB3aW5kU3BlZWQ6IHRoaXMuY3VycmVudFdpbmRTcGVlZCxcbiAgICAgIHdpbmRBbmdsZTogdGhpcy53aW5kQW5nbGUsXG4gICAgICBmbGlnaHRUaW1lOiB0aGlzLmZsaWdodFRpbWUsXG4gICAgICBtYXhXaW5kU3BlZWQ6IHRoaXMubWF4V2luZFNwZWVkLFxuICAgICAgaW5UaGVybWFsOiB0aGlzLmluVGhlcm1hbCxcbiAgICAgIHBsYXllcjogeyAuLi50aGlzLnBsYXllclBvcyB9LFxuICAgICAga2l0ZTogeyAuLi50aGlzLmtpdGVQb3MgfSxcbiAgICB9O1xuICB9XG59XG4iLCAiaW1wb3J0IHsgWUFSRF9YX0xJTUlULCBZQVJEX1pfTUFYLCBZQVJEX1pfTUlOIH0gZnJvbSAnLi9raXRlU2ltJztcbmltcG9ydCB0eXBlIHsgVmVjMyB9IGZyb20gJy4vdHlwZXMnO1xuXG5leHBvcnQgaW50ZXJmYWNlIE1pbmltYXBEYXRhIHtcbiAgcGxheWVyUG9zOiBWZWMzO1xuICBwbGF5ZXJGYWNpbmc6IG51bWJlcjtcbiAgY2FtZXJhWWF3OiBudW1iZXI7XG4gIGtpdGVQb3M6IFZlYzM7XG4gIGtpdGVDb2xvcj86IHN0cmluZztcbiAgd2luZEFuZ2xlOiBudW1iZXI7XG4gIHdpbmRTcGVlZDogbnVtYmVyO1xuICBzaW1UaW1lOiBudW1iZXI7XG59XG5cbmNvbnN0IENPTVBBU1NfTEFCRUxTID0gWydcdTY3NzEnLCAnXHU1MzU3XHU2NzcxJywgJ1x1NTM1NycsICdcdTUzNTdcdTg5N0YnLCAnXHU4OTdGJywgJ1x1NTMxN1x1ODk3RicsICdcdTUzMTcnLCAnXHU1MzE3XHU2NzcxJ10gYXMgY29uc3Q7XG5cbi8vIFdvcmxkIHJlY3RhbmdsZSBzaG93biBvbiB0aGUgbWluaW1hcCAoY292ZXJzIGZlbmNlZCB5YXJkICsgc2Nob29sIGJ1aWxkaW5nICsgbWFyZ2luKVxuY29uc3QgTUFQX01JTl9YID0gLTE5NjtcbmNvbnN0IE1BUF9NQVhfWCA9IDE5NjtcbmNvbnN0IE1BUF9NSU5fWiA9IC0xNDY7XG5jb25zdCBNQVBfTUFYX1ogPSAxNTg7XG5jb25zdCBNQVBfU1BBTl9YID0gTUFQX01BWF9YIC0gTUFQX01JTl9YO1xuY29uc3QgTUFQX1NQQU5fWiA9IE1BUF9NQVhfWiAtIE1BUF9NSU5fWjtcblxuZXhwb3J0IGZ1bmN0aW9uIGdldFdpbmRGcm9tTGFiZWwod2luZEFuZ2xlOiBudW1iZXIpOiBzdHJpbmcge1xuICAvLyBXaW5kIGJsb3dzIHRvd2FyZCAoY29zKHdpbmRBbmdsZSksIHNpbih3aW5kQW5nbGUpKSwgc28gaXQgY29tZXMgRlJPTSAoLWNvcywgLXNpbilcbiAgY29uc3QgZnJvbVggPSAtTWF0aC5jb3Mod2luZEFuZ2xlKTtcbiAgY29uc3QgZnJvbVogPSAtTWF0aC5zaW4od2luZEFuZ2xlKTtcbiAgY29uc3QgZGVnID0gKE1hdGguYXRhbjIoZnJvbVosIGZyb21YKSAqIDE4MCkgLyBNYXRoLlBJO1xuICBjb25zdCBpZHggPSAoKE1hdGgucm91bmQoZGVnIC8gNDUpICUgOCkgKyA4KSAlIDg7XG4gIHJldHVybiBgJHtDT01QQVNTX0xBQkVMU1tpZHhdfVx1MzA0Qlx1MzA4OWA7XG59XG5cbmV4cG9ydCBjbGFzcyBTY2hvb2x5YXJkTWluaW1hcCB7XG4gIHByaXZhdGUgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQgfCBudWxsO1xuICBwcml2YXRlIGNzc1cgPSAxNjQ7XG4gIHByaXZhdGUgY3NzSCA9IDEyODtcbiAgcHJpdmF0ZSBkcHIgPSAxO1xuICBwcml2YXRlIGxhc3RXaW5kTGFiZWwgPSAnJztcblxuICBjb25zdHJ1Y3RvcihcbiAgICBwcml2YXRlIGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQsXG4gICAgcHJpdmF0ZSB3aW5kTGFiZWxFbDogSFRNTEVsZW1lbnQgfCBudWxsXG4gICkge1xuICAgIHRoaXMuY3R4ID0gY2FudmFzLmdldENvbnRleHQoJzJkJyk7XG4gICAgdGhpcy5yZXNpemUoKTtcbiAgfVxuXG4gIHJlc2l6ZSgpOiB2b2lkIHtcbiAgICBjb25zdCByZWN0ID0gdGhpcy5jYW52YXMuZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gICAgY29uc3QgdyA9IE1hdGgubWF4KDk2LCBNYXRoLnJvdW5kKHJlY3Qud2lkdGggfHwgdGhpcy5jYW52YXMud2lkdGggfHwgMTY0KSk7XG4gICAgY29uc3QgaCA9IE1hdGgubWF4KDc2LCBNYXRoLnJvdW5kKHJlY3QuaGVpZ2h0IHx8IHRoaXMuY2FudmFzLmhlaWdodCB8fCAxMjgpKTtcbiAgICBjb25zdCBkcHIgPSBNYXRoLm1pbih3aW5kb3cuZGV2aWNlUGl4ZWxSYXRpbyB8fCAxLCAyKTtcblxuICAgIGlmICh3ICE9PSB0aGlzLmNzc1cgfHwgaCAhPT0gdGhpcy5jc3NIIHx8IGRwciAhPT0gdGhpcy5kcHIpIHtcbiAgICAgIHRoaXMuY3NzVyA9IHc7XG4gICAgICB0aGlzLmNzc0ggPSBoO1xuICAgICAgdGhpcy5kcHIgPSBkcHI7XG4gICAgICB0aGlzLmNhbnZhcy53aWR0aCA9IE1hdGgucm91bmQodyAqIGRwcik7XG4gICAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSBNYXRoLnJvdW5kKGggKiBkcHIpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgdG9NYXBYKHdvcmxkWDogbnVtYmVyKTogbnVtYmVyIHtcbiAgICByZXR1cm4gKCh3b3JsZFggLSBNQVBfTUlOX1gpIC8gTUFQX1NQQU5fWCkgKiB0aGlzLmNzc1c7XG4gIH1cblxuICBwcml2YXRlIHRvTWFwWSh3b3JsZFo6IG51bWJlcik6IG51bWJlciB7XG4gICAgcmV0dXJuICgod29ybGRaIC0gTUFQX01JTl9aKSAvIE1BUF9TUEFOX1opICogdGhpcy5jc3NIO1xuICB9XG5cbiAgcmVuZGVyKGRhdGE6IE1pbmltYXBEYXRhKTogdm9pZCB7XG4gICAgY29uc3QgY3R4ID0gdGhpcy5jdHg7XG4gICAgaWYgKCFjdHgpIHJldHVybjtcblxuICAgIGNvbnN0IHdpbmRMYWJlbCA9IGdldFdpbmRGcm9tTGFiZWwoZGF0YS53aW5kQW5nbGUpO1xuICAgIGlmICh0aGlzLndpbmRMYWJlbEVsICYmIHdpbmRMYWJlbCAhPT0gdGhpcy5sYXN0V2luZExhYmVsKSB7XG4gICAgICB0aGlzLmxhc3RXaW5kTGFiZWwgPSB3aW5kTGFiZWw7XG4gICAgICB0aGlzLndpbmRMYWJlbEVsLnRleHRDb250ZW50ID0gYFx1OThBODogJHt3aW5kTGFiZWx9YDtcbiAgICB9XG5cbiAgICBjb25zdCB3ID0gdGhpcy5jc3NXO1xuICAgIGNvbnN0IGggPSB0aGlzLmNzc0g7XG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguc2NhbGUodGhpcy5kcHIsIHRoaXMuZHByKTtcbiAgICBjdHguY2xlYXJSZWN0KDAsIDAsIHcsIGgpO1xuXG4gICAgLy8gT3V0ZXIgZ3Jhc3MgYmFja2Ryb3BcbiAgICBjdHguZmlsbFN0eWxlID0gJyMzMTVkNDYnO1xuICAgIGN0eC5maWxsUmVjdCgwLCAwLCB3LCBoKTtcblxuICAgIC8vIFNhbmR5IHNjaG9vbHlhcmQgYXJlYSAoWDogLTE5Mi4uMTkyLCBaOiAtMTM2Li4xNTIpXG4gICAgY29uc3QgeWFyZEwgPSB0aGlzLnRvTWFwWCgtMTkyKTtcbiAgICBjb25zdCB5YXJkVCA9IHRoaXMudG9NYXBZKC0xMzYpO1xuICAgIGNvbnN0IHlhcmRSID0gdGhpcy50b01hcFgoMTkyKTtcbiAgICBjb25zdCB5YXJkQiA9IHRoaXMudG9NYXBZKDE1Mik7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjYzhhYTc5JztcbiAgICBjdHguZmlsbFJlY3QoeWFyZEwsIHlhcmRULCB5YXJkUiAtIHlhcmRMLCB5YXJkQiAtIHlhcmRUKTtcblxuICAgIC8vIFBsYXlhYmxlIGJvdW5kYXJ5IHN1YnRsZSBpbm5lciBmcmFtZVxuICAgIGNvbnN0IHBsYXlMID0gdGhpcy50b01hcFgoLVlBUkRfWF9MSU1JVCk7XG4gICAgY29uc3QgcGxheVQgPSB0aGlzLnRvTWFwWShZQVJEX1pfTUlOKTtcbiAgICBjb25zdCBwbGF5UiA9IHRoaXMudG9NYXBYKFlBUkRfWF9MSU1JVCk7XG4gICAgY29uc3QgcGxheUIgPSB0aGlzLnRvTWFwWShZQVJEX1pfTUFYKTtcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSgyNTUsIDI1NSwgMjU1LCAwLjM1KSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDE7XG4gICAgY3R4LnN0cm9rZVJlY3QocGxheUwsIHBsYXlULCBwbGF5UiAtIHBsYXlMLCBwbGF5QiAtIHBsYXlUKTtcblxuICAgIC8vIEZlbmNlZCBwZXJpbWV0ZXIgKFg6IFx1MDBCMTE3NiwgWjogLTEyMC4uMTM2LCB3aXRoIG5vcnRoIGZsYW5rcyBiZXNpZGUgc2Nob29sKVxuICAgIGNvbnN0IGZMID0gdGhpcy50b01hcFgoLTE3Nik7XG4gICAgY29uc3QgZlQgPSB0aGlzLnRvTWFwWSgtMTIwKTtcbiAgICBjb25zdCBmUiA9IHRoaXMudG9NYXBYKDE3Nik7XG4gICAgY29uc3QgZkIgPSB0aGlzLnRvTWFwWSgxMzYpO1xuICAgIGNvbnN0IGZOb3J0aEwgPSB0aGlzLnRvTWFwWCgtMzYpO1xuICAgIGNvbnN0IGZOb3J0aFIgPSB0aGlzLnRvTWFwWCgzNik7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjMyLCAyNDQsIDI1NSwgMC43MiknO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjI1O1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKGZOb3J0aEwsIGZUKTtcbiAgICBjdHgubGluZVRvKGZMLCBmVCk7XG4gICAgY3R4LmxpbmVUbyhmTCwgZkIpO1xuICAgIGN0eC5saW5lVG8oZlIsIGZCKTtcbiAgICBjdHgubGluZVRvKGZSLCBmVCk7XG4gICAgY3R4LmxpbmVUbyhmTm9ydGhSLCBmVCk7XG4gICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgLy8gT3ZhbCBydW5uaW5nIHRyYWNrIGxhbmRtYXJrIChjZW50ZXIgej04LCBzdHJhaWdodEhhbGY9NDQsIHJ6PTU3LjIgYXZnKVxuICAgIGNvbnN0IHRyYWNrQ3ggPSB0aGlzLnRvTWFwWCgwKTtcbiAgICBjb25zdCB0cmFja0N5ID0gdGhpcy50b01hcFkoOCk7XG4gICAgY29uc3Qgc2NhbGVYID0gdyAvIE1BUF9TUEFOX1g7XG4gICAgY29uc3Qgc2NhbGVZID0gaCAvIE1BUF9TUEFOX1o7XG4gICAgY29uc3QgcnggPSAoNDQgKyA1Ny4yKSAqIHNjYWxlWDtcbiAgICBjb25zdCByeSA9IDU3LjIgKiBzY2FsZVk7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC41OCknO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjI7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGN0eC5lbGxpcHNlKHRyYWNrQ3gsIHRyYWNrQ3ksIHJ4LCByeSwgMCwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5zdHJva2UoKTtcblxuICAgIC8vIENlbnRlciBjaXJjbGVcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmVsbGlwc2UodHJhY2tDeCwgdHJhY2tDeSwgMTQuMiAqIHNjYWxlWCwgMTQuMiAqIHNjYWxlWSwgMCwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5zdHJva2UoKTtcblxuICAgIC8vIFNjaG9vbCBidWlsZGluZyBsYW5kbWFyayBhbG9uZyBub3J0aCBlZGdlICh6ID0gLTEyNiwgc2NhbGUgMS4zNSlcbiAgICBjb25zdCBzY2hMID0gdGhpcy50b01hcFgoLTM0KTtcbiAgICBjb25zdCBzY2hUID0gdGhpcy50b01hcFkoLTEzNik7XG4gICAgY29uc3Qgc2NoVyA9IHRoaXMudG9NYXBYKDM0KSAtIHNjaEw7XG4gICAgY29uc3Qgc2NoSCA9IHRoaXMudG9NYXBZKC0xMTQpIC0gc2NoVDtcbiAgICBjdHguZmlsbFN0eWxlID0gJyNlN2VkZjUnO1xuICAgIGN0eC5maWxsUmVjdChzY2hMLCBzY2hULCBzY2hXLCBzY2hIKTtcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzVjNzI4YSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDE7XG4gICAgY3R4LnN0cm9rZVJlY3Qoc2NoTCwgc2NoVCwgc2NoVywgc2NoSCk7XG5cbiAgICAvLyBTY2hvb2wgbGFiZWxcbiAgICBjdHguZmlsbFN0eWxlID0gJyMxYTMyNGQnO1xuICAgIGN0eC5mb250ID0gJ2JvbGQgOC41cHggXCJWYXJlbGFSb3VuZFwiLCBcIkhpcmFnaW5vIE1hcnUgR290aGljIFByb05cIiwgc2Fucy1zZXJpZic7XG4gICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgIGN0eC50ZXh0QmFzZWxpbmUgPSAnbWlkZGxlJztcbiAgICBjdHguZmlsbFRleHQoJ1x1NjgyMVx1ODIwRScsIHNjaEwgKyBzY2hXICogMC41LCBzY2hUICsgc2NoSCAqIDAuNSArIDAuNSk7XG5cbiAgICAvLyBXaW5kc29jayBsYW5kbWFyayAoeD03Miwgej0tNTYpXG4gICAgY29uc3Qgd3NYID0gdGhpcy50b01hcFgoNzIpO1xuICAgIGNvbnN0IHdzWSA9IHRoaXMudG9NYXBZKC01Nik7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZmY2YjRhJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYyh3c1gsIHdzWSwgMi4zLCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LmZpbGwoKTtcblxuICAgIC8vIC0tLSBXaW5kIERpcmVjdGlvbiBBcnJvd3MgKHNob3dpbmcgY2xlYXJseSB3aGVyZSB3aW5kIGJsb3dzIEZST00gYW5kIGZsb3dzIFRPKSAtLS1cbiAgICB0aGlzLmRyYXdXaW5kT3ZlcmxheShjdHgsIHcsIGgsIGRhdGEud2luZEFuZ2xlLCBkYXRhLndpbmRTcGVlZCwgZGF0YS5zaW1UaW1lKTtcblxuICAgIC8vIC0tLSBLaXRlICYgVGV0aGVyIExpbmUgLS0tXG4gICAgY29uc3QgcHggPSB0aGlzLnRvTWFwWChkYXRhLnBsYXllclBvcy54KTtcbiAgICBjb25zdCBweSA9IHRoaXMudG9NYXBZKGRhdGEucGxheWVyUG9zLnopO1xuICAgIGNvbnN0IHJhd0t4ID0gdGhpcy50b01hcFgoZGF0YS5raXRlUG9zLngpO1xuICAgIGNvbnN0IHJhd0t5ID0gdGhpcy50b01hcFkoZGF0YS5raXRlUG9zLnopO1xuICAgIGNvbnN0IHBhZCA9IDY7XG4gICAgY29uc3Qga3ggPSBNYXRoLm1heChwYWQsIE1hdGgubWluKHcgLSBwYWQsIHJhd0t4KSk7XG4gICAgY29uc3Qga3kgPSBNYXRoLm1heChwYWQsIE1hdGgubWluKGggLSBwYWQsIHJhd0t5KSk7XG5cbiAgICAvLyBEYXNoZWQga2l0ZSBzdHJpbmdcbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDI1NSwgMjU1LCAyNDAsIDAuODUpJztcbiAgICBjdHgubGluZVdpZHRoID0gMS4yNTtcbiAgICBjdHguc2V0TGluZURhc2goWzMsIDIuNV0pO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKHB4LCBweSk7XG4gICAgY3R4LmxpbmVUbyhreCwga3kpO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgICBjdHgucmVzdG9yZSgpO1xuXG4gICAgLy8gQ2FtZXJhIHZpZXcgY29uZSBmcm9tIHBsYXllclxuICAgIGNvbnN0IGNhbUZ3ZFggPSAtTWF0aC5zaW4oZGF0YS5jYW1lcmFZYXcpO1xuICAgIGNvbnN0IGNhbUZ3ZFogPSAtTWF0aC5jb3MoZGF0YS5jYW1lcmFZYXcpO1xuICAgIGNvbnN0IGNhbUFuZyA9IE1hdGguYXRhbjIoY2FtRndkWiwgY2FtRndkWCk7XG4gICAgY3R4LnNhdmUoKTtcbiAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMjU1LCAyNTUsIDI1NSwgMC4yOCknO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKHB4LCBweSk7XG4gICAgY3R4LmFyYyhweCwgcHksIDE2LCBjYW1BbmcgLSAwLjQ1LCBjYW1BbmcgKyAwLjQ1KTtcbiAgICBjdHguY2xvc2VQYXRoKCk7XG4gICAgY3R4LmZpbGwoKTtcbiAgICBjdHgucmVzdG9yZSgpO1xuXG4gICAgLy8gS2l0ZSBkaWFtb25kIG1hcmtlclxuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnRyYW5zbGF0ZShreCwga3kpO1xuICAgIGN0eC5maWxsU3R5bGUgPSBkYXRhLmtpdGVDb2xvciA/PyAnI2ZmNGQ1YSc7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyNmZmZmZmYnO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjM7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGN0eC5tb3ZlVG8oMCwgLTQuOCk7XG4gICAgY3R4LmxpbmVUbyg0LjIsIDApO1xuICAgIGN0eC5saW5lVG8oMCwgNC44KTtcbiAgICBjdHgubGluZVRvKC00LjIsIDApO1xuICAgIGN0eC5jbG9zZVBhdGgoKTtcbiAgICBjdHguZmlsbCgpO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgICBjdHgucmVzdG9yZSgpO1xuXG4gICAgLy8gUGxheWVyIHBvc2l0aW9uICYgZmFjaW5nIGNoZXZyb25cbiAgICBjb25zdCBmYWNlWCA9IE1hdGguc2luKGRhdGEucGxheWVyRmFjaW5nKTtcbiAgICBjb25zdCBmYWNlWiA9IE1hdGguY29zKGRhdGEucGxheWVyRmFjaW5nKTtcbiAgICBjb25zdCBmYWNlQW5nID0gTWF0aC5hdGFuMihmYWNlWiwgZmFjZVgpO1xuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnRyYW5zbGF0ZShweCwgcHkpO1xuICAgIGN0eC5yb3RhdGUoZmFjZUFuZyk7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZmZkODRkJztcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAnIzE4MjQzOCc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDEuNDtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyg2LjIsIDApO1xuICAgIGN0eC5saW5lVG8oLTQuMiwgLTQuNCk7XG4gICAgY3R4LmxpbmVUbygtMi4yLCAwKTtcbiAgICBjdHgubGluZVRvKC00LjIsIDQuNCk7XG4gICAgY3R4LmNsb3NlUGF0aCgpO1xuICAgIGN0eC5maWxsKCk7XG4gICAgY3R4LnN0cm9rZSgpO1xuICAgIGN0eC5yZXN0b3JlKCk7XG5cbiAgICAvLyBTdWJ0bGUgTm9ydGggaW5kaWNhdG9yIGF0IHRvcC1sZWZ0IG9mIGNhbnZhc1xuICAgIGN0eC5maWxsU3R5bGUgPSAncmdiYSgxMiwgMjgsIDU2LCAwLjcyKSc7XG4gICAgY3R4LmZpbGxSZWN0KDQsIDQsIDE1LCAxNCk7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZmZmZmZmJztcbiAgICBjdHguZm9udCA9ICdib2xkIDlweCBcIlNwYWNlTW9ub1wiLCBtb25vc3BhY2UnO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG4gICAgY3R4LmZpbGxUZXh0KCdOJywgMTEuNSwgMTEuNSk7XG5cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBkcmF3V2luZE92ZXJsYXkoXG4gICAgY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsXG4gICAgdzogbnVtYmVyLFxuICAgIGg6IG51bWJlcixcbiAgICB3aW5kQW5nbGU6IG51bWJlcixcbiAgICB3aW5kU3BlZWQ6IG51bWJlcixcbiAgICBzaW1UaW1lOiBudW1iZXJcbiAgKTogdm9pZCB7XG4gICAgLy8gV2luZCBibG93cyB0b3dhcmQgKHd4LCB3eikgaW4gbWFwIGNvb3JkcyAoWCByaWdodCwgWiBkb3duKVxuICAgIGNvbnN0IHd4ID0gTWF0aC5jb3Mod2luZEFuZ2xlKTtcbiAgICBjb25zdCB3eiA9IE1hdGguc2luKHdpbmRBbmdsZSk7XG4gICAgLy8gUGVycGVuZGljdWxhciB2ZWN0b3IgZm9yIHBhcmFsbGVsIHdpbmQgc3RyZWFtIGFycm93c1xuICAgIGNvbnN0IHBlcnBYID0gLXd6O1xuICAgIGNvbnN0IHBlcnBZID0gd3g7XG5cbiAgICBjb25zdCBjeCA9IHcgKiAwLjU7XG4gICAgY29uc3QgY3kgPSBoICogMC41MjtcblxuICAgIC8vIDEpIEFuaW1hdGVkIHdpbmQtZmxvdyBhcnJvd3Mgc3dlZXBpbmcgZnJvbSB1cHdpbmQgc2lkZSB0b3dhcmQgZG93bndpbmQgc2lkZVxuICAgIGNvbnN0IGRyaWZ0ID0gKChzaW1UaW1lICogKDEwICsgd2luZFNwZWVkICogMS40KSkgJSAyNCkgLSAxMjtcbiAgICBjdHguc2F2ZSgpO1xuICAgIGZvciAoY29uc3QgbGFuZSBvZiBbLTI2LCAwLCAyNl0pIHtcbiAgICAgIGNvbnN0IGJhc2VYID0gY3ggKyBwZXJwWCAqIGxhbmUgKyB3eCAqIGRyaWZ0O1xuICAgICAgY29uc3QgYmFzZVkgPSBjeSArIHBlcnBZICogbGFuZSArIHd6ICogZHJpZnQ7XG4gICAgICBjb25zdCBoYWxmTGVuID0gMTE7XG4gICAgICBjb25zdCB4MCA9IGJhc2VYIC0gd3ggKiBoYWxmTGVuO1xuICAgICAgY29uc3QgeTAgPSBiYXNlWSAtIHd6ICogaGFsZkxlbjtcbiAgICAgIGNvbnN0IHgxID0gYmFzZVggKyB3eCAqIGhhbGZMZW47XG4gICAgICBjb25zdCB5MSA9IGJhc2VZICsgd3ogKiBoYWxmTGVuO1xuXG4gICAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSgzMCwgMTMwLCAyMzUsIDAuNzIpJztcbiAgICAgIGN0eC5saW5lV2lkdGggPSAyLjA7XG4gICAgICBjdHgubGluZUNhcCA9ICdyb3VuZCc7XG4gICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICBjdHgubW92ZVRvKHgwLCB5MCk7XG4gICAgICBjdHgubGluZVRvKHgxLCB5MSk7XG4gICAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAgIC8vIEFycm93aGVhZFxuICAgICAgY29uc3QgaGVhZCA9IDUuMjtcbiAgICAgIGN0eC5maWxsU3R5bGUgPSAncmdiYSgzMCwgMTMwLCAyMzUsIDAuODUpJztcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5tb3ZlVG8oeDEsIHkxKTtcbiAgICAgIGN0eC5saW5lVG8oeDEgLSB3eCAqIGhlYWQgKyBwZXJwWCAqIChoZWFkICogMC42KSwgeTEgLSB3eiAqIGhlYWQgKyBwZXJwWSAqIChoZWFkICogMC42KSk7XG4gICAgICBjdHgubGluZVRvKHgxIC0gd3ggKiBoZWFkIC0gcGVycFggKiAoaGVhZCAqIDAuNiksIHkxIC0gd3ogKiBoZWFkIC0gcGVycFkgKiAoaGVhZCAqIDAuNikpO1xuICAgICAgY3R4LmNsb3NlUGF0aCgpO1xuICAgICAgY3R4LmZpbGwoKTtcbiAgICB9XG5cbiAgICAvLyAyKSBQcm9taW5lbnQgdXB3aW5kLWVkZ2Ugb3JpZ2luIGFycm93IHNob3dpbmcgdW5taXN0YWthYmx5IHdoZXJlIHRoZSB3aW5kIGlzIGJsb3dpbmcgRlJPTVxuICAgIC8vIFBsYWNlIHRhaWwgbmVhciB0aGUgdXB3aW5kIGJvdW5kYXJ5ICgtd3gsIC13eikgcG9pbnRpbmcgaW53YXJkIGFsb25nICgrd3gsICt3eilcbiAgICBjb25zdCBlZGdlUnggPSB3ICogMC40MztcbiAgICBjb25zdCBlZGdlUnkgPSBoICogMC40MjtcbiAgICBjb25zdCBmcm9tWCA9IC13eDtcbiAgICBjb25zdCBmcm9tWSA9IC13ejtcbiAgICBjb25zdCB0RWRnZSA9IDEgLyBNYXRoLm1heChNYXRoLmFicyhmcm9tWCkgLyBlZGdlUngsIE1hdGguYWJzKGZyb21ZKSAvIGVkZ2VSeSwgMC4wMDEpO1xuICAgIGNvbnN0IHRhaWxYID0gY3ggKyBmcm9tWCAqIHRFZGdlO1xuICAgIGNvbnN0IHRhaWxZID0gY3kgKyBmcm9tWSAqIHRFZGdlO1xuICAgIGNvbnN0IHRpcFggPSB0YWlsWCArIHd4ICogMjI7XG4gICAgY29uc3QgdGlwWSA9IHRhaWxZICsgd3ogKiAyMjtcblxuICAgIC8vIERhcmsgb3V0bGluZSBmb3IgY29udHJhc3Qgb3ZlciBzYW5keSB5YXJkIG9yIGdyYXNzXG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJ3JnYmEoMTAsIDI0LCA1MiwgMC44NSknO1xuICAgIGN0eC5saW5lV2lkdGggPSA1LjU7XG4gICAgY3R4LmxpbmVDYXAgPSAncm91bmQnO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKHRhaWxYLCB0YWlsWSk7XG4gICAgY3R4LmxpbmVUbyh0aXBYLCB0aXBZKTtcbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyBCcmlnaHQgY3lhbi13aGl0ZSBhcnJvdyBzaGFmdFxuICAgIGN0eC5zdHJva2VTdHlsZSA9ICcjNWNlNmZmJztcbiAgICBjdHgubGluZVdpZHRoID0gMy4wO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKHRhaWxYLCB0YWlsWSk7XG4gICAgY3R4LmxpbmVUbyh0aXBYLCB0aXBZKTtcbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICAvLyBPcmlnaW4gcmluZyBhdCB0aGUgdXB3aW5kIHRhaWwgc28gcGxheWVycyBzZWUgXCJ3aW5kIHN0YXJ0cyBmcm9tIGhlcmVcIlxuICAgIGN0eC5maWxsU3R5bGUgPSAnIzBjMjM0NCc7XG4gICAgY3R4LnN0cm9rZVN0eWxlID0gJyM1Y2U2ZmYnO1xuICAgIGN0eC5saW5lV2lkdGggPSAxLjY7XG4gICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgIGN0eC5hcmModGFpbFgsIHRhaWxZLCAzLjYsIDAsIE1hdGguUEkgKiAyKTtcbiAgICBjdHguZmlsbCgpO1xuICAgIGN0eC5zdHJva2UoKTtcblxuICAgIC8vIENyaXNwIGFycm93aGVhZCBwb2ludGluZyBpbiB3aW5kIGZsb3cgZGlyZWN0aW9uXG4gICAgY29uc3QgYWggPSA4LjA7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjNWNlNmZmJztcbiAgICBjdHguc3Ryb2tlU3R5bGUgPSAncmdiYSgxMCwgMjQsIDUyLCAwLjg1KSc7XG4gICAgY3R4LmxpbmVXaWR0aCA9IDEuNDtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbyh0aXBYICsgd3ggKiAzLCB0aXBZICsgd3ogKiAzKTtcbiAgICBjdHgubGluZVRvKHRpcFggLSB3eCAqIGFoICsgcGVycFggKiAoYWggKiAwLjY1KSwgdGlwWSAtIHd6ICogYWggKyBwZXJwWSAqIChhaCAqIDAuNjUpKTtcbiAgICBjdHgubGluZVRvKHRpcFggLSB3eCAqIGFoIC0gcGVycFggKiAoYWggKiAwLjY1KSwgdGlwWSAtIHd6ICogYWggLSBwZXJwWSAqIChhaCAqIDAuNjUpKTtcbiAgICBjdHguY2xvc2VQYXRoKCk7XG4gICAgY3R4LmZpbGwoKTtcbiAgICBjdHguc3Ryb2tlKCk7XG5cbiAgICBjdHgucmVzdG9yZSgpO1xuICB9XG59XG4iLCAiaW1wb3J0ICogYXMgVEhSRUUgZnJvbSAndGhyZWUnO1xuaW1wb3J0IHR5cGUgeyBFZmZlY3RDb21wb3NlciB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9FZmZlY3RDb21wb3Nlci5qcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgV2FybXVwT3B0aW9ucyB7XG4gIHJlbmRlcmVyOiBUSFJFRS5XZWJHTFJlbmRlcmVyO1xuICBzY2VuZTogVEhSRUUuU2NlbmU7XG4gIGNhbWVyYTogVEhSRUUuQ2FtZXJhO1xuICBjb21wb3Nlcj86IEVmZmVjdENvbXBvc2VyO1xuICB0ZXh0dXJlcz86IFRIUkVFLlRleHR1cmVbXTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHdhcm11cFNoYWRlcnMoe1xuICByZW5kZXJlcixcbiAgc2NlbmUsXG4gIGNhbWVyYSxcbiAgY29tcG9zZXIsXG4gIHRleHR1cmVzID0gW10sXG59OiBXYXJtdXBPcHRpb25zKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHNhdmVkOiBBcnJheTx7IG9iajogVEhSRUUuT2JqZWN0M0Q7IHZpc2libGU6IGJvb2xlYW47IGZydXN0dW1DdWxsZWQ6IGJvb2xlYW4gfT4gPSBbXTtcbiAgY29uc3QgbGl2ZUxpZ2h0cyA9IG5ldyBTZXQ8VEhSRUUuTGlnaHQ+KCk7XG4gIHNjZW5lLnRyYXZlcnNlVmlzaWJsZSgob2JqKSA9PiB7XG4gICAgaWYgKG9iaiBpbnN0YW5jZW9mIFRIUkVFLkxpZ2h0KSBsaXZlTGlnaHRzLmFkZChvYmopO1xuICB9KTtcblxuICBjb25zdCBwcmV2VGFyZ2V0ID0gcmVuZGVyZXIuZ2V0UmVuZGVyVGFyZ2V0KCk7XG4gIGNvbnN0IHVzZXNPZmZzY3JlZW5QYXNzID1cbiAgICBjb21wb3NlciAhPT0gdW5kZWZpbmVkICYmIGNvbXBvc2VyLnBhc3Nlcy5maWx0ZXIoKHBhc3MpID0+IHBhc3MuZW5hYmxlZCkubGVuZ3RoID4gMTtcblxuICB0cnkge1xuICAgIHNjZW5lLnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5MaWdodCkge1xuICAgICAgICBpZiAob2JqLnZpc2libGUgJiYgIWxpdmVMaWdodHMuaGFzKG9iaikpIHtcbiAgICAgICAgICBzYXZlZC5wdXNoKHsgb2JqLCB2aXNpYmxlOiBvYmoudmlzaWJsZSwgZnJ1c3R1bUN1bGxlZDogb2JqLmZydXN0dW1DdWxsZWQgfSk7XG4gICAgICAgICAgb2JqLnZpc2libGUgPSBmYWxzZTtcbiAgICAgICAgfVxuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuQ2FtZXJhKSByZXR1cm47XG4gICAgICBpZiAoIW9iai52aXNpYmxlIHx8IG9iai5mcnVzdHVtQ3VsbGVkKSB7XG4gICAgICAgIHNhdmVkLnB1c2goeyBvYmosIHZpc2libGU6IG9iai52aXNpYmxlLCBmcnVzdHVtQ3VsbGVkOiBvYmouZnJ1c3R1bUN1bGxlZCB9KTtcbiAgICAgICAgb2JqLnZpc2libGUgPSB0cnVlO1xuICAgICAgICBvYmouZnJ1c3R1bUN1bGxlZCA9IGZhbHNlO1xuICAgICAgfVxuICAgIH0pO1xuXG4gICAgZm9yIChjb25zdCB0ZXggb2YgdGV4dHVyZXMpIHtcbiAgICAgIHJlbmRlcmVyLmluaXRUZXh0dXJlKHRleCk7XG4gICAgfVxuXG4gICAgaWYgKHVzZXNPZmZzY3JlZW5QYXNzICYmIGNvbXBvc2VyKSB7XG4gICAgICByZW5kZXJlci5zZXRSZW5kZXJUYXJnZXQoY29tcG9zZXIucmVhZEJ1ZmZlcik7XG4gICAgfVxuICAgIGF3YWl0IHJlbmRlcmVyLmNvbXBpbGVBc3luYyhzY2VuZSwgY2FtZXJhKTtcbiAgICBpZiAodXNlc09mZnNjcmVlblBhc3MpIHtcbiAgICAgIHJlbmRlcmVyLnNldFJlbmRlclRhcmdldChwcmV2VGFyZ2V0KTtcbiAgICB9XG5cbiAgICBpZiAoY29tcG9zZXIpIHtcbiAgICAgIGNvbXBvc2VyLnJlbmRlcigpO1xuICAgIH0gZWxzZSB7XG4gICAgICByZW5kZXJlci5yZW5kZXIoc2NlbmUsIGNhbWVyYSk7XG4gICAgfVxuICAgIGF3YWl0IG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiByZXF1ZXN0QW5pbWF0aW9uRnJhbWUoKCkgPT4gcmVzb2x2ZSgpKSk7XG4gIH0gZmluYWxseSB7XG4gICAgaWYgKHVzZXNPZmZzY3JlZW5QYXNzKSB7XG4gICAgICByZW5kZXJlci5zZXRSZW5kZXJUYXJnZXQocHJldlRhcmdldCk7XG4gICAgfVxuICAgIGZvciAoY29uc3QgZW50cnkgb2Ygc2F2ZWQpIHtcbiAgICAgIGVudHJ5Lm9iai52aXNpYmxlID0gZW50cnkudmlzaWJsZTtcbiAgICAgIGVudHJ5Lm9iai5mcnVzdHVtQ3VsbGVkID0gZW50cnkuZnJ1c3R1bUN1bGxlZDtcbiAgICB9XG4gIH1cbn1cbiIsICJpbXBvcnQgKiBhcyBUSFJFRSBmcm9tICd0aHJlZSc7XG5pbXBvcnQgeyBHTFRGTG9hZGVyIH0gZnJvbSAndGhyZWUvYWRkb25zL2xvYWRlcnMvR0xURkxvYWRlci5qcyc7XG5pbXBvcnQgeyBLSVRFX0lEUywgS0lURV9TUEVDUyB9IGZyb20gJy4va2l0ZXMnO1xuaW1wb3J0IHR5cGUgeyBLaXRlSWQsIFRoZXJtYWxab25lIH0gZnJvbSAnLi90eXBlcyc7XG5pbXBvcnQgeyBHT0FMX0FMVElUVURFIH0gZnJvbSAnLi9raXRlU2ltJztcblxuZXhwb3J0IGludGVyZmFjZSBDaGFyYWN0ZXJSaWcge1xuICByb290OiBUSFJFRS5Hcm91cDtcbiAgaGVhZD86IFRIUkVFLk9iamVjdDNEO1xuICBhcm1MPzogVEhSRUUuT2JqZWN0M0Q7XG4gIGFybVI/OiBUSFJFRS5PYmplY3QzRDtcbiAgbGVnTD86IFRIUkVFLk9iamVjdDNEO1xuICBsZWdSPzogVEhSRUUuT2JqZWN0M0Q7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgV29ybGRIYW5kbGVzIHtcbiAgcGxheWVyUmlnOiBDaGFyYWN0ZXJSaWc7XG4gIGhlbHBlclJpZzogQ2hhcmFjdGVyUmlnO1xuICBraXRlR3JvdXA6IFRIUkVFLkdyb3VwO1xuICBraXRlTGluZTogVEhSRUUuTGluZTtcbiAgd2luZHNvY2tQaXZvdDogVEhSRUUuT2JqZWN0M0QgfCBudWxsO1xuICBzdW5MaWdodDogVEhSRUUuRGlyZWN0aW9uYWxMaWdodDtcbiAgZ29hbEJlYWNvbjogVEhSRUUuR3JvdXA7XG4gIHRleHR1cmVzOiBUSFJFRS5UZXh0dXJlW107XG4gIHNldEtpdGVUeXBlOiAoaWQ6IEtpdGVJZCkgPT4gdm9pZDtcbiAgdXBkYXRlV2luZFN0cmVha3M6IChkdDogbnVtYmVyLCB3aW5kQW5nbGU6IG51bWJlciwgd2luZFNwZWVkOiBudW1iZXIsIGNlbnRlclBvczogVEhSRUUuVmVjdG9yMykgPT4gdm9pZDtcbiAgdXBkYXRlQ2xvdWRzOiAoZHQ6IG51bWJlciwgd2luZEFuZ2xlOiBudW1iZXIsIHdpbmRTcGVlZDogbnVtYmVyKSA9PiB2b2lkO1xuICB1cGRhdGVUaGVybWFsczogKHRoZXJtYWxzOiBUaGVybWFsWm9uZVtdLCB0aW1lOiBudW1iZXIpID0+IHZvaWQ7XG4gIHVwZGF0ZUtpdGVUYWlsczogKHRpbWU6IG51bWJlciwgd2luZFNwZWVkOiBudW1iZXIpID0+IHZvaWQ7XG4gIHVwZGF0ZUZsYWdzOiAodGltZTogbnVtYmVyLCB3aW5kQW5nbGU6IG51bWJlciwgd2luZFNwZWVkOiBudW1iZXIpID0+IHZvaWQ7XG4gIHNwYXduQ29uZmV0dGk6IChvcmlnaW46IFRIUkVFLlZlY3RvcjMpID0+IHZvaWQ7XG4gIGhpZGVDb25mZXR0aTogKCkgPT4gdm9pZDtcbiAgdXBkYXRlQ29uZmV0dGk6IChkdDogbnVtYmVyKSA9PiB2b2lkO1xufVxuXG5mdW5jdGlvbiBjcmVhdGVDb250YWN0U2hhZG93KHJhZGl1czogbnVtYmVyKTogVEhSRUUuTWVzaCB7XG4gIGNvbnN0IGdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KHJhZGl1cyAqIDIsIHJhZGl1cyAqIDIpO1xuICBnZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICBjb25zdCBtYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgIHBvbHlnb25PZmZzZXQ6IHRydWUsXG4gICAgcG9seWdvbk9mZnNldEZhY3RvcjogLTEsXG4gICAgdW5pZm9ybXM6IHsgdU9wYWNpdHk6IHsgdmFsdWU6IDAuNDIgfSB9LFxuICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgdmFyeWluZyB2ZWMyIHZVdjtcbiAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgdlV2ID0gdXY7XG4gICAgICAgIGdsX1Bvc2l0aW9uID0gcHJvamVjdGlvbk1hdHJpeCAqIG1vZGVsVmlld01hdHJpeCAqIHZlYzQocG9zaXRpb24sIDEuMCk7XG4gICAgICB9XG4gICAgYCxcbiAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgdW5pZm9ybSBmbG9hdCB1T3BhY2l0eTtcbiAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIGZsb2F0IGQgPSBsZW5ndGgodlV2IC0gMC41KSAqIDIuMDtcbiAgICAgICAgZmxvYXQgYWxwaGEgPSAoMS4wIC0gc21vb3Roc3RlcCgwLjE1LCAxLjAsIGQpKSAqIHVPcGFjaXR5O1xuICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KDAuMDUsIDAuMDgsIDAuMTQsIGFscGhhKTtcbiAgICAgIH1cbiAgICBgLFxuICB9KTtcbiAgY29uc3QgbWVzaCA9IG5ldyBUSFJFRS5NZXNoKGdlbywgbWF0KTtcbiAgbWVzaC5wb3NpdGlvbi55ID0gMC4wMjU7XG4gIHJldHVybiBtZXNoO1xufVxuXG5mdW5jdGlvbiBjcmVhdGVTdW5IYWxvKCk6IFRIUkVFLkdyb3VwIHtcbiAgY29uc3QgZ3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgLy8gQ29yZSBIRFIgTmV3IFllYXIgbW9ybmluZyBzdW4gZGlzYyAodHJpZ2dlcnMgY3Jpc3Agc3VidGxlIHNlbGVjdGl2ZSBibG9vbSlcbiAgY29uc3QgY29yZU1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7XG4gICAgY29sb3I6IG5ldyBUSFJFRS5Db2xvcigxLjUyLCAxLjI4LCAwLjg4KSxcbiAgICBmb2c6IGZhbHNlLFxuICAgIHRvbmVNYXBwZWQ6IGZhbHNlLFxuICB9KTtcbiAgY29uc3QgY29yZSA9IG5ldyBUSFJFRS5NZXNoKG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgyMCwgMTYsIDEyKSwgY29yZU1hdCk7XG4gIGdyb3VwLmFkZChjb3JlKTtcblxuICAvLyBTb2Z0IGFkZGl0aXZlIGF0bW9zcGhlcmljIHN1bnJpc2UvbW9ybmluZyBnbG93IHNwcml0ZSBwbGFuZVxuICBjb25zdCBoYWxvTWF0ID0gbmV3IFRIUkVFLlNoYWRlck1hdGVyaWFsKHtcbiAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICBibGVuZGluZzogVEhSRUUuQWRkaXRpdmVCbGVuZGluZyxcbiAgICBmb2c6IGZhbHNlLFxuICAgIHVuaWZvcm1zOiB7XG4gICAgICB1Q29sb3I6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignI2ZmZTRhZCcpIH0sXG4gICAgfSxcbiAgICB2ZXJ0ZXhTaGFkZXI6IGBcbiAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZVdiA9IHV2O1xuICAgICAgICB2ZWM0IG12Q2VudGVyID0gbW9kZWxWaWV3TWF0cml4ICogdmVjNCgwLjAsIDAuMCwgMC4wLCAxLjApO1xuICAgICAgICBtdkNlbnRlci54eSArPSBwb3NpdGlvbi54eTtcbiAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogbXZDZW50ZXI7XG4gICAgICB9XG4gICAgYCxcbiAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgdW5pZm9ybSB2ZWMzIHVDb2xvcjtcbiAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIGZsb2F0IGQgPSBsZW5ndGgodlV2IC0gMC41KSAqIDIuMDtcbiAgICAgICAgZmxvYXQgZ2xvdyA9IGV4cCgtZCAqIGQgKiAzLjYpICogMC40NCArIGV4cCgtZCAqIGQgKiAxMy4wKSAqIDAuNDg7XG4gICAgICAgIGZsb2F0IGFscGhhID0gY2xhbXAoZ2xvdyAqICgxLjAgLSBzbW9vdGhzdGVwKDAuNzUsIDEuMCwgZCkpLCAwLjAsIDEuMCk7XG4gICAgICAgIGdsX0ZyYWdDb2xvciA9IHZlYzQodUNvbG9yICogYWxwaGEsIGFscGhhKTtcbiAgICAgIH1cbiAgICBgLFxuICB9KTtcbiAgY29uc3QgaGFsbyA9IG5ldyBUSFJFRS5NZXNoKG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDE4NSwgMTg1KSwgaGFsb01hdCk7XG4gIGdyb3VwLmFkZChoYWxvKTtcblxuICAvLyBQb3NpdGlvbmVkIGluIHRoZSBlYXN0ZXJuLW5vcnRoZWFzdGVybiBjcmlzcCB3aW50ZXIgbW9ybmluZyBza3ksIGJhbGFuY2luZyBNdC4gRnVqaSBvbiB0aGUgbGVmdFxuICBncm91cC5wb3NpdGlvbi5zZXQoMjg1LCAxODUsIC0zNDApO1xuICBncm91cC5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gIGdyb3VwLnVwZGF0ZU1hdHJpeCgpO1xuICByZXR1cm4gZ3JvdXA7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZU10RnVqaSgpOiBUSFJFRS5NZXNoIHtcbiAgLy8gU3R5bGl6ZWQgaWNvbmljIE10LiBGdWppIChcdTVCQ0NcdTU4RUJcdTVDNzEpIHBsYWNlZCBmYXIgYmVoaW5kIHRoZSBncmVlbiBmb3JlZ3JvdW5kIGhpbGxzIG9uIHRoZSBkaXN0YW50IGhvcml6b24gKDEgZHJhdyBjYWxsKVxuICBjb25zdCByYWRpYWxTZWdzID0gNjQ7XG4gIGNvbnN0IGhlaWdodFNlZ3MgPSAyNDtcbiAgY29uc3QgYmFzZVJhZGl1cyA9IDU2MDtcbiAgY29uc3QgdG9wUmFkaXVzID0gNTI7XG4gIGNvbnN0IGhlaWdodCA9IDM4NTtcblxuICBjb25zdCBwb3NpdGlvbnM6IG51bWJlcltdID0gW107XG4gIGNvbnN0IHV2czogbnVtYmVyW10gPSBbXTtcbiAgY29uc3QgaW5kaWNlczogbnVtYmVyW10gPSBbXTtcblxuICBmb3IgKGxldCBpeSA9IDA7IGl5IDw9IGhlaWdodFNlZ3M7IGl5KyspIHtcbiAgICBjb25zdCB0ID0gaXkgLyBoZWlnaHRTZWdzOyAvLyAwID0gYmFzZSwgMSA9IHN1bW1pdCByaW1cbiAgICAvLyBDbGFzc2ljIHN3ZWVwaW5nIGNvbmNhdmUgY2F0ZW5hcnkgc2lsaG91ZXR0ZSBvZiBNdC4gRnVqaVxuICAgIGNvbnN0IHJCYXNlID0gdG9wUmFkaXVzICsgKGJhc2VSYWRpdXMgLSB0b3BSYWRpdXMpICogTWF0aC5wb3coMSAtIHQsIDEuODIpO1xuICAgIGNvbnN0IHlCYXNlID0gdCAqIGhlaWdodDtcblxuICAgIGZvciAobGV0IGl4ID0gMDsgaXggPD0gcmFkaWFsU2VnczsgaXgrKykge1xuICAgICAgY29uc3QgdSA9IGl4IC8gcmFkaWFsU2VncztcbiAgICAgIGNvbnN0IGFuZyA9IHUgKiBNYXRoLlBJICogMjtcbiAgICAgIC8vIFN1YnRsZSB2b2xjYW5pYyByaWRnZXMgJiBndWxsaWVzIHJhZGlhdGluZyBmcm9tIHRoZSBzdW1taXRcbiAgICAgIGNvbnN0IHJpZGdlID1cbiAgICAgICAgTWF0aC5zaW4oYW5nICogNy4wICsgMC42KSAqIDAuMDI0ICtcbiAgICAgICAgTWF0aC5zaW4oYW5nICogMTMuMCAtIDEuMSkgKiAwLjAxMiArXG4gICAgICAgIE1hdGguY29zKGFuZyAqIDUuMCArIDIuMikgKiAwLjAxNjtcbiAgICAgIGNvbnN0IHIgPSByQmFzZSAqICgxICsgcmlkZ2UgKiAoMSAtIHQgKiAwLjU1KSk7XG4gICAgICAvLyBTbGlnaHQgZ2VudGxlIHVuZHVsYXRpb24gYWxvbmcgdGhlIGNhbGRlcmEgc3VtbWl0IHJpbSAoXHU1MjYzXHUzMEY2XHU1Q0YwIHNpbGhvdWV0dGUpXG4gICAgICBjb25zdCByaW1EaXAgPSB0ID4gMC45MiA/IE1hdGguc2luKGFuZyAqIDMuMCArIDAuNCkgKiA1LjQgKiAoKHQgLSAwLjkyKSAvIDAuMDgpIDogMDtcbiAgICAgIGNvbnN0IHggPSBNYXRoLmNvcyhhbmcpICogcjtcbiAgICAgIGNvbnN0IHogPSBNYXRoLnNpbihhbmcpICogcjtcbiAgICAgIHBvc2l0aW9ucy5wdXNoKHgsIHlCYXNlICsgcmltRGlwLCB6KTtcbiAgICAgIHV2cy5wdXNoKHUsIHQpO1xuICAgIH1cbiAgfVxuXG4gIC8vIENsb3NlIHRoZSBmbGF0IGNhbGRlcmEgc3VtbWl0IGNhcFxuICBjb25zdCBzdHJpZGUgPSByYWRpYWxTZWdzICsgMTtcbiAgZm9yIChsZXQgaXkgPSAwOyBpeSA8IGhlaWdodFNlZ3M7IGl5KyspIHtcbiAgICBmb3IgKGxldCBpeCA9IDA7IGl4IDwgcmFkaWFsU2VnczsgaXgrKykge1xuICAgICAgY29uc3QgYSA9IGl5ICogc3RyaWRlICsgaXg7XG4gICAgICBjb25zdCBiID0gYSArIDE7XG4gICAgICBjb25zdCBjID0gKGl5ICsgMSkgKiBzdHJpZGUgKyBpeDtcbiAgICAgIGNvbnN0IGQgPSBjICsgMTtcbiAgICAgIGluZGljZXMucHVzaChhLCBjLCBiKTtcbiAgICAgIGluZGljZXMucHVzaChiLCBjLCBkKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgY2VudGVySWR4ID0gcG9zaXRpb25zLmxlbmd0aCAvIDM7XG4gIHBvc2l0aW9ucy5wdXNoKDAsIGhlaWdodCAtIDUuMCwgMCk7XG4gIHV2cy5wdXNoKDAuNSwgMS4wKTtcbiAgY29uc3QgdG9wUm93U3RhcnQgPSBoZWlnaHRTZWdzICogc3RyaWRlO1xuICBmb3IgKGxldCBpeCA9IDA7IGl4IDwgcmFkaWFsU2VnczsgaXgrKykge1xuICAgIGluZGljZXMucHVzaCh0b3BSb3dTdGFydCArIGl4LCBjZW50ZXJJZHgsIHRvcFJvd1N0YXJ0ICsgaXggKyAxKTtcbiAgfVxuXG4gIGNvbnN0IGdlbyA9IG5ldyBUSFJFRS5CdWZmZXJHZW9tZXRyeSgpO1xuICBnZW8uc2V0QXR0cmlidXRlKCdwb3NpdGlvbicsIG5ldyBUSFJFRS5GbG9hdDMyQnVmZmVyQXR0cmlidXRlKHBvc2l0aW9ucywgMykpO1xuICBnZW8uc2V0QXR0cmlidXRlKCd1dicsIG5ldyBUSFJFRS5GbG9hdDMyQnVmZmVyQXR0cmlidXRlKHV2cywgMikpO1xuICBnZW8uc2V0SW5kZXgoaW5kaWNlcyk7XG4gIGdlby5jb21wdXRlVmVydGV4Tm9ybWFscygpO1xuXG4gIGNvbnN0IG1hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgdW5pZm9ybXM6IHtcbiAgICAgIHVTdW5EaXI6IHsgdmFsdWU6IG5ldyBUSFJFRS5WZWN0b3IzKDAuNjIsIDAuNTYsIC0wLjU0KS5ub3JtYWxpemUoKSB9LFxuICAgICAgdUZvZ0NvbG9yOiB7IHZhbHVlOiBuZXcgVEhSRUUuQ29sb3IoJyNkNmViZmYnKSB9LFxuICAgIH0sXG4gICAgdmVydGV4U2hhZGVyOiBgXG4gICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkTm9ybWFsO1xuICAgICAgdmFyeWluZyB2ZWMzIHZMb2NhbFBvcztcbiAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZVdiA9IHV2O1xuICAgICAgICB2TG9jYWxQb3MgPSBwb3NpdGlvbjtcbiAgICAgICAgdldvcmxkTm9ybWFsID0gbm9ybWFsaXplKG1hdDMobW9kZWxNYXRyaXgpICogbm9ybWFsKTtcbiAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogbW9kZWxWaWV3TWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgIH1cbiAgICBgLFxuICAgIGZyYWdtZW50U2hhZGVyOiBgXG4gICAgICB1bmlmb3JtIHZlYzMgdVN1bkRpcjtcbiAgICAgIHVuaWZvcm0gdmVjMyB1Rm9nQ29sb3I7XG4gICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkTm9ybWFsO1xuICAgICAgdmFyeWluZyB2ZWMzIHZMb2NhbFBvcztcbiAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZlYzMgTiA9IG5vcm1hbGl6ZSh2V29ybGROb3JtYWwpO1xuICAgICAgICBmbG9hdCBoID0gY2xhbXAodlV2LnksIDAuMCwgMS4wKTtcbiAgICAgICAgZmxvYXQgYW5nID0gYXRhbih2TG9jYWxQb3MueiwgdkxvY2FsUG9zLngpO1xuXG4gICAgICAgIC8vIEphZ2dlZCBuYXR1cmFsIHNub3ctY2FwIGZpbmdlcnMgZGVzY2VuZGluZyBpbnRvIHZvbGNhbmljIGd1bGxpZXNcbiAgICAgICAgZmxvYXQgc25vd0xpbmUgPSAwLjU2XG4gICAgICAgICAgKyBzaW4oYW5nICogOS4wICsgMC41KSAqIDAuMDc1XG4gICAgICAgICAgKyBzaW4oYW5nICogMTcuMCAtIDEuMikgKiAwLjA0MlxuICAgICAgICAgICsgY29zKGFuZyAqIDUuMCArIDIuMCkgKiAwLjAzMjtcbiAgICAgICAgZmxvYXQgc25vd01hc2sgPSBzbW9vdGhzdGVwKHNub3dMaW5lIC0gMC4wMzUsIHNub3dMaW5lICsgMC4wMzUsIGgpO1xuXG4gICAgICAgIC8vIERpc3RhbnQgaW5kaWdvLWJsdWUgbW91bnRhaW4gc2xvcGUgdHJhbnNpdGlvbmluZyB0byBwYWxlciBtaXN0eSBmb290aGlsbHNcbiAgICAgICAgdmVjMyBzbG9wZURlZXAgPSB2ZWMzKDAuMjYsIDAuNDIsIDAuNjgpO1xuICAgICAgICB2ZWMzIHNsb3BlTWlkID0gdmVjMygwLjQ0LCAwLjYwLCAwLjgyKTtcbiAgICAgICAgdmVjMyBzbG9wZUNvbCA9IG1peChzbG9wZU1pZCwgc2xvcGVEZWVwLCBzbW9vdGhzdGVwKDAuMDgsIDAuNjgsIGgpKTtcblxuICAgICAgICAvLyBDcmlzcCBzdW5saXQgc25vdyB3aXRoIHdhcm0gbW9ybmluZyBzdW5saWdodCAmIGNvb2wgc2t5IHNoYWRvd3NcbiAgICAgICAgZmxvYXQgbmRsID0gZG90KE4sIHVTdW5EaXIpO1xuICAgICAgICBmbG9hdCBzdW5MaXQgPSBzbW9vdGhzdGVwKC0wLjE4LCAwLjc4LCBuZGwpO1xuICAgICAgICB2ZWMzIHNub3dMaXQgPSB2ZWMzKDEuMCwgMC45OSwgMC45Nik7XG4gICAgICAgIHZlYzMgc25vd1NoYWRlID0gdmVjMygwLjcyLCAwLjg0LCAwLjk4KTtcbiAgICAgICAgdmVjMyBzbm93Q29sID0gbWl4KHNub3dTaGFkZSwgc25vd0xpdCwgc3VuTGl0KTtcblxuICAgICAgICAvLyBXYXJtIG1vcm5pbmcgcGVhY2gtZ29sZCBzaGVlbiBvbiBzdW5saXQgc2xvcGVzXG4gICAgICAgIHZlYzMgc2xvcGVTaGFkZWQgPSBzbG9wZUNvbCAqICgwLjc4ICsgMC4zNCAqIHN1bkxpdCkgKyB2ZWMzKDAuMDgsIDAuMDUsIDAuMDIpICogbWF4KG5kbCwgMC4wKTtcbiAgICAgICAgdmVjMyBjb2wgPSBtaXgoc2xvcGVTaGFkZWQsIHNub3dDb2wsIHNub3dNYXNrKTtcblxuICAgICAgICAvLyBEaXN0YW50IGF0bW9zcGhlcmljIGFlcmlhbCBwZXJzcGVjdGl2ZSBzbyBNdC4gRnVqaSBzaXRzIGZhciBiZWhpbmQgdGhlIGdyZWVuIGZvcmVncm91bmQgaGlsbHNcbiAgICAgICAgZmxvYXQgYmFzZUhhemUgPSAoMS4wIC0gc21vb3Roc3RlcCgwLjAsIDAuNTIsIGgpKSAqIDAuNTY7XG4gICAgICAgIGZsb2F0IGRpc3RIYXplID0gMC4yNDtcbiAgICAgICAgY29sID0gbWl4KGNvbCwgdUZvZ0NvbG9yLCBjbGFtcChiYXNlSGF6ZSArIGRpc3RIYXplLCAwLjAsIDAuNzQpKTtcblxuICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCwgMS4wKTtcbiAgICAgICAgI2luY2x1ZGUgPHRvbmVtYXBwaW5nX2ZyYWdtZW50PlxuICAgICAgICAjaW5jbHVkZSA8Y29sb3JzcGFjZV9mcmFnbWVudD5cbiAgICAgIH1cbiAgICBgLFxuICB9KTtcblxuICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2goZ2VvLCBtYXQpO1xuICAvLyBQbGFjZWQgZmFyIGJlaGluZCB0aGUgZm9yZWdyb3VuZCBncmVlbiBoaWxscyAoaGlsbHMgc2l0IGF0IHogfiAtNDYwLi4tNjYwOyBGdWppIGZyb250IHNraXJ0IHN0YXJ0cyBhdCB6ID0gLTEwMDApXG4gIG1lc2gucG9zaXRpb24uc2V0KC0yNDAsIC0xOCwgLTE1NjApO1xuICBtZXNoLm1hdHJpeEF1dG9VcGRhdGUgPSBmYWxzZTtcbiAgbWVzaC51cGRhdGVNYXRyaXgoKTtcbiAgcmV0dXJuIG1lc2g7XG59XG5cbmZ1bmN0aW9uIGFkZFN1YnRsZUNsb3RoR3JhaW4oY3R4OiBDYW52YXNSZW5kZXJpbmdDb250ZXh0MkQsIHc6IG51bWJlciwgaDogbnVtYmVyKTogdm9pZCB7XG4gIC8vIFN1YnRsZSB3b3ZlbiBmYWJyaWMgaG9yaXpvbnRhbC92ZXJ0aWNhbCBzaGVlbiArIGhvaXN0IGVkZ2Ugc2hhZG93XG4gIGN0eC5maWxsU3R5bGUgPSAncmdiYSgwLCAwLCAwLCAwLjAzKSc7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgaDsgeSArPSA2KSB7XG4gICAgY3R4LmZpbGxSZWN0KDAsIHksIHcsIDEpO1xuICB9XG4gIGNvbnN0IGhvaXN0R3JhZCA9IGN0eC5jcmVhdGVMaW5lYXJHcmFkaWVudCgwLCAwLCAyNiwgMCk7XG4gIGhvaXN0R3JhZC5hZGRDb2xvclN0b3AoMCwgJ3JnYmEoMCwgMCwgMCwgMC4xNCknKTtcbiAgaG9pc3RHcmFkLmFkZENvbG9yU3RvcCgxLCAncmdiYSgwLCAwLCAwLCAwLjApJyk7XG4gIGN0eC5maWxsU3R5bGUgPSBob2lzdEdyYWQ7XG4gIGN0eC5maWxsUmVjdCgwLCAwLCAyNiwgaCk7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZUhpbm9tYXJ1VGV4dHVyZSgpOiBUSFJFRS5DYW52YXNUZXh0dXJlIHtcbiAgLy8gT2ZmaWNpYWwgMzoyIEphcGFuZXNlIE5hdGlvbmFsIEZsYWcgKFx1NjVFNVx1NjcyQ1x1NTZGRFx1NjVENyAvIFx1NjVFNVx1MzA2RVx1NEUzOClcbiAgY29uc3QgdyA9IDUxMjtcbiAgY29uc3QgaCA9IDM0MjtcbiAgY29uc3QgY2FudmFzID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnY2FudmFzJyk7XG4gIGNhbnZhcy53aWR0aCA9IHc7XG4gIGNhbnZhcy5oZWlnaHQgPSBoO1xuICBjb25zdCBjdHggPSBjYW52YXMuZ2V0Q29udGV4dCgnMmQnKSE7XG5cbiAgY3R4LmZpbGxTdHlsZSA9ICcjZmNmY2ZhJztcbiAgY3R4LmZpbGxSZWN0KDAsIDAsIHcsIGgpO1xuXG4gIC8vIENyaW1zb24tcmVkIGRpc2MsIGRpYW1ldGVyID0gMy81IG9mIGhlaWdodFxuICBjdHguZmlsbFN0eWxlID0gJyNiYzAwMmQnO1xuICBjdHguYmVnaW5QYXRoKCk7XG4gIGN0eC5hcmModyAqIDAuNSwgaCAqIDAuNSwgaCAqIDAuMywgMCwgTWF0aC5QSSAqIDIpO1xuICBjdHguZmlsbCgpO1xuXG4gIGFkZFN1YnRsZUNsb3RoR3JhaW4oY3R4LCB3LCBoKTtcblxuICBjb25zdCB0ZXggPSBuZXcgVEhSRUUuQ2FudmFzVGV4dHVyZShjYW52YXMpO1xuICB0ZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICB0ZXguYW5pc290cm9weSA9IDQ7XG4gIHJldHVybiB0ZXg7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZUt5b2t1aml0c3VraVRleHR1cmUoKTogVEhSRUUuQ2FudmFzVGV4dHVyZSB7XG4gIC8vIDE2LXJheSBSaXNpbmcgU3VuIEZsYWcgKFx1NjVFRFx1NjVFNVx1NjVENykgaW4gMzoyIGFzcGVjdCByYXRpb1xuICBjb25zdCB3ID0gNTEyO1xuICBjb25zdCBoID0gMzQyO1xuICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdjYW52YXMnKTtcbiAgY2FudmFzLndpZHRoID0gdztcbiAgY2FudmFzLmhlaWdodCA9IGg7XG4gIGNvbnN0IGN0eCA9IGNhbnZhcy5nZXRDb250ZXh0KCcyZCcpITtcblxuICBjdHguZmlsbFN0eWxlID0gJyNmY2ZjZmEnO1xuICBjdHguZmlsbFJlY3QoMCwgMCwgdywgaCk7XG5cbiAgY29uc3QgY3ggPSB3ICogMC41O1xuICBjb25zdCBjeSA9IGggKiAwLjU7XG4gIGNvbnN0IG91dGVyUiA9IE1hdGguaHlwb3QodywgaCk7XG4gIGNvbnN0IHJheXMgPSAxNjtcbiAgY29uc3Qgc3RlcCA9IChNYXRoLlBJICogMikgLyByYXlzOyAvLyAyMi41IGRlZyBwZXIgcGFpclxuICBjb25zdCBoYWxmUmF5ID0gc3RlcCAqIDAuMjU7ICAgICAgIC8vIDExLjI1IGRlZyByZWQsIDExLjI1IGRlZyB3aGl0ZVxuXG4gIGN0eC5maWxsU3R5bGUgPSAnI2JjMDAyZCc7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgcmF5czsgaSsrKSB7XG4gICAgY29uc3QgYSA9IGkgKiBzdGVwO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHgubW92ZVRvKGN4LCBjeSk7XG4gICAgY3R4LmxpbmVUbyhjeCArIE1hdGguY29zKGEgLSBoYWxmUmF5KSAqIG91dGVyUiwgY3kgKyBNYXRoLnNpbihhIC0gaGFsZlJheSkgKiBvdXRlclIpO1xuICAgIGN0eC5saW5lVG8oY3ggKyBNYXRoLmNvcyhhICsgaGFsZlJheSkgKiBvdXRlclIsIGN5ICsgTWF0aC5zaW4oYSArIGhhbGZSYXkpICogb3V0ZXJSKTtcbiAgICBjdHguY2xvc2VQYXRoKCk7XG4gICAgY3R4LmZpbGwoKTtcbiAgfVxuXG4gIC8vIENlbnRyYWwgY3JpbXNvbiBzdW4gZGlzY1xuICBjdHguYmVnaW5QYXRoKCk7XG4gIGN0eC5hcmMoY3gsIGN5LCBoICogMC4yNSwgMCwgTWF0aC5QSSAqIDIpO1xuICBjdHguZmlsbCgpO1xuXG4gIGFkZFN1YnRsZUNsb3RoR3JhaW4oY3R4LCB3LCBoKTtcblxuICBjb25zdCB0ZXggPSBuZXcgVEhSRUUuQ2FudmFzVGV4dHVyZShjYW52YXMpO1xuICB0ZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICB0ZXguYW5pc290cm9weSA9IDQ7XG4gIHJldHVybiB0ZXg7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZUZsYWdNYXRlcmlhbChcbiAgdGV4OiBUSFJFRS5DYW52YXNUZXh0dXJlLFxuICBzaGFyZWRVbmlmb3JtczogeyB1VGltZTogeyB2YWx1ZTogbnVtYmVyIH07IHVXaW5kU3BlZWQ6IHsgdmFsdWU6IG51bWJlciB9IH0sXG4gIHBoYXNlOiBudW1iZXJcbik6IFRIUkVFLk1lc2hMYW1iZXJ0TWF0ZXJpYWwge1xuICBjb25zdCBtYXQgPSBuZXcgVEhSRUUuTWVzaExhbWJlcnRNYXRlcmlhbCh7XG4gICAgbWFwOiB0ZXgsXG4gICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgfSk7XG4gIG1hdC5jdXN0b21Qcm9ncmFtQ2FjaGVLZXkgPSAoKSA9PiAnc2Nob29sLWZsYWctZmx1dHRlci12MSc7XG4gIG1hdC5vbkJlZm9yZUNvbXBpbGUgPSAoc2hhZGVyKSA9PiB7XG4gICAgc2hhZGVyLnVuaWZvcm1zLnVUaW1lID0gc2hhcmVkVW5pZm9ybXMudVRpbWU7XG4gICAgc2hhZGVyLnVuaWZvcm1zLnVXaW5kU3BlZWQgPSBzaGFyZWRVbmlmb3Jtcy51V2luZFNwZWVkO1xuICAgIHNoYWRlci51bmlmb3Jtcy51UGhhc2UgPSB7IHZhbHVlOiBwaGFzZSB9O1xuICAgIHNoYWRlci52ZXJ0ZXhTaGFkZXIgPVxuICAgICAgYHVuaWZvcm0gZmxvYXQgdVRpbWU7XFxudW5pZm9ybSBmbG9hdCB1V2luZFNwZWVkO1xcbnVuaWZvcm0gZmxvYXQgdVBoYXNlO1xcbmAgKyBzaGFkZXIudmVydGV4U2hhZGVyO1xuICAgIHNoYWRlci52ZXJ0ZXhTaGFkZXIgPSBzaGFkZXIudmVydGV4U2hhZGVyLnJlcGxhY2UoXG4gICAgICAnI2luY2x1ZGUgPGJlZ2luX3ZlcnRleD4nLFxuICAgICAgYFxuICAgICAgI2luY2x1ZGUgPGJlZ2luX3ZlcnRleD5cbiAgICAgIC8vIExlZnQgZWRnZSAodXYueCA9IDApIGlzIHBpbm5lZCB0byB0aGUgZmxhZ3BvbGU7IGZseSBlbmQgKHV2LnggPSAxKSBiaWxsb3dzIGluIHRoZSB3aW5kXG4gICAgICBmbG9hdCBmbHkgPSBwb3codXYueCwgMS4xNSk7XG4gICAgICBmbG9hdCBzcGQgPSA0LjIgKyB1V2luZFNwZWVkICogMC40ODtcbiAgICAgIGZsb2F0IHdhdmUxID0gc2luKHVUaW1lICogc3BkIC0gdXYueCAqIDUuMiArIHV2LnkgKiAxLjQgKyB1UGhhc2UpO1xuICAgICAgZmxvYXQgd2F2ZTIgPSBzaW4odVRpbWUgKiAoc3BkICogMS42NSkgLSB1di54ICogOS4wIC0gdXYueSAqIDIuMiArIHVQaGFzZSAqIDEuNyk7XG4gICAgICB0cmFuc2Zvcm1lZC56ICs9ICh3YXZlMSAqIDAuMjggKyB3YXZlMiAqIDAuMDgpICogZmx5O1xuICAgICAgdHJhbnNmb3JtZWQueSArPSBjb3ModVRpbWUgKiAoc3BkICogMC44NSkgLSB1di54ICogMy44ICsgdVBoYXNlKSAqIDAuMDggKiBmbHkgLSAwLjE0ICogZmx5ICogKDEuMCAtIGNsYW1wKHVXaW5kU3BlZWQgLyAxNC4wLCAwLjIsIDEuMCkpO1xuICAgICAgYFxuICAgICk7XG4gIH07XG4gIHJldHVybiBtYXQ7XG59XG5cbmZ1bmN0aW9uIG1ha2VUcmFja01hcmtpbmdzKCk6IFRIUkVFLkdyb3VwIHtcbiAgY29uc3QgZ3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgY29uc3QgbGluZU1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7XG4gICAgY29sb3I6IDB4ZmFmYmY3LFxuICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgIG9wYWNpdHk6IDAuODYsXG4gICAgZGVwdGhXcml0ZTogZmFsc2UsXG4gICAgcG9seWdvbk9mZnNldDogdHJ1ZSxcbiAgICBwb2x5Z29uT2Zmc2V0RmFjdG9yOiAtMSxcbiAgfSk7XG5cbiAgLy8gTWVyZ2UgYWxsIDMgb3ZhbCB0cmFjayBsYW5lcyBpbnRvIGEgc2luZ2xlIGRyYXcgY2FsbCAoc2NhbGVkIDJ4IHdpZHRoICYgZGVwdGggZm9yIDR4LWFyZWEgeWFyZClcbiAgY29uc3QgcnogPSA1MjtcbiAgY29uc3Qgc3RyYWlnaHRIYWxmID0gNDQ7XG4gIGNvbnN0IGNlbnRlclogPSA4O1xuICBjb25zdCByaWJib25WZXJ0czogbnVtYmVyW10gPSBbXTtcbiAgY29uc3Qgd2lkdGggPSAwLjM4O1xuICBjb25zdCBwRGlyID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgY29uc3QgcFNpZGUgPSBuZXcgVEhSRUUuVmVjdG9yMygpO1xuXG4gIGZvciAoY29uc3QgbGFuZU9mZnNldCBvZiBbMCwgNS4yLCAxMC40XSkge1xuICAgIGNvbnN0IHB0czogVEhSRUUuVmVjdG9yM1tdID0gW107XG4gICAgY29uc3QgciA9IHJ6ICsgbGFuZU9mZnNldDtcbiAgICBjb25zdCBzZWdzID0gNDQ7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPD0gc2VnczsgaSsrKSB7XG4gICAgICBjb25zdCBhID0gLU1hdGguUEkgLyAyICsgKE1hdGguUEkgKiBpKSAvIHNlZ3M7XG4gICAgICBwdHMucHVzaChuZXcgVEhSRUUuVmVjdG9yMyhzdHJhaWdodEhhbGYgKyBNYXRoLmNvcyhhKSAqIHIsIDAuMDMsIE1hdGguc2luKGEpICogciArIGNlbnRlclopKTtcbiAgICB9XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPD0gc2VnczsgaSsrKSB7XG4gICAgICBjb25zdCBhID0gTWF0aC5QSSAvIDIgKyAoTWF0aC5QSSAqIGkpIC8gc2VncztcbiAgICAgIHB0cy5wdXNoKG5ldyBUSFJFRS5WZWN0b3IzKC1zdHJhaWdodEhhbGYgKyBNYXRoLmNvcyhhKSAqIHIsIDAuMDMsIE1hdGguc2luKGEpICogciArIGNlbnRlclopKTtcbiAgICB9XG4gICAgcHRzLnB1c2gocHRzWzBdKTtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgcHRzLmxlbmd0aCAtIDE7IGkrKykge1xuICAgICAgY29uc3QgcDAgPSBwdHNbaV07XG4gICAgICBjb25zdCBwMSA9IHB0c1tpICsgMV07XG4gICAgICBwRGlyLnN1YlZlY3RvcnMocDEsIHAwKS5ub3JtYWxpemUoKTtcbiAgICAgIHBTaWRlLnNldCgtcERpci56ICogd2lkdGggKiAwLjUsIDAsIHBEaXIueCAqIHdpZHRoICogMC41KTtcbiAgICAgIGNvbnN0IGF4ID0gcDAueCArIHBTaWRlLngsIGF6ID0gcDAueiArIHBTaWRlLno7XG4gICAgICBjb25zdCBieCA9IHAwLnggLSBwU2lkZS54LCBieiA9IHAwLnogLSBwU2lkZS56O1xuICAgICAgY29uc3QgY3ggPSBwMS54ICsgcFNpZGUueCwgY3ogPSBwMS56ICsgcFNpZGUuejtcbiAgICAgIGNvbnN0IGR4ID0gcDEueCAtIHBTaWRlLngsIGR6ID0gcDEueiAtIHBTaWRlLno7XG4gICAgICByaWJib25WZXJ0cy5wdXNoKGF4LCAwLjAzLCBheiwgYngsIDAuMDMsIGJ6LCBjeCwgMC4wMywgY3opO1xuICAgICAgcmliYm9uVmVydHMucHVzaChieCwgMC4wMywgYnosIGR4LCAwLjAzLCBkeiwgY3gsIDAuMDMsIGN6KTtcbiAgICB9XG4gIH1cbiAgY29uc3QgbWVyZ2VkR2VvID0gbmV3IFRIUkVFLkJ1ZmZlckdlb21ldHJ5KCk7XG4gIG1lcmdlZEdlby5zZXRBdHRyaWJ1dGUoJ3Bvc2l0aW9uJywgbmV3IFRIUkVFLkZsb2F0MzJCdWZmZXJBdHRyaWJ1dGUocmliYm9uVmVydHMsIDMpKTtcbiAgY29uc3QgbGFuZXNNZXNoID0gbmV3IFRIUkVFLk1lc2gobWVyZ2VkR2VvLCBsaW5lTWF0KTtcbiAgbGFuZXNNZXNoLm1hdHJpeEF1dG9VcGRhdGUgPSBmYWxzZTtcbiAgbGFuZXNNZXNoLnVwZGF0ZU1hdHJpeCgpO1xuICBncm91cC5hZGQobGFuZXNNZXNoKTtcblxuICAvLyBDZW50ZXIgZmluaXNoIGxpbmUgYWNyb3NzIHNvdXRoIHN0cmFpZ2h0YXdheVxuICBjb25zdCBmaW5pc2hHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSgwLjcwLCAxMS40KTtcbiAgZmluaXNoR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgY29uc3QgZmluaXNoTWVzaCA9IG5ldyBUSFJFRS5NZXNoKGZpbmlzaEdlbywgbGluZU1hdCk7XG4gIGZpbmlzaE1lc2gucG9zaXRpb24uc2V0KDAsIDAuMDMyLCBjZW50ZXJaICsgcnogKyA1LjIpO1xuICBmaW5pc2hNZXNoLm1hdHJpeEF1dG9VcGRhdGUgPSBmYWxzZTtcbiAgZmluaXNoTWVzaC51cGRhdGVNYXRyaXgoKTtcbiAgZ3JvdXAuYWRkKGZpbmlzaE1lc2gpO1xuXG4gIC8vIE1pZGZpZWxkIGNpcmNsZVxuICBjb25zdCBjaXJjbGVHZW8gPSBuZXcgVEhSRUUuUmluZ0dlb21ldHJ5KDE0LjAsIDE0LjQ4LCA1Nik7XG4gIGNpcmNsZUdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gIGNvbnN0IGNpcmNsZU1lc2ggPSBuZXcgVEhSRUUuTWVzaChjaXJjbGVHZW8sIGxpbmVNYXQpO1xuICBjaXJjbGVNZXNoLnBvc2l0aW9uLnNldCgwLCAwLjAzLCBjZW50ZXJaKTtcbiAgY2lyY2xlTWVzaC5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gIGNpcmNsZU1lc2gudXBkYXRlTWF0cml4KCk7XG4gIGdyb3VwLmFkZChjaXJjbGVNZXNoKTtcblxuICBncm91cC5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gIGdyb3VwLnVwZGF0ZU1hdHJpeCgpO1xuICByZXR1cm4gZ3JvdXA7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZUtpdGVUYWlsTWF0ZXJpYWwoXG4gIGNvbG9ySGV4OiBudW1iZXIsXG4gIHNoYXJlZFVuaWZvcm1zOiB7IHVUaW1lOiB7IHZhbHVlOiBudW1iZXIgfTsgdVdpbmRTcGVlZDogeyB2YWx1ZTogbnVtYmVyIH0gfSxcbiAgcGhhc2U6IG51bWJlclxuKTogVEhSRUUuTWVzaExhbWJlcnRNYXRlcmlhbCB7XG4gIGNvbnN0IG1hdCA9IG5ldyBUSFJFRS5NZXNoTGFtYmVydE1hdGVyaWFsKHtcbiAgICBjb2xvcjogY29sb3JIZXgsXG4gICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgfSk7XG4gIG1hdC5jdXN0b21Qcm9ncmFtQ2FjaGVLZXkgPSAoKSA9PiAna2l0ZS10YWlsLXdhdmUtdjEnO1xuICBtYXQub25CZWZvcmVDb21waWxlID0gKHNoYWRlcikgPT4ge1xuICAgIHNoYWRlci51bmlmb3Jtcy51VGltZSA9IHNoYXJlZFVuaWZvcm1zLnVUaW1lO1xuICAgIHNoYWRlci51bmlmb3Jtcy51V2luZFNwZWVkID0gc2hhcmVkVW5pZm9ybXMudVdpbmRTcGVlZDtcbiAgICBzaGFkZXIudW5pZm9ybXMudVBoYXNlID0geyB2YWx1ZTogcGhhc2UgfTtcbiAgICBzaGFkZXIudmVydGV4U2hhZGVyID1cbiAgICAgIGB1bmlmb3JtIGZsb2F0IHVUaW1lO1xcbnVuaWZvcm0gZmxvYXQgdVdpbmRTcGVlZDtcXG51bmlmb3JtIGZsb2F0IHVQaGFzZTtcXG5gICsgc2hhZGVyLnZlcnRleFNoYWRlcjtcbiAgICBzaGFkZXIudmVydGV4U2hhZGVyID0gc2hhZGVyLnZlcnRleFNoYWRlci5yZXBsYWNlKFxuICAgICAgJyNpbmNsdWRlIDxiZWdpbl92ZXJ0ZXg+JyxcbiAgICAgIGBcbiAgICAgICNpbmNsdWRlIDxiZWdpbl92ZXJ0ZXg+XG4gICAgICBmbG9hdCB0YWlsVCA9IG1heCgwLjAsIC10cmFuc2Zvcm1lZC55IC8gMy41KTtcbiAgICAgIGZsb2F0IHdTcGQgPSA2LjAgKyB1V2luZFNwZWVkICogMC43O1xuICAgICAgdHJhbnNmb3JtZWQueiArPSBzaW4odVRpbWUgKiB3U3BkIC0gdGFpbFQgKiA2LjUgKyB1UGhhc2UpICogMC4zNCAqIHRhaWxUO1xuICAgICAgdHJhbnNmb3JtZWQueCArPSBjb3ModVRpbWUgKiAod1NwZCAqIDAuNykgLSB0YWlsVCAqIDQuNSArIHVQaGFzZSkgKiAwLjE2ICogdGFpbFQ7XG4gICAgICBgXG4gICAgKTtcbiAgfTtcbiAgcmV0dXJuIG1hdDtcbn1cblxuZnVuY3Rpb24gZXh0cmFjdFJpZyhzY2VuZU9iajogVEhSRUUuT2JqZWN0M0QpOiBDaGFyYWN0ZXJSaWcge1xuICBjb25zdCByb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIHJvb3QuYWRkKHNjZW5lT2JqKTtcbiAgc2NlbmVPYmoudHJhdmVyc2UoKGNoaWxkKSA9PiB7XG4gICAgaWYgKGNoaWxkIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgY2hpbGQuY2FzdFNoYWRvdyA9IHRydWU7XG4gICAgICBjaGlsZC5yZWNlaXZlU2hhZG93ID0gZmFsc2U7XG4gICAgfVxuICB9KTtcbiAgcmV0dXJuIHtcbiAgICByb290LFxuICAgIGhlYWQ6IHNjZW5lT2JqLmdldE9iamVjdEJ5TmFtZSgnSGVhZFBpdm90JykgPz8gdW5kZWZpbmVkLFxuICAgIGFybUw6IHNjZW5lT2JqLmdldE9iamVjdEJ5TmFtZSgnQXJtTFBpdm90JykgPz8gdW5kZWZpbmVkLFxuICAgIGFybVI6IHNjZW5lT2JqLmdldE9iamVjdEJ5TmFtZSgnQXJtUlBpdm90JykgPz8gdW5kZWZpbmVkLFxuICAgIGxlZ0w6IHNjZW5lT2JqLmdldE9iamVjdEJ5TmFtZSgnTGVnTFBpdm90JykgPz8gdW5kZWZpbmVkLFxuICAgIGxlZ1I6IHNjZW5lT2JqLmdldE9iamVjdEJ5TmFtZSgnTGVnUlBpdm90JykgPz8gdW5kZWZpbmVkLFxuICB9O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gYnVpbGRXb3JsZChcbiAgc2NlbmU6IFRIUkVFLlNjZW5lLFxuICByZW5kZXJlcjogVEhSRUUuV2ViR0xSZW5kZXJlcixcbiAgaXNNb2JpbGUgPSBmYWxzZVxuKTogUHJvbWlzZTxXb3JsZEhhbmRsZXM+IHtcbiAgY29uc3QgbG9hZGVyID0gbmV3IEdMVEZMb2FkZXIoKTtcbiAgY29uc3QgdGV4TG9hZGVyID0gbmV3IFRIUkVFLlRleHR1cmVMb2FkZXIoKTtcblxuICAvLyBDcmlzcCB3aW50ZXIgLyBOZXcgWWVhciBtb3JuaW5nIGF0bW9zcGhlcmljIGZvZyAoY2xlYXIgdmlzaWJpbGl0eSBzbyBNdC4gRnVqaSByZWFkcyBzaGFycGx5KVxuICBzY2VuZS5mb2cgPSBuZXcgVEhSRUUuRm9nKCcjZDZlYmZmJywgMjkwLCA5ODApO1xuXG4gIC8vIEJhbGFuY2VkIDMtcG9pbnQgY3Jpc3AgTmV3IFllYXIgbW9ybmluZyByaWcgKHBhaXJlZCB3aXRoIFBNUkVNIHNreSBlbnZpcm9ubWVudClcbiAgY29uc3QgaGVtaUxpZ2h0ID0gbmV3IFRIUkVFLkhlbWlzcGhlcmVMaWdodCgweGNiZThmZiwgMHhkNGI2OGMsIDEuMTQpO1xuICBzY2VuZS5hZGQoaGVtaUxpZ2h0KTtcblxuICBjb25zdCBzdW5MaWdodCA9IG5ldyBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0KDB4ZmZlOWJlLCAyLjQ1KTtcbiAgc3VuTGlnaHQucG9zaXRpb24uc2V0KDQyLCA0OCwgMjgpO1xuICBzdW5MaWdodC5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgY29uc3Qgc2hhZG93UmVzID0gaXNNb2JpbGUgPyAxMDI0IDogMjA0ODtcbiAgc3VuTGlnaHQuc2hhZG93Lm1hcFNpemUuc2V0KHNoYWRvd1Jlcywgc2hhZG93UmVzKTtcbiAgc3VuTGlnaHQuc2hhZG93LmNhbWVyYS5uZWFyID0gMTA7XG4gIHN1bkxpZ2h0LnNoYWRvdy5jYW1lcmEuZmFyID0gMTQ1O1xuICBjb25zdCBkID0gMzA7XG4gIHN1bkxpZ2h0LnNoYWRvdy5jYW1lcmEubGVmdCA9IC1kO1xuICBzdW5MaWdodC5zaGFkb3cuY2FtZXJhLnJpZ2h0ID0gZDtcbiAgc3VuTGlnaHQuc2hhZG93LmNhbWVyYS50b3AgPSBkO1xuICBzdW5MaWdodC5zaGFkb3cuY2FtZXJhLmJvdHRvbSA9IC1kO1xuICBzdW5MaWdodC5zaGFkb3cuYmlhcyA9IC0wLjAwMDQ7XG4gIHN1bkxpZ2h0LnNoYWRvdy5ub3JtYWxCaWFzID0gMC4wMztcbiAgc2NlbmUuYWRkKHN1bkxpZ2h0KTtcbiAgc2NlbmUuYWRkKHN1bkxpZ2h0LnRhcmdldCk7XG5cbiAgY29uc3QgZmlsbExpZ2h0ID0gbmV3IFRIUkVFLkRpcmVjdGlvbmFsTGlnaHQoMHg4ZWM2ZmYsIDAuNTYpO1xuICBmaWxsTGlnaHQucG9zaXRpb24uc2V0KC00MiwgMzAsIC0zNCk7XG4gIHNjZW5lLmFkZChmaWxsTGlnaHQpO1xuXG4gIC8vIEdsb3dpbmcgTmV3IFllYXIgbW9ybmluZyBzdW4gZGlzYyArIGF0bW9zcGhlcmljIGhhbG8gJiBpY29uaWMgZGlzdGFudCBNdC4gRnVqaSAoXHU1QkNDXHU1OEVCXHU1QzcxKVxuICBzY2VuZS5hZGQoY3JlYXRlU3VuSGFsbygpKTtcbiAgc2NlbmUuYWRkKGNyZWF0ZU10RnVqaSgpKTtcblxuICAvLyBMb2FkIE5hbm8gQmFuYW5hIFBCUiB0ZXh0dXJlcyArIGVxdWlyZWN0YW5ndWxhciBza3kgKyBhbGwgR0xCIG1vZGVscyBpbiBwYXJhbGxlbFxuICBjb25zdCBbXG4gICAgc2t5VGV4LFxuICAgIGNsYXlUZXgsXG4gICAgY2xheU5vcm1hbFRleCxcbiAgICBjbGF5Um91Z2hUZXgsXG4gICAgZ3Jhc3NUZXgsXG4gICAgcGxheWVyR2x0ZixcbiAgICBoZWxwZXJHbHRmLFxuICAgIHdhZGFrb0dsdGYsXG4gICAgZGVsdGFHbHRmLFxuICAgIHBhcmFmb2lsR2x0ZixcbiAgICBzY2hvb2xHbHRmLFxuICAgIHRyZWVHbHRmLFxuICAgIHdpbmRzb2NrR2x0ZixcbiAgICBjaG91cmVpZGFpR2x0ZixcbiAgICBmbGFncG9sZUdsdGYsXG4gIF0gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgdGV4TG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL3RleHR1cmVzL3NreV9lcXVpcmVjdC5wbmcnKSxcbiAgICB0ZXhMb2FkZXIubG9hZEFzeW5jKCdhc3NldHMvdGV4dHVyZXMvZ3JvdW5kX2NsYXkucG5nJyksXG4gICAgdGV4TG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL3RleHR1cmVzL2dyb3VuZF9jbGF5X25vcm1hbC5kYXRhLnBuZycpLFxuICAgIHRleExvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy90ZXh0dXJlcy9ncm91bmRfY2xheV9yb3VnaG5lc3MuZGF0YS5wbmcnKSxcbiAgICB0ZXhMb2FkZXIubG9hZEFzeW5jKCdhc3NldHMvdGV4dHVyZXMvbWVhZG93X2dyYXNzLnBuZycpLFxuICAgIGxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvcGxheWVyLmdsYicpLFxuICAgIGxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvaGVscGVyLmdsYicpLFxuICAgIGxvYWRlci5sb2FkQXN5bmMoS0lURV9TUEVDUy53YWRha28ubW9kZWxQYXRoKSxcbiAgICBsb2FkZXIubG9hZEFzeW5jKEtJVEVfU1BFQ1MuZGVsdGEubW9kZWxQYXRoKSxcbiAgICBsb2FkZXIubG9hZEFzeW5jKEtJVEVfU1BFQ1MucGFyYWZvaWwubW9kZWxQYXRoKSxcbiAgICBsb2FkZXIubG9hZEFzeW5jKCdhc3NldHMvbW9kZWxzL3NjaG9vbF9idWlsZGluZy5nbGInKSxcbiAgICBsb2FkZXIubG9hZEFzeW5jKCdhc3NldHMvbW9kZWxzL3RyZWUuZ2xiJyksXG4gICAgbG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL21vZGVscy93aW5kc29jay5nbGInKSxcbiAgICBsb2FkZXIubG9hZEFzeW5jKCdhc3NldHMvbW9kZWxzL2Nob3VyZWlkYWkuZ2xiJyksXG4gICAgbG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL21vZGVscy9mbGFncG9sZS5nbGInKSxcbiAgXSk7XG5cbiAgLy8gUGFpbnRlZCBlcXVpcmVjdGFuZ3VsYXIgc2t5Ym94ICsgUE1SRU0gZW52aXJvbm1lbnQgcmVmbGVjdGlvbnNcbiAgc2t5VGV4LmNvbG9yU3BhY2UgPSBUSFJFRS5TUkdCQ29sb3JTcGFjZTtcbiAgc2t5VGV4Lm1hcHBpbmcgPSBUSFJFRS5FcXVpcmVjdGFuZ3VsYXJSZWZsZWN0aW9uTWFwcGluZztcbiAgc2NlbmUuYmFja2dyb3VuZCA9IHNreVRleDtcbiAgY29uc3QgcG1yZW0gPSBuZXcgVEhSRUUuUE1SRU1HZW5lcmF0b3IocmVuZGVyZXIpO1xuICBwbXJlbS5jb21waWxlRXF1aXJlY3Rhbmd1bGFyU2hhZGVyKCk7XG4gIGNvbnN0IGVudlRleCA9IHBtcmVtLmZyb21FcXVpcmVjdGFuZ3VsYXIoc2t5VGV4KS50ZXh0dXJlO1xuICBzY2VuZS5lbnZpcm9ubWVudCA9IGVudlRleDtcbiAgc2NlbmUuZW52aXJvbm1lbnRJbnRlbnNpdHkgPSAwLjU4O1xuICBwbXJlbS5kaXNwb3NlKCk7XG5cbiAgY29uc3QgbWF4QW5pc28gPSBpc01vYmlsZSA/IDQgOiA4O1xuICBjb25zdCBjb25maWd1cmVUaWxlVGV4ID0gKHRleDogVEhSRUUuVGV4dHVyZSwgcng6IG51bWJlciwgcnk6IG51bWJlciwgaXNDb2xvcjogYm9vbGVhbikgPT4ge1xuICAgIGlmIChpc0NvbG9yKSB0ZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICAgIHRleC53cmFwUyA9IFRIUkVFLlJlcGVhdFdyYXBwaW5nO1xuICAgIHRleC53cmFwVCA9IFRIUkVFLlJlcGVhdFdyYXBwaW5nO1xuICAgIHRleC5yZXBlYXQuc2V0KHJ4LCByeSk7XG4gICAgdGV4LmFuaXNvdHJvcHkgPSBtYXhBbmlzbztcbiAgfTtcblxuICBjb25maWd1cmVUaWxlVGV4KGNsYXlUZXgsIDQyLCAzMiwgdHJ1ZSk7XG4gIGNvbmZpZ3VyZVRpbGVUZXgoY2xheU5vcm1hbFRleCwgNDIsIDMyLCBmYWxzZSk7XG4gIGNvbmZpZ3VyZVRpbGVUZXgoY2xheVJvdWdoVGV4LCA0MiwgMzIsIGZhbHNlKTtcbiAgY29uZmlndXJlVGlsZVRleChncmFzc1RleCwgNzIsIDcyLCB0cnVlKTtcblxuICAvLyBTY2hvb2x5YXJkIHBhY2tlZCBjbGF5L2RpcnQgZmllbGQgd2l0aCBQQlIgbm9ybWFsICYgcm91Z2huZXNzIG1hcHNcbiAgY29uc3QgeWFyZEdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDM4NCwgMjg4KTtcbiAgeWFyZEdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gIGNvbnN0IHlhcmRNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgIG1hcDogY2xheVRleCxcbiAgICBjb2xvcjogMHhmZmVjY2YsXG4gICAgbm9ybWFsTWFwOiBjbGF5Tm9ybWFsVGV4LFxuICAgIG5vcm1hbFNjYWxlOiBuZXcgVEhSRUUuVmVjdG9yMigwLjQyLCAwLjQyKSxcbiAgICByb3VnaG5lc3NNYXA6IGNsYXlSb3VnaFRleCxcbiAgICByb3VnaG5lc3M6IDAuOTQsXG4gICAgbWV0YWxuZXNzOiAwLjAsXG4gICAgZW52TWFwSW50ZW5zaXR5OiAwLjMyLFxuICB9KTtcbiAgY29uc3QgeWFyZE1lc2ggPSBuZXcgVEhSRUUuTWVzaCh5YXJkR2VvLCB5YXJkTWF0KTtcbiAgeWFyZE1lc2gucG9zaXRpb24uc2V0KDAsIDAsIDgpO1xuICB5YXJkTWVzaC5yZWNlaXZlU2hhZG93ID0gdHJ1ZTtcbiAgeWFyZE1lc2gubWF0cml4QXV0b1VwZGF0ZSA9IGZhbHNlO1xuICB5YXJkTWVzaC51cGRhdGVNYXRyaXgoKTtcbiAgc2NlbmUuYWRkKHlhcmRNZXNoKTtcblxuICAvLyBPdXRlciBzdXJyb3VuZGluZyBzdW5saXQgbWVhZG93IHBsYW5lXG4gIGNvbnN0IGdyYXNzR2VvID0gbmV3IFRIUkVFLkNpcmNsZUdlb21ldHJ5KDg4MCwgNDApO1xuICBncmFzc0dlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gIGNvbnN0IGdyYXNzTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICBtYXA6IGdyYXNzVGV4LFxuICAgIGNvbG9yOiAweGRlZWZkMCxcbiAgICByb3VnaG5lc3M6IDAuOTIsXG4gICAgbWV0YWxuZXNzOiAwLjAsXG4gIH0pO1xuICBjb25zdCBncmFzc01lc2ggPSBuZXcgVEhSRUUuTWVzaChncmFzc0dlbywgZ3Jhc3NNYXQpO1xuICBncmFzc01lc2gucG9zaXRpb24ueSA9IC0wLjA1O1xuICBncmFzc01lc2gubWF0cml4QXV0b1VwZGF0ZSA9IGZhbHNlO1xuICBncmFzc01lc2gudXBkYXRlTWF0cml4KCk7XG4gIHNjZW5lLmFkZChncmFzc01lc2gpO1xuXG4gIC8vIFJldXNhYmxlIGJ1aWxkIGhlbHBlciBtYXRyaXhcbiAgY29uc3QgdG1wTWF0ID0gbmV3IFRIUkVFLk1hdHJpeDQoKTtcbiAgY29uc3QgdG1wUG9zID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgY29uc3QgdG1wUXVhdCA9IG5ldyBUSFJFRS5RdWF0ZXJuaW9uKCk7XG4gIGNvbnN0IHRtcFNjYWxlID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgY29uc3QgdG1wRXVsZXIgPSBuZXcgVEhSRUUuRXVsZXIoKTtcblxuICAvLyBEaXN0YW50IHJvbGxpbmcgaGlsbHMgcmluZyB3aXRoIG1lYWRvdyB0ZXh0dXJlICYgc29mdCBhdG1vc3BoZXJpYyB0aW50IC0+IDEgc2luZ2xlIEluc3RhbmNlZE1lc2hcbiAgY29uc3QgaGlsbEdyYXNzVGV4ID0gZ3Jhc3NUZXguY2xvbmUoKTtcbiAgaGlsbEdyYXNzVGV4Lm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgY29uZmlndXJlVGlsZVRleChoaWxsR3Jhc3NUZXgsIDYsIDMsIHRydWUpO1xuICBjb25zdCBoaWxsR2VvID0gbmV3IFRIUkVFLlNwaGVyZUdlb21ldHJ5KDEsIDE2LCAxMCk7XG4gIGNvbnN0IGhpbGxNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgIG1hcDogaGlsbEdyYXNzVGV4LFxuICAgIGNvbG9yOiAweDhlYzI5OCxcbiAgICByb3VnaG5lc3M6IDAuOTQsXG4gICAgbWV0YWxuZXNzOiAwLjAsXG4gIH0pO1xuICBjb25zdCBoaWxsSW5zdCA9IG5ldyBUSFJFRS5JbnN0YW5jZWRNZXNoKGhpbGxHZW8sIGhpbGxNYXQsIDE2KTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCAxNjsgaSsrKSB7XG4gICAgY29uc3QgYW5nID0gKGkgLyAxNikgKiBNYXRoLlBJICogMjtcbiAgICBjb25zdCBkaXN0ID0gNDYwICsgKGkgJSAzKSAqIDY1O1xuICAgIHRtcFBvcy5zZXQoTWF0aC5jb3MoYW5nKSAqIGRpc3QsIC0xMCwgTWF0aC5zaW4oYW5nKSAqIGRpc3QpO1xuICAgIHRtcFF1YXQuaWRlbnRpdHkoKTtcbiAgICB0bXBTY2FsZS5zZXQoMTEwICsgKGkgJSA0KSAqIDMyLCAzOCArIChpICUgMykgKiAxOCwgOTUgKyAoaSAlIDIpICogMzYpO1xuICAgIHRtcE1hdC5jb21wb3NlKHRtcFBvcywgdG1wUXVhdCwgdG1wU2NhbGUpO1xuICAgIGhpbGxJbnN0LnNldE1hdHJpeEF0KGksIHRtcE1hdCk7XG4gIH1cbiAgaGlsbEluc3QuaW5zdGFuY2VNYXRyaXgubmVlZHNVcGRhdGUgPSB0cnVlO1xuICBoaWxsSW5zdC5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gIGhpbGxJbnN0LnVwZGF0ZU1hdHJpeCgpO1xuICBzY2VuZS5hZGQoaGlsbEluc3QpO1xuXG4gIC8vIFRyYWNrIG1hcmtpbmdzIG9uIHRoZSBzY2hvb2x5YXJkXG4gIHNjZW5lLmFkZChtYWtlVHJhY2tNYXJraW5ncygpKTtcblxuICAvLyBQZXJpbWV0ZXIgbG93IGZlbmNlIChwb3N0cyArIHJhaWxzKSAtPiAxIHNpbmdsZSBJbnN0YW5jZWRNZXNoIGRyYXcgY2FsbCAoMnggd2lkdGggJiBkZXB0aClcbiAgY29uc3QgZmVuY2VUcmFuc2Zvcm1zOiBBcnJheTxbbnVtYmVyLCBudW1iZXIsIG51bWJlciwgbnVtYmVyLCBudW1iZXIsIG51bWJlcl0+ID0gW1xuICAgIC8vIFJhaWxzOiBbeCwgeSwgeiwgc3gsIHN5LCBzel1cbiAgICBbMCwgMi4xLCAxMzYsIDM1MiwgMC4xNCwgMC4xNF0sIC8vIFNvdXRoIHJhaWxcbiAgICBbMTc2LCAyLjEsIDgsIDAuMTQsIDAuMTQsIDI1Nl0sIC8vIEVhc3QgcmFpbFxuICAgIFstMTc2LCAyLjEsIDgsIDAuMTQsIDAuMTQsIDI1Nl0sIC8vIFdlc3QgcmFpbFxuICAgIFstMTA2LCAyLjEsIC0xMjAsIDE0MCwgMC4xNCwgMC4xNF0sIC8vIE5vcnRoLVdlc3QgZmxhbmsgcmFpbCBiZXNpZGUgc2Nob29sXG4gICAgWzEwNiwgMi4xLCAtMTIwLCAxNDAsIDAuMTQsIDAuMTRdLCAvLyBOb3J0aC1FYXN0IGZsYW5rIHJhaWwgYmVzaWRlIHNjaG9vbFxuICBdO1xuICBmb3IgKGxldCB4ID0gLTE3NjsgeCA8PSAxNzY7IHggKz0gMTYpIHtcbiAgICBmZW5jZVRyYW5zZm9ybXMucHVzaChbeCwgMS4xLCAxMzYsIDAuMTgsIDIuMiwgMC4xOF0pO1xuICB9XG4gIGZvciAobGV0IHogPSAtMTIwOyB6IDw9IDEzNjsgeiArPSAxNikge1xuICAgIGZlbmNlVHJhbnNmb3Jtcy5wdXNoKFstMTc2LCAxLjEsIHosIDAuMTgsIDIuMiwgMC4xOF0pO1xuICAgIGZlbmNlVHJhbnNmb3Jtcy5wdXNoKFsxNzYsIDEuMSwgeiwgMC4xOCwgMi4yLCAwLjE4XSk7XG4gIH1cbiAgZm9yIChsZXQgeCA9IC0xNjA7IHggPD0gLTQwOyB4ICs9IDE2KSB7XG4gICAgZmVuY2VUcmFuc2Zvcm1zLnB1c2goW3gsIDEuMSwgLTEyMCwgMC4xOCwgMi4yLCAwLjE4XSk7XG4gICAgZmVuY2VUcmFuc2Zvcm1zLnB1c2goWy14LCAxLjEsIC0xMjAsIDAuMTgsIDIuMiwgMC4xOF0pO1xuICB9XG4gIGNvbnN0IGZlbmNlSW5zdCA9IG5ldyBUSFJFRS5JbnN0YW5jZWRNZXNoKFxuICAgIG5ldyBUSFJFRS5Cb3hHZW9tZXRyeSgxLCAxLCAxKSxcbiAgICBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoeyBjb2xvcjogMHhlMmVhZjIsIHJvdWdobmVzczogMC4zOCwgbWV0YWxuZXNzOiAwLjQ1IH0pLFxuICAgIGZlbmNlVHJhbnNmb3Jtcy5sZW5ndGhcbiAgKTtcbiAgdG1wUXVhdC5pZGVudGl0eSgpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGZlbmNlVHJhbnNmb3Jtcy5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IFt4LCB5LCB6LCBzeCwgc3ksIHN6XSA9IGZlbmNlVHJhbnNmb3Jtc1tpXTtcbiAgICB0bXBQb3Muc2V0KHgsIHksIHopO1xuICAgIHRtcFNjYWxlLnNldChzeCwgc3ksIHN6KTtcbiAgICB0bXBNYXQuY29tcG9zZSh0bXBQb3MsIHRtcFF1YXQsIHRtcFNjYWxlKTtcbiAgICBmZW5jZUluc3Quc2V0TWF0cml4QXQoaSwgdG1wTWF0KTtcbiAgfVxuICBmZW5jZUluc3QuaW5zdGFuY2VNYXRyaXgubmVlZHNVcGRhdGUgPSB0cnVlO1xuICBmZW5jZUluc3QubWF0cml4QXV0b1VwZGF0ZSA9IGZhbHNlO1xuICBmZW5jZUluc3QudXBkYXRlTWF0cml4KCk7XG4gIHNjZW5lLmFkZChmZW5jZUluc3QpO1xuXG4gIC8vIFNjaG9vbCBCdWlsZGluZyBhbG9uZyBub3J0aCBlZGdlICh6ID0gLTEyNiwgc2NhbGVkIHRvIG1hdGNoIGV4cGFuZGVkIHlhcmQpXG4gIGNvbnN0IHNjaG9vbE9iaiA9IHNjaG9vbEdsdGYuc2NlbmU7XG4gIHNjaG9vbE9iai5wb3NpdGlvbi5zZXQoMCwgMCwgLTEyNik7XG4gIHNjaG9vbE9iai5zY2FsZS5zZXRTY2FsYXIoMS4zNSk7XG4gIHNjaG9vbE9iai50cmF2ZXJzZSgoYykgPT4ge1xuICAgIGlmIChjIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgYy5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICAgIGMucmVjZWl2ZVNoYWRvdyA9IHRydWU7XG4gICAgfVxuICB9KTtcbiAgc2Nob29sT2JqLnVwZGF0ZU1hdHJpeFdvcmxkKHRydWUpO1xuICBzY2VuZS5hZGQoc2Nob29sT2JqKTtcblxuICAvLyBUcmVlcyBsaW5pbmcgdGhlIGV4cGFuZGVkIHNjaG9vbHlhcmQgcGVyaW1ldGVyIC0+IEluc3RhbmNlZE1lc2ggcGVyIG1lc2ggcGFydFxuICBjb25zdCB0cmVlQ29vcmRzOiBBcnJheTxbbnVtYmVyLCBudW1iZXIsIG51bWJlcl0+ID0gW1xuICAgIC8vIE5vcnRoIGZsYW5rcyBiZXNpZGUgc2Nob29sIGJ1aWxkaW5nXG4gICAgWy0xNjgsIC0xMTQsIDEuM10sXG4gICAgWy0xNDQsIC0xMTYsIDEuMTVdLFxuICAgIFstMTIwLCAtMTE0LCAxLjI1XSxcbiAgICBbLTk2LCAtMTE2LCAxLjFdLFxuICAgIFstNzIsIC0xMTQsIDEuMl0sXG4gICAgWy00OCwgLTExNiwgMS4xNV0sXG4gICAgWzQ4LCAtMTE2LCAxLjE1XSxcbiAgICBbNzIsIC0xMTQsIDEuMl0sXG4gICAgWzk2LCAtMTE2LCAxLjFdLFxuICAgIFsxMjAsIC0xMTQsIDEuMjVdLFxuICAgIFsxNDQsIC0xMTYsIDEuMTVdLFxuICAgIFsxNjgsIC0xMTQsIDEuM10sXG4gICAgLy8gV2VzdCBwZXJpbWV0ZXJcbiAgICBbLTE4NCwgLTk2LCAxLjI1XSxcbiAgICBbLTE4NCwgLTY4LCAxLjE1XSxcbiAgICBbLTE4NCwgLTQwLCAxLjNdLFxuICAgIFstMTg0LCAtMTIsIDEuMV0sXG4gICAgWy0xODQsIDE2LCAxLjI1XSxcbiAgICBbLTE4NCwgNDQsIDEuMTVdLFxuICAgIFstMTg0LCA3MiwgMS4yNV0sXG4gICAgWy0xODQsIDEwMCwgMS4xNV0sXG4gICAgWy0xODQsIDEyNCwgMS4zXSxcbiAgICAvLyBFYXN0IHBlcmltZXRlclxuICAgIFsxODQsIC05NiwgMS4yXSxcbiAgICBbMTg0LCAtNjgsIDEuM10sXG4gICAgWzE4NCwgLTQwLCAxLjE1XSxcbiAgICBbMTg0LCAtMTIsIDEuMjVdLFxuICAgIFsxODQsIDE2LCAxLjFdLFxuICAgIFsxODQsIDQ0LCAxLjI1XSxcbiAgICBbMTg0LCA3MiwgMS4xNV0sXG4gICAgWzE4NCwgMTAwLCAxLjNdLFxuICAgIFsxODQsIDEyNCwgMS4yXSxcbiAgICAvLyBTb3V0aCBwZXJpbWV0ZXJcbiAgICBbLTE1NiwgMTQyLCAxLjI1XSxcbiAgICBbLTEyOCwgMTQzLCAxLjE1XSxcbiAgICBbLTEwMCwgMTQyLCAxLjI1XSxcbiAgICBbLTcyLCAxNDMsIDEuMV0sXG4gICAgWy00NCwgMTQyLCAxLjJdLFxuICAgIFstMTYsIDE0MywgMS4xNV0sXG4gICAgWzE2LCAxNDMsIDEuMTVdLFxuICAgIFs0NCwgMTQyLCAxLjJdLFxuICAgIFs3MiwgMTQzLCAxLjFdLFxuICAgIFsxMDAsIDE0MiwgMS4yNV0sXG4gICAgWzEyOCwgMTQzLCAxLjE1XSxcbiAgICBbMTU2LCAxNDIsIDEuMjVdLFxuICBdO1xuICB0cmVlR2x0Zi5zY2VuZS51cGRhdGVNYXRyaXhXb3JsZCh0cnVlKTtcbiAgY29uc3QgdHJlZVBhcnRzOiBBcnJheTx7IGdlb21ldHJ5OiBUSFJFRS5CdWZmZXJHZW9tZXRyeTsgbWF0ZXJpYWw6IFRIUkVFLk1hdGVyaWFsIHwgVEhSRUUuTWF0ZXJpYWxbXTsgbG9jYWxNYXQ6IFRIUkVFLk1hdHJpeDQgfT4gPSBbXTtcbiAgdHJlZUdsdGYuc2NlbmUudHJhdmVyc2UoKGMpID0+IHtcbiAgICBpZiAoYyBpbnN0YW5jZW9mIFRIUkVFLk1lc2gpIHtcbiAgICAgIHRyZWVQYXJ0cy5wdXNoKHtcbiAgICAgICAgZ2VvbWV0cnk6IGMuZ2VvbWV0cnksXG4gICAgICAgIG1hdGVyaWFsOiBjLm1hdGVyaWFsLFxuICAgICAgICBsb2NhbE1hdDogYy5tYXRyaXhXb3JsZC5jbG9uZSgpLFxuICAgICAgfSk7XG4gICAgfVxuICB9KTtcbiAgY29uc3QgdHJlZVJvb3RNYXQgPSBuZXcgVEhSRUUuTWF0cml4NCgpO1xuICBjb25zdCBmaW5hbFBhcnRNYXQgPSBuZXcgVEhSRUUuTWF0cml4NCgpO1xuICBmb3IgKGNvbnN0IHBhcnQgb2YgdHJlZVBhcnRzKSB7XG4gICAgY29uc3QgaW5zdCA9IG5ldyBUSFJFRS5JbnN0YW5jZWRNZXNoKHBhcnQuZ2VvbWV0cnksIHBhcnQubWF0ZXJpYWwsIHRyZWVDb29yZHMubGVuZ3RoKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRyZWVDb29yZHMubGVuZ3RoOyBpKyspIHtcbiAgICAgIGNvbnN0IFt0eCwgdHosIHNjXSA9IHRyZWVDb29yZHNbaV07XG4gICAgICB0bXBQb3Muc2V0KHR4LCAwLCB0eik7XG4gICAgICB0bXBFdWxlci5zZXQoMCwgKHR4ICogMS43ICsgdHogKiAwLjkpICUgKE1hdGguUEkgKiAyKSwgMCk7XG4gICAgICB0bXBRdWF0LnNldEZyb21FdWxlcih0bXBFdWxlcik7XG4gICAgICB0bXBTY2FsZS5zZXRTY2FsYXIoc2MpO1xuICAgICAgdHJlZVJvb3RNYXQuY29tcG9zZSh0bXBQb3MsIHRtcFF1YXQsIHRtcFNjYWxlKTtcbiAgICAgIGZpbmFsUGFydE1hdC5tdWx0aXBseU1hdHJpY2VzKHRyZWVSb290TWF0LCBwYXJ0LmxvY2FsTWF0KTtcbiAgICAgIGluc3Quc2V0TWF0cml4QXQoaSwgZmluYWxQYXJ0TWF0KTtcbiAgICB9XG4gICAgaW5zdC5pbnN0YW5jZU1hdHJpeC5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gICAgaW5zdC5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gICAgaW5zdC51cGRhdGVNYXRyaXgoKTtcbiAgICBzY2VuZS5hZGQoaW5zdCk7XG4gIH1cblxuICAvLyBXaW5kc29jayBwb2xlIGF0IE5FIGNvcm5lciBvZiB0aGUgdHJhY2tcbiAgY29uc3Qgd2luZHNvY2tPYmogPSB3aW5kc29ja0dsdGYuc2NlbmU7XG4gIHdpbmRzb2NrT2JqLnBvc2l0aW9uLnNldCg3MiwgMCwgLTU2KTtcbiAgd2luZHNvY2tPYmoudHJhdmVyc2UoKGMpID0+IHtcbiAgICBpZiAoYyBpbnN0YW5jZW9mIFRIUkVFLk1lc2gpIGMuY2FzdFNoYWRvdyA9IHRydWU7XG4gIH0pO1xuICBzY2VuZS5hZGQod2luZHNvY2tPYmopO1xuICBjb25zdCB3aW5kc29ja1Bpdm90ID0gd2luZHNvY2tPYmouZ2V0T2JqZWN0QnlOYW1lKCdTb2NrUGl2b3QnKSA/PyBudWxsO1xuXG4gIC8vIFBsYXllciAmIEhlbHBlciBjaGFyYWN0ZXJzXG4gIGNvbnN0IHBsYXllclJpZyA9IGV4dHJhY3RSaWcocGxheWVyR2x0Zi5zY2VuZSk7XG4gIHBsYXllclJpZy5yb290LmFkZChjcmVhdGVDb250YWN0U2hhZG93KDAuNDUpKTtcbiAgc2NlbmUuYWRkKHBsYXllclJpZy5yb290KTtcblxuICBjb25zdCBoZWxwZXJSaWcgPSBleHRyYWN0UmlnKGhlbHBlckdsdGYuc2NlbmUpO1xuICBoZWxwZXJSaWcucm9vdC5hZGQoY3JlYXRlQ29udGFjdFNoYWRvdygwLjQ1KSk7XG4gIHNjZW5lLmFkZChoZWxwZXJSaWcucm9vdCk7XG5cbiAgLy8gS2l0ZSB2YXJpYW50cyAoXHU1NDhDXHU1MUU3IC8gXHUzMEM3XHUzMEVCXHUzMEJGXHUzMEFCXHUzMEE0XHUzMEM4IC8gXHUzMDc1XHUzMDhGXHUzMDYzXHUzMDY4XHUzMEFCXHUzMEE0XHUzMEM4KSArIEdQVS1hbmltYXRlZCBmbHV0dGVyaW5nIHRhaWxzXG4gIGNvbnN0IGtpdGVHcm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBjb25zdCB0YWlsVW5pZm9ybXMgPSB7XG4gICAgdVRpbWU6IHsgdmFsdWU6IDAgfSxcbiAgICB1V2luZFNwZWVkOiB7IHZhbHVlOiA2LjggfSxcbiAgfTtcblxuICBjb25zdCBraXRlU2NlbmVzOiBSZWNvcmQ8S2l0ZUlkLCBUSFJFRS5PYmplY3QzRD4gPSB7XG4gICAgd2FkYWtvOiB3YWRha29HbHRmLnNjZW5lLFxuICAgIGRlbHRhOiBkZWx0YUdsdGYuc2NlbmUsXG4gICAgcGFyYWZvaWw6IHBhcmFmb2lsR2x0Zi5zY2VuZSxcbiAgfTtcblxuICBjb25zdCBraXRlVmFyaWFudHMgPSB7fSBhcyBSZWNvcmQ8S2l0ZUlkLCBUSFJFRS5Hcm91cD47XG4gIGZvciAoY29uc3QgaWQgb2YgS0lURV9JRFMpIHtcbiAgICBjb25zdCBzcGVjID0gS0lURV9TUEVDU1tpZF07XG4gICAgY29uc3QgdmFyaWFudEdyb3VwID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gICAgdmFyaWFudEdyb3VwLm5hbWUgPSBgS2l0ZVZhcmlhbnRfJHtpZH1gO1xuXG4gICAgY29uc3QgbW9kZWwgPSBraXRlU2NlbmVzW2lkXTtcbiAgICBtb2RlbC5wb3NpdGlvbi55ID0gc3BlYy5tb2RlbFlPZmZzZXQ7XG4gICAgbW9kZWwudHJhdmVyc2UoKGMpID0+IHtcbiAgICAgIGlmIChjIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkgYy5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICB9KTtcbiAgICB2YXJpYW50R3JvdXAuYWRkKG1vZGVsKTtcblxuICAgIGZvciAoY29uc3QgdGFpbCBvZiBzcGVjLnRhaWxzKSB7XG4gICAgICBjb25zdCB0YWlsR2VvID0gbmV3IFRIUkVFLlBsYW5lR2VvbWV0cnkodGFpbC53aWR0aCwgdGFpbC5sZW5ndGgsIDEsIDEwKTtcbiAgICAgIHRhaWxHZW8udHJhbnNsYXRlKDAsIC10YWlsLmxlbmd0aCAqIDAuNSwgMCk7XG4gICAgICBjb25zdCB0YWlsTWVzaCA9IG5ldyBUSFJFRS5NZXNoKHRhaWxHZW8sIGNyZWF0ZUtpdGVUYWlsTWF0ZXJpYWwodGFpbC5jb2xvciwgdGFpbFVuaWZvcm1zLCB0YWlsLnBoYXNlKSk7XG4gICAgICB0YWlsTWVzaC5wb3NpdGlvbi5zZXQodGFpbC54LCB0YWlsLnksIHRhaWwueik7XG4gICAgICB2YXJpYW50R3JvdXAuYWRkKHRhaWxNZXNoKTtcbiAgICB9XG5cbiAgICB2YXJpYW50R3JvdXAudmlzaWJsZSA9IGlkID09PSAnd2FkYWtvJztcbiAgICBraXRlVmFyaWFudHNbaWRdID0gdmFyaWFudEdyb3VwO1xuICAgIGtpdGVHcm91cC5hZGQodmFyaWFudEdyb3VwKTtcbiAgfVxuXG4gIGNvbnN0IHNldEtpdGVUeXBlID0gKGlkOiBLaXRlSWQpID0+IHtcbiAgICBmb3IgKGNvbnN0IGtpZCBvZiBLSVRFX0lEUykge1xuICAgICAga2l0ZVZhcmlhbnRzW2tpZF0udmlzaWJsZSA9IGtpZCA9PT0gaWQ7XG4gICAgfVxuICB9O1xuXG4gIHNjZW5lLmFkZChraXRlR3JvdXApO1xuXG4gIC8vIER5bmFtaWMgY2F0ZW5hcnkga2l0ZSBzdHJpbmcgKDE4IHNlZ21lbnRzIGlzIHBsZW50eSBzbW9vdGggJiBsaWdodGVyKVxuICBjb25zdCBsaW5lUHRzID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogMTggfSwgKCkgPT4gbmV3IFRIUkVFLlZlY3RvcjMoKSk7XG4gIGNvbnN0IGxpbmVHZW8gPSBuZXcgVEhSRUUuQnVmZmVyR2VvbWV0cnkoKS5zZXRGcm9tUG9pbnRzKGxpbmVQdHMpO1xuICBjb25zdCBsaW5lTWF0ID0gbmV3IFRIUkVFLkxpbmVCYXNpY01hdGVyaWFsKHsgY29sb3I6IDB4ZmZmZWY1IH0pO1xuICBjb25zdCBraXRlTGluZSA9IG5ldyBUSFJFRS5MaW5lKGxpbmVHZW8sIGxpbmVNYXQpO1xuICBraXRlTGluZS5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gIHNjZW5lLmFkZChraXRlTGluZSk7XG5cbiAgLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG4gIC8vIE1vcm5pbmcgQXNzZW1ibHkgUG9kaXVtIChcdTY3MURcdTc5M0NcdTUzRjApICYgRmxhbmtpbmcgU2Nob29sIEZsYWdwb2xlcyAoXHU2NUU1XHU2NzJDXHU1NkZEXHU2NUQ3XHUzMEZCXHU2NUVEXHU2NUU1XHU2NUQ3KVxuICAvLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbiAgY29uc3QgY2hvdXJlaWRhaU9iaiA9IGNob3VyZWlkYWlHbHRmLnNjZW5lO1xuICBjaG91cmVpZGFpT2JqLnBvc2l0aW9uLnNldCgwLCAwLCAtMTA4LjUpO1xuICBjaG91cmVpZGFpT2JqLnNjYWxlLnNldFNjYWxhcigxLjE1KTtcbiAgY2hvdXJlaWRhaU9iai50cmF2ZXJzZSgoYykgPT4ge1xuICAgIGlmIChjIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgYy5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICAgIGMucmVjZWl2ZVNoYWRvdyA9IHRydWU7XG4gICAgfVxuICB9KTtcbiAgY2hvdXJlaWRhaU9iai5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gIGNob3VyZWlkYWlPYmoudXBkYXRlTWF0cml4KCk7XG4gIHNjZW5lLmFkZChjaG91cmVpZGFpT2JqKTtcblxuICAvLyBUd28gdGFsbCBmbGFncG9sZXMgZmxhbmtpbmcgdGhlIGxlZnQgJiByaWdodCBzaWRlcyBvZiB0aGUgbW9ybmluZyBhc3NlbWJseSBwb2RpdW1cbiAgLy8gU2Nob29sIG1haW4gYnVpbGRpbmcgaXMgfjE3LjNtIHRhbGw7IGZsYWdzIGNlbnRlcmVkIGF0IHkgPSA4LjU1bSAofmhhbGYgc2Nob29sIGhlaWdodClcbiAgY29uc3QgaGlub21hcnVUZXggPSBjcmVhdGVIaW5vbWFydVRleHR1cmUoKTtcbiAgY29uc3Qga3lva3VqaXRzdVRleCA9IGNyZWF0ZUt5b2t1aml0c3VraVRleHR1cmUoKTtcbiAgY29uc3QgZmxhZ1VuaWZvcm1zID0ge1xuICAgIHVUaW1lOiB7IHZhbHVlOiAwIH0sXG4gICAgdVdpbmRTcGVlZDogeyB2YWx1ZTogNi44IH0sXG4gIH07XG5cbiAgY29uc3QgZmxhZ0dlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDQuNSwgMy4wLCAxNCwgNik7XG4gIGZsYWdHZW8udHJhbnNsYXRlKDIuMzMsIDAsIDApOyAvLyBIb2lzdCBlZGdlIHNpdHMgY2xlYW5seSBiZXNpZGUgdGhlIG1hc3QgKCswLjA4bSBjbGVhcmFuY2UpXG5cbiAgY29uc3QgZmxhZ1NwZWNzOiBBcnJheTx7IHg6IG51bWJlcjsgejogbnVtYmVyOyB0ZXg6IFRIUkVFLkNhbnZhc1RleHR1cmU7IHBoYXNlOiBudW1iZXIgfT4gPSBbXG4gICAgeyB4OiAtOC4wLCB6OiAtMTA4LjUsIHRleDogaGlub21hcnVUZXgsIHBoYXNlOiAwLjAgfSwgICAvLyBMZWZ0IHBvbGU6IFx1NjVFNVx1NjcyQ1x1NTZGRFx1NjVENyAoSGlub21hcnUpXG4gICAgeyB4OiA4LjAsIHo6IC0xMDguNSwgdGV4OiBreW9rdWppdHN1VGV4LCBwaGFzZTogMS43NSB9LCAvLyBSaWdodCBwb2xlOiBcdTY1RURcdTY1RTVcdTY1RDcgKDE2LXJheSBLeW9rdWppdHN1a2kpXG4gIF07XG5cbiAgY29uc3QgZmxhZ1Bpdm90czogQXJyYXk8eyBwaXZvdDogVEhSRUUuR3JvdXA7IHBoYXNlOiBudW1iZXIgfT4gPSBbXTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBmbGFnU3BlY3MubGVuZ3RoOyBpKyspIHtcbiAgICBjb25zdCBzcGVjID0gZmxhZ1NwZWNzW2ldO1xuICAgIGNvbnN0IHBvbGVPYmogPSBpID09PSAwID8gZmxhZ3BvbGVHbHRmLnNjZW5lIDogZmxhZ3BvbGVHbHRmLnNjZW5lLmNsb25lKHRydWUpO1xuICAgIHBvbGVPYmoucG9zaXRpb24uc2V0KHNwZWMueCwgMCwgc3BlYy56KTtcbiAgICBwb2xlT2JqLnRyYXZlcnNlKChjKSA9PiB7XG4gICAgICBpZiAoYyBpbnN0YW5jZW9mIFRIUkVFLk1lc2gpIHtcbiAgICAgICAgYy5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICAgICAgYy5yZWNlaXZlU2hhZG93ID0gdHJ1ZTtcbiAgICAgIH1cbiAgICB9KTtcbiAgICBwb2xlT2JqLm1hdHJpeEF1dG9VcGRhdGUgPSBmYWxzZTtcbiAgICBwb2xlT2JqLnVwZGF0ZU1hdHJpeCgpO1xuICAgIHNjZW5lLmFkZChwb2xlT2JqKTtcblxuICAgIGNvbnN0IHBpdm90ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gICAgcGl2b3QucG9zaXRpb24uc2V0KHNwZWMueCwgOC41NSwgc3BlYy56KTtcbiAgICBjb25zdCBmbGFnTWVzaCA9IG5ldyBUSFJFRS5NZXNoKGZsYWdHZW8sIGNyZWF0ZUZsYWdNYXRlcmlhbChzcGVjLnRleCwgZmxhZ1VuaWZvcm1zLCBzcGVjLnBoYXNlKSk7XG4gICAgZmxhZ01lc2guY2FzdFNoYWRvdyA9IHRydWU7XG4gICAgcGl2b3QuYWRkKGZsYWdNZXNoKTtcbiAgICBzY2VuZS5hZGQocGl2b3QpO1xuICAgIGZsYWdQaXZvdHMucHVzaCh7IHBpdm90LCBwaGFzZTogc3BlYy5waGFzZSB9KTtcbiAgfVxuXG4gIC8vIE11bHRpLWxheWVyZWQgUGFpbnRlcmx5IFNvZnQtTGl0IDNEIENsb3VkcyAtPiAxIHNpbmdsZSBJbnN0YW5jZWRNZXNoIHdpdGggR1BVIHZlcnRleC1zaGFkZXIgZHJpZnQhXG4gIGNvbnN0IGNsb3VkU3BlY3M6IEFycmF5PFtudW1iZXIsIG51bWJlciwgbnVtYmVyLCBudW1iZXIsIGJvb2xlYW5dPiA9IFtcbiAgICAvLyBNaWQtYWx0aXR1ZGUgY2xvdWRzIGFjcm9zcyBleHBhbmRlZCB5YXJkXG4gICAgWy0xMTUsIDQyLCAtOTIsIDQuMiwgdHJ1ZV0sXG4gICAgWzExOCwgNDgsIC03NCwgNC41LCB0cnVlXSxcbiAgICBbLTQ4LCA1MiwgLTEzNSwgNC44LCB0cnVlXSxcbiAgICBbNDIsIDU2LCA3MiwgNC40LCB0cnVlXSxcbiAgICBbLTE0NSwgNTQsIDQ4LCA0LjYsIGZhbHNlXSxcbiAgICBbMTQyLCA1OCwgNjIsIDQuOCwgdHJ1ZV0sXG4gICAgWy0xNSwgNDYsIC00MiwgMy42LCB0cnVlXSxcbiAgICAvLyBNYWluIGNsb3VkIGRlY2sgKDcwLi45Nm0pIGNvdmVyaW5nIHRoZSBmdWxsIDR4IHNreVxuICAgIFstODIsIDcyLCAtNDgsIDYuMCwgdHJ1ZV0sXG4gICAgWzAsIDc1LCAtMzYsIDYuNCwgdHJ1ZV0sXG4gICAgWzc4LCA3NCwgLTI2LCA1LjgsIHRydWVdLFxuICAgIFstNDQsIDgxLCAyOCwgNi4yLCBmYWxzZV0sXG4gICAgWzQ4LCA4MywgMzgsIDYuMCwgdHJ1ZV0sXG4gICAgWy0xMTIsIDg0LCAtMTA0LCA2LjgsIGZhbHNlXSxcbiAgICBbMTA4LCA4NiwgLTEwOCwgNy4wLCB0cnVlXSxcbiAgICBbMCwgOTAsIC03OCwgNy4yLCB0cnVlXSxcbiAgICBbLTM0LCA5MywgMiwgNi4yLCB0cnVlXSxcbiAgICBbMzgsIDkyLCAtMTIsIDYuMiwgdHJ1ZV0sXG4gICAgWy0xNDgsIDc4LCAtMTIsIDYuNCwgdHJ1ZV0sXG4gICAgWzE1MiwgODAsIDE0LCA2LjUsIGZhbHNlXSxcbiAgICBbLTk2LCA4OCwgOTYsIDYuNiwgdHJ1ZV0sXG4gICAgWzk4LCA4OSwgMTAyLCA2LjgsIGZhbHNlXSxcbiAgICBbMCwgODYsIDExOCwgNi40LCB0cnVlXSxcbiAgICBbLTE2OCwgOTIsIC04OCwgNy4wLCB0cnVlXSxcbiAgICBbMTY4LCA5NCwgLTc2LCA3LjIsIHRydWVdLFxuICBdO1xuICBjb25zdCBwdWZmT2Zmc2V0czogQXJyYXk8W251bWJlciwgbnVtYmVyLCBudW1iZXIsIG51bWJlcl0+ID0gW1xuICAgIFswLCAwLjIsIDAsIDIuM10sXG4gICAgWy0yLjAsIC0wLjEsIDAuMywgMS43XSxcbiAgICBbMi4xLCAtMC4xNSwgLTAuMiwgMS44NV0sXG4gICAgWy0wLjksIDAuODUsIC0wLjQsIDEuNTVdLFxuICAgIFsxLjEsIDAuNzUsIDAuNSwgMS41XSxcbiAgICBbMC4yLCAtMC4zNSwgMS4zLCAxLjRdLFxuICBdO1xuXG4gIGNvbnN0IHRvdGFsQ2xvdWRQdWZmcyA9IGNsb3VkU3BlY3MubGVuZ3RoICogcHVmZk9mZnNldHMubGVuZ3RoO1xuICBjb25zdCBjbG91ZEdlbyA9IG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgxLCAxNCwgMTApO1xuICBjb25zdCBjbHVzdGVyTWV0YSA9IG5ldyBGbG9hdDMyQXJyYXkodG90YWxDbG91ZFB1ZmZzICogMyk7IC8vIGJhc2VYLCBiYXNlWiwgc3BlZWRcbiAgY29uc3QgY2xvdWREcmlmdFVuaWZvcm0gPSB7IHZhbHVlOiBuZXcgVEhSRUUuVmVjdG9yMigwLCAwKSB9O1xuXG4gIGNvbnN0IGNsb3VkTWF0ID0gbmV3IFRIUkVFLlNoYWRlck1hdGVyaWFsKHtcbiAgICB1bmlmb3Jtczoge1xuICAgICAgdUNsb3VkRHJpZnQ6IGNsb3VkRHJpZnRVbmlmb3JtLFxuICAgICAgdVN1bkRpcjogeyB2YWx1ZTogbmV3IFRIUkVFLlZlY3RvcjMoMC42MiwgMC41NiwgLTAuNTQpLm5vcm1hbGl6ZSgpIH0sXG4gICAgICB1VG9wQ29sb3I6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignI2ZmZmNmMicpIH0sXG4gICAgICB1U2hhZG93Q29sb3I6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignI2E5Y2NmMCcpIH0sXG4gICAgICB1UmltQ29sb3I6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignI2ZmZTRiMCcpIH0sXG4gICAgICB1Rm9nQ29sb3I6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignI2Q2ZWJmZicpIH0sXG4gICAgICB1Rm9nTmVhcjogeyB2YWx1ZTogMjkwLjAgfSxcbiAgICAgIHVGb2dGYXI6IHsgdmFsdWU6IDk4MC4wIH0sXG4gICAgfSxcbiAgICB2ZXJ0ZXhTaGFkZXI6IGBcbiAgICAgIGF0dHJpYnV0ZSB2ZWMzIGFDbG91ZENsdXN0ZXI7XG4gICAgICB1bmlmb3JtIHZlYzIgdUNsb3VkRHJpZnQ7XG4gICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkTm9ybWFsO1xuICAgICAgdmFyeWluZyB2ZWMzIHZXb3JsZFBvcztcbiAgICAgIHZhcnlpbmcgdmVjMyB2VGludDtcbiAgICAgIHZhcnlpbmcgZmxvYXQgdkZvZ0RlcHRoO1xuICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAjaWZkZWYgVVNFX0lOU1RBTkNJTkdfQ09MT1JcbiAgICAgICAgICB2VGludCA9IGluc3RhbmNlQ29sb3I7XG4gICAgICAgICNlbHNlXG4gICAgICAgICAgdlRpbnQgPSB2ZWMzKDEuMCk7XG4gICAgICAgICNlbmRpZlxuICAgICAgICB2ZWM0IGxvY2FsUG9zID0gdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgdmVjMyBuID0gbm9ybWFsO1xuICAgICAgICAjaWZkZWYgVVNFX0lOU1RBTkNJTkdcbiAgICAgICAgICBsb2NhbFBvcyA9IGluc3RhbmNlTWF0cml4ICogbG9jYWxQb3M7XG4gICAgICAgICAgbiA9IG1hdDMoaW5zdGFuY2VNYXRyaXgpICogbjtcbiAgICAgICAgI2VuZGlmXG4gICAgICAgIGZsb2F0IGNTcGVlZCA9IGFDbG91ZENsdXN0ZXIuejtcbiAgICAgICAgZmxvYXQgd3JhcHBlZFggPSBtb2QoYUNsb3VkQ2x1c3Rlci54ICsgdUNsb3VkRHJpZnQueCAqIGNTcGVlZCArIDI0MC4wLCA0ODAuMCkgLSAyNDAuMDtcbiAgICAgICAgZmxvYXQgd3JhcHBlZFogPSBtb2QoYUNsb3VkQ2x1c3Rlci55ICsgdUNsb3VkRHJpZnQueSAqIGNTcGVlZCArIDIxMC4wLCA0MjAuMCkgLSAyMTAuMDtcbiAgICAgICAgbG9jYWxQb3MueCArPSAod3JhcHBlZFggLSBhQ2xvdWRDbHVzdGVyLngpO1xuICAgICAgICBsb2NhbFBvcy56ICs9ICh3cmFwcGVkWiAtIGFDbG91ZENsdXN0ZXIueSk7XG4gICAgICAgIHZlYzQgd29ybGRQb3MgPSBtb2RlbE1hdHJpeCAqIGxvY2FsUG9zO1xuICAgICAgICB2V29ybGRQb3MgPSB3b3JsZFBvcy54eXo7XG4gICAgICAgIHZXb3JsZE5vcm1hbCA9IG5vcm1hbGl6ZShtYXQzKG1vZGVsTWF0cml4KSAqIG4pO1xuICAgICAgICB2ZWM0IG12UG9zaXRpb24gPSB2aWV3TWF0cml4ICogd29ybGRQb3M7XG4gICAgICAgIHZGb2dEZXB0aCA9IC1tdlBvc2l0aW9uLno7XG4gICAgICAgIGdsX1Bvc2l0aW9uID0gcHJvamVjdGlvbk1hdHJpeCAqIG12UG9zaXRpb247XG4gICAgICB9XG4gICAgYCxcbiAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgdW5pZm9ybSB2ZWMzIHVTdW5EaXI7XG4gICAgICB1bmlmb3JtIHZlYzMgdVRvcENvbG9yO1xuICAgICAgdW5pZm9ybSB2ZWMzIHVTaGFkb3dDb2xvcjtcbiAgICAgIHVuaWZvcm0gdmVjMyB1UmltQ29sb3I7XG4gICAgICB1bmlmb3JtIHZlYzMgdUZvZ0NvbG9yO1xuICAgICAgdW5pZm9ybSBmbG9hdCB1Rm9nTmVhcjtcbiAgICAgIHVuaWZvcm0gZmxvYXQgdUZvZ0ZhcjtcbiAgICAgIHZhcnlpbmcgdmVjMyB2V29ybGROb3JtYWw7XG4gICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkUG9zO1xuICAgICAgdmFyeWluZyB2ZWMzIHZUaW50O1xuICAgICAgdmFyeWluZyBmbG9hdCB2Rm9nRGVwdGg7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZlYzMgTiA9IG5vcm1hbGl6ZSh2V29ybGROb3JtYWwpO1xuICAgICAgICB2ZWMzIFYgPSBub3JtYWxpemUoY2FtZXJhUG9zaXRpb24gLSB2V29ybGRQb3MpO1xuICAgICAgICAvLyBTb2Z0IHdyYXAgZGlmZnVzZSArIHVwd2FyZCBza3kgaGVtaXNwaGVyZSBsaWdodGluZyBzbyB1bmRlcnNpZGVzIGdsb3cgcGFsZSBza3ktYmx1ZSBpbnN0ZWFkIG9mIG11ZGR5IGdyZXlcbiAgICAgICAgZmxvYXQgbmRsID0gZG90KE4sIHVTdW5EaXIpICogMC41ICsgMC41O1xuICAgICAgICBmbG9hdCB1cEZhY3RvciA9IE4ueSAqIDAuNSArIDAuNTtcbiAgICAgICAgZmxvYXQgbGlnaHRNaXggPSBzbW9vdGhzdGVwKDAuMTgsIDAuODgsIG5kbCAqIDAuNjUgKyB1cEZhY3RvciAqIDAuMzUpO1xuICAgICAgICB2ZWMzIGNvbCA9IG1peCh1U2hhZG93Q29sb3IsIHVUb3BDb2xvciwgbGlnaHRNaXgpICogdlRpbnQ7XG4gICAgICAgIC8vIFN1YnRsZSBzdW5saXQgc2lsdmVyLWxpbmluZyBGcmVzbmVsIHJpbVxuICAgICAgICBmbG9hdCByaW0gPSBwb3cobWF4KDEuMCAtIG1heChkb3QoTiwgViksIDAuMCksIDAuMCksIDIuNik7XG4gICAgICAgIGZsb2F0IHN1bkFsaWduID0gc21vb3Roc3RlcCgtMC4yLCAwLjksIGRvdCgtViwgdVN1bkRpcikpO1xuICAgICAgICBjb2wgKz0gdVJpbUNvbG9yICogcmltICogKDAuMTIgKyAwLjIyICogc3VuQWxpZ24pO1xuICAgICAgICAvLyBMaW5lYXIgaG9yaXpvbiBmb2cgYmxlbmRcbiAgICAgICAgZmxvYXQgZm9nRmFjdG9yID0gc21vb3Roc3RlcCh1Rm9nTmVhciwgdUZvZ0ZhciwgdkZvZ0RlcHRoKTtcbiAgICAgICAgY29sID0gbWl4KGNvbCwgdUZvZ0NvbG9yLCBmb2dGYWN0b3IgKiAwLjcyKTtcbiAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNChjb2wsIDEuMCk7XG4gICAgICAgICNpbmNsdWRlIDx0b25lbWFwcGluZ19mcmFnbWVudD5cbiAgICAgICAgI2luY2x1ZGUgPGNvbG9yc3BhY2VfZnJhZ21lbnQ+XG4gICAgICB9XG4gICAgYCxcbiAgfSk7XG5cbiAgY29uc3QgY2xvdWRJbnN0ID0gbmV3IFRIUkVFLkluc3RhbmNlZE1lc2goY2xvdWRHZW8sIGNsb3VkTWF0LCB0b3RhbENsb3VkUHVmZnMpO1xuICBjb25zdCBicmlnaHRDb2wgPSBuZXcgVEhSRUUuQ29sb3IoMHhmZmZmZmYpO1xuICBjb25zdCBzb2Z0Q29sID0gbmV3IFRIUkVFLkNvbG9yKDB4ZjJmN2ZmKTtcbiAgdG1wUXVhdC5pZGVudGl0eSgpO1xuICBsZXQgcHVmZklkeCA9IDA7XG4gIGZvciAobGV0IGMgPSAwOyBjIDwgY2xvdWRTcGVjcy5sZW5ndGg7IGMrKykge1xuICAgIGNvbnN0IFtjeCwgY3ksIGN6LCBzYywgYnJpZ2h0XSA9IGNsb3VkU3BlY3NbY107XG4gICAgY29uc3QgY1NwZWVkID0gMC4zNSArIChzYyAlIDEpICogMC40O1xuICAgIGNvbnN0IGNvbCA9IGJyaWdodCA/IGJyaWdodENvbCA6IHNvZnRDb2w7XG4gICAgZm9yIChsZXQgcCA9IDA7IHAgPCBwdWZmT2Zmc2V0cy5sZW5ndGg7IHArKykge1xuICAgICAgY29uc3QgW294LCBveSwgb3osIHJdID0gcHVmZk9mZnNldHNbcF07XG4gICAgICB0bXBQb3Muc2V0KGN4ICsgb3ggKiBzYywgY3kgKyBveSAqIHNjLCBjeiArIG96ICogc2MpO1xuICAgICAgdG1wU2NhbGUuc2V0KHIgKiBzYyAqIDEuMTUsIHIgKiBzYyAqIDAuNzgsIHIgKiBzYyAqIDEuMDUpO1xuICAgICAgdG1wTWF0LmNvbXBvc2UodG1wUG9zLCB0bXBRdWF0LCB0bXBTY2FsZSk7XG4gICAgICBjbG91ZEluc3Quc2V0TWF0cml4QXQocHVmZklkeCwgdG1wTWF0KTtcbiAgICAgIGNsb3VkSW5zdC5zZXRDb2xvckF0KHB1ZmZJZHgsIGNvbCk7XG4gICAgICBjbHVzdGVyTWV0YVtwdWZmSWR4ICogM10gPSBjeDtcbiAgICAgIGNsdXN0ZXJNZXRhW3B1ZmZJZHggKiAzICsgMV0gPSBjejtcbiAgICAgIGNsdXN0ZXJNZXRhW3B1ZmZJZHggKiAzICsgMl0gPSBjU3BlZWQ7XG4gICAgICBwdWZmSWR4Kys7XG4gICAgfVxuICB9XG4gIGNsb3VkR2VvLnNldEF0dHJpYnV0ZSgnYUNsb3VkQ2x1c3RlcicsIG5ldyBUSFJFRS5JbnN0YW5jZWRCdWZmZXJBdHRyaWJ1dGUoY2x1c3Rlck1ldGEsIDMpKTtcbiAgY2xvdWRJbnN0Lmluc3RhbmNlTWF0cml4Lm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgaWYgKGNsb3VkSW5zdC5pbnN0YW5jZUNvbG9yKSBjbG91ZEluc3QuaW5zdGFuY2VDb2xvci5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gIGNsb3VkSW5zdC5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gIGNsb3VkSW5zdC5tYXRyaXhBdXRvVXBkYXRlID0gZmFsc2U7XG4gIGNsb3VkSW5zdC51cGRhdGVNYXRyaXgoKTtcbiAgc2NlbmUuYWRkKGNsb3VkSW5zdCk7XG5cbiAgLy8gQ2VsZWJyYXRvcnkgR29sZGVuIEdvYWwgUmluZyBhYm92ZSB0aGUgY2xvdWRzICh5ID0gMTAwbSkgd2l0aCBzZWxlY3RpdmUgYmxvb20gZ2xvd1xuICBjb25zdCBnb2FsQmVhY29uID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIGNvbnN0IHJpbmdNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgIGNvbG9yOiAweGZmZTQ3OCxcbiAgICBlbWlzc2l2ZTogMHhmZmJmMjQsXG4gICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuNTUsXG4gICAgcm91Z2huZXNzOiAwLjI1LFxuICAgIG1ldGFsbmVzczogMC4zNSxcbiAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICBvcGFjaXR5OiAwLjg1LFxuICB9KTtcbiAgY29uc3QgbWFpblJpbmcgPSBuZXcgVEhSRUUuTWVzaChuZXcgVEhSRUUuVG9ydXNHZW9tZXRyeSgzMiwgMC43MiwgMTAsIDQ4KSwgcmluZ01hdCk7XG4gIG1haW5SaW5nLnJvdGF0aW9uLnggPSBNYXRoLlBJIC8gMjtcbiAgZ29hbEJlYWNvbi5hZGQobWFpblJpbmcpO1xuICBnb2FsQmVhY29uLnBvc2l0aW9uLnNldCgwLCBHT0FMX0FMVElUVURFLCAtMTIpO1xuICBzY2VuZS5hZGQoZ29hbEJlYWNvbik7XG5cbiAgLy8gVmlzaWJsZSBUaGVybWFsIFVwZHJhZnQgUmluZ3MgKFx1NEUwQVx1NjYwN1x1NkMxN1x1NkQ0MSkgLT4gMSBzaW5nbGUgSW5zdGFuY2VkTWVzaCAoMjAgaW5zdGFuY2VzIGZvciA1IHRoZXJtYWxzKVxuICBjb25zdCBUSEVSTUFMX1JJTkdfQ09VTlQgPSAyMDtcbiAgY29uc3QgdGhlcm1hbFJpbmdHZW8gPSBuZXcgVEhSRUUuUmluZ0dlb21ldHJ5KDQuNiwgNS41LCAyOCk7XG4gIHRoZXJtYWxSaW5nR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgY29uc3QgdGhlcm1hbE1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7XG4gICAgY29sb3I6IG5ldyBUSFJFRS5Db2xvcigxLjM1LCAxLjI1LCAwLjY4KSxcbiAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICBvcGFjaXR5OiAwLjQ0LFxuICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgZGVwdGhXcml0ZTogZmFsc2UsXG4gICAgdG9uZU1hcHBlZDogZmFsc2UsXG4gIH0pO1xuICBjb25zdCB0aGVybWFsSW5zdCA9IG5ldyBUSFJFRS5JbnN0YW5jZWRNZXNoKHRoZXJtYWxSaW5nR2VvLCB0aGVybWFsTWF0LCBUSEVSTUFMX1JJTkdfQ09VTlQpO1xuICB0aGVybWFsSW5zdC5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gIHNjZW5lLmFkZCh0aGVybWFsSW5zdCk7XG5cbiAgLy8gM0QgV2luZCBTdHJlYWsgUmliYm9ucyAtPiAxIHNpbmdsZSBJbnN0YW5jZWRNZXNoICg0MCBpbnN0YW5jZXMpXG4gIGNvbnN0IFNUUkVBS19DT1VOVCA9IDQwO1xuICBjb25zdCBzdHJlYWtHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSg0LjYsIDAuMTUpO1xuICBjb25zdCBzdHJlYWtNYXQgPSBuZXcgVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWwoe1xuICAgIGNvbG9yOiAweGZmZmZmZixcbiAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICBvcGFjaXR5OiAwLjQ4LFxuICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgZGVwdGhXcml0ZTogZmFsc2UsXG4gIH0pO1xuICBjb25zdCBzdHJlYWtJbnN0ID0gbmV3IFRIUkVFLkluc3RhbmNlZE1lc2goc3RyZWFrR2VvLCBzdHJlYWtNYXQsIFNUUkVBS19DT1VOVCk7XG4gIHN0cmVha0luc3QuZnJ1c3R1bUN1bGxlZCA9IGZhbHNlO1xuICBjb25zdCBzdHJlYWtPZmZzZXRzOiBBcnJheTx7IHg6IG51bWJlcjsgeTogbnVtYmVyOyB6OiBudW1iZXI7IHNwZWVkTXVsOiBudW1iZXIgfT4gPSBbXTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBTVFJFQUtfQ09VTlQ7IGkrKykge1xuICAgIHN0cmVha09mZnNldHMucHVzaCh7XG4gICAgICB4OiAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiAxNTAsXG4gICAgICB5OiA0ICsgTWF0aC5yYW5kb20oKSAqIDk4LFxuICAgICAgejogKE1hdGgucmFuZG9tKCkgLSAwLjUpICogMTUwLFxuICAgICAgc3BlZWRNdWw6IDAuOCArIE1hdGgucmFuZG9tKCkgKiAwLjYsXG4gICAgfSk7XG4gIH1cbiAgc2NlbmUuYWRkKHN0cmVha0luc3QpO1xuXG4gIC8vIFBvb2xlZCBDb25mZXR0aSAtPiAxIHNpbmdsZSBJbnN0YW5jZWRNZXNoICg0OCBpbnN0YW5jZXMsIGluc3RhbmNlQ29sb3Igc2V0IGJlZm9yZSB3YXJtdXApXG4gIGNvbnN0IENPTkZFVFRJX0NPVU5UID0gNDg7XG4gIGNvbnN0IGNvbmZHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSgwLjQ1LCAwLjI1KTtcbiAgY29uc3QgY29uZk1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7IGNvbG9yOiAweGZmZmZmZiwgc2lkZTogVEhSRUUuRG91YmxlU2lkZSB9KTtcbiAgY29uc3QgY29uZmV0dGlJbnN0ID0gbmV3IFRIUkVFLkluc3RhbmNlZE1lc2goY29uZkdlbywgY29uZk1hdCwgQ09ORkVUVElfQ09VTlQpO1xuICBjb25zdCBjb25mQ29sb3JzID0gWzB4ZTYzOTQ2LCAweGZmZDE2NiwgMHhmZmZmZmYsIDB4MmE5ZDhmLCAweGZmOWViYl07XG4gIGNvbnN0IGNvbmZDb2xvck9iaiA9IG5ldyBUSFJFRS5Db2xvcigpO1xuICBjb25zdCBjb25mZXR0aURhdGE6IEFycmF5PHtcbiAgICB4OiBudW1iZXI7IHk6IG51bWJlcjsgejogbnVtYmVyO1xuICAgIHZ4OiBudW1iZXI7IHZ5OiBudW1iZXI7IHZ6OiBudW1iZXI7XG4gICAgcng6IG51bWJlcjsgcnk6IG51bWJlcjsgcno6IG51bWJlcjtcbiAgICB2cng6IG51bWJlcjsgdnJ5OiBudW1iZXI7IHZyejogbnVtYmVyO1xuICB9PiA9IFtdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IENPTkZFVFRJX0NPVU5UOyBpKyspIHtcbiAgICBjb25mQ29sb3JPYmouc2V0SGV4KGNvbmZDb2xvcnNbaSAlIGNvbmZDb2xvcnMubGVuZ3RoXSk7XG4gICAgY29uZmV0dGlJbnN0LnNldENvbG9yQXQoaSwgY29uZkNvbG9yT2JqKTtcbiAgICBjb25mZXR0aURhdGEucHVzaCh7XG4gICAgICB4OiAwLCB5OiAtMTAwLCB6OiAwLFxuICAgICAgdng6IDAsIHZ5OiAwLCB2ejogMCxcbiAgICAgIHJ4OiAwLCByeTogMCwgcno6IDAsXG4gICAgICB2cng6IDAsIHZyeTogMCwgdnJ6OiAwLFxuICAgIH0pO1xuICB9XG4gIGlmIChjb25mZXR0aUluc3QuaW5zdGFuY2VDb2xvcikgY29uZmV0dGlJbnN0Lmluc3RhbmNlQ29sb3IubmVlZHNVcGRhdGUgPSB0cnVlO1xuICBjb25mZXR0aUluc3QudmlzaWJsZSA9IGZhbHNlO1xuICBjb25mZXR0aUluc3QuZnJ1c3R1bUN1bGxlZCA9IGZhbHNlO1xuICBzY2VuZS5hZGQoY29uZmV0dGlJbnN0KTtcblxuICAvLyBQcmUtYWxsb2NhdGVkIHVwZGF0ZSB0ZW1wb3JhcmllcyAoemVybyBwZXItZnJhbWUgYWxsb2NhdGlvbnMpXG4gIGNvbnN0IHVwZE1hdCA9IG5ldyBUSFJFRS5NYXRyaXg0KCk7XG4gIGNvbnN0IHVwZFBvcyA9IG5ldyBUSFJFRS5WZWN0b3IzKCk7XG4gIGNvbnN0IHVwZFF1YXQgPSBuZXcgVEhSRUUuUXVhdGVybmlvbigpO1xuICBjb25zdCB1cGRTY2FsZSA9IG5ldyBUSFJFRS5WZWN0b3IzKDEsIDEsIDEpO1xuICBjb25zdCB1cGRFdWxlciA9IG5ldyBUSFJFRS5FdWxlcigpO1xuXG4gIGNvbnN0IHVwZGF0ZVdpbmRTdHJlYWtzID0gKGR0OiBudW1iZXIsIHdpbmRBbmdsZTogbnVtYmVyLCB3aW5kU3BlZWQ6IG51bWJlciwgY2VudGVyUG9zOiBUSFJFRS5WZWN0b3IzKSA9PiB7XG4gICAgY29uc3Qgd3ggPSBNYXRoLmNvcyh3aW5kQW5nbGUpO1xuICAgIGNvbnN0IHd6ID0gTWF0aC5zaW4od2luZEFuZ2xlKTtcbiAgICB1cGRFdWxlci5zZXQoMCwgLXdpbmRBbmdsZSwgMCk7XG4gICAgdXBkUXVhdC5zZXRGcm9tRXVsZXIodXBkRXVsZXIpO1xuICAgIHVwZFNjYWxlLnNldCgxLCAxLCAxKTtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgU1RSRUFLX0NPVU5UOyBpKyspIHtcbiAgICAgIGNvbnN0IHMgPSBzdHJlYWtPZmZzZXRzW2ldO1xuICAgICAgcy54ICs9IHd4ICogd2luZFNwZWVkICogcy5zcGVlZE11bCAqIDEuNCAqIGR0O1xuICAgICAgcy56ICs9IHd6ICogd2luZFNwZWVkICogcy5zcGVlZE11bCAqIDEuNCAqIGR0O1xuICAgICAgY29uc3QgZHggPSBzLnggLSBjZW50ZXJQb3MueDtcbiAgICAgIGNvbnN0IGR6ID0gcy56IC0gY2VudGVyUG9zLno7XG4gICAgICBpZiAoZHggPiA4MCkgcy54IC09IDE2MDtcbiAgICAgIGVsc2UgaWYgKGR4IDwgLTgwKSBzLnggKz0gMTYwO1xuICAgICAgaWYgKGR6ID4gODApIHMueiAtPSAxNjA7XG4gICAgICBlbHNlIGlmIChkeiA8IC04MCkgcy56ICs9IDE2MDtcblxuICAgICAgdXBkUG9zLnNldChzLngsIHMueSwgcy56KTtcbiAgICAgIHVwZE1hdC5jb21wb3NlKHVwZFBvcywgdXBkUXVhdCwgdXBkU2NhbGUpO1xuICAgICAgc3RyZWFrSW5zdC5zZXRNYXRyaXhBdChpLCB1cGRNYXQpO1xuICAgIH1cbiAgICBzdHJlYWtJbnN0Lmluc3RhbmNlTWF0cml4Lm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgfTtcblxuICBjb25zdCB1cGRhdGVDbG91ZHMgPSAoZHQ6IG51bWJlciwgd2luZEFuZ2xlOiBudW1iZXIsIHdpbmRTcGVlZDogbnVtYmVyKSA9PiB7XG4gICAgY2xvdWREcmlmdFVuaWZvcm0udmFsdWUueCArPSBNYXRoLmNvcyh3aW5kQW5nbGUpICogd2luZFNwZWVkICogMC4xNiAqIGR0O1xuICAgIGNsb3VkRHJpZnRVbmlmb3JtLnZhbHVlLnkgKz0gTWF0aC5zaW4od2luZEFuZ2xlKSAqIHdpbmRTcGVlZCAqIDAuMTYgKiBkdDtcbiAgfTtcblxuICBjb25zdCB1cGRhdGVUaGVybWFscyA9ICh0aGVybWFsczogVGhlcm1hbFpvbmVbXSwgdGltZTogbnVtYmVyKSA9PiB7XG4gICAgdXBkUXVhdC5pZGVudGl0eSgpO1xuICAgIGxldCBpZHggPSAwO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgdGhlcm1hbHMubGVuZ3RoICYmIGlkeCA8IFRIRVJNQUxfUklOR19DT1VOVDsgaSsrKSB7XG4gICAgICBjb25zdCB0aCA9IHRoZXJtYWxzW2ldO1xuICAgICAgY29uc3Qgc3BhbiA9IHRoLnlNYXggLSB0aC55TWluO1xuICAgICAgZm9yIChsZXQgayA9IDA7IGsgPCA0ICYmIGlkeCA8IFRIRVJNQUxfUklOR19DT1VOVDsgaysrKSB7XG4gICAgICAgIGNvbnN0IHlPZmYgPSAodGltZSAqIDExICsgayAqIChzcGFuIC8gNCkpICUgc3BhbjtcbiAgICAgICAgY29uc3QgcHVsc2UgPSAwLjg1ICsgTWF0aC5zaW4oKHlPZmYgLyBzcGFuKSAqIE1hdGguUEkpICogMC40NTtcbiAgICAgICAgdXBkUG9zLnNldCh0aC54LCB0aC55TWluICsgeU9mZiwgdGgueik7XG4gICAgICAgIHVwZFNjYWxlLnNldFNjYWxhcihwdWxzZSk7XG4gICAgICAgIHVwZE1hdC5jb21wb3NlKHVwZFBvcywgdXBkUXVhdCwgdXBkU2NhbGUpO1xuICAgICAgICB0aGVybWFsSW5zdC5zZXRNYXRyaXhBdChpZHgsIHVwZE1hdCk7XG4gICAgICAgIGlkeCsrO1xuICAgICAgfVxuICAgIH1cbiAgICB0aGVybWFsSW5zdC5pbnN0YW5jZU1hdHJpeC5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gIH07XG5cbiAgY29uc3QgdXBkYXRlS2l0ZVRhaWxzID0gKHRpbWU6IG51bWJlciwgd2luZFNwZWVkOiBudW1iZXIpID0+IHtcbiAgICB0YWlsVW5pZm9ybXMudVRpbWUudmFsdWUgPSB0aW1lO1xuICAgIHRhaWxVbmlmb3Jtcy51V2luZFNwZWVkLnZhbHVlID0gd2luZFNwZWVkO1xuICB9O1xuXG4gIGNvbnN0IHVwZGF0ZUZsYWdzID0gKHRpbWU6IG51bWJlciwgd2luZEFuZ2xlOiBudW1iZXIsIHdpbmRTcGVlZDogbnVtYmVyKSA9PiB7XG4gICAgZmxhZ1VuaWZvcm1zLnVUaW1lLnZhbHVlID0gdGltZTtcbiAgICBmbGFnVW5pZm9ybXMudVdpbmRTcGVlZC52YWx1ZSA9IHdpbmRTcGVlZDtcbiAgICAvLyBEZWZsZWN0IGhlYWQtb24gbm9ydGggd2luZCBnZW50bHkgYWxvbmcgdGhlIHNjaG9vbCBmYWNhZGUgc28gYm90aCBmbGFncyByZWFkIGNsZWFubHkgd2hpbGUgdHJhY2tpbmcgbGl2ZSB3aW5kIHNoaWZ0c1xuICAgIGNvbnN0IHd4ID0gTWF0aC5jb3Mod2luZEFuZ2xlKTtcbiAgICBjb25zdCB3eiA9IE1hdGguc2luKHdpbmRBbmdsZSk7XG4gICAgY29uc3QgZGVmbGVjdGVkWCA9IHd4ICsgKHd6IDwgMCA/IDAuNjggKiAtd3ogOiAwLjI1KTtcbiAgICBjb25zdCBkZWZsZWN0ZWRaID0gd3ogKiAwLjQyO1xuICAgIGNvbnN0IGJhc2VZYXcgPSAtTWF0aC5hdGFuMihkZWZsZWN0ZWRaLCBkZWZsZWN0ZWRYKTtcbiAgICBmb3IgKGNvbnN0IGZwIG9mIGZsYWdQaXZvdHMpIHtcbiAgICAgIGZwLnBpdm90LnJvdGF0aW9uLnkgPSBiYXNlWWF3ICsgTWF0aC5zaW4odGltZSAqIDIuMSArIGZwLnBoYXNlKSAqIDAuMDY7XG4gICAgfVxuICB9O1xuXG4gIGNvbnN0IHNwYXduQ29uZmV0dGkgPSAob3JpZ2luOiBUSFJFRS5WZWN0b3IzKSA9PiB7XG4gICAgY29uZmV0dGlJbnN0LnZpc2libGUgPSB0cnVlO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgQ09ORkVUVElfQ09VTlQ7IGkrKykge1xuICAgICAgY29uc3QgcCA9IGNvbmZldHRpRGF0YVtpXTtcbiAgICAgIHAueCA9IG9yaWdpbi54ICsgKE1hdGgucmFuZG9tKCkgLSAwLjUpICogODtcbiAgICAgIHAueSA9IG9yaWdpbi55ICsgKE1hdGgucmFuZG9tKCkgLSAwLjUpICogNDtcbiAgICAgIHAueiA9IG9yaWdpbi56ICsgKE1hdGgucmFuZG9tKCkgLSAwLjUpICogODtcbiAgICAgIHAudnggPSAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiAxMjtcbiAgICAgIHAudnkgPSA0ICsgTWF0aC5yYW5kb20oKSAqIDg7XG4gICAgICBwLnZ6ID0gKE1hdGgucmFuZG9tKCkgLSAwLjUpICogMTI7XG4gICAgICBwLnJ4ID0gTWF0aC5yYW5kb20oKSAqIDY7XG4gICAgICBwLnJ5ID0gTWF0aC5yYW5kb20oKSAqIDY7XG4gICAgICBwLnJ6ID0gTWF0aC5yYW5kb20oKSAqIDY7XG4gICAgICBwLnZyeCA9IE1hdGgucmFuZG9tKCkgKiA2O1xuICAgICAgcC52cnkgPSBNYXRoLnJhbmRvbSgpICogNjtcbiAgICAgIHAudnJ6ID0gTWF0aC5yYW5kb20oKSAqIDY7XG4gICAgfVxuICB9O1xuXG4gIGNvbnN0IGhpZGVDb25mZXR0aSA9ICgpID0+IHtcbiAgICBjb25mZXR0aUluc3QudmlzaWJsZSA9IGZhbHNlO1xuICB9O1xuXG4gIGNvbnN0IHVwZGF0ZUNvbmZldHRpID0gKGR0OiBudW1iZXIpID0+IHtcbiAgICBpZiAoIWNvbmZldHRpSW5zdC52aXNpYmxlKSByZXR1cm47XG4gICAgdXBkU2NhbGUuc2V0KDEsIDEsIDEpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgQ09ORkVUVElfQ09VTlQ7IGkrKykge1xuICAgICAgY29uc3QgcCA9IGNvbmZldHRpRGF0YVtpXTtcbiAgICAgIHAudnkgLT0gNS41ICogZHQ7XG4gICAgICBwLnggKz0gcC52eCAqIGR0O1xuICAgICAgcC55ICs9IHAudnkgKiBkdDtcbiAgICAgIHAueiArPSBwLnZ6ICogZHQ7XG4gICAgICBwLnJ4ICs9IHAudnJ4ICogZHQ7XG4gICAgICBwLnJ5ICs9IHAudnJ5ICogZHQ7XG4gICAgICBwLnJ6ICs9IHAudnJ6ICogZHQ7XG4gICAgICB1cGRQb3Muc2V0KHAueCwgcC55LCBwLnopO1xuICAgICAgdXBkRXVsZXIuc2V0KHAucngsIHAucnksIHAucnopO1xuICAgICAgdXBkUXVhdC5zZXRGcm9tRXVsZXIodXBkRXVsZXIpO1xuICAgICAgdXBkTWF0LmNvbXBvc2UodXBkUG9zLCB1cGRRdWF0LCB1cGRTY2FsZSk7XG4gICAgICBjb25mZXR0aUluc3Quc2V0TWF0cml4QXQoaSwgdXBkTWF0KTtcbiAgICB9XG4gICAgY29uZmV0dGlJbnN0Lmluc3RhbmNlTWF0cml4Lm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgfTtcblxuICByZXR1cm4ge1xuICAgIHBsYXllclJpZyxcbiAgICBoZWxwZXJSaWcsXG4gICAga2l0ZUdyb3VwLFxuICAgIGtpdGVMaW5lLFxuICAgIHdpbmRzb2NrUGl2b3QsXG4gICAgc3VuTGlnaHQsXG4gICAgZ29hbEJlYWNvbixcbiAgICB0ZXh0dXJlczogW3NreVRleCwgY2xheVRleCwgY2xheU5vcm1hbFRleCwgY2xheVJvdWdoVGV4LCBncmFzc1RleCwgaGlsbEdyYXNzVGV4LCBoaW5vbWFydVRleCwga3lva3VqaXRzdVRleF0sXG4gICAgc2V0S2l0ZVR5cGUsXG4gICAgdXBkYXRlV2luZFN0cmVha3MsXG4gICAgdXBkYXRlQ2xvdWRzLFxuICAgIHVwZGF0ZVRoZXJtYWxzLFxuICAgIHVwZGF0ZUtpdGVUYWlscyxcbiAgICB1cGRhdGVGbGFncyxcbiAgICBzcGF3bkNvbmZldHRpLFxuICAgIGhpZGVDb25mZXR0aSxcbiAgICB1cGRhdGVDb25mZXR0aSxcbiAgfTtcbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7QUFBQSxZQUFZQSxZQUFXO0FBQ3ZCLFNBQVMsc0JBQXNCO0FBQy9CLFNBQVMsa0JBQWtCO0FBQzNCLFNBQVMsa0JBQWtCO0FBQzNCLFNBQVMsdUJBQXVCOzs7QUN3RGhDLElBQU0sMEJBQTBCO0FBR2hDLElBQU0sbUJBQW1CLG9CQUFJLFFBQTJCO0FBRXhELFNBQVMsZ0JBQThDO0FBQ3JELFNBQVEsV0FBK0M7QUFDekQ7QUFFQSxTQUFTLGdCQUNQLFNBQ0EsSUFDWTtBQUNaLE1BQUksaUJBQWlCLElBQUksT0FBTyxHQUFHO0FBQ2pDLFdBQU8sUUFBUSxPQUFPLElBQUksTUFBTSx3QkFBd0IsQ0FBQztBQUFBLEVBQzNEO0FBQ0EsU0FBTyxJQUFJLFFBQVcsQ0FBQyxTQUFTLFdBQVc7QUFDekMsUUFBSSxVQUFVO0FBQ2QsVUFBTSxRQUFRLFdBQVcsTUFBTTtBQUM3QixVQUFJLFFBQVM7QUFDYixnQkFBVTtBQUNWLHVCQUFpQixJQUFJLE9BQU87QUFDNUIsY0FBUTtBQUFBLFFBQ047QUFBQSxNQUNGO0FBQ0EsYUFBTyxJQUFJLE1BQU0sd0JBQXdCLENBQUM7QUFBQSxJQUM1QyxHQUFHLHVCQUF1QjtBQUUxQixZQUFRLFFBQVEsRUFDYixLQUFLLEVBQUUsRUFDUDtBQUFBLE1BQ0MsQ0FBQyxVQUFVO0FBQ1QscUJBQWEsS0FBSztBQUNsQixZQUFJLENBQUMsU0FBUztBQUNaLG9CQUFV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
