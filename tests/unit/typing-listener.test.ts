import test from 'node:test';
import assert from 'node:assert/strict';
import { TypingListener, resolveKey } from '../../src/main/typing-listener';

test('typing listener reports disabled settings explicitly', () => {
  const listener = new TypingListener();
  assert.deepEqual(listener.start(false, () => {}), { enabled: false, reason: 'disabled-by-settings' });
  listener.stop();
});

test('typing listener never throws when the native provider is unavailable', () => {
  const listener = new TypingListener();
  const status = listener.start(true, () => {});
  // 有图形会话 + 原生库时可用；缺失时 fail closed，两种都必须诚实上报
  assert.equal(typeof status.enabled, 'boolean');
  if (status.enabled) assert.equal(status.reason, 'active');
  else assert.ok(['not-available', 'needs-accessibility'].includes(status.reason), status.reason);
  listener.stop();
  listener.stop();
});

// 真实键码来自 uiohook 的 VC_* 码：空格 57、回车 28、N 49、X 45、A 30
test('空格键（VC 57）判成 space，N（VC 49）只是落字', () => {
  assert.deepEqual(resolveKey({ keycode: 57 }), { kind: 'space' });
  assert.deepEqual(resolveKey({ keycode: 49 }), { kind: 'char', char: 'n' });
});

test('回车（VC 28）判成 enter，不会被当成数字键', () => {
  assert.deepEqual(resolveKey({ keycode: 28 }), { kind: 'enter' });
  assert.deepEqual(resolveKey({ keycode: 9 }), { kind: 'char', char: '8' });   // 真正的数字 8
});

test('字母键按 VC 表出字，shift 出大写', () => {
  assert.deepEqual(resolveKey({ keycode: 30 }), { kind: 'char', char: 'a' });
  assert.deepEqual(resolveKey({ keycode: 30, shiftKey: true }), { kind: 'char', char: 'A' });
  assert.deepEqual(resolveKey({ keycode: 45 }), { kind: 'char', char: 'x' });
});

test('keychar 缺失或为 CHAR_UNDEFINED 时不影响判定', () => {
  assert.deepEqual(resolveKey({ keycode: 57, keychar: 0xffff }), { kind: 'space' });
  assert.deepEqual(resolveKey({ keycode: 28, keychar: 0xffff }), { kind: 'enter' });
  assert.deepEqual(resolveKey({ keycode: 49, keychar: 0xffff }), { kind: 'char', char: 'n' });
});

// 回归：restart 时若只 stop 原生引擎、不摘回调，每改一次设置就多叠一套监听，
// CapsLock 一次按下会被翻转偶数次，货箱永远不变荧光黄（Windows 真机 2026-12-08 复现）。
test('stop 后再 start 不会把同一按键处理多遍（回调被摘除）', () => {
  type Fake = { on: (e: string, fn: unknown) => void; off: (e: string, fn: unknown) => void; start: () => void; stop: () => void };
  const events: string[] = [];
  const fake: Fake = {
    on: (e) => events.push(`on:${e}`),
    off: (e) => events.push(`off:${e}`),
    start: () => events.push('start'),
    stop: () => events.push('stop'),
  };
  const listener = new TypingListener() as unknown as {
    keyHandler?: unknown;
    mouseHandler?: unknown;
    wheelHandler?: unknown;
    detach: (p: Fake) => void;
  };
  listener.keyHandler = () => {};
  listener.mouseHandler = () => {};
  listener.wheelHandler = () => {};
  listener.detach(fake);
  assert.deepEqual(events.sort(), ['off:keydown', 'off:mousedown', 'off:wheel'].sort());
  assert.equal(listener.keyHandler, undefined);
  // 已经摘干净后再摘一次应静默（不抛错、不重复 off）
  listener.detach(fake);
  assert.equal(events.length, 3);
});
