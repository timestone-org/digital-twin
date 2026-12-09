/** @fileoverview 用同房机组的观测特征和时间留出集训练空调时长模型。 */
import type { ModelingGraph } from '@dt/contracts'
import { chain, edge, node, type PipelineTemplate } from './templateGraph'

function roomDuration(
  target: 'duration_minutes' | 'loss_minutes',
): ModelingGraph {
  const loss = target === 'loss_minutes'
  const graph = chain(
    [
      ['s', loss ? 'hvac_shutdown_source' : 'hvac_startup_source'],
      ['f', 'fill_missing'],
      ['n', 'fill_missing'],
      ['p', 'split_dataset'],
    ],
    'regression_model',
    'regression_metrics',
  )
  const settings: Record<
    string,
    { config: Record<string, unknown>; alias?: string }
  > = {
    s: { config: { feature_set: 'room', ...(loss ? { target } : {}) } },
    f: {
      alias: '按训练段中位数填缺失',
      config: { strategy: 'median', on_all_null: 'skip' },
    },
    n: {
      alias: '训练段整列缺失时固定为零',
      config: { strategy: 'constant', value: 0 },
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

export const HVAC_TEMPLATES: readonly PipelineTemplate[] = [
  {
    key: 'hvac_startup_default',
    label: '空调开机到达标（默认模型）',
    hint: '按房间完整开机观测训练原两段式模型。保留即时达标判定、组合专属模型、时间衰减与前向折外评估。',
    build: () => ({
      format_version: '1.0',
      nodes: [
        node('s', 'hvac_startup_source', 0, {
          is_native_training: true,
          row_limit: 20000,
        }),
        node('m', 'hvac_startup_model', 1),
        node('v', 'regression_metrics', 2),
      ],
      edges: [
        edge('et', 's', 'frame', 'm', 'train'),
        edge('ev', 'm', 'scored', 'v', 'scored'),
      ],
    }),
  },
  {
    key: 'hvac_startup',
    label: '空调开机到达标',
    hint: '选择已抽取开机事件的房间，可限定单台机组或运行组合。使用开机时房间温湿度和各台运行位预测达标分钟数，按时间留出最近样本评估回归误差。',
    build: () => roomDuration('duration_minutes'),
  },
  {
    key: 'hvac_shutdown_loss',
    label: '空调关机到首次失标',
    hint: '选择已绑定分钟数据的房间。全房停机后，连续实测到温湿度首次越界才形成标签。使用停机前读数和运行组合训练，并按时间留出最近样本评估。',
    build: () => roomDuration('loss_minutes'),
  },
]
