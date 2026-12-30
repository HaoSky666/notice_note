'use strict';

// 文件夹密码与可见性：main.js 里的 folders / unlockedFolderIds 是运行时状态，
// 这里用依赖注入拿到，函数本身保持纯逻辑，方便单测。
function createFolderAccess({
  getFolders,
  getUnlockedFolderIds,
  randomBytes,
  scryptSync,
  timingSafeEqual
}) {
  function getFolderById(folderId) {
    return getFolders().find((folder) => folder.id === folderId) || null;
  }

  function isFolderProtected(folder) {
    return Boolean(folder?.passwordHash && folder?.passwordSalt);
  }

  function sanitizeFolderForClient(folder, unlockedSet = getUnlockedFolderIds()) {
    return {
      id: folder.id,
      name: folder.name,
      parentId: folder.parentId || null,
      createdAt: folder.createdAt,
      isReviewFolder: Boolean(folder.isReviewFolder),
      isProtected: isFolderProtected(folder),
      isUnlocked: unlockedSet.has(folder.id)
    };
  }

  function hashFolderPassword(password, salt = randomBytes(16).toString('hex')) {
    const normalizedPassword = String(password || '');
    return {
      salt,
      hash: scryptSync(normalizedPassword, salt, 64).toString('hex')
    };
  }

  function verifyFolderPassword(folder, password) {
    if (!isFolderProtected(folder)) {
      return true;
    }
    const expected = Buffer.from(folder.passwordHash, 'hex');
    const actual = Buffer.from(hashFolderPassword(password, folder.passwordSalt).hash, 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  // 沿祖先链找第一个「设置了密码且当前未解锁」的文件夹；
  // includeSelf=false 用于判断可见性（文件夹本身锁着时仍要让它出现在列表里）。
  function getLockedFolderForFolderId(
    folderId,
    unlockedSet = getUnlockedFolderIds(),
    includeSelf = true
  ) {
    let current = folderId ? getFolderById(folderId) : null;
    while (current) {
      const isSelf = current.id === folderId;
      if ((includeSelf || !isSelf) && isFolderProtected(current) && !unlockedSet.has(current.id)) {
        return current;
      }
      current = current.parentId ? getFolderById(current.parentId) : null;
    }
    return null;
  }

  function assertFolderAccessible(folderId, unlockedSet = getUnlockedFolderIds()) {
    const lockedFolder = getLockedFolderForFolderId(folderId, unlockedSet, true);
    if (!lockedFolder) {
      return;
    }
    const error = new Error(`文件夹「${lockedFolder.name}」受应用内密码保护，请先输入密码`);
    error.code = 'FOLDER_LOCKED';
    error.folderId = lockedFolder.id;
    error.folderName = lockedFolder.name;
    throw error;
  }

  function assertFolderTargetAccessible(folderId) {
    if (folderId && !getFolderById(folderId)) {
      throw new Error('目标文件夹不存在');
    }
    assertFolderAccessible(folderId);
  }

  function isFolderVisibleToClient(folder, unlockedSet = getUnlockedFolderIds()) {
    return !getLockedFolderForFolderId(folder.parentId, unlockedSet, true);
  }

  function getVisibleFolders(unlockedSet = getUnlockedFolderIds()) {
    return getFolders()
      .filter((folder) => isFolderVisibleToClient(folder, unlockedSet))
      .map((folder) => sanitizeFolderForClient(folder, unlockedSet));
  }

  return {
    getFolderById,
    isFolderProtected,
    sanitizeFolderForClient,
    hashFolderPassword,
    verifyFolderPassword,
    getLockedFolderForFolderId,
    assertFolderAccessible,
    assertFolderTargetAccessible,
    isFolderVisibleToClient,
    getVisibleFolders
  };
}

module.exports = { createFolderAccess };