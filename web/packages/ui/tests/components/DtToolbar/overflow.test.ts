/**
 * @fileoverview DtToolbar 溢出规划算法的纯逻辑契约：优先级收纳、常驻项保护、
 * 迟滞防抖、组间分隔线、溢出分组与告警态透传。
 */
import type { DtToolbarItem } from '@dt/contracts'
import { describe, expect, it } from 'vitest'
import {
  formatOverflowTooltip,
  groupOverflowItems,
  needsToolbarSeparator,
  planToolbarOverflow,
  resolveOverflowAttention,
  type ToolbarMeasureEntry,
  type ToolbarOverflowInput,
} from '../../../src/components/DtToolbar/overflow'

function inputOf(
  over: Partial<ToolbarOverflowInput> = {},
): ToolbarOverflowInput {
  return {
    containerWidth: 400,
    startWidth: 0,
    endWidth: 0,
    hasStart: false,
    hasEnd: false,
    overflowTriggerWidth: 36,
    gap: 4,
    separatorWidth: 9,
    hysteresisPx: 4,
    previousOverflowIds: new Set(),
    items: [],
    ...over,
  }
}

const ITEMS: readonly ToolbarMeasureEntry[] = [
  { id: 'zoom', priority: 1, group: 'view', width: 100 },
  { id: 'preview', priority: 2, group: 'view', width: 40 },
  { id: 'export', priority: 3, group: 'data', width: 40 },
  { id: 'help', priority: 4, group: 'aux', width: 40 },
]

describe('planToolbarOverflow', () => {
  it('容器未完成测量（宽度为 0）时保留全部动态项，只把 overflowOnly 放进菜单', () => {
    const plan = planToolbarOverflow(
      inputOf({
        containerWidth: 0,
        items: [
          ...ITEMS,
          { id: 'archive', overflowOnly: true, group: 'data', width: 40 },
        ],
      }),
    )

    expect(plan.visibleIds).toEqual(['zoom', 'preview', 'export', 'help'])
    expect(plan.overflowIds).toEqual(['archive'])
    expect(plan.dynamicOverflowCount).toBe(0)
  })

  it('空间足够时全量展示，不产生动态溢出计数', () => {
    const plan = planToolbarOverflow(
      inputOf({
        containerWidth: 500,
        startWidth: 70,
        endWidth: 100,
        hasStart: true,
        hasEnd: true,
        items: ITEMS,
      }),
    )

    expect(plan.visibleIds).toEqual(['zoom', 'preview', 'export', 'help'])
    expect(plan.overflowIds).toEqual([])
    expect(plan.dynamicOverflowCount).toBe(0)
  })

  it('空间不足时按优先级从低到高收纳，并保持顶栏内原始顺序', () => {
    // start 70 + sep 9 + zoom 100 + preview 40 + trigger 36 + sep 9 + end 100 + gaps(6*4=24) = 388
    const plan = planToolbarOverflow(
      inputOf({
        containerWidth: 390,
        startWidth: 70,
        endWidth: 100,
        hasStart: true,
        hasEnd: true,
        items: [
          { id: 'help', priority: 4, group: 'aux', width: 40 },
          { id: 'zoom', priority: 1, group: 'view', width: 100 },
          { id: 'export', priority: 3, group: 'data', width: 40 },
          { id: 'preview', priority: 2, group: 'view', width: 40 },
        ],
      }),
    )

    expect(plan.visibleIds).toEqual(['zoom', 'preview'])
    expect(plan.overflowIds).toEqual(['help', 'export'])
    expect(plan.dynamicOverflowCount).toBe(2)
  })

  it('pinned 项即使在极窄容器下也绝不进入溢出区', () => {
    const plan = planToolbarOverflow(
      inputOf({
        containerWidth: 120,
        items: [
          { id: 'reload', pinned: true, priority: 9, width: 40 },
          { id: 'zoom', priority: 1, width: 100 },
          { id: 'help', priority: 4, width: 40 },
        ],
      }),
    )

    expect(plan.visibleIds).toEqual(['reload'])
    expect(plan.overflowIds).toEqual(['zoom', 'help'])
    expect(plan.dynamicOverflowCount).toBe(2)
  })

  it('已溢出项需要额外越过迟滞缓冲像素才会放回顶栏，避免边界反复闪烁', () => {
    // 不含迟滞时：zoom 100 + gap 4 + preview 40 + gap 4 + trigger 36 = 184
    const fresh = planToolbarOverflow(
      inputOf({
        containerWidth: 184,
        items: ITEMS.slice(0, 3),
        previousOverflowIds: new Set(),
      }),
    )
    const held = planToolbarOverflow(
      inputOf({
        containerWidth: 184,
        items: ITEMS.slice(0, 3),
        previousOverflowIds: new Set(['preview', 'export']),
      }),
    )

    expect(fresh.visibleIds).toEqual(['zoom', 'preview'])
    expect(held.visibleIds).toEqual(['zoom'])
  })

  it('overflowOnly 项与动态溢出项合并进同一溢出清单，但不计入动态溢出角标数', () => {
    const plan = planToolbarOverflow(
      inputOf({
        containerWidth: 200,
        items: [
          { id: 'a', priority: 1, width: 100 },
          { id: 'b', priority: 2, width: 100 },
          { id: 'delete', overflowOnly: true, width: 40 },
        ],
      }),
    )

    expect(plan.visibleIds).toEqual(['a'])
    expect(plan.overflowIds).toEqual(['b', 'delete'])
    expect(plan.dynamicOverflowCount).toBe(1)
  })
})

describe('辅助函数', () => {
  it('相邻两项分组不同才加分隔线，都无分组时不加', () => {
    expect(needsToolbarSeparator({ group: 'a' }, { group: 'a' })).toBe(false)
    expect(needsToolbarSeparator({ group: 'a' }, { group: 'b' })).toBe(true)
    expect(needsToolbarSeparator({}, {})).toBe(false)
    expect(needsToolbarSeparator(undefined, { group: 'a' })).toBe(false)
  })

  it('groupOverflowItems 按首次出现顺序合并同组项', () => {
    const items: DtToolbarItem[] = [
      { id: 'a', label: '甲', group: '视图' },
      { id: 'b', label: '乙', group: '数据' },
      { id: 'c', label: '丙', group: '视图' },
      { id: 'd', label: '丁' },
    ]
    const sections = groupOverflowItems(items)

    expect(sections.map((s) => s.title)).toEqual(['视图', '数据', ''])
    expect(sections[0]?.items.map((item) => item.id)).toEqual(['a', 'c'])
    expect(sections[1]?.items.map((item) => item.id)).toEqual(['b'])
    expect(sections[2]?.items.map((item) => item.id)).toEqual(['d'])
  })

  it('resolveOverflowAttention 按 danger > warning > primary 聚合最高提醒级别', () => {
    expect(resolveOverflowAttention([{ id: 'a', label: 'a' }])).toBeUndefined()
    expect(
      resolveOverflowAttention([
        { id: 'a', label: 'a', attention: 'primary' },
        { id: 'b', label: 'b', attention: 'warning' },
      ]),
    ).toBe('warning')
    expect(
      resolveOverflowAttention([
        { id: 'a', label: 'a', attention: 'warning' },
        { id: 'b', label: 'b', attention: 'danger' },
      ]),
    ).toBe('danger')
  })

  it('formatOverflowTooltip 列出前 4 项并在超长时追加等字', () => {
    expect(formatOverflowTooltip('更多工具', [])).toBe('更多工具')
    expect(
      formatOverflowTooltip('更多工具', [
        { id: '1', label: '导出' },
        { id: '2', label: '帮助' },
      ]),
    ).toBe('更多工具（2）：导出、帮助')
    expect(
      formatOverflowTooltip('更多工具', [
        { id: '1', label: '一' },
        { id: '2', label: '二' },
        { id: '3', label: '三' },
        { id: '4', label: '四' },
        { id: '5', label: '五' },
      ]),
    ).toBe('更多工具（5）：一、二、三、四等')
  })
})
