/** @fileoverview 空调工作台的默认图、作用域与冻结版本参数契约。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createModelingPipeline, listModelingPipelines } from '@/api/modeling'
import {
  createStudioWorkflow,
  listStudioWorkflows,
} from '@/pages/Hvac/PredictionStudio/scripts/studioWorkflows'
import { frozenPrediction } from '@/pages/Hvac/PredictionStudio/scripts/frozenPrediction'
import { model, STAMP } from '@/testing/modelFixtures'

vi.mock('@/api/modeling', () => ({
  createModelingPipeline: vi.fn(),
  listModelingPipelines: vi.fn(),
}))
const config = model({ half_life_days: 65 })
const room = {
  ...config.room,
  workshop: config.workshop,
  ac_unit_count: 2,
  created_at: STAMP,
  updated_at: STAMP,
}
const draft = {
  room,
  nonce: 'beef',
  name: '房间工作流',
  reference: config,
  batchId: 'history',
}
const summary = {
  id: 'wf',
  name: draft.name,
  code: 'hvac.r1.beef',
  description: null,
  created_by_name: null,
  created_at: STAMP,
  updated_at: STAMP,
  source_table_codes: [],
  node_count: 3,
}
function submittedGraph() {
  const graph = vi.mocked(createModelingPipeline).mock.lastCall?.[0].graph
  if (!graph) throw new Error('expected create payload')
  return graph
}
beforeEach(() => vi.clearAllMocks())
describe('房间默认工作流', () => {
  it('从开机配置复用组合、时间权重和同一观测批次', async () => {
    await createStudioWorkflow({ ...draft, target: 'hvac_startup_default' })
    const graph = submittedGraph()
    expect(graph.nodes.find((item) => item.id === 's')?.config).toMatchObject({
      room_id: room.id,
      is_native_training: true,
      precomputed_batch_id: 'history',
    })
    expect(frozenPrediction(graph, room.id)).toEqual({
      startup: true,
      sets: config.serving_sets,
      halfLife: 65,
    })
    expect(() => frozenPrediction(graph, 'another')).toThrow('当前房间')
  })
  it('关机工作流只使用可观察的首次失标目标且不继承开机配置', async () => {
    await createStudioWorkflow({ ...draft, target: 'hvac_shutdown_loss' })
    const graph = submittedGraph()
    const source = graph.nodes.find((item) => item.id === 's')
    expect(source?.config).toMatchObject({
      room_id: room.id,
      target: 'loss_minutes',
      lookback_days: 42,
    })
    expect(source?.config).not.toHaveProperty('precomputed_batch_id')
    expect(frozenPrediction(graph, room.id)).toMatchObject({
      startup: false,
      sets: [],
    })
    if (!source) throw new Error('expected source')
    source.config['target'] = 'hold_minutes'
    expect(() => frozenPrediction(graph, room.id)).toThrow('首次失标')
  })
  it('每次创建独立图，默认参数不会继承上次的批次或组合', async () => {
    await createStudioWorkflow({ ...draft, target: 'hvac_startup_default' })
    await createStudioWorkflow({
      ...draft,
      target: 'hvac_startup_default',
      reference: undefined,
      batchId: '',
    })
    expect(frozenPrediction(submittedGraph(), room.id)).toEqual({
      startup: true,
      sets: [],
      halfLife: 180,
    })
    expect(submittedGraph().nodes[0]?.config).not.toHaveProperty(
      'precomputed_batch_id',
    )
  })
  it('按图中观测源房间翻页读取工作流，包括导入或改过房间的工作流', async () => {
    vi.mocked(listModelingPipelines)
      .mockResolvedValueOnce({ items: [summary], total: 2, page: 1, size: 1 })
      .mockResolvedValueOnce({
        items: [{ ...summary, code: 'other' }],
        total: 2,
        page: 2,
        size: 1,
      })
    expect(
      await listStudioWorkflows(room.id, new AbortController().signal),
    ).toEqual([summary, { ...summary, code: 'other' }])
    expect(
      vi
        .mocked(listModelingPipelines)
        .mock.calls.map(([query]) => query?.hvacRoomId),
    ).toEqual([room.id, room.id])
  })
})
