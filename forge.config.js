const fs = require('node:fs');
const path = require('node:path');
const spec = require('./pet-spec.json');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');
const buildMode = process.env.PET_BUILD_MODE || 'all';

function configuredPort(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw new Error(`${name} must be an integer TCP port between 1024 and 65535`);
  }
  return value;
}

const devPort = configuredPort('PET_DEV_PORT', 3000);
const loggerPort = configuredPort('PET_LOGGER_PORT', 9000);

const makers = [];
if (buildMode === 'all' || buildMode === 'installer') makers.push({
  name: '@electron-forge/maker-squirrel',
  platforms: ['win32'],
  config: {
    name: spec.app.appId.replace(/[^a-zA-Z0-9]/g, '_'),
    setupExe: `${spec.app.name}-${spec.app.version}-x64-Setup.exe`,
  },
});
if (buildMode === 'all' || buildMode === 'dmg') makers.push({
  name: '@electron-forge/maker-dmg',
  platforms: ['darwin'],
  config: { format: 'ULFO', name: spec.app.name },
});
if (buildMode === 'all' || buildMode === 'portable') makers.push({
  name: '@electron-forge/maker-zip',
  platforms: ['win32', 'darwin'],
  config: {},
});

module.exports = {
  outDir: process.env.PET_BUILD_OUT || 'out',
  packagerConfig: {
    asar: true,
    // 离线打包：指定本机已缓存的 electron-vX-platform-arch.zip 所在目录，packager 就不再联网下载
    electronZipDir: process.env.PET_ELECTRON_ZIP_DIR || undefined,
    appBundleId: spec.app.appId,
    // 应用图标：build/icon.icns（macOS）/ build/icon.ico（Windows），由 build/icon.png 生成
    icon: path.resolve(__dirname, 'build/icon'),
    name: spec.app.name,
    executableName: spec.app.name,
    osxSign: false,
    download: process.env.PET_VERIFIED_ELECTRON_CACHE === '1' ? {
      cacheRoot: process.env.PET_ELECTRON_CACHE_ROOT,
      mirrorOptions: { mirror: process.env.PET_ELECTRON_MIRROR },
      unsafelyDisableChecksums: true,
    } : undefined,
  },
  hooks: {
    /**
     * 把原生外部模块真正塞进包里。webpack 把 node_modules 全部忽略，
     * 只留 .webpack 产物；uiohook-napi 是 external，require 时从 node_modules 解析，
     * 不显式复制的话打包版里根本不存在这个模块 —— 全局键鼠钩子会静默降级成
     * “not-available”，表现就是：桌宠没焦点时打字、点击、滚轮全都没反应。
     */
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform, arch) => {
      // uiohook-napi 运行时还要 node-gyp-build 去找预编译产物，依赖得一起带上
      const natives = ['uiohook-napi', 'node-gyp-build'];
      for (const name of natives) {
        const from = path.join(__dirname, 'node_modules', name);
        if (!fs.existsSync(from)) {
          console.warn(`[forge] 缺少可选依赖 ${name}，打包版将没有全局键鼠监听`);
          continue;
        }
        const to = path.join(buildPath, 'node_modules', name);
        const target = `${platform}-${arch}`;
        fs.rmSync(to, { recursive: true, force: true });
        fs.cpSync(from, to, {
          recursive: true,
          filter: (src) => {
            const rel = path.relative(from, src);
            const parts = rel.split(path.sep);
            // 只带当前平台的预编译产物；源码、gyp、头文件不进包
            if (parts[0] === 'prebuilds' && parts.length === 2) return parts[1] === target;
            if (parts[0] === 'libuiohook' || parts[0] === 'src' || parts[0] === 'build') return false;
            if (rel === 'binding.gyp') return false;
            return true;
          },
        });
      }
    },
  },
  // uiohook-napi 走 N-API 预编译产物（prebuilds/*），无需为 Electron ABI 重编；
  // 无原生工具链的机器上跳过 rebuild，避免 node-gyp 直接把启动卡死。
  rebuildConfig: { onlyModules: [] },
  makers,
  plugins: [
    { name: '@electron-forge/plugin-auto-unpack-natives', config: {} },
    {
      name: '@electron-forge/plugin-webpack',
      config: {
        mainConfig: path.resolve(__dirname, 'webpack.main.config.js'),
        port: devPort,
        loggerPort,
        renderer: {
          config: path.resolve(__dirname, 'webpack.renderer.config.js'),
          entryPoints: [
            { html: './src/renderer/pet/index.html', js: './src/renderer/pet/index.ts', name: 'pet_window', preload: { js: './src/preload.ts' } },
            { html: './src/renderer/reminder/index.html', js: './src/renderer/reminder/index.ts', name: 'reminder_window', preload: { js: './src/preload.ts' } },
            { html: './src/renderer/dashboard/index.html', js: './src/renderer/dashboard/index.ts', name: 'dashboard_window', preload: { js: './src/preload.ts' } },
          ],
        },
      },
    },
    {
      name: '@electron-forge/plugin-fuses',
      config: {
        version: FuseVersion.V1,
        [FuseV1Options.RunAsNode]: false,
        [FuseV1Options.EnableCookieEncryption]: true,
        [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
        [FuseV1Options.EnableNodeCliInspectArguments]: false,
        // Electron 37 + @electron/asar 3.4.1 的 asar 完整性摘要对不上（macOS 上直接 FATAL:
        // Integrity check failed for asar archive），应用根本起不来；本包本来也没有代码签名，
        // 这个校验拿不到额外安全性，先关掉，保证装完能启动。
        [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
        [FuseV1Options.OnlyLoadAppFromAsar]: true,
      },
    },
  ],
};
