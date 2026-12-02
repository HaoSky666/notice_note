// 库条目操作（路径复制、定位、外部打开、日记归天、提醒）IPC handler
module.exports = function registerLibraryIpc(ctx) {
  const { ipcMain } = ctx;

  ipcMain.handle('entries:copy-path', ctx.copyLibraryEntryPath);
  ipcMain.handle('entries:show-in-folder', ctx.showLibraryEntryInFolder);
  ipcMain.handle('entries:open-default', ctx.openLibraryEntry);
  ipcMain.handle('external-url:open', ctx.openExternalUrl);
  ipcMain.handle('sidebar:reorder', ctx.reorderSidebar);
  ipcMain.handle('review-day:reorder', ctx.reorderReviewDayFile);
  ipcMain.handle('entries:set-review-date', ctx.setReviewDate);
  ipcMain.handle('day-reminders:add', ctx.addDayReminder);
  ipcMain.handle('day-reminders:update-date', ctx.updateDayReminderDate);
  ipcMain.handle('day-reminders:remove', ctx.removeDayReminder);
};
