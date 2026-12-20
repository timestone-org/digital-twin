/** @fileoverview 校验页面与脚本中转发使用的图标名注册完整性及图标按钮文案与箭头语义。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isIconName } from '@dt/ui'

const APP_ROOT = join(process.cwd(), 'app', 'src') // 应用源码根目录

const ATTRIBUTE = /(?<![:\w-])icon="([a-z0-9-]+)"/g // 模板图标属性匹配模式
const PROPERTY = /\bicon:\s*'([a-z0-9-]+)'/g // 对象图标属性匹配模式

/**
 * 递归收集目录下的源码文件。
 * @param dir 待扫描目录路径
 */
function collectSources(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) found.push(...collectSources(full))
    else if (entry.endsWith('.vue') || entry.endsWith('.ts')) found.push(full)
  }
  return found
}

/** 扫描并收集源码中转发使用的图标名称及来源文件。 */
function usedIconNames(): { name: string; file: string }[] {
  const found: { name: string; file: string }[] = []
  for (const file of collectSources(APP_ROOT)) {
    const source = readFileSync(file, 'utf8')
    for (const pattern of [ATTRIBUTE, PROPERTY]) {
      for (const match of source.matchAll(pattern)) {
        found.push({ name: match[1] ?? '', file })
      }
    }
  }
  return found
}

const USED = usedIconNames() // 转发使用的图标名记录列表
// 源码中的按钮标签扫描结果
const BUTTON_TAGS = collectSources(APP_ROOT).flatMap((file) =>
  Array.from(
    readFileSync(file, 'utf8').matchAll(
      /<Dt(?:Icon)?Button\b(?:"[^"]*"|'[^']*'|[^'">])*>/g,
    ),
    (match) => ({ file, tag: match[0] }),
  ),
)

/** 验证转发图标名注册完整性与按钮无障碍标签规范。 */
describe('转发给 DtIcon 的图标名', () => {
  /** 验证扫描结果包含预期的图标使用记录。 */
  it('确实扫到了（扫不到就等于这条闸没跑）', () => {
    expect(USED.length).toBeGreaterThan(10)
  })

  /** 验证所有扫描到的图标名均已在图标库注册。 */
  it('每一个都在注册表里', () => {
    const unregistered = USED.filter((item) => !isIconName(item.name)).map(
      (item) => `${item.name} @ ${item.file}`,
    )
    expect(unregistered).toEqual([])
  })

  /** 验证所有图标按钮均提供非空动作名称。 */
  it('图标按钮必须显式提供非空中文动作名称', () => {
    const buttons = BUTTON_TAGS.filter(({ tag }) =>
      tag.startsWith('<DtIconButton'),
    )
    expect(buttons.length).toBeGreaterThan(50)
    const missing = buttons.filter(({ tag }) => {
      const label = /(?:^|\s):?label="([^"]*)"/.exec(tag)?.[1]
      return !label?.trim()
    })
    expect(missing).toEqual([])
  })

  /** 验证上下移动按钮使用方向直箭头图标。 */
  it('上下移动用直箭头，与撤销重做及展开折叠区分', () => {
    const incorrect = BUTTON_TAGS.filter(({ tag }) => {
      const label = /(?:aria-label|label)="([^"]+)"/.exec(tag)?.[1]
      const icon = /(?<![:\w-])icon="([^"]+)"/.exec(tag)?.[1]
      if (!label || !icon) return false
      if (label.startsWith('上移')) return icon !== 'arrow-up'
      if (label.startsWith('下移')) return icon !== 'arrow-down'
      return false
    })
    expect(incorrect).toEqual([])
  })
})
