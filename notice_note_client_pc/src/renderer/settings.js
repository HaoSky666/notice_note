// 设置弹窗
// 注意：本文件为经典脚本，顶层 const/let 处于页面全局词法环境，跨文件共享；请勿重复声明同名标识符。
let syncStatus = null;

// 文字大小范围与主进程的缩放区间保持一致（main.js UI_ZOOM_MIN / UI_ZOOM_MAX）。
const UI_ZOOM_MIN = 0.8;
const UI_ZOOM_MAX = 1.8;

function normalizeUiZoom(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return 1;
  }
  const clamped = Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, numeric));
  return Math.round(clamped * 100) / 100;
}

function getUiZoom() {
  let saved = null;
  try {
    saved = localStorage.getItem(UI_ZOOM_KEY);
  } catch {
    // localStorage 不可用时退回标准大小
  }
  return normalizeUiZoom(saved === null || saved === "" ? 1 : saved);
}

function renderUiZoomSettings() {
  if (!settingsZoomOptions) {
    return;
  }
  const current = getUiZoom();
  settingsZoomOptions.querySelectorAll("[data-zoom]").forEach((button) => {
    const active = Math.abs(Number(button.dataset.zoom) - current) < 0.001;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  if (settingsZoomValue) {
    settingsZoomValue.textContent = `${Math.round(current * 100)}%`;
  }
}

// 选档即时生效：先存本地并刷 UI，再通知主进程调整页面缩放。
function applyUiZoom(value) {
  const next = normalizeUiZoom(value);
  try {
    localStorage.setItem(UI_ZOOM_KEY, String(next));
  } catch {
    // 存不了就只对本次会话生效
  }
  renderUiZoomSettings();
  Promise.resolve(window.noticeNote?.setUiZoom?.(next)).catch(() => {});
  return next;
}

function renderSyncSettings() {
  if (!syncEnabledInput) {
    return;
  }
  const status = syncStatus || {};
  syncEnabledInput.checked = Boolean(status.enabled);
  if (syncStatusText) {
    syncStatusText.textContent = status.running
      ? `运行中 · 端口 ${status.port} · 内网 IP：${(status.addresses || []).join(" / ") || "未知"}`
      : (status.enabled
        ? "已开启但未运行，端口可能被占用，请关闭后重试"
        : "未开启。开启后手机在同一 WiFi 下输入本机 IP 与配对码即可同步");
  }
  if (syncPairCodeDisplay) {
    // 过期后主进程不再返回旧码：这里把「没生成」和「过期了」区分开，用户知道该点哪个按钮。
    const expired = !status.pairCode && Boolean(status.pairCodeExpiresAt);
    syncPairCodeDisplay.textContent = status.pairCode || (expired ? "已过期，请重新生成" : "未生成");
    const expiresAt = status.pairCode && status.pairCodeExpiresAt
      ? String(status.pairCodeExpiresAt).slice(0, 16).replace("T", " ")
      : "";
    syncPairCodeDisplay.title = expiresAt ? `有效期至 ${expiresAt}` : "";
  }
  if (createSyncPairCodeButton) {
    createSyncPairCodeButton.disabled = !status.running;
  }
  renderSyncDevices();
}

function renderSyncDevices() {
  if (!syncDeviceList) {
    return;
  }
  syncDeviceList.innerHTML = "";
  const devices = syncStatus?.devices || [];
  if (devices.length === 0) {
    const empty = document.createElement("p");
    empty.className = "settings-sync-empty";
    empty.textContent = "还没有已配对设备";
    syncDeviceList.append(empty);
    return;
  }
  for (const device of devices) {
    const row = document.createElement("div");
    row.className = "settings-sync-device";
    const info = document.createElement("span");
    const pairedAt = String(device.pairedAt || "").slice(0, 16).replace("T", " ");
    info.textContent = `${device.device}${pairedAt ? ` · 配对于 ${pairedAt}` : ""}`;
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "secondary-button danger-button";
    removeButton.textContent = "移除";
    removeButton.addEventListener("click", async () => {
      removeButton.disabled = true;
      try {
        syncStatus = await window.noticeNote.removeSyncDevice(device.token);
        renderSyncSettings();
      } catch (error) {
        window.showErrorToast?.(error, "移除设备失败");
        removeButton.disabled = false;
      }
    });
    row.append(info, removeButton);
    syncDeviceList.append(row);
  }
}

function renderStorageInfo() {
  if (!storageInfo) {
    return;
  }
  settingsStoragePath.textContent = storageInfo.notesPath;
  settingsStoragePath.title = storageInfo.notesPath;
  resetStorageButton.disabled = storageInfo.isDefault;
}
// IPC 抛回来的错误带一段 "Error invoking remote method 'xxx': Error: " 前缀，
// 直接显示给用户太吵，统一剥掉。
function cleanSettingsError(error) {
  return String(error?.message || error || "未知错误").replace(
    /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/,
    "",
  );
}
function renderAiJudgeSettings() {
  if (!aiJudgeEnabledInput) {
    return;
  }
  const settings = aiJudgeSettings || {};
  aiJudgeEnabledInput.checked = settings.enabled !== false;
  aiJudgeBaseUrlInput.value = settings.baseUrl || "";
  aiJudgeModelInput.value = settings.model || "";
  aiJudgeApiKeyInput.value = settings.apiKey || "";
  if (aiJudgeStatus) {
    aiJudgeStatus.textContent = "";
  }
}
async function persistAiJudgeSettings() {
  aiJudgeSettings = await window.noticeNote.updateAiJudgeSettings({
    enabled: Boolean(aiJudgeEnabledInput?.checked),
    baseUrl: aiJudgeBaseUrlInput?.value.trim() || "",
    model: aiJudgeModelInput?.value.trim() || "",
    apiKey: aiJudgeApiKeyInput?.value.trim() || "",
  });
  return aiJudgeSettings;
}
async function saveAiJudgeSettings() {
  if (!saveAiJudgeButton) {
    return;
  }
  saveAiJudgeButton.disabled = true;
  try {
    const saved = await persistAiJudgeSettings();
    if (aiJudgeStatus) {
      aiJudgeStatus.textContent = saved.configured
        ? "已保存"
        : "已保存，但还缺 API Key，暂时不会启用判定";
    }
  } catch (error) {
    if (aiJudgeStatus) {
      aiJudgeStatus.textContent = `保存失败：${cleanSettingsError(error)}`;
    }
  } finally {
    saveAiJudgeButton.disabled = false;
  }
}
async function testAiJudgeConnection() {
  if (!testAiJudgeButton) {
    return;
  }
  testAiJudgeButton.disabled = true;
  if (aiJudgeStatus) {
    aiJudgeStatus.textContent = "正在测试连接...";
  }
  try {
    // 先落盘再测：否则测的是上一次保存的配置，改了 key 却报「连接失败」会很迷惑。
    await persistAiJudgeSettings();
    const result = await window.noticeNote.testAiJudge();
    const label = { again: "重来", hard: "困难", good: "良好", easy: "简单" }[result.rating]
      || result.rating;
    if (aiJudgeStatus) {
      aiJudgeStatus.textContent = `连接正常 · ${result.model} · 测试题判为「${label}」`;
    }
  } catch (error) {
    if (aiJudgeStatus) {
      aiJudgeStatus.textContent = `连接失败：${cleanSettingsError(error)}`;
    }
  } finally {
    testAiJudgeButton.disabled = false;
  }
}
function renderVoiceSettings() {
  if (!voiceAsrEndpointInput) {
    return;
  }
  const settings = voiceSettings || {};
  voiceAsrEndpointInput.value = settings.endpoint || "";
  voiceAsrModelInput.value = settings.model || "";
  voiceAsrKeyInput.value = settings.apiKey || "";
  if (voiceAsrStatus) {
    voiceAsrStatus.textContent = "";
  }
}
async function persistVoiceSettings() {
  voiceSettings = await window.noticeNote.updateVoiceSettings({
    endpoint: voiceAsrEndpointInput?.value.trim() || "",
    model: voiceAsrModelInput?.value.trim() || "",
    apiKey: voiceAsrKeyInput?.value.trim() || "",
  });
  return voiceSettings;
}
async function saveVoiceSettings() {
  if (!saveVoiceAsrButton) {
    return;
  }
  saveVoiceAsrButton.disabled = true;
  try {
    const saved = await persistVoiceSettings();
    if (voiceAsrStatus) {
      voiceAsrStatus.textContent = saved.configured
        ? `已保存 · 识别用 ${saved.resolvedModel}`
        : "已保存，但识别接口还缺地址或 Key，语音暂时只录音不转写";
    }
  } catch (error) {
    if (voiceAsrStatus) {
      voiceAsrStatus.textContent = `保存失败：${cleanSettingsError(error)}`;
    }
  } finally {
    saveVoiceAsrButton.disabled = false;
  }
}
async function testVoiceAsrConnection() {
  if (!testVoiceAsrButton) {
    return;
  }
  testVoiceAsrButton.disabled = true;
  if (voiceAsrStatus) {
    voiceAsrStatus.textContent = "正在测试识别接口...";
  }
  try {
    // 和判定那边一样，先落盘再测，否则测的是上次保存的配置。
    await persistVoiceSettings();
    const result = await window.noticeNote.testAsr();
    if (voiceAsrStatus) {
      // 探测音是静音的：没转出文字也算通道正常，只有真连不上才报错。
      voiceAsrStatus.textContent = result.text
        ? `接口正常 · ${result.model} · 探测音转出「${result.text}」`
        : `接口正常 · ${result.model}（探测音没有内容，转出空文本属正常）`;
    }
  } catch (error) {
    if (voiceAsrStatus) {
      voiceAsrStatus.textContent = `识别接口不通：${cleanSettingsError(error)}`;
    }
  } finally {
    testVoiceAsrButton.disabled = false;
  }
}
function renderSettings() {
  applyInterfaceTheme(getInterfaceTheme());
  renderUiZoomSettings();
  renderStorageInfo();
  renderAiJudgeSettings();
  renderVoiceSettings();
  renderSyncSettings();
}
async function openSettings() {
  if (settingsMainView) settingsMainView.hidden = false;
  if (settingsThemePickerView) settingsThemePickerView.hidden = true;
  if (settingsDialog) settingsDialog.classList.remove("is-picker-view");
  appSettings = await window.noticeNote.getSettings();
  aiJudgeSettings = await window.noticeNote.getAiJudgeSettings();
  voiceSettings = await window.noticeNote.getVoiceSettings();
  syncStatus = await window.noticeNote.getSyncStatus();
  renderSettings();
  settingsDialog.showModal();
}
