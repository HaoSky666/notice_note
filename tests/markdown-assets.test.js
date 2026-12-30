'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { createMarkdownAssets } = require('../notice_note_client_pc/src/lib/markdown-assets');
const { isPathInside } = require('../notice_note_client_pc/src/lib/remote-image');

const assets = createMarkdownAssets({ path, fileURLToPath, isPathInside });
const assetRoot = path.resolve(os.tmpdir(), 'notice-note-assets-test');

test('isRelativeMarkdownImagePath：scheme/协议相对/绝对路径/锚点都算非相对', () => {
  assert.equal(assets.isRelativeMarkdownImagePath('pic/a.png'), true);
  assert.equal(assets.isRelativeMarkdownImagePath('a.png?x=1'), true);
  assert.equal(assets.isRelativeMarkdownImagePath('file:///C:/a.png'), false);
  assert.equal(assets.isRelativeMarkdownImagePath('https://a/b.png'), false);
  assert.equal(assets.isRelativeMarkdownImagePath('//cdn/a.png'), false);
  assert.equal(assets.isRelativeMarkdownImagePath('/root/a.png'), false);
  assert.equal(assets.isRelativeMarkdownImagePath('#anchor'), false);
  assert.equal(assets.isRelativeMarkdownImagePath(''), false);
  assert.equal(assets.isRelativeMarkdownImagePath(null), false);
});

test('extractLocalImageAssets：只收资产目录内的 file:// 图片，去重并忽略非法 URL', () => {
  const inside = pathToFileURL(path.join(assetRoot, 'a.png')).href;
  const inside2 = pathToFileURL(path.join(assetRoot, 'b.png')).href;
  const outside = pathToFileURL(path.resolve(os.tmpdir(), 'elsewhere', 'c.png')).href;
  const content = [
    `![a](${inside})`,
    `![a-again](${inside})`,
    `![b](${inside2})`,
    `![c](${outside})`,
    '![rel](pic/d.png)',
    '![bad](file://not a url)'
  ].join('\n');
  const result = assets.extractLocalImageAssets(content, assetRoot);
  assert.deepEqual(
    result.map((item) => item.replace(/\\/g, '/')).sort(),
    [path.join(assetRoot, 'a.png'), path.join(assetRoot, 'b.png')]
      .map((item) => item.replace(/\\/g, '/'))
      .sort()
  );
  assert.deepEqual(assets.extractLocalImageAssets('', assetRoot), []);
  assert.deepEqual(assets.extractLocalImageAssets(null, assetRoot), []);
});