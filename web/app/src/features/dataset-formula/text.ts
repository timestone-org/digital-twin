/** @fileoverview 公式文本的引用格式与选区替换。 */

/** 一次插入：要插的片段，以及光标相对片段起点的偏移。 */
export interface InsertPayload {
  snippet: string
  caret: number
}

/** 插入之后的文本与新选区（起止相同即插入符）。 */
export interface InsertResult {
  text: string
  start: number
  end: number
}

/**
 * 把 `[from, to)` 这段换成 `snippet`，光标落在片段内的 `caret` 处。
 * @param text 原文
 * @param from 替换区间起点
 * @param to 替换区间终点（不含）
 * @param snippet 要插入的片段
 * @param caret 光标相对片段起点的偏移，缺省落在片段末尾
 */
export function spliceText(
  text: string,
  from: number,
  to: number,
  snippet: string,
  caret: number = snippet.length,
): InsertResult {
  const head = text.slice(0, from)
  const at = head.length + caret
  return { text: head + snippet + text.slice(to), start: at, end: at }
}

/**
 * 生成本表列引用占位文本。
 * @param key 列键名
 */
export function columnRef(key: string): string {
  return `{${key}}`
}

/**
 * 生成跨表列引用占位文本。
 * @param tableCode 来源台账编码
 * @param key 来源列键名
 */
export function externalRef(tableCode: string, key: string): string {
  return `{${tableCode}.${key}}`
}
