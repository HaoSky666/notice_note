// 手机端设置面板（经典脚本，全局函数以 mset 开头）。
// 两块：局域网同步（配对/断开/立即同步）与 AI 判定配置（Key 只存手机本机）。
const msettingsDialog = document.querySelector('#msettingsDialog');
const msetHostInput = document.querySelector('#msetHostInput');
const msetCodeInput = document.querySelector('#msetCodeInput');
const msetPairButton = document.querySelector('#msetPairButton');
const msetUnpairButton = document.querySelector('#msetUnpairButton');
const msetSyncButton = document.querySelector('#msetSyncButton');
const msetSyncStatus = document.querySelector('#msetSyncStatus');
const msetAiEnabledInput = document.querySelector('#msetAiEnabledInput');
const msetAiBaseUrlInput = document.querySelector('#msetAiBaseUrlInput');
const msetAiModelInput = document.querySelector('#msetAiModelInput');
const msetAiKeyInput = document.querySelector('#msetAiKeyInput');
const msetAiSaveButton = document.querySelector('#msetAiSaveButton');
const msetAiTestButton = document.querySelector('#msetAiTestButton');
const msetAiStatus = document.querySelector('#msetAiStatus');
const msetAsrBaseUrlInput = document.querySelector('#msetAsrBaseUrlInput');
const msetAsrModelInput = document.querySelector('#msetAsrModelInput');
const msetAsrKeyInput = document.querySelector('#msetAsrKeyInput');
const msetAsrSaveButton = document.querySelector('#msetAsrSaveButton');
const msetAsrTestButton = document.querySelector('#msetAsrTestButton');
const msetAsrStatus = document.querySelector('#msetAsrStatus');
const msetThemeList = document.querySelector('#msetThemeList');
const closeMsettingsButton = document.querySelector('#closeMsettingsButton');
const syncProgress = document.querySelector('#syncProgress');
const syncProgressText = document.querySelector('#syncProgressText');
const syncProgressCloseButton = document.querySelector('#syncProgressCloseButton');

function msetRender() {
  // 主题卡片每次都按当前选择重画，点击后立即换色并更新「✓ 当前应用」
  NoticeNoteThemes.renderPicker(msetThemeList);

  const connection = NoticeNoteStore.getConnection();
  if (msetSyncStatus) {
    msetSyncStatus.textContent = connection
      ? `已配对 ${connection.serverName || 'Notice Note'}（${connection.host}）${connection.lastSyncAt ? ` · 上次同步 ${formatDateTime(connection.lastSyncAt)}` : ' · 还没同步过'}`
      : '未配对。手机和电脑连同一个 WiFi，在电脑端「设置 → 局域网同步」生成配对码。';
  }
  if (msetHostInput && connection?.host && !msetHostInput.value) {
    msetHostInput.value = connection.host;
  }
  if (msetPairButton) {
    msetPairButton.textContent = connection ? '重新配对' : '配对';
  }
  if (msetUnpairButton) {
    msetUnpairButton.hidden = !connection;
  }
  if (msetSyncButton) {
    msetSyncButton.disabled = !connection;
  }

  const cfg = NoticeNoteStore.getAiConfig();
  if (msetAiEnabledInput) {
    msetAiEnabledInput.checked = cfg.enabled;
  }
  if (msetAiBaseUrlInput && !msetAiBaseUrlInput.value) {
    msetAiBaseUrlInput.value = cfg.baseUrl;
  }
  if (msetAiModelInput && !msetAiModelInput.value) {
    msetAiModelInput.value = cfg.model;
  }
  if (msetAiKeyInput && !msetAiKeyInput.value) {
    msetAiKeyInput.value = cfg.apiKey;
  }
  if (msetAiStatus) {
    // 顺带把 Key 位数报出来：手机端 Key 只存本机不同步，出鉴权错时先看这里是不是空/长度不对。
    msetAiStatus.textContent = NoticeNoteAiJudge.isAiJudgeConfigured(cfg)
      ? `AI 判定已配置（${cfg.model}，Key 已保存 ${cfg.apiKey.length} 位）。点「测试判定」可当场验证通道。`
      : '未配置 AI：复习时手动四档评分。Key 只保存在手机本机。';
  }

  // 语音识别的框只显示「用户自己填过的那部分」，空着就是继承判定配置。
  const asr = NoticeNoteStore.getAsrConfig();
  if (msetAsrBaseUrlInput && !msetAsrBaseUrlInput.value) {
    msetAsrBaseUrlInput.value = asr.endpoint;
  }
  if (msetAsrModelInput && !msetAsrModelInput.value) {
    msetAsrModelInput.value = asr.model;
  }
  if (msetAsrKeyInput && !msetAsrKeyInput.value) {
    msetAsrKeyInput.value = asr.apiKey;
  }
  if (msetAsrStatus) {
    msetAsrStatus.textContent = asr.configured
      ? `语音识别已配置：${asr.model}`
      : '未配置语音识别：录音会存下来，转文字需要先填识别服务。';
  }
}

function msetOpen() {
  msetRender();
  if (typeof msettingsDialog.showModal === 'function') {
    msettingsDialog.showModal();
  } else {
    msettingsDialog.setAttribute('open', '');
  }
}

function msetShowProgress(text) {
  if (syncProgress) {
    syncProgress.hidden = false;
  }
  if (syncProgressText) {
    syncProgressText.textContent = text;
  }
  if (syncProgressCloseButton) {
    syncProgressCloseButton.hidden = true;
  }
}

function msetHideProgress() {
  if (syncProgress) {
    syncProgress.hidden = true;
  }
}

async function msetRunSync() {
  const connection = NoticeNoteStore.getConnection();
  if (!connection) {
    msetOpen();
    return;
  }
  if (msetSyncButton) {
    msetSyncButton.disabled = true;
  }
  if (syncButton) {
    syncButton.disabled = true;
  }
  msetShowProgress('正在同步...');
  try {
    const result = await syncNow((stage, detail) => {
      msetShowProgress(detail || '正在同步...');
    });
    msetHideProgress();
    if (msetSyncStatus) {
      msetSyncStatus.textContent = `同步完成：${result.noteCount} 篇笔记 · ${result.resourceCount} 个资料 · 下载 ${result.assetDownloads} 个附件${result.pushed ? ' · 已回传复习进度' : ''}`;
    }
    msetRender();
    // 顶部状态行拆掉后，从列表直接点同步没有任何可见反馈——弹一颗浮条顶上
    if (!msettingsDialog.open) {
      showToast(`同步完成：${result.noteCount} 篇笔记 · ${result.resourceCount} 个资料`);
    }
  } catch (error) {
    if (syncProgressText) {
      syncProgressText.textContent = `同步失败：${error.message || '网络错误'}`;
    }
    if (syncProgressCloseButton) {
      syncProgressCloseButton.hidden = false;
    }
    msetRender();
    if (!msettingsDialog.open) {
      showToast(`同步失败：${error.message || '网络错误'}`);
    }
  } finally {
    if (msetSyncButton) {
      msetSyncButton.disabled = !NoticeNoteStore.getConnection();
    }
    if (syncButton) {
      syncButton.disabled = false;
    }
  }
}

msetPairButton?.addEventListener('click', async () => {
  const host = String(msetHostInput?.value || '').trim();
  const code = String(msetCodeInput?.value || '').trim();
  if (!host || !code) {
    if (msetSyncStatus) {
      msetSyncStatus.textContent = '请填写电脑内网 IP 和 6 位配对码';
    }
    return;
  }
  msetPairButton.disabled = true;
  if (msetSyncStatus) {
    msetSyncStatus.textContent = '正在配对...';
  }
  try {
    const device = /Android/i.test(navigator.userAgent) ? 'Android 手机' : '浏览器调试';
    const connection = await syncPair(host, code, device);
    if (msetCodeInput) {
      msetCodeInput.value = '';
    }
    if (msetSyncStatus) {
      msetSyncStatus.textContent = `配对成功：${connection.serverName}。点「立即同步」拉取内容。`;
    }
    msetRender();
  } catch (error) {
    if (msetSyncStatus) {
      msetSyncStatus.textContent = `配对失败：${error.message || '网络错误'}。确认同一 WiFi、电脑端已开启同步并生成配对码。`;
    }
  } finally {
    msetPairButton.disabled = false;
  }
});

msetUnpairButton?.addEventListener('click', () => {
  NoticeNoteStore.saveConnection(null);
  msetRender();
});

msetSyncButton?.addEventListener('click', () => {
  msetRunSync();
});

function msetReadAiInput() {
  return {
    enabled: msetAiEnabledInput?.checked !== false,
    baseUrl: msetAiBaseUrlInput?.value || '',
    model: msetAiModelInput?.value || '',
    apiKey: msetAiKeyInput?.value || ''
  };
}

// 保存 AI 配置并把输入框回写成清洗后的 Key：粘贴带进来的换行/全角字符在手机上会让
// Authorization 头失效，网关只报「Authentication parameter not received」，先在这里拦掉。
// 返回 { cfg, cleaned }；Key 里有非法字符时不落盘并返回 null，同时在状态行说明原因。
function msetPersistAiInput() {
  const input = msetReadAiInput();
  const bad = NoticeNoteAiJudge.findInvalidApiKeyChar(input.apiKey);
  if (bad) {
    if (msetAiStatus) {
      msetAiStatus.textContent = `Key 里第 ${bad.index + 1} 个字符「${bad.char}」不是合法 ASCII（多半是粘贴时混进了中文或全角字符），请重新复制 Key 再保存。`;
    }
    return null;
  }
  const cleanedKey = NoticeNoteAiJudge.sanitizeApiKey(input.apiKey);
  const cleaned = cleanedKey !== input.apiKey;
  const cfg = NoticeNoteStore.saveAiConfig({ ...input, apiKey: cleanedKey });
  if (msetAiKeyInput) {
    msetAiKeyInput.value = cfg.apiKey;
  }
  return { cfg, cleaned };
}

msetAiSaveButton?.addEventListener('click', () => {
  const saved = msetPersistAiInput();
  if (!saved) {
    return;
  }
  if (msetAiStatus) {
    const base = NoticeNoteAiJudge.isAiJudgeConfigured(saved.cfg)
      ? '已保存。AI 判定已启用。'
      : '已保存。配置不完整，复习时仍用手动评分。';
    msetAiStatus.textContent = saved.cleaned
      ? `${base}（已自动去掉 Key 里的空白/不可见字符）`
      : base;
  }
});

// 测试前先把框里的值存下来：用户刚改完 Key 直接点「测试」，不该测的还是旧配置。
msetAiTestButton?.addEventListener('click', async () => {
  const saved = msetPersistAiInput();
  if (!saved) {
    return;
  }
  if (!NoticeNoteAiJudge.isAiJudgeConfigured(saved.cfg)) {
    if (msetAiStatus) {
      msetAiStatus.textContent = 'API 地址、模型、Key 要填全才能测试（Key 现在是空的）。';
    }
    return;
  }
  if (msetAiStatus) {
    msetAiStatus.textContent = `正在测试判定（Key 长度 ${saved.cfg.apiKey.length} 位）…`;
  }
  if (msetAiTestButton) {
    msetAiTestButton.disabled = true;
  }
  try {
    const result = await memTestAiConfig();
    if (msetAiStatus) {
      msetAiStatus.textContent = result.message;
    }
  } finally {
    if (msetAiTestButton) {
      msetAiTestButton.disabled = false;
    }
  }
});

function msetReadAsrInput() {
  return {
    endpoint: msetAsrBaseUrlInput?.value || '',
    model: msetAsrModelInput?.value || '',
    apiKey: msetAsrKeyInput?.value || ''
  };
}

msetAsrSaveButton?.addEventListener('click', () => {
  const cfg = NoticeNoteStore.saveAsrConfig(msetReadAsrInput());
  if (msetAsrStatus) {
    msetAsrStatus.textContent = cfg.configured
      ? `已保存。录音转文字走 ${cfg.model}。`
      : '已保存。识别服务不完整：录音会存下来，但不会自动转文字。';
  }
});

// 测试前先把框里的值存下来：用户刚填完点「测试」，不该因为没先点保存而测旧的。
msetAsrTestButton?.addEventListener('click', async () => {
  const cfg = NoticeNoteStore.saveAsrConfig(msetReadAsrInput());
  if (!cfg.configured) {
    if (msetAsrStatus) {
      msetAsrStatus.textContent = '识别地址、模型、Key 要填全（或者先把上面的 AI 判定配好）';
    }
    return;
  }
  if (msetAsrStatus) {
    msetAsrStatus.textContent = '正在测试…';
  }
  if (msetAsrTestButton) {
    msetAsrTestButton.disabled = true;
  }
  try {
    const result = await memTestAsrConfig();
    if (msetAsrStatus) {
      msetAsrStatus.textContent = result.ok
        ? `通道通了：${result.text ? `识别出「${result.text}」` : '探测音没有说话，返回空文本也算通'}`
        : result.message;
    }
  } finally {
    if (msetAsrTestButton) {
      msetAsrTestButton.disabled = false;
    }
  }
});

closeMsettingsButton?.addEventListener('click', () => {
  msettingsDialog.close();
});

syncProgressCloseButton?.addEventListener('click', msetHideProgress);

// 设置面板第一次打开前就把主题卡片铺好：renderPicker 只动主题区，不依赖同步状态
NoticeNoteThemes.renderPicker(msetThemeList);