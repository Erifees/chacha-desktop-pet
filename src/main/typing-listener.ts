import type { TypingStatus } from '../shared/contracts';

export type KeyKind = 'char' | 'space' | 'enter';
export type TypingHandler = (kind: KeyKind, char?: string) => void;

const IS_MAC = process.platform === 'darwin';

/** 键码 -> 字符（US 布局）。只用于给掉落的文字砖上字，不落盘、不记录。
 *
 *  libuiohook 在 macOS 上并不上报 kVK 虚拟键码，而是先过 keycode_to_scancode() 换成
 *  它自己那套 VC_* 码：空格 = 57、回车 = 28、N = 49、X = 45、A = 30，跟 Linux 完全一致。
 *  早前按 kVK 建表，于是 N(49) 撞上了“空格 = 49”，按 N 变成跳跃；真正的空格(57) 没人认领；
 *  回车(28) 被当成数字键 8。这里统一用 VC 表，两个平台一套。 */
const CODE_TO_CHAR: Record<number, string> = {
  2: '1', 3: '2', 4: '3', 5: '4', 6: '5', 7: '6', 8: '7', 9: '8', 10: '9', 11: '0',
  12: '-', 13: '=', 16: 'q', 17: 'w', 18: 'e', 19: 'r', 20: 't', 21: 'y', 22: 'u', 23: 'i', 24: 'o', 25: 'p',
  26: '[', 27: ']', 30: 'a', 31: 's', 32: 'd', 33: 'f', 34: 'g', 35: 'h', 36: 'j', 37: 'k', 38: 'l',
  39: ';', 40: "'", 41: '`', 43: '\\', 44: 'z', 45: 'x', 46: 'c', 47: 'v', 48: 'b', 49: 'n', 50: 'm',
  51: ',', 52: '.', 53: '/', 55: '*', 78: '+', 74: '-', 83: '.',
};

const SPACE_KEYCODES = new Set([57]);          // VC_SPACE
const ENTER_KEYCODES = new Set([28, 3612]);    // VC_ENTER / 小键盘 Enter

export interface ResolvedKey {
  kind: KeyKind;
  char?: string;
}

/**
 * 单个按键事件 -> 动作。
 * uiohook 的 keycode 是 VC_* 码（空格 57 / 回车 28 / N 49），先认空格回车，再认字符表。
 * keychar 只作为兜底（多数平台会给 CHAR_UNDEFINED = 0xFFFF）。
 */
export function resolveKey(event: { keycode: number; keychar?: number; shiftKey?: boolean }): ResolvedKey | undefined {
  const kc = event.keychar ?? 0;
  if (SPACE_KEYCODES.has(event.keycode) || kc === 32) return { kind: 'space' };
  if (ENTER_KEYCODES.has(event.keycode) || kc === 13) return { kind: 'enter' };
  if (kc > 32 && kc < 127) return { kind: 'char', char: String.fromCharCode(kc) };
  const char = CODE_TO_CHAR[event.keycode];
  if (char) return { kind: 'char', char: event.shiftKey ? char.toUpperCase() : char };
  return undefined;
}

interface UiohookKeyboardEvent {
  keycode: number;
  keychar?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

interface UiohookMouseEvent {
  x: number;
  y: number;
  button?: number;
  rotation?: number;
  direction?: number;
}

export interface MouseAction {
  kind: 'click' | 'wheel';
  x: number;
  y: number;
  button?: 'left' | 'right';
  direction?: 'up' | 'down';
}

export type MouseHandler = (action: MouseAction) => void;
export type CapsLockHandler = (on: boolean) => void;

/** VC_CapsLock：大写锁自己的键码，按下即切换，需要单独记账 */
const CAPS_LOCK_KEYCODE = 58;

interface UiohookModule {
  uIOhook: {
    on(event: 'keydown', listener: (event: UiohookKeyboardEvent) => void): void;
    on(event: 'mousedown', listener: (event: UiohookMouseEvent) => void): void;
    on(event: 'wheel', listener: (event: UiohookMouseEvent) => void): void;
    off?(event: 'keydown', listener: (event: UiohookKeyboardEvent) => void): void;
    off?(event: 'mousedown', listener: (event: UiohookMouseEvent) => void): void;
    off?(event: 'wheel', listener: (event: UiohookMouseEvent) => void): void;
    start(): void;
    stop(): void;
  };
}

let accessibilityPrompted = false;

/** libuiohook 的鼠标键号：1 左、2 右、3 中 */
const MOUSE_BUTTONS: Record<number, 'left' | 'right' | undefined> = { 1: 'left', 2: 'right' };

/** macOS 辅助功能授权：没授权时钩子能 start 但收不到任何事件，所以先探一次并弹系统提示（只弹一次）。 */
function hasAccessibilityPermission(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    const electron = require('electron') as typeof import('electron');
    const prefs = electron?.systemPreferences;
    if (!prefs?.isTrustedAccessibilityClient) return true;   // 非 Electron 环境（单测）不拦
    if (prefs.isTrustedAccessibilityClient(false)) return true;
    if (!accessibilityPrompted) {
      accessibilityPrompted = true;
      prefs.isTrustedAccessibilityClient(true);              // 触发系统授权弹窗（只弹一次）
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * 全局敲键监听（opt-in）。原生库不可用、无图形会话、系统未授权时 fail closed，
 * 只返回 not-available；渲染层仍可用窗口内原生 keydown 兜底。
 */
export class TypingListener {
  private running = false;
  private provider: UiohookModule['uIOhook'] | undefined;
  private lastEmitAt = 0;
  /** uiohook 的事件里没有 capsLock 位，只能靠 CapsLock 键的按下次数自己记账 */
  private capsLock = false;
  /** CapsLock 去抖：同一次物理按键在个别键盘/驱动上会连发，重复翻转会让灯色跟真实状态相反 */
  private lastCapsAt = 0;
  /** uIOhook 是模块级单例，事件监听必须自己记住并摘掉：否则每次 restart 都会再叠一套回调 */
  private keyHandler?: (event: UiohookKeyboardEvent) => void;
  private mouseHandler?: (event: UiohookMouseEvent) => void;
  private wheelHandler?: (event: UiohookMouseEvent) => void;

  /** onMouse 存在时即使关了“打字反应”也会装钩子：鼠标点击/滚轮是桌宠的必备交互。 */
  start(enabled: boolean, handler: TypingHandler, onMouse?: MouseHandler, onCapsLock?: CapsLockHandler): TypingStatus {
    this.stop();
    if (!enabled && !onMouse) return { enabled: false, reason: 'disabled-by-settings' };
    // 只在 Electron 运行时里装全局钩子：纯 Node（单测）里 uiohook 会直接 abort
    if (!process.versions.electron) return { enabled: false, reason: 'not-available' };
    // 没有图形会话（CI / 无头环境）时别去碰原生钩子，直接降级
    if (process.platform === 'linux' && !process.env.DISPLAY) {
      return { enabled: false, reason: 'not-available' };
    }
    // macOS / Windows 的全局钩子需要系统授权：没授权时钩子能启动但收不到事件，
    // 这里先显式问一次，用户同意后系统会把 Electron 加进“辅助功能”列表。
    if (IS_MAC && !hasAccessibilityPermission()) {
      return { enabled: false, reason: 'needs-accessibility' };
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
      const module = require('uiohook-napi') as UiohookModule;
      const provider = module.uIOhook;
      // 同一个 provider 上可能还挂着上一轮的回调（restart / 改设置都会重新 start），先摘干净
      this.detach(provider);
      if (enabled || onMouse) {
        this.keyHandler = (event) => {
          if (event.keycode === CAPS_LOCK_KEYCODE) {
            const now = Date.now();
            if (now - this.lastCapsAt < 120) return;      // 同一次按键的重复上报，别再翻转
            this.lastCapsAt = now;
            this.capsLock = !this.capsLock;
            onCapsLock?.(this.capsLock);
            return;
          }
          if (!enabled) return;
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          const now = Date.now();
          if (now - this.lastEmitAt < 24) return;
          this.lastEmitAt = now;
          const resolved = resolveKey(event);
          if (!resolved) return;
          handler(resolved.kind, resolved.char);
        };
        provider.on('keydown', this.keyHandler);
      }
      if (onMouse) {
        this.mouseHandler = (event) => {
          const button = event.button === undefined ? undefined : (MOUSE_BUTTONS[event.button] ?? undefined);
          if (!button) return;
          onMouse({ kind: 'click', button, x: event.x, y: event.y });
        };
        provider.on('mousedown', this.mouseHandler);
        this.wheelHandler = (event) => {
          if (event.direction !== undefined && event.direction !== 3) return;   // 只要竖直滚动
          const rotation = event.rotation ?? 0;
          if (rotation === 0) return;
          onMouse({ kind: 'wheel', direction: rotation > 0 ? 'up' : 'down', x: event.x, y: event.y });
        };
        provider.on('wheel', this.wheelHandler);
      }
      provider.start();
      this.provider = provider;
      this.running = true;
      return { enabled, reason: enabled ? 'active' : 'disabled-by-settings' };
    } catch {
      this.provider = undefined;
      this.running = false;
      return { enabled: false, reason: 'not-available' };
    }
  }

  stop(): void {
    if (this.provider) {
      try {
        this.provider.stop();
      } catch {
        /* 已经停了 */
      }
      this.detach(this.provider);
    }
    this.provider = undefined;
    this.running = false;
  }

  /** 把本实例挂在 uIOhook 单例上的回调摘掉，避免 restart 后同一按键被处理多遍 */
  private detach(provider: UiohookModule['uIOhook']): void {
    try {
      if (this.keyHandler) provider.off?.('keydown', this.keyHandler);
      if (this.mouseHandler) provider.off?.('mousedown', this.mouseHandler);
      if (this.wheelHandler) provider.off?.('wheel', this.wheelHandler);
    } catch {
      /* provider 已卸载时忽略 */
    }
    this.keyHandler = undefined;
    this.mouseHandler = undefined;
    this.wheelHandler = undefined;
  }

  get active(): boolean {
    return this.running;
  }
}
