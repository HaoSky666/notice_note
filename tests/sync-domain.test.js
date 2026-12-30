const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const {
  createSyncDomain,
  DEFAULT_PAIR_CODE_TTL_MS
} = require('../notice_note_client_pc/src/lib/sync-domain');

const NOTES_ROOT = path.join(os.tmpdir(), 'nn-sync-domain', 'notes');
const APP_DATA = path.join(NOTES_ROOT, '.notice-note');
const INTERNAL_DIRS = new Set(['.notice-note', '.memory_card', '.study_notice']);

function fakeServer(options = {}) {
  const { port = 47831, failStart = false } = options;
  const server = {
    running: false,
    startCount: 0,
    async start() {
      if (failStart) {
        throw new Error('address already in use');
      }
      server.startCount += 1;
      server.running = true;
    },
    async stop() {
      server.running = false;
    },
    isRunning() {
      return server.running;
    },
    getPort() {
      return port;
    }
  };
  return server;
}

function setup(overrides = {}) {
  const calls = {
    saveConfig: 0,
    changed: 0,
    memoryChanged: 0,
    savedCards: 0,
    savedAnswers: 0
  };
  const state = {
    notes: [],
    resourceFiles: [],
    noteFileMap: new Map(),
    memoryCards: [],
    memorySettings: { studyOrder: 'sequential' },
    dayReminders: [],
    answers: { entries: [] }
  };
  let clock = Date.parse('2026-12-12T10:00:00.000Z');
  const servers = [];
  const serverOptions = overrides.server || {};
  const domain = createSyncDomain({
    port: 47831,
    pairCodeTtlMs: DEFAULT_PAIR_CODE_TTL_MS,
    now: () => clock,
    createServer: (options) => {
      const server = fakeServer({ ...serverOptions, port: serverOptions.port || 47831 });
      servers.push({ server, options });
      return server;
    },
    listAddresses: () => [{ address: '192.168.1.20' }, { address: 'fe80::1' }],
    saveConfig: async () => {
      calls.saveConfig += 1;
    },
    emitChanged: () => {
      calls.changed += 1;
    },
    ensureMemoryCardsLoaded: async () => {},
    ensureMemoryAnswersLoaded: async () => {},
    getExportSnapshot: async () => overrides.snapshot || {
      app: { version: '1.2.0' },
      folders: [],
      notes: [],
      resources: [],
      assets: []
    },
    getNotes: () => state.notes,
    getResourceFiles: () => state.resourceFiles,
    getNoteFileMap: () => state.noteFileMap,
    getReviewDayKeyForNote: overrides.dayKeyForNote || (() => ''),
    getReviewDayKeyForResource: overrides.dayKeyForResource || (() => ''),
    getVisibleNotes: () => state.notes,
    convertNoteImages: (content) => content.replace('/rel/', '/abs/'),
    getMemoryCards: () => state.memoryCards,
    setMemoryCards: (cards) => {
      state.memoryCards = cards;
    },
    getMemorySettings: () => state.memorySettings,
    getDayReminders: () => state.dayReminders,
    getMemoryAnswers: () => state.answers,
    setMemoryAnswers: (log) => {
      state.answers = log;
    },
    saveMemoryCards: async () => {
      calls.savedCards += 1;
    },
    saveMemoryAnswers: async () => {
      calls.savedAnswers += 1;
    },
    emitMemoryChanged: () => {
      calls.memoryChanged += 1;
    },
    getNotesPath: () => NOTES_ROOT,
    getAppDataPath: () => APP_DATA,
    isInternalDirectory: (name) => INTERNAL_DIRS.has(name)
  });
  return {
    domain,
    state,
    calls,
    servers,
    advance(ms) {
      clock += ms;
    }
  };
}

test('未生成配对码时状态字段齐全且默认为关闭', () => {
  const { domain } = setup();
  const status = domain.getStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.running, false);
  assert.equal(status.port, 47831);
  assert.deepEqual(status.addresses, ['192.168.1.20', 'fe80::1']);
  assert.equal(status.pairCode, '');
  assert.equal(status.pairCodeExpiresAt, null);
  assert.equal(status.pairCodeTtlMs, DEFAULT_PAIR_CODE_TTL_MS);
  assert.deepEqual(status.devices, []);
});

test('配对码 30 分钟内有效，过期后不再交出旧码', () => {
  const { domain, advance } = setup();
  domain.createPairCode();
  const code = domain.getStatus().pairCode;
  assert.match(code, /^[A-Z0-9]{6}$/, '配对码是 6 位大写字母数字');

  advance(DEFAULT_PAIR_CODE_TTL_MS - 1000);
  assert.equal(domain.getActivePairCode(), code, '29 分钟时仍有效');

  advance(2000);
  assert.equal(domain.getActivePairCode(), '', '过期后立即失效');
  assert.equal(domain.getStatus().pairCode, '');
  assert.ok(domain.getStatus().pairCodeExpiresAt, '界面仍能显示到期时间');
});

test('hydrate 只恢复带 token 的已配对设备', () => {
  const { domain } = setup();
  domain.hydrate({
    enabled: true,
    tokens: [
      { token: 'tk-1', device: '手机 A', pairedAt: '2026-12-01T00:00:00.000Z' },
      { token: '' },
      { device: '缺 token' },
      null
    ]
  });
  const status = domain.getStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.devices.length, 1);
  assert.equal(status.devices[0].device, '手机 A');
  // 缺 device 时界面显示默认名
  domain.hydrate({ enabled: true, tokens: [{ token: 'tk-2' }] });
  assert.equal(domain.getStatus().devices[0].device, '手机');
});

test('配对设备落盘并广播；移除不存在的设备要报错', async () => {
  const { domain, calls } = setup();
  await domain.addToken('tk-1', '手机 A');
  assert.equal(calls.saveConfig, 1);
  assert.equal(calls.changed, 1);
  assert.equal(domain.getStatus().devices[0].token, 'tk-1');

  await assert.rejects(() => domain.removeDevice('tk-unknown'), /设备不存在或已被移除/);
  const status = await domain.removeDevice('tk-1');
  assert.equal(status.devices.length, 0);
  assert.equal(calls.saveConfig, 2);
});

test('开启同步：启动服务并接线；关闭时停服且作废配对码', async () => {
  const { domain, calls, servers } = setup();
  const status = await domain.setEnabled(true);
  assert.equal(status.running, true);
  assert.equal(calls.saveConfig, 1);
  assert.equal(servers.length, 1);

  const { options } = servers[0];
  domain.createPairCode();
  assert.equal(options.getPairCode(), domain.getActivePairCode(), '服务端取到的是当前有效码');

  const closed = await domain.setEnabled(false);
  assert.equal(closed.running, false);
  assert.equal(closed.pairCode, '');
  assert.equal(servers[0].server.running, false);
  assert.equal(calls.saveConfig, 2);
});

test('端口被占用：开启失败要回滚开关并给出可读错误', async () => {
  const { domain, calls } = setup({ server: { failStart: true } });
  await assert.rejects(
    () => domain.setEnabled(true),
    /同步服务启动失败：address already in use（端口 47831 可能被占用）/
  );
  assert.equal(domain.getStatus().enabled, false);
  assert.equal(calls.saveConfig, 1, '失败后要把关闭状态写回配置');
});

test('清单带 dayKey、资产与记忆段，字段与手机端约定一致', async () => {
  const { domain, state } = setup({
    snapshot: {
      app: { version: '1.2.0' },
      folders: [{ id: 'f1' }],
      notes: [{ id: 'n1', title: '笔记' }],
      resources: [{ id: 'r1', name: '附件.pdf' }],
      assets: [{ path: 'a.png' }]
    },
    dayKeyForNote: (note) => (note.id === 'n1' ? '2026-12-01' : ''),
    dayKeyForResource: (file) => (file.id === 'r1' ? '2026-12-02' : '')
  });
  state.notes = [{ id: 'n1' }];
  state.resourceFiles = [{ id: 'r1' }];
  state.memoryCards = [{ id: 'c1' }];
  state.dayReminders = [{ dayKey: '2026-12-03' }];

  const manifest = await domain.buildManifest();
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.app, { version: '1.2.0' });
  assert.deepEqual(manifest.notes, [{ id: 'n1', title: '笔记', dayKey: '2026-12-01' }]);
  assert.deepEqual(manifest.resources, [{ id: 'r1', name: '附件.pdf', dayKey: '2026-12-02' }]);
  assert.deepEqual(manifest.assets, [{ path: 'a.png' }]);
  assert.deepEqual(manifest.review, { reminders: [{ dayKey: '2026-12-03' }] });
  assert.deepEqual(manifest.memory, {
    cards: [{ id: 'c1' }],
    settings: { studyOrder: 'sequential' }
  });
});

test('正文接口按 ids / since 过滤，并把图片相对路径换成可访问路径', async () => {
  const { domain, state } = setup();
  state.notes = [
    { id: 'n1', updatedAt: '2026-12-01T00:00:00.000Z', content: 'img:/rel/a.png' },
    { id: 'n2', updatedAt: '2026-12-05T00:00:00.000Z', content: 'img:/rel/b.png' },
    { id: 'n3', updatedAt: '2026-12-09T00:00:00.000Z', content: '无图' }
  ];

  const byIds = await domain.getNotesContent({ ids: ['n2'] });
  assert.deepEqual(byIds.notes.map((note) => note.id), ['n2']);
  assert.equal(byIds.notes[0].content, 'img:/abs/b.png');

  const since = await domain.getNotesContent({ since: '2026-12-04' });
  assert.deepEqual(since.notes.map((note) => note.id), ['n2', 'n3']);

  const all = await domain.getNotesContent();
  assert.equal(all.notes.length, 3);
});

test('附件白名单：笔记库内的文件放行，内部目录与越界路径拒绝', () => {
  const { domain } = setup();
  assert.equal(domain.resolveAsset('folder/a.md'), path.join(NOTES_ROOT, 'folder', 'a.md'));
  // 笔记内嵌图片落在内部目录的 notice_note_images 子目录，属于内容，单独放行
  assert.equal(
    domain.resolveAsset('.notice-note/notice_note_images/20261212/a.png'),
    path.join(APP_DATA, 'notice_note_images', '20261212', 'a.png')
  );
  // 其余内部目录（密码哈希、卡片落盘、元数据）一律拒绝
  assert.equal(domain.resolveAsset('.notice-note/metadata.json'), null);
  assert.equal(domain.resolveAsset('.memory_card/cards.json'), null);
  assert.equal(domain.resolveAsset('.study_notice/x.md'), null);
  // 越界与非法入参
  assert.equal(domain.resolveAsset('../outside.md'), null);
  assert.equal(domain.resolveAsset(''), null);
  assert.equal(domain.resolveAsset(null), null);
});

test('回传合并：采纳手机调度、补回 PC 录音，并分别广播', async () => {
  const { domain, state, calls } = setup();
  state.memoryCards = [{
    id: 'c1',
    front: '问题',
    back: '答案',
    interval: 10,
    dueAt: '2026-12-01T00:00:00.000Z',
    lastReviewedAt: '2026-11-10T00:00:00.000Z',
    reps: 3,
    updatedAt: '2026-11-10T00:00:00.000Z'
  }];
  state.answers = {
    entries: [{
      id: 'a1',
      cardId: 'c1',
      rating: 'good',
      createdAt: '2026-11-01T00:00:00.000Z',
      audio: { id: 'v1', fileName: 'pc.wav', mimeType: 'audio/webm', durationMs: 1200, size: 800 }
    }]
  };

  const result = await domain.applyMerge({
    cards: [{
      id: 'c1',
      interval: 30,
      dueAt: '2026-12-20T00:00:00.000Z',
      lastReviewedAt: '2026-11-14T00:00:00.000Z',
      reps: 7,
      updatedAt: '2026-11-14T00:00:00.000Z'
    }],
    answers: [
      { id: 'a2', cardId: 'c1', rating: 'again', createdAt: '2026-11-02T00:00:00.000Z' },
      // 手机上改判过这条（edited: true）且没有录音：合并时不能把 PC 的录音弄丢
      { id: 'a1', cardId: 'c1', rating: 'again', createdAt: '2026-11-01T00:00:00.000Z', edited: true }
    ]
  });

  assert.equal(result.cards.adoptedFromPhone, 1);
  assert.equal(state.memoryCards[0].interval, 30);
  assert.equal(state.memoryCards[0].front, '问题', '内容仍然以 PC 为准');
  assert.equal(calls.savedCards, 1);
  assert.equal(calls.savedAnswers, 1);
  assert.equal(calls.memoryChanged, 2, '卡片与作答各广播一次');

  const restored = state.answers.entries.find((entry) => entry.id === 'a1');
  assert.equal(restored.audio.fileName, 'pc.wav', 'PC 录音引用要补回来');
  assert.equal(restored.rating, 'again', '手机的改判保留');
  assert.ok(state.answers.entries.some((entry) => entry.id === 'a2'));
});

test('回传合并：两端都没变化时不写盘、不广播', async () => {
  const { domain, calls } = setup();
  const result = await domain.applyMerge({ cards: [], answers: [] });
  assert.equal(result.ok, true);
  assert.equal(calls.savedCards, 0);
  assert.equal(calls.savedAnswers, 0);
  assert.equal(calls.memoryChanged, 0);
});

test('配置快照是副本：外部改动不会污染领域状态', () => {
  const { domain } = setup();
  domain.hydrate({ enabled: true, tokens: [{ token: 'tk-1', device: '手机' }] });
  const snapshot = domain.getConfigSnapshot();
  assert.deepEqual(snapshot, { enabled: true, tokens: [{ token: 'tk-1', device: '手机' }] });
  snapshot.tokens[0].device = '被改了';
  snapshot.tokens.push({ token: 'tk-x' });
  assert.equal(domain.getStatus().devices.length, 1);
  assert.equal(domain.getStatus().devices[0].device, '手机');
});