// 远程图片下载的 SSRF 防护与响应处理测试。
// remote-image.js 顶部 require('electron') 只是为了拿 net.fetch，
// 这里先用 Module._load 桩掉 electron，再加载被测模块；fetch 行为由每个用例替换。
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const fetchCalls = [];
let fetchImpl = async () => {
  throw new Error('测试不应发起真实网络请求');
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      net: {
        fetch: (...args) => {
          fetchCalls.push(args[0]);
          return fetchImpl(...args);
        }
      }
    };
  }
  return originalLoad.apply(this, arguments);
};
const remoteImage = require('../notice_note_client_pc/src/lib/remote-image');
Module._load = originalLoad;

const { MAX_REMOTE_IMAGE_BYTES, isPathInside, isPrivateIpv4, isPrivateIpAddress } = remoteImage;
const { validateRemoteImageUrl, readResponseWithLimit, downloadRemoteImage, getMimeType } = remoteImage;

// 公开 IPv4 字面量：validateRemoteImageUrl 对它不做 DNS 查询，测试不依赖网络。
const PUBLIC_URL = 'http://93.184.216.34/pic.png';

function makeResponse({ status = 200, headers = {}, chunks = [] }) {
  const headerMap = new Map(Object.entries(headers));
  let index = 0;
  let cancelled = false;
  const reader = {
    async read() {
      if (index >= chunks.length) return { done: true, value: undefined };
      const value = chunks[index];
      index += 1;
      return { done: false, value };
    },
    async cancel() {
      cancelled = true;
    },
    releaseLock() {}
  };
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: headerMap,
    body: { getReader: () => reader, cancel: async () => { cancelled = true; } },
    get cancelled() {
      return cancelled;
    }
  };
}

test('isPathInside 只认真正的下级路径', () => {
  const root = process.platform === 'win32' ? 'C:\\notes' : '/notes';
  const child = process.platform === 'win32' ? 'C:\\notes\\a.md' : '/notes/a.md';
  const sibling = process.platform === 'win32' ? 'C:\\notes-evil\\a.md' : '/notes-evil/a.md';
  const parent = process.platform === 'win32' ? 'C:\\notes\\..\\x' : '/notes/../x';
  assert.equal(isPathInside(root, child), true);
  assert.equal(isPathInside(root, root), true);
  assert.equal(isPathInside(root, sibling), false);
  assert.equal(isPathInside(root, parent), false);
});

test('私有 IPv4 段全部拦下，公网段放行', () => {
  for (const address of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '100.64.0.1', '169.254.169.254',
    '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255']) {
    assert.equal(isPrivateIpv4(address), true, address);
  }
  for (const address of ['8.8.8.8', '172.32.0.1', '93.184.216.34', '1.1.1.1']) {
    assert.equal(isPrivateIpv4(address), false, address);
  }
  // 格式非法时按私有处理（fail-closed），不能因为解析失败反而放行。
  assert.equal(isPrivateIpv4('10.0.0'), true);
  assert.equal(isPrivateIpv4('999.1.1.1'), true);
});

test('IPv6 回环、链路本地、ULA、IPv4 映射都算私有', () => {
  for (const address of ['::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0',
    'ff02::1', '::ffff:10.0.0.1', '::ffff:0a00:0001']) {
    assert.equal(isPrivateIpAddress(address), true, address);
  }
  for (const address of ['2606:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateIpAddress(address), false, address);
  }
  assert.equal(isPrivateIpAddress('not-an-ip'), true);
});

test('图片地址只放行公网 http/https 且不带凭据', async () => {
  await assert.rejects(validateRemoteImageUrl('file:///etc/passwd'), /仅支持 HTTP 或 HTTPS/);
  await assert.rejects(validateRemoteImageUrl('ftp://example.com/a.png'), /仅支持 HTTP 或 HTTPS/);
  await assert.rejects(validateRemoteImageUrl('http://user:pw@93.184.216.34/a.png'), /登录凭据/);
  await assert.rejects(validateRemoteImageUrl('http://localhost/a.png'), /本机或私有网络/);
  await assert.rejects(validateRemoteImageUrl('http://127.0.0.1/a.png'), /本机或私有网络/);
  await assert.rejects(validateRemoteImageUrl('http://[::1]/a.png'), /本机或私有网络/);
  await assert.rejects(validateRemoteImageUrl('http://10.0.0.8/a.png'), /本机或私有网络/);
  await assert.rejects(validateRemoteImageUrl('http://169.254.169.254/latest/meta-data'), /本机或私有网络/);
  const url = await validateRemoteImageUrl(PUBLIC_URL);
  assert.equal(url.href, PUBLIC_URL);
});

test('响应体积按 content-length 预先拦截', async () => {
  const response = makeResponse({ headers: { 'content-length': String(MAX_REMOTE_IMAGE_BYTES + 1) } });
  await assert.rejects(readResponseWithLimit(response, MAX_REMOTE_IMAGE_BYTES), /不能超过 20MB/);
});

test('没有 content-length 时流式累计超限也拦截，并 cancel 读取', async () => {
  const chunk = Buffer.alloc(1024);
  const response = makeResponse({ chunks: Array.from({ length: 32 }, () => chunk) });
  await assert.rejects(readResponseWithLimit(response, 8 * 1024), /不能超过 20MB/);
  assert.equal(response.cancelled, true);
});

test('恰好等于上限的响应可以读完', async () => {
  const chunk = Buffer.from([1, 2, 3, 4]);
  const response = makeResponse({ chunks: [chunk, chunk] });
  const buffer = await readResponseWithLimit(response, 8);
  assert.equal(buffer.length, 8);
});

test('空响应体报错而不是返回空图', async () => {
  await assert.rejects(readResponseWithLimit({ headers: new Map(), body: null }, 1024), /响应为空/);
});

test('downloadRemoteImage 带浏览器 UA、限制类型和重定向目标', async () => {
  fetchCalls.length = 0;
  fetchImpl = async () => makeResponse({
    headers: { 'content-type': 'image/png; charset=binary' },
    chunks: [Buffer.from([137, 80, 78, 71])]
  });
  const result = await downloadRemoteImage(PUBLIC_URL);
  assert.equal(result.contentType, 'image/png');
  assert.equal(result.buffer.length, 4);
  assert.equal(fetchCalls[0], PUBLIC_URL);

  fetchImpl = async () => makeResponse({ headers: { 'content-type': 'text/html' }, chunks: [Buffer.from('<html>')] });
  await assert.rejects(downloadRemoteImage(PUBLIC_URL), /图片类型不受支持/);

  fetchImpl = async () => makeResponse({ status: 404, headers: { 'content-type': 'image/png' } });
  await assert.rejects(downloadRemoteImage(PUBLIC_URL), /HTTP 404/);

  // 重定向到内网必须被二次校验拦下来（防 DNS rebinding / 开放重定向打 SSRF）。
  fetchImpl = async () => makeResponse({ status: 302, headers: { location: 'http://10.0.0.1/secret.png' } });
  await assert.rejects(downloadRemoteImage(PUBLIC_URL), /本机或私有网络/);

  fetchImpl = async () => makeResponse({ status: 302, headers: { location: PUBLIC_URL } });
  await assert.rejects(downloadRemoteImage(PUBLIC_URL), /重定向次数过多/);
});

test('静态文件 MIME 覆盖图片/文档/脚本，未知扩展名退回二进制', () => {
  assert.equal(getMimeType('a/b.png'), 'image/png');
  assert.equal(getMimeType('a/b.JPEG'), 'image/jpeg');
  assert.equal(getMimeType('a/b.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(getMimeType('a/b.unknownext'), 'application/octet-stream');
});