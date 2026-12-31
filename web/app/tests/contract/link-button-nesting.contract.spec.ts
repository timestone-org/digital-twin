/** @fileoverview 校验页面组件中非 custom 模式的 RouterLink 内部不嵌套按钮元素。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// 前端应用源码根目录
const SRC = join(process.cwd(), 'app', 'src')

const LINK = /<RouterLink\b([^>]*)>([\s\S]*?)<\/RouterLink>/g // 匹配 RouterLink 标签及其内容
const BUTTON = /<(DtButton|DtIconButton|button)\b/ // 匹配按钮组件或原生按钮标签

/**
 * 递归收集目录下的全部 Vue 组件文件路径。
 *
 * @param dir 待扫描的目录路径。
 */
function vueFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) found.push(...vueFiles(full))
    else if (entry.endsWith('.vue')) found.push(full)
  }
  return found
}

/**
 * 统计源码中非 custom 的 RouterLink 内嵌套按钮的数量。
 *
 * @param source 待检查的组件源码。
 */
function nestedButtons(source: string): number {
  let count = 0
  for (const match of source.matchAll(LINK)) {
    const attrs = match[1] ?? ''
    const body = match[2] ?? ''
    if (!/\bcustom\b/.test(attrs) && BUTTON.test(body)) count += 1
  }
  return count
}

/** 校验链接与按钮不存在非法嵌套。 */
describe('链接里不套按钮', () => {
  /** 验证所有页面组件的非 custom RouterLink 中不包含按钮。 */
  it('非 custom 的 RouterLink 里没有按钮', () => {
    const offenders = vueFiles(SRC)
      .filter((file) => nestedButtons(readFileSync(file, 'utf8')) > 0)
      .map((file) => relative(SRC, file))
    expect(offenders).toEqual([])
  })

  /** 验证嵌套检测逻辑能区分非法嵌套与 custom 插槽用法。 */
  it('判据本身认得出嵌套', () => {
    expect(
      nestedButtons('<RouterLink to="/a"><DtButton>去</DtButton></RouterLink>'),
    ).toBe(1)
    expect(
      nestedButtons(
        '<RouterLink v-slot="{ navigate }" to="/a" custom><DtButton @click="navigate">去</DtButton></RouterLink>',
      ),
    ).toBe(0)
  })
})
