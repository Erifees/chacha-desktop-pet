/**
 * 散架（绕圈失控后砸烂）的拆解渲染。
 *
 * 和 renderPose 的区别：这里不复用实时骨架，而是把追踪好的车身 / 门架 / 货叉
 * 三个图层按进度重新摆位，再补上原图层里没有的东西——脱掉的后轮与露出的轴头、
 * 甩出去的轮胎、滑出来的电机和三根线、地面碎件。
 *
 * 进度 u（0..1）分五段（预览按 16 帧取样，让拆解过程更连贯）：
 *   0.08-0.40 门架断根，整根向外倒 100° 躺到地上
 *   0.24-0.48 货叉架脱离门架，落到地面
 *   0.28-0.50 后轮脱轴飞出、轮毂露轴头
 *   0.42-0.64 电机从车身下甩出，红蓝两根还连着、绿线拽断露铜
 *   0.50-0.78 碎片、螺丝、铜丝落地，烟尘起来又散去
 */
import {
  ART_H,
  ART_W,
  FORK_HEEL_X,
  FORK_HEEL_Y,
  GROUND_Y,
  Layer,
  MAST_PIVOT_X,
  MAST_PIVOT_Y,
  TRUCK_X,
  blit,
  rgba,
  rotateAbout,
  truckLayers,
} from './forklift-art';

const OUT = '#121422';
const MID = '#3e445a';
const LIGHT = '#687086';
const PALE = '#ececee';
const WHITE = '#ffffff';
const COPPER = '#e8b22c';
const WIRE_RED = '#e2342c';
const WIRE_BLUE = '#2f6fd0';
const WIRE_GREEN = '#3f9b4a';
const BODY_RED = '#e2342c';
const BODY_RED_DARK = '#9d231d';
const BODY_RED_MID = '#bd2b23';

/** 后轮中心（实测静止帧：画布 48,167），半径 18 */
const HUB_X = 48;
const HUB_Y = 167;
const HUB_R = 18;
const CHASSIS_DY = 9;            // 底盘线相对轮心的偏移（y=176）

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function seg(u: number, a: number, b: number): number {
  return clamp01((u - a) / Math.max(1e-6, b - a));
}

function ease(v: number): number {
  return v * v * (3 - 2 * v);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clone(layer: Layer): Layer {
  const out = new Layer(layer.w, layer.h);
  out.data.set(layer.data);
  return out;
}

function mirror(layer: Layer): Layer {
  const out = new Layer(layer.w, layer.h);
  for (let y = 0; y < layer.h; y += 1) {
    for (let x = 0; x < layer.w; x += 1) {
      const from = (y * layer.w + layer.w - 1 - x) * 4;
      const to = (y * layer.w + x) * 4;
      out.data[to] = layer.data[from] ?? 0;
      out.data[to + 1] = layer.data[from + 1] ?? 0;
      out.data[to + 2] = layer.data[from + 2] ?? 0;
      out.data[to + 3] = layer.data[from + 3] ?? 0;
    }
  }
  return out;
}

function eraseEllipse(layer: Layer, cx: number, cy: number, rx: number, ry: number): void {
  for (let dy = -ry; dy <= ry; dy += 1) {
    for (let dx = -rx; dx <= rx; dx += 1) {
      if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) > 1) continue;
      const x = Math.round(cx + dx);
      const y = Math.round(cy + dy);
      if (x < 0 || y < 0 || x >= layer.w || y >= layer.h) continue;
      const offset = (y * layer.w + x) * 4 + 3;
      layer.data[offset] = 0;
    }
  }
}

function fillEllipse(layer: Layer, cx: number, cy: number, rx: number, ry: number, color: string): void {
  for (let dy = -ry; dy <= ry; dy += 1) {
    for (let dx = -rx; dx <= rx; dx += 1) {
      if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) > 1) continue;
      layer.set(cx + dx, cy + dy, rgba(color));
    }
  }
}

function ellipseRing(
  layer: Layer,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  inner: number,
  color: string,
): void {
  for (let dy = -ry; dy <= ry; dy += 1) {
    for (let dx = -rx; dx <= rx; dx += 1) {
      const d = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
      if (d > 1) continue;
      if (d < inner) continue;
      layer.set(cx + dx, cy + dy, rgba(color));
    }
  }
}

/** 甩出去、躺在地上的轮胎：胎面朝上，下面留一圈胎侧厚度 */
function drawLooseTire(layer: Layer, cx: number, cy: number, rx: number, ry: number): void {
  const th = 6;   // 胎侧厚度
  // 落地阴影
  fillEllipse(layer, cx, cy + th + 1, rx + 1, Math.max(3, ry - 1), OUT);
  // 胎体侧面（亮一档的灰，让厚度看得出来）
  fillEllipse(layer, cx, cy + th, rx, ry, MID);
  ellipseRing(layer, cx, cy + th, rx, ry, 0.88, OUT);
  // 胎面（朝上的深色面），整体上移 th 像素
  fillEllipse(layer, cx, cy, rx - 1, ry - 1, OUT);
  ellipseRing(layer, cx, cy, rx - 1, ry - 1, 0.52, MID);
  // 胎纹：一圈放射短纹
  for (let i = 0; i < 12; i += 1) {
    const ang = (i / 12) * Math.PI * 2;
    for (let rr = rx - 5; rr <= rx - 2; rr += 1) {
      layer.set(Math.round(cx + Math.cos(ang) * rr), Math.round(cy + Math.sin(ang) * rr * (ry / rx)), rgba(OUT));
    }
  }
  // 胎面左上的一道高光（体现胎面是个球面）
  for (let i = 0; i < 5; i += 1) {
    layer.set(cx - rx + 4 + i, cy - Math.round(ry * 0.55) + Math.round(i * 0.5), rgba(LIGHT));
  }
  // 轮辋
  fillEllipse(layer, cx, cy, rx - 7, Math.max(2, ry - 4), MID);
  ellipseRing(layer, cx, cy, rx - 7, Math.max(2, ry - 4), 0.42, OUT);
  fillEllipse(layer, cx, cy, 3, 2, OUT);
  for (let i = 0; i < 4; i += 1) {
    const ang = (i / 4) * Math.PI * 2 + 0.6;
    layer.set(Math.round(cx + Math.cos(ang) * 4), Math.round(cy + Math.sin(ang) * 2), rgba(LIGHT));
  }
}

/** 轮子掉了之后：红色方形车架座 + 连在方座边上的灰色轴头 */

/** 永磁同步电机：浅灰机身 + 横向散热筋 + 放射状风扇端盖 + 顶部接线盒 + 底座 */
function drawMotor(layer: Layer, x: number, y: number, alpha = 255): void {
  const a = alpha;
  // 底座
  layer.rect(x + 5, y + 15, 5, 3, rgba(OUT, a));
  layer.rect(x + 18, y + 15, 5, 3, rgba(OUT, a));
  // 机身
  layer.rect(x + 3, y + 3, 21, 13, rgba(PALE, a));
  layer.rect(x + 3, y + 3, 21, 1, rgba(WHITE, a));
  layer.rect(x + 3, y + 15, 21, 1, rgba(OUT, a));
  layer.rect(x + 3, y + 3, 21, 1, rgba(OUT, a));
  // 散热筋
  for (let i = 0; i < 4; i += 1) {
    layer.rect(x + 9, y + 6 + i * 2, 14, 1, rgba(LIGHT, a));
  }
  // 顶部接线盒
  layer.rect(x + 8, y - 3, 9, 6, rgba(PALE, a));
  layer.rect(x + 8, y - 3, 9, 1, rgba(OUT, a));
  layer.rect(x + 8, y + 2, 9, 1, rgba(OUT, a));
  layer.rect(x + 8, y - 3, 1, 6, rgba(OUT, a));
  layer.rect(x + 16, y - 3, 1, 6, rgba(OUT, a));
  layer.rect(x + 14, y - 2, 3, 2, rgba(MID, a));
  // 风扇端盖（放射条）
  fillEllipse(layer, x + 5, y + 9, 6, 7, PALE);
  ellipseRing(layer, x + 5, y + 9, 6, 7, 0.62, MID);
  ellipseRing(layer, x + 5, y + 9, 6, 7, 0.92, OUT);
  for (let i = 0; i < 6; i += 1) {
    const ang = (i / 6) * Math.PI * 2;
    for (let r = 2; r <= 5; r += 1) {
      layer.set(Math.round(x + 5 + Math.cos(ang) * r), Math.round(y + 9 + Math.sin(ang) * r), rgba(MID, a));
    }
  }
  fillEllipse(layer, x + 5, y + 9, 2, 2, OUT);
  // 轴
  layer.rect(x - 2, y + 8, 5, 3, rgba(MID, a));
  layer.rect(x - 2, y + 8, 5, 1, rgba(LIGHT, a));
  layer.rect(x - 3, y + 8, 1, 3, rgba(OUT, a));
}

function drawWire(layer: Layer, pts: Array<[number, number]>, color: string, thick = 2): void {
  const stroke = (c: string, w: number, pad: number): void => {
    for (let i = 0; i < pts.length - 1; i += 1) {
      const [x0, y0] = pts[i]!;
      const [x1, y1] = pts[i + 1]!;
      const steps = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0)));
      for (let s = 0; s <= steps; s += 1) {
        const x = Math.round(lerp(x0, x1, s / steps));
        const y = Math.round(lerp(y0, y1, s / steps));
        if (pad > 0) {
          // 端头不描边，免得把铜芯/接线口盖住
          if (s === 0 || s === steps) continue;
        }
        for (let k = -pad; k < w + pad; k += 1) layer.set(x, y + k, rgba(c));
      }
    }
  };
  stroke(OUT, thick, 1);   // 深色描边，红线上车身也看得见
  stroke(color, thick, 0);
}

/** 电线末端：剥了皮、铜芯散开 */
function drawCopperEnd(layer: Layer, x: number, y: number, dir = -1): void {
  const strands: Array<[number, number]> = [
    [0, 0], [dir * 3, -2], [dir * 4, 0], [dir * 3, 2], [dir * 2, -3], [dir * 2, 3],
  ];
  for (const [dx, dy] of strands) {
    layer.set(x + dx, y + dy, rgba(COPPER));
    layer.set(x + Math.round(dx * 1.6), y + dy + Math.sign(dy || 1), rgba(COPPER, 200));
  }
}

function drawSmoke(layer: Layer, u: number, fade = 1): void {
  const rise = seg(u, 0.3, 0.95);
  const alpha = Math.round(150 * (1 - seg(u, 0.5, 0.98)) * clamp01(fade));   // 收尾必须彻底散尽
  const puffs: Array<[number, number, number]> = [
    [TRUCK_X + 8, GROUND_Y - 92, 11], [TRUCK_X + 22, GROUND_Y - 106, 9], [TRUCK_X - 1, GROUND_Y - 78, 8],
    [TRUCK_X + 34, GROUND_Y - 112, 6], [TRUCK_X + 40, GROUND_Y - 88, 5],
  ];
  for (const [px, py, r] of puffs) {
    const rad = Math.max(2, Math.round(r * (0.6 + rise * 0.7)));
    const cy = Math.round(py - rise * 26);
    for (let dy = -rad; dy <= rad; dy += 1) {
      for (let dx = -rad; dx <= rad; dx += 1) {
        const d2 = dx * dx + dy * dy;
        if (d2 > rad * rad) continue;
        if (d2 > (rad - 2) * (rad - 2) && (dx + dy) % 2 === 0) continue;
        layer.set(px + dx, cy + dy, rgba(LIGHT, Math.min(255, alpha)));
      }
    }
  }
}

/** 地面碎件：碎片、螺丝、铜丝 */
function drawGroundDebris(layer: Layer, u: number): void {
  const t = seg(u, 0.40, 0.62);
  if (t <= 0.01) return;
  const pieces: Array<[number, number, number, number, string]> = [
    [96, 183, 4, 2, OUT], [104, 187, 3, 2, MID], [88, 186, 2, 2, OUT],
    [64, 188, 4, 2, MID], [76, 184, 3, 1, OUT],
    [120, 189, 3, 1, OUT], [132, 187, 2, 2, OUT],
  ];
  pieces.forEach(([x, y, w, h, color], i) => {
    if (t < 0.2 + i * 0.05) return;
    const drop = Math.round((1 - seg(t, 0.2 + i * 0.05, 0.6 + i * 0.05)) * 12);
    layer.rect(x, y - drop, w, h, rgba(color));
  });
  if (t > 0.6) {
    // 螺丝
    layer.rect(110, 185, 4, 1, rgba(MID));
    layer.rect(112, 184, 1, 3, rgba(OUT));
    // 铜丝
    drawCopperEnd(layer, 100, 187, -1);
    drawCopperEnd(layer, 70, 188, 1);
    // 剥掉的绝缘皮
    layer.rect(142, 186, 3, 1, rgba(WIRE_GREEN));
    layer.rect(108, 188, 2, 1, rgba(WIRE_BLUE));
  }
}

export function renderWreck(u: number, facing: 1 | -1 = 1, recover = 0): Uint8ClampedArray {
  const t = clamp01(u);
  const r = clamp01(recover);
  const { body, mast, fork, wheel } = truckLayers();
  const out = new Layer();          // 车体本身（不参与被推走）
  const loose = new Layer();        // 散落件：恢复时会被新车整体推走

  const mastT = ease(seg(t, 0.04, 0.30));
  const forkT = ease(seg(t, 0.05, 0.24));
  const wheelT = ease(seg(t, 0.18, 0.34));
  const motorT = ease(seg(t, 0.30, 0.46));

  // 烟在最底层
  if (t > 0.20) drawSmoke(out, t, 1 - r);

  // 车身：后轮脱落后露出一块红色方形车架座
  const bodyCopy = clone(body);
  const sqW = 26;
  const sqH = 27;
  const sqX = HUB_X - 2;          // 左下角=轴头，车架向上向前长出来
  const sqY = HUB_Y - sqH;
  if (wheelT > 0.04) {
    // 轮子连轮辋一起没了。按参考图：拱口是一圈黑唇，唇内还有一窄条红色板厚 + 一道高光，
    // 拱内正面上还留着一块安装座（黑框 + 灰顶面 + 亮轴头）。
    const ARX = 17;
    const ARY = 12;
    const ACX = HUB_X + 3;
    const ANY = HUB_Y;
    const norm = (x: number, y: number): number => {
      const dx = (x - ACX) / ARX;
      const dy = (y - ANY) / ARY;
      return Math.sqrt(dx * dx + dy * dy);
    };
    eraseEllipse(bodyCopy, ACX, ANY, ARX, ARY);
    // 拱唇内侧：板厚那一窄条红 + 内沿高光
    for (let y = ANY - ARY; y <= ANY + 2; y += 1) {   // 只做上半圈，下面留开口
      for (let x = ACX - ARX; x <= ACX + ARX; x += 1) {
        const d = norm(x, y);
        if (d > 0.845 && d <= 1.0) bodyCopy.set(x, y, rgba(BODY_RED));
        else if (d > 0.775 && d <= 0.845) bodyCopy.set(x, y, rgba(OUT));
      }
    }
    // 拱唇：黑边压在最外圈
    for (let y = ANY - ARY - 1; y <= ANY + 2; y += 1) {
      for (let x = ACX - ARX - 1; x <= ACX + ARX + 1; x += 1) {
        const d = norm(x, y);
        if (d <= 1.0 || d > 1.115) continue;
        if (x < 0 || y < 0 || x >= bodyCopy.w || y >= bodyCopy.h) continue;
        if (bodyCopy.data[(y * bodyCopy.w + x) * 4 + 3] === 0) continue;
        bodyCopy.set(x, y, rgba(OUT));
      }
    }
    // 轮腔下方到地面的离地间隙清空（连带把拱唇底部断口打开）
    for (let dy = CHASSIS_DY + 1; dy <= HUB_R + 3; dy += 1) {
      const half = Math.round(ARX * Math.sqrt(Math.max(0, 1 - (dy / ARY) * (dy / ARY)))) + 3;
      for (let x = ACX - half; x <= ACX + half; x += 1) {
        const offset = (Math.round(ANY + dy) * bodyCopy.w + x) * 4 + 3;
        if (offset >= 0 && offset < bodyCopy.data.length) bodyCopy.data[offset] = 0;
      }
    }
    // 拱内正面还挂着的一块安装座：黑框、上半灰面、下半压黑、右侧一段轴头
    const bx = ACX + ARX - 15;
    const by = ANY + 1;
    bodyCopy.rect(bx - 1, by, 1, 12, rgba(BODY_RED));        // 左侧一点红边
    bodyCopy.rect(bx, by + 11, 9, 1, rgba(BODY_RED));        // 底边一点红边
    bodyCopy.rect(bx, by, 9, 12, rgba(OUT));
    bodyCopy.rect(bx + 1, by + 1, 7, 4, rgba(MID));          // 灰面
    bodyCopy.rect(bx + 1, by + 1, 7, 1, rgba(LIGHT));
    bodyCopy.rect(bx + 1, by + 5, 7, 6, rgba(OUT));          // 下半截压黑
    bodyCopy.rect(bx + 7, by + 6, 5, 4, rgba(MID));          // 轴头往右伸
    bodyCopy.rect(bx + 7, by + 6, 5, 1, rgba(LIGHT));
    bodyCopy.rect(bx + 11, by + 6, 1, 4, rgba(OUT));
    // 拱口上沿靠车尾那一侧还留着一小块金属
    bodyCopy.rect(ACX - ARX + 1, ANY - ARY + 4, 4, 4, rgba(OUT));
    bodyCopy.rect(ACX - ARX + 2, ANY - ARY + 5, 2, 2, rgba(MID));
  }
  blit(out, bodyCopy);
  blit(out, wheel);        // 前轮还在车上

  // 货叉架：整件被甩脱，落到车前更靠观众的一层
  const stage2 = new Layer();
  blit(stage2, fork, 1, 0, 0, 1, 4 * forkT, 11 * forkT);
  const forkLayer = new Layer();
  blit(forkLayer, stage2, ...rotateAbout(5 * forkT, FORK_HEEL_X + 4, FORK_HEEL_Y + 11));

  // 门架：断根后整根向外倒 94°，躺到地上
  const mastLayer = new Layer();
  blit(mastLayer, mast, ...rotateAbout(94 * mastT, MAST_PIVOT_X, MAST_PIVOT_Y));
  blit(loose, mastLayer);
  blit(loose, forkLayer);  // 货叉压在门架前侧，读作单独的一件

  // 甩出去的轮胎：从轮毂往左滚，落地后躺平（有胎侧厚度）
  if (wheelT > 0.04) {
    const cx = Math.round(lerp(HUB_X, 17, wheelT));
    const cy = Math.round(lerp(HUB_Y - 6, 172, wheelT));
    const rx = Math.round(lerp(18, 16, wheelT));
    const ry = Math.round(lerp(15, 11, wheelT));
    drawLooseTire(loose, cx, cy, rx, ry);
  }

  // 电机：从车身下往右前滑出
  if (motorT > 0.02) {
    const a = Math.round(255 * clamp01(motorT * 2));
    const mx = Math.round(lerp(92, 104, motorT));
    const my = Math.round(lerp(178, 174, motorT));
    drawMotor(loose, mx, my, a);
    drawWire(loose, [[mx + 2, my - 1], [mx + 8, my - 4], [TRUCK_X + 78, 175], [TRUCK_X + 76, 171]], WIRE_RED, 2);
    drawWire(loose, [[mx + 1, my + 2], [mx + 9, my + 3], [TRUCK_X + 72, 177]], WIRE_BLUE, 2);
    if (motorT > 0.55) {
      drawWire(loose, [[mx + 20, my + 11], [mx + 25, my + 15], [mx + 27, 184]], WIRE_GREEN, 2);
      drawCopperEnd(loose, mx + 27, 186, 1);
    }
  }

  drawGroundDebris(loose, t);

  // 恢复：新车从左边开进来，把整台残骸（车身+散件）一路推到右边出画，然后占住车位
  const wreckScene = new Layer();
  blit(wreckScene, out);
  blit(wreckScene, loose);
  const sweep = Math.round(ease(r) * 300);
  const final = new Layer();
  blit(final, wreckScene, 1, 0, 0, 1, sweep, 0);

  if (r > 0.001) {
    const dx = Math.round(lerp(-300, 0, ease(r)));
    blit(final, body, 1, 0, 0, 1, dx, 0);     // 一整台崭新的车
    blit(final, wheel, 1, 0, 0, 1, dx, 0);
    blit(final, mast, 1, 0, 0, 1, dx, 0);
    blit(final, fork, 1, 0, 0, 1, dx, 0);
  }

  return (facing === -1 ? mirror(final) : final).data;
}

export const WRECK_FRAMES = 16;
