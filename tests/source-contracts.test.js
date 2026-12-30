// 源码契约测试：这些断言锁住 P0/P1 修复的关键实现形状。
// 纯逻辑已在各自的单元测试里覆盖；这里防止「改着改着又把接线拆掉」。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PC = path.join(ROOT, 'notice_note_client_pc/src');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}
function pc(file) {
  return read(`notice_note_client_pc/src/${file}`);
}
function app(file) {
  return read(`notice_note_client_app/src/${file}`);
}

test('P0-1 资源归天日期与主次角色必须落盘并在重扫时回填', () => {
  const main = pc('main.js');
  assert.match(main, /loadResourceMetadata\(\)/, '重扫前必须读取落盘元数据');
  assert.match(pc('lib/library-scan.js'), /applyResourceMetadata\(scanned, target\.metadata/, '扫描时要回填');
  assert.match(main, /async function persistReviewMetadata\(entry, target, filePath\)/);
  assert.match(main, /setResourceMetadata\(filePath, target\)/);
  assert.match(main, /await saveResourceMetadata\(\)/);
  assert.match(main, /async function restoreReviewState\(snapshot, error\)/, '写盘失败要能回滚');
  assert.match(main, /moveResourceMetadataTree\(resourceMetadata/, '文件夹改名要迁移资源 key');
});

test('P0-2 切换笔记必须重建 EditorState，不能只 dispatch 全文 changes', () => {
  const entry = fs.readFileSync(path.join(PC, 'editor-entry.js'), 'utf8');
  const setMarkdown = entry.slice(entry.indexOf('setMarkdown(value)'), entry.indexOf('insertMarkdown(value)'));
  assert.match(setMarkdown, /view\.setState\(buildEditorState\(nextValue\)\)/);
  assert.doesNotMatch(setMarkdown, /view\.dispatch\(\{\s*changes/, '不能把整篇替换塞进 undo 历史');
  const bundle = fs.readFileSync(path.join(PC, 'vendor/editor.bundle.js'), 'utf8');
  assert.match(bundle, /\.setState\(/, 'bundle 必须重新生成过');
});

test('P0-3 外部打开传 { type, id }，不再静默 catch(console.error)', () => {
  const viewers = pc('renderer/viewers.js');
  assert.match(viewers, /openEntryWithDefaultApp\(\{ type: 'file', id: file\.id \}\)/);
  assert.doesNotMatch(viewers, /openEntryWithDefaultApp\(\{ path:/);
  assert.match(viewers, /showErrorToast\?\.\(error, '无法用默认应用打开'\)/);
});

test('P0-4 / R4 启动与切换存储位置都要确保 .study_notice 存在', () => {
  const main = pc('main.js');
  assert.match(main, /await ensureReviewFolder\(/);
  const useNotesPath = main.slice(
    main.indexOf('async function useNotesPath('),
    main.indexOf('async function chooseNotesPath('),
  );
  assert.match(useNotesPath, /await migrateReviewFolder\(\);/, '切库后也必须建目录');
  assert.match(pc('lib/review-folder.js'), /fs\.mkdir\(reviewPath, \{ recursive: true \}\)/);
  const review = pc('renderer/review-browser.js');
  assert.match(review, /showErrorToast\?\.\(/, '失败要给用户可见反馈');
  assert.match(review, /window\.noticeNote\.listFolders\(\)/, '兜底重拉文件夹列表');
});

test('P0-5 退出前统计 dirty 并询问；保护目录草稿不落 localStorage', () => {
  const boot = pc('renderer/boot.js');
  const editor = pc('renderer/editor.js');
  assert.match(boot, /window\.noticeNoteGetDirtySummary =/);
  assert.match(boot, /window\.noticeNoteSaveAllForQuit =/);
  assert.match(boot, /window\.noticeNoteFlushForQuit =/);
  assert.match(pc('main.js'), /async function requestQuit\(\)/);
  assert.match(pc('main.js'), /buttons: \['保存并退出', '不保存直接退出', '取消'\]/);
  assert.match(editor, /protectedContentDropped: true/, '草稿正文不能明文写入');
  assert.match(editor, /scheduleDraftsToStorage|scheduleNoteRecovery/, '按键写入要 debounce');
});

test('P1-6 旧按笔记提醒 UI 已彻底移除，数据字段仍保留供迁移', () => {
  const renderer = ['renderer/boot.js', 'renderer/editor.js', 'renderer/dom.js', 'renderer/sidebar.js']
    .map(pc).join('\n');
  for (const name of [
    'openReminderConfigButton', 'reminderDialog', 'reminderInput',
    'renderReminders', 'addAutoReminders', 'createReminderDate', 'skipWeekend'
  ]) {
    assert.doesNotMatch(renderer, new RegExp(`\\b${name}\\b`), `${name} 不应再出现`);
  }
  assert.doesNotMatch(pc('index.html'), /richtext/);
  assert.match(pc('main.js'), /migrateRemindersToDays\(\)/, '历史数据迁移入口必须保留');
});

test('P1-7 通知不泄露锁定目录标题；离线包不谎报已解锁', () => {
  const main = pc('main.js');
  assert.match(main, /function isProtectedContent\(folderId\)/);
  assert.match(main, /getReviewDayContent\(record\.dayKey, \{ includeProtected: false \}\)/);
  // 手机快照摘要已抽到 lib/mobile-export.js
  const mobileExport = pc('lib/mobile-export.js');
  assert.match(mobileExport, /isUnlocked: false/);
  assert.match(mobileExport, /isPlaintextExport: isFolderProtected\(folder\)/);
  assert.match(app('app.js'), /此离线包未加密|未加密/);
  assert.match(app('app.js'), /normalizeMobileFolder/);
});

test('P1-8 自动排期已下线，日期工具保留月平移能力', () => {
  const main = pc('main.js');
  assert.doesNotMatch(main, /autoScheduleDayReminders/, '自动排期入口必须彻底移除');
  assert.doesNotMatch(main, /AUTO_REMINDER_DAY_OFFSETS/, '主进程不再引用自动排期偏移表');
  const dateUtils = pc('lib/date-utils.js');
  assert.match(dateUtils, /function addMonthsClamped\(date, months\)/);
});

test('P1-9 离线包导入全量预校验 + 单事务写入', () => {
  const source = app('app.js');
  assert.match(source, /planMobileAssets\(snapshot, file\.size, assetOffset\)/);
  // 事务执行统一收敛到 store.js（同步落库也走同一入口）：跨 store 单事务 + 中止回滚保障不变
  assert.match(source, /NoticeNoteStore\.runAssetTransaction\(\{/);
  const store = app('store.js');
  assert.match(store, /transaction\(\[ASSET_STORE, SNAPSHOT_STORE\], 'readwrite'\)/);
  assert.match(store, /transaction\.onabort/);
  assert.doesNotMatch(source, /window\.open\(/);
});

test('P1-13 错过的提醒不写「已看过」锚点，改为补通知', () => {
  const main = pc('main.js');
  const settle = main.slice(main.indexOf('async function settleExpiredReminders()'), main.indexOf('function flushMissedReminderNotice()'));
  assert.doesNotMatch(settle, /dailyReviewHistory\[/, '错过的提醒不能假装用户看过');
  assert.match(settle, /pendingMissedReminderNotice/);
  assert.match(main, /flushMissedReminderNotice\(\)/);
});

test('P1-12 复习完成入口已整体移除', () => {
  const reviewBrowser = pc('renderer/review-browser.js');
  const main = pc('main.js');
  assert.doesNotMatch(reviewBrowser, /renderReviewPanelCompleteBar/, '完成回顾按钮必须移除');
  assert.doesNotMatch(reviewBrowser, /getTodayDailyReviewDayKey/, '今日回顾选中态必须移除');
  assert.doesNotMatch(main, /handleDailyReview/, '主进程不再处理完成/明天再看');
  assert.doesNotMatch(pc('preload.js'), /handleDailyReview/, '渲染层不能拿到完成接口');
  assert.doesNotMatch(pc('ipc/library.js'), /daily-review:handle/, 'IPC 入口一并移除');
});

test('P2-15/18/21/25/26/28 关键接线都在', () => {
  const main = pc('main.js');
  assert.match(main, /async function refreshAfterFolderStructureChange\(\)/);
  assert.match(main, /set noteFileMap\(value\) \{ noteFileMap = value; \}/);
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(pc('lib/library-scan.js'), /shouldSkipScanEntry\(entry\.name/);
  assert.match(main, /async function cleanupOrphanImageAssets/);
  assert.match(main, /readJsonWithCorruptFallback\(getConfigPath\(\), null\)/);
  // 文件夹写操作的返回值也不能泄漏内部对象（passwordHash/passwordSalt）。
  assert.match(main, /return sanitizeFolderForClient\(folder\);/);
  assert.match(main, /return getVisibleFolders\(\);/);
  assert.match(pc('ipc/folders.js'), /return ctx\.sanitizeFolderForClient\(/);
  assert.match(pc('index.html'), /http-equiv="Content-Security-Policy"/);
  const editorEntry = fs.readFileSync(path.join(PC, 'editor-entry.js'), 'utf8');
  assert.match(editorEntry, /cm-remote-image-hint/, '远程图片必须点击后才加载');
  assert.match(editorEntry, /const isRemote =/);
  assert.match(editorEntry, /const loadRemote = \(\) =>/);
});

test('API Key 落盘走 safeStorage 密文，读取时解密', () => {
  const main = pc('main.js');
  assert.match(main, /const \{ createSecretBox \} = require\('\.\/lib\/secret-box'\)/);
  assert.match(main, /safeStorage\.isEncryptionAvailable\(\)/);
  assert.match(main, /aiJudge: secretBox\.sealConfig\(aiJudgeConfig\)/);
  assert.match(main, /voiceAsr: secretBox\.sealConfig\(voiceAsrConfig\)/);
  assert.match(main, /normalizeAiJudgeConfig\(secretBox\.openConfig\(config\.aiJudge\)\)/);
  assert.match(main, /toStoredAsrConfig\(secretBox\.openConfig\(config\.voiceAsr\)\)/);
  const secretBox = pc('lib/secret-box.js');
  assert.match(secretBox, /enc:v1:/);
  assert.match(secretBox, /function openConfig\(config\)/);
});

test('P2-17/24 状态收敛与共享天索引', () => {
  assert.match(pc('renderer/state.js'), /const appState = \{/);
  assert.match(pc('renderer/state.js'), /Object\.defineProperty\(globalThis, key/);
  assert.match(pc('renderer/review-browser.js'), /toReviewDayMap\(buildDayIndex\(/);
  assert.match(pc('renderer/sidebar.js'), /return buildCalendarEntries\(/);
});

test('P2-19/20/29 测试、lint、CI 与打包配置', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts.test, 'node --test tests/*.test.js');
  assert.match(pkg.scripts.lint, /eslint/);
  assert.ok(pkg.devDependencies.eslint);
  assert.ok(!pkg.build.files.some((entry) => entry.includes('node_modules/**/*')));
  assert.ok(!pkg.build.files.some((entry) => entry.includes('notice_note_client_app')));
  assert.ok(!pkg.dependencies['@capacitor/core'], 'Android 依赖不能进 PC 安装包');
  assert.ok(pkg.devDependencies['@capacitor/core']);
  assert.ok(fs.existsSync(path.join(ROOT, '.github/workflows/ci.yml')));
  // APK 的 versionName 必须和根 package.json 对齐，否则发布页写的版本和装上的不是一回事。
  // 不写死具体版本号：每次发版只改两处，不再让这条断言跟着蹦。
  const versionName = pkg.version.replace(/\./g, '\\.');
  assert.match(
    read('notice_note_client_app/android/app/build.gradle'),
    new RegExp(`versionName "${versionName}"`),
    'Android versionName 要和根 package.json 一致',
  );
});

test('第二轮 R2/R3/R6/R7/R8/R9/R10/R16/R17/R18 接线都在', () => {
  const main = pc('main.js');
  const boot = pc('renderer/boot.js');
  const editor = pc('renderer/editor.js');
  const appSource = app('app.js');

  // R2：通知不再靠窗口创建后抢跑 send，改由渲染层拉取 + ack
  assert.match(main, /ipcMain\.handle\('reminders:take-pending'/);
  assert.match(main, /ipcMain\.handle\('reminders:ack-pending'/);
  assert.match(main, /once\('did-finish-load'/);
  assert.match(boot, /takePendingReminders\?\.\(\)/);
  assert.match(boot, /ackPendingReminders\?\.\(\)/);

  // R3：保护目录-only 提醒；回顾锚点下线后，发完通知只结算这一条，不再分叉写「看过」
  assert.match(main, /buildDayReminderNotice\(\{/);
  assert.doesNotMatch(main, /markAsReviewed/, '「写看过锚点」的分支必须随回顾功能一起删掉');

  // R6：两个图片 widget 共用远程门控
  const editorEntry = fs.readFileSync(path.join(PC, 'editor-entry.js'), 'utf8');
  assert.equal((editorEntry.match(/createImageGate\(/g) || []).length, 3,
    '1 处定义 + ImageWidget + ImageBelowWidget');
  assert.doesNotMatch(editorEntry, /image\.src = this\.src;/, 'widget 不应再直接赋值 src');

  // R7 / R8 / R9 / R10
  assert.match(main, /resourceMetadata = previousState\.resourceMetadata/);
  assert.match(main, /const previousResourceMetadata = structuredClone\(resourceMetadata\)/);
  // 扫描已抽到 lib/library-scan.js，点文件过滤规则跟着实现走。
  const scanner = pc('lib/library-scan.js');
  assert.match(scanner.slice(scanner.indexOf('async function scanNotes('), scanner.indexOf('async function scanResources(')),
    /shouldSkipScanEntry\(entry\.name, false, reviewFolderName\)/);
  assert.match(main, /不能删除包含日记目录的文件夹/);
  assert.match(pc('ipc/folders.js'), /ctx\.assertMutableFolder\(folder, '移动'\)/);

  // R16：PDF 文本层也懒加载，搜索时补齐
  const viewers = pc('renderer/viewers.js');
  assert.match(viewers, /async function ensureAllPdfTextLayers\(\)/);
  assert.match(viewers, /textRenderPromise/);
  assert.match(boot, /ensureAllPdfTextLayers\(\)\)\.then\(updateViewerSearch\)/);

  // R17：Android 死代码删除
  assert.doesNotMatch(appSource, /function writeOfflineValue\(/);
  assert.doesNotMatch(appSource, /function deleteUnusedOfflineAssets\(/);
  assert.match(appSource, /function readOfflineValue\(/);

  // R18：密码设置后立刻重写草稿；加载时按当前 folders 再过滤
  assert.match(pc('renderer/sidebar.js'), /flushDraftsToStorage\(\);/);
  assert.match(editor, /const protectedNow = isDraftInProtectedFolder\(draft\)/);

  // R5：草稿图片入口
  assert.match(editor, /草稿暂不支持插入图片/);
  assert.match(editor, /草稿暂不支持粘贴图片/);
  assert.match(pc('renderer/context-menu.js'), /!activeDraftId/);
});

test('第三轮收尾：待发提醒持久化、切库隔离、草稿富文本图片与本地脱敏', () => {
  const main = pc('main.js');
  const editor = pc('renderer/editor.js');

  // 错过提醒待发状态持久化，ack 后才清空并落盘
  assert.match(main, /normalizePendingMissedReminderNotice\(config\.pendingMissedReminderNotice\)/);
  assert.match(main, /missedReminderNoticeDate,\s*\n\s*pendingMissedReminderNotice/);
  assert.match(main, /ipcMain\.handle\('reminders:ack-pending', async \(\) => \{[\s\S]*await saveConfig\(\)/);
  assert.match(main, /id: `missed:\$\{notice\.date\}`/);

  // 切库按库隔离：同一路径直接返回；切换后清空提醒/日志/历史
  assert.match(main, /path\.resolve\(nextPath\) === path\.resolve\(getNotesPath\(\)\)/);
  assert.match(main, /dayReminders = \[\];\s*\n\s*dayRemindersMigrated = false;/);
  assert.match(main, /pendingMissedReminderNotice = previousState\.pendingMissedReminderNotice/);
  assert.match(main, /sendDayRemindersChanged\(\)/);

  // 富文本粘贴：草稿不逐张保存图片，只保留文字并提示
  assert.match(editor, /const isDraft = Boolean\(activeDraftId\)/);
  assert.match(editor, /已只保留文字内容/);
  assert.match(editor, /if \(isDraft\) \{\s*\n\s*imageMarkdownMap\.set\(src, ""\)/);

  // 加载时按当前密码目录脱敏后立即回写 localStorage
  assert.match(editor, /localStorage\.setItem\(DRAFTS_PERSIST_KEY, JSON\.stringify\(sanitizedDrafts\)\)/);

  // 设置页说明切库不会迁移提醒
  assert.match(pc('index.html'), /切换后新库从空白的提醒与日记开始/);
});

test('侧边栏拖拽排序：目录/笔记/资源文件各自成组，顺序落 config', () => {
  const main = pc('main.js');
  const sidebar = pc('renderer/sidebar.js');
  const library = pc('ipc/library.js');
  const preload = pc('preload.js');

  // 主进程：顺序只存 id 数组，合并/移动走可测纯函数
  assert.match(main, /let sidebarOrder = \{ folders: \[\], notes: \[\], files: \[\] \}/);
  assert.match(main, /mergeSidebarOrder\(base, sidebarOrder\[kind\]\)/);
  assert.match(main, /moveSidebarEntry\(merged, dragId, targetId, position\)/);
  assert.match(library, /ipcMain\.handle\('sidebar:reorder', ctx\.reorderSidebar\)/);
  assert.match(main, /openExternalUrl,\s*\n\s*reorderSidebar,/);
  assert.match(preload, /reorderSidebar: \(kind, dragId, targetId, position\)/);
  // 顺序随 config 落盘、切库时重置并纳入回滚快照
  assert.match(main, /sidebarOrder,\s*\n\s*reviewDayOrder,/);
  assert.match(main, /sidebarOrder = \{ folders: \[\], notes: \[\], files: \[\] \};/);
  assert.match(main, /sidebarOrder = previousState\.sidebarOrder;/);

  // 渲染层：三组各自套排序，分组顺序（目录 → 笔记 → 资源文件）由渲染顺序保证
  assert.match(sidebar, /sortBySidebarOrder\(\s*getCurrentFolders\(\),/);
  assert.match(sidebar, /sortBySidebarOrder\(orderedNotes, "notes"/);
  assert.match(sidebar, /"files",\s*\n\s*\(file\) => file\.id,/);
  // 落点判定：上下边缘是排序，中间留给目录的「移入」
  assert.match(sidebar, /const DROP_EDGE_RATIO = 0\.3;/);
  assert.match(sidebar, /kind === "folders" && position && drag\.id !== folder\.id/);
  assert.match(sidebar, /bindSidebarReorder\(item, "notes", note\.id\)/);
  assert.match(sidebar, /bindSidebarReorder\(item, "files", file\.id\)/);
});

test('日记面板当天文件拖拽排序：顺序按天存', () => {
  const main = pc('main.js');
  const review = pc('renderer/review-browser.js');
  const sidebar = pc('renderer/sidebar.js');
  const library = pc('ipc/library.js');
  const preload = pc('preload.js');

  // 主进程：每天一份 key 数组（note:/file: 前缀），默认顺序由纯函数算
  assert.match(main, /let reviewDayOrder = \{\};/);
  assert.match(main, /normalizeReviewDayOrder\(config\.reviewDayOrder, isValidReviewDate\)/);
  assert.match(main, /buildDefaultReviewDayOrder\(dayNotes, dayFiles\)/);
  assert.match(main, /mergeSidebarOrder\(base, reviewDayOrder\[dayKey\] \|\| \[\]\)/);
  assert.match(main, /reviewDayOrder = \{ \.\.\.reviewDayOrder, \[dayKey\]: next \}/);
  assert.match(library, /ipcMain\.handle\('review-day:reorder', ctx\.reorderReviewDayFile\)/);
  assert.match(preload, /reorderReviewDayFile: \(dayKey, dragKey, targetKey, position\)/);
  assert.match(main, /reorderSidebar,\s*\n\s*reorderReviewDayFile,/);
  // 落盘、切库重置、回滚快照三处都要带上，漏一处就会出现「拖了但下次启动回到原样」
  assert.match(main, /sidebarOrder,\s*\n\s*reviewDayOrder,/);
  assert.match(main, /sidebarOrder = \{ folders: \[\], notes: \[\], files: \[\] \};\s*\n\s*reviewDayOrder = \{\};/);
  assert.match(main, /reviewDayOrder: \{ \.\.\.reviewDayOrder \},/);
  assert.match(main, /reviewDayOrder = previousState\.reviewDayOrder;/);
  // 面板靠 appSettings 拿到顺序，不额外开广播
  assert.match(main, /sidebarOrder,\s*\n\s*reviewDayOrder,\s*\n\s*dayReminders: listDayReminders\(\)/);

  // 渲染层：同一天内按手动顺序渲染，只认同一天的拖拽
  assert.match(review, /sortReviewDayEntries\(entries, appSettings\?\.reviewDayOrder\?\.\[dayKey\]\)/);
  assert.match(review, /reviewFileDrag = \{ dayKey, key: entry\.key \}/);
  assert.match(review, /if \(!drag \|\| drag\.dayKey !== dayKey \|\| drag\.key === key\)/);
  assert.match(review, /bindReviewDayFileReorder\(node, dayKey, entry\.key\)/);
  assert.match(review, /reorderReviewDayFile\(\s*\n?\s*dayKey,/);
  // 手柄由 createReviewDayItem 按需渲染，搜索结果那种平铺列表不带手柄
  assert.match(sidebar, /if \(drag\) \{/);
  assert.match(sidebar, /dragHandle\.title = "拖动调整这一天的顺序"/);
});

test('P2-27 主题图已纳入版本控制', () => {
  for (const name of ['deepseek_whale.png', 'deepseek_whale_dark.png']) {
    assert.ok(fs.existsSync(path.join(PC, `assets/themes/${name}`)));
  }
  assert.match(read('.gitignore'), /\.dsh-vision-router\//);
});

test('记忆卡模块：SM-2 调度与 .memory_card 落盘接线', () => {
  const main = pc('main.js');
  const preload = pc('preload.js');
  const memoryIpc = pc('ipc/memory-cards.js');
  const sidebar = pc('renderer/sidebar.js');
  const dom = pc('renderer/dom.js');
  const memory = pc('renderer/memory.js');
  const index = pc('index.html');

  // 数据目录必须挂在笔记库下（源码根目录打包后是只读 asar，写不进去）
  assert.match(main, /function getMemoryCardDirPath\(\) \{\s*\n\s*return path\.join\(getNotesPath\(\), MEMORY_CARD_DIR_NAME\);/);
  assert.match(main, /path\.join\(getMemoryCardDirPath\(\), MEMORY_CARD_FILE_NAME\)/);
  assert.match(main, /path\.join\(getMemoryCardDirPath\(\), MEMORY_SETTINGS_FILE_NAME\)/);

  // 启动与切换笔记库都要重新读；切库失败要整体回滚
  assert.match(main, /await loadNotes\(\);\s*\n\s*\/\/ 记忆卡跟着笔记库走[\s\S]{0,140}await loadMemoryCards\(\);/);
  assert.match(main, /await loadNotes\(\);\s*\n\s*await loadMemoryCards\(\);/);
  assert.match(main, /memoryCards = previousState\.memoryCards;/);
  assert.match(main, /memorySettings = previousState\.memorySettings;/);
  // 切库后必须广播新快照，否则界面停在旧库的卡片上
  assert.match(main, /function sendMemoryChanged\(\)/);
  assert.match(main, /await loadMemoryCards\(\);\s*\n\s*await loadMemoryAnswers\(\);\s*\n\s*sendMemoryChanged\(\);/);
  assert.match(preload, /onMemoryChanged: \(callback\) => \{/);

  // IPC 链路：主进程 handler → preload 暴露 → 渲染层调用
  assert.match(memoryIpc, /ipcMain\.handle\('memory:list', async \(\) => \{/);
  assert.match(memoryIpc, /ipcMain\.handle\('memory:review', ctx\.reviewMemoryCard\)/);
  assert.match(memoryIpc, /ipcMain\.handle\('memory:settings:update', ctx\.updateMemoryCardSettings\)/);
  assert.match(preload, /reviewMemoryCard: \(payload\) => ipcRenderer\.invoke\('memory:review', payload\)/);
  assert.match(preload, /updateMemorySettings: \(settings\) => ipcRenderer\.invoke\('memory:settings:update', settings\)/);
  assert.match(main, /registerMemoryIpc\(ipcContext\);/);

  // 导航入口与侧边栏分发
  assert.match(index, /id="showMemoryButton"/);
  assert.match(index, /renderer\/memory\.js/);
  assert.match(dom, /const memoryView = document\.querySelector\("#memoryView"\);/);
  assert.match(sidebar, /\["reminder", "memory"\]\.includes\(mode\)/);
  assert.match(sidebar, /if \(sidebarViewMode === "memory"\) \{\s*\n\s*renderMemorySidebar\(\);/);

  // 修改/删除入口挂在卡片信息行上：编辑按钮进编辑器，删除按钮在编辑器里。
  assert.match(index, /id="memoryEditCardButton"/);
  assert.match(dom, /const memoryEditCardButton = document\.querySelector\("#memoryEditCardButton"\);/);
  assert.match(memory, /memoryEditCardButton\?\.addEventListener\("click", \(\) => \{/);
  assert.match(memory, /memoryDeleteCardButton\?\.addEventListener\("click", deleteMemoryCardFromEditor\);/);

  // 切窗口回来不能清空正在编辑的草稿：只有显式打开编辑器才回填表单
  assert.match(memory, /memoryEditorSession \+= 1;/);
  assert.match(memory, /if \(memoryEditorRenderedSession === memoryEditorSession\) \{\s*\n\s*return;/);
  assert.match(
    memory,
    /if \(memoryViewMode === "study"\) \{\s*\n\s*renderMemoryView\(\);\s*\n\s*\} else \{\s*\n\s*renderMemoryStats\(\);/
  );

  // 侧边栏选中态跟着卡面走：只切 class，不重建列表（否则滚动位置会跳）
  assert.match(memory, /item\.dataset\.memoryCardId = card\.id;/);
  assert.match(memory, /function syncMemorySidebarActive\(\)/);
  assert.match(memory, /item\.classList\.toggle\("is-active", item\.dataset\.memoryCardId === memoryCurrentCardId\);/);

  // 笔记右键快速建卡：菜单项只对笔记出现，弹框状态与编辑器的 memoryEditorTypes 分开持有
  assert.match(index, /id="memoryQuickDialog"/);
  assert.match(index, /id="memoryQuickTypeChips"/);
  assert.match(pc('renderer/dom.js'), /const memoryQuickDialog = document\.querySelector\("#memoryQuickDialog"\);/);
  assert.match(pc('renderer/context-menu.js'), /if \(entry\.type === "note"\) \{\s*\n\s*contextMenu\.append\(\s*\n\s*createContextMenuItem\("制作成记忆卡片"/);
  assert.match(memory, /async function openMemoryQuickCreate\(noteId\)/);
  assert.match(memory, /memoryQuickTypes = \[\];/);
  // 编辑器保存卡片（带助记）与右键快速建卡（也带助记）是两条独立的调用
  assert.match(memory, /: await window\.noticeNote\.createMemoryCard\(\{ front, back, mnemonic, types \}\);/);
  assert.match(
    memory,
    /applyMemorySnapshot\(await window\.noticeNote\.createMemoryCard\(\{ front, back, mnemonic, types \}\)\)/
  );
});

test('记忆卡到期文案自己走：分钟级步骤到点自动回队列，不必再点一下「记忆」', () => {
  const index = pc('index.html');
  const memory = pc('renderer/memory.js');

  // 文案不另写一套：渲染层加载同一份 sm2 UMD（依赖顺序 date-utils → memory-types）
  assert.match(
    index,
    /<script src="\.\/lib\/date-utils\.js"><\/script>\s*\n\s*<script src="\.\/lib\/memory-types\.js"><\/script>\s*\n\s*<script src="\.\/lib\/sm2-scheduler\.js"><\/script>/,
    'index.html 要按依赖顺序加载调度器，才能共用 describeGap / isCardDue'
  );
  assert.match(memory, /function memoryGapText\(card, now = Date\.now\(\)\)/);
  assert.match(
    memory,
    /scheduler\.isCardDue\(card, now\) \? "现在" : scheduler\.describeGap\(card\.dueAt, now\)/
  );
  // 两处文案（学习页 / 侧栏）都走同一个函数，不再直接拼 dueLabel
  assert.match(memory, /memoryCardMeta\.textContent = memoryStudyMetaText\(card\);/);
  assert.match(memory, /meta\.textContent = memorySidebarMetaText\(card\);/);

  // 视图开着起定时器、离开就停；到点重取快照，让队列与统计跟着变
  assert.match(memory, /const MEMORY_DUE_TICK_MS = 5000;/);
  assert.match(memory, /memoryDueTimer = window\.setInterval\(tickMemoryDue, MEMORY_DUE_TICK_MS\);/);
  assert.match(memory, /if \(hasMemoryDueCrossed\(now\)\) \{\s*\n\s*refreshMemoryDueSnapshot\(\);/);
  assert.match(memory, /function startMemoryDueTicker\(\)/);
  assert.match(memory, /startMemoryDueTicker\(\);/, 'openMemoryView 要起定时器');
  assert.match(memory, /stopMemoryDueTicker\(\);/, 'closeMemoryView 要停定时器');
  // 只有文案就地改；重画列表会甩掉滚动位置，所以刷新时要把它留住
  assert.match(memory, /function syncMemoryDueText\(now\)/);
  assert.match(memory, /const keepScrollTop = noteList\.scrollTop;/);
  assert.match(memory, /noteList\.scrollTop = keepScrollTop;/);
});

test('记忆卡学习顺序：默认按顺序、可切随机，并随同步清单带到手机端', () => {
  const sm2 = pc('lib/sm2-scheduler.js');
  const store = pc('lib/memory-card-store.js');
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');
  const memory = pc('renderer/memory.js');

  // 设置项归属牌组设置：默认值 + 归一化白名单，非法值不能把队列排成别的样
  assert.match(sm2, /const STUDY_ORDERS = \['sequential', 'random'\];/);
  assert.match(sm2, /studyOrder: 'sequential',/);
  assert.match(sm2, /studyOrder: STUDY_ORDERS\.includes\(input\.studyOrder\)/);
  // 队列构建必须把 settings 传进 getQueue，否则面板改了不生效
  assert.match(store, /const queue = getQueue\(cards, now, settings\);/);
  assert.match(sm2, /function getQueue\(cards, now = Date\.now\(\), options = \{\}\)/);

  // 面板：HTML 下拉 → dom 引用 → 回填 / 读取 / 恢复默认
  assert.match(index, /id="memorySettingStudyOrder"/);
  assert.match(index, /<option value="sequential">按添加顺序<\/option>/);
  assert.match(index, /<option value="random">按随机顺序<\/option>/);
  assert.match(dom, /const memorySettingStudyOrder = document\.querySelector\("#memorySettingStudyOrder"\);/);
  assert.match(memory, /memorySettingStudyOrder\.value = settings\.studyOrder === "random" \? "random" : "sequential";/);
  assert.match(memory, /studyOrder: memorySettingStudyOrder\.value === "random" \? "random" : "sequential",/);
  assert.match(memory, /memorySettingStudyOrder\.value = defaults\.studyOrder;/);
  assert.match(memory, /studyOrder: "sequential",/);

  // 同步：设置跟着 /api/manifest 的 memory.settings 走，手机端读同一份
  assert.match(
    pc('lib/sync-domain.js'),
    /memory: \{\s*\n\s*cards: getMemoryCards\(\),\s*\n\s*settings: getMemorySettings\(\)\s*\n\s*\}/,
    '清单里的 memory 段在 lib/sync-domain.js'
  );
  assert.match(
    app('lib/shared/memory-card-store.js'),
    /const queue = getQueue\(cards, now, settings\);/,
    '手机端共享库要跟着同步（npm run sync:libs）'
  );
  assert.match(
    app('memory.js'),
    /library\?\.memory\?\.settings \|\| \{\}/,
    '手机端队列必须读同步下来的 settings'
  );
});

test('记忆卡助记：PC 与手机都能写，只在答案面出现', () => {
  const sm2 = pc('lib/sm2-scheduler.js');
  const main = pc('main.js');
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');
  const memory = pc('renderer/memory.js');

  // 数据字段：新建补默认值，老数据读回来是空串
  assert.match(sm2, /mnemonic: typeof input\.mnemonic === 'string' \? input\.mnemonic : '',/);

  // 主进程：新建走白名单截断；更新时「不传 = 保持原样」，与 types 同约定
  assert.match(main, /const mnemonic = sanitizeMemoryCardText\(input\.mnemonic\)\.trim\(\);/);
  assert.match(
    main,
    /input\.mnemonic === undefined\s*\n\s*\? \(memoryCards\[index\]\.mnemonic \|\| ''\)/
  );
  assert.match(main, /front,\s*\n\s*back,\s*\n\s*mnemonic,\s*\n\s*types,/);

  // 面板三条入口：编辑面板字段、学习页按钮、就地编辑弹框；右键快速建卡也能写
  assert.match(index, /id="memoryMnemonicInput"/);
  assert.match(index, /id="memoryMnemonicButton"/);
  assert.match(index, /id="memoryCardMnemonic"/);
  assert.match(index, /id="memoryMnemonicDialog"/);
  assert.match(index, /id="memoryQuickMnemonic"/);
  assert.match(memory, /const mnemonic = memoryQuickMnemonic\.value\.trim\(\);/);
  assert.match(dom, /const memoryCardMnemonic = document\.querySelector\("#memoryCardMnemonic"\);/);
  assert.match(dom, /const memoryMnemonicTextarea = document\.querySelector\("#memoryMnemonicTextarea"\);/);
  // 问题面不给线索：助记只在答案翻开后出现
  assert.match(memory, /memoryCardMnemonic\.hidden = !memoryRevealed \|\| !mnemonic;/);
  // 学习页那个「助记」按钮同理：问题面连入口都不露，翻面后才出现
  assert.match(memory, /memoryMnemonicButton\.hidden = !memoryRevealed;/);
  assert.match(memory, /const mnemonic = memoryMnemonicInput\.value\.trim\(\);/);
  assert.match(memory, /async function saveMemoryMnemonicFromDialog\(\)/);
  assert.match(memory, /await window\.noticeNote\.updateMemoryCard\(\{ id: card\.id, mnemonic \}\)/);

  // 手机端：答案面展示 + 就地编辑
  const mobileMemory = app('memory.js');
  assert.match(mobileMemory, /const mnemonic = String\(card\.mnemonic \|\| ''\)\.trim\(\);/);
  assert.match(mobileMemory, /note\.className = 'mem-mnemonic';/);
  assert.match(app('styles.css'), /\.mem-mnemonic \{/);
  // 编辑入口：有内容时是「编辑」，没有时是「＋ 写助记」，两者都开同一个弹框
  assert.match(app('index.html'), /id="memMnemonicDialog"/);
  assert.match(app('index.html'), /id="memMnemonicInput"/);
  assert.match(mobileMemory, /function memOpenMnemonicDialog\(cardId\)/);
  assert.match(mobileMemory, /edit\.className = 'mem-mnemonic-edit';/);
  assert.match(mobileMemory, /add\.className = 'mem-mnemonic-add';/);
  // 保存必须打 mnemonicDirty 并标脏卡片，否则同步时会被 PC 的旧值盖回去
  assert.match(mobileMemory, /mnemonicDirty: true/);
  assert.match(mobileMemory, /NoticeNoteStore\.addToDirty\('cardIds', cardId\);/);
  assert.match(mobileMemory, /function memSaveMnemonic\(value\)/);
  assert.match(mobileMemory, /memSaveMnemonic\(''\);/);
  // 评分回写：内容取当前卡，且 scheduleCard 的 normalizeCard 洗掉标记后要补回来
  assert.match(mobileMemory, /mnemonic: cards\[index\]\.mnemonic,/);
  assert.match(mobileMemory, /next\.mnemonicDirty = true;/);
  // 合并只认显式标记，旧快照（没标记）不能覆盖 PC
  const merge = pc('lib/sync-merge.js');
  assert.match(merge, /phoneCard\.mnemonicDirty === true/);
  assert.match(
    app('lib/shared/sync-merge.js'),
    /phoneCard\.mnemonicDirty === true/,
    '手机端共享库要跟着同步（npm run sync:libs）'
  );
  assert.match(
    app('lib/shared/sm2-scheduler.js'),
    /mnemonic: typeof input\.mnemonic === 'string' \? input\.mnemonic : '',/,
    '手机端共享库要跟着同步（npm run sync:libs）'
  );
});

test('记忆卡类型：多类型落盘、按类型学习、筛选由主进程统一持有', () => {
  const main = pc('main.js');
  const preload = pc('preload.js');
  const memoryIpc = pc('ipc/memory-cards.js');
  const store = pc('lib/memory-card-store.js');
  const types = pc('lib/memory-types.js');
  const index = pc('index.html');
  const memory = pc('renderer/memory.js');

  // 类型目录从卡片的 types 汇总，没有第二份需要同步的数据
  assert.match(types, /function collectCardTypes\(cards\)/);
  assert.match(types, /function normalizeCardTypes\(value\)/);
  assert.match(main, /const \{ normalizeCardTypes, normalizeTypeName \} = require\('\.\/lib\/memory-types'\);/);

  // 快照按类型筛选，目录与 allTotal 始终基于全部卡片
  assert.match(store, /options && options\.type/);
  assert.match(store, /all\.filter\(\(card\) => matchesCardType\(card, type\)\)/);
  assert.match(store, /types: catalog,/);
  assert.match(store, /allTotal: all\.length/);

  // 树形筛选：父级类型（mysql.事务）要能筛整棵子树，类型树由扁平目录折出来
  assert.match(types, /function matchesCardType\(card, type\)/);
  assert.match(types, /function buildTypeTree\(catalog\)/);
  assert.match(store, /hasDescendant/);
  assert.match(store, /startsWith\(`\$\{requestedKey\}\.`\)/);

  // 筛选放主进程：切库广播走的也是同一份口径
  assert.match(main, /let memoryTypeFilter = null;/);
  assert.match(main, /memoryTypeFilter = snapshot\.type;/);
  assert.match(main, /memoryTypeFilter = null;\s*\n  return memoryCards;/);
  assert.match(memoryIpc, /ipcMain\.handle\('memory:filter', ctx\.filterMemoryCards\)/);
  assert.match(preload, /filterMemoryCards: \(payload\) => ipcRenderer\.invoke\('memory:filter', payload\)/);

  // 界面：学习页切换条 + 编辑器类型输入
  assert.match(index, /id="memoryTypeBar"/);
  assert.match(index, /id="memoryTypeInput"/);
  assert.match(memory, /async function setMemoryTypeFilter\(typeName\)/);
  assert.match(memory, /window\.noticeNote\.filterMemoryCards\(\{ type: typeName \|\| null \}\)/);

  // 类型越来越多，筛选条收成树形弹层：点父节点筛整棵子树，点箭头只展开
  assert.match(memory, /function createMemoryTypeRow\(node\)/);
  assert.match(memory, /window\.NoticeNoteMemoryTypes\?\.buildTypeTree\(catalog\)/);
  assert.match(memory, /memoryTypeTreeExpanded\.add\(memoryTypeKey\(/);
  assert.match(memory, /aria-haspopup", "tree"/);
  assert.match(memory, /const types = \[\.\.\.memoryEditorTypes\];/);
  assert.match(memory, /updateMemoryCard\(\{ id: memoryEditingCardId, front, back, mnemonic, types \}\)/);
});

test('记忆卡天级间隔按本地日切，不是 24 小时整', () => {
  const scheduler = pc('lib/sm2-scheduler.js');
  const memory = pc('renderer/memory.js');

  // 天数统一从「当天 00:00」往后推，逾期天数按整天算。
  assert.match(scheduler, /function localDayIndex\(time\) \{\s*\n\s*const date = new Date\(time\);\s*\n\s*return Date\.UTC\(/);
  assert.match(scheduler, /function dueFromDays\(now, days\) \{\s*\n\s*const date = new Date\(now\);\s*\n\s*date\.setHours\(0, 0, 0, 0\);/);
  assert.match(scheduler, /function lateDaysSince\(dueAt, now\)/);
  assert.match(scheduler, /const lateDays = lateDaysSince\(current\.dueAt, now\);/);

  // 渲染层快照带日期戳：跨天后必须重新取，否则早上还显示昨晚的待复习数。
  assert.match(memory, /let memorySnapshotDay = "";/);
  assert.match(memory, /const dayChanged = memorySnapshotDay !== currentMemoryDayStamp\(\);/);
  assert.match(memory, /await ensureMemorySnapshot\(true\);/);
});

test('记忆卡界面配色跟主题走，不写死暖色 --nn-* 令牌', () => {
  const css = pc('styles.css');
  const start = css.indexOf('记忆卡（SM-2 间隔重复）');
  assert.ok(start > 0, '找不到记忆卡样式段');
  const block = css.slice(start);

  // 深色/冷色主题的 --nn-* 不会跟着变，混用会让整块发黄。
  assert.match(block, /--mv-bg: var\(--theme-canvas, var\(--nn-canvas\)\)/);
  assert.match(block, /--mv-surface: var\(--theme-surface, var\(--nn-surface-100\)\)/);
  assert.match(block, /--mv-border: var\(--theme-border, var\(--nn-line-300\)\)/);
  assert.match(block, /\.memory-view \{[\s\S]{0,200}background: var\(--mv-bg\)/);
  assert.match(block, /\.memory-card-stage \{[\s\S]{0,220}background: var\(--mv-surface\)/);

  // 卡片高度随内容，不再固定撑满（min-height 会让单行问题变成大白框）。
  const stageRule = block.match(/\.memory-card-stage \{[^}]*\}/);
  assert.ok(stageRule, '找不到 .memory-card-stage 规则');
  assert.doesNotMatch(stageRule[0], /min-height/);
  assert.match(stageRule[0], /max-height/);
});

test('记忆视图不画滚动条，只留滚动能力', () => {
  const css = pc('styles.css');

  // 2026-12-08：用户圈掉了学习页右侧那两根浅色竖条（卡片内 .memory-card-body
  // 和页面级 .memory-study-body 各一条），要求全部隐藏。
  assert.match(
    css,
    /\.memory-view,\s*\n\.memory-study-body,\s*\n\.memory-card-body\s*\{[^}]*scrollbar-width:\s*none/,
    '三个滚动容器都不画指示器（Firefox / Chromium 121+）'
  );
  assert.match(css, /\.memory-view::-webkit-scrollbar,[\s\S]{0,60}\{[^}]*display:\s*none/, 'WebKit 伪元素也要藏');
  assert.match(css, /\.memory-view \{[\s\S]{0,200}overflow:\s*auto/, '只藏指示器，滚动能力要保留');
  assert.match(css, /\.memory-study-body \{[\s\S]{0,240}overflow:\s*auto/, '学习区仍可滚动');
});

test('记忆卡长答案靠 margin:auto 居中，不会被信息行盖住', () => {
  const css = pc('styles.css');
  const block = css.slice(css.indexOf('记忆卡（SM-2 间隔重复）'));
  const bodyRule = block.match(/\.memory-card-body \{[^}]*\}/);
  assert.ok(bodyRule, '找不到 .memory-card-body 规则');

  // justify-content:center + overflow:auto 会让内容向两端等量溢出，
  // 顶部跑到信息行后面且滚不到 —— 长答案被「新卡 · 未开始」压住就是这个。
  assert.doesNotMatch(bodyRule[0], /justify-content/);
  assert.match(block, /\.memory-card-inner \{[\s\S]{0,220}margin: auto 0;/);
  assert.match(pc('index.html'), /<div class="memory-card-inner">/);
});

test('记忆卡 AI 判定：作答 → 模型 → 落盘调度的接线', () => {
  const main = pc('main.js');
  const preload = pc('preload.js');
  const memoryIpc = pc('ipc/memory-cards.js');
  const memory = pc('renderer/memory.js');
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');

  // key 只在主进程：渲染层只发起 invoke，不发网络请求、不碰 apiKey
  assert.match(memoryIpc, /ipcMain\.handle\('memory:judge', ctx\.judgeMemoryAnswer\)/);
  assert.match(preload, /judgeMemoryAnswer: \(payload\) => ipcRenderer\.invoke\('memory:judge', payload\)/);
  // 语音作答：判定请求要带上录音 id，主进程才认得出这条作答是语音、并把录音写进记录
  assert.match(
    memory,
    /window\.noticeNote\.judgeMemoryAnswer\(\{\s*cardId,\s*answer,\s*audioId: memoryVoiceClip\?\.id \|\| ""\s*\}\)/,
    '渲染层发起判定时要带上录音 id'
  );
  assert.doesNotMatch(memory, /apiKey/, '渲染层不该出现 apiKey');
  assert.doesNotMatch(memory, /fetch\(/, '渲染层不该自己发请求');

  // 判定完直接按档位调度，不再等用户点四档
  assert.match(main, /const next = scheduleMemoryCard\(cardBefore, judgment\.rating, memorySettings, Date\.now\(\)\);/);
  // 判定必须带上前几次作答作为背景
  assert.match(main, /const history = listCardAnswers\(memoryAnswers, cardId, 3\);/);

  // 改判要用评分前的卡片状态重算，否则连点两次会把间隔乘两次
  assert.match(main, /let lastMemoryJudge = null;/);
  assert.match(main, /lastMemoryJudge = \{ cardId, cardBefore, entryId, \.\.\.answerReview \};/);
  assert.match(main, /const base = context \? context\.cardBefore : card;/);

  // 历史跟卡片同目录，删卡片要连带清理孤儿条目
  assert.match(main, /function getMemoryAnswerLogPath\(\) \{\s*\n\s*return path\.join\(getMemoryCardDirPath\(\), ANSWER_LOG_FILE_NAME\);/);
  assert.match(main, /pruneAnswersForCards\(memoryAnswers, new Set\(memoryCards\.map\(\(card\) => card\.id\)\)\)/);

  // 界面三块：作答区、判定结果、历史
  for (const id of [
    'memoryAnswerZone',
    'memoryAnswerInput',
    'memoryAnswerSubmitButton',
    'memoryJudgeResult',
    'memoryJudgeOverrideButton',
    'memoryAnswerHistory',
    'memoryCompareBar',
    'memoryCompareMine',
    'memoryCompareText'
  ]) {
    assert.match(index, new RegExp(`id="${id}"`), `index.html 缺 #${id}`);
  }
  assert.match(dom, /const memoryAnswerInput = document\.querySelector\("#memoryAnswerInput"\);/);

  // 草稿按卡片隔离：后台重渲染不能把正在敲的内容冲掉
  assert.match(memory, /if \(memoryAnswerDraftCardId !== card\.id\) \{/);
  // 中文输入法选词回车不能当成提交
  assert.match(memory, /if \(event\.isComposing \|\| event\.keyCode === 229\) \{/);
});

test('记忆卡 AI 判定：重新回答要撤销本次判定并回到作答框', () => {
  const main = pc('main.js');
  const preload = pc('preload.js');
  const memoryIpc = pc('ipc/memory-cards.js');
  const memory = pc('renderer/memory.js');
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');

  // 界面入口：结果条上的按钮，改判 / 下一张旁边
  assert.match(index, /id="memoryJudgeRetryButton"[^>]*>重新回答<\/button>/);
  assert.match(dom, /const memoryJudgeRetryButton = document\.querySelector\("#memoryJudgeRetryButton"\);/);
  assert.match(memory, /memoryJudgeRetryButton\?\.addEventListener\("click", retryMemoryAnswer\);/);

  // IPC 链路
  assert.match(memoryIpc, /ipcMain\.handle\('memory:rollback', ctx\.rollbackMemoryJudge\)/);
  assert.match(preload, /rollbackMemoryJudge: \(payload\) => ipcRenderer\.invoke\('memory:rollback', payload\)/);

  // 主进程：按评分前快照还原调度、删掉这次作答记录与录音，不能把调度后的卡直接倒回去
  const rollback = main.slice(
    main.indexOf('async function rollbackMemoryJudge'),
    main.indexOf('async function listMemoryAnswers')
  );
  assert.ok(rollback.length > 0, 'main.js 要有 rollbackMemoryJudge');
  assert.match(rollback, /context\.cardBefore/);
  assert.match(rollback, /removeAnswerEntry\(memoryAnswers, context\.entryId\)/);
  assert.match(rollback, /pruneOrphanVoiceFiles\(\)/);
  assert.match(rollback, /lastMemoryJudge = null;/);
  // 判定后改过卡面内容（如按建议答案修了背面）要保留当前内容，不能一起倒回
  assert.match(rollback, /front: card\.front,/);
  assert.match(rollback, /back: card\.back,/);

  // 渲染层：撤销后答案重新收起、回到问题面并聚焦作答框
  const retry = memory.slice(
    memory.indexOf('async function retryMemoryAnswer'),
    memory.indexOf('function goToNextMemoryCard')
  );
  assert.ok(retry.length > 0, 'memory.js 要有 retryMemoryAnswer');
  assert.match(retry, /window\.noticeNote\.rollbackMemoryJudge\(\{ cardId \}\)/);
  assert.match(retry, /memoryRevealed = false;/);
  assert.match(retry, /focusMemoryAnswerInput\(\);/);
});

test('记忆卡 AI 判定：没配 Key 或判定失败都要退回手动四档', () => {
  const memory = pc('renderer/memory.js');
  // 四档只在三种情况下露出：未配置 AI、判定失败、主动改判
  assert.match(
    memory,
    /const showRatingBar = memoryRevealed\s*\n\s*&& \(!aiReady \|\| memoryJudgeState === "error" \|\| memoryJudgeState === "override"\);/
  );
  assert.match(memory, /function isMemoryAiReady\(\) \{\s*\n\s*return Boolean\(memorySnapshot\?\.aiJudge\?\.configured\);/);
  // 判定失败时保留已敲的答案，并把四档放出来
  assert.match(memory, /memoryJudgeState = "error";/);
  // 数字键只在四档真的可见时生效
  assert.match(memory, /if \(!memoryRevealed \|\| !memoryRatingBar \|\| memoryRatingBar\.hidden\) \{/);
});

test('作答必须发生在看不见答案的时候：输入框只在问题面', () => {
  const memory = pc('renderer/memory.js');

  // 输入区的可见条件必须带 !memoryRevealed：翻面后还能作答，等于边看答案边回忆
  assert.match(memory, /const showAnswerInput = aiReady && !showResult && !memoryRevealed;/);
  // 配了 AI 就不给「显示答案」按钮，答案只能由判定结果带出来
  assert.match(memory, /memoryRevealButton\.hidden = memoryRevealed \|\| aiReady;/);
  // 判定成功要翻面（否则看不到正确答案），失败也要翻面（否则改判无从对照）
  assert.match(memory, /memoryJudgeState = "result";[\s\S]{0,400}memoryRevealed = true;/);
  assert.match(memory, /memoryJudgeState = "error";[\s\S]{0,600}memoryRevealed = true;/);
  // 历史里存着上次的作答原文，翻面前不能露出来
  assert.match(memory, /memoryAnswerHistory\.hidden = !memoryRevealed \|\| entries\.length === 0;/);
  // 答案面右栏同理：旧作答就是答案的一部分，翻面前出现等于提前泄题
  assert.match(memory, /const show = Boolean\(memoryRevealed && entry\);/);
  // 空格不再是「翻答案」：配了 AI 时把光标送进作答框（判定中也不许翻）
  assert.match(
    memory,
    /if \(isMemoryAiReady\(\) && !memoryRevealed && memoryJudgeState === "idle"[\s\S]{0,140}memoryAnswerInput\?\.focus\(\);/
  );
  // 每张新卡自动聚焦输入框，全程不用摸鼠标
  assert.match(memory, /function focusMemoryAnswerInput\(\) \{/);
  for (const fn of ['openMemoryView', 'selectMemoryCard', 'goToNextMemoryCard']) {
    assert.match(
      memory,
      // 窗口放到 1000：openMemoryView 里要先把「队列外的旧卡」换成第一张，逻辑本身占位
      new RegExp(`function ${fn}\\([^)]*\\)[\\s\\S]{0,1000}focusMemoryAnswerInput\\(\\);`),
      `${fn} 之后要把光标送回作答框`
    );
  }
});

test('AI 判定以机制覆盖为准，示例数值不作为扣分点', () => {
  const judge = pc('lib/ai-judge.js');
  // 阈值、窗口、比例都是可配参数。用户答「失败率超过阈值」即算覆盖，
  // 不能因为没背出 50% / 1s 就扣分——那是把配置项当知识点考。
  assert.match(judge, /评分依据是「机制是否覆盖」，不是「数值是否背对」/, '判定标准要写明机制优先');
  assert.match(judge, /标为「举例」「示例」或写在括号里的参数，一律不作为评分点/);
  assert.match(judge, /只报数值不说机制/, '反例也要写明：背数字不说机制才算没掌握');
  // 手机端跑同一份共享库，漏同步会让两端判定不一致
  assert.match(
    app('lib/shared/ai-judge.js'),
    /评分依据是「机制是否覆盖」，不是「数值是否背对」/,
    '手机端共享库要跟着同步（npm run sync:libs）'
  );
});

test('作答框要放得下长答案：PC 与手机都不小于 6 行', () => {
  // 3 行写三五个要点的答案要一直滚，看不见自己写了什么
  assert.match(
    pc('styles.css'),
    /\.memory-answer-input \{[\s\S]{0,240}min-height: 126px/,
    'PC 作答框最小高度'
  );
  assert.match(
    read('notice_note_client_pc/src/index.html'),
    /id="memoryAnswerInput"[^>]*rows="6"/,
    'PC 初始行数'
  );
  assert.match(
    app('styles.css'),
    /\.mem-answer-input \{[\s\S]{0,240}min-height: 132px/,
    '手机作答框最小高度'
  );
  assert.match(app('memory.js'), /textarea\.rows = 6;/, '手机初始行数');
});

test('新增的作答区与历史样式同样跟主题走，不写死颜色', () => {
  const css = pc('styles.css');
  const start = css.indexOf('作答区：AI 判定的入口');
  assert.ok(start > 0, '找不到作答区样式段');
  // 只截到下一段（新建 / 编辑卡片）为止，后面的侧边栏样式是既有代码。
  const end = css.indexOf('新建 / 编辑卡片', start);
  const block = css.slice(start, end > start ? end : undefined);
  // 只查「颜色值」：十六进制、rgb()、hsl()。border: none 这类不带颜色的声明不算。
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, '作答区/历史样式里出现了硬编码十六进制颜色');
  assert.doesNotMatch(block, /\brgba?\(/, '作答区/历史样式里出现了硬编码 rgb()');
  assert.doesNotMatch(block, /\bhsla?\(/, '作答区/历史样式里出现了硬编码 hsl()');
  // 关键元素至少要用到主题令牌
  assert.match(block, /\.memory-answer-input \{[\s\S]{0,220}border: 1px solid var\(--mv-border\)/);
  assert.match(block, /\.memory-judge-badge \{[\s\S]{0,240}background: var\(--mv-surface\)/);
});

test('局域网同步：附件白名单放行笔记内嵌图片，其余内部目录仍拒绝', () => {
  // 同步领域逻辑已从 main.js 抽到 lib/sync-domain.js，契约断言跟着实现走。
  const main = pc('main.js');
  const domain = pc('lib/sync-domain.js');
  assert.match(main, /require\('\.\/lib\/sync-domain'\)/, 'main.js 应委托 lib/sync-domain.js');
  assert.doesNotMatch(main, /function resolveSyncAsset\(/, '附件白名单不该再散落在 main.js');
  const start = domain.indexOf('function resolveAsset(');
  assert.ok(start > 0, 'resolveAsset 必须存在');
  const end = domain.indexOf('\n}', start);
  const block = domain.slice(start, end > start ? end : undefined);
  // 内嵌图片在内部元数据目录的 notice_note_images 子目录，属于内容，必须单独放行
  assert.match(block, /imageAssetDirName/, '图片子目录白名单不能丢');
  assert.match(block, /isPathInside\(imageRoot, absolute\)/);
  // 其余内部目录（密码哈希、卡片落盘等）仍然拒绝
  assert.match(block, /isInternalDirectory\(segment\)/);
  // 清单与下载走同一份快照资产集合，避免「清单有、下载 404」的契约错位
  assert.match(domain, /assets: snapshot\.assets/);
});

test('手机端 hidden 兜底：自定义 display 的面板/遮罩必须能被 hidden 隐藏', () => {
  const css = app('styles.css');
  assert.match(css, /\[hidden\]\s*\{\s*display: none !important;\s*\}/);
});

test('手机端镜像 PC 可见性：浏览藏回顾文件夹，回顾/日历只取复习文件', () => {
  // 手机快照的摘要/图片转换已抽到 lib/mobile-export.js，契约跟着实现走。
  const mobileExport = pc('lib/mobile-export.js');
  // 文件夹摘要必须带 isReviewFolder，手机端才能隐藏 .study_notice（PC 侧边栏同款规则）
  const folderSummary = mobileExport.slice(
    mobileExport.indexOf('function createMobileFolderSummary('),
    mobileExport.indexOf('function convertNoteImages('),
  );
  assert.match(folderSummary, /isReviewFolder: Boolean\(folder\.isReviewFolder\)/);
  // 笔记/资源摘要都要带 isReviewFile，回顾与日历候选才能只认复习文件
  const noteSummary = mobileExport.slice(
    mobileExport.indexOf('function createMobileNoteSummary('),
    mobileExport.indexOf('function createMobileFolderSummary('),
  );
  assert.match(noteSummary, /isReviewFile: Boolean\(note\.isReviewFile\)/);
  assert.match(mobileExport, /isReviewFile: Boolean\(file\.isReviewFile\)/, '资源摘要缺 isReviewFile');

  const appSource = app('app.js');
  assert.match(appSource, /function isReviewBrowseFolder\(/, '需要沿祖先链判断回顾目录');
  const childFolders = appSource.slice(
    appSource.indexOf('function getChildFolders('),
    appSource.indexOf('function getFolderById('),
  );
  assert.match(childFolders, /!isReviewBrowseFolder\(folder\.id\)/, '浏览树要藏回顾目录及子目录');
  const filteredNotes = appSource.slice(
    appSource.indexOf('function getFilteredNotes('),
    appSource.indexOf('function getFilteredResources('),
  );
  assert.match(filteredNotes, /note\.isReviewFile/, '浏览/搜索不展示复习笔记');
  const filteredResources = appSource.slice(
    appSource.indexOf('function getFilteredResources('),
    appSource.indexOf('function getChildFolders('),
  );
  assert.match(filteredResources, /file\.isReviewFile/, '浏览/搜索不展示复习资料');

  // 回顾面板镜像 PC getReviewDayMap：内容天走共享 day-index，不在手机端再攒一套候选。
  // 队列已从手机端移除（2026-11-19），所以这里锁的是「用共享索引」而不是旧的 rvGetCandidates。
  const review = app('review.js');
  assert.match(
    review,
    /toReviewDayMap\(buildDayIndex\(/,
    '回顾面板要走共享索引 buildDayIndex + toReviewDayMap'
  );
  assert.doesNotMatch(review, /!item\.isReviewFile/, '不要在手机端重复实现复习文件过滤');
  assert.doesNotMatch(review, /textContent = ['"]回顾队列['"]/, '手机端不再展示回顾队列');
  assert.match(review, /isProtected/, '密码保护目录的内容不上回顾面板');
  // 日历内容天与安排条目都走共享 day-index（与 PC 提醒日历同一口径），
  // 手机端不再自己 filter isReviewFile / 自己读 reminders，否则就是第四套口径。
  const calendar = app('calendar.js');
  assert.match(
    calendar,
    /toReviewDayMap\(buildDayIndex\(/,
    '日历内容天要走共享索引 buildDayIndex + toReviewDayMap'
  );
  assert.match(calendar, /buildCalendarEntries\(/, '日历安排条目要走共享 buildCalendarEntries');
  assert.doesNotMatch(calendar, /!item\.isReviewFile/, '不要在手机端重复实现复习文件过滤');
  assert.doesNotMatch(
    calendar,
    /item\.dayKey === dayKey/,
    '提醒条目要按 date 匹配选中日，dayKey 是内容天'
  );
});

test('回到前台的刷新不能改变当前 Tab 的视图', () => {
  const appSource = app('app.js');
  const tabs = app('tabs.js');

  // showContentPanel 被 resume / 同步刷新复用，必须按当前 Tab 让位
  const showPanel = appSource.slice(
    appSource.indexOf('function showContentPanel('),
    appSource.indexOf('function showNoteDetailPanel('),
  );
  assert.match(showPanel, /isNotesTabActive\(\)/, 'showContentPanel 要识别当前 Tab');
  assert.match(appSource, /document\.body\.dataset\.activeTab/, 'app.js 要读 body[data-active-tab]');

  // loadLibrary 是「重新读数据」，不是「切回笔记列表」：详情页也不能被收起
  const loadLibrary = appSource.slice(
    appSource.indexOf('async function loadLibrary('),
    appSource.indexOf('installNavigationHistory();'),
  );
  assert.match(loadLibrary, /ensureNotesPanelVisible\(\)/, '后台刷新只能保证列表可见');
  assert.doesNotMatch(loadLibrary, /^\s*showContentPanel\(\);$/m, 'loadLibrary 不能强行切回笔记列表');

  assert.match(tabs, /document\.body\.dataset\.activeTab = name/, 'switchTab 必须写 Tab 标记');
  assert.match(tabs, /function restoreActivePanel/, '回到前台要有兜底对齐');
  assert.match(tabs, /addEventListener\('visibilitychange'/, '可见性恢复要重新对齐面板');
});

test('手机日历点条目是原地展开抽屉，不切月份', () => {
  const calendar = app('calendar.js');
  const createEntry = calendar.slice(
    calendar.indexOf('function calCreateEntry('),
    calendar.indexOf('function calRenderEntryDrawer('),
  );
  assert.match(createEntry, /calExpandedEntry = isOpen \? '' : entryId/, '再点一次要收起');
  assert.doesNotMatch(createEntry, /calMonth\s*=/, '点条目不该切走当前月份');
  assert.match(calendar, /cal-entry-drawer/, '抽屉容器不能删');
  assert.doesNotMatch(calendar, /rvCompleteDay/, '标记已看过已整体移除');
});

test('PC 提醒日历点条目也是原地展开抽屉，不切回顾面板', () => {
  const sidebar = pc('renderer/sidebar.js');
  const createEntry = sidebar.slice(
    sidebar.indexOf('function createReminderEntry('),
    sidebar.indexOf('function createReminderEntryDrawer('),
  );
  assert.match(createEntry, /reminderExpandedEntry = isOpen \? "" : entryId/, '再点一次要收起');
  assert.doesNotMatch(createEntry, /activateReviewBrowser\(/, '点条目不该切走侧边栏视图');
  assert.doesNotMatch(createEntry, /selectReviewDay\(/, '点条目不该跳天');

  // 抽屉内容必须来自共享 dayIndex（getReviewDayMap），不能自己再算一套
  const drawer = sidebar.slice(
    sidebar.indexOf('function createReminderEntryDrawer('),
    sidebar.indexOf('function revealExpandedReminderEntry('),
  );
  assert.match(drawer, /dayMap\.get\(entry\.dayKey\)/, '抽屉内容要按 dayKey 取');
  assert.doesNotMatch(drawer, /handleDailyReview/, '标记已看过已整体移除');

  // 状态收在 appState 里，不新增顶层 let
  assert.match(pc('renderer/state.js'), /reminderExpandedEntry:/, '展开态要进 appState');
  assert.doesNotMatch(sidebar, /^let reminderExpandedEntry/m, '不要新增顶层 let');
});

test('提醒不再是独立 Tab：日历改成日记面板里的弹窗入口', () => {
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');
  const boot = pc('renderer/boot.js');
  const sidebar = pc('renderer/sidebar.js');
  const review = pc('renderer/review-browser.js');

  // 导航只剩 全部 / 日记 / 记忆 / 设置
  assert.doesNotMatch(index, /id="showReminderCalendarButton"/, '提醒 Tab 按钮要删掉');
  assert.doesNotMatch(dom, /showReminderCalendarButton/, 'dom 常量要一起删');
  assert.doesNotMatch(boot, /setSidebarViewMode\("calendar"\)/, '不再有 calendar 视图');

  // 日历视图分发与面包屑分支都该消失，渲染函数改成「返回可注入容器的视图」
  assert.doesNotMatch(sidebar, /sidebarViewMode === "calendar"/, 'calendar 视图已并入弹窗');
  assert.match(sidebar, /function createReminderCalendarView\(onRefresh\)/, '要改成可注入容器的视图');

  // 入口在日记面板的提醒区，点开 calendar 类型的弹窗
  assert.match(review, /review-reminder-calendar-button/, '提醒区要有日历按钮');
  assert.match(review, /openReviewOverviewDialog\("calendar"\)/, '按钮要打开日历弹窗');
  assert.match(review, /calendar: \{\s*\n\s*label: "提醒日历"/, '弹窗类型表要有 calendar');
  assert.match(review, /createReminderCalendarView\(/, '弹窗要复用日历视图');
});

test('手机端从提醒日历/日记打开文章，返回要回到来源 Tab', () => {
  const appSource = app('app.js');
  const tabs = app('tabs.js');
  const calendar = app('calendar.js');

  // openNoteFromTab 必须记住来源 Tab 再切笔记：详情页返回据此回到原处
  assert.match(tabs, /const originTab = activeTab;/, '打开详情前要先记住来源 Tab');
  assert.match(tabs, /openNote\(noteId, \{ originTab, originCalendar: fromCalendar \}\)/, '来源 Tab 与浮层来源要传给 openNote');

  // 关详情统一走 closeNoteDetail：来源不是笔记就切回原 Tab，而不是一律落回列表
  const close = appSource.slice(
    appSource.indexOf('function closeNoteDetail('),
    appSource.indexOf('function ensureNotesPanelVisible('),
  );
  assert.match(close, /originTab !== 'notes'/, '来源不是笔记时要切回原 Tab');
  assert.match(close, /window\.NoticeNoteTabs\.switchTab\(originTab\)/);

  // 从提醒日历浮层点进文章：返回时浮层要重开（含浏览器后退那条路径）
  assert.match(close, /originCalendar && typeof calOpen === 'function'/, '返回时要把提醒日历浮层重新打开');
  assert.match(calendar, /calClose\(\{ keepEntry: true \}\)/, '点文章时收浮层但保留展开项');
  assert.match(calendar, /openNoteFromTab\(noteCard\.dataset\.noteId, \{ fromCalendar: true \}\)/, '要标记来源是提醒日历');

  // 「← 返回」与安卓物理返回键两条路径都要走同一个函数
  assert.match(appSource, /if \(!noteDetailPanel\.hidden\) \{\s*closeNoteDetail\(\);/, '系统返回键要走 closeNoteDetail');
  assert.match(appSource, /noteBackButton\.addEventListener\('click', \(\) => \{\s*closeNoteDetail\(\);/, '返回按钮要走 closeNoteDetail');

  // 经典脚本顶层的 const 不会挂到 window；app.js 用的是 window.NoticeNoteTabs，必须显式挂
  assert.match(tabs, /window\.NoticeNoteTabs = api;/, 'tabs.js 要显式挂 window，否则 app.js 里的 window 调用全是 undefined');
});

test('手机端提醒不再是独立 Tab：日历改成日记页里的浮层', () => {
  const html = app('index.html');
  const tabs = app('tabs.js');
  const calendar = app('calendar.js');
  const review = app('review.js');

  assert.doesNotMatch(html, /data-tab="calendar"/, '提醒 Tab 按钮要删掉');
  assert.match(html, /id="calendarSheet"/, '要有浮层容器');
  assert.match(html, /id="calendarPanel"[^>]*calendar-sheet-panel/, '日历内容放在浮层面板里');
  assert.doesNotMatch(tabs, /TAB_NAMES = \[[^\]]*'calendar'/, 'Tab 列表里不再有 calendar');
  assert.match(tabs, /calendarSheet/, '返回键要能先收浮层');

  assert.match(calendar, /function calOpen\(/, '要有打开浮层的入口');
  assert.match(calendar, /function calClose\(/, '要有关闭浮层的入口');
  assert.match(review, /rv-calendar-button/, '日记页要有提醒日历按钮');
  assert.match(review, /addEventListener\('click', calOpen\)/, '按钮要打开浮层');
});

test('手机端界面主题：极简主题与 PC 同 id，角色主题可追加，颜色只能走令牌', () => {
  const html = app('index.html');
  // 主题脚本必须在 head 里先跑，否则首屏会先渲染默认纸色再跳
  assert.match(html, /<head>[\s\S]*?themes\.js/, 'themes.js 要在 head 里引入');
  assert.match(html, /id="msetThemeList"/, '设置面板要有主题列表容器');

  const themes = app('themes.js');
  assert.match(themes, /notice-note-mobile-theme/, '主题要落 localStorage');
  assert.match(themes, /document\.documentElement\.dataset\.theme/, '主题挂 <html data-theme>');
  assert.doesNotMatch(themes, /document\.body\.dataset\.theme/, '不要挂 body，html 上才能让 :root 背景一起换');

  // 与 PC renderer/themes.js 的 minimal 分类逐个对齐，PC 加主题时这里会提醒补；
  // 极简 6 套之后允许追加 PC 里已存在的角色主题（如 nte_clinsna），但不许手机端自造 id。
  const pcThemes = pc('renderer/themes.js');
  const pcMinimal = [...pcThemes.matchAll(/id:\s*"([a-z_]+)",\s*name:\s*"[^"]+",\s*category:\s*"minimal"/g)].map((m) => m[1]);
  const pcAllIds = [...pcThemes.matchAll(/id:\s*"([a-z_]+)"/g)].map((m) => m[1]);
  const appIds = [...themes.matchAll(/id:\s*'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(appIds.slice(0, pcMinimal.length), pcMinimal, '手机端极简主题要与 PC 同 id');
  for (const id of appIds.slice(pcMinimal.length)) {
    assert.ok(pcAllIds.includes(id), `追加主题 ${id} 必须先在 PC 主题清单里存在`);
  }

  const css = app('styles.css');
  for (const id of appIds) {
    assert.match(css, new RegExp(`html\\[data-theme="${id}"\\]\\s*\\{`), `缺 ${id} 主题变量块`);
  }

  // 去掉 :root 与主题块后，组件样式里不许再写死暖米色（否则深色主题会白一块黑一块）
  const withoutTokens = css.replace(/(:root|html\[data-theme="[^\]]+"\])\s*\{[^}]*\}/g, '');
  assert.doesNotMatch(withoutTokens, /#f5c56b/i, '组件样式里还有硬编码的暖黄');
  assert.doesNotMatch(withoutTokens, /rgba\(245,\s*197,\s*107/i, '组件样式里还有硬编码的暖黄');
  assert.doesNotMatch(withoutTokens, /rgba\(255,\s*250,\s*243/i, '组件样式里还有硬编码的纸白');
  assert.doesNotMatch(withoutTokens, /#fffaf3/i, '组件样式里还有硬编码的纸白');
  assert.doesNotMatch(withoutTokens, /#2f241b/i, '组件样式里还有硬编码的墨色');

  // 组件颜色必须引用令牌（抽查几个改动过的位置）
  assert.match(css, /\.content-tools\s*\{[\s\S]{0,520}background: var\(--bg\)/);
  assert.match(css, /\.msettings-field input\s*\{[\s\S]{0,200}background: var\(--surface-input\)/);
  assert.match(css, /\.msettings-dialog::backdrop\s*\{\s*background: var\(--overlay\)/);

  // 设置面板要真的渲染主题列表
  assert.match(app('msettings.js'), /NoticeNoteThemes\.renderPicker\(msetThemeList\)/);
});

test('记忆 Tab 每次进来重新取题：不留上一题结果，也不重做电脑已复习的卡', () => {
  const memory = app('memory.js');
  const tabs = app('tabs.js');

  // 2026-12-04：电脑上复习过的卡同步过来后，会话还攥着旧卡，界面上又出了一遍同一道题。
  assert.match(memory, /function memCardScheduleKey\(/, '要有调度指纹');
  assert.match(memory, /memCardScheduleKey\(card\) !== memCardScheduleKey\(session\.preCard\)/, '调度变了要认出来');
  assert.match(memory, /function memDropStaleSession\(/, '要有会话失效检查');
  assert.match(memory, /memDropStaleSession\(\);\s*if \(!memSession\)/, '取题前先丢弃失效会话');
  // 自己刚评过分时卡一定变了，别把结果面也一起丢掉
  assert.match(memory, /!session\.ratedOnce && memCardScheduleKey/, '评过分的会话不参与比对');

  // 停在结果面时切走再点记忆，应该直接出下一题
  assert.match(memory, /function memEnterTab\(/, '要有进入 Tab 的钩子');
  assert.match(memory, /if \(memSession\?\.ratedOnce\) \{\s*memSession = null;/, '已结算的会话要清掉');
  assert.match(tabs, /name === 'memory'[\s\S]{0,80}memEnterTab\(\)/, '切到记忆 Tab 时要调用');
});

test('手机端笔记页顶部粘性条：静止透明、贴住落实底、滚动不拖帧', () => {
  const css = app('styles.css');
  const tools = css.match(/\.content-tools\s*\{([^}]*)\}/);
  assert.ok(tools, '要有 .content-tools 样式');
  const toolsBody = tools[1];
  assert.match(toolsBody, /position:\s*sticky/, '顶部工具条要粘住');
  // 2026-12-04：以前 top 留 10px 缝 + 半透明渐变，卡片从缝里探出来、还透过搜索框显灰影
  assert.match(toolsBody, /top:\s*0;/, '贴视口顶，不能留缝');
  assert.match(toolsBody, /background:\s*transparent/, '静止时透明，跟页面顶部的光斑连成一片');
  assert.doesNotMatch(toolsBody, /backdrop-filter\s*:/, '粘性条上别再挂模糊，滚动每帧都要重算');

  // 贴住视口顶之后才铺实底：卡片这时正好开始从下面滑上来
  const stuck = css.match(/body\.is-tools-stuck \.content-tools\s*\{([^}]*)\}/);
  assert.ok(stuck, '要有贴住后的实底样式');
  assert.match(stuck[1], /background:\s*var\(--bg\)/, '贴住后必须是实底，否则卡片透出灰影');
  assert.match(app('app.js'), /is-tools-stuck/, '滚动时要切这个状态');

  // 列表里十几张卡各挂一层 16px backdrop-filter，等于每帧十几块 GPU 模糊，手机上手感发飘
  const cards = css.match(/\.card,[\s\S]{0,160}?\.note-card\s*\{([^}]*)\}/);
  assert.ok(cards, '要有卡片基础样式');
  assert.doesNotMatch(cards[1], /backdrop-filter\s*:/, '卡片不要再挂 backdrop-filter');
});

test('手机端记忆卡类型筛选是树形控件，不再平铺 chip', () => {
  const memory = app('memory.js');
  const css = app('styles.css');

  // 类型名本身就是 '领域.主题.层级'，chip 平铺会随卡片增长铺满好几行（2026-12-04 改成树）。
  assert.match(memory, /NoticeNoteMemoryTypes\?\.buildTypeTree\(/, '层级要用共享的 buildTypeTree，别自己拆点号');
  assert.match(memory, /setAttribute\('role', 'tree'\)/, '树容器要有 role=tree');
  assert.match(memory, /setAttribute\('role', 'treeitem'\)/, '节点要有 role=treeitem');
  assert.doesNotMatch(memory, /mem-type-chip/, '旧的平铺 chip 要拆掉');
  assert.match(memory, /memRenderTypeBar/, '展开/收起走类型条的局部重绘');

  assert.match(css, /\.mem-type-tree\s*\{/, '要有树容器样式');
  assert.match(css, /\.mem-type-tree\s*\{[^}]*position:\s*absolute/, '树要悬浮，占文档流会把下面的学习卡顶下去');
  assert.match(css, /\.mem-type-row\s*\{/, '要有树行样式');
  assert.doesNotMatch(css, /\.mem-type-chip\s*\{/, 'chip 样式要删掉，避免残留');
});

test('手机端记忆卡列表：长题不许把面板撑宽、右侧日期不能被裁', () => {
  const css = app('styles.css');

  // 2026-12-04：某条长题把 .mem-card-row 的 min-content 顶到 410px，
  // 整块面板跟着变宽（统计第 4 格、类型条一起被推出视口，日期只剩「6」）。
  const panel = css.match(/\.tab-panel\s*\{([^}]*)\}/);
  assert.ok(panel, '要有 .tab-panel 样式');
  assert.match(panel[1], /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'Tab 面板的单列轨道要能收缩，别用 max-content');

  const list = css.match(/\.mem-card-list\s*\{([^}]*)\}/);
  assert.ok(list, '要有卡片列表样式');
  assert.match(list[1], /min-width:\s*0/, '列表作为网格项要允许收缩');

  const row = css.match(/\.mem-card-row\s*\{([^}]*)\}/);
  assert.ok(row, '要有卡片行样式');
  assert.match(row[1], /min-width:\s*0/, '按钮行要允许收缩，否则整句题目会把行撑宽');

  // 长题给两行，别再用 nowrap 一刀切
  const front = css.match(/\.mem-card-front\s*\{([^}]*)\}/);
  assert.ok(front, '要有卡面文字样式');
  assert.match(front[1], /-webkit-line-clamp:\s*2/, '长题最多两行');
  assert.doesNotMatch(front[1], /white-space:\s*nowrap/, '不要单行 nowrap，长题会被截断');
});

test('手机端不画滚动条，手指滚动不需要拖动条', () => {
  const css = app('styles.css');
  // 2026-12-04：用户截图圈掉了右侧竖条和底部横条，要求去掉
  assert.match(css, /\*\s*\{[^}]*scrollbar-width:\s*none/, '全局隐藏滚动条（Firefox / Chromium 121+）');
  assert.match(css, /\*::-webkit-scrollbar\s*\{[^}]*display:\s*none/, 'WebKit 内核用伪元素隐藏');
});

test('手机端原生弹框点遮罩空白可关，点内部不误关', () => {
  const appJs = app('app.js');
  // 2026-12-04：用户要求弹框点中间空白也能关，不必非点右上角 X
  assert.match(appJs, /querySelectorAll\('dialog'\)/, '要给所有原生 dialog 挂钩子');
  assert.match(appJs, /event\.target !== dialog/, '只处理落在弹框自身（遮罩）上的点击');
  assert.match(appJs, /getBoundingClientRect\(\)/, '要用坐标判断是否真的在盒子外');
  assert.match(appJs, /dialog\.close\(\)/, '点外面要能关掉');
});

test('手机端顶部两行：文件夹名 + 操作在上、搜索框独占一行；状态行与面包屑都删掉', () => {
  const html = app('index.html');
  const appJs = app('app.js');
  const css = app('styles.css');

  // 2026-12-04 二改：用户要「文件夹(只展示) 同步 设置」+ 下面一行搜索框，
  // 并删掉「全部笔记 · 夹 6 · 文件 1 · 上次同步 …」状态行和整条面包屑。
  assert.doesNotMatch(html, /id="statusText"/, '顶部状态行删掉');
  assert.doesNotMatch(appJs, /statusText/, 'app.js 里不许再引用状态行');
  assert.doesNotMatch(html, /id="pathBar"/, '面包屑整条删掉');
  assert.doesNotMatch(appJs, /pathBar|renderPathBar/, '面包屑渲染也要拆干净');

  const toolsStart = html.indexOf('class="content-tools"');
  const headIndex = html.indexOf('class="view-head"', toolsStart);
  const searchIndex = html.indexOf('class="search-box"', toolsStart);
  assert.ok(toolsStart > -1 && headIndex > toolsStart && searchIndex > headIndex, '先标题行、再搜索框');

  const head = html.slice(headIndex, searchIndex);
  assert.match(head, /id="viewTitle"/, '第一行要展示当前文件夹名');
  assert.match(head, /id="syncButton"/, '根目录下「同步」在第一行');
  assert.match(head, /id="msettingsButton"/, '根目录下「设置」在第一行');
  assert.match(head, /id="viewMoreButton"/, '进文件夹后要有一个「⋯」');
  const menu = head.slice(head.indexOf('id="viewMoreMenu"'));
  assert.match(menu, /data-view-action="sync"/, '「⋯」菜单里要有同步');
  assert.match(menu, /data-view-action="settings"/, '「⋯」菜单里要有设置');

  // 左右内边距变量不能丢：写死 -16px 时 360px 屏会多 8px 横向滚动
  assert.match(css, /\.app-shell\s*\{[^}]*--shell-pad-x:\s*16px/);
  assert.match(css, /@media \(max-width: 480px\)[\s\S]{0,120}--shell-pad-x:\s*12px/);
  const tools = css.match(/\.content-tools\s*\{([^}]*)\}/);
  assert.ok(tools, '要有 .content-tools 样式');
  assert.match(tools[1], /flex-direction:\s*column/, '两行要竖排，别回到一行');
  assert.match(tools[1], /margin:\s*0 calc\(var\(--shell-pad-x/, '负边距要用变量，不能写死');
  assert.doesNotMatch(tools[1], /margin:\s*0 -16px/, '别再写死 -16px');

  // 进文件夹后：标题居中、同步/设置收进菜单
  assert.match(css, /\.content-tools\.is-folder \.view-title\s*\{[^}]*text-align:\s*center/, '标题要居中');
  assert.match(appJs, /contentTools\?\.classList\.toggle\('is-folder'/, '渲染时要切 is-folder');
  assert.match(appJs, /syncButton\.hidden = inFolder/, '文件夹页把「同步」收起来');
  assert.match(appJs, /viewMoreButton\.hidden = !inFolder/, '根目录不显示「⋯」');
});

test('手机端笔记页不再有品牌标题，导入文件入口在设置面板里', () => {
  const html = app('index.html');

  // 2026-12-04：用户要求去掉 NOTICE NOTE 标题，把导入文件从工具条挪进设置。
  assert.doesNotMatch(html, /<h1[\s>]/, '笔记页不要再放品牌标题');
  const headStart = html.indexOf('class="view-head"');
  const headEnd = html.indexOf('</div>', html.indexOf('id="viewActions"', headStart));
  const head = html.slice(headStart, headEnd);
  assert.doesNotMatch(head, /importPackageButton/, '导入文件不再放在笔记页工具条');

  const dialogStart = html.indexOf('id="msettingsDialog"');
  const importButton = html.indexOf('id="importPackageButton"');
  const fileInput = html.indexOf('id="packageFileInput"');
  assert.ok(importButton > dialogStart, '导入文件按钮要在设置面板内');
  assert.ok(fileInput > dialogStart, '离线包文件选择框要跟按钮一起进设置');
  assert.match(html, /id="msetImportStatus"/, '设置里要能看到导入进度和结果');
  // app.js 仍在顶部按 id 取这两个元素，挪位置后不能改 id
  assert.match(app('app.js'), /importPackageButton\.addEventListener/);
  assert.match(app('app.js'), /setImportFeedback/);
});

test('手机端搜索框独占一行、撑满整宽，不再和按钮抢宽度', () => {
  const css = app('styles.css');

  // 2026-12-04 二改：搜索框回到第二行整宽（一行时只剩 250px，占位文字得缩到 13px）
  const box = css.match(/\.search-box\s*\{([^}]*)\}/);
  assert.ok(box, '要有 .search-box 样式');
  assert.match(box[1], /width:\s*100%/, '搜索框占满整宽');
  assert.match(box[1], /min-width:\s*0/, '仍要允许收缩，防止 input 默认最小宽度顶出视口');
  assert.match(box[1], /padding:\s*5px 12px/, '上下留白保持 5px，别回到 10px 的胖条');
  assert.doesNotMatch(box[1], /flex:\s*1 1 auto/, '不再跟按钮分一行，不需要吃剩余宽度');

  // 整宽之后占位文字不用再缩成 13px
  assert.doesNotMatch(css, /\.search-box input::placeholder\s*\{[^}]*font-size:\s*13px/, '占位文字回到正常字号');

  // 旧的单行工具条结构已经拆掉
  assert.doesNotMatch(css, /\.mobile-toolbar\s*\{/, '旧的 .mobile-toolbar 样式要删掉');
  assert.doesNotMatch(css, /\.toolbar-actions\s*\{/, '旧的 .toolbar-actions 样式要删掉');
  assert.doesNotMatch(css, /\.status-text\s*\{/, '状态行样式要删掉');
  assert.doesNotMatch(css, /\.path-bar\s*\{/, '面包屑样式要删掉');
});

test('手机端「⋯」菜单：点开有同步/设置，点外面收起', () => {
  const tabs = app('tabs.js');
  const appJs = app('app.js');
  const css = app('styles.css');

  assert.match(tabs, /viewMoreButton\?\.addEventListener/, '「⋯」要能点');
  assert.match(tabs, /event\.stopPropagation\(\)/, '点「⋯」不能冒泡到外部点击监听，否则刚开就收');
  assert.match(tabs, /data-view-action/, '菜单项要按 data-view-action 分发');
  assert.match(tabs, /toggleViewMenu\(\)/, '开合走同一个函数');

  assert.match(appJs, /function toggleViewMenu\(\)/, '要有开合函数');
  assert.match(appJs, /function closeViewMenu\(\)/, '要有收起函数');
  assert.match(appJs, /viewMoreButton\?\.setAttribute\('aria-expanded'/, '开合状态要同步 aria-expanded');

  const menu = css.match(/\.view-more-menu\s*\{([^}]*)\}/);
  assert.ok(menu, '要有菜单样式');
  assert.match(menu[1], /position:\s*absolute/, '菜单要悬浮，别把列表顶下去');
  assert.match(css, /\.view-actions \[hidden\]\s*\{\s*display:\s*none/, 'display:grid 会盖掉 [hidden]，要显式关掉');
});

test('手机端键盘弹出时底部 Tab 要让位，不能顶在键盘上沿', () => {
  const appSource = app('app.js');
  const css = app('styles.css');

  // Android WebView 走 adjustResize：键盘弹出后 window.innerHeight 直接变小，
  // position:fixed; bottom:0 的 Tab 会跟着弹到键盘上沿，正好压在作答按钮上面。
  assert.match(appSource, /const KEYBOARD_SHRINK_THRESHOLD = \d+;/, '要有视口缩水阈值');
  assert.match(appSource, /document\.body\.classList\.toggle\('is-keyboard-open', open\)/, '要打键盘态标记');
  assert.match(appSource, /window\.addEventListener\('resize', syncKeyboardLayout\)/, '视口变化要重算');
  assert.match(appSource, /function isTextEntryFocused\(\)/, '要区分输入框和按钮，点按钮不弹键盘');

  // 没聚焦输入框时缩窗口（桌面拖窗口大小）不能误判成键盘弹出
  assert.match(
    appSource,
    /const open = shrinking && \(keyboardOpen \|\| isTextEntryFocused\(\)\)/,
    '键盘态必须和输入框焦点绑定',
  );

  assert.match(css, /body\.is-keyboard-open \.tab-bar\s*\{\s*display: none;/, '键盘态下 Tab 要隐藏');
  assert.match(
    css,
    /body\.is-keyboard-open \.app-shell\s*\{\s*padding-bottom: 16px;/,
    'Tab 藏了要把 84px 下边距收掉，否则键盘上方多一条空白',
  );
});

test('手机端底部 Tab 按实际数量均分，不写死列数', () => {
  const css = app('styles.css');
  const html = app('index.html');

  // 写死 repeat(4, 1fr) 而只剩 3 个按钮时，最后一列空着，整组挤在左 3/4：
  // 图标间距一眼看出不等（2026-12-02 用户报「排布不均匀」）。
  assert.doesNotMatch(css, /\.tab-bar\s*\{[^}]*grid-template-columns:\s*repeat\(/, 'Tab 栅格不能写死列数');
  assert.match(css, /\.tab-bar\s*\{[^}]*grid-auto-flow: column;/, '要按子项数自动排');
  assert.match(css, /\.tab-bar\s*\{[^}]*grid-auto-columns: 1fr;/, '每列等宽');

  const start = html.indexOf('<nav id="tabBar"');
  const bar = html.slice(start, html.indexOf('</nav>', start));
  assert.equal((bar.match(/class="tab-item/g) || []).length, 3, '目前是笔记 / 日记 / 记忆三个 Tab');
});

test('PC 记忆页：进视图时队列外的当前卡要换掉', () => {
  const memory = pc('renderer/memory.js');
  const start = memory.indexOf('async function openMemoryView()');
  const end = memory.indexOf('function closeMemoryView()');
  assert.ok(start > -1 && end > start, '要有 openMemoryView');
  const body = memory.slice(start, end);

  // 2026-12-04：手机上复习过再同步、或评分后间隔推到几天后，卡已经不在本轮队列里，
  // 但卡片本身还在库中。旧逻辑只判断「卡还在不在」，于是点记忆仍停在那张
  // 右上角写着「队列外」的旧题上，用户看到的就是「明明复习过还显示这道」。
  assert.match(body, /getMemoryQueueIds\(\)/, '进视图要拿本轮队列');
  assert.match(body, /!queueIds\.includes\(memoryCurrentCardId\)/, '当前卡不在队列里就要换');
  assert.match(body, /queueIds\.length > 0/, '队列空时保留当前卡，别跌进「还没有记忆卡」空态');
  assert.match(body, /memoryCurrentCardId = queueIds\[0\]/, '换成本轮第一张');
});

test('PC 作答框：Enter 只换行，提交只走按钮', () => {
  const memory = pc('renderer/memory.js');
  const html = pc('index.html');

  // 写长答案时回车几乎都是想换行；组合键提交还会手滑交上半截答案。
  const inputKeydownStart = memory.indexOf('memoryAnswerInput?.addEventListener("keydown"');
  assert.ok(inputKeydownStart > -1, '作答框要有 keydown 处理器（只为 Esc 交还键盘）');
  const inputKeydownBlock = memory.slice(inputKeydownStart, memory.indexOf("\n  });", inputKeydownStart));
  assert.doesNotMatch(inputKeydownBlock, /submitMemoryAnswer/, '作答框里任何 Enter 组合都不该触发提交');
  assert.match(memory, /memoryAnswerSubmitButton\?\.addEventListener\("click", submitMemoryAnswer\)/, '提交按钮要绑定提交');
  assert.doesNotMatch(memory, /Shift \+ Enter 提交/, '渲染文案不能再提 Shift + Enter');

  // 提示文案必须和实际按键一致，否则用户按提示操作会当场踩坑
  assert.match(html, /点「提交判定」提交 · Enter 换行/, 'index.html 的提示要更新');
  assert.match(memory, /"点「提交判定」提交 · Enter 换行 · 完全不会就写「不会」"/, '渲染时的提示也要更新');
  assert.doesNotMatch(html, /Shift \+ Enter/, 'index.html 不能再残留 Shift + Enter');
  assert.doesNotMatch(html, /回车提交后才会看到答案/, '占位文案不能还写「回车提交」');
});

test('记忆卡 AI 判定：背面有误/不全时给替换答案，只提示不自动改卡', () => {
  const main = pc('main.js');
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');
  const memory = pc('renderer/memory.js');
  const mobile = app('memory.js');

  // 主进程：解析后按卡片原文过一道去重（建议和原文一样就别提），随判定结果回传
  assert.match(main, /const answerReview = normalizeAnswerReview\(judgment, card\.back\);/);
  assert.match(main, /lastMemoryJudge = \{ cardId, cardBefore, entryId, \.\.\.answerReview \};/);
  assert.match(
    main,
    /source: 'ai',\s*\n\s*\.\.\.answerReview/,
    '判定结果要把背面审阅一起回给渲染层'
  );
  // 只提示：判定链路绝不能自己把卡片背面改掉
  assert.doesNotMatch(main, /back: answerReview/, '替换答案不能自动写进卡片');

  // 改判只换档位，审阅结论要跟着回来，否则一按改判提示就凭空消失
  assert.match(main, /source: 'manual',\s*\n\s*\.\.\.answerReview/);
  assert.match(
    main,
    /const answerReview = context\s*\n\s*\? normalizeAnswerReview\(context, card\.back\)/,
    '改判要用保存下来的审阅结论'
  );

  // 卡片背面一改，旧建议就过期：主进程清空，渲染层保存后也清空
  assert.match(
    main,
    /lastMemoryJudge = \{ \.\.\.lastMemoryJudge, answerVerdict: 'ok', answerNote: '', suggestedBack: '' \};/
  );
  assert.match(
    memory,
    /memoryJudgeResult = \{\s*\n\s*\.\.\.memoryJudgeResult,\s*\n\s*answerVerdict: "ok",/,
    '保存卡片后要收起过期的建议块'
  );

  // 界面：提示块 + 复制 + 填入编辑器（预填草稿，保存仍由用户点）
  for (const id of [
    'memoryAnswerReview',
    'memoryAnswerReviewBadge',
    'memoryAnswerReviewText',
    'memoryAnswerReviewCopy',
    'memoryAnswerReviewEdit'
  ]) {
    assert.match(index, new RegExp(`id="${id}"`), `index.html 缺 #${id}`);
  }
  assert.match(dom, /const memoryAnswerReviewCopy = document\.querySelector\("#memoryAnswerReviewCopy"\);/);
  assert.match(
    memory,
    /const visible = Boolean\(verdict && suggestion\) && memoryJudgeState !== "error";/,
    '只有「有结论 + 有替换答案」才显示'
  );
  assert.match(memory, /memoryAnswerReviewCopy\?\.addEventListener\("click", copyMemorySuggestedAnswer\);/);
  assert.match(memory, /memoryAnswerReviewEdit\?\.addEventListener\("click", editMemoryCardWithSuggestedAnswer\);/);
  // 「填入编辑器」只写草稿变量，不直接调 updateMemoryCard
  assert.match(memory, /memoryEditorPrefillBack = suggestion;\s*\n\s*openMemoryEditor\(card\.id\);/);
  assert.match(memory, /const prefillBack = memoryEditorPrefillBack;/);

  // 手机端：同一份共享库 + 只读展示，编辑仍回 PC
  assert.match(mobile, /return \{ \.\.\.parsed, \.\.\.NoticeNoteAiJudge\.normalizeAnswerReview\(parsed, card\.back\) \};/);
  assert.match(mobile, /memRenderAnswerReview\(area, session\.judgeResult\);/);
  assert.match(mobile, /到电脑端改这张卡的背面/);
  assert.match(
    app('lib/shared/ai-judge.js'),
    /suggestedBack/,
    '手机端共享库要跟着同步（npm run sync:libs）'
  );
});

test('PC 语音作答：录音落盘、转写、回听整条链路不许断', () => {
  const main = pc('main.js');
  const preload = pc('preload.js');
  const memoryIpc = pc('ipc/memory-cards.js');
  const memory = pc('renderer/memory.js');
  const index = pc('index.html');
  const dom = pc('renderer/dom.js');
  const settings = pc('renderer/settings.js');
  const asr = pc('lib/asr.js');

  // 渲染层只 invoke，录音字节和 Key 都不过渲染层的手
  for (const channel of [
    'memory:voice:save',
    'memory:voice:transcribe',
    'memory:voice:delete',
    'memory:voice:get',
    'memory:voice:update',
    'memory:voice:test'
  ]) {
    assert.match(memoryIpc, new RegExp(`ipcMain\\.handle\\('${channel}'`), `${channel} 要注册`);
  }
  assert.match(preload, /saveMemoryVoice: \(payload\) => ipcRenderer\.invoke\('memory:voice:save', payload\)/);
  assert.match(preload, /transcribeMemoryVoice: \(payload\) => ipcRenderer\.invoke\('memory:voice:transcribe', payload\)/);
  assert.match(preload, /deleteMemoryVoice: \(payload\) => ipcRenderer\.invoke\('memory:voice:delete', payload\)/);
  assert.match(preload, /getVoiceSettings: \(\) => ipcRenderer\.invoke\('memory:voice:get'\)/);
  assert.match(preload, /updateVoiceSettings: \(settings\) => ipcRenderer\.invoke\('memory:voice:update', settings\)/);
  assert.match(preload, /testAsr: \(\) => ipcRenderer\.invoke\('memory:voice:test'\)/);
  assert.doesNotMatch(memory, /apiKey/, '渲染层不该出现 apiKey');
  assert.match(memory, /navigator\.mediaDevices\.getUserMedia\(/, '录音只在渲染层做，主进程拿不到麦克风');
  assert.match(memory, /new MediaRecorder\(memoryVoiceStream/, '录音走 MediaRecorder');

  // 麦克风权限：Electron 默认全拒，必须显式放行 media，且只放行 media
  assert.match(main, /defaultSession\.setPermissionRequestHandler\(/);
  assert.match(main, /permission !== 'media'/, '只放行麦克风，其余权限继续拒');
  assert.match(main, /setPermissionCheckHandler\(\(_webContents, permission\) => permission === 'media'\)/);

  // 录音文件跟卡片同根落盘，切库备份都跟着走
  assert.match(main, /const MEMORY_VOICE_DIR_NAME = 'voice';/);
  assert.match(main, /path\.join\(getMemoryCardDirPath\(\), MEMORY_VOICE_DIR_NAME\)/);
  assert.match(main, /pendingVoiceClips\.set\(id, clip\)/);
  assert.match(main, /if \(bytes\.length > ASR_MAX_BYTES\)/, '超过上限的录音要在写盘前挡掉');

  // 判定时按 audioId 取回录音元信息；引用失效要在发请求之前就报错，别白花一次请求
  const judgeBody = main.slice(main.indexOf('async function judgeMemoryAnswer'));
  const clipLookup = judgeBody.indexOf('pendingVoiceClips.get(String(input.audioId))');
  const networkCall = judgeBody.indexOf('requestAiJudge(');
  assert.ok(clipLookup > -1, '判定要按 audioId 找录音');
  assert.ok(clipLookup < networkCall, '录音校验必须排在调模型之前');
  assert.match(judgeBody, /这段录音已经失效了/);
  assert.match(judgeBody, /audio: audioClip\s*\n?\s*\?/, '判定后要把录音引用写进作答记录');
  assert.match(judgeBody, /kind: audioClip \? 'voice' : 'text'/);

  // 转写：端点与判定共用 chat/completions（移动云把 ASR 挂在 chat 上），探针音频用来测连接
  assert.match(asr, /const ASR_DEFAULT_MODEL = 'Qwen\/Qwen3-ASR-Flash';/);
  assert.match(main, /buildProbeWav\(\), fileName: 'probe\.wav'/);
  assert.match(main, /normalizeAsrConfig\(/, '语音配置要经过归一化，空字段继承判定那边');

  // 作答历史里要能回听：渲染层给带录音的条目挂一个 <audio>
  assert.match(memory, /entry\.audio\?\.url \? document\.createElement\("audio"\)/);
  assert.match(memory, /memory-history-audio/);

  // 界面接线：录音按钮、预览播放器、语音设置卡三处都要在页面上
  assert.match(index, /id="memoryVoiceRecordButton"/);
  assert.match(index, /id="memoryVoicePlayer"/);
  assert.match(index, /id="voiceAsrEndpointInput"/);
  assert.match(index, /id="voiceAsrModelInput"/);
  assert.match(index, /id="testVoiceAsrButton"/);
  assert.match(dom, /const memoryVoiceRecordButton = document\.querySelector\("#memoryVoiceRecordButton"\)/);
  assert.match(dom, /const voiceAsrModelInput = document\.querySelector\("#voiceAsrModelInput"\)/);
  assert.match(settings, /async function testVoiceAsrConnection\(/);
  assert.match(settings, /window\.noticeNote\.testAsr\(/);
});

test('手机端语音作答：录音存本机、历史可回听、识别配置继承判定配置', () => {
  const store = app('store.js');
  const memory = app('memory.js');
  const msettings = app('msettings.js');
  const index = app('index.html');
  const sync = read('scripts/sync-mobile-libs.js');
  const manifest = read('notice_note_client_app/android/app/src/main/AndroidManifest.xml');

  // 录音本体进 IndexedDB 的独立 store：不跟 snapshot 一起整份读写，
  // 也不会被离线包 / 同步带上手机以外的地方。
  assert.match(store, /const VOICE_STORE = 'voice'/);
  for (const fn of [
    'saveVoiceBlob',
    'readVoiceBlob',
    'deleteVoiceBlob',
    'pruneVoices',
    'ensureVoiceUrl',
    'peekVoiceUrl',
    'getAsrConfig',
    'saveAsrConfig'
  ]) {
    assert.match(store, new RegExp(`function ${fn}\\(`), `手机端 store 要有 ${fn}`);
  }
  assert.match(store, /normalizeAsrConfig\(stored, getAiConfig\(\)\)/, '识别配置留空要继承 AI 判定配置');

  // 录音只在渲染层做，转写走 POST，文字填回作答框
  assert.match(memory, /navigator\.mediaDevices\.getUserMedia\(\{ audio: true \}\)/);
  assert.match(memory, /new window\.MediaRecorder\(stream/);
  assert.match(memory, /NoticeNoteAsr\.buildTranscribePayload\(/, '转写走 chat/completions + audio part，形状与 PC 共用同一份库');
  assert.match(memory, /'Content-Type': 'application\/json'/, '请求体是 JSON：音频转成 data URL 放在 content 里，不再是 multipart');
  assert.match(memory, /dataType: 'json'/, '原生 HTTP 发字符串 JSON 就够，不用 dataType:file');
  assert.match(memory, /entry\.kind = 'voice'/, '提交后要把录音引用挂到作答条目上');

  // 问题面两个分支（配了 AI / 没配 AI）都要有录音入口，答案面要有本次回听与历史
  assert.equal(
    (memory.match(/memRenderVoiceControls\(area, session\);/g) || []).length,
    2,
    '配了 AI 和没配 AI 都要能录音'
  );
  assert.match(memory, /memRenderHistory\(area, card\)/);
  assert.match(memory, /if \(session\.audio && !session\.audioAttached\)/);
  assert.match(memory, /entry\.audio = \{ \.\.\.session\.audio \}/, '录音引用要拷进作答条目，别让会话清空连带丢引用');

  // 转写失败不能连带丢录音：先落盘再转写
  const finish = memory.slice(memory.indexOf('async function memFinishRecording'));
  assert.ok(
    finish.indexOf('saveVoiceBlob') > -1 && finish.indexOf('saveVoiceBlob') < finish.indexOf('memTranscribeRecording('),
    '先存录音再转写：转写失败也不至于白录一遍'
  );

  // 设置面板：四个框 + 保存 + 测试
  for (const id of ['msetAsrBaseUrlInput', 'msetAsrModelInput', 'msetAsrKeyInput', 'msetAsrSaveButton', 'msetAsrTestButton']) {
    assert.match(index, new RegExp(`id="${id}"`), `设置面板缺 ${id}`);
    assert.match(msettings, new RegExp(`#${id}`), `msettings.js 没接 ${id}`);
  }
  assert.match(msettings, /memTestAsrConfig\(\)/, '测试按钮复用同一个转写实现，别再写一份网络代码');
  assert.match(index, /<script src="\.\/lib\/shared\/asr\.js/, '共享库要在手机上加载');
  assert.match(sync, /'asr\.js'/, 'asr.js 走共享库同步，PC 改了要能同步到手机');

  // 没有麦克风权限，getUserMedia 直接被拒，而且报错看不出是权限问题
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
});

test('PC 设置弹窗：不画滚动条，点遮罩空白也能关', () => {
  const css = pc('styles.css');
  const boot = pc('renderer/boot.js');

  // 2026-12-04：用户圈掉了设置面板右侧那条系统灰滚动条
  assert.match(css, /#settingsMainView,[\s\S]{0,40}\.theme-picker-body\s*\{[^}]*scrollbar-width:\s*none/, '设置主视图 / 主题工坊不画滚动条');
  assert.match(css, /#settingsMainView::-webkit-scrollbar,[\s\S]{0,80}?\{[^}]*display:\s*none/, 'WebKit 伪元素也要藏');
  assert.match(css, /\.theme-picker-body::-webkit-scrollbar\s*\{[^}]*display:\s*none/, '主题工坊同样不画');
  assert.match(css, /#settingsMainView\s*\{[^}]*overflow-y:\s*auto/, '只藏指示器，滚动能力要保留');

  // 点弹窗外空白关：target + 坐标双重判断，避免点弹窗边缘时误关
  assert.match(boot, /settingsDialog\.addEventListener\("click"/, '设置弹窗要监听点击');
  assert.match(boot, /event\.target !== settingsDialog/, '只处理落在遮罩上的点击');
  assert.match(boot, /getBoundingClientRect\(\)/, '用坐标排除弹窗自身的内边距');
});

test('PC 标题栏：收缩按钮在自绘标题栏里，覆盖层高度与样式表一致', () => {
  const html = pc('index.html');
  const main = pc('main.js');
  const css = pc('styles.css');

  // 窗口把标题栏让给页面，系统只保留最小化/最大化/关闭的覆盖层
  assert.match(main, /titleBarStyle: 'hidden'/);
  assert.match(main, /titleBarOverlay: \{/);

  // 两处高度必须一样，否则系统按钮会和页面标题栏错位
  const mainHeight = main.match(/const TITLEBAR_HEIGHT = (\d+);/);
  const cssHeight = css.match(/\.app-titlebar \{[\s\S]*?height: (\d+)px;/);
  assert.ok(mainHeight, 'main.js 要定义 TITLEBAR_HEIGHT');
  assert.ok(cssHeight, '.app-titlebar 要写死高度');
  assert.equal(mainHeight[1], cssHeight[1], '覆盖层高度与 .app-titlebar 高度必须一致');

  // 收缩按钮在标题栏；侧栏顶部那条 .brand 横带已撤掉，工具组挪进列表区顶部
  const titlebarStart = html.indexOf('<header class="app-titlebar"');
  assert.ok(titlebarStart > -1, 'index.html 要有自绘标题栏');
  const titlebar = html.slice(titlebarStart, html.indexOf('</header>'));
  assert.match(titlebar, /id="toggleSidebarButton"/);
  assert.doesNotMatch(html, /class="brand"/, '侧栏顶部不该再留一条只有按钮的 .brand 横带');
  const paneStart = html.indexOf('<div class="sidebar-list-pane">');
  assert.ok(paneStart > -1, 'index.html 要有列表区');
  const pane = html.slice(paneStart, html.indexOf('<div id="noteList"'));
  assert.match(pane, /<div class="sidebar-tools">/, '工具组要挂在列表区顶部');
  assert.ok(
    pane.indexOf('class="sidebar-tools"') < pane.indexOf('class="note-list-toolbar"'),
    '工具组要排在面包屑上方',
  );
  assert.match(css, /\.sidebar\[data-view-mode="reminder"\] \.sidebar-tools/);
  assert.match(css, /\.sidebar\[data-view-mode="memory"\] \.sidebar-tools/);

  // 拖动区里的按钮要能点：按钮单独排除拖拽
  assert.match(css, /-webkit-app-region: drag;/);
  assert.match(css, /\.app-titlebar button \{\s*-webkit-app-region: no-drag;/);

  // 深色主题下系统按钮默认是近黑的，必须按当前主题回写覆盖层颜色
  assert.match(pc('renderer/themes.js'), /setTitleBarTheme\(\{ color, symbolColor \}\)/);
  assert.match(pc('preload.js'), /setTitleBarTheme: \(payload\) => ipcRenderer\.invoke\('window:titlebar-theme', payload\)/);
  assert.match(pc('ipc/window.js'), /ipcMain\.handle\('window:titlebar-theme'/);
});

test('手机端笔记详情顶栏只有一颗 35px 胶囊，返回按钮吃满整条', () => {
  const css = app('styles.css');

  // 2026-12-04：详情顶栏原来是 8px 内边距 + 内部按钮自己的 35px，撑出 51px，
  // 现在整条就是那颗胶囊，和列表页当年的返回胶囊同高。
  const bar = css.match(/\.note-page-bar\s*\{([^}]*)\}/);
  assert.ok(bar, '要有 .note-page-bar 样式');
  assert.match(bar[1], /height:\s*35px/, '详情顶栏高度定死 35px');
  assert.doesNotMatch(bar[1], /padding:\s*8px;/, '别再用 8px 内边距把整条撑高');

  const inner = css.match(/\.note-page-bar \.path-back\s*\{([^}]*)\}/);
  assert.ok(inner, '详情页的返回按钮要有单独覆盖');
  assert.match(inner[1], /background:\s*transparent/, '整条就是胶囊，里面不再套第二层底色');
  assert.match(inner[1], /align-self:\s*stretch/, '按钮要撑满整条，别把点击区挤成一行字高');
  assert.match(inner[1], /padding:\s*0 0 0 14px/, '左内边距挪到按钮上，点胶囊左沿也能返回');

  // 列表页已无返回条 / 面包屑，详情页顶部也不用再为空出工具条而下移
  const page = css.match(/^\.note-page\s*\{([^}]*)\}/m);
  assert.ok(page, '要有 .note-page 样式');
  assert.doesNotMatch(page[1], /padding-top/, '面包屑拆掉后详情页不用再空一行出来');
});

test('手机端文件夹页左上角有返回，坐标和详情页那颗一致', () => {
  const html = app('index.html');

  // 2026-12-04：面包屑拆掉后文件夹页没有返回入口，用户要求在左上角补一颗，
  // 位置要和详情页的「← 返回」对齐——点笔记返回，同一根手指原地再点就是文件夹返回。
  const head = html.match(/<div class="view-head">([\s\S]*?)<label class="search-box">/);
  assert.ok(head, '要有第一行 .view-head');
  const backIndex = head[1].indexOf('id="viewBackButton"');
  const titleIndex = head[1].indexOf('id="viewTitle"');
  const moreIndex = head[1].indexOf('id="viewMoreButton"');
  assert.ok(backIndex > -1, '文件夹页第一行要有返回按钮');
  assert.ok(backIndex < titleIndex && titleIndex < moreIndex, '顺序是 返回 / 标题 / ⋯，返回在最左');
  assert.match(head[1], /id="viewBackButton"[^>]*hidden/, '根目录默认不显示返回');

  const css = app('styles.css');

  // 详情页 .note-page-bar 是内容流第一块，top = app-shell 的 padding-top（浏览器 32px）。
  // 这里 padding-top 只要还是 10px，同一颗返回就比详情页低 10px，连点两次手指要往上挪。
  const tools = css.match(/\.content-tools\s*\{([^}]*)\}/);
  assert.ok(tools, '要有 .content-tools 样式');
  assert.match(tools[1], /padding:\s*0 var\(--shell-pad-x/, '顶部不再叠内边距，返回按钮才和详情页同 y');
  assert.doesNotMatch(tools[1], /max\(10px/, '别把 10px 顶部内边距加回来');

  // 绝对定位在行首：三个元素并排 flex 会把居中的标题挤偏
  const back = css.match(/\.content-tools\.is-folder \.view-back\s*\{([^}]*)\}/);
  assert.ok(back, '文件夹页的返回按钮要有定位样式');
  assert.match(back[1], /position:\s*absolute/, '返回按钮脱离 flex，标题才能真居中');
  assert.match(back[1], /left:\s*0/, '返回贴在行首，左边缘和详情页那颗对齐');
  assert.match(back[1], /top:\s*50%/, '垂直居中');
  assert.match(back[1], /translateY\(-50%\)/, '用位移居中，别写死像素');
  assert.match(css, /\.view-back\[hidden\]\s*\{[^}]*display:\s*none/, '绝对定位会盖掉 hidden，要显式关掉');

  // 尺寸复用 .path-back 的 35px 胶囊，和详情页那颗同高
  const listBack = css.match(/^\s*\.path-back\s*\{([^}]*)\}/m);
  assert.ok(listBack, '要有 .path-back 样式');
  assert.match(listBack[1], /padding:\s*7px 11px/, '35px 由 7px 上下内边距撑出来，和详情页对得上');

  const appJs = app('app.js');
  assert.match(appJs, /viewBackButton\.hidden = !inFolder/, '只在文件夹页显示返回');
  assert.match(appJs, /viewBackButton\?\.addEventListener\('click'[\s\S]{0,320}navigateToParentFolder\(\)/, '点了要走返回上一级');
});

test('手机端资源卡文案和点击行为用同一套可预览判定', () => {
  const appJs = app('app.js');

  // 2026-12-04：图片点开能看，卡片却写「手机端暂不预览」。
  // 原因是文案读 PC 的 file.canOpen（「电脑上能不能打开」，图片/PDF/Word 全 true），
  // 而点击走的是 isPreviewableResourceMime。两套判定必须合成一个函数。
  assert.ok(
    /function canPreviewResourceOnMobile\(/.test(appJs),
    '要有一个手机端可预览判定函数，卡片文案和点击共用',
  );
  assert.match(
    appJs,
    /function canPreviewResourceOnMobile\([\s\S]{0,320}isPreviewableResourceMime\(mimeType\)/,
    '判定以 mime 为准',
  );
  assert.match(
    appJs,
    /return !mimeType && \/[^\n]*png[^\n]*\/i\.test/,
    '老离线包没带 mimeType 时按扩展名兜底，否则图片会既点不开又被写「暂不预览」',
  );

  // 文案不能再拿 file.canOpen 说事
  const card = appJs.match(/function renderResourceCard\(file\) \{[\s\S]*?\n\}/);
  assert.ok(card, '要有 renderResourceCard');
  assert.doesNotMatch(card[0], /file\.canOpen/, '别再拿 PC 的 canOpen 判断手机能不能预览');
  assert.match(card[0], /canPreviewResourceOnMobile\(\{ mimeType: asset\?\.mimeType, name: file\.name \}\)/, '文案按 mime 判定');
  assert.match(card[0], /dataset\.resourcePreview = previewable \? '1' : ''/, '判定结果写进 dataset，点击时直接用');
  assert.match(card[0], /点击可预览/, '能预览的卡片要告诉用户能点开');

  // 点击侧优先读 dataset，老卡片再兜底算一次
  const open = appJs.match(/function openResourceCard\(resourceCard\) \{[\s\S]*?\n\}/);
  assert.ok(open, '要有 openResourceCard');
  assert.match(open[0], /resourceCard\.dataset\.resourcePreview === '1'/, '点击优先用卡片算好的判定');
  assert.match(open[0], /canPreviewResourceOnMobile\(\{[\s\S]{0,120}resourceCard\.dataset\.resourceMime/, '兜底走同一个函数');
});

test('PC 删除笔记不能拿磁盘版本覆盖其它标签页的未保存编辑', () => {
  const editor = pc('renderer/editor.js');

  // 2026-12-04 用户复现：新建 → 编辑不保存 → 打开另一个文件 → 删掉它 →
  // 回到新建那篇，没保存的文本没了。根因是 deleteNoteById 直接
  // notes = sortNotes(await window.noticeNote.deleteNote(id))——主进程返回的是磁盘版本。
  assert.ok(
    /function mergeNotesPreservingDirty\(/.test(editor),
    '要有「保留未保存内容」的合并函数',
  );

  // 2026-12-04：deleteNoteById 拆成「入口（确认 + 在途去重）」+ deleteNoteRecord（真正改状态），
  // 契约要连着两段一起看。
  const del = editor.match(
    /async function deleteNoteById\(noteId[^)]*\)[\s\S]*?async function deleteResourceFile\(/,
  );
  assert.ok(del, '要有 deleteNoteById');
  assert.doesNotMatch(
    del[0],
    /notes = sortNotes\(await window\.noticeNote\.deleteNote/,
    '别直接拿磁盘版本覆盖 notes，会把别的标签页未落盘的编辑冲掉',
  );
  assert.match(del[0], /mergeNotesPreservingDirty\(nextNotes\)/, '删除后要走同一个合并');

  // notes:changed 广播（后台同步/外部改动）也要复用，两处口径保持一致
  const incoming = editor.match(/function mergeIncomingNotes\(nextNotes\)[\s\S]*?\n\}/);
  assert.ok(incoming, '要有 mergeIncomingNotes');
  assert.match(incoming[0], /mergeNotesPreservingDirty\(nextNotes\)/, '广播合并复用同一个函数');

  // 脏笔记的 title/content 必须取本地版本，只让主进程返回的其它字段覆盖
  const merge = editor.match(/function mergeNotesPreservingDirty\(nextNotes\)[\s\S]*?\n\}/);
  assert.ok(merge, '合并函数要有实现');
  assert.match(merge[0], /saveState\?\.dirty \|\| saveState\?\.inflight/, '按 dirty / inflight 判定是否保留本地内容');
  assert.match(merge[0], /content: existing\.content/, '保留本地正文');
});

test('PC 删除 / 丢弃当前这篇后把焦点送回编辑器，不然接着打字全落空', () => {
  const editor = pc('renderer/editor.js');

  // 2026-12-04 用户报「删完之后有一段时间没法编辑」：顶栏「删除」点下去焦点留在按钮上，
  // 工作区自动切回那篇没保存的笔记后，键盘输入仍然进不去，必须再点一下正文才行。
  const helper = editor.match(/function focusEditorAfterAutoSwitch\(\)[\s\S]*?\n\}/);
  assert.ok(helper, '要有「自动切换后聚焦编辑器」的兜底');
  assert.match(helper[0], /if \(activePdfId \|\| activeResourceId\)/, '切过去是 PDF / 资料时编辑器不在屏幕上，别抢焦点');
  assert.match(helper[0], /focused === deleteNoteButton/, '只有焦点还停在删除按钮 / 空白处才抢，用户点了别处就别抢');
  assert.match(helper[0], /requestAnimationFrame/, '下一帧再聚焦，别和恢复滚动位置抢帧');
  assert.match(helper[0], /activeWorkspaceTabKey !== targetTabKey/, '这一帧里用户自己切走了就别抢回来');
  assert.match(helper[0], /markdownEditor\.focus\(\)/, '最终要真的把焦点给编辑器');

  // 侧栏右键删除不抢焦点：用户还在侧栏操作，抢过去反而碍事
  assert.match(editor, /deleteNoteById\(note\.id, \{ restoreEditorFocus: true \}\)/, '顶栏删除要显式请求恢复焦点');
  const del = editor.match(
    /async function deleteNoteById\(noteId[^)]*\)[\s\S]*?async function deleteResourceFile\(/,
  );
  assert.ok(del, '要有 deleteNoteById');
  assert.match(del[0], /restoreEditorFocus && wasActiveTab/, '删的不是当前这篇就不该抢焦点');
  // 2026-12-04 实测：真正切走发生在更早的 notes:changed 广播里，
  // 等 deleteNote 的 IPC 返回时已经没得切，reconcile 返回 false，焦点永远送不回去。
  assert.doesNotMatch(del[0], /switchedToOtherTab/, '别拿这次 reconcile 有没有切标签页当前提');
  assert.match(del[0], /focusEditorAfterAutoSwitch\(\)/, '顶栏删除后要把焦点送回编辑器');

  // 丢弃草稿是同一个坑：焦点落在「丢弃草稿」按钮上
  const draft = editor.match(/async function discardDraft\(draftId\)[\s\S]*?\n\}/);
  assert.ok(draft, '要有 discardDraft');
  assert.match(draft[0], /showWorkspaceTab\(nextTab\);[\s\S]{0,160}focusEditorAfterAutoSwitch\(\)/, '丢弃草稿后也要把焦点送回编辑器');
});

test('PC 原生 confirm/alert 关掉后要把窗口焦点要回来，否则光标画不出来', () => {
  // 2026-12-04 实测：Electron 的 window.confirm 是模态窗口，关掉之后
  // document.hasFocus() 一直是 false，CodeMirror 的 view.hasFocus 也是 false
  // → 不画光标、看着像「点不出光标，要过一会儿才行」。渲染层 window.focus() 实测无效，
  // 必须主进程 BrowserWindow.focus() + webContents.focus()。
  const dom = pc('renderer/dom.js');
  assert.match(dom, /window\.confirm = \(message\)/, '要统一包装原生 confirm');
  assert.match(dom, /window\.alert = \(message\)/, 'alert 是同一个坑，一起包装');
  assert.match(dom, /refocusWindow\?\.\(\)/, '关掉对话框后要请主进程还焦点');
  assert.match(dom, /finally \{\s*refocus\(\);/, '确认/取消/异常都要还焦点');

  const win = pc('ipc/window.js');
  assert.match(win, /ipcMain\.on\('window:refocus'/, '要有 window:refocus 通道');
  assert.match(win, /ctx\.refocusMainWindow\(\)/, '通道里走主进程的焦点恢复');

  const main = pc('main.js');
  const refocus = main.match(/function refocusMainWindow\(\)[\s\S]*?\n\}/);
  assert.ok(refocus, '主进程要有 refocusMainWindow');
  assert.match(refocus[0], /mainWindow\.focus\(\)/, '先激活窗口');
  assert.match(refocus[0], /webContents\.focus\(\)/, '再把焦点交给页面（只有窗口激活不够）');

  const preload = pc('preload.js');
  assert.match(preload, /refocusWindow: \(\) => ipcRenderer\.send\('window:refocus'\)/, 'preload 要暴露 refocusWindow');
});

test('PC 删除类确认走页面内对话框，不再用原生 confirm', () => {
  // 2026-12-04 二修：上一版靠主进程 window:refocus 抢焦点，但那条通道要重启主进程才生效，
  // 而三次重试（0/120/320ms）在慢机器上可能全落在模态销毁之前，用户还是「删完点不进去」。
  // 删除笔记紧接着就要把光标送回编辑器，不该赌时机——确认框换成页面内 <dialog>，
  // 整条焦点链留在渲染进程里，完全不碰系统焦点。
  const editor = pc('renderer/editor.js');
  const del = editor.match(/async function deleteNoteById\(noteId[^)]*\)[\s\S]*?\n\}/);
  assert.ok(del, '要有 deleteNoteById');
  assert.match(del[0], /await showAppConfirm\(/, '删除确认要走页面内对话框');
  assert.match(del[0], /if \(!confirmed\) \{[\s\S]{0,220}focusEditorAfterAutoSwitch\(\);/, '点取消也要把焦点还给正文，不然还得再点一下编辑器');

  // 同一个坑：删除资源 / 丢弃草稿 / 删图片 / 删记忆卡 / 删文件夹 / 清文件夹密码
  for (const file of ['renderer/editor.js', 'renderer/boot.js', 'renderer/memory.js', 'renderer/sidebar.js']) {
    const bare = pc(file).replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(bare, /[^.\w]confirm\(/, `${file} 里不该再出现原生 confirm`);
  }

  const html = pc('index.html');
  assert.match(html, /id="appConfirmDialog"/, '要有页面内确认框');
  assert.match(html, /id="appConfirmOkButton"/, '要有确定按钮');
  assert.match(html, /id="appConfirmCancelButton"/, '要有取消按钮');

  const dom = pc('renderer/dom.js');
  assert.match(dom, /function showAppConfirm\(/, '要有 showAppConfirm');
  assert.match(dom, /appConfirmDialog\.showModal\(\)/, '必须用 showModal，遮罩和 Esc 才走浏览器原生行为');
  assert.match(dom, /appConfirmCancelButton\?\.focus\(\)/, '焦点默认落在取消：删除不可逆，连着敲回车不该直接删掉');
  // 上一张没结算就再弹，必须先把上一个 Promise 结掉，否则它永远挂着
  assert.match(dom, /resolveAppConfirm\(false\);\s*if \(appConfirmTitle\)/, '重复调用要先把上一次按取消结算');

  const boot = pc('renderer/boot.js');
  assert.match(boot, /appConfirmOkButton\?\.addEventListener\("click", \(\) => resolveAppConfirm\(true\)\)/, '确定要 resolve true');
  assert.match(boot, /appConfirmDialog\?\.addEventListener\("cancel"/, 'Esc 要能取消');
  // 点遮罩空白关闭：内边距上的点击 target 也是 dialog，只能按坐标判断
  assert.match(boot, /appConfirmDialog\?\.addEventListener\("click"/, '点遮罩空白要能关');
  assert.match(boot, /event\.clientX >= rect\.left/, '用坐标判断落点，别用 target === dialog');
});

test('文字大小设置：本地持久化 + IPC 缩放整个页面，重启后恢复', () => {
  const html = pc('index.html');
  assert.match(html, /id="settingsZoomOptions"/, '设置页要有文字大小档位容器');
  assert.match(html, /id="settingsZoomValue"/, '要显示当前百分比');
  for (const zoom of ['0.9', '1', '1.1', '1.25', '1.5']) {
    assert.match(html, new RegExp(`data-zoom="${zoom.replace('.', '\\.')}"`), `缺少 ${zoom} 档位`);
  }

  const state = pc('renderer/state.js');
  assert.match(state, /UI_ZOOM_KEY: "notice-note:ui-zoom"/, '档位要存在 localStorage');

  const settings = pc('renderer/settings.js');
  assert.match(settings, /function getUiZoom\(\)/, '要有读取档位函数');
  assert.match(settings, /function applyUiZoom\(value\)/, '要有应用档位函数');
  assert.match(settings, /localStorage\.setItem\(UI_ZOOM_KEY, String\(next\)\)/, '选档要落本地');
  assert.match(settings, /window\.noticeNote\?\.setUiZoom\?\.\(next\)/, '要通知主进程缩放');
  assert.match(settings, /renderUiZoomSettings\(\);/, '打开设置要刷新当前档位');

  const boot = pc('renderer/boot.js');
  assert.match(boot, /settingsZoomOptions\?\.addEventListener\("click"/, '要绑定档位点击');
  assert.match(boot, /applyUiZoom\(getUiZoom\(\)\);\s*\nboot\(\)/, '启动时要恢复上次选的档位');

  const preload = pc('preload.js');
  assert.match(preload, /setUiZoom: \(factor\) => ipcRenderer\.invoke\('window:set-ui-zoom', factor\)/, 'preload 要暴露 setUiZoom');

  const win = pc('ipc/window.js');
  assert.match(win, /ipcMain\.handle\('window:set-ui-zoom', \(_event, factor\) => ctx\.setUiZoom\(factor\)\)/, '要有 window:set-ui-zoom 通道');

  const main = pc('main.js');
  const fn = main.match(/function setUiZoom\(factor\)[\s\S]*?\n\}/);
  assert.ok(fn, '主进程要有 setUiZoom');
  assert.match(fn[0], /webContents\.setZoomFactor\(clamped\)/, '用页面缩放让 px 布局等比放大');
  assert.match(fn[0], /UI_ZOOM_MIN/, '缩放倍数要限幅');
  assert.match(main, /ipcContext = \{[\s\S]*?\bsetUiZoom,/, '要注入 ipcContext');
});

test('手机端 AI 判定：设置页有「测试判定」、Key 保存前清洗、鉴权失败给能看懂的提示', () => {
  const html = app('index.html');
  assert.match(html, /id="msetAiTestButton"/, '设置页要有「测试判定」按钮');

  const settings = app('msettings.js');
  assert.match(settings, /querySelector\('#msetAiTestButton'\)/, '要绑定测试判定按钮');
  assert.match(settings, /findInvalidApiKeyChar\(/, '保存前要拦下混了全角/中文字符的 Key');
  assert.match(settings, /sanitizeApiKey\(/, '保存前要剥掉粘贴带进来的空白/不可见字符');
  assert.match(settings, /memTestAiConfig\(\)/, '测试按钮要调手机端的测试函数');

  const memory = app('memory.js');
  assert.match(memory, /async function memTestAiConfig\(/, '要有与真实判定同一路径的测试函数');
  assert.match(memory, /explainAiJudgeAuthFailure\(result\.status, serverMessage\)/, '鉴权失败要翻译网关原话');
  assert.match(memory, /Authorization: `Bearer \$\{cfg\.apiKey\}`/, '测试请求也要带同一个 Authorization 头');
});
