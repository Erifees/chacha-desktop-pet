/**
 * 8-bit 叉车像素绘制引擎（参考图追踪版）。
 *
 * 车身 / 门架 / 货叉总成三张位图由 design/trace/trace_reference.py 从用户提供的
 * 两张 8bit 参考图逐块追踪得到（见 traced-layers.ts），这里只做合成与实时姿态：
 *   · 门架按 tilt 绕根部旋转，崩溃时整体向后倒到车身上
 *   · 货叉总成（货叉架 + 两根叉齿）沿门架升降，并按 aim 俯仰
 *   · 蓝色料框与文字货块按货叉位置贴上去，保持水平
 * 同一份代码同时服务：Electron renderer 实时渲染、构建期 512×512 姿势帧渲染。
 */

import { BODY, FORK, MAST, PALETTE, TRACE_H, TRACE_W, WHEEL } from './traced-layers';
import { BODY_BACK, FORK_BACK, MAST_BACK, WHEEL_BACK } from './traced-layers_back';

export const ART_W = 240;
export const ART_H = 200;

/** 追踪图在画布上的落点：车体 120×78 放在 (4,24) */
export const TRUCK_X = 32;   // 左边留出充电桩的位置

export const TRUCK_Y = 68;
export const GROUND_Y = TRUCK_Y + 117;  // 185

export type Material = 'brick' | 'water' | 'wood' | 'steel' | 'glass';

export interface CargoState {
  items: Material[];
  glyphs?: Array<string | undefined>;
  drop: number;
  visible: boolean;
  shake: number;
}

export interface Pose {
  fork: number;       // 0..1 货叉高度
  tilt: number;       // 门架倾角，正=向货叉方向前倾
  aim: number;        // 货叉俯仰，正=叉尖向上
  facing: 1 | -1;
  bob: number;
  squash: number;
  beacon: number;
  cargo: CargoState;
  mastFall: number;
  crashT: number;      // 0..1 解体进度（合金弹头式炸车）
  charging: number;    // 0..1 充电进程
  horn: number;
  spark: number;
  dust: number;
  cable: number;
  shine: number;
  wink: number;
  capsLock?: boolean;   // 大写锁打开时料箱换成荧光黄
  wreck: number;        // 0..1 散架进程（>0 时走拆解渲染）
  recover: number;      // 0..1 恢复进程：新车开进来顶替
}

export const MATERIAL_NAMES: Record<Material, string> = {
  brick: '砖块',
  water: '水滴',
  wood: '木桩',
  steel: '钢板',
  glass: '玻璃',
};

/** 大写锁开着时的料箱配色（荧光黄，和蓝色那套同一层次：亮边 / 面 / 暗边 / 深腔） */
const CRATE_ALT = {
  crate: '#fff21a',
  crateLight: '#fffbb5',
  crateDark: '#d9c800',
  crateDeep: '#8a7d00',
};

const C = {
  outline: '#121422',
  crate: '#2b6ed6',
  crateLight: '#5c9dfb',
  crateDark: '#1b4a96',
  crateDeep: '#112e5c',
  white: '#eaf1f8',
  amberLight: '#ffd873',
  frame: '#3e445a',
  dust: '#c6b6a6',
} as const;

const MATERIAL_PALETTE: Record<Material, [string, string, string]> = {
  brick: ['#b9513a', '#d9724f', '#7d3222'],
  water: ['#3fb3e8', '#8ad9f7', '#2477a6'],
  wood: ['#9a6b3c', '#c2924f', '#6c4526'],
  steel: ['#a9b6c6', '#dbe4ef', '#6f7c8c'],
  glass: ['#a9e4ef', '#e2faff', '#6fb3c4'],
};

type RGBA = [number, number, number, number];
const colorCache = new Map<string, RGBA>();

export function rgba(hex: string, alpha = 255): RGBA {
  const key = `${hex}:${alpha}`;
  const cached = colorCache.get(key);
  if (cached) return cached;
  const value = hex.replace('#', '');
  const parsed: RGBA = [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
    alpha,
  ];
  colorCache.set(key, parsed);
  return parsed;
}

export class Layer {
  readonly w: number;
  readonly h: number;
  readonly data: Uint8ClampedArray;

  constructor(w = ART_W, h = ART_H) {
    this.w = w;
    this.h = h;
    this.data = new Uint8ClampedArray(w * h * 4);
  }

  set(x: number, y: number, color: RGBA, alpha = 1): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const offset = (iy * this.w + ix) * 4;
    const a = (color[3] / 255) * alpha;
    if (a <= 0) return;
    if (a >= 0.999) {
      this.data[offset] = color[0];
      this.data[offset + 1] = color[1];
      this.data[offset + 2] = color[2];
      this.data[offset + 3] = 255;
      return;
    }
    const dstA = (this.data[offset + 3] ?? 0) / 255;
    const outA = a + dstA * (1 - a);
    if (outA <= 0) return;
    for (let channel = 0; channel < 3; channel += 1) {
      this.data[offset + channel] = Math.round(
        ((color[channel] ?? 0) * a + (this.data[offset + channel] ?? 0) * dstA * (1 - a)) / outA,
      );
    }
    this.data[offset + 3] = Math.round(outA * 255);
  }

  rect(x: number, y: number, w: number, h: number, color: RGBA): void {
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    for (let iy = y0; iy < y0 + Math.round(h); iy += 1) {
      for (let ix = x0; ix < x0 + Math.round(w); ix += 1) this.set(ix, iy, color);
    }
  }

  hline(x0: number, x1: number, y: number, color: RGBA): void {
    this.rect(Math.min(x0, x1), y, Math.abs(x1 - x0) + 1, 1, color);
  }

  vline(x: number, y0: number, y1: number, color: RGBA): void {
    this.rect(x, Math.min(y0, y1), 1, Math.abs(y1 - y0) + 1, color);
  }

  circle(cx: number, cy: number, radius: number, color: RGBA): void {
    for (let iy = -radius; iy <= radius; iy += 1) {
      for (let ix = -radius; ix <= radius; ix += 1) {
        if (ix * ix + iy * iy <= radius * radius + radius * 0.5) this.set(cx + ix, cy + iy, color);
      }
    }
  }
}

/** dest = A * src，最近邻采样 */
export function blit(dest: Layer, src: Layer, a = 1, b = 0, c = 0, d = 1, e = 0, f = 0): void {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-6) return;
  const inv = 1 / det;
  for (let y = 0; y < dest.h; y += 1) {
    for (let x = 0; x < dest.w; x += 1) {
      const dx = x + 0.5 - e;
      const dy = y + 0.5 - f;
      const sx = Math.floor(d * inv * dx - c * inv * dy);
      const sy = Math.floor(-b * inv * dx + a * inv * dy);
      if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) continue;
      const offset = (sy * src.w + sx) * 4;
      const alpha = src.data[offset + 3] ?? 0;
      if (alpha === 0) continue;
      const target = (y * dest.w + x) * 4;
      if (alpha === 255) {
        dest.data[target] = src.data[offset] ?? 0;
        dest.data[target + 1] = src.data[offset + 1] ?? 0;
        dest.data[target + 2] = src.data[offset + 2] ?? 0;
        dest.data[target + 3] = 255;
      } else {
        dest.set(x, y, [src.data[offset] ?? 0, src.data[offset + 1] ?? 0, src.data[offset + 2] ?? 0, alpha]);
      }
    }
  }
}

export function rotateAbout(angleDeg: number, px: number, py: number): [number, number, number, number, number, number] {
  const t = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  return [cos, sin, -sin, cos, px - cos * px + sin * py, py - sin * px - cos * py];
}

function mirror(layer: Layer): Layer {
  const result = new Layer(layer.w, layer.h);
  for (let y = 0; y < layer.h; y += 1) {
    for (let x = 0; x < layer.w; x += 1) {
      const source = (y * layer.w + (layer.w - 1 - x)) * 4;
      const target = (y * layer.w + x) * 4;
      result.data[target] = layer.data[source] ?? 0;
      result.data[target + 1] = layer.data[source + 1] ?? 0;
      result.data[target + 2] = layer.data[source + 2] ?? 0;
      result.data[target + 3] = layer.data[source + 3] ?? 0;
    }
  }
  return result;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

// ---------- 追踪图层解码 ----------

function decode(rows: readonly string[]): Layer {
  const layer = new Layer(TRACE_W, TRACE_H);
  for (let y = 0; y < TRACE_H; y += 1) {
    const row = rows[y] ?? '';
    for (let x = 0; x < TRACE_W; x += 1) {
      const ch = row[x];
      if (!ch || ch === '.') continue;
      const index = ch.charCodeAt(0) - 97;
      const hex = PALETTE[index];
      if (!hex) continue;
      layer.set(x, y, rgba(hex));
    }
  }
  return layer;
}

let bodyLayer: Layer | undefined;
let mastLayer: Layer | undefined;
let forkLayer: Layer | undefined;
let wheelLayer: Layer | undefined;
let wheelBackLayer: Layer | undefined;
let bodyBackLayer: Layer | undefined;
let mastBackLayer: Layer | undefined;
let forkBackLayer: Layer | undefined;

/**
 * 叉车左右两侧不是简单镜像：朝左时用第二张参考图追踪出来的背面图层
 * （座椅背面、配重、侧面细节都不同）。这张图在追踪前已水平翻转，
 * 所以坐标与正面图层完全对齐，最后统一镜像输出即可。
 */
let sideBack = false;

function tracedBody(): Layer {
  if (sideBack) {
    if (!bodyBackLayer) bodyBackLayer = decode(BODY_BACK);
    return bodyBackLayer;
  }
  if (!bodyLayer) bodyLayer = decode(BODY);
  return bodyLayer;
}

/** 前轮单独一层：门架画完之后再盖回去，轮子挡门架、但不会被门架带走 */
function tracedWheel(): Layer {
  if (sideBack) {
    if (!wheelBackLayer) wheelBackLayer = decode(WHEEL_BACK);
    return wheelBackLayer;
  }
  if (!wheelLayer) wheelLayer = decode(WHEEL);
  return wheelLayer;
}

function tracedMast(): Layer {
  if (sideBack) {
    if (!mastBackLayer) mastBackLayer = decode(MAST_BACK);
    return mastBackLayer;
  }
  if (!mastLayer) mastLayer = decode(MAST);
  return mastLayer;
}

function tracedFork(): Layer {
  if (sideBack) {
    if (!forkBackLayer) forkBackLayer = decode(FORK_BACK);
    return forkBackLayer;
  }
  if (!forkLayer) forkLayer = decode(FORK);
  return forkLayer;
}

/** 供解体渲染复用的原始图层（已贴到 240×200 画布原点） */
export function truckLayers(): { body: Layer; mast: Layer; fork: Layer; wheel: Layer } {
  return {
    body: place(tracedBody(), TRUCK_X, TRUCK_Y),
    mast: place(tracedMast(), TRUCK_X, TRUCK_Y),
    fork: place(tracedFork(), TRUCK_X, TRUCK_Y),
    wheel: place(tracedWheel(), TRUCK_X, TRUCK_Y),
  };
}

/** 把 120×78 的追踪层贴到 128×128 画布上的 (ox,oy) */
function place(src: Layer, ox: number, oy: number): Layer {
  const out = new Layer(ART_W, ART_H);
  blit(out, src, 1, 0, 0, 1, ox, oy);
  return out;
}

// ---------- 布局常量（由追踪图实测得出） ----------

/** 门架绕根部转动：追踪图里门架底边中点 x≈76,y≈62 */
export const MAST_PIVOT_X = TRUCK_X + 114;
export const MAST_PIVOT_Y = TRUCK_Y + 95;

/** 货叉架根部（升降与俯仰的基准点）：追踪图 x≈88,y≈71 */
export const FORK_HEEL_X = TRUCK_X + 130;
export const FORK_HEEL_Y = TRUCK_Y + 108;

/** 货叉最高行程（逻辑像素；满行程 = 两倍门架高度，需要内门架接出来兜住） */
const FORK_LIFT = 54;
const FORK_LIFT_MAX = FORK_LIFT * 2;

/** 料框：坐在两根叉齿上，左边压住货叉架，避免看起来悬空 */
const CRATE_W = 33;
const CRATE_H = 34;
const CRATE_WALL = 14;   // 前挡板高度：挡住货物下半截，做出“装进框里”的感觉
const CRATE_X = TRUCK_X + 138;

export function forkPixelY(fork: number): number {
  return Math.round(FORK_HEEL_Y - FORK_LIFT * clamp01(fork));
}

// ---------- 货块与文字 ----------

const GLYPHS: Record<string, string[]> = {
  A: ['010', '101', '111', '101', '101'], B: ['110', '101', '110', '101', '110'],
  C: ['011', '100', '100', '100', '011'], D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'], F: ['111', '100', '110', '100', '100'],
  G: ['011', '100', '101', '101', '011'], H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'], J: ['001', '001', '001', '101', '010'],
  K: ['101', '101', '110', '101', '101'], L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '111', '101', '101'], N: ['101', '111', '111', '111', '101'],
  O: ['010', '101', '101', '101', '010'], P: ['110', '101', '110', '100', '100'],
  Q: ['010', '101', '101', '111', '011'], R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'], T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '011'], V: ['101', '101', '101', '101', '010'],
  W: ['101', '101', '111', '111', '101'], X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'], Z: ['111', '001', '010', '100', '111'],
  '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'], '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '001', '010', '010'],
  '8': ['111', '101', '111', '101', '111'], '9': ['111', '101', '111', '001', '111'],
  '?': ['111', '001', '011', '000', '010'], '.': ['000', '000', '000', '000', '010'],
  '-': ['000', '000', '111', '000', '000'], '_': ['000', '000', '000', '000', '111'],
  '+': ['000', '010', '111', '010', '000'], '/': ['001', '001', '010', '100', '100'],
  '@': ['010', '101', '111', '100', '011'], ' ': ['000', '000', '000', '000', '000'],
};

/** 任意字符（含中文）都映射到稳定的 3x5 点阵。 */
export function glyphRows(char: string): string[] {
  const key = (char ?? '').toUpperCase();
  const known = GLYPHS[key];
  if (known) return known;
  const code = char.codePointAt(0) ?? 0;
  const rows: string[] = [];
  for (let row = 0; row < 5; row += 1) {
    let bits = '';
    for (let col = 0; col < 3; col += 1) {
      const bit = (code * 2654435761 + row * 97 + col * 31) % 7;
      bits += bit < 3 ? '1' : '0';
    }
    rows.push(bits);
  }
  return rows;
}

function drawGlyph(layer: Layer, x: number, y: number, char: string, color: RGBA, flip = false): void {
  const rows = glyphRows(char);
  for (let row = 0; row < rows.length; row += 1) {
    const bits = rows[row]!;
    for (let col = 0; col < bits.length; col += 1) {
      if (bits[col] === '1') layer.set(x + (flip ? bits.length - 1 - col : col), y + row, color);
    }
  }
}

function glyphInk(material: Material, a: number): RGBA {
  if (material === 'glass') return rgba('#123039', a);
  return rgba('#fdf1e0', a);
}

/** 一块货：11×10，文字砖把 3×5 点阵放大 2 倍刻在砖面上 */
function drawCargoBlock(layer: Layer, x: number, y: number, material: Material, alpha = 1, glyph?: string, flip = false): void {
  const [base, light, dark] = MATERIAL_PALETTE[material];
  const a = Math.round(255 * alpha);
  layer.rect(x, y, 11, 10, rgba(base, a));
  layer.rect(x, y, 11, 1, rgba(light, a));
  layer.rect(x, y + 9, 11, 1, rgba(dark, a));
  layer.rect(x + 10, y, 1, 10, rgba(dark, a));
  if (glyph) {
    // 文字砖：整块刷底色 + 放大 2 倍的反白字；整张画布会按朝向镜像，字母先反着画
    const rows = glyphRows(glyph);
    for (let row = 0; row < rows.length; row += 1) {
      const bits = rows[row]!;
      for (let col = 0; col < bits.length; col += 1) {
        if (bits[col] !== '1') continue;
        layer.rect(x + 2 + (flip ? bits.length - 1 - col : col) * 2, y + 1 + row * 2, 2, 2, glyphInk(material, a));
      }
    }
    return;
  }
  switch (material) {
    case 'brick':
      layer.rect(x + 1, y + 3, 4, 1, rgba(dark, a));
      layer.rect(x + 5, y + 3, 1, 4, rgba(light, a));
      layer.rect(x + 1, y + 6, 3, 1, rgba(light, a));
      break;
    case 'water':
      layer.rect(x + 2, y + 3, 3, 3, rgba(light, a));
      layer.set(x + 6, y + 2, rgba(light, a));
      layer.set(x + 7, y + 6, rgba(light, a));
      break;
    case 'wood':
      layer.rect(x + 3, y + 2, 2, 6, rgba(dark, a));
      layer.rect(x + 1, y + 4, 2, 1, rgba(dark, a));
      layer.rect(x + 6, y + 5, 2, 1, rgba(dark, a));
      break;
    case 'steel':
      layer.rect(x + 2, y + 3, 2, 2, rgba(light, a));
      layer.rect(x + 6, y + 5, 2, 2, rgba(light, a));
      layer.rect(x + 3, y + 7, 4, 1, rgba(dark, a));
      break;
    case 'glass':
      layer.rect(x + 1, y + 1, 4, 2, rgba(light, a));
      layer.rect(x + 6, y + 4, 2, 3, rgba(light, a));
      layer.set(x + 2, y + 7, rgba(light, a));
      break;
  }
}

/** 蓝色料框：坐在货叉上，货码在框里，下半截被前挡板压住 */
function drawCargoUnit(layer: Layer, pose: Pose, crateBottom: number): void {
  if (!pose.cargo.visible) return;
  const flip = pose.facing === -1;
  const wobble = pose.cargo.shake > 0 ? Math.round(Math.sin(pose.cargo.shake * Math.PI * 8)) : 0;
  const crateTop = crateBottom - CRATE_H;
  const crateX = CRATE_X + wobble;
  const pal = pose.capsLock ? CRATE_ALT : C;   // 大写锁 = 荧光黄料箱
  const rim = 6;                                  // 上口内壁（露出的空腔）
  const wallTop = crateBottom - CRATE_WALL;       // 前挡板上沿
  const floorY = wallTop;                         // 货物就站在挡板后面这个高度

  // 1. 内腔：整块暗底 + 口沿内壁，制造“里头有空间”的层次
  layer.rect(crateX, crateTop, CRATE_W, CRATE_H, rgba(pal.crateDeep));
  layer.rect(crateX + 2, crateTop + rim, CRATE_W - 4, wallTop - crateTop - rim, rgba(pal.crateDark));

  // 2. 货物：站在框内，先画，随后被前挡板压住下缘
  const startIndex = Math.max(0, pose.cargo.items.length - 4);
  const items = pose.cargo.items.slice(-4);
  items.forEach((material, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = crateX + 4 + column * 14;
    const y = floorY - 6 - row * 11;
    const glyph = pose.cargo.glyphs?.[startIndex + index];
    drawCargoBlock(layer, x, y, material, 1, glyph, flip);
  });

  // 3. 前挡板 + 立柱 + 上下框边：盖在货物前面
  layer.rect(crateX, wallTop, CRATE_W, CRATE_WALL, rgba(pal.crate));
  layer.rect(crateX + 2, wallTop + 1, CRATE_W - 4, 1, rgba(pal.crateLight));
  layer.rect(crateX, wallTop, 3, CRATE_WALL, rgba(pal.crateDark));
  layer.rect(crateX + CRATE_W - 3, wallTop, 3, CRATE_WALL, rgba(pal.crateDeep));
  layer.rect(crateX + 2, crateBottom - 3, CRATE_W - 4, 3, rgba(pal.crateDeep));
  for (let x = crateX + 8; x < crateX + CRATE_W - 5; x += 7) {
    layer.rect(x, wallTop + 3, 1, CRATE_WALL - 5, rgba(pal.crateDark));
  }
  // 左右立柱从口沿一直落到挡板
  layer.rect(crateX, crateTop, 3, CRATE_H, rgba(pal.crateDark));
  layer.rect(crateX + CRATE_W - 3, crateTop, 3, CRATE_H, rgba(pal.crateDeep));
  layer.rect(crateX, crateTop, CRATE_W, 1, rgba(pal.crateLight));
  layer.rect(crateX + 3, crateTop, CRATE_W - 6, 1, rgba(pal.crateDark));

  if (pose.cargo.drop > 0 && pose.cargo.drop < 1) {
    const last = pose.cargo.items.length - 1;
    const material = pose.cargo.items[last] ?? 'brick';
    const glyph = pose.cargo.glyphs?.[last];
    const column = Math.max(0, last) % 2;
    const row = Math.floor(Math.max(0, last) / 2);
    const startY = Math.max(2, crateTop - 26);
    const endY = floorY - 6 - row * 11 + 1;
    const y = Math.round(startY + (endY - startY) * pose.cargo.drop * pose.cargo.drop);
    drawCargoBlock(layer, crateX + 4 + column * 14, y, material, 0.4 + 0.6 * pose.cargo.drop, glyph, flip);
  }
}

/** 货叉举过门架顶时，把内门架从外门架里接出来，保证货叉架一直咬在导轨上 */
function drawRailExtension(layer: Layer, lift: number, mastAngle: number): void {
  const carriageTop = TRUCK_Y + 42 - lift;      // 追踪图里货叉架顶边在 y≈42
  if (carriageTop > TRUCK_Y - 6) return;        // 还没举过门架顶，不用接
  const top = TRUCK_Y - 5;
  const bottom = carriageTop + 18;
  const rail = new Layer();
  for (let y = top; y < bottom; y += 1) {
    rail.set(TRUCK_X + 118, y, rgba('#242a3d'));
    rail.set(TRUCK_X + 119, y, rgba('#333a52'));
    rail.set(TRUCK_X + 120, y, rgba('#4a5270'));
    rail.set(TRUCK_X + 121, y, rgba('#1b2032'));
  }
  const rotated = new Layer();
  blit(rotated, rail, ...rotateAbout(mastAngle, MAST_PIVOT_X, MAST_PIVOT_Y));
  blit(layer, rotated);
}

/** 快充站造型的充电桩 + 充电线；充电枪画在车身之前，被车身挡住 */
function drawCharger(layer: Layer, pose: Pose): void {
  const a = clamp01(pose.charging);
  if (a <= 0.01) return;
  const alpha = Math.round(255 * a);
  const bx = 1;
  const bw = 21;
  const bh = 92;
  const by = GROUND_Y - bh;
  // 桩体：白色柜体 + 深色边框 + 顶部灯带
  layer.rect(bx, by, bw, bh, rgba('#b9c0cf', alpha));
  layer.rect(bx, by, 1, bh, rgba('#2a2f42', alpha));
  layer.rect(bx + bw - 1, by, 1, bh, rgba('#8f97ab', alpha));
  layer.rect(bx, by, bw, 2, rgba('#2a2f42', alpha));
  layer.rect(bx, by + bh - 4, bw, 4, rgba('#2a2f42', alpha));
  layer.rect(bx + 3, by + 4, bw - 6, 3, rgba('#3f8f4a', alpha));       // 状态灯带
  layer.rect(bx + 3, by + 10, bw - 6, 14, rgba('#1c2a3e', alpha));      // 屏幕
  layer.rect(bx + 4, by + 11, bw - 8, 12, rgba('#2f7fd6', alpha));
  layer.rect(bx + 5, by + 13, 6, 2, rgba('#cfe6ff', alpha));
  layer.rect(bx + 5, by + 17, 10, 1, rgba('#9fd0ff', alpha));
  layer.rect(bx + 5, by + 19, 7, 1, rgba('#9fd0ff', alpha));
  for (let y = by + 30; y < by + bh - 8; y += 4) {                     // 散热格栅
    layer.rect(bx + 4, y, bw - 8, 1, rgba('#c3c9d6', alpha));
  }
  // 枪座挂在桩子右侧
  layer.rect(bx + bw - 3, by + 34, 5, 12, rgba('#2a2f42', alpha));
  layer.rect(bx + bw - 2, by + 36, 3, 8, rgba('#d0a12a', alpha));

  // 充电口就是红车身里那个黑框方板（座椅正下方、和车尾黑色三角交界那一块）。
  // 它在货叉朝左（背面视角）时才朝向我们：那时插枪、线接到这块板上；
  // 货叉朝右时这块板在远侧，线只能走到车尾轮廓边就钻到车身后面，插枪完全不出现。
  const PORT_X = TRUCK_X + 36;   // 正对红面板上那块灰色插座（朝左视角里是 168~175 那一块）
  const PORT_Y = GROUND_Y - 50;  // 插座竖中线
  const portVisible = pose.facing === -1;
  const PX = portVisible ? PORT_X : TRUCK_X + 4;
  const PY = portVisible ? PORT_Y : PORT_Y + 7;  // 远侧：线再压低 9px，别蹭到车尾那块黑
  const x0 = bx + bw - 1;
  const y0 = by + 42;
  for (let x = x0; x <= PX; x += 1) {
    const u = (x - x0) / Math.max(1, PX - x0);
    const y = Math.round(y0 + (PY - y0) * u + Math.sin(Math.PI * u) * (portVisible ? 6 : 4));
    layer.set(x, y, rgba('#39405a', alpha));
    layer.set(x, y + 1, rgba('#12141f', alpha));
    layer.set(x, y + 2, rgba('#12141f', alpha));
  }
  if (!portVisible) return;     // 远侧：线被车身挡住，插枪不画
  // 插枪：枪体压在黑框方板上，枪带是黄的那一条
  layer.rect(PX - 1, PY - 3, 7, 8, rgba('#0b0d16', alpha));
  layer.rect(PX + 1, PY - 2, 4, 6, rgba('#2a2f42', alpha));
  layer.rect(PX + 1, PY - 1, 4, 2, rgba('#d0a12a', alpha));
  layer.rect(PX + 1, PY + 3, 4, 1, rgba('#4a5270', alpha));
}

/** 爆炸初期的烟团（画在车身后面，别糊住整车） */
function drawCrashSmoke(layer: Layer, pose: Pose): void {
  const t = clamp01(pose.crashT);
  if (t <= 0.001 || t > 0.45) return;
  const u = t / 0.45;
  const puffs: Array<[number, number, number]> = [
    [TRUCK_X + 104, GROUND_Y - 40, 13], [TRUCK_X + 92, GROUND_Y - 26, 9], [TRUCK_X + 116, GROUND_Y - 24, 8],
  ];
  for (const [px, py, r] of puffs) {
    const rad = Math.max(2, Math.round(r * (0.5 + u * 0.8)));
    const al = Math.round(120 * (1 - u));
    for (let dy = -rad; dy <= rad; dy += 1) {
      for (let dx = -rad; dx <= rad; dx += 1) {
        const d2 = dx * dx + dy * dy;
        if (d2 > rad * rad) continue;
        if (d2 > (rad - 2) * (rad - 2) && (dx + dy) % 2 === 0) continue;
        layer.set(px + dx, py + dy - Math.round(u * 8), rgba(u < 0.4 ? '#f0c860' : '#9aa1b2', al));
      }
    }
  }
}

/** 解体：门架/车身炸开，油缸、电池、电机这些零件飞出来再落地（合金弹头式） */
function drawCrashParts(layer: Layer, pose: Pose): void {
  const t = clamp01(pose.crashT);
  if (t <= 0.001) return;
  const fade = t > 0.82 ? Math.max(0, 1 - (t - 0.82) / 0.18) : 1;
  const alpha = Math.round(255 * fade);
  if (alpha <= 0) return;
  const parts: Array<[number, number, number, number, number, number, string, string]> = [
    // x0, y0, vx, vy, w, h, 主色, 亮色
    [TRUCK_X + 76, GROUND_Y - 34, -62, -78, 11, 7, '#3f7a3f', '#7fc06a'],   // 电池组
    [TRUCK_X + 96, GROUND_Y - 26, 54, -88, 10, 9, '#575f74', '#9aa3b8'],     // 永磁同步电机
    [TRUCK_X + 110, GROUND_Y - 52, -14, -110, 4, 13, '#d8a52c', '#f2d071'],  // 起升油缸
    [TRUCK_X + 56, GROUND_Y - 22, 74, -66, 13, 6, '#8c2f26', '#c9553f'],     // 配重块
    [TRUCK_X + 88, GROUND_Y - 56, 22, -124, 5, 5, '#2a2f42', '#606a86'],     // 壳体碎片
    [TRUCK_X + 104, GROUND_Y - 40, -40, -96, 6, 6, '#3c4358', '#78829c'],    // 液压阀块
  ];
  for (const [x0, y0, vx, vy, w, h, color, light] of parts) {
    const x = Math.round(x0 + vx * t);
    const yFly = y0 + vy * t + 150 * t * t;
    const floor = GROUND_Y - h;
    const y = Math.round(Math.min(floor, yFly));
    const landed = yFly >= floor;
    layer.rect(x, y, w, h, rgba(color, alpha));
    layer.rect(x, y, w, 1, rgba(light, alpha));
    if (w > 6) layer.rect(x + 1, y + h - 2, w - 2, 1, rgba(light, Math.round(alpha * 0.5)));
    if (landed && t < 0.95) {
      for (let k = 0; k < 3; k += 1) {
        layer.set(x - 2 - k, y + h - 1, rgba(C.dust, Math.round(alpha * (0.7 - k * 0.2))));
        layer.set(x + w + 1 + k, y + h - 1, rgba(C.dust, Math.round(alpha * (0.7 - k * 0.2))));
      }
    }
  }
  // 飞出来的螺丝/火花
  for (let i = 0; i < 7; i += 1) {
    const ang = (i / 7) * Math.PI * 2;
    const x = TRUCK_X + 96 + Math.cos(ang) * (14 + 46 * t);
    const y = GROUND_Y - 52 + Math.sin(ang) * (10 + 40 * t) + 120 * t * t;
    if (y < GROUND_Y - 1) layer.set(x, y, rgba(i % 2 ? C.amberLight : '#e6e9f0', Math.round(alpha * 0.9)));
  }
}

function drawEffects(layer: Layer, pose: Pose): void {
  if (pose.horn > 0.02) {
    const alpha = Math.round(220 * clamp01(pose.horn));
    for (const [dx, dy] of [[62, 40], [67, 36], [60, 48], [56, 52]] as const) {
      layer.set(TRUCK_X + dx, TRUCK_Y + dy, rgba(C.white, alpha));
    }
  }
  if (pose.dust > 0.02) {
    const alpha = Math.round(170 * clamp01(pose.dust));
    for (const [dx, dy] of [[18, -3], [26, -5], [12, -1], [110, -3], [118, -5], [104, -1], [140, -5]] as const) {
      layer.set(dx, GROUND_Y + dy, rgba(C.dust, alpha));
    }
  }
  if (pose.cable > 0.05) {
    const alpha = Math.round(230 * clamp01(pose.cable));
    for (let i = 0; i < 15; i += 1) {
      layer.set(132 + i, GROUND_Y - 4 - Math.round(Math.sin((i / 15) * Math.PI) * 4), rgba(C.frame, alpha));
    }
    layer.rect(147, GROUND_Y - 8, 9, 4, rgba(C.frame, alpha));
    layer.set(150, GROUND_Y - 8, rgba('#e8a41f', alpha));
  }
  if (pose.mastFall > 0.3) {
    const s = clamp01((pose.mastFall - 0.3) / 0.7);
    for (const [dx, dy] of [[90, 77], [108, 95], [78, 65], [126, 83], [69, 89]] as const) {
      layer.set(TRUCK_X + dx, TRUCK_Y + dy - Math.round(5 * s), rgba(C.amberLight, 220));
    }
  }
}

// ---------- 合成 ----------

export function renderPose(pose: Pose): Uint8ClampedArray {
  sideBack = pose.facing === -1;   // 朝左用背面参考图的图层
  const fall = clamp01(pose.mastFall);
  // 门架倒下时货叉跟着滑到底，不会悬在半空
  const lift = Math.round(FORK_LIFT_MAX * clamp01(pose.fork) * (1 - fall));
  const crateBottom = FORK_HEEL_Y - lift + 4;
  const result = new Layer();

  // 门架：倾斜或整体脱落向后倒（倒下时压到车身后面，避免糊住驾驶室）
  // 倒下 = 往车身方向（驾驶室）砸，负角；不是往前叉方向倒
  const mastAngle = fall > 0.001 ? -fall * 78 : -pose.tilt;
  const pivotY = MAST_PIVOT_Y + fall * fall * 6;
  const mastCopy = place(tracedMast(), TRUCK_X, TRUCK_Y);
  if (pose.beacon > 0.02) {
    const alpha = Math.round(230 * clamp01(pose.beacon));
    mastCopy.set(TRUCK_X + 116, TRUCK_Y + 20, rgba('#e2342c', alpha));
    mastCopy.set(TRUCK_X + 116, TRUCK_Y + 29, rgba(C.amberLight, Math.round(alpha * 0.8)));
  }
  const mastFinal = new Layer();
  blit(mastFinal, mastCopy, ...rotateAbout(mastAngle, MAST_PIVOT_X, pivotY));

  // 充电桩与电缆在最底层：车身会把插枪和线头挡住
  drawCrashSmoke(result, pose);

  // 画序：车身 -> 门架 -> 前轮 -> 货叉。
  // 门架压在车身上（和参考图一致），前轮再压在门架上，所以轮子既挡住门架底部、
  // 又不会跟着门架一起转。门架倒下时才沉到车身后面，免得糊住驾驶室。
  const mastBehind = false;   // 倒下时也要看得见门架压在驾驶室上
  if (mastBehind) blit(result, mastFinal);

  // 车身（挤压以地面为锚），前轮跟着一起挤压
  const squashX = 1 + pose.squash * 0.06;
  const squashY = 1 - pose.squash * 0.1;
  const sqM = [squashX, 0, 0, squashY,
    TRUCK_X + 60 - squashX * (TRUCK_X + 60),
    GROUND_Y - squashY * GROUND_Y + pose.bob];
  blit(result, place(tracedBody(), TRUCK_X, TRUCK_Y), ...sqM as [number, number, number, number, number, number]);
  if (!mastBehind) blit(result, mastFinal);
  blit(result, place(tracedWheel(), TRUCK_X, TRUCK_Y), ...sqM as [number, number, number, number, number, number]);

  // 充电桩与电缆画在车身之上，才能看见线接到车侧中段
  if (pose.charging > 0.01) drawCharger(result, pose);

  // 货叉举过门架顶时，内门架从门架里接出来，保证货叉架始终咬在导轨上
  drawRailExtension(result, lift, mastAngle);
  const forkSrc = place(tracedFork(), TRUCK_X, TRUCK_Y - lift);
  const forkFinal = new Layer();
  blit(forkFinal, forkSrc, ...rotateAbout(mastAngle, MAST_PIVOT_X, pivotY));
  blit(result, forkFinal);

  // 料框：跟着货叉一起升降、一起随门架倾斜（解体时甩飞，不再挂在叉上）
  const cargoLayer = new Layer();
  if (fall > 0.04) { drawCrashParts(result, pose); drawEffects(result, pose); return pose.facing === -1 ? mirror(result).data : result.data; }
  drawCargoUnit(cargoLayer, pose, crateBottom);
  const cargoRotated = new Layer();
  blit(cargoRotated, cargoLayer, ...rotateAbout(mastAngle, MAST_PIVOT_X, pivotY));
  blit(result, cargoRotated);

  drawCrashParts(result, pose);
  drawEffects(result, pose);
  return pose.facing === -1 ? mirror(result).data : result.data;
}

export function defaultPose(): Pose {
  return {
    fork: 0.06,
    tilt: 0,
    aim: 0,
    facing: 1,
    bob: 0,
    squash: 0,
    beacon: 0,
    cargo: { items: [], drop: 0, visible: true, shake: 0 },
    mastFall: 0,
    crashT: 0,
    charging: 0,
    horn: 0,
    spark: 0,
    dust: 0,
    cable: 0,
    shine: 0,
    wink: 1,
    wreck: 0,
    recover: 0,
  };
}
