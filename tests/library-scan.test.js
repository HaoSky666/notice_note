'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const matter = require('gray-matter');
const { createLibraryScanner, classifyResourceFile } = require('../notice_note_client_pc/src/lib/library-scan');
const { shouldSkipScanEntry } = require('../notice_note_client_pc/src/lib/sanitize');
const { normalizeLoadedNote } = require('../notice_note_client_pc/src/lib/note-normalize');
const { applyResourceMetadata } = require('../notice_note_client_pc/src/lib/resource-metadata');

async function makeWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'notice-note-scan-'));
  const folders = [{ id: 'f1', name: '资料', parentId: null }];
  const calls = { backedUp: [], internalWrites: [] };
  const scanner = createLibraryScanner({
    fs,
    path,
    pathToFileURL,
    matter,
    shouldSkipScanEntry,
    reviewFolderName: '.study_notice',
    getNoteMetadataKey: (filePath) => path.relative(root, filePath).replace(/\\/g, '/'),
    getLatestDateTime: (...values) => values.filter(Boolean).sort().pop() || null,
    normalizeLoadedNote,
    isReviewFolderId: (folderId) => folderId === 'review',
    isValidReviewDate: (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')),
    buildNoteMetadataEntry: (note, fileId, previous) => ({
      id: note.id,
      fileId,
      title: note.title,
      reviewDate: previous?.reviewDate || null
    }),
    backupLegacyMarkdown: async (filePath) => calls.backedUp.push(path.basename(filePath)),
    markInternalNoteWrite: (filePath) => calls.internalWrites.push(path.basename(filePath)),
    atomicWriteFile: (filePath, content) => fs.writeFile(filePath, content, 'utf8'),
    isInternalDirectory: (name) => name.startsWith('.') || name === '.notice-note',
    getFolders: () => folders,
    applyResourceMetadata
  });
  return { root, folders, calls, scanner };
}

test('scanNotes 读取 md/txt，跳过点文件、.folder.json 和未登记目录', async () => {
  const { root, scanner } = await makeWorkspace();
  try {
    await fs.mkdir(path.join(root, '资料'), { recursive: true });
    await fs.mkdir(path.join(root, '野目录'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.md'), '# 标题\n正文', 'utf8');
    await fs.writeFile(path.join(root, 'b.txt'), '纯文本', 'utf8');
    await fs.writeFile(path.join(root, '.hidden.md'), '不该出现', 'utf8');
    await fs.writeFile(path.join(root, '.folder.json'), '{}', 'utf8');
    await fs.writeFile(path.join(root, '野目录', 'c.md'), '未登记目录', 'utf8');
    await fs.writeFile(path.join(root, '资料', 'd.md'), '资料笔记', 'utf8');

    const scanned = { notes: [], noteFileMap: new Map(), metadata: {} };
    await scanner.scanNotes(
      root,
      null,
      {},
      { claimed: new Set(), byFileId: new Map() },
      scanned
    );

    assert.deepEqual(
      scanned.notes.map((note) => note.title).sort(),
      ['a', 'b', 'd']
    );
    const nested = scanned.notes.find((note) => note.title === 'd');
    assert.equal(nested.folderId, 'f1');
    assert.equal(nested.fileType, 'md');
    assert.equal(scanned.notes.find((note) => note.title === 'b').fileType, 'txt');
    assert.equal(scanned.noteFileMap.size, 3);
    assert.equal(Object.keys(scanned.metadata).length, 3);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('scanNotes 迁移旧 frontmatter：内容去头、备份并回填元数据', async () => {
  const { root, scanner, calls } = await makeWorkspace();
  try {
    const legacy = matter.stringify('正文内容', {
      id: 'legacy-1',
      title: '旧笔记',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-02T00:00:00.000Z',
      reminders: []
    });
    await fs.writeFile(path.join(root, 'legacy.md'), legacy, 'utf8');

    const scanned = { notes: [], noteFileMap: new Map(), metadata: {} };
    await scanner.scanNotes(
      root,
      null,
      { 'legacy.md': { id: 'legacy-1', title: '旧笔记', reviewDate: '2026-03-03' } },
      { claimed: new Set(), byFileId: new Map() },
      scanned
    );

    assert.equal(scanned.notes.length, 1);
    assert.equal(scanned.notes[0].id, 'legacy-1');
    assert.equal(scanned.notes[0].content.trim(), '正文内容');
    assert.equal(scanned.notes[0].reviewDate, '2026-03-03');
    assert.deepEqual(calls.backedUp, ['legacy.md']);
    assert.deepEqual(calls.internalWrites, ['legacy.md']);
    assert.equal((await fs.readFile(path.join(root, 'legacy.md'), 'utf8')).trim(), '正文内容');
    assert.equal(scanned.metadata['legacy.md'].fileId !== undefined, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('scanNotes 按 inode 找回外部改名后的元数据，标题跟文件名走', async () => {
  const { root, scanner } = await makeWorkspace();
  try {
    await fs.writeFile(path.join(root, 'renamed.md'), '内容', 'utf8');
    const stats = await fs.stat(path.join(root, 'renamed.md'));
    const byFileId = new Map([[String(stats.ino), [{ id: 'note-x', title: '老标题' }]]]);

    const scanned = { notes: [], noteFileMap: new Map(), metadata: {} };
    await scanner.scanNotes(
      root,
      null,
      {},
      { claimed: new Set(), byFileId },
      scanned
    );
    assert.equal(scanned.notes.length, 1);
    assert.equal(scanned.notes[0].id, 'note-x');
    assert.equal(scanned.notes[0].title, 'renamed');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('scanResources 分类资源、跳过点文件、递归已登记目录并回填归天日期', async () => {
  const { root, scanner } = await makeWorkspace();
  try {
    await fs.mkdir(path.join(root, '资料'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.pdf'), 'pdf', 'utf8');
    await fs.writeFile(path.join(root, 'pic.png'), 'png', 'utf8');
    await fs.writeFile(path.join(root, '.DS_Store'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'note.md'), 'md', 'utf8');
    await fs.writeFile(path.join(root, '资料', 'x.pdf'), 'pdf2', 'utf8');

    const target = { files: [], metadata: { 'a.pdf': { reviewDate: '2026-04-04' } } };
    await scanner.scanResources(root, null, target);

    assert.deepEqual(target.files.map((file) => file.name).sort(), ['a.pdf', 'pic.png', 'x.pdf']);
    const pdf = target.files.find((file) => file.name === 'a.pdf');
    assert.equal(pdf.kind, 'pdf');
    assert.equal(pdf.canOpen, true);
    assert.equal(pdf.reviewDate, '2026-04-04');
    assert.equal(pdf.fileUrl.startsWith('file:'), true);
    const png = target.files.find((file) => file.name === 'pic.png');
    assert.equal(png.kind, 'image');
    assert.equal(png.typeLabel, 'PNG');
    const nested = target.files.find((file) => file.name === 'x.pdf');
    assert.equal(nested.folderId, 'f1');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('classifyResourceFile 覆盖文档/表格/压缩包/未知类型', () => {
  assert.deepEqual(classifyResourceFile('.pdf'), { kind: 'pdf', typeLabel: 'PDF', canOpen: true });
  assert.deepEqual(classifyResourceFile('.docx'), { kind: 'word', typeLabel: 'WORD', canOpen: true });
  assert.deepEqual(classifyResourceFile('.doc'), { kind: 'word', typeLabel: 'DOC', canOpen: true });
  assert.deepEqual(classifyResourceFile('.xlsx'), { kind: 'spreadsheet', typeLabel: 'EXCEL', canOpen: true });
  assert.equal(classifyResourceFile('.zip').canOpen, false);
  assert.equal(classifyResourceFile('.zip').kind, 'archive');
  assert.deepEqual(classifyResourceFile(''), { kind: 'other', typeLabel: 'FILE', canOpen: false });
  assert.deepEqual(classifyResourceFile('.xyz'), { kind: 'other', typeLabel: 'XYZ', canOpen: false });
});