'use strict';

const { isValidReviewDate } = require('./date-utils');

// 手机离线包/局域网同步共用的快照结构：文件夹、笔记、资源、附件清单。
// 数据来自 main.js 的运行时状态，通过依赖注入传入，保持这里只做形状转换。
function createMobileExport({
  fs,
  path,
  fileURLToPath,
  isPathInside,
  getMimeType,
  isRelativeMarkdownImagePath,
  getNotesPath,
  getNoteFileMap,
  getVisibleFolders,
  getVisibleNotes,
  getVisibleResourceFiles,
  getFolderName,
  getFolderPath,
  getFolderLabel,
  isFolderProtected
}) {
  function createMobileNoteSummary(note) {
    const plainContent = String(note.content || '').replace(/\s+/g, ' ').trim();
    return {
      id: note.id,
      title: note.title,
      folderId: note.folderId || null,
      folderName: getFolderName(note.folderId),
      folderPath: getFolderPath(note.folderId),
      fileType: note.fileType,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      reminders: note.reminders,
      isReviewFile: Boolean(note.isReviewFile),
      reviewDate: isValidReviewDate(note.reviewDate) ? note.reviewDate : null,
      preview: plainContent.slice(0, 120)
    };
  }

  function createMobileFolderSummary(folder, visibleNotes) {
    return {
      id: folder.id,
      name: folder.name,
      parentId: folder.parentId || null,
      path: getFolderLabel(folder),
      isProtected: isFolderProtected(folder),
      // 日记文件夹（.study_notice）在 PC 侧边栏是隐藏的，手机端浏览同样要藏起来，
      // 只供日记/提醒使用。下发标志让手机端能镜像这条可见性规则。
      isReviewFolder: Boolean(folder.isReviewFolder),
      // 离线包永远是明文：手机端没有密码校验能力，不能谎报「已解锁」。
      isUnlocked: false,
      isPlaintextExport: isFolderProtected(folder),
      noteCount: visibleNotes.filter((note) => note.folderId === folder.id).length
    };
  }

  function convertNoteImages(content, noteSourcePath) {
    const text = String(content || '');
    const notesDir = path.resolve(getNotesPath());
    return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (match, alt, imageSource) => {
      try {
        const source = String(imageSource || '').trim();
        let filePath;
        if (source.startsWith('file:')) {
          filePath = path.resolve(fileURLToPath(source));
        } else if (noteSourcePath && isRelativeMarkdownImagePath(source)) {
          const relativePath = decodeURIComponent(source.split(/[?#]/, 1)[0]);
          filePath = path.resolve(path.dirname(noteSourcePath), relativePath);
        } else {
          return match;
        }
        if (!isPathInside(notesDir, filePath)) {
          return match;
        }
        const relPath = path.relative(notesDir, filePath).replace(/\\/g, '/');
        const encodedRelPath = encodeURI(relPath).replace(/\(/g, '%28').replace(/\)/g, '%29');
        return `![${alt}](mobile-image://${encodedRelPath})`;
      } catch {
        return match;
      }
    });
  }

  async function createMobileExportSnapshot() {
    const exportedFolders = getVisibleFolders();
    const exportedNotes = getVisibleNotes();
    const noteFileMap = getNoteFileMap();
    const assetPaths = new Set();
    const syncedNotes = exportedNotes.map((note) => {
      const content = convertNoteImages(note.content || '', noteFileMap.get(note.id));
      for (const match of content.matchAll(/mobile-image:\/\/([^)]+)/g)) {
        assetPaths.add(decodeURIComponent(match[1].trim()));
      }
      return {
        ...createMobileNoteSummary(note),
        content
      };
    });

    const syncedResources = getVisibleResourceFiles()
      .filter((file) => file.canOpen)
      .map((file) => {
        const source = path.relative(getNotesPath(), file.path).replace(/\\/g, '/');
        assetPaths.add(source);
        return {
          id: file.id,
          name: file.name,
          folderId: file.folderId || null,
          folderPath: getFolderPath(file.folderId),
          extension: file.extension,
          kind: file.kind,
          typeLabel: file.typeLabel,
          canOpen: file.canOpen,
          size: file.size,
          createdAt: file.createdAt,
          updatedAt: file.updatedAt,
          // 日记/提醒只认 .study_notice 里的日记文件；资源也要带这个标志，手机端才能镜像 PC 候选范围。
          isReviewFile: Boolean(file.isReviewFile),
          localAssetPath: source
        };
      });

    const assets = [];
    for (const source of assetPaths) {
      const filePath = path.resolve(getNotesPath(), source);
      if (!isPathInside(path.resolve(getNotesPath()), filePath)) {
        continue;
      }
      try {
        const stats = await fs.stat(filePath);
        if (stats.isFile()) {
          assets.push({
            source,
            size: stats.size,
            updatedAt: stats.mtime.toISOString(),
            mimeType: getMimeType(filePath)
          });
        }
      } catch {
        // 同步时忽略已被移动或删除的附件
      }
    }

    return {
      version: 1,
      app: {
        name: 'Notice Note',
        generatedAt: new Date().toISOString()
      },
      folders: exportedFolders.map((folder) => createMobileFolderSummary(folder, exportedNotes)),
      notes: syncedNotes,
      resources: syncedResources,
      assets
    };
  }

  return {
    createMobileNoteSummary,
    createMobileFolderSummary,
    convertNoteImages,
    createMobileExportSnapshot
  };
}

module.exports = { createMobileExport };