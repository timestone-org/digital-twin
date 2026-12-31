/**
 * @fileoverview 验证联动规则解析时对非法条目的过滤与合法条目的保留契约。
 */
import { describe, expect, it } from 'vitest'

import { parseInteractionRules } from '@/features/dashboard/interactionRules'

// 测试用合法联动规则样本
const GOOD = {
  id: 'r1',
  source: { nodeId: 'btn', event: 'click' },
  action: { type: 'toggle', targets: ['panel'] },
}

/** 验证联动规则容器整体形状校验。 */
describe('整体形状', () => {
  /** 验证缺失或非数组字段返回空规则列表。 */
  it('缺键或不是数组给空表', () => {
    expect(parseInteractionRules({})).toEqual([])
    expect(parseInteractionRules({ interactions: '坏' })).toEqual([])
    expect(parseInteractionRules({ interactions: { r: 1 } })).toEqual([])
  })

  /** 验证合法规则条目按原结构保留。 */
  it('好条目原样解析', () => {
    expect(parseInteractionRules({ interactions: [GOOD] })).toEqual([GOOD])
  })
})

/** 验证各类非法规则条目的过滤行为。 */
describe('坏条目丢弃', () => {
  /** 验证事件名不在允许集合中的规则被过滤。 */
  it('事件名不在闭合集合里的丢', () => {
    const bad = { ...GOOD, source: { nodeId: 'btn', event: 'hover' } }
    expect(parseInteractionRules({ interactions: [bad, GOOD] })).toEqual([GOOD])
  })

  /** 验证目标列表包含非字符串元素的规则被过滤。 */
  it('targets 混入非字符串的丢', () => {
    const bad = { ...GOOD, action: { type: 'show', targets: ['a', 1] } }
    expect(parseInteractionRules({ interactions: [bad] })).toEqual([])
  })

  /** 验证 setActive 规则仅保留组结构合法的条目。 */
  it('setActive 组形状坏的丢，好的整条保留', () => {
    const good = {
      id: 'r2',
      source: { nodeId: 'tabs', event: 'select' },
      action: {
        type: 'setActive',
        groups: [{ value: 'a', targets: ['t1'] }],
      },
    }
    const bad = {
      id: 'r3',
      source: { nodeId: 'tabs', event: 'select' },
      action: { type: 'setActive', groups: [{ value: 7, targets: [] }] },
    }
    expect(parseInteractionRules({ interactions: [good, bad] })).toEqual([good])
  })

  /** 验证 openModal 缺失目标被过滤且非字符串标题被忽略。 */
  it('openModal 无 target 的丢；title 非字符串时不带 title', () => {
    const noTarget = {
      id: 'r4',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'openModal' },
    }
    const numericTitle = {
      id: 'r5',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'openModal', target: 'panel', title: 3 },
    }
    const parsed = parseInteractionRules({
      interactions: [noTarget, numericTitle],
    })
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.action).toEqual({ type: 'openModal', target: 'panel' })
  })
})

/** 验证跨屏跳转类联动规则的解析契约。 */
describe('跨屏跳转', () => {
  /** 验证 navigate 规则要求字符串目标。 */
  it('navigate 的目标必须是字符串；缺了整条丢', () => {
    const good = {
      id: 'r6',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target: 'd-2' },
    }
    const bad = { ...good, id: 'r7', action: { type: 'navigate', target: 7 } }

    expect(parseInteractionRules({ interactions: [good, bad] })).toEqual([good])
  })

  /** 验证 navigate 的空字符串目标仍按合法规则保留。 */
  it('目标是空串照常留着——那是「还没挑目标」，规则本身没坏', () => {
    const half = {
      id: 'r8',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target: '' },
    }

    expect(parseInteractionRules({ interactions: [half] })).toEqual([half])
  })

  /** 验证 navigateByValue 任一路由缺失值或目标时整条规则被过滤。 */
  it('navigateByValue 的每一条路由都要有值与目标，坏一条整条丢', () => {
    const good = {
      id: 'r9',
      source: { nodeId: 'cards', event: 'click' },
      action: {
        type: 'navigateByValue',
        routes: [{ value: 'pv', target: 'd-pv' }],
      },
    }
    const bad = {
      id: 'r10',
      source: { nodeId: 'cards', event: 'click' },
      action: {
        type: 'navigateByValue',
        routes: [{ value: 'pv', target: 'd-pv' }, { value: 3 }],
      },
    }
    const notArray = {
      id: 'r11',
      source: { nodeId: 'cards', event: 'click' },
      action: { type: 'navigateByValue', routes: '坏' },
    }

    expect(
      parseInteractionRules({ interactions: [good, bad, notArray] }),
    ).toEqual([good])
  })
})
