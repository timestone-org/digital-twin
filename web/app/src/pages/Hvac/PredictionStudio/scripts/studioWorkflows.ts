/** @fileoverview 从空调模板创建房间工作流，并按观测源房间查找工作流。 */
import type { ModelingPipelineSummary, Room } from '@dt/contracts'
import { createModelingPipeline, listModelingPipelines } from '@/api/modeling'
import { HVAC_TEMPLATES } from '@/pages/Modeling/Pipelines/scripts/hvacTemplates'

// 房间预测支持的目标选项
export const PREDICTION_TARGETS = [
  {
    value: 'hvac_startup',
    label: '开机达标',
    hint: '从开机到温湿度进入达标范围',
  },
  {
    value: 'hvac_shutdown_loss',
    label: '关机失标',
    hint: '从全房停机到首次观测到越界',
  },
] as const
/** 房间预测目标取值联合类型。 */
export type PredictionTarget = (typeof PREDICTION_TARGETS)[number]['value']

/**
 * 生成房间维度工作流编码前缀。
 * @param roomId 房间标识
 */
function roomPrefix(roomId: string): string {
  return `hvac.${roomId.replaceAll('-', '')}.`
}

/**
 * 查询指定房间关联的全部建模工作流摘要。
 * @param roomId 房间标识
 * @param signal 取消请求信号
 */
export async function listStudioWorkflows(
  roomId: string,
  signal: AbortSignal,
): Promise<ModelingPipelineSummary[]> {
  const rows: ModelingPipelineSummary[] = []
  for (let page = 1; ; page += 1) {
    const result = await listModelingPipelines(
      { page, size: 50, hvacRoomId: roomId },
      signal,
    )
    rows.push(...result.items)
    if (!result.items.length || result.page * result.size >= result.total)
      return rows
  }
}

/** 创建房间预测工作流所需的输入参数。 */
interface WorkflowInput {
  room: Room
  target: PredictionTarget
  name: string
  nonce: string
  batchId: string
}

/**
 * 生成工作流观测源节点的配置参数。
 * @param input 工作流创建输入
 */
function sourceSettings(input: WorkflowInput): Record<string, unknown> {
  if (input.target === 'hvac_shutdown_loss')
    return { room_id: input.room.id, lookback_days: 42 }
  return {
    room_id: input.room.id,
    ...(input.batchId ? { precomputed_batch_id: input.batchId } : {}),
  }
}
/**
 * 基于默认空调预测模板创建房间工作流。
 * @param input 工作流创建输入
 */
export async function createStudioWorkflow(input: WorkflowInput) {
  const template = HVAC_TEMPLATES.find((item) => item.key === input.target)
  if (!template) throw new Error('找不到这份预测模板，请刷新页面后重试。')
  const graph = template.build()
  for (const node of graph.nodes) {
    if (node.id === 's')
      node.config = { ...node.config, ...sourceSettings(input) }
  }
  return createModelingPipeline({
    name: input.name,
    code:
      roomPrefix(input.room.id) + input.nonce.replaceAll('-', '').slice(0, 24),
    graph,
  })
}
