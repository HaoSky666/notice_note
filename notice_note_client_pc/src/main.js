process.noDeprecation = true;
const {
  app,
  BrowserWindow,
  ipcMain,
  Notification,
  dialog,
  Menu,
  Tray,
  clipboard,
  shell,
  session,
  safeStorage,
  net: electronNet
} = require('electron');
const path = require('node:path');
const { createReadStream, createWriteStream, watch, constants: fsConstants } = require('node:fs');
const fs = require('node:fs/promises');
const { finished } = require('node:stream/promises');
const {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual
} = require('node:crypto');
const { pathToFileURL, fileURLToPath } = require('node:url');
const matter = require('gray-matter');
const mammoth = require('mammoth');
const WordExtractor = require('word-extractor');
const ExcelJS = require('exceljs');
const {
  pathExists,
  atomicWriteFile,
  atomicWriteJson,
  readJsonWithCorruptFallback
} = require('./lib/fs-utils');
const {
  DAILY_REMINDER_TIMES,
  getLatestDateTime,
  toLocalDateKey,
  isValidReviewDate
} = require('./lib/date-utils');
const {
  createEmptyNote,
  getNoteFileExtension,
  normalizeNote,
  normalizeLoadedNote
} = require('./lib/note-normalize');
const {
  serializeSpreadsheetCell,
  getSpreadsheetMergeMap,
  escapeHtml
} = require('./lib/spreadsheet-utils');
const {
  MAX_REMOTE_IMAGE_BYTES,
  isPathInside,
  downloadRemoteImage,
  getMimeType
} = require('./lib/remote-image');
const {
  sanitizeFileName,
  sanitizeNoteFilename,
  sanitizeFolderName,
  isInternalFolderName,
  shouldSkipScanEntry
} = require('./lib/sanitize');
const {
  RESOURCE_METADATA_FILE_NAME,
  createResourceMetadataEntry,
  applyResourceMetadata,
  moveResourceMetadataTree,
  deleteResourceMetadataTree,
  loadResourceMetadataFile,
  saveResourceMetadataFile
} = require('./lib/resource-metadata');
const {
  mergeSidebarOrder,
  moveSidebarEntry
} = require('./lib/sidebar-order');
const {
  buildDefaultReviewDayOrder,
  normalizeReviewDayOrder
} = require('./lib/review-day-order');
const { ensureReviewFolder } = require('./lib/review-folder');
const {
  buildDayReminderNotice
} = require('./lib/review-reminder-policy');
const {
  settleExpiredReminders: settleExpiredDayReminderRecords,
  getPendingDayReminders: collectPendingDayReminders,
  getNextReminderDelay: computeNextReminderDelay
} = require('./lib/day-reminders');
const registerNotesIpc = require('./ipc/notes');
const registerFoldersIpc = require('./ipc/folders');
const registerFilesIpc = require('./ipc/files');
const registerImagesIpc = require('./ipc/images');
const registerStorageIpc = require('./ipc/storage');
const registerLibraryIpc = require('./ipc/library');
const registerMemoryIpc = require('./ipc/memory-cards');
const registerSyncIpc = require('./ipc/sync');
const registerWindowIpc = require('./ipc/window');
const {
  createCard: createMemoryCardRecord,
  scheduleCard: scheduleMemoryCard
} = require('./lib/sm2-scheduler');
const {
  MEMORY_CARD_DIR_NAME,
  MEMORY_CARD_FILE_NAME,
  MEMORY_SETTINGS_FILE_NAME,
  normalizeMemorySettings,
  normalizeCardStore,
  buildCardStore,
  buildMemorySnapshot
} = require('./lib/memory-card-store');
const { normalizeCardTypes, normalizeTypeName } = require('./lib/memory-types');
const {
  ANSWER_LOG_FILE_NAME,
  normalizeAnswerLog,
  buildAnswerLog,
  appendAnswerEntry,
  removeAnswerEntry,
  updateAnswerRating,
  listCardAnswers,
  countCardAnswers,
  pruneAnswersForCards
} = require('./lib/memory-answer-log');
const {
  normalizeAiJudgeConfig,
  isAiJudgeConfigured,
  explainAiJudgeAuthFailure,
  buildJudgeEndpoint,
  buildJudgeMessages,
  buildJudgePayload,
  parseJudgeReply,
  normalizeAnswerReview,
  truncateAnswer,
  VALID_RATINGS
} = require('./lib/ai-judge');
const {
  ASR_MAX_BYTES,
  ASR_MAX_DURATION_MS,
  normalizeAsrConfig,
  toStoredAsrConfig,
  normalizeVoiceMimeType,
  getVoiceExtension,
  toBase64,
  buildTranscribePayload,
  buildProbeWav,
  resolveTranscribeResult
} = require('./lib/asr');
const { createSyncDomain } = require('./lib/sync-domain');
const { createSecretBox } = require('./lib/secret-box');
const { createFolderAccess } = require('./lib/folder-access');
const { createMarkdownAssets } = require('./lib/markdown-assets');
const { createMobileExport } = require('./lib/mobile-export');
const { createLibraryScanner } = require('./lib/library-scan');

// 敏感字段（AI 判定 / 语音识别的 API Key）在内存里保持明文，落盘统一走 Electron
// safeStorage：Windows DPAPI、macOS Keychain、Linux libsecret。平台不支持时
// secret-box 会退回明文，至少不会丢配置；设置面板里用户始终看到的是解出来的原文。
const secretBox = createSecretBox({
  isAvailable() {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  },
  encryptString: (text) => safeStorage.encryptString(text),
  decryptString: (buffer) => safeStorage.decryptString(buffer)
});

const NOTES_DIR_NAME = 'notes';
const OLD_NOTE_FILE_NAME = 'notes.json';
const CONFIG_FILE_NAME = 'config.json';
const REMINDER_CHECK_INTERVAL = 30 * 1000;
const IMAGE_ASSET_DIR_NAME = 'notice_note_images';
const APP_DATA_DIR_NAME = '.notice-note';
const NOTE_METADATA_FILE_NAME = 'metadata.json';
const FOLDER_METADATA_FILE_NAME = 'folders.json';
const NOTE_BACKUP_DIR_NAME = 'backups';
// 语音作答的录音文件目录：notesPath/.memory_card/voice/，跟 answers.json 同根，
// 切库、备份、删卡片都跟着历史走。
const MEMORY_VOICE_DIR_NAME = 'voice';
const OBSOLETE_MOBILE_IMAGE_CACHE_DIR_NAME = 'mobile-image-cache';
// 日记文件夹：该文件夹（含子文件夹）内的文件只出现在「日记」Tab，不在「全部」显示
const REVIEW_FOLDER_NAME = '.study_notice';
const LEGACY_REVIEW_FOLDER_NAME = 'study_notice';
const MOBILE_EXPORT_EXTENSION = 'notice-note-mobile';
const MOBILE_PACKAGE_MAGIC = Buffer.from('NNMOBILE', 'ascii');
const MOBILE_PACKAGE_VERSION = 2;
const APP_ICON_PATH = path.join(__dirname, 'assets', 'tray.png');
// 自绘标题栏高度：必须和 styles.css 里 .app-titlebar 的 height 保持一致，
// 否则右侧系统按钮的覆盖层会和页面内容错位。
const TITLEBAR_HEIGHT = 38;
const TITLEBAR_FALLBACK_COLOR = '#f7f5f0';
const TITLEBAR_FALLBACK_SYMBOL = '#3d3830';

let mainWindow;
let tray;
let notes = [];
let folders = [];
let pdfFiles = [];
let resourceFiles = [];
let reminderTimer;
let pdfReloadTimer;
let pdfWatcher;
let noteReloadTimer;
let notesPath;
let isQuitting = false;
let noteLoadPromise = null;
let resourceLoadPromise = null;
let noteFileMap = new Map(); // noteId -> filePath
let noteMetadata = {};
// 资源文件的归天日期：key 为相对路径，落盘到 .notice-note/resource-metadata.json
let resourceMetadata = {};
let folderMetadata = {};
let internalNoteWrites = new Map();
// 侧边栏手动顺序：folder / note / file 三组 id 数组。
// 只决定「同组内部」先后，目录永远在笔记之前、笔记在资源文件之前的分组不变。
// 空数组 = 完全按默认规则（文件夹扫描序 / 笔记创建时间 / 资源扫描序）。
let sidebarOrder = { folders: [], notes: [], files: [] };
// 日记面板「当天文件」的手动顺序：{ '2026-11-16': ['note:id', 'file:id'] }。
// 只决定这一天内部谁先谁后。
let reviewDayOrder = {};
let reviewDatePrefillDone = false;
// 天级提醒：一条记录 = 「某一天的日记」在「某个提醒日」提醒一次
// dayKey 是日记归属的那一天，date 是提醒日；旧版 note.reminders 仅作历史数据保留，不再参与调度
let dayReminders = [];
let dayRemindersMigrated = false;
// 记忆卡（SM-2 间隔重复）：跟着笔记库走，落盘到 notesPath/.memory_card/。
// 切换笔记库时整组重置，不沿用上一个库的卡片与参数。
let memoryCards = [];
let memorySettings = normalizeMemorySettings({});
let memoryLoadPromise = null;
let memoryLoadedPath = null;
// 按类型学习的当前筛选。放在主进程，所有快照（含切库广播）都走同一份口径；
// 切换笔记库时清空，不能把上一个库的类型名带过来。
let memoryTypeFilter = null;
// 作答历史（AI 判定用）：与卡片同目录，同样跟笔记库走。
let memoryAnswers = buildAnswerLog([]);
let memoryAnswersLoadPromise = null;
let memoryAnswersLoadedPath = null;
// AI 判定配置：baseURL / key / 模型名是机器级凭据，放 config.json（userData），
// 不进笔记库，避免备份或同步笔记库时把 key 一起带走。
let aiJudgeConfig = normalizeAiJudgeConfig({});
// 语音识别配置。空字段表示「继承上面的判定配置」：同一个网关、同一把 Key 是常态。
// 存的是用户原样填写的内容（未填 = 空串），派生地址在用时才算，改判定地址会跟着变。
let voiceAsrConfig = toStoredAsrConfig({});
// 已落盘但还没被任何作答记录引用的录音：{ id -> { fileName, mimeType, durationMs, size } }。
// 提交判定时按 audioId 取回元信息；重启后丢了也不要紧，文件还在、时长退回 0。
const pendingVoiceClips = new Map();
// 最近一次判定的「评分前卡片状态」：改判时要用它重算，
// 否则会在已经改过的调度结果上再算一次，间隔会越改越离谱。
// 只保留内存里的单条——结果条本来就只在刚判完时出现，重启后不需要回滚。
let lastMemoryJudge = null;
const MAX_MEMORY_CARD_TEXT = 20000;
const unlockedFolderIds = new Set();
// 启动时补发「错过的提醒日」汇总通知，按本地日期去重，避免反复打扰
let missedReminderNoticeDate = null;
let pendingMissedReminderNotice = null;
let quitCheckInProgress = false;
// 局域网同步的开关 / 配对码 / 已配对设备 / 服务实例都由 lib/sync-domain.js 持有，
// 这里只保留应用侧状态，落盘与界面广播通过 createSyncDomain 的依赖注入接回去。
let syncDomain = null;

// 文件夹密码 / 正文图片解析 / 手机离线快照的逻辑在各自 lib/ 模块里，
// 这里只是把运行时状态和既有 helper 接进去；函数声明会提升，实例化阶段不会调用它们。
const folderAccess = createFolderAccess({
  getFolders: () => folders,
  getUnlockedFolderIds: () => unlockedFolderIds,
  randomBytes,
  scryptSync,
  timingSafeEqual
});
const markdownAssets = createMarkdownAssets({ path, fileURLToPath, isPathInside });
const mobileExport = createMobileExport({
  fs,
  path,
  fileURLToPath,
  isPathInside,
  getMimeType,
  isRelativeMarkdownImagePath: (value) => markdownAssets.isRelativeMarkdownImagePath(value),
  getNotesPath,
  getNoteFileMap: () => noteFileMap,
  getVisibleFolders,
  getVisibleNotes,
  getVisibleResourceFiles,
  getFolderName: getFolderNameById,
  getFolderPath: getFolderBreadcrumb,
  getFolderLabel: (folder) => getFolderPathParts(folder).join(' / '),
  isFolderProtected: (folder) => folderAccess.isFolderProtected(folder)
});
const libraryScanner = createLibraryScanner({
  fs,
  path,
  pathToFileURL,
  matter,
  shouldSkipScanEntry,
  reviewFolderName: REVIEW_FOLDER_NAME,
  getNoteMetadataKey,
  getLatestDateTime,
  normalizeLoadedNote,
  isReviewFolderId,
  isValidReviewDate,
  buildNoteMetadataEntry,
  backupLegacyMarkdown,
  markInternalNoteWrite,
  atomicWriteFile,
  isInternalDirectory,
  getFolders: () => folders,
  applyResourceMetadata
});

// 配对码有效期在 lib/sync-domain.js 里定义（30 分钟），这里不再重复维护常量。

if (process.platform === 'win32') {
  app.setAppUserModelId('com.notice-note.app');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady()) {
      showMainWindow();
      return;
    }
    app.whenReady().then(showMainWindow);
  });
}

// 只收 #rgb / #rrggbb：带 alpha 的色值在 Windows 覆盖层上不一定生效，宁可退回默认色。
function normalizeTitleBarColor(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(text) ? text : fallback;
}

// 渲染层切主题后回写窗口按钮覆盖层配色（深色主题下默认的深色符号会看不见）。
function applyTitleBarOverlay(payload) {
  if (!mainWindow || typeof mainWindow.setTitleBarOverlay !== 'function') {
    return false;
  }
  const { color, symbolColor } = payload || {};
  try {
    mainWindow.setTitleBarOverlay({
      color: normalizeTitleBarColor(color, TITLEBAR_FALLBACK_COLOR),
      symbolColor: normalizeTitleBarColor(symbolColor, TITLEBAR_FALLBACK_SYMBOL),
      height: TITLEBAR_HEIGHT
    });
  } catch {
    return false;
  }
  return true;
}

// 界面文字大小（页面缩放倍数）。限制在合理区间，防止异常值把界面缩没或撑爆。
const UI_ZOOM_MIN = 0.8;
const UI_ZOOM_MAX = 1.8;

// 高分辨率屏下字号偏小：渲染层选定档位后，主进程对 webContents 做整体缩放。
// 用页面缩放而不是逐条改 CSS 字号，所有 px 定义（文字/行高/间距/图标）天然等比放大。
function setUiZoom(factor) {
  const numeric = Number(factor);
  const clamped = Number.isFinite(numeric)
    ? Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, numeric))
    : 1;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return clamped;
  }
  try {
    mainWindow.webContents.setZoomFactor(clamped);
  } catch {
    return 1;
  }
  return clamped;
}

// 原生 confirm/alert 关掉后 webContents 拿不回系统焦点，需要主进程主动还回去，
// 否则 document.hasFocus() 为 false、CodeMirror 永远处于「未聚焦」状态（不画光标）。
// 注意时序：confirm() 返回时模态窗口还没真正销毁，这时 focus() 会被它吞掉，
// 所以立刻试一次之后还要隔一拍补一次（实测 120ms 够，留到 320ms 兜底）。
function refocusMainWindow() {
  const apply = () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
    if (!mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.focus();
    }
  };
  apply();
  setTimeout(apply, 120);
  setTimeout(apply, 320);
  return true;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    title: 'Notice Note',
    icon: APP_ICON_PATH,
    backgroundColor: '#f7f5f0',
    // 标题栏交给页面自绘：只有这样「Notice Note」那一行才放得进按钮（侧栏收缩）。
    // 最小化/最大化/关闭仍是系统覆盖层，颜色由渲染层按当前主题回写（window:titlebar-theme）。
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: TITLEBAR_FALLBACK_COLOR,
      symbolColor: TITLEBAR_FALLBACK_SYMBOL,
      height: TITLEBAR_HEIGHT
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // 渲染层全部是本地页面：禁止弹新窗口，禁止导航到应用目录之外。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const appFileRoot = pathToFileURL(`${__dirname}${path.sep}`).href;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!String(url || '').startsWith(appFileRoot)) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (!String(event.url || '').startsWith(appFileRoot)) {
      event.preventDefault();
    }
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) {
      return;
    }

    event.preventDefault();
    mainWindow.hide();
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

// 退出前统一询问：托盘退出、菜单退出、系统关机都走这里。
// 渲染层提供 noticeNoteGetDirtySummary / noticeNoteSaveAllForQuit / noticeNoteFlushForQuit。
async function readRendererValue(expression, fallback) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return fallback;
  }
  try {
    const value = await mainWindow.webContents.executeJavaScript(expression);
    return value === undefined || value === null ? fallback : value;
  } catch (error) {
    console.error('读取渲染层状态失败:', expression, error);
    return fallback;
  }
}

async function requestQuit() {
  if (quitCheckInProgress) {
    return;
  }
  quitCheckInProgress = true;
  try {
    const summary = await readRendererValue('window.noticeNoteGetDirtySummary?.()', { count: 0 });
    const dirtyCount = Number(summary?.count) || 0;
    if (dirtyCount > 0) {
      const protectedCount = Number(summary?.protectedCount) || 0;
      const detail = protectedCount > 0
        ? `其中 ${protectedCount} 篇位于密码保护目录，退出后无法从恢复日志找回。`
        : '未保存内容会写入恢复日志，下次启动可继续编辑。';
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['保存并退出', '不保存直接退出', '取消'],
        defaultId: 0,
        cancelId: 2,
        title: '还有未保存的内容',
        message: `有 ${dirtyCount} 篇笔记尚未保存`,
        detail
      });
      if (response === 2) {
        return;
      }
      if (response === 0) {
        const saved = await readRendererValue('window.noticeNoteSaveAllForQuit?.()', false);
        if (!saved) {
          showMainWindow();
          dialog.showErrorBox('退出前保存失败', '有笔记未能写盘，应用保持运行，请先手动保存或检查磁盘权限。');
          return;
        }
      }
    }
    await readRendererValue('window.noticeNoteFlushForQuit?.()', null);
    isQuitting = true;
    app.quit();
  } catch (error) {
    showMainWindow();
    dialog.showErrorBox('退出前保存失败', `笔记尚未安全保存，应用未退出：${error.message}`);
  } finally {
    quitCheckInProgress = false;
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) {
    return;
  }

  tray = new Tray(APP_ICON_PATH);
  tray.setToolTip('Notice Note');
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: '显示 Notice Note',
      click: showMainWindow
    },
    {
      type: 'separator'
    },
    {
      label: '退出',
      click: () => requestQuit()
    }
  ]));
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
}

function getNotesPath() {
  return notesPath || getDefaultNotesPath();
}

function getDefaultNotesPath() {
  return path.join(app.getPath('userData'), NOTES_DIR_NAME);
}

function getOldNotesJsonPath() {
  return path.join(app.getPath('userData'), OLD_NOTE_FILE_NAME);
}

function getConfigPath() {
  return path.join(app.getPath('userData'), CONFIG_FILE_NAME);
}

function getImageAssetDir() {
  const now = new Date();
  const dateFolder = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  return path.join(getAppDataPath(), IMAGE_ASSET_DIR_NAME, dateFolder);
}

function getAppDataPath() {
  return path.join(getNotesPath(), APP_DATA_DIR_NAME);
}

// 记忆卡目录：notesPath/.memory_card/，与 .notice-note、.study_notice 平级。
// 必须放在可写的笔记库里，不能放源码根目录（打包后 app.asar 只读）。
function getMemoryCardDirPath() {
  return path.join(getNotesPath(), MEMORY_CARD_DIR_NAME);
}

function getMemoryCardFilePath() {
  return path.join(getMemoryCardDirPath(), MEMORY_CARD_FILE_NAME);
}

function getMemorySettingsFilePath() {
  return path.join(getMemoryCardDirPath(), MEMORY_SETTINGS_FILE_NAME);
}

function getMemoryAnswerLogPath() {
  return path.join(getMemoryCardDirPath(), ANSWER_LOG_FILE_NAME);
}

function getMemoryVoiceDirPath() {
  return path.join(getMemoryCardDirPath(), MEMORY_VOICE_DIR_NAME);
}

function getNoteMetadataPath() {
  return path.join(getAppDataPath(), NOTE_METADATA_FILE_NAME);
}

function getResourceMetadataFilePath() {
  return path.join(getAppDataPath(), RESOURCE_METADATA_FILE_NAME);
}

function getFolderMetadataPath() {
  return path.join(getAppDataPath(), FOLDER_METADATA_FILE_NAME);
}

function getFolderMetadataKey(folderPath) {
  return path.relative(getNotesPath(), folderPath).split(path.sep).join('/');
}

async function loadFolderMetadata() {
  // 元数据损坏时备份原文件并重建，笔记/文件夹本身仍可从磁盘扫描出来。
  const parsed = await readJsonWithCorruptFallback(getFolderMetadataPath(), {});
  folderMetadata = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

async function saveFolderMetadata() {
  let snapshot = null;
  await queueJsonWrite(getFolderMetadataPath(), () => {
    const nextMetadata = {};
    for (const folder of folders) {
      const folderPath = getFolderPath(folder.id);
      nextMetadata[getFolderMetadataKey(folderPath)] = { ...folder };
    }
    snapshot = nextMetadata;
    return nextMetadata;
  });
  // 写成功才更新内存，失败时保持与磁盘一致。
  folderMetadata = snapshot;
}

async function removeObsoleteMobileImageCache() {
  await fs.rm(path.join(getAppDataPath(), OBSOLETE_MOBILE_IMAGE_CACHE_DIR_NAME), {
    recursive: true,
    force: true
  });
}

function getNoteMetadataKey(filePath) {
  return path.relative(getNotesPath(), filePath).split(path.sep).join('/');
}

// fileId → 元数据列表的索引。扫描时每篇笔记都要按 inode 找「重命名前的那条记录」，
// 原来每个文件都 Object.values(...).find() 一遍，几千篇笔记就是 O(n²)，
// 启动首屏会明显拖慢。索引只建一次，查找退化成 O(1)。
function indexMetadataByFileId(metadataByPath) {
  const index = new Map();
  for (const item of Object.values(metadataByPath || {})) {
    if (item && item.fileId) {
      const list = index.get(item.fileId);
      if (list) {
        list.push(item);
      } else {
        index.set(item.fileId, [item]);
      }
    }
  }
  return index;
}

function isReviewFolderName(name) {
  return name === REVIEW_FOLDER_NAME;
}

// 文件夹自身或任意祖先为日记文件夹时，其内容属于日记文件
function isReviewFolderId(folderId) {
  let current = folderId
    ? folders.find((folder) => folder.id === folderId)
    : null;
  while (current) {
    if (current.isReviewFolder) {
      return true;
    }
    current = current.parentId
      ? folders.find((folder) => folder.id === current.parentId)
      : null;
  }
  return false;
}

// 日记日期：YYYY-MM-DD，缺省时按创建时间归天。
// isValidReviewDate 由 lib/date-utils 提供（主进程与渲染层/测试共用同一份规则）。

function getNoteReviewDayKey(note) {
  if (isValidReviewDate(note?.reviewDate)) {
    return note.reviewDate;
  }
  const created = note?.createdAt ? new Date(note.createdAt) : null;
  return created && !Number.isNaN(created.getTime()) ? toLocalDateKey(created) : null;
}

function getResourceReviewDayKey(file) {
  if (isValidReviewDate(file?.reviewDate)) {
    return file.reviewDate;
  }
  const created = file?.createdAt ? new Date(file.createdAt) : null;
  return created && !Number.isNaN(created.getTime()) ? toLocalDateKey(created) : null;
}

function markInternalNoteWrite(filePath, content) {
  if (content === undefined) {
    return;
  }
  const key = getNoteMetadataKey(filePath).toLowerCase();
  const expiresAt = Date.now() + 5000;
  const hash = createHash('sha256').update(content).digest('hex');
  internalNoteWrites.set(key, { expiresAt, hash });
  setTimeout(() => {
    if (internalNoteWrites.get(key)?.expiresAt === expiresAt) {
      internalNoteWrites.delete(key);
    }
  }, 5100);
}

async function isExpectedInternalNoteWrite(filePath, key) {
  const expected = internalNoteWrites.get(key);
  if (!expected || expected.expiresAt <= Date.now()) {
    internalNoteWrites.delete(key);
    return false;
  }
  try {
    const content = await fs.readFile(filePath);
    const hash = createHash('sha256').update(content).digest('hex');
    if (hash === expected.hash) {
      // 一次原子写入可能触发多次监听事件，保留标记以便全部忽略。
      return true;
    }
  } catch {
    // 原子替换期间目标文件可能短暂不存在，保留标记等待后续事件。
    return true;
  }
  internalNoteWrites.delete(key);
  return false;
}

// 扫描时跳过所有点目录（.git / .notice-note / 系统元数据等），
// 只有日记目录 .study_notice 单独放行，否则它会被当成内部目录而脱离日记体系。
function isInternalDirectory(name) {
  return shouldSkipScanEntry(name, true, REVIEW_FOLDER_NAME);
}

async function loadNoteMetadata() {
  const parsed = await readJsonWithCorruptFallback(getNoteMetadataPath(), {});
  noteMetadata = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

async function saveNoteMetadata() {
  await queueJsonWrite(getNoteMetadataPath(), () => noteMetadata);
}

async function loadResourceMetadata() {
  resourceMetadata = await loadResourceMetadataFile(getResourceMetadataFilePath());
}

async function saveResourceMetadata() {
  await queueJsonWrite(
    getResourceMetadataFilePath(),
    () => resourceMetadata,
    saveResourceMetadataFile
  );
}

function setResourceMetadata(filePath, file) {
  resourceMetadata[getNoteMetadataKey(filePath)] = createResourceMetadataEntry(file);
}

function deleteResourceMetadata(filePath) {
  delete resourceMetadata[getNoteMetadataKey(filePath)];
}

function buildNoteMetadataEntry(note, fileId = null, previous = null) {
  return {
    id: note.id,
    title: note.title,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    reminders: note.reminders,
    reviewDate: typeof note.reviewDate === 'string' ? note.reviewDate : null,
    fileId: fileId || previous?.fileId || null
  };
}

function setNoteMetadata(filePath, note, fileId = null) {
  const metadataKey = getNoteMetadataKey(filePath);
  noteMetadata[metadataKey] = buildNoteMetadataEntry(note, fileId, noteMetadata[metadataKey]);
}

function moveNoteMetadata(oldPath, newPath) {
  const oldKey = getNoteMetadataKey(oldPath);
  const newKey = getNoteMetadataKey(newPath);
  if (noteMetadata[oldKey]) {
    noteMetadata[newKey] = noteMetadata[oldKey];
    delete noteMetadata[oldKey];
  }
}

function moveNoteMetadataTree(oldPath, newPath) {
  const oldPrefix = `${getNoteMetadataKey(oldPath).replace(/\/$/, '')}/`;
  const newPrefix = `${getNoteMetadataKey(newPath).replace(/\/$/, '')}/`;
  for (const key of Object.keys(noteMetadata)) {
    if (key.startsWith(oldPrefix)) {
      noteMetadata[`${newPrefix}${key.slice(oldPrefix.length)}`] = noteMetadata[key];
      delete noteMetadata[key];
    }
  }

  for (const [noteId, filePath] of noteFileMap) {
    const relativePath = path.relative(oldPath, filePath);
    if (!relativePath.startsWith('..') && !path.isAbsolute(relativePath)) {
      noteFileMap.set(noteId, path.join(newPath, relativePath));
    }
  }
}

function deleteNoteMetadataTree(folderPath) {
  const prefix = `${getNoteMetadataKey(folderPath).replace(/\/$/, '')}/`;
  for (const key of Object.keys(noteMetadata)) {
    if (key.startsWith(prefix)) {
      delete noteMetadata[key];
    }
  }
}

async function backupLegacyMarkdown(filePath, content) {
  const relativePath = path.relative(getNotesPath(), filePath);
  const backupPath = path.join(getAppDataPath(), NOTE_BACKUP_DIR_NAME, relativePath);
  try {
    await fs.access(backupPath);
  } catch {
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    markInternalNoteWrite(backupPath, content);
    await atomicWriteFile(backupPath, content, { encoding: 'utf8' });
  }
}

function getFolderPath(folderId) {
  if (!folderId) return getNotesPath();
  const folder = folders.find(f => f.id === folderId);
  if (!folder) return getNotesPath();

  const parts = [];
  let current = folder;
  while (current) {
    parts.unshift(current.name);
    current = folders.find(f => f.id === current.parentId);
  }
  return path.join(getNotesPath(), ...parts);
}

async function getUniqueFilePath(dir, baseName, extension = '.md') {
  let filePath = path.join(dir, `${baseName}${extension}`);
  try {
    await fs.access(filePath);
  } catch {
    return filePath;
  }

  let counter = 2;
  while (counter < 1000) {
    filePath = path.join(dir, `${baseName}(${counter})${extension}`);
    try {
      await fs.access(filePath);
    } catch {
      return filePath;
    }
    counter++;
  }
  return path.join(dir, `${baseName}-${Date.now()}${extension}`);
}

function getImageExtension(fileName, mimeType) {
  const fromName = path.extname(fileName || '').toLowerCase();
  const allowedExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg']);
  if (allowedExtensions.has(fromName)) {
    return fromName;
  }

  const mimeMap = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'image/webp': '.webp',
    'image/svg+xml': '.svg'
  };

  return mimeMap[String(mimeType || '').toLowerCase()] || '.png';
}

function getAccessibleNote(noteId) {
  const note = notes.find((item) => item.id === noteId);
  if (!note) {
    throw new Error('笔记不存在');
  }
  assertFolderAccessible(note.folderId);
  return note;
}

async function writeUniqueImageFile(assetDir, extension, writer) {
  await fs.mkdir(assetDir, { recursive: true });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const targetPath = path.join(assetDir, `${randomUUID()}${extension}`);
    try {
      await writer(targetPath);
      return targetPath;
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
  }
  throw new Error('无法创建唯一的图片文件');
}

async function copyImageForNote(noteId, sourcePath) {
  getAccessibleNote(noteId);
  const sourceExt = getImageExtension(sourcePath, '');
  const assetDir = getImageAssetDir();
  const targetPath = await writeUniqueImageFile(assetDir, sourceExt, (filePath) => {
    return fs.copyFile(sourcePath, filePath, fsConstants.COPYFILE_EXCL);
  });
  const altText = sanitizeFileName(path.basename(sourcePath, sourceExt));

  return {
    absolutePath: targetPath,
    fileUrl: pathToFileURL(targetPath).href,
    markdown: `![${altText}](${pathToFileURL(targetPath).href})`
  };
}

async function saveClipboardImageForNote(noteId, payload) {
  const hasBytes = Array.isArray(payload?.bytes) || ArrayBuffer.isView(payload?.bytes);
  if (!hasBytes || payload.bytes.length === 0) {
    return null;
  }
  getAccessibleNote(noteId);

  const imageBuffer = Buffer.from(payload.bytes);
  if (imageBuffer.length > MAX_REMOTE_IMAGE_BYTES) {
    throw new Error('图片不能超过 20MB');
  }

  const assetDir = getImageAssetDir();
  const ext = getImageExtension(payload.fileName, payload.mimeType);
  const targetPath = await writeUniqueImageFile(assetDir, ext, (filePath) => {
    return fs.writeFile(filePath, imageBuffer, { flag: 'wx' });
  });

  const altText = sanitizeFileName(path.basename(payload.fileName || 'image', ext));
  return {
    absolutePath: targetPath,
    fileUrl: pathToFileURL(targetPath).href,
    markdown: `![${altText}](${pathToFileURL(targetPath).href})`
  };
}

// 错过的提醒日只存在内存里的话，应用在渲染层 ack 前退出就永久丢失（config 已记
// missedReminderNoticeDate，当天也不会重算）。这里把待发汇总一起持久化。
function normalizePendingMissedReminderNotice(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  if (!isValidReviewDate(raw.date) || !Array.isArray(raw.dayKeys)) {
    return null;
  }
  const dayKeys = [...new Set(raw.dayKeys.filter((key) => isValidReviewDate(key)))].sort();
  if (dayKeys.length === 0) {
    return null;
  }
  return {
    date: raw.date,
    dayKeys,
    systemNoticeSent: raw.systemNoticeSent === true
  };
}

// 侧边栏顺序只接受字符串 id 数组：去重、去空，异常结构一律回退空数组，
// 空数组的语义是「完全按默认规则排」，所以旧配置不需要迁移。
function normalizeSidebarOrder(value) {
  const pick = (list) => (Array.isArray(list)
    ? [...new Set(list.filter((id) => typeof id === 'string' && id))]
    : []);
  const source = value && typeof value === 'object' ? value : {};
  return {
    folders: pick(source.folders),
    notes: pick(source.notes),
    files: pick(source.files)
  };
}

async function loadConfig() {
  // config 损坏时回退默认配置并保留损坏副本，不再让应用直接退出。
  const rawConfig = await readJsonWithCorruptFallback(getConfigPath(), null);
  const config = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
    ? rawConfig
    : null;
  if (config) {
    sidebarOrder = normalizeSidebarOrder(config.sidebarOrder);
    reviewDayOrder = normalizeReviewDayOrder(config.reviewDayOrder, isValidReviewDate);
    reviewDatePrefillDone = config.reviewDatePrefillDone === true;
    dayReminders = Array.isArray(config.dayReminders)
      ? config.dayReminders.filter((item) => item && isValidReviewDate(item.date) && isValidReviewDate(item.dayKey))
      : [];
    dayRemindersMigrated = config.dayRemindersMigrated === true;
    missedReminderNoticeDate = isValidReviewDate(config.missedReminderNoticeDate)
      ? config.missedReminderNoticeDate
      : null;
    pendingMissedReminderNotice = normalizePendingMissedReminderNotice(config.pendingMissedReminderNotice);
    if (typeof config.notesPath === 'string' && config.notesPath) {
      // 兼容旧配置：如果路径指向 .json 文件，转换为同级 notes/ 目录
      if (config.notesPath.endsWith('.json')) {
        notesPath = path.join(path.dirname(config.notesPath), NOTES_DIR_NAME);
      } else {
        notesPath = config.notesPath;
      }
    } else {
      notesPath = getDefaultNotesPath();
    }
    aiJudgeConfig = normalizeAiJudgeConfig(secretBox.openConfig(config.aiJudge));
    // 兼容旧配置里的明文 Key：读出来是明文就原样用，下一次 saveConfig 会升级为密文
    voiceAsrConfig = toStoredAsrConfig(secretBox.openConfig(config.voiceAsr));
    const syncConfig = config.sync && typeof config.sync === 'object' && !Array.isArray(config.sync)
      ? config.sync
      : {};
    syncDomain.hydrate({
      enabled: syncConfig.enabled === true,
      tokens: Array.isArray(syncConfig.tokens) ? syncConfig.tokens : []
    });
  } else {
    notesPath = getDefaultNotesPath();
    sidebarOrder = { folders: [], notes: [], files: [] };
    reviewDayOrder = {};
    reviewDatePrefillDone = false;
    dayReminders = [];
    dayRemindersMigrated = false;
    missedReminderNoticeDate = null;
    pendingMissedReminderNotice = null;
    aiJudgeConfig = normalizeAiJudgeConfig({});
    voiceAsrConfig = toStoredAsrConfig({});
    syncDomain.hydrate({ enabled: false, tokens: [] });
  }
}

// 落盘串行化：卡片/作答/配置都可能被 IPC、同步合并、定时任务同时触发写盘。
// 每个调用各自「取当前内存快照 → 原子写」，后发起的写如果先完成，
// 就会把旧快照盖到新状态上。这里按文件排队，一次只写一个，
// 快照在真正执行时才取，所以排队期间重复触发的写自然收敛到最后一次状态。
const jsonWriteQueues = new Map();

function queueJsonWrite(filePath, buildSnapshot, write = atomicWriteJson) {
  const previous = jsonWriteQueues.get(filePath) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => write(filePath, buildSnapshot()));
  jsonWriteQueues.set(filePath, next);
  next
    .catch(() => {})
    .finally(() => {
      if (jsonWriteQueues.get(filePath) === next) {
        jsonWriteQueues.delete(filePath);
      }
    });
  return next;
}

async function saveConfig() {
  await queueJsonWrite(getConfigPath(), () => ({
    notesPath: getNotesPath(),
    sidebarOrder,
    reviewDayOrder,
    reviewDatePrefillDone,
    dayReminders,
    dayRemindersMigrated,
    missedReminderNoticeDate,
    pendingMissedReminderNotice,
    // API Key 只在内存里是明文，这里统一封成 enc:v1: 密文再落盘
    aiJudge: secretBox.sealConfig(aiJudgeConfig),
    // 语音识别：只存用户填过的字段，空串 = 继承上面的判定配置
    voiceAsr: secretBox.sealConfig(voiceAsrConfig),
    // 配对码不落盘：重启后必须重新生成，避免旧码长期有效
    sync: syncDomain.getConfigSnapshot()
  }));
}

// ---- 记忆卡（SM-2 间隔重复）------------------------------------------------
// 卡片与参数都落盘到 notesPath/.memory_card/，与笔记库一起迁移、备份、隔离。
async function loadMemoryCards() {
  const rawSettings = await readJsonWithCorruptFallback(getMemorySettingsFilePath(), null);
  memorySettings = normalizeMemorySettings(
    rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings) ? rawSettings : {}
  );
  const rawCards = await readJsonWithCorruptFallback(getMemoryCardFilePath(), null);
  memoryCards = normalizeCardStore(rawCards, memorySettings).cards;
  memoryLoadedPath = path.resolve(getNotesPath());
  memoryTypeFilter = null;
  return memoryCards;
}

async function ensureMemoryCardsLoaded() {
  if (memoryLoadedPath === path.resolve(getNotesPath())) {
    return memoryCards;
  }
  if (!memoryLoadPromise) {
    memoryLoadPromise = loadMemoryCards().finally(() => {
      memoryLoadPromise = null;
    });
  }
  return memoryLoadPromise;
}

async function saveMemoryCards() {
  await fs.mkdir(getMemoryCardDirPath(), { recursive: true });
  await queueJsonWrite(getMemoryCardFilePath(), () => buildCardStore(memoryCards));
}

async function saveMemorySettings() {
  await fs.mkdir(getMemoryCardDirPath(), { recursive: true });
  await queueJsonWrite(getMemorySettingsFilePath(), () => memorySettings);
}

// ---- 作答历史（AI 判定）--------------------------------------------------
async function loadMemoryAnswers() {
  const raw = await readJsonWithCorruptFallback(getMemoryAnswerLogPath(), null);
  memoryAnswers = normalizeAnswerLog(raw, {
    ratingValidator: (value) => (VALID_RATINGS.includes(value) ? value : null)
  });
  memoryAnswersLoadedPath = path.resolve(getNotesPath());
  // 启动或换库时顺手清掉没人引用的录音（上次崩在半路、或者记录被裁掉留下的）。
  await pruneOrphanVoiceFiles();
  return memoryAnswers;
}

async function ensureMemoryAnswersLoaded() {
  if (memoryAnswersLoadedPath === path.resolve(getNotesPath())) {
    return memoryAnswers;
  }
  if (!memoryAnswersLoadPromise) {
    memoryAnswersLoadPromise = loadMemoryAnswers().finally(() => {
      memoryAnswersLoadPromise = null;
    });
  }
  return memoryAnswersLoadPromise;
}

async function saveMemoryAnswers() {
  await fs.mkdir(getMemoryCardDirPath(), { recursive: true });
  await queueJsonWrite(getMemoryAnswerLogPath(), () => memoryAnswers);
}

function getMemoryCardSnapshot() {
  const requested = memoryTypeFilter ? normalizeTypeName(memoryTypeFilter) : '';
  const snapshot = buildMemorySnapshot(memoryCards, memorySettings, Date.now(), { type: requested });
  // 类型被删光时 buildMemorySnapshot 会把 type 置空并回全部卡片，
  // 这里同步清掉筛选，免得界面卡在一个没有卡片的空类型上。
  memoryTypeFilter = snapshot.type;
  // AI 状态单独挂上去，不塞进 lib 的纯函数：那边不该知道网络配置。
  // 界面靠 configured 决定「显示作答区」还是「退回手动四档」。
  snapshot.aiJudge = {
    configured: isAiJudgeConfigured(aiJudgeConfig),
    enabled: aiJudgeConfig.enabled,
    model: aiJudgeConfig.model
  };
  return snapshot;
}

function sanitizeMemoryCardText(value) {
  return String(value == null ? '' : value).slice(0, MAX_MEMORY_CARD_TEXT);
}

async function filterMemoryCards(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  const raw = typeof input === 'string' ? input : input && input.type;
  memoryTypeFilter = normalizeTypeName(raw) || null;
  return getMemoryCardSnapshot();
}

async function createMemoryCard(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  const front = sanitizeMemoryCardText(input.front).trim();
  const back = sanitizeMemoryCardText(input.back).trim();
  const mnemonic = sanitizeMemoryCardText(input.mnemonic).trim();
  if (!front && !back) {
    throw new Error('卡片内容不能为空');
  }
  const card = createMemoryCardRecord(
    { front, back, mnemonic, types: normalizeCardTypes(input.types) },
    Date.now()
  );
  memoryCards = [...memoryCards, card];
  await saveMemoryCards();
  return getMemoryCardSnapshot();
}

async function updateMemoryCard(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  const id = String(input.id || '');
  const index = memoryCards.findIndex((card) => card.id === id);
  if (index === -1) {
    throw new Error('记忆卡不存在');
  }
  // 只允许改卡面，调度状态由 SM-2 独占，避免手改 interval 把队列算乱。
  const front = input.front === undefined
    ? memoryCards[index].front
    : sanitizeMemoryCardText(input.front).trim();
  const back = input.back === undefined
    ? memoryCards[index].back
    : sanitizeMemoryCardText(input.back).trim();
  // 助记不传 = 保持原样；传空串才是清空（和 types 同一个约定）。
  const mnemonic = input.mnemonic === undefined
    ? (memoryCards[index].mnemonic || '')
    : sanitizeMemoryCardText(input.mnemonic).trim();
  // types 不传 = 保持原样；传空数组才是清空类型。
  const types = input.types === undefined
    ? (memoryCards[index].types || [])
    : normalizeCardTypes(input.types);
  const updated = {
    ...memoryCards[index],
    front,
    back,
    mnemonic,
    types,
    updatedAt: new Date().toISOString()
  };
  // 只有背面真的改了，之前那条「建议答案」才过期。改助记/类型不该把提示清掉。
  const backChanged = back !== memoryCards[index].back;
  memoryCards = memoryCards.map((card, i) => (i === index ? updated : card));
  if (backChanged && lastMemoryJudge && lastMemoryJudge.cardId === id) {
    lastMemoryJudge = { ...lastMemoryJudge, answerVerdict: 'ok', answerNote: '', suggestedBack: '' };
  }
  await saveMemoryCards();
  return getMemoryCardSnapshot();
}

async function deleteMemoryCard(_event, cardId) {
  await ensureMemoryCardsLoaded();
  const id = String(cardId || '');
  const next = memoryCards.filter((card) => card.id !== id);
  if (next.length === memoryCards.length) {
    throw new Error('记忆卡不存在');
  }
  memoryCards = next;
  await saveMemoryCards();
  // 连带清掉它的作答历史：卡片没了，这些条目再也看不到，留着只会让
  // answers.json 无限膨胀，也会让「删卡片」显得没删干净。
  await ensureMemoryAnswersLoaded();
  const pruned = pruneAnswersForCards(memoryAnswers, new Set(memoryCards.map((card) => card.id)));
  if (pruned.entries.length !== memoryAnswers.entries.length) {
    memoryAnswers = pruned;
    await saveMemoryAnswers();
  }
  if (lastMemoryJudge && lastMemoryJudge.cardId === id) {
    lastMemoryJudge = null;
  }
  // 卡片的作答记录没了，它们挂的录音也成了孤儿文件。
  await pruneOrphanVoiceFiles();
  return getMemoryCardSnapshot();
}

async function reviewMemoryCard(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  const id = String(input.id || '');
  const index = memoryCards.findIndex((card) => card.id === id);
  if (index === -1) {
    throw new Error('记忆卡不存在');
  }
  const next = scheduleMemoryCard(memoryCards[index], input.rating, memorySettings, Date.now());
  memoryCards = memoryCards.map((card, i) => (i === index ? next : card));
  await saveMemoryCards();
  return getMemoryCardSnapshot();
}

async function updateMemoryCardSettings(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  memorySettings = normalizeMemorySettings({ ...memorySettings, ...(input || {}) });
  await saveMemorySettings();
  return getMemoryCardSnapshot();
}

// ---- AI 判定：作答 → 模型打四档 -----------------------------------------
// 产品前提（用户拍板）：掌握程度不再由用户自己点，交给模型判。
// 手动四档只在两种情况下出现：AI 没配置，或判定失败时的兜底，以及事后「改判」。

// 带业务码的错误：渲染层靠 code 区分「没配 AI」「网络失败」「回复看不懂」，
// 分别决定是提示去设置、还是直接降级成手动四档。
function createAiJudgeError(code, message, detail) {
  const error = new Error(message);
  error.code = code;
  if (detail) {
    error.detail = detail;
  }
  return error;
}

function describeJudgeFailure(error) {
  if (error?.name === 'AbortError' || /aborted/i.test(String(error?.message || ''))) {
    return `模型响应超时（${Math.round(aiJudgeConfig.timeoutMs / 1000)} 秒）`;
  }
  return String(error?.message || error || '未知错误');
}

async function requestAiJudge(messages) {
  const endpoint = buildJudgeEndpoint(aiJudgeConfig.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), aiJudgeConfig.timeoutMs);
  const send = (config) => electronNet.fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`
    },
    signal: controller.signal,
    body: JSON.stringify(buildJudgePayload(config, messages))
  });
  try {
    let response = await send(aiJudgeConfig);
    // 换到不认 thinking 参数的端点（比如直连 OpenAI）时会是 400。
    // 只有错误正文点名了 thinking 才去掉该参数重试一次，别把限流、余额不足也重试。
    if (response.status === 400 && aiJudgeConfig.disableThinking) {
      const firstText = await response.text();
      if (/think/i.test(firstText)) {
        response = await send({ ...aiJudgeConfig, disableThinking: false });
      } else {
        throw createAiJudgeError(
          'AI_REQUEST_FAILED',
          `模型返回 HTTP 400：${firstText.slice(0, 200)}`
        );
      }
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let hint = '';
      try {
        hint = JSON.parse(text)?.error?.message || '';
      } catch {
        hint = text.slice(0, 200);
      }
      // 网关的鉴权失败分两种：1001 是请求里压根没带 Key（本地 Key 为空或被清洗掉），
      // 其余 401 才是 Key 错/过期。统一翻成能直接动手的提示。
      const authMessage = explainAiJudgeAuthFailure(response.status, hint);
      if (authMessage) {
        throw createAiJudgeError('AI_UNAUTHORIZED', authMessage);
      }
      if (response.status === 401 || response.status === 403) {
        throw createAiJudgeError('AI_UNAUTHORIZED', `API Key 无效或没有该模型权限（HTTP ${response.status}）`);
      }
      throw createAiJudgeError(
        'AI_REQUEST_FAILED',
        `模型返回 HTTP ${response.status}${hint ? `：${hint}` : ''}`
      );
    }
    const payload = await response.json();
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      // 推理模型把 max_tokens 吃光时就会走到这里：content 为空但有 reasoning。
      const reasoningTokens = payload?.usage?.completion_tokens_details?.reasoning_tokens;
      throw createAiJudgeError(
        'AI_PARSE_FAILED',
        reasoningTokens
          ? `模型只输出了推理过程没有结论（消耗 ${reasoningTokens} 推理 token），请在设置里开启「关闭模型思考」`
          : '模型返回内容为空'
      );
    }
    return parseJudgeReply(content);
  } catch (error) {
    if (error.code && String(error.code).startsWith('AI_')) {
      throw error;
    }
    throw createAiJudgeError('AI_REQUEST_FAILED', `调用模型失败：${describeJudgeFailure(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

// 判定并立刻按结果调度：用户不用再点四档。
// 同时把「评分前的卡片」留在 lastMemoryJudge 里，供改判时重算。
async function judgeMemoryAnswer(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  await ensureMemoryAnswersLoaded();
  const cardId = String(input.cardId || input.id || '');
  const card = memoryCards.find((item) => item.id === cardId);
  if (!card) {
    throw new Error('记忆卡不存在');
  }
  const answer = truncateAnswer(input.answer);
  if (!answer) {
    throw new Error('先写点内容再提交');
  }
  if (!isAiJudgeConfigured(aiJudgeConfig)) {
    throw createAiJudgeError('AI_NOT_CONFIGURED', '还没有配置 AI 判定');
  }
  // 语音作答：录音在录音结束时就落盘了，这里只把元信息挂到这次作答上。
  // 只认本次会话里还没提交过的录音，避免一条录音被两次作答同时引用。
  // 校验放在调模型之前，失效的录音不必白花一次请求。
  const audioClip = input.audioId ? pendingVoiceClips.get(String(input.audioId)) : null;
  if (input.audioId && !audioClip) {
    throw new Error('这段录音已经失效了，重新录一遍，或者直接写文字');
  }

  // 历史只取最近的几条喂给模型，帮它判断这次是进步还是退步。
  const history = listCardAnswers(memoryAnswers, cardId, 3);
  const messages = buildJudgeMessages({
    front: card.front,
    back: card.back,
    answer,
    history
  });
  const judgment = await requestAiJudge(messages);
  // 模型顺带审了卡片背面：有错或不全时给一版替换答案。
  // 只回给渲染层做提示，绝不自动改卡——改不改由用户自己决定。
  const answerReview = normalizeAnswerReview(judgment, card.back);

  const cardBefore = { ...card };
  const next = scheduleMemoryCard(cardBefore, judgment.rating, memorySettings, Date.now());
  memoryCards = memoryCards.map((item) => (item.id === cardId ? next : item));

  // 到这里录音已经确认可用，写进这次作答的记录里。
  const entryId = randomUUID();
  memoryAnswers = appendAnswerEntry(memoryAnswers, {
    id: entryId,
    cardId,
    kind: audioClip ? 'voice' : 'text',
    answer,
    rating: judgment.rating,
    reason: judgment.reason,
    source: 'ai',
    audio: audioClip
      ? {
        id: audioClip.id,
        fileName: audioClip.fileName,
        mimeType: audioClip.mimeType,
        durationMs: audioClip.durationMs,
        size: audioClip.size
      }
      : null,
    createdAt: new Date().toISOString()
  }, Date.now());
  if (audioClip) {
    pendingVoiceClips.delete(audioClip.id);
  }
  lastMemoryJudge = { cardId, cardBefore, entryId, ...answerReview };

  await Promise.all([saveMemoryCards(), saveMemoryAnswers()]);
  sendMemoryChanged();
  return {
    snapshot: getMemoryCardSnapshot(),
    judgment: {
      cardId,
      entryId,
      rating: judgment.rating,
      reason: judgment.reason,
      answer,
      source: 'ai',
      ...answerReview,
      hasAudio: Boolean(audioClip)
    }
  };
}

// 改判：模型判错时的后门。用评分前的卡片状态重算，而不是在已调度的结果上再叠一次，
// 否则连点两次「简单」间隔会被乘两次。
async function rejudgeMemoryAnswer(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  await ensureMemoryAnswersLoaded();
  const cardId = String(input.cardId || input.id || '');
  const rating = VALID_RATINGS.includes(input.rating) ? input.rating : null;
  if (!rating) {
    throw new Error('评分档位无效');
  }
  const card = memoryCards.find((item) => item.id === cardId);
  if (!card) {
    throw new Error('记忆卡不存在');
  }
  const context = lastMemoryJudge && lastMemoryJudge.cardId === cardId ? lastMemoryJudge : null;
  // 没有评分前快照（例如重启过）就退回当前卡：改动会叠加一次，但总比不给改强。
  const base = context ? context.cardBefore : card;
  const next = scheduleMemoryCard(base, rating, memorySettings, Date.now());
  memoryCards = memoryCards.map((item) => (item.id === cardId ? next : item));

  let entryId = context ? context.entryId : '';
  if (entryId) {
    memoryAnswers = updateAnswerRating(memoryAnswers, entryId, rating, input.reason);
  } else {
    entryId = randomUUID();
    memoryAnswers = appendAnswerEntry(memoryAnswers, {
      id: entryId,
      cardId,
      kind: 'text',
      answer: '',
      rating,
      reason: input.reason || '手动改判',
      source: 'manual',
      createdAt: new Date().toISOString()
    }, Date.now());
  }
  // 改判只换档位，背面审阅的结论照旧带出来：否则一按改判，
  // 「这张卡的答案有误」的提示就凭空消失，用户以为已经修好了。
  const answerReview = context
    ? normalizeAnswerReview(context, card.back)
    : normalizeAnswerReview({}, card.back);
  lastMemoryJudge = { cardId, cardBefore: base, entryId, ...answerReview };

  await Promise.all([saveMemoryCards(), saveMemoryAnswers()]);
  sendMemoryChanged();
  return {
    snapshot: getMemoryCardSnapshot(),
    judgment: {
      cardId,
      entryId,
      rating,
      reason: input.reason || '',
      source: 'manual',
      ...answerReview
    }
  };
}

// 重新回答：撤销刚判完的这一次，让用户回到问题面重答一遍。
// 卡片按评分前的快照还原（间隔不会被叠两次），这次作答的记录和挂着的录音一起删掉；
// 期间用户可能改过卡面内容（比如按建议答案修了背面），内容字段保留当前值，不能一起倒回去。
async function rollbackMemoryJudge(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  await ensureMemoryAnswersLoaded();
  const cardId = String(input.cardId || input.id || '');
  const card = memoryCards.find((item) => item.id === cardId);
  if (!card) {
    throw new Error('记忆卡不存在');
  }
  const context = lastMemoryJudge && lastMemoryJudge.cardId === cardId ? lastMemoryJudge : null;
  if (!context) {
    throw new Error('这次作答已经无法撤销，请选一档继续');
  }
  const contentChanged = ['front', 'back', 'mnemonic', 'types', 'createdAt']
    .some((key) => JSON.stringify(card[key]) !== JSON.stringify(context.cardBefore[key]));
  const restored = contentChanged
    ? {
      ...context.cardBefore,
      front: card.front,
      back: card.back,
      mnemonic: card.mnemonic,
      types: card.types,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt
    }
    : { ...context.cardBefore };
  memoryCards = memoryCards.map((item) => (item.id === cardId ? restored : item));

  let hadVoice = false;
  if (context.entryId) {
    const entry = memoryAnswers.entries.find((item) => item.id === context.entryId);
    hadVoice = Boolean(entry?.audio);
    memoryAnswers = removeAnswerEntry(memoryAnswers, context.entryId);
  }
  lastMemoryJudge = null;

  await Promise.all([saveMemoryCards(), saveMemoryAnswers()]);
  // 那条作答删掉后，它挂的录音成了孤儿文件，顺手清掉。
  if (hadVoice) {
    await pruneOrphanVoiceFiles();
  }
  sendMemoryChanged();
  return { snapshot: getMemoryCardSnapshot(), cardId };
}

async function listMemoryAnswers(_event, cardId) {
  await ensureMemoryAnswersLoaded();
  const id = String(cardId || '');
  if (!id) {
    return { cardId: '', entries: [], total: 0 };
  }
  return {
    cardId: id,
    entries: listCardAnswers(memoryAnswers, id).map(withVoiceUrl),
    total: countCardAnswers(memoryAnswers, id)
  };
}

async function deleteMemoryAnswer(_event, input = {}) {
  await ensureMemoryAnswersLoaded();
  const entryId = String(input.entryId || input.id || '');
  if (!entryId) {
    throw new Error('缺少记录 id');
  }
  const before = memoryAnswers.entries.length;
  memoryAnswers = removeAnswerEntry(memoryAnswers, entryId);
  if (memoryAnswers.entries.length === before) {
    throw new Error('记录不存在');
  }
  await saveMemoryAnswers();
  // 那条记录可能挂着录音，顺手把变成孤儿的文件清掉。
  await pruneOrphanVoiceFiles();
  const cardId = String(input.cardId || '');
  return {
    cardId,
    entries: cardId ? listCardAnswers(memoryAnswers, cardId).map(withVoiceUrl) : [],
    total: cardId ? countCardAnswers(memoryAnswers, cardId) : 0
  };
}

function getAiJudgeSettings() {
  return {
    ...aiJudgeConfig,
    configured: isAiJudgeConfigured(aiJudgeConfig),
    endpoint: buildJudgeEndpoint(aiJudgeConfig.baseUrl)
  };
}

async function updateAiJudgeSettings(_event, input = {}) {
  aiJudgeConfig = normalizeAiJudgeConfig({ ...aiJudgeConfig, ...(input || {}) });
  await saveConfig();
  sendMemoryChanged();
  return getAiJudgeSettings();
}

// 设置页的「测试连接」：用一个极短的请求确认 key、模型名、端点三样都通。
async function testAiJudgeConnection() {
  if (!isAiJudgeConfigured(aiJudgeConfig)) {
    throw createAiJudgeError('AI_NOT_CONFIGURED', '请先填写 API Key');
  }
  const messages = buildJudgeMessages({
    front: '测试题：1 + 1 等于多少？',
    back: '2',
    answer: '等于 2',
    history: []
  });
  const result = await requestAiJudge(messages);
  return { ok: true, rating: result.rating, reason: result.reason, model: aiJudgeConfig.model };
}

// ---- 语音作答：录音落盘 / 转写 / 回放 ----------------------------------------
// 录音文件落 notesPath/.memory_card/voice/<audioId>.<ext>，answers.json 里只存引用。
// 这样切库、备份笔记库、删卡片都能连带处理录音，answers.json 也不会因为
// base64 而膨胀几十倍（5 分钟 opus 大约 1MB，base64 之后还要再涨三分之一）。
function getVoiceRequestConfig() {
  return normalizeAsrConfig(voiceAsrConfig, aiJudgeConfig);
}

function getVoiceSettings() {
  const resolved = getVoiceRequestConfig();
  return {
    // 原样回传用户填过的字段（空串 = 继承），设置页据此显示占位提示。
    endpoint: voiceAsrConfig.endpoint,
    model: voiceAsrConfig.model,
    apiKey: voiceAsrConfig.apiKey,
    // 实际生效的值，用来在界面上写清「现在调的是哪个地址」。
    resolvedEndpoint: resolved.endpoint,
    resolvedModel: resolved.model,
    inheritsEndpoint: !voiceAsrConfig.endpoint,
    inheritsApiKey: !voiceAsrConfig.apiKey,
    configured: resolved.configured,
    maxDurationMs: ASR_MAX_DURATION_MS
  };
}

async function updateVoiceSettings(_event, input = {}) {
  voiceAsrConfig = toStoredAsrConfig({ ...voiceAsrConfig, ...(input || {}) });
  await saveConfig();
  return getVoiceSettings();
}

function toVoiceBuffer(value) {
  if (Buffer.isBuffer(value)) {
    return value;
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  if (value instanceof ArrayBuffer) {
    return Buffer.from(new Uint8Array(value));
  }
  return null;
}

// 条目的录音引用补上可播放的 file:// 地址。只给渲染层用，不落盘——
// 地址里带着笔记库的绝对路径，换盘或换机之后就失效了。
function withVoiceUrl(entry) {
  if (!entry || !entry.audio || !entry.audio.fileName) {
    return entry;
  }
  // 手机端录音只把元信息同步上来，文件在手机里、不在这台机器上。
  // 这里不检查就直接给地址，历史里会多出一个点了没反应的播放器。
  const filePath = path.join(getMemoryVoiceDirPath(), entry.audio.fileName);
  if (!fs.existsSync(filePath)) {
    return entry;
  }
  return { ...entry, audio: { ...entry.audio, url: pathToFileURL(filePath).href } };
}

// 找一段录音的元信息：先看本次刚录还没提交的，再看历史里引用过的
// （历史里的录音也允许「重新转写」，比如上次网关抽风没转出来）。
function findVoiceClip(audioId) {
  const id = String(audioId || '');
  if (!id) {
    return null;
  }
  const pending = pendingVoiceClips.get(id);
  if (pending) {
    return pending;
  }
  const entry = memoryAnswers.entries.find((item) => item.audio && item.audio.id === id);
  return entry && entry.audio ? { ...entry.audio } : null;
}

// 录音落盘。渲染层一停止录音就调这里，而不是等提交时再传：
// 先落盘，就算后面判定失败、切卡、崩了，文件也在，回头还能捡回来。
async function saveMemoryVoice(_event, input = {}) {
  await ensureMemoryCardsLoaded();
  const cardId = String(input.cardId || '');
  if (!cardId || !memoryCards.some((card) => card.id === cardId)) {
    throw new Error('记忆卡不存在');
  }
  const mimeType = normalizeVoiceMimeType(input.mimeType);
  if (!mimeType) {
    throw new Error('这个录音格式不认识，换台机器或换个浏览器再试');
  }
  const bytes = toVoiceBuffer(input.bytes);
  if (!bytes || bytes.length === 0) {
    throw new Error('录音是空的，再录一次');
  }
  if (bytes.length > ASR_MAX_BYTES) {
    throw new Error(`录音太大（上限 ${Math.round(ASR_MAX_BYTES / 1024 / 1024)}MB）`);
  }
  const rawDuration = Number(input.durationMs);
  const durationMs = Number.isFinite(rawDuration)
    ? Math.min(Math.max(Math.round(rawDuration), 0), ASR_MAX_DURATION_MS)
    : 0;

  const id = randomUUID();
  const fileName = `${id}.${getVoiceExtension(mimeType)}`;
  const dir = getMemoryVoiceDirPath();
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, fileName);
  if (!isPathInside(dir, filePath)) {
    throw new Error('录音路径不合法');
  }
  await atomicWriteFile(filePath, bytes);

  const clip = { id, fileName, mimeType, durationMs, size: bytes.length };
  pendingVoiceClips.set(id, clip);
  return { ...clip, url: pathToFileURL(filePath).href };
}

// 转写与「测试语音识别」共用一段请求。
// 移动云的语音识别挂在 chat/completions 上：请求体是一个普通 chat 请求，
// content 里放一个 { type: 'audio', audio: 'data:audio/webm;base64,...' } 的 part，
// 回复的 choices[0].message.content 就是转写文字（不是 OpenAI 的 /audio/transcriptions）。
// 不额外塞 language / prompt 之类的字段：少一个变量少一次被网关当成「多模态对话」的机会。
// 成功与否交给 resolveTranscribeResult 判（纯函数，已经有单测）。
async function requestTranscript(config, file, options = {}) {
  const payload = buildTranscribePayload(config, {
    base64: toBase64(file.bytes),
    mimeType: file.mimeType
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), aiJudgeConfig.timeoutMs);
  try {
    const response = await electronNet.fetch(config.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const raw = await response.text();
    const result = resolveTranscribeResult(response.status, raw, options);
    if (!result.ok) {
      throw createAiJudgeError(result.code, result.message);
    }
    return { status: response.status, text: result.text };
  } catch (error) {
    if (error.code && (String(error.code).startsWith('ASR_') || String(error.code).startsWith('AI_'))) {
      throw error;
    }
    throw createAiJudgeError('ASR_REQUEST_FAILED', `语音识别接口不通：${describeJudgeFailure(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeMemoryVoice(_event, input = {}) {
  const id = String(input.id || input.audioId || '');
  if (!id) {
    throw new Error('缺少录音 id');
  }
  await ensureMemoryAnswersLoaded();
  const clip = findVoiceClip(id);
  if (!clip) {
    throw new Error('这段录音找不到了，重新录一遍吧');
  }
  const config = getVoiceRequestConfig();
  if (!config.configured) {
    throw createAiJudgeError('AI_NOT_CONFIGURED', '还没有配置语音识别（需要接口地址和 Key）');
  }
  const filePath = path.join(getMemoryVoiceDirPath(), clip.fileName);
  const bytes = await fs.readFile(filePath);
  const { text } = await requestTranscript(config, {
    bytes,
    fileName: clip.fileName,
    mimeType: clip.mimeType
  });
  return { id, text };
}

async function deleteMemoryVoice(_event, input = {}) {
  const id = String(input.id || input.audioId || '');
  if (!id) {
    throw new Error('缺少录音 id');
  }
  await ensureMemoryAnswersLoaded();
  const used = memoryAnswers.entries.some((entry) => entry.audio && entry.audio.id === id);
  if (used) {
    throw new Error('这段录音已经跟着一次作答存进历史了，要删请删那条记录');
  }
  const clip = pendingVoiceClips.get(id);
  if (clip) {
    const dir = getMemoryVoiceDirPath();
    const filePath = path.join(dir, clip.fileName);
    if (isPathInside(dir, filePath)) {
      await fs.rm(filePath, { force: true });
    }
    pendingVoiceClips.delete(id);
    return { removed: true };
  }
  return { removed: false };
}

// 「测试语音识别」：发一段 0.4 秒的探测音，只确认地址 / Key / 模型能不能通到网关。
// 探测音没有语义，转出空文本是正常的——所以这里把「通道通」和「转出文字」分开报。
async function testAsrConnection() {
  const config = getVoiceRequestConfig();
  if (!config.configured) {
    throw createAiJudgeError('AI_NOT_CONFIGURED', '请先填写接口地址和 Key');
  }
  const result = await requestTranscript(
    config,
    { bytes: buildProbeWav(), fileName: 'probe.wav', mimeType: 'audio/wav' },
    { allowEmpty: true }
  );
  return {
    ok: true,
    status: result.status,
    model: config.model,
    endpoint: config.endpoint,
    text: result.text
  };
}

// 清理没人引用的录音文件：删条目、裁掉旧记录、删卡片、崩溃留下的半截文件都会成为孤儿。
// 只认 answers.json 里的引用 + 还没提交的新录音，别的一律删。
async function pruneOrphanVoiceFiles() {
  const dir = getMemoryVoiceDirPath();
  const keep = new Set();
  for (const entry of memoryAnswers.entries) {
    if (entry.audio && entry.audio.fileName) {
      keep.add(entry.audio.fileName);
    }
  }
  for (const clip of pendingVoiceClips.values()) {
    keep.add(clip.fileName);
  }
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch (error) {
    // 还没有人录过音：目录不存在是正常状态
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (keep.has(name)) {
      continue;
    }
    const filePath = path.join(dir, name);
    if (!isPathInside(dir, filePath)) {
      continue;
    }
    try {
      await fs.rm(filePath, { force: true });
      removed += 1;
    } catch (error) {
      console.error('清理录音失败:', name, error);
    }
  }
  return removed;
}

// 密码保护目录的内容不进提醒正文：即使本次会话已解锁，通知里也不能出现标题或文件名。
// 提醒照常触发，只报数量，用户解锁后自己看。
function isProtectedContent(folderId) {
  return Boolean(getLockedFolderForFolderId(folderId, new Set(), true));
}

function getAppSettings() {
  return {
    sidebarOrder,
    reviewDayOrder,
    dayReminders: listDayReminders()
  };
}

function getFolderNameById(folderId) {
  if (!folderId) {
    return '全部笔记';
  }

  return folders.find((folder) => folder.id === folderId)?.name || '未命名文件夹';
}

function getFolderBreadcrumb(folderId) {
  const folder = folders.find((item) => item.id === folderId);
  return folder ? getFolderPathParts(folder).join(' / ') : '全部笔记';
}

function createMobileExportSnapshot() {
  return mobileExport.createMobileExportSnapshot();
}

function convertNoteImages(content, noteSourcePath) {
  return mobileExport.convertNoteImages(content, noteSourcePath);
}

async function exportMobilePackage() {
  const lockedFolder = folders.find((folder) => isFolderProtected(folder) && !unlockedFolderIds.has(folder.id));
  if (lockedFolder) {
    throw new Error(`请先在文件列表中解锁密码保护目录「${lockedFolder.name}」，再导出手机离线包`);
  }
  const datePart = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出手机离线包',
    defaultPath: `Notice-Note-${datePart}.${MOBILE_EXPORT_EXTENSION}`,
    filters: [
      { name: 'Notice Note 手机离线包', extensions: [MOBILE_EXPORT_EXTENSION] }
    ]
  });
  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  const snapshot = await createMobileExportSnapshot();
  const assetFiles = [];
  for (const asset of snapshot.assets) {
    const filePath = path.resolve(getNotesPath(), asset.source);
    if (!isPathInside(path.resolve(getNotesPath()), filePath)) {
      continue;
    }
    try {
      const stats = await fs.stat(filePath);
      if (stats.isFile()) {
        assetFiles.push({ filePath, asset: { ...asset, size: stats.size } });
      }
    } catch {
      // 导出时忽略已经被移动或删除的附件
    }
  }
  snapshot.assets = assetFiles.map((item) => item.asset);

  const manifestBuffer = Buffer.from(JSON.stringify({
    format: 'notice-note-mobile',
    formatVersion: MOBILE_PACKAGE_VERSION,
    snapshot
  }), 'utf8');
  const header = Buffer.alloc(MOBILE_PACKAGE_MAGIC.length + 8);
  MOBILE_PACKAGE_MAGIC.copy(header, 0);
  header.writeUInt32LE(MOBILE_PACKAGE_VERSION, MOBILE_PACKAGE_MAGIC.length);
  header.writeUInt32LE(manifestBuffer.length, MOBILE_PACKAGE_MAGIC.length + 4);

  const tempPath = path.join(
    path.dirname(result.filePath),
    `.${path.basename(result.filePath)}.${randomUUID()}.tmp`
  );
  const output = createWriteStream(tempPath, { flags: 'wx' });
  let packageSize = header.length + manifestBuffer.length;
  try {
    await writeStreamChunk(output, header);
    await writeStreamChunk(output, manifestBuffer);
    for (const { filePath, asset } of assetFiles) {
      let writtenSize = 0;
      for await (const chunk of createReadStream(filePath)) {
        await writeStreamChunk(output, chunk);
        writtenSize += chunk.length;
      }
      if (writtenSize !== asset.size) {
        throw new Error(`导出期间文件发生变化：${asset.source}`);
      }
      packageSize += writtenSize;
    }
    output.end();
    await finished(output);
    await fs.copyFile(tempPath, result.filePath);
  } finally {
    if (!output.closed) {
      output.destroy();
    }
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
  return {
    canceled: false,
    filePath: result.filePath,
    noteCount: snapshot.notes.length,
    resourceCount: snapshot.resources.length,
    assetCount: assetFiles.length,
    size: packageSize
  };
}

// ---- 局域网同步 ----------------------------------------------------------
// 手机在同一 WiFi 下直连本机拉数据。HTTP 传输层在 lib/sync-server.js，
// 领域逻辑（配对码生命周期 / 令牌 / 清单 / 附件白名单 / 回传合并）在 lib/sync-domain.js。
// 这里只做接线：把应用状态以 getter/setter 传进去，并把变更广播给界面。
syncDomain = createSyncDomain({
  saveConfig,
  emitChanged: () => sendSyncChanged(),
  ensureMemoryCardsLoaded,
  ensureMemoryAnswersLoaded,
  getExportSnapshot: createMobileExportSnapshot,
  getNotes: () => notes,
  getResourceFiles: () => resourceFiles,
  getNoteFileMap: () => noteFileMap,
  getReviewDayKeyForNote: getNoteReviewDayKey,
  getReviewDayKeyForResource: getResourceReviewDayKey,
  getVisibleNotes,
  convertNoteImages,
  getMemoryCards: () => memoryCards,
  setMemoryCards: (cards) => {
    memoryCards = cards;
  },
  getMemorySettings: () => memorySettings,
  getDayReminders: () => dayReminders,
  getMemoryAnswers: () => memoryAnswers,
  setMemoryAnswers: (log) => {
    memoryAnswers = log;
  },
  saveMemoryCards,
  saveMemoryAnswers,
  emitMemoryChanged: sendMemoryChanged,
  getNotesPath,
  getAppDataPath,
  isInternalDirectory
});

function sendSyncChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sync:changed', syncDomain.getStatus());
  }
}

function getSyncStatus() {
  return syncDomain.getStatus();
}

// 以下包装函数供 IPC 注册与启动流程调用；实现全部在 lib/sync-domain.js。
async function startSyncServer() {
  return syncDomain.start();
}

async function stopSyncServer() {
  return syncDomain.stop();
}

async function setSyncEnabled(enabled) {
  return syncDomain.setEnabled(enabled);
}

async function removeSyncDevice(token) {
  return syncDomain.removeDevice(token);
}

function createSyncPairCode() {
  return syncDomain.createPairCode();
}

function writeStreamChunk(stream, chunk) {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function assertFolderPasswordChangeAllowed(folder, currentPassword) {
  assertFolderAccessible(folder.parentId);
  if (isFolderProtected(folder)
    && !unlockedFolderIds.has(folder.id)
    && !verifyFolderPassword(folder, currentPassword)) {
    throw new Error('当前密码不正确');
  }
}

async function setFolderPassword(_event, folderId, password, currentPassword = '') {
  const folder = getFolderById(folderId);
  if (!folder) {
    throw new Error('文件夹不存在');
  }
  assertFolderPasswordChangeAllowed(folder, currentPassword);
  const normalizedPassword = String(password || '').trim();
  if (normalizedPassword.length < 1) {
    throw new Error('密码不能为空');
  }
  const previousPassword = {
    passwordSalt: folder.passwordSalt,
    passwordHash: folder.passwordHash
  };
  const { salt, hash } = hashFolderPassword(normalizedPassword);
  folder.passwordSalt = salt;
  folder.passwordHash = hash;
  try {
    await saveFolderMetadata();
  } catch (error) {
    Object.assign(folder, previousPassword);
    throw error;
  }
  unlockedFolderIds.delete(folder.id);
  sendFoldersChanged();
  sendNotesChanged();
  sendPdfFilesChanged();
  return sanitizeFolderForClient(folder);
}

async function clearFolderPassword(_event, folderId, currentPassword = '') {
  const folder = getFolderById(folderId);
  if (!folder) {
    throw new Error('文件夹不存在');
  }
  assertFolderPasswordChangeAllowed(folder, currentPassword);
  const previousPassword = {
    passwordSalt: folder.passwordSalt,
    passwordHash: folder.passwordHash
  };
  folder.passwordSalt = '';
  folder.passwordHash = '';
  try {
    await saveFolderMetadata();
  } catch (error) {
    Object.assign(folder, previousPassword);
    throw error;
  }
  unlockedFolderIds.delete(folder.id);
  sendFoldersChanged();
  sendNotesChanged();
  sendPdfFilesChanged();
  return sanitizeFolderForClient(folder);
}

async function unlockFolder(_event, folderId, password) {
  const folder = getFolderById(folderId);
  if (!folder) {
    throw new Error('文件夹不存在');
  }
  if (!isFolderProtected(folder)) {
    return sanitizeFolderForClient(folder);
  }
  if (!verifyFolderPassword(folder, password)) {
    throw new Error('密码不正确');
  }
  unlockedFolderIds.add(folder.id);
  sendFoldersChanged();
  sendNotesChanged();
  sendPdfFilesChanged();
  return sanitizeFolderForClient(folder);
}

async function lockFolder(_event, folderId) {
  if (!folderId) {
    return;
  }
  unlockedFolderIds.delete(folderId);
  sendFoldersChanged();
  sendNotesChanged();
  sendPdfFilesChanged();
}

function sortNotesByCreatedAt() {
  notes.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

// 日记目录的收敛入口：迁移旧名 + 不存在时创建。
// 启动时调用，切换存储位置后同样调用（R4：以前只在启动做，切库后「+ 新建」会失败）。
async function migrateReviewFolder() {
  const result = await ensureReviewFolder(getNotesPath(), {
    reviewFolderName: REVIEW_FOLDER_NAME,
    legacyFolderName: LEGACY_REVIEW_FOLDER_NAME
  });
  if (result.migrated) {
    console.log('已迁移日记文件夹:', LEGACY_REVIEW_FOLDER_NAME, '->', REVIEW_FOLDER_NAME);
  }
  if (result.created) {
    console.log('已创建日记文件夹:', result.reviewPath);
  }
  return result.migrated;
}

// 一次性迁移：日记文件按文件名日期预填 reviewDate（让历史文件按命名意图归天）。
// 此后新文件一律按创建时间归天，需要时可在界面手工改日记日期。
async function prefillReviewDatesFromFilename() {
  if (reviewDatePrefillDone) {
    return false;
  }
  let changed = false;
  for (const note of notes) {
    if (!note.isReviewFile || note.reviewDate) {
      continue;
    }
    const filePath = noteFileMap.get(note.id);
    if (!filePath) {
      continue;
    }
    const matched = /^(\d{4})[.\-](\d{1,2})[.\-](\d{1,2})/.exec(path.basename(filePath));
    if (!matched) {
      continue;
    }
    const dayKey = `${matched[1]}-${matched[2].padStart(2, '0')}-${matched[3].padStart(2, '0')}`;
    note.reviewDate = dayKey;
    const stats = await fs.stat(filePath).catch(() => null);
    setNoteMetadata(filePath, note, stats ? String(stats.ino) : null);
    changed = true;
  }
  reviewDatePrefillDone = true;
  if (changed) {
    await saveNoteMetadata();
  }
  await saveConfig();
  return changed;
}

async function loadFolders() {
  const notesDir = getNotesPath();
  await fs.mkdir(notesDir, { recursive: true });
  const previousFolders = folders;
  folders = [];
  await loadFolderMetadata();
  try {
    await scanFolderDirectory(notesDir, null);
    await saveFolderMetadata();
    await removeObsoleteMobileImageCache();
  } catch (error) {
    folders = previousFolders;
    throw error;
  }

  return folders;
}

async function scanFolderDirectory(dirPath, parentId) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory() || isInternalDirectory(entry.name)) {
      continue;
    }

    const folderPath = path.join(dirPath, entry.name);
    const metadataKey = getFolderMetadataKey(folderPath);
    const metaPath = path.join(folderPath, '.folder.json');
    const stats = await fs.stat(folderPath);
    const fileId = Number(stats.ino) > 0 ? String(stats.ino) : null;
    const metadataByFileId = fileId
      ? Object.values(folderMetadata).find((item) => item?.fileId === fileId)
      : null;
    let data = folderMetadata[metadataKey] || metadataByFileId || {};

    if (!folderMetadata[metadataKey]) {
      try {
        const meta = await fs.readFile(metaPath, 'utf8');
        data = JSON.parse(meta);
      } catch {
        data = {};
      }
    }

    const folder = {
      id: data.id || getStableFolderId(folderPath),
      name: entry.name,
      parentId,
      createdAt: data.createdAt || new Date().toISOString(),
      fileId,
      isReviewFolder: isReviewFolderName(entry.name),
      passwordSalt: typeof data.passwordSalt === 'string' ? data.passwordSalt : '',
      passwordHash: typeof data.passwordHash === 'string' ? data.passwordHash : ''
    };
    folders.push(folder);
    await scanFolderDirectory(folderPath, folder.id);
  }
}

// 文件夹结构变化后统一重扫资源并广播，避免渲染层短暂显示已删除目录里的幽灵文件。
async function refreshAfterFolderStructureChange() {
  await loadPdfFiles();
  sendPdfFilesChanged();
  sendNotesChanged();
}

function assertMutableFolder(folder, action) {
  if (folder.isReviewFolder) {
    throw new Error(`日记目录「${folder.name}」不能${action}，否则其中的内容会脱离日记体系`);
  }
}

async function createFolder(_event, name, parentId) {
  const folderName = sanitizeFolderName(name);
  if (isInternalFolderName(name) || isInternalFolderName(folderName)) {
    throw new Error('该名称是应用内部保留目录名，请换一个名称');
  }
  const normalizedParentId = parentId || null;
  if (normalizedParentId && !folders.some((folder) => folder.id === normalizedParentId)) {
    throw new Error('父文件夹不存在');
  }
  assertFolderAccessible(normalizedParentId);

  const parentPath = getFolderPath(normalizedParentId);
  const folderPath = path.join(parentPath, folderName);

  try {
    await fs.access(folderPath);
    throw new Error('文件夹已存在');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  await fs.mkdir(folderPath, { recursive: true });
  const stats = await fs.stat(folderPath);

  const folder = {
    id: getStableFolderId(folderPath),
    name: folderName,
    parentId: normalizedParentId,
    createdAt: new Date().toISOString(),
    fileId: Number(stats.ino) > 0 ? String(stats.ino) : null,
    passwordSalt: '',
    passwordHash: ''
  };

  folders.push(folder);
  // 手动排过顺序时，新文件夹默认放最上面，否则会落到列表末尾找不到。
  // 顺序只是显示偏好，写 config 失败不该让建目录失败。
  if (sidebarOrder.folders.length > 0) {
    sidebarOrder = { ...sidebarOrder, folders: [folder.id, ...sidebarOrder.folders] };
    await saveConfig().catch((error) => console.error('保存文件夹顺序失败:', error));
  }
  try {
    await saveFolderMetadata();
  } catch (error) {
    folders = folders.filter((item) => item !== folder);
    await fs.rmdir(folderPath).catch(() => {});
    throw error;
  }
  sendFoldersChanged();
  return sanitizeFolderForClient(folder);
}

async function renameFolder(_event, folderId, newName) {
  const folder = folders.find(f => f.id === folderId);
  if (!folder) throw new Error('文件夹不存在');
  assertFolderAccessible(folderId);
  assertMutableFolder(folder, '重命名');

  const newFolderName = sanitizeFolderName(newName);
  if (isInternalFolderName(newName) || isInternalFolderName(newFolderName)) {
    throw new Error('该名称是应用内部保留目录名，请换一个名称');
  }
  const oldPath = getFolderPath(folderId);
  const newPath = path.join(getNotesPath(), ...getFolderPathParts(folder).slice(0, -1), newFolderName);

  const previousNoteMetadata = structuredClone(noteMetadata);
  const previousResourceMetadata = structuredClone(resourceMetadata);
  const previousNoteFileMap = new Map(noteFileMap);
  await fs.rename(oldPath, newPath);
  try {
    moveNoteMetadataTree(oldPath, newPath);
    moveResourceMetadataTree(resourceMetadata, getNoteMetadataKey(oldPath), getNoteMetadataKey(newPath));
    folder.name = newFolderName;
    await Promise.all([saveNoteMetadata(), saveResourceMetadata(), saveFolderMetadata()]);
  } catch (error) {
    await fs.rename(newPath, oldPath).catch((rollbackError) => {
      console.error('回滚文件夹重命名失败:', rollbackError);
    });
    folder.name = path.basename(oldPath);
    noteMetadata = previousNoteMetadata;
    resourceMetadata = previousResourceMetadata;
    noteFileMap = previousNoteFileMap;
    await Promise.allSettled([
      saveNoteMetadata(),
      saveResourceMetadata(),
      saveFolderMetadata()
    ]);
    throw error;
  }

  sendFoldersChanged();
  await refreshAfterFolderStructureChange();
  return sanitizeFolderForClient(folder);
}

async function deleteFolder(_event, folderId) {
  const folder = folders.find(f => f.id === folderId);
  if (!folder) throw new Error('文件夹不存在');
  assertFolderAccessible(folderId);
  assertMutableFolder(folder, '删除');

  // 先把整棵子树算出来：删除父目录同样会连带删掉日记目录，必须提前拦住（R10）。
  const deletedFolderIds = new Set([folderId]);
  let foundChild = true;
  while (foundChild) {
    foundChild = false;
    for (const item of folders) {
      if (item.parentId && deletedFolderIds.has(item.parentId) && !deletedFolderIds.has(item.id)) {
        deletedFolderIds.add(item.id);
        foundChild = true;
      }
    }
  }
  if (folders.some((item) => deletedFolderIds.has(item.id) && item.isReviewFolder)) {
    throw new Error('不能删除包含日记目录的文件夹，否则其中的内容会脱离日记体系');
  }

  const folderPath = getFolderPath(folderId);
  await shell.trashItem(folderPath);
  deleteNoteMetadataTree(folderPath);
  deleteResourceMetadataTree(resourceMetadata, getNoteMetadataKey(folderPath));
  await Promise.all([saveNoteMetadata(), saveResourceMetadata()]);

  const notesToDelete = notes.filter((note) => deletedFolderIds.has(note.folderId));
  for (const note of notesToDelete) {
    noteFileMap.delete(note.id);
  }
  notes = notes.filter((note) => !deletedFolderIds.has(note.folderId));
  folders = folders.filter((item) => !deletedFolderIds.has(item.id));
  cleanupUnlockedFolders();
  await saveFolderMetadata();

  if (notes.length === 0) {
    const note = createEmptyNote();
    notes.push(note);
    await saveNote(note);
  }

  sendFoldersChanged();
  await refreshAfterFolderStructureChange();
  // 不再把内部文件夹对象（含密码哈希/盐）直接回传渲染层。
  return getVisibleFolders();
}

function getFolderPathParts(folder) {
  const parts = [];
  let current = folder;
  while (current) {
    parts.unshift(current.name);
    current = folders.find(f => f.id === current.parentId);
  }
  return parts;
}

function getStableFolderId(folderPath) {
  const relativePath = path.relative(getNotesPath(), folderPath).split(path.sep).join('/');
  return `path:${relativePath.toLocaleLowerCase('zh-CN')}`;
}

// 文件夹密码与可见性实现在 lib/folder-access.js；这里保留同名包装，调用方无感。
function getFolderById(folderId) {
  return folderAccess.getFolderById(folderId);
}

function isFolderProtected(folder) {
  return folderAccess.isFolderProtected(folder);
}

function sanitizeFolderForClient(folder, unlockedSet = unlockedFolderIds) {
  return folderAccess.sanitizeFolderForClient(folder, unlockedSet);
}

function hashFolderPassword(password, salt = randomBytes(16).toString('hex')) {
  return folderAccess.hashFolderPassword(password, salt);
}

function verifyFolderPassword(folder, password) {
  return folderAccess.verifyFolderPassword(folder, password);
}

function getLockedFolderForFolderId(folderId, unlockedSet = unlockedFolderIds, includeSelf = true) {
  return folderAccess.getLockedFolderForFolderId(folderId, unlockedSet, includeSelf);
}

function assertFolderAccessible(folderId, unlockedSet = unlockedFolderIds) {
  return folderAccess.assertFolderAccessible(folderId, unlockedSet);
}

function assertFolderTargetAccessible(folderId) {
  return folderAccess.assertFolderTargetAccessible(folderId);
}

function getVisibleFolders(unlockedSet = unlockedFolderIds) {
  return folderAccess.getVisibleFolders(unlockedSet);
}

function createClientNote(note) {
  const sourcePath = noteFileMap.get(note.id);
  return {
    ...note,
    sourceUrl: sourcePath ? pathToFileURL(sourcePath).href : null
  };
}

function getVisibleNotes(unlockedSet = unlockedFolderIds) {
  return notes
    .filter((note) => !getLockedFolderForFolderId(note.folderId, unlockedSet, true))
    .map(createClientNote);
}

function getVisibleResourceFiles(unlockedSet = unlockedFolderIds) {
  return resourceFiles.filter((file) => !getLockedFolderForFolderId(file.folderId, unlockedSet, true));
}

function getVisiblePdfFiles(unlockedSet = unlockedFolderIds) {
  return pdfFiles.filter((file) => !getLockedFolderForFolderId(file.folderId, unlockedSet, true));
}

function cleanupUnlockedFolders() {
  const validFolderIds = new Set(folders.map((folder) => folder.id));
  for (const folderId of [...unlockedFolderIds]) {
    if (!validFolderIds.has(folderId)) {
      unlockedFolderIds.delete(folderId);
    }
  }
}

function sendFoldersChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('folders:changed', getVisibleFolders());
  }
}

async function loadNotes() {
  if (noteLoadPromise) {
    return noteLoadPromise;
  }

  noteLoadPromise = performLoadNotes();
  try {
    return await noteLoadPromise;
  } finally {
    noteLoadPromise = null;
  }
}

async function performLoadNotes() {
  if (resourceLoadPromise) {
    await resourceLoadPromise;
  }

  const notesDir = getNotesPath();
  await loadNoteMetadata();

  // 检查是否有旧的 notes.json 需要迁移（默认路径和自定义路径）
  const oldJsonPaths = [
    getOldNotesJsonPath(),
    // 如果自定义路径是从 .json 转换来的，也检查原路径
    ...(notesPath ? [path.join(path.dirname(notesPath), OLD_NOTE_FILE_NAME)] : [])
  ];
  const uniqueOldPaths = [...new Set(oldJsonPaths)];

  for (const oldJsonPath of uniqueOldPaths) {
    if (await pathExists(oldJsonPath)) {
      await migrateFromJson(oldJsonPath, notesDir);
    }
  }

  // 加载文件夹
  await loadFolders();
  await loadPdfFiles();

  const previousNotes = notes;
  const previousNoteFileMap = noteFileMap;
  const storedMetadataByPath = noteMetadata;
  // 扫描结果先写进独立的容器，全部读完再一次性替换内存状态。
  // 之前是先把 notes 清空再边扫边 push，渲染层在这个窗口里刷新会看到空列表（甚至丢笔记）。
  const scanned = { notes: [], noteFileMap: new Map(), metadata: {} };
  try {
    // 递归扫描目录
    await scanDirectory(
      notesDir,
      null,
      storedMetadataByPath,
      { claimed: new Set(), byFileId: indexMetadataByFileId(storedMetadataByPath) },
      scanned
    );
    notes = scanned.notes;
    noteFileMap = scanned.noteFileMap;
    noteMetadata = scanned.metadata;
    // 元数据读写与正文读取分开：内容没变就不要每次刷新都全量写一次盘。
    // 用排序后的键做稳定比较，避免对象键顺序差异造成误判。
    const stableMetadata = (value) => JSON.stringify(
      Object.keys(value || {}).sort().map((key) => [key, value[key]])
    );
    if (stableMetadata(noteMetadata) !== stableMetadata(storedMetadataByPath)) {
      await saveNoteMetadata();
    }
  } catch (error) {
    const rootMissing = error.code === 'ENOENT' && !await pathExists(notesDir);
    if (!rootMissing) {
      dialog.showErrorBox('读取笔记失败', `无法读取笔记目录：${error.message}`);
      noteMetadata = storedMetadataByPath;
      notes = previousNotes;
      noteFileMap = previousNoteFileMap;
      return;
    }
    notes = [];
    noteFileMap = new Map();
    noteMetadata = storedMetadataByPath;
  }

  if (notes.length === 0) {
    const note = createEmptyNote();
    notes.push(note);
    await saveNote(note);
  }

  sortNotesByCreatedAt();
  cleanupUnlockedFolders();
}

// 扫描实现在 lib/library-scan.js；这里只把运行时状态接进去。
async function scanDirectory(dirPath, folderId, storedMetadataByPath, scanContext, scanned) {
  return libraryScanner.scanNotes(dirPath, folderId, storedMetadataByPath, scanContext, scanned);
}

async function scanResourceDirectory(dirPath, folderId) {
  return libraryScanner.scanResources(dirPath, folderId, {
    files: resourceFiles,
    metadata: resourceMetadata
  });
}

async function loadPdfFiles() {
  if (resourceLoadPromise) {
    return resourceLoadPromise;
  }

  resourceLoadPromise = performLoadPdfFiles();
  try {
    return await resourceLoadPromise;
  } finally {
    resourceLoadPromise = null;
  }
}

async function performLoadPdfFiles() {
  const previousResourceFiles = resourceFiles;
  const previousPdfFiles = pdfFiles;
  const previousResourceMetadata = resourceMetadata;
  resourceFiles = [];
  pdfFiles = [];

  try {
    // 每次全量重建前先读回落盘的归天日期。
    await loadResourceMetadata();
    await scanResourceDirectory(getNotesPath(), null);
    resourceFiles.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    pdfFiles = resourceFiles.filter((file) => file.kind === 'pdf');
    pdfFiles.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  } catch (error) {
    resourceFiles = previousResourceFiles;
    pdfFiles = previousPdfFiles;
    resourceMetadata = previousResourceMetadata;
    throw error;
  }
}

function sendPdfFilesChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pdfs:changed', getVisiblePdfFiles());
    mainWindow.webContents.send('files:changed', getVisibleResourceFiles());
  }
}

async function previewResourceFile(fileId) {
  const file = resourceFiles.find((item) => item.id === fileId);
  if (!file || !file.canOpen) {
    throw new Error('该文件类型不支持预览');
  }
  assertFolderAccessible(file.folderId);

  if (file.kind === 'image') {
    return { kind: 'image', fileUrl: file.fileUrl };
  }
  if (file.kind === 'word') {
    if (file.extension === '.doc') {
      try {
        const extractor = new WordExtractor();
        const extracted = await extractor.extract(file.path);
        const text = extracted.getBody() || '';
        const paragraphs = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => `<p class="word-document-paragraph">${escapeHtml(line)}</p>`)
          .join('');
        return { kind: 'word', html: paragraphs || '<p class="word-document-paragraph">文档内容为空</p>' };
      } catch (docErr) {
        console.error('word-extractor 解析 .doc 失败，尝试 fallback', docErr);
      }
    }

    try {
      const result = await mammoth.convertToHtml({ path: file.path }, {
        styleMap: [
          "p[style-name='Title'] => h1.word-document-title:fresh",
          "p[style-name='Subtitle'] => p.word-document-subtitle:fresh",
          "p[style-name='Heading 1'] => h1:fresh",
          "p[style-name='Heading 2'] => h2:fresh",
          "p[style-name='Heading 3'] => h3:fresh",
          "p[style-name='Heading 4'] => h4:fresh",
          "p[style-name='Heading 5'] => h5:fresh",
          "p[style-name='Heading 6'] => h6:fresh",
          "p[style-name='heading 1'] => h1:fresh",
          "p[style-name='heading 2'] => h2:fresh",
          "p[style-name='heading 3'] => h3:fresh",
          "p[style-name='heading 4'] => h4:fresh",
          "p[style-name='heading 5'] => h5:fresh",
          "p[style-name='heading 6'] => h6:fresh",
          "p[style-name='toc 1'] => p.word-toc.word-toc-1:fresh",
          "p[style-name='toc 2'] => p.word-toc.word-toc-2:fresh",
          "p[style-name='toc 3'] => p.word-toc.word-toc-3:fresh"
        ]
      });
      return { kind: 'word', html: result.value || '' };
    } catch (docxErr) {
      try {
        const extractor = new WordExtractor();
        const extracted = await extractor.extract(file.path);
        const text = extracted.getBody() || '';
        const paragraphs = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => `<p class="word-document-paragraph">${escapeHtml(line)}</p>`)
          .join('');
        return { kind: 'word', html: paragraphs || '<p class="word-document-paragraph">文档内容为空</p>' };
      } catch (fallbackErr) {
        throw new Error('无法读取 Word 文档内容: ' + docxErr.message);
      }
    }
  }
  if (file.kind === 'spreadsheet') {
    // 解析在主进程跑，大工作簿会长时间独占事件循环。
    // 这里不做 worker（asar 打包下 worker 脚本路径需要额外解包，风险高），
    // 改成：文件大小上限 + 每 100 行/每个 sheet 让出一次事件循环，
    // 保证窗口拖动、通知、IPC 在解析期间仍能响应。
    const MAX_SPREADSHEET_PREVIEW_BYTES = 20 * 1024 * 1024;
    const fileStats = await fs.stat(file.path).catch(() => null);
    if (fileStats && fileStats.size > MAX_SPREADSHEET_PREVIEW_BYTES) {
      throw new Error('这个工作簿超过 20MB，应用内预览会拖慢整个应用，请用「外部打开」查看');
    }
    const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file.path);
    await yieldToEventLoop();
    const sheets = [];
    for (const worksheet of workbook.worksheets.slice(0, 20)) {
      const rowCount = Math.min(worksheet.rowCount, 500);
      const columnCount = Math.min(worksheet.columnCount, 50);
      const mergeMap = getSpreadsheetMergeMap(worksheet, rowCount, columnCount);
      const columns = [];
      for (let columnNumber = 1; columnNumber <= columnCount; columnNumber++) {
        const width = Number(worksheet.getColumn(columnNumber).width) || 10;
        columns.push({ width: Math.min(600, Math.max(42, Math.round(width * 7 + 12))) });
      }
      const rows = [];
      for (let rowNumber = 1; rowNumber <= rowCount; rowNumber++) {
        const cells = [];
        for (let columnNumber = 1; columnNumber <= columnCount; columnNumber++) {
          const merge = mergeMap.get(`${rowNumber}:${columnNumber}`);
          if (merge?.skip) {
            cells.push({ skip: true });
            continue;
          }
          cells.push({
            ...serializeSpreadsheetCell(worksheet.getCell(rowNumber, columnNumber)),
            rowSpan: merge?.rowSpan || 1,
            columnSpan: merge?.columnSpan || 1
          });
        }
        const height = Number(worksheet.getRow(rowNumber).height);
        rows.push({
          height: Number.isFinite(height) ? Math.round(height * 4 / 3) : null,
          cells
        });
        if (rowNumber % 100 === 0) {
          await yieldToEventLoop();
        }
      }
      sheets.push({
        name: worksheet.name,
        columns,
        rows,
        truncated: worksheet.rowCount > rowCount || worksheet.columnCount > columnCount
      });
      await yieldToEventLoop();
    }
    return { kind: 'spreadsheet', sheets };
  }
  throw new Error('该文件类型不支持预览');
}

function resolveLibraryEntryPath(entry) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }

  if (entry.type === 'note') {
    return noteFileMap.get(entry.id) || null;
  }

  if (entry.type === 'file') {
    return resourceFiles.find((item) => item.id === entry.id)?.path || null;
  }

  if (entry.type === 'folder') {
    const folder = folders.find((item) => item.id === entry.id);
    return folder ? getFolderPath(folder.id) : null;
  }

  // 兼容旧调用方传 { path }（Word/Excel 预览页曾用它）。
  // 只允许笔记目录内的路径，避免借 IPC 打开任意文件。
  if (typeof entry.path === 'string' && entry.path) {
    const resolved = path.resolve(entry.path);
    if (isPathInside(path.resolve(getNotesPath()), resolved)) {
      return resolved;
    }
  }

  return null;
}

async function deleteResourceFile(_event, fileId) {
  const file = resourceFiles.find((item) => item.id === fileId);
  if (!file) {
    throw new Error('文件不存在');
  }
  assertFolderAccessible(file.folderId);

  await shell.trashItem(file.path);
  deleteResourceMetadata(file.path);
  await saveResourceMetadata();
  await loadPdfFiles();
  sendPdfFilesChanged();
  return resourceFiles;
}

async function moveResourceFile(_event, fileId, targetFolderId) {
  const file = resourceFiles.find((item) => item.id === fileId);
  if (!file) {
    throw new Error('文件不存在');
  }
  assertFolderAccessible(file.folderId);

  const normalizedTargetFolderId = targetFolderId || null;
  assertFolderTargetAccessible(normalizedTargetFolderId);
  if ((file.folderId || null) === normalizedTargetFolderId) {
    return resourceFiles;
  }

  const targetDir = getFolderPath(normalizedTargetFolderId);
  await fs.mkdir(targetDir, { recursive: true });
  const extension = path.extname(file.name);
  const baseName = path.basename(file.name, extension);
  const targetPath = await getUniqueFilePath(targetDir, baseName, extension);
  const previousResourceMetadata = structuredClone(resourceMetadata);
  await fs.rename(file.path, targetPath);
  // 归天日期按相对路径索引，移动后必须跟着换 key，否则设置会丢。
  try {
    if (moveResourceMetadataTree(resourceMetadata, getNoteMetadataKey(file.path), getNoteMetadataKey(targetPath))) {
      await saveResourceMetadata();
    }
  } catch (error) {
    await fs.rename(targetPath, file.path).catch((rollbackError) => {
      console.error('回滚移动资源文件失败:', rollbackError);
    });
    // R8：文件回滚了，内存里的元数据也必须回滚，否则旧 key 丢失、新 key 残留，
    // 后续任意一次资源保存都会把这份半套状态写进磁盘。
    resourceMetadata = previousResourceMetadata;
    await saveResourceMetadata().catch((rollbackError) => {
      console.error('回滚资源元数据失败:', rollbackError);
    });
    throw error;
  }
  await loadPdfFiles();
  sendPdfFilesChanged();
  return resourceFiles;
}

// 侧边栏三组（目录 / 笔记 / 资源文件）各自的「当前完整顺序」。
// 手动顺序数组只决定同组内的先后；目录整体在前、笔记次之、资源文件最后的分组不变。
function getSidebarOrderBase(kind) {
  if (kind === 'folders') {
    return folders.map((folder) => folder.id);
  }
  if (kind === 'notes') {
    const sorted = [...notes].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return sorted.map((note) => note.id);
  }
  return resourceFiles.map((file) => file.id);
}

// 把某一条拖到另一条的前/后：以「当前完整顺序」为基准移动后整体固化，
// 这样界面看到的顺序会和落盘的一致，不会出现「拖了一步、刷新跳回去」。
async function reorderSidebar(_event, kind, dragId, targetId, position) {
  if (!['folders', 'notes', 'files'].includes(kind)) {
    throw new Error('未知的排序分组');
  }
  if (!['before', 'after'].includes(position)) {
    throw new Error('未知的排序位置');
  }
  if (typeof dragId !== 'string' || typeof targetId !== 'string') {
    throw new Error('条目 id 无效');
  }
  if (dragId === targetId) {
    return { sidebarOrder };
  }
  const base = getSidebarOrderBase(kind);
  if (!base.includes(dragId) || !base.includes(targetId)) {
    throw new Error('条目不在当前列表里');
  }
  const merged = mergeSidebarOrder(base, sidebarOrder[kind]);
  const next = moveSidebarEntry(merged, dragId, targetId, position);
  if (!next) {
    throw new Error('移动无效');
  }
  sidebarOrder = { ...sidebarOrder, [kind]: next };
  await saveConfig();
  return { sidebarOrder };
}

// 日记面板某一天的默认顺序：笔记（最近修改在前）+ 资源文件，与渲染层一致。
// 口径必须和面板看到的一致（用可见性过滤，而不是「回顾池」那套排除密码目录的规则），
// 否则解锁后的受保护目录里的文件能看见却拖不动。
function getReviewDayOrderBase(dayKey) {
  const visible = (folderId) => !getLockedFolderForFolderId(folderId, unlockedFolderIds, true);
  const dayNotes = notes.filter((note) => (
    note.isReviewFile && visible(note.folderId) && getNoteReviewDayKey(note) === dayKey
  ));
  const dayFiles = resourceFiles.filter((file) => (
    file.isReviewFile && visible(file.folderId) && getResourceReviewDayKey(file) === dayKey
  ));
  return buildDefaultReviewDayOrder(dayNotes, dayFiles);
}

// 日记面板里把当天某个文件拖到另一个文件的前/后。
// 与侧边栏排序同一套做法：以「当前完整顺序」为基准移动后整体固化，
// 保证界面看到的顺序和落盘的一致。
async function reorderReviewDayFile(_event, dayKey, dragKey, targetKey, position) {
  if (!isValidReviewDate(dayKey)) {
    throw new Error('日期无效');
  }
  if (!['before', 'after'].includes(position)) {
    throw new Error('未知的排序位置');
  }
  if (typeof dragKey !== 'string' || typeof targetKey !== 'string') {
    throw new Error('条目 id 无效');
  }
  if (dragKey === targetKey) {
    return { reviewDayOrder };
  }
  const base = getReviewDayOrderBase(dayKey);
  if (!base.includes(dragKey) || !base.includes(targetKey)) {
    throw new Error('条目不在当前列表里');
  }
  const merged = mergeSidebarOrder(base, reviewDayOrder[dayKey] || []);
  const next = moveSidebarEntry(merged, dragKey, targetKey, position);
  if (!next) {
    throw new Error('移动无效');
  }
  reviewDayOrder = { ...reviewDayOrder, [dayKey]: next };
  await saveConfig();
  return { reviewDayOrder };
}

// 归天改动的保存与回滚：笔记写 metadata.json，资源写 resource-metadata.json。
// 任何一步写盘失败都要把内存状态与两份元数据一起复原，不能留「界面变了、磁盘没变」。
function captureReviewState() {
  return {
    notes: notes.map((note) => ({ note, reviewDate: note.reviewDate })),
    files: resourceFiles.map((file) => ({ file, reviewDate: file.reviewDate })),
    noteMetadata: structuredClone(noteMetadata),
    resourceMetadata: structuredClone(resourceMetadata)
  };
}

async function restoreReviewState(snapshot, error) {
  for (const item of snapshot.notes) {
    item.note.reviewDate = item.reviewDate;
  }
  for (const item of snapshot.files) {
    item.file.reviewDate = item.reviewDate;
  }
  noteMetadata = snapshot.noteMetadata;
  resourceMetadata = snapshot.resourceMetadata;
  await Promise.allSettled([saveNoteMetadata(), saveResourceMetadata()]);
  throw new Error(`保存日记设置失败，已回滚：${error.message}`, { cause: error });
}

async function persistReviewMetadata(entry, target, filePath) {
  if (entry.type === 'note') {
    const stats = await fs.stat(filePath).catch(() => null);
    setNoteMetadata(filePath, target, stats ? String(stats.ino) : null);
    await saveNoteMetadata();
  } else {
    setResourceMetadata(filePath, target);
    await saveResourceMetadata();
  }
}

// 设置文件的日记日期（归天）；传 null 恢复为按创建时间归天
async function setReviewDate(_event, entry, reviewDate) {
  if (!entry || !['note', 'file'].includes(entry.type)) {
    throw new Error('只能设置笔记的日记日期');
  }
  if (reviewDate !== null && !isValidReviewDate(reviewDate)) {
    throw new Error('日记日期格式无效');
  }

  let target;
  let filePath;
  if (entry.type === 'note') {
    target = notes.find((item) => item.id === entry.id);
    filePath = target ? noteFileMap.get(target.id) : null;
  } else {
    target = resourceFiles.find((item) => item.id === entry.id);
    filePath = target?.path || null;
  }
  if (!target || !filePath) {
    throw new Error('文件不存在');
  }
  assertFolderAccessible(target.folderId);

  const nextDate = reviewDate || null;
  if (target.reviewDate === nextDate) {
    return { reviewDate: nextDate };
  }
  const snapshot = captureReviewState();
  target.reviewDate = nextDate;
  try {
    await persistReviewMetadata(entry, target, filePath);
  } catch (error) {
    await restoreReviewState(snapshot, error);
  }
  sendNotesChanged();
  sendPdfFilesChanged();
  return { reviewDate: nextDate };
}

async function copyLibraryEntryPath(_event, entry) {
  if (entry?.type === 'note') {
    assertFolderAccessible(notes.find((item) => item.id === entry.id)?.folderId || null);
  } else if (entry?.type === 'file') {
    assertFolderAccessible(resourceFiles.find((item) => item.id === entry.id)?.folderId || null);
  } else if (entry?.type === 'folder') {
    assertFolderAccessible(entry.id);
  }
  const targetPath = resolveLibraryEntryPath(entry);
  if (!targetPath) {
    throw new Error('路径不存在');
  }

  clipboard.writeText(targetPath);
  return targetPath;
}

async function showLibraryEntryInFolder(_event, entry) {
  if (entry?.type === 'note') {
    assertFolderAccessible(notes.find((item) => item.id === entry.id)?.folderId || null);
  } else if (entry?.type === 'file') {
    assertFolderAccessible(resourceFiles.find((item) => item.id === entry.id)?.folderId || null);
  } else if (entry?.type === 'folder') {
    assertFolderAccessible(entry.id);
  }
  const targetPath = resolveLibraryEntryPath(entry);
  if (!targetPath) {
    throw new Error('路径不存在');
  }

  if (entry.type === 'folder') {
    const result = await shell.openPath(targetPath);
    if (result) {
      throw new Error(result);
    }
    return targetPath;
  }

  shell.showItemInFolder(targetPath);
  return targetPath;
}

async function openLibraryEntry(_event, entry) {
  if (entry?.type === 'note') {
    assertFolderAccessible(notes.find((item) => item.id === entry.id)?.folderId || null);
  } else if (entry?.type === 'file') {
    assertFolderAccessible(resourceFiles.find((item) => item.id === entry.id)?.folderId || null);
  }
  const targetPath = resolveLibraryEntryPath(entry);
  if (!targetPath || entry?.type === 'folder') {
    throw new Error('文件不存在');
  }

  const result = await shell.openPath(targetPath);
  if (result) {
    throw new Error(result);
  }
  return targetPath;
}

async function openExternalUrl(_event, value) {
  const url = new URL(String(value || ''));
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('仅支持打开 HTTP 或 HTTPS 链接');
  }
  await shell.openExternal(url.href);
  return true;
}

const pendingNoteReloadPaths = new Set();
let forceFullNoteReload = false;
let folderReloadTimer = null;

function schedulePdfReload(changedRelativePath = null) {
  clearTimeout(pdfReloadTimer);
  pdfReloadTimer = setTimeout(() => {
    const pendingNoteLoad = noteLoadPromise || Promise.resolve();
    pendingNoteLoad
      .then(() => loadPdfFiles())
      .then(async () => {
        sendPdfFilesChanged();
        sendNotesChanged();
      })
      .catch((error) => console.error('同步 PDF 列表失败:', error));
  }, 300);
}

// 文件夹元数据（.folder.json）变化只影响文件夹列表，不必重读所有笔记正文。
function scheduleFolderReload() {
  clearTimeout(folderReloadTimer);
  folderReloadTimer = setTimeout(() => {
    loadFolders()
      .then(() => {
        sendFoldersChanged();
        sendNotesChanged();
      })
      .catch((error) => console.error('同步文件夹列表失败:', error));
  }, 300);
}

// 单个已存在的笔记在外部被改动时，只重读这一篇，避免整库正文重扫 + 元数据全量写盘。
// 新增/删除/重命名/多文件变化仍走全量 loadNotes()，由文件身份（inode）逻辑处理。
async function reloadExternalNoteContent(relativePath) {
  const fullPath = path.join(getNotesPath(), relativePath);
  const existing = notes.find((note) => noteFileMap.get(note.id) === fullPath);
  if (!existing || !await pathExists(fullPath)) {
    return false;
  }
  const raw = await fs.readFile(fullPath, 'utf8');
  const stats = await fs.stat(fullPath);
  const extension = path.extname(fullPath).toLowerCase();
  const parsed = extension === '.md' ? matter(raw) : { data: {}, content: raw };
  const isLegacyNote = extension === '.md' && Boolean(parsed.data.id
    && parsed.data.title && parsed.data.createdAt && parsed.data.updatedAt
    && Array.isArray(parsed.data.reminders));
  const content = isLegacyNote ? parsed.content : raw;
  const mtime = stats.mtime.toISOString();
  if (existing.content === content && existing.updatedAt >= mtime) {
    return true;
  }
  existing.content = content;
  existing.updatedAt = mtime;
  setNoteMetadata(fullPath, existing, Number(stats.ino) > 0 ? String(stats.ino) : null);
  await saveNoteMetadata();
  return true;
}

function broadcastNoteReload() {
  scheduleReminderCheck();
  sendNotesChanged();
  sendFoldersChanged();
  sendPdfFilesChanged();
}

function scheduleNoteReload(changedRelativePath = undefined) {
  if (changedRelativePath) {
    pendingNoteReloadPaths.add(changedRelativePath);
  }
  if (changedRelativePath === null) {
    // 目录级变化（新建/删除/移动）无法用单文件增量推断，必须全量重扫。
    forceFullNoteReload = true;
  }
  clearTimeout(noteReloadTimer);
  noteReloadTimer = setTimeout(async () => {
    const paths = [...pendingNoteReloadPaths];
    const forceFull = forceFullNoteReload;
    pendingNoteReloadPaths.clear();
    forceFullNoteReload = false;

    if (!forceFull && paths.length === 1) {
      try {
        if (await reloadExternalNoteContent(paths[0])) {
          broadcastNoteReload();
          return;
        }
      } catch (error) {
        console.error('增量同步笔记失败，回退全量扫描:', error);
      }
    }
    loadNotes()
      .then(broadcastNoteReload)
      .catch((error) => console.error('同步 Markdown 列表失败:', error));
  }, 400);
}

function watchPdfFiles() {
  pdfWatcher?.close();
  pdfWatcher = null;

  try {
    pdfWatcher = watch(getNotesPath(), { recursive: true }, (_eventType, fileName) => {
      const relativePath = String(fileName || '').split(path.sep).join('/');
      const extension = path.extname(relativePath).toLowerCase();
      const baseName = path.basename(relativePath).toLowerCase();
      const normalizedRelativePath = relativePath.toLowerCase();
      // 记忆卡目录和 .notice-note 一样属于应用内部数据：每次评分都会写 cards.json，
      // 不跳过就会触发全量重扫笔记并广播 notes:changed，把正在看的记忆视图顶掉。
      if (
        normalizedRelativePath === APP_DATA_DIR_NAME
        || normalizedRelativePath.startsWith(`${APP_DATA_DIR_NAME}/`)
        || normalizedRelativePath === MEMORY_CARD_DIR_NAME
        || normalizedRelativePath.startsWith(`${MEMORY_CARD_DIR_NAME}/`)
      ) {
        return;
      }
      if (
        baseName.startsWith('.')
        && (baseName.endsWith('.tmp') || baseName.endsWith('.rollback'))
      ) {
        return;
      }
      // 按变更路径分流：资源变化只重扫资源，笔记变化才全量重读正文。
      // 收集路径到 pendingNoteReloadPaths，debounce 后一次处理，避免一次操作触发多次 loadNotes。
      if (extension === '.pdf') {
        schedulePdfReload(relativePath);
      } else if (['.md', '.txt', '.json'].includes(extension)
        && path.basename(relativePath) !== '.folder.json') {
        const key = relativePath.toLowerCase();
        if (internalNoteWrites.has(key)) {
          const fullPath = path.join(getNotesPath(), relativePath);
          isExpectedInternalNoteWrite(fullPath, key)
            .then((isInternal) => {
              if (!isInternal) {
                scheduleNoteReload(relativePath);
              }
            })
            .catch(() => scheduleNoteReload(relativePath));
          return;
        }
        scheduleNoteReload(relativePath);
      } else if (!extension && relativePath) {
        scheduleNoteReload(null);
        schedulePdfReload(relativePath);
      } else if (path.basename(relativePath) === '.folder.json') {
        // 文件夹元数据（密码/结构）变化只需刷新文件夹列表，不必重读所有笔记正文。
        scheduleFolderReload();
      } else {
        schedulePdfReload(relativePath);
      }
    });
    pdfWatcher.on('error', (error) => console.error('监听资料库文件失败:', error));
  } catch (error) {
    console.error('启动资料库文件监听失败:', error);
  }
}

async function migrateFromJson(jsonPath, notesDir) {
  const raw = await fs.readFile(jsonPath, 'utf8');
  const parsed = JSON.parse(raw);
  const isLegacyNotes = Array.isArray(parsed)
    && parsed.length > 0
    && parsed.every((item) => item
      && typeof item === 'object'
      && !Array.isArray(item)
      && typeof item.id === 'string'
      && typeof item.title === 'string'
      && typeof item.content === 'string'
      && (item.reminders === undefined || Array.isArray(item.reminders))
      && (item.createdAt === undefined || typeof item.createdAt === 'string')
      && (item.updatedAt === undefined || typeof item.updatedAt === 'string'));
  if (!isLegacyNotes) {
    return;
  }

  await fs.mkdir(notesDir, { recursive: true });
  const backupPath = await getUniqueFilePath(
    path.dirname(jsonPath),
    path.basename(jsonPath),
    '.bak'
  );
  const previousMetadata = noteMetadata;
  noteMetadata = { ...noteMetadata };
  const generatedPaths = [];
  try {
    for (const noteData of parsed) {
      const normalizedNote = normalizeLoadedNote(noteData);
      const baseName = sanitizeNoteFilename(normalizedNote.title);
      const filePath = await getUniqueFilePath(notesDir, baseName);
      markInternalNoteWrite(filePath, normalizedNote.content || '');
      await atomicWriteFile(filePath, normalizedNote.content || '', { encoding: 'utf8' });
      generatedPaths.push(filePath);
      setNoteMetadata(filePath, normalizedNote);
    }
    await saveNoteMetadata();
    // 所有新文件和元数据都落盘后才移动旧库，保证迁移可重试。
    await fs.rename(jsonPath, backupPath);
  } catch (error) {
    for (const generatedPath of generatedPaths) {
      await fs.rm(generatedPath, { force: true }).catch(() => {});
    }
    noteMetadata = previousMetadata;
    await saveNoteMetadata().catch((restoreError) => {
      console.error('恢复迁移前元数据失败:', restoreError);
    });
    throw error;
  }
}

async function saveNote(note) {
  const targetDir = getFolderPath(note.folderId);
  await fs.mkdir(targetDir, { recursive: true });

  let filePath = noteFileMap.get(note.id);
  if (!filePath) {
    const baseName = sanitizeNoteFilename(note.title);
    filePath = await getUniqueFilePath(targetDir, baseName, getNoteFileExtension(note.fileType));
  }

  markInternalNoteWrite(filePath, note.content || '');
  await atomicWriteFile(filePath, note.content || '', { encoding: 'utf8' });
  noteFileMap.set(note.id, filePath);
  const stats = await fs.stat(filePath);
  setNoteMetadata(filePath, note, Number(stats.ino) > 0 ? String(stats.ino) : null);
  await saveNoteMetadata();
}

function getStorageInfo() {
  const notesPath = getNotesPath();
  return {
    notesPath,
    notesUrl: pathToFileURL(`${path.resolve(notesPath)}${path.sep}`).href,
    defaultNotesPath: getDefaultNotesPath(),
    isDefault: notesPath === getDefaultNotesPath(),
    format: 'markdown'
  };
}

function sendStorageChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('storage:changed', getStorageInfo());
  }
}

function sendReminderFired(payload) {
  // 提醒到达时不再主动拉起窗口，仅投递到应用内通知面板（系统通知在 fireDueReminders 中单独发出）。
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.webContents.send('reminder:fired', payload);
}

// 点击系统通知 / 通知中心条目后，把日记面板定位到这一套内容所属的那一天
function sendDayReminderOpen(dayKey) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('day-reminder:open', dayKey);
  }
}

// 天级提醒有变动时同步给渲染层（日记面板 chips、提醒日历都读 appSettings）
function sendDayRemindersChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('day-reminders:changed', {
      dayReminders: listDayReminders()
    });
  }
}

function sendNotesChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('notes:changed', getVisibleNotes());
  }
}

// 切换笔记库会整组换掉记忆卡，渲染层需要一份新快照，否则界面还停在旧库的卡片上。
function sendMemoryChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('memory:changed', getMemoryCardSnapshot());
  }
}

async function upsertNote(_event, input) {
  const note = normalizeNote(input);
  let index = notes.findIndex((item) => item.id === note.id);
  let targetNote;
  let renamedPaths = null;

  if (index < 0 && typeof input.sourceUrl === 'string') {
    try {
      const sourcePath = fileURLToPath(input.sourceUrl);
      if (isPathInside(getNotesPath(), sourcePath) && await pathExists(sourcePath)) {
        const resolvedSourcePath = path.resolve(sourcePath).toLowerCase();
        const existingEntry = [...noteFileMap].find(([, filePath]) => {
          return path.resolve(filePath).toLowerCase() === resolvedSourcePath;
        });
        if (existingEntry) {
          const [existingId] = existingEntry;
          index = notes.findIndex((item) => item.id === existingId);
          if (existingId !== note.id) {
            noteFileMap.delete(existingId);
            noteFileMap.set(note.id, sourcePath);
          }
        } else {
          noteFileMap.set(note.id, sourcePath);
        }
      }
    } catch {
      // 无法恢复原始路径时继续按笔记 ID 处理。
    }
  }

  if (index >= 0) {
    const oldNote = notes[index];
    assertFolderAccessible(oldNote.folderId);
    assertFolderTargetAccessible(note.folderId);
    targetNote = { ...oldNote, ...note };

    // 如果标题改变了或文件夹改变了，需要移动/重命名文件
    if (oldNote.title !== note.title || oldNote.folderId !== note.folderId) {
      const oldPath = noteFileMap.get(note.id);
      if (oldPath) {
        const targetDir = getFolderPath(note.folderId);
        await fs.mkdir(targetDir, { recursive: true });
        const baseName = sanitizeNoteFilename(note.title);
        const extension = getNoteFileExtension(note.fileType);
        const newPath = await getUniqueFilePath(targetDir, baseName, extension);
        await fs.rename(oldPath, newPath);
        noteFileMap.set(note.id, newPath);
        moveNoteMetadata(oldPath, newPath);
        renamedPaths = { oldPath, newPath };
      }
    }
  } else {
    if (!noteFileMap.has(note.id)) {
      throw new Error('笔记文件不存在，请刷新后重试');
    }
    assertFolderTargetAccessible(note.folderId);
    targetNote = note;
  }

  targetNote.isReviewFile = isReviewFolderId(targetNote.folderId);

  try {
    await saveNote(targetNote);
  } catch (error) {
    if (renamedPaths) {
      try {
        await fs.rename(renamedPaths.newPath, renamedPaths.oldPath);
        noteFileMap.set(note.id, renamedPaths.oldPath);
        moveNoteMetadata(renamedPaths.newPath, renamedPaths.oldPath);
      } catch (rollbackError) {
        console.error('回滚笔记重命名失败:', rollbackError);
      }
    }
    throw error;
  }

  let sidebarOrderChanged = false;
  if (index >= 0) {
    notes[index] = targetNote;
  } else {
    notes.unshift(targetNote);
    // 手动排过顺序时新笔记放最上面，避免落到列表末尾找不到。
    if (sidebarOrder.notes.length > 0 && !sidebarOrder.notes.includes(targetNote.id)) {
      sidebarOrder = { ...sidebarOrder, notes: [targetNote.id, ...sidebarOrder.notes] };
      sidebarOrderChanged = true;
    }
  }
  sortNotesByCreatedAt();
  if (sidebarOrderChanged) {
    await saveConfig();
  }
  scheduleReminderCheck();
  // 当前编辑器已直接收到保存结果，文件监听会忽略这次内部写入，避免重复刷新列表。
  return targetNote;
}

// 收集笔记正文里指向「应用内图片资产目录」的本地图片。
// 外部 file:// 图片与相对路径图片不属于我们生成的资产，不能删。
function extractLocalImageAssets(content) {
  return markdownAssets.extractLocalImageAssets(
    content,
    path.resolve(getAppDataPath(), IMAGE_ASSET_DIR_NAME)
  );
}

// 删除笔记后，把它引用过、且已无任何笔记引用的图片移到回收站。
// 跨笔记共享的图片会被保留；只处理我们自己的资产目录，绝不碰用户文件。
async function cleanupOrphanImageAssets(candidates) {
  if (candidates.length === 0) {
    return 0;
  }
  const remainingContent = notes.map((note) => note.content || '').join('\n');
  let removed = 0;
  for (const filePath of candidates) {
    const fileUrl = pathToFileURL(filePath).href;
    if (remainingContent.includes(fileUrl) || remainingContent.includes(filePath)) {
      continue;
    }
    try {
      await shell.trashItem(filePath);
      removed += 1;
    } catch (error) {
      console.error('清理孤儿图片失败:', filePath, error);
    }
  }
  return removed;
}

async function deleteNote(_event, noteId) {
  const targetNote = notes.find((note) => note.id === noteId);
  if (!targetNote) {
    throw new Error('笔记不存在');
  }
  assertFolderAccessible(targetNote.folderId);
  const orphanImageCandidates = extractLocalImageAssets(targetNote.content);

  // 删除文件
  const filePath = noteFileMap.get(noteId);
  if (filePath) {
    await shell.trashItem(filePath);
    delete noteMetadata[getNoteMetadataKey(filePath)];
    noteFileMap.delete(noteId);
    await saveNoteMetadata();
  }

  notes = notes.filter((note) => note.id !== noteId);
  await cleanupOrphanImageAssets(orphanImageCandidates);

  if (notes.length === 0) {
    const note = createEmptyNote();
    notes.push(note);
    await saveNote(note);
  }

  sortNotesByCreatedAt();
  scheduleReminderCheck();
  sendNotesChanged();
  return notes;
}

async function useNotesPath(nextPath) {
  if (noteLoadPromise) {
    await noteLoadPromise;
  }
  // 「恢复默认」在已经处于默认目录时不应清空任何状态。
  if (path.resolve(nextPath) === path.resolve(getNotesPath())) {
    return {
      notes,
      storage: getStorageInfo()
    };
  }
  const previousState = {
    notesPath,
    notes,
    folders,
    pdfFiles,
    resourceFiles,
    noteFileMap,
    noteMetadata,
    resourceMetadata: structuredClone(resourceMetadata),
    folderMetadata,
    sidebarOrder: { ...sidebarOrder },
    reviewDayOrder: { ...reviewDayOrder },
    dayReminders: dayReminders.map((item) => ({ ...item })),
    dayRemindersMigrated,
    missedReminderNoticeDate,
    pendingMissedReminderNotice: pendingMissedReminderNotice
      ? { ...pendingMissedReminderNotice, dayKeys: [...pendingMissedReminderNotice.dayKeys] }
      : null,
    memoryCards: memoryCards.map((card) => ({ ...card })),
    memorySettings: { ...memorySettings },
    memoryLoadedPath,
    memoryAnswers,
    memoryAnswersLoadedPath,
    lastMemoryJudge,
    unlockedFolderIds: new Set(unlockedFolderIds)
  };
  notesPath = nextPath;
  unlockedFolderIds.clear();
  // 提醒记录按库隔离：切换到一个新库不应沿用旧库的提醒日。
  dayReminders = [];
  dayRemindersMigrated = false;
  sidebarOrder = { folders: [], notes: [], files: [] };
  reviewDayOrder = {};
  missedReminderNoticeDate = null;
  pendingMissedReminderNotice = null;
  // 记忆卡按库隔离：新库从空牌组和默认参数开始，读盘在 loadNotes() 之后。
  memoryCards = [];
  memorySettings = normalizeMemorySettings({});
  memoryLoadedPath = null;
  // 作答历史同理：换库后旧库的历史一条都不该带过来。
  memoryAnswers = buildAnswerLog([]);
  memoryAnswersLoadedPath = null;
  lastMemoryJudge = null;
  try {
    // R4：切换存储位置后同样要确保日记目录存在，否则日记面板「+ 新建」会一直失败到重启。
    await migrateReviewFolder();
    await loadNotes();
    await loadMemoryCards();
    await loadMemoryAnswers();
    sendMemoryChanged();
    // 新库可能带着旧版 note.reminders，切换后按同一规则迁移一次。
    await migrateRemindersToDays();
    await saveConfig();
  } catch (error) {
    notesPath = previousState.notesPath;
    notes = previousState.notes;
    folders = previousState.folders;
    pdfFiles = previousState.pdfFiles;
    resourceFiles = previousState.resourceFiles;
    noteFileMap = previousState.noteFileMap;
    noteMetadata = previousState.noteMetadata;
    // R7：loadNotes() 会经 loadPdfFiles() 读入新目录的资源元数据；
    // 切换失败时若不恢复，之后任何一次保存都会把新目录的数据写回旧目录。
    resourceMetadata = previousState.resourceMetadata;
    folderMetadata = previousState.folderMetadata;
    sidebarOrder = previousState.sidebarOrder;
    reviewDayOrder = previousState.reviewDayOrder;
    dayReminders = previousState.dayReminders;
    dayRemindersMigrated = previousState.dayRemindersMigrated;
    missedReminderNoticeDate = previousState.missedReminderNoticeDate;
    pendingMissedReminderNotice = previousState.pendingMissedReminderNotice;
    memoryCards = previousState.memoryCards;
    memorySettings = previousState.memorySettings;
    memoryLoadedPath = previousState.memoryLoadedPath;
    memoryAnswers = previousState.memoryAnswers;
    memoryAnswersLoadedPath = previousState.memoryAnswersLoadedPath;
    lastMemoryJudge = previousState.lastMemoryJudge;
    unlockedFolderIds.clear();
    for (const folderId of previousState.unlockedFolderIds) {
      unlockedFolderIds.add(folderId);
    }
    await saveConfig();
    throw error;
  }
  watchPdfFiles();
  scheduleReminderCheck();
  sendNotesChanged();
  sendFoldersChanged();
  sendPdfFilesChanged();
  sendDayRemindersChanged();
  sendStorageChanged();
  return {
    notes,
    storage: getStorageInfo()
  };
}

async function chooseNotesPath() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择笔记保存目录',
    defaultPath: getNotesPath(),
    properties: ['openDirectory', 'createDirectory']
  });

  if (result.canceled || !result.filePaths.length) {
    return null;
  }

  return useNotesPath(result.filePaths[0]);
}

async function resetNotesPath() {
  return useNotesPath(getDefaultNotesPath());
}

async function insertImageForNote(_event, payload) {
  if (!payload || !payload.noteId) {
    return null;
  }
  getAccessibleNote(payload.noteId);

  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择图片',
    properties: ['openFile'],
    filters: [
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'] }
    ]
  });

  if (result.canceled || !result.filePaths.length) {
    return null;
  }

  return copyImageForNote(payload.noteId, result.filePaths[0]);
}

// ---------- 天级提醒 ----------
// 一条记录 = 「dayKey 那一天的日记」在「date 这个提醒日」提醒一次。
// 旧版 note.reminders[] 只在一次性迁移时读取，之后不再参与任何调度。

function formatDayKeyShort(dayKey) {
  const [, month, day] = dayKey.split('-');
  return `${Number(month)}月${Number(day)}日`;
}

// 一次性迁移：把旧的单篇提醒按「内容天 + 提醒日」归并成天级记录，保留已触发状态避免重复弹
async function migrateRemindersToDays() {
  if (dayRemindersMigrated) {
    return false;
  }
  const merged = new Map();
  for (const note of notes) {
    const dayKey = getNoteReviewDayKey(note);
    if (!dayKey || !Array.isArray(note.reminders)) {
      continue;
    }
    for (const reminder of note.reminders) {
      const date = isValidReviewDate(reminder.date) ? reminder.date : null;
      if (!date) {
        continue;
      }
      const key = `${dayKey}|${date}`;
      const existing = merged.get(key);
      const firedAt = reminder.firedAt || null;
      if (existing) {
        // 同组全部旧提醒都完成过，才算这一整套已提醒过
        existing.done = existing.done && Boolean(reminder.done);
        if (firedAt && (!existing.firedAt || firedAt > existing.firedAt)) {
          existing.firedAt = firedAt;
        }
      } else {
        merged.set(key, {
          id: randomUUID(),
          dayKey,
          date,
          time: reminder.time || `${date}T${DAILY_REMINDER_TIMES[0]}:00.000`,
          done: Boolean(reminder.done),
          firedAt
        });
      }
    }
  }
  dayReminders = [...merged.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || a.dayKey.localeCompare(b.dayKey));
  dayRemindersMigrated = true;
  await saveConfig();
  return merged.size > 0;
}

function listDayReminders(dayKey = null) {
  const items = dayKey ? dayReminders.filter((item) => item.dayKey === dayKey) : dayReminders;
  return [...items].sort((a, b) => a.date.localeCompare(b.date));
}

// 天级提醒变化会改变自动回顾候选池，统一在这里重算选中态并同步渲染层
async function syncDayReminderChange() {
  await saveConfig();
  scheduleReminderCheck();
  sendNotesChanged();
  sendDayRemindersChanged();
}

function makeDayReminder(dayKey, date) {
  return {
    id: randomUUID(),
    dayKey,
    date,
    time: `${date}T${DAILY_REMINDER_TIMES[0]}:00.000`,
    done: false,
    firedAt: null
  };
}

async function addDayReminder(_event, dayKey, date) {
  if (!isValidReviewDate(dayKey) || !isValidReviewDate(date)) {
    throw new Error('提醒日期格式无效');
  }
  // UI 的 min 只是提示，IPC 是唯一可信边界：不允许排到今天之前。
  if (date < toLocalDateKey(new Date())) {
    throw new Error('提醒日不能早于今天');
  }
  if (!dayReminders.some((item) => item.dayKey === dayKey && item.date === date)) {
    dayReminders.push(makeDayReminder(dayKey, date));
    await syncDayReminderChange();
  }
  return listDayReminders(dayKey);
}

async function removeDayReminder(_event, id) {
  const target = dayReminders.find((item) => item.id === id);
  if (!target) {
    return listDayReminders();
  }
  dayReminders = dayReminders.filter((item) => item.id !== id);
  await syncDayReminderChange();
  return listDayReminders(target.dayKey);
}

// 改提醒日：只动日期，时刻沿用默认档；等价于「先删掉这条、再排到新日期」，
// 但保留原 id，界面上的行不会跳成另一条记录。
async function updateDayReminderDate(_event, id, date) {
  if (!isValidReviewDate(date)) {
    throw new Error('提醒日期格式无效');
  }
  if (date < toLocalDateKey(new Date())) {
    throw new Error('提醒日不能早于今天');
  }
  const target = dayReminders.find((item) => item.id === id);
  if (!target) {
    throw new Error('提醒不存在');
  }
  if (target.done) {
    throw new Error('已经提醒过的记录不能改日期');
  }
  if (target.date === date) {
    return listDayReminders();
  }
  // 同一套内容在同一天只排一次，避免改期后出现重复推送
  if (dayReminders.some((item) =>
    item.id !== id && item.dayKey === target.dayKey && item.date === date)) {
    throw new Error('这一天已经为同一套内容排过提醒');
  }
  target.date = date;
  target.time = `${date}T${DAILY_REMINDER_TIMES[0]}:00.000`;
  target.firedAt = null;
  await syncDayReminderChange();
  return listDayReminders();
}

// 某一天那一整套内容（日记文件夹内的笔记 + 可打开资源）。
// includeProtected=false 用于系统通知：锁定目录的文件名/标题绝不外泄。
function getReviewDayContent(dayKey, { includeProtected = false } = {}) {
  const accessible = (item) => includeProtected || !isProtectedContent(item.folderId);
  const dayNotes = notes.filter((note) =>
    note.isReviewFile && getNoteReviewDayKey(note) === dayKey && accessible(note));
  const dayFiles = resourceFiles.filter((file) =>
    file.isReviewFile && file.canOpen && getResourceReviewDayKey(file) === dayKey && accessible(file));
  return { dayNotes, dayFiles };
}

function getPendingDayReminders() {
  return collectPendingDayReminders(
    dayReminders,
    toLocalDateKey(new Date()),
    Date.now(),
    DAILY_REMINDER_TIMES[0]
  );
}

async function markDayReminderFired(record) {
  record.done = true;
  record.firedAt = new Date().toISOString();
}

/**
 * 结算已经过期的天级提醒：提醒日已过却没触发（当天应用没开），补记为已完成。
 * 改为补一条汇总通知（通知中心 + 系统通知），按本地日期去重。
 */
async function settleExpiredReminders() {
  const today = toLocalDateKey(new Date());
  const { changed, missedDayKeys } = settleExpiredDayReminderRecords(
    dayReminders,
    today,
    Date.now(),
    DAILY_REMINDER_TIMES[0]
  );
  if (!changed) {
    return false;
  }
  // 同一天已经发过、且渲染层已 ack 的情况下，若又出现新的过期记录，也重新生成待发通知；
  // 否则只在当天第一次结算时生成。旧 pending 未 ack 时合并 dayKeys，避免丢记录。
  if (missedReminderNoticeDate !== today || !pendingMissedReminderNotice) {
    missedReminderNoticeDate = today;
    const mergedKeys = new Set([
      ...(pendingMissedReminderNotice?.dayKeys || []),
      ...missedDayKeys
    ]);
    pendingMissedReminderNotice = {
      date: today,
      dayKeys: [...mergedKeys].sort(),
      systemNoticeSent: pendingMissedReminderNotice?.systemNoticeSent === true
    };
  }
  // 应用运行中跨午夜结算时，渲染层已经订阅，直接推一份；启动阶段消息会丢，
  // 由 boot 的 takePendingReminders 兜底。
  if (pendingMissedReminderNotice) {
    sendReminderFired(buildMissedReminderPayload(pendingMissedReminderNotice));
  }
  await saveConfig();
  sendNotesChanged();
  sendDayRemindersChanged();
  return true;
}

function buildMissedReminderPayload(notice) {
  const count = notice.dayKeys.length;
  return {
    // 合成稳定 id：以前回退链会生成 "undefined:日期:dayKey"。
    id: `missed:${notice.date}`,
    dayReminderId: null,
    dayKey: notice.dayKeys[0] || notice.date,
    date: notice.date,
    title: '错过的提醒',
    body: `应用未运行期间有 ${count} 个提醒已过期，可到日记面板补看。`,
    count,
    missed: true
  };
}

// 只负责系统通知。应用内通知中心改由渲染层 boot 主动 takePendingReminders 拉取：
// 以前 createWindow() 之后立即 webContents.send，页面还没订阅 'reminder:fired'，
// 消息直接丢失且 pending 被清空，当天不会重试（R2）。
// systemNoticeSent 也持久化：应用在 ack 前退出时，下次启动仍能从通知中心看到，
// 但不会重复弹系统通知。
async function flushMissedReminderNotice() {
  const notice = pendingMissedReminderNotice;
  if (!notice || notice.systemNoticeSent || !Notification.isSupported()) {
    return;
  }
  notice.systemNoticeSent = true;
  const payload = buildMissedReminderPayload(notice);
  const notification = new Notification({
    title: `Notice Note：${payload.title}`,
    body: payload.body
  });
  notification.on('click', () => {
    showMainWindow();
    if (notice.dayKeys[0]) {
      sendDayReminderOpen(notice.dayKeys[0]);
    }
  });
  notification.show();
  await saveConfig().catch((error) => {
    console.error('保存待发提醒状态失败:', error);
  });
}

async function fireDueReminders() {
  await settleExpiredReminders();
  await flushMissedReminderNotice();

  const dueItems = getPendingDayReminders();
  for (const record of dueItems) {
    // 通知正文只用非锁定目录的标题；保护目录只贡献一个数量，不泄露任何名字。
    const visible = getReviewDayContent(record.dayKey, { includeProtected: false });
    const all = getReviewDayContent(record.dayKey, { includeProtected: true });
    const visibleCount = visible.dayNotes.length + visible.dayFiles.length;
    const allCount = all.dayNotes.length + all.dayFiles.length;
    const { notice } = buildDayReminderNotice({
      dayReminderId: record.id,
      dayKey: record.dayKey,
      date: record.date,
      label: formatDayKeyShort(record.dayKey),
      titles: [
        ...visible.dayNotes.map((note) => note.title || '未命名笔记'),
        ...visible.dayFiles.map((file) => file.name)
      ],
      visibleCount,
      protectedCount: Math.max(0, allCount - visibleCount)
    });

    if (notice) {
      sendReminderFired(notice);
      if (Notification.isSupported()) {
        const notification = new Notification({
          title: `提醒：${notice.title}`,
          body: notice.body
        });
        notification.on('click', () => {
          showMainWindow();
          sendDayReminderOpen(record.dayKey);
        });
        notification.show();
      }
    }

    // 发过通知也好、内容已删空也好，这条提醒都到此为止：
    // 只结算自己，不写任何「看过」状态（看没看由日记本身决定）。
    await markDayReminderFired(record);
  }

  if (dueItems.length > 0) {
    await saveConfig();
    sendNotesChanged();
    sendPdfFilesChanged();
    sendDayRemindersChanged();
  }

  scheduleReminderCheck();
}

function getNextReminderDelay() {
  return computeNextReminderDelay(
    dayReminders,
    Date.now(),
    REMINDER_CHECK_INTERVAL,
    DAILY_REMINDER_TIMES[0]
  );
}

function scheduleReminderCheck() {
  clearTimeout(reminderTimer);
  reminderTimer = setTimeout(() => {
    fireDueReminders().catch((error) => {
      dialog.showErrorBox('提醒检查失败', error.message);
    });
  }, getNextReminderDelay());
}

async function migrateImageAssetDir() {
  const oldAssetDir = path.join(getNotesPath(), IMAGE_ASSET_DIR_NAME);
  const newAssetDir = path.join(getAppDataPath(), IMAGE_ASSET_DIR_NAME);
  if (!await pathExists(oldAssetDir)) {
    return;
  }

  await fs.mkdir(newAssetDir, { recursive: true });
  const urlMappings = new Map();

  async function mergeAssetDirectory(sourceDir, relativeDir = '') {
    const entries = await fs.readdir(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      const sourcePath = path.join(sourceDir, entry.name);
      const relativePath = path.join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        await mergeAssetDirectory(sourcePath, relativePath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }

      let targetPath = path.join(newAssetDir, relativePath);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      if (await pathExists(targetPath)) {
        const sourceBuffer = await fs.readFile(sourcePath);
        const targetBuffer = await fs.readFile(targetPath);
        if (!sourceBuffer.equals(targetBuffer)) {
          const digest = createHash('sha256').update(sourceBuffer).digest('hex').slice(0, 16);
          const extension = path.extname(entry.name);
          targetPath = path.join(
            path.dirname(targetPath),
            `${path.basename(entry.name, extension)}-migrated-${digest}${extension}`
          );
          if (!await pathExists(targetPath)) {
            await fs.copyFile(sourcePath, targetPath, fsConstants.COPYFILE_EXCL);
          }
        }
      } else {
        await fs.copyFile(sourcePath, targetPath, fsConstants.COPYFILE_EXCL);
      }
      urlMappings.set(pathToFileURL(sourcePath).href, pathToFileURL(targetPath).href);
    }
  }

  await mergeAssetDirectory(oldAssetDir);

  async function updateNoteFiles(dirPath) {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory() && !isInternalDirectory(entry.name)) {
        await updateNoteFiles(fullPath);
      } else if (entry.isFile() && ['.md', '.txt', '.json'].includes(path.extname(entry.name).toLowerCase())) {
        const raw = await fs.readFile(fullPath, 'utf8');
        let updated = raw;
        for (const [oldUrl, newUrl] of urlMappings) {
          updated = updated.split(oldUrl).join(newUrl);
        }
        if (updated !== raw) {
          await backupLegacyMarkdown(fullPath, raw);
          markInternalNoteWrite(fullPath, updated);
          await atomicWriteFile(fullPath, updated, { encoding: 'utf8' });
        }
      }
    }
  }

  await updateNoteFiles(getNotesPath());

  if (await pathExists(oldAssetDir)) {
    await fs.rm(oldAssetDir, { recursive: true, force: true });
  }
}

app.whenReady().then(async () => {
  // 语音作答要录音，而 Electron 默认对 getUserMedia 的权限请求一律拒绝。
  // 这里只放行「媒体采集且只要音频」，其余权限（摄像头、通知、地理位置…）继续拒绝。
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    if (permission !== 'media') {
      callback(false);
      return;
    }
    const types = Array.isArray(details && details.mediaTypes) ? details.mediaTypes : [];
    callback(types.length === 0 || types.includes('audio'));
  });
  defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === 'media');

  await loadConfig();
  await saveConfig();
  await migrateImageAssetDir();
  await migrateReviewFolder();
  await loadNotes();
  // 记忆卡跟着笔记库走：启动时先读一次，渲染层打开「记忆」视图时不必再等磁盘。
  await loadMemoryCards();
  await loadMemoryAnswers();
  await prefillReviewDatesFromFilename();
  // 旧的单篇提醒按「内容天 + 提醒日」归并成天级记录，之后一律以 dayReminders 为准。
  await migrateRemindersToDays();
  // 启动时先结算过期提醒，保证渲染进程第一次拉列表时状态就是对的。
  await settleExpiredReminders();
  // 局域网同步按上次的开关自动恢复；失败只记日志，不阻塞应用启动。
  if (syncDomain.getEnabled()) {
    startSyncServer().catch((error) => {
      console.error('局域网同步自动启动失败:', error);
    });
  }
  // 自动清理无法看见渲染进程中的未落盘草稿，停用后避免误删草稿图片。

  // IPC 传输层：handler 已按域抽取到 src/ipc/，此处组装依赖上下文并注册。
  // ctx 中的状态使用 getter/setter，保证各模块读写的都是 main.js 的同一份变量。
  const ipcContext = {
    ipcMain,
    clipboard,
    shell,
    applyTitleBarOverlay,
    setUiZoom,
    refocusMainWindow,
    nativeImage: require('electron').nativeImage,
    fs,
    path,
    fileURLToPath,
    isPathInside,
    IMAGE_ASSET_DIR_NAME,
    isReviewFolderId,
    getNoteMetadataKey,
    get notes() { return notes; },
    get folders() { return folders; },
    get pdfFiles() { return pdfFiles; },
    get resourceFiles() { return resourceFiles; },
    get noteFileMap() { return noteFileMap; },
    // 只有 getter 时 ipc/folders.js 的回滚赋值会被静默忽略，必须补齐 setter。
    set noteFileMap(value) { noteFileMap = value; },
    get noteMetadata() { return noteMetadata; },
    set noteMetadata(value) { noteMetadata = value; },
    get resourceMetadata() { return resourceMetadata; },
    set resourceMetadata(value) { resourceMetadata = value; },
    saveResourceMetadata,
    moveResourceMetadataTree,
    deleteResourceMetadataTree,
    getVisibleNotes,
    getVisibleFolders,
    sanitizeFolderForClient,
    getVisiblePdfFiles,
    getVisibleResourceFiles,
    createClientNote,
    upsertNote,
    deleteNote,
    createEmptyNote,
    saveNote,
    sortNotesByCreatedAt,
    sendNotesChanged,
    getFolderPath,
    getUniqueFilePath,
    sanitizeNoteFilename,
    getNoteFileExtension,
    moveNoteMetadata,
    moveNoteMetadataTree,
    saveNoteMetadata,
    assertFolderAccessible,
    assertFolderTargetAccessible,
    assertMutableFolder,
    createFolder,
    renameFolder,
    deleteFolder,
    setFolderPassword,
    clearFolderPassword,
    unlockFolder,
    lockFolder,
    saveFolderMetadata,
    sendFoldersChanged,
    sendPdfFilesChanged,
    loadNotes,
    scheduleReminderCheck,
    previewResourceFile,
    deleteResourceFile,
    moveResourceFile,
    getStorageInfo,
    chooseNotesPath,
    resetNotesPath,
    getAppSettings,
    exportMobilePackage,
    copyLibraryEntryPath,
    showLibraryEntryInFolder,
    openLibraryEntry,
    openExternalUrl,
    reorderSidebar,
    reorderReviewDayFile,
    setReviewDate,
    addDayReminder,
    updateDayReminderDate,
    removeDayReminder,
    insertImageForNote,
    saveClipboardImageForNote,
    downloadRemoteImage,
    getImageExtension,
    getAccessibleNote,
    getAppDataPath,
    // 记忆卡：状态用 getter 暴露，领域函数直接读写 main.js 的同一份变量。
    get memoryCards() { return memoryCards; },
    get memorySettings() { return memorySettings; },
    ensureMemoryCardsLoaded,
    getMemoryCardSnapshot,
    createMemoryCard,
    updateMemoryCard,
    deleteMemoryCard,
    reviewMemoryCard,
    updateMemoryCardSettings,
    filterMemoryCards,
    // AI 判定与作答历史
    judgeMemoryAnswer,
    rejudgeMemoryAnswer,
    rollbackMemoryJudge,
    listMemoryAnswers,
    deleteMemoryAnswer,
    getAiJudgeSettings,
    updateAiJudgeSettings,
    testAiJudgeConnection,
    // 语音作答：录音落盘、转写、删除，以及语音识别接口配置
    saveMemoryVoice,
    transcribeMemoryVoice,
    deleteMemoryVoice,
    getVoiceSettings,
    updateVoiceSettings,
    testAsrConnection,
    // 局域网同步
    getSyncStatus,
    setSyncEnabled,
    createSyncPairCode,
    removeSyncDevice
  };
  registerNotesIpc(ipcContext);
  registerFoldersIpc(ipcContext);
  registerFilesIpc(ipcContext);
  registerImagesIpc(ipcContext);
  registerStorageIpc(ipcContext);
  registerLibraryIpc(ipcContext);
  registerMemoryIpc(ipcContext);
  registerSyncIpc(ipcContext);
  registerWindowIpc(ipcContext);

  Menu.setApplicationMenu(null);
  // 渲染层 boot 完成后主动拉取待发通知，成功后 ack 清空；主进程不再靠
  // 「createWindow 之后立刻 send」这种抢跑方式投递（R2）。handler 必须先于窗口注册。
  ipcMain.handle('reminders:take-pending', () => (
    pendingMissedReminderNotice ? [buildMissedReminderPayload(pendingMissedReminderNotice)] : []
  ));
  ipcMain.handle('reminders:ack-pending', async () => {
    pendingMissedReminderNotice = null;
    // 只有 ack 成功后才把「已投递」落盘；否则下次启动仍能从 config 恢复待发通知。
    await saveConfig();
    return true;
  });
  createWindow();
  createTray();
  mainWindow.webContents.once('did-finish-load', () => {
    flushMissedReminderNotice().catch((error) => {
      console.error('补发错过提醒失败:', error);
    });
  });
  watchPdfFiles();
  scheduleReminderCheck();

  app.on('activate', () => {
    showMainWindow();
  });
}).catch((error) => {
  console.error('应用启动失败:', error);
  dialog.showErrorBox('Notice Note 启动失败', error.message || String(error));
  isQuitting = true;
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (!isQuitting) {
    // 系统关机 / 任务管理器结束也会走这里，先拦下来做一次未保存检查。
    event.preventDefault();
    requestQuit();
    return;
  }
  clearTimeout(reminderTimer);
  clearTimeout(pdfReloadTimer);
  clearTimeout(noteReloadTimer);
  clearTimeout(folderReloadTimer);
  pdfWatcher?.close();
  stopSyncServer().catch(() => {});
});
