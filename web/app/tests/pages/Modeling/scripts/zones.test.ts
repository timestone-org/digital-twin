/** @fileoverview 报告分区归组、排序、端口筛选与分区占位规则测试。 */
import { describe, expect, it } from 'vitest'

import {
  LEAD_ZONES,
  TABLE_ZONE,
  ZONE_ORDER,
  ZONE_TITLES,
  blocksOfPort,
  groupByZone,
  isReportZone,
  withZone,
} from '@/pages/Modeling/Canvas/scripts/zones'

/**
 * 构造指定分区与端口的最小报告块。
 * @param zone 分区标识
 * @param port 所属端口名称
 */
function blockOf(zone: (typeof ZONE_ORDER)[number], port = '') {
  return { zone, port, title: `${zone}/${port}` }
}

/** 验证分区常量表与分区标识判定。 */
describe('分区花名册', () => {
  /** 验证所有分区均有非空中文标题。 */
  it('每一区都有中文名', () => {
    for (const zone of ZONE_ORDER) expect(ZONE_TITLES[zone]).not.toBe('')
  })

  /** 验证主体视图区位于前导分区之后。 */
  it('主体视图那一区不在前四区里', () => {
    expect(LEAD_ZONES).not.toContain(TABLE_ZONE)
    expect([...LEAD_ZONES, TABLE_ZONE]).toEqual([...ZONE_ORDER])
  })

  /** 验证合法与非法分区标识的判定结果。 */
  it('花名册外的分区名认不出来', () => {
    expect(isReportZone('charts')).toBe(true)
    expect(isReportZone('chart')).toBe(false)
  })
})

/** 验证报告块按分区归组、过滤与排序规则。 */
describe('按区归组', () => {
  /** 验证输出分组顺序不受输入数组顺序影响。 */
  it('给进来的顺序不影响摆放顺序', () => {
    const groups = groupByZone([blockOf('table'), blockOf('step')])

    expect(groups.map((group) => group.zone)).toEqual(['step', 'table'])
  })

  /** 验证不包含块的分区不会生成空分组。 */
  it('没有块的区连位置都不占', () => {
    const groups = groupByZone([blockOf('charts')])

    expect(groups).toHaveLength(1)
    expect(groups[0]?.blocks).toHaveLength(1)
  })

  /** 验证按指定分区过滤后仍保持常量顺序。 */
  it('只挑指定的几区，且仍按常量表排', () => {
    const blocks = [blockOf('table'), blockOf('charts'), blockOf('step')]

    const groups = groupByZone(blocks, [TABLE_ZONE, 'step'])

    expect(groups.map((group) => group.zone)).toEqual(['step', 'table'])
  })

  /** 验证空输入返回空分组列表。 */
  it('一块都没有时不产任何区', () => {
    expect(groupByZone([])).toEqual([])
  })
})

/** 验证按端口筛选报告块的行为。 */
describe('按端口挑块', () => {
  /** 验证节点级空端口块与具名端口块互不混杂。 */
  it('节点级与端口级分得开', () => {
    const blocks = [blockOf('step'), blockOf('step', 'train')]

    expect(blocksOfPort(blocks, '')).toHaveLength(1)
    expect(blocksOfPort(blocks, 'train')[0]?.port).toBe('train')
    expect(blocksOfPort(blocks, 'test')).toEqual([])
  })
})

/** 验证指定分区的占位插入规则。 */
describe('给一区留位置', () => {
  /** 验证目标分区不存在时按顺序插入空分组。 */
  it('那一区一块都没有时也给它留一格', () => {
    const groups = withZone(
      groupByZone([blockOf('step'), blockOf('table')]),
      'formula',
    )

    expect(groups.map((group) => group.zone)).toEqual([
      'step',
      'formula',
      'table',
    ])
    expect(groups[1]?.blocks).toEqual([])
  })

  /** 验证目标分区已存在时保持原样返回。 */
  it('那一区已经有块时原样返回，不多留一格', () => {
    const groups = withZone(groupByZone([blockOf('formula')]), 'formula')

    expect(groups).toHaveLength(1)
    expect(groups[0]?.blocks).toHaveLength(1)
  })

  /** 验证顺序靠后的占位分区追加在末尾。 */
  it('它排在最后一区之后时接在末尾', () => {
    const groups = withZone(groupByZone([blockOf('step')]), 'table')

    expect(groups.map((group) => group.zone)).toEqual(['step', 'table'])
  })
})
