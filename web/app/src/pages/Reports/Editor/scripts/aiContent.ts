/** @fileoverview 报告正文按路径续读，并用原文前置条件修改文本草稿。 */
import type { AssistantToolCall, ReportDocument } from '@dt/contracts'

/**
 * 解析并校验调用参数中的节点路径。
 * @param call 助手工具调用参数
 */
function pathOf(call: AssistantToolCall): number[] {
  const path = call.arguments.path
  if (typeof path !== 'string' || !/^(?:\d+(?:\.\d+)*)?$/.test(path))
    throw new Error('path 必须来自正文提纲')
  return path === '' ? [] : path.split('.').map(Number)
}

/**
 * 按索引路径定位正文文档节点。
 * @param document 报告正文文档
 * @param path 目标节点索引路径
 */
function atPath(
  document: ReportDocument,
  path: readonly number[],
): ReportDocument {
  let node = document
  for (const index of path) {
    const next = node.content?.[index]
    if (next === undefined) throw new Error('正文路径已变化，请重新读取')
    node = next
  }
  return node
}

/**
 * 提取节点及其后代中的纯文本内容。
 * @param node 报告正文节点
 */
export function reportText(node: ReportDocument): string {
  return node.text ?? (node.content ?? []).map(reportText).join('')
}

/**
 * 判断节点是否仅包含统一样式的文本内容而支持整体替换。
 * @param node 待判断的正文节点
 */
function canReplace(node: ReportDocument): boolean {
  if (!['paragraph', 'heading'].includes(node.type)) return false
  const marks = JSON.stringify(node.content?.[0]?.marks ?? [])
  return (node.content ?? []).every(
    (child) =>
      child.type === 'text' && JSON.stringify(child.marks ?? []) === marks,
  )
}

/**
 * 按路径和字符窗口分段读取正文节点文本。
 * @param document 报告正文文档
 * @param call 助手工具调用参数
 */
export function readReportContent(
  document: ReportDocument,
  call: AssistantToolCall,
) {
  const node = atPath(document, pathOf(call))
  const offset = integer(call.arguments.offset, 0, Number.MAX_SAFE_INTEGER)
  const limit = integer(call.arguments.limit, 4000, 8000)
  if (limit < 1) throw new Error('limit 必须大于0')
  const characters: string[] = []
  let total = 0
  for (const character of reportText(node)) {
    if (total >= offset && characters.length < limit) characters.push(character)
    total += 1
  }
  const next = offset + characters.length
  return {
    path: call.arguments.path,
    type: node.type,
    text: characters.join(''),
    offset,
    total_chars: total,
    can_replace_text: canReplace(node),
    has_more: next < total,
    next_offset: next < total ? next : null,
  }
}

/**
 * 校验并读取指定范围内的非负安全整数参数。
 * @param value 原始参数值
 * @param fallback 未传参时的默认值
 * @param maximum 允许的最大值
 */
function integer(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined) return fallback
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > maximum
  )
    throw new Error('正文窗口参数超出范围')
  return value
}

/**
 * 在校验原文前置条件后替换指定路径节点的纯文本内容。
 * @param document 报告正文文档
 * @param call 助手工具调用参数
 */
export function replaceReportText(
  document: ReportDocument,
  call: AssistantToolCall,
): ReportDocument {
  const path = pathOf(call)
  const current = atPath(document, path)
  if (!canReplace(current))
    throw new Error('该节点含复杂内容或不同文本格式，请在正文编辑器修改')
  if (call.arguments.expected_text !== reportText(current))
    throw new Error('正文已变化，请重新读取后修改')
  const text = call.arguments.text
  if (typeof text !== 'string' || [...text].length > 16000)
    throw new Error('替换正文必须是16000字符以内的文本')
  const marks = current.content?.[0]?.marks
  const next: ReportDocument = {
    ...current,
    content:
      text === ''
        ? []
        : [{ type: 'text', text, ...(marks === undefined ? {} : { marks }) }],
  }
  return replaceAt(document, path, next)
}

/**
 * 生成替换指定路径节点后的新文档副本。
 * @param node 当前遍历的正文节点
 * @param path 剩余目标索引路径
 * @param replacement 替换后的目标节点
 */
function replaceAt(
  node: ReportDocument,
  path: readonly number[],
  replacement: ReportDocument,
): ReportDocument {
  const index = path[0]
  if (index === undefined) return replacement
  return {
    ...node,
    content: (node.content ?? []).map((child, position) =>
      position === index ? replaceAt(child, path.slice(1), replacement) : child,
    ),
  }
}
