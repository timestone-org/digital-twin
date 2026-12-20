/** @fileoverview 上游祖先遍历与可用台账清单筛选规则。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  sourceTablesFor,
  withAncestorsOf,
} from '@/pages/Modeling/Canvas/scripts/upstream'

/**
 * 构造测试用算子定义。
 * @param code 算子标识
 * @param category 算子类别
 */
function operator(code: string, category: string): ModelingOperator {
  return {
    code,
    name: code,
    description: '',
    category,
    spec_version: '1',
    icon: 'table',
    inputs: [],
    outputs: [],
    config_schema: {},
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: 'json',
  }
}

// 测试用算子映射表
const OPERATORS = new Map([
  ['src', operator('src', 'source')],
  ['mid', operator('mid', 'preprocess')],
])

// 包含两条独立支路的测试图
const GRAPH: ModelingGraph = {
  format_version: '1',
  nodes: [
    {
      id: 's1',
      operator: 'src',
      alias: '',
      position: { left: 0, top: 0 },
      config: { table_code: 'energy' },
    },
    {
      id: 's2',
      operator: 'src',
      alias: '',
      position: { left: 0, top: 0 },
      config: { table_code: 'water' },
    },
    {
      id: 'm1',
      operator: 'mid',
      alias: '',
      position: { left: 0, top: 0 },
      config: {},
    },
    {
      id: 'm2',
      operator: 'mid',
      alias: '',
      position: { left: 0, top: 0 },
      config: {},
    },
  ],
  edges: [
    { id: 'e1', from_node: 's1', from_port: 'o', to_node: 'm1', to_port: 'i' },
    { id: 'e2', from_node: 's2', from_port: 'o', to_node: 'm2', to_port: 'i' },
  ],
}

/** 验证沿边向上游查找祖先节点的能力。 */
describe('往上游走', () => {
  /** 验证结果包含当前节点及其可达的全部上游节点。 */
  it('含它自己，以及顺着边够得到的所有上游', () => {
    expect([...withAncestorsOf(GRAPH, 'm1')].sort()).toEqual(['m1', 's1'])
  })

  /** 验证图中存在环时遍历能够正常终止。 */
  it('图里有环时也走得完，不会转不出来', () => {
    const looped: ModelingGraph = {
      ...GRAPH,
      edges: [
        {
          id: 'a',
          from_node: 'm1',
          from_port: 'o',
          to_node: 's1',
          to_port: 'i',
        },
        {
          id: 'b',
          from_node: 's1',
          from_port: 'o',
          to_node: 'm1',
          to_port: 'i',
        },
      ],
    }

    expect(withAncestorsOf(looped, 'm1').size).toBe(2)
  })
})

/** 验证按节点筛选候选台账来源的范围规则。 */
describe('列候选看哪几张台账', () => {
  /** 验证仅汇总当前节点上游支路上的取数节点台账。 */
  it('只看上游那条支路上的取数节点', () => {
    expect(sourceTablesFor(GRAPH, OPERATORS, 'm1')).toEqual(['energy'])
    expect(sourceTablesFor(GRAPH, OPERATORS, 'm2')).toEqual(['water'])
  })

  /** 验证取数节点自身返回所选台账。 */
  it('取数节点自己看的是它自己选的那张', () => {
    expect(sourceTablesFor(GRAPH, OPERATORS, 's2')).toEqual(['water'])
  })

  /** 验证未指定目标节点时返回全图台账。 */
  it('不指定节点时看整张图', () => {
    expect(sourceTablesFor(GRAPH, OPERATORS, null).sort()).toEqual([
      'energy',
      'water',
    ])
  })

  /** 验证未配置台账编码的取数节点被忽略。 */
  it('还没选台账的取数节点不算数', () => {
    const blank: ModelingGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((node) =>
        node.id === 's1' ? { ...node, config: { table_code: '' } } : node,
      ),
    }

    expect(sourceTablesFor(blank, OPERATORS, 'm1')).toEqual([])
  })
})
