/** @fileoverview 2D 连线增删改、复制、层序与标签错开纯函数契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  addEdge,
  duplicateEdges,
  orderEdges,
  removeEdges,
  spreadEdgeLabels,
  updateEdge,
} from '@/pages/Twin2dEditor/scripts/edgeOps'

/**
 * 创建按调用次序递增发号的 ID 生成器。
 * @param prefix ID 前缀
 */
function idSeries(prefix: string): () => string {
  let seq = 0
  return () => {
    seq += 1
    return `${prefix}${seq}`
  }
}

/** 构造包含三个节点与三条连线的基准配置。 */
function configOf(): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [{ id: 'sty' }],
    nodes: [
      { id: 'a', styleId: 'sty' },
      { id: 'b', styleId: 'sty' },
      { id: 'c', styleId: 'sty' },
    ],
    edges: [
      { id: 'e1', styleId: 'wire', from: { nodeId: 'a' }, to: { nodeId: 'b' } },
      { id: 'e2', styleId: 'wire', from: { nodeId: 'b' }, to: { nodeId: 'c' } },
      { id: 'e3', styleId: 'wire', from: { nodeId: 'a' }, to: { nodeId: 'c' } },
    ],
  })
}

/**
 * 提取配置中全部连线的 ID 列表。
 * @param config 画布配置
 */
function idsOf(config: Twin2dConfig): string[] {
  return config.edges.map((edge) => edge.id)
}

/** 验证连线新增行为。 */
describe('新增', () => {
  /** 验证新连线追加至末尾并返回新 ID。 */
  it('追加在末尾并交出新 id', () => {
    const next = addEdge(
      configOf(),
      {
        styleId: 'wire',
        from: { nodeId: 'c', portId: '', t: null },
        to: { nodeId: 'a', portId: '', t: null },
      },
      () => 'e9',
    )

    expect(next.id).toBe('e9')
    expect(idsOf(next.config)).toEqual(['e1', 'e2', 'e3', 'e9'])
  })

  /** 验证端点悬空时原样返回配置并返回 null。 */
  it('端点悬空时落不了地，原样返回并交出 null', () => {
    const config = configOf()

    const next = addEdge(config, { styleId: 'wire' }, () => 'e9')

    expect(next.id).toBeNull()
    expect(next.config).toBe(config)
  })

  /** 验证新增结果再次归一化保持一致。 */
  it('改完再归一化不变形', () => {
    const next = addEdge(
      configOf(),
      {
        styleId: 'wire',
        from: { nodeId: 'c', portId: '', t: null },
        to: { nodeId: 'a', portId: '', t: null },
      },
      () => 'e9',
    ).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证连线属性更新行为。 */
describe('改值', () => {
  /** 验证更新仅作用于目标连线。 */
  it('只换被点名的那一条', () => {
    const next = updateEdge(configOf(), 'e2', {
      label: '回水',
      route: 'bezier',
    })

    expect(next.edges[1]?.label).toBe('回水')
    expect(next.edges[1]?.route).toBe('bezier')
    expect(next.edges[0]?.label).toBe('')
  })

  /** 验证目标连线不存在时原样返回配置引用。 */
  it('连线不在就原样返回入参那个引用', () => {
    const config = configOf()

    expect(updateEdge(config, 'nope', { label: 'x' })).toBe(config)
  })

  /** 验证更新标签时保留尾随空格。 */
  it('改值不过归一化，用户敲的空格留得住', () => {
    expect(
      updateEdge(configOf(), 'e1', { label: '一段 ' }).edges[0]?.label,
    ).toBe('一段 ')
  })
})

/** 验证连线复制行为。 */
describe('复制', () => {
  /** 验证复制的连线插入到原件后方。 */
  it('副本插在原件后面', () => {
    const next = duplicateEdges(configOf(), ['e1'], idSeries('copy'))

    expect(next.ids).toEqual(['copy1'])
    expect(idsOf(next.config)).toEqual(['e1', 'copy1', 'e2', 'e3'])
  })

  /** 验证副本保留与原件相同的两端节点且不添加拐点。 */
  it('副本与原件两端完全重合且没有拐点', () => {
    const next = duplicateEdges(configOf(), ['e1'], idSeries('copy'))

    expect(next.config.edges[1]?.from.nodeId).toBe('a')
    expect(next.config.edges[1]?.to.nodeId).toBe('b')
    expect(next.config.edges[1]?.waypoints).toEqual([])
  })

  /** 验证未命中任何连线时原样返回配置引用。 */
  it('一条都没点中时原样返回入参那个引用', () => {
    const config = configOf()

    expect(duplicateEdges(config, ['nope']).config).toBe(config)
  })

  /** 验证复制结果再次归一化保持一致。 */
  it('改完再归一化不变形', () => {
    const next = duplicateEdges(configOf(), ['e2']).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证连线删除行为。 */
describe('删除', () => {
  /** 验证删除连线不会级联删除节点。 */
  it('删线只删它自己，节点不跟着走', () => {
    const next = removeEdges(configOf(), ['e1', 'e3'])

    expect(idsOf(next.config)).toEqual(['e2'])
    expect(next.removed.edges).toEqual(['e1', 'e3'])
    expect(next.removed.nodes).toEqual([])
    expect(next.config.nodes).toHaveLength(3)
  })

  /** 验证删除不存在的连线时原样返回配置引用。 */
  it('一条都没点中时原样返回入参那个引用', () => {
    const config = configOf()
    const next = removeEdges(config, ['nope'])

    expect(next.config).toBe(config)
    expect(next.removed.edges).toEqual([])
  })

  /** 验证删除结果再次归一化保持一致。 */
  it('改完再归一化不变形', () => {
    const next = removeEdges(configOf(), ['e2']).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证连线层序调整行为。 */
describe('层序', () => {
  /** 验证置顶移至末尾且置底移至表头。 */
  it('置顶挪到末尾、置底挪到表头', () => {
    expect(idsOf(orderEdges(configOf(), ['e1'], 'front'))).toEqual([
      'e2',
      'e3',
      'e1',
    ])
    expect(idsOf(orderEdges(configOf(), ['e3'], 'back'))).toEqual([
      'e3',
      'e1',
      'e2',
    ])
  })

  /** 验证上移与下移每次移动一层。 */
  it('上下各挪一层', () => {
    expect(idsOf(orderEdges(configOf(), ['e1'], 'forward'))).toEqual([
      'e2',
      'e1',
      'e3',
    ])
    expect(idsOf(orderEdges(configOf(), ['e3'], 'backward'))).toEqual([
      'e1',
      'e3',
      'e2',
    ])
  })

  /** 验证无法继续移动时原样返回配置引用。 */
  it('挪不动时原样返回入参那个引用', () => {
    const config = configOf()

    expect(orderEdges(config, ['e3'], 'forward')).toBe(config)
  })
})

/** 验证连线标签错开排布行为。 */
describe('标签错开', () => {
  /** 验证三条连线标签按等分比例错开。 */
  it('三条按 1/4、2/4、3/4 摆开', () => {
    const next = spreadEdgeLabels(configOf(), ['e1', 'e2', 'e3'])

    expect(next.edges.map((edge) => edge.labelAt)).toEqual([0.25, 0.5, 0.75])
  })

  /** 验证仅选中一条连线时标签位置重置为中点。 */
  it('只有一条时落回中点', () => {
    const config = updateEdge(configOf(), 'e1', { labelAt: 0.9 })

    expect(spreadEdgeLabels(config, ['e1']).edges[0]?.labelAt).toBe(0.5)
  })

  /** 验证未选中或已处于目标位置时原样返回配置引用。 */
  it('没点中或已经摆好时原样返回入参那个引用', () => {
    const config = configOf()

    expect(spreadEdgeLabels(config, [])).toBe(config)
    expect(spreadEdgeLabels(config, ['e2'])).toBe(config)
  })
})
