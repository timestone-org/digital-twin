/** @fileoverview 设计模板的节点、端口连线与监督训练链布局。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingGraphNode,
} from '@dt/contracts'

const STEP_X = 320 // 画布节点横向间距
const ORIGIN = { left: 80, top: 200 } // 画布节点起始坐标

/** 工作流内置模板定义。 */
export interface PipelineTemplate {
  key: string
  label: string
  hint: string
  build: () => ModelingGraph
}

/**
 * 构造能管数据源节点的默认配置。
 * @param since 默认查询起始时间范围
 */
export function bdmSourceConfig(since = '-30d'): Record<string, unknown> {
  return {
    kind: 'point',
    identifiers: [],
    since,
    value_type: 'number',
  }
}

/**
 * 创建按横向序号定位的画布节点。
 * @param id 节点标识
 * @param operator 算子编码
 * @param at 横向排列序号
 * @param config 节点配置对象
 */
export function node(
  id: string,
  operator: string,
  at: number,
  config: Record<string, unknown> = {},
): ModelingGraphNode {
  return {
    id,
    operator,
    alias: '',
    config,
    position: { left: ORIGIN.left + at * STEP_X, top: ORIGIN.top },
  }
}

/**
 * 创建两个节点端口之间的连线。
 * @param id 连线标识
 * @param from 源节点标识
 * @param fromPort 源端口名称
 * @param to 目标节点标识
 * @param toPort 目标端口名称
 */
export function edge(
  id: string,
  from: string,
  fromPort: string,
  to: string,
  toPort: string,
): ModelingGraphEdge {
  return {
    id,
    from_node: from,
    from_port: fromPort,
    to_node: to,
    to_port: toPort,
  }
}

/**
 * 构建“取数 → 预处理 → 切分 → 建模 → 评估”直链工作流图。
 * @param steps 依次连接的前置步骤节点定义
 * @param model 建模算子编码
 * @param evaluator 评估算子编码
 */
export function chain(
  steps: readonly (readonly [string, string])[],
  model: string,
  evaluator: string,
): ModelingGraph {
  const nodes = steps.map(([id, operator], at) =>
    node(id, operator, at, operator === 'bdm_source' ? bdmSourceConfig() : {}),
  )
  const edges = steps
    .slice(1)
    .map(([id], at) =>
      edge(`e${at + 1}`, steps[at]?.[0] ?? '', 'frame', id, 'frame'),
    )
  const split = steps[steps.length - 1]?.[0] ?? ''
  const at = steps.length
  return {
    format_version: '1.0',
    nodes: [...nodes, node('m', model, at), node('v', evaluator, at + 1)],
    edges: [
      ...edges,
      edge('et', split, 'train', 'm', 'train'),
      edge('ee', split, 'test', 'm', 'test'),
      edge('ev', 'm', 'scored', 'v', 'scored'),
    ],
  }
}
