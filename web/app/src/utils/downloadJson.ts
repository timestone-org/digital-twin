/** @fileoverview 将数据、文本、字节或同源地址触发为浏览器本地文件下载的工具。 */

const UNSAFE_NAME = /[\\/:*?"<>|]+/g // 文件名非法字符匹配规则
const EDGE_FILLER = /^[_\s]+|[_\s]+$/g // 文件名首尾填充字符匹配规则

/**
 * 将原始名称规整为安全的文件名。
 * @param name 原始名称
 * @param fallback 名称清空后的兜底文件名
 */
export function toFileName(name: string, fallback = 'dashboard'): string {
  const safe = name.replace(UNSAFE_NAME, '_').replace(EDGE_FILLER, '')
  return safe === '' ? fallback : safe
}

/**
 * 触发下载序列化后的 JSON 文件。
 * @param data 待导出的数据对象
 * @param name 基础文件名
 */
export function downloadJson(data: unknown, name: string): void {
  downloadBlob(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    `${toFileName(name)}.json`,
  )
}

/**
 * 触发下载已排版好的 JSON 文本文件。
 * @param text 已排版的 JSON 正文
 * @param name 基础文件名
 */
export function downloadText(text: string, name: string): void {
  downloadBlob(
    new Blob([text], { type: 'application/json' }),
    `${toFileName(name)}.json`,
  )
}

/**
 * 触发下载 CSV 文本文件。
 * @param text CSV 正文内容
 * @param name 基础文件名
 */
export function downloadCsv(text: string, name: string): void {
  downloadBlob(
    new Blob([text], { type: 'text/csv;charset=utf-8' }),
    `${toFileName(name)}.csv`,
  )
}

/**
 * 触发下载已获取的二进制文件内容。
 * @param blob 待下载的二进制数据
 * @param fileName 含扩展名的目标文件名
 */
export function downloadBytes(blob: Blob, fileName: string): void {
  downloadBlob(blob, toFileName(fileName, '原件'))
}

/**
 * 通过临时下载链接触发浏览器保存二进制数据。
 * @param blob 待下载的二进制数据
 * @param fileName 保存使用的文件名
 */
function downloadBlob(blob: Blob, fileName: string): void {
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(href)
}

/**
 * 触发下载同源地址指向的文件。
 * @param href 同源目标文件地址
 * @param fileName 保存使用的基础文件名
 */
export function downloadUrl(href: string, fileName: string): void {
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = toFileName(fileName)
  anchor.click()
}
