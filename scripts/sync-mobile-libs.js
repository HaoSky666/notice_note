// 把 PC 端的 UMD 纯函数库复制到手机端 src/lib/shared/。
// 单一事实来源在 notice_note_client_pc/src/lib/：改源头后运行 npm run sync:libs。
// Capacitor 的 webDir 是 src，打包只带 src 内的文件，所以必须复制而不是跨目录引用。
// --check：只比较不写入，有漂移就退出 1，给 CI 用来卡「改了源头忘了同步」。
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(ROOT, 'notice_note_client_pc/src/lib');
const TARGET_DIR = path.join(ROOT, 'notice_note_client_app/src/lib/shared');
const CHECK_ONLY = process.argv.includes('--check');

const SHARED_LIBS = [
  'date-utils.js',
  'memory-types.js',
  'sm2-scheduler.js',
  'memory-card-store.js',
  'ai-judge.js',
  'asr.js',
  'day-index.js',
  'sync-merge.js'
];

function buildContent(name) {
  const source = fs.readFileSync(path.join(SOURCE_DIR, name), 'utf8');
  const header = `// 【自动复制】源头：notice_note_client_pc/src/lib/${name}\n`
    + '// 请勿直接编辑本文件；修改源头后运行 npm run sync:libs 重新生成。\n';
  return header + source;
}

// 比较前统一换行符：git 的 autocrlf 会把检出文件写成 CRLF，那不是真漂移。
function normalize(text) {
  return text.replace(/\r\n/g, '\n');
}

if (CHECK_ONLY) {
  const drift = [];
  for (const name of SHARED_LIBS) {
    const targetPath = path.join(TARGET_DIR, name);
    const actual = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
    if (normalize(actual) !== normalize(buildContent(name))) {
      drift.push(name);
    }
  }
  if (drift.length > 0) {
    console.log(`共享库与源头不一致：${drift.join(', ')}`);
    console.log('运行 npm run sync:libs 重新生成');
    process.exit(1);
  }
  console.log(`共享库检查通过：${SHARED_LIBS.length} 个文件与源头一致`);
  process.exit(0);
}

fs.mkdirSync(TARGET_DIR, { recursive: true });
for (const name of SHARED_LIBS) {
  fs.writeFileSync(path.join(TARGET_DIR, name), buildContent(name));
}
console.log(`已复制 ${SHARED_LIBS.length} 个共享库到 ${path.relative(ROOT, TARGET_DIR)}`);
