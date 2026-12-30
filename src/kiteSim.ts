import { KITE_SPECS } from './kites';
import type { FlightPhase, GameStateSnapshot, KiteId, ScreenState, SimInput, ThermalZone, Vec3 } from './types';

export interface SimEvents {
  onLaunch?: () => void;
  onThermalEnter?: () => void;
  onCloudEnter?: () => void;
  onClear?: () => void;
  onReelInTick?: () => void;
  onReelOutTick?: () => void;
}

export const GOAL_ALTITUDE = 100.0;
export const CLOUD_LAYER_Y = 70.0;
const MIN_STRING = 7.0;
const MAX_STRING = 165.0;
export const YARD_X_LIMIT = 160.0;
export const YARD_Z_MIN = -104.0; // Stay in front of school building
export const YARD_Z_MAX = 120.0;
export const START_PLAYER_Z = 14.0;
export const START_HELPER_Z = 7.5;

export class KiteSimulation {
  public screen: ScreenState = 'title';
  public phase: FlightPhase = 'ready';
  public kiteType: KiteId = 'wadako';

  public playerPos: Vec3 = { x: 0, y: 0, z: START_PLAYER_Z };
  public playerVel: Vec3 = { x: 0, y: 0, z: 0 };
  public playerFacing = Math.PI; // Facing -Z (toward helper & schoolyard)
  public walkCycle = 0;

  public helperPos: Vec3 = { x: 0, y: 0, z: START_HELPER_Z };
  public helperCheerTime = 0;

  public kitePos: Vec3 = { x: 0, y: 1.9, z: START_HELPER_Z };
  public kiteVel: Vec3 = { x: 0, y: 0, z: 0 };
  public kitePitch = 0.45;
  public kiteRoll = 0;
  public kiteYaw = 0;

  public stringLength = 12.0;
  public tension = 0;
  public windAngle = -Math.PI * 0.5; // Blowing toward -Z initially (away from player into open sky)
  public baseWindSpeed = 6.8;
  public currentWindSpeed = 6.8;
  public maxWindSpeed = 6.8;

  public simTime = 0;
  public flightTime = 0;
  public inThermal = false;
  public passedCloudLine = false;

  public thermals: ThermalZone[] = [
    { x: -18, z: -18, yMin: 18, yMax: 78, radius: 18, phase: 0.4 },
    { x: 52, z: -42, yMin: 26, yMax: 92, radius: 19, phase: 1.9 },
    { x: -64, z: 24, yMin: 24, yMax: 88, radius: 18, phase: 3.2 },
    { x: 74, z: 36, yMin: 32, yMax: 96, radius: 20, phase: 4.5 },
    { x: 0, z: -64, yMin: 40, yMax: 99, radius: 20, phase: 5.7 },
  ];

  private reelSoundCooldown = 0;
  private spoolPos: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(private events: SimEvents = {}) {
    this.resetRun();
  }

  setKiteType(id: KiteId): void {
    if (id in KITE_SPECS) {
      this.kiteType = id;
    }
  }

  resetRun(): void {
    this.phase = 'ready';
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

    this.stringLength = 11.0;
    this.tension = 0.25;
    this.windAngle = -Math.PI * 0.5;
    this.baseWindSpeed = 6.8;
    this.currentWindSpeed = 6.8;
    this.maxWindSpeed = 6.8;
    this.flightTime = 0;
    this.inThermal = false;
    this.passedCloudLine = false;
  }

  launchKite(): void {
    if (this.phase !== 'ready') return;
    const phys = KITE_SPECS[this.kiteType].physics;
    this.phase = 'flying';
    this.helperCheerTime = 3.2;
    const wx = Math.cos(this.windAngle);
    const wz = Math.sin(this.windAngle);
    this.kiteVel.x = wx * 3.5;
    this.kiteVel.y = phys.launchVy;
    this.kiteVel.z = wz * 3.5;
    this.stringLength = Math.max(this.stringLength, 14.0);
    this.events.onLaunch?.();
  }

  getSpoolWorldPos(): Vec3 {
    this.spoolPos.x = this.playerPos.x + Math.sin(this.playerFacing) * 0.28 + Math.cos(this.playerFacing) * 0.22;
    this.spoolPos.y = this.playerPos.y + 1.05;
    this.spoolPos.z = this.playerPos.z + Math.cos(this.playerFacing) * 0.28 - Math.sin(this.playerFacing) * 0.22;
    return this.spoolPos;
  }

  step(dt: number, input: SimInput, cameraYaw: number): void {
    this.simTime += dt;
    this.reelSoundCooldown = Math.max(0, this.reelSoundCooldown - dt);

    // Gentle meandering wind direction & speed
    this.windAngle =
      -Math.PI * 0.5 + Math.sin(this.simTime * 0.14) * 0.42 + Math.sin(this.simTime * 0.055) * 0.22;
    this.baseWindSpeed =
      6.8 + Math.sin(this.simTime * 0.37) * 1.1 + Math.cos(this.simTime * 0.19) * 0.7;

    // Altitude-boosted wind speed
    const altFactor = 1.0 + Math.min(1.4, Math.max(0, this.kitePos.y) * 0.0125);
    this.currentWindSpeed = this.baseWindSpeed * altFactor;
    if (this.phase === 'flying' && this.currentWindSpeed > this.maxWindSpeed) {
      this.maxWindSpeed = this.currentWindSpeed;
    }

    // Drift thermals gently across the expanded 4x-area schoolyard
    for (let i = 0; i < this.thermals.length; i++) {
      const th = this.thermals[i];
      th.phase += dt * 0.16;
      if (i === 0) {
        // Keep one thermal drifting near the central launch corridor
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

    // Player movement (only during playing screen)
    const canControl = this.screen === 'playing' && this.phase !== 'cleared';
    const moveSpeed = 7.6;
    if (canControl) {
      // Camera forward is (-sin(cameraYaw), -cos(cameraYaw)), right is (cos(cameraYaw), -sin(cameraYaw))
      const fwdX = -Math.sin(cameraYaw);
      const fwdZ = -Math.cos(cameraYaw);
      const rightX = Math.cos(cameraYaw);
      const rightZ = -Math.sin(cameraYaw);

      const targetVx = (rightX * input.moveX + fwdX * input.moveZ) * moveSpeed;
      const targetVz = (rightZ * input.moveX + fwdZ * input.moveZ) * moveSpeed;

      const accel = 10.0;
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
    } else if (this.phase === 'flying') {
      // Turn gently to face the kite when standing still
      const dx = this.kitePos.x - this.playerPos.x;
      const dz = this.kitePos.z - this.playerPos.z;
      const targetFace = Math.atan2(dx, dz);
      let diff = targetFace - this.playerFacing;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.playerFacing += diff * Math.min(1, 3.5 * dt);
    }

    // Ready phase: helper holds the kite until player runs or reels in
    if (this.phase === 'ready') {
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

    // Flying or Cleared phase
    const phys = KITE_SPECS[this.kiteType].physics;
    if (this.phase === 'flying') {
      this.flightTime += dt;
    }

    // String reel in / let out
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

    // Apparent wind relative to kite
    const relX = wx - this.kiteVel.x;
    const relY = -this.kiteVel.y;
    const relZ = wz - this.kiteVel.z;
    const relSpeed = Math.hypot(relX, relY, relZ);

    // Vector from spool to kite
    const toKiteX = this.kitePos.x - spool.x;
    const toKiteY = this.kitePos.y - spool.y;
    const toKiteZ = this.kitePos.z - spool.z;
    const dist = Math.max(0.001, Math.hypot(toKiteX, toKiteY, toKiteZ));
    const dirX = toKiteX / dist;
    const dirY = toKiteY / dist;
    const dirZ = toKiteZ / dist;

    // Check thermal updrafts
    let thermalBoost = 0;
    let nowInThermal = false;
    for (const th of this.thermals) {
      if (this.kitePos.y >= th.yMin && this.kitePos.y <= th.yMax) {
        const dHoriz = Math.hypot(this.kitePos.x - th.x, this.kitePos.z - th.z);
        if (dHoriz < th.radius) {
          nowInThermal = true;
          thermalBoost = (9.0 * (1 - dHoriz / th.radius) + 3.5) * phys.thermalMul;
          break;
        }
      }
    }
    if (nowInThermal && !this.inThermal) {
      this.events.onThermalEnter?.();
    }
    this.inThermal = nowInThermal;

    // Player running pull bonus: running away from kite increases line tension & lift
    const playerPullSpeed = -(this.playerVel.x * dirX + this.playerVel.z * dirZ);
    const runLiftBonus = Math.max(0, playerPullSpeed) * phys.runLiftBonus;
    const reelLiftBonus = reelingInNow ? phys.reelLiftBonus * input.reelIn : 0;

    // Aerodynamic lift & drag (differentiated per kite archetype)
    const tautness = Math.min(1.0, Math.max(0.0, (dist - (this.stringLength - 2.2)) / 2.4));
    const tautScale = phys.minTautFactor + (1.0 - phys.minTautFactor) * tautness;
    const aeroLift = (relSpeed * phys.liftCoeff + runLiftBonus + reelLiftBonus) * tautScale + thermalBoost;
    const gravity = phys.gravity;

    // Wind push downwind + horizontal responsiveness
    const windPushX = (wx - this.kiteVel.x) * phys.windPush;
    const windPushZ = (wz - this.kiteVel.z) * phys.windPush;

    // Kite sway (delta is livelier/sensitive, parafoil is calm/steady)
    const swayX = Math.sin(this.simTime * 1.9) * phys.swayAmp;
    const swayZ = Math.cos(this.simTime * 1.5) * phys.swayAmp;

    this.kiteVel.x += (windPushX + swayX) * dt;
    this.kiteVel.z += (windPushZ + swayZ) * dt;
    this.kiteVel.y += (aeroLift - gravity) * dt;

    // Air damping
    const damp = Math.exp(-phys.airDamp * dt);
    this.kiteVel.x *= damp;
    this.kiteVel.y *= damp;
    this.kiteVel.z *= damp;

    // Clamp max kite speed for smooth flight
    const kSpd = Math.hypot(this.kiteVel.x, this.kiteVel.y, this.kiteVel.z);
    if (kSpd > phys.maxSpeed) {
      const s = phys.maxSpeed / kSpd;
      this.kiteVel.x *= s;
      this.kiteVel.y *= s;
      this.kiteVel.z *= s;
    }

    // Integrate kite position
    this.kitePos.x += this.kiteVel.x * dt;
    this.kitePos.y += this.kiteVel.y * dt;
    this.kitePos.z += this.kiteVel.z * dt;

    // Enforce taut string constraint (spherical tether around player's spool)
    const nx = this.kitePos.x - spool.x;
    const ny = this.kitePos.y - spool.y;
    const nz = this.kitePos.z - spool.z;
    const newDist = Math.max(0.001, Math.hypot(nx, ny, nz));

    let rawTension: number;
    if (newDist > this.stringLength) {
      const ux = nx / newDist;
      const uy = ny / newDist;
      const uz = nz / newDist;
      const excess = newDist - this.stringLength;

      this.kitePos.x = spool.x + ux * this.stringLength;
      this.kitePos.y = spool.y + uy * this.stringLength;
      this.kitePos.z = spool.z + uz * this.stringLength;

      // Remove outward radial velocity & redirect part of pull into upward lift (kite bridle physics!)
      const radialVel = this.kiteVel.x * ux + this.kiteVel.y * uy + this.kiteVel.z * uz;
      if (radialVel > 0) {
        this.kiteVel.x -= ux * radialVel;
        this.kiteVel.y -= uy * radialVel;
        this.kiteVel.z -= uz * radialVel;
        // Pulling taut converts tension into upward climb when below vertical
        const climbFactor = Math.max(0, 1.0 - uy);
        this.kiteVel.y += Math.min(9.5, (radialVel + excess * 6.0) * phys.climbTransfer * climbFactor);
      }

      rawTension = Math.min(
        1.0,
        0.42 + excess * 0.4 + (reelingInNow ? 0.35 : 0) + Math.max(0, playerPullSpeed) * 0.05
      );
    } else {
      const slack = Math.max(0, 1 - (this.stringLength - newDist) / 4.0);
      rawTension = Math.max(0.05, slack * 0.38 - (reelingOutNow ? 0.1 : 0));
    }

    // Smooth tension according to kite's tensionStability (parafoil stays steadier, delta reacts crisply)
    const tensionLerp = Math.min(1.0, (10.0 / phys.tensionStability) * dt);
    this.tension += (rawTension - this.tension) * tensionLerp;

    // Soft ground bounce so kite never clips below the schoolyard
    if (this.kitePos.y < 1.1) {
      this.kitePos.y = 1.1;
      if (this.kiteVel.y < 0) this.kiteVel.y = -this.kiteVel.y * 0.25;
      this.kiteVel.x *= 0.85;
      this.kiteVel.z *= 0.85;
    }

    // Cloud entry feedback
    if (this.phase === 'flying' && !this.passedCloudLine && this.kitePos.y >= CLOUD_LAYER_Y) {
      this.passedCloudLine = true;
      this.events.onCloudEnter?.();
    }

    // Goal check: above the clouds!
    if (this.phase === 'flying' && this.kitePos.y >= GOAL_ALTITUDE) {
      this.phase = 'cleared';
      this.screen = 'gameover';
      this.events.onClear?.();
    }

    // Kite visual orientation: nose points upward/into wind, tilts back with climb angle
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

  getSnapshot(): GameStateSnapshot {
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
      kite: { ...this.kitePos },
    };
  }
}
