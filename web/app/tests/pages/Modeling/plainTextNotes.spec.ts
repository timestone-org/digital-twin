/** @fileoverview 校验建模页面面向用户的提示文本不包含未解析的 Markdown 加粗标记。 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = join(process.cwd(), 'app', 'src', 'pages', 'Modeling') // 建模页面源码根目录

/**
 * 递归收集目录下全部源码文件路径。
 * @param dir 待遍历的目录路径
 */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|vue)$/.test(entry.name) ? [path] : []
  })
}

/**
 * 提取文本中去除注释后的代码行。
 * @param text 原始源码文本
 */
function codeLines(text: string): string[] {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
}

/** 验证源码文本中不存在面向用户的 Markdown 加粗星号。 */
it('给人看的句子里没有 Markdown 加粗星号', () => {
  const offenders = sources(ROOT).flatMap((path) =>
    codeLines(readFileSync(path, 'utf8'))
      .filter((line) => /\*\*[^*\s][^*]*\*\*/.test(line))
      .map((line) => `${path}: ${line.trim()}`),
  )

  expect(offenders).toEqual([])
})
