/**
 * 叉车互动骨架（纯逻辑，无 DOM）：
 *  - 货叉高度 / 门架屏幕倾角 / 叉尖指向鼠标
 *  - 鼠标越过桌宠：门架后倾 5° 并调转朝向
 *  - 左右键按朝向镜像地加减倾角，到极限回弹
 *  - 滚轮升降货叉
 *  - 快速绕圈 5 圈：门架脱落、现场一团乱，随后快速恢复
 *  - 键盘敲击落字、空格起跳、回车切换货物材质
 */
import { defaultPose, type Material, type Pose } from './forklift-art';

export const MAX_TILT = 13;
export const FLIP_TILT = 10;   // 后倾到这个角度就掉头
export const TILT_LIMIT = 8;          // 门架屏幕倾角上限（度）
export const TURN_TILT = -5;          // 调头瞬间的后倾（相对屏幕，向货叉反方向）
export const CLICK_STEP = 3.2;        // 单次左右键倾角步长
export const WHEEL_STEP = 0.055;      // 滚轮每格货叉行程
export const ROLL_TURNS = 5;          // 绕圈触发圈数
export const ROLL_WINDOW_MS = 12000;  // 绕圈统计窗口（中途停手 0.7s 就清零）
export const CRASH_MS = 2600;         // 解体重组总时长
export const IDLE_CHARGE_MS = 30000;  // 静止多久开始充电
export const CHARGE_MS = 9000;        // 充电动画时长
export const MAX_CARGO = 4;
export const MATERIALS: Material[] = ['brick', 'water', 'wood', 'steel', 'glass'];

export interface PointerSample {
  x: number;       // 桌宠画布内的归一化坐标，0..1（允许越界）
  y: number;
  inside: boolean;
  now: number;
}

export interface CargoItem {
  material: Material;
  glyph?: string;
}

type Phase = 'idle' | 'crash';

export class ForkliftRig {
  fork = 0.18;
  screenTilt = 0;
  aim = 0;
  facing: 1 | -1 = 1;
  cargo: CargoItem[] = [];
  material: Material = 'brick';

  private forkTarget = 0.18;
  private tiltTarget = 0;
  private trackingTilt = 0;
  private visualTilt = 0;     // 鼠标横向追踪出的倾角
  private aimTarget = 0;
  private tiltOffset = 0;          // 左右键累积的倾角偏置，会缓慢回到 0
  private bounce = 0;              // 极限回弹（0..1）
  private bounceDir = 0;
  private jump = 0;                // 空格跳跃（0..1）
  private drop = 0;                // 当前货物的下落进度（0..1，1 表示已落框）
  private dropActive = false;
  private shake = 0;
  private horn = 0;
  private spark = 0;
  private dust = 0;
  private beacon = 0;
  private cable = 0;
  private shine = 0;
  private phase: Phase = 'idle';
  private crashStartedAt = 0;
  private mastFall = 0;
  private spilled = false;
  private crashCargo: CargoItem[] = [];
  private lastPointer: PointerSample | undefined;
  private rollAngle = 0;
  private rollStartedAt = 0;
  private rollTurns = 0;
  private lastMoveAt = 0;
  private lastFacingFlipAt = -Infinity;
  private crashT = 0;
  private wreck = 0;
  private recover = 0;
  private charging = 0;
  private chargeStartedAt = 0;
  private lastActiveAt = Date.now();

  /** 大写锁：开着时料箱换成荧光黄（硬件状态，不参与物理） */
  capsLock = false;

  /** 供外部（状态机 / 提示）读取的瞬时事件 */
  onCrash: (() => void) | undefined;

  resetCargo(items: CargoItem[]): void {
    this.cargo = items.slice(-MAX_CARGO);
  }

  applyPointer(sample: PointerSample): void {
    const previous = this.lastPointer;
    this.lastPointer = sample;

    // 上下只管升降，绝不参与倾斜（鼠标不动时门架必须纹丝不动）
    const ny = clamp01((sample.y - 0.08) / 0.8);
    this.forkTarget = clamp01(1 - ny);

    // 门架顶端跟随鼠标的横向位置：桌宠中线为直立，鼠标一直到屏幕边缘才走到倾角极限，
    // 这样离开桌宠窗口后角度还能继续跟手，不会“出窗即满倾”。
    // 这个角度是“屏幕上看到的倾角”，和车身朝向无关，所以鼠标停住就不动。
    const rawTilt = clamp((sample.x - 0.5) * 2 * MAX_TILT, -MAX_TILT, MAX_TILT);
    this.visualTilt = rawTilt;

    // 后倾到 10° 就是“叉尖已经甩到身后了”，这时候掉头：
    // 掉头后同一个视觉角度在新朝向里就变成前倾，继续往同侧移动会继续前倾。
    if (this.phase === 'idle' && this.rollTurns < 1.5 && sample.now - this.lastFacingFlipAt > 600) {
      if (this.facing === 1 && rawTilt <= -FLIP_TILT) {
        this.facing = -1;
        this.lastFacingFlipAt = sample.now;
        this.tiltOffset = 0;
        this.screenTilt = -this.screenTilt;   // 掉的瞬间视觉角度保持连续，别甩一下
      } else if (this.facing === -1 && rawTilt >= FLIP_TILT) {
        this.facing = 1;
        this.lastFacingFlipAt = sample.now;
        this.tiltOffset = 0;
        this.screenTilt = -this.screenTilt;
      }
    }

    // 车身坐标下的倾角：正的 = 朝货叉方向前倾
    this.trackingTilt = clamp(rawTilt * this.facing + this.tiltOffset, -MAX_TILT, MAX_TILT);
    this.tiltTarget = this.trackingTilt;

    // 视角转换后不再单独俯仰货叉：门架带着走
    this.aimTarget = 0;
    this.lastActiveAt = sample.now;
    if (this.charging > 0) this.stopCharging();

    this.detectRoll(previous, sample);
  }

  /** 左右键：货叉朝右时左键后倾、右键前倾；朝左时相反（等价于“左键永远向屏幕左倒”） */
  private touch(): void { this.lastActiveAt = Date.now(); if (this.charging > 0) this.stopCharging(); }

  click(button: 'left' | 'right'): 'ok' | 'limit' {
    this.touch();
    const step = button === 'left' ? -CLICK_STEP : CLICK_STEP;
    const current = clamp(this.trackingTilt + this.tiltOffset, -TILT_LIMIT, TILT_LIMIT);
    const next = clamp(this.trackingTilt + this.tiltOffset + step, -TILT_LIMIT, TILT_LIMIT);
    const atLimit = Math.abs(next - current) < 0.2;
    if (atLimit) {
      this.kickBounce(step > 0 ? 1 : -1);
    } else {
      this.tiltOffset += step;
    }
    this.tiltTarget = next;
    return atLimit ? 'limit' : 'ok';
  }

  wheel(direction: 'up' | 'down'): 'ok' | 'limit' {
    this.touch();
    const step = direction === 'up' ? WHEEL_STEP : -WHEEL_STEP;
    const next = clamp(this.forkTarget + step, 0, 1);
    const atLimit = next === this.forkTarget;
    this.forkTarget = next;
    if (atLimit) this.kickBounce(step > 0 ? 1 : -1);
    return atLimit ? 'limit' : 'ok';
  }

  /** 键盘敲字：一块带字的货落进料框 */
  typeChar(char: string): void {
    this.touch();
    this.pushCargo({ material: this.material, glyph: char });
    this.spark = Math.max(this.spark, 0.45);
    this.beacon = Math.max(this.beacon, 0.35);
  }

  /** 空格：整车连料框一起弹跳 */
  /** 听系统大写锁：只影响料箱配色，别的什么都不动 */
  setCapsLock(on: boolean): void {
    this.capsLock = Boolean(on);
  }

  space(): void {
    this.touch();
    this.jump = 1;
    this.shake = 0.55;
  }

  /** 回车：随机切换货物材质（砖块 -> 水滴 -> 木桩 -> 钢板 -> 玻璃）。
   *  之前只改“下一箱”的材质，料框里已有的货不变，真机上按回车看着像没反应；
   *  这里连已经在框里的货一起换，框里空着就补一箱，保证肉眼立刻能看到变化。 */
  enter(): Material {
    this.touch();
    const others = MATERIALS.filter((material) => material !== this.material);
    this.material = others[Math.floor(Math.random() * others.length)] ?? 'brick';
    if (this.cargo.length === 0) {
      this.pushCargo({ material: this.material });
    } else {
      for (const item of this.cargo) item.material = this.material;
    }
    this.beacon = 1;
    this.shine = 1;
    return this.material;
  }

  private pushCargo(item: CargoItem): void {
    this.cargo.push(item);
    if (this.cargo.length > MAX_CARGO) this.cargo.splice(0, this.cargo.length - MAX_CARGO);
    this.drop = 0;
    this.dropActive = true;
  }

  private kickBounce(direction: number): void {
    this.bounce = 1;
    this.bounceDir = direction;
    this.dust = Math.max(this.dust, 0.35);
  }

  private detectRoll(previous: PointerSample | undefined, sample: PointerSample): void {
    if (!previous) return;
    const dx = sample.x - 0.5;
    const dy = sample.y - 0.5;
    const prevDx = previous.x - 0.5;
    const prevDy = previous.y - 0.5;
    const radius = Math.hypot(dx, dy);
    const prevRadius = Math.hypot(prevDx, prevDy);
    if (radius < 0.14 || prevRadius < 0.14) {
      this.rollTurns = 0;
      this.rollAngle = 0;
      return;
    }
    if (sample.now - this.lastMoveAt > 700) {
      this.rollTurns = 0;
      this.rollAngle = 0;
      this.rollStartedAt = sample.now;
    }
    this.lastMoveAt = sample.now;

    let delta = Math.atan2(dy, dx) - Math.atan2(prevDy, prevDx);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    // 采样可能跟不上手速（一帧最多跨半圈），因此除“正对面歧义”外都按实际角度累加
    if (Math.abs(delta) > 3.05) return;
    if (Math.abs(delta) < 0.01) return;        // 采样抖动，不计入
    this.rollAngle += delta;
    this.rollTurns = Math.abs(this.rollAngle) / (Math.PI * 2);
    if (this.rollTurns >= ROLL_TURNS && sample.now - this.rollStartedAt >= 400 && this.phase === 'idle') {
      this.startCrash(sample.now);
      this.rollTurns = 0;
      this.rollAngle = 0;
    }
    if (sample.now - this.rollStartedAt > ROLL_WINDOW_MS) {
      this.rollTurns = 0;
      this.rollAngle = 0;
      this.rollStartedAt = sample.now;
    }
  }

  startCrash(now: number): void {
    if (this.phase === 'crash') return;
    this.phase = 'crash';
    this.crashStartedAt = now;
    this.crashCargo = this.cargo.slice();
    this.spark = 1;
    this.dust = 1;
    this.beacon = 1;
    this.shake = 1;
    this.onCrash?.();
  }

  get rolling(): number { return this.rollTurns; }
  get crashing(): boolean { return this.phase === 'crash'; }

  update(dtMs: number, now: number): void {
    const dt = Math.min(64, Math.max(0, dtMs)) / 1000;

    // 左右键偏置缓慢回中，让鼠标重新接管倾斜
    this.tiltOffset *= Math.max(0, 1 - dt * 0.22);

    const ease = 1 - Math.exp(-dt * 9);
    this.fork += (this.forkTarget - this.fork) * ease;
    this.screenTilt += (this.tiltTarget - this.screenTilt) * (1 - Math.exp(-dt * 7));
    this.aim += (this.aimTarget - this.aim) * (1 - Math.exp(-dt * 10));

    // 静止到点就开始充电：门架回中、货叉落地、接上充电线
    if (this.phase === 'idle') {
      if (this.charging <= 0) {
        if (now - this.lastActiveAt >= IDLE_CHARGE_MS) this.startCharging(now);
      } else {
        // 只在开头做 0.9 秒的接入渐变，之后一直保持充电，直到鼠标/键盘打断
        this.charging = clamp01((now - this.chargeStartedAt) / 900);
        this.forkTarget = 0;
        this.tiltTarget = 0;
        this.tiltOffset = 0;
      }
    }

    this.bounce = Math.max(0, this.bounce - dt * 3.4);
    this.jump = Math.max(0, this.jump - dt * 2.15);
    this.shake = Math.max(0, this.shake - dt * 2.2);
    this.horn = Math.max(0, this.horn - dt * 2);
    this.dust = Math.max(0, this.dust - dt * 2.6);
    this.cable *= Math.max(0, 1 - dt * 2);
    this.shine *= Math.max(0, 1 - dt * 2);
    if (this.phase === 'idle') {
      this.spark = Math.max(0, this.spark - dt * 3);
      this.beacon = Math.max(0, this.beacon - dt * 0.9);
    }

    // 货物下落
    if (this.dropActive) {
      this.drop = Math.min(1, this.drop + dt * 3.4);
      if (this.drop >= 1) {
        this.drop = 0;
        this.dropActive = false;
        this.shake = Math.max(this.shake, 0.5);
      }
    }

    // 门架脱落 -> 很快装回去
    if (this.phase === 'crash') {
      const elapsed = now - this.crashStartedAt;
      const t = clamp01(elapsed / CRASH_MS);
      this.crashT = t;
      this.mastFall = t < 0.26 ? ease01(t / 0.26) : t < 0.44 ? 1 : 1 - ease01((t - 0.44) / 0.46);
      this.spilled = t > 0.3;
      this.spark = t < 0.5 ? 1 : Math.max(0, 1 - (t - 0.5) * 3);
      this.dust = Math.max(0, 1 - t * 0.8);
      this.shake = Math.max(0, 0.8 - t * 0.8);
      // 散架进度：前 26% 拆完，停住看一会儿
      this.wreck = t < 0.26 ? ease01(t / 0.26) : 1;
      // 恢复：不倒放，直接一台新车从左边开进来把残骸推走
      this.recover = t > 0.72 ? ease01((t - 0.72) / 0.28) : 0;   // 残骸多停 2 帧再顶替
      if (t >= 1) {
        this.phase = 'idle';
        this.crashT = 0;
        this.wreck = 0;
        this.recover = 0;
        this.mastFall = 0;
        this.spilled = false;
        this.cargo = this.crashCargo.slice(-MAX_CARGO);
        this.spark = 0.2;
        this.beacon = 0.6;
      }
    } else {
      this.mastFall = 0;
    }
  }

  private startCharging(now: number): void {
    this.charging = 0.001;
    this.chargeStartedAt = now;
    this.beacon = Math.max(this.beacon, 0.5);
  }

  private stopCharging(): void {
    this.charging = 0;
    this.lastActiveAt = Date.now();
  }

  get isCharging(): boolean { return this.charging > 0; }

  /** 状态机给的“表情层”：让各个状态真的看得出区别 */
  applyStateOverlay(stateId: string, elapsedMs: number): void {
    switch (stateId) {
      case 'blink':
        this.beacon = Math.max(this.beacon, Math.abs(Math.sin(elapsedMs / 90)) * 0.8);
        break;
      case 'tap':
        this.shake = Math.max(this.shake, 0.6);
        break;
      case 'notify':
        this.horn = Math.max(this.horn, 0.7);
        this.beacon = Math.max(this.beacon, 0.9);
        break;
      case 'edge':
        this.dust = Math.max(this.dust, 0.45);
        break;
      case 'typing':
        this.spark = Math.max(this.spark, 0.5);
        break;
      case 'tune':
        this.spark = Math.max(this.spark, 0.6);
        break;
      case 'charge':
        this.cable = Math.max(this.cable, 0.6);
        this.shine = Math.max(this.shine, 0.4);
        break;
      default:
        break;
    }
  }

  pose(): Pose {
    const base = defaultPose();
    const jumpLift = Math.sin(this.jump * Math.PI) * 9.5;
    const jumpWobble = Math.sin(this.jump * Math.PI * 3) * 1.6 * this.jump;
    const bounceTilt = Math.sin(this.bounce * Math.PI) * 2.4 * this.bounceDir;
    return {
      ...base,
      fork: this.fork,
      // 两种朝向都用同一个公式：屏幕倾角取反成车体倾角，货叉朝左时整幅画再镜像回去
      tilt: -this.screenTilt - bounceTilt - jumpWobble,
      // 货叉不再单独俯仰：倾角统一由门架带着走
      aim: 0,
      facing: this.facing,
      bob: -jumpLift,
      squash: Math.max(0, this.jump * 0.95 - 0.12),
      beacon: this.beacon,
      cargo: {
        // 门架脱落的瞬间货全撒了，装回来之后再出现
        items: this.spilled ? [] : this.cargo.map((item) => item.material),
        glyphs: this.spilled ? [] : this.cargo.map((item) => item.glyph),
        drop: this.dropActive && !this.spilled ? this.drop : 0,
        visible: true,
        shake: this.shake,
      },
      capsLock: this.capsLock,
      mastFall: this.mastFall,
      crashT: this.crashT,
      wreck: this.wreck,
      recover: this.recover,
      charging: this.charging,
      horn: this.horn,
      spark: this.spark,
      dust: this.dust,
      cable: this.cable,
      shine: this.shine,
      wink: 1,
    };
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function ease01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}
