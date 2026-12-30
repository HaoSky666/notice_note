// 【自动复制】源头：notice_note_client_pc/src/lib/asr.js
// 请勿直接编辑本文件；修改源头后运行 npm run sync:libs 重新生成。
// 语音识别（ASR）配置与请求构造。
//
// 移动云 MoMA 的语音识别**不是一个独立的 /audio/transcriptions 接口**，而是把识别模型
// 挂在 chat/completions 上：请求体里放一个 content part
//   { "type": "audio", "audio": "data:audio/webm;base64,<音频>" }
// 回复就是普通 chat 回包，转写文字在 choices[0].message.content 里。
// （依据：帮助中心「支持模型及抵扣关系」把 Qwen/Qwen3-ASR-Flash 的调用地址写成
//  https://moma.cmecloud.cn/cmt/v1/chat/completions；实测同一把 Key、同一段音频，
//  OpenAI 那套 input_audio 会回 400，这种 DashScope 风格的 audio part 回 200 并给出正确文字。）
//
// 纯函数模块：不碰 fs、不碰网络，方便直接单测（见 tests/asr.test.js）。
// 真正的 IO 在 PC 的 main.js（读文件、发请求）和手机端的 memory.js（录音、发请求）。
//
// 这个文件同时被两端加载：PC 用 require（Node，有 Buffer），手机端当经典脚本
// 塞进页面（浏览器，没有 Buffer）。所以外层套了 UMD，字节层两套实现。

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  } else if (root) {
    root.NoticeNoteAsr = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 默认模型用移动云模型广场里带「音频」标签、且按 token 走 chat 接口的识别模型。
  const ASR_DEFAULT_MODEL = 'Qwen/Qwen3-ASR-Flash';
  // 单段录音上限：5 分钟够说完一段完整回忆，再长也不适合拿来判掌握程度了。
  const ASR_MAX_DURATION_MS = 5 * 60 * 1000;
  // 20MB 是「5 分钟 opus 录音」的十倍余量，超了基本是渲染层算错或恶意调用。
  const ASR_MAX_BYTES = 20 * 1024 * 1024;
  // 识别与判定共用一个端点，只是 content 的形状不同。
  const CHAT_COMPLETIONS_SUFFIX = '/chat/completions';
  // 早期版本按 OpenAI 约定把地址换成 /audio/transcriptions；老配置里可能还留着，
  // 归一化时换回 chat/completions，免得升级后继续 404。
  const LEGACY_TRANSCRIPTIONS_SUFFIX = '/audio/transcriptions';

  // MediaRecorder 能产出的格式，按「浏览器先支持哪个」的顺序排。
  // Electron 里实际是 webm/opus；ogg / mp4 留给别的壳或以后换播放器用。
  const VOICE_MIME_CANDIDATES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ];

  const VOICE_MIME_EXTENSIONS = [
    ['audio/webm', 'webm'],
    ['audio/ogg', 'ogg'],
    ['audio/mp4', 'm4a'],
    ['audio/mpeg', 'mp3'],
    ['audio/wav', 'wav'],
    ['audio/x-wav', 'wav']
  ];

  // Android WebView 和 Chromium 都有 Buffer 之外的选择，这里只用来分支。
  const HAS_NODE_BUFFER = typeof Buffer === 'function' && typeof Buffer.from === 'function';

  function toText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  // ---- 字节层 ----

  function encodeText(text) {
    if (HAS_NODE_BUFFER) {
      return Buffer.from(text, 'utf8');
    }
    return new TextEncoder().encode(text);
  }

  // 把各种「像字节的东西」统一成 Uint8Array 视图，不复制。
  function toUint8(value) {
    if (!value) {
      return new Uint8Array(0);
    }
    if (value instanceof Uint8Array) {
      return value;
    }
    if (value instanceof ArrayBuffer) {
      return new Uint8Array(value);
    }
    return encodeText(String(value));
  }

  // 出口统一走这里：Node 给 Buffer，浏览器原样给 Uint8Array。
  function asBytes(bytes) {
    if (!HAS_NODE_BUFFER) {
      return bytes;
    }
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  // 请求体里音频必须是「data URL」形式的 base64 字符串。
  function toBase64(value) {
    const bytes = toUint8(value);
    if (HAS_NODE_BUFFER) {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    // 一次拼太长的字符串会爆栈，按 32KB 分块。
    let binary = '';
    const step = 0x8000;
    for (let index = 0; index < bytes.length; index += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
    }
    return globalThis.btoa(binary);
  }

  // ---- 端点 ----

  // 识别端点就是判定端点。用户只填到 /cmt/v1 这种前缀时补上最后一段，
  // 因为网关前缀就在路径里，不能把已有路径丢掉。
  function buildTranscribeEndpoint(baseUrl) {
    const url = toText(baseUrl).replace(/\/+$/, '');
    if (!url) {
      return '';
    }
    const lower = url.toLowerCase();
    if (lower.endsWith(CHAT_COMPLETIONS_SUFFIX)) {
      return url;
    }
    if (lower.endsWith(LEGACY_TRANSCRIPTIONS_SUFFIX)) {
      return url.slice(0, url.length - LEGACY_TRANSCRIPTIONS_SUFFIX.length) + CHAT_COMPLETIONS_SUFFIX;
    }
    return url + CHAT_COMPLETIONS_SUFFIX;
  }

  function normalizeTranscribeEndpoint(value) {
    return buildTranscribeEndpoint(toText(value));
  }

  // 语音识别配置归一化。空字段一律「继承判定那边」：
  // 同一个网关、同一把 Key、同一个端点是最常见的情况，少填两个框少两个填错的机会。
  function normalizeAsrConfig(input = {}, aiJudge = {}) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const judge = aiJudge && typeof aiJudge === 'object' && !Array.isArray(aiJudge) ? aiJudge : {};
    const endpoint = normalizeTranscribeEndpoint(source.endpoint)
      || buildTranscribeEndpoint(judge.baseUrl);
    const model = toText(source.model) || ASR_DEFAULT_MODEL;
    const apiKey = toText(source.apiKey) || toText(judge.apiKey);
    return {
      endpoint,
      model,
      apiKey,
      // 端点为空说明连判定地址都没有，这里没法猜。
      configured: Boolean(endpoint && model && apiKey)
    };
  }

  // 落盘时只存用户真正填过的东西，空串表示「继承」，这样以后改判定地址，
  // 语音地址会自动跟着变，不会留下一份过期的副本。
  function toStoredAsrConfig(input = {}) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    return {
      endpoint: toText(source.endpoint) ? normalizeTranscribeEndpoint(source.endpoint) : '',
      model: toText(source.model),
      apiKey: toText(source.apiKey)
    };
  }

  // ---- 音频格式 ----

  function normalizeVoiceMimeType(value) {
    const mime = toText(value).toLowerCase();
    return VOICE_MIME_EXTENSIONS.some(([prefix]) => mime.startsWith(prefix)) ? mime : '';
  }

  // 音频文件扩展名：落盘要用，取不到就退回 webm（Electron 的实际产出）。
  function getVoiceExtension(mimeType) {
    const mime = toText(mimeType).toLowerCase();
    for (const [prefix, ext] of VOICE_MIME_EXTENSIONS) {
      if (mime.startsWith(prefix)) {
        return ext;
      }
    }
    return 'webm';
  }

  // data URL 的 MIME 只取主类型：`audio/webm;codecs=opus` 里的参数不是给网关看的，
  // 带上反而可能被当成非法 format。
  function toAudioMime(mimeType) {
    const mime = toText(mimeType).toLowerCase().split(';')[0].trim();
    return mime || 'audio/webm';
  }

  function buildAudioDataUrl(mimeType, base64) {
    const payload = toText(base64);
    if (!payload) {
      return '';
    }
    return `data:${toAudioMime(mimeType)};base64,${payload}`;
  }

  // ---- 请求体 ----

  function buildTranscribePayload(config, audio = {}) {
    const endpointConfig = config && typeof config === 'object' ? config : {};
    const dataUrl = buildAudioDataUrl(audio.mimeType, audio.base64);
    const content = [];
    if (dataUrl) {
      content.push({ type: 'audio', audio: dataUrl });
    }
    // 音频之外还能带一句提示语，但识别本身不需要：多一段提示就多一次被网关
    // 当成「多模态对话」而不是「转写」的机会，默认不加。
    return {
      model: toText(endpointConfig.model) || ASR_DEFAULT_MODEL,
      messages: [{ role: 'user', content }]
    };
  }

  // ---- 回包 ----

  // 识别模型挂在 chat 接口上，文字在 choices[0].message.content；
  // 其它形状（{ text } / 分段 / 纯文本）留着兜底，换网关时不至于解析不出来。
  function parseTranscript(body) {
    if (typeof body === 'string') {
      const text = body.trim();
      return text && !text.startsWith('{') ? text : '';
    }
    if (!body || typeof body !== 'object') {
      return '';
    }
    const choice = Array.isArray(body.choices) ? body.choices[0] : null;
    const content = choice && choice.message ? toText(choice.message.content) : '';
    if (content) {
      return content;
    }
    const direct = toText(body.text);
    if (direct) {
      return direct;
    }
    for (const key of ['data', 'output', 'result']) {
      const nested = body[key];
      if (nested && typeof nested === 'object') {
        const text = toText(nested.text) || toText(nested.transcript);
        if (text) {
          return text;
        }
      }
    }
    if (Array.isArray(body.segments)) {
      // 长录音按句子分段返回时拼回去，句间不加空格（中文不需要）。
      const joined = body.segments
        .map((segment) => toText(segment && (segment.text || segment.transcript)))
        .join('');
      if (joined) {
        return joined;
      }
    }
    return '';
  }

  // 「测试语音识别」用的探针音频：0.4 秒 440Hz 正弦，16kHz 单声道 PCM16。
  // 不指望它转出什么词，只用来确认地址、Key、模型三样能通到网关。
  function buildProbeWav(durationMs = 400, sampleRate = 16000) {
    const samples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
    const dataSize = samples * 2;
    const bytes = new Uint8Array(44 + dataSize);
    const view = new DataView(bytes.buffer);
    const writeAscii = (text, offset) => {
      for (let index = 0; index < text.length; index += 1) {
        bytes[offset + index] = text.charCodeAt(index) & 0xff;
      }
    };
    writeAscii('RIFF', 0);
    view.setUint32(4, 36 + dataSize, true);
    writeAscii('WAVE', 8);
    writeAscii('fmt ', 12);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii('data', 36);
    view.setUint32(40, dataSize, true);
    for (let index = 0; index < samples; index += 1) {
      const value = Math.sin((index / sampleRate) * 2 * Math.PI * 440) * 0.25;
      view.setInt16(44 + index * 2, Math.round(value * 32767), true);
    }
    return asBytes(bytes);
  }

  // 网关的错误正文通常带一句人话（"模型未开通"/"请求的资源不存在"），
  // 直接透给界面比只报 HTTP 400 有用得多。
  function extractGatewayMessage(text) {
    const raw = toText(text);
    if (!raw) {
      return '';
    }
    try {
      const parsed = JSON.parse(raw);
      const error = parsed && parsed.error;
      if (typeof error === 'string') {
        return error;
      }
      if (error && typeof error === 'object') {
        return toText(error.message) || toText(error.code);
      }
      return toText(parsed.message);
    } catch (_error) {
      return raw.slice(0, 200);
    }
  }

  // HTTP 层只把响应原样交进来，成功 / 没转出字 / 失败由这里统一判。
  // 好处是「401 该提示换 Key」「404 该去控制台开通模型」这类文案只有一处，
  // 而且不用起 Electron 就能测。
  //
  // allowEmpty 给「测试语音识别」用：那段探测音没有语义，转出空文本是正常的，
  // 只要网关回了 2xx 就算通——否则永远测不出「通道可用」。
  function resolveTranscribeResult(status, raw, options = {}) {
    const allowEmpty = Boolean(options && options.allowEmpty);
    if (!(status >= 200 && status < 300)) {
      const detail = extractGatewayMessage(raw) || `HTTP ${status}`;
      return {
        ok: false,
        code: status === 401 || status === 403 ? 'AI_UNAUTHORIZED' : 'ASR_REQUEST_FAILED',
        message: `语音识别失败：${detail}`
      };
    }
    const text = parseTranscript(parseMaybeJson(raw));
    if (!text && !allowEmpty) {
      return {
        ok: false,
        code: 'ASR_EMPTY',
        message: '语音识别没返回文字，可以直接手写补充后再提交'
      };
    }
    return { ok: true, text };
  }

  // 网关可能回 JSON，也可能直接回纯文本；解析失败就当纯文本往下走。
  function parseMaybeJson(raw) {
    const text = typeof raw === 'string' ? raw : '';
    try {
      return JSON.parse(text);
    } catch (_error) {
      return text;
    }
  }

  return {
    ASR_DEFAULT_MODEL,
    ASR_MAX_DURATION_MS,
    ASR_MAX_BYTES,
    CHAT_COMPLETIONS_SUFFIX,
    LEGACY_TRANSCRIPTIONS_SUFFIX,
    VOICE_MIME_CANDIDATES,
    buildTranscribeEndpoint,
    normalizeAsrConfig,
    toStoredAsrConfig,
    normalizeVoiceMimeType,
    getVoiceExtension,
    buildAudioDataUrl,
    buildTranscribePayload,
    parseTranscript,
    buildProbeWav,
    extractGatewayMessage,
    resolveTranscribeResult,
    toBase64
  };
});