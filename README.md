写在前面：作者不会任何代码，计算机语言。这个桌宠的所有代码是通过自然语言指导AI生成，外观形象参考EP EQUIPMENT的叉车产品EFL PRO经过像素风格加工生成。就连readme也是AI提供的模版=。=///

# 叉叉 · 8-bit 像素叉车桌面宠物

一只住在桌面上的 8-bit 像素叉车。它叫叉叉，憨厚、干活上头、有点较劲。

**Electron + 纯 Canvas 手绘像素帧**，没有前端框架、没有网络请求、没有账号体系，所有数据都存在本地。


## 📸 效果预览

<img width="100" height="100" alt="Screenshot 2026-12-07 at 14 45 35" src="https://github.com/user-attachments/assets/2d705607-1a30-42b9-9877-0d5cdca63c52" />
<img width="100" height="100" alt="Screenshot 2026-12-07 at 14 41 16" src="https://github.com/user-attachments/assets/2bd5870c-0d98-412b-b5ac-905f8dd6b492" />
<img width="100" height="100" alt="Screenshot 2026-12-07 at 14 40 55" src="https://github.com/user-attachments/assets/93938090-2eab-41e7-b2df-9187141b6087" />
<img width="100" height="100" alt="Screenshot 2026-12-07 at 14 40 38" src="https://github.com/user-attachments/assets/4beedf37-0d85-485b-b888-0e4a21e05776" />







<img width="200" height="200" alt="4" src="https://github.com/user-attachments/assets/8fd2017a-7356-489d-b3af-8f3245e28784" />
<img width="200" height="200" alt="3" src="https://github.com/user-attachments/assets/2b21d3ec-025c-4988-aee0-64bd945535ce" />
<img width="200" height="200" alt="2" src="https://github.com/user-attachments/assets/786aea66-9099-4cf7-834b-f4c698e32b9d" />
<img width="200" height="200" alt="1" src="https://github.com/user-attachments/assets/2713cce0-f04a-4e34-ad4e-c0bbfb923aef" />





## 📦 下载安装包（跟我一样的普通用户）

不想折腾代码的，直接去 **[Releases](../../releases)** 下载：

| 系统 | 下载 |
|------|------|
| macOS（Apple 芯片 M 系列） | `叉叉-1.0.0-macOS-arm64.dmg` ／ `.zip` |
| macOS（Intel） | `叉叉-1.0.0-macOS-x64.dmg` ／ `.zip` |
| Windows（安装版） | `叉叉-1.0.0-windows-x64-Setup.exe` |
| Windows（便携版，解压即用） | `叉叉-1.0.0-windows-x64-portable.zip` |

安装包不进仓库（单个 90～130MB，会超过 git 限制），只挂在 Releases 里；`SHA256SUMS.txt` 可用来校验下载是否完整。

> ⚠️ macOS 首次打开若提示"无法验证开发者"，请在「系统设置 → 隐私与安全性」里点"仍要打开"。
> ⚠️ Windows 安装包未做代码签名，SmartScreen 可能提示"Windows 已保护你的电脑"，点"更多信息 → 仍要运行"。




## 特性

- **像素动画状态机**：10 个状态（idle / blink / tap / notify / edge / typing / tune / load / charge / crash），由 spec 驱动，帧率和循环都在配置里
- **透明无边框窗口**：拖拽移动、贴边吸附、鼠标穿透、四档大小
- **托盘常驻**：左键单击显示/隐藏，右键菜单打开小屋、切换鼠标穿透、系统权限与退出
- **小屋面板**：头像（一顶安全帽）+ 名字 + 设置（置顶、穿透、四档大小），没有好感度、心情、在线时长之类的数值
- **打字反应**：检测到键盘输入时切到 typing 状态（需要系统辅助功能权限）
- **本地提醒**：定时提醒，到点弹窗，数据落在用户目录
- **安全默认**：`contextIsolation` + `sandbox` + 严格 CSP + Electron Fuses，渲染层不碰 Node

## 操作说明

| 操作 | 效果 |
| --- | --- |
| 左键单击桌宠 | 拍拍它，车身轻轻后仰 |
| 右键单击桌宠 | 压门架：门架前倾到极限再回弹（**不会弹菜单**） |
| 滚轮 | 升降货叉（有 45ms 去抖） |
| 空格 | 跳一下 |
| 回车 | 换一次货叉/料箱材质 |
| 直接打字 | 进入打字状态，跟着键盘轻微晃动 |
| CapsLock 开着 | 料箱自动换成荧光黄，关掉变回蓝色 |
| 拖拽桌宠 | 移动位置，松手贴边吸附 |
| 托盘图标左键 | 显示 / 隐藏桌宠 |
| 托盘图标右键 | 菜单：显示叉叉、叉叉的小屋、鼠标穿透、系统权限、退出 |
| 小屋面板 | 头像、名字、置顶 / 穿透 / 四档大小 |

## 快速开始

需要 **Node.js 20 ~ 24**（Electron Forge 7 不支持 Node 25+）和 npm。

```bash
git clone https://github.com/Erifees/chacha-desktop-pet.git
cd chacha-desktop-pet
npm install
npm start
```

`npm start` 会先跑一次素材 QA（生成 `qa/assets-report.json`，源码模式启动时主进程会校验它与 PNG 哈希一致），然后启动 Electron。

> **国内网络如果卡在 "Downloading electron"**：`npm install` 的 postinstall 会去 GitHub Releases 拉约 100MB 的 Electron 二进制。先换镜像再装：
>
> ```bash
> # macOS / Linux
> ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
> ```
>
> ```powershell
> # Windows PowerShell
> $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
> ```

**macOS**：首次运行如果需要在任意窗口下响应打字，请在「系统设置 → 隐私与安全性 → 辅助功能」里勾选终端或 Electron 调试宿主。不授权也能正常跑，只是没有打字反应。

**Windows / Linux**：Windows 有 Squirrel 安装包与便携版配置；Linux 未提供打包模板，需要自行补 maker。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm start` | 源码模式启动（自动先生成素材 QA 报告） |
| `npm run check` | 全量校验：类型 + spec 契约 + 素材引用 + UI/体验/素材三套 QA |
| `npm test` | 单元测试（状态机、持久化、拖拽、打字监听、体验配置、叉车骨架） |
| `npm run package` | 只打包，不生成安装包（`out/`） |
| `npm run make` | 生成安装包：macOS → `.dmg`，Windows → Squirrel `Setup.exe` + zip |
| `npm run qa:assets` | 只跑素材 QA，输出 `qa/assets-report.json` |
| `npm run qa:ui` | 只跑 UI 断言 |
| `npm run qa:experience` | 只跑状态机/触发器/多帧覆盖检查 |

## 目录结构

```
pet-spec.json            # 唯一的角色/状态/互动配置源
src/
  main.ts                # 主进程：窗口、托盘、IPC、持久化、状态广播
  preload.ts             # 白名单 IPC 桥
  shared/contracts.ts    # 主进程与渲染层共享的类型契约
  main/data-validation.ts # 磁盘数据的严格校验（settings / stats / reminders）
  renderer/
    pet/                 # 桌宠画布 + 状态机
    dashboard/           # 小屋面板
    reminder/            # 提醒输入框
  assets/pet/            # 像素帧 PNG（512×512 RGBA）
  assets/ui/             # 小屋头像等 UI 素材
tools/                   # 校验与 QA 脚本（spec / 素材引用 / UI / 体验 / 素材）
tests/unit/              # node:test 单元测试
qa/manual-checklist.md   # 手工验收清单
docs/                    # 架构说明与截图
```

## 定制

几乎所有的“它长什么样、会做什么”都写在 `pet-spec.json` 里：

- `character`：显示名、性格标签、必须保留的视觉特征
- `states`：每个状态用哪些帧、帧时长、是否循环、优先级、打断策略、锚点
- `experience.interactions`：互动项、持续时长、台词
- `features`：拖拽 / 托盘 / 贴边 / 提醒 / 打字反应 / 小屋等开关

换素材：往 `src/assets/pet/` 放 512×512 的透明 PNG，改 `states[].frames` 的引用，然后跑 `npm run check`。素材 QA 会检查尺寸、透明度、主体是否贴边、锚点是否漂移、重复帧等问题。

## 技术栈

Electron 37 · TypeScript 5.8 · Webpack 5 · Electron Forge 7 · 原生 Canvas 2D · node:test + tsx · sharp（仅素材 QA）

## 已知限制

- 不做自动闲逛（`features.autonomousMovement` 默认关闭）
- 提醒只在本机，不同步到日历
- 打包未做代码签名与公证，macOS 首次打开需要右键“打开”绕过 Gatekeeper
- 打字监听依赖可选的 `uiohook-napi`，装不上时功能自动降级


## 📄 许可证

本项目基于 **[MIT License](LICENSE)** 开源。





## 🤖 AI 辅助声明

本项目通过自然语言指导 **AI 辅助生成**，并经人工测试与优化。
- AI部分：全部代码
- 人工贡献：指导AI修复优化逻辑和外观，token充值，电费充值，以及大大大大量的耐心沟通。




## 声明

如果出现任何bug请根作者反映，虽然作者也不知道要怎么改，但是至少可以要求AI修改。功能不多，只为博君一乐。

**商标与关联说明**：本项目是个人爱好作品，与 EP Equipment（EP EQUIPMENT）及其任何产品、子公司、经销商**没有任何隶属、赞助、授权或合作关系**。文中提到的品牌名称与产品型号，其商标权归各自所有者所有，此处仅用于说明外观参考来源。项目内所有像素图像均为按风格重新绘制的原创 8bit 素材，不包含该公司的任何官方素材、标识或商标。
