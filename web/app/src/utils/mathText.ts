/** @fileoverview 将列名、参数值等文字作为 LaTeX 字面量排版。 */
const ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
}

export function mathText(value: string): string {
  const escaped = value.replace(
    /[\\{}$%&#_^~]/gu,
    (char) => ESCAPES[char] ?? '\\' + char,
  )
  return `\\text{${escaped}}`
}
