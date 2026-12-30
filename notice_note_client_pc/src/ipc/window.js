// 窗口外观 IPC：标题栏是页面自绘的（titleBarStyle: 'hidden'），
// 右侧最小化/最大化/关闭仍是系统覆盖层，颜色得跟着界面主题回写，否则深色主题下按钮会看不见。
module.exports = function registerWindowIpc(ctx) {
  const { ipcMain } = ctx;

  ipcMain.handle('window:titlebar-theme', (_event, payload) => ctx.applyTitleBarOverlay(payload));
  // 界面文字大小：渲染层选档后让主进程调整 webContents 缩放倍数
  ipcMain.handle('window:set-ui-zoom', (_event, factor) => ctx.setUiZoom(factor));

  // 原生 confirm/alert 是模态窗口，关掉之后 webContents 不会自己抢回系统焦点：
  // document.hasFocus() 一直是 false，CodeMirror 不认为编辑器聚焦、不画光标，
  // 用户体感是「弹完确认框后光标点不出来，要等一会儿/多点几下」。
  // renderer 里的 window.focus() 实测无效，必须由主进程 focus 窗口再 focus webContents。
  ipcMain.on('window:refocus', () => ctx.refocusMainWindow());
};
