// DOM 元素引用（按 index.html 结构集中查询）
// 注意：本文件为经典脚本，顶层 const/let 处于页面全局词法环境，跨文件共享；请勿重复声明同名标识符。
const noteList = document.querySelector("#noteList");
const titleInput = document.querySelector("#titleInput");
const editorRoot = document.querySelector("#editorRoot");
const contentShell = document.querySelector("#contentShell");
const saveButton = document.querySelector("#saveButton");
const saveStatus = document.querySelector("#saveStatus");
const newNoteButton = document.querySelector("#newNoteButton");
const deleteNoteButton = document.querySelector("#deleteNoteButton");
const appToastHost = document.querySelector("#appToastHost");
const sidebar = document.querySelector("#sidebar");
const toggleSidebarButton = document.querySelector("#toggleSidebarButton");
const sidebarResizer = document.querySelector("#sidebarResizer");
const editorPanel = document.querySelector(".editor-panel");
const editorTopbar = document.querySelector("#editorTopbar");
const refreshButton = document.querySelector("#refreshButton");
const locateCurrentFileButton = document.querySelector(
  "#locateCurrentFileButton",
);
const settingsButton = document.querySelector("#settingsButton");
const settingsDialog = document.querySelector("#settingsDialog");
const closeSettingsDialogButton = document.querySelector(
  "#closeSettingsDialogButton",
);
const settingsMainView = document.querySelector("#settingsMainView");
const settingsThemePickerView = document.querySelector(
  "#settingsThemePickerView",
);
const openThemePickerButton = document.querySelector("#openThemePickerButton");
const backToSettingsMainButton = document.querySelector(
  "#backToSettingsMainButton",
);
const closeSettingsDialogButton2 = document.querySelector(
  "#closeSettingsDialogButton2",
);
const themePickerGrid = document.querySelector("#themePickerGrid");
const themePickerTabs = document.querySelectorAll(".theme-picker-tab");
const currentThemePreview = document.querySelector("#currentThemePreview");
const currentThemeName = document.querySelector("#currentThemeName");
const currentThemeDesc = document.querySelector("#currentThemeDesc");
const settingsStoragePath = document.querySelector("#settingsStoragePath");
const exportMobilePackageButton = document.querySelector(
  "#exportMobilePackageButton",
);
const exportMobilePackageStatus = document.querySelector(
  "#exportMobilePackageStatus",
);
// 设置里的 AI 判定配置
const aiJudgeEnabledInput = document.querySelector("#aiJudgeEnabledInput");
const aiJudgeBaseUrlInput = document.querySelector("#aiJudgeBaseUrlInput");
const aiJudgeModelInput = document.querySelector("#aiJudgeModelInput");
const aiJudgeApiKeyInput = document.querySelector("#aiJudgeApiKeyInput");
const testAiJudgeButton = document.querySelector("#testAiJudgeButton");
const saveAiJudgeButton = document.querySelector("#saveAiJudgeButton");
const aiJudgeStatus = document.querySelector("#aiJudgeStatus");
// 设置里的语音识别配置（留空即继承上面的判定配置）
const voiceAsrEndpointInput = document.querySelector("#voiceAsrEndpointInput");
const voiceAsrModelInput = document.querySelector("#voiceAsrModelInput");
const voiceAsrKeyInput = document.querySelector("#voiceAsrKeyInput");
const testVoiceAsrButton = document.querySelector("#testVoiceAsrButton");
const saveVoiceAsrButton = document.querySelector("#saveVoiceAsrButton");
const voiceAsrStatus = document.querySelector("#voiceAsrStatus");
// 设置里的局域网同步
const syncEnabledInput = document.querySelector("#syncEnabledInput");
const syncStatusText = document.querySelector("#syncStatusText");
const syncPairCodeDisplay = document.querySelector("#syncPairCodeDisplay");
const createSyncPairCodeButton = document.querySelector("#createSyncPairCodeButton");
const syncDeviceList = document.querySelector("#syncDeviceList");
// 设置里的文字大小（界面缩放）
const settingsZoomOptions = document.querySelector("#settingsZoomOptions");
const settingsZoomValue = document.querySelector("#settingsZoomValue");
const chooseStorageButton = document.querySelector("#chooseStorageButton");
const resetStorageButton = document.querySelector("#resetStorageButton");
const newMenuDropdown = document.querySelector("#newMenuDropdown");
const newNoteOption = document.querySelector("#newNoteOption");
const newFolderOption = document.querySelector("#newFolderOption");
const breadcrumb = document.querySelector("#breadcrumb");
const noteListSearch = document.querySelector("#noteListSearch");
const noteSearchInput = document.querySelector("#noteSearchInput");
const showAllFilesButton = document.querySelector("#showAllFilesButton");
const showDailyReviewButton = document.querySelector("#showDailyReviewButton");
const pdfViewer = document.querySelector("#pdfViewer");
const pdfTitle = document.querySelector("#pdfTitle");
const pdfMeta = document.querySelector("#pdfMeta");
const pdfPath = document.querySelector("#pdfPath");
const pdfPages = document.querySelector("#pdfPages");
const pdfPageCount = document.querySelector("#pdfPageCount");
const pdfZoomOut = document.querySelector("#pdfZoomOut");
const pdfZoomIn = document.querySelector("#pdfZoomIn");
const pdfZoomValue = document.querySelector("#pdfZoomValue");
const pdfOutline = document.querySelector("#pdfOutline");
const pdfOutlineList = document.querySelector("#pdfOutlineList");
const pdfOutlineToggle = document.querySelector("#pdfOutlineToggle");
const pdfOutlineResizer = document.querySelector("#pdfOutlineResizer");
const workspaceTabsRoot = document.querySelector("#workspaceTabs");
const notificationBell = document.querySelector("#notificationBell");
const notificationDot = document.querySelector("#notificationDot");
const notificationPanel = document.querySelector("#notificationPanel");
const notificationList = document.querySelector("#notificationList");
const fileViewer = document.querySelector("#fileViewer");
const fileViewerIcon = document.querySelector("#fileViewerIcon");
const fileViewerTitle = document.querySelector("#fileViewerTitle");
const fileViewerMeta = document.querySelector("#fileViewerMeta");
const fileViewerType = document.querySelector("#fileViewerType");
const fileViewerPath = document.querySelector("#fileViewerPath");
const fileViewerContent = document.querySelector("#fileViewerContent");
const fileViewerToast = document.querySelector("#fileViewerToast");
const fileViewerReadOnlyNotice = document.querySelector(
  "#fileViewerReadOnlyNotice",
);
const fileViewerActions = document.querySelector("#fileViewerActions");
const fileViewerOpenExternalButton = document.querySelector("#fileViewerOpenExternalButton");
let fileViewerToastTimer = null;
let skipNextFileReload = false;
const newDraftOption = document.querySelector("#newDraftOption");
const draftSaveDialog = document.querySelector("#draftSaveDialog");
const cancelDraftSaveDialogButton = document.querySelector("#cancelDraftSaveDialogButton");
const draftTitleInput = document.querySelector("#draftTitleInput");
const draftFolderSelect = document.querySelector("#draftFolderSelect");
const draftFileTypeSelect = document.querySelector("#draftFileTypeSelect");
const discardDraftButton = document.querySelector("#discardDraftButton");
const cancelDraftButton = document.querySelector("#cancelDraftButton");
const confirmSaveDraftButton = document.querySelector("#confirmSaveDraftButton");
const unsavedNoteDialog = document.querySelector("#unsavedNoteDialog");
const unsavedNoteDialogTitle = document.querySelector("#unsavedNoteDialogTitle");
const unsavedNoteDialogDesc = document.querySelector("#unsavedNoteDialogDesc");
const cancelUnsavedNoteDialogCloseButton = document.querySelector(
  "#cancelUnsavedNoteDialogCloseButton",
);
const discardUnsavedNoteButton = document.querySelector("#discardUnsavedNoteButton");
const cancelUnsavedNoteButton = document.querySelector("#cancelUnsavedNoteButton");
const confirmSaveUnsavedNoteButton = document.querySelector(
  "#confirmSaveUnsavedNoteButton",
);
const noteSavedBaselines = new Map();
const wordOutline = document.querySelector("#wordOutline");
const wordOutlineList = document.querySelector("#wordOutlineList");
const wordOutlineToggle = document.querySelector("#wordOutlineToggle");
const viewerSearchBar = document.querySelector("#viewerSearchBar");
const viewerSearchInput = document.querySelector("#viewerSearchInput");
const viewerSearchCount = document.querySelector("#viewerSearchCount");
const viewerSearchPrevious = document.querySelector("#viewerSearchPrevious");
const viewerSearchNext = document.querySelector("#viewerSearchNext");
const viewerSearchClose = document.querySelector("#viewerSearchClose");
const imageLightbox = document.querySelector("#imageLightbox");
const imageLightboxStage = document.querySelector("#imageLightboxStage");
const imageLightboxImage = document.querySelector("#imageLightboxImage");
const closeImageLightboxButton = document.querySelector(
  "#closeImageLightboxButton",
);
const zoomOutImageLightboxButton = document.querySelector(
  "#zoomOutImageLightboxButton",
);
const zoomInImageLightboxButton = document.querySelector(
  "#zoomInImageLightboxButton",
);
// 记忆卡视图（SM-2）
const showMemoryButton = document.querySelector("#showMemoryButton");
const memoryView = document.querySelector("#memoryView");
const memorySubtitle = document.querySelector("#memorySubtitle");
const memorySettingsButton = document.querySelector("#memorySettingsButton");
const memoryNewCardButton = document.querySelector("#memoryNewCardButton");
const memoryStatsBar = document.querySelector("#memoryStatsBar");
const memoryTypeBar = document.querySelector("#memoryTypeBar");
const memoryStudyPanel = document.querySelector("#memoryStudyPanel");
const memoryCardMeta = document.querySelector("#memoryCardMeta");
const memoryStageProgress = document.querySelector("#memoryStageProgress");
const memoryEditCardButton = document.querySelector("#memoryEditCardButton");
const memoryCardFront = document.querySelector("#memoryCardFront");
const memoryCardBack = document.querySelector("#memoryCardBack");
const memoryRevealButton = document.querySelector("#memoryRevealButton");
const memoryRatingBar = document.querySelector("#memoryRatingBar");
const memoryPreviewAgain = document.querySelector("#memoryPreviewAgain");
const memoryPreviewHard = document.querySelector("#memoryPreviewHard");
const memoryPreviewGood = document.querySelector("#memoryPreviewGood");
const memoryPreviewEasy = document.querySelector("#memoryPreviewEasy");
// AI 判定：作答输入、判定结果条、作答历史
const memoryAnswerZone = document.querySelector("#memoryAnswerZone");
const memoryAnswerInput = document.querySelector("#memoryAnswerInput");
const memoryAnswerHint = document.querySelector("#memoryAnswerHint");
const memoryAnswerSubmitButton = document.querySelector("#memoryAnswerSubmitButton");
// 语音作答：录音按钮、计时、状态、录音预览（播放 / 重新转写 / 放弃）
const memoryVoiceRecordButton = document.querySelector("#memoryVoiceRecordButton");
const memoryVoiceRecordLabel = document.querySelector("#memoryVoiceRecordLabel");
const memoryVoiceTimer = document.querySelector("#memoryVoiceTimer");
const memoryVoiceStatus = document.querySelector("#memoryVoiceStatus");
const memoryVoicePreview = document.querySelector("#memoryVoicePreview");
const memoryVoicePlayer = document.querySelector("#memoryVoicePlayer");
const memoryVoicePreviewMeta = document.querySelector("#memoryVoicePreviewMeta");
const memoryVoiceRetranscribeButton = document.querySelector("#memoryVoiceRetranscribeButton");
const memoryVoiceDiscardButton = document.querySelector("#memoryVoiceDiscardButton");
// 注意与 state 里的 memoryJudgeResult 区分：那个是数据，这个是结果条元素。
const memoryJudgeResultBar = document.querySelector("#memoryJudgeResult");
const memoryJudgeBadge = document.querySelector("#memoryJudgeBadge");
const memoryJudgeReason = document.querySelector("#memoryJudgeReason");
// 判定理由默认两行截断，长理由给个展开开关（见 styles.css 的 .memory-judge-reason）
const memoryJudgeReasonToggle = document.querySelector("#memoryJudgeReasonToggle");
const memoryJudgeRetryButton = document.querySelector("#memoryJudgeRetryButton");
const memoryJudgeOverrideButton = document.querySelector("#memoryJudgeOverrideButton");
const memoryJudgeNextButton = document.querySelector("#memoryJudgeNextButton");
// 背面审阅：模型认为卡片答案有误/不全时，给一版可替换的完整答案。
const memoryAnswerReview = document.querySelector("#memoryAnswerReview");
const memoryAnswerReviewBadge = document.querySelector("#memoryAnswerReviewBadge");
const memoryAnswerReviewNote = document.querySelector("#memoryAnswerReviewNote");
const memoryAnswerReviewText = document.querySelector("#memoryAnswerReviewText");
const memoryAnswerReviewCopy = document.querySelector("#memoryAnswerReviewCopy");
const memoryAnswerReviewEdit = document.querySelector("#memoryAnswerReviewEdit");
const memoryAnswerHistory = document.querySelector("#memoryAnswerHistory");
const memoryAnswerHistoryToggle = document.querySelector("#memoryAnswerHistoryToggle");
const memoryAnswerHistoryCount = document.querySelector("#memoryAnswerHistoryCount");
const memoryAnswerHistoryList = document.querySelector("#memoryAnswerHistoryList");
// 答案面对照：左标准答案、右我的作答，翻页切换历史里的某一次。
const memoryCompareBar = document.querySelector("#memoryCompareBar");
const memoryComparePrev = document.querySelector("#memoryComparePrev");
const memoryCompareNext = document.querySelector("#memoryCompareNext");
const memoryCompareIndex = document.querySelector("#memoryCompareIndex");
const memoryCompareCount = document.querySelector("#memoryCompareCount");
const memoryCompareAll = document.querySelector("#memoryCompareAll");
const memoryCompare = document.querySelector("#memoryCompare");
const memoryCompareMine = document.querySelector("#memoryCompareMine");
const memoryCompareRating = document.querySelector("#memoryCompareRating");
const memoryCompareText = document.querySelector("#memoryCompareText");
const memoryCompareReason = document.querySelector("#memoryCompareReason");
const memoryStudyHint = document.querySelector("#memoryStudyHint");
const memoryEditorPanel = document.querySelector("#memoryEditorPanel");
const memoryEditorTitle = document.querySelector("#memoryEditorTitle");
const memoryFrontInput = document.querySelector("#memoryFrontInput");
const memoryBackInput = document.querySelector("#memoryBackInput");
const memoryMnemonicInput = document.querySelector("#memoryMnemonicInput");
const memoryMnemonicButton = document.querySelector("#memoryMnemonicButton");
const memoryCardMnemonic = document.querySelector("#memoryCardMnemonic");
const memoryCardMnemonicText = document.querySelector("#memoryCardMnemonicText");
const memoryDeleteCardButton = document.querySelector("#memoryDeleteCardButton");
const memoryTypeChips = document.querySelector("#memoryTypeChips");
const memoryTypeInput = document.querySelector("#memoryTypeInput");
const memoryTypeSuggestions = document.querySelector("#memoryTypeSuggestions");
const memoryCancelEditButton = document.querySelector("#memoryCancelEditButton");
const memorySaveCardButton = document.querySelector("#memorySaveCardButton");
const memorySettingsPanel = document.querySelector("#memorySettingsPanel");
const memorySettingStudyOrder = document.querySelector("#memorySettingStudyOrder");
const memorySettingLearningSteps = document.querySelector("#memorySettingLearningSteps");
const memorySettingGraduatingInterval = document.querySelector("#memorySettingGraduatingInterval");
const memorySettingEasyInterval = document.querySelector("#memorySettingEasyInterval");
const memorySettingStartingEase = document.querySelector("#memorySettingStartingEase");
const memorySettingMaximumInterval = document.querySelector("#memorySettingMaximumInterval");
const memorySettingEasyBonus = document.querySelector("#memorySettingEasyBonus");
const memorySettingIntervalModifier = document.querySelector("#memorySettingIntervalModifier");
const memorySettingRelearningSteps = document.querySelector("#memorySettingRelearningSteps");
const memorySettingNewInterval = document.querySelector("#memorySettingNewInterval");
const memorySettingMinimumInterval = document.querySelector("#memorySettingMinimumInterval");
const memorySettingNewCardsPerDay = document.querySelector("#memorySettingNewCardsPerDay");
const memoryResetSettingsButton = document.querySelector("#memoryResetSettingsButton");
const memoryCancelSettingsButton = document.querySelector("#memoryCancelSettingsButton");
const memorySaveSettingsButton = document.querySelector("#memorySaveSettingsButton");
const memoryEmptyState = document.querySelector("#memoryEmptyState");
const memoryEmptyCreateButton = document.querySelector("#memoryEmptyCreateButton");
// 笔记右键「制作成记忆卡片」弹出的快速建卡框（与记忆视图的编辑器共用样式，状态各自独立）
const memoryQuickDialog = document.querySelector("#memoryQuickDialog");
const memoryQuickSource = document.querySelector("#memoryQuickSource");
const memoryQuickFront = document.querySelector("#memoryQuickFront");
const memoryQuickBack = document.querySelector("#memoryQuickBack");
const memoryQuickMnemonic = document.querySelector("#memoryQuickMnemonic");
const memoryQuickTypeChips = document.querySelector("#memoryQuickTypeChips");
const memoryQuickTypeInput = document.querySelector("#memoryQuickTypeInput");
const memoryQuickTypeSuggestions = document.querySelector("#memoryQuickTypeSuggestions");
const memoryQuickHint = document.querySelector("#memoryQuickHint");
const memoryQuickCloseButton = document.querySelector("#memoryQuickCloseButton");
const memoryQuickCancelButton = document.querySelector("#memoryQuickCancelButton");
const memoryQuickSaveButton = document.querySelector("#memoryQuickSaveButton");
// 学习页「助记」按钮弹出的就地编辑框
const memoryMnemonicDialog = document.querySelector("#memoryMnemonicDialog");
const memoryMnemonicSource = document.querySelector("#memoryMnemonicSource");
const memoryMnemonicTextarea = document.querySelector("#memoryMnemonicTextarea");
const memoryMnemonicCloseButton = document.querySelector("#memoryMnemonicCloseButton");
const memoryMnemonicCancelButton = document.querySelector("#memoryMnemonicCancelButton");
const memoryMnemonicSaveButton = document.querySelector("#memoryMnemonicSaveButton");

// 原生 confirm/alert 是模态窗口，关掉之后窗口拿不回系统焦点：
// document.hasFocus() 一直是 false，CodeMirror 就认为编辑器没聚焦 → 不画光标，
// 用户看到的是「删完文件/弹完提示后光标点不出来，要过一会儿才行」。
// 渲染层自己 window.focus() 实测无效（主进程不认），只能让主进程 focus 窗口 + webContents。
// 包在最前面统一处理，比在每个调用点补一句靠谱——项目里 confirm/alert 有二十多处。
(function patchNativeDialogsRefocus() {
  const refocus = () => window.noticeNote?.refocusWindow?.();

  const nativeConfirm = typeof window.confirm === "function"
    ? window.confirm.bind(window)
    : () => true;
  window.confirm = (message) => {
    try {
      return nativeConfirm(message);
    } finally {
      refocus();
    }
  };

  const nativeAlert = typeof window.alert === "function"
    ? window.alert.bind(window)
    : () => {};
  window.alert = (message) => {
    try {
      return nativeAlert(message);
    } finally {
      refocus();
    }
  };
})();

// 页面内确认框。删除笔记这种「确认完马上就要回到编辑器继续打字」的操作不能再走原生 confirm：
// 原生模态关掉后窗口拿不回系统焦点（见上面的补丁），只能靠主进程反复 focus 赌时机，
// 机器慢一点就全落在模态销毁之前，用户体感就是「删完光标点不出来」。
// 换成 <dialog> 后整条焦点链都在渲染进程里，不碰系统焦点。
const appConfirmDialog = document.querySelector("#appConfirmDialog");
const appConfirmTitle = document.querySelector("#appConfirmTitle");
const appConfirmMessage = document.querySelector("#appConfirmMessage");
const appConfirmOkButton = document.querySelector("#appConfirmOkButton");
const appConfirmCancelButton = document.querySelector("#appConfirmCancelButton");

let pendingAppConfirmResolve = null;

function resolveAppConfirm(result) {
  const resolve = pendingAppConfirmResolve;
  pendingAppConfirmResolve = null;
  if (appConfirmDialog?.open) {
    appConfirmDialog.close();
  }
  if (typeof resolve === "function") {
    resolve(result);
  }
}

function showAppConfirm({
  title = "确认",
  message = "",
  okText = "确定",
  cancelText = "取消",
} = {}) {
  if (!appConfirmDialog) {
    // 结构缺失时退回原生，至少不会静默吞掉确认
    return Promise.resolve(window.confirm(message));
  }
  // 上一次还没结算就又被调用：按取消结算，别留一个永远不 resolve 的 Promise
  resolveAppConfirm(false);
  if (appConfirmTitle) appConfirmTitle.textContent = title;
  if (appConfirmMessage) appConfirmMessage.textContent = message;
  if (appConfirmOkButton) appConfirmOkButton.textContent = okText;
  if (appConfirmCancelButton) appConfirmCancelButton.textContent = cancelText;
  appConfirmDialog.showModal();
  // 焦点默认落在「取消」：删除不可逆，连着敲回车不该直接把笔记删掉
  appConfirmCancelButton?.focus();
  return new Promise((resolve) => {
    pendingAppConfirmResolve = resolve;
  });
}
