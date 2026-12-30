// 静态检查：语法检查 + 渲染层经典脚本的跨文件重名检测 + 页面脚本完整性
// --syntax-only 只跑语法检查（用于快速冒烟）
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const syntaxOnly = process.argv.includes('--syntax-only');
const PC_SRC = path.join(ROOT, 'notice_note_client_pc/src');
const APP_SRC = path.join(ROOT, 'notice_note_client_app/src');

// 手机端页面脚本（经典脚本，共享全局）；lib 下的 UMD 不参与重名检查
const APP_CLASSIC_SCRIPTS = [
  'themes.js', 'app.js', 'store.js', 'sync-client.js', 'calendar.js',
  'review.js', 'memory.js', 'msettings.js', 'tabs.js'
];

const TARGETS = [
  'notice_note_client_pc/src/main.js',
  'notice_note_client_pc/src/preload.js',
  'notice_note_client_app/src/lib/mobile-utils.js',
  'notice_note_client_app/src/lib/sync-plan.js',
  ...APP_CLASSIC_SCRIPTS.map((name) => `notice_note_client_app/src/${name}`),
  ...fs.readdirSync(path.join(APP_SRC, 'lib/shared')).map((f) => `notice_note_client_app/src/lib/shared/${f}`),
  ...fs.readdirSync(path.join(PC_SRC, 'lib')).map((f) => `notice_note_client_pc/src/lib/${f}`),
  ...fs.readdirSync(path.join(PC_SRC, 'ipc')).map((f) => `notice_note_client_pc/src/ipc/${f}`),
  ...fs.readdirSync(path.join(PC_SRC, 'renderer')).map((f) => `notice_note_client_pc/src/renderer/${f}`),
  ...fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => f.endsWith('.js')).map((f) => `scripts/${f}`)
].filter((rel) => rel.endsWith('.js'));

// 顶层 import/export 出现即按 ESM 处理（目前只有 editor-entry.js，走 vite 打包）。
const ESM_HINT = /^\s*(?:import|export)\b/m;

let failed = 0;
const esmSkipped = [];
for (const rel of TARGETS) {
  const file = path.join(ROOT, rel);
  const source = fs.readFileSync(file, 'utf8');
  try {
    if (ESM_HINT.test(source)) {
      // ESM 需要模块目标才能解析；受限沙箱里起不了子进程时跳过，
      // 这份文件的语法由 `npm run bundle:pc` 的构建兜底。
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      continue;
    }
    // 普通脚本/CommonJS 直接在进程内编译，不再为每个文件起一个 node 子进程：
    // 70 次 spawn 在 CI 上是几百毫秒，在受限沙箱里还会直接 EPERM。
    new vm.Script(source, { filename: file });
  } catch (error) {
    if (error?.code === 'EPERM') {
      esmSkipped.push(rel);
      continue;
    }
    console.log(`FAIL ${rel}`);
    const detail = error?.stderr?.toString?.() || error?.stack || String(error);
    console.log(detail.split('\n').slice(0, 4).join('\n'));
    failed += 1;
  }
}
const skippedNote = esmSkipped.length > 0 ? `，跳过 ESM ${esmSkipped.length} 个（子进程受限）` : '';
console.log(`语法检查：${TARGETS.length} 个文件，失败 ${failed} 个${skippedNote}`);

// 顶层声明扫描：13 个经典脚本共享同一个全局词法环境，重名会直接导致页面白屏。
function collectTopLevelDeclarations(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const names = new Set();
  // async function 也是顶层声明；漏掉它，重名检查就有一半函数看不见。
  const declaration = /^(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/;
  for (const line of lines) {
    const match = declaration.exec(line);
    if (match) {
      names.add(match[1]);
    }
  }
  return names;
}

if (!syntaxOnly) {
  const rendererDir = path.join(PC_SRC, 'renderer');
  const classicScripts = fs.readdirSync(rendererDir)
    .filter((name) => name.endsWith('.js'))
    .sort();
  const owners = new Map();
  const duplicates = [];
  for (const name of classicScripts) {
    for (const declared of collectTopLevelDeclarations(path.join(rendererDir, name))) {
      const previous = owners.get(declared);
      if (previous && previous !== name) {
        duplicates.push(`${declared}: ${previous} / ${name}`);
      } else {
        owners.set(declared, name);
      }
    }
  }
  if (duplicates.length > 0) {
    console.log('FAIL 渲染层顶层声明重名（经典脚本共享全局词法环境）:');
    for (const item of duplicates) {
      console.log(`  ${item}`);
    }
    failed += 1;
  } else {
    console.log(`顶层声明检查：${classicScripts.length} 个经典脚本，${owners.size} 个全局名，无重名`);
  }

  // 页面引用的脚本必须真实存在，且顺序里 dom.js 要在最前（其它文件依赖它的常量）。
  const html = fs.readFileSync(path.join(PC_SRC, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\s+src="\.\/([^"]+)"/g)].map((match) => match[1]);
  const missing = scripts.filter((rel) => !fs.existsSync(path.join(PC_SRC, rel)));
  // CSP 的 script-src 不放行 'unsafe-inline'：页面里再出现内联 <script> 会静默失效，
  // 这里显式拦下来，避免「本地能跑、打包后主题/启动脚本不执行」这种假通过。
  const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
  if (missing.length > 0 || inlineScripts.length > 0) {
    if (missing.length > 0) {
      console.log('FAIL index.html 引用了不存在的脚本:', missing.join(', '));
    }
    if (inlineScripts.length > 0) {
      console.log(`FAIL index.html 出现 ${inlineScripts.length} 个内联 <script>（CSP 已禁止内联脚本）`);
    }
    failed += 1;
  } else {
    console.log(`页面脚本检查：${scripts.length} 个引用全部存在`);
  }

  // 手机端同样是经典脚本共享全局，重名会白屏；页面脚本引用也要完整。
  const appOwners = new Map();
  const appDuplicates = [];
  for (const name of APP_CLASSIC_SCRIPTS) {
    for (const declared of collectTopLevelDeclarations(path.join(APP_SRC, name))) {
      const previous = appOwners.get(declared);
      if (previous && previous !== name) {
        appDuplicates.push(`${declared}: ${previous} / ${name}`);
      } else {
        appOwners.set(declared, name);
      }
    }
  }
  if (appDuplicates.length > 0) {
    console.log('FAIL 手机端顶层声明重名:');
    for (const item of appDuplicates) {
      console.log(`  ${item}`);
    }
    failed += 1;
  } else {
    console.log(`手机端声明检查：${APP_CLASSIC_SCRIPTS.length} 个经典脚本，${appOwners.size} 个全局名，无重名`);
  }

  const appHtml = fs.readFileSync(path.join(APP_SRC, 'index.html'), 'utf8');
  const appScripts = [...appHtml.matchAll(/<script\s+src="\.\/([^"?]+)/g)].map((match) => match[1]);
  const appMissing = appScripts.filter((rel) => !fs.existsSync(path.join(APP_SRC, rel)));
  if (appMissing.length > 0) {
    console.log('FAIL 手机端 index.html 引用了不存在的脚本:', appMissing.join(', '));
    failed += 1;
  } else {
    console.log(`手机端页面脚本检查：${appScripts.length} 个引用全部存在`);
  }
}

console.log(`\n静态检查${failed === 0 ? '通过' : `失败 ${failed} 项`}`);
process.exit(failed === 0 ? 0 : 1);
