// 记忆卡作答历史：用户每次作答的原文、模型判定与理由。
//
// 落盘在 notesPath/.memory_card/answers.json，跟卡片同一个目录：
// 切库自动隔离，删卡片时连带清理，备份笔记库也会带上。
//
// 与 cards.json 分开存的原因：卡片是「当前状态」，历史是「流水」，
// 混在一起会让每次评分都要重写整个牌组，且卡片快照会随历史无限膨胀。

const ANSWER_LOG_FILE_NAME = 'answers.json';
const ANSWER_LOG_VERSION = 1;
// 单条回答的保留长度。和 AI prompt 的上限一致，避免存下来的内容和发出去的不一样。
const ANSWER_TEXT_MAX_LENGTH = 4000;
// 每张卡最多保留多少条。超过就丢最老的：复习几百次之后早期的意义不大，
// 但完全不留会让「这次比上次好在哪」失去参照。
const ANSWER_KEEP_PER_CARD = 200;

const ANSWER_SOURCES = ['ai', 'manual'];

// 语音作答：录音文件落在 .memory_card/voice/ 下，条目里只存引用。
// 只留 id / 文件名 / 时长 / 大小，够界面显示「0:07 · 播放」和清理孤儿文件，
// 不存绝对路径：笔记库换盘、换机之后路径就失效了，相对文件名不会。
const ANSWER_AUDIO_FILE_NAME_MAX_LENGTH = 160;

function toText(value, limit = 0) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!limit || text.length <= limit) {
    return text;
  }
  return text.slice(0, limit);
}

function normalizeTimestamp(value, fallback) {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallback;
}

// 录音引用归一化。缺 id 或文件名的引用没法回放也没法清理，直接丢掉——
// 留着只会让条目显示一个点了没反应的播放按钮。
function normalizeAnswerAudio(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const fileName = typeof input.fileName === 'string' ? input.fileName.trim() : '';
  if (!id || !fileName) {
    return null;
  }
  const durationMs = Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : 0;
  const size = Number.isFinite(input.size) ? Math.max(0, Math.round(input.size)) : 0;
  return {
    id,
    fileName: fileName.slice(0, ANSWER_AUDIO_FILE_NAME_MAX_LENGTH),
    mimeType: toText(input.mimeType, 80),
    durationMs,
    size
  };
}

// 单条历史归一化。缺 id / cardId / rating 的一律丢弃：
// 这种条目既不能展示也不能删，留着只会让计数虚高。
function normalizeAnswerEntry(input, ratingValidator, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const id = typeof input.id === 'string' ? input.id : '';
  const cardId = typeof input.cardId === 'string' ? input.cardId : '';
  const rating = ratingValidator(input.rating);
  if (!id || !cardId || !rating) {
    return null;
  }
  const fallbackTime = new Date(now).toISOString();
  const audio = normalizeAnswerAudio(input.audio);
  return {
    id,
    cardId,
    // 带录音的条目一律算语音作答：界面靠这一档显示「语音」标记，
    // 不依赖渲染层自己再判断有没有 audio。录音引用不成立时退回文字，
    // 否则历史里会出现一条「标着语音、却点不出声音」的记录。
    kind: audio ? 'voice' : 'text',
    answer: toText(input.answer, ANSWER_TEXT_MAX_LENGTH),
    rating,
    reason: toText(input.reason, 200),
    source: ANSWER_SOURCES.includes(input.source) ? input.source : 'ai',
    audio,
    // 改判过的条目留痕，界面上可以标一下，也方便回头评估模型的判断质量。
    edited: input.edited === true,
    createdAt: normalizeTimestamp(input.createdAt, fallbackTime)
  };
}

function normalizeAnswerLog(raw, options = {}) {
  const ratingValidator = typeof options.ratingValidator === 'function'
    ? options.ratingValidator
    : (value) => (typeof value === 'string' ? value : null);
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const list = Array.isArray(raw)
    ? raw
    : (raw && Array.isArray(raw.entries) ? raw.entries : []);
  const seen = new Set();
  const entries = [];
  for (const item of list) {
    const entry = normalizeAnswerEntry(item, ratingValidator, now);
    if (!entry || seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    entries.push(entry);
  }
  // 落盘时按时间正序存，读回来也是正序；界面上取尾部即最新。
  entries.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return { version: ANSWER_LOG_VERSION, entries };
}

function buildAnswerLog(entries) {
  return {
    version: ANSWER_LOG_VERSION,
    entries: Array.isArray(entries) ? entries : []
  };
}

// 同一张卡超过保留上限时丢最老的。返回新数组，不原地改。
function trimCardAnswers(entries, cardId, keep = ANSWER_KEEP_PER_CARD) {
  const list = Array.isArray(entries) ? entries : [];
  const own = list.filter((entry) => entry.cardId === cardId);
  if (own.length <= keep) {
    return list;
  }
  const dropCount = own.length - keep;
  const dropIds = new Set(
    own
      .slice()
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(0, dropCount)
      .map((entry) => entry.id)
  );
  return list.filter((entry) => !dropIds.has(entry.id));
}

function appendAnswerEntry(log, input, now = Date.now()) {
  const base = log && Array.isArray(log.entries) ? log : { version: ANSWER_LOG_VERSION, entries: [] };
  const audio = normalizeAnswerAudio(input.audio);
  const entry = {
    id: input.id || '',
    cardId: input.cardId || '',
    // 带录音才算语音作答。录音引用不成立时退回文字，
    // 跟 normalizeAnswerEntry 的口径保持一致：同一条记录不能内存里和重载后各说一套。
    kind: audio ? 'voice' : 'text',
    answer: toText(input.answer, ANSWER_TEXT_MAX_LENGTH),
    rating: input.rating,
    reason: toText(input.reason, 200),
    source: input.source === 'manual' ? 'manual' : 'ai',
    audio,
    edited: input.edited === true,
    createdAt: normalizeTimestamp(input.createdAt, new Date(now).toISOString())
  };
  const entries = trimCardAnswers([...base.entries, entry], entry.cardId);
  return buildAnswerLog(entries);
}

function removeAnswerEntry(log, entryId) {
  const base = log && Array.isArray(log.entries) ? log : { version: ANSWER_LOG_VERSION, entries: [] };
  if (typeof entryId !== 'string' || !entryId) {
    return buildAnswerLog(base.entries);
  }
  return buildAnswerLog(base.entries.filter((entry) => entry.id !== entryId));
}

// 改判：替换某条的档位与理由，并打上 edited 标记。
function updateAnswerRating(log, entryId, rating, reason) {
  const base = log && Array.isArray(log.entries) ? log : { version: ANSWER_LOG_VERSION, entries: [] };
  const entries = base.entries.map((entry) => {
    if (entry.id !== entryId) {
      return entry;
    }
    return {
      ...entry,
      rating,
      reason: reason == null ? entry.reason : toText(reason, 200),
      source: 'manual',
      edited: true
    };
  });
  return buildAnswerLog(entries);
}

// 某张卡的历史，按时间倒序（最新在前），供界面直接使用。
function listCardAnswers(log, cardId, limit = 0) {
  const base = log && Array.isArray(log.entries) ? log : { version: ANSWER_LOG_VERSION, entries: [] };
  const own = base.entries
    .filter((entry) => entry.cardId === cardId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return limit > 0 ? own.slice(0, limit) : own;
}

function countCardAnswers(log, cardId) {
  const base = log && Array.isArray(log.entries) ? log : { version: ANSWER_LOG_VERSION, entries: [] };
  return base.entries.reduce((total, entry) => (entry.cardId === cardId ? total + 1 : total), 0);
}

// 删卡片时清掉它的历史，否则 answers.json 会一直攒着再也看不到的孤儿条目。
function pruneAnswersForCards(log, keepCardIds) {
  const base = log && Array.isArray(log.entries) ? log : { version: ANSWER_LOG_VERSION, entries: [] };
  const keep = keepCardIds instanceof Set ? keepCardIds : new Set(keepCardIds || []);
  return buildAnswerLog(base.entries.filter((entry) => keep.has(entry.cardId)));
}

module.exports = {
  ANSWER_LOG_FILE_NAME,
  ANSWER_LOG_VERSION,
  ANSWER_TEXT_MAX_LENGTH,
  ANSWER_KEEP_PER_CARD,
  ANSWER_AUDIO_FILE_NAME_MAX_LENGTH,
  normalizeAnswerAudio,
  normalizeAnswerLog,
  buildAnswerLog,
  appendAnswerEntry,
  removeAnswerEntry,
  updateAnswerRating,
  listCardAnswers,
  countCardAnswers,
  pruneAnswersForCards,
  trimCardAnswers
};
