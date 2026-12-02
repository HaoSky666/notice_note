// 日记侧边栏面板：月历导航 + 当天文件 + 当天提醒
// 所有日记功能都在侧边栏（与「提醒」模式一致）；主工作区照常显示文件，
// 点侧边栏里的日记文件即在主工作区打开。
// 注意：本文件为经典脚本，顶层 const/let 处于页面全局词法环境，跨文件共享；请勿重复声明同名标识符。

const reviewBrowserState = {
  month: null, // 当前显示月份（当月第一天）
  dayKey: null // 当前查看的日期
};

// 归天口径收敛到 day-index.js，提醒日历与日记面板共用同一份实现。
function getNoteReviewDayKey(note) {
  return getDayKeyOfEntry(note);
}

function getFileReviewDayKey(file) {
  return getDayKeyOfEntry(file);
}

// 日记文件按天分组（升序），数据来自共享 dayIndex。
function getReviewDayMap() {
  return toReviewDayMap(buildDayIndex({ notes, resourceFiles }));
}

function formatReviewDayTitle(dayKey) {
  const [year, month, day] = dayKey.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  return `${year}年${month}月${day}日 · 周${weekdays[date.getDay()]}`;
}

function formatReviewDayShort(dayKey) {
  if (!dayKey) {
    return "未归天";
  }
  const [, month, day] = dayKey.split("-");
  return `${Number(month)}月${Number(day)}日`;
}

function parseDayKey(dayKey) {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function getReviewFolderId() {
  return folders.find((folder) => folder.isReviewFolder)?.id || null;
}

// 打开日记（侧边栏模式：只切侧边栏，主工作区不动）
// 每次打开都回到今天
function activateReviewBrowser() {
  resetReviewBrowserToToday();
  setSidebarViewMode("reminder");
  // 提醒是别的入口改的，打开面板补拉一次，避免 chips 停在旧数据上。
  refreshAppSettingsAndRender();
}

// 把日记面板定位到今天（空白日也停住，方便直接新建）
function resetReviewBrowserToToday() {
  const today = new Date();
  reviewBrowserState.dayKey = toLocalDateKey(today);
  reviewBrowserState.month = new Date(today.getFullYear(), today.getMonth(), 1);
}

// 刷新应用设置后重绘侧边栏
// preferredDayKey：当前查看的天消失时优先跟随的目标天
async function refreshAppSettingsAndRender(preferredDayKey = null) {
  try {
    appSettings = await window.noticeNote.getSettings();
  } catch (error) {
    console.error('刷新应用设置失败:', error);
  }
  ensureReviewBrowserState(preferredDayKey);
  if (sidebarViewMode === "reminder") {
    renderNoteList();
  }
}

// 切换查看的某一天（月份跟随该天）
function selectReviewDay(dayKey) {
  reviewBrowserState.dayKey = dayKey;
  const selected = parseDayKey(dayKey);
  reviewBrowserState.month = new Date(selected.getFullYear(), selected.getMonth(), 1);
  if (sidebarViewMode === "reminder") {
    renderNoteList();
  }
}

function ensureReviewBrowserState(preferredDayKey = null) {
  const dayMap = getReviewDayMap();

  if (!reviewBrowserState.dayKey) {
    // 兜底初始化（例如启动后直接落在日记模式）：一律定位到今天
    resetReviewBrowserToToday();
  } else if (preferredDayKey && !dayMap.has(reviewBrowserState.dayKey) && dayMap.has(preferredDayKey)) {
    // 显式把当天仅剩的文件搬走后，跟随文件去新的一天
    reviewBrowserState.dayKey = preferredDayKey;
    const selected = parseDayKey(preferredDayKey);
    reviewBrowserState.month = new Date(selected.getFullYear(), selected.getMonth(), 1);
  } else if (!reviewBrowserState.month) {
    const selected = parseDayKey(reviewBrowserState.dayKey);
    reviewBrowserState.month = new Date(selected.getFullYear(), selected.getMonth(), 1);
  }
  // 注意：空白日（当天没有日记文件）允许停留，不强制跳转
  return dayMap;
}

// ---------- 侧边栏月历 ----------
function renderReviewSidebarCalendar(dayMap) {
  // 兜底初始化（侧边栏可能在浏览器状态未初始化时就进入日记模式）
  if (!reviewBrowserState.month || !reviewBrowserState.dayKey) {
    ensureReviewBrowserState();
  }

  const wrap = document.createElement("section");
  wrap.className = "review-side-calendar";

  const header = document.createElement("div");
  header.className = "review-side-calendar-header";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "review-side-calendar-nav";
  prevBtn.textContent = "‹";
  prevBtn.title = "上个月";
  prevBtn.setAttribute("aria-label", "上个月");
  prevBtn.addEventListener("click", () => {
    reviewBrowserState.month = new Date(
      reviewBrowserState.month.getFullYear(),
      reviewBrowserState.month.getMonth() - 1,
      1,
    );
    renderNoteList();
  });

  const monthLabel = document.createElement("strong");
  monthLabel.className = "review-side-calendar-title";
  monthLabel.textContent = `${reviewBrowserState.month.getFullYear()}年${reviewBrowserState.month.getMonth() + 1}月`;

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "review-side-calendar-nav";
  nextBtn.textContent = "›";
  nextBtn.title = "下个月";
  nextBtn.setAttribute("aria-label", "下个月");
  nextBtn.addEventListener("click", () => {
    reviewBrowserState.month = new Date(
      reviewBrowserState.month.getFullYear(),
      reviewBrowserState.month.getMonth() + 1,
      1,
    );
    renderNoteList();
  });

  const todayBtn = document.createElement("button");
  todayBtn.type = "button";
  todayBtn.className = "review-side-calendar-today";
  todayBtn.textContent = "今天";
  todayBtn.title = "回到今天";
  todayBtn.addEventListener("click", () => {
    // 空白日也允许停留，直接选中今天
    selectReviewDay(toLocalDateKey(new Date()));
  });

  header.append(prevBtn, monthLabel, nextBtn, todayBtn);

  const weekRow = document.createElement("div");
  weekRow.className = "review-side-calendar-week";
  for (const label of ["一", "二", "三", "四", "五", "六", "日"]) {
    const cell = document.createElement("span");
    cell.textContent = label;
    weekRow.append(cell);
  }

  const grid = document.createElement("div");
  grid.className = "review-side-calendar-grid";

  const year = reviewBrowserState.month.getFullYear();
  const month = reviewBrowserState.month.getMonth();
  const firstDay = new Date(year, month, 1);
  // 周一开头：把周日(0)换算到末尾
  const leadingBlanks = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayKey = toLocalDateKey(new Date());

  for (let i = 0; i < leadingBlanks; i++) {
    grid.append(document.createElement("span"));
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const dayKey = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const hasFiles = dayMap.has(dayKey);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = `review-side-calendar-day${hasFiles ? " has-files" : " is-blank"}${dayKey === reviewBrowserState.dayKey ? " is-selected" : ""}${dayKey === todayKey ? " is-today" : ""}`;
    cell.dataset.dayKey = dayKey;
    cell.textContent = String(day);
    if (hasFiles) {
      const count = dayMap.get(dayKey);
      const total = count.notes.length + count.files.length;
      cell.title = `${formatReviewDayTitle(dayKey)}（${total} 个文件）`;
      cell.append(document.createElement("i"));
    } else {
      cell.title = `${formatReviewDayTitle(dayKey)}（还没有日记文件，点击可新建到当天）`;
    }
    cell.addEventListener("click", () => {
      selectReviewDay(dayKey);
    });
    grid.append(cell);
  }

  wrap.append(header, weekRow, grid);
  return wrap;
}

// ---------- 侧边栏日记面板 ----------
function renderReviewSidebarPanel() {
  const wrap = document.createElement("div");
  wrap.className = "review-panel";
  const dayMap = getReviewDayMap();
  wrap.append(renderReviewSidebarCalendar(dayMap));
  wrap.append(renderReviewPanelDayBar(dayMap));
  wrap.append(renderReviewPanelReminders());
  wrap.append(renderReviewPanelFileList(dayMap));
  return wrap;
}

// 当天头部：‹ 日期 › N 个文件 + 新建到当天
function renderReviewPanelDayBar(dayMap) {
  const bar = document.createElement("div");
  bar.className = "review-panel-bar";

  const dayKeys = [...dayMap.keys()];
  const currentIndex = dayKeys.indexOf(reviewBrowserState.dayKey);
  const prevDayKey = currentIndex > 0
    ? dayKeys[currentIndex - 1]
    : (currentIndex === -1
      ? (dayKeys.filter((key) => key < reviewBrowserState.dayKey).pop() || null)
      : null);
  const nextDayKey = currentIndex >= 0 && currentIndex < dayKeys.length - 1
    ? dayKeys[currentIndex + 1]
    : (currentIndex === -1
      ? (dayKeys.find((key) => key > reviewBrowserState.dayKey) || null)
      : null);

  const nav = document.createElement("div");
  nav.className = "review-panel-nav";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "review-panel-arrow";
  prevBtn.textContent = "‹";
  prevBtn.title = "上一个有文件的日期";
  prevBtn.disabled = !prevDayKey;
  prevBtn.addEventListener("click", () => {
    if (prevDayKey) {
      selectReviewDay(prevDayKey);
    }
  });

  const title = document.createElement("strong");
  title.className = "review-panel-title";
  title.textContent = formatReviewDayShort(reviewBrowserState.dayKey);
  title.title = formatReviewDayTitle(reviewBrowserState.dayKey);

  const day = dayMap.get(reviewBrowserState.dayKey);
  const counter = document.createElement("span");
  counter.className = "review-panel-counter";
  counter.textContent = day
    ? `${day.notes.length + day.files.length} 个文件`
    : "空白日";

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "review-panel-arrow";
  nextBtn.textContent = "›";
  nextBtn.title = "下一个有文件的日期";
  nextBtn.disabled = !nextDayKey;
  nextBtn.addEventListener("click", () => {
    if (nextDayKey) {
      selectReviewDay(nextDayKey);
    }
  });

  const createBtn = document.createElement("button");
  createBtn.type = "button";
  createBtn.className = "review-panel-create";
  createBtn.textContent = "+ 新建";
  createBtn.title = "在日记文件夹里新建笔记，并归到当前查看的这一天";
  createBtn.addEventListener("click", () => {
    createReviewNoteForDay(reviewBrowserState.dayKey);
  });

  nav.append(prevBtn, title, counter, nextBtn, createBtn);

  bar.append(nav);
  return bar;
}

// ---------- 按天设置提醒 ----------
// 提醒单位是「天」：给这一天的日记排一个提醒日，到那天由主进程推当天内容。
function getTomorrowDateKey() {
  const today = new Date();
  return toLocalDateKey(new Date(
    today.getFullYear(), today.getMonth(), today.getDate() + 1));
}

function runDayReminderAction(promise, button) {
  button.disabled = true;
  promise
    .then(() => refreshAppSettingsAndRender())
    .catch((error) => {
      window.showErrorToast?.(error, "设置提醒失败");
      alert(error.message || "设置提醒失败");
    })
    .finally(() => {
      button.disabled = false;
    });
}

function renderReviewPanelReminders() {
  const box = document.createElement("div");
  box.className = "review-panel-reminders";
  const dayKey = reviewBrowserState.dayKey;
  const records = (appSettings?.dayReminders || [])
    .filter((item) => item.dayKey === dayKey)
    .sort((a, b) => a.date.localeCompare(b.date));

  const head = document.createElement("div");
  head.className = "review-panel-reminders-head";

  const label = document.createElement("span");
  label.className = "review-panel-reminders-label";
  label.textContent = "提醒";

  // 提醒日历（月历 + 当天安排）不再是独立 Tab，改成这里的弹窗入口。
  const calendarButton = document.createElement("button");
  calendarButton.type = "button";
  calendarButton.className = "review-reminder-calendar-button";
  calendarButton.textContent = "日历";
  calendarButton.title = "按月查看哪天有提醒";
  calendarButton.setAttribute("aria-label", "打开提醒日历");
  calendarButton.addEventListener("click", () => openReviewOverviewDialog("calendar"));

  const input = document.createElement("input");
  input.type = "date";
  input.className = "review-reminder-date-input";
  input.value = getTomorrowDateKey();
  input.min = toLocalDateKey(new Date());
  input.title = "给这一天的日记选一个提醒日";
  input.addEventListener("click", (event) => event.stopPropagation());

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "review-reminder-add";
  addBtn.textContent = "+ 提醒";
  addBtn.title = "到那天提醒你查看这一天的全部内容";
  addBtn.addEventListener("click", () => {
    if (!input.value) {
      return;
    }
    runDayReminderAction(
      window.noticeNote.addDayReminder(dayKey, input.value),
      addBtn
    );
  });

  // 空状态并入标题行：没有提醒日时不留一行空白，整块只有两行
  head.append(label);
  if (records.length === 0) {
    const hint = document.createElement("span");
    hint.className = "review-panel-reminders-empty";
    hint.textContent = "还没排提醒日";
    head.append(hint);
  }
  head.append(calendarButton);

  // 日期 + 提交放在同一行：head 只放标题与次级动作，避免窄侧栏里挤成三行
  const row = document.createElement("div");
  row.className = "review-panel-reminders-row";
  row.append(input, addBtn);

  box.append(head, row);

  if (records.length > 0) {
    const chips = document.createElement("div");
    chips.className = "review-panel-reminders-chips";
    for (const record of records) {
      const chip = document.createElement("span");
      chip.className = `review-reminder-chip${record.done ? " is-done" : ""}`;
      chip.textContent = formatReviewDayShort(record.date);
      chip.title = record.done ? "已提醒过" : "待提醒";

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "review-reminder-chip-remove";
      remove.textContent = "×";
      remove.title = "取消这个提醒";
      remove.addEventListener("click", () => {
        runDayReminderAction(
          window.noticeNote.removeDayReminder(record.id),
          remove
        );
      });
      chip.append(remove);
      chips.append(chip);
    }
    box.append(chips);
  }
  return box;
}

// 当天文件列表：同一天的文件一律平级，按最近修改排序；每项带归天日期控件
// 当天文件列表：同一天的文件一律平级。默认按最近修改排序，拖过之后按手动顺序；
// 每项带归天日期控件，并挂一个拖拽手柄（手柄只在日记面板这里出现）。
// 拖拽状态只记「哪一天的哪一个」，跨天不响应：顺序是按天存的。
let reviewFileDrag = null;

// 有手动顺序就按它排；没登记过的排在后面，彼此保持默认顺序（sort 稳定）。
function sortReviewDayEntries(entries, order) {
  if (!Array.isArray(order) || order.length === 0) {
    return entries;
  }
  const rank = new Map(order.map((key, index) => [key, index]));
  const rankOf = (key) => (rank.has(key) ? rank.get(key) : Number.MAX_SAFE_INTEGER);
  return [...entries].sort((a, b) => rankOf(a.key) - rankOf(b.key));
}

async function commitReviewDayFileOrder(dayKey, dragKey, targetKey, position) {
  try {
    const result = await window.noticeNote.reorderReviewDayFile(
      dayKey,
      dragKey,
      targetKey,
      position,
    );
    if (result?.reviewDayOrder) {
      appSettings = { ...(appSettings || {}), reviewDayOrder: result.reviewDayOrder };
    }
    renderNoteList();
  } catch (error) {
    console.error("调整日记顺序失败:", error);
    alert(error.message || "调整顺序失败");
  }
}

function bindReviewDayFileReorder(item, dayKey, key) {
  item.addEventListener("dragover", (event) => {
    const drag = reviewFileDrag;
    if (!drag || drag.dayKey !== dayKey || drag.key === key) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const edge = getDropEdge(event, item) === "before" ? "before" : "after";
    item.classList.remove("drop-before", "drop-after");
    item.classList.add(edge === "before" ? "drop-before" : "drop-after");
  });
  item.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && item.contains(event.relatedTarget)) {
      return;
    }
    item.classList.remove("drop-before", "drop-after");
  });
  item.addEventListener("drop", async (event) => {
    const drag = reviewFileDrag;
    if (!drag || drag.dayKey !== dayKey || drag.key === key) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const position = item.classList.contains("drop-before") ? "before" : "after";
    item.classList.remove("drop-before", "drop-after");
    await commitReviewDayFileOrder(dayKey, drag.key, key, position);
  });
}

function renderReviewPanelFileList(dayMap) {
  const list = document.createElement("div");
  list.className = "review-panel-files";
  const dayKey = reviewBrowserState.dayKey;
  const day = dayMap.get(dayKey) || { notes: [], files: [] };

  // 默认顺序就是接口算基准的那个顺序：笔记按修改时间倒序在前，资源文件接在后面。
  const entries = [
    ...[...day.notes]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((note) => ({ key: `note:${note.id}`, type: "note", item: note })),
    ...day.files.map((file) => ({ key: `file:${file.id}`, type: "file", item: file })),
  ];
  const ordered = sortReviewDayEntries(entries, appSettings?.reviewDayOrder?.[dayKey]);

  for (const entry of ordered) {
    const drag = {
      key: entry.key,
      onStart: () => {
        reviewFileDrag = { dayKey, key: entry.key };
      },
      onEnd: () => {
        reviewFileDrag = null;
        clearSidebarDropMarks();
      },
    };

    let node;
    if (entry.type === "note") {
      const note = entry.item;
      node = createReviewDayItem({
        label: note.title || "未命名笔记",
        meta: `修改 ${formatListDateTime(note.updatedAt)}`,
        badge: (note.fileType || "md").toUpperCase(),
        active: note.id === activeNoteId,
        onClick: () => selectNote(note.id).catch((error) => window.showErrorToast?.(error, "操作失败")),
        extra: createReviewDateControl(note),
        entry: { type: "note", id: note.id },
        drag,
      });
    } else {
      const file = entry.item;
      node = createReviewDayItem({
        label: file.name,
        meta: `${formatFileSize(file.size)} · 修改 ${formatListDateTime(file.updatedAt)}`,
        badge: file.typeLabel,
        active: file.id === activeResourceId || file.id === activePdfId,
        onClick: file.canOpen
          ? () => selectResourceFile(file.id).catch((error) => window.showErrorToast?.(error, "操作失败"))
          : null,
        extra: createReviewFileDateControl(file),
        entry: { type: "file", id: file.id },
        drag,
      });
    }
    bindReviewDayFileReorder(node, dayKey, entry.key);
    list.append(node);
  }

  if (list.childElementCount === 0) {
    const empty = document.createElement("p");
    empty.className = "note-list-empty";
    empty.textContent = dayMap.size === 0
      ? "日记文件夹还是空的——点上方「+ 新建」把新笔记归到这一天"
      : "这一天还没有日记文件——点上方「+ 新建」新建一篇";
    list.append(empty);
  }

  return list;
}

// ---------- 提醒排期（标题栏小按钮 → 弹窗）----------
// 提醒排期列表不短，塞进 ~300px 宽的侧边栏只能把标题截断，所以改成弹窗看全。
const REVIEW_OVERVIEW_KINDS = {
  schedule: {
    label: "提醒排期",
    unit: "个",
    empty: "还没有排提醒日。在上方「提醒」里点「+ 提醒」。",
  },
  calendar: {
    label: "提醒日历",
    unit: "项",
    empty: "",
  },
};

let reviewOverviewDialog = null;

// 同一个按钮再点一次就收起。
function openReviewOverviewDialog(kind) {
  if (!REVIEW_OVERVIEW_KINDS[kind]) {
    return;
  }
  const togglingOff = reviewOverviewDialog?.kind === kind;
  closeReviewOverviewDialog();
  if (togglingOff) {
    return;
  }

  if (kind === "calendar") {
    // 每次打开都对齐到本月/今天，别停在很久以前翻过的月份。
    const today = new Date();
    reminderCalendarMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    selectedReminderDate = toLocalDateKey(today);
    reminderExpandedEntry = "";
  }

  const overlay = document.createElement("div");
  overlay.className = "review-overview-dialog";
  overlay.tabIndex = -1;

  const content = document.createElement("div");
  content.className = "review-overview-dialog-content";
  content.setAttribute("role", "dialog");
  content.setAttribute("aria-modal", "true");
  content.setAttribute("aria-labelledby", "reviewOverviewHeading");

  const head = document.createElement("div");
  head.className = "review-overview-dialog-head";
  const heading = document.createElement("strong");
  heading.id = "reviewOverviewHeading";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "review-overview-dialog-close";
  closeButton.textContent = "×";
  closeButton.title = "关闭";
  closeButton.setAttribute("aria-label", "关闭");
  head.append(heading, closeButton);

  const body = document.createElement("div");
  body.className = "review-overview-dialog-body";
  content.append(head, body);
  overlay.append(content);
  document.body.append(overlay);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) {
      closeReviewOverviewDialog();
    }
  });
  overlay.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeReviewOverviewDialog();
    }
  });
  closeButton.addEventListener("click", () => closeReviewOverviewDialog());

  reviewOverviewDialog = { overlay, content, heading, body, kind };
  renderReviewOverviewDialog();
  overlay.focus();
}

function closeReviewOverviewDialog() {
  if (!reviewOverviewDialog) {
    return;
  }
  reviewOverviewDialog.overlay.remove();
  reviewOverviewDialog = null;
}

// 弹窗开着时，改顺序 / 改日期 / 取消提醒都要就地刷新，不能让人对着旧数据继续点。
function refreshReviewOverviewDialog() {
  if (reviewOverviewDialog) {
    renderReviewOverviewDialog();
  }
}

function renderReviewOverviewDialog() {
  if (!reviewOverviewDialog) {
    return;
  }
  const { content, heading, body, kind } = reviewOverviewDialog;
  const meta = REVIEW_OVERVIEW_KINDS[kind];
  const records = (appSettings?.dayReminders || []).filter((record) => !record.done);
  const count = records.length;

  // 日历要宽一点，排期列表保持窄弹窗
  content.classList.toggle("is-calendar", kind === "calendar");
  body.innerHTML = "";

  if (kind === "calendar") {
    heading.textContent = meta.label;
    const scrollTop = body.scrollTop;
    body.append(
      createReminderCalendarView(() => {
        renderReviewOverviewDialog();
        body.scrollTop = scrollTop;
      }),
    );
    body.scrollTop = scrollTop;
    revealExpandedReminderEntry(body);
    return;
  }

  heading.textContent = `${meta.label}（${count} ${meta.unit}）`;
  if (count === 0) {
    body.append(createReviewOverviewEmpty(meta.empty));
    return;
  }
  body.append(renderReminderScheduleList(records, getReviewDayMap()));
}

function createReviewOverviewEmpty(text) {
  const hint = document.createElement("p");
  hint.className = "review-overview-empty";
  hint.textContent = text;
  return hint;
}

function renderReminderScheduleList(records, dayMap) {
  const todayKey = toLocalDateKey(new Date());
  const list = document.createElement("div");
  list.className = "review-schedule-list";
  for (const record of records) {
    list.append(renderReviewScheduleItem(record, dayMap, todayKey));
  }
  return list;
}

function renderReviewScheduleItem(record, dayMap, todayKey) {
  const day = dayMap.get(record.dayKey);
  const first = day?.notes?.[0] || day?.files?.[0] || null;
  const title = first?.title || first?.name || "内容已不在日记文件夹";

  const row = document.createElement("div");
  row.className = "review-schedule-item";

  const head = document.createElement("div");
  head.className = "review-schedule-head";
  const dateLabel = document.createElement("strong");
  dateLabel.textContent = formatReviewDayShort(record.date);
  const arrow = document.createElement("span");
  arrow.className = "review-schedule-arrow";
  arrow.textContent = "→";
  const target = document.createElement("span");
  target.className = "review-schedule-target";
  target.textContent = `${formatReviewDayShort(record.dayKey)} ${title}`;
  target.title = `${formatReviewDayTitle(record.dayKey)} · ${title}`;
  head.append(dateLabel, arrow, target);

  const footer = document.createElement("div");
  footer.className = "review-schedule-footer";
  const input = document.createElement("input");
  input.type = "date";
  input.className = "review-schedule-date";
  input.value = record.date;
  input.min = todayKey;
  input.title = "改到哪一天提醒";
  input.addEventListener("change", () => {
    runReminderDateChange(record, input.value, input);
  });
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "review-schedule-remove";
  remove.textContent = "取消";
  remove.title = "取消这个提醒";
  remove.addEventListener("click", () => runReminderRemove(record.id, remove));
  footer.append(input, remove);

  row.append(head, footer);
  return row;
}

async function runReminderDateChange(record, date, input) {
  if (!date || date === record.date) {
    return;
  }
  input.disabled = true;
  try {
    await window.noticeNote.updateDayReminderDate(record.id, date);
    await refreshAppSettingsAndRender();
    refreshReviewOverviewDialog();
    window.showToast?.(`已改到 ${formatReviewDayShort(date)}`, "success");
  } catch (error) {
    window.showErrorToast?.(error, "改提醒日期失败");
    input.value = record.date;
    input.disabled = false;
  }
}

async function runReminderRemove(id, button) {
  button.disabled = true;
  try {
    await window.noticeNote.removeDayReminder(id);
    await refreshAppSettingsAndRender();
    refreshReviewOverviewDialog();
  } catch (error) {
    window.showErrorToast?.(error, "取消提醒失败");
    button.disabled = false;
  }
}

// 归天控件：原生日期选择器 + 恢复创建时间按钮
function createReviewDateControl(note) {
  return createReviewDateControlInner(
    note,
    note.reviewDate || getNoteReviewDayKey(note) || "",
    (dayKey, onFailure) => applyReviewDate(note, dayKey, onFailure)
  );
}

function createReviewFileDateControl(file) {
  return createReviewDateControlInner(
    file,
    file.reviewDate || getFileReviewDayKey(file) || "",
    (dayKey, onFailure) => applyReviewFileDate(file, dayKey, onFailure)
  );
}

function createReviewDateControlInner(entry, currentDay, onApply) {
  const wrap = document.createElement("span");
  wrap.className = "review-date-control";

  const label = document.createElement("span");
  label.className = "review-date-control-label";
  label.textContent = "归到";

  const input = document.createElement("input");
  input.type = "date";
  input.className = "review-date-input";
  input.value = currentDay;
  input.title = "更改这个文件归属于哪一天";
  input.addEventListener("click", (event) => event.stopPropagation());
  // 失败时把控件值回弹到旧日期，避免界面显示一个其实没保存成功的新值（R11）。
  const restoreValue = () => {
    input.value = currentDay;
  };
  input.addEventListener("change", () => {
    const value = input.value.trim();
    onApply(value || null, restoreValue);
  });

  wrap.append(label, input);

  if (entry.reviewDate) {
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "review-date-reset";
    reset.textContent = "↺";
    reset.title = "恢复按创建时间归天";
    reset.addEventListener("click", (event) => {
      event.stopPropagation();
      onApply(null, restoreValue);
    });
    wrap.append(reset);
  }

  return wrap;
}

function applyReviewDate(note, dayKey, onFailure = null) {
  return window.noticeNote
    .setReviewDate({ type: "note", id: note.id }, dayKey)
    .then(() => refreshAppSettingsAndRender(dayKey))
    .catch((error) => {
      window.showErrorToast?.(error, "改归天日期失败");
      onFailure?.();
    });
}

function applyReviewFileDate(file, dayKey, onFailure = null) {
  return window.noticeNote
    .setReviewDate({ type: "file", id: file.id }, dayKey)
    .then(() => refreshAppSettingsAndRender(dayKey))
    .catch((error) => {
      window.showErrorToast?.(error, "改归天日期失败");
      onFailure?.();
    });
}

// 归天只走列表里的日期控件：右键菜单不再提供入口。
// 这里曾有一个 prompt 版「设置归天日期」，与控件改的是同一个字段，
// 两个入口并存只会让人以为它们是两件事。
async function createReviewNoteForDay(dayKey) {
  let folderId = getReviewFolderId();
  if (!folderId) {
    // 主进程启动时会确保 .study_notice 存在；这里再拉一次文件夹列表兜底
    // （切换存储位置后渲染层可能还拿着旧列表），失败则给出可读提示而不是静默返回。
    try {
      const nextFolders = await window.noticeNote.listFolders();
      if (Array.isArray(nextFolders)) {
        folders = nextFolders;
      }
      folderId = getReviewFolderId();
    } catch (error) {
      window.showErrorToast?.(error, "刷新文件夹列表失败");
    }
  }
  if (!folderId) {
    window.showErrorToast?.(
      new Error("未找到日记目录 .study_notice，请点资料库刷新后重试"),
      "新建到当天失败",
    );
    return;
  }
  try {
    const note = await window.noticeNote.createNote(folderId);
    await window.noticeNote.setReviewDate({ type: "note", id: note.id }, dayKey);
    await selectNote(note.id);
    refreshAppSettingsAndRender();
  } catch (error) {
    window.showErrorToast?.(error, "新建到当天失败");
  }
}
