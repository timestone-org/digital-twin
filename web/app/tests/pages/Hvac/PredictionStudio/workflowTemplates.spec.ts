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
/** 获取最近一次创建工作流请求提交的工作流图。 */
function submittedGraph() {
  const graph = vi.mocked(createModelingPipeline).mock.lastCall?.[0].graph
  if (!graph) throw new Error('expected create payload')
  return graph
}
beforeEach(() => vi.clearAllMocks())
/** 房间默认工作流模板与查询契约测试。 */
describe('房间默认工作流', () => {
  /** 验证开机默认工作流复用观测批次并按房间作用域校验。 */
  it('从开机配置复用组合、时间权重和同一观测批次', async () => {
    await createStudioWorkflow({ ...draft, target: 'hvac_startup' })
    const graph = submittedGraph()
    expect(graph.nodes.find((item) => item.id === 's')?.config).toMatchObject({
      room_id: room.id,
      precomputed_batch_id: 'history',
    })
    expect(frozenPrediction(graph, room.id)).toEqual({
      startup: true,
      sets: [],
    })
    expect(
      graph.nodes.some((node) => node.operator === 'hvac_startup_model'),
    ).toBe(false)
    expect(() => frozenPrediction(graph, 'another')).toThrow('当前房间')
  })
  /** 验证关机工作流仅使用首次失标目标并读取已记录关机事件批次。 */
  it('关机工作流只使用可观察的首次失标目标并读取已记录关机事件批次', async () => {
    await createStudioWorkflow({ ...draft, target: 'hvac_shutdown_loss' })
    const graph = submittedGraph()
    const source = graph.nodes.find((item) => item.id === 's')
    expect(source?.config).toMatchObject({
      room_id: room.id,
      target: 'loss_minutes',
      precomputed_batch_id: 'history',
    })
    expect(source?.config).not.toHaveProperty('lookback_days')
    expect(frozenPrediction(graph, room.id)).toMatchObject({
      startup: false,
      sets: [],
    })
    if (!source) throw new Error('expected source')
    source.config['target'] = 'hold_minutes'
    expect(() => frozenPrediction(graph, room.id)).toThrow('首次失标')
  })
  /** 验证每次创建的默认图相互独立且不继承历史参数。 */
  it('每次创建独立图，默认参数不会继承上次的批次或组合', async () => {
    await createStudioWorkflow({ ...draft, target: 'hvac_startup' })
    await createStudioWorkflow({
      ...draft,
      target: 'hvac_startup',
      batchId: '',
    })
    expect(frozenPrediction(submittedGraph(), room.id)).toEqual({
      startup: true,
      sets: [],
    })
    expect(submittedGraph().nodes[0]?.config).not.toHaveProperty(
      'precomputed_batch_id',
    )
  })
  /** 验证列表查询按房间维度翻页读取全部关联工作流。 */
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
