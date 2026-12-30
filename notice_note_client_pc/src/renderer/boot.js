// 启动编排与全局事件接线
// 注意：本文件为经典脚本，顶层 const/let 处于页面全局词法环境，跨文件共享；请勿重复声明同名标识符。




































































































































































































// 启动画面：骨架沿用 DSH boot screen 的进度环（弧长 72°→288°），
// 配色和标识跟随当前主题；加载完成后淡出移除
const BOOT_ARC_MIN = 72;
const BOOT_ARC_SPAN = 216;
const BOOT_DISMISS_FADE_MS = 350;
let bootDismissed = false;

function setBootProgress(ratio) {
  const spinner = document.getElementById("bootSpinner");
  if (!spinner || bootDismissed) return;
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  spinner.style.setProperty("--boot-arc", `${Math.round(BOOT_ARC_MIN + clamped * BOOT_ARC_SPAN)}deg`);
}

function dismissBootScreen() {
  if (bootDismissed) return;
  bootDismissed = true;
  const boot = document.getElementById("bootScreen");
  if (!boot) return;
  setBootProgress(1);
  boot.classList.add("is-done");
  setTimeout(() => boot.remove(), BOOT_DISMISS_FADE_MS);
}

// 兜底：即使 boot() 中途异常，也保证启动画面一定消失
setTimeout(dismissBootScreen, 10000);

async function boot() {
  setSidebarCollapsed(readBooleanSetting(SIDEBAR_COLLAPSED_KEY));
  initSidebarResizer();
  initPdfOutlineResizer();
  createMarkdownEditor();
  setBootProgress(0.15);
  notes = sortNotes(await window.noticeNote.listNotes());
  for (const n of notes) {
    noteSavedBaselines.set(n.id, {
      title: n.title,
      content: n.content,
      reminders: JSON.parse(JSON.stringify(n.reminders || [])),
    });
  }
  setBootProgress(0.45);
  folders = await window.noticeNote.listFolders();
  pdfFiles = await window.noticeNote.listPdfs();
  resourceFiles = await window.noticeNote.listFiles();
  storageInfo = await window.noticeNote.getStorage();
  appSettings = await window.noticeNote.getSettings();
  setBootProgress(0.85);
  const restoredTitles = restoreNotesFromRecoveryLog();
  activeNoteId = null;
  workspaceTabs = [];
  activeWorkspaceTabKey = null;
  renderBreadcrumb();
  renderNoteList();
  renderEditor();
  renderReminderNotifications();
  loadDraftsFromStorage();
  if (restoredTitles.length > 0) {
    setTimeout(() => {
      alert(`已恢复 ${restoredTitles.length} 篇未保存笔记（未保存状态，请确认后保存）。`);
    }, 0);
  }

  window.noticeNote.onNotesChanged((nextNotes) => {
    mergeIncomingNotes(nextNotes);
    renderReminderNotifications();
  });

  window.noticeNote.onFoldersChanged((nextFolders) => {
    const activeFolderPath = getFolderNamePath(activeFolderId);
    folders = nextFolders;
    activeFolderId = resolveFolderIdByNamePath(activeFolderPath, folders);
    renderBreadcrumb();
    renderNoteList();
  });

  window.noticeNote.onPdfsChanged((nextPdfs) => {
    pdfFiles = nextPdfs;
    if (reconcileWorkspaceTabs()) {
      return;
    }

    if (activePdfId) {
      renderPdf();
    } else {
      renderNoteList();
    }
  });

  window.noticeNote.onFilesChanged((nextFiles) => {
    resourceFiles = nextFiles;
    pdfFiles = nextFiles.filter((file) => file.kind === "pdf");
    if (reconcileWorkspaceTabs()) {
      return;
    }

    if (activeResourceId) {
      if (skipNextFileReload) {
        skipNextFileReload = false;
        const file = resourceFiles.find((item) => item.id === activeResourceId);
        if (file) {
          fileViewerMeta.textContent = `${formatFileSize(file.size)} · 创建于 ${formatListDateTime(file.createdAt)} · 修改于 ${formatListDateTime(file.updatedAt)}`;
        }
      } else {
        renderResourceFile();
      }
    } else if (!activePdfId) {
      renderNoteList();
      renderWorkspaceTabs();
    }
  });

  window.noticeNote.onStorageChanged((nextStorageInfo) => {
    storageInfo = nextStorageInfo;
    renderStorageInfo();
  });

  window.noticeNote.onReminderFired((reminder) => {
    addReminderNotification(reminder);
  });

  // R2：启动时结算出的「错过的提醒」不靠主进程抢在页面加载前 send，
  // 而是订阅就绪后主动拉取；写入通知中心成功再 ack 清空，失败则下次启动仍能补。
  window.noticeNote.takePendingReminders?.()
    .then(async (notices) => {
      if (!Array.isArray(notices) || notices.length === 0) {
        return;
      }
      for (const notice of notices) {
        addReminderNotification(notice);
      }
      await window.noticeNote.ackPendingReminders?.();
    })
    .catch((error) => window.showErrorToast?.(error, "读取待发提醒失败"));

  // 系统通知点击后：切到日记模式并定位到这一天
  window.noticeNote.onDayReminderOpen((dayKey) => {
    if (!dayKey) {
      return;
    }
    activateReviewBrowser();
    selectReviewDay(dayKey);
  });

  // 天级提醒有变动时，同步刷新日记面板与提醒日历
  window.noticeNote.onDayRemindersChanged((data) => {
    appSettings = {
      ...(appSettings || {}),
      dayReminders: Array.isArray(data?.dayReminders) ? data.dayReminders : []
    };
    renderNoteList();
  });

  setBootProgress(1);
  dismissBootScreen();
}



titleInput.addEventListener("input", () => {
  const note = getActiveNote();
  if (note) {
    note.title = titleInput.value;
    updateNoteTitlePresentation(note);
  }
  queueSave();
});

saveButton.addEventListener("click", () => {
  saveActiveNote({ manual: true }).catch((error) => {
    console.error("手动保存笔记失败:", error);
    renderSaveStatus();
  });
});
newNoteButton.addEventListener("click", () => {
  newMenuDropdown.classList.toggle("is-open");
});
refreshButton.addEventListener("click", () => {
  refreshNotes().catch((error) => window.showErrorToast?.(error, "操作失败"));
});
settingsButton.addEventListener("click", () => {
  openSettings().catch((error) => window.showErrorToast?.(error, "操作失败"));
});
closeSettingsDialogButton.addEventListener("click", () => {
  settingsDialog.close();
});
// 点设置弹窗外面的遮罩空白也能关。手机上早就这样，桌面端对齐同一预期。
// 用坐标判断落点：点弹窗自身的边缘（padding 为 0，但有 1px 描边）时
// target 也是 dialog，只看 target 会把「点边缘」误当「点外面」。
settingsDialog.addEventListener("click", (event) => {
  if (event.target !== settingsDialog) {
    return;
  }
  const rect = settingsDialog.getBoundingClientRect();
  const outside = event.clientX < rect.left || event.clientX > rect.right
    || event.clientY < rect.top || event.clientY > rect.bottom;
  if (outside) {
    settingsDialog.close();
  }
});
saveAiJudgeButton?.addEventListener("click", () => {
  saveAiJudgeSettings().catch((error) => window.showErrorToast?.(error, "保存失败"));
});
testAiJudgeButton?.addEventListener("click", () => {
  testAiJudgeConnection().catch((error) => window.showErrorToast?.(error, "测试失败"));
});
saveVoiceAsrButton?.addEventListener("click", () => {
  saveVoiceSettings().catch((error) => window.showErrorToast?.(error, "保存失败"));
});
testVoiceAsrButton?.addEventListener("click", () => {
  testVoiceAsrConnection().catch((error) => window.showErrorToast?.(error, "测试失败"));
});
syncEnabledInput?.addEventListener("change", async () => {
  syncEnabledInput.disabled = true;
  try {
    syncStatus = await window.noticeNote.setSyncEnabled(syncEnabledInput.checked);
    renderSyncSettings();
  } catch (error) {
    window.showErrorToast?.(error, "同步开关切换失败");
    syncEnabledInput.checked = Boolean(syncStatus?.enabled);
  } finally {
    syncEnabledInput.disabled = false;
  }
});
createSyncPairCodeButton?.addEventListener("click", async () => {
  try {
    syncStatus = await window.noticeNote.createSyncPairCode();
    renderSyncSettings();
  } catch (error) {
    window.showErrorToast?.(error, "生成配对码失败");
  }
});
// 文字大小：点哪档就缩放并记住，不需要额外点保存
settingsZoomOptions?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-zoom]");
  if (!button) {
    return;
  }
  applyUiZoom(Number(button.dataset.zoom));
});
// 手机配对成功 / 设备被移除时主进程会广播；设置弹窗开着就即时刷新
window.noticeNote.onSyncChanged?.((status) => {
  syncStatus = status;
  if (settingsDialog?.open) {
    renderSyncSettings();
  }
});
exportMobilePackageButton.addEventListener("click", async () => {
  exportMobilePackageButton.disabled = true;
  try {
    while (true) {
      const lockedFolder = folders.find(
        (folder) => folder.isProtected && !folder.isUnlocked,
      );
      if (!lockedFolder) {
        break;
      }
      exportMobilePackageStatus.textContent = `请解锁密码保护目录「${lockedFolder.name}」`;
      const unlocked = await promptUnlockFolder(lockedFolder.id);
      if (!unlocked) {
        exportMobilePackageStatus.textContent = "已取消导出";
        return;
      }
    }

    exportMobilePackageStatus.textContent = "正在生成离线包...";
    const result = await window.noticeNote.exportMobilePackage();
    if (result.canceled) {
      exportMobilePackageStatus.textContent = "已取消导出";
      return;
    }
    exportMobilePackageStatus.textContent = `已导出 ${result.noteCount} 篇笔记、${result.resourceCount} 个资料文件`;
  } catch (error) {
    const message = String(error.message || "导出失败").replace(
      /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/,
      "",
    );
    exportMobilePackageStatus.textContent = `导出失败：${message}`;
  } finally {
    exportMobilePackageButton.disabled = false;
  }
});
if (openThemePickerButton) {
  openThemePickerButton.addEventListener("click", () => {
    if (settingsMainView) settingsMainView.hidden = true;
    if (settingsThemePickerView) settingsThemePickerView.hidden = false;
    if (settingsDialog) settingsDialog.classList.add("is-picker-view");
    renderThemePickerGrid();
  });
}

if (backToSettingsMainButton) {
  backToSettingsMainButton.addEventListener("click", () => {
    if (settingsMainView) settingsMainView.hidden = false;
    if (settingsThemePickerView) settingsThemePickerView.hidden = true;
    if (settingsDialog) settingsDialog.classList.remove("is-picker-view");
  });
}

if (closeSettingsDialogButton2) {
  closeSettingsDialogButton2.addEventListener("click", () => {
    settingsDialog.close();
  });
}

themePickerTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    themePickerTabs.forEach((t) => t.classList.remove("is-active"));
    tab.classList.add("is-active");
    activeThemeCategory = tab.dataset.category || "all";
    renderThemePickerGrid();
  });
});
chooseStorageButton.addEventListener("click", async () => {
  chooseStorageButton.disabled = true;
  try {
    await flushPendingSave();
    const result = await window.noticeNote.chooseStorage();
    if (result?.storage) {
      storageInfo = result.storage;
      renderStorageInfo();
    }
  } catch (error) {
    console.error("更改存储位置失败:", error);
    alert(`更改存储位置失败：${getSaveErrorMessage(error)}`);
  } finally {
    chooseStorageButton.disabled = false;
  }
});
resetStorageButton.addEventListener("click", async () => {
  resetStorageButton.disabled = true;
  try {
    await flushPendingSave();
    const result = await window.noticeNote.resetStorage();
    if (result?.storage) {
      storageInfo = result.storage;
      renderStorageInfo();
    }
  } catch (error) {
    console.error("恢复默认存储位置失败:", error);
    alert(`恢复默认存储位置失败：${getSaveErrorMessage(error)}`);
  } finally {
    resetStorageButton.disabled = Boolean(storageInfo?.isDefault);
  }
});
showAllFilesButton.addEventListener("click", () => {
  closeMemoryView();
  openFolderWithAccessCheck(null).catch((error) => window.showErrorToast?.(error, "操作失败"));
});
showDailyReviewButton.addEventListener("click", () => {
  // 日记面板在侧边栏；按钮负责打开/激活它
  closeMemoryView();
  activateReviewBrowser();
});
showMemoryButton?.addEventListener("click", () => {
  openMemoryView().catch((error) => window.showErrorToast?.(error, "打开记忆卡失败"));
});

locateCurrentFileButton.addEventListener("click", () => {
  const tab = workspaceTabs.find((item) => {
    return getWorkspaceTabKey(item.type, item.id) === activeWorkspaceTabKey;
  });
  if (tab) {
    syncSidebarToWorkspaceTab(tab);
  }
});
newDraftOption.addEventListener("click", () => {
  newMenuDropdown.classList.remove("is-open");
  createDraft();
});
newNoteOption.addEventListener("click", () => {
  newMenuDropdown.classList.remove("is-open");
  createNote().catch((error) => window.showErrorToast?.(error, "操作失败"));
});
newFolderOption.addEventListener("click", () => {
  newMenuDropdown.classList.remove("is-open");
  createFolder().catch((error) => window.showErrorToast?.(error, "操作失败"));
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".new-menu")) {
    newMenuDropdown.classList.remove("is-open");
  }
  const dailyReviewRules = breadcrumb.querySelector(".daily-review-rules");
  if (dailyReviewRules && !e.target.closest(".daily-review-help-wrap")) {
    dailyReviewRules.hidden = true;
    breadcrumb
      .querySelector(".daily-review-help-button")
      ?.setAttribute("aria-expanded", "false");
  }
});
// 旧版「按单篇笔记提醒」配置弹窗已移除，提醒统一在日记面板按天设置。
deleteNoteButton.addEventListener("click", () => {
  deleteActiveNote().catch((error) => {
    console.error("删除笔记失败:", error);
    alert(error.message || "删除笔记失败");
  });
});
pdfZoomOut.addEventListener("click", () => {
  changePdfZoom(-0.1).catch((error) =>
    showPdfStatus(`PDF 渲染失败：${error.message}`, true),
  );
});
pdfZoomIn.addEventListener("click", () => {
  changePdfZoom(0.1).catch((error) =>
    showPdfStatus(`PDF 渲染失败：${error.message}`, true),
  );
});
pdfPages.addEventListener(
  "wheel",
  (event) => {
    if (!event.ctrlKey || event.deltaY === 0) {
      return;
    }

    event.preventDefault();
    const page = event.target.closest(".pdf-page");
    changePdfZoom(event.deltaY < 0 ? 0.1 : -0.1, {
      page,
      clientX: event.clientX,
      clientY: event.clientY,
    }).catch((error) => showPdfStatus(`PDF 渲染失败：${error.message}`, true));
  },
  { passive: false },
);
pdfPages.addEventListener("scroll", schedulePdfOutlineHighlight, {
  passive: true,
});
if (fileViewerOpenExternalButton) {
  fileViewerOpenExternalButton.addEventListener("click", openActiveFileExternal);
}

wordOutlineToggle.addEventListener("click", () => {
  const shouldShow = wordOutline.hidden;
  wordOutline.hidden = !shouldShow;
  wordOutlineToggle.classList.toggle("is-active", shouldShow);
  wordOutlineToggle.setAttribute("aria-expanded", String(shouldShow));
  if (shouldShow) {
    scheduleWordOutlineHighlight();
  }
});
fileViewerContent.addEventListener("scroll", scheduleWordOutlineHighlight, {
  passive: true,
});
fileViewerContent.addEventListener(
  "wheel",
  (event) => {
    if (
      !event.ctrlKey ||
      event.deltaY === 0 ||
      !event.target.closest(".file-preview-image")
    ) {
      return;
    }

    event.preventDefault();
    changeImageZoom(event.deltaY < 0 ? 0.1 : -0.1, event);
  },
  { passive: false },
);
noteSearchInput?.addEventListener("input", renderNoteList);
noteSearchInput?.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && noteSearchInput.value) {
    event.preventDefault();
    clearNoteListSearch();
    renderNoteList();
  }
});
viewerSearchInput.addEventListener("input", () => {
  // 大 PDF 文本层懒加载：输入关键词时先补齐未建页，再跑全文高亮。
  Promise.resolve(ensureAllPdfTextLayers()).then(updateViewerSearch);
});
viewerSearchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    moveViewerSearch(event.shiftKey ? -1 : 1);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeViewerSearch();
  }
});
viewerSearchPrevious.addEventListener("click", () => moveViewerSearch(-1));
viewerSearchNext.addEventListener("click", () => moveViewerSearch(1));
viewerSearchClose.addEventListener("click", closeViewerSearch);
document.addEventListener("keydown", (event) => {
  // 日记面板激活时，左右键按天翻页
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLocaleLowerCase("en-US") === "s"
  ) {
    event.preventDefault();
    if (activeDraftId) {
      saveActiveNote({ manual: true }).catch((error) => {
        console.error("保存草稿失败:", error);
      });
    } else if (activeNoteId) {
      saveActiveNote({ manual: true }).catch((error) => {
        console.error("手动保存笔记失败:", error);
        renderSaveStatus();
      });
    }
  } else if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLocaleLowerCase("en-US") === "f" &&
    getViewerSearchRoot()
  ) {
    event.preventDefault();
    openViewerSearch();
  }
});
pdfOutlineToggle.addEventListener("click", () => {
  pdfOutline.hidden = !pdfOutline.hidden;
  pdfOutlineToggle.classList.toggle("is-active", !pdfOutline.hidden);
  if (!pdfOutline.hidden) {
    schedulePdfOutlineHighlight();
  }
});
notificationBell.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleNotificationPanel();
});
notificationPanel.addEventListener("click", (event) => {
  event.stopPropagation();
});
toggleSidebarButton.addEventListener("click", () => {
  setSidebarCollapsed(!sidebar.classList.contains("is-collapsed"));
});
// Right-click context menu on note list
noteList.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const entry = getContextMenuEntry(e.target);
  if (entry) {
    showContextMenu(e.clientX, e.clientY, entry);
    return;
  }
  // 空白区的菜单只有「在当前文件夹里新建」。
  // 提醒是格子、日记是聚合视图，都没有这个落点，点了会建到别处去，所以不弹。
  if (sidebarViewMode !== "all") {
    return;
  }
  showContextMenu(e.clientX, e.clientY, null);
});

workspaceTabsRoot.addEventListener("contextmenu", (e) => {
  const tab = e.target.closest(".workspace-tab");
  if (!tab?.dataset.tabKey) {
    return;
  }

  e.preventDefault();
  showWorkspaceTabContextMenu(e.clientX, e.clientY, tab.dataset.tabKey);
});

document.addEventListener("click", (e) => {
  if (contextMenu && !contextMenu.contains(e.target)) {
    hideContextMenu();
  }
  if (!notificationPanel.hidden && !e.target.closest(".notification-center")) {
    notificationPanel.hidden = true;
  }
});

if (editorPanel) {
  editorPanel.addEventListener("contextmenu", (event) => {
    if (event.target.closest("button, select, a, dialog")) {
      return;
    }
    if (
      event.target.closest(
        ".cm-rendered-image img, .cm-image-preview-below img",
      )
    ) {
      return;
    }
    if (
      event.target.closest(
        ".cm-table-column-menu-button, .cm-table-row-menu-button, .cm-table-column-menu",
      )
    ) {
      return;
    }

    event.preventDefault();
    showEditorContextMenu(event.clientX, event.clientY, event.target);
  });
}

document.addEventListener("contextmenu", (event) => {
  const image = event.target.closest?.(
    ".cm-rendered-image img, .cm-image-preview-below img",
  );
  if (!image) {
    return;
  }
  event.preventDefault();

  const imageSrc = image.src || "";
  if (!imageSrc.startsWith("file:")) {
    return;
  }

  hideContextMenu();
  contextMenu = document.createElement("div");
  contextMenu.className = "context-menu";
  contextMenu.style.left = `${event.clientX}px`;
  contextMenu.style.top = `${event.clientY}px`;
  contextMenu.append(
    createContextMenuItem("复制图片", async () => {
      hideContextMenu();
      const success = await window.noticeNote.copyImage({ imageUrl: imageSrc });
      if (!success) {
        alert("复制图片失败");
      }
    }),
    createContextMenuItem("删除图片", async () => {
      hideContextMenu();
      const confirmed = await showAppConfirm({
        title: "删除图片",
        message: "确定从笔记中移除这张图片，并将图片文件移到回收站吗？",
        okText: "移除并删除",
      });
      if (!confirmed) {
        return;
      }
      if (markdownEditor && activeNoteId) {
        const previousContent = markdownEditor.getMarkdown();
        const removed = markdownEditor.removeImageByUrl?.(imageSrc);
        if (!removed) {
          const content = markdownEditor.getMarkdown();
          const lines = content.split("\n");
          const filteredLines = lines.filter((line) => {
            const imgMatch = line.match(/!\[[^\]]*\]\(([^)]+)\)/);
            if (!imgMatch) {
              return true;
            }
            const url = imgMatch[1].trim();
            return url !== imageSrc;
          });
          const newContent = filteredLines.join("\n");
          markdownEditor.setMarkdown(newContent);
        }
        const note = getActiveNote();
        if (note) {
          note.content = normalizeEditorContent(
            markdownEditor.getMarkdown(),
            note,
          );
          markNoteDirty(note, { schedule: false });
          try {
            await requestNoteSave(note.id);
          } catch (error) {
            markdownEditor.setMarkdown(previousContent);
            note.content = normalizeEditorContent(previousContent, note);
            markNoteDirty(note);
            alert(`移除图片引用失败：${getSaveErrorMessage(error)}`);
            return;
          }
        }
      }
      const success = await window.noticeNote.deleteImage({
        imageUrl: imageSrc,
        noteId: activeNoteId,
      });
      if (!success) {
        alert("图片已从笔记移除，但图片文件仍保留在内部存储中");
      }
    }),
  );
  document.body.append(contextMenu);

  const rect = contextMenu.getBoundingClientRect();
  if (rect.right > window.innerWidth) {
    contextMenu.style.left = `${event.clientX - rect.width}px`;
  }
  if (rect.bottom > window.innerHeight) {
    contextMenu.style.top = `${event.clientY - rect.height}px`;
  }
});

document.addEventListener("click", (event) => {
  const image = event.target.closest?.(
    ".cm-rendered-image img, .cm-image-preview-below img, .word-preview img, .file-preview-image",
  );
  if (!image) {
    return;
  }
  event.preventDefault();
  openImageLightbox(image);
});

closeImageLightboxButton.addEventListener("click", closeImageLightbox);
zoomOutImageLightboxButton.addEventListener("click", () =>
  changeImageLightboxZoom(-0.25),
);
zoomInImageLightboxButton.addEventListener("click", () =>
  changeImageLightboxZoom(0.25),
);
imageLightbox.addEventListener("click", (event) => {
  if (event.target === imageLightbox) {
    closeImageLightbox();
  }
});
imageLightbox.addEventListener(
  "wheel",
  (event) => {
    if (imageLightbox.hidden || event.deltaY === 0) {
      return;
    }
    event.preventDefault();
    changeImageLightboxZoom(event.deltaY < 0 ? 0.15 : -0.15);
  },
  { passive: false },
);

document.addEventListener("keydown", (e) => {
  if (!imageLightbox.hidden && e.key === "Tab") {
    trapImageLightboxFocus(e);
    return;
  }
  if (e.key === "Escape") {
    if (!imageLightbox.hidden) {
      e.preventDefault();
      closeImageLightbox();
      return;
    }
    hideContextMenu();
    notificationPanel.hidden = true;
  }
});



confirmSaveDraftButton?.addEventListener("click", async () => {
  if (!pendingCloseDraftId) return;
  const draft = draftsMap.get(pendingCloseDraftId);
  if (!draft) return;

  confirmSaveDraftButton.disabled = true;
  try {
    const selectedFolderId = draftFolderSelect.value || null;
    const title = draftTitleInput.value.trim() || "未命名笔记";
    const fileType = draftFileTypeSelect.value || "md";
    const content = draft.content || "";

    const newNote = await window.noticeNote.createNote(selectedFolderId);
    newNote.title = title;
    newNote.content = content;
    newNote.fileType = fileType;
    const savedNote = await window.noticeNote.saveNote(newNote);
    replaceNote(savedNote);

    const draftId = pendingCloseDraftId;
    const tabKey = pendingCloseTabKey;
    draftsMap.delete(draftId);

    const tabIndex = workspaceTabs.findIndex(
      (t) => getWorkspaceTabKey(t.type, t.id) === tabKey,
    );
    const noteTab = { type: "note", id: savedNote.id };
    if (tabIndex >= 0) {
      workspaceTabs[tabIndex] = noteTab;
    } else {
      workspaceTabs.push(noteTab);
    }

    draftSaveDialog.close();
    pendingCloseDraftId = null;
    pendingCloseTabKey = null;

    await activateWorkspaceTab("note", savedNote.id);
    renderNoteList();
    renderWorkspaceTabs();
    saveDraftsToStorage();
  } catch (err) {
    console.error("保存草稿失败:", err);
  } finally {
    confirmSaveDraftButton.disabled = false;
  }
});

discardDraftButton?.addEventListener("click", () => {
  if (!pendingCloseDraftId) return;
  const draftId = pendingCloseDraftId;
  const tabKey = pendingCloseTabKey;

  draftsMap.delete(draftId);
  const index = workspaceTabs.findIndex(
    (t) => getWorkspaceTabKey(t.type, t.id) === tabKey,
  );
  if (index >= 0) {
    workspaceTabs.splice(index, 1);
  }

  draftSaveDialog.close();
  pendingCloseDraftId = null;
  pendingCloseTabKey = null;

  if (activeWorkspaceTabKey === tabKey) {
    const nextTab = workspaceTabs[Math.min(index, workspaceTabs.length - 1)];
    if (nextTab) {
      showWorkspaceTab(nextTab);
    } else {
      activeWorkspaceTabKey = null;
      activeDraftId = null;
      activeNoteId = null;
      renderEditor();
    }
  } else {
    renderWorkspaceTabs();
  }
  saveDraftsToStorage();
});

window.addEventListener("beforeunload", () => {
  persistActiveNoteRecovery();
  flushDraftsToStorage();
});

// 主进程退出前的三段协议：问有多少未保存 -> 用户确认后保存 -> 收尾 flush。
// 以前托盘退出只等在途请求，dirty 笔记既不写盘也不提示，等于静默丢内容。
function getDirtyNotesForQuit() {
  const dirtyNotes = [];
  for (const [noteId, state] of noteSaveStates) {
    if (!state.dirty && !state.inflight && state.status !== "recovered") {
      continue;
    }
    const note = notes.find((item) => item.id === noteId);
    if (note) {
      dirtyNotes.push(note);
    }
  }
  return dirtyNotes;
}

window.noticeNoteGetDirtySummary = () => {
  const dirtyNotes = getDirtyNotesForQuit();
  const protectedDrafts = Array.from(draftsMap.values()).filter(
    isDraftInProtectedFolder,
  );
  return {
    count: dirtyNotes.length + protectedDrafts.length,
    protectedCount:
      dirtyNotes.filter(isNoteInProtectedFolder).length + protectedDrafts.length,
    draftCount: draftsMap.size,
  };
};

window.noticeNoteSaveAllForQuit = async () => {
  // 当前编辑器里的正文可能还没同步进 note 对象，先补上再保存。
  if (!activeDraftId && activeNoteId) {
    const note = notes.find((item) => item.id === activeNoteId);
    if (note) {
      note.title = titleInput.value;
      note.content = getEditorValue();
      markNoteDirty(note);
    }
  }

  // 密码目录草稿的正文刻意不落 localStorage，也没有自动保存入口，
  // 必须拦住「保存并退出」，让用户先手动保存，不能假装保存成功。
  const protectedDrafts = Array.from(draftsMap.values()).filter(
    isDraftInProtectedFolder,
  );
  if (protectedDrafts.length > 0) {
    window.showToast?.(
      "密码目录中的草稿无法自动保存，请先手动保存为笔记再退出",
      "error",
      8000,
    );
    return false;
  }

  const results = await Promise.allSettled(
    getDirtyNotesForQuit().map((note) => requestNoteSave(note.id)),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) {
    window.showErrorToast?.(failed.reason, "有笔记保存失败");
    return false;
  }
  flushDraftsToStorage();
  flushNoteRecovery();
  return true;
};

window.noticeNoteFlushForQuit = async () => {
  flushDraftsToStorage();
  flushNoteRecovery();
  await flushPendingSave();
};

cancelDraftButton?.addEventListener("click", () => {
  draftSaveDialog.close();
  pendingCloseDraftId = null;
  pendingCloseTabKey = null;
});

cancelDraftSaveDialogButton?.addEventListener("click", () => {
  draftSaveDialog.close();
  pendingCloseDraftId = null;
  pendingCloseTabKey = null;
});



confirmSaveUnsavedNoteButton?.addEventListener("click", () => {
  unsavedNoteDialog?.close();
  if (pendingUnsavedNoteResolve) {
    const cb = pendingUnsavedNoteResolve;
    pendingUnsavedNoteResolve = null;
    cb("save");
  }
});

discardUnsavedNoteButton?.addEventListener("click", () => {
  unsavedNoteDialog?.close();
  if (pendingUnsavedNoteResolve) {
    const cb = pendingUnsavedNoteResolve;
    pendingUnsavedNoteResolve = null;
    cb("discard");
  }
});

cancelUnsavedNoteButton?.addEventListener("click", () => {
  unsavedNoteDialog?.close();
  if (pendingUnsavedNoteResolve) {
    const cb = pendingUnsavedNoteResolve;
    pendingUnsavedNoteResolve = null;
    cb("cancel");
  }
});

cancelUnsavedNoteDialogCloseButton?.addEventListener("click", () => {
  unsavedNoteDialog?.close();
  if (pendingUnsavedNoteResolve) {
    const cb = pendingUnsavedNoteResolve;
    pendingUnsavedNoteResolve = null;
    cb("cancel");
  }
});

unsavedNoteDialog?.addEventListener("cancel", (event) => {
  event.preventDefault();
  unsavedNoteDialog.close();
  if (pendingUnsavedNoteResolve) {
    const cb = pendingUnsavedNoteResolve;
    pendingUnsavedNoteResolve = null;
    cb("cancel");
  }
});

appConfirmOkButton?.addEventListener("click", () => resolveAppConfirm(true));

appConfirmCancelButton?.addEventListener("click", () => resolveAppConfirm(false));

appConfirmDialog?.addEventListener("cancel", (event) => {
  event.preventDefault();
  resolveAppConfirm(false);
});

// 点遮罩空白 = 取消。内边距上的点击 target 也是 dialog，所以按坐标判断落点在不在盒子里。
appConfirmDialog?.addEventListener("click", (event) => {
  if (event.target !== appConfirmDialog) {
    return;
  }
  const rect = appConfirmDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) {
    resolveAppConfirm(false);
  }
});

applyInterfaceTheme(getInterfaceTheme());
applyUiZoom(getUiZoom());
boot()
  .catch((error) => window.showErrorToast?.(error, "操作失败"))
  .finally(dismissBootScreen);

