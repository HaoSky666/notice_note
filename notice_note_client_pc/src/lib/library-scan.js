'use strict';

function classifyResourceFile(extension) {
  if (extension === '.pdf') {
    return { kind: 'pdf', typeLabel: 'PDF', canOpen: true };
  }
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg'].includes(extension)) {
    return { kind: 'image', typeLabel: extension.slice(1).toUpperCase(), canOpen: true };
  }
  if (['.docx', '.doc'].includes(extension)) {
    return { kind: 'word', typeLabel: extension === '.doc' ? 'DOC' : 'WORD', canOpen: true };
  }
  if (extension === '.xlsx') {
    return { kind: 'spreadsheet', typeLabel: 'EXCEL', canOpen: true };
  }
  if (['.zip', '.rar', '.7z', '.tar', '.gz'].includes(extension)) {
    return { kind: 'archive', typeLabel: extension.slice(1).toUpperCase(), canOpen: false };
  }
  return {
    kind: 'other',
    typeLabel: extension ? extension.slice(1).toUpperCase() : 'FILE',
    canOpen: false
  };
}

// 资料库扫描：把 notesPath 下的笔记与资源文件读成内存模型。
// 文件系统操作和解析细节通过依赖注入，main.js 只负责状态接线。
function createLibraryScanner({
  fs,
  path,
  pathToFileURL,
  matter,
  shouldSkipScanEntry,
  reviewFolderName,
  getNoteMetadataKey,
  getLatestDateTime,
  normalizeLoadedNote,
  isReviewFolderId,
  isValidReviewDate,
  buildNoteMetadataEntry,
  backupLegacyMarkdown,
  markInternalNoteWrite,
  atomicWriteFile,
  isInternalDirectory,
  getFolders,
  applyResourceMetadata
}) {
  async function scanNotes(dirPath, folderId, storedMetadataByPath, scanContext, scanned) {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const { claimed: claimedMetadataIds, byFileId } = scanContext;

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      const fileExtension = path.extname(entry.name).toLowerCase();

      // R9：点文件（.hidden.md / .temp.txt 等）不是用户笔记，不能进资料库。
      if (entry.isFile() && shouldSkipScanEntry(entry.name, false, reviewFolderName)) {
        continue;
      }

      if (entry.isFile() && ['.md', '.txt', '.json'].includes(fileExtension)
        && entry.name !== '.folder.json') {
        const metadataKey = getNoteMetadataKey(fullPath);
        try {
          const raw = await fs.readFile(fullPath, 'utf8');
          const stats = await fs.stat(fullPath);
          const parsed = fileExtension === '.md' ? matter(raw) : { data: {}, content: raw };
          const isLegacyNote = fileExtension === '.md' && Boolean(parsed.data.id
            && parsed.data.title
            && parsed.data.createdAt
            && parsed.data.updatedAt
            && Array.isArray(parsed.data.reminders));
          const fileId = Number(stats.ino) > 0 ? String(stats.ino) : null;
          const metadataByPath = storedMetadataByPath[metadataKey];
          // 只有「按路径没找到」时才需要按 inode 找（外部重命名），省掉绝大多数查找。
          const metadataByFileId = !metadataByPath && fileId
            ? (byFileId.get(fileId) || []).find((item) => !claimedMetadataIds.has(item.id)) || null
            : null;
          const storedMetadata = metadataByPath || metadataByFileId || {};
          const wasRenamedExternally = !metadataByPath && Boolean(metadataByFileId);
          if (storedMetadata.id) {
            claimedMetadataIds.add(storedMetadata.id);
          }
          const fileTitle = path.basename(entry.name, path.extname(entry.name));
          const noteData = {
            ...(isLegacyNote ? parsed.data : {}),
            ...storedMetadata,
            title: wasRenamedExternally
              ? fileTitle
              : storedMetadata.title || (isLegacyNote ? parsed.data.title : null) || fileTitle,
            content: isLegacyNote ? parsed.content : raw,
            fileType: fileExtension.slice(1),
            folderId,
            createdAt: storedMetadata.createdAt
              || (isLegacyNote ? parsed.data.createdAt : null)
              || stats.birthtime.toISOString(),
            updatedAt: getLatestDateTime(
              storedMetadata.updatedAt,
              isLegacyNote ? parsed.data.updatedAt : null,
              stats.mtime.toISOString()
            )
          };
          const normalizedNote = normalizeLoadedNote(noteData);
          normalizedNote.isReviewFile = isReviewFolderId(folderId);
          normalizedNote.reviewDate = isValidReviewDate(storedMetadata.reviewDate)
            ? storedMetadata.reviewDate
            : null;
          scanned.notes.push(normalizedNote);
          scanned.noteFileMap.set(normalizedNote.id, fullPath);
          scanned.metadata[metadataKey] = buildNoteMetadataEntry(
            normalizedNote,
            fileId,
            storedMetadataByPath[metadataKey]
          );

          if (isLegacyNote) {
            await backupLegacyMarkdown(fullPath, raw);
            markInternalNoteWrite(fullPath, parsed.content);
            await atomicWriteFile(fullPath, parsed.content, { encoding: 'utf8' });
            await fs.utimes(fullPath, stats.atime, stats.mtime);
          }
        } catch (error) {
          if (storedMetadataByPath[metadataKey]) {
            scanned.metadata[metadataKey] = storedMetadataByPath[metadataKey];
          }
          console.error(`读取笔记文件失败: ${entry.name}`, error);
        }
      } else if (entry.isDirectory() && !isInternalDirectory(entry.name)) {
        // 查找对应的文件夹记录
        const folder = getFolders().find((item) => item.name === entry.name && item.parentId === folderId);
        if (folder) {
          await scanNotes(fullPath, folder.id, storedMetadataByPath, scanContext, scanned);
        }
      }
    }
  }

  async function scanResources(dirPath, folderId, target) {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      const extension = path.extname(entry.name).toLowerCase();

      // 点文件（.DS_Store / .gitignore 等）不是用户资料，不能进资源列表和日历。
      if (entry.isFile() && shouldSkipScanEntry(entry.name, false, reviewFolderName)) {
        continue;
      }

      if (entry.isFile()
        && !['.md', '.txt', '.json'].includes(extension)
        && entry.name !== '.folder.json') {
        try {
          const stats = await fs.stat(fullPath);
          const scanned = {
            id: fullPath,
            name: entry.name,
            path: fullPath,
            fileUrl: pathToFileURL(fullPath).href,
            folderId,
            extension,
            ...classifyResourceFile(extension),
            size: stats.size,
            createdAt: stats.birthtime.toISOString(),
            updatedAt: stats.mtime.toISOString(),
            isReviewFile: isReviewFolderId(folderId)
          };
          // 归天日期从落盘元数据回填，刷新/移动/重启后不丢。
          target.files.push(
            applyResourceMetadata(scanned, target.metadata, getNoteMetadataKey(fullPath))
          );
        } catch (error) {
          console.error(`读取资源文件失败: ${entry.name}`, error);
        }
      } else if (entry.isDirectory() && !shouldSkipScanEntry(entry.name, true, reviewFolderName)) {
        const folder = getFolders().find((item) => item.name === entry.name && item.parentId === folderId);
        if (folder) {
          await scanResources(fullPath, folder.id, target);
        }
      }
    }
  }

  return { scanNotes, scanResources };
}

module.exports = { createLibraryScanner, classifyResourceFile };