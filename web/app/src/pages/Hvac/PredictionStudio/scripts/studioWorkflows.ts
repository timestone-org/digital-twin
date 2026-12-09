/** @fileoverview 从空调模板创建房间工作流，并按观测源房间查找工作流。 */
import type { AcModel, ModelingPipelineSummary, Room } from '@dt/contracts'
import { createModelingPipeline, listModelingPipelines } from '@/api/modeling'
import { HVAC_TEMPLATES } from '@/pages/Modeling/Pipelines/scripts/hvacTemplates'

export const PREDICTION_TARGETS = [
  {
    value: 'hvac_startup_default',
    label: '开机达标',
    hint: '从开机到温湿度进入达标范围',
  },
  {
    value: 'hvac_shutdown_loss',
    label: '关机失标',
    hint: '从全房停机到首次观测到越界',
  },
] as const
export type PredictionTarget = (typeof PREDICTION_TARGETS)[number]['value']

function roomPrefix(roomId: string): string {
  return `hvac.${roomId.replaceAll('-', '')}.`
}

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

interface WorkflowInput {
  room: Room
  target: PredictionTarget
  name: string
  nonce: string
  reference: AcModel | undefined
  servingSets?: string[][]
  batchId: string
}

function sourceSettings(input: WorkflowInput): Record<string, unknown> {
  if (input.target === 'hvac_shutdown_loss')
    return { room_id: input.room.id, lookback_days: 42 }
  return {
    room_id: input.room.id,
    ...(input.batchId ? { precomputed_batch_id: input.batchId } : {}),
  }
}
export async function createStudioWorkflow(input: WorkflowInput) {
  const template = HVAC_TEMPLATES.find((item) => item.key === input.target)
  if (!template) throw new Error('找不到这份预测模板，请刷新页面后重试。')
  const graph = template.build()
  for (const node of graph.nodes) {
    if (node.id === 's')
      node.config = { ...node.config, ...sourceSettings(input) }
    if (node.id === 'm' && input.target === 'hvac_startup_default') {
      node.config = {
        ...node.config,
        serving_sets: input.reference?.serving_sets ?? input.servingSets ?? [],
        ...(input.reference
          ? { half_life_days: input.reference.half_life_days }
          : {}),
      }
    }
  }
  return createModelingPipeline({
    name: input.name,
    code:
      roomPrefix(input.room.id) + input.nonce.replaceAll('-', '').slice(0, 24),
    graph,
  })
}
