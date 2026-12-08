import spec from '../../../pet-spec.json';
import type { PetSpec, StateActivity } from '../../shared/contracts';
import { exceedsDragThreshold } from '../../main/drag';
import { PetStateMachine } from './state-machine';
import { ART_H, ART_W, renderPose } from './forklift-art';
import { renderWreck } from './wreck-art';
import { ForkliftRig } from './forklift-rig';
import './index.css';

const petSpec = spec as PetSpec;

const container = document.getElementById('pet-container') as HTMLDivElement;
const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement;
const context = canvas.getContext('2d', { alpha: true });
if (!context) throw new Error('Canvas 2D context is unavailable');
const ctx = context;
ctx.imageSmoothingEnabled = false;
canvas.width = ART_W;
canvas.height = ART_H;
const frameImage = ctx.createImageData(ART_W, ART_H);

// Chromium 会默认把内容当作可拖拽；桌宠只允许窗口拖拽。
container.addEventListener('dragstart', (event) => event.preventDefault());

// Webpack 在构建时递归收集当前 spec 对应的素材，不硬编码角色或动作名。
const assetMap = new Map<string, string>();
const assetContext = require.context('../../assets/pet', true, /\.png$/i);
for (const key of assetContext.keys()) {
  assetMap.set(key.replace(/^\.\//, ''), assetContext(key));
}
const expectedAssetNames = [...new Set([
  petSpec.character.coreAsset,
  ...petSpec.states.flatMap((state) => state.frames),
])];

const stateMachine = new PetStateMachine(petSpec.states, performance.now());
container.dataset.state = stateMachine.currentStateId();

const rig = new ForkliftRig();
// 开场料框里先装两块砖，之后敲键盘掉什么就装什么
rig.resetCargo([{ material: 'brick' }, { material: 'brick' }]);

let animationFrame: number | null = null;
let lastFrameAt = performance.now();
let blinkTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let stateStartedAt = performance.now();
let startedAt = performance.now();
let globalTyping = false;

function setState(stateId: string, durationMs?: number): void {
  if (!stateMachine.start(stateId, performance.now(), durationMs)) return;
  stateStartedAt = performance.now();
  container.dataset.state = stateId;
}

function draw(now: number): void {
  const elapsed = Math.min(64, now - lastFrameAt);
  lastFrameAt = now;
  rig.update(elapsed, now);

  const snapshot = stateMachine.tick(now);
  if (snapshot.stateChanged) container.dataset.state = snapshot.stateId;
  rig.applyStateOverlay(snapshot.stateId, now - stateStartedAt);

  const pose = rig.pose();
  const data = pose.wreck > 0.001 ? renderWreck(pose.wreck, pose.facing, pose.recover) : renderPose(pose);
  frameImage.data.set(data);
  ctx.putImageData(frameImage, 0, 0);

  animationFrame = requestAnimationFrame(draw);
}

function scheduleIdleEvents(): void {
  if (blinkTimer) clearTimeout(blinkTimer);
  if (idleTimer) clearTimeout(idleTimer);

  blinkTimer = setTimeout(() => {
    if (stateMachine.currentStateId() === 'idle') setState('blink');
    scheduleIdleEvents();
  }, 2200 + Math.random() * 3800);

  const idleMin = petSpec.motion.idleIntervalMs.min;
  const idleMax = petSpec.motion.idleIntervalMs.max;
  idleTimer = setTimeout(() => scheduleIdleEvents(), idleMin + Math.random() * (idleMax - idleMin));
}

// ---------- 指针：鼠标上下带货叉升降、左右带门架倾斜 ----------
// 横向和主进程口径一致：桌宠中线 = 0.5，光标到屏幕左右边缘才是 0 / 1，走满全量倾角
function pointerToSample(screenX: number, screenY: number, inside: boolean, now: number): void {
  const rect = container.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const areaW = window.screen.availWidth || rect.width;
  const areaLeft = (window.screen as Screen & { availLeft?: number }).availLeft ?? 0;
  const centerX = rect.left + rect.width / 2;
  const halfSpan = screenX >= centerX
    ? Math.max(1, areaLeft + areaW - centerX)
    : Math.max(1, centerX - areaLeft);
  rig.applyPointer({
    x: 0.5 + (screenX - centerX) / (2 * halfSpan),
    y: (screenY - rect.top) / rect.height,
    inside,
    now,
  });
}

// 只有主进程采样断流时，才用窗口内的本地事件兜底，避免两路数据互相抖动
let lastIpcPointerAt = -Infinity;
window.addEventListener('pointermove', (event) => {
  if (performance.now() - lastIpcPointerAt < 220) return;
  pointerToSample(event.screenX, event.screenY, true, performance.now());
});

// 主进程 30Hz 推全屏光标，鼠标不在窗口上时也继续跟踪（便于“越过桌宠调头”）
window.petAPI?.events.onPointer((sample) => {
  lastIpcPointerAt = performance.now();
  rig.applyPointer({ x: sample.x, y: sample.y, inside: sample.inside, now: performance.now() });
});

// ---------- 左右键：按朝向镜像地前后倾，到极限回弹 ----------
let isDragging = false;
let pointerStart = { x: 0, y: 0 };
let activePointerId: number | undefined;
let dragUpdatePending = false;
let suppressNextClick = false;
let dragBegin: Promise<void> | undefined;

// 左右键都是“压门架”：左键后倾、右键前倾（货叉朝左时语义镜像），到极限回弹。
// 桌宠身上不弹菜单 —— 菜单只挂在托盘图标的右键上。
// 同一个动作可能来自两条路：窗口内 DOM 事件 + 主进程转发来的全局钩子。
// 两条路都走这里，按“左/右”各自 120ms 去重，避免一次物理点击算两次。
const lastClickAt: Record<'left' | 'right', number> = { left: -Infinity, right: -Infinity };
function applyClick(button: 'left' | 'right'): void {
  const now = performance.now();
  if (now - lastClickAt[button] < 120) return;
  lastClickAt[button] = now;
  rig.click(button);
}

let lastWheelAt = -Infinity;
function applyWheel(direction: 'up' | 'down'): void {
  const now = performance.now();
  if (now - lastWheelAt < 45) return;
  lastWheelAt = now;
  rig.wheel(direction);
}

container.addEventListener('pointerdown', (event) => {
  if (event.button === 2) {
    // 拦掉浏览器默认右键菜单；真正的动作在抬键时按“前倾”处理
    event.preventDefault();
    return;
  }
  if (event.button !== 0 || activePointerId !== undefined) return;
  activePointerId = event.pointerId;
  pointerStart = { x: event.clientX, y: event.clientY };
  container.setPointerCapture(event.pointerId);
});

container.addEventListener('pointermove', (event) => {
  if (event.pointerId !== activePointerId) return;
  if (!isDragging && exceedsDragThreshold(pointerStart, { x: event.clientX, y: event.clientY })) {
    isDragging = true;
    dragBegin = window.petAPI?.window.beginDrag() ?? Promise.resolve();
  }
  if (!isDragging) return;
  if (dragUpdatePending) return;
  dragUpdatePending = true;
  requestAnimationFrame(() => {
    void (dragBegin ?? Promise.resolve())
      .then(() => window.petAPI?.window.updateDrag())
      .catch(() => {})
      .finally(() => { dragUpdatePending = false; });
  });
});

function finishPointer(event: PointerEvent): void {
  if (event.button === 2) {
    applyClick('right');
    return;
  }
  if (event.pointerId !== activePointerId) return;
  if (container.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId);
  activePointerId = undefined;
  const dragged = isDragging;
  isDragging = false;
  dragUpdatePending = false;
  if (dragged) {
    suppressNextClick = true;
    void (dragBegin ?? Promise.resolve())
      .then(() => window.petAPI?.window.endDrag())
      .catch(() => {});
  }
  dragBegin = undefined;
}

container.addEventListener('pointerup', (event) => {
  finishPointer(event);
  if (event.button !== 0 || suppressNextClick) {
    if (suppressNextClick) suppressNextClick = false;
    return;
  }
  applyClick('left');
});
container.addEventListener('pointercancel', finishPointer);

container.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});

// ---------- 滚轮：升降货叉 ----------
container.addEventListener('wheel', (event) => {
  event.preventDefault();
  applyWheel(event.deltaY < 0 ? 'up' : 'down');
}, { passive: false });

// ---------- 键盘：落字、空格跳、回车换材质 ----------
// 全局钩子和窗口内 keydown 可能同时送来一次按键，这里按“同一种输入 60ms 内只认一次”去重
let lastInputKey = '';
let lastInputAt = -Infinity;
function handleInput(kind: 'char' | 'space' | 'enter', char?: string): void {
  const now = performance.now();
  const key = `${kind}:${char ?? ''}`;
  if (key === lastInputKey && now - lastInputAt < 60) return;
  lastInputKey = key;
  lastInputAt = now;
  if (kind === 'space') {
    rig.space();
    setState('tap');
    return;
  }
  if (kind === 'enter') {
    rig.enter();
    return;
  }
  if (char) {
    rig.typeChar(char);
    setState('typing', 420);
  }
}

window.addEventListener('keydown', (event) => {
  // 窗口有焦点时顺手用原生修饰键状态校正一次大写锁（钩子那边是按键次数记账）
  rig.setCapsLock(event.getModifierState('CapsLock'));
  if (event.repeat) return;
  // 带 Ctrl/Alt/Win(Meta) 的组合键是系统或应用快捷键，桌宠不抢，
  // 避免 Ctrl+Space、Ctrl+Enter 这类组合误触发跳跃/换材质
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // 空格/回车永远是动作，不受“全局监听接管落字”的影响，保证任何情况下空格都能跳
  if (event.key === ' ' || event.code === 'Space') {
    event.preventDefault();
    handleInput('space');
    return;
  }
  if (event.key === 'Enter') {
    handleInput('enter');
    return;
  }
  if (globalTyping) return;   // 落字交给全局监听，避免重复
  if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
    handleInput('char', event.key);
  }
});

// 大写锁：开着的时候料箱变荧光黄，关掉恢复蓝色
window.petAPI?.events.onCapsLock((on) => rig.setCapsLock(on));

// 桌宠不在前台时，主进程用全局钩子把压在桌宠身上的点击/滚轮转过来
window.petAPI?.events.onPointerAction((action) => {
  if (action.kind === 'click' && action.button) applyClick(action.button);
  else if (action.kind === 'wheel' && action.direction) applyWheel(action.direction);
});

window.petAPI?.events.onInput((payload) => {
  globalTyping = payload.enabled;
  handleInput(payload.kind, payload.char);
});

window.petAPI?.events.onTypingStatus((status) => {
  globalTyping = status.enabled;
});

rig.onCrash = () => {
  setState('crash', 1900);
};

window.petAPI?.events.onStateActivity((activity: StateActivity) => {
  if (activity.stateId) {
    setState(activity.stateId, activity.durationMs);
    scheduleIdleEvents();
  }
});

// ---------- 初始化 ----------
async function init(): Promise<void> {
  try {
    // 所有运行素材必须真实解码成功后才能报告 ready。
    // 并发解码 50 多张 512×512 时 dev server 偶发丢请求，这里限流 + 重试，避免误报失败。
    const loadOne = async (name: string): Promise<HTMLImageElement> => {
      const url = assetMap.get(name);
      if (!url) throw new Error(`Missing runtime asset: ${name}`);
      let lastError: Error = new Error('unknown');
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          return await new Promise<HTMLImageElement>((resolve, reject) => {
            const image = new Image();
            image.onload = () => {
              if (image.naturalWidth <= 0 || image.naturalHeight <= 0) reject(new Error(`Runtime asset has invalid dimensions: ${name}`));
              else resolve(image);
            };
            image.onerror = () => reject(new Error(`Runtime asset failed to decode: ${name}`));
            image.src = attempt === 0 ? url : `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`;
          });
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
      throw lastError;
    };

    const loadedAssets: HTMLImageElement[] = [];
    const batchSize = 6;
    for (let index = 0; index < expectedAssetNames.length; index += batchSize) {
      const batch = expectedAssetNames.slice(index, index + batchSize);
      loadedAssets.push(...await Promise.all(batch.map((name) => loadOne(name))));
    }
    const reference = loadedAssets[0];
    if (!reference) throw new Error('No runtime assets were loaded');
    const invalidSize = loadedAssets.find((image) => image.naturalWidth !== reference.naturalWidth || image.naturalHeight !== reference.naturalHeight);
    if (invalidSize) throw new Error('Runtime assets do not share one decoded frame size');

    setState('idle');
    scheduleIdleEvents();
    lastFrameAt = performance.now();
    animationFrame = requestAnimationFrame(draw);

    await window.petAPI?.runtime.ready({
      status: 'ready',
      stateId: 'idle',
      frame: petSpec.states.find((s) => s.id === 'idle')?.frames[0] ?? '',
      assetCount: loadedAssets.length,
      expectedAssetCount: expectedAssetNames.length,
      naturalWidth: reference.naturalWidth,
      naturalHeight: reference.naturalHeight,
      petVisible: true,
      ipcReady: true,
    });

    void startedAt;
    void animationFrame;
  } catch (error) {
    window.petAPI?.runtime.fail({
      message: error instanceof Error ? error.message : String(error),
    }).catch(() => {});
  }
}

init();
