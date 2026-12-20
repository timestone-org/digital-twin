/** @fileoverview 契约测试：校验外观配置键清单与渲染侧规则双向穷尽一致。 */
import { CHROME_KEYS, isChromeKey, type ChromeKeySpec } from '@dt/contracts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  CARD_BORDER_STYLE_OPTIONS,
  cardChromeClasses,
  cardVars,
} from '../src/cardVars'

const SPECS: readonly ChromeKeySpec[] = CHROME_KEYS // 契约层登记的外观键清单

const HERE = path.dirname(fileURLToPath(import.meta.url)) // 当前测试目录
const SOURCE = readFileSync(path.resolve(HERE, '../src/cardVars.ts'), 'utf-8') // 渲染侧外观规则源码

/**
 * 为指定外观键生成用于探测渲染输出的候选值列表。
 * @param spec 外观键规格定义
 */
function probeValues(spec: ChromeKeySpec): unknown[] {
  switch (spec.type) {
    case 'color':
      return ['var(--accent-primary)']
    case 'number':
      return [7]
    case 'boolean':
      return [true, false]
    case 'enum':
      return [...(spec.values ?? [])]
    case 'number3':
      return [[1, 2, 3]]
  }
}

/**
 * 计算给定键值经渲染规则产出的变量名与修饰类列表。
 * @param key 外观键名
 * @param value 候选取值
 */
function emitted(key: string, value: unknown): string[] {
  const chrome = { [key]: value }
  return [...Object.keys(cardVars(chrome)), ...cardChromeClasses(chrome)]
}

/** 验证外观键清单自身的定义一致性。 */
describe('清单自身自洽', () => {
  /** 验证所有登记键名互不重复。 */
  it('键名不重复', () => {
    expect(new Set(SPECS.map((spec) => spec.key)).size).toBe(SPECS.length)
  })

  /** 验证枚举键与非枚举键的合法值表配置正确。 */
  it('枚举键都带合法值表，非枚举键都不带', () => {
    for (const spec of SPECS) {
      expect(Array.isArray(spec.values), spec.key).toBe(spec.type === 'enum')
      if (spec.values) expect(spec.values.length, spec.key).toBeGreaterThan(0)
    }
  })

  /** 验证边框样式合法值表与渲染层选项表一致。 */
  it('边框样式的合法值与选项表逐字一致，值在契约层译名在渲染层', () => {
    const spec = SPECS.find((item) => item.key === 'borderStyle')
    expect(spec?.values).toEqual(CARD_BORDER_STYLE_OPTIONS.map((o) => o.value))
  })
})

/** 验证清单中的每个外观键均被渲染侧规则处理。 */
describe('正向：清单里的键，渲染侧必须全处理', () => {
  /** 验证每个登记键至少存在一个能产生输出的有效取值。 */
  it.each(SPECS.map((spec) => [spec.key, spec] as const))(
    '%s 至少有一个合法取值能产出变量或修饰类',
    (key, spec) => {
      const live = probeValues(spec).filter(
        (value) => emitted(key, value).length > 0,
      )
      expect(
        live.length,
        `清单登记了 ${key}，但渲染侧对它的任何取值都没有反应`,
      ).toBeGreaterThan(0)
    },
  )

  /** 验证描边边数的所有合法取值都会产出边框变量。 */
  it('描边边数的每个合法值都注入变量，漏一档就是那档静默失效', () => {
    const spec = SPECS.find((item) => item.key === 'borderSide')
    for (const value of spec?.values ?? []) {
      expect(
        emitted('borderSide', value),
        `borderSide:${String(value)}`,
      ).toContain('--card-border-side')
    }
  })

  /** 验证产出的所有变量名均使用约定前缀。 */
  it('产出的变量名一律以 --card- 打头，不许污染别的命名空间', () => {
    for (const spec of SPECS) {
      for (const value of probeValues(spec)) {
        for (const name of Object.keys(cardVars({ [spec.key]: value }))) {
          expect(name.startsWith('--card-'), `${spec.key} → ${name}`).toBe(true)
        }
      }
    }
  })
})

/** 验证渲染侧读取的所有外观键均在清单中登记。 */
describe('反向：渲染侧读的键，必须都在清单里', () => {
  const READ_PATTERNS = [
    /(?<![\w$])chrome\.([A-Za-z_$][\w$]*)/g,
    /(?:rawOf|pxOf|secOf|numOf)\(\s*chrome\s*,\s*'([^']+)'/g,
  ]

  const read = new Set<string>()
  for (const pattern of READ_PATTERNS) {
    for (const match of SOURCE.matchAll(pattern)) {
      if (match[1] !== undefined) read.add(match[1])
    }
  }

  /** 验证源码扫描器命中了预期的外观键集合。 */
  it('扫描器确实读到了源码，扫空会让下面那条断言假绿', () => {
    expect(SOURCE).toContain('export function cardVars(')
    expect(read.size).toBeGreaterThanOrEqual(30)
  })

  /** 验证渲染侧未读取清单之外的键名。 */
  it('没有读任何清单外的键，读了就是面板根本配不出来的死键', () => {
    const stray = [...read].filter((key) => !isChromeKey(key)).sort()
    expect(stray, `渲染侧读了清单外的键：${stray.join(', ')}`).toEqual([])
  })

  /** 验证清单中的每个键均在渲染侧被读取。 */
  it('清单里的键一个都没被漏读', () => {
    const missed = SPECS.map((spec) => spec.key)
      .filter((key) => !read.has(key))
      .sort()
    expect(missed, `清单登记了但渲染侧没读：${missed.join(', ')}`).toEqual([])
  })
})
