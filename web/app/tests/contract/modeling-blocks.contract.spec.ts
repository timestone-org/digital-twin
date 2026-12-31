/** @fileoverview 校验建模报告块的种类与分区顺序与后端定义双向对齐。 */
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import ReportBlocks from '@/pages/Modeling/Canvas/components/ReportBlocks.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'
import { BLOCK_KINDS } from '@/pages/Modeling/Canvas/scripts/reportBlocks'
import { ZONE_ORDER } from '@/pages/Modeling/Canvas/scripts/zones'

// 后端报告块定义文件路径
const REPORTING_PY = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'src',
  'platform_server',
  'apps',
  'modeling',
  'operators',
  'reporting.py',
)

/**
 * 读取后端报告模块中指定字面量类型的取值列表。
 *
 * @param name 后端类型别名名称。
 */
function literalsOf(name: string): string[] {
  const source = readFileSync(REPORTING_PY, 'utf8')
  const found = new RegExp(`^${name}\\s*=\\s*Literal\\[([^\\]]*)\\]`, 'm').exec(
    source,
  )
  const body = found?.[1] ?? ''
  return [...body.matchAll(/"([a-z_]+)"/g)].map((match) => match[1] ?? '')
}

/**
 * 构造用于验证渲染的示例报告块。
 *
 * @param kind 报告块种类。
 */
function blockOf(kind: string): ReportBlock {
  return {
    kind,
    zone: 'step',
    port: '',
    title: `${kind} 那一块`,
    tier: 0,
    isPrimary: null,
    payload: { before: 12 },
  }
}

/** 校验前后端报告块种类一致。 */
describe('块的种类两侧对齐', () => {
  /** 验证前端支持的报告块种类与后端定义一致。 */
  it('后端那八种，前端一种不少', () => {
    expect([...BLOCK_KINDS]).toEqual(literalsOf('BlockKind'))
  })

  /** 验证后端每种报告块在前端均能正常渲染。 */
  it('后端每一种块，前端都查得到画法', () => {
    for (const kind of literalsOf('BlockKind')) {
      const wrapper = mount(ReportBlocks, {
        props: { blocks: [blockOf(kind)] },
      })

      expect(wrapper.text()).not.toContain('无法识别结果类型')
    }
  })

  /** 验证前端声明的每种报告块均存在于后端定义中。 */
  it('前端每一种块，后端都产得出', () => {
    const backend = new Set(literalsOf('BlockKind'))

    for (const kind of BLOCK_KINDS) expect(backend.has(kind)).toBe(true)
  })

  /** 验证未识别的报告块种类会渲染兜底提示。 */
  it('花名册外的种类走兜底，不是消失', () => {
    const wrapper = mount(ReportBlocks, {
      props: { blocks: [blockOf('将来某种')] },
    })

    expect(wrapper.text()).toContain('无法识别结果类型')
    expect(wrapper.text()).toContain('将来某种 那一块')
  })
})

/** 校验报告分区顺序一致。 */
describe('分区顺序两侧对齐', () => {
  /** 验证前端分区顺序与后端定义完全一致。 */
  it('后端的分区花名册与前端逐字同序', () => {
    expect([...ZONE_ORDER]).toEqual(literalsOf('Zone'))
  })

  /** 验证倒序输入的报告块仍按约定分区顺序展示。 */
  it('块按倒序给进来，仍按 ZONE_ORDER 摆', () => {
    const blocks = [...ZONE_ORDER].reverse().map((zone) => ({
      ...blockOf('rows'),
      zone,
      title: `${zone} 块`,
    }))

    const wrapper = mount(ReportBlocks, { props: { blocks } })
    const order = wrapper
      .findAll('[data-zone]')
      .map((node) => node.attributes('data-zone'))

    expect(order).toEqual([...ZONE_ORDER])
  })
})
