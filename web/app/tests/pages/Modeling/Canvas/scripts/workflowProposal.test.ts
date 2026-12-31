/** @fileoverview 工作流提案合并与校验测试，覆盖坐标保留、变更展示与非法图阻断。 */
import type {
  ModelingGraph,
  ModelingGraphNode,
  ModelingOperator,
  ModelingPort,
} from '@dt/contracts'
import { expect, it } from 'vitest'
import { workflowChanges } from '@/pages/Modeling/Canvas/scripts/workflowChanges'
import {
  proposalGraph,
  proposalInput,
  proposalProblems,
} from '@/pages/Modeling/Canvas/scripts/workflowProposal'

/**
 * 构造测试用最小算子端口定义。
 * @param name 端口名称
 */
const port = (name: string): ModelingPort => ({
  name,
  contract: 'frame',
  label: '',
  is_required: true,
  description: '',
})
const operator: ModelingOperator = {
  code: 'transform',
  name: '字段处理',
  description: '',
  category: 'feature',
  spec_version: '1',
  icon: 'table',
  inputs: [port('data')],
  outputs: [port('frame')],
  config_schema: {
    properties: { limit: { title: '行数', type: 'integer' } },
  },
  fit_required: false,
  serving_enabled: true,
  serving_window_required: false,
  serving_channel: '',
}
const operators = new Map([[operator.code, operator]])
const node: ModelingGraphNode = {
  id: 'current',
  operator: operator.code,
  alias: '',
  config: { limit: 5 },
  position: { left: 12, top: 37 },
}
const base: ModelingGraph = {
  format_version: '1.1',
  nodes: [node],
  edges: [],
  observations: [
    {
      id: 'chart',
      kind: 'time_series',
      source_node: node.id,
      source_port: 'frame',
      columns: [],
      position: { left: 20, top: 280 },
    },
  ],
}

/** 验证同名节点保留原有坐标与观察节点并准确展示参数变更前后值。 */
it('同名节点保有画布坐标与观察节点，参数显示前后值', () => {
  const proposed = proposalGraph(base, {
    nodes: [
      {
        id: 'current',
        operator: operator.code,
        alias: '',
        config: { limit: 8 },
      },
    ],
    edges: [],
  })
  expect(proposed.nodes[0]?.position).toEqual(node.position)
  expect(proposed.observations).toEqual(base.observations)
  expect(workflowChanges(base, proposed, operators)).toEqual([
    {
      id: 'node:current',
      label: '字段处理',
      detail: '行数：5 → 8',
      kind: 'update',
    },
  ])
  expect(proposalInput(proposed).nodes[0]).not.toHaveProperty('position')
})

/** 验证阻断删除观察节点来源算子及引入未知算子的提案。 */
it('阻止影响原观察节点和引入未知算子的提案', () => {
  const proposed = proposalGraph(base, {
    nodes: [
      { id: 'unknown', operator: 'not-in-catalog', alias: '', config: {} },
    ],
    edges: [],
  })
  expect(proposalProblems(proposed, operators)).toEqual([
    '算子库没有 not-in-catalog',
    '这份建议会破坏已有观察节点，请保留其来源算子。',
  ])
})

/** 验证存在环路的具名端口连线会被问题校验阻断。 */
it('有环的具名端口连线被阻止', () => {
  const other: ModelingGraphNode = { ...node, id: 'other' }
  expect(
    proposalProblems(
      {
        ...base,
        nodes: [node, other],
        edges: [
          {
            id: 'first',
            from_node: node.id,
            from_port: 'frame',
            to_node: other.id,
            to_port: 'data',
          },
          {
            id: 'loop',
            from_node: other.id,
            from_port: 'frame',
            to_node: node.id,
            to_port: 'data',
          },
        ],
      },
      operators,
    ),
  ).toEqual(['other → current：这样连会绕成一个环'])
})
