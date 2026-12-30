// 记忆卡视图：SM-2 间隔重复的界面与交互。
// 调度全部在主进程（ipc/memory-cards.js → main.js → lib/sm2-scheduler.js），
// 渲染层只负责展示快照和把评分回传，保证「界面看到的间隔」和「真正落盘的间隔」同源。
//
// 数据文件：notesPath/.memory_card/cards.json 与 settings.json。

const MEMORY_STATE_LABELS = {
  new: "新卡",
  learning: "学习中",
  review: "复习",
  relearning: "重学"
};

const MEMORY_RATING_KEYS = {
  "1": "again",
  "2": "hard",
  "3": "good",
  "4": "easy"
};

const MEMORY_RATING_LABELS = {
  again: "重来",
  hard: "困难",
  good: "良好",
  easy: "简单"
};

// AI 判定是否可用：快照里由主进程带上（key 配置好了才算）。
// 不可用时整条作答链路收起，退回原来的手动四档，保证断网也能复习。
function isMemoryAiReady() {
  return Boolean(memorySnapshot?.aiJudge?.configured);
}

// 类型名规则和 lib/memory-types.js 保持一致（渲染层是经典脚本，引不到 CommonJS，
// 这里保留一份同样规则的轻量实现；落盘前主进程还会再规范化一次）。
const MEMORY_TYPE_MAX_LENGTH = 24;
const MEMORY_TYPE_MAX_COUNT = 12;

const MEMORY_DEFAULT_SETTINGS_INPUT = {
  studyOrder: "sequential",
  learningSteps: "1 10",
  graduatingInterval: 1,
  easyInterval: 4,
  startingEase: 250,
  maximumInterval: 36500,
  easyBonus: 130,
  intervalModifier: 100,
  relearningSteps: "10",
  newInterval: 0,
  minimumInterval: 1,
  newCardsPerDay: 20
};

function getMemoryCardById(cardId) {
  if (!cardId) {
    return null;
  }
  return (memorySnapshot?.cards || []).find((card) => card.id === cardId) || null;
}

// 到期文案（「1 分钟」「5 天」）是主进程按取快照那一刻算好的字符串，只显示不重算的话，
// 分钟级步骤走完了界面还停在「1 分钟」，「开始学习（N）」也不会把卡放回队列——
// 得手动点一下「记忆」才刷新。这里每 5 秒自己走一遍文案，真有卡到点就重取快照。
//
// 文案不另写一套格式：用渲染层已加载的同一份 describeGap / isCardDue（UMD，见 index.html），
// 免得界面说「还剩 2 分钟」而主进程按 1 分钟排队。
const MEMORY_DUE_TICK_MS = 5000;
let memoryDueTimer = null;
let memoryDueRefreshing = false;

function getMemoryScheduler() {
  return window.NoticeNoteSm2Scheduler || null;
}

function memoryGapText(card, now = Date.now()) {
  const scheduler = getMemoryScheduler();
  if (!scheduler) {
    return card.dueLabel || "—";
  }
  if (card.state === "new") {
    return "未开始";
  }
  return scheduler.isCardDue(card, now) ? "现在" : scheduler.describeGap(card.dueAt, now);
}

function memoryStateText(card) {
  return MEMORY_STATE_LABELS[card.state] || card.state;
}

// 学习页信息行：状态 · 还剩多久 · 前两个类型
function memoryStudyMetaText(card, now = Date.now()) {
  const cardTypes = card.types || [];
  const typeSuffix = cardTypes.length
    ? ` · ${cardTypes.slice(0, 2).join("、")}${cardTypes.length > 2 ? "…" : ""}`
    : "";
  return `${memoryStateText(card)} · ${memoryGapText(card, now)}${typeSuffix}`;
}

// 侧栏条目右侧的到期文案：新卡左侧状态已经写着「新卡」，不再重复「未开始」；
// 其余卡片只留「现在 / 22 天 / 10 分钟」。到期时由 is-due 标成强调色。
function memorySidebarMetaText(card, now = Date.now()) {
  if (!card || card.state === "new") {
    return "";
  }
  return memoryGapText(card, now);
}

// 侧栏条目是否到点：和显示的文案同源，避免界面说「现在」却没有高亮。
function isMemorySidebarGapDue(card, now = Date.now()) {
  return Boolean(card) && card.state !== "new" && memoryGapText(card, now) === "现在";
}

function getMemoryQueueIds() {
  const queue = memorySnapshot?.queue;
  if (!queue) {
    return [];
  }
  return [...queue.learning, ...queue.due, ...queue.newCards];
}

function normalizeMemoryTypeName(value) {
  return String(value == null ? "" : value)
    .trim()
    .replace(/^#+/, "")
    .trim()
    .slice(0, MEMORY_TYPE_MAX_LENGTH);
}

// 所有快照统一从这里进内存：顺带镜像主进程的「按类型学习」筛选，
// 免得哪条链路漏同步，切换条和列表对不上。
function applyMemorySnapshot(snapshot) {
  memorySnapshot = snapshot;
  memoryTypeFilter = (snapshot && snapshot.type) || null;
  return snapshot;
}

// 快照对应哪一天。间隔按本地日切算，所以跨天后「今日待复习 / 新卡」都会变，
// 缓存不能跨天复用，否则早上打开还显示昨晚的数字。
let memorySnapshotDay = "";

function currentMemoryDayStamp() {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

async function ensureMemorySnapshot(force = false) {
  const dayChanged = memorySnapshotDay !== currentMemoryDayStamp();
  if (memorySnapshot && !force && !dayChanged) {
    return memorySnapshot;
  }
  if (!window.noticeNote?.listMemoryCards) {
    throw new Error("当前版本不支持记忆卡");
  }
  memorySnapshotDay = currentMemoryDayStamp();
  return applyMemorySnapshot(await window.noticeNote.listMemoryCards());
}

// 到点检测：快照里的 isDue 是取快照那一刻的判断，和现在不一致，
// 说明有卡刚好走到期了——队列、统计、「开始学习（N）」都得跟着重算。
function hasMemoryDueCrossed(now) {
  const scheduler = getMemoryScheduler();
  if (!scheduler || !memorySnapshot) {
    return false;
  }
  return memorySnapshot.cards.some((card) => scheduler.isCardDue(card, now) !== Boolean(card.isDue));
}

// 只改文案，不重建列表：每 5 秒重画一次侧栏会把滚动位置和焦点一起甩掉。
function syncMemoryDueText(now) {
  if (!memorySnapshot) {
    return;
  }
  if (memoryView && !memoryView.hidden && memoryViewMode === "study") {
    const card = getMemoryCardById(memoryCurrentCardId);
    if (card) {
      const text = memoryStudyMetaText(card, now);
      if (memoryCardMeta && memoryCardMeta.textContent !== text) {
        memoryCardMeta.textContent = text;
      }
    }
  }
  if (!noteList || sidebarViewMode !== "memory") {
    return;
  }
  // 卡多时逐条 find 是 O(n²)，这里先建一次索引。
  const cardsById = new Map((memorySnapshot.cards || []).map((card) => [card.id, card]));
  for (const item of noteList.querySelectorAll("[data-memory-card-id]")) {
    const card = cardsById.get(item.dataset.memoryCardId);
    const meta = item.querySelector(".memory-sidebar-item-meta");
    if (!card || !meta) {
      continue;
    }
    const text = memorySidebarMetaText(card, now);
    if (meta.textContent !== text) {
      meta.textContent = text;
    }
    meta.classList.toggle("is-due", isMemorySidebarGapDue(card, now));
  }
}

async function refreshMemoryDueSnapshot() {
  if (memoryDueRefreshing) {
    return;
  }
  memoryDueRefreshing = true;
  try {
    await ensureMemorySnapshot(true);
  } catch (error) {
    console.error("刷新记忆卡到期状态失败:", error);
    return;
  } finally {
    memoryDueRefreshing = false;
  }
  if (sidebarViewMode === "memory") {
    renderMemorySidebar();
  }
  if (!memoryView || memoryView.hidden) {
    return;
  }
  // 正在编辑卡片或改参数时只刷统计，和「切回窗口」那条链路同一个尺度。
  if (memoryViewMode === "study") {
    renderMemoryView();
  } else {
    renderMemoryStats();
  }
}

function tickMemoryDue() {
  if (!memorySnapshot || memoryDueRefreshing) {
    return;
  }
  if (memoryView && memoryView.hidden) {
    return;
  }
  // 判定进行中不插队：这会儿重画会把「判定中」的按钮和输入状态冲掉。
  if (memoryJudgeState === "judging") {
    return;
  }
  const now = Date.now();
  syncMemoryDueText(now);
  if (hasMemoryDueCrossed(now)) {
    refreshMemoryDueSnapshot();
  }
}

function startMemoryDueTicker() {
  stopMemoryDueTicker();
  // 拿不到调度器就不起定时器：文案退回快照里的值，行为和以前一致。
  if (!getMemoryScheduler()) {
    return;
  }
  memoryDueTimer = window.setInterval(tickMemoryDue, MEMORY_DUE_TICK_MS);
}

function stopMemoryDueTicker() {
  if (memoryDueTimer) {
    window.clearInterval(memoryDueTimer);
    memoryDueTimer = null;
  }
}

async function openMemoryView() {
  setSidebarViewMode("memory", false);
  renderBreadcrumb();
  memoryView.hidden = false;
  editorPanel.hidden = true;
  pdfViewer.hidden = true;
  fileViewer.hidden = true;
  syncWorkspaceTabsVisibility();
  memoryViewMode = "study";
  // 每次进视图都重取一次：跨天、外部改过文件、切换笔记库后都能立刻对齐。
  await ensureMemorySnapshot(true);
  // 当前卡可能已经不在待学队列里（别处复习过、同步后 dueAt 推后、跨天重排）。
  // 还停在它上面就是「明明复习过，点记忆还是这道」：换成本轮第一张。
  const queueIds = getMemoryQueueIds();
  if (queueIds.length > 0 && !queueIds.includes(memoryCurrentCardId)) {
    memoryCurrentCardId = queueIds[0];
  } else if (!getMemoryCardById(memoryCurrentCardId)) {
    // 队列空（今天都复习完了）时保留手上的卡，别跌进「还没有记忆卡」的空态。
    memoryCurrentCardId = queueIds[0] || memorySnapshot.cards[0]?.id || null;
  }
  memoryRevealed = false;
  resetMemoryJudgeState();
  renderNoteList();
  renderMemoryView();
  // 视图开着就一直盯着到期时间：分钟级步骤不该靠「再点一下记忆」才刷新。
  startMemoryDueTicker();
  focusMemoryAnswerInput();
  loadMemoryAnswersForCard(memoryCurrentCardId);
}

// 离开记忆视图时恢复原来的编辑器/阅读器，由 editor.js 的 renderEditor 统一接管。
function closeMemoryView() {
  if (!memoryView || memoryView.hidden) {
    return;
  }
  stopMemoryDueTicker();
  // 模态框挂在 body 上，不跟着视图隐藏，得显式收掉。
  if (memoryMnemonicDialog?.open) {
    memoryMnemonicDialog.close();
  }
  memoryView.hidden = true;
  syncWorkspaceTabsVisibility();
  memoryViewMode = "study";
  memoryRevealed = false;
  resetMemoryJudgeState();
  memoryAnswersExpanded = false;
  memoryCompareEntryId = null;
  renderEditor();
}

function renderMemoryStats() {
  if (!memoryStatsBar) {
    return;
  }
  const stats = memorySnapshot?.stats;
  const items = [
    ["张卡片", stats?.total ?? 0],
    ["待复习", stats?.dueCount ?? 0, (stats?.dueCount ?? 0) > 0],
    ["学习中", stats?.learningCount ?? 0],
    ["新卡", stats?.newCount ?? 0],
    ["今日已复习", stats?.reviewedToday ?? 0]
  ];
  memoryStatsBar.innerHTML = "";
  for (const [label, value, highlighted] of items) {
    const cell = document.createElement("div");
    cell.className = "memory-stat";
    if (highlighted) {
      cell.classList.add("is-highlight");
    }
    const strong = document.createElement("strong");
    strong.textContent = String(value);
    const span = document.createElement("span");
    span.textContent = label;
    cell.append(strong, span);
    memoryStatsBar.append(cell);
  }
}

// 类型树弹层的 UI 状态：展开过哪些节点（存 full 路径小写）、弹层开着没有。
// 只活在渲染层，不落盘；切走再回来时展开记录还在，不用重新点一遍。
const memoryTypeTreeExpanded = new Set();
let memoryTypePickerOpen = false;

function memoryTypeKey(value) {
  return String(value == null ? "" : value).trim().toLowerCase();
}

// 打开弹层时把当前筛选的祖先链展开，否则选中的叶子藏在折叠节点里，看不出自己在哪。
function expandMemoryTypeAncestors(typeName) {
  const name = String(typeName || "").trim();
  if (!name || !name.includes(".")) {
    return;
  }
  const parts = name.split(".");
  for (let i = 1; i < parts.length; i += 1) {
    memoryTypeTreeExpanded.add(memoryTypeKey(parts.slice(0, i).join(".")));
  }
}

function selectMemoryType(typeName) {
  memoryTypePickerOpen = false;
  // 点已经选中的那一项不重复请求，只把弹层收起来。
  if (memoryTypeKey(typeName) === memoryTypeKey(memoryTypeFilter)) {
    renderMemoryTypeBar();
    return;
  }
  setMemoryTypeFilter(typeName || null);
}

// 一个树节点：箭头只管展开，名称和空白处管筛选。
// 行用 div 而不是 button，因为箭头本身是 button，嵌套 button 不合法。
function createMemoryTypeRow(node) {
  const hasChildren = node.children.length > 0;
  const expanded = hasChildren && memoryTypeTreeExpanded.has(memoryTypeKey(node.full));

  const item = document.createElement("div");
  item.className = "memory-type-node";
  item.setAttribute("role", "treeitem");
  item.style.setProperty("--memory-type-depth", String(node.depth));
  if (hasChildren) {
    item.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  const row = document.createElement("div");
  row.className = "memory-type-row";
  if (memoryTypeKey(node.full) === memoryTypeKey(memoryTypeFilter)) {
    row.classList.add("is-active");
  }
  row.addEventListener("click", () => selectMemoryType(node.full));

  if (hasChildren) {
    const caret = document.createElement("button");
    caret.type = "button";
    caret.className = "memory-type-caret";
    caret.textContent = "▸";
    if (expanded) {
      caret.classList.add("is-open");
    }
    caret.setAttribute("aria-label", `${expanded ? "收起" : "展开"}${node.full}`);
    caret.addEventListener("click", (event) => {
      // 别让展开顺带把筛选也切了。
      event.stopPropagation();
      const key = memoryTypeKey(node.full);
      if (expanded) {
        memoryTypeTreeExpanded.delete(key);
      } else {
        memoryTypeTreeExpanded.add(key);
      }
      renderMemoryTypeBar();
    });
    row.append(caret);
  } else {
    const spacer = document.createElement("span");
    spacer.className = "memory-type-caret is-leaf";
    spacer.setAttribute("aria-hidden", "true");
    row.append(spacer);
  }

  const label = document.createElement("span");
  label.className = "memory-type-label";
  label.textContent = node.name;
  label.title = node.full;
  const count = document.createElement("small");
  count.className = "memory-type-count";
  count.textContent = String(node.count);
  row.append(label, count);
  item.append(row);

  if (hasChildren && expanded) {
    const group = document.createElement("div");
    group.className = "memory-type-children";
    group.setAttribute("role", "group");
    for (const child of node.children) {
      group.append(createMemoryTypeRow(child));
    }
    item.append(group);
  }
  return item;
}

// 类型筛选：类型名本来就是 '领域.主题.层级'，chip 平铺会随卡片增长铺满好几行，
// 换成「当前筛选 ▾」的树形弹层：点父节点筛整棵子树，点箭头只展开。
// 没有任何类型时整条隐藏（不给空牌组留一个孤零零的「全部」）。
// 只有学习页展示 —— 编辑/参数页切类型会把正在编辑的卡筛出去，没必要冒这个险。
function renderMemoryTypeBar() {
  if (!memoryTypeBar) {
    return;
  }
  const catalog = memorySnapshot?.types || [];
  const visible = memoryViewMode === "study" && catalog.length > 0;
  memoryTypeBar.hidden = !visible;
  if (!visible) {
    memoryTypeBar.innerHTML = "";
    memoryTypePickerOpen = false;
    return;
  }

  const tree = window.NoticeNoteMemoryTypes?.buildTypeTree(catalog) || [];
  memoryTypeBar.innerHTML = "";

  const picker = document.createElement("div");
  picker.className = "memory-type-picker";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "memory-type-trigger";
  trigger.setAttribute("aria-haspopup", "tree");
  trigger.setAttribute("aria-expanded", memoryTypePickerOpen ? "true" : "false");
  trigger.title = "按类型筛选";

  const triggerLabel = document.createElement("span");
  triggerLabel.className = "memory-type-trigger-label";
  triggerLabel.textContent = memoryTypeFilter || "全部类型";
  const triggerCount = document.createElement("small");
  triggerCount.className = "memory-type-trigger-count";
  triggerCount.textContent = String(memorySnapshot?.stats?.total ?? 0);
  const triggerCaret = document.createElement("span");
  triggerCaret.className = "memory-type-trigger-caret";
  triggerCaret.setAttribute("aria-hidden", "true");
  triggerCaret.textContent = "▾";
  if (memoryTypePickerOpen) {
    triggerCaret.classList.add("is-open");
  }
  trigger.append(triggerLabel, triggerCount, triggerCaret);
  trigger.addEventListener("click", () => {
    memoryTypePickerOpen = !memoryTypePickerOpen;
    if (memoryTypePickerOpen) {
      expandMemoryTypeAncestors(memoryTypeFilter);
    }
    renderMemoryTypeBar();
  });

  const popover = document.createElement("div");
  popover.className = "memory-type-popover";
  popover.hidden = !memoryTypePickerOpen;

  const allRow = document.createElement("button");
  allRow.type = "button";
  allRow.className = "memory-type-row is-all";
  if (!memoryTypeFilter) {
    allRow.classList.add("is-active");
  }
  const allLabel = document.createElement("span");
  allLabel.className = "memory-type-label";
  allLabel.textContent = "全部";
  const allCount = document.createElement("small");
  allCount.className = "memory-type-count";
  allCount.textContent = String(memorySnapshot?.stats?.allTotal ?? 0);
  allRow.append(allLabel, allCount);
  allRow.addEventListener("click", () => selectMemoryType(null));
  popover.append(allRow);

  if (tree.length > 0) {
    const treeBox = document.createElement("div");
    treeBox.className = "memory-type-tree";
    treeBox.setAttribute("role", "tree");
    treeBox.setAttribute("aria-label", "记忆卡类型");
    for (const node of tree) {
      treeBox.append(createMemoryTypeRow(node));
    }
    popover.append(treeBox);
  }

  picker.append(trigger, popover);
  memoryTypeBar.append(picker);

  // 弹层用 fixed：.memory-view 是 overflow:auto，absolute 会被容器裁掉、跟着内容滚。
  // 每次重建都重新贴到触发器下方，下方放不开就翻到上面。
  if (memoryTypePickerOpen) {
    const anchor = trigger.getBoundingClientRect();
    popover.style.top = `${Math.round(anchor.bottom + 6)}px`;
    popover.style.left = `${Math.round(anchor.left)}px`;
    const box = popover.getBoundingClientRect();
    const overflowRight = box.right - (window.innerWidth - 12);
    if (overflowRight > 0) {
      popover.style.left = `${Math.max(12, Math.round(anchor.left - overflowRight))}px`;
    }
    if (box.bottom > window.innerHeight - 12 && anchor.top > box.height + 18) {
      popover.style.top = `${Math.round(anchor.top - box.height - 6)}px`;
    }
  }
}

// 点弹层外面收起。监听只绑一次，不随重建增长；trigger 在 .memory-type-picker 里，不会被误关。
document.addEventListener("click", (event) => {
  if (!memoryTypePickerOpen) {
    return;
  }
  const target = event.target;
  if (target instanceof Element && target.closest(".memory-type-picker")) {
    return;
  }
  memoryTypePickerOpen = false;
  renderMemoryTypeBar();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !memoryTypePickerOpen) {
    return;
  }
  memoryTypePickerOpen = false;
  renderMemoryTypeBar();
});

// 弹层是 fixed 定位，容器一滚就和触发器错位，直接收起来比跟着跑更省事。
memoryView?.addEventListener("scroll", () => {
  if (!memoryTypePickerOpen) {
    return;
  }
  memoryTypePickerOpen = false;
  renderMemoryTypeBar();
}, { passive: true });

window.addEventListener("resize", () => {
  if (!memoryTypePickerOpen) {
    return;
  }
  memoryTypePickerOpen = false;
  renderMemoryTypeBar();
});

async function setMemoryTypeFilter(typeName) {
  if (!window.noticeNote?.filterMemoryCards) {
    return;
  }
  try {
    applyMemorySnapshot(await window.noticeNote.filterMemoryCards({ type: typeName || null }));
    memoryCurrentCardId = getMemoryQueueIds()[0] || memorySnapshot.cards[0]?.id || null;
    memoryRevealed = false;
    memoryCompareEntryId = null;
    memoryViewMode = "study";
    renderNoteList();
    renderMemoryView();
  } catch (error) {
    console.error("切换记忆卡类型失败:", error);
    window.showErrorToast?.(error, "切换类型失败");
  }
}

function renderMemoryStudyPanel() {
  let card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    const fallbackId = getMemoryQueueIds()[0] || null;
    card = getMemoryCardById(fallbackId);
    memoryCurrentCardId = card ? card.id : null;
  }
  if (!card) {
    memoryStudyPanel.hidden = true;
    memoryEmptyState.hidden = false;
    return;
  }

  memoryStudyPanel.hidden = false;
  memoryEmptyState.hidden = true;
  memoryCardMeta.textContent = memoryStudyMetaText(card);
  // 进度用「本轮第几张」表示，比单纯报总数更能说明还要点几次。
  const queueIds = getMemoryQueueIds();
  const index = queueIds.indexOf(card.id);
  memoryStageProgress.textContent = index >= 0
    ? `第 ${index + 1} / ${queueIds.length} 张`
    : "队列外";
  memoryCardFront.textContent = card.front || "（正面为空）";
  memoryCardBack.textContent = card.back || "（背面为空）";
  memoryCardBack.hidden = !memoryRevealed;
  // 助记只在答案面出现：问题面先看到线索，回忆就变成抄答案了。
  // 「助记」按钮一起收：光一个按钮留在问题面，本身就是「这题有线索」的暗示。
  const mnemonic = String(card.mnemonic || "").trim();
  memoryCardMnemonic.hidden = !memoryRevealed || !mnemonic;
  memoryCardMnemonicText.textContent = mnemonic;
  memoryMnemonicButton.hidden = !memoryRevealed;
  memoryMnemonicButton.title = mnemonic ? "编辑这张卡的助记" : "给这张卡写一条助记";

  const preview = card.preview || {};
  memoryPreviewAgain.textContent = preview.again?.label || "";
  memoryPreviewHard.textContent = preview.hard?.label || "";
  memoryPreviewGood.textContent = preview.good?.label || "";
  memoryPreviewEasy.textContent = preview.easy?.label || "";

  // 四个区域互斥：作答输入（只在问题面）/ 判定结果 / 手动四档（兜底或改判）/ 显示答案（无 AI 时）。
  renderMemoryAnswerZone(card);
  renderMemoryJudgeResultBar();
  renderMemoryCompare(card);
  renderMemoryAnswerHistory(card);
  renderMemoryStudyHint();
}

// 作答区：只在答案还没翻开时出现。看得见答案的地方不能让人回忆，否则等于抄。
// 提交 → 判定 → 才翻面，判定中转为禁用态，出结果后整块收起。
function renderMemoryAnswerZone(card) {
  if (!memoryAnswerZone) {
    return;
  }
  const aiReady = isMemoryAiReady();
  const showResult = memoryJudgeState === "result" || memoryJudgeState === "override";
  const showAnswerInput = aiReady && !showResult && !memoryRevealed;
  // 四档只在三种情况下出现：没配 AI（退回旧行为）、判定失败兜底、用户主动改判。
  const showRatingBar = memoryRevealed
    && (!aiReady || memoryJudgeState === "error" || memoryJudgeState === "override");
  // 配了 AI 就没有「先偷看再回答」这条路：答案由判定结果带出来。
  memoryRevealButton.hidden = memoryRevealed || aiReady;
  memoryAnswerZone.hidden = !showAnswerInput;
  memoryRatingBar.hidden = !showRatingBar;
  // 作答时卡片要让出高度：文本域跟着内容长高，62vh 的封顶会先把题干挤成一条缝。
  // 这是纯显示状态，翻面 / 出结果就撤掉，别让答案面还挂着放宽的卡片。
  memoryStudyPanel?.classList.toggle("is-answering", showAnswerInput);
  if (!showAnswerInput) {
    return;
  }

  // 草稿按卡片隔离：切卡才清空。后台重渲染（notes:changed、窗口 focus）
  // 不能把正在敲的内容冲掉，和编辑器面板同一个道理。
  if (memoryAnswerDraftCardId !== card.id) {
    memoryAnswerDraftCardId = card.id;
    memoryAnswerDraft = "";
  }
  if (memoryAnswerInput && memoryAnswerInput.value !== memoryAnswerDraft) {
    memoryAnswerInput.value = memoryAnswerDraft;
  }
  syncMemoryAnswerInputHeight();

  const judging = memoryJudgeState === "judging";
  if (memoryAnswerInput) {
    memoryAnswerInput.disabled = judging;
    memoryAnswerInput.placeholder = judging
      ? "正在等模型判断…"
      : "先别翻答案，用自己的话回忆一遍。点「提交判定」后才会看到答案。";
  }
  if (memoryAnswerSubmitButton) {
    memoryAnswerSubmitButton.disabled = judging;
    memoryAnswerSubmitButton.textContent = judging ? "判定中…" : "提交判定";
  }
  if (memoryAnswerHint) {
    memoryAnswerHint.textContent = judging
      ? "通常需要 1–4 秒"
      : "点「提交判定」提交 · Enter 换行 · 完全不会就写「不会」";
    memoryAnswerHint.classList.remove("is-error");
    memoryAnswerHint.hidden = false;
  }
  // 录音按卡片隔离：切卡收掉上一张没提交的；同一张卡重渲染则保留手上这段。
  resetMemoryVoiceForCard(card.id);
  renderMemoryVoiceUi();
}

// 作答框随内容长高：写长答案不用一直手动拖，也免得答案被框口切掉。
// 高度上限交给 CSS 的 max-height，超过就是文本域自己内部滚动——
// 这里只管「按内容撑开」，不重复算一遍上限。
function syncMemoryAnswerInputHeight() {
  if (!memoryAnswerInput) {
    return;
  }
  // 面板没显示时量到的是 0，别把高度写成 2px；等下次渲染会重新算
  if (memoryAnswerInput.offsetParent === null) {
    return;
  }
  // 先归零再量：不重置的话删掉几行后 scrollHeight 还是上次撑开的高度，缩不回去
  memoryAnswerInput.style.height = "auto";
  const borders = memoryAnswerInput.offsetHeight - memoryAnswerInput.clientHeight;
  memoryAnswerInput.style.height = `${memoryAnswerInput.scrollHeight + borders}px`;
}

// 新卡进来就把光标放进作答框：敲字不用先点一下。提交走「提交判定」按钮，
// 键盘只负责输入，避免写长答案时误触提交。
function focusMemoryAnswerInput() {
  if (!isMemoryAiReady() || memoryRevealed || memoryViewMode !== "study") {
    return;
  }
  window.setTimeout(() => {
    if (memoryRevealed || memoryViewMode !== "study" || memoryAnswerZone?.hidden) {
      return;
    }
    memoryAnswerInput?.focus({ preventScroll: true });
  }, 0);
}

// ---- 语音作答：录音 → 落盘 → 转写 → 回听 ------------------------------------
// 录音用 MediaRecorder（Electron 里就是 Chromium 自带的 opus 编码），说完点一下停止，
// 立刻把文件交给主进程落盘换 audioId；转写失败也不影响提交——手写整段照样能判，
// 录音只是多出来的一个入口，不是必经之路。
// 格式顺序跟 lib/asr.js 的 VOICE_MIME_CANDIDATES 保持一致（那边负责白名单与扩展名）。
const MEMORY_VOICE_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4"
];
const MEMORY_VOICE_MAX_MS = 5 * 60 * 1000;

let memoryVoiceRecorder = null;
let memoryVoiceStream = null;
let memoryVoiceChunks = [];
let memoryVoiceStartedAt = 0;
let memoryVoiceTickTimer = null;
let memoryVoiceClip = null;
let memoryVoiceBlobUrl = "";
let memoryVoiceCardId = null;
let memoryVoiceRecording = false;
let memoryVoiceTranscribing = false;

function formatMemoryVoiceTime(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = Math.floor(total % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function setMemoryVoiceStatus(text, tone) {
  if (!memoryVoiceStatus) {
    return;
  }
  memoryVoiceStatus.textContent = text || "";
  memoryVoiceStatus.dataset.tone = text ? tone || "" : "";
}

// 录音按钮 / 计时 / 预览条的统一渲染。状态都在上面那几个变量里，
// 这里只负责把 DOM 凑成当前状态该有的样子。
function renderMemoryVoiceUi() {
  if (!memoryVoiceRecordButton) {
    return;
  }
  const busy = memoryVoiceTranscribing;
  const hasClip = Boolean(memoryVoiceClip);
  memoryVoiceRecordButton.disabled = busy;
  memoryVoiceRecordButton.classList.toggle("is-recording", memoryVoiceRecording);
  memoryVoiceRecordButton.setAttribute("aria-pressed", memoryVoiceRecording ? "true" : "false");
  memoryVoiceRecordLabel.textContent = memoryVoiceRecording
    ? "停止录音"
    : hasClip ? "重录" : "语音作答";
  memoryVoiceTimer.hidden = !memoryVoiceRecording;
  memoryVoicePreview.hidden = !hasClip;
  if (hasClip) {
    const url = memoryVoiceBlobUrl || memoryVoiceClip.url || "";
    if (url && memoryVoicePlayer.getAttribute("src") !== url) {
      memoryVoicePlayer.src = url;
    }
    const sizeKb = Math.max(1, Math.round((memoryVoiceClip.size || 0) / 1024));
    memoryVoicePreviewMeta.textContent = `${formatMemoryVoiceTime(memoryVoiceClip.durationMs)} · ${sizeKb} KB`;
    memoryVoiceRetranscribeButton.disabled = busy;
    memoryVoiceDiscardButton.disabled = false;
  } else if (memoryVoicePlayer) {
    // 换卡/提交后别留着上一段录音在后台继续缓冲
    memoryVoicePlayer.pause();
    memoryVoicePlayer.removeAttribute("src");
    memoryVoicePlayer.load();
  }
  if (memoryAnswerSubmitButton) {
    memoryAnswerSubmitButton.disabled = busy || memoryJudgeState === "judging";
  }
}

// 收掉本地录音状态。discardRemote 为真时连笔记库里的文件一起删——
// 没被任何作答引用过的录音留在盘上就是垃圾，删了还可以重录。
function releaseMemoryVoiceClip(options = {}) {
  const clip = memoryVoiceClip;
  memoryVoiceClip = null;
  if (memoryVoiceBlobUrl) {
    URL.revokeObjectURL(memoryVoiceBlobUrl);
    memoryVoiceBlobUrl = "";
  }
  if (clip && options.discardRemote) {
    window.noticeNote
      ?.deleteMemoryVoice?.({ id: clip.id })
      .catch((error) => console.error("删除录音失败:", error));
  }
  setMemoryVoiceStatus("");
  renderMemoryVoiceUi();
}

// 切卡时把上一张的录音收干净：录音不能跨卡提交，留着只会挂错卡片。
function resetMemoryVoiceForCard(cardId) {
  if (memoryVoiceCardId === cardId) {
    return;
  }
  if (memoryVoiceRecording) {
    stopMemoryVoiceRecording();
  }
  memoryVoiceCardId = cardId;
  if (memoryVoiceClip) {
    releaseMemoryVoiceClip({ discardRemote: true });
  }
  setMemoryVoiceStatus("");
  renderMemoryVoiceUi();
}

function pickMemoryVoiceMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  for (const candidate of MEMORY_VOICE_MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return "";
}

function tickMemoryVoiceTimer() {
  if (!memoryVoiceRecording) {
    return;
  }
  const elapsed = Date.now() - memoryVoiceStartedAt;
  if (memoryVoiceTimer) {
    memoryVoiceTimer.textContent = `${formatMemoryVoiceTime(Math.min(elapsed, MEMORY_VOICE_MAX_MS))} / 5:00`;
  }
  if (elapsed >= MEMORY_VOICE_MAX_MS) {
    stopMemoryVoiceRecording();
    setMemoryVoiceStatus("到 5 分钟上限了，已自动停止", "warn");
  }
}

async function startMemoryVoiceRecording() {
  if (memoryVoiceRecording) {
    stopMemoryVoiceRecording();
    return;
  }
  if (memoryVoiceTranscribing) {
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    setMemoryVoiceStatus("这个环境不支持录音", "warn");
    return;
  }
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    return;
  }
  memoryVoiceCardId = card.id;
  try {
    memoryVoiceStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    });
  } catch (error) {
    console.error("打开麦克风失败:", error);
    const name = String(error?.name || "");
    if (name === "NotAllowedError" || name === "SecurityError") {
      setMemoryVoiceStatus("麦克风被拦下了，去系统设置里允许这个应用用麦克风", "warn");
    } else if (name === "NotFoundError" || name === "OverconstrainedError") {
      setMemoryVoiceStatus("没找到麦克风设备", "warn");
    } else {
      setMemoryVoiceStatus(`打不开麦克风：${error?.message || name || "未知错误"}`, "warn");
    }
    return;
  }
  if (memoryVoiceClip) {
    releaseMemoryVoiceClip({ discardRemote: true });
  }

  const mimeType = pickMemoryVoiceMimeType();
  // 32kbps 对语音够用：5 分钟大约 1.2MB，转写也不需要更高保真。
  const options = { audioBitsPerSecond: 32000 };
  if (mimeType) {
    options.mimeType = mimeType;
  }
  let recorder = null;
  try {
    recorder = new MediaRecorder(memoryVoiceStream, options);
  } catch (error) {
    console.error("创建录音器失败:", error);
    memoryVoiceStream.getTracks().forEach((track) => track.stop());
    memoryVoiceStream = null;
    setMemoryVoiceStatus("这台机器的录音编码不可用", "warn");
    return;
  }

  memoryVoiceChunks = [];
  memoryVoiceRecorder = recorder;
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data && event.data.size > 0) {
      memoryVoiceChunks.push(event.data);
    }
  });
  recorder.addEventListener("stop", () => {
    finalizeMemoryVoiceRecording();
  });
  memoryVoiceStartedAt = Date.now();
  memoryVoiceRecording = true;
  recorder.start(1000);
  tickMemoryVoiceTimer();
  memoryVoiceTickTimer = window.setInterval(tickMemoryVoiceTimer, 250);
  setMemoryVoiceStatus("正在录音，说完点一下停止", "rec");
  renderMemoryVoiceUi();
}

function stopMemoryVoiceRecording() {
  if (!memoryVoiceRecorder || !memoryVoiceRecording) {
    return;
  }
  memoryVoiceRecording = false;
  if (memoryVoiceTickTimer) {
    window.clearInterval(memoryVoiceTickTimer);
    memoryVoiceTickTimer = null;
  }
  try {
    if (memoryVoiceRecorder.state !== "inactive") {
      memoryVoiceRecorder.stop();
    }
  } catch (error) {
    console.error("停止录音失败:", error);
  }
  // 轨道要显式关掉：不关的话系统麦克风指示灯会一直亮着。
  memoryVoiceStream?.getTracks?.().forEach((track) => track.stop());
  memoryVoiceStream = null;
  renderMemoryVoiceUi();
}

async function finalizeMemoryVoiceRecording() {
  const recorder = memoryVoiceRecorder;
  const chunks = memoryVoiceChunks;
  const startedAt = memoryVoiceStartedAt;
  const cardId = memoryVoiceCardId;
  memoryVoiceRecorder = null;
  memoryVoiceChunks = [];
  const mimeType = (recorder?.mimeType || chunks[0]?.type || "audio/webm");
  const blob = new Blob(chunks, { type: mimeType });
  const durationMs = Math.max(0, Date.now() - startedAt);
  // 小于 2KB 基本是「按了就开始说话之前就停了」，转出来也是空的。
  if (!blob.size || blob.size < 2048) {
    setMemoryVoiceStatus("这次几乎没录到声音，再来一次", "warn");
    renderMemoryVoiceUi();
    return;
  }
  setMemoryVoiceStatus("正在保存录音…", "busy");
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const saved = await window.noticeNote.saveMemoryVoice({
      cardId,
      mimeType: blob.type || mimeType,
      durationMs,
      bytes
    });
    if (memoryVoiceBlobUrl) {
      URL.revokeObjectURL(memoryVoiceBlobUrl);
    }
    memoryVoiceBlobUrl = URL.createObjectURL(blob);
    memoryVoiceClip = {
      id: saved.id,
      url: saved.url || "",
      mimeType: saved.mimeType,
      durationMs: saved.durationMs,
      size: saved.size
    };
    renderMemoryVoiceUi();
    setMemoryVoiceStatus("录音已存进笔记库，正在转成文字…", "busy");
    await transcribeMemoryVoiceClip("auto");
  } catch (error) {
    console.error("保存录音失败:", error);
    setMemoryVoiceStatus(
      String(error?.message || "保存录音失败").replace(/^Error invoking remote method '[^']+':\s*/, ""),
      "warn"
    );
    renderMemoryVoiceUi();
  }
}

async function transcribeMemoryVoiceClip(reason) {
  const clip = memoryVoiceClip;
  if (!clip || memoryVoiceTranscribing) {
    return;
  }
  if (!window.noticeNote?.transcribeMemoryVoice) {
    return;
  }
  memoryVoiceTranscribing = true;
  if (reason === "manual") {
    setMemoryVoiceStatus("正在重新转写…", "busy");
  }
  renderMemoryVoiceUi();
  try {
    const result = await window.noticeNote.transcribeMemoryVoice({ id: clip.id });
    const text = String(result?.text || "").trim();
    if (!text) {
      setMemoryVoiceStatus("没转出文字，可以手写补充，或者再点一次「重新转写」", "warn");
      return;
    }
    if (memoryAnswerInput) {
      // 已经写过字的往后面接：不覆盖用户敲进去的内容。
      const current = memoryAnswerInput.value.trim();
      memoryAnswerInput.value = current ? `${current} ${text}` : text;
      memoryAnswerInput.dispatchEvent(new Event("input", { bubbles: true }));
      syncMemoryAnswerInputHeight();
      memoryAnswerInput.focus({ preventScroll: true });
    }
    setMemoryVoiceStatus("已经转成文字，改完再提交", "ok");
  } catch (error) {
    console.error("转写失败:", error);
    setMemoryVoiceStatus(
      String(error?.message || "转写失败").replace(/^Error invoking remote method '[^']+':\s*/, ""),
      "warn"
    );
  } finally {
    memoryVoiceTranscribing = false;
    renderMemoryVoiceUi();
  }
}

// 判定结果条：档位 + 一句理由 + 改判 / 下一张。判定失败时同一条位置换成告警，
// 因为那一轮答案已经翻开、输入框收了，提示只能落在这里。
function renderMemoryJudgeResultBar() {
  if (!memoryJudgeResultBar) {
    return;
  }
  const failed = memoryJudgeState === "error";
  const showResult = memoryJudgeState === "result" || memoryJudgeState === "override" || failed;
  memoryJudgeResultBar.hidden = !showResult;
  if (!showResult) {
    memoryJudgeBadge.hidden = false;
    memoryJudgeBadge.textContent = "";
    memoryJudgeBadge.dataset.rating = "";
    memoryJudgeReason.textContent = "";
    memoryJudgeRetryButton.hidden = false;
    memoryJudgeRetryButton.disabled = false;
    memoryJudgeRetryButton.textContent = "重新回答";
    memoryJudgeOverrideButton.hidden = false;
    memoryJudgeNextButton.hidden = false;
    memoryJudgeResultBar.classList.remove("is-error");
    // 结果条收了就把展开状态一起清掉：下一张卡理由短的时候不该还挂个「收起」
    memoryJudgeReasonExpanded = false;
    for (const button of document.querySelectorAll("[data-memory-rating]")) {
      button.classList.remove("is-current");
    }
    syncMemoryJudgeReasonToggle();
    renderMemoryAnswerReview();
    return;
  }
  const result = memoryJudgeResult || {};
  memoryJudgeBadge.hidden = failed;
  memoryJudgeBadge.textContent = failed
    ? ""
    : (MEMORY_RATING_LABELS[result.rating] || result.rating || "");
  memoryJudgeBadge.dataset.rating = failed ? "" : (result.rating || "");
  memoryJudgeReason.textContent = failed
    ? `判定失败：${memoryJudgeError || "未知错误"} — 请自己选一档`
    : (memoryJudgeError || result.reason || "");
  // 改判已经把四档铺开了，就不再显示「改判」按钮；失败时没有档位可改。
  memoryJudgeOverrideButton.hidden = memoryJudgeState === "override" || failed;
  // 重新回答只在已判完、还没进入改判时给：失败时本来就没落调度，没什么可撤销的。
  memoryJudgeRetryButton.hidden = memoryJudgeState === "override" || failed;
  memoryJudgeRetryButton.disabled = memoryJudgeRetrying;
  memoryJudgeRetryButton.textContent = memoryJudgeRetrying ? "撤销中…" : "重新回答";
  // 失败时还没落调度，必须先选一档，不能直接跳过。
  memoryJudgeNextButton.hidden = failed;
  memoryJudgeResultBar.classList.toggle("is-override", memoryJudgeState === "override");
  memoryJudgeResultBar.classList.toggle("is-error", failed);
  // 改判时把当前档位标出来：否则「良好」按钮自带强调色，会被误认成已选中的那一档。
  for (const button of document.querySelectorAll("[data-memory-rating]")) {
    const isCurrent = memoryJudgeState === "override"
      && result.rating === button.dataset.memoryRating;
    button.classList.toggle("is-current", isCurrent);
  }
  syncMemoryJudgeReasonToggle();
  renderMemoryAnswerReview();
}

// 理由两行封顶（.memory-judge-reason 的 line-clamp），被裁掉的部分只能点开看。
// 这条理由在别处没有第二份：renderMemoryCompare 对「本次作答」故意不重复，
// 右栏只给历史条目的理由，所以这里不给出口就等于丢了。
function syncMemoryJudgeReasonToggle() {
  if (!memoryJudgeReason || !memoryJudgeReasonToggle) {
    return;
  }
  const reasonText = String(memoryJudgeReason.textContent || "").trim();
  const hasReason = Boolean(reasonText) && !memoryJudgeResultBar?.classList.contains("is-error");
  if (!hasReason) {
    memoryJudgeReasonExpanded = false;
  }
  const expanded = hasReason && memoryJudgeReasonExpanded;
  memoryJudgeResultBar?.classList.toggle("is-expanded", expanded);
  memoryJudgeReason.classList.toggle("is-expanded", expanded);
  if (!hasReason) {
    memoryJudgeReasonToggle.hidden = true;
    return;
  }
  memoryJudgeReasonToggle.hidden = false;
  if (expanded) {
    memoryJudgeReasonToggle.textContent = "收起";
    return;
  }
  memoryJudgeReasonToggle.textContent = "展开全文";
  // 面板没显示时量不出高度（scrollHeight / clientHeight 都是 0），
  // 先按长度粗判；等 openMemoryView 重渲染一次就会按真实高度收紧。
  const measurable = memoryJudgeReason.offsetParent !== null;
  const overflowing = measurable
    ? memoryJudgeReason.scrollHeight - memoryJudgeReason.clientHeight > 1
    : reasonText.length > 80;
  memoryJudgeReasonToggle.hidden = !overflowing;
}

// 背面审阅：只有模型明确说「卡片答案有误 / 不全」并且给了替换答案时才出现。
// 这里不做任何自动改写，只提供「复制」和「填入编辑器」两条路，
// 是否落盘仍然由用户在编辑器里点「保存修改」决定。
function renderMemoryAnswerReview() {
  if (!memoryAnswerReview) {
    return;
  }
  const result = memoryJudgeResult || {};
  const verdict = result.answerVerdict === "wrong" || result.answerVerdict === "partial"
    ? result.answerVerdict
    : "";
  const suggestion = String(result.suggestedBack || "").trim();
  const visible = Boolean(verdict && suggestion) && memoryJudgeState !== "error";
  const wasHidden = memoryAnswerReview.hidden;
  memoryAnswerReview.hidden = !visible;
  if (!visible) {
    memoryAnswerReviewBadge.textContent = "";
    memoryAnswerReviewBadge.dataset.verdict = "";
    memoryAnswerReviewNote.textContent = "";
    memoryAnswerReviewText.textContent = "";
    return;
  }
  memoryAnswerReviewBadge.dataset.verdict = verdict;
  memoryAnswerReviewBadge.textContent = verdict === "wrong" ? "卡片答案有误" : "卡片答案不全";
  memoryAnswerReviewNote.textContent = String(result.answerNote || "").trim();
  memoryAnswerReviewText.textContent = suggestion;
  // 这块在卡片外面（避免挤扁答案区），判定完可能落在可视区下方。
  // 只在「刚出现」时滚一下，用 nearest 保证已经看得见就不动。
  if (wasHidden) {
    window.setTimeout(() => {
      memoryAnswerReview?.scrollIntoView({ block: "nearest" });
    }, 0);
  }
}

async function writeMemoryClipboard(text) {
  // 焦点不在窗口、或权限被拒时 writeText 会 reject，不能直接当失败：
  // 退回 textarea + execCommand 这条路，Electron 里更稳。
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 继续走兜底
    }
  }
  const ok = (() => {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  })();
  if (!ok) {
    throw new Error("copy failed");
  }
}

async function copyMemorySuggestedAnswer() {
  const text = String(memoryJudgeResult?.suggestedBack || "").trim();
  if (!text) {
    return;
  }
  try {
    await writeMemoryClipboard(text);
    window.showToast?.("建议答案已复制，点「编辑」替换背面");
  } catch {
    window.showToast?.("复制失败，请手动选中文字", "warning");
  }
}

// 只把建议填进编辑器的背面输入框，不写盘：用户看一眼、确认后再自己保存。
function editMemoryCardWithSuggestedAnswer() {
  const card = getMemoryCardById(memoryCurrentCardId);
  const suggestion = String(memoryJudgeResult?.suggestedBack || "").trim();
  if (!card || !suggestion) {
    return;
  }
  memoryEditorPrefillBack = suggestion;
  openMemoryEditor(card.id);
}

function renderMemoryStudyHint() {
  if (!memoryStudyHint) {
    return;
  }
  if (!isMemoryAiReady()) {
    memoryStudyHint.textContent = "空格显示答案 · 1 重来 / 2 困难 / 3 良好 / 4 简单 · E 编辑";
    return;
  }
  if (memoryJudgeState === "result") {
    memoryStudyHint.textContent = "Enter 下一张 · E 编辑";
    return;
  }
  if (memoryJudgeState === "error") {
    memoryStudyHint.textContent = "模型没判成，直接选一档 · E 编辑";
    return;
  }
  memoryStudyHint.textContent = "写完整答案点「提交判定」· 提交后答案才翻开 · E 编辑";
}

function formatMemoryAnswerTime(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    return "";
  }
  const date = new Date(time);
  const pad = (number) => String(number).padStart(2, "0");
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return sameYear ? `${day} ${clock}` : `${date.getFullYear()}-${day} ${clock}`;
}

// 答案面右栏：把你写过的原文摆到标准答案旁边，翻页只换右栏不动左栏，
// 眼睛不用在两次渲染之间重新找位置。
function memoryCompareEntries(card) {
  return memoryAnswersCardId === card.id ? memoryAnswers : [];
}

// 判定刚回来、历史还没拉回来时先用刚提交的原文顶上，
// 否则右栏会先空一下再冒出来——翻面瞬间的布局跳一下很显眼。
function memoryComparePendingEntry(card) {
  const result = memoryJudgeResult;
  if (!result || result.cardId !== card.id || !result.answer) {
    return null;
  }
  if (memoryJudgeState !== "result" && memoryJudgeState !== "override") {
    return null;
  }
  return {
    id: "",
    answer: result.answer,
    rating: result.rating,
    reason: "",
    createdAt: "",
    pending: true
  };
}

function renderMemoryCompare(card) {
  if (!memoryCompare || !memoryCompareMine || !memoryCompareBar) {
    return;
  }
  const entries = memoryCompareEntries(card);
  let index = -1;
  if (memoryCompareEntryId) {
    index = entries.findIndex((item) => item.id === memoryCompareEntryId);
    // 选中的那条被删了（或换了卡）就回落到最新一条，别让状态一直指向不存在的 id。
    if (index < 0 && entries.length) {
      memoryCompareEntryId = null;
    }
  }
  let entry = index >= 0 ? entries[index] : null;
  if (!entry && entries.length) {
    entry = entries[0];
    index = 0;
  }
  if (!entry) {
    entry = memoryComparePendingEntry(card);
  }

  // 历史里存着上次的作答原文，翻面前露出来等于把答案提前说了。
  const show = Boolean(memoryRevealed && entry);
  // 问题面整块收起：留一个空的 grid 会在题干下面多出 16px 的 flex gap
  memoryCompare.hidden = !memoryRevealed;
  memoryCompare.classList.toggle("has-mine", show);
  memoryCompareMine.hidden = !show;
  memoryCompareBar.hidden = !show;
  memoryStudyPanel?.classList.toggle("is-compare", show);
  if (!show) {
    memoryCompareText.textContent = "";
    memoryCompareReason.hidden = true;
    return;
  }

  memoryCompareText.textContent = entry.answer || "（空回答）";
  const reason = String(entry.reason || "").trim();
  // 本次作答的理由就在下面的判定条里，右栏再抄一遍等于同一句话出现两次。
  const currentAttempt = (memoryJudgeState === "result" || memoryJudgeState === "override") && index === 0;
  memoryCompareReason.textContent = reason;
  memoryCompareReason.hidden = !reason || currentAttempt;
  const ratingLabel = MEMORY_RATING_LABELS[entry.rating] || "";
  memoryCompareRating.hidden = !ratingLabel;
  memoryCompareRating.dataset.rating = entry.rating || "";
  memoryCompareRating.textContent = ratingLabel;

  if (entry.pending) {
    memoryCompareIndex.textContent = "刚提交的这次";
    memoryCompareCount.textContent = "";
    memoryComparePrev.disabled = true;
    memoryCompareNext.disabled = true;
    if (memoryCompareAll) {
      memoryCompareAll.textContent = "全部记录";
      memoryCompareAll.setAttribute("aria-expanded", "false");
    }
    return;
  }

  const total = entries.length;
  const time = formatMemoryAnswerTime(entry.createdAt);
  memoryCompareIndex.textContent = `第 ${total - index} 次${time ? ` · ${time}` : ""}`;
  memoryCompareCount.textContent = `共 ${total} 次`;
  // 列表倒序（最新在前）：-1 是更晚的一次，+1 是更早的一次。
  memoryComparePrev.disabled = index >= total - 1;
  memoryCompareNext.disabled = index <= 0;
  if (memoryCompareAll) {
    memoryCompareAll.textContent = memoryAnswersExpanded ? "收起记录" : "全部记录";
    memoryCompareAll.setAttribute("aria-expanded", memoryAnswersExpanded ? "true" : "false");
  }
}

function stepMemoryCompare(direction) {
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    return;
  }
  const entries = memoryCompareEntries(card);
  if (entries.length < 2) {
    return;
  }
  const current = memoryCompareEntryId
    ? entries.findIndex((item) => item.id === memoryCompareEntryId)
    : 0;
  const next = (current >= 0 ? current : 0) + direction;
  if (next < 0 || next >= entries.length) {
    return;
  }
  memoryCompareEntryId = entries[next].id;
  renderMemoryCompare(card);
  renderMemoryAnswerHistory(card);
}

// 历史列表里点「对照」：把这条放进右栏，再把视线带回卡片。
function focusMemoryCompareEntry(entryId) {
  memoryCompareEntryId = entryId;
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    return;
  }
  renderMemoryCompare(card);
  renderMemoryAnswerHistory(card);
  memoryCompareBar?.scrollIntoView({ block: "nearest" });
}

// 作答历史：默认折叠，展开入口是卡片上的「全部记录」（这里那行标题已隐藏）。
// 列表每次重建，条目上直接挂删除监听，不留旧引用。
function renderMemoryAnswerHistory(card) {
  if (!memoryAnswerHistory) {
    return;
  }
  const entries = memoryAnswersCardId === card.id ? memoryAnswers : [];
  // 历史里存着上次的作答原文，摊在问题面上等于把答案提前漏了。翻面之后再给看。
  memoryAnswerHistory.hidden = !memoryRevealed || entries.length === 0;
  if (entries.length === 0) {
    memoryAnswerHistoryList.innerHTML = "";
    return;
  }
  memoryAnswerHistoryCount.textContent = `${entries.length} 条`;
  memoryAnswerHistoryToggle.setAttribute("aria-expanded", memoryAnswersExpanded ? "true" : "false");
  memoryAnswerHistoryToggle.classList.toggle("is-open", memoryAnswersExpanded);
  memoryAnswerHistoryList.hidden = !memoryAnswersExpanded;
  if (!memoryAnswersExpanded) {
    memoryAnswerHistoryList.innerHTML = "";
    return;
  }

  memoryAnswerHistoryList.innerHTML = "";
  for (const entry of entries) {
    const item = document.createElement("li");
    item.className = "memory-history-item";

    const head = document.createElement("div");
    head.className = "memory-history-item-head";
    const badge = document.createElement("span");
    badge.className = "memory-history-badge";
    badge.dataset.rating = entry.rating;
    badge.textContent = MEMORY_RATING_LABELS[entry.rating] || entry.rating;
    const time = document.createElement("span");
    time.className = "memory-history-time";
    time.textContent = formatMemoryAnswerTime(entry.createdAt);
    head.append(badge, time);
    if (entry.edited) {
      const edited = document.createElement("span");
      edited.className = "memory-history-edited";
      edited.textContent = "已改判";
      head.append(edited);
    }
    if (entry.audio) {
      const voice = document.createElement("span");
      voice.className = "memory-history-voice";
      voice.textContent = "语音";
      head.append(voice);
    }

    const text = document.createElement("p");
    text.className = "memory-history-text";
    text.textContent = entry.answer || "（空回答）";

    // 录音回听：历史里的音频文件在笔记库内，走 file:// 直接播，不经主进程。
    const audio = entry.audio?.url ? document.createElement("audio") : null;
    if (audio) {
      audio.className = "memory-history-audio";
      audio.controls = true;
      audio.preload = "none";
      audio.src = entry.audio.url;
    }

    const reason = document.createElement("p");
    reason.className = "memory-history-reason";
    reason.textContent = entry.reason || "";

    const compare = document.createElement("button");
    compare.type = "button";
    compare.className = "memory-history-compare";
    compare.textContent = "对照";
    compare.title = "把这一次的作答摆到答案旁边";
    compare.setAttribute("aria-label", "把这一次的作答摆到答案旁边");
    compare.addEventListener("click", () => focusMemoryCompareEntry(entry.id));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "memory-history-remove";
    remove.textContent = "删除";
    remove.title = "删除这条作答记录";
    remove.setAttribute("aria-label", "删除这条作答记录");
    remove.addEventListener("click", () => deleteMemoryAnswerEntry(entry.id));

    const actions = document.createElement("span");
    actions.className = "memory-history-actions";
    actions.append(compare, remove);

    const comparedId = memoryCompareEntryId || entries[0]?.id || "";
    if (comparedId && entry.id === comparedId) {
      item.classList.add("is-compared");
    }

    item.append(head, text);
    if (audio) {
      item.append(audio);
    }
    // 手机端录的音只同步了元信息，文件在手机里——说清楚，别装作能播。
    if (entry.audio && !entry.audio.url) {
      const voiceHint = document.createElement("span");
      voiceHint.className = "memory-history-voice-hint";
      voiceHint.textContent = "录音在手机端，这里只能看转写文字";
      item.append(voiceHint);
    }
    item.append(reason, actions);
    memoryAnswerHistoryList.append(item);
  }
}

function renderMemoryEditorPanel() {
  const card = memoryEditingCardId ? getMemoryCardById(memoryEditingCardId) : null;
  memoryEditorTitle.textContent = card ? "编辑卡片" : "新建卡片";
  memoryDeleteCardButton.hidden = !card;
  memorySaveCardButton.textContent = card ? "保存修改" : "保存卡片";
  // 只有「新开一次编辑」才回填表单。窗口重新获得焦点、快照广播这类后台重渲染
  // 也会走到这里，若无条件回填，Alt+Tab 切回来刚敲的正反面就被清空了。
  if (memoryEditorRenderedSession === memoryEditorSession) {
    return;
  }
  memoryEditorRenderedSession = memoryEditorSession;
  // 新建卡时把当前筛选的类型带进去：在「限流」下点新建，大概率就是要加一张限流的卡。
  memoryEditorTypes = card
    ? [...(card.types || [])]
    : (memoryTypeFilter ? [memoryTypeFilter] : []);
  memoryTypeInput.value = "";
  memoryFrontInput.value = card ? card.front : "";
  memoryBackInput.value = card ? card.back : "";
  // 从「建议答案」进来的话，背面先填模型给的版本；用户确认后才保存。
  const prefillBack = memoryEditorPrefillBack;
  memoryEditorPrefillBack = "";
  if (prefillBack) {
    memoryBackInput.value = prefillBack;
  }
  memoryMnemonicInput.value = card ? (card.mnemonic || "") : "";
  renderMemoryTypeChips();
  window.setTimeout(() => memoryFrontInput.focus(), 0);
}

// 已选类型（带 × 可移除）＋「已有类型」候选（点一下加进来）
function renderMemoryTypeChips() {
  if (!memoryTypeChips) {
    return;
  }
  memoryTypeChips.innerHTML = "";
  for (const name of memoryEditorTypes) {
    const chip = document.createElement("span");
    chip.className = "memory-type-chip is-selected";
    const label = document.createElement("span");
    label.textContent = name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "memory-type-chip-remove";
    remove.textContent = "×";
    remove.title = `移除「${name}」`;
    remove.setAttribute("aria-label", `移除类型 ${name}`);
    remove.addEventListener("click", () => {
      memoryEditorTypes = memoryEditorTypes.filter((item) => item !== name);
      renderMemoryTypeChips();
    });
    chip.append(label, remove);
    memoryTypeChips.append(chip);
  }
  if (memoryEditorTypes.length === 0) {
    const hint = document.createElement("span");
    hint.className = "memory-type-empty";
    hint.textContent = "还没有类型";
    memoryTypeChips.append(hint);
  }
  renderMemoryTypeSuggestions();
}

function renderMemoryTypeSuggestions() {
  if (!memoryTypeSuggestions) {
    return;
  }
  const query = normalizeMemoryTypeName(memoryTypeInput?.value || "").toLowerCase();
  const selected = new Set(memoryEditorTypes.map((name) => name.toLowerCase()));
  const options = (memorySnapshot?.types || []).filter((item) => {
    const key = item.name.toLowerCase();
    return !selected.has(key) && (!query || key.includes(query));
  });
  memoryTypeSuggestions.innerHTML = "";
  memoryTypeSuggestions.hidden = options.length === 0;
  if (options.length === 0) {
    return;
  }
  const label = document.createElement("span");
  label.className = "memory-type-suggestions-label";
  label.textContent = "已有类型";
  memoryTypeSuggestions.append(label);
  for (const item of options) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "memory-type-chip is-ghost";
    chip.textContent = item.name;
    chip.addEventListener("click", () => addMemoryEditorType(item.name));
    memoryTypeSuggestions.append(chip);
  }
}

// 支持一次贴/敲多个：逗号、顿号、分号、换行都当分隔符。
function addMemoryEditorType(raw) {
  const names = String(raw == null ? "" : raw).split(/[,，、;；\n]/);
  let added = false;
  for (const item of names) {
    const name = normalizeMemoryTypeName(item);
    if (!name) {
      continue;
    }
    if (memoryEditorTypes.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
      continue;
    }
    if (memoryEditorTypes.length >= MEMORY_TYPE_MAX_COUNT) {
      window.showToast?.(`一张卡最多 ${MEMORY_TYPE_MAX_COUNT} 个类型`, "warning");
      break;
    }
    memoryEditorTypes = [...memoryEditorTypes, name];
    added = true;
  }
  memoryTypeInput.value = "";
  if (added) {
    renderMemoryTypeChips();
  } else {
    renderMemoryTypeSuggestions();
  }
}

function commitMemoryTypeInput() {
  const pending = memoryTypeInput?.value || "";
  if (!pending.trim()) {
    return;
  }
  addMemoryEditorType(pending);
}

function formatSteps(steps) {
  return Array.isArray(steps) ? steps.join(" ") : "";
}

function formatPercent(value) {
  return String(Math.round(Number(value) * 100));
}

function renderMemorySettingsPanel() {
  const settings = memorySnapshot?.settings;
  if (!settings) {
    return;
  }
  memorySettingStudyOrder.value = settings.studyOrder === "random" ? "random" : "sequential";
  memorySettingLearningSteps.value = formatSteps(settings.learningSteps);
  memorySettingGraduatingInterval.value = String(settings.graduatingInterval);
  memorySettingEasyInterval.value = String(settings.easyInterval);
  memorySettingStartingEase.value = formatPercent(settings.startingEase);
  memorySettingMaximumInterval.value = String(settings.maximumInterval);
  memorySettingEasyBonus.value = formatPercent(settings.easyBonus);
  memorySettingIntervalModifier.value = formatPercent(settings.intervalModifier);
  memorySettingRelearningSteps.value = formatSteps(settings.relearningSteps);
  memorySettingNewInterval.value = formatPercent(settings.newInterval);
  memorySettingMinimumInterval.value = String(settings.minimumInterval);
  memorySettingNewCardsPerDay.value = String(settings.newCardsPerDay);
}

function renderMemoryView() {
  if (!memoryView || memoryView.hidden) {
    return;
  }
  const hasCards = (memorySnapshot?.cards || []).length > 0;
  renderMemoryStats();
  memoryEditorPanel.hidden = memoryViewMode !== "editor";
  memorySettingsPanel.hidden = memoryViewMode !== "settings";
  memoryStudyPanel.hidden = memoryViewMode !== "study" || !hasCards;
  memoryEmptyState.hidden = !(memoryViewMode === "study" && !hasCards);
  renderMemoryTypeBar();

  if (memoryViewMode === "study" && hasCards) {
    renderMemoryStudyPanel();
  } else if (memoryViewMode === "editor") {
    renderMemoryEditorPanel();
  } else if (memoryViewMode === "settings") {
    renderMemorySettingsPanel();
  }
  // 卡面换了，侧边栏的选中态要一起走；只改 class 不重建列表，
  // 否则点一下远处的卡，列表滚动位置会弹回顶部。
  syncMemorySidebarActive();
}

// 侧边栏每项带 data-memory-card-id，选中态以「当前卡」为准。
function syncMemorySidebarActive() {
  if (!noteList) {
    return;
  }
  for (const item of noteList.querySelectorAll("[data-memory-card-id]")) {
    item.classList.toggle("is-active", item.dataset.memoryCardId === memoryCurrentCardId);
  }
}

function selectMemoryCard(cardId) {
  if (memoryCurrentCardId !== cardId) {
    resetMemoryJudgeState();
    memoryAnswers = [];
    memoryAnswersCardId = null;
    memoryAnswersExpanded = false;
    memoryCompareEntryId = null;
    memoryAnswerDraft = "";
    memoryAnswerDraftCardId = null;
  }
  memoryCurrentCardId = cardId;
  memoryRevealed = false;
  memoryViewMode = "study";
  renderMemoryView();
  focusMemoryAnswerInput();
  loadMemoryAnswersForCard(cardId);
}

function resetMemoryJudgeState() {
  memoryJudgeState = "idle";
  memoryJudgeResult = null;
  memoryJudgeError = "";
}

// 翻开答案。只有没配 AI 时才走这条路；配了 AI 由判定结果负责翻面，
// 免得用户先偷看再作答。
function revealMemoryAnswer() {
  if (memoryRevealed) {
    return;
  }
  memoryRevealed = true;
  renderMemoryStudyPanel();
}

// 提交作答 → 主进程调模型 → 直接落盘调度。
// 判定结果和快照一起回来，界面只切状态，不自己算档位。
async function submitMemoryAnswer() {
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card || memoryJudgeState === "judging") {
    return;
  }
  const answer = (memoryAnswerInput?.value || "").trim();
  if (!answer) {
    window.showToast?.("先写点内容再提交", "warning");
    memoryAnswerInput?.focus();
    return;
  }
  // 录音要先等停止动作落地（MediaRecorder.stop 是异步的），否则拿不到 audioId。
  if (memoryVoiceRecording) {
    window.showToast?.("先点一下停止录音", "warning");
    return;
  }
  const cardId = card.id;
  memoryAnswerDraft = answer;
  memoryJudgeState = "judging";
  memoryJudgeError = "";
  renderMemoryStudyPanel();
  try {
    const result = await window.noticeNote.judgeMemoryAnswer({
      cardId,
      answer,
      audioId: memoryVoiceClip?.id || ""
    });
    applyMemorySnapshot(result.snapshot);
    // 把原文一起带上：历史还没拉回来时右栏先有内容，翻面不会先空一下。
    memoryJudgeResult = { ...result.judgment, cardId, answer };
    memoryJudgeState = "result";
    memoryJudgeError = "";
    // 判完才翻答案：先看答案再作答，回忆就白做了。
    memoryRevealed = true;
    // 刚提交的这次永远排最前：先把对照位归零，别让它停在上一轮翻到的那条。
    memoryCompareEntryId = null;
    memoryAnswerDraft = "";
    memoryAnswerDraftCardId = null;
    // 录音已经跟着这次作答写进历史了：本地状态收掉，但别删文件。
    releaseMemoryVoiceClip({ discardRemote: false });
    if (memoryCurrentCardId === cardId) {
      renderMemoryView();
      loadMemoryAnswersForCard(cardId);
    }
  } catch (error) {
    console.error("AI 判定失败:", error);
    // 判定失败不能卡住流程：翻开答案、露出四档，这一张降级成手动。
    // 此时答案已经看得见，不再留重试入口——看了答案再判一次只会虚高。
    memoryJudgeState = "error";
    memoryJudgeError = String(error?.message || "判定失败").replace(/^Error invoking remote method '[^']+':\s*/, "");
    memoryRevealed = true;
    // 判定没成功，这段录音就没挂到任何记录上，连着文件一起收掉。
    releaseMemoryVoiceClip({ discardRemote: true });
    renderMemoryView();
    window.showErrorToast?.(error, "AI 判定失败，可以手动选一档");
  }
}

// 改判：把已经应用的那次评分换成另一档。主进程会用评分前的卡片状态重算，
// 不会在已经改过的间隔上再乘一次。
function openMemoryJudgeOverride() {
  if (memoryJudgeState !== "result") {
    return;
  }
  memoryJudgeState = "override";
  renderMemoryView();
}

async function applyMemoryJudgeOverride(rating) {
  const result = memoryJudgeResult;
  if (!result?.cardId) {
    return;
  }
  const cardId = result.cardId;
  try {
    const response = await window.noticeNote.rejudgeMemoryAnswer({ cardId, rating });
    applyMemorySnapshot(response.snapshot);
    // 原文留着：改判后历史会重拉，期间右栏还能靠它顶住，不会闪空。
    memoryJudgeResult = { ...response.judgment, cardId, answer: memoryJudgeResult?.answer };
    memoryJudgeState = "result";
    renderMemoryView();
    loadMemoryAnswersForCard(cardId);
  } catch (error) {
    console.error("改判失败:", error);
    window.showErrorToast?.(error, "改判失败");
  }
}

// 重新回答：对这次作答不满意时，撤销刚判完的这一轮——卡片回到评分前、这条作答记录删掉，
// 答案重新收起，光标送回作答框重答一遍。主进程按评分前快照还原，间隔不会叠两次。
async function retryMemoryAnswer() {
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card || memoryJudgeRetrying || memoryJudgeState !== "result") {
    return;
  }
  const cardId = card.id;
  memoryJudgeRetrying = true;
  renderMemoryJudgeResultBar();
  try {
    const response = await window.noticeNote.rollbackMemoryJudge({ cardId });
    applyMemorySnapshot(response.snapshot);
    if (memoryCurrentCardId === cardId) {
      resetMemoryJudgeState();
      memoryJudgeReasonExpanded = false;
      memoryRevealed = false;
      memoryAnswerDraft = "";
      memoryAnswerDraftCardId = null;
      memoryCompareEntryId = null;
      memoryAnswersExpanded = false;
      memoryAnswers = [];
      memoryAnswersCardId = null;
      renderNoteList();
      renderMemoryView();
      focusMemoryAnswerInput();
      loadMemoryAnswersForCard(cardId);
      window.showToast?.("已撤销这次判定，重新作答");
    }
  } catch (error) {
    console.error("重新回答失败:", error);
    window.showErrorToast?.(error, "撤销失败，请重试");
  } finally {
    memoryJudgeRetrying = false;
    if (memoryCurrentCardId === cardId && memoryJudgeState === "result") {
      renderMemoryJudgeResultBar();
    }
  }
}

function goToNextMemoryCard() {
  resetMemoryJudgeState();
  memoryCurrentCardId = getMemoryQueueIds()[0] || null;
  memoryRevealed = false;
  memoryAnswerDraft = "";
  memoryAnswerDraftCardId = null;
  memoryAnswers = [];
  memoryAnswersCardId = null;
  memoryAnswersExpanded = false;
  memoryCompareEntryId = null;
  renderNoteList();
  renderMemoryView();
  focusMemoryAnswerInput();
  loadMemoryAnswersForCard(memoryCurrentCardId);
}

// 拉当前卡的作答历史。切卡快时旧请求可能后到，用序号丢弃过期结果。
async function loadMemoryAnswersForCard(cardId) {
  if (!cardId || !window.noticeNote?.listMemoryAnswers) {
    return;
  }
  const seq = memoryAnswersSeq + 1;
  memoryAnswersSeq = seq;
  try {
    const result = await window.noticeNote.listMemoryAnswers(cardId);
    if (seq !== memoryAnswersSeq) {
      return;
    }
    memoryAnswers = Array.isArray(result?.entries) ? result.entries : [];
    memoryAnswersCardId = cardId;
    const card = getMemoryCardById(memoryCurrentCardId);
    if (card && card.id === cardId && memoryView && !memoryView.hidden) {
      renderMemoryCompare(card);
      renderMemoryAnswerHistory(card);
    }
  } catch (error) {
    console.error("加载作答历史失败:", error);
  }
}

async function deleteMemoryAnswerEntry(entryId) {
  const cardId = memoryAnswersCardId;
  if (!entryId || !cardId) {
    return;
  }
  try {
    const result = await window.noticeNote.deleteMemoryAnswer({ cardId, entryId });
    memoryAnswers = Array.isArray(result?.entries) ? result.entries : [];
    if (memoryCompareEntryId === entryId) {
      memoryCompareEntryId = null;
    }
    const card = getMemoryCardById(memoryCurrentCardId);
    if (card) {
      renderMemoryCompare(card);
      renderMemoryAnswerHistory(card);
    }
  } catch (error) {
    console.error("删除作答记录失败:", error);
    window.showErrorToast?.(error, "删除记录失败");
  }
}

function toggleMemoryAnswerHistory() {
  memoryAnswersExpanded = !memoryAnswersExpanded;
  const card = getMemoryCardById(memoryCurrentCardId);
  if (card) {
    renderMemoryAnswerHistory(card);
    renderMemoryCompare(card);
  }
  // 列表在卡片下面，卡片高的时候展开等于什么也没发生——把它带进视野。
  if (memoryAnswersExpanded) {
    memoryAnswerHistory?.scrollIntoView({ block: "nearest" });
  }
}

async function rateMemoryCard(rating) {
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    return;
  }
  // 改判走另一条链路：要基于评分前的状态重算。
  if (memoryJudgeState === "override") {
    await applyMemoryJudgeOverride(rating);
    return;
  }
  try {
    applyMemorySnapshot(await window.noticeNote.reviewMemoryCard({ id: card.id, rating }));
    // 评完就从队列里取下一张；按 Again 的卡要等分钟级步骤到期才会回来。
    memoryCurrentCardId = getMemoryQueueIds()[0] || null;
    memoryRevealed = false;
    resetMemoryJudgeState();
    memoryAnswers = [];
    memoryAnswersCardId = null;
    memoryAnswersExpanded = false;
    memoryCompareEntryId = null;
    renderNoteList();
    renderMemoryView();
    loadMemoryAnswersForCard(memoryCurrentCardId);
  } catch (error) {
    console.error("提交记忆卡评分失败:", error);
    window.showErrorToast?.(error, "提交评分失败");
  }
}

function openMemoryEditor(cardId = null) {
  memoryEditingCardId = cardId;
  // 新开一次编辑会话，允许 renderMemoryEditorPanel 回填表单
  memoryEditorSession += 1;
  memoryViewMode = "editor";
  memoryRevealed = false;
  renderMemoryView();
}

async function saveMemoryCardFromEditor() {
  // 输入框里还没回车的类型也算数，别让人敲完直接点保存结果丢了
  commitMemoryTypeInput();
  const front = memoryFrontInput.value.trim();
  const back = memoryBackInput.value.trim();
  const mnemonic = memoryMnemonicInput.value.trim();
  const types = [...memoryEditorTypes];
  if (!front && !back) {
    window.showToast?.("正面或背面至少填一个", "warning");
    memoryFrontInput.focus();
    return;
  }
  memorySaveCardButton.disabled = true;
  try {
    const before = new Set((memorySnapshot?.cards || []).map((card) => card.id));
    // 背面的原值要在快照刷新前抓：只有真改了才收起「建议答案」提示，
    // 和主进程 updateMemoryCard 的判断保持一致。
    const previousBack = memoryEditingCardId ? (getMemoryCardById(memoryEditingCardId)?.back ?? null) : null;
    const result = memoryEditingCardId
      ? await window.noticeNote.updateMemoryCard({ id: memoryEditingCardId, front, back, mnemonic, types })
      : await window.noticeNote.createMemoryCard({ front, back, mnemonic, types });
    applyMemorySnapshot(result);
    const added = memorySnapshot.cards.find((card) => !before.has(card.id));
    const savedId = memoryEditingCardId || added?.id || null;
    const backChanged = previousBack === null || previousBack !== back;
    if (backChanged && savedId && memoryJudgeResult?.cardId === savedId) {
      memoryJudgeResult = {
        ...memoryJudgeResult,
        answerVerdict: "ok",
        answerNote: "",
        suggestedBack: ""
      };
    }
    memoryCurrentCardId = memoryEditingCardId || added?.id || memoryCurrentCardId;
    memoryEditingCardId = null;
    memoryViewMode = "study";
    memoryRevealed = false;
    renderNoteList();
    renderMemoryView();
  } catch (error) {
    console.error("保存记忆卡失败:", error);
    window.showErrorToast?.(error, "保存记忆卡失败");
  } finally {
    memorySaveCardButton.disabled = false;
  }
}

// 学习页「助记」按钮：就地写/改当前卡的助记，不必进编辑面板。
// 保存走 updateMemoryCard 只带 mnemonic 一条，正反面和类型保持原样。
function openMemoryMnemonicEditor() {
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    return;
  }
  memoryMnemonicTextarea.value = card.mnemonic || "";
  const preview = String(card.front || "").trim().replace(/\s+/g, " ").slice(0, 40);
  memoryMnemonicSource.textContent = preview
    ? `「${preview}${String(card.front || "").trim().length > 40 ? "…" : ""}」的记忆线索`
    : "写一条帮助自己回忆的线索，只在答案面显示";
  // 重复打开时先收起再弹出：同一个 dialog 连续 showModal 会抛错。
  if (memoryMnemonicDialog.open) {
    memoryMnemonicDialog.close();
  }
  memoryMnemonicDialog.showModal();
  window.setTimeout(() => {
    memoryMnemonicTextarea.focus();
    const end = memoryMnemonicTextarea.value.length;
    memoryMnemonicTextarea.setSelectionRange(end, end);
  }, 0);
}

async function saveMemoryMnemonicFromDialog() {
  const card = getMemoryCardById(memoryCurrentCardId);
  if (!card) {
    memoryMnemonicDialog?.close();
    return;
  }
  const mnemonic = memoryMnemonicTextarea.value.trim();
  // 没改动就别写盘：updateMemoryCard 会刷新 updatedAt，同步时白推一次。
  if (mnemonic === String(card.mnemonic || "").trim()) {
    memoryMnemonicDialog?.close();
    return;
  }
  memoryMnemonicSaveButton.disabled = true;
  try {
    applyMemorySnapshot(await window.noticeNote.updateMemoryCard({ id: card.id, mnemonic }));
    memoryMnemonicDialog?.close();
    renderMemoryView();
    window.showToast?.(mnemonic ? "助记已保存" : "助记已删除");
  } catch (error) {
    console.error("保存助记失败:", error);
    window.showErrorToast?.(error, "保存助记失败");
  } finally {
    memoryMnemonicSaveButton.disabled = false;
  }
}

async function deleteMemoryCardFromEditor() {
  if (!memoryEditingCardId) {
    return;
  }
  const confirmed = await showAppConfirm({
    title: "删除卡片",
    message: "删除这张卡片？它的复习记录也会一起删除。",
    okText: "删除",
  });
  if (!confirmed) {
    return;
  }
  try {
    applyMemorySnapshot(await window.noticeNote.deleteMemoryCard(memoryEditingCardId));
    memoryEditingCardId = null;
    memoryCurrentCardId = getMemoryQueueIds()[0] || null;
    memoryViewMode = "study";
    memoryRevealed = false;
    renderNoteList();
    renderMemoryView();
  } catch (error) {
    console.error("删除记忆卡失败:", error);
    window.showErrorToast?.(error, "删除记忆卡失败");
  }
}

function readMemorySettingsFromPanel() {
  // 界面上按百分数填写（250 / 130 / 100 / 0），提交前统一换算成小数，
  // 避免 10% 这类小值被调度器的「>10 视为百分数」兼容逻辑误判成 10 倍。
  const percent = (value) => Number(value) / 100;
  return {
    studyOrder: memorySettingStudyOrder.value === "random" ? "random" : "sequential",
    learningSteps: memorySettingLearningSteps.value,
    graduatingInterval: Number(memorySettingGraduatingInterval.value),
    easyInterval: Number(memorySettingEasyInterval.value),
    startingEase: percent(memorySettingStartingEase.value),
    maximumInterval: Number(memorySettingMaximumInterval.value),
    easyBonus: percent(memorySettingEasyBonus.value),
    intervalModifier: percent(memorySettingIntervalModifier.value),
    relearningSteps: memorySettingRelearningSteps.value,
    newInterval: percent(memorySettingNewInterval.value),
    minimumInterval: Number(memorySettingMinimumInterval.value),
    newCardsPerDay: Number(memorySettingNewCardsPerDay.value)
  };
}

async function saveMemorySettingsFromPanel() {
  memorySaveSettingsButton.disabled = true;
  try {
    applyMemorySnapshot(await window.noticeNote.updateMemorySettings(readMemorySettingsFromPanel()));
    memoryViewMode = "study";
    renderNoteList();
    renderMemoryView();
    window.showToast?.("算法参数已保存");
  } catch (error) {
    console.error("保存记忆卡参数失败:", error);
    window.showErrorToast?.(error, "保存参数失败");
  } finally {
    memorySaveSettingsButton.disabled = false;
  }
}

function resetMemorySettingsInputs() {
  const defaults = MEMORY_DEFAULT_SETTINGS_INPUT;
  memorySettingStudyOrder.value = defaults.studyOrder;
  memorySettingLearningSteps.value = defaults.learningSteps;
  memorySettingGraduatingInterval.value = String(defaults.graduatingInterval);
  memorySettingEasyInterval.value = String(defaults.easyInterval);
  memorySettingStartingEase.value = String(defaults.startingEase);
  memorySettingMaximumInterval.value = String(defaults.maximumInterval);
  memorySettingEasyBonus.value = String(defaults.easyBonus);
  memorySettingIntervalModifier.value = String(defaults.intervalModifier);
  memorySettingRelearningSteps.value = defaults.relearningSteps;
  memorySettingNewInterval.value = String(defaults.newInterval);
  memorySettingMinimumInterval.value = String(defaults.minimumInterval);
  memorySettingNewCardsPerDay.value = String(defaults.newCardsPerDay);
}

function startMemoryStudyFromSidebar() {
  const firstId = getMemoryQueueIds()[0] || memorySnapshot?.cards?.[0]?.id || null;
  if (!firstId) {
    openMemoryEditor(null);
    return;
  }
  if (memoryView.hidden) {
    openMemoryView().catch((error) => window.showErrorToast?.(error, "打开记忆卡失败"));
    return;
  }
  memoryViewMode = "study";
  selectMemoryCard(firstId);
}

// 侧边栏「记忆」列表：按「今日待学 / 稍后复习 / 新卡」分组。
// 由 sidebar.js 的 renderNoteList 分发进来，元素每次重建，不保留旧监听。
// 到点刷新会直接调这里重画，滚动位置得留住，否则正翻到下面的列表被拽回顶部。

// 折叠状态：卡片多了以后最要紧的是一眼看到今天学什么，所以「稍后复习 / 新卡」
// 默认收起，展开与否记进 localStorage，下次打开保持上次的选择。
const MEMORY_SIDEBAR_COLLAPSED_KEY = "notice-note:memory-sidebar-collapsed";
const MEMORY_SIDEBAR_DEFAULT_COLLAPSED = ["later", "new"];

function loadMemorySidebarCollapsed() {
  try {
    const raw = localStorage.getItem(MEMORY_SIDEBAR_COLLAPSED_KEY);
    if (raw === null) {
      return new Set(MEMORY_SIDEBAR_DEFAULT_COLLAPSED);
    }
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : MEMORY_SIDEBAR_DEFAULT_COLLAPSED);
  } catch (error) {
    return new Set(MEMORY_SIDEBAR_DEFAULT_COLLAPSED);
  }
}

const memorySidebarCollapsed = loadMemorySidebarCollapsed();

function saveMemorySidebarCollapsed() {
  try {
    localStorage.setItem(
      MEMORY_SIDEBAR_COLLAPSED_KEY,
      JSON.stringify([...memorySidebarCollapsed])
    );
  } catch (error) {
    // localStorage 不可用时只在本次会话里记住
  }
}

function toggleMemorySidebarSection(key) {
  if (memorySidebarCollapsed.has(key)) {
    memorySidebarCollapsed.delete(key);
  } else {
    memorySidebarCollapsed.add(key);
  }
  saveMemorySidebarCollapsed();
  renderMemorySidebar();
}

// 记忆视图的搜索沿用顶部同一个搜索框，关键词从 sidebar.js 取，口径保持一致。
function memorySidebarKeyword() {
  return typeof getNoteSearchKeyword === "function" ? getNoteSearchKeyword() : "";
}

function memorySidebarMatchesKeyword(card, keyword) {
  if (!keyword) {
    return true;
  }
  const text = [card.front, card.back, card.mnemonic, ...(card.types || [])]
    .filter(Boolean)
    .join("\n")
    .toLocaleLowerCase("zh-CN");
  return text.includes(keyword);
}

// 单张卡：标题最多两行（长题干不再被截成半句），下面一行是状态 + 类型 + 右对齐到期文案。
function createMemorySidebarItem(card, showType) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "memory-sidebar-item";
  item.dataset.memoryCardId = card.id;
  if (card.id === memoryCurrentCardId) {
    item.classList.add("is-active");
  }

  const front = document.createElement("span");
  front.className = "memory-sidebar-item-title";
  front.textContent = card.front || "（空白正面）";
  front.title = card.front || "";

  const sub = document.createElement("span");
  sub.className = "memory-sidebar-item-sub";

  const state = document.createElement("span");
  state.className = "memory-sidebar-state";
  state.dataset.state = card.state || "new";
  state.textContent = memoryStateText(card);
  sub.append(state);

  const typeText = showType ? (card.types || []).join(" / ") : "";
  if (typeText) {
    const type = document.createElement("span");
    type.className = "memory-sidebar-item-type";
    type.textContent = typeText;
    type.title = typeText;
    sub.append(type);
  }

  const meta = document.createElement("span");
  meta.className = "memory-sidebar-item-meta";
  meta.textContent = memorySidebarMetaText(card);
  if (isMemorySidebarGapDue(card)) {
    meta.classList.add("is-due");
  }
  sub.append(meta);

  item.append(front, sub);
  item.addEventListener("click", () => {
    memoryViewMode = "study";
    selectMemoryCard(card.id);
  });
  return item;
}

function createMemorySidebarSection(key, label, ids, cardsById, showType, collapsible = true) {
  const collapsed = collapsible && memorySidebarCollapsed.has(key);
  const section = document.createElement("section");
  section.className = "memory-sidebar-section";
  section.dataset.memorySection = key;

  const head = document.createElement(collapsible ? "button" : "div");
  head.className = "memory-sidebar-section-head";
  if (collapsible) {
    head.type = "button";
    head.setAttribute("aria-expanded", String(!collapsed));
    head.title = `${collapsed ? "展开" : "收起"}${label}`;
    head.addEventListener("click", () => toggleMemorySidebarSection(key));
  } else {
    head.classList.add("is-static");
  }

  if (collapsible) {
    const caret = document.createElement("span");
    caret.className = "memory-sidebar-section-caret";
    caret.setAttribute("aria-hidden", "true");
    caret.textContent = "▸";
    head.append(caret);
  }
  const labelEl = document.createElement("span");
  labelEl.className = "memory-sidebar-section-label";
  labelEl.textContent = label;
  const count = document.createElement("span");
  count.className = "memory-sidebar-section-count";
  count.textContent = String(ids.length);
  head.append(labelEl, count);

  const group = document.createElement("div");
  group.className = "memory-sidebar-section-list";
  group.hidden = collapsed;
  for (const id of ids) {
    const card = cardsById.get(id);
    if (card) {
      group.append(createMemorySidebarItem(card, showType));
    }
  }
  section.append(head, group);
  return section;
}

function renderMemorySidebar() {
  if (!noteList) {
    return;
  }
  if (!memorySnapshot) {
    noteList.innerHTML = "";
    const loading = document.createElement("p");
    loading.className = "memory-sidebar-empty";
    loading.textContent = "正在加载记忆卡…";
    noteList.append(loading);
    ensureMemorySnapshot()
      .then(() => {
        if (sidebarViewMode === "memory") {
          renderMemorySidebar();
        }
        renderMemoryView();
      })
      .catch((error) => {
        console.error("加载记忆卡失败:", error);
        loading.textContent = "加载失败，点「记忆」重试";
      });
    return;
  }

  const keepScrollTop = noteList.scrollTop;
  noteList.innerHTML = "";
  const stats = memorySnapshot.stats || {};
  const header = document.createElement("div");
  header.className = "memory-sidebar-header";
  const title = document.createElement("strong");
  title.textContent = memoryTypeFilter ? `记忆卡 · ${memoryTypeFilter}` : "记忆卡";
  const count = document.createElement("span");
  count.textContent = memoryTypeFilter
    ? `${stats.total ?? 0} / ${stats.allTotal ?? 0} 张`
    : `${stats.total ?? 0} 张`;
  header.append(title, count);

  const startButton = document.createElement("button");
  startButton.type = "button";
  startButton.className = "primary-button memory-sidebar-start";
  const queueCount = getMemoryQueueIds().length;
  startButton.textContent = queueCount > 0 ? `开始学习（${queueCount}）` : "新建一张卡";
  startButton.addEventListener("click", startMemoryStudyFromSidebar);

  noteList.append(header, startButton);
  if (queueCount === 0 && (stats.total ?? 0) > 0) {
    const hint = document.createElement("p");
    hint.className = "memory-sidebar-hint";
    hint.textContent = "今天的待学队列清空了";
    noteList.append(hint);
  }

  const cardsById = new Map((memorySnapshot.cards || []).map((card) => [card.id, card]));
  const queueIds = getMemoryQueueIds().filter((id) => cardsById.has(id));
  const queueSet = new Set(queueIds);
  // 稍后复习按到期时间从近到远排，下一次要面对的永远在最上面
  const scheduledIds = (memorySnapshot.queue?.scheduled || [])
    .filter((id) => cardsById.has(id) && !queueSet.has(id))
    .sort((a, b) => String(cardsById.get(a).dueAt || "").localeCompare(String(cardsById.get(b).dueAt || "")));
  const placed = new Set([...queueIds, ...scheduledIds]);
  const newIds = [...cardsById.keys()].filter((id) => !placed.has(id));
  // 类型筛选下每张卡的类型都一样，重复写反而吵；搜索时保留类型，方便看命中在哪
  const showType = !memoryTypeFilter;

  const list = document.createElement("div");
  list.className = "memory-sidebar-list";

  const keyword = memorySidebarKeyword();
  if (keyword) {
    const orderedIds = [...new Set([...queueIds, ...scheduledIds, ...cardsById.keys()])];
    const matchedIds = orderedIds.filter((id) => memorySidebarMatchesKeyword(cardsById.get(id), keyword));
    if (matchedIds.length === 0) {
      const empty = document.createElement("p");
      empty.className = "memory-sidebar-empty";
      empty.textContent = "没有找到匹配的卡片";
      list.append(empty);
    } else {
      list.append(
        createMemorySidebarSection("search", "搜索结果", matchedIds, cardsById, showType, false)
      );
    }
    noteList.append(list);
    noteList.scrollTop = keepScrollTop;
    return;
  }

  const sections = [
    { key: "today", label: "今日待学", ids: queueIds },
    { key: "later", label: "稍后复习", ids: scheduledIds },
    { key: "new", label: "新卡", ids: newIds }
  ];
  let renderedSections = 0;
  for (const section of sections) {
    if (section.ids.length === 0) {
      continue;
    }
    list.append(createMemorySidebarSection(section.key, section.label, section.ids, cardsById, showType));
    renderedSections += 1;
  }
  if (renderedSections === 0) {
    const empty = document.createElement("p");
    empty.className = "memory-sidebar-empty";
    empty.textContent = "还没有记忆卡";
    list.append(empty);
  }
  noteList.append(list);
  noteList.scrollTop = keepScrollTop;
}

function handleMemoryKeydown(event) {
  if (!memoryView || memoryView.hidden || memoryViewMode !== "study") {
    return;
  }
  const tag = event.target && event.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return;
  }
  // 判定结果出来后，空格和 Enter 都是「下一张」。
  // 焦点在按钮上时让原生 click 处理，否则会和这里各走一遍。
  if (memoryJudgeState === "result" && tag !== "BUTTON"
    && (event.code === "Space" || event.key === "Enter")) {
    event.preventDefault();
    goToNextMemoryCard();
    return;
  }
  // 光标在别处时，回车和空格都把焦点送回作答框——想答题的人不该先摸鼠标。
  // 只在「问题面 + 还没判定」成立时这么做；判定中按空格不能把答案翻出来。
  if (isMemoryAiReady() && !memoryRevealed && memoryJudgeState === "idle"
    && tag !== "BUTTON" && (event.key === "Enter" || event.code === "Space")) {
    event.preventDefault();
    memoryAnswerInput?.focus();
    return;
  }
  if (event.code === "Space") {
    event.preventDefault();
    // 配了 AI 时答案只能由判定结果翻出来，空格不承担「显示答案」。
    if (!isMemoryAiReady()) {
      revealMemoryAnswer();
    }
    return;
  }
  // E 编辑当前卡（Anki 的习惯键位）；带修饰键时让给系统快捷键。
  if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "e" || event.key === "E")) {
    if (memoryCurrentCardId) {
      event.preventDefault();
      openMemoryEditor(memoryCurrentCardId);
    }
    return;
  }
  // 数字键只在四档真的露出来时才生效：AI 模式下作答区还开着，
  // 按一下 1 就被判「重来」显然不是用户想要的。
  if (!memoryRevealed || !memoryRatingBar || memoryRatingBar.hidden) {
    return;
  }
  const rating = MEMORY_RATING_KEYS[event.key];
  if (rating) {
    event.preventDefault();
    rateMemoryCard(rating);
  }
}

// ---- 从笔记右键快速建卡 ------------------------------------------------
// 入口在 context-menu.js：「制作成记忆卡片」→ openMemoryQuickCreate(noteId)。
// 字段和记忆视图的编辑器一样（正面 / 背面 / 类型），但状态各自独立：
// memoryQuickTypes 不复用 memoryEditorTypes，免得一边编辑卡片一边右键把草稿冲掉。
//
// 卡片结构由 sm2-scheduler 的 normalizeCard 固定（front/back/types + 调度字段），
// 多写的字段会被丢掉，所以这里不做「来源笔记」关联。

// 背面预填上限：整篇笔记原样塞进去就当不了卡片，超出按段落截断并提示。
const MEMORY_QUICK_BACK_LIMIT = 4000;

// 卡片正文是纯文本（renderMemoryStudyPanel 用 textContent），markdown 标记会原样显出来，
// 所以预填时把图片、链接语法、标题井号这类纯噪音清掉，正文本身不动。
function memoryQuickStripMarkdown(raw) {
  return String(raw || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/`([^`\n]+)`/g, "$1")
    // 只去成对的双星号（粗体）：单星号在 glob / 正则里太常见，动了容易误伤
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildMemoryQuickBack(content) {
  const text = memoryQuickStripMarkdown(content);
  if (text.length <= MEMORY_QUICK_BACK_LIMIT) {
    return { text, truncated: false };
  }
  const slice = text.slice(0, MEMORY_QUICK_BACK_LIMIT);
  // 尽量在段落或句子边界断开，别把一句话劈成两半
  const boundary = Math.max(
    slice.lastIndexOf("\n\n"),
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf("\n"),
  );
  const keep = boundary > MEMORY_QUICK_BACK_LIMIT * 0.6 ? boundary + 1 : MEMORY_QUICK_BACK_LIMIT;
  return { text: slice.slice(0, keep).trim(), truncated: true };
}

async function openMemoryQuickCreate(noteId) {
  const note = (notes || []).find((item) => item.id === noteId);
  if (!note) {
    window.showToast?.("这篇笔记不在当前列表里，刷新后再试", "warning");
    return;
  }
  // 类型建议来自快照；没进过记忆视图时顺手拉一次，失败也不挡建卡。
  try {
    await ensureMemorySnapshot();
  } catch (error) {
    console.error("读取记忆卡快照失败:", error);
  }

  memoryQuickNoteId = noteId;
  memoryQuickTypes = [];
  const back = buildMemoryQuickBack(note.content);
  memoryQuickFront.value = note.title || "";
  memoryQuickBack.value = back.text;
  memoryQuickMnemonic.value = "";
  memoryQuickSource.textContent = `来自《${note.title || "未命名笔记"}》`;
  memoryQuickHint.textContent = back.truncated
    ? `原笔记较长，背面只预填了前 ${back.text.length} 字，可按需删减。Ctrl + Enter 保存。`
    : "加入后按间隔重复复习，原笔记不会改动。Ctrl + Enter 保存。";
  memoryQuickTypeInput.value = "";
  renderMemoryQuickTypes();

  if (memoryQuickDialog.open) {
    memoryQuickDialog.close();
  }
  memoryQuickDialog.showModal();
  // 正面预填的是标题，整段选中方便直接替换
  window.setTimeout(() => {
    memoryQuickFront.focus();
    memoryQuickFront.select();
  }, 0);
}

function renderMemoryQuickTypes() {
  if (!memoryQuickTypeChips) {
    return;
  }
  memoryQuickTypeChips.innerHTML = "";
  for (const name of memoryQuickTypes) {
    const chip = document.createElement("span");
    chip.className = "memory-type-chip is-selected";
    const label = document.createElement("span");
    label.textContent = name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "memory-type-chip-remove";
    remove.textContent = "×";
    remove.title = `移除「${name}」`;
    remove.setAttribute("aria-label", `移除类型 ${name}`);
    remove.addEventListener("click", () => {
      memoryQuickTypes = memoryQuickTypes.filter((item) => item !== name);
      renderMemoryQuickTypes();
    });
    chip.append(label, remove);
    memoryQuickTypeChips.append(chip);
  }
  if (memoryQuickTypes.length === 0) {
    const hint = document.createElement("span");
    hint.className = "memory-type-empty";
    hint.textContent = "还没有类型";
    memoryQuickTypeChips.append(hint);
  }
  renderMemoryQuickTypeSuggestions();
}

// 已有类型候选：规则与记忆视图编辑器一致（去重不分大小写、最多 12 个）。
function renderMemoryQuickTypeSuggestions() {
  if (!memoryQuickTypeSuggestions) {
    return;
  }
  const query = normalizeMemoryTypeName(memoryQuickTypeInput?.value || "").toLowerCase();
  const selected = new Set(memoryQuickTypes.map((name) => name.toLowerCase()));
  const options = (memorySnapshot?.types || []).filter((item) => {
    const key = item.name.toLowerCase();
    return !selected.has(key) && (!query || key.includes(query));
  });
  memoryQuickTypeSuggestions.innerHTML = "";
  memoryQuickTypeSuggestions.hidden = options.length === 0;
  if (options.length === 0) {
    return;
  }
  const label = document.createElement("span");
  label.className = "memory-type-suggestions-label";
  label.textContent = "已有类型";
  memoryQuickTypeSuggestions.append(label);
  for (const item of options) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "memory-type-chip is-ghost";
    chip.textContent = item.name;
    chip.addEventListener("click", () => addMemoryQuickTypes(item.name));
    memoryQuickTypeSuggestions.append(chip);
  }
}

function addMemoryQuickTypes(raw) {
  // 一次贴/敲多个：逗号、顿号、分号、换行都当分隔符
  const names = String(raw == null ? "" : raw).split(/[,，、;；\n]/);
  let added = false;
  for (const item of names) {
    const name = normalizeMemoryTypeName(item);
    if (!name) {
      continue;
    }
    if (memoryQuickTypes.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
      continue;
    }
    if (memoryQuickTypes.length >= MEMORY_TYPE_MAX_COUNT) {
      window.showToast?.(`一张卡最多 ${MEMORY_TYPE_MAX_COUNT} 个类型`, "warning");
      break;
    }
    memoryQuickTypes = [...memoryQuickTypes, name];
    added = true;
  }
  memoryQuickTypeInput.value = "";
  if (added) {
    renderMemoryQuickTypes();
  } else {
    renderMemoryQuickTypeSuggestions();
  }
}

async function saveMemoryQuickCardFromDialog() {
  // 输入框里还没回车的类型也算数
  const pending = memoryQuickTypeInput?.value || "";
  if (pending.trim()) {
    addMemoryQuickTypes(pending);
  }
  const front = memoryQuickFront.value.trim();
  const back = memoryQuickBack.value.trim();
  if (!front && !back) {
    window.showToast?.("正面或背面至少填一个", "warning");
    memoryQuickFront.focus();
    return;
  }
  const types = [...memoryQuickTypes];
  const mnemonic = memoryQuickMnemonic.value.trim();
  memoryQuickSaveButton.disabled = true;
  try {
    const before = new Set((memorySnapshot?.cards || []).map((card) => card.id));
    applyMemorySnapshot(await window.noticeNote.createMemoryCard({ front, back, mnemonic, types }));
    const added = (memorySnapshot?.cards || []).find((card) => !before.has(card.id));
    memoryQuickDialog.close();
    // 已经在记忆视图里，就把新卡设为当前卡：切过去直接看到刚建的那张
    if (memoryView && !memoryView.hidden) {
      memoryCurrentCardId = added?.id || memoryCurrentCardId;
      memoryViewMode = "study";
      memoryRevealed = false;
      renderNoteList();
      renderMemoryView();
    } else if (sidebarViewMode === "memory") {
      renderNoteList();
    }
    window.showToast?.(
      types.length ? `已加入记忆卡片 · ${types.join(" / ")}` : "已加入记忆卡片",
      "success",
    );
  } catch (error) {
    console.error("加入记忆卡片失败:", error);
    window.showErrorToast?.(error, "加入记忆卡片失败");
  } finally {
    memoryQuickSaveButton.disabled = false;
  }
}

function bindMemoryCardEvents() {
  memoryNewCardButton?.addEventListener("click", () => openMemoryEditor(null));
  memoryEmptyCreateButton?.addEventListener("click", () => openMemoryEditor(null));
  memorySettingsButton?.addEventListener("click", () => {
    memoryViewMode = "settings";
    renderMemoryView();
  });
  memoryRevealButton?.addEventListener("click", revealMemoryAnswer);
  memoryAnswerSubmitButton?.addEventListener("click", submitMemoryAnswer);
  // 语音作答：按一下开始，再按一下停止；停止后自动落盘并转写。
  memoryVoiceRecordButton?.addEventListener("click", () => {
    startMemoryVoiceRecording();
  });
  memoryVoiceRetranscribeButton?.addEventListener("click", () => {
    transcribeMemoryVoiceClip("manual");
  });
  memoryVoiceDiscardButton?.addEventListener("click", () => {
    releaseMemoryVoiceClip({ discardRemote: true });
  });
  memoryJudgeNextButton?.addEventListener("click", goToNextMemoryCard);
  memoryJudgeRetryButton?.addEventListener("click", retryMemoryAnswer);
  memoryJudgeOverrideButton?.addEventListener("click", openMemoryJudgeOverride);
  memoryAnswerHistoryToggle?.addEventListener("click", toggleMemoryAnswerHistory);
  // 列表倒序（最新在前）：‹ 往前翻是更早的一次，› 往后翻是更晚的一次。
  memoryComparePrev?.addEventListener("click", () => stepMemoryCompare(1));
  memoryCompareNext?.addEventListener("click", () => stepMemoryCompare(-1));
  memoryCompareAll?.addEventListener("click", toggleMemoryAnswerHistory);
  memoryAnswerInput?.addEventListener("input", () => {
    memoryAnswerDraft = memoryAnswerInput.value;
    memoryAnswerDraftCardId = memoryCurrentCardId;
    syncMemoryAnswerInputHeight();
  });
  memoryAnswerInput?.addEventListener("keydown", (event) => {
    // 输入法还在拼写时 Esc 是取消候选，不能顺手把焦点也撤走。
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    // Esc 交还键盘：光标在输入框里时 E / 空格都是普通字符，想用快捷键得先退出。
    if (event.key === "Escape") {
      event.preventDefault();
      memoryAnswerInput.blur();
      return;
    }
    // Enter 只换行，提交一律走「提交判定」按钮：写长答案时手滑按错组合键太容易提交半截答案。
  });
  // 卡片页里直接进编辑器：修改/删除都在那里，不用回侧边栏绕一圈。
  memoryEditCardButton?.addEventListener("click", () => {
    if (memoryCurrentCardId) {
      openMemoryEditor(memoryCurrentCardId);
    }
  });
  // 助记：和编辑面板里的字段同源，都是 updateMemoryCard 的 mnemonic。
  memoryMnemonicButton?.addEventListener("click", openMemoryMnemonicEditor);
  memoryMnemonicCloseButton?.addEventListener("click", () => memoryMnemonicDialog?.close());
  memoryMnemonicCancelButton?.addEventListener("click", () => memoryMnemonicDialog?.close());
  memoryMnemonicSaveButton?.addEventListener("click", saveMemoryMnemonicFromDialog);
  memoryMnemonicDialog?.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    // 纯 Enter 留给换行；Ctrl / Cmd + Enter 才是保存（和快速建卡一致）。
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      saveMemoryMnemonicFromDialog();
    }
  });
  memoryCancelEditButton?.addEventListener("click", () => {
    memoryEditingCardId = null;
    memoryViewMode = "study";
    renderMemoryView();
  });
  memorySaveCardButton?.addEventListener("click", saveMemoryCardFromEditor);
  memoryDeleteCardButton?.addEventListener("click", deleteMemoryCardFromEditor);
  memoryTypeInput?.addEventListener("keydown", (event) => {
    // 中文输入法还在拼写时按回车是「选词」，不能当成提交类型名
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Enter" || event.key === "," || event.key === "，" || event.key === "、") {
      event.preventDefault();
      commitMemoryTypeInput();
      return;
    }
    // 空输入按退格删掉最后一个类型，和常见标签输入一致
    if (event.key === "Backspace" && !memoryTypeInput.value && memoryEditorTypes.length > 0) {
      event.preventDefault();
      memoryEditorTypes = memoryEditorTypes.slice(0, -1);
      renderMemoryTypeChips();
    }
  });
  memoryTypeInput?.addEventListener("input", renderMemoryTypeSuggestions);
  // 点到别处（比如直接点保存）时把没回车的类型一起收下；
  // 但切窗口造成的 blur 不算，免得输入一半的类型被 Alt+Tab 切成 chip。
  memoryTypeInput?.addEventListener("blur", () => {
    if (document.hasFocus()) {
      commitMemoryTypeInput();
    }
  });
  memoryResetSettingsButton?.addEventListener("click", resetMemorySettingsInputs);
  memoryCancelSettingsButton?.addEventListener("click", () => {
    memoryViewMode = "study";
    renderMemoryView();
  });
  memorySaveSettingsButton?.addEventListener("click", saveMemorySettingsFromPanel);
  for (const button of document.querySelectorAll("[data-memory-rating]")) {
    button.addEventListener("click", () => rateMemoryCard(button.dataset.memoryRating));
  }
  memoryAnswerReviewCopy?.addEventListener("click", copyMemorySuggestedAnswer);
  memoryAnswerReviewEdit?.addEventListener("click", editMemoryCardWithSuggestedAnswer);
  // 判定理由只看两行，长理由靠这个开关铺开看完整版
  memoryJudgeReasonToggle?.addEventListener("click", () => {
    memoryJudgeReasonExpanded = !memoryJudgeReasonExpanded;
    syncMemoryJudgeReasonToggle();
  });
  // 切换笔记库时主进程会整组换牌，这里跟着换快照；当前卡失效就回退到队首。
  window.noticeNote?.onMemoryChanged?.((snapshot) => {
    applyMemorySnapshot(snapshot);
    memorySnapshotDay = currentMemoryDayStamp();
    if (!getMemoryCardById(memoryCurrentCardId)) {
      memoryCurrentCardId = getMemoryQueueIds()[0] || snapshot.cards[0]?.id || null;
      memoryRevealed = false;
    }
    // 切库或别处删卡后，正在编辑的卡可能已经不在了：退回学习页，
    // 免得编辑面板挂着上一副牌组的内容。
    if (memoryViewMode === "editor" && memoryEditingCardId && !getMemoryCardById(memoryEditingCardId)) {
      memoryEditingCardId = null;
      memoryViewMode = "study";
      memoryRevealed = false;
    }
    if (sidebarViewMode === "memory") {
      renderMemorySidebar();
    }
    if (memoryView && !memoryView.hidden) {
      renderMemoryView();
    }
  });
  // 快速建卡弹框：笔记右键进入，字段与编辑器同款但状态独立（见上方 memoryQuick* 一组）。
  memoryQuickCloseButton?.addEventListener("click", () => memoryQuickDialog?.close());
  memoryQuickCancelButton?.addEventListener("click", () => memoryQuickDialog?.close());
  memoryQuickSaveButton?.addEventListener("click", saveMemoryQuickCardFromDialog);
  memoryQuickDialog?.addEventListener("close", () => {
    // 关掉即清场，下次打开从新笔记重新预填，不残留上一篇的类型
    memoryQuickNoteId = null;
    memoryQuickTypes = [];
    if (memoryQuickTypeInput) {
      memoryQuickTypeInput.value = "";
    }
    if (memoryQuickMnemonic) {
      memoryQuickMnemonic.value = "";
    }
  });
  memoryQuickDialog?.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    // Ctrl / Cmd + Enter 保存；纯 Enter 留给 textarea 换行
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      saveMemoryQuickCardFromDialog();
    }
  });
  memoryQuickTypeInput?.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Enter" || event.key === "," || event.key === "，" || event.key === "、") {
      event.preventDefault();
      addMemoryQuickTypes(memoryQuickTypeInput.value);
      return;
    }
    if (event.key === "Backspace" && !memoryQuickTypeInput.value && memoryQuickTypes.length > 0) {
      event.preventDefault();
      memoryQuickTypes = memoryQuickTypes.slice(0, -1);
      renderMemoryQuickTypes();
    }
  });
  memoryQuickTypeInput?.addEventListener("input", renderMemoryQuickTypeSuggestions);
  memoryQuickTypeInput?.addEventListener("blur", () => {
    // 切换窗口造成的 blur 不算，否则输入一半的类型被 Alt+Tab 切成 chip
    if (document.hasFocus() && memoryQuickTypeInput.value.trim()) {
      addMemoryQuickTypes(memoryQuickTypeInput.value);
    }
  });
  document.addEventListener("keydown", handleMemoryKeydown);

  // 应用一直开着跨过零点时，昨晚的数字会一直挂着。回到窗口时对一次日期。
  window.addEventListener("focus", () => {
    if (sidebarViewMode !== "memory" && (!memoryView || memoryView.hidden)) {
      return;
    }
    ensureMemorySnapshot()
      .then((snapshot) => {
        applyMemorySnapshot(snapshot);
        if (sidebarViewMode === "memory") {
          renderMemorySidebar();
        }
        if (!memoryView || memoryView.hidden) {
          return;
        }
        // 正在编辑卡片或改参数时只刷统计，不重画面板：
        // 重画会把输入框写回快照值，Alt+Tab 切回来刚敲的内容就没了。
        if (memoryViewMode === "study") {
          renderMemoryView();
        } else {
          renderMemoryStats();
        }
      })
      .catch((error) => console.error("刷新记忆卡快照失败:", error));
  });
}

bindMemoryCardEvents();
