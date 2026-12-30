import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { KiteAudio } from './audio';
import { InputController } from './input';
import { KITE_SPECS } from './kites';
import { GOAL_ALTITUDE, KiteSimulation, START_PLAYER_Z } from './kiteSim';
import { SchoolyardMinimap } from './minimap';
import { warmupShaders } from './shaderWarmup';
import type { KiteId } from './types';
import { buildWorld, type WorldHandles } from './world';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const titleOverlay = document.getElementById('title-overlay') as HTMLDivElement;
const startBtn = document.getElementById('start-btn') as HTMLButtonElement;
const titleControlsCopy = document.getElementById('title-controls-copy') as HTMLDivElement;

const hudEl = document.getElementById('hud') as HTMLDivElement;
const hudAlt = document.getElementById('hud-alt') as HTMLSpanElement;
const hudAltFill = document.getElementById('hud-alt-fill') as HTMLDivElement;
const hudWind = document.getElementById('hud-wind') as HTMLSpanElement;
const windArrow = document.getElementById('wind-arrow') as unknown as SVGSVGElement;
const hudString = document.getElementById('hud-string') as HTMLSpanElement;
const hudTension = document.getElementById('hud-tension') as HTMLDivElement;
const hudTime = document.getElementById('hud-time') as HTMLSpanElement;
const hudKiteName = document.getElementById('hud-kite-name') as HTMLSpanElement | null;
const hudKiteDot = document.getElementById('hud-kite-dot') as HTMLSpanElement | null;
const statusBanner = document.getElementById('status-banner') as HTMLDivElement;
const hudControlsHint = document.getElementById('hud-controls-hint') as HTMLDivElement;
const muteBtn = document.getElementById('mute-btn') as HTMLButtonElement;
const resetBtn = document.getElementById('reset-btn') as HTMLButtonElement;
const swipePadEl = document.getElementById('string-swipe-pad') as HTMLDivElement | null;
const swipeThumbEl = document.getElementById('string-swipe-thumb') as HTMLDivElement | null;
const minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement | null;
const minimapWindTag = document.getElementById('minimap-wind-from') as HTMLSpanElement | null;
const minimapKiteDot = document.getElementById('minimap-kite-dot') as HTMLElement | null;

const ingameKitePicker = document.getElementById('ingame-kite-picker') as HTMLDivElement | null;
const ingameKiteTrait = document.getElementById('ingame-kite-trait') as HTMLSpanElement | null;
const kiteSelectBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-kite-select]'));

const clearOverlay = document.getElementById('clear-overlay') as HTMLDivElement;
const clearSub = document.getElementById('clear-sub') as HTMLParagraphElement | null;
const clearTime = document.getElementById('clear-time') as HTMLDivElement;
const clearAlt = document.getElementById('clear-alt') as HTMLDivElement;
const clearWind = document.getElementById('clear-wind') as HTMLDivElement;
const clearString = document.getElementById('clear-string') as HTMLDivElement;
const replayBtn = document.getElementById('replay-btn') as HTMLButtonElement;

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

async function bootstrap() {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  // Cap DPR at 1.5 to keep fragment fill rate fast on Retina & high-DPI phones
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.2, 3200);
  camera.position.set(0, 4.2, START_PLAYER_Z + 8.5);
  camera.lookAt(0, 3.2, 4);

  const minimap = minimapCanvas ? new SchoolyardMinimap(minimapCanvas, minimapWindTag) : null;

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    paused = true;
  });

  const audio = new KiteAudio();
  let bannerTimer = 0;

  const showBanner = (text: string, duration = 2.6) => {
    statusBanner.textContent = text;
    statusBanner.classList.remove('hidden');
    bannerTimer = duration;
  };

  let world: WorldHandles | null = null;
  let paused = false;
  let ready = false;
  let currentCameraYaw = 0;
  let currentCameraPitch = 0;

  // Reusable scratch vectors (zero per-frame allocations)
  const confettiOrigin = new THREE.Vector3();
  let lastShadowX = Number.NaN;
  let lastShadowZ = Number.NaN;

  const applyTouchUiMode = () => {
    hudEl.classList.add('touch-mode');
    if (swipePadEl) swipePadEl.classList.add('touch-visible');
    titleControlsCopy.innerHTML =
      '<div><strong>移動：</strong>1本指でタッチ・ドラッグ</div>' +
      '<div><strong>カメラ回転：</strong>2本指でドラッグ</div>' +
      '<div><strong>糸の操作：</strong>左下パッドを上下スワイプ（上: 伸ばす / 下: 引く）</div>';
    hudControlsHint.textContent = '1本指: 移動 ｜ 2本指: カメラ回転 ｜ 左下スワイプ: 糸操作';
  };

  const syncInGamePickerVisibility = () => {
    if (!ingameKitePicker) return;
    const show = sim.screen === 'playing' && sim.phase === 'ready';
    ingameKitePicker.classList.toggle('visible', show);
  };

  const sim = new KiteSimulation({
    onLaunch: () => {
      audio.playLaunch();
      syncInGamePickerVisibility();
      showBanner('初春の空へテイクオフ！糸を引いて上昇、伸ばして高く！', 3.4);
    },
    onThermalEnter: () => {
      audio.playGust();
      showBanner('上昇気流キャッチ！ぐんぐん上がる！', 2.4);
    },
    onCloudEnter: () => {
      audio.playCloud();
      showBanner('雲の層に突入！あと少しで雲の上！', 3.2);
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
        clearSub.textContent = `${spec.name}（${spec.archetype}）が初春の白い雲を突き抜けて大空に舞い上がった！`;
      }
      clearTime.textContent = formatTime(sim.flightTime);
      clearAlt.textContent = `${sim.kitePos.y.toFixed(1)} m`;
      clearWind.textContent = `${sim.maxWindSpeed.toFixed(1)} m/s`;
      clearString.textContent = `${sim.stringLength.toFixed(1)} m`;
      clearOverlay.classList.add('visible');
      statusBanner.classList.add('hidden');
    },
    onReelInTick: () => audio.playReelIn(),
    onReelOutTick: () => audio.playReelOut(),
  });

  const selectKite = (id: KiteId, playFeedback = true) => {
    if (!(id in KITE_SPECS)) return;
    sim.setKiteType(id);
    world?.setKiteType(id);
    const spec = KITE_SPECS[id];

    for (const btn of kiteSelectBtns) {
      const isSelected = btn.dataset.kiteSelect === id;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-pressed', String(isSelected));
    }
    if (ingameKiteTrait) ingameKiteTrait.textContent = spec.description;
    if (hudKiteName) hudKiteName.textContent = spec.shortName;
    if (hudKiteDot) hudKiteDot.style.background = spec.accentColor;
    if (minimapKiteDot) minimapKiteDot.style.background = spec.accentColor;

    if (playFeedback) {
      audio.playClick();
      if (sim.screen === 'playing' && sim.phase === 'ready') {
        showBanner(spec.selectBanner, 2.8);
      }
    }
  };

  for (const btn of kiteSelectBtns) {
    // Prevent pointer events on in-game kite buttons from starting canvas movement
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.kiteSelect as KiteId | undefined;
      if (id) selectKite(id, true);
    });
  }
  selectKite('wadako', false);

  const resetRun = () => {
    audio.playClick();
    sim.resetRun();
    sim.screen = 'playing';
    input.resetCamera();
    currentCameraPitch = 0;
    input.setGameplayActive(true);
    clearOverlay.classList.remove('visible');
    hudEl.classList.add('visible');
    syncInGamePickerVisibility();
    minimap?.resize();
    updateHud(0, true);
    showBanner('初春の風に乗せて！走って離陸、または糸を引いてスタート！', 999);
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
      if (sim.screen === 'playing') resetRun();
    },
    onTouchDetected: applyTouchUiMode,
  });

  if (input.isTouchDevice) {
    applyTouchUiMode();
  }

  const startGame = () => {
    if (!ready) return;
    audio.unlockAndStartBgm();
    audio.playClick();
    titleOverlay.classList.add('hidden');
    clearOverlay.classList.remove('visible');
    hudEl.classList.add('visible');
    sim.resetRun();
    sim.screen = 'playing';
    world?.setKiteType(sim.kiteType);
    input.resetCamera();
    currentCameraPitch = 0;
    input.setGameplayActive(true);
    syncInGamePickerVisibility();
    minimap?.resize();
    updateHud(0, true);
    showBanner('初春の風に乗せて！走って離陸、または糸を引いてスタート！', 999);
  };

  const setMuteIcon = (muted: boolean) => {
    muteBtn.innerHTML = muted
      ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>'
      : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  };
  setMuteIcon(audio.isMuted());

  startBtn.addEventListener('click', startGame);
  replayBtn.addEventListener('click', resetRun);
  resetBtn.addEventListener('click', resetRun);
  muteBtn.addEventListener('click', () => {
    setMuteIcon(audio.toggleMute());
  });

  // Load 3D world + audio in parallel
  const [loadedWorld] = await Promise.all([buildWorld(scene, renderer, input.isTouchDevice), audio.preload()]);
  world = loadedWorld;
  world.setKiteType(sim.kiteType);

  // Tasteful post-processing: RenderPass + half-res selective UnrealBloomPass + ACES OutputPass
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(window.innerWidth / 2)), Math.max(1, Math.floor(window.innerHeight / 2))),
    0.26,
    0.42,
    0.88
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  // Camera smoothing & helper vectors
  const camPos = new THREE.Vector3(0, 4.2, START_PLAYER_Z + 8.5);
  const camTarget = new THREE.Vector3(0, 3.2, 4.0);
  const desiredCamPos = new THREE.Vector3();
  const desiredTarget = new THREE.Vector3();
  const centerForStreaks = new THREE.Vector3();

  // Position initial visuals before shader warmup
  syncVisuals(world, sim, 0);
  await warmupShaders({ renderer, scene, camera, composer, textures: world.textures });

  ready = true;
  startBtn.dataset.gate = 'ready';
  startBtn.textContent = 'そらへ揚げよう！';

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
  window.addEventListener('resize', onResize);
  onResize();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      paused = true;
      audio.suspend();
    } else {
      paused = false;
      audio.resume();
    }
  });

  function syncVisuals(w: WorldHandles, s: KiteSimulation, dt: number): void {
    // Player rig
    w.playerRig.root.position.set(s.playerPos.x, s.playerPos.y, s.playerPos.z);
    w.playerRig.root.rotation.y = s.playerFacing;

    const moveMag = Math.min(1, Math.hypot(s.playerVel.x, s.playerVel.z) / 7.5);
    const swing = Math.sin(s.walkCycle) * 0.65 * moveMag;
    if (w.playerRig.legL) w.playerRig.legL.rotation.x = swing;
    if (w.playerRig.legR) w.playerRig.legR.rotation.x = -swing;
    if (w.playerRig.armL) w.playerRig.armL.rotation.x = -swing * 0.8;
    if (w.playerRig.armR) {
      w.playerRig.armR.rotation.x = s.phase === 'flying' ? -1.15 - Math.min(0.65, s.kitePos.y * 0.008) : -0.65;
    }
    if (w.playerRig.head) {
      const lookUp = s.phase === 'flying' ? -Math.min(0.75, Math.atan2(s.kitePos.y, 18)) : -0.1;
      w.playerRig.head.rotation.x = lookUp;
    }

    // Helper rig
    w.helperRig.root.position.set(s.helperPos.x, s.helperPos.y, s.helperPos.z);
    const hdx = s.playerPos.x - s.helperPos.x;
    const hdz = s.playerPos.z - s.helperPos.z;
    w.helperRig.root.rotation.y = Math.atan2(hdx, hdz);

    if (s.phase === 'ready') {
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

    // Kite transform + GPU tail uniforms
    w.kiteGroup.position.set(s.kitePos.x, s.kitePos.y, s.kitePos.z);
    w.kiteGroup.rotation.order = 'YXZ';
    w.kiteGroup.rotation.set(s.kitePitch, s.kiteYaw, s.kiteRoll);
    w.updateKiteTails(s.simTime, s.currentWindSpeed);

    // Dynamic catenary string from player spool to kite
    const spool = s.getSpoolWorldPos();
    const posAttr = w.kiteLine.geometry.attributes.position as THREE.BufferAttribute;
    const sagAmount = Math.max(0.15, (1.0 - s.tension) * Math.min(8.0, s.stringLength * 0.14));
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

    // Windsock live direction & flutter
    if (w.windsockPivot) {
      w.windsockPivot.rotation.y = -s.windAngle + Math.sin(s.simTime * 7.5) * 0.08;
      const droop = Math.max(-0.55, -0.45 + (s.currentWindSpeed / 16) * 0.42);
      w.windsockPivot.rotation.z = droop + Math.sin(s.simTime * 10.5) * 0.05;
    }

    // Schoolyard flags wind direction & flutter
    w.updateFlags(s.simTime, s.windAngle, s.currentWindSpeed);

    // Update shadow frustum only when player moves meaningfully (reduces shadow shimmer & matrix work)
    if (
      Number.isNaN(lastShadowX) ||
      Math.abs(s.playerPos.x - lastShadowX) > 0.5 ||
      Math.abs(s.playerPos.z - lastShadowZ) > 0.5
    ) {
      lastShadowX = s.playerPos.x;
      lastShadowZ = s.playerPos.z;
      w.sunLight.position.set(lastShadowX + 42, 48, lastShadowZ + 28);
      w.sunLight.target.position.set(lastShadowX, 0, lastShadowZ);
      w.sunLight.target.updateMatrixWorld();
    }

    // Clouds (GPU uniform), wind streaks, thermals, goal beacon, confetti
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

  function updateCamera(dt: number): void {
    if (sim.screen === 'title') {
      const a = Math.sin(sim.simTime * 0.28) * 0.26;
      desiredCamPos.set(Math.sin(a) * 11.5, 4.0, START_PLAYER_Z + Math.cos(a) * 9.5);
      desiredTarget.set(0, 3.4, 4.0);
    } else if (sim.phase === 'cleared') {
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
      currentCameraYaw += dy * Math.min(1, 5.0 * dt);

      const targetPitch = input.getCameraPitchOffset();
      currentCameraPitch += (targetPitch - currentCameraPitch) * Math.min(1, 6.5 * dt);

      const altRatio = Math.min(1, sim.kitePos.y / GOAL_ALTITUDE);
      const camBack = (9.5 + altRatio * 7.0) * Math.cos(currentCameraPitch * 0.45);
      const camHeight = Math.max(1.25, 3.6 - altRatio * 1.1 - Math.sin(currentCameraPitch) * 3.6);

      desiredCamPos.set(
        sim.playerPos.x + Math.sin(currentCameraYaw) * camBack,
        camHeight,
        sim.playerPos.z + Math.cos(currentCameraYaw) * camBack
      );

      const kiteWeight = sim.phase === 'ready' ? 0.55 : 0.42 + altRatio * 0.26;
      const baseLookY = Math.min(sim.kitePos.y * 0.72 + 1.8, 1.5 + sim.kitePos.y * 0.65);
      const pitchLookY = Math.sin(currentCameraPitch) * 14.0;
      desiredTarget.set(
        sim.playerPos.x + toKiteX * kiteWeight,
        Math.max(1.2, baseLookY + pitchLookY),
        sim.playerPos.z + toKiteZ * kiteWeight
      );
    }

    const lerp = Math.min(1, 7.0 * dt);
    camPos.lerp(desiredCamPos, lerp);
    camTarget.lerp(desiredTarget, lerp);
    camera.position.copy(camPos);
    camera.lookAt(camTarget);
  }

  // Dirty-checked, zero-allocation HUD updater
  let hudAccum = 0;
  let lastAltStr = '';
  let lastAltPct = -1;
  let lastWindStr = '';
  let lastWindDeg = Number.NaN;
  let lastStringStr = '';
  let lastTensionPct = -1;
  let lastTimeStr = '';

  function updateHud(dt: number, force = false): void {
    if (bannerTimer > 0 && bannerTimer < 500) {
      bannerTimer -= dt;
      if (bannerTimer <= 0) {
        statusBanner.classList.add('hidden');
      }
    }

    hudAccum += dt;
    if (!force && hudAccum < 0.065) return; // ~15Hz DOM updates avoids layout thrashing
    hudAccum = 0;

    const alt = Math.max(0, sim.kitePos.y);
    const altStr = `${alt.toFixed(1)} m`;
    if (altStr !== lastAltStr) {
      lastAltStr = altStr;
      hudAlt.textContent = altStr;
    }

    const pct = Math.min(100, Math.round((alt / GOAL_ALTITUDE) * 200) * 0.5);
    if (pct !== lastAltPct) {
      lastAltPct = pct;
      hudAltFill.style.width = `${pct}%`;
    }

    const windStr = `${sim.currentWindSpeed.toFixed(1)} m/s`;
    if (windStr !== lastWindStr) {
      lastWindStr = windStr;
      hudWind.textContent = windStr;
    }

    const relWindDeg = Math.round(((sim.windAngle + Math.PI * 0.5 - currentCameraYaw) * 180) / Math.PI);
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

    if (minimap && sim.screen === 'playing') {
      minimap.render({
        playerPos: sim.playerPos,
        playerFacing: sim.playerFacing,
        cameraYaw: currentCameraYaw,
        kitePos: sim.kitePos,
        kiteColor: KITE_SPECS[sim.kiteType].accentColor,
        windAngle: sim.windAngle,
        windSpeed: sim.currentWindSpeed,
        simTime: sim.simTime,
      });
    }
  }

  // Expose deterministic window.game handle for playtesting & debugging
  const neutralInput = { moveX: 0, moveZ: 0, reelIn: 0, reelOut: 0, launchPressed: false };
  const handle = {
    get state() {
      return sim.getSnapshot();
    },
    sim(seconds: number) {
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
    selectKite(id: KiteId) {
      selectKite(id, false);
      if (world) {
        syncVisuals(world, sim, 0.016);
        updateHud(0.016, true);
        composer.render();
      }
    },
    setKiteAltitude(y: number) {
      if (sim.phase === 'ready') sim.launchKite();
      sim.kitePos.y = y;
      sim.stringLength = Math.max(sim.stringLength, y + 14);
      if (world) {
        syncVisuals(world, sim, 0.016);
        updateCamera(0.016);
        updateHud(0.016, true);
        composer.render();
      }
    },
  };
  window.game = handle;

  // Main animation loop with THREE.Timer
  const timer = new THREE.Timer();
  let accum = 0;
  const FIXED_DT = 1 / 60;

  function tick(time: number) {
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
    audio.updateWindAmbience(sim.currentWindSpeed, sim.kitePos.y, sim.screen === 'playing');
    composer.render();
  }

  requestAnimationFrame(tick);
}

bootstrap().catch((err) => {
  console.error('Failed to bootstrap game:', err);
});
