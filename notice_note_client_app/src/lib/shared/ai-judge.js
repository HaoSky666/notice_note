// 【自动复制】源头：notice_note_client_pc/src/lib/ai-judge.js
// 请勿直接编辑本文件；修改源头后运行 npm run sync:libs 重新生成。
// AI 判定：把「用户复述的答案」交给大模型，换回四档评分。
//
// 这里只做纯函数（配置归一化、prompt 构建、回复解析），网络请求留在调用方
// （PC 主进程 / 手机端 sync 层），便于单测锁住 prompt 的判定标准和 JSON 解析的容错。
//
// 端点是 OpenAI Chat Completions 兼容协议。默认值对准中国移动移动云（cmecloud）
// 的 CMT 网关：默认值本身已经写全 /chat/completions，buildJudgeEndpoint 不会再拼一次。
//
// UMD：Node 走 module.exports，浏览器挂 window.NoticeNoteAiJudge（手机端复用判据）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.NoticeNoteAiJudge = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const AI_JUDGE_DEFAULT_BASE_URL = 'https://moma.cmecloud.cn/cmt/v1/chat/completions';
  const AI_JUDGE_DEFAULT_MODEL = 'DeepSeek-V4.1-Flash';
  const AI_JUDGE_TIMEOUT_MS = 25000;
  const AI_JUDGE_MIN_TIMEOUT_MS = 5000;
  const AI_JUDGE_MAX_TIMEOUT_MS = 120000;
  // 单条回答长度上限：正常复述一两百字就够，超长的多半是粘贴了整段原文。
  const AI_JUDGE_ANSWER_MAX_LENGTH = 4000;
  const AI_JUDGE_REASON_MAX_LENGTH = 200;
  const AI_JUDGE_HISTORY_LIMIT = 3;
  // 背面审阅：模型给出的一版替换答案。按卡面常用规模限长，
  // 避免它把「补一句」写成一篇教程，把结果条撑开。
  const AI_JUDGE_SUGGESTION_MAX_LENGTH = 2000;
  const AI_JUDGE_BACK_NOTE_MAX_LENGTH = 200;

  const VALID_RATINGS = ['again', 'hard', 'good', 'easy'];
  // 卡片背面自身的状况：ok = 没问题，partial = 说法片面/漏要点，wrong = 事实有错。
  const ANSWER_VERDICTS = ['ok', 'partial', 'wrong'];

  const RATING_LABELS = {
    again: '重来',
    hard: '困难',
    good: '良好',
    easy: '简单'
  };

  // 模型偶尔会无视「只输出英文枚举」的要求，直接把中文档位写回来。
  const RATING_ALIASES = {
    again: 'again',
    hard: 'hard',
    good: 'good',
    easy: 'easy',
    重来: 'again',
    困难: 'hard',
    良好: 'good',
    简单: 'easy'
  };

  // 同样要容错：模型常常把枚举写成中文或同义词。
  const ANSWER_VERDICT_ALIASES = {
    ok: 'ok',
    fine: 'ok',
    correct: 'ok',
    none: 'ok',
    valid: 'ok',
    正确: 'ok',
    没问题: 'ok',
    无误: 'ok',
    partial: 'partial',
    incomplete: 'partial',
    lacking: 'partial',
    incomplete_answer: 'partial',
    部分: 'partial',
    不全: 'partial',
    片面: 'partial',
    不够: 'partial',
    wrong: 'wrong',
    incorrect: 'wrong',
    error: 'wrong',
    false: 'wrong',
    错误: 'wrong',
    有误: 'wrong',
    不对: 'wrong'
  };

  const AI_JUDGE_DEFAULTS = {
    enabled: true,
    baseUrl: AI_JUDGE_DEFAULT_BASE_URL,
    apiKey: '',
    model: AI_JUDGE_DEFAULT_MODEL,
    timeoutMs: AI_JUDGE_TIMEOUT_MS,
    // 移动云的 DeepSeek 默认开推理，reasoning_tokens 会吃掉 max_tokens 导致
    // content 为空。关掉后单次判定从 2-6 秒降到 0.2-1 秒，输出也更稳。
    disableThinking: true
  };

  function toText(value, limit = 0) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!limit || text.length <= limit) {
      return text;
    }
    return text.slice(0, limit);
  }

  // API Key 只可能是可见 ASCII。粘贴时带进来的换行、空格、零宽字符在 PC 上未必出事，
  // 但在 Android 原生 HTTP（HttpURLConnection）里会让 Authorization 头被判非法甚至整条丢掉，
  // 网关只回一句「Authentication parameter not received in Header」，根本看不出是 Key 的问题。
  // 统一在这里清掉空白与不可见字符，两端读到的都是干净的一串；Key 里的斜杠等可见字符原样保留。
  function sanitizeApiKey(value) {
    if (typeof value !== 'string') {
      return '';
    }
    return value.replace(/[\s\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\ufeff]/g, '');
  }

  // 清洗后仍不是可见 ASCII（中文、全角标点、emoji…），说明复制 Key 时混进了别的字符。
  // 返回第一个坏字符的位置，交给设置页提示用户重新复制；没问题返回 null。
  function findInvalidApiKeyChar(value) {
    const match = /[^\x21-\x7e]/.exec(sanitizeApiKey(value));
    return match ? { index: match.index, char: match[0] } : null;
  }

  // 把鉴权失败的网关原话翻译成能直接动手的提示；认不出来返回空串，由调用方回退到原话。
  function explainAiJudgeAuthFailure(status, message) {
    const text = typeof message === 'string' ? message : '';
    if (/authentication parameter not received/i.test(text)) {
      return '请求没带上 API Key（Key 为空，或粘贴的 Key 里混了不可见字符）。请到设置里重新粘贴 Key 并保存';
    }
    if (
      status === 401 ||
      status === 403 ||
      /token expired|invalid_iam_token|unauthorized|token incorrect/i.test(text)
    ) {
      return `API Key 无效或已过期（HTTP ${status || 401}）。请在设置里换一把有效的 Key`;
    }
    return '';
  }

  // baseURL 归一化：去掉尾斜杠，但保留用户写的路径（移动云的 /cmt/v1 前缀就在路径里）。
  function normalizeBaseUrl(value) {
    const text = toText(value);
    if (!text) {
      return AI_JUDGE_DEFAULT_BASE_URL;
    }
    return text.replace(/\/+$/, '');
  }

  function normalizeAiJudgeConfig(input = {}) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const timeout = Number(source.timeoutMs);
    return {
      enabled: source.enabled !== false,
      baseUrl: normalizeBaseUrl(source.baseUrl),
      apiKey: sanitizeApiKey(source.apiKey),
      model: toText(source.model, 120) || AI_JUDGE_DEFAULT_MODEL,
      timeoutMs: Number.isFinite(timeout)
        ? Math.min(AI_JUDGE_MAX_TIMEOUT_MS, Math.max(AI_JUDGE_MIN_TIMEOUT_MS, Math.round(timeout)))
        : AI_JUDGE_TIMEOUT_MS,
      disableThinking: source.disableThinking !== false
    };
  }

  function isAiJudgeConfigured(config) {
    const normalized = normalizeAiJudgeConfig(config);
    return Boolean(normalized.enabled && normalized.apiKey && normalized.baseUrl && normalized.model);
  }

  // 已经带 /chat/completions 的不再重复拼，方便用户直接粘完整 endpoint。
  function buildJudgeEndpoint(baseUrl) {
    const base = normalizeBaseUrl(baseUrl);
    if (/\/chat\/completions$/i.test(base)) {
      return base;
    }
    return `${base}/chat/completions`;
  }

  function truncateAnswer(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length <= AI_JUDGE_ANSWER_MAX_LENGTH) {
      return text;
    }
    return `${text.slice(0, AI_JUDGE_ANSWER_MAX_LENGTH)}…`;
  }

  const JUDGE_SYSTEM_PROMPT = [
    '你是一位严格的间隔重复教练。用户刚看完一张记忆卡的答案，正用自己的话复述。',
    '请判断用户这次掌握的牢固程度，只能四选一：',
    '',
    '- again（重来）：没答上来、答错关键点，或完全跑题',
    '- hard（困难）：答对了一部分，漏掉核心点，或明显卡壳、含糊',
    '- good（良好）：核心点答对，属于正常掌握',
    '- easy（简单）：在答对的基础上还有额外信息，比如补充了边界条件、举了例子、说明了原因',
    '',
    '重要判据：如果只是准确复述了标准答案的内容，没有增加任何新信息，判 good，不要判 easy。',
    'easy 的前提是用户说出了标准答案里没有直接写出的东西。',
    '',
    '评分依据是「机制是否覆盖」，不是「数值是否背对」。',
    '卡片背面里的具体数值（如 50%、1s、10s、20 次、70~80%）是可配置的示例参数，不是必答点。',
    '用户答出对应机制（如「失败率超过阈值」「慢调用比例超阈值」）就算覆盖，不要因为没说出具体数值而扣分。',
    '背面里标为「举例」「示例」或写在括号里的参数，一律不作为评分点。',
    '反过来，只报数值不说机制（例如只回答「50%」）才算没掌握。',
    '',
    '判断要严格：结论正确但复述中暴露误解的，判 hard 或 again。',
    '不要因为用户语气自信就放松标准，也不要因为表述口语化就扣分。',
    '',
    '另外，请顺手审阅这张卡的「背面（标准答案）」本身。这一项与上面的评分互相独立：',
    '',
    '- 背面有事实错误、自相矛盾，或漏掉了问题要求的核心点 → answerVerdict 给 wrong（有错）或 partial（不全）',
    '- 背面没问题 → answerVerdict 给 ok，answerNote 和 suggestedBack 都留空字符串',
    '',
    'answerVerdict 不是 ok 时，suggestedBack 给一版可以直接替换背面的完整答案：',
    '沿用原来的结构与详略，只修正错误、补齐缺口；不要扩写成教程，不要加「修改后：」这类前缀，不要用代码围栏。',
    '只是能写得更漂亮、更详细、多举几个例子，不算问题，不要提，直接给 ok——宁可漏报，也不要硬找问题。',
    '背面本身有错而用户答对了，按用户的实际掌握评分，不要因为和背面不一致就扣分。',
    '',
    '只输出一个 JSON 对象，不要 markdown 围栏，不要任何解释文字：',
    '{"rating":"again|hard|good|easy","reason":"一句话说明依据，指出漏了什么或对了什么",' +
      '"answerVerdict":"ok|partial|wrong","answerNote":"背面的问题，一句话；没有就空字符串",' +
      '"suggestedBack":"替换用的完整答案；answerVerdict 为 ok 时给空字符串"}'
  ].join('\n');

  // 历史只做背景：明确告诉模型「本次判定只看本次回答」，免得它为了体现进步而偏 easy。
  function formatHistoryLine(entry) {
    const label = RATING_LABELS[entry.rating] || entry.rating;
    const answer = toText(entry.answer, 80).replace(/\s+/g, ' ');
    return `- ${label}：${answer || '（空回答）'}`;
  }

  function buildJudgeMessages(input = {}) {
    const front = toText(input.front);
    const back = toText(input.back);
    const answer = truncateAnswer(input.answer);
    const history = Array.isArray(input.history) ? input.history : [];
    const lines = [
      `卡片正面：${front || '（空）'}`,
      '',
      `卡片背面（标准答案）：${back || '（空）'}`,
      '',
      `用户本次回答：${answer || '（空）'}`
    ];
    const recent = history
      .filter((entry) => entry && VALID_RATINGS.includes(entry.rating))
      .slice(0, AI_JUDGE_HISTORY_LIMIT);
    if (recent.length > 0) {
      lines.push(
        '',
        '这张卡最近的作答记录（仅作背景参考，本次判定只看本次回答的质量，不要因为比过去好就抬高档位）：',
        ...recent.map(formatHistoryLine)
      );
    }
    return [
      { role: 'system', content: JUDGE_SYSTEM_PROMPT },
      { role: 'user', content: lines.join('\n') }
    ];
  }

  function buildJudgePayload(config, messages) {
    const normalized = normalizeAiJudgeConfig(config);
    const payload = {
      model: normalized.model,
      messages,
      temperature: 0,
      // 关掉推理后 800 足够；但背面审阅可能带一整版替换答案（上限 2000 字），
      // 1200 会被截断成半个 JSON，所以统一给到 3000。
      max_tokens: 3000,
      response_format: { type: 'json_object' }
    };
    if (normalized.disableThinking) {
      payload.thinking = { type: 'disabled' };
    }
    return payload;
  }

  class AiJudgeParseError extends Error {
    constructor(message, raw) {
      super(message);
      this.name = 'AiJudgeParseError';
      this.code = 'AI_JUDGE_PARSE';
      this.raw = typeof raw === 'string' ? raw.slice(0, 500) : '';
    }
  }

  function stripCodeFence(text) {
    const trimmed = text.trim();
    const fenced = trimmed.match(/^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/);
    return fenced ? fenced[1].trim() : trimmed;
  }

  function pickFirstBalancedObject(text) {
    const start = text.indexOf('{');
    if (start < 0) {
      return null;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === '\\') {
          escaped = true;
        } else if (char === '"') {
          inString = false;
        }
        continue;
      }
      if (char === '"') {
        inString = true;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          return text.slice(start, index + 1);
        }
      }
    }
    return null;
  }

  function normalizeRating(value) {
    const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (VALID_RATINGS.includes(key)) {
      return key;
    }
    return RATING_ALIASES[key] || null;
  }

  function normalizeAnswerVerdict(value) {
    const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (ANSWER_VERDICTS.includes(key)) {
      return key;
    }
    return ANSWER_VERDICT_ALIASES[key] || 'ok';
  }

  // 建议答案可能被模型包在代码围栏里（让它别用，它有时还是会用）。
  function stripAnyFence(text) {
    const trimmed = String(text || '').trim();
    const fenced = trimmed.match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?\s*```$/);
    return fenced ? fenced[1].trim() : trimmed;
  }

  function emptyAnswerReview() {
    return { answerVerdict: 'ok', answerNote: '', suggestedBack: '' };
  }

  // 从解析结果里取背面审阅信息。键名容忍三种写法：
  // 平铺（answerVerdict）、嵌套（answerReview.verdict）、以及模型自造的近义词。
  function readAnswerReview(parsed) {
    const source = parsed && typeof parsed === 'object' ? parsed : {};
    const nested = source.answerReview && typeof source.answerReview === 'object' && !Array.isArray(source.answerReview)
      ? source.answerReview
      : {};
    const verdict = normalizeAnswerVerdict(
      source.answerVerdict ?? source.backVerdict ?? nested.verdict ?? nested.answerVerdict
    );
    const note = toText(
      source.answerNote ?? source.backNote ?? nested.note ?? nested.answerNote,
      AI_JUDGE_BACK_NOTE_MAX_LENGTH
    );
    const suggested = stripAnyFence(toText(
      source.suggestedBack ?? source.suggestedAnswer ?? nested.suggested ?? nested.suggestedBack,
      AI_JUDGE_SUGGESTION_MAX_LENGTH
    ));
    // 说了有问题却没给替换答案，等于只留一句抱怨。这种一律当没提，
    // 结果条只显示「能直接动手改」的情况。
    if (verdict === 'ok' || !suggested) {
      return emptyAnswerReview();
    }
    return { answerVerdict: verdict, answerNote: note, suggestedBack: suggested };
  }

  // 主进程拿到卡片原文后再过一道：建议和原文一字不差就没必要提示。
  function normalizeAnswerReview(input = {}, back = '') {
    const review = readAnswerReview(input);
    if (review.answerVerdict === 'ok') {
      return review;
    }
    const original = toText(back);
    if (original && review.suggestedBack === original) {
      return emptyAnswerReview();
    }
    return review;
  }

  // 解析模型回复。三步容错：严格 JSON → 从文本里抠 JSON 对象 → 全文找档位词。
  // 任何一步都失败才抛错，由调用方转成「判定失败」让用户手选。
  function parseJudgeReply(raw) {
    const text = stripCodeFence(typeof raw === 'string' ? raw : '');
    if (!text) {
      throw new AiJudgeParseError('模型返回为空', raw);
    }

    const candidates = [text, pickFirstBalancedObject(text)].filter(Boolean);
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const rating = normalizeRating(parsed.rating ?? parsed.level ?? parsed.grade);
          if (rating) {
            return {
              rating,
              reason: toText(parsed.reason ?? parsed.explanation ?? parsed.comment, AI_JUDGE_REASON_MAX_LENGTH),
              ...readAnswerReview(parsed)
            };
          }
        }
      } catch {
        // 继续尝试下一个候选
      }
    }

    // 最后兜底：模型把档位写成了自然语言（如「掌握程度：良好」）。
    const lowered = text.toLowerCase();
    const matched = VALID_RATINGS.find((rating) => lowered.includes(rating))
      || Object.keys(RATING_ALIASES).find((label) => text.includes(label));
    if (matched) {
      return {
        rating: RATING_ALIASES[matched] || matched,
        reason: toText(text, AI_JUDGE_REASON_MAX_LENGTH),
        ...emptyAnswerReview()
      };
    }

    throw new AiJudgeParseError('模型回复里没有可识别的档位', raw);
  }

  return {
    AI_JUDGE_DEFAULT_BASE_URL,
    AI_JUDGE_DEFAULT_MODEL,
    AI_JUDGE_DEFAULTS,
    AI_JUDGE_TIMEOUT_MS,
    AI_JUDGE_MIN_TIMEOUT_MS,
    AI_JUDGE_MAX_TIMEOUT_MS,
    AI_JUDGE_ANSWER_MAX_LENGTH,
    AI_JUDGE_REASON_MAX_LENGTH,
    AI_JUDGE_HISTORY_LIMIT,
    AI_JUDGE_SUGGESTION_MAX_LENGTH,
    AI_JUDGE_BACK_NOTE_MAX_LENGTH,
    VALID_RATINGS,
    ANSWER_VERDICTS,
    RATING_LABELS,
    AiJudgeParseError,
    sanitizeApiKey,
    findInvalidApiKeyChar,
    explainAiJudgeAuthFailure,
    normalizeAiJudgeConfig,
    isAiJudgeConfigured,
    buildJudgeEndpoint,
    buildJudgeMessages,
    buildJudgePayload,
    parseJudgeReply,
    normalizeAnswerReview,
    truncateAnswer
  };
});