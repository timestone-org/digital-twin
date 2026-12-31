/**
 * @fileoverview 验证联动编辑面选项与摘要计算逻辑，包括事件过滤、动作切换、节点关联判断、摘要文案与重名节点区分。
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

const FALLBACK_NODE = 'n1' // 默认回退目标节点标识

/** 验证触发事件下拉选项过滤与保留逻辑。 */
describe('触发事件下拉', () => {
  /**
   * 构造带可选交互事件声明的测试模块清单。
   * @param interactionEvents 模块声明支持的交互事件列表
   */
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

  /** 验证清单未声明事件列表时默认仅提供点击事件。 */
  it('清单没声明 interactionEvents 时只剩「点击」', () => {
    expect(eventOptionsFor(manifestWith(), 'click')).toEqual([
      { value: 'click', label: '点击' },
    ])
  })

  /** 验证清单缺失时默认仅提供点击事件。 */
  it('节点已删 / 类型未注册（manifest undefined）同样按只发 click 处理', () => {
    expect(eventOptionsFor(undefined, 'click')).toEqual([
      { value: 'click', label: '点击' },
    ])
  })

  /** 验证事件选项按契约顺序过滤。 */
  it('按声明过滤，顺序跟契约的事件表走', () => {
    expect(eventOptionsFor(manifestWith(['select', 'click']), 'click')).toEqual(
      [
        { value: 'click', label: '点击' },
        { value: 'select', label: '选项点击' },
      ],
    )
  })

  /** 验证存量不支持的事件被保留并附带提示。 */
  it('存量规则引用了源发不出的事件时保留该项并标注', () => {
    const options = eventOptionsFor(manifestWith(['click']), 'change')

    expect(options).toEqual([
      { value: 'click', label: '点击' },
      { value: 'change', label: '变化（该模块不会发出此事件）' },
    ])
  })

  /** 验证已声明事件不会重复或误标警告。 */
  it('当前事件本来就在声明里时不重复也不标注', () => {
    expect(
      eventOptionsFor(manifestWith(['click', 'change']), 'change'),
    ).toEqual([
      { value: 'click', label: '点击' },
      { value: 'change', label: '变化' },
    ])
  })

  /** 验证支持漫游结束事件的选项展示。 */
  it('支持漫游的模块可以配置自然结束后的联动', () => {
    expect(
      eventOptionsFor(manifestWith(['click', 'roamComplete']), 'click'),
    ).toEqual([
      { value: 'click', label: '点击' },
      { value: 'roamComplete', label: '漫游结束' },
    ])
  })
})

/** 验证切换联动动作类型时的数据迁移规则。 */
describe('换动作类型', () => {
  /** 验证单目标跳转切换为按值分流时保留已选目标大屏。 */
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

  /** 验证按值分流切回单目标时提取首条路由目标。 */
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

  /** 验证显隐动作切为跳转动作时目标置空。 */
  it('从显隐类换成跳转时目标是空的——绝不拿节点 id 当大屏兜底', () => {
    const next = actionForType(
      'navigate',
      { type: 'show', targets: ['n3'] },
      FALLBACK_NODE,
    )

    expect(next).toEqual({ type: 'navigate', target: '' })
  })
})

/** 验证规则与画布节点关联关系的判定。 */
describe('规则跟节点的关系', () => {
  /**
   * 构造跨屏跳转测试规则。
   * @param target 目标大屏标识
   */
  function navigateRule(target: string): InteractionRule {
    return {
      id: 'r1',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target },
    }
  }

  /** 验证跳转规则目标不被视为被控制的画布节点。 */
  it('跳转的目标是大屏，不算「这个节点被这条规则控制」', () => {
    expect(ruleTouchesNode(navigateRule('n3'), 'n3')).toBe(false)
    expect(ruleTouchesNode(navigateRule('n3'), 'btn')).toBe(true)
  })
})

/** 验证联动规则摘要文案生成。 */
describe('摘要', () => {
  /**
   * 将节点标识格式化为摘要标签。
   * @param nodeId 节点标识
   */
  const labelOf = (nodeId: string): string => `〈${nodeId}〉`

  /** 验证跳转摘要根据目标是否为空显示对应提示。 */
  it('挑了目标只说跳转，没挑就说没挑', () => {
    expect(ruleSummary(navigate('d-2'), labelOf)).toContain('跳转到大屏')
    expect(ruleSummary(navigate(''), labelOf)).toContain('未挑目标')
  })

  /** 验证按值分流摘要包含路由数量。 */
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

  /**
   * 构造摘要测试用跳转规则。
   * @param target 目标大屏标识
   */
  function navigate(target: string): InteractionRule {
    return {
      id: 'r3',
      source: { nodeId: 'btn', event: 'click' },
      action: { type: 'navigate', target },
    }
  }
})

/** 验证节点下拉选项的重名消歧规则。 */
describe('节点下拉', () => {
  /**
   * 构造带位置坐标的测试节点。
   * @param id 节点标识
   * @param x 节点横坐标
   * @param y 节点纵坐标
   */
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
  /** 返回测试用可组合卡片模块清单。 */
  const getManifest = (): ModuleManifest => ({
    type: 'data-card',
    displayName: '可组合卡片',
    category: '演示',
    defaultSize: { width: 10, height: 10 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
  })

  /** 验证重名节点附加坐标区分而唯一名称保持原样。 */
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
