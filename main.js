/**
 * 啃书标记本 · Windows 桌面版
 * Electron 主进程：窗口、app:// 自定义协议（保证本地存储可用）、应用内更新
 */
const { app, BrowserWindow, Menu, protocol, shell, ipcMain, dialog, net } = require('electron');
const path = require('path');
const fs = require('fs');
const updater = require('./lib/updater');

const RENDERER_DIR = path.join(__dirname, 'renderer');
let mainWindow = null;

/** 更新后的页面存在这里（userData/override/index.html），优先于内置页面加载 */
function overrideDir() {
  return path.join(app.getPath('userData'), 'override');
}

/* ---------------- app:// 协议 ---------------- */
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function resolveAsset(pathname) {
  let clean = String(pathname || '').replace(/^\/+/, '');
  if (!clean) clean = 'index.html';

  // 1) 优先用更新后的 override 页面（html 必须足够大，防止写坏的白屏）
  const overBase = path.resolve(overrideDir());
  const overFile = path.resolve(overBase, clean);
  if (overFile.startsWith(overBase + path.sep)) {
    try {
      const st = fs.statSync(overFile);
      if (st.isFile()) {
        if (/\.html?$/i.test(clean)) {
          if (st.size > 10000) {
            // 内置页面的版本更高时（比如手动装了新更新包 / 完整版），用内置的
            if (clean === 'index.html') {
              const baseFile = path.resolve(RENDERER_DIR, clean);
              try {
                const bst = fs.statSync(baseFile);
                if (bst.isFile() && bst.size > 10000) {
                  const ovVer = updater.extractVersion(fs.readFileSync(overFile, 'utf8')) || '';
                  const baseVer = updater.extractVersion(fs.readFileSync(baseFile, 'utf8')) || '';
                  if (baseVer && ovVer && updater.compareVersion(baseVer, ovVer) > 0) return baseFile;
                }
              } catch (e2) {}
            }
            return overFile;
          }
        } else {
          return overFile;
        }
      }
    } catch (e) {}
  }

  // 2) 回退到内置页面
  const base = path.resolve(RENDERER_DIR, clean);
  if (!base.startsWith(path.resolve(RENDERER_DIR) + path.sep)) return null;
  return base;
}

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    try {
      const u = new URL(request.url);
      const filePath = resolveAsset(decodeURIComponent(u.pathname));
      if (!filePath) return new Response('Forbidden', { status: 403 });
      const data = await fs.promises.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      return new Response(data, {
        status: 200,
        headers: { 'content-type': MIME[ext] || 'application/octet-stream' }
      });
    } catch (err) {
      return new Response('Not Found', { status: 404 });
    }
  });
}

/* ---------------- 应用内更新（GitHub 仓库） ---------------- */
const UPDATE_REPO = 'chendx97/story-slice';
const UPDATE_FILE = 'renderer/index.html';
const UPDATE_BRANCHES = ['main', 'master'];

function buildUpdateSources() {
  const list = [];
  UPDATE_BRANCHES.forEach((br) => {
    list.push({ name: 'jsDelivr@' + br, type: 'raw', url: 'https://cdn.jsdelivr.net/gh/' + UPDATE_REPO + '@' + br + '/' + UPDATE_FILE });
    list.push({ name: 'GitHub raw@' + br, type: 'raw', url: 'https://raw.githubusercontent.com/' + UPDATE_REPO + '/' + br + '/' + UPDATE_FILE });
    list.push({ name: 'GitHub API@' + br, type: 'github-api', url: 'https://api.github.com/repos/' + UPDATE_REPO + '/contents/' + UPDATE_FILE + '?ref=' + br });
  });
  return list;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('请求超时')), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

function decodeGithubApiContent(text) {
  const j = JSON.parse(text);
  if (!j || !j.content) throw new Error((j && j.message) ? j.message : '接口没有返回内容');
  return Buffer.from(String(j.content).replace(/\s+/g, ''), 'base64').toString('utf8');
}

/** 多个更新源并行尝试，从成功的里面挑版本号最高的那个 html */
async function fetchRemoteHtml() {
  const sources = buildUpdateSources();
  const results = await Promise.all(sources.map(async (s) => {
    try {
      const res = await withTimeout(net.fetch(s.url, { cache: 'no-store' }), 9000);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      let text = await res.text();
      if (s.type === 'github-api') text = decodeGithubApiContent(text);
      if (!text || text.length < 10000) throw new Error('内容不完整');
      if (text.indexOf('啃书标记本') < 0) throw new Error('不是有效页面');
      return { name: s.name, html: text };
    } catch (e) {
      return { name: s.name, error: String((e && e.message) || e) };
    }
  }));

  const good = results.filter((r) => r.html);
  if (!good.length) {
    const short = results.slice(0, 3).map((r) => r.name + '：' + r.error).join('；');
    throw new Error(short);
  }
  return updater.pickBestHtml(good);
}

function writeOverrideHtml(html) {
  const dir = overrideDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'index.html');
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, html, 'utf8');
  try {
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.writeFileSync(target, html, 'utf8');
    try { fs.unlinkSync(tmp); } catch (e2) {}
  }
}

function installUpdate(filePath) {
  const raw = fs.readFileSync(filePath);
  const found = updater.extractHtmlFromUpdate(raw, filePath);
  const html = found.html;

  const bad = updater.validateHtml(html);
  if (bad) throw new Error(bad);

  const newVer = updater.extractVersion(html) || '未知版本';
  const curVer = app.getVersion();

  writeOverrideHtml(html);
  return { newVer, curVer };
}

/** 手动选择本地更新包（联网失败时的兜底） */
async function promptLocalUpdate(win) {
  const r = await dialog.showOpenDialog(win, {
    title: '选择更新包（.zip 或 .html）',
    filters: [
      { name: '更新包 (*.zip, *.html)', extensions: ['zip', 'html', 'htm'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, message: '' };

  try {
    const res = installUpdate(r.filePaths[0]);
    const choice = await dialog.showMessageBox(win, {
      type: 'info',
      title: '更新完成',
      message: '已更新：v' + res.curVer + ' → v' + res.newVer,
      detail: '重启后新功能生效。你的书和标记不受影响。',
      buttons: ['立即重启', '稍后重启'],
      defaultId: 0,
      cancelId: 1
    });
    if (choice.response === 0) {
      app.relaunch();
      app.exit(0);
      return { ok: true, needRestart: false, version: res.newVer };
    }
    return { ok: true, needRestart: true, version: res.newVer };
  } catch (err) {
    const msg = String((err && err.message) || err);
    await dialog.showMessageBox(win, { type: 'error', title: '更新失败', message: '更新失败', detail: msg });
    return { ok: false, message: '更新失败：' + msg };
  }
}

function registerIpc() {
  ipcMain.handle('nm:relaunch', () => {
    app.relaunch();
    app.exit(0);
  });

  // 本地更新包（兜底入口）
  ipcMain.handle('nm:pick-update', async () => {
    const win = mainWindow;
    if (!win) return { ok: false, message: '' };
    return await promptLocalUpdate(win);
  });

  // 联网检查更新（GitHub 仓库）
  ipcMain.handle('nm:check-update', async (event, pageVer) => {
    const win = mainWindow;
    if (!win) return { ok: false, message: '' };
    const curVer = (typeof pageVer === 'string' && pageVer) ? pageVer : app.getVersion();

    let remote = null;
    try {
      remote = await fetchRemoteHtml();
    } catch (err) {
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        title: '检查更新失败',
        message: '联网检查更新失败',
        detail: '连不上更新服务器：\n' + String((err && err.message) || err).slice(0, 400) +
                '\n\n也可以改用“本地更新包”手动更新。',
        buttons: ['选择本地更新包…', '取消'],
        defaultId: 0,
        cancelId: 1
      });
      if (r.response === 0) return await promptLocalUpdate(win);
      return { ok: false, message: '' };
    }

    const html = remote.html;
    const bad = updater.validateHtml(html);
    if (bad) {
      await dialog.showMessageBox(win, { type: 'error', title: '检查更新失败', message: '更新源内容异常', detail: bad + '（来源：' + remote.name + '）' });
      return { ok: false, message: '更新源内容异常' };
    }

    const remoteVer = updater.extractVersion(html) || '0.0.0';

    if (updater.compareVersion(remoteVer, curVer) <= 0) {
      await dialog.showMessageBox(win, {
        type: 'info',
        title: '检查更新',
        message: '已经是最新版本 v' + curVer,
        detail: '更新源：' + remote.name
      });
      return { ok: true, upToDate: true, version: curVer };
    }

    const choice = await dialog.showMessageBox(win, {
      type: 'question',
      title: '发现新版本',
      message: '发现新版本 v' + remoteVer,
      detail: '当前 v' + curVer + '，是否立即更新并重启？\n书和标记不会受影响。',
      buttons: ['立即更新并重启', '暂不更新'],
      defaultId: 0,
      cancelId: 1
    });
    if (choice.response !== 0) return { ok: true, cancelled: true };

    try {
      writeOverrideHtml(html);
    } catch (e) {
      await dialog.showMessageBox(win, { type: 'error', title: '更新失败', message: '写入更新失败', detail: String((e && e.message) || e) });
      return { ok: false, message: '写入更新失败' };
    }

    app.relaunch();
    app.exit(0);
    return { ok: true, restarted: true, version: remoteVer };
  });
}

/* ---------------- 窗口 ---------------- */
function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}
function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (s && typeof s.width === 'number' && typeof s.height === 'number') return s;
  } catch (e) {}
  return null;
}
function saveWindowState(win) {
  try {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    const b = win.getBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height }));
  } catch (e) {}
}

function createWindow() {
  const st = loadWindowState();

  const win = new BrowserWindow(Object.assign({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#f5f1e8',
    title: '啃书标记本',
    icon: path.join(RENDERER_DIR, 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  }, st ? { x: st.x, y: st.y, width: st.width, height: st.height } : {}));

  win.once('ready-to-show', () => win.show());

  win.loadURL('app://local/index.html');

  // 外部链接交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 记住窗口大小位置
  let saveTimer = null;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowState(win), 400);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('close', () => saveWindowState(win));

  // 右键菜单：复制 / 粘贴 / 全选
  win.webContents.on('context-menu', (e, params) => {
    const items = [];
    if (params.isEditable) {
      items.push({ label: '剪切', role: 'cut', enabled: params.editFlags.canCut });
      items.push({ label: '复制', role: 'copy', enabled: params.editFlags.canCopy });
      items.push({ label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste });
      items.push({ type: 'separator' });
      items.push({ label: '全选', role: 'selectAll' });
    } else if (params.selectionText) {
      items.push({ label: '复制', role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  mainWindow = win;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
}

/* ---------------- 启动 ---------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerAppProtocol();
    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
