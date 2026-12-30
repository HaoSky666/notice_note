// 局域网同步的领域逻辑：配对码生命周期、设备令牌、清单/正文/附件解析、手机回传合并。
// HTTP 细节在 lib/sync-server.js，合并规则在 lib/sync-merge.js；这里负责把两者接起来，
// 并持有「是否开启 / 已配对令牌 / 配对码 / 服务实例」这份状态。
// main.js 只做接线（传入应用状态 getter/setter）与界面广播，不再关心同步细节。
const path = require('node:path');
const {
  SYNC_SERVER_PORT,
  createPairCode: generatePairCode,
  listLanAddresses,
  createSyncServer: createSyncServerDefault
} = require('./sync-server');
const { mergeMemoryCards, mergeAnswerEntries } = require('./sync-merge');
const { isPathInside } = require('./remote-image');
const { normalizeAnswerLog } = require('./memory-answer-log');
const { VALID_RATINGS } = require('./ai-judge');

// 配对码有效期：30 分钟。够用户从容在手机上输入，又不会让一个码长期有效。
// 过期后 getStatus 返回空码，界面提示重新生成；旧码再也换不到 token。
const DEFAULT_PAIR_CODE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_IMAGE_ASSET_DIR_NAME = 'notice_note_images';

function createSyncDomain(deps = {}) {
  const {
    port = SYNC_SERVER_PORT,
    pairCodeTtlMs = DEFAULT_PAIR_CODE_TTL_MS,
    // 注入时钟，测试里可以直接造「已过期」「未过期」两种状态。
    now = () => Date.now(),
    createServer = createSyncServerDefault,
    listAddresses = listLanAddresses,
    saveConfig = async () => {},
    emitChanged = () => {},
    ensureMemoryCardsLoaded = async () => {},
    ensureMemoryAnswersLoaded = async () => {},
    getExportSnapshot = () => ({ app: {}, folders: [], notes: [], resources: [], assets: [] }),
    getNotes = () => [],
    getResourceFiles = () => [],
    getNoteFileMap = () => new Map(),
    getReviewDayKeyForNote = () => '',
    getReviewDayKeyForResource = () => '',
    getVisibleNotes = () => [],
    convertNoteImages = (content) => content,
    getMemoryCards = () => [],
    setMemoryCards = () => {},
    getMemorySettings = () => ({}),
    getDayReminders = () => [],
    getMemoryAnswers = () => ({ entries: [] }),
    setMemoryAnswers = () => {},
    saveMemoryCards = async () => {},
    saveMemoryAnswers = async () => {},
    emitMemoryChanged = () => {},
    getNotesPath = () => '',
    getAppDataPath = () => '',
    imageAssetDirName = DEFAULT_IMAGE_ASSET_DIR_NAME,
    isInternalDirectory = () => false
  } = deps;

  const state = {
    enabled: false,
    tokens: [],
    pairCode: '',
    pairCodeCreatedAt: 0,
    server: null
  };

  // 启动时从 config.json 恢复「开关 + 已配对设备」。配对码不落盘，永远是空。
  function hydrate({ enabled = false, tokens = [] } = {}) {
    state.enabled = Boolean(enabled);
    state.tokens = (Array.isArray(tokens) ? tokens : [])
      .filter((item) => item && typeof item.token === 'string' && item.token);
  }

  // 只把仍在有效期内的配对码交给服务端/界面；过期的码连比较的机会都不给。
  function getActivePairCode(nowMs = now()) {
    if (!state.pairCode) {
      return '';
    }
    if (nowMs - state.pairCodeCreatedAt > pairCodeTtlMs) {
      return '';
    }
    return state.pairCode;
  }

  function getStatus() {
    const activePairCode = getActivePairCode();
    return {
      enabled: state.enabled,
      running: Boolean(state.server && state.server.isRunning()),
      port: (state.server && state.server.getPort()) || port,
      addresses: listAddresses().map((item) => item.address),
      pairCode: activePairCode,
      // 界面用这两个字段显示「有效期至 …」/「已过期」，不需要自己算时间。
      pairCodeExpiresAt: state.pairCode
        ? new Date(state.pairCodeCreatedAt + pairCodeTtlMs).toISOString()
        : null,
      pairCodeTtlMs,
      devices: state.tokens.map((item) => ({
        token: item.token,
        device: item.device || '手机',
        pairedAt: item.pairedAt || null
      }))
    };
  }

  // 写 config 用：返回快照副本，避免落盘期间被后续修改影响到。
  function getConfigSnapshot() {
    return {
      enabled: state.enabled,
      tokens: state.tokens.map((item) => ({ ...item }))
    };
  }

  function getEnabled() {
    return state.enabled;
  }

  async function addToken(token, device) {
    state.tokens = [...state.tokens, { token, device, pairedAt: new Date(now()).toISOString() }];
    await saveConfig();
    emitChanged(getStatus());
  }

  async function removeDevice(token) {
    const id = String(token || '');
    const next = state.tokens.filter((item) => item.token !== id);
    if (next.length === state.tokens.length) {
      throw new Error('设备不存在或已被移除');
    }
    state.tokens = next;
    await saveConfig();
    emitChanged(getStatus());
    return getStatus();
  }

  function createPairCode() {
    state.pairCode = generatePairCode();
    state.pairCodeCreatedAt = now();
    emitChanged(getStatus());
    return getStatus();
  }

  // 清单 = 离线包快照去掉正文 + 回顾/记忆卡数据。正文走 /api/notes 按需拉，
  // 附件走 /api/asset 按 Range 拉，清单本身保持轻量。
  async function buildManifest() {
    await ensureMemoryCardsLoaded();
    const snapshot = await getExportSnapshot();
    const noteById = new Map(getNotes().map((note) => [note.id, note]));
    const resourceById = new Map(getResourceFiles().map((file) => [file.id, file]));
    return {
      version: 1,
      app: snapshot.app,
      folders: snapshot.folders,
      notes: snapshot.notes.map((summary) => ({
        ...summary,
        dayKey: getReviewDayKeyForNote(noteById.get(summary.id) || summary)
      })),
      resources: snapshot.resources.map((summary) => ({
        ...summary,
        dayKey: getReviewDayKeyForResource(resourceById.get(summary.id) || summary)
      })),
      assets: snapshot.assets,
      review: {
        reminders: getDayReminders()
      },
      memory: {
        cards: getMemoryCards(),
        settings: getMemorySettings()
      }
    };
  }

  async function getNotesContent(query = {}) {
    const ids = Array.isArray(query.ids) ? query.ids : [];
    const since = typeof query.since === 'string' ? query.since : '';
    let list = getVisibleNotes();
    if (ids.length > 0) {
      const wanted = new Set(ids);
      list = list.filter((note) => wanted.has(note.id));
    } else if (since) {
      list = list.filter((note) => String(note.updatedAt || '') > since);
    }
    return {
      notes: list.map((note) => ({
        id: note.id,
        updatedAt: note.updatedAt,
        content: convertNoteImages(note.content || '', getNoteFileMap().get(note.id))
      }))
    };
  }

  // 附件只允许笔记库内的笔记资源，内部元数据目录（密码哈希、卡片落盘等）不暴露。
  // 例外：笔记内嵌图片存在内部目录的 notice_note_images 子目录里，属于内容而非元数据，单独放行。
  function resolveAsset(relPath) {
    if (typeof relPath !== 'string' || !relPath) {
      return null;
    }
    const root = path.resolve(getNotesPath());
    const absolute = path.resolve(root, relPath);
    if (!isPathInside(root, absolute)) {
      return null;
    }
    const imageRoot = path.resolve(getAppDataPath(), imageAssetDirName);
    if (isPathInside(imageRoot, absolute)) {
      return absolute;
    }
    const segments = path.relative(root, absolute).split(/[\\/]/);
    if (segments.some((segment) => isInternalDirectory(segment))) {
      return null;
    }
    return absolute;
  }

  // 手机回传：卡片调度 + 作答历史。合并只在这里跑一次，
  // 手机随后拉清单照单全收，两端不会各算各的。
  async function applyMerge(payload = {}) {
    await ensureMemoryCardsLoaded();
    await ensureMemoryAnswersLoaded();
    const result = { ok: true };

    const cardMerge = mergeMemoryCards(getMemoryCards(), payload.cards);
    if (cardMerge.stats.adoptedFromPhone > 0) {
      setMemoryCards(cardMerge.cards);
      await saveMemoryCards();
      emitMemoryChanged();
    }
    result.cards = cardMerge.stats;

    const answerMerge = mergeAnswerEntries(getMemoryAnswers().entries, payload.answers);
    if (answerMerge.stats.addedFromPhone > 0) {
      // 手机端没有录音文件：手机回传的同一 id 可能会覆盖掉 PC 上带录音的条目，
      // 这里把 PC 已有的录音引用补回去，免得同步一次就把回听弄丢。
      const audioById = new Map(
        getMemoryAnswers().entries
          .filter((entry) => entry.audio && entry.audio.fileName)
          .map((entry) => [entry.id, entry.audio])
      );
      const mergedEntries = answerMerge.entries.map((entry) => {
        if (entry.audio || !audioById.has(entry.id)) {
          return entry;
        }
        return { ...entry, audio: audioById.get(entry.id) };
      });
      setMemoryAnswers(normalizeAnswerLog(mergedEntries, {
        ratingValidator: (value) => (VALID_RATINGS.includes(value) ? value : null)
      }));
      await saveMemoryAnswers();
      emitMemoryChanged();
    }
    result.answers = answerMerge.stats;

    return result;
  }

  async function start() {
    if (state.server && state.server.isRunning()) {
      return getStatus();
    }
    const server = createServer({
      port,
      getPairCode: () => getActivePairCode(),
      getTokens: () => state.tokens.map((item) => item.token),
      addToken,
      getManifest: buildManifest,
      getNotesContent,
      resolveAsset,
      applyMerge
    });
    await server.start();
    state.server = server;
    return getStatus();
  }

  async function stop() {
    if (!state.server) {
      return;
    }
    const server = state.server;
    state.server = null;
    await server.stop();
  }

  async function setEnabled(enabled) {
    state.enabled = Boolean(enabled);
    if (state.enabled) {
      try {
        await start();
      } catch (error) {
        state.enabled = false;
        await saveConfig();
        throw new Error(`同步服务启动失败：${error.message}（端口 ${port} 可能被占用）`);
      }
    } else {
      await stop();
      // 关掉同步就作废配对码：重新开启需要重新生成，避免旧码一直能用。
      state.pairCode = '';
      state.pairCodeCreatedAt = 0;
    }
    await saveConfig();
    emitChanged(getStatus());
    return getStatus();
  }

  return {
    hydrate,
    getStatus,
    getEnabled,
    getConfigSnapshot,
    getActivePairCode,
    createPairCode,
    addToken,
    removeDevice,
    buildManifest,
    getNotesContent,
    resolveAsset,
    applyMerge,
    start,
    stop,
    setEnabled
  };
}

module.exports = { createSyncDomain, DEFAULT_PAIR_CODE_TTL_MS };