# 啃书标记本 · Windows 桌面版

用 Electron 把单文件网页 `novel-marker.html` 封装成 Windows 桌面程序。

## 目录结构

```
novel-marker-win/
├── package.json          Electron 应用清单（name: novel-marker，productName: 啃书标记本）
├── main.js               主进程：窗口、app:// 自定义协议、右键菜单、窗口状态记忆
├── renderer/
│   ├── index.html        前端页面（= novel-marker.html）
│   └── icon.png          窗口图标 256x256
├── build/icon.ico        exe 图标（16~256 多尺寸）
└── dist/
    └── 啃书标记本-win32-x64/   组装好的绿色版目录（含 啃书标记本.exe）
```

## 组装方式（Linux 上即可完成）

1. 下载 Electron 运行时：`electron-v31.7.7-win32-x64.zip`（华为云镜像 mirrors.huaweicloud.com/electron/）
2. 解压到 `dist/啃书标记本-win32-x64/`
3. 删除 `resources/default_app.asar`
4. 新建 `resources/app/`，放入 `package.json`、`main.js`、`renderer/`
5. `electron.exe` 改名为 `啃书标记本.exe`
6. 用 `resedit`（纯 JS，无需 wine）替换 exe 图标 + 版本信息
7. 整个目录打成 zip

## 更新方式（不用重下完整版）

### 在线自动更新（v1.3.0+）

- 更新源：GitHub 仓库 `chendx97/story-slice` 的 `renderer/index.html`
- 三通道并行拉取：jsDelivr、GitHub raw、GitHub API（`main` 和 `master` 分支都试），
  从成功的结果里**取版本号最高的**（绕开 jsDelivr 的缓存延迟）
- 点书架右上角「🔄 更新」→ 比对页面 `<meta name="app-version">` → 有新版弹确认框 →
  写入 override → `app.relaunch()` 重启
- 联网失败 → 弹窗可改选「本地更新包」兜底（下面的手动方式仍然保留）

### 应用内手动更新（v1.1.0+）

- 书架右上角「🔄 更新」→ 选择更新包（`.zip` 或 `.html`）→ 主进程写入
  `%APPDATA%/啃书标记本/override/index.html` → 弹框提示「立即重启」（`app.relaunch()`）
- `resolveAsset()` 加载 `app://` 资源时**优先读 override 目录**，没有才回退内置页面
  （override 的 html 小于 10KB 视为损坏，自动回退，防白屏）
- 更新包解析在 `lib/updater.js`（纯 Node，可单测）：zip 中央目录解析 + `zlib.inflateRawSync`
- 页面在 `window.novelMarkerDesktop`（preload 通过 contextBridge 暴露）存在时
  才显示「🔄 更新」按钮；网页版不显示
- 只更新页面文件，不碰 Electron 内核；想回退删掉 `override/index.html` 即可

### 手动覆盖（兜底）

Electron 内核（~258MB）永远不需要动，功能全在 `resources/app/` 里（约 70KB）：

- 只改前端：把新的 `renderer/index.html` 覆盖到
  `啃书标记本-win32-x64/resources/app/renderer/index.html`，重启程序即可。
- 或者用「更新包 zip」（结构为 `resources/app/...`）：解压到
  `啃书标记本-win32-x64/` 根目录覆盖即可。
- 只有改了 `main.js` / `preload.js` / `lib/` / `package.json` 才需要覆盖这几个小文件，同样不用重下完整版。
- 用户数据在 `%APPDATA%/啃书标记本`，与程序文件无关，替换不影响。

## 数据与关键实现

- 页面通过 `app://local/index.html` 加载（standard + secure 自定义协议），
  保证 `localStorage` / `IndexedDB` 正常可用（比 file:// 稳）。
- 数据目录：`%APPDATA%/啃书标记本`（Chromium userData），卸载/升级不丢。
- `contextIsolation: true` + `sandbox: true` + 无 preload，页面就是纯网页代码。
- 单实例锁：重复双击会激活已有窗口；窗口大小位置会记住。
