const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getDayReminderDueTime,
  settleExpiredReminders,
  getPendingDayReminders,
  getNextReminderDelay
} = require('../notice_note_client_pc/src/lib/day-reminders');

function reminder(overrides = {}) {
  return {
    id: overrides.id || 'r1',
    dayKey: overrides.dayKey || '2026-12-10',
    date: overrides.date || '2026-12-10',
    time: overrides.time || `${overrides.date || '2026-12-10'}T09:30:00.000`,
    done: overrides.done === true,
    firedAt: overrides.firedAt || null
  };
}

test('从记录里取出提醒时刻，缺省/非法时刻退回默认档', () => {
  assert.equal(
    getDayReminderDueTime(reminder({ date: '2026-12-10', time: '2026-12-10T09:30:00.000' })).getTime(),
    new Date('2026-12-10T09:30:00').getTime()
  );
  assert.equal(
    getDayReminderDueTime(reminder({ date: '2026-12-10', time: 'bad' })).getTime(),
    new Date('2026-12-10T08:00:00').getTime()
  );
  assert.equal(getDayReminderDueTime(reminder({ date: 'not-a-date' })), null);
});

test('结算过期提醒：标记完成、按到期时刻写 firedAt、返回遗漏的 dayKey', () => {
  const due = reminder({ id: 'a', dayKey: '2026-12-08', date: '2026-12-08' });
  const bad = reminder({ id: 'b', dayKey: '2026-12-09', date: '2026-12-09', time: 'bad' });
  const done = reminder({ id: 'c', dayKey: '2026-12-07', date: '2026-12-07', done: true });
  const future = reminder({ id: 'd', dayKey: '2026-12-13', date: '2026-12-13' });
  const now = new Date('2026-12-12T10:00:00').getTime();
  const result = settleExpiredReminders([due, bad, done, future], '2026-12-12', now);
  assert.equal(result.changed, true);
  assert.deepEqual(result.missedDayKeys, ['2026-12-08', '2026-12-09']);
  assert.equal(due.done, true);
  assert.equal(due.firedAt, new Date('2026-12-08T09:30:00').toISOString());
  // 时刻坏了退回默认档，仍按当天默认时刻结算，不能留在待发状态里
  assert.equal(bad.firedAt, new Date('2026-12-09T08:00:00').toISOString());
  assert.equal(done.firedAt, null);
  assert.equal(future.done, false);
  assert.equal(settleExpiredReminders([future], '2026-12-12', now).changed, false);
});

test('待发提醒只挑今天且已过点的未完成记录', () => {
  const nowMs = new Date('2026-12-12T09:00:00').getTime();
  const dueToday = reminder({ id: 'a', date: '2026-12-12', time: '2026-12-12T08:00:00.000' });
  const laterToday = reminder({ id: 'b', date: '2026-12-12', time: '2026-12-12T21:00:00.000' });
  const fired = reminder({ id: 'c', date: '2026-12-12', time: '2026-12-12T08:00:00.000', done: true });
  const yesterday = reminder({ id: 'd', date: '2026-12-11', time: '2026-12-11T08:00:00.000' });
  const pending = getPendingDayReminders([dueToday, laterToday, fired, yesterday], '2026-12-12', nowMs);
  assert.deepEqual(pending.map((item) => item.id), ['a']);
});

test('下次检查间隔取最近未完成提醒与轮询上限的较小值', () => {
  const nowMs = new Date('2026-12-12T07:00:00').getTime();
  const interval = 10 * 60 * 1000;
  const soon = reminder({ id: 'a', date: '2026-12-12', time: '2026-12-12T07:20:00.000' });
  const later = reminder({ id: 'b', date: '2026-12-12', time: '2026-12-12T23:00:00.000' });
  // 20 分钟后到点 < 30 分钟轮询上限 → 到点即检查
  assert.equal(getNextReminderDelay([soon, later], nowMs, 30 * 60 * 1000), 20 * 60 * 1000);
  // 到点晚于 10 分钟轮询上限 → 先按上限轮询
  assert.equal(getNextReminderDelay([soon], nowMs, interval), interval);
  // 最近一条在轮询上限之外 → 用上限
  assert.equal(getNextReminderDelay([later], nowMs, interval), interval);
  // 没有未完成提醒 → 用上限
  assert.equal(getNextReminderDelay([], nowMs, interval), interval);
});
