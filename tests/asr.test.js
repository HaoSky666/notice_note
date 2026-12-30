// 语音识别（ASR）的纯函数测试：地址归一化、配置继承、data URL 拼装、
// 回包解析、探针音频、网关错误提取，以及一次对着本地假网关的整轮请求。
//
// 协议要点（2026-12 对着移动云文档与真机实测确认）：语音识别不是 OpenAI 的
// /audio/transcriptions，而是挂在 chat/completions 上——请求体是普通 chat 请求，
// content 里放 { type: 'audio', audio: 'data:audio/webm;base64,...' }，
// 文字在 choices[0].message.content。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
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
  parseTranscript,
  buildAudioDataUrl,
  buildTranscribePayload,
  buildProbeWav,
  extractGatewayMessage,
  resolveTranscribeResult,
  toBase64
} = require('../notice_note_client_pc/src/lib/asr');

test('识别端点和判定端点是同一个：/chat/completions', () => {
  // 已经写全的地址原样返回，不能拼出 .../chat/completions/chat/completions
  assert.equal(
    buildTranscribeEndpoint('https://moma.cmecloud.cn/cmt/v1/chat/completions'),
    'https://moma.cmecloud.cn/cmt/v1/chat/completions'
  );
  // 结尾带斜杠、大小写不一致都要能认
  assert.equal(
    buildTranscribeEndpoint('https://api.example.com/v1/CHAT/COMPLETIONS//'),
    'https://api.example.com/v1/CHAT/COMPLETIONS'
  );
  // 用户只填到网关前缀：不能把已有路径丢掉，直接接最后一段
  assert.equal(
    buildTranscribeEndpoint('https://api.example.com/cmt/v1'),
    `https://api.example.com/cmt/v1${CHAT_COMPLETIONS_SUFFIX}`
  );
  // 老配置里留着 /audio/transcriptions（上一版按 OpenAI 约定推的）：换回来，
  // 否则升级后每次转写都是 404
  assert.equal(
    buildTranscribeEndpoint('https://api.example.com/v1/audio/transcriptions'),
    'https://api.example.com/v1/chat/completions'
  );
  assert.equal(buildTranscribeEndpoint('   '), '');
  assert.equal(buildTranscribeEndpoint(null), '');
  assert.equal(LEGACY_TRANSCRIPTIONS_SUFFIX, '/audio/transcriptions');
});

test('识别配置默认继承判定的地址与 Key，填了就用填的', () => {
  const judge = { baseUrl: 'https://moma.cmecloud.cn/cmt/v1/chat/completions', apiKey: 'sk-judge' };

  const inherited = normalizeAsrConfig({}, judge);
  assert.equal(inherited.endpoint, 'https://moma.cmecloud.cn/cmt/v1/chat/completions');
  assert.equal(inherited.model, ASR_DEFAULT_MODEL);
  assert.equal(inherited.apiKey, 'sk-judge');
  assert.equal(inherited.configured, true);

  // 默认模型是移动云的 ASR，名字按文档写法带组织前缀
  assert.equal(ASR_DEFAULT_MODEL, 'Qwen/Qwen3-ASR-Flash');

  const explicit = normalizeAsrConfig(
    {
      endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions/',
      model: 'paraformer-v2',
      apiKey: 'sk-own'
    },
    judge
  );
  assert.equal(explicit.endpoint, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(explicit.model, 'paraformer-v2');
  assert.equal(explicit.apiKey, 'sk-own');

  // 连判定地址都没有时推不出端点，configured 必须是 false，别让界面以为能转写
  const nothing = normalizeAsrConfig({}, {});
  assert.equal(nothing.endpoint, '');
  assert.equal(nothing.configured, false);
});

test('落盘只存用户真正填过的字段，空串留给「继承」', () => {
  assert.deepEqual(toStoredAsrConfig({}), { endpoint: '', model: '', apiKey: '' });
  assert.deepEqual(toStoredAsrConfig({ endpoint: ' https://a/b/ ', model: ' m ', apiKey: ' k ' }), {
    endpoint: 'https://a/b/chat/completions',
    model: 'm',
    apiKey: 'k'
  });
  assert.deepEqual(toStoredAsrConfig(null), { endpoint: '', model: '', apiKey: '' });
});

test('录音格式与扩展名：认识的归一化，不认识的一律退回 webm', () => {
  assert.equal(normalizeVoiceMimeType('audio/webm;codecs=opus'), 'audio/webm;codecs=opus');
  assert.equal(normalizeVoiceMimeType('AUDIO/OGG'), 'audio/ogg');
  assert.equal(normalizeVoiceMimeType('text/plain'), '');
  assert.equal(normalizeVoiceMimeType(''), '');

  assert.equal(getVoiceExtension('audio/webm;codecs=opus'), 'webm');
  assert.equal(getVoiceExtension('audio/ogg;codecs=opus'), 'ogg');
  assert.equal(getVoiceExtension('audio/mp4'), 'm4a');
  assert.equal(getVoiceExtension('audio/x-wav'), 'wav');
  assert.equal(getVoiceExtension('video/mp4'), 'webm');
  assert.equal(getVoiceExtension(''), 'webm');

  // 录音上限与候选格式是渲染层也要用的常量，别在别处各写一份
  assert.ok(VOICE_MIME_CANDIDATES.includes('audio/webm'));
  assert.ok(ASR_MAX_DURATION_MS > 0);
  assert.ok(ASR_MAX_BYTES > 0);
});

test('音频装进 data URL：只留主类型，base64 原样；空音频不产生 part', () => {
  const b64 = toBase64(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  assert.equal(b64, 'GkXfow==');
  assert.equal(
    buildAudioDataUrl('audio/webm;codecs=opus', b64),
    'data:audio/webm;base64,GkXfow=='
  );
  // 大写、带空格也要归一
  assert.equal(buildAudioDataUrl(' AUDIO/OGG ;codecs=opus', b64), 'data:audio/ogg;base64,GkXfow==');
  // 没有 MIME 时给 webm：Electron 里实际就录这个
  assert.equal(buildAudioDataUrl('', b64), 'data:audio/webm;base64,GkXfow==');
  assert.equal(buildAudioDataUrl('audio/webm', ''), '');

  const payload = buildTranscribePayload(
    { model: 'm' },
    { mimeType: 'audio/webm', base64: b64 }
  );
  assert.deepEqual(payload, {
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'audio', audio: 'data:audio/webm;base64,GkXfow==' }] }]
  });

  // 没音频时 content 是空数组而不是缺字段：网关报错比形状残缺好排查
  assert.deepEqual(buildTranscribePayload({ model: 'm' }, {}).messages[0].content, []);
  // 模型为空退回默认，别把 undefined 发出去
  assert.equal(buildTranscribePayload({}, {}).model, ASR_DEFAULT_MODEL);
});

test('parseTranscript 认各家网关的返回形状', () => {
  // 移动云这条主路径：标准 chat 回包
  assert.equal(parseTranscript({ choices: [{ message: { content: ' 丁 ' } }] }), '丁');
  assert.equal(parseTranscript({ choices: [{ message: { content: '' } }] }), '');

  assert.equal(parseTranscript({ text: ' 今天复习了间隔重复 ' }), '今天复习了间隔重复');
  assert.equal(parseTranscript({ data: { text: '甲' } }), '甲');
  assert.equal(parseTranscript({ output: { transcript: '乙' } }), '乙');
  assert.equal(parseTranscript({ result: { text: '丙' } }), '丙');
  assert.equal(
    parseTranscript({ segments: [{ text: '记' }, { transcript: '忆' }] }),
    '记忆'
  );
  // 纯文本正文（非 JSON）也算，JSON 文本不算，否则会把错误包当转写结果
  assert.equal(parseTranscript('  戊 '), '戊');
  assert.equal(parseTranscript('{"error":"模型未开通"}'), '');
  assert.equal(parseTranscript({}), '');
  assert.equal(parseTranscript(null), '');
  assert.equal(parseTranscript({ segments: [] }), '');
});

test('buildProbeWav 产出能被识别的 16kHz 单声道 PCM16', () => {
  const wav = buildProbeWav(400, 16000);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.toString('ascii', 12, 16), 'fmt ');
  assert.equal(wav.toString('ascii', 36, 40), 'data');

  const samples = Math.round(0.4 * 16000);
  assert.equal(wav.readUInt32LE(24), 16000, '采样率');
  assert.equal(wav.readUInt16LE(22), 1, '单声道');
  assert.equal(wav.readUInt16LE(34), 16, '位深');
  assert.equal(wav.readUInt32LE(40), samples * 2, 'data 段字节数');
  assert.equal(wav.length, 44 + samples * 2);
  assert.equal(wav.readUInt32LE(4), 36 + samples * 2, 'RIFF 段长度');

  // 振幅别顶到 0dBFS：探针只是确认链路，不需要大音量
  let peak = 0;
  for (let index = 0; index < samples; index += 1) {
    peak = Math.max(peak, Math.abs(wav.readInt16LE(44 + index * 2)));
  }
  assert.ok(peak > 0 && peak < 32767 * 0.5);
});

test('extractGatewayMessage 从网关错误正文里捞出人话', () => {
  assert.equal(extractGatewayMessage('{"error":"模型未开通"}'), '模型未开通');
  assert.equal(extractGatewayMessage('{"error":{"message":" 请求的资源不存在 "}}'), '请求的资源不存在');
  assert.equal(extractGatewayMessage('{"error":{"code":"InvalidApiKey"}}'), 'InvalidApiKey');
  assert.equal(extractGatewayMessage('{"message":"缺少 file"}'), '缺少 file');
  assert.equal(extractGatewayMessage('plain gateway said no'), 'plain gateway said no');
  assert.equal(extractGatewayMessage(''), '');
  assert.equal(extractGatewayMessage(null), '');
  // 超长非 JSON 正文只留前 200 字，别把整页 HTML 塞进 toast
  assert.equal(extractGatewayMessage('x'.repeat(500)).length, 200);
});

// 网关返回 → 判定结果。这层是两端唯一没法单测的部分（要真发请求），
// 所以状态码到错误码的映射全放在纯函数里，由这里逐个钉住。
test('转写结果判定：401/403 提示换 Key，404 把网关原话透出来', () => {
  const unauthorized = resolveTranscribeResult(401, '{"error":"InvalidApiKey"}');
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.code, 'AI_UNAUTHORIZED');
  assert.match(unauthorized.message, /InvalidApiKey/);

  // 403 也是 Key 的问题（额度或权限），不能当成「网关抽风」让人反复重试
  assert.equal(resolveTranscribeResult(403, '').code, 'AI_UNAUTHORIZED');

  // 400 是「参数不对」——实测把音频塞进 input_audio 就会回这个，得把网关原话带到界面
  const badRequest = resolveTranscribeResult(
    400,
    '{"error":{"message":"InternalError.Algo.InvalidParameter: The provided URL does not appear to be valid."}}'
  );
  assert.equal(badRequest.ok, false);
  assert.equal(badRequest.code, 'ASR_REQUEST_FAILED');
  assert.match(badRequest.message, /InvalidParameter/);

  const missing = resolveTranscribeResult(
    404,
    '{"error":{"type":"invalid_request_error","message":"请求的资源不存在，请检查请求地址或参数。"}}'
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'ASR_REQUEST_FAILED');
  assert.match(missing.message, /请求的资源不存在/);
  // 正文是空的也不能只报一句「失败」——至少留个 HTTP 码好排查
  assert.match(resolveTranscribeResult(500, '').message, /HTTP 500/);
});

test('转写结果判定：2xx 才解析正文，chat 回包与纯文本都认', () => {
  const ok = resolveTranscribeResult(
    200,
    '{"choices":[{"message":{"content":"熔断是失败率达到阈值就切断请求"}}]}'
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.text, '熔断是失败率达到阈值就切断请求');
  // 有的网关不理 response_format，直接回纯文本
  assert.equal(resolveTranscribeResult(200, '  纯文本转写 ').text, '纯文本转写');
  // OpenAI 那套 verbose_json 的正文也是 text，留着兜底
  assert.equal(
    resolveTranscribeResult(200, '{"task":"transcribe","text":"甲","segments":[]}').text,
    '甲'
  );
});

test('转写结果判定：通道通了但没转出字算失败，探测音可以放行', () => {
  const empty = resolveTranscribeResult(200, '{"choices":[{"message":{"content":""}}]}');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'ASR_EMPTY');
  // 失败文案要说清「还能怎么办」，否则用户只看到「没返回文字」会卡住
  assert.match(empty.message, /手写/);

  // 「测试语音识别」发的是无意义探测音，转不出字是正常结果
  const probe = resolveTranscribeResult(200, '{"choices":[{"message":{"content":""}}]}', { allowEmpty: true });
  assert.equal(probe.ok, true);
  assert.equal(probe.text, '');
  // allowEmpty 只放开「没字」，网络层的失败照样得报
  assert.equal(resolveTranscribeResult(502, 'bad gateway', { allowEmpty: true }).ok, false);
});

// 上面的用例都是拿字符串验的。这里起一个真的 HTTP 服务收请求，
// 把「拼 JSON → 发出去 → 解析回包」整条链路跑一遍：
// 两端那几十行 fetch 是唯一测不到的部分，协议层面的错只有真发一次才暴露。
test('对本地假网关发一次真实转写请求：路径、鉴权与 audio part 都对得上', async () => {
  const seen = [];
  let count = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      count += 1;
      seen.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks)
      });
      // 第二次请求模拟「模型没开通」：网关的 404 答复
      if (count === 2) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"error":{"type":"invalid_request_error","message":"请求的资源不存在，请检查请求地址或参数。"}}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"choices":[{"message":{"content":"熔断是失败率达到阈值就切断请求"}}]}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const endpoint = buildTranscribeEndpoint(`http://127.0.0.1:${port}/v1`);

  try {
    const wav = buildProbeWav();
    const payload = buildTranscribePayload(
      { model: ASR_DEFAULT_MODEL },
      { bytes: wav, mimeType: 'audio/wav', base64: toBase64(wav) }
    );
    const send = async () => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const raw = await response.text();
      return { status: response.status, raw };
    };

    const first = await send();
    assert.equal(first.status, 200);
    const parsed = resolveTranscribeResult(first.status, first.raw);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.text, '熔断是失败率达到阈值就切断请求');

    // 服务端收到的东西要能证明这是一个标准 chat 请求
    const received = seen[0];
    assert.equal(received.method, 'POST');
    assert.equal(received.url, '/v1/chat/completions');
    assert.equal(received.auth, 'Bearer test-key');
    assert.match(received.contentType, /^application\/json/);
    const body = JSON.parse(received.body.toString('utf8'));
    assert.equal(body.model, ASR_DEFAULT_MODEL);
    assert.equal(body.messages[0].role, 'user');
    assert.equal(body.messages[0].content[0].type, 'audio');
    assert.match(body.messages[0].content[0].audio, /^data:audio\/wav;base64,/);
    // 音频字节绕了一圈 base64 之后仍然完整（RIFF 头 + WAVE 标识）
    const decoded = Buffer.from(body.messages[0].content[0].audio.split(',')[1], 'base64');
    assert.deepEqual(decoded, Buffer.from(wav));

    // 同一套代码，网关说 404 时要把它的原话带出来，而不是只报「失败」
    const second = await send();
    assert.equal(second.status, 404);
    const failed = resolveTranscribeResult(second.status, second.raw);
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'ASR_REQUEST_FAILED');
    assert.match(failed.message, /请求的资源不存在/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});