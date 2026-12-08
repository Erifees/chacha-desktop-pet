import test from 'node:test';
import assert from 'node:assert/strict';
import { FLIP_TILT, ForkliftRig, MAX_TILT } from '../../src/renderer/pet/forklift-rig';

function sample(x: number, y: number, now: number) {
  return { x, y, inside: x > 0 && x < 1 && y > 0 && y < 1, now };
}

test('货叉朝右时左键后倾、右键前倾', () => {
  const rig = new ForkliftRig();
  rig.applyPointer(sample(0.72, 0.5, 0));
  const before = (rig as unknown as { tiltTarget: number }).tiltTarget;
  assert.equal(rig.click('left'), 'ok');
  assert.ok((rig as unknown as { tiltTarget: number }).tiltTarget < before, '左键让门架往后倒');
  assert.equal(rig.click('right'), 'ok');
  assert.ok((rig as unknown as { tiltTarget: number }).tiltTarget > before - 1e-6, '右键把倾角加回来');
});

test('朝向翻转后左右键语义跟着镜像', () => {
  const right = new ForkliftRig();
  const left = new ForkliftRig();
  right.applyPointer(sample(0.72, 0.5, 0));
  left.applyPointer(sample(0.05, 0.5, 0));      // 先靠后倾触发掉头
  left.applyPointer(sample(0.42, 0.5, 10));     // 再回到中段，避免贴到倾角极限
  assert.equal(right.facing, 1);
  assert.equal(left.facing, -1);

  const settle = (rig: ForkliftRig, from: number) => {
    let now = from;
    for (let tick = 0; tick < 60; tick += 1) {
      now += 16;
      rig.update(16, now);
    }
    // pose.tilt 是车体坐标（正 = 门架顶端朝车身左侧）；换成“屏幕上看到的方向”：
    // 朝右不镜像，取反；朝左整幅镜像，取正。正数 = 屏幕右侧。
    const pose = rig.pose();
    return pose.facing === 1 ? -pose.tilt : pose.tilt;
  };

  const rightBefore = settle(right, 0);
  const leftBefore = settle(left, 0);
  assert.equal(right.click('left'), 'ok');
  assert.equal(left.click('left'), 'ok');
  const rightAfter = settle(right, 2000);
  const leftAfter = settle(left, 2000);

  // 同一个“左键”永远把门架往屏幕左边推：朝右 = 后倾，朝左 = 前倾
  assert.ok(rightAfter < rightBefore, '朝右：左键让门架往后倒');
  assert.ok(leftAfter > leftBefore, '朝左：左键让门架往前趴');
});

test('鼠标只上下移动时门架倾角不变', () => {
  const rig = new ForkliftRig();
  let now = 0;
  rig.applyPointer(sample(0.62, 0.20, now));
  for (let i = 0; i < 40; i += 1) { now += 16; rig.update(16, now); }
  const first = rig.pose().tilt;
  for (let i = 0; i < 20; i += 1) {
    now += 32;
    rig.applyPointer(sample(0.62, 0.20 + i * 0.03, now));
    rig.update(16, now + 8);
  }
  assert.ok(Math.abs(rig.pose().tilt - first) < 0.05, '只有 y 变化时倾角必须锁死');
});

test('后倾超过 10 度触发掉头，掉头后同向继续变成前倾', () => {
  const rig = new ForkliftRig();
  rig.applyPointer(sample(0.9, 0.5, 0));
  assert.equal(rig.facing, 1);
  // 一直往左，越过掉头阈值（横向按整屏归一化，系数是 2 * MAX_TILT）
  rig.applyPointer(sample(0.5 - FLIP_TILT / (2 * MAX_TILT) - 0.02, 0.5, 800));
  assert.equal(rig.facing, -1, '后倾超过 10 度应该掉头');
  const afterFlip = (rig as unknown as { tiltTarget: number }).tiltTarget;
  assert.ok(afterFlip > 0, '掉头后同一个视觉角度变成车身前倾');
  // 继续往左，前倾继续变大
  rig.applyPointer(sample(0.02, 0.5, 1600));
  const deeper = (rig as unknown as { tiltTarget: number }).tiltTarget;
  assert.ok(deeper > afterFlip, '继续同向移动，前倾继续加大');
});

test('倾角到极限会回弹并且不再继续倾斜', () => {
  const rig = new ForkliftRig();
  rig.applyPointer(sample(1.4, 0.5, 0));
  let last = Number.NaN;
  let limited = false;
  for (let i = 0; i < 20; i += 1) {
    const result = rig.click('right');
    limited = limited || result === 'limit';
    last = (rig as unknown as { tiltTarget: number }).tiltTarget;
  }
  assert.equal(limited, true);
  assert.ok(last <= MAX_TILT + 1e-6);
});

test('滚轮升降货叉并在两端夹住', () => {
  const rig = new ForkliftRig();
  for (let i = 0; i < 40; i += 1) rig.wheel('up');
  assert.equal((rig as unknown as { forkTarget: number }).forkTarget, 1);
  assert.equal(rig.wheel('up'), 'limit');
  for (let i = 0; i < 60; i += 1) rig.wheel('down');
  assert.equal((rig as unknown as { forkTarget: number }).forkTarget, 0);
  assert.equal(rig.wheel('down'), 'limit');
});

test('快速绕桌宠 5 圈触发门架脱落，随后自动恢复', () => {
  const rig = new ForkliftRig();
  let now = 0;
  let crashes = 0;
  rig.onCrash = () => { crashes += 1; };
  for (let turn = 0; turn < 6; turn += 1) {
    for (let step = 0; step < 24; step += 1) {
      const angle = (turn * 24 + step) / 24 * Math.PI * 2;
      now += 42;
      rig.applyPointer(sample(0.5 + Math.cos(angle) * 0.28, 0.5 + Math.sin(angle) * 0.28, now));
    }
  }
  assert.equal(crashes, 1);
  assert.equal(rig.crashing, true);
  rig.update(64, now + 400);
  assert.ok(rig.pose().mastFall > 0.2, '门架应该已经甩出去');
  for (let tick = 0; tick < 40; tick += 1) {
    now += 64;
    rig.update(64, now);
  }
  assert.equal(rig.crashing, false);
  assert.equal(rig.pose().mastFall, 0);
});

test('敲字落字进料框、空格跳、回车换材质', () => {
  const rig = new ForkliftRig();
  rig.resetCargo([]);
  rig.typeChar('a');
  rig.typeChar('b');
  assert.deepEqual(rig.cargo.map((item) => item.glyph), ['a', 'b']);
  assert.equal(rig.cargo[1]?.material, 'brick');

  const before = rig.material;
  const after = rig.enter();
  assert.notEqual(after, before);
  assert.ok(['brick', 'water', 'wood', 'steel', 'glass'].includes(after));

  rig.space();
  assert.ok(rig.pose().bob < 0);
});

test('大写锁只换料箱配色，不动机架和货叉', () => {
  const rig = new ForkliftRig();
  rig.applyPointer(sample(0.6, 0.5, 0));
  for (let i = 0; i < 20; i += 1) rig.update(16, i * 16);
  const before = rig.pose();
  assert.equal(before.capsLock, false);
  rig.setCapsLock(true);
  const after = rig.pose();
  assert.equal(after.capsLock, true);
  assert.equal(after.tilt, before.tilt);
  assert.equal(after.fork, before.fork);
  rig.setCapsLock(false);
  assert.equal(rig.pose().capsLock, false);
});

// 回归：回车只改“下一箱”的材质时，料框里已有的货毫无变化，真机上按下去像没反应（2026-12-08 Windows 真机复现）
test('回车会把料框里已有的货一起换材质，空框时补一箱', () => {
  const rig = new ForkliftRig();
  rig.resetCargo([]);
  rig.typeChar('a');
  rig.typeChar('b');
  const before = rig.material;
  const after = rig.enter();
  assert.notEqual(after, before);
  assert.deepEqual(rig.cargo.map((item) => item.material), [after, after], '已有货物应一起换材质');

  const empty = new ForkliftRig();
  empty.resetCargo([]);
  assert.equal(empty.cargo.length, 0);
  const material = empty.enter();
  assert.equal(empty.cargo.length, 1, '空框按回车要能立刻看到新材质');
  assert.equal(empty.cargo[0]?.material, material);
});
