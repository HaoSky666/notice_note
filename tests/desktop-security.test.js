// 桌面端安全基线：CSP 不再放行内联脚本、配对接口有防爆破、导航与权限按白名单收口。
// 这些是「改着改着又拆掉」的高危项，用源码契约锁住。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PC = path.join(ROOT, 'notice_note_client_pc/src');

function pc(file) {
  return fs.readFileSync(path.join(PC, file), 'utf8');
}

test('CSP 禁止内联脚本，主题引导走独立文件', () => {
  const html = pc('index.html');
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  assert.ok(csp, 'index.html 要有 CSP');
  const scriptSrc = /script-src([^;]*)/.exec(csp[1]);
  assert.ok(scriptSrc, 'CSP 要显式声明 script-src');
  assert.doesNotMatch(scriptSrc[1], /'unsafe-inline'/, "script-src 不能放行 'unsafe-inline'");
  assert.match(scriptSrc[1], /'self'/, "script-src 要有 'self'");

  // 内联 <script> 在 CSP 下会被静默拦掉：页面里不能再出现。
  const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
  assert.equal(inlineScripts.length, 0, 'index.html 不能有内联 <script>');

  const boot = pc('renderer/theme-boot.js');
  assert.match(boot, /notice-note:interface-theme/, '引导脚本要读同一个主题 key');
  assert.match(boot, /["']paper["']/, '默认主题仍是 paper');

  const bootIndex = html.indexOf('./renderer/theme-boot.js');
  // 脚本要放在 <body> 之后（它直接写 document.body.dataset.theme），
  // 同时要在其它渲染脚本之前，首屏才不会先白一下再切主题。
  assert.ok(html.indexOf('<body') < bootIndex, 'theme-boot.js 要在 <body> 之后加载');
  const scriptSrcs = [...html.matchAll(/<script\s+src="\.\/([^"]+)"/g)].map((match) => match[1]);
  assert.equal(scriptSrcs[0], 'renderer/theme-boot.js', 'theme-boot.js 要是第一个执行的脚本');
});

test('配对接口有失败限速，CORS 只回显本机来源', () => {
  const server = pc('lib/sync-server.js');
  assert.match(server, /PAIR_FAILURE_LIMIT\s*=\s*\d+/, '要有失败次数上限');
  assert.match(server, /PAIR_LOCKOUT_BASE_MS\s*=\s*/, '要有退避基数');
  assert.match(server, /Retry-After/, '锁定期间要给 Retry-After');
  assert.match(server, /ALLOWED_CORS_ORIGINS/, 'CORS 要按白名单回显');
  assert.doesNotMatch(server, /Access-Control-Allow-Origin',\s*'\*'/, "不能再回 ACAO '*'");
});

test('主进程导航、权限与新窗口按白名单收口', () => {
  const main = pc('main.js');
  assert.match(main, /contextIsolation:\s*true/, '要开 contextIsolation');
  assert.match(main, /nodeIntegration:\s*false/, '要关 nodeIntegration');
  assert.match(main, /sandbox:\s*true/, '要开 sandbox');

  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/, '要禁止新窗口');
  assert.match(main, /on\('will-navigate'/, '要拦 will-navigate');
  assert.match(main, /on\('will-frame-navigate'/, '要拦子框架导航');
  assert.match(main, /appFileRoot/, '导航校验要保持「只能在应用目录内」');

  // 录音要放行 media/audio，其它权限（摄像头、地理位置…）继续拒绝。
  assert.match(main, /setPermissionRequestHandler/, '要有权限请求处理');
  assert.match(main, /if \(permission !== 'media'\)/, '只放行 media');
  assert.match(main, /types\.includes\('audio'\)/, '且只放行音频');
});
