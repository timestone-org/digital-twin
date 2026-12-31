/** @fileoverview 工作流运行对比测试，覆盖同口径指标判定、样本指纹校验与不可比原因说明。 */
import type { ModelingGraph, ModelingGraphNode } from '@dt/contracts'
import { expect, it } from 'vitest'
import {
  compareWorkflowRuns,
  workflowMetrics,
  type WorkflowMeasuredRun,
} from '@/pages/Modeling/Canvas/scripts/workflowRunComparison'

const COHORT = '1'.repeat(64) // 测试用固定评估样本指纹
const EVALUATOR = 'evaluate' // 默认评估算子 ID
const SCORE = 'metrics.mae' // 默认评估指标键
const CHOICE = JSON.stringify([EVALUATOR, SCORE]) // 默认指标选择器标识

/**
 * 构造测试用工作流图节点。
 * @param id 节点 ID
 * @param operator 算子编码
 * @param config 节点参数配置
 */
function node(
  id: string,
  operator: string,
  config: Record<string, unknown> = {},
): ModelingGraphNode {
  return { id, operator, alias: '', config, position: { left: 0, top: 0 } }
}

// 测试用基础建模有向图
const GRAPH: ModelingGraph = {
  format_version: '1.0',
  nodes: [
    node('source', 'ledger_source', {
      table_code: 'electricity',
      since: '2026-10-01',
    }),
    node('split', 'split_dataset', { target_column: 'power', test_ratio: 0.2 }),
    node('model', 'linear_regression', { use_intercept: true }),
    node(EVALUATOR, 'regression_metrics'),
  ],
  edges: [
    {
      id: 's',
      from_node: 'source',
      from_port: 'frame',
      to_node: 'split',
      to_port: 'frame',
    },
    {
      id: 't',
      from_node: 'split',
      from_port: 'train',
      to_node: 'model',
      to_port: 'train',
    },
    {
      id: 'v',
      from_node: 'split',
      from_port: 'test',
      to_node: 'model',
      to_port: 'test',
    },
    {
      id: 'p',
      from_node: 'model',
      from_port: 'scored',
      to_node: EVALUATOR,
      to_port: 'scored',
    },
  ],
}

/** 构造带指标证据的运行记录时的可选覆盖项。 */
interface RunOptions {
  graph?: ModelingGraph
  key?: string | null
  rows?: number
  isSourceTruncated?: boolean
  isMetricsTruncated?: boolean
  metrics?: Record<string, number>
}

/**
 * 构造包含运行记录与评估证据的测试对比样本。
 * @param id 运行记录 ID
 * @param value 默认指标数值
 * @param options 图结构与证据覆盖项
 */
function measured(
  id: string,
  value: number,
  options: RunOptions = {},
): WorkflowMeasuredRun {
  const graph = options.graph ?? GRAPH
  const run: WorkflowMeasuredRun['run'] = {
    id,
    pipeline_id: 'p1',
    status: 'succeeded',
    trigger: 'manual',
    started_at: null,
    finished_at: null,
    duration_ms: 5,
    row_count: 1000,
    is_source_truncated: options.isSourceTruncated ?? false,
    is_keeping_frames: false,
    error_text: null,
    created_by_name: null,
    created_at: '2026-12-03T00:00:00Z',
    graph,
    nodes: [],
  }
  const steps = graph.nodes
    .filter(({ operator }) => operator.endsWith('_metrics'))
    .map((entry) => ({
      node_id: entry.id,
      operator: entry.operator,
      alias: entry.alias,
      status: 'succeeded',
      is_metrics_truncated: options.isMetricsTruncated ?? false,
      evaluation_sample_key: options.key === undefined ? COHORT : options.key,
      metrics: options.metrics ?? {
        [SCORE]: value,
        'report.test_rows': options.rows ?? 200,
      },
    }))
  return {
    run,
    evidence: {
      run_id: id,
      pipeline_id: run.pipeline_id,
      status: run.status,
      row_count: run.row_count,
      is_source_truncated: run.is_source_truncated,
      steps,
    },
  }
}

/**
 * 生成合并指定节点配置后的新建模图副本。
 * @param id 目标节点 ID
 * @param config 要合并的参数配置
 */
function replaceConfig(
  id: string,
  config: Record<string, unknown>,
): ModelingGraph {
  return {
    ...GRAPH,
    nodes: GRAPH.nodes.map((entry) =>
      entry.id === id
        ? { ...entry, config: { ...entry.config, ...config } }
        : entry,
    ),
  }
}

/** 验证同一评估样本上按越低越优的 MAE 正确判定改善、退步与持平。 */
it.each([
  [1, 'improved', 'better'],
  [3, 'regressed', 'worse'],
  [2, 'unchanged', 'equal'],
])('同一批样本上按越低越好的 MAE 判定 %s', (value, status, trend) => {
  const baseline = measured('base', 2)
  const candidate = measured('next', value, {
    graph: replaceConfig('model', { use_intercept: false }),
  })
  expect(compareWorkflowRuns(baseline, candidate, CHOICE)).toMatchObject({
    status,
    trend,
    baselineValue: 2,
    candidateValue: value,
    metric: { direction: 'lower' },
  })
})

/** 验证分类准确率按越高越优判定且零值仍作为有效指标参与对比。 */
it('分类准确率的较高值才是改善，0 仍是有效值', () => {
  const graph = {
    ...GRAPH,
    nodes: GRAPH.nodes.map((entry) =>
      entry.id === EVALUATOR
        ? { ...entry, operator: 'classification_metrics' }
        : entry,
    ),
  }
  const before = measured('base', 0, {
    graph,
    metrics: { 'metrics.accuracy': 0 },
  })
  const after = measured('next', 0, {
    graph,
    metrics: { 'metrics.accuracy': 0.7 },
  })
  expect(
    compareWorkflowRuns(
      before,
      after,
      JSON.stringify([EVALUATOR, 'metrics.accuracy']),
    ),
  ).toMatchObject({
    status: 'improved',
    baselineValue: 0,
    candidateValue: 0.7,
    metric: { direction: 'higher' },
  })
})

/** 验证仅行数相同只能作为参考且评估样本指纹不一致时判为不可比。 */
it('相同的行数只允许数值参考，评估样本指纹不同则不可比', () => {
  const baseline = measured('base', 2)
  const unknown = compareWorkflowRuns(
    baseline,
    measured('old', 1, { key: null }),
    CHOICE,
  )
  expect(unknown).toMatchObject({
    status: 'reference',
    baselineValue: 2,
    candidateValue: 1,
  })
  expect(unknown.message).toContain('仅供参考')
  const different = compareWorkflowRuns(
    baseline,
    measured('new', 1, { key: '2'.repeat(64) }),
    CHOICE,
  )
  expect(different).toMatchObject({ status: 'unavailable', trend: null })
  expect(different.message).toContain('评估样本')
})

/** 验证取数范围、切分配置、样本行数、截断标记或指标缺失时返回对应不可比原因。 */
it.each([
  [{ graph: replaceConfig('source', { since: '2026-10-02' }) }, '取数范围不同'],
  [
    { graph: replaceConfig('split', { test_ratio: 0.3 }) },
    '切分或目标配置不同',
  ],
  [{ rows: 100 }, '参与评估的行数不同'],
  [{ isSourceTruncated: true }, '取数有截断'],
  [{ isMetricsTruncated: true }, '评估指标有截断'],
  [{ metrics: { 'metrics.rmse': 1 } }, '缺少唯一匹配'],
])('证据口径变化时只记录原因 %s', (options, reason) => {
  const result = compareWorkflowRuns(
    measured('base', 2),
    measured('next', 1, options),
    CHOICE,
  )
  expect(result.status).toBe('unavailable')
  expect(result.message).toContain(reason)
})

/** 验证指标按算子 ID 绑定并在存在多个同名评估算子时拒绝猜测配对。 */
it('指标绑定算子 ID，候选有多个同名评估时不猜配对', () => {
  const many: ModelingGraph = {
    ...GRAPH,
    nodes: [
      ...GRAPH.nodes.filter(({ id }) => id !== EVALUATOR),
      node('eval-a', 'regression_metrics'),
      node('eval-b', 'regression_metrics'),
    ],
  }
  const candidate = measured('next', 1, { graph: many })
  expect(
    workflowMetrics(candidate.run, candidate.evidence).map(({ id }) => id),
  ).toEqual([
    JSON.stringify(['eval-a', SCORE]),
    JSON.stringify(['eval-b', SCORE]),
  ])
  expect(
    compareWorkflowRuns(measured('base', 2), candidate, CHOICE).status,
  ).toBe('unavailable')
})

/** 验证拒绝跨工作流比较并忽略未成功完成运行的指标列表。 */
it('不混用其他工作流或未完成运行的结果', () => {
  const baseline = measured('base', 2)
  const other = measured('next', 1)
  other.run.pipeline_id = 'p2'
  other.evidence.pipeline_id = 'p2'
  expect(compareWorkflowRuns(baseline, other, CHOICE).status).toBe(
    'unavailable',
  )
  baseline.evidence.status = 'failed'
  expect(workflowMetrics(baseline.run, baseline.evidence)).toEqual([])
})
