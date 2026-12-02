// 窗口外观 IPC：标题栏是页面自绘的（titleBarStyle: 'hidden'），
// 右侧最小化/最大化/关闭仍是系统覆盖层，颜色得跟着界面主题回写，否则深色主题下按钮会看不见。
module.exports = function registerWindowIpc(ctx) {
  const { ipcMain } = ctx;

  ipcMain.handle('window:titlebar-theme', (_event, payload) => ctx.applyTitleBarOverlay(payload));
};
