export type ScreenState = 'title' | 'playing' | 'gameover';
export type FlightPhase = 'ready' | 'flying' | 'cleared';
export type KiteId = 'wadako' | 'delta' | 'parafoil';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ThermalZone {
  x: number;
  z: number;
  yMin: number;
  yMax: number;
  radius: number;
  phase: number;
}

export interface SimInput {
  moveX: number; // -1..1 (camera-relative right)
  moveZ: number; // -1..1 (camera-relative forward)
  reelIn: number; // 0..1 continuous or impulse
  reelOut: number; // 0..1 continuous or impulse
  launchPressed: boolean;
}

export interface GameStateSnapshot {
  screen: ScreenState;
  phase: FlightPhase;
  kiteType: KiteId;
  score: number;
  lives: number;
  altitude: number;
  goalAltitude: number;
  stringLength: number;
  tension: number;
  windSpeed: number;
  windAngle: number;
  flightTime: number;
  maxWindSpeed: number;
  inThermal: boolean;
  player: Vec3;
  kite: Vec3;
}

export interface GameHandle {
  state: GameStateSnapshot;
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  startGame(): void;
  resetRun(): void;
  launchKite(): void;
  selectKite(id: KiteId): void;
  setKiteAltitude(y: number): void;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
