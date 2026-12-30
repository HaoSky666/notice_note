'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');
const { createFolderAccess } = require('../notice_note_client_pc/src/lib/folder-access');

function makeAccess(folderList, unlocked = []) {
  return createFolderAccess({
    getFolders: () => folderList,
    getUnlockedFolderIds: () => new Set(unlocked),
    randomBytes,
    scryptSync,
    timingSafeEqual
  });
}

function folders() {
  const access = makeAccess([]);
  const locked = access.hashFolderPassword('secret');
  return [
    {
      id: 'a',
      name: 'A',
      parentId: null,
      passwordSalt: locked.salt,
      passwordHash: locked.hash
    },
    { id: 'b', name: 'B', parentId: 'a' },
    { id: 'c', name: 'C', parentId: 'b' },
    { id: 'root', name: 'Root', parentId: null }
  ];
}

test('文件夹密码：哈希可验证，错误密码与未加密文件夹的语义不变', () => {
  const access = makeAccess([]);
  const { salt, hash } = access.hashFolderPassword('secret');
  const folder = { id: 'a', name: 'A', passwordSalt: salt, passwordHash: hash };
  assert.equal(access.isFolderProtected(folder), true);
  assert.equal(access.verifyFolderPassword(folder, 'secret'), true);
  assert.equal(access.verifyFolderPassword(folder, 'wrong'), false);
  assert.equal(access.isFolderProtected({}), false);
  assert.equal(access.verifyFolderPassword({}, 'anything'), true);
});

test('锁定的祖先目录沿祖先链命中，解锁后放行', () => {
  const list = folders();
  const lockedAccess = makeAccess(list);
  assert.equal(lockedAccess.getLockedFolderForFolderId('c')?.id, 'a');
  assert.equal(lockedAccess.getLockedFolderForFolderId('c', new Set(), false)?.id, 'a');
  assert.equal(lockedAccess.getLockedFolderForFolderId(null), null);

  const unlockedAccess = makeAccess(list, ['a']);
  assert.equal(unlockedAccess.getLockedFolderForFolderId('c'), null);

  // includeSelf=false：判断可见性时文件夹本身锁着不算隐藏，否则列表里根本没有解锁入口。
  assert.equal(lockedAccess.getLockedFolderForFolderId('a', new Set(), false), null);
  assert.equal(lockedAccess.getLockedFolderForFolderId('a'), list[0]);
});

test('受保护目录抛 FOLDER_LOCKED，目标不存在单独报错', () => {
  const access = makeAccess(folders());
  assert.throws(
    () => access.assertFolderAccessible('c'),
    (error) => error.code === 'FOLDER_LOCKED' && error.folderId === 'a' && error.folderName === 'A'
  );
  assert.doesNotThrow(() => access.assertFolderAccessible('root'));
  assert.throws(() => access.assertFolderTargetAccessible('missing'), /目标文件夹不存在/);
  assert.throws(() => access.assertFolderTargetAccessible('b'), /受应用内密码保护/);
});

test('可见文件夹：锁着的父目录藏住子树，父目录自己仍可见', () => {
  const access = makeAccess(folders());
  const visible = access.getVisibleFolders().map((folder) => folder.id);
  assert.deepEqual(visible.sort(), ['a', 'root']);
  const unlockedAccess = makeAccess(folders(), ['a']);
  assert.deepEqual(
    unlockedAccess.getVisibleFolders().map((folder) => folder.id).sort(),
    ['a', 'b', 'c', 'root']
  );
  assert.deepEqual(access.sanitizeFolderForClient(folders()[1]), {
    id: 'b',
    name: 'B',
    parentId: 'a',
    createdAt: undefined,
    isReviewFolder: false,
    isProtected: false,
    isUnlocked: false
  });
});