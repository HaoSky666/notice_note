// 手机端本地数据中枢（经典脚本，全局 NoticeNoteStore）。
// 职责：IndexedDB 读写、快照与附件 URL 缓存、待回传变更（dirty）追踪、
// 同步连接信息与 AI 判定配置（localStorage）。
// 笔记/日历/回顾/记忆四个 Tab 与同步客户端都从这里取数据，不各自开库。
const NoticeNoteStore = (() => {
  'use strict';

  const DB_NAME = 'notice-note-offline';
  // v2：作业历史里带录音，音频文件单独存一个 store（不进快照，避免每次同步搬运）。
  const DB_VERSION = 2;
  const SNAPSHOT_STORE = 'snapshot';
  const ASSET_STORE = 'assets';
  const VOICE_STORE = 'voice';
  const CONNECTION_KEY = 'notice-note-mobile-connection';
  const AI_CONFIG_KEY = 'notice-note-mobile-ai';
  const ASR_CONFIG_KEY = 'notice-note-mobile-asr';
  const DIRTY_KEY = 'notice-note-mobile-dirty';

  let databasePromise = null;
  let library = null;
  const assetUrls = new Map();
  const voiceUrls = new Map();

  function openDatabase() {
    if (databasePromise) {
      return databasePromise;
    }
    databasePromise = new Promise((resolve, reject) => {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(SNAPSHOT_STORE)) {
          database.createObjectStore(SNAPSHOT_STORE);
        }
        if (!database.objectStoreNames.contains(ASSET_STORE)) {
          database.createObjectStore(ASSET_STORE);
        }
        if (!database.objectStoreNames.contains(VOICE_STORE)) {
          database.createObjectStore(VOICE_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('无法打开手机本地数据库'));
    });
    return databasePromise;
  }

  async function readValue(storeName, key) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('读取手机本地文件失败'));
    });
  }

  function releaseAssetUrls() {
    for (const url of assetUrls.values()) {
      URL.revokeObjectURL(url);
    }
    assetUrls.clear();
  }

  async function loadAssetUrls(snapshot) {
    releaseAssetUrls();
    for (const asset of snapshot?.assets || []) {
      const blob = await readValue(ASSET_STORE, asset.source);
      if (blob instanceof Blob) {
        assetUrls.set(asset.source, URL.createObjectURL(blob));
      }
    }
  }

  // ---- 语音作答的录音（IndexedDB 单 store）----
  // 音频本体只存手机本地，不参与同步：手机录音体积大，走 JSON 回传会把局域网同步拖垮。
  // 同步时只带元信息（id / 文件名 / 时长），PC 端据此显示「录音在手机里」。
  function releaseVoiceUrls() {
    for (const url of voiceUrls.values()) {
      URL.revokeObjectURL(url);
    }
    voiceUrls.clear();
  }

  function peekVoiceUrl(id) {
    return voiceUrls.get(String(id || '')) || '';
  }

  async function readVoiceBlob(id) {
    return readValue(VOICE_STORE, String(id || ''));
  }

  // 同一个录音只建一次 object URL：历史列表反复重渲染时不至于每次都重新解码。
  async function ensureVoiceUrl(id) {
    const key = String(id || '');
    if (!key) {
      return '';
    }
    const cached = voiceUrls.get(key);
    if (cached) {
      return cached;
    }
    const blob = await readVoiceBlob(key);
    if (!(blob instanceof Blob)) {
      return '';
    }
    const url = URL.createObjectURL(blob);
    voiceUrls.set(key, url);
    return url;
  }

  async function saveVoiceBlob({ id, blob, cardId = '', mimeType = '' }) {
    const key = String(id || '');
    if (!key || !(blob instanceof Blob)) {
      throw new Error('录音是空的，再录一次');
    }
    const database = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VOICE_STORE, 'readwrite');
      transaction.objectStore(VOICE_STORE).put({
        blob,
        cardId: String(cardId || ''),
        mimeType: String(mimeType || blob.type || ''),
        savedAt: new Date().toISOString()
      }, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('录音存到手机本地失败'));
      transaction.onabort = () => reject(transaction.error || new Error('录音存到手机本地已中止'));
    });
    return key;
  }

  async function deleteVoiceBlob(id) {
    const key = String(id || '');
    if (!key) {
      return;
    }
    const url = voiceUrls.get(key);
    if (url) {
      URL.revokeObjectURL(url);
      voiceUrls.delete(key);
    }
    const database = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VOICE_STORE, 'readwrite');
      transaction.objectStore(VOICE_STORE).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('删除手机本地录音失败'));
      transaction.onabort = () => reject(transaction.error || new Error('删除手机本地录音已中止'));
    });
  }

  // 删卡、清空历史之后清一遍没人引用的录音。PC 端 pruneOrphanVoiceFiles 的对应物。
  async function pruneVoices(keepIds) {
    const keep = new Set((Array.isArray(keepIds) ? keepIds : []).map(String));
    const database = await openDatabase();
    const keys = await new Promise((resolve, reject) => {
      const transaction = database.transaction(VOICE_STORE, 'readonly');
      const request = transaction.objectStore(VOICE_STORE).getAllKeys();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(transaction.error || new Error('读取手机本地录音清单失败'));
    });
    const stale = keys.map(String).filter((key) => !keep.has(key));
    if (stale.length === 0) {
      return 0;
    }
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VOICE_STORE, 'readwrite');
      const store = transaction.objectStore(VOICE_STORE);
      for (const key of stale) {
        store.delete(key);
        const url = voiceUrls.get(key);
        if (url) {
          URL.revokeObjectURL(url);
          voiceUrls.delete(key);
        }
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('清理手机本地录音失败'));
      transaction.onabort = () => reject(transaction.error || new Error('清理手机本地录音已中止'));
    });
    return stale.length;
  }

  // 读快照并归一化文件夹语义（离线包/同步内容都是明文，isUnlocked 恒 false）。
  async function loadSnapshot() {
    const snapshot = await readValue(SNAPSHOT_STORE, 'current');
    if (!snapshot) {
      return null;
    }
    snapshot.folders = (snapshot.folders || []).map(window.NoticeNoteMobileUtils.normalizeMobileFolder);
    await loadAssetUrls(snapshot);
    return snapshot;
  }

  // 附件写入 + 快照写入 + 旧附件清理放进同一个跨 store 事务：
  // 任一步失败整体回滚，旧快照引用的附件不会被部分覆盖（与离线包导入同保障）。
  async function runAssetTransaction({ puts = [], removedKeys = [], snapshot }) {
    const database = await openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction([ASSET_STORE, SNAPSHOT_STORE], 'readwrite');
      const assetStore = transaction.objectStore(ASSET_STORE);
      const snapshotStore = transaction.objectStore(SNAPSHOT_STORE);
      for (const item of puts) {
        assetStore.put(item.blob, item.key);
      }
      if (snapshot) {
        snapshotStore.put(snapshot, 'current');
      }
      for (const key of removedKeys) {
        assetStore.delete(key);
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('写入手机本地数据失败'));
      transaction.onabort = () => reject(transaction.error || new Error('写入手机本地数据已中止'));
    });
  }

  function getLibrary() {
    return library;
  }

  function setLibrary(next) {
    library = next;
  }

  function resolveImageUrl(url) {
    const trimmed = String(url || '').trim();
    if (trimmed.startsWith('mobile-image://')) {
      const relPath = trimmed.slice('mobile-image://'.length);
      return assetUrls.get(decodeURIComponent(relPath)) || '';
    }
    return trimmed;
  }

  function notifyLibraryChanged() {
    window.dispatchEvent(new CustomEvent('nn-library-changed'));
  }

  // 复习文件的归档天：同步清单直接带 dayKey；离线包没有，用 reviewDate / createdAt 兜底。
  function getItemDayKey(item) {
    if (!item) {
      return '';
    }
    if (typeof item.dayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.dayKey)) {
      return item.dayKey;
    }
    if (!item.isReviewFile) {
      return '';
    }
    if (typeof item.reviewDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.reviewDate)) {
      return item.reviewDate;
    }
    const time = Date.parse(item.createdAt);
    return Number.isFinite(time) ? window.NoticeNoteDateUtils.toLocalDateKey(new Date(time)) : '';
  }

  function randomId() {
    if (window.crypto?.randomUUID) {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
      const rand = Math.random() * 16 | 0;
      return (char === 'x' ? rand : (rand & 0x3 | 0x8)).toString(16);
    });
  }

  // ---- 待回传变更（dirty）----
  // 手机是纯客户端：本地只改卡片调度与作答历史两类。
  // 改动先记在这里，同步时先 POST /api/merge 回传，成功后清空，再拉权威清单。
  function emptyDirty() {
    return { cardIds: [], answerIds: [] };
  }

  function getDirty() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(DIRTY_KEY) || 'null');
      if (!raw || typeof raw !== 'object') {
        return emptyDirty();
      }
      return {
        cardIds: Array.isArray(raw.cardIds) ? raw.cardIds : [],
        answerIds: Array.isArray(raw.answerIds) ? raw.answerIds : []
      };
    } catch {
      return emptyDirty();
    }
  }

  function saveDirty(dirty) {
    window.localStorage.setItem(DIRTY_KEY, JSON.stringify(dirty));
  }

  function addToDirty(field, id) {
    if (!id) {
      return;
    }
    const dirty = getDirty();
    if (!dirty[field].includes(id)) {
      dirty[field].push(id);
      saveDirty(dirty);
    }
  }

  function clearDirty() {
    saveDirty(emptyDirty());
  }

  function hasDirty() {
    const dirty = getDirty();
    return dirty.cardIds.length + dirty.answerIds.length > 0;
  }

  // ---- 同步连接信息（localStorage）----
  function getConnection() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(CONNECTION_KEY) || 'null');
      if (!raw || typeof raw !== 'object' || typeof raw.token !== 'string' || !raw.token) {
        return null;
      }
      return raw;
    } catch {
      return null;
    }
  }

  function saveConnection(connection) {
    if (!connection) {
      window.localStorage.removeItem(CONNECTION_KEY);
      return;
    }
    window.localStorage.setItem(CONNECTION_KEY, JSON.stringify(connection));
  }

  // ---- AI 判定配置（localStorage，Key 只存手机本机，不从 PC 同步）----
  function getAiConfig() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(AI_CONFIG_KEY) || 'null');
      return window.NoticeNoteAiJudge.normalizeAiJudgeConfig(raw || {});
    } catch {
      return window.NoticeNoteAiJudge.normalizeAiJudgeConfig({});
    }
  }

  function saveAiConfig(input) {
    const config = window.NoticeNoteAiJudge.normalizeAiJudgeConfig(input);
    window.localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(config));
    return config;
  }

  // ---- 语音识别配置（localStorage）----
  // 端点/模型/Key 三项留空表示「跟着 AI 判定那边走」，所以读的时候要把判定配置
  // 一起传进去做继承，落盘只存用户真填过的字段（与 PC 的 toStoredAsrConfig 一致）。
  function getAsrConfig() {
    let stored = {};
    try {
      stored = JSON.parse(window.localStorage.getItem(ASR_CONFIG_KEY) || 'null') || {};
    } catch {
      stored = {};
    }
    return window.NoticeNoteAsr.normalizeAsrConfig(stored, getAiConfig());
  }

  function saveAsrConfig(input) {
    const stored = window.NoticeNoteAsr.toStoredAsrConfig(input || {});
    window.localStorage.setItem(ASR_CONFIG_KEY, JSON.stringify(stored));
    return getAsrConfig();
  }

  return {
    DB_NAME,
    SNAPSHOT_STORE,
    ASSET_STORE,
    VOICE_STORE,
    openDatabase,
    readValue,
    loadSnapshot,
    runAssetTransaction,
    getLibrary,
    setLibrary,
    assetUrls,
    resolveImageUrl,
    notifyLibraryChanged,
    getItemDayKey,
    randomId,
    getDirty,
    addToDirty,
    clearDirty,
    hasDirty,
    getConnection,
    saveConnection,
    getAiConfig,
    saveAiConfig,
    getAsrConfig,
    saveAsrConfig,
    releaseVoiceUrls,
    peekVoiceUrl,
    readVoiceBlob,
    ensureVoiceUrl,
    saveVoiceBlob,
    deleteVoiceBlob,
    pruneVoices
  };
})();