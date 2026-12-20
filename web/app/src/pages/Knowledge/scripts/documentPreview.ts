/** @fileoverview 根据文件名后缀判定原件在页面中的预览方式。 */

/** 原件预览方式；`none` 表示不支持在线预览。 */
export type PreviewKind =
  | 'pdf'
  | 'image'
  | 'docx'
  | 'sheet'
  | 'markdown'
  | 'html'
  | 'text'
  | 'json'
  | 'none'

// 文件后缀对应的预览方式
const BY_SUFFIX: Readonly<Record<string, PreviewKind>> = {
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.docx': 'docx',
  '.xlsx': 'sheet',
  '.xlsm': 'sheet',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.text': 'text',
  '.log': 'text',
  '.json': 'json',
  '.html': 'html',
  '.htm': 'html',
}

/**
 * 提取文件名的小写后缀；无后缀时返回空串。
 * @param filename 文件名
 */
export function suffixOf(filename: string): string {
  const at = filename.lastIndexOf('.')
  if (at < 0) return ''
  return filename.slice(at).toLowerCase()
}

/**
 * 获取原件文件名对应的预览方式。
 * @param filename 原件文件名
 */
export function previewKindOf(filename: string): PreviewKind {
  return BY_SUFFIX[suffixOf(filename)] ?? 'none'
}
