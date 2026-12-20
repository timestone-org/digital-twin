/** @fileoverview 正常工况异常检测模板，不需要监督目标或故障标签。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingGraphNode,
} from '@dt/contracts'
import { bdmSourceConfig } from './templateGraph'

/**
 * 构造横向排列的算子节点配置。
 * @param id 节点标识
 * @param operator 算子编码
 * @param alias 节点显示名称
 * @param at 横向排列序号
 * @param config 算子参数配置
 */
function node(
  id: string,
  operator: string,
  alias: string,
  at: number,
  config: Record<string, unknown>,
): ModelingGraphNode {
  return {
    id,
    operator,
    alias,
    config,
    position: { left: 80 + at * 240, top: 180 },
  }
}

/**
 * 构造两个算子节点间的端口连线。
 * @param from 起点节点标识
 * @param to 终点节点标识
 * @param fromPort 起点输出端口名称
 * @param toPort 终点输入端口名称
 */
function edge(
  from: string,
  to: string,
  fromPort = 'frame',
  toPort = 'frame',
): ModelingGraphEdge {
  return {
    id: `${from}_${fromPort}_${to}_${toPort}`,
    from_node: from,
    from_port: fromPort,
    to_node: to,
    to_port: toPort,
  }
}

/** 构建设备正常工况异常检测工作流图。 */
export function deviceAnomalyGraph(): ModelingGraph {
  return {
    format_version: '1.0',
    nodes: [
      node('s', 'bdm_source', '选择正常工况能管历史', 0, bdmSourceConfig()),
      node('c', 'select_columns', '选择设备数值指标', 1, {
        columns: ['电流', '频率', '温度'],
      }),
      node('d', 'drop_missing', '剔除缺失样本，保留真实零值', 2, {
        axis: 'row',
        how: 'any',
      }),
      node('p', 'split_samples', '无目标列：按时间留出测试段', 3, {
        method: 'time_order',
        test_ratio: 0.2,
        min_test_rows: 20,
      }),
      node('m', 'anomaly_distance', '学习正常工况并校准异常阈值', 4, {
        quantile: 0.99,
        shrinkage: 0.05,
        scale_floor: 0.01,
      }),
    ],
    edges: [
      edge('s', 'c'),
      edge('c', 'd'),
      edge('d', 'p'),
      edge('p', 'm', 'train', 'train'),
      edge('p', 'm', 'test', 'test'),
    ],
  }
}
