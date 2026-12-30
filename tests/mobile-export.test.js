'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { createMobileExport } = require('../notice_note_client_pc/src/lib/mobile-export');
const { createMarkdownAssets } = require('../notice_note_client_pc/src/lib/markdown-assets');
const { isPathInside, getMimeType } = require('../notice_note_client_pc/src/lib/remote-image');

function makeExport(overrides = {}) {
  const notesDir = path.resolve(os.tmpdir(), 'notice-note-mobile-export-test');
  const notes = [
    {
      id: 'n1',
      title: '笔记',
      folderId: 'f1',
      fileType: 'md',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      reminders: [],
      isReviewFile: false,
      content: `正文 ![img](${pathToFileURL(path.join(notesDir, 'a.png')).href})`
    }
  ];
  const resources = [
    {
      id: 'r1',
      name: 'a.pdf',
      path: path.join(notesDir, 'a.pdf'),
      folderId: 'f1',
      extension: '.pdf',
      kind: 'pdf',
      typeLabel: 'PDF',
      canOpen: true,
      size: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      isReviewFile: true
    }
  ];
  const markdownAssets = createMarkdownAssets({ path, fileURLToPath, isPathInside });
  return createMobileExport({
    fs,
    path,
    fileURLToPath,
    isPathInside,
    getMimeType,
    isRelativeMarkdownImagePath: markdownAssets.isRelativeMarkdownImagePath,
    getNotesPath: () => notesDir,
    getNoteFileMap: () => new Map([['n1', path.join(notesDir, 'n1.md')]]),
    getVisibleFolders: () => [
      { id: 'f1', name: '资料', parentId: null, isReviewFolder: false, passwordHash: 'x', passwordSalt: 'y' }
    ],
    getVisibleNotes: () => notes,
    getVisibleResourceFiles: () => resources,
    getFolderName: (folderId) => (folderId ? '资料' : '全部笔记'),
    getFolderPath: (folderId) => (folderId ? '资料' : '全部笔记'),
    getFolderLabel: (folder) => folder.name,
    isFolderProtected: (folder) => Boolean(folder?.passwordHash),
    ...overrides
  });
}

test('convertNoteImages：应用目录内的图片转 mobile-image，外部地址原样保留', () => {
  const notesDir = path.resolve(os.tmpdir(), 'notice-note-mobile-export-test');
  const exporter = makeExport();
  const inside = pathToFileURL(path.join(notesDir, 'sub', 'a.png')).href;
  const outside = pathToFileURL(path.resolve(os.tmpdir(), 'other', 'a.png')).href;
  assert.equal(exporter.convertNoteImages(`![x](${inside})`, null), '![x](mobile-image://sub/a.png)');
  assert.equal(exporter.convertNoteImages(`![x](${outside})`, null), `![x](${outside})`);
  assert.equal(
    exporter.convertNoteImages('![x](rel/pic.png)', path.join(notesDir, 'sub', 'n1.md')),
    '![x](mobile-image://sub/rel/pic.png)'
  );
  assert.equal(exporter.convertNoteImages('![x](https://example.com/a.png)', null), '![x](https://example.com/a.png)');
});

test('createMobileExportSnapshot：文件夹/笔记/资源摘要带可见性标志', async () => {
  const exporter = makeExport();
  const snapshot = await exporter.createMobileExportSnapshot();
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.folders[0].isReviewFolder, false);
  assert.equal(snapshot.folders[0].isProtected, true);
  assert.equal(snapshot.folders[0].isUnlocked, false);
  assert.equal(snapshot.folders[0].noteCount, 1);
  assert.equal(snapshot.notes[0].isReviewFile, false);
  assert.equal(snapshot.notes[0].folderName, '资料');
  assert.equal(snapshot.resources[0].isReviewFile, true);
  assert.equal(snapshot.resources[0].localAssetPath.replace(/\\/g, '/'), 'a.pdf');
  assert.deepEqual(snapshot.assets, []);
  // 图片资产文件不存在时静默跳过，不能把整包导出打挂。
  assert.equal(snapshot.notes[0].content.includes('mobile-image://'), true);
});

test('createMobileFolderSummary 保留日记目录标记', () => {
  const exporter = makeExport();
  const summary = exporter.createMobileFolderSummary(
    { id: 'r', name: '.study_notice', parentId: null, isReviewFolder: true },
    [{ id: 'n', folderId: 'r' }]
  );
  assert.equal(summary.isReviewFolder, true);
  assert.equal(summary.noteCount, 1);
  assert.equal(summary.path, '.study_notice');
});