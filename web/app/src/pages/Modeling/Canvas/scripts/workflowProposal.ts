/** @fileoverview 将模型提案合成为画布草稿并检查节点、端口与观察节点。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingOperator,
  WorkflowProposalGraph,
  WorkflowProposalDraft,
} from '@dt/contracts'
import { validateModelingGraph } from '@/api/modeling'
import { workflowChanges } from './workflowChanges'
import type { WorkflowCopilotProposal } from './workflowCopilotView'
import { layoutGraph } from './autoLayout'
import { verdictOf } from './useCanvasWiring'

/** 算子标识到定义的只读映射。 */
type Operators = ReadonlyMap<string, ModelingOperator>
const EXISTING_CARD_GAP = 360 // 新提案节点相对已有画布内容的横向间距

/**
 * 提取用于提交给助手接口的工作流精简图结构。
 * @param graph 当前建模工作流图
 */
export function proposalInput(graph: ModelingGraph): WorkflowProposalGraph {
  return {
    nodes: graph.nodes.map(({ id, operator, alias, config }) => ({
      id,
      operator,
      alias,
      config,
    })),
    edges: graph.edges,
  }
}

/**
 * 将助手提案合入当前画布并保留既有节点位置、为新节点安排布局。
 * @param current 当前建模工作流图
 * @param proposal 助手返回的工作流提案图
 */
export function proposalGraph(
  current: ModelingGraph,
  proposal: WorkflowProposalGraph,
): ModelingGraph {
  const positions = new Map(
    current.nodes.map((node) => [node.id, node.position]),
  )
  const cards = [...current.nodes, ...(current.observations ?? [])]
  const origin = {
    left: Math.max(
      80,
      ...cards.map(({ position }) => position.left + EXISTING_CARD_GAP),
    ),
    top: Math.min(80, ...cards.map(({ position }) => position.top)),
  }
  const graph: ModelingGraph = {
    ...current,
    nodes: proposal.nodes.map((node) => ({ ...node, position: origin })),
    edges: proposal.edges,
  }
  const layout = layoutGraph(graph, new Map(), origin)
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      position: positions.get(node.id) ?? layout.get(node.id) ?? origin,
    })),
  }
}

/**
 * 检查提案图的节点、观察引用与连线合法性并返回问题列表。
 * @param graph 待检查的提案工作流图
 * @param operators 算子定义映射
 */
export function proposalProblems(
  graph: ModelingGraph,
  operators: Operators,
): string[] {
  return [...nodeProblems(graph, operators), ...edgeProblems(graph, operators)]
}

/**
 * 检查提案图中的节点标识重复、算子存在性与观察节点引用完整性。
 * @param graph 待检查的提案工作流图
 * @param operators 算子定义映射
 */
function nodeProblems(graph: ModelingGraph, operators: Operators): string[] {
  const ids = new Set<string>()
  const issues: string[] = []
  for (const node of graph.nodes) {
    if (ids.has(node.id)) issues.push(`节点标识重复：${node.id}`)
    ids.add(node.id)
    if (!operators.has(node.operator))
      issues.push(`算子库没有 ${node.operator}`)
  }
  for (const item of graph.observations ?? []) {
    if (ids.has(item.id) || !ids.has(item.source_node)) {
      issues.push('这份建议会破坏已有观察节点，请保留其来源算子。')
    }
  }
  return issues
}

/**
 * 检查提案图中连线标识唯一性及端口连接合法性。
 * @param graph 待检查的提案工作流图
 * @param operators 算子定义映射
 */
function edgeProblems(graph: ModelingGraph, operators: Operators): string[] {
  const added: ModelingGraphEdge[] = []
  const ids = new Set<string>()
  const issues: string[] = []
  for (const edge of graph.edges) {
    const result = verdictOf(
      { ...graph, edges: added },
      operators,
      { node: edge.from_node, port: edge.from_port, side: 'out' },
      { node: edge.to_node, port: edge.to_port, side: 'in' },
    )
    if (ids.has(edge.id)) issues.push(`连线标识重复：${edge.id}`)
    ids.add(edge.id)
    if (result.ok) added.push(edge)
    else issues.push(`${edge.from_node} → ${edge.to_node}：${result.reason}`)
  }
  return issues
}

/** 关联基线图、候选图、审阅预览与校验状态的提案草稿。 */
export interface CheckedDraft {
  base: ModelingGraph
  next: ModelingGraph
  preview: WorkflowCopilotProposal
  isValidated: boolean
}

/**
 * 返回当前阻止应用提案草稿的原因，允许应用时返回空串。
 * @param input 当前画布图与宿主禁用原因
 * @param draft 待应用的提案草稿
 */
export function proposalBlockReason(
  input: { graph: ModelingGraph; applyBlockReason: string },
  draft: CheckedDraft | null,
): string {
  if (draft === null) return ''
  if (input.applyBlockReason) return input.applyBlockReason
  if (input.graph !== draft.base) return '画布已改变，请基于当前草稿重新生成。'
  if (!draft.preview.changes.length) return '此建议未改变画布内容。'
  if (draft.preview.problems.length) return '请先处理校验问题。'
  return draft.isValidated ? '' : '尚未通过平台校验。'
}

/**
 * 基于当前画布和助手提案构建待审阅、待校验的草稿对象。
 * @param current 当前建模工作流图
 * @param operators 算子定义映射
 * @param proposed 助手返回的提案草稿
 */
export function prepareDraft(
  current: ModelingGraph,
  operators: Operators,
  proposed: WorkflowProposalDraft,
): CheckedDraft {
  const next = proposalGraph(current, proposed)
  return {
    base: current,
    next,
    isValidated: false,
    preview: {
      summary: proposed.summary,
      changes: workflowChanges(current, next, operators),
      checks: proposed.checks,
      problems: proposalProblems(next, operators),
    },
  }
}

/**
 * 调用平台校验接口核验提案草稿并更新其问题列表与通过状态。
 * @param pipelineId 目标流水线标识
 * @param prepared 待校验的提案草稿
 * @param signal 用于中止校验请求的信号
 */
export async function checkProposal(
  pipelineId: string,
  prepared: CheckedDraft,
  signal: AbortSignal,
): Promise<CheckedDraft> {
  const result = await validateModelingGraph(pipelineId, prepared.next, signal)
  const problems = [...result.issues, ...(result.observation_issues ?? [])].map(
    ({ message }) => message,
  )
  return {
    ...prepared,
    isValidated: result.is_valid && !problems.length,
    preview: {
      ...prepared.preview,
      problems:
        !result.is_valid && !problems.length
          ? ['工作流未通过平台校验。']
          : problems,
    },
  }
}
