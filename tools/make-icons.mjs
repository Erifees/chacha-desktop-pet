#!/usr/bin/env node
/**
 * 从 build/icon-source.png（充电姿态的原始像素渲染图）生成应用图标：
 *   build/icon.png / build/icon.icns / build/icon.ico
 *
 * 每个尺寸都单独渲染，描边因此始终是「显示尺寸下的 2px」：
 *   1024 → 16px，512 → 8px，256 → 4px，128 → 2px，64/32 → 1px
 * 这样 Dock（48–64）和文件列表（16–32）里轮廓都不会糊进背景。
 *
 * 用法：node tools/make-icons.mjs      （需要 macOS 的 iconutil 生成 icns）
 */
import sharp from 'sharp';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const SRC = 'build/icon-source.png';
const OUT = 'build';
const STROKE_RATIO = 2 / 128;   // 128px 显示时正好 2px

// 内容在画布上的布局（均由 1024 母版比例推得）
const LAYOUT = { cw: 870 / 1024, ch: 482 / 1024, cx: 520 / 1024, cy: 500 / 1024 };

const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
let n = 0, sx = 0, sy = 0, minx = 1e9, maxx = -1, miny = 1e9, maxy = -1;
for (let y = 0; y < info.height; y += 1) for (let x = 0; x < info.width; x += 1) {
  if (data[(y * info.width + x) * 4 + 3] > 32) {
    n += 1; sx += x; sy += y;
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
}
const bbox = { left: minx, top: miny, width: maxx - minx + 1, height: maxy - miny + 1 };
const cxRel = sx / n - minx, cyRel = sy / n - miny;

async function render(size) {
  const w = Math.round(size * LAYOUT.cw), h = Math.round(size * LAYOUT.ch);
  const left = Math.round(size * LAYOUT.cx - (cxRel / bbox.width) * w);
  const top = Math.round(size * LAYOUT.cy - (cyRel / bbox.height) * h);
  const r = Math.max(1, Math.round(size * STROKE_RATIO));
  const d = Math.max(1, Math.round(r * 0.72));
  const art = await sharp(SRC).extract(bbox).resize({ width: w, height: h, kernel: 'nearest' }).png().toBuffer();
  const raw = await sharp(art).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sil = Buffer.alloc(raw.data.length);
  for (let i = 0; i < raw.data.length; i += 4) {
    sil[i] = 255; sil[i + 1] = 255; sil[i + 2] = 255; sil[i + 3] = raw.data[i + 3];
  }
  const silPng = await sharp(sil, { raw: { width: raw.info.width, height: raw.info.height, channels: 4 } }).png().toBuffer();
  const halo = [[-r, 0], [r, 0], [0, -r], [0, r], [-d, -d], [d, -d], [-d, d], [d, d]]
    .map(([ox, oy]) => ({ input: silPng, left: left + ox, top: top + oy }));
  const flat = await sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([...halo, { input: art, left, top }])
    .raw().toBuffer({ resolveWithObject: true });
  return sharp(clearInnerHalo(flat.data, size), { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
}

/**
 * 只保留「外轮廓」上的白边：把被主体完全包围的透明空洞里的白边去掉，
 * 否则门架窗口、车体缝隙这些镂空会被填成白块。
 */
function clearInnerHalo(buf, size) {
  const px = buf.length / 4;
  const solid = new Uint8Array(px);
  for (let i = 0; i < px; i += 1) if (buf[i * 4 + 3] > 120 && !(buf[i * 4] > 250 && buf[i * 4 + 1] > 250 && buf[i * 4 + 2] > 250)) solid[i] = 1;
  const outside = new Uint8Array(px);
  const stack = [];
  const push = (i) => { if (!solid[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < size; x += 1) { push(x); push((size - 1) * size + x); }
  for (let y = 0; y < size; y += 1) { push(y * size); push(y * size + size - 1); }
  while (stack.length) {
    const i = stack.pop(); const x = i % size; const y = (i - x) / size;
    if (x > 0) push(i - 1);
    if (x < size - 1) push(i + 1);
    if (y > 0) push(i - size);
    if (y < size - 1) push(i + size);
  }
  const out = Buffer.from(buf);
  for (let i = 0; i < px; i += 1) if (!outside[i] && !solid[i]) out[i * 4 + 3] = 0;
  return out;
}

await fs.writeFile(`${OUT}/icon.png`, await render(1024));

await fs.rm(`${OUT}/icon.iconset`, { recursive: true, force: true });
await fs.mkdir(`${OUT}/icon.iconset`, { recursive: true });
const iconset = [
  [16, 'icon_16x16.png'], [32, 'icon_16x16@2x.png'],
  [32, 'icon_32x32.png'], [64, 'icon_32x32@2x.png'],
  [128, 'icon_128x128.png'], [256, 'icon_128x128@2x.png'],
  [256, 'icon_256x256.png'], [512, 'icon_256x256@2x.png'],
  [512, 'icon_512x512.png'], [1024, 'icon_512x512@2x.png'],
];
for (const [size, name] of iconset) {
  await fs.writeFile(`${OUT}/icon.iconset/${name}`, await render(size));
}
execFileSync('iconutil', ['-c', 'icns', `${OUT}/icon.iconset`, '-o', `${OUT}/icon.icns`]);

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = [];
for (const s of icoSizes) pngs.push(await render(s));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
let offset = 6 + 16 * pngs.length;
const entries = [];
for (let i = 0; i < pngs.length; i += 1) {
  const s = icoSizes[i];
  const e = Buffer.alloc(16);
  e.writeUInt8(s >= 256 ? 0 : s, 0); e.writeUInt8(s >= 256 ? 0 : s, 1);
  e.writeUInt8(0, 2); e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12);
  offset += pngs[i].length;
  entries.push(e);
}
await fs.writeFile(`${OUT}/icon.ico`, Buffer.concat([header, ...entries, ...pngs]));
console.log('icons ready:', icoSizes.join('/'), 'ico,', iconset.length, 'icns entries');
