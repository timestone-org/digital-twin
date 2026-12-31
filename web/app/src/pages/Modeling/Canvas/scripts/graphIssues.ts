/** @fileoverview 图校验问题的展示转换模块，将校验问题映射为可定位到节点的视图条目。 */
import type {
  ModelingGraph,
  ModelingGraphIssue,
  ModelingOperator,
} from '@dt/contracts'

/** 单条校验问题的展示模型。 */
export interface IssueView {
  /** 列表渲染稳定键。 */
  key: string
  /** 关联节点标识；整图级问题为空串。 */
  nodeId: string
  /** 关联节点显示名称；整图级问题为空串。 */
  where: string
  message: string
}

/**
 * 获取指定节点的界面显示名称。
 * @param graph 当前建模图
 * @param operators 算子元数据映射
 * @param nodeId 目标节点标识
 */
function titleOf(
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
  nodeId: string,
): string {
  const node = graph.nodes.find((item) => item.id === nodeId)
  if (node === undefined) return ''
  return node.alias || operators.get(node.operator)?.name || node.operator
}

/**
 * 将后端图校验问题列表转换为界面展示条目。
 * @param issues 图校验问题列表
 * @param graph 当前建模图
 * @param operators 算子元数据映射
 */
export function issueViewsOf(
  issues: readonly ModelingGraphIssue[],
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
): IssueView[] {
  const seen = new Map<string, number>()
  return issues.map((issue) => {
    const base = `${issue.node_id}|${issue.edge_id}|${issue.message}`
    const times = (seen.get(base) ?? 0) + 1
    seen.set(base, times)
    return {
      key: `${base}#${times}`,
      nodeId: issue.node_id,
      where:
        issue.node_id === '' ? '' : titleOf(graph, operators, issue.node_id),
      message: issue.message,
    }
  })
}
