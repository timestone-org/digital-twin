/** @fileoverview 验证问题清单的展示落点与运行进度文案口径。 */
import type {
  ModelingGraph,
  ModelingOperator,
  ModelingRun,
} from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { issueViewsOf } from '@/pages/Modeling/Canvas/scripts/graphIssues'
import { progressOf } from '@/pages/Modeling/Canvas/scripts/runProgress'

// 问题清单测试用图夹具
const GRAPH: ModelingGraph = {
  format_version: '1',
  nodes: [
    {
      id: 'n1',
      operator: 'ledger_source',
      alias: '',
      position: { left: 0, top: 0 },
      config: {},
    },
    {
      id: 'n2',
      operator: 'ledger_source',
      alias: '起个名',
      position: { left: 0, top: 0 },
      config: {},
    },
  ],
  edges: [],
}

// 问题清单测试用算子映射夹具
const OPERATORS = new Map<string, ModelingOperator>([
  [
    'ledger_source',
    {
      code: 'ledger_source',
      name: '台账取数',
      description: '',
      category: 'source',
      spec_version: '1',
      icon: 'table',
      inputs: [],
      outputs: [],
      config_schema: {},
      fit_required: false,
      serving_enabled: false,
      serving_window_required: false,
      serving_channel: '',
    },
  ],
])

/**
 * 构造校验问题测试项。
 * @param over 覆盖默认字段的问题属性
 */
function issue(over: Partial<{ message: string; node_id: string }> = {}) {
  return { message: '这一步有问题', node_id: '', edge_id: '', ...over }
}

/** 验证问题清单的节点落点名称与标识生成。 */
describe('问题清单落在哪张卡片上', () => {
  /** 验证节点问题优先展示别名，未命名时展示算子名。 */
  it('点名的是卡片的显示名，没起名就用算子名', () => {
    const views = issueViewsOf(
      [issue({ node_id: 'n1' }), issue({ node_id: 'n2' })],
      GRAPH,
      OPERATORS,
    )

    expect(views.map((item) => item.where)).toEqual(['台账取数', '起个名'])
  })

  /** 验证整图级问题返回空落点名称。 */
  it('整图级问题没有落点，不给一个点不动的卡片名', () => {
    expect(issueViewsOf([issue()], GRAPH, OPERATORS)[0]?.where).toBe('')
  })

  /** 验证指向不存在节点的问题返回空落点名称。 */
  it('已经不在图里的节点不硬凑一个名字', () => {
    const views = issueViewsOf([issue({ node_id: 'gone' })], GRAPH, OPERATORS)

    expect(views[0]?.where).toBe('')
  })

  /** 验证同一节点上内容相同的多条问题生成互异标识。 */
  it('同一张卡片上的两条同样的问题，key 仍然各不相同', () => {
    const views = issueViewsOf(
      [issue({ node_id: 'n1' }), issue({ node_id: 'n1' })],
      GRAPH,
      OPERATORS,
    )

    expect(views[0]?.key).not.toBe(views[1]?.key)
  })
})

/**
 * 构造运行记录测试项。
 * @param over 覆盖默认字段的运行记录属性
 */
function run(over: Partial<ModelingRun>): ModelingRun {
  return {
    id: 'r1',
    pipeline_id: 'p1',
    status: 'running',
    trigger: 'manual',
    graph: GRAPH,
    row_count: null,
    is_source_truncated: false,
    is_keeping_frames: false,
    error_text: null,
    duration_ms: null,
    created_by_name: null,
    created_at: '2026-01-01T00:00:00.000Z',
    started_at: null,
    finished_at: null,
    nodes: [],
    ...over,
  }
}

/** 验证顶栏运行进度文案的生成规则。 */
describe('顶栏的运行进度', () => {
  /** 验证非运行状态或空记录返回空进度文案。 */
  it('不在跑时不占位', () => {
    expect(progressOf(null, new Date())).toBe('')
    expect(progressOf(run({ status: 'succeeded' }), new Date())).toBe('')
  })

  /** 验证缺少开始时间时仅展示当前节点序号而不展示耗时。 */
  it('还没开跑时只报第几个节点，不报一个假的耗时', () => {
    const nodes = [
      {
        node_id: 'n1',
        operator: 'ledger_source',
        alias: null,
        ordinal: 0,
        status: 'succeeded' as const,
        duration_ms: 10,
        has_preview: true,
        error_text: null,
      },
      {
        node_id: 'n2',
        operator: 'ledger_source',
        alias: null,
        ordinal: 1,
        status: 'running' as const,
        duration_ms: null,
        has_preview: false,
        error_text: null,
      },
    ]

    expect(progressOf(run({ nodes }), new Date())).toBe('第 2/2 个节点')
  })
})
