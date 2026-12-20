/** @fileoverview 用同房机组的观测特征和时间留出集训练空调时长模型。 */
import type { ModelingGraph } from '@dt/contracts'
import { chain, edge, node, type PipelineTemplate } from './templateGraph'

/**
 * 在评估节点前插入实测已达标归零后处理节点。
 * @param graph 待补充后处理的工作流图
 */
function addCompliancePostprocess(graph: ModelingGraph): void {
  const at = graph.nodes.length - 1
  graph.nodes = [
    ...graph.nodes.filter((item) => item.id !== 'v'),
    node('z', 'hvac_compliance_zero', at),
    node('v', 'regression_metrics', at + 1),
  ]
  graph.edges = [
    ...graph.edges.filter((item) => item.id !== 'ev'),
    edge('ez', 'm', 'scored', 'z', 'scored'),
    edge('facts', 's', 'frame', 'z', 'facts'),
    edge('ev', 'z', 'scored', 'v', 'scored'),
  ]
}

/**
 * 构造房间空调开机达标或关机失标时长训练工作流图。
 * @param target 目标时长字段名
 */
function roomDuration(
  target: 'duration_minutes' | 'loss_minutes',
): ModelingGraph {
  const loss = target === 'loss_minutes'
  const graph = chain(
    [
      ['s', loss ? 'hvac_shutdown_source' : 'hvac_startup_events'],
      ...(loss ? [] : [['events', 'hvac_startup_filter'] as const]),
      ['f', 'fill_missing'],
      ['n', 'fill_missing'],
      ...(loss ? [] : [['k', 'select_feature'] as const]),
      ['p', 'split_dataset'],
    ],
    'regression_model',
    'regression_metrics',
  )
  if (!loss) addCompliancePostprocess(graph)
  const settings: Record<
    string,
    { config: Record<string, unknown>; alias?: string }
  > = {
    s: {
      config: {
        ...(loss ? { feature_set: 'room', target } : {}),
      },
    },
    events: { alias: '开机训练样本筛选', config: {} },
    f: {
      alias: '按训练段中位数填缺失',
      config: { strategy: 'median', on_all_null: 'skip' },
    },
    n: {
      alias: '训练段整列缺失时固定为零',
      config: { strategy: 'constant', value: 0 },
    },
    k: {
      alias: '按训练段相关性保留最多 256 个特征',
      config: { method: 'correlation', top_k: 256 },
    },
    p: {
      config: { target_column: target, method: 'time_order', min_test_rows: 3 },
    },
    m: { config: { algorithm: loss ? 'ridge' : 'random_forest' } },
  }
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...node, ...settings[node.id] })),
  }
}

// 空调时长建模工作流模板列表
export const HVAC_TEMPLATES: readonly PipelineTemplate[] = [
  {
    key: 'hvac_startup',
    label: '空调开机到达标',
    hint: '选择已抽取开机事件的房间，读取完整批次，训练标签、机组组合与行数由后续筛选节点决定。读取开机前原始测点及室内外温湿度的 5、15、30 分钟统计。实测已达标时将预测归零，再按时间留出评估。',
    build: () => roomDuration('duration_minutes'),
  },
  {
    key: 'hvac_shutdown_loss',
    label: '空调关机到首次失标',
    hint: '选择已绑定分钟数据的房间。全房停机后，连续实测到温湿度首次越界才形成标签。使用停机前读数和运行组合训练，并按时间留出最近样本评估。',
    build: () => roomDuration('loss_minutes'),
  },
]
