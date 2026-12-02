// 【自动复制】源头：notice_note_client_pc/src/lib/day-index.js
// 请勿直接编辑本文件；修改源头后运行 npm run sync:libs 重新生成。
/* 提醒 / 日记共用的「天」索引（UMD + 浏览器全局）
 * 以前 sidebar.js 的 getCalendarReminderEntries 与 review-browser.js 的 getReviewDayMap
 * 各自组装数据，同一天在两处可能显示不同数量/状态。这里把 dayKey -> 内容 收敛成唯一来源。
 * 手机端日记同样跑这一份（经 scripts/sync-mobile-libs.js 复制到 src/lib/shared/），
 * 装配参数时注意字段名不同：手机端资源列表叫 resources，这里收 resourceFiles。
 * Node 侧 module.exports 供 tests/day-index.test.js 直接测试。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    for (var key in api) {
      if (Object.prototype.hasOwnProperty.call(api, key)) {
        root[key] = api[key];
      }
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function localDateKey(date) {
    return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  }

  // 归天日期优先，否则按创建时间；非法日期返回 null（不进索引）。
  function getDayKeyOfEntry(item) {
    if (item && typeof item.reviewDate === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(item.reviewDate)) {
      return item.reviewDate;
    }
    if (!item || !item.createdAt) {
      return null;
    }
    const created = new Date(item.createdAt);
    return Number.isNaN(created.getTime()) ? null : localDateKey(created);
  }

  function buildDayIndex(source) {
    const input = source || {};
    const notes = Array.isArray(input.notes) ? input.notes : [];
    const resourceFiles = Array.isArray(input.resourceFiles) ? input.resourceFiles : [];
    const dayReminders = Array.isArray(input.dayReminders) ? input.dayReminders : [];
    const index = new Map();

    const ensure = (dayKey) => {
      if (!index.has(dayKey)) {
        index.set(dayKey, {
          dayKey,
          notes: [],
          files: [],
          reminders: []
        });
      }
      return index.get(dayKey);
    };

    for (const note of notes) {
      if (!note || !note.isReviewFile) continue;
      const dayKey = getDayKeyOfEntry(note);
      if (dayKey) ensure(dayKey).notes.push(note);
    }
    for (const file of resourceFiles) {
      if (!file || !file.isReviewFile) continue;
      const dayKey = getDayKeyOfEntry(file);
      if (dayKey) ensure(dayKey).files.push(file);
    }
    for (const record of dayReminders) {
      if (record && typeof record.dayKey === 'string') {
        ensure(record.dayKey).reminders.push(record);
      }
    }
    return new Map([...index.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  }

  // 日记面板只要「有文件的天」；提醒/空天不显示。
  function toReviewDayMap(index) {
    const map = new Map();
    for (const [dayKey, day] of index) {
      if (day.notes.length > 0 || day.files.length > 0) {
        map.set(dayKey, { dayKey, notes: day.notes, files: day.files });
      }
    }
    return map;
  }

  // 提醒日历条目：只有手动排的提醒日，一条 = 「到 date 这天提醒我看 dayKey 的日记」。
  // 已看过 / 今日自动回顾这类复习状态已整体移除，日历上只剩提醒标记。
  function buildCalendarEntries(source) {
    const input = source || {};
    const index = buildDayIndex(input);
    const entries = [];
    for (const [dayKey, day] of index) {
      for (const record of day.reminders) {
        if (record.date) {
          entries.push({ date: record.date, dayKey, kind: 'reminder', done: Boolean(record.done) });
        }
      }
    }
    return entries;
  }

  return {
    localDateKey: localDateKey,
    getDayKeyOfEntry: getDayKeyOfEntry,
    buildDayIndex: buildDayIndex,
    toReviewDayMap: toReviewDayMap,
    buildCalendarEntries: buildCalendarEntries
  };
});
