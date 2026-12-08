# 架构说明

## 进程模型

```
┌──────────────────────────── 主进程 (src/main.ts) ────────────────────────────┐
│ BrowserWindow ×3: pet_window / dashboard_window / reminder_window            │
│ Tray + 右键菜单 · 全局鼠标钩子 · 键盘钩子(uiohook, 可选) · 定时提醒            │
│ 磁盘：settings.json / pet-stats.json / reminders.json / logs/app.jsonl       │
└───────────────▲──────────────────────────────────────────────▲──────────────┘
                │ contextBridge 白名单 (src/preload.ts)          │
┌───────────────┴─────────────┐  ┌──────────────────────┐  ┌───┴──────────────┐
│ pet_window (Canvas 状态机)   │  │ dashboard (小屋面板)  │  │ reminder (输入框) │
└─────────────────────────────┘  └──────────────────────┘  └──────────────────┘
```

三个渲染进程都跑在 `contextIsolation: true` + `sandbox: true` + 严格 CSP 下，只能通过 `window.petAPI` 访问主进程能力，`petAPI` 的每个方法都对应一条显式注册的 IPC 通道。

## 启动时序

1. 加载 `pet-spec.json`（唯一配置源）与 `settings.json`、`pet-stats.json`、`reminders.json`
2. 非打包模式下校验 `qa/assets-report.json`：报告必须 `passed`，且 `src/assets/pet` 下每个运行时帧的 SHA-256 与报告一致（防止改图后不跑 QA）
3. 创建三个窗口并隐藏，等三个渲染进程各自上报 `runtime:renderer-ready`；数量不到 3 就不算就绪
4. 渲染进程加载完所有帧并回报 `assetCount` 与预期一致，主进程才显示桌宠窗口

这条链路保证了“渲染层崩了但窗口还在”的假成功不会被当成启动成功。

## 状态机

状态定义在 `pet-spec.json.states[]`，每个状态包含：帧序列、帧时长、是否循环、优先级、被打断后是否恢复、冷却时间、朝向、锚点、是否镜像安全。

`src/renderer/pet/state-machine.ts` 是纯函数实现（无 DOM 依赖，可直接单测），负责：

- 触发器 → 状态的映射（`app:start`、`ambient:idle`、`pointer:tap`、`typing:key`、`interaction:*`、`reminder:due` 等）
- 优先级比较与抢占，低优先级状态结束后是否回到被打断的状态
- 冷却与排队，避免同一状态被反复触发
- 帧推进与结束回调

主进程只负责“发生了什么”（点击、拖拽、打字、提醒到期、互动），具体演什么由状态机决定。

## IPC 面

`src/preload.ts` 暴露的接口分四组：

- `settings.*`：读写设置（置顶、穿透、大小、贴边等）
- `reminders.*`：提醒的增删查
- `interactions.*`：互动列表与触发
- `window.*`：拖拽、显示/隐藏三个窗口、弹右键菜单
- `events.*`：主进程 → 渲染层的单向事件（状态活动、提醒到期、打字状态、指针采样等）

写操作的 IPC handler 都会校验 `event.senderFrame` 来自预期窗口，避免其他窗口伪造调用。

## 本地数据

存放于 `app.getPath('userData')`：

| 文件 | 内容 |
| --- | --- |
| `settings.json` | 置顶、鼠标穿透、桌宠大小、贴边吸附、打字反应开关 |
| `pet-stats.json` | 今日互动次数、累计陪伴时长、最后互动日期 |
| `reminders.json` | 提醒列表 |
| `logs/app.jsonl` | 结构化运行日志 |

所有落盘都走“写临时文件 + rename”的原子写，读入时用 `src/main/data-validation.ts` 的解析器做严格校验：字段缺失、类型不对、数值越界、出现未知键都会让该文件回退到默认值而不是把坏数据带进内存。

## 素材与 QA 门禁

`npm run check` 串起五道门：

1. `tsc --noEmit` —— 类型
2. `tools/validate-spec.mjs` —— `pet-spec.json` 的 schema 与引用完整性
3. `tools/validate-asset-links.mjs` —— spec 引用的 PNG 都存在、无多余孤儿文件、路径大小写一致
4. `tools/qa-ui.mjs` / `qa-experience.mjs` —— 每个状态都有触发来源、每个触发器都有落点、多帧状态确实有不同帧
5. `tools/qa-assets.mjs` —— 逐帧检查 512×512 RGBA、真实透明度、主体不贴边、占地比例、锚点漂移、地面残留、重复帧，并写出带 SHA-256 的 `qa/assets-report.json`

素材 QA 报告同时是源码模式启动的前置条件，因此“换图忘了校验”会在启动时直接失败，而不是上线后才发现。

## 安全设置

- `contextIsolation: true` / `sandbox: true` / `nodeIntegration: false`
- 三个页面各自带 CSP，`script-src 'self'`，禁止 `unsafe-eval`
- Electron Fuses：禁用 `RunAsNode`、`EnableNodeCliInspectArguments`、`EnableNodeOptionsEnvironmentVariable`，强制 asar 完整性校验
- 无网络请求：应用不使用 `fetch`/`XMLHttpRequest`，素材全部随包
