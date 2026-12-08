const contentPanel = document.querySelector('#contentPanel');
// 笔记页顶部那条粘性工具条（同步/设置 + 搜索），滚动时要切成实底。
const contentTools = document.querySelector('.content-tools');
const importPackageButton = document.querySelector('#importPackageButton');
const packageFileInput = document.querySelector('#packageFileInput');
const syncButton = document.querySelector('#syncButton');
const msettingsButton = document.querySelector('#msettingsButton');
const searchInput = document.querySelector('#searchInput');
// 顶部第一行：当前文件夹名（只展示）+ 同步 / 设置（进文件夹后收进「⋯」菜单）
const viewTitle = document.querySelector('#viewTitle');
const viewBackButton = document.querySelector('#viewBackButton');
const viewMoreButton = document.querySelector('#viewMoreButton');
const viewMoreMenu = document.querySelector('#viewMoreMenu');
const noteList = document.querySelector('#noteList');
const noteDetailPanel = document.querySelector('#noteDetailPanel');
const noteBackButton = document.querySelector('#noteBackButton');
const noteFolder = document.querySelector('#noteFolder');
const noteView = document.querySelector('#noteView');
const noteTitle = document.querySelector('#noteTitle');
const noteContent = document.querySelector('#noteContent');
const imageLightbox = document.querySelector('#imageLightbox');
const imageLightboxStage = document.querySelector('#imageLightboxStage');
const imageLightboxImage = document.querySelector('#imageLightboxImage');
const closeImageLightboxButton = document.querySelector('#closeImageLightboxButton');
const zoomOutImageLightboxButton = document.querySelector('#zoomOutImageLightboxButton');
const zoomInImageLightboxButton = document.querySelector('#zoomInImageLightboxButton');

// 纯函数工具由 index.html 在本脚本之前引入的 lib/mobile-utils.js 提供（UMD 挂到 window）。
// 这里统一复用，避免 app.js 内再复制一份校验 / 规划 / 糊住 / 转义逻辑。
const {
  MOBILE_PACKAGE_MAGIC,
  MOBILE_PACKAGE_HEADER_SIZE,
  MOBILE_PACKAGE_VERSION,
  validateMobilePackage,
  planMobileAssets,
  computeUnusedAssetKeys,
  normalizeMobileFolder,
  splitClozeSegments,
  escapeHtml,
  isPreviewableResourceMime
} = window.NoticeNoteMobileUtils;

const NAVIGATION_STATE_KEY = 'notice-note-mobile-state';
// 数据库、附件 URL 缓存、待回传变更统一由 store.js（NoticeNoteStore）管理，
// 这里复用同一份实例，提醒/日记/记忆 Tab 与同步客户端也从那里取数据。
const SNAPSHOT_STORE = NoticeNoteStore.SNAPSHOT_STORE;
const ASSET_STORE = NoticeNoteStore.ASSET_STORE;
let library = null;
let currentFolderId = null;
let isApplyingNavigationState = false;
let exitPromptExpiresAt = 0;
let activeNote = null;
// 从哪个 Tab 打开的笔记详情：日历 / 回顾里点文章，返回要回到原 Tab，而不是笔记列表。
let noteOriginTab = 'notes';
// 从提醒日历浮层点进来的：返回时把浮层重新打开，别让人再点一次按钮
let noteOriginCalendar = false;
// 打开前的滚动位置，返回时还原（回顾页没有展开态，靠它停在原处）。
let noteOriginScrollY = 0;
let isHandlingSystemBack = false;
let hasQueuedSystemBack = false;
let isMobileSessionSuspended = false;
let mobileResumePromise = null;
let isMobileAppActive = true;
let searchTimer = null;
let libraryRequestId = 0;
const offlineAssetUrls = NoticeNoteStore.assetUrls;

const exitPromptToast = document.createElement('div');
exitPromptToast.className = 'exit-toast';
exitPromptToast.setAttribute('role', 'status');
exitPromptToast.setAttribute('aria-live', 'polite');
document.body.append(exitPromptToast);

// 顶部状态行已经拆掉（2026-12-04），读库 / 打开失败之类的反馈统一用底部浮条，
// 「再按一次返回退出」也复用同一颗 toast。
let toastTimer = null;
function showToast(message, duration = 2400) {
  exitPromptToast.textContent = message;
  exitPromptToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    exitPromptToast.classList.remove('show');
  }, duration);
}

let imageLightboxPreviousFocus = null;
let imageLightboxZoom = 1;
const IMAGE_LIGHTBOX_MIN_ZOOM = 0.25;
const IMAGE_LIGHTBOX_MAX_ZOOM = 5;

function updateImageLightboxZoomControls() {
  const canZoom = Number(imageLightboxImage.dataset.baseWidth) > 0;
  zoomOutImageLightboxButton.disabled = !canZoom || imageLightboxZoom <= IMAGE_LIGHTBOX_MIN_ZOOM;
  zoomInImageLightboxButton.disabled = !canZoom || imageLightboxZoom >= IMAGE_LIGHTBOX_MAX_ZOOM;
}

function resetImageLightboxZoom() {
  imageLightboxZoom = 1;
  delete imageLightboxImage.dataset.baseWidth;
  delete imageLightboxImage.dataset.baseHeight;
  imageLightboxImage.style.width = '';
  imageLightboxImage.style.height = '';
  imageLightboxImage.style.maxWidth = '';
  imageLightboxImage.style.maxHeight = '';
  imageLightboxStage.scrollTop = 0;
  imageLightboxStage.scrollLeft = 0;
  updateImageLightboxZoomControls();
}

function captureImageLightboxBaseSize() {
  const rect = imageLightboxImage.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    return;
  }
  imageLightboxImage.dataset.baseWidth = String(rect.width);
  imageLightboxImage.dataset.baseHeight = String(rect.height);
  updateImageLightboxZoomControls();
}

function changeImageLightboxZoom(step) {
  const baseWidth = Number(imageLightboxImage.dataset.baseWidth);
  const baseHeight = Number(imageLightboxImage.dataset.baseHeight);
  if (!baseWidth || !baseHeight) {
    return;
  }
  const nextZoom = Math.min(
    IMAGE_LIGHTBOX_MAX_ZOOM,
    Math.max(IMAGE_LIGHTBOX_MIN_ZOOM, imageLightboxZoom + step)
  );
  if (nextZoom === imageLightboxZoom) {
    return;
  }
  imageLightboxZoom = nextZoom;
  imageLightboxImage.style.maxWidth = 'none';
  imageLightboxImage.style.maxHeight = 'none';
  imageLightboxImage.style.width = `${baseWidth * imageLightboxZoom}px`;
  imageLightboxImage.style.height = `${baseHeight * imageLightboxZoom}px`;
  updateImageLightboxZoomControls();
}

function openImageLightbox(image) {
  const src = image.currentSrc || image.src;
  if (!src) {
    return;
  }
  imageLightboxPreviousFocus = document.activeElement;
  resetImageLightboxZoom();
  imageLightboxImage.src = src;
  imageLightboxImage.alt = image.alt || '图片预览';
  imageLightbox.hidden = false;
  document.body.classList.add('image-lightbox-open');
  if (imageLightboxImage.complete) {
    captureImageLightboxBaseSize();
  } else {
    imageLightboxImage.addEventListener('load', captureImageLightboxBaseSize, { once: true });
  }
  closeImageLightboxButton.focus();
}

function closeImageLightbox() {
  if (imageLightbox.hidden) {
    return;
  }
  imageLightbox.hidden = true;
  resetImageLightboxZoom();
  imageLightboxImage.removeAttribute('src');
  imageLightboxImage.alt = '';
  document.body.classList.remove('image-lightbox-open');
  if (imageLightboxPreviousFocus?.isConnected) {
    imageLightboxPreviousFocus.focus();
  }
  imageLightboxPreviousFocus = null;
}

function openOfflineDatabase() {
  return NoticeNoteStore.openDatabase();
}

async function readOfflineValue(storeName, key) {
  return NoticeNoteStore.readValue(storeName, key);
}

// 导入已改为「整包预校验 + 单个跨 store 事务」，事务执行统一在 store.runAssetTransaction。
async function loadOfflineSnapshot() {
  return NoticeNoteStore.loadSnapshot();
}

// 离线包格式常量与 validateMobilePackage 已迁移到 lib/mobile-utils.js（见文件顶部解构）。

// 当前停在哪个 Tab。tabs.js 每次切换都会写 body[data-active-tab]；
// app.js 比 tabs.js 先加载（启动时的 loadLibrary 会走到下面），此时按笔记页处理。
function isNotesTabActive() {
  const active = document.body.dataset.activeTab;
  return !active || active === 'notes';
}

function showContentPanel() {
  // 回到前台（resumeMobileSession）、同步落库后的刷新都会走这里。
  // 非笔记 Tab 时必须让位：contentPanel 在 DOM 里排在提醒/日记/记忆面板之前，
  // 一旦被重新显示就会把当前 Tab 的内容顶走（底栏高亮还是原来那个 Tab）。
  if (!isNotesTabActive()) {
    return;
  }
  contentPanel.hidden = false;
  noteDetailPanel.hidden = true;
  // 浏览器恢复滚动位置、从详情返回都可能直接落在半中间，补一次实底判断。
  syncContentToolsSurface();
}

function showNoteDetailPanel() {
  contentPanel.hidden = true;
  noteDetailPanel.hidden = false;
}

// 关闭笔记详情：回到打开它的那个 Tab（笔记列表 / 日历 / 回顾），而不是一律落回笔记列表。
// 「← 返回」按钮、安卓物理返回键、浏览器后退都走这里。
function closeNoteDetail() {
  activeNote = null;
  const originTab = noteOriginTab;
  const originCalendar = noteOriginCalendar;
  const scrollY = noteOriginScrollY;
  noteOriginTab = 'notes';
  noteOriginCalendar = false;
  noteOriginScrollY = 0;

  if (originTab !== 'notes' && window.NoticeNoteTabs?.switchTab) {
    // switchTab 会重绘来源面板并把它显示出来，同时收起笔记列表与详情
    window.NoticeNoteTabs.switchTab(originTab);
    // 是从提醒日历浮层点进来的话，把浮层按原样重新打开
    if (originCalendar && typeof calOpen === 'function') {
      calOpen();
    }
    // 日历抽屉会在自己的 rAF 里滚到展开项；这里先还原，回顾页就能停在原处
    if (scrollY > 0) {
      window.scrollTo({ top: scrollY, behavior: 'auto' });
    }
  } else {
    showContentPanel();
  }

  renderLibrary();
  replaceNavigationState(createListNavigationState());
}

// 后台刷新（回到前台 resume、搜索联动、导航状态回放）只负责数据，不该改变当前视图：
// 非笔记 Tab 交给 tabs.js 管；笔记详情页也不能因为重读一次数据被收起。
function ensureNotesPanelVisible() {
  if (!isNotesTabActive() || !noteDetailPanel.hidden) {
    return;
  }
  contentPanel.hidden = false;
}

async function readMobilePackageManifest(file) {
  if (file.size < MOBILE_PACKAGE_HEADER_SIZE) {
    throw new Error('文件不是有效的 Notice Note 手机离线包');
  }
  const headerBytes = await file.slice(0, MOBILE_PACKAGE_HEADER_SIZE).arrayBuffer();
  const magic = new TextDecoder('ascii').decode(headerBytes.slice(0, 8));
  const header = new DataView(headerBytes);
  const version = header.getUint32(8, true);
  const manifestSize = header.getUint32(12, true);
  if (magic !== MOBILE_PACKAGE_MAGIC || version !== MOBILE_PACKAGE_VERSION
    || manifestSize < 1 || MOBILE_PACKAGE_HEADER_SIZE + manifestSize > file.size) {
    throw new Error('文件不是有效的 Notice Note 手机离线包');
  }
  const manifestBytes = await file
    .slice(MOBILE_PACKAGE_HEADER_SIZE, MOBILE_PACKAGE_HEADER_SIZE + manifestSize)
    .arrayBuffer();
  const packageData = JSON.parse(new TextDecoder().decode(manifestBytes));
  return {
    snapshot: validateMobilePackage(packageData),
    assetOffset: MOBILE_PACKAGE_HEADER_SIZE + manifestSize
  };
}

// 导入入口在设置面板里，进度和结果写设置里的 #msetImportStatus
//（导入时用户正看着这块；顶部状态行 2026-12-04 已拆掉）。
function setImportFeedback(message) {
  const panelStatus = document.querySelector('#msetImportStatus');
  if (panelStatus) {
    panelStatus.textContent = message;
  }
}

async function importMobilePackage(file) {
  importPackageButton.disabled = true;
  setImportFeedback('正在读取离线包...');
  try {
    const { snapshot, assetOffset } = await readMobilePackageManifest(file);
    // a) 在写任何东西之前完成整包预校验，拿到完整的资产写入计划。
    //    任何一条资产不合法都会在规划阶段抛错，不会产生部分写入。
    const plan = planMobileAssets(snapshot, file.size, assetOffset);

    // 事务外读旧 snapshot，算出本次需要清理的旧资产（新包不再引用的 key）。
    const previousSnapshot = await readOfflineValue(SNAPSHOT_STORE, 'current');
    const previousSources = (previousSnapshot?.assets || []).map((asset) => asset.source);
    const nextSources = plan.map((item) => item.source);
    const unusedKeys = computeUnusedAssetKeys(previousSources, new Set(nextSources));

    // b) 所有资产写入 + snapshot 写入 + 旧资产清理放进同一个跨 store 事务。
    //    任一步失败事务自动回滚，旧 snapshot 引用的附件不会被新包部分覆盖。
    setImportFeedback('正在写入离线包...');
    await NoticeNoteStore.runAssetTransaction({
      puts: plan.map((item) => ({
        key: item.source,
        blob: file.slice(item.start, item.end, item.mimeType)
      })),
      removedKeys: unusedKeys,
      snapshot
    });

    library = await loadOfflineSnapshot();
    NoticeNoteStore.setLibrary(library);
    currentFolderId = null;
    searchInput.value = '';
    renderLibrary();
    NoticeNoteStore.notifyLibraryChanged();
    // 导入完列表会重画，结果写回设置面板（用户就在那看着）
    setImportFeedback('离线包导入完成');
  } catch (error) {
    const cachedSnapshot = await loadOfflineSnapshot().catch(() => null);
    if (cachedSnapshot) {
      library = cachedSnapshot;
      renderLibrary();
      setImportFeedback(`${error.message} · 导入失败，已保留上次导入内容`);
    } else {
      renderDisconnectedState(error.message);
      setImportFeedback(`${error.message} · 导入失败`);
    }
    throw error;
  } finally {
    importPackageButton.disabled = false;
    packageFileInput.value = '';
  }
}

function createListNavigationState() {
  return {
    key: NAVIGATION_STATE_KEY,
    view: 'list',
    folderId: currentFolderId
  };
}

function createNoteNavigationState(noteId) {
  return {
    key: NAVIGATION_STATE_KEY,
    view: 'note',
    folderId: currentFolderId,
    noteId,
    // 历史回放时也要知道这篇文章是从哪个 Tab 点进来的
    originTab: noteOriginTab
  };
}

function createExitGuardState() {
  return {
    key: NAVIGATION_STATE_KEY,
    view: 'exit-guard'
  };
}

function isMobileNavigationState(state) {
  return state?.key === NAVIGATION_STATE_KEY;
}

function isAtRootList() {
  return !currentFolderId && noteDetailPanel.hidden;
}

function replaceNavigationState(state = createListNavigationState()) {
  window.history.replaceState(state, document.title);
}

function pushNavigationState(state = createListNavigationState()) {
  if (isApplyingNavigationState) {
    return;
  }
  window.history.pushState(state, document.title);
}

function installNavigationHistory() {
  replaceNavigationState(createExitGuardState());
  window.history.pushState(createListNavigationState(), document.title);
}

function showExitPrompt() {
  exitPromptExpiresAt = Date.now() + 1800;
  showToast('再按一次返回退出', 1800);
}

function leaveAppOrPage() {
  if (window.NoticeNoteAndroid?.exitApp) {
    window.NoticeNoteAndroid.exitApp();
    return;
  }
  const appPlugin = window.Capacitor?.Plugins?.App;
  if (appPlugin?.exitApp) {
    appPlugin.exitApp();
    return;
  }
  if (navigator.app?.exitApp) {
    navigator.app.exitApp();
    return;
  }
  window.history.back();
}

function navigateToParentFolder() {
  const folder = getFolderById(currentFolderId);
  return openFolder(folder?.parentId || null, { pushHistory: false });
}

async function performMobileSystemBack() {
  // 其他 Tab / 设置面板优先消费返回键（回到笔记 Tab、关面板），再走笔记导航逻辑。
  if (window.NoticeNoteTabs?.handleBack()) {
    return;
  }

  if (!imageLightbox.hidden) {
    closeImageLightbox();
    return;
  }

  if (!noteDetailPanel.hidden) {
    closeNoteDetail();
    return;
  }

  if (currentFolderId) {
    await navigateToParentFolder();
    replaceNavigationState(createListNavigationState());
    return;
  }

  if (Date.now() < exitPromptExpiresAt) {
    leaveAppOrPage();
    return;
  }

  showExitPrompt();
}

function handleMobileSystemBack() {
  if (isHandlingSystemBack) {
    hasQueuedSystemBack = true;
    return;
  }

  isHandlingSystemBack = true;
  Promise.resolve(performMobileSystemBack())
    .catch((error) => {
      showToast(error.message || '返回操作失败');
    })
    .finally(() => {
      isHandlingSystemBack = false;
      if (hasQueuedSystemBack) {
        hasQueuedSystemBack = false;
        handleMobileSystemBack();
      }
    });
}

function clearSensitiveMobileState() {
  closeImageLightbox();
  isHandlingSystemBack = false;
  hasQueuedSystemBack = false;
  exitPromptExpiresAt = 0;
  exitPromptToast.classList.remove('show');
}

function suspendMobileSession() {
  if (isMobileSessionSuspended) {
    return;
  }

  isMobileSessionSuspended = true;
  clearSensitiveMobileState();
}

function resumeMobileSession() {
  if (!isMobileSessionSuspended || !isMobileAppActive || mobileResumePromise) {
    return;
  }

  isMobileSessionSuspended = false;
  mobileResumePromise = loadLibrary()
    .catch((error) => {
      renderDisconnectedState(error.message || '读取本地文件失败');
    })
    .finally(() => {
      mobileResumePromise = null;
      if (isMobileSessionSuspended && isMobileAppActive) {
        resumeMobileSession();
      }
    });
}

function handleMobileAppStateChange({ isActive }) {
  isMobileAppActive = Boolean(isActive);
  if (isActive) {
    resumeMobileSession();
    return;
  }
  suspendMobileSession();
}

async function installNativeAppHandlers() {
  const appPlugin = window.Capacitor?.Plugins?.App;
  window.addEventListener('notice-note-mobile-back', handleMobileSystemBack);
  if (!appPlugin?.addListener) {
    document.addEventListener('visibilitychange', () => {
      handleMobileAppStateChange({ isActive: !document.hidden });
    });
    return;
  }

  try {
    if (!window.NoticeNoteAndroid) {
      await appPlugin.addListener('backButton', handleMobileSystemBack);
    }
    await appPlugin.addListener('appStateChange', handleMobileAppStateChange);
  } catch (error) {
    console.warn('注册原生应用监听失败:', error.message);
  }
}

async function setCurrentFolder(folderId, options = {}) {
  const { pushHistory = true, resetSearch = true } = options;
  currentFolderId = folderId || null;
  if (resetSearch) {
    searchInput.value = '';
  }
  await loadLibrary();
  if (pushHistory) {
    pushNavigationState(createListNavigationState());
  }
}

function applyNavigationState(state) {
  if (!isMobileNavigationState(state)) {
    return;
  }

  if (state.view === 'exit-guard') {
    if (isAtRootList() && Date.now() < exitPromptExpiresAt) {
      leaveAppOrPage();
      return;
    }
    noteOriginTab = 'notes';
    noteOriginCalendar = false;
    noteOriginScrollY = 0;
    showContentPanel();
    currentFolderId = null;
    searchInput.value = '';
    loadLibrary().catch((error) => {
      showToast(error.message || '读取本地文件失败');
    });
    showExitPrompt();
    window.history.pushState(createListNavigationState(), document.title);
    return;
  }

  isApplyingNavigationState = true;
  if (state.view === 'note' && state.noteId) {
    currentFolderId = state.folderId || null;
    openNote(state.noteId, {
      pushHistory: false,
      originTab: state.originTab || 'notes'
    }).catch((error) => {
      showContentPanel();
      showToast(error.message || '读取本地文件失败');
    }).finally(() => {
      isApplyingNavigationState = false;
    });
    return;
  }

  // 从提醒/日记打开的笔记，历史回退也回到来源 Tab，而不是笔记列表
  if (noteOriginTab !== 'notes') {
    const originTab = noteOriginTab;
    const originCalendar = noteOriginCalendar;
    noteOriginTab = 'notes';
    noteOriginCalendar = false;
    noteOriginScrollY = 0;
    window.NoticeNoteTabs?.switchTab?.(originTab);
    if (originCalendar && typeof calOpen === 'function') {
      calOpen();
    }
    isApplyingNavigationState = false;
    return;
  }

  showContentPanel();
  const targetFolderId = state.folderId || null;
  const targetFolder = targetFolderId ? getFolderById(targetFolderId) : null;
  // 手机端离线包是明文、没有真正的锁：normalizeMobileFolder 已把 isUnlocked 恒置 false，
  // unlockFolder 也不再校验密码、恒返回 true。这里让 isProtected 目录复用统一的 openFolder
  // 导航流程，行为上等价于不拦截（直接进入该目录），并不是还有一道密码锁。
  if (targetFolder?.isProtected) {
    isApplyingNavigationState = true;
    openFolder(targetFolderId, { pushHistory: false }).then((opened) => {
      if (!opened) {
        return setCurrentFolder(null, { pushHistory: false });
      }
    }).finally(() => {
      isApplyingNavigationState = false;
    });
    return;
  }
  currentFolderId = targetFolderId;
  loadLibrary().catch((error) => {
    showToast(error.message || '读取本地文件失败');
  }).finally(() => {
    isApplyingNavigationState = false;
  });
}

async function unlockFolder(folderId) {
  // 手机端离线包始终是明文：密码目录的内容已随包一起导入，没有密码校验、也没有「解锁」状态。
  // 保留 folderId 参数与既有调用点，仅为统一导航流程，直接进入即可。
  return true;
}

async function relockFoldersOnNavigate(targetFolderId) {
  return targetFolderId;
}

async function openFolder(folderId, options = {}) {
  const { pushHistory = true, resetSearch = true } = options;
  await relockFoldersOnNavigate(folderId);
  if (folderId) {
    const unlocked = await unlockFolder(folderId);
    if (!unlocked) {
      return false;
    }
  }
  await setCurrentFolder(folderId, { pushHistory, resetSearch });
  return true;
}

function formatDateTime(value) {
  if (!value) {
    return '未知时间';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function isSafeUrl(value) {
  return /^(https?:|mailto:|tel:|file:|data:|blob:|\/|#)/i.test(String(value || '').trim());
}

function resolveImageUrl(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('mobile-image://')) {
    const relPath = trimmed.slice('mobile-image://'.length);
    return offlineAssetUrls.get(decodeURIComponent(relPath)) || '';
  }
  return trimmed;
}

function renderInlineMarkdown(text) {
  const placeholders = [];
  let value = escapeHtml(text);

  // {{ ... }} 糊住块优先抽成占位符：与 PC 一致的「视觉遮挡、点击展开」语义。
  // 抽离后真实内容只存在于 placeholders 里，不会被后续代码/链接/粗体/斜体正则二次改写。
  // splitClozeSegments 跑在已 escapeHtml 的文本上，{{ }} 不跨行（与 PC 一致）。
  const clozeParts = [];
  for (const segment of splitClozeSegments(value)) {
    if (segment.type === 'cloze') {
      const key = `\u0000${placeholders.length}\u0000`;
      // segment.value 已 HTML 转义，只需补转义反引号（不重复 escapeHtml，避免实体被二次转义）。
      const content = segment.value.replace(/`/g, '&#96;');
      placeholders.push(`<span class="cloze" data-cloze="${content}" role="button" tabindex="0">点击查看</span>`);
      clozeParts.push(key);
    } else {
      clozeParts.push(segment.value);
    }
  }
  value = clozeParts.join('');

  value = value.replace(/`([^`]+)`/g, (_match, code) => {
    const key = `\u0000${placeholders.length}\u0000`;
    placeholders.push(`<code>${code}</code>`);
    return key;
  });

  value = value.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, url) => {
    const key = `\u0000${placeholders.length}\u0000`;
    if (url.startsWith('mobile-image://')) {
      const resolvedUrl = resolveImageUrl(url);
      placeholders.push(`<img src="${escapeAttribute(resolvedUrl)}" alt="${escapeAttribute(alt)}" loading="lazy">`);
      return key;
    }
    const resolvedUrl = resolveImageUrl(url);
    const safeUrl = isSafeUrl(resolvedUrl) ? escapeAttribute(resolvedUrl) : '';
    placeholders.push(safeUrl
      ? `<img src="${safeUrl}" alt="${escapeAttribute(alt)}" loading="lazy">`
      : escapeHtml(alt));
    return key;
  });

  value = value.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, url) => {
    const safeUrl = isSafeUrl(url) ? escapeAttribute(url) : '';
    return safeUrl ? `<a href="${safeUrl}" target="_blank" rel="noreferrer">${label}</a>` : label;
  });

  value = value
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![a-zA-Z0-9])__([^_]+?)__(?![a-zA-Z0-9])/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(?<![a-zA-Z0-9])_([^_]+?)_(?![a-zA-Z0-9])/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');

  return value.replace(/\u0000(\d+)\u0000/g, (_match, index) => placeholders[Number(index)] || '');
}

function renderTable(lines) {
  const rows = lines.map((line) => {
    return line.trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  });
  const header = rows[0] || [];
  const body = rows.slice(2);
  const headerHtml = header.map((cell) => `<th>${renderInlineMarkdown(cell)}</th>`).join('');
  const bodyHtml = body
    .map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(cell)}</td>`).join('')}</tr>`)
    .join('');
  return `<div class="markdown-table-wrap"><table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`;
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function renderMarkdown(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let paragraph = [];
  let listType = null;
  let listItems = [];
  let quoteLines = [];
  let codeLines = [];
  let inCodeBlock = false;

  function flushParagraph() {
    if (paragraph.length === 0) return;
    html.push(`<p>${paragraph.map(renderInlineMarkdown).join('<br>')}</p>`);
    paragraph = [];
  }

  function flushList() {
    if (!listType) return;
    html.push(`<${listType}>${listItems.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</${listType}>`);
    listType = null;
    listItems = [];
  }

  function flushQuote() {
    if (quoteLines.length === 0) return;
    html.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`);
    quoteLines = [];
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      if (inCodeBlock) {
        html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        codeLines = [];
        inCodeBlock = false;
      } else {
        flushParagraph();
        flushList();
        flushQuote();
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      flushList();
      flushQuote();
      continue;
    }

    if (index + 1 < lines.length && trimmed.includes('|') && isTableSeparator(lines[index + 1])) {
      flushParagraph();
      flushList();
      flushQuote();
      const tableLines = [line, lines[index + 1]];
      index += 2;
      while (index < lines.length && lines[index].trim().includes('|')) {
        tableLines.push(lines[index]);
        index += 1;
      }
      index -= 1;
      html.push(renderTable(tableLines));
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      flushList();
      flushQuote();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      flushList();
      flushQuote();
      html.push('<hr>');
      continue;
    }

    const quote = trimmed.match(/^>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      flushList();
      quoteLines.push(quote[1]);
      continue;
    }

    const unordered = trimmed.match(/^[-*+]\s+(.+)$/);
    const ordered = trimmed.match(/^\d+\.\s+(.+)$/);
    if (unordered || ordered) {
      flushParagraph();
      flushQuote();
      const nextType = unordered ? 'ul' : 'ol';
      if (listType && listType !== nextType) {
        flushList();
      }
      listType = nextType;
      listItems.push((unordered || ordered)[1]);
      continue;
    }

    paragraph.push(trimmed);
  }

  if (inCodeBlock) {
    html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  flushParagraph();
  flushList();
  flushQuote();

  return html.join('\n');
}

function getFilteredNotes() {
  const keyword = searchInput.value.trim().toLocaleLowerCase('zh-CN');
  return (library.notes || []).filter((note) => {
    // 日记文件归日记/提醒管，浏览与搜索都不展示（镜像 PC）。
    if (note.isReviewFile) {
      return false;
    }
    if (keyword) {
      return [note.title, note.preview, note.folderPath, note.content]
        .some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(keyword));
    }
    return (note.folderId || null) === currentFolderId;
  });
}

function getFilteredResources() {
  const keyword = searchInput.value.trim().toLocaleLowerCase('zh-CN');
  return (library.resources || []).filter((file) => {
    if (file.isReviewFile) {
      return false;
    }
    if (keyword) {
      return [file.name, file.folderPath, file.typeLabel]
        .some((value) => String(value || '').toLocaleLowerCase('zh-CN').includes(keyword));
    }
    return (file.folderId || null) === currentFolderId;
  });
}

function getChildFolders(folderId) {
  return library.folders
    .filter((folder) => (folder.parentId || null) === folderId && !isReviewBrowseFolder(folder.id))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
}

function getFolderById(folderId) {
  return library.folders.find((folder) => folder.id === folderId) || null;
}

// 镜像 PC 侧边栏：日记文件夹（.study_notice）及其子目录不在浏览树里出现，
// 它们的内容只供日记/提醒使用。沿祖先链判断，子目录也一并隐藏。
function isReviewBrowseFolder(folderId) {
  let current = getFolderById(folderId);
  while (current) {
    if (current.isReviewFolder) {
      return true;
    }
    current = current.parentId ? getFolderById(current.parentId) : null;
  }
  return false;
}

function getFolderCounts(folderId) {
  const folder = getFolderById(folderId);
  return {
    folders: library.folders.filter((folder) => (folder.parentId || null) === folderId && !isReviewBrowseFolder(folder.id)).length,
    notes: folder?.noteCount || 0
  };
}

function getCurrentFolderTitle() {
  return currentFolderId ? getFolderById(currentFolderId)?.name || '未知目录' : '全部笔记';
}

// 顶部第一行：根目录显示「全部笔记」+ 同步 / 设置；
// 进了文件夹就只留居中的文件夹名 + 「⋯」菜单（同步 / 设置收进去）。
// 面包屑整条已拆掉（2026-12-04 用户要求），退出文件夹走系统返回键。
function renderViewHead() {
  const inFolder = Boolean(currentFolderId);
  contentTools?.classList.toggle('is-folder', inFolder);
  if (viewTitle) {
    viewTitle.textContent = getCurrentFolderTitle();
  }
  if (viewMoreButton) {
    viewMoreButton.hidden = !inFolder;
    viewMoreButton.setAttribute('aria-expanded', String(inFolder && !viewMoreMenu?.hidden));
  }
  if (viewBackButton) {
    viewBackButton.hidden = !inFolder;
  }
  if (syncButton) {
    syncButton.hidden = inFolder;
  }
  if (msettingsButton) {
    msettingsButton.hidden = inFolder;
  }
  if (!inFolder) {
    closeViewMenu();
  }
}

function closeViewMenu() {
  if (!viewMoreMenu || viewMoreMenu.hidden) {
    return;
  }
  viewMoreMenu.hidden = true;
  viewMoreButton?.setAttribute('aria-expanded', 'false');
}

function toggleViewMenu() {
  if (!viewMoreMenu) {
    return;
  }
  const nextOpen = viewMoreMenu.hidden;
  viewMoreMenu.hidden = !nextOpen;
  viewMoreButton?.setAttribute('aria-expanded', String(nextOpen));
}

function renderFolderCard(folder) {
  const counts = getFolderCounts(folder.id);
  const button = document.createElement('button');
  button.className = 'folder-card';
  button.type = 'button';
  button.dataset.folderId = folder.id;

  const icon = document.createElement('span');
  icon.className = 'folder-icon';
  icon.textContent = '📁';

  const name = document.createElement('strong');
  name.textContent = folder.name || '未命名文件夹';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'folder-title-wrap';
  titleWrap.append(name);

  if (folder.isProtected) {
    // 离线包是明文，手机端没有密码保护：用文字徽章如实说明，不再显示开锁/闭锁 SVG。
    const badge = document.createElement('span');
    badge.className = 'folder-lock-badge is-plaintext';
    badge.title = '密码目录在离线包中是明文，手机端没有密码保护';
    badge.textContent = '此离线包未加密';
    titleWrap.append(badge);
  }

  const stats = document.createElement('div');
  stats.className = 'folder-stats';
  const folderCount = document.createElement('span');
  folderCount.textContent = `夹 ${counts.folders}`;
  const noteCount = document.createElement('span');
  noteCount.textContent = `文 ${counts.notes}`;
  stats.append(folderCount, noteCount);

  button.append(icon, titleWrap, stats);
  return button;
}

function renderNoteCard(note, compact = false) {
  const button = document.createElement('button');
  button.className = compact ? 'note-card compact-note' : 'note-card';
  button.type = 'button';
  button.dataset.noteId = note.id;

  const title = document.createElement('h3');
  title.textContent = note.title || '未命名笔记';

  const meta = document.createElement('div');
  meta.className = 'note-meta';
  const folderMeta = document.createElement('span');
  folderMeta.textContent = compact ? 'MD' : note.folderPath || '全部笔记';
  const updatedMeta = document.createElement('span');
  updatedMeta.textContent = compact ? `修改 ${formatDateTime(note.updatedAt)}` : `更新 ${formatDateTime(note.updatedAt)}`;
  meta.append(folderMeta, updatedMeta);

  const preview = document.createElement('p');
  preview.className = 'note-preview';
  preview.textContent = note.preview || '没有正文预览';

  button.append(title, meta, preview);
  return button;
}

// 手机端能否在页面内预览：只认 mime，缺 mime 时按扩展名兜底（旧离线包没带 mimeType）。
// 卡片文案和点击行为都走这里——PC 的 file.canOpen 是「电脑上能不能打开」，
// 图片/PDF/Word/Excel 全是 true，拿它判断手机就会出现「点开能看、卡片写着暂不预览」。
function canPreviewResourceOnMobile({ mimeType, name } = {}) {
  if (isPreviewableResourceMime(mimeType)) {
    return true;
  }
  return !mimeType && /\.(png|jpe?g|gif|webp|bmp)$/i.test(String(name || ''));
}

function renderResourceCard(file) {
  const button = document.createElement('button');
  button.className = 'note-card resource-card';
  button.type = 'button';
  button.dataset.assetSource = file.localAssetPath;
  button.dataset.resourceName = file.name;
  // 资源本身不带 mimeType，用 localAssetPath 关联到离线包 assets 里的同一份附件。
  const asset = (library.assets || []).find((item) => item.source === file.localAssetPath);
  button.dataset.resourceMime = asset?.mimeType || '';
  const previewable = canPreviewResourceOnMobile({ mimeType: asset?.mimeType, name: file.name });
  // 判定结果写进 dataset，点击时直接用，避免两处各算一次又算出两种答案
  button.dataset.resourcePreview = previewable ? '1' : '';

  const title = document.createElement('h3');
  title.textContent = file.name;
  const meta = document.createElement('div');
  meta.className = 'note-meta';
  const type = document.createElement('span');
  type.textContent = file.typeLabel || 'FILE';
  const size = document.createElement('span');
  size.textContent = `${Math.max(1, Math.round((file.size || 0) / 1024))} KB · 本地`;
  meta.append(type, size);
  const preview = document.createElement('p');
  preview.className = 'note-preview';
  preview.textContent = previewable
    ? '文件已保存到手机本地，点击可预览'
    : '文件已保存到手机本地，手机端暂不预览';
  button.append(title, meta, preview);
  return button;
}

function renderEmptyState(message) {
  const emptyState = document.createElement('div');
  emptyState.className = 'empty-state';
  emptyState.textContent = message;
  noteList.append(emptyState);
}

function renderDisconnectedState(message = '点右上角「同步」配对电脑，或在「设置 → 离线包」里导入。') {
  library = null;
  currentFolderId = null;
  renderViewHead();
  noteList.innerHTML = '';
  renderEmptyState(message);
}

function renderLibrary() {
  if (!library) {
    renderViewHead();
    noteList.innerHTML = '';
    return;
  }

  const keyword = searchInput.value.trim();
  const notes = getFilteredNotes();
  const resources = getFilteredResources();
  const childFolders = keyword ? [] : getChildFolders(currentFolderId);
  renderViewHead();
  noteList.innerHTML = '';

  for (const folder of childFolders) {
    noteList.append(renderFolderCard(folder));
  }

  if (notes.length === 0 && resources.length === 0) {
    if (childFolders.length > 0) {
      return;
    }
    renderEmptyState(keyword
      ? '没有找到匹配的笔记，换个关键词试试。'
      : '当前目录还没有文件。');
    return;
  }

  for (const note of notes) {
    noteList.append(renderNoteCard(note, !keyword));
  }
  for (const file of resources) {
    noteList.append(renderResourceCard(file));
  }
}

function renderOpenedNote(note, saved = false) {
  activeNote = note;
  noteFolder.textContent = `${note.folderPath || '全部笔记'} · 更新 ${formatDateTime(note.updatedAt)}${saved ? ' · 已保存' : ''}`;
  noteTitle.textContent = note.title || '未命名笔记';
  noteContent.innerHTML = renderMarkdown(note.content || '');
  noteView.hidden = false;
}

async function openNote(noteId, options = {}) {
  const { pushHistory = true, originTab = 'notes', originCalendar = false } = options;
  noteOriginTab = originTab;
  noteOriginCalendar = originCalendar;
  // 只有用户从别的 Tab 主动点进来时才记滚动位置；历史回放不该覆盖它
  if (pushHistory) {
    noteOriginScrollY = originTab === 'notes' ? 0 : window.scrollY;
  }
  const note = (library?.notes || []).find((item) => item.id === noteId);
  if (!note) {
    throw new Error('手机本地没有这个文件，请重新导入离线包');
  }
  renderOpenedNote(note);
  showNoteDetailPanel();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  renderLibrary();
  if (pushHistory) {
    pushNavigationState(createNoteNavigationState(noteId));
  }
}

async function loadLibrary() {
  const requestId = ++libraryRequestId;
  // 以前这里是 showContentPanel()：回到前台重新读库会把日历 Tab 顶成笔记列表，
  // 也会把正在看的笔记详情页收掉。改为只保证笔记列表可见，不越权切视图。
  ensureNotesPanelVisible();
  const nextLibrary = NoticeNoteStore.getLibrary() || library || await loadOfflineSnapshot();
  if (requestId !== libraryRequestId) {
    return;
  }
  if (!nextLibrary) {
    renderDisconnectedState('还没有内容：点右上角「同步」配对电脑拉取，或「导入文件」选择离线包。');
    return;
  }
  library = nextLibrary;
  NoticeNoteStore.setLibrary(nextLibrary);
  if (currentFolderId && !getFolderById(currentFolderId)) {
    currentFolderId = null;
  }
  renderLibrary();
}

installNavigationHistory();
installNativeAppHandlers();

importPackageButton.addEventListener('click', () => {
  packageFileInput.click();
});

packageFileInput.addEventListener('change', () => {
  const file = packageFileInput.files?.[0];
  if (file) {
    importMobilePackage(file).catch(() => {});
  }
});

noteBackButton.addEventListener('click', () => {
  closeNoteDetail();
});

// 文件夹页左上角的返回：和系统返回键走同一条路径（navigateToParentFolder 用
// pushHistory:false，所以这里要手动把历史栈的当前项替换成列表态）。
viewBackButton?.addEventListener('click', () => {
  if (!currentFolderId) {
    return;
  }
  navigateToParentFolder()
    .then((opened) => {
      if (opened) {
        replaceNavigationState(createListNavigationState());
      }
    })
    .catch((error) => {
      showToast(error.message || '返回操作失败');
    });
});

searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    loadLibrary().catch((error) => {
      showToast(error.message || '读取本地文件失败');
    });
  }, 300);
});

window.addEventListener('popstate', (event) => {
  const state = event.state;
  const targetFolderId = isMobileNavigationState(state)
    && (state.view === 'list' || state.view === 'note')
    ? state.folderId || null
    : null;
  relockFoldersOnNavigate(targetFolderId)
    .catch((error) => {
      showToast(error.message || '读取本地文件失败');
    })
    .finally(() => {
      applyNavigationState(state);
    });
});

// 资源打开逻辑抽成全局函数：笔记列表、日历、回顾页共用同一套行为。
function openResourceCard(resourceCard) {
  const url = offlineAssetUrls.get(resourceCard.dataset.assetSource);
  if (!url) {
    alert('手机本地文件不存在，请重新同步或导入离线包。');
    return;
  }
  // Android WebView 里打开新窗口的方式不可用：图片走页面内 lightbox，其余资源明确提示仅保存不预览。
  // 判定优先读卡片渲染时写好的 dataset，和文案保证同一答案；老卡片/其它入口再兜底算一次。
  const previewable = resourceCard.dataset.resourcePreview === '1'
    || canPreviewResourceOnMobile({
      mimeType: resourceCard.dataset.resourceMime,
      name: resourceCard.dataset.resourceName,
    });
  if (previewable) {
    openImageLightbox({
      src: url,
      currentSrc: url,
      alt: resourceCard.dataset.resourceName
    });
  } else {
    alert('该文件已保存在手机本地，手机端暂不预览，请在电脑端打开。');
  }
}

noteList.addEventListener('click', (event) => {
  const folderCard = event.target.closest('.folder-card');
  if (folderCard) {
    openFolder(folderCard.dataset.folderId).catch((error) => {
      showToast(error.message || '读取本地文件失败');
    });
    return;
  }

  const resourceCard = event.target.closest('.resource-card');
  if (resourceCard) {
    openResourceCard(resourceCard);
    return;
  }

  const card = event.target.closest('.note-card');
  if (!card) {
    return;
  }

  openNote(card.dataset.noteId).catch((error) => {
    showToast(error.message || '读取本地文件失败');
  });
});

noteContent.addEventListener('click', (event) => {
  const cloze = event.target.closest?.('.cloze');
  if (cloze) {
    // 切换显示/隐藏真实内容；textContent 写回不会把 data 里的原文当 HTML 执行。
    const revealed = cloze.classList.toggle('is-revealed');
    cloze.textContent = revealed ? (cloze.dataset.cloze || '') : '点击查看';
    return;
  }
  const image = event.target.closest?.('img');
  if (!image) {
    return;
  }
  event.preventDefault();
  openImageLightbox(image);
});

closeImageLightboxButton.addEventListener('click', closeImageLightbox);
zoomOutImageLightboxButton.addEventListener('click', () => changeImageLightboxZoom(-0.25));
zoomInImageLightboxButton.addEventListener('click', () => changeImageLightboxZoom(0.25));
imageLightbox.addEventListener('click', (event) => {
  if (event.target === imageLightbox) {
    closeImageLightbox();
  }
});
imageLightbox.addEventListener('wheel', (event) => {
  if (imageLightbox.hidden || event.deltaY === 0) {
    return;
  }
  event.preventDefault();
  changeImageLightboxZoom(event.deltaY < 0 ? 0.15 : -0.15);
}, { passive: false });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !imageLightbox.hidden) {
    event.preventDefault();
    closeImageLightbox();
  }
});

// ---- 键盘避让 ----
// Android WebView 走 adjustResize：键盘弹出时 window.innerHeight 直接变小。
// 底部 Tab 是 position:fixed; bottom:0，会跟着弹到键盘上沿，
// 白占一截还把作答框和「提交判定」按钮挤到键盘边上。这里检测高度缩水后让 Tab 让位。
// 阈值取 150：手机键盘一般占 250~300px，留足余量；
// 又高于横竖屏切换造成的视口差（约 120px），避免转屏后误判成键盘。
const KEYBOARD_SHRINK_THRESHOLD = 150;
let viewportBaseline = window.innerHeight;
let keyboardOpen = false;

function isTextEntryFocused() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  // 点按钮 / 文件选择不会弹键盘，别把它们当输入
  return !['button', 'checkbox', 'radio', 'file', 'range', 'submit', 'color'].includes(el.type);
}

function syncKeyboardLayout() {
  const shrinking = viewportBaseline - window.innerHeight > KEYBOARD_SHRINK_THRESHOLD;
  // 只有在输入框聚焦时才认为键盘弹了，桌面拖动窗口大小不会误触发
  const open = shrinking && (keyboardOpen || isTextEntryFocused());
  if (!open && !isTextEntryFocused()) {
    // 键盘关着、也没有焦点时，当前高度才是可信基线（转屏、切 Tab 都会变）
    viewportBaseline = window.innerHeight;
  }
  if (open === keyboardOpen) return;
  keyboardOpen = open;
  document.body.classList.toggle('is-keyboard-open', open);
  if (!open) return;
  // 键盘动画结束后再滚，否则量到的还是旧高度
  const el = document.activeElement;
  if (el && typeof el.scrollIntoView === 'function') {
    setTimeout(() => el.scrollIntoView({ block: 'nearest' }), 180);
  }
}

window.addEventListener('resize', syncKeyboardLayout);
window.addEventListener('orientationchange', () => {
  setTimeout(() => {
    viewportBaseline = window.innerHeight;
    keyboardOpen = false;
    document.body.classList.remove('is-keyboard-open');
  }, 300);
});
document.addEventListener('focusin', () => setTimeout(syncKeyboardLayout, 120));
document.addEventListener('focusout', () => setTimeout(syncKeyboardLayout, 180));

// ---- 顶部工具条的实底时机 ----
// 静止时保持透明，跟页面顶部的光斑连成一片；等它真的贴住视口顶再落实底。
// 不这么做只有两种坏结果：一直半透明 → 卡片滑上来在搜索框里透出灰影；
// 一直实底 → 静止状态下头顶多一条和页面渐变对不上的色带。
let toolsSurfaceFrame = 0;

function syncContentToolsSurface() {
  toolsSurfaceFrame = 0;
  if (!contentTools) return;
  // 粘性元素贴住后 rect.top 恒为 0，用几何判断比维护阈值稳：转屏、切 Tab 都不用重算。
  const stuck = !contentPanel.hidden && contentTools.getBoundingClientRect().top <= 0;
  document.body.classList.toggle('is-tools-stuck', stuck);
}

window.addEventListener('scroll', () => {
  if (toolsSurfaceFrame) return;
  toolsSurfaceFrame = requestAnimationFrame(syncContentToolsSurface);
}, { passive: true });
window.addEventListener('resize', syncContentToolsSurface);

// 同步客户端落库后广播：笔记 Tab 刷新列表（其他 Tab 各自监听同一事件）。
window.addEventListener('nn-library-changed', () => {
  const next = NoticeNoteStore.getLibrary();
  if (next) {
    library = next;
    if (currentFolderId && !getFolderById(currentFolderId)) {
      currentFolderId = null;
    }
    renderLibrary();
  }
});

// ---- 原生 <dialog>：点外面的空白也能关 ----
// 手机上只有右上角一个 X 太难点；点遮罩关掉是弹框的默认预期。
// 不能用 target === dialog 判断：点弹框自己的内边距时 target 也是 dialog，
// 会把「点边缘」误当「点外面」。用坐标判断落点是否真的在弹框盒子外。
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog || !dialog.open) {
      return;
    }
    const rect = dialog.getBoundingClientRect();
    const outside = event.clientX < rect.left || event.clientX > rect.right
      || event.clientY < rect.top || event.clientY > rect.bottom;
    if (outside) {
      dialog.close();
    }
  });
}

loadLibrary().catch((error) => {
  showContentPanel();
  renderDisconnectedState(error.message || '读取手机本地文件失败');
});
