'use strict';

// 笔记正文里的图片引用解析：纯字符串/路径逻辑，不碰磁盘状态。
function createMarkdownAssets({ path, fileURLToPath, isPathInside }) {
  // 判断 Markdown 图片地址是否是相对路径（没有 scheme、协议相对、绝对路径或锚点）。
  function isRelativeMarkdownImagePath(value) {
    return Boolean(value) && !/^(?:[a-z][a-z\d+.-]*:|\/\/|\/|#)/i.test(value);
  }

  // 收集正文里指向「应用内图片资产目录」的本地图片：
  // 外部 file:// 图片与相对路径图片不属于我们生成的资产，不能删。
  function extractLocalImageAssets(content, assetRoot) {
    const root = path.resolve(assetRoot);
    const result = new Set();
    for (const match of String(content || '').matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      const source = String(match[1] || '').trim();
      if (!source.startsWith('file:')) {
        continue;
      }
      try {
        const filePath = path.resolve(fileURLToPath(source));
        if (isPathInside(root, filePath)) {
          result.add(filePath);
        }
      } catch {
        // 非法的 file URL 忽略
      }
    }
    return [...result];
  }

  return { isRelativeMarkdownImagePath, extractLocalImageAssets };
}

module.exports = { createMarkdownAssets };