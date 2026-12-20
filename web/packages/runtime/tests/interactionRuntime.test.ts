/** @fileoverview 验证联动运行时的显隐覆盖、互斥切换、弹窗控制、规则清理与跨屏导航契约。 */
import { describe, expect, it, vi } from 'vitest'
import type { InteractionRule } from '@dt/contracts'

import {
  createInteractionRuntime,
  reconcileSetActiveGroups,
} from '../src/interactionRuntime'

// 测试用基础节点初始可见状态列表
const NODES = [
  { nodeId: 'btn', isVisible: true },
  { nodeId: 'panel', isVisible: false },
  { nodeId: 'tab-a', isVisible: true },
  { nodeId: 'tab-b', isVisible: true },
]

/** 构造用于切换面板显隐的测试规则。 */
function toggleRule(): InteractionRule {
  return {
    id: 'r1',
    source: { nodeId: 'btn', event: 'click' },
    action: { type: 'toggle', targets: ['panel'] },
  }
}

/** 验证节点显隐切换与覆盖态重置行为。 */
describe('显隐', () => {
  /** 验证无覆盖时遵循初始态且切换仅改变运行时可见性。 */
  it('无规则时按持久初始态；toggle 只改覆盖态', () => {
    const runtime = createInteractionRuntime()
    runtime.init([toggleRule()], NODES)

    expect(runtime.isVisible('panel')).toBe(false)
    runtime.dispatch('btn', { event: 'click' })
    expect(runtime.isVisible('panel')).toBe(true)
    runtime.dispatch('btn', { event: 'click' })
    expect(runtime.isVisible('panel')).toBe(false)
  })

  /** 验证来源节点或事件名不匹配时不触发显隐变更。 */
  it('事件名或来源不匹配时不动', () => {
    const runtime = createInteractionRuntime()
    runtime.init([toggleRule()], NODES)

    runtime.dispatch('btn', { event: 'change' })
    runtime.dispatch('panel', { event: 'click' })
    expect(runtime.isVisible('panel')).toBe(false)
  })

  /** 验证重新初始化会清空覆盖态与打开的弹窗。 */
  it('init 清掉覆盖态与弹窗', () => {
    const runtime = createInteractionRuntime()
    runtime.init([toggleRule()], NODES)
    runtime.dispatch('btn', { event: 'click' })
    expect(runtime.isVisible('panel')).toBe(true)

    runtime.init([toggleRule()], NODES)
    expect(runtime.isVisible('panel')).toBe(false)
    expect(runtime.activeModal.value).toBeNull()
  })

  /** 验证未知节点默认视为可见。 */
  it('不认识的节点算可见——渲染层不因脏规则藏掉好节点', () => {
    const runtime = createInteractionRuntime()
    runtime.init([], NODES)
    expect(runtime.isVisible('ghost')).toBe(true)
  })
})

/** 验证互斥切换组联动行为。 */
describe('互斥切换', () => {
  const rule: InteractionRule = {
    id: 'r2',
    source: { nodeId: 'tabs', event: 'select' },
    action: {
      type: 'setActive',
      groups: [
        { value: 'a', targets: ['tab-a'] },
        { value: 'b', targets: ['tab-b'] },
      ],
    },
  }
  const nodes = [...NODES, { nodeId: 'tabs', isVisible: true }]

  /** 验证选中某组时仅显示命中组目标并隐藏其余组。 */
  it('命中的组显示、其余组隐藏', () => {
    const runtime = createInteractionRuntime()
    runtime.init([rule], nodes)

    runtime.dispatch('tabs', { event: 'select', value: 'a' })
    expect(runtime.isVisible('tab-a')).toBe(true)
    expect(runtime.isVisible('tab-b')).toBe(false)
  })

  /** 验证初始化时传入的默认选中值立即生效。 */
  it('初始选中在 init 时重放，互斥组一开屏就成立', () => {
    const runtime = createInteractionRuntime()
    runtime.init([rule], nodes, [{ nodeId: 'tabs', value: 'b' }])

    expect(runtime.isVisible('tab-a')).toBe(false)
    expect(runtime.isVisible('tab-b')).toBe(true)
  })
})

/** 验证节点弹窗打开与关闭行为。 */
describe('弹窗', () => {
  /** 验证有效目标打开带标题弹窗且无效目标忽略打开操作。 */
  it('开弹窗带标题；目标不存在时不开', () => {
    const runtime = createInteractionRuntime()
    runtime.init(
      [
        {
          id: 'r3',
          source: { nodeId: 'btn', event: 'click' },
          action: { type: 'openModal', target: 'panel', title: '详情' },
        },
        {
          id: 'r4',
          source: { nodeId: 'tab-a', event: 'click' },
          action: { type: 'openModal', target: 'deleted-node' },
        },
      ],
      NODES,
    )

    runtime.dispatch('tab-a', { event: 'click' })
    expect(runtime.activeModal.value).toBeNull()

    runtime.dispatch('btn', { event: 'click' })
    expect(runtime.activeModal.value).toEqual({
      nodeId: 'panel',
      title: '详情',
    })

    runtime.closeModal()
    expect(runtime.activeModal.value).toBeNull()
  })
})

/** 验证规则存在性查询接口。 */
describe('hasRules', () => {
  /** 验证按来源节点与可选事件名过滤联动规则。 */
  it('按来源与事件名过滤', () => {
    const runtime = createInteractionRuntime()
    runtime.init([toggleRule()], NODES)

    expect(runtime.hasRules('btn')).toBe(true)
    expect(runtime.hasRules('btn', 'click')).toBe(true)
    expect(runtime.hasRules('btn', 'select')).toBe(false)
    expect(runtime.hasRules('panel')).toBe(false)
  })
})

/** 验证互斥规则组清理函数。 */
describe('reconcileSetActiveGroups', () => {
  /** 验证移除不在源选项集合中的失效组且保留其他规则。 */
  it('丢掉 value 不在源选项集内的陈旧组，其余规则原样', () => {
    const rules: InteractionRule[] = [
      {
        id: 'r5',
        source: { nodeId: 'tabs', event: 'select' },
        action: {
          type: 'setActive',
          groups: [
            { value: 'a', targets: ['tab-a'] },
            { value: 'stale', targets: ['tab-b'] },
          ],
        },
      },
      toggleRule(),
    ]

    const next = reconcileSetActiveGroups(rules, (nodeId) =>
      nodeId === 'tabs' ? ['a', 'b'] : null,
    )

    const first = next[0]
    expect(first?.action.type).toBe('setActive')
    if (first?.action.type === 'setActive') {
      expect(first.action.groups.map((group) => group.value)).toEqual(['a'])
    }
    expect(next[1]).toBe(rules[1])
  })
})

/** 验证跨屏跳转与按值路由行为。 */
describe('跨屏跳转', () => {
  /**
   * 构造单目标跳转测试规则。
   * @param target 目标屏幕句柄
   */
  function navigateRule(target: string): InteractionRule {
    return {
      id: 'r-nav',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target },
    }
  }

  /** 构造按值分流跳转测试规则。 */
  function byValueRule(): InteractionRule {
    return {
      id: 'r-nav-v',
      source: { nodeId: 'btn', event: 'click' },
      action: {
        type: 'navigateByValue',
        routes: [
          { value: 'pv', target: 'd-pv' },
          { value: 'ac', target: 'd-ac' },
        ],
      },
    }
  }

  /** 验证跳转动作将目标句柄原样传给宿主回调。 */
  it('把句柄原样交给宿主，自己一点都不解释', () => {
    const navigate = vi.fn()
    const runtime = createInteractionRuntime({ navigate })
    runtime.init([navigateRule('d-2')], NODES)

    runtime.dispatch('btn', { event: 'click' })

    expect(navigate).toHaveBeenCalledWith('d-2')
  })

  /** 验证未配置导航回调时触发跳转不会抛出异常。 */
  it('没装导航口时静默不跳——设计态画布与独立渲染走这条', () => {
    const runtime = createInteractionRuntime()
    runtime.init([navigateRule('d-2')], NODES)

    expect(() => runtime.dispatch('btn', { event: 'click' })).not.toThrow()
  })

  /** 验证空字符串目标不调用宿主导航回调。 */
  it('目标是空串时不叫宿主：那是「还没挑目标」，不是一个能跳的地方', () => {
    const navigate = vi.fn()
    const runtime = createInteractionRuntime({ navigate })
    runtime.init([navigateRule('')], NODES)

    runtime.dispatch('btn', { event: 'click' })

    expect(navigate).not.toHaveBeenCalled()
  })

  /** 验证按值分流跳转匹配对应目标路由。 */
  it('按值分流取命中的那一条', () => {
    const navigate = vi.fn()
    const runtime = createInteractionRuntime({ navigate })
    runtime.init([byValueRule()], NODES)

    runtime.dispatch('btn', { event: 'click', value: 'ac' })

    expect(navigate).toHaveBeenCalledWith('d-ac')
  })

  /** 验证值未命中任何路由时不执行跳转。 */
  it('值比不中任何一条就不跳，而不是回落到第一条', () => {
    const navigate = vi.fn()
    const runtime = createInteractionRuntime({ navigate })
    runtime.init([byValueRule()], NODES)

    runtime.dispatch('btn', { event: 'click', value: '不认识' })

    expect(navigate).not.toHaveBeenCalled()
  })

  /** 验证未携带值的事件不会匹配空值路由。 */
  it('没带值的事件一律不跳——整块可点的 click 不该撞上「值留空」的路由', () => {
    const navigate = vi.fn()
    const runtime = createInteractionRuntime({ navigate })
    runtime.init(
      [
        {
          id: 'r-blank',
          source: { nodeId: 'btn', event: 'click' },
          action: {
            type: 'navigateByValue',
            routes: [{ value: '', target: 'd-blank' }],
          },
        },
      ],
      NODES,
    )

    runtime.dispatch('btn', { event: 'click' })

    expect(navigate).not.toHaveBeenCalled()
  })

  /** 验证数字事件值按字符串规则参与路由匹配。 */
  it('数字值按字符串比，与互斥切换同一套口径', () => {
    const navigate = vi.fn()
    const runtime = createInteractionRuntime({ navigate })
    runtime.init(
      [
        {
          id: 'r-num',
          source: { nodeId: 'btn', event: 'click' },
          action: {
            type: 'navigateByValue',
            routes: [{ value: '7', target: 'd-7' }],
          },
        },
      ],
      NODES,
    )

    runtime.dispatch('btn', { event: 'click', value: 7 })

    expect(navigate).toHaveBeenCalledWith('d-7')
  })
})

/** 验证根据当前屏幕句柄推导激活值的行为。 */
describe('当前在哪一格', () => {
  /** 构造页签按值跳转测试规则。 */
  function tabsRule(): InteractionRule {
    return {
      id: 'r-tabs',
      source: { nodeId: 'btn', event: 'select' },
      action: {
        type: 'navigateByValue',
        routes: [
          { value: 'pv', target: 'd-pv' },
          { value: 'ac', target: 'd-ac' },
        ],
      },
    }
  }

  /** 验证返回指向当前屏幕句柄的路由值。 */
  it('取指向当前这张屏的那条路由的值', () => {
    const runtime = createInteractionRuntime({ currentHandle: () => 'd-ac' })
    runtime.init([tabsRule()], NODES)

    expect(runtime.activeValueOf('btn')).toBe('ac')
  })

  /** 验证无匹配当前屏幕的路由时返回空串。 */
  it('没有一条路由指向本屏就推不出，给空串', () => {
    const runtime = createInteractionRuntime({ currentHandle: () => 'd-别的' })
    runtime.init([tabsRule()], NODES)

    expect(runtime.activeValueOf('btn')).toBe('')
  })

  /** 验证未提供当前屏幕句柄查询回调时返回空串。 */
  it('宿主没给当前句柄时不猜，给空串', () => {
    const runtime = createInteractionRuntime({})
    runtime.init([tabsRule()], NODES)

    expect(runtime.activeValueOf('btn')).toBe('')
  })

  /** 验证其他节点的跳转规则不影响本节点激活值。 */
  it('别的节点的规则不算在本节点头上', () => {
    const runtime = createInteractionRuntime({ currentHandle: () => 'd-ac' })
    runtime.init([tabsRule()], NODES)

    expect(runtime.activeValueOf('card')).toBe('')
  })

  /** 验证单目标跳转规则不产出激活值。 */
  it('单目标跳转推不出：它不带值，拿它当选中值会指到一格毫不相干的页签上', () => {
    const runtime = createInteractionRuntime({ currentHandle: () => 'd-1' })
    runtime.init(
      [
        {
          id: 'r-one',
          source: { nodeId: 'btn', event: 'select' },
          action: { type: 'navigate', target: 'd-1' },
        },
      ],
      NODES,
    )

    expect(runtime.activeValueOf('btn')).toBe('')
  })
})

/** 验证多互斥组共享目标节点时的可见性并集行为。 */
describe('多个互斥组共享图元', () => {
  const forward = [
    { value: 'a', targets: ['shared', 'a-only', 'shared'] },
    { value: 'b', targets: ['shared', 'b-only'] },
    { value: 'a', targets: ['second-a'] },
  ]
  for (const groups of [forward, [...forward].reverse()]) {
    /** 验证不同组顺序下共享目标的显示结果一致。 */
    it(
      '开屏和换选均按所有命中组的并集显示，列表顺序不改变结果 ' +
        groups[0]?.targets[0],
      () => {
        const engine = createInteractionRuntime()
        const names = ['shared', 'a-only', 'b-only', 'second-a', 'outside']
        const nodes = names.map((nodeId) => ({
          nodeId,
          isVisible: nodeId === 'outside',
        }))
        engine.init(
          [
            {
              id: 'old-rule',
              source: { nodeId: 'tabs', event: 'select' },
              action: { type: 'setActive', groups },
            },
          ],
          nodes,
          [{ nodeId: 'tabs', value: 'a' }],
        )
        /** 读取当前可见的测试节点标识列表。 */
        const visible = () => names.filter((id) => engine.isVisible(id))
        expect(visible()).toEqual(['shared', 'a-only', 'second-a', 'outside'])
        engine.dispatch('tabs', { event: 'select', value: 'b' })
        expect(visible()).toEqual(['shared', 'b-only', 'outside'])
        engine.dispatch('tabs', { event: 'select', value: 'no-group' })
        expect(visible()).toEqual(['outside'])
      },
    )
  }
})
