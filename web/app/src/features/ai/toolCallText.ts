/**
 * @fileoverview 从正文中移除未解析的工具调用文本块以供展示。
 */

const PAIRED = /<tool_call>[\s\S]*?<\/tool_call>/g // 已闭合的工具调用文本块
const UNCLOSED = /<tool_call>(?![\s\S]*?<\/tool_call>)[\s\S]*$/ // 未闭合的工具调用文本块

/**
 * 返回移除工具调用文本块后的正文内容。
 * @param text 原始正文文本
 */
export function withoutToolCallBlocks(text: string): string {
  if (!text.includes('<tool_call>')) return text
  return text.replace(PAIRED, '').replace(UNCLOSED, '').trim()
}
