/** @fileoverview 将普通文本转义为数学公式字面量文本的工具函数。 */
// 需转义为公式命令文本的特殊字符映射
const ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
}

/**
 * 将输入字符串转义并包裹为公式纯文本片段。
 * @param value 待转义的原始文本
 */
export function mathText(value: string): string {
  const escaped = value.replace(
    /[\\{}$%&#_^~]/gu,
    (char) => ESCAPES[char] ?? '\\' + char,
  )
  return `\\text{${escaped}}`
}
