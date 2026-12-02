const test = require('node:test');
const assert = require('node:assert/strict');
const {
  localDateKey,
  getDayKeyOfEntry,
  buildDayIndex,
  toReviewDayMap,
  buildCalendarEntries
} = require('../notice_note_client_pc/src/lib/day-index');

function source(overrides = {}) {
  return {
    notes: [],
    resourceFiles: [],
    dayReminders: [],
    ...overrides
  };
}

test('getDayKeyOfEntry：归天日期优先，否则按创建时间', () => {
  assert.equal(getDayKeyOfEntry({ reviewDate: '2026-11-12', createdAt: '2020-01-01T00:00:00Z' }), '2026-11-12');
  assert.equal(getDayKeyOfEntry({ createdAt: '2026-01-31T23:30:00' }), '2026-01-31');
  assert.equal(getDayKeyOfEntry({ reviewDate: 'bad', createdAt: 'not-a-date' }), null);
  assert.equal(getDayKeyOfEntry(null), null);
});

test('buildDayIndex：笔记、资源、提醒按同一个 dayKey 聚合', () => {
  const note = { id: 'n1', isReviewFile: true, reviewDate: '2026-11-12' };
  const file = { id: 'f1', isReviewFile: true, reviewDate: '2026-11-12' };
  const index = buildDayIndex(source({
    notes: [note, { id: 'n2', isReviewFile: false }],
    resourceFiles: [file],
    dayReminders: [{ date: '2026-11-20', dayKey: '2026-11-12', done: false }]
  }));
  assert.equal(index.size, 1);
  const day = index.get('2026-11-12');
  assert.deepEqual(day.notes, [note]);
  assert.deepEqual(day.files, [file]);
  assert.equal(day.reminders.length, 1);
});

test('toReviewDayMap：只保留有内容的天，且按日期升序', () => {
  const index = buildDayIndex(source({
    notes: [
      { id: 'a', isReviewFile: true, reviewDate: '2026-11-15' },
      { id: 'b', isReviewFile: true, reviewDate: '2026-11-12' }
    ],
    dayReminders: [{ date: '2026-11-20', dayKey: '2026-11-30' }]
  }));
  const map = toReviewDayMap(index);
  assert.deepEqual([...map.keys()], ['2026-11-12', '2026-11-15']);
  assert.equal(map.has('2026-11-30'), false, '只有提醒、没有文件的天不进日记面板');
});

test('P2-24 回归：提醒日历与日记面板从同一份索引取数', () => {
  const data = source({
    notes: [{ id: 'n1', isReviewFile: true, reviewDate: '2026-11-12' }],
    resourceFiles: [{ id: 'f1', isReviewFile: true, reviewDate: '2026-11-12' }],
    dayReminders: [
      { date: '2026-11-13', dayKey: '2026-11-12', done: false },
      { date: '2026-11-20', dayKey: '2026-11-12', done: true }
    ]
  });
  const dayIndex = buildDayIndex(data);
  const reviewDay = toReviewDayMap(dayIndex).get('2026-11-12');
  const entries = buildCalendarEntries(data);

  assert.equal(reviewDay.notes.length + reviewDay.files.length, 2);
  assert.equal(entries.filter((item) => item.dayKey === '2026-11-12').length, 2, '只剩手动排的两个提醒日');
  assert.deepEqual(entries.map((item) => item.kind).sort(), ['reminder', 'reminder']);
  assert.deepEqual(entries.map((item) => item.date).sort(), ['2026-11-13', '2026-11-20']);
});

test('提醒日历只输出提醒条目：没有复习状态，也没有内容天条目', () => {
  // 只有内容、没有提醒的天不进日历；内容已删空但提醒还在，提醒照样保留。
  const entries = buildCalendarEntries(source({
    notes: [{ id: 'n1', isReviewFile: true, reviewDate: '2026-08-12' }],
    dayReminders: [{ date: '2026-11-20', dayKey: '2019-12-16', done: false }]
  }));
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    date: '2026-11-20',
    dayKey: '2019-12-16',
    kind: 'reminder',
    done: false
  });
});

test('空数据与脏数据不会抛错', () => {
  assert.equal(buildDayIndex(null).size, 0);
  assert.equal(toReviewDayMap(buildDayIndex(source())).size, 0);
  assert.deepEqual(buildCalendarEntries(source()), []);
  const index = buildDayIndex(source({
    dayReminders: [null, {}, { dayKey: '2026-01-01' }]
  }));
  assert.equal(index.get('2026-01-01').reminders.length, 1);
});

test('localDateKey 不依赖全局 toLocalDateKey', () => {
  assert.equal(localDateKey(new Date(2026, 0, 5)), '2026-01-05');
});
