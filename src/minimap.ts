import { YARD_X_LIMIT, YARD_Z_MAX, YARD_Z_MIN } from './kiteSim';
import type { Vec3 } from './types';

export interface MinimapData {
  playerPos: Vec3;
  playerFacing: number;
  cameraYaw: number;
  kitePos: Vec3;
  kiteColor?: string;
  windAngle: number;
  windSpeed: number;
  simTime: number;
}

const COMPASS_LABELS = ['東', '南東', '南', '南西', '西', '北西', '北', '北東'] as const;

// World rectangle shown on the minimap (covers fenced yard + school building + margin)
const MAP_MIN_X = -196;
const MAP_MAX_X = 196;
const MAP_MIN_Z = -146;
const MAP_MAX_Z = 158;
const MAP_SPAN_X = MAP_MAX_X - MAP_MIN_X;
const MAP_SPAN_Z = MAP_MAX_Z - MAP_MIN_Z;

export function getWindFromLabel(windAngle: number): string {
  // Wind blows toward (cos(windAngle), sin(windAngle)), so it comes FROM (-cos, -sin)
  const fromX = -Math.cos(windAngle);
  const fromZ = -Math.sin(windAngle);
  const deg = (Math.atan2(fromZ, fromX) * 180) / Math.PI;
  const idx = ((Math.round(deg / 45) % 8) + 8) % 8;
  return `${COMPASS_LABELS[idx]}から`;
}

export class SchoolyardMinimap {
  private ctx: CanvasRenderingContext2D | null;
  private cssW = 164;
  private cssH = 128;
  private dpr = 1;
  private lastWindLabel = '';

  constructor(
    private canvas: HTMLCanvasElement,
    private windLabelEl: HTMLElement | null
  ) {
    this.ctx = canvas.getContext('2d');
    this.resize();
  }

  resize(): void {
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

  private toMapX(worldX: number): number {
    return ((worldX - MAP_MIN_X) / MAP_SPAN_X) * this.cssW;
  }

  private toMapY(worldZ: number): number {
    return ((worldZ - MAP_MIN_Z) / MAP_SPAN_Z) * this.cssH;
  }

  render(data: MinimapData): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const windLabel = getWindFromLabel(data.windAngle);
    if (this.windLabelEl && windLabel !== this.lastWindLabel) {
      this.lastWindLabel = windLabel;
      this.windLabelEl.textContent = `風: ${windLabel}`;
    }

    const w = this.cssW;
    const h = this.cssH;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, w, h);

    // Outer grass backdrop
    ctx.fillStyle = '#315d46';
    ctx.fillRect(0, 0, w, h);

    // Sandy schoolyard area (X: -192..192, Z: -136..152)
    const yardL = this.toMapX(-192);
    const yardT = this.toMapY(-136);
    const yardR = this.toMapX(192);
    const yardB = this.toMapY(152);
    ctx.fillStyle = '#c8aa79';
    ctx.fillRect(yardL, yardT, yardR - yardL, yardB - yardT);

    // Playable boundary subtle inner frame
    const playL = this.toMapX(-YARD_X_LIMIT);
    const playT = this.toMapY(YARD_Z_MIN);
    const playR = this.toMapX(YARD_X_LIMIT);
    const playB = this.toMapY(YARD_Z_MAX);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(playL, playT, playR - playL, playB - playT);

    // Fenced perimeter (X: ±176, Z: -120..136, with north flanks beside school)
    const fL = this.toMapX(-176);
    const fT = this.toMapY(-120);
    const fR = this.toMapX(176);
    const fB = this.toMapY(136);
    const fNorthL = this.toMapX(-36);
    const fNorthR = this.toMapX(36);
    ctx.strokeStyle = 'rgba(232, 244, 255, 0.72)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(fNorthL, fT);
    ctx.lineTo(fL, fT);
    ctx.lineTo(fL, fB);
    ctx.lineTo(fR, fB);
    ctx.lineTo(fR, fT);
    ctx.lineTo(fNorthR, fT);
    ctx.stroke();

    // Oval running track landmark (center z=8, straightHalf=44, rz=57.2 avg)
    const trackCx = this.toMapX(0);
    const trackCy = this.toMapY(8);
    const scaleX = w / MAP_SPAN_X;
    const scaleY = h / MAP_SPAN_Z;
    const rx = (44 + 57.2) * scaleX;
    const ry = 57.2 * scaleY;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(trackCx, trackCy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Center circle
    ctx.beginPath();
    ctx.ellipse(trackCx, trackCy, 14.2 * scaleX, 14.2 * scaleY, 0, 0, Math.PI * 2);
    ctx.stroke();

    // School building landmark along north edge (z = -126, scale 1.35)
    const schL = this.toMapX(-34);
    const schT = this.toMapY(-136);
    const schW = this.toMapX(34) - schL;
    const schH = this.toMapY(-114) - schT;
    ctx.fillStyle = '#e7edf5';
    ctx.fillRect(schL, schT, schW, schH);
    ctx.strokeStyle = '#5c728a';
    ctx.lineWidth = 1;
    ctx.strokeRect(schL, schT, schW, schH);

    // School label
    ctx.fillStyle = '#1a324d';
    ctx.font = 'bold 8.5px "VarelaRound", "Hiragino Maru Gothic ProN", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('校舎', schL + schW * 0.5, schT + schH * 0.5 + 0.5);

    // Windsock landmark (x=72, z=-56)
    const wsX = this.toMapX(72);
    const wsY = this.toMapY(-56);
    ctx.fillStyle = '#ff6b4a';
    ctx.beginPath();
    ctx.arc(wsX, wsY, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // --- Wind Direction Arrows (showing clearly where wind blows FROM and flows TO) ---
    this.drawWindOverlay(ctx, w, h, data.windAngle, data.windSpeed, data.simTime);

    // --- Kite & Tether Line ---
    const px = this.toMapX(data.playerPos.x);
    const py = this.toMapY(data.playerPos.z);
    const rawKx = this.toMapX(data.kitePos.x);
    const rawKy = this.toMapY(data.kitePos.z);
    const pad = 6;
    const kx = Math.max(pad, Math.min(w - pad, rawKx));
    const ky = Math.max(pad, Math.min(h - pad, rawKy));

    // Dashed kite string
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 240, 0.85)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 2.5]);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(kx, ky);
    ctx.stroke();
    ctx.restore();

    // Camera view cone from player
    const camFwdX = -Math.sin(data.cameraYaw);
    const camFwdZ = -Math.cos(data.cameraYaw);
    const camAng = Math.atan2(camFwdZ, camFwdX);
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, 16, camAng - 0.45, camAng + 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Kite diamond marker
    ctx.save();
    ctx.translate(kx, ky);
    ctx.fillStyle = data.kiteColor ?? '#ff4d5a';
    ctx.strokeStyle = '#ffffff';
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

    // Player position & facing chevron
    const faceX = Math.sin(data.playerFacing);
    const faceZ = Math.cos(data.playerFacing);
    const faceAng = Math.atan2(faceZ, faceX);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(faceAng);
    ctx.fillStyle = '#ffd84d';
    ctx.strokeStyle = '#182438';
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

    // Subtle North indicator at top-left of canvas
    ctx.fillStyle = 'rgba(12, 28, 56, 0.72)';
    ctx.fillRect(4, 4, 15, 14);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 9px "SpaceMono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 11.5, 11.5);

    ctx.restore();
  }

  private drawWindOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    windAngle: number,
    windSpeed: number,
    simTime: number
  ): void {
    // Wind blows toward (wx, wz) in map coords (X right, Z down)
    const wx = Math.cos(windAngle);
    const wz = Math.sin(windAngle);
    // Perpendicular vector for parallel wind stream arrows
    const perpX = -wz;
    const perpY = wx;

    const cx = w * 0.5;
    const cy = h * 0.52;

    // 1) Animated wind-flow arrows sweeping from upwind side toward downwind side
    const drift = ((simTime * (10 + windSpeed * 1.4)) % 24) - 12;
    ctx.save();
    for (const lane of [-26, 0, 26]) {
      const baseX = cx + perpX * lane + wx * drift;
      const baseY = cy + perpY * lane + wz * drift;
      const halfLen = 11;
      const x0 = baseX - wx * halfLen;
      const y0 = baseY - wz * halfLen;
      const x1 = baseX + wx * halfLen;
      const y1 = baseY + wz * halfLen;

      ctx.strokeStyle = 'rgba(30, 130, 235, 0.72)';
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      // Arrowhead
      const head = 5.2;
      ctx.fillStyle = 'rgba(30, 130, 235, 0.85)';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - wx * head + perpX * (head * 0.6), y1 - wz * head + perpY * (head * 0.6));
      ctx.lineTo(x1 - wx * head - perpX * (head * 0.6), y1 - wz * head - perpY * (head * 0.6));
      ctx.closePath();
      ctx.fill();
    }

    // 2) Prominent upwind-edge origin arrow showing unmistakably where the wind is blowing FROM
    // Place tail near the upwind boundary (-wx, -wz) pointing inward along (+wx, +wz)
    const edgeRx = w * 0.43;
    const edgeRy = h * 0.42;
    const fromX = -wx;
    const fromY = -wz;
    const tEdge = 1 / Math.max(Math.abs(fromX) / edgeRx, Math.abs(fromY) / edgeRy, 0.001);
    const tailX = cx + fromX * tEdge;
    const tailY = cy + fromY * tEdge;
    const tipX = tailX + wx * 22;
    const tipY = tailY + wz * 22;

    // Dark outline for contrast over sandy yard or grass
    ctx.strokeStyle = 'rgba(10, 24, 52, 0.85)';
    ctx.lineWidth = 5.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();

    // Bright cyan-white arrow shaft
    ctx.strokeStyle = '#5ce6ff';
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();

    // Origin ring at the upwind tail so players see "wind starts from here"
    ctx.fillStyle = '#0c2344';
    ctx.strokeStyle = '#5ce6ff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(tailX, tailY, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Crisp arrowhead pointing in wind flow direction
    const ah = 8.0;
    ctx.fillStyle = '#5ce6ff';
    ctx.strokeStyle = 'rgba(10, 24, 52, 0.85)';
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
}
