/**
 * 预加载脚本：给页面暴露桌面版专属能力（网页版没有这个对象）
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('novelMarkerDesktop', {
  platform: process.platform,
  checkUpdate: (curVer) => ipcRenderer.invoke('nm:check-update', curVer),
  pickUpdate: () => ipcRenderer.invoke('nm:pick-update'),
  relaunch: () => ipcRenderer.invoke('nm:relaunch')
});
