/**
 * @fileoverview 测试 2D 孪生数组槽绑定在配置变更后的重映射与清理行为。
 */
import { describe, expect, it } from 'vitest'

import { remapTwin2dBindings } from '../src/bindingRemap'
import { normalizeTwin2dConfig } from '../src/normalize'

/**
 * 构造引用指定槽键的文本图元。
 * @param slot 槽位键
 */
function txt(slot: string) {
  return { id: `t-${slot}`, kind: 'txt', src: { kind: 'slot', slot } }
}

/**
 * 构造包含给定槽位和文本图元的测试样式。
 * @param slots 声明的槽位键列表
 * @param shown 图元引用的槽位键列表
 */
function style(slots: readonly string[], shown: readonly string[] = slots) {
  return {
    id: 's1',
    slots: slots.map((key) => ({ key, label: key })),
    prims: shown.map((key) => txt(key)),
  }
}

/** 测试配置规格。 */
interface DocSpec {
  slots?: readonly string[]
  shown?: readonly string[]
  nodes?: readonly string[]
  edges?: readonly string[]
}

/**
 * 构造用于绑定重映射测试的归一化配置。
 * @param spec 配置规格
 */
function doc(spec: DocSpec) {
  const slots = spec.slots ?? ['temp', 'flow']
  const nodes = spec.nodes ?? ['n1']
  return normalizeTwin2dConfig({
    styles: [style(slots, spec.shown ?? slots)],
    nodes: nodes.map((id) => ({ id, styleId: 's1', label: id })),
    edges: (spec.edges ?? []).map((id) => ({
      id,
      from: { nodeId: nodes[0] },
      to: { nodeId: nodes[1] ?? nodes[0] },
    })),
  })
}

/**
 * 构造记录初始键值的测试绑定项。
 * @param fieldKey 绑定字段键
 */
function binding(fieldKey: string) {
  return { fieldKey, nodeKey: fieldKey }
}

/**
 * 将重映射结果整理为新字段键到原字段键的映射表。
 * @param moved 重映射后的绑定列表
 */
function movedBy(moved: readonly { fieldKey: string; nodeKey: string }[]) {
  return new Map(moved.map((one) => [one.fieldKey, one.nodeKey]))
}

/** 验证样式槽位变化引起行数变更时的绑定重映射。 */
describe('改样式改掉了行数', () => {
  /** 验证插入新槽位后原有绑定会随行号后移。 */
  it('给样式插一个新槽位，其后每一行的绑定跟着后移，接的还是原来那个节点与槽位', () => {
    const before = doc({ slots: ['temp', 'flow'], nodes: ['n1', 'n2'] })
    const after = doc({ slots: ['power', 'temp', 'flow'], nodes: ['n1', 'n2'] })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeValues[0].value'),
        binding('nodeValues[3].value'),
      ]),
    )

    expect(moved.get('nodeValues[1].value')).toBe('nodeValues[0].value')
    expect(moved.get('nodeValues[5].value')).toBe('nodeValues[3].value')
    expect(moved.size).toBe(2)
  })

  /** 验证移除引用图元后对应槽位绑定被丢弃且后续绑定前移。 */
  it('删掉引用某个槽位的那枚图元，这个槽退出行，它的绑定丢弃、其后前移', () => {
    const before = doc({ slots: ['temp', 'flow'], nodes: ['n1', 'n2'] })
    const after = doc({
      slots: ['temp', 'flow'],
      shown: ['temp'],
      nodes: ['n1', 'n2'],
    })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeValues[1].value'),
        binding('nodeValues[2].value'),
      ]),
    )

    expect(moved.get('nodeValues[1].value')).toBe('nodeValues[2].value')
    expect(moved.size).toBe(1)
  })

  /** 验证同一节点下重排槽位时绑定各自跟随对应槽位。 */
  it('同一个节点上的两个槽位各搬各的，不互相串行', () => {
    const before = doc({ slots: ['temp', 'flow'], nodes: ['n1'] })
    const after = doc({ slots: ['flow', 'temp'], nodes: ['n1'] })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeValues[0].value'),
        binding('nodeValues[1].value'),
      ]),
    )

    expect(moved.get('nodeValues[1].value')).toBe('nodeValues[0].value')
    expect(moved.get('nodeValues[0].value')).toBe('nodeValues[1].value')
  })
})

/** 验证实体增删与重排时的绑定重映射。 */
describe('实体增删与重排', () => {
  /** 验证删除中间节点后后续绑定整体前移。 */
  it('删掉中间一个节点，其后的绑定整体前移，仍然喂原来那个节点', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1', 'n2', 'n3'] })
    const after = doc({ slots: ['temp'], nodes: ['n1', 'n3'] })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeValues[0].value'),
        binding('nodeValues[2].value'),
      ]),
    )

    expect(moved.get('nodeValues[0].value')).toBe('nodeValues[0].value')
    expect(moved.get('nodeValues[1].value')).toBe('nodeValues[2].value')
  })

  /** 验证被删节点的绑定会被移除。 */
  it('被删节点自己那条整条丢掉，不留着占一个行号', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1', 'n2'] })
    const after = doc({ slots: ['temp'], nodes: ['n2'] })

    const moved = remapTwin2dBindings(before, after, [
      binding('nodeValues[0].value'),
      binding('nodeValues[1].value'),
    ])

    expect(moved).toHaveLength(1)
    expect(moved[0]?.nodeKey).toBe('nodeValues[1].value')
  })

  /** 验证重排节点后绑定跟随节点标识迁移。 */
  it('重排节点，绑定跟着节点走而不是跟着行号走', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1', 'n2', 'n3'] })
    const after = doc({ slots: ['temp'], nodes: ['n3', 'n1', 'n2'] })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeValues[0].value'),
        binding('nodeValues[2].value'),
      ]),
    )

    expect(moved.get('nodeValues[1].value')).toBe('nodeValues[0].value')
    expect(moved.get('nodeValues[0].value')).toBe('nodeValues[2].value')
  })

  /** 验证新增节点不影响既有绑定及其引用。 */
  it('新增节点不动任何既有绑定，连对象都还是原来那个', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1'] })
    const after = doc({ slots: ['temp'], nodes: ['n1', 'n2'] })
    const bindings = [binding('nodeValues[0].value')]

    const moved = remapTwin2dBindings(before, after, bindings)

    expect(moved).toEqual(bindings)
    expect(moved[0]).toBe(bindings[0])
  })

  /** 验证配置未变化时绑定保持原样。 */
  it('配置一个字都没改时一条绑定都不动', () => {
    const config = doc({ slots: ['temp', 'flow'], nodes: ['n1', 'n2'] })
    const bindings = [
      binding('nodeValues[0].value'),
      binding('nodeStatus[1].status'),
    ]

    expect(remapTwin2dBindings(config, config, bindings)).toEqual(bindings)
  })
})

/** 验证三类数组槽位各自按稳定键重映射。 */
describe('三个槽各自的稳定键', () => {
  /** 验证删除节点后状态槽绑定跟随节点前移。 */
  it('状态行按节点对齐，删一个节点之后其后的状态绑定跟着前移', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1', 'n2', 'n3'] })
    const after = doc({ slots: ['temp'], nodes: ['n1', 'n3'] })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeStatus[2].status'),
        binding('nodeStatus[1].status'),
      ]),
    )

    expect(moved.get('nodeStatus[1].status')).toBe('nodeStatus[2].status')
    expect(moved.size).toBe(1)
  })

  /** 验证连线的三个子槽绑定随连线同步迁移。 */
  it('连线的三个子槽一起搬，不只搬行名挂着的那一个', () => {
    const before = doc({ nodes: ['n1', 'n2'], edges: ['e1', 'e2'] })
    const after = doc({ nodes: ['n1', 'n2'], edges: ['e2'] })

    const moved = remapTwin2dBindings(before, after, [
      binding('edgeValues[1].active'),
      binding('edgeValues[1].direction'),
      binding('edgeValues[1].value'),
    ])

    expect(moved.map((one) => one.fieldKey)).toEqual([
      'edgeValues[0].active',
      'edgeValues[0].direction',
      'edgeValues[0].value',
    ])
  })

  /** 验证删除连线后其子槽绑定全部丢弃。 */
  it('删掉的连线，它三个子槽的绑定一起丢', () => {
    const before = doc({ nodes: ['n1', 'n2'], edges: ['e1'] })
    const after = doc({ nodes: ['n1', 'n2'], edges: [] })

    expect(
      remapTwin2dBindings(before, after, [
        binding('edgeValues[0].active'),
        binding('edgeValues[0].value'),
      ]),
    ).toEqual([])
  })

  /** 验证节点槽与连线槽的重映射互不干扰。 */
  it('节点与连线的行号互不干扰：同号不同槽各搬各的', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1', 'n2'], edges: ['e1'] })
    const after = doc({ slots: ['temp'], nodes: ['n2', 'n1'], edges: ['e1'] })

    const moved = movedBy(
      remapTwin2dBindings(before, after, [
        binding('nodeValues[1].value'),
        binding('edgeValues[0].active'),
      ]),
    )

    expect(moved.get('nodeValues[0].value')).toBe('nodeValues[1].value')
    expect(moved.get('edgeValues[0].active')).toBe('edgeValues[0].active')
  })
})

/** 验证非托管绑定、孤行与计算绑定的处理。 */
describe('不归它管的那些绑定', () => {
  const CONFIG = doc({ slots: ['temp'], nodes: ['n1'] })

  /** 验证未知格式的字段键被原样保留。 */
  it('形状不认识的 fieldKey 原样留着，不误删别人的数据', () => {
    const moved = remapTwin2dBindings(CONFIG, CONFIG, [binding('title')])

    expect(moved.map((one) => one.fieldKey)).toEqual(['title'])
  })

  /** 验证相似前缀的其他槽位绑定不受影响。 */
  it('别的槽即使前缀一样也不动', () => {
    const moved = remapTwin2dBindings(CONFIG, CONFIG, [
      binding('nodeValues2[0].value'),
    ])

    expect(moved.map((one) => one.fieldKey)).toEqual(['nodeValues2[0].value'])
  })

  /** 验证行号越界的绑定会被丢弃。 */
  it('行号超出的孤行整条丢掉', () => {
    const moved = remapTwin2dBindings(CONFIG, CONFIG, [
      binding('nodeValues[9].value'),
      binding('nodeStatus[9].status'),
      binding('edgeValues[0].active'),
    ])

    expect(moved).toEqual([])
  })

  /** 验证空绑定列表返回空数组。 */
  it('一条绑定都没有时给一张空表', () => {
    expect(remapTwin2dBindings(CONFIG, CONFIG, [])).toEqual([])
  })

  /** 验证节点删改时计算绑定的输入引用同步重映射与清理。 */
  it('2D 节点删除或重排时同步更新并清理计算绑定的 computeJson.inputs', () => {
    const before = doc({ slots: ['temp'], nodes: ['n1', 'n2', 'n3'] })
    const after = doc({ slots: ['temp'], nodes: ['n3', 'n2'] })
    const moved = remapTwin2dBindings(before, after, [
      {
        fieldKey: 'nodeValues[0].value',
        sourceKind: 'opcua',
        computeJson: null,
      },
      {
        fieldKey: 'nodeValues[1].value',
        sourceKind: 'opcua',
        computeJson: null,
      },
      {
        fieldKey: 'nodeValues[2].value',
        sourceKind: 'opcua',
        computeJson: null,
      },
      {
        fieldKey: 'title',
        sourceKind: 'computed',
        computeJson: {
          op: 'sum' as const,
          inputs: [
            'nodeValues[0].value',
            'nodeValues[1].value',
            'nodeValues[2].value',
          ],
        },
      },
      {
        fieldKey: 'deadRatio',
        sourceKind: 'computed',
        computeJson: {
          op: 'ratio' as const,
          inputs: ['nodeValues[0].value', 'nodeValues[1].value'],
        },
      },
    ])

    expect(moved.map((item) => item.fieldKey)).toEqual([
      'nodeValues[1].value',
      'nodeValues[0].value',
      'title',
    ])
    expect(
      moved.find((item) => item.fieldKey === 'title')?.computeJson?.inputs,
    ).toEqual(['nodeValues[1].value', 'nodeValues[0].value'])
  })
})
