/**
 * @fileoverview 联动编辑面纯数据的三条口径：换动作类型时该保住的保住、
 * 跳转的目标是大屏不是节点、摘要要让人一眼看出这条会走人。
 */
import { describe, expect, it } from 'vitest'
import type {
  DashboardNodePayload,
  InteractionEventName,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'

import {
  actionForType,
  eventOptionsFor,
  nodeOptionsOf,
  ruleSummary,
  ruleTouchesNode,
} from '@/pages/DashboardEditor/scripts/interactionOptions'

/** 目标节点下拉的第一项，openModal 缺省落在它身上。 */
const FALLBACK_NODE = 'n1'

describe('触发事件下拉', () => {
  function manifestWith(
    interactionEvents?: readonly InteractionEventName[],
  ): ModuleManifest {
    return {
      type: 'demo',
      displayName: '演示',
      category: '演示',
      defaultSize: { width: 10, height: 10 },
      configSchema: [],
      bindings: [],
      component: () => Promise.resolve({ default: {} }),
      ...(interactionEvents === undefined ? {} : { interactionEvents }),
    }
  }

  it('清单没声明 interactionEvents 时只剩「点击」', () => {
    expect(eventOptionsFor(manifestWith(), 'click')).toEqual([
      { value: 'click', label: '点击' },
    ])
  })

  it('节点已删 / 类型未注册（manifest undefined）同样按只发 click 处理', () => {
    expect(eventOptionsFor(undefined, 'click')).toEqual([
      { value: 'click', label: '点击' },
    ])
  })

  it('按声明过滤，顺序跟契约的事件表走', () => {
    expect(eventOptionsFor(manifestWith(['select', 'click']), 'click')).toEqual(
      [
        { value: 'click', label: '点击' },
        { value: 'select', label: '选项点击' },
      ],
    )
  })

  // ⚠ 静默吞掉存量事件的话，规则会被悄悄改写；保留 + 标注才让人看得见问题
  it('存量规则引用了源发不出的事件时保留该项并标注', () => {
    const options = eventOptionsFor(manifestWith(['click']), 'change')

    expect(options).toEqual([
      { value: 'click', label: '点击' },
      { value: 'change', label: '变化（该模块不会发出此事件）' },
    ])
  })

  it('当前事件本来就在声明里时不重复也不标注', () => {
    expect(
      eventOptionsFor(manifestWith(['click', 'change']), 'change'),
    ).toEqual([
      { value: 'click', label: '点击' },
      { value: 'change', label: '变化' },
    ])
  })

  it('支持漫游的模块可以配置自然结束后的联动', () => {
    expect(
      eventOptionsFor(manifestWith(['click', 'roamComplete']), 'click'),
    ).toEqual([
      { value: 'click', label: '点击' },
      { value: 'roamComplete', label: '漫游结束' },
    ])
  })
})

describe('换动作类型', () => {
  it('单目标换成按值分流时把已挑的大屏搬过来', () => {
    const next = actionForType(
      'navigateByValue',
      { type: 'navigate', target: 'd-2' },
      FALLBACK_NODE,
    )

    expect(next).toEqual({
      type: 'navigateByValue',
      routes: [{ value: '', target: 'd-2' }],
    })
  })

  it('按值分流换回单目标时取第一条路由的目标', () => {
    const next = actionForType(
      'navigate',
      {
        type: 'navigateByValue',
        routes: [
          { value: 'pv', target: 'd-pv' },
          { value: 'ac', target: 'd-ac' },
        ],
      },
      FALLBACK_NODE,
    )

    expect(next).toEqual({ type: 'navigate', target: 'd-pv' })
  })

  it('从显隐类换成跳转时目标是空的——绝不拿节点 id 当大屏兜底', () => {
    // ⚠ 兜底的那个值是**目标节点**下拉的第一项；塞进跳转就是一条跳去 404 的规则
    const next = actionForType(
      'navigate',
      { type: 'show', targets: ['n3'] },
      FALLBACK_NODE,
    )

    expect(next).toEqual({ type: 'navigate', target: '' })
  })
})

describe('规则跟节点的关系', () => {
  function navigateRule(target: string): InteractionRule {
    return {
      id: 'r1',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target },
    }
  }

  it('跳转的目标是大屏，不算「这个节点被这条规则控制」', () => {
    // 选中某个节点时的联动页只列跟它有关的规则；把大屏句柄当节点 id 比对的话，
    // 撞上就会列出一条跟这个节点毫无关系的规则
    expect(ruleTouchesNode(navigateRule('n3'), 'n3')).toBe(false)
    expect(ruleTouchesNode(navigateRule('n3'), 'btn')).toBe(true)
  })
})

describe('摘要', () => {
  const labelOf = (nodeId: string): string => `〈${nodeId}〉`

  it('挑了目标只说跳转，没挑就说没挑', () => {
    expect(ruleSummary(navigate('d-2'), labelOf)).toContain('跳转到大屏')
    expect(ruleSummary(navigate(''), labelOf)).toContain('未挑目标')
  })

  it('按值分流报有几条路由', () => {
    const rule: InteractionRule = {
      id: 'r2',
      source: { nodeId: 'cards', event: 'click' },
      action: {
        type: 'navigateByValue',
        routes: [
          { value: 'pv', target: 'd-pv' },
          { value: 'ac', target: 'd-ac' },
        ],
      },
    }

    expect(ruleSummary(rule, labelOf)).toContain('2 条')
  })

  function navigate(target: string): InteractionRule {
    return {
      id: 'r3',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target },
    }
  }
})

describe('节点下拉', () => {
  function card(id: string, x: number, y: number): DashboardNodePayload {
    return {
      id,
      dashboardId: 'd1',
      parentId: null,
      clientKey: null,
      moduleType: 'data-card',
      x,
      y,
      w: 10,
      h: 10,
      zIndex: 0,
      isVisible: true,
      configJson: {},
      createdAt: '',
      updatedAt: '',
      bindings: [],
    }
  }
  const getManifest = (): ModuleManifest => ({
    type: 'data-card',
    displayName: '可组合卡片',
    category: '演示',
    defaultSize: { width: 10, height: 10 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
  })

  // ⚠ 两个同类节点都没起名时下拉里是两行一模一样的字，选哪个全凭运气
  it('重名的节点带上位置区分开，不重名的照旧', () => {
    const options = nodeOptionsOf(
      [card('a', 0, 0), card('b', 100, 40)],
      getManifest,
    )
    const single = nodeOptionsOf([card('a', 0, 0)], getManifest)

    expect(new Set(options.map((one) => one.label)).size).toBe(2)
    expect(options[1]?.label).toContain('(100, 40)')
    expect(single[0]?.label).toBe('可组合卡片')
  })
})
