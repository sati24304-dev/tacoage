import type { KiteId } from './types';

export interface KitePhysicsParams {
  liftCoeff: number;
  thermalMul: number;
  gravity: number;
  runLiftBonus: number;
  reelLiftBonus: number;
  windPush: number;
  airDamp: number;
  maxSpeed: number;
  climbTransfer: number;
  swayAmp: number;
  rollSens: number;
  reelInSpeed: number;
  reelOutSpeed: number;
  minTautFactor: number;
  tensionStability: number;
  launchVy: number;
}

export interface KiteTailSpec {
  color: number;
  width: number;
  length: number;
  x: number;
  y: number;
  z: number;
  phase: number;
}

export interface KiteSpec {
  id: KiteId;
  name: string;
  shortName: string;
  archetype: string;
  shortArchetype: string;
  description: string;
  selectBanner: string;
  accentColor: string;
  modelPath: string;
  modelYOffset: number;
  tails: KiteTailSpec[];
  physics: KitePhysicsParams;
}

export const KITE_SPECS: Record<KiteId, KiteSpec> = {
  wadako: {
    id: 'wadako',
    name: '和凧',
    shortName: '和凧',
    archetype: 'バランス型',
    shortArchetype: 'バランス',
    description: '揚力と安定性のバランスが良く扱いやすい標準タイプ',
    selectBanner: '和凧（バランス型）を選択！扱いやすく安定した飛行！',
    accentColor: '#ff5b4d',
    modelPath: 'assets/models/kite.glb',
    modelYOffset: -0.92,
    tails: [
      { color: 0xffd23f, width: 0.16, length: 3.6, x: -0.22, y: -0.88, z: -0.02, phase: 0.0 },
      { color: 0xff4d4d, width: 0.14, length: 3.2, x: 0.22, y: -0.88, z: -0.02, phase: 1.4 },
    ],
    physics: {
      liftCoeff: 0.92,
      thermalMul: 1.0,
      gravity: 6.2,
      runLiftBonus: 1.85,
      reelLiftBonus: 11.5,
      windPush: 1.15,
      airDamp: 0.95,
      maxSpeed: 24.0,
      climbTransfer: 0.42,
      swayAmp: 1.2,
      rollSens: 0.045,
      reelInSpeed: 18.0,
      reelOutSpeed: 20.0,
      minTautFactor: 0.45,
      tensionStability: 1.0,
      launchVy: 8.8,
    },
  },
  delta: {
    id: 'delta',
    name: 'デルタカイト',
    shortName: 'デルタ',
    archetype: '上昇・スピード型',
    shortArchetype: '上昇・速',
    description: '風や上昇気流で一気に急上昇！横風や急操作にはやや敏感',
    selectBanner: 'デルタカイト（上昇・スピード型）を選択！一気に高度を稼ごう！',
    accentColor: '#29c7ff',
    modelPath: 'assets/models/kite_delta.glb',
    modelYOffset: -0.86,
    tails: [
      { color: 0x38d6ff, width: 0.13, length: 4.3, x: -0.14, y: -0.80, z: -0.02, phase: 0.3 },
      { color: 0xff9a2e, width: 0.13, length: 4.0, x: 0.14, y: -0.80, z: -0.02, phase: 1.9 },
    ],
    physics: {
      liftCoeff: 1.14,
      thermalMul: 1.42,
      gravity: 6.45,
      runLiftBonus: 2.25,
      reelLiftBonus: 14.5,
      windPush: 1.42,
      airDamp: 0.78,
      maxSpeed: 31.0,
      climbTransfer: 0.54,
      swayAmp: 1.95,
      rollSens: 0.072,
      reelInSpeed: 21.0,
      reelOutSpeed: 23.5,
      minTautFactor: 0.36,
      tensionStability: 0.85,
      launchVy: 10.4,
    },
  },
  parafoil: {
    id: 'parafoil',
    name: 'ふわっとカイト',
    shortName: 'ふわっと',
    archetype: '安定・微風型',
    shortArchetype: '安定・微風',
    description: '微風でも落ちにくく、糸の張りが安定する安心タイプ',
    selectBanner: 'ふわっとカイト（安定・微風型）を選択！微風でもふわふわ安定！',
    accentColor: '#43e096',
    modelPath: 'assets/models/kite_parafoil.glb',
    modelYOffset: -0.74,
    tails: [
      { color: 0xff7eb6, width: 0.15, length: 3.4, x: -0.48, y: -0.62, z: -0.04, phase: 0.0 },
      { color: 0xffe052, width: 0.17, length: 3.9, x: 0.0, y: -0.72, z: -0.04, phase: 1.1 },
      { color: 0x43e096, width: 0.15, length: 3.4, x: 0.48, y: -0.62, z: -0.04, phase: 2.2 },
    ],
    physics: {
      liftCoeff: 0.98,
      thermalMul: 1.12,
      gravity: 4.6,
      runLiftBonus: 1.65,
      reelLiftBonus: 10.0,
      windPush: 0.95,
      airDamp: 1.22,
      maxSpeed: 20.0,
      climbTransfer: 0.38,
      swayAmp: 0.55,
      rollSens: 0.024,
      reelInSpeed: 16.5,
      reelOutSpeed: 18.5,
      minTautFactor: 0.68,
      tensionStability: 1.35,
      launchVy: 8.2,
    },
  },
};

export const KITE_IDS: KiteId[] = ['wadako', 'delta', 'parafoil'];
