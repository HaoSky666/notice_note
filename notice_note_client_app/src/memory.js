// 记忆卡 Tab（经典脚本，全局函数以 mem 开头）。
// 复用 PC 的 SM-2 调度器与卡片快照构建（lib/shared），判据与 PC AI 判定完全一致。
// 手机是纯客户端：不新建/编辑/删除卡片；评分改调度、作答写历史，记 dirty 待回传。
// AI 配置（端点/Key/模型）在手机本地填写，不从 PC 同步；失败退回手动四档。
let memType = null;
let memSession = null;
let memShowList = false;
// 类型树的展开态只活在渲染层，不落盘：切走再回来还保留点开过的节点。
let memTypeTreeOpen = false;
const memTypeExpanded = new Set();

// 语音作答的临时状态。录音先落到本机 IndexedDB，提交评分时才把引用挂到作答条目上；
// 没挂上去的由 memPruneVoiceOrphans 当孤儿清掉。
let memRecorder = null;
let memRecordStream = null;
let memRecordChunks = [];
let memRecordStartedAt = 0;
let memRecordTicker = 0;
let memVoiceBusy = '';
let memVoiceError = '';
// 手机端录音要过一遍 base64 才能交给原生 HTTP，太大会把 WebView 的内存撑爆。
const MEM_VOICE_MAX_BYTES = 8 * 1024 * 1024;
const MEM_ASR_TIMEOUT_MS = 60000;

const MEM_RATING_LABELS = { again: '重来', hard: '困难', good: '良好', easy: '简单' };

function memGetLibrary() {
  return NoticeNoteStore.getLibrary();
}

function memGetSnapshot() {
  const library = memGetLibrary();
  return NoticeNoteMemoryCardStore.buildMemorySnapshot(
    library?.memory?.cards || [],
    library?.memory?.settings || {},
    Date.now(),
    { type: memType }
  );
}

function memFindCard(cardId) {
  return (memGetLibrary()?.memory?.cards || []).find((card) => card.id === cardId) || null;
}

// 调度指纹：同步/导入会把电脑上已复习过的卡片状态整份拉过来，
// 会话里还攥着旧的那张，界面就会让人重做一道已经在电脑上做过的题。
function memCardScheduleKey(card) {
  if (!card) {
    return '';
  }
  return [card.state, card.dueAt, card.interval, card.reps, card.lastReviewedAt].join('|');
}

// 会话里那张卡已经不成立了就丢掉：被删掉，或者调度被电脑改过（复习过 / 改过到期时间）。
// 自己刚评过分的会话不参与比对——评分本来就会改卡，结果面要留着。
function memDropStaleSession() {
  const session = memSession;
  if (!session) {
    return false;
  }
  const card = memFindCard(session.cardId);
  const stale = !card
    || (!session.ratedOnce && memCardScheduleKey(card) !== memCardScheduleKey(session.preCard));
  if (!stale) {
    return false;
  }
  memSession = null;
  return true;
}

// 切到记忆 Tab 时调用：上一题已经结算（停在结果面）就翻篇，进来直接出下一题。
// 作答中的会话保留，别把写了一半的答案冲掉。
function memEnterTab() {
  if (memSession?.ratedOnce) {
    memSession = null;
  }
  memPruneVoiceOrphans();
}

function memCreateSession(card) {
  return {
    cardId: card.id,
    phase: 'question',
    preCard: { ...card },
    answer: '',
    answerEntryId: null,
    // 本次作答的录音引用（{ id, fileName, mimeType, durationMs, size }）。
    audio: null,
    // 已经挂到作答条目上的录音不再重复挂：改判不能把同一条历史挂出两份音频。
    audioAttached: false,
    ratedOnce: false,
    judging: false,
    judgeResult: null,
    judgeError: ''
  };
}

function memStartSession(card) {
  memSession = memCreateSession(card);
  memRender();
}

function memPersist() {
  const library = memGetLibrary();
  if (!library) {
    return;
  }
  NoticeNoteStore.runAssetTransaction({ snapshot: library }).catch((error) => {
    console.error('保存记忆卡进度失败:', error);
  });
}

// 助记编辑：手机端唯一能改的内容字段。
// 保存后给卡片打 mnemonicDirty，同步合并时才会采纳手机这一版；
// 没打标记的旧快照不会把 PC 后来改的助记顶回去。
let memMnemonicEditingId = null;

function memOpenMnemonicDialog(cardId) {
  const card = memFindCard(cardId);
  const dialog = document.querySelector('#memMnemonicDialog');
  const input = document.querySelector('#memMnemonicInput');
  const remove = document.querySelector('#memMnemonicDelete');
  if (!card || !dialog || !input) {
    return;
  }
  memMnemonicEditingId = card.id;
  input.value = card.mnemonic || '';
  if (remove) {
    remove.hidden = !String(card.mnemonic || '').trim();
  }
  // 同一个 dialog 连续 showModal 会抛错，先收起再弹。
  if (dialog.open) {
    dialog.close();
  }
  dialog.showModal();
  window.setTimeout(() => {
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, 0);
}

function memCloseMnemonicDialog() {
  document.querySelector('#memMnemonicDialog')?.close();
  memMnemonicEditingId = null;
}

function memSaveMnemonic(value) {
  const cardId = memMnemonicEditingId;
  const library = memGetLibrary();
  const cards = library?.memory?.cards;
  memCloseMnemonicDialog();
  if (!cardId || !Array.isArray(cards)) {
    return;
  }
  const index = cards.findIndex((card) => card.id === cardId);
  if (index < 0) {
    return;
  }
  const next = String(value || '').trim();
  if (next === String(cards[index].mnemonic || '').trim()) {
    return;
  }
  cards[index] = {
    ...cards[index],
    mnemonic: next,
    mnemonicDirty: true,
    updatedAt: new Date().toISOString()
  };
  NoticeNoteStore.addToDirty('cardIds', cardId);
  memPersist();
  memRender();
}

function memSaveMnemonicFromDialog() {
  memSaveMnemonic(document.querySelector('#memMnemonicInput')?.value || '');
}

function memDeleteMnemonic() {
  memSaveMnemonic('');
}

// 评分落库：从评分前的卡状态重新调度（改判也走这里），更新/追加作答记录。
function memApplyRating(rating, { source, reason = '', answer = '' }) {
  const library = memGetLibrary();
  const session = memSession;
  if (!library || !session) {
    return;
  }
  const cards = library.memory?.cards || [];
  const index = cards.findIndex((card) => card.id === session.cardId);
  if (index < 0) {
    return;
  }
  const preCard = session.preCard || cards[index];
  // 会话开始后可能改过助记；评分回写的是整张卡，不带上最新内容会把助记冲回旧值。
  // 调度仍用 preCard（改判不叠加），内容字段取当前卡。
  const base = {
    ...preCard,
    mnemonic: cards[index].mnemonic,
    mnemonicDirty: cards[index].mnemonicDirty
  };
  const next = NoticeNoteSm2Scheduler.scheduleCard(base, rating, library.memory.settings || {}, Date.now());
  // scheduleCard 内部会 normalizeCard，只保留白名单字段，标记会被洗掉，这里补回来。
  if (base.mnemonicDirty) {
    next.mnemonicDirty = true;
  }
  cards[index] = next;
  NoticeNoteStore.addToDirty('cardIds', next.id);

  if (!Array.isArray(library.memory.answers)) {
    library.memory.answers = [];
  }
  let entry = library.memory.answers.find((item) => item.id === session.answerEntryId);
  if (!entry) {
    entry = {
      id: NoticeNoteStore.randomId(),
      cardId: next.id,
      kind: 'text',
      answer: '',
      rating,
      reason: '',
      source,
      edited: false,
      createdAt: new Date().toISOString()
    };
    library.memory.answers.push(entry);
    session.answerEntryId = entry.id;
  }
  // 这次是语音作答：把录音引用挂到条目上，历史里才能回听。
  // 只挂第一次——改判走的是同一条记录，不能挂出两份。
  if (session.audio && !session.audioAttached) {
    entry.audio = { ...session.audio };
    entry.kind = 'voice';
    session.audioAttached = true;
  }
  entry.answer = answer || entry.answer;
  entry.rating = rating;
  entry.reason = reason;
  entry.source = source;
  if (session.ratedOnce) {
    entry.edited = true;
  }
  session.ratedOnce = true;
  NoticeNoteStore.addToDirty('answerIds', entry.id);

  session.phase = 'revealed';
  session.judging = false;
  session.lastRating = rating;
  memPersist();
  memRender();
}

// AI 判定请求：真机优先 Capacitor 原生 HTTP（绕过 WebView CORS），浏览器调试退回 fetch。
// 端点拒绝 thinking 参数时去掉它重试一次（与 PC 主进程同策略）。
async function memAiRequest(endpoint, headers, payload, cfg) {
  const nativeHttp = window.Capacitor?.Plugins?.CapacitorHttp;
  const send = async (body) => {
    if (nativeHttp?.request) {
      const response = await nativeHttp.request({
        url: endpoint,
        method: 'POST',
        headers,
        data: body,
        connectTimeout: cfg.timeoutMs,
        readTimeout: cfg.timeoutMs
      });
      const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
      return { status: response.status, data };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      return { status: response.status, data };
    } finally {
      clearTimeout(timer);
    }
  };

  let result = await send(payload);
  if (result.status === 400 && payload.thinking) {
    const retryPayload = { ...payload };
    delete retryPayload.thinking;
    result = await send(retryPayload);
  }
  if (result.status < 200 || result.status >= 300) {
    const serverMessage = String(
      result.data?.error?.message || result.data?.message || `AI 服务返回 ${result.status}`
    ).slice(0, 200);
    // 网关说「没收到鉴权参数」时，实际原因几乎都是手机本地的 Key 为空/粘贴带了脏字符，
    // 直接甩英文原话会让人以为服务挂了；翻译成能动手的提示，原话留给测试按钮展开。
    const explained = NoticeNoteAiJudge.explainAiJudgeAuthFailure(result.status, serverMessage);
    const error = new Error(explained || serverMessage);
    error.status = result.status;
    error.serverMessage = serverMessage;
    throw error;
  }
  return result.data;
}

async function memCallAi(card, answer, history) {
  const cfg = NoticeNoteStore.getAiConfig();
  if (!NoticeNoteAiJudge.isAiJudgeConfigured(cfg)) {
    throw new Error('AI 判定未配置，请在设置里填写');
  }
  const messages = NoticeNoteAiJudge.buildJudgeMessages({
    front: card.front,
    back: card.back,
    answer,
    history
  });
  const payload = NoticeNoteAiJudge.buildJudgePayload(cfg, messages);
  const endpoint = NoticeNoteAiJudge.buildJudgeEndpoint(cfg.baseUrl);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`
  };
  const data = await memAiRequest(endpoint, headers, payload, cfg);
  const content = data?.choices?.[0]?.message?.content || '';
  const parsed = NoticeNoteAiJudge.parseJudgeReply(content);
  // 和 PC 同一道去重：建议跟卡片原文一字不差就不提示。
  return { ...parsed, ...NoticeNoteAiJudge.normalizeAnswerReview(parsed, card.back) };
}

// 设置页「测试判定」：拿一道 1+1 的假题走与真实判定完全相同的请求路径，
// 一次确认地址 / Key / 模型三样都通；失败时把网关原话也带出来，方便定位是 Key 没带上还是过期。
async function memTestAiConfig() {
  const cfg = NoticeNoteStore.getAiConfig();
  if (!NoticeNoteAiJudge.isAiJudgeConfigured(cfg)) {
    return { ok: false, message: '地址、模型、Key 要填全才能测试（Key 现在是空的）。' };
  }
  const messages = NoticeNoteAiJudge.buildJudgeMessages({
    front: '测试题：1 + 1 等于多少？',
    back: '2',
    answer: '等于 2',
    history: []
  });
  const payload = NoticeNoteAiJudge.buildJudgePayload(cfg, messages);
  const endpoint = NoticeNoteAiJudge.buildJudgeEndpoint(cfg.baseUrl);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`
  };
  try {
    const data = await memAiRequest(endpoint, headers, payload, cfg);
    const content = data?.choices?.[0]?.message?.content || '';
    const parsed = NoticeNoteAiJudge.parseJudgeReply(content);
    const label = MEM_RATING_LABELS[parsed.rating] || parsed.rating;
    return {
      ok: true,
      message: `通道通了：${cfg.model} 把测试题判为「${label}」${parsed.reason ? `（${parsed.reason}）` : ''}`
    };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { ok: false, message: '测试超时了，检查手机网络和 API 地址' };
    }
    const message = error.message || '网络不通';
    const detail = error.serverMessage && error.serverMessage !== message
      ? `；网关原话：${error.serverMessage}`
      : '';
    return { ok: false, message: `测试失败（已保存 Key 长度 ${cfg.apiKey.length} 位）：${message}${detail}` };
  }
}

async function memSubmitAi() {
  const session = memSession;
  const card = session && memFindCard(session.cardId);
  if (!session || !card || session.judging) {
    return;
  }
  const textarea = document.querySelector('#memAnswerInput');
  const answer = String(textarea?.value || '').trim();
  if (!answer) {
    memSetStatus('请先用自己的话写下答案，再提交判定');
    return;
  }
  session.answer = answer;
  session.judging = true;
  session.judgeError = '';
  memRenderStudy();
  const library = memGetLibrary();
  const history = (library.memory?.answers || [])
    .filter((entry) => entry.cardId === card.id)
    .slice(-NoticeNoteAiJudge.AI_JUDGE_HISTORY_LIMIT)
    .reverse();
  try {
    const result = await memCallAi(card, answer, history);
    session.judgeResult = result;
    memApplyRating(result.rating, { source: 'ai', reason: result.reason, answer });
  } catch (error) {
    // 判定失败：翻面 + 手动四档兜底，与 PC 行为一致
    session.judging = false;
    session.judgeError = error.message || 'AI 判定失败';
    session.phase = 'revealed';
    memRenderStudy();
  }
}

function memSetStatus(message) {
  const status = document.querySelector('#memStatus');
  if (status) {
    status.textContent = message;
  }
}

function memNextCard() {
  const snapshot = memGetSnapshot();
  const queue = {
    learning: snapshot.queue.learning.map(memFindCard).filter(Boolean),
    due: snapshot.queue.due.map(memFindCard).filter(Boolean),
    newCards: snapshot.queue.newCards.map(memFindCard).filter(Boolean)
  };
  const next = NoticeNoteMemoryCardStore.pickNextCard(queue);
  if (!next) {
    memSession = null;
    memRender();
    return;
  }
  memStartSession(next);
}

function memRenderRatingButtons(container, { compact = false } = {}) {
  const session = memSession;
  const card = session && memFindCard(session.cardId);
  if (!card) {
    return;
  }
  const preview = NoticeNoteSm2Scheduler.previewIntervals(
    session.preCard || card,
    memGetLibrary().memory?.settings || {},
    Date.now()
  );
  const bar = document.createElement('div');
  bar.className = compact ? 'mem-rating-bar is-compact' : 'mem-rating-bar';
  for (const rating of NoticeNoteSm2Scheduler.RATINGS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mem-rating mem-rating-${rating}`;
    const label = document.createElement('strong');
    label.textContent = MEM_RATING_LABELS[rating];
    const gap = document.createElement('span');
    gap.textContent = preview[rating]?.label || '—';
    button.append(label, gap);
    if (session.lastRating === rating) {
      button.classList.add('is-current');
    }
    button.addEventListener('click', () => {
      memApplyRating(rating, {
        source: 'manual',
        reason: session.judgeResult ? '手动改判' : '',
        answer: session.answer
      });
    });
    bar.append(button);
  }
  container.append(bar);
}

// 背面审阅：AI 认为卡片自己的答案有误/不全时，给一版可复制的替换答案。
// 手机端没有编辑入口（卡片只在 PC 上写），所以这里只提示 + 复制，
// 文案要写清「去电脑端改」，否则会以为手机上能直接改。
function memRenderAnswerReview(area, judgeResult) {
  const verdict = judgeResult?.answerVerdict;
  const suggestion = String(judgeResult?.suggestedBack || '').trim();
  if ((verdict !== 'wrong' && verdict !== 'partial') || !suggestion) {
    return;
  }
  const box = document.createElement('div');
  box.className = 'mem-answer-review';

  const head = document.createElement('div');
  head.className = 'mem-answer-review-head';
  const badge = document.createElement('strong');
  badge.className = 'mem-answer-review-badge';
  badge.dataset.verdict = verdict;
  badge.textContent = verdict === 'wrong' ? '卡片答案有误' : '卡片答案不全';
  head.append(badge);
  const note = String(judgeResult.answerNote || '').trim();
  if (note) {
    const noteEl = document.createElement('p');
    noteEl.className = 'mem-answer-review-note';
    noteEl.textContent = note;
    head.append(noteEl);
  }

  const text = document.createElement('div');
  text.className = 'mem-answer-review-text';
  text.textContent = suggestion;

  const actions = document.createElement('div');
  actions.className = 'mem-answer-review-actions';
  const hint = document.createElement('span');
  hint.className = 'mem-answer-review-hint';
  hint.textContent = '到电脑端改这张卡的背面';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary-action mem-answer-review-copy';
  copy.textContent = '复制';
  copy.addEventListener('click', async () => {
    try {
      await memWriteClipboard(suggestion);
      copy.textContent = '已复制';
    } catch {
      copy.textContent = '复制失败';
    }
    window.setTimeout(() => {
      copy.textContent = '复制';
    }, 1500);
  });
  actions.append(hint, copy);

  box.append(head, text, actions);
  area.append(box);
}

// WebView 里 navigator.clipboard 偶发不可用（没焦点、权限被拒、非安全上下文），
// 这时退回 textarea + execCommand；两条都失败才报错。
async function memWriteClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 继续走兜底
    }
  }
  const temp = document.createElement('textarea');
  temp.value = text;
  temp.setAttribute('readonly', '');
  temp.style.position = 'fixed';
  temp.style.opacity = '0';
  document.body.append(temp);
  temp.select();
  const ok = document.execCommand('copy');
  temp.remove();
  if (!ok) {
    throw new Error('copy failed');
  }
}

// ---- 语音作答 ----
// 录音存本机 IndexedDB，转写完把文字填进作答框；提交评分时录音引用挂到作答条目，
// 历史里就能回听。音频本体不参与同步（体积太大），PC 端只显示「录音在手机里」。

function memVoiceSupported() {
  return Boolean(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);
}

function memPickVoiceMime() {
  if (!window.MediaRecorder || typeof window.MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  return NoticeNoteAsr.VOICE_MIME_CANDIDATES.find((mime) => window.MediaRecorder.isTypeSupported(mime)) || '';
}

// 录音期间重新渲染会把 textarea 重建，先把用户敲进去的字收进会话，别丢。
function memSyncAnswerDraft() {
  const textarea = document.querySelector('#memAnswerInput');
  if (textarea && memSession) {
    memSession.answer = String(textarea.value || '');
  }
}

function memFormatDuration(durationMs) {
  const totalSeconds = Math.max(0, Math.round(Number(durationMs) / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

function memStopRecording() {
  if (memRecordTicker) {
    window.clearInterval(memRecordTicker);
    memRecordTicker = 0;
  }
  const recorder = memRecorder;
  if (recorder && recorder.state !== 'inactive') {
    recorder.stop();
    return;
  }
  memVoiceBusy = '';
  memReleaseRecorder();
  memRenderStudy();
}

function memReleaseRecorder() {
  if (memRecordStream) {
    for (const track of memRecordStream.getTracks()) {
      track.stop();
    }
  }
  memRecordStream = null;
  memRecorder = null;
  memRecordStartedAt = 0;
}

async function memStartRecording() {
  if (!memSession || memSession.phase !== 'question' || memVoiceBusy) {
    return;
  }
  memSyncAnswerDraft();
  memVoiceError = '';
  if (!memVoiceSupported()) {
    memVoiceError = '这个浏览器不支持录音，先用文字回答';
    memRenderStudy();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = memPickVoiceMime();
    const recorder = mimeType ? new window.MediaRecorder(stream, { mimeType }) : new window.MediaRecorder(stream);
    memRecordStream = stream;
    memRecordChunks = [];
    memRecorder = recorder;
    memVoiceBusy = 'recording';
    memRecordStartedAt = Date.now();
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        memRecordChunks.push(event.data);
      }
    };
    recorder.onstop = () => {
      memFinishRecording(recorder.mimeType || mimeType || 'audio/webm');
    };
    recorder.start();
    memRecordTicker = window.setInterval(() => {
      if (!memRecordStartedAt) {
        return;
      }
      const seconds = Math.max(0, Math.round((Date.now() - memRecordStartedAt) / 1000));
      memSetStatus(`录音中 ${memFormatDuration(seconds * 1000)}，说完点「停止并转文字」`);
      // 到上限自动收口：再录下去只会让上传和本机内存都难受。
      if (Date.now() - memRecordStartedAt >= NoticeNoteAsr.ASR_MAX_DURATION_MS) {
        memStopRecording();
      }
    }, 500);
    memSetStatus('录音中 0:00，说完点「停止并转文字」');
    memRenderStudy();
  } catch (error) {
    memVoiceBusy = '';
    memReleaseRecorder();
    memVoiceError = error?.name === 'NotAllowedError' || error?.name === 'SecurityError'
      ? '没拿到麦克风权限：在系统设置里允许本应用录音后再试'
      : '打不开麦克风，看看是不是被别的应用占着';
    memRenderStudy();
  }
}

// 停止录音后的收尾：先落盘（后面转写失败、切卡、崩了，录音还在），再转写。
async function memFinishRecording(mimeType) {
  const durationMs = Math.max(0, Date.now() - memRecordStartedAt);
  memReleaseRecorder();
  const chunks = memRecordChunks;
  memRecordChunks = [];
  memVoiceBusy = '';
  const session = memSession;
  const mime = NoticeNoteAsr.normalizeVoiceMimeType(mimeType) || 'audio/webm';
  const blob = new Blob(chunks, { type: mime });
  if (!session) {
    return;
  }
  if (blob.size < 1024) {
    memVoiceError = '这段录音太短了，再说一遍';
    memRenderStudy();
    return;
  }
  if (blob.size > MEM_VOICE_MAX_BYTES) {
    memVoiceError = `这段录音太大（${Math.round(blob.size / 1024 / 1024)}MB），控制在 5 分钟以内`;
    memRenderStudy();
    return;
  }
  const id = NoticeNoteStore.randomId();
  const meta = {
    id,
    fileName: `${id}.${NoticeNoteAsr.getVoiceExtension(mime)}`,
    mimeType: mime,
    durationMs: Math.min(Math.round(durationMs), NoticeNoteAsr.ASR_MAX_DURATION_MS),
    size: blob.size
  };
  try {
    await NoticeNoteStore.saveVoiceBlob({ id, blob, cardId: session.cardId, mimeType: mime });
  } catch (error) {
    memVoiceError = error.message || '录音存到手机本地失败';
    memRenderStudy();
    return;
  }
  session.audio = meta;
  session.audioAttached = false;
  memRenderStudy();
  await memTranscribeRecording(meta, blob);
}

// 转写：POST 到 /chat/completions，content 里放一个 audio part（data URL），
// 云端回普通 chat 回包，文字在 choices[0].message.content。端点/Key 与 AI 判定共用一套。
async function memTranscribeRecording(meta, blob) {
  const session = memSession;
  if (!session || !meta || !blob || memVoiceBusy) {
    return;
  }
  memSyncAnswerDraft();
  const cfg = NoticeNoteStore.getAsrConfig();
  if (!cfg.configured) {
    memVoiceError = '语音识别没配置：录音已存在手机上，可以在设置里补端点/模型/Key，也可以直接手写';
    memRenderStudy();
    return;
  }
  memVoiceBusy = 'transcribing';
  memVoiceError = '';
  memRenderStudy();
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const result = await memRequestTranscript(cfg, meta, bytes);
    if (!result.ok) {
      memVoiceError = result.message;
    } else {
      const text = String(result.text || '').trim();
      if (text) {
        session.answer = [String(session.answer || '').trim(), text].filter(Boolean).join('\n');
      } else {
        memVoiceError = '语音识别没返回文字，直接手写补充';
      }
    }
  } catch (error) {
    memVoiceError = error?.name === 'AbortError'
      ? '语音识别超时了，检查网络后再试（录音已经存好）'
      : `语音识别失败：${error.message || '网络不通'}`;
  } finally {
    memVoiceBusy = '';
    memRenderStudy();
  }
}

async function memRequestTranscript(cfg, meta, bytes, options) {
  // 移动云把识别模型挂在 chat/completions 上：正常 JSON 请求，content 里放一个
  // { type:'audio', audio:'data:audio/webm;base64,...' } 的 part，回复还是普通 chat 回包。
  // 所以这里不用 multipart，也不用 CapacitorHttp 的 dataType:'file'——字符串 JSON 直接发。
  const payload = NoticeNoteAsr.buildTranscribePayload(cfg, {
    base64: NoticeNoteAsr.toBase64(bytes),
    mimeType: meta.mimeType
  });
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`
  };
  const nativeHttp = window.Capacitor?.Plugins?.CapacitorHttp;
  if (nativeHttp?.request) {
    // 原生 HTTP 绕开 WebView 的 CORS 与混合内容限制。
    const response = await nativeHttp.request({
      url: cfg.endpoint,
      method: 'POST',
      headers,
      data: body,
      dataType: 'json',
      connectTimeout: MEM_ASR_TIMEOUT_MS,
      readTimeout: MEM_ASR_TIMEOUT_MS
    });
    const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? '');
    return NoticeNoteAsr.resolveTranscribeResult(response.status, raw, options);
  }
  // 浏览器调试：同一个 JSON 直接发。
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), MEM_ASR_TIMEOUT_MS);
  try {
    const response = await fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal
    });
    return NoticeNoteAsr.resolveTranscribeResult(response.status, await response.text(), options);
  } finally {
    window.clearTimeout(timer);
  }
}

// 设置页「测试识别」用：拿一段 0.4 秒探测音跑通地址/Key/模型三样。
// 探测音没有语义，转出空文本也算通——不然永远测不出「通道是好的」。
async function memTestAsrConfig() {
  const cfg = NoticeNoteStore.getAsrConfig();
  if (!cfg.configured) {
    return { ok: false, message: '识别地址、模型、Key 要填全（或者先把上面的 AI 判定配好）' };
  }
  const meta = { fileName: 'probe.wav', mimeType: 'audio/wav' };
  try {
    return await memRequestTranscript(cfg, meta, NoticeNoteAsr.buildProbeWav(), { allowEmpty: true });
  } catch (error) {
    return {
      ok: false,
      message: error?.name === 'AbortError'
        ? '测试超时了，检查网络和识别地址'
        : `测试失败：${error.message || '网络不通'}`
    };
  }
}

async function memRetranscribe(meta) {
  if (!meta) {
    return;
  }
  const blob = await NoticeNoteStore.readVoiceBlob(meta.id);
  if (!(blob instanceof Blob)) {
    memVoiceError = '这段录音不在这台手机上';
    memRenderStudy();
    return;
  }
  await memTranscribeRecording(meta, blob);
}

async function memDiscardRecording(session) {
  const audio = session?.audio;
  if (!audio) {
    return;
  }
  session.audio = null;
  session.audioAttached = false;
  memVoiceError = '';
  // 已经挂到作答条目上的录音不能删：历史里还引用着。
  if (!session.answerEntryId) {
    await NoticeNoteStore.deleteVoiceBlob(audio.id).catch(() => {});
  }
  memRenderStudy();
}

// 会话丢弃、切换之后，把没被任何作答记录引用的录音清掉。
async function memPruneVoiceOrphans() {
  const library = memGetLibrary();
  if (!library) {
    return;
  }
  const keep = (library.memory?.answers || [])
    .map((entry) => entry.audio?.id)
    .filter(Boolean);
  if (memSession?.audio?.id) {
    keep.push(memSession.audio.id);
  }
  try {
    await NoticeNoteStore.pruneVoices(keep);
  } catch (error) {
    console.error('清理手机本地孤儿录音失败:', error);
  }
}

// 历史与本次作答共用的播放器：URL 是异步取的，先占位，取到了再挂 src。
function memCreateVoicePlayer(audio) {
  const wrap = document.createElement('div');
  wrap.className = 'mem-voice-player';
  if (!audio || !audio.id) {
    return wrap;
  }
  const player = document.createElement('audio');
  player.controls = true;
  player.preload = 'none';
  player.className = 'mem-voice-audio';
  const note = document.createElement('span');
  note.className = 'mem-voice-note';
  note.textContent = '加载录音…';
  wrap.append(player, note);
  const cached = NoticeNoteStore.peekVoiceUrl(audio.id);
  if (cached) {
    player.src = cached;
    note.textContent = memFormatDuration(audio.durationMs);
    return wrap;
  }
  NoticeNoteStore.ensureVoiceUrl(audio.id).then((url) => {
    if (!player.isConnected) {
      return;
    }
    if (url) {
      player.src = url;
      note.textContent = memFormatDuration(audio.durationMs);
    } else {
      player.remove();
      note.textContent = '这段录音不在这台手机上';
    }
  }).catch(() => {
    note.textContent = '录音读不出来';
  });
  return wrap;
}

// 问题面的录音区：开始/停止/重录/丢掉 + 当前这段的回听。
function memRenderVoiceControls(area, session) {
  const box = document.createElement('div');
  box.className = 'mem-voice';
  const head = document.createElement('div');
  head.className = 'mem-voice-head';
  const label = document.createElement('span');
  label.className = 'mem-voice-label';
  label.textContent = '语音回答';
  head.append(label);

  if (memVoiceBusy === 'recording') {
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'mem-voice-stop';
    stop.textContent = '停止并转文字';
    stop.addEventListener('click', memStopRecording);
    head.append(stop);
  } else if (memVoiceBusy === 'transcribing') {
    const busy = document.createElement('span');
    busy.className = 'mem-voice-busy';
    busy.textContent = '正在转文字…';
    head.append(busy);
  } else if (session.audio) {
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'secondary-action mem-voice-again';
    again.textContent = '重录';
    again.addEventListener('click', async () => {
      await memDiscardRecording(session);
      memStartRecording();
    });
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'mem-voice-drop';
    drop.textContent = '不要这段';
    drop.addEventListener('click', () => {
      memDiscardRecording(session);
    });
    head.append(again, drop);
    if (NoticeNoteStore.getAsrConfig().configured) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'mem-voice-retry';
      retry.textContent = '重新转文字';
      retry.addEventListener('click', () => memRetranscribe(session.audio));
      head.append(retry);
    }
  } else if (memVoiceSupported()) {
    const start = document.createElement('button');
    start.type = 'button';
    start.className = 'mem-voice-start';
    start.textContent = '开始录音';
    start.addEventListener('click', memStartRecording);
    head.append(start);
  } else {
    const unavailable = document.createElement('span');
    unavailable.className = 'mem-voice-busy';
    unavailable.textContent = '这个环境不支持录音';
    head.append(unavailable);
  }

  box.append(head);
  if (session.audio) {
    box.append(memCreateVoicePlayer(session.audio));
  }
  if (memVoiceError) {
    const error = document.createElement('p');
    error.className = 'mem-voice-error';
    error.textContent = memVoiceError;
    box.append(error);
  }
  area.append(box);
}

// 答案面的作答历史：最近几条摆出来，带录音的可以直接回听。
function memRenderHistory(area, card) {
  const entries = (memGetLibrary()?.memory?.answers || [])
    .filter((entry) => entry.cardId === card.id)
    .slice(-8)
    .reverse();
  if (entries.length === 0) {
    return;
  }
  const details = document.createElement('details');
  details.className = 'mem-history';
  const summary = document.createElement('summary');
  summary.textContent = `作答历史（${entries.length} 条，最近在前）`;
  details.append(summary);
  const list = document.createElement('div');
  list.className = 'mem-history-list';
  for (const entry of entries) {
    const item = document.createElement('div');
    item.className = 'mem-history-item';
    const head = document.createElement('div');
    head.className = 'mem-history-head';
    const time = document.createElement('span');
    time.className = 'mem-history-time';
    const parsed = new Date(entry.createdAt);
    time.textContent = Number.isFinite(parsed.getTime())
      ? parsed.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '';
    const rating = document.createElement('strong');
    rating.className = `mem-history-rating mem-rate-${entry.rating}`;
    rating.textContent = MEM_RATING_LABELS[entry.rating] || entry.rating || '';
    head.append(time, rating);
    if (entry.audio) {
      const badge = document.createElement('span');
      badge.className = 'mem-history-voice';
      badge.textContent = '语音';
      head.append(badge);
    }
    item.append(head);
    if (entry.answer) {
      const text = document.createElement('p');
      text.className = 'mem-history-answer';
      text.textContent = entry.answer;
      item.append(text);
    }
    if (entry.audio) {
      item.append(memCreateVoicePlayer(entry.audio));
    }
    if (entry.reason) {
      const reason = document.createElement('p');
      reason.className = 'mem-history-reason';
      reason.textContent = entry.reason;
      item.append(reason);
    }
    list.append(item);
  }
  details.append(list);
  area.append(details);
}

function memRenderStudy() {
  const area = document.querySelector('#memStudy');
  if (!area) {
    return;
  }
  area.innerHTML = '';
  const session = memSession;
  const card = session && memFindCard(session.cardId);
  if (!session || !card) {
    const empty = document.createElement('div');
    empty.className = 'mem-empty';
    const snapshot = memGetSnapshot();
    empty.textContent = snapshot.stats.total === 0
      ? '电脑端还没有记忆卡。在 PC 记忆页新建卡片后同步即可。'
      : '当前没有待学习的卡片，休息一下吧。';
    area.append(empty);
    return;
  }

  const front = document.createElement('div');
  front.className = 'mem-front markdown-body';
  front.innerHTML = renderMarkdown(card.front || '');
  area.append(front);

  if (card.types?.length > 0) {
    const types = document.createElement('div');
    types.className = 'mem-types';
    for (const name of card.types) {
      const chip = document.createElement('span');
      chip.textContent = `#${name}`;
      types.append(chip);
    }
    area.append(types);
  }

  const aiConfigured = NoticeNoteAiJudge.isAiJudgeConfigured(NoticeNoteStore.getAiConfig());

  if (session.phase === 'question') {
    if (aiConfigured) {
      const textarea = document.createElement('textarea');
      textarea.id = 'memAnswerInput';
      textarea.className = 'mem-answer-input';
      textarea.rows = 6;
      textarea.placeholder = '用自己的话复述答案，AI 会判定掌握程度';
      textarea.value = session.answer || '';
      area.append(textarea);
      const actions = document.createElement('div');
      actions.className = 'mem-actions';
      const submitButton = document.createElement('button');
      submitButton.type = 'button';
      submitButton.className = 'primary-action';
      submitButton.textContent = '提交 AI 判定';
      submitButton.addEventListener('click', () => {
        memSubmitAi();
      });
      const manualButton = document.createElement('button');
      manualButton.type = 'button';
      manualButton.className = 'secondary-action';
      manualButton.textContent = '跳过 AI，手动评分';
      manualButton.addEventListener('click', () => {
        session.answer = String(textarea.value || '').trim();
        session.phase = 'revealed';
        memRenderStudy();
      });
      actions.append(submitButton, manualButton);
      area.append(actions);
      memRenderVoiceControls(area, session);
    } else {
      const revealButton = document.createElement('button');
      revealButton.type = 'button';
      revealButton.className = 'primary-action';
      revealButton.textContent = '显示答案';
      revealButton.addEventListener('click', () => {
        session.phase = 'revealed';
        memRenderStudy();
      });
      area.append(revealButton);
      // 没配 AI 也能语音作答：录音留着、转写出来的字能看，评分自己点。
      memRenderVoiceControls(area, session);
      const hint = document.createElement('p');
      hint.className = 'mem-hint';
      hint.textContent = '在设置里配置 AI 判定后，可先作答再自动判档。';
      area.append(hint);
    }
    return;
  }

  if (session.judging) {
    const judging = document.createElement('p');
    judging.className = 'mem-judging';
    judging.textContent = 'AI 判定中...';
    area.append(judging);
    return;
  }

  // revealed：答案 + 判定结果/失败提示 + 四档（首次手动评分或改判）+ 下一张
  const back = document.createElement('div');
  back.className = 'mem-back markdown-body';
  back.innerHTML = renderMarkdown(card.back || '');
  area.append(back);

  // 助记只在答案面出现，和 PC 一致；问题面给线索等于泄题。
  // 手机端可以在答案面直接写/改，这是手机上唯一能编辑的内容字段。
  const mnemonic = String(card.mnemonic || '').trim();
  if (mnemonic) {
    const note = document.createElement('div');
    note.className = 'mem-mnemonic';
    const head = document.createElement('div');
    head.className = 'mem-mnemonic-head';
    const label = document.createElement('span');
    label.className = 'mem-mnemonic-label';
    label.textContent = '助记';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'mem-mnemonic-edit';
    edit.textContent = '编辑';
    edit.addEventListener('click', () => memOpenMnemonicDialog(card.id));
    head.append(label, edit);
    const text = document.createElement('p');
    text.textContent = mnemonic;
    note.append(head, text);
    area.append(note);
  } else {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'mem-mnemonic-add';
    add.textContent = '＋ 写助记';
    add.addEventListener('click', () => memOpenMnemonicDialog(card.id));
    area.append(add);
  }

  if (session.judgeResult) {
    const result = document.createElement('div');
    result.className = 'mem-judge-result';
    const label = document.createElement('strong');
    label.textContent = `AI 判定：${MEM_RATING_LABELS[session.judgeResult.rating]}`;
    result.append(label);
    if (session.judgeResult.reason) {
      const reason = document.createElement('p');
      reason.textContent = session.judgeResult.reason;
      result.append(reason);
    }
    area.append(result);
    memRenderAnswerReview(area, session.judgeResult);
  }
  if (session.judgeError) {
    const errorBar = document.createElement('div');
    errorBar.className = 'mem-judge-error';
    errorBar.textContent = `AI 判定失败：${session.judgeError}。请手动评分。`;
    area.append(errorBar);
  }

  memRenderRatingButtons(area);

  // 本次作答的录音：评分之后还能回听自己刚说的话。
  if (session.audio) {
    const replay = document.createElement('div');
    replay.className = 'mem-voice-replay';
    const replayLabel = document.createElement('span');
    replayLabel.className = 'mem-voice-label';
    replayLabel.textContent = '本次作答录音';
    replay.append(replayLabel, memCreateVoicePlayer(session.audio));
    area.append(replay);
  }

  memRenderHistory(area, card);

  const nextButton = document.createElement('button');
  nextButton.type = 'button';
  nextButton.className = 'primary-action mem-next';
  nextButton.textContent = '下一张 →';
  nextButton.disabled = !session.ratedOnce;
  nextButton.addEventListener('click', memNextCard);
  area.append(nextButton);
  if (!session.ratedOnce) {
    const hint = document.createElement('p');
    hint.className = 'mem-hint';
    hint.textContent = '先选一档评分，再进入下一张。';
    area.append(hint);
  }
}

function memTypeKey(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

// 打开树时把当前筛选的祖先链展开，否则选中的叶子藏在折叠节点里，看不出自己在哪。
function memExpandTypeAncestors(typeName) {
  const name = String(typeName || '').trim();
  if (!name.includes('.')) {
    return;
  }
  const parts = name.split('.');
  for (let i = 1; i < parts.length; i += 1) {
    memTypeExpanded.add(memTypeKey(parts.slice(0, i).join('.')));
  }
}

// 点已选中的那一项不重复清会话，只把树收起来。
function memSelectType(typeName) {
  const next = typeName || null;
  memTypeTreeOpen = false;
  if (memTypeKey(next) === memTypeKey(memType)) {
    memRenderTypeBar();
    return;
  }
  memType = next;
  memSession = null;
  memRender();
}

// 一个树节点：箭头只管展开，名称和空白处管筛选。
// 行用 div 而不是 button，因为箭头本身是 button，嵌套 button 不合法。
function memCreateTypeRow(node) {
  const hasChildren = node.children.length > 0;
  const expanded = hasChildren && memTypeExpanded.has(memTypeKey(node.full));

  const item = document.createElement('div');
  item.className = 'mem-type-node';
  item.dataset.typeKey = node.full;
  item.setAttribute('role', 'treeitem');
  item.style.setProperty('--mem-type-depth', String(node.depth));
  if (hasChildren) {
    item.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }

  const row = document.createElement('div');
  row.className = 'mem-type-row';
  if (memTypeKey(node.full) === memTypeKey(memType)) {
    row.classList.add('is-active');
  }
  // 阻止冒泡：树的点击会重画/整页重渲染，冒泡到 document 时 target 已经脱离文档，
  // 外部点击监听会把它当成「点了树外面」，刚展开就被收起来。
  row.addEventListener('click', (event) => {
    event.stopPropagation();
    memSelectType(node.full);
  });

  if (hasChildren) {
    const caret = document.createElement('button');
    caret.type = 'button';
    caret.className = 'mem-type-caret';
    caret.textContent = '▸';
    if (expanded) {
      caret.classList.add('is-open');
    }
    caret.setAttribute('aria-label', `${expanded ? '收起' : '展开'}${node.full}`);
    caret.addEventListener('click', (event) => {
      // 别让展开顺带把筛选也切了。
      event.stopPropagation();
      const key = memTypeKey(node.full);
      if (expanded) {
        memTypeExpanded.delete(key);
      } else {
        memTypeExpanded.add(key);
      }
      memRenderTypeBar();
      // 展开出来的子节点可能落在树的滚动区下面，把它带进可视范围（只滚树，不动整页）。
      const treeBox = document.querySelector('#memTypeTree');
      const target = [...(treeBox?.querySelectorAll('.mem-type-node') || [])]
        .find((item) => item.dataset.typeKey === node.full);
      target?.scrollIntoView({ block: 'nearest' });
    });
    row.append(caret);
  } else {
    const spacer = document.createElement('span');
    spacer.className = 'mem-type-caret is-leaf';
    spacer.setAttribute('aria-hidden', 'true');
    row.append(spacer);
  }

  const label = document.createElement('span');
  label.className = 'mem-type-label';
  label.textContent = node.name;
  const count = document.createElement('small');
  count.className = 'mem-type-count';
  count.textContent = String(node.count);
  row.append(label, count);
  item.append(row);

  if (hasChildren && expanded) {
    const group = document.createElement('div');
    group.className = 'mem-type-children';
    group.setAttribute('role', 'group');
    for (const child of node.children) {
      group.append(memCreateTypeRow(child));
    }
    item.append(group);
  }
  return item;
}

// 类型条只在自身里重画：展开/收起不能走整页 memRender，
// 否则正在输入的作答草稿会被清掉（textarea 的值只在提交时写回 session）。
// 卡片全量来自 snapshot.types / stats.allTotal，筛选后类型目录也不会缩水。
function memRenderTypeBar(host, snapshotInput) {
  const bar = host || document.querySelector('#memTypeBar');
  if (!bar) {
    return;
  }
  const snapshot = snapshotInput || memGetSnapshot();
  const catalog = snapshot.types || [];
  bar.hidden = catalog.length === 0;
  bar.innerHTML = '';
  if (catalog.length === 0) {
    memTypeTreeOpen = false;
    return;
  }

  const tree = window.NoticeNoteMemoryTypes?.buildTypeTree(catalog) || [];
  const allTotal = snapshot.stats?.allTotal ?? snapshot.cards.length;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'mem-type-trigger';
  trigger.setAttribute('aria-haspopup', 'tree');
  trigger.setAttribute('aria-expanded', memTypeTreeOpen ? 'true' : 'false');
  const triggerLabel = document.createElement('span');
  triggerLabel.className = 'mem-type-trigger-label';
  triggerLabel.textContent = memType || '全部类型';
  const triggerCount = document.createElement('small');
  triggerCount.className = 'mem-type-trigger-count';
  triggerCount.textContent = String(memType ? snapshot.cards.length : allTotal);
  const triggerCaret = document.createElement('span');
  triggerCaret.className = 'mem-type-trigger-caret';
  triggerCaret.setAttribute('aria-hidden', 'true');
  triggerCaret.textContent = '▾';
  if (memTypeTreeOpen) {
    triggerCaret.classList.add('is-open');
  }
  trigger.append(triggerLabel, triggerCount, triggerCaret);
  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    memTypeTreeOpen = !memTypeTreeOpen;
    if (memTypeTreeOpen) {
      memExpandTypeAncestors(memType);
    }
    memRenderTypeBar(bar);
  });

  const treeBox = document.createElement('div');
  treeBox.className = 'mem-type-tree';
  treeBox.id = 'memTypeTree';
  treeBox.hidden = !memTypeTreeOpen;
  treeBox.setAttribute('role', 'tree');
  treeBox.setAttribute('aria-label', '记忆卡类型');

  const allRow = document.createElement('div');
  allRow.className = 'mem-type-row is-all';
  if (!memType) {
    allRow.classList.add('is-active');
  }
  const allLabel = document.createElement('span');
  allLabel.className = 'mem-type-label';
  allLabel.textContent = '全部';
  const allCount = document.createElement('small');
  allCount.className = 'mem-type-count';
  allCount.textContent = String(allTotal);
  allRow.append(allLabel, allCount);
  allRow.addEventListener('click', (event) => {
    event.stopPropagation();
    memSelectType(null);
  });
  treeBox.append(allRow);

  for (const node of tree) {
    treeBox.append(memCreateTypeRow(node));
  }

  bar.append(trigger, treeBox);
}

function memRender() {
  const panel = document.querySelector('#memoryPanel');
  if (!panel) {
    return;
  }
  panel.innerHTML = '';
  const library = memGetLibrary();
  if (!library) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '还没有内容：先在笔记页点「同步」配对电脑，或导入离线包。';
    panel.append(empty);
    return;
  }

  const snapshot = memGetSnapshot();
  const stats = snapshot.stats;

  // 页面标题：没有它时四格统计直接贴顶，看着像内容被截了一段。
  const heading = document.createElement('div');
  heading.className = 'tab-heading';
  const headingTitle = document.createElement('h2');
  headingTitle.textContent = '记忆卡片';
  heading.append(headingTitle);
  panel.append(heading);

  const statsRow = document.createElement('div');
  statsRow.className = 'mem-stats';
  const items = [
    ['待复习', stats.dueCount],
    ['学习中', stats.learningCount],
    ['新卡', stats.newCount],
    ['今日已评', stats.reviewedToday]
  ];
  for (const [label, value] of items) {
    const item = document.createElement('div');
    item.className = 'mem-stat';
    const number = document.createElement('strong');
    number.textContent = String(value);
    const text = document.createElement('span');
    text.textContent = label;
    item.append(number, text);
    statsRow.append(item);
  }
  panel.append(statsRow);

  // 类型筛选：类型名是 '领域.主题.层级'，平铺 chip 会随卡片增长铺满好几行，
  // 换成「当前筛选 ▾」+ 内联树：点父节点筛整棵子树，点箭头只展开。
  const typeBar = document.createElement('div');
  typeBar.className = 'mem-type-bar';
  typeBar.id = 'memTypeBar';
  panel.append(typeBar);
  memRenderTypeBar(typeBar, snapshot);

  const status = document.createElement('p');
  status.id = 'memStatus';
  status.className = 'mem-status';
  status.setAttribute('role', 'status');
  panel.append(status);

  const study = document.createElement('section');
  study.id = 'memStudy';
  study.className = 'mem-study';
  panel.append(study);
  // 进入页面 / 切筛选后自动取下一张（学习中到期 → 到期复习 → 限额内新卡），
  // 与 PC 记忆页一致；队列真为空时才显示休息提示。
  // 先校验会话：同步过来的新调度一旦变了，这道题就不该再出。
  memDropStaleSession();
  if (!memSession) {
    const queue = {
      learning: snapshot.queue.learning.map(memFindCard).filter(Boolean),
      due: snapshot.queue.due.map(memFindCard).filter(Boolean),
      newCards: snapshot.queue.newCards.map(memFindCard).filter(Boolean)
    };
    const next = NoticeNoteMemoryCardStore.pickNextCard(queue);
    if (next) {
      memSession = memCreateSession(next);
    }
  }
  memRenderStudy();

  // 卡片列表（浏览/点选学习）
  const listToggle = document.createElement('button');
  listToggle.type = 'button';
  listToggle.className = 'secondary-action mem-list-toggle';
  listToggle.textContent = memShowList ? '收起卡片列表' : `浏览卡片列表（${snapshot.cards.length}）`;
  listToggle.addEventListener('click', () => {
    memShowList = !memShowList;
    memRender();
  });
  panel.append(listToggle);

  if (memShowList) {
    const list = document.createElement('div');
    list.className = 'mem-card-list';
    for (const card of snapshot.cards) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'mem-card-row';
      const frontText = document.createElement('span');
      frontText.className = 'mem-card-front';
      frontText.textContent = (card.front || '').replace(/\s+/g, ' ').slice(0, 60) || '（空正面）';
      const due = document.createElement('span');
      due.className = card.isDue || card.state === 'new' ? 'mem-card-due is-due' : 'mem-card-due';
      due.textContent = card.dueLabel;
      row.append(frontText, due);
      row.addEventListener('click', () => {
        memStartSession(card);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      list.append(row);
    }
    panel.append(list);
  }

  const hint = document.createElement('p');
  hint.className = 'mem-hint';
  hint.textContent = '评分与作答保存在手机本地，点笔记页「同步」后回传电脑。';
  panel.append(hint);
}
// 助记弹框只有一份，脚本在 body 末尾加载，这里绑一次即可。
document.querySelector('#memMnemonicSave')?.addEventListener('click', memSaveMnemonicFromDialog);
document.querySelector('#memMnemonicCancel')?.addEventListener('click', memCloseMnemonicDialog);
document.querySelector('#memMnemonicDelete')?.addEventListener('click', memDeleteMnemonic);
document.querySelector('#memMnemonicDialog')?.addEventListener('close', () => {
  memMnemonicEditingId = null;
});

// 类型树是悬浮层：点树外面（含别的 Tab、卡片、空白）就收起，别让它一直盖在内容上。
// 不拦这次点击——拦了用户会以为界面卡住，点哪都没反应。
document.addEventListener('click', (event) => {
  if (!memTypeTreeOpen) {
    return;
  }
  if (event.target.closest && event.target.closest('#memTypeBar')) {
    return;
  }
  memTypeTreeOpen = false;
  memRenderTypeBar();
});
