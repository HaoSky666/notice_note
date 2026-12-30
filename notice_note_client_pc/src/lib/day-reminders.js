// 天级提醒的纯逻辑：何时到期、哪些待发、过期怎么结算、下次检查间隔。
// 这里不碰全局状态、定时器与通知，main.js 只把 state 和当前时间传进来，
// 便于直接测「跨午夜」「错过提醒」这类边界。
const DEFAULT_REMINDER_TIME = '08:00';

function getDayReminderDueTime(record, defaultTime = DEFAULT_REMINDER_TIME) {
  const timePart = typeof record.time === 'string' ? record.time.slice(11, 16) : '';
  const slot = /^\d{2}:\d{2}$/.test(timePart) ? timePart : defaultTime;
  const parsed = new Date(`${record.date}T${slot}:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// 已过期（日期早于今天）的记录补记为已完成，返回本次结算涉及的 dayKey。
// 直接改传入的记录对象：main.js 持有数组本身，结算后统一落盘。
function settleExpiredReminders(records, todayKey, nowMs, defaultTime = DEFAULT_REMINDER_TIME) {
  const now = new Date(nowMs);
  const missedDayKeys = [];
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || record.done || !record.date || record.date >= todayKey) {
      continue;
    }
    const due = getDayReminderDueTime(record, defaultTime);
    record.done = true;
    record.firedAt = due ? due.toISOString() : now.toISOString();
    missedDayKeys.push(record.dayKey);
  }
  return { changed: missedDayKeys.length > 0, missedDayKeys };
}

function getPendingDayReminders(records, todayKey, nowMs, defaultTime = DEFAULT_REMINDER_TIME) {
  const now = new Date(nowMs);
  return (Array.isArray(records) ? records : []).filter((record) => {
    if (!record || record.done || record.date !== todayKey) {
      return false;
    }
    const due = getDayReminderDueTime(record, defaultTime);
    return Boolean(due && due <= now);
  });
}

// 定时器间隔：取「最近一条未完成提醒」与轮询上限之间的较小值，至少 1 秒，
// 避免系统时钟回拨把定时器压成 0 导致忙轮询。
function getNextReminderDelay(records, nowMs, intervalMs, defaultTime = DEFAULT_REMINDER_TIME) {
  const futureTimes = (Array.isArray(records) ? records : [])
    .filter((record) => record && !record.done)
    .map((record) => getDayReminderDueTime(record, defaultTime))
    .filter((due) => due && due.getTime() > nowMs)
    .map((due) => due.getTime())
    .sort((a, b) => a - b);

  if (futureTimes.length === 0) {
    return intervalMs;
  }
  return Math.max(1000, Math.min(futureTimes[0] - nowMs, intervalMs));
}

module.exports = {
  DEFAULT_REMINDER_TIME,
  getDayReminderDueTime,
  settleExpiredReminders,
  getPendingDayReminders,
  getNextReminderDelay
};