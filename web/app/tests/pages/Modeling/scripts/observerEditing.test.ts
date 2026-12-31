/** @fileoverview 验证观察卡编辑、反向布线、显示状态与过期校验行为。 */
import type {
  ModelingGraph,
  ModelingGraphCheck,
  ModelingNodeRun,
  ModelingObservation,
  ModelingObservationOutput,
  ModelingOperator,
} from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import * as modeling from '@/api/modeling'
import { defineComponent, h } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import {
  clipOf,
  readClip,
  writeClip,
} from '@/pages/Modeling/Canvas/scripts/clipboard'
import {
  observerStatus,
  observerSource,
} from '@/pages/Modeling/Canvas/scripts/observerCanvasState'
import type { ObserverCanvasState } from '@/pages/Modeling/Canvas/scripts/observerCanvasState'
import {
  computationShape,
  timeColumns,
  observerPosition,
} from '@/pages/Modeling/Canvas/scripts/observerInputs'
import { observerWire } from '@/pages/Modeling/Canvas/scripts/observerWire'
import { observationSources } from '@/pages/Modeling/Canvas/scripts/observerCatalog'
import { EMPTY_RUNTIME } from '@/pages/Modeling/Canvas/scripts/nodeState'
import { useCanvasPlacement } from '@/pages/Modeling/Canvas/scripts/useCanvasPlacement'
import { useNodeAnchors } from '@/pages/Modeling/Canvas/scripts/useNodeAnchors'
import { useCanvasPage } from '@/pages/Modeling/Canvas/scripts/useCanvasPage'
import { useCanvasObservers } from '@/pages/Modeling/Canvas/scripts/useCanvasObservers'
import { useModelingGraph } from '@/pages/Modeling/Canvas/scripts/useModelingGraph'

// 示例源台账节点
const source = {
  id: 's',
  operator: 'ledger_source',
  alias: '源台账',
  config: {},
  position: { left: 20, top: 50 },
}
// 示例数据集切分节点
const split = {
  id: 'p',
  operator: 'split_dataset',
  alias: '',
  config: { target_column: 'y', test_ratio: 0.2 },
  position: { left: 420, top: 350 },
}
// 示例节点连线
const link = {
  id: 'sp',
  from_node: 's',
  from_port: 'frame',
  to_node: 'p',
  to_port: 'frame',
}
// 示例观察卡配置
const item: ModelingObservation = {
  id: 'chart',
  kind: 'missing_rate',
  source_node: 'p',
  source_port: 'test',
  columns: [],
  position: { left: 100, top: 600 },
}
/**
 * 构造包含观察卡的示例建模图。
 * @param obs 观察卡列表
 */
function graph(obs: ModelingObservation[] = [item]): ModelingGraph {
  return structuredClone({
    format_version: '1.1',
    nodes: [source, split],
    edges: [link],
    observations: obs,
  })
}
// 示例图校验结果
const checked: ModelingGraphCheck = {
  is_valid: true,
  issues: [],
  known_columns: {},
  observation_kinds: {
    s: { frame: ['missing_rate', 'time_series'] },
    p: { train: ['missing_rate'], test: ['missing_rate'] },
  },
}
// 示例数值输出列元数据
const numeric: ModelingObservationOutput = {
  columns: [
    { key: 'x', dtype: 'number', unit: 'cm' },
    { key: 'tag', dtype: 'string', unit: null },
  ],
  has_time_index: true,
}
/**
 * 构造示例节点运行详情。
 * @param frame 覆盖数据框摘要的字段
 */
function detail(frame: Record<string, unknown>): ModelingNodeRun {
  return {
    node_id: 's',
    operator: 'ledger_source',
    alias: null,
    ordinal: 0,
    status: 'succeeded',
    duration_ms: 10,
    has_preview: true,
    error_text: null,
    preview: {
      frame: { kind: 'frame', shape: { rows: 1, cols: 2 }, ...frame },
    },
    is_preview_truncated: false,
    exported_ports: [],
    report: null,
    fitted: null,
  }
}
const cleanups: Array<() => void> = [] // 待卸载的测试宿主清理回调列表
/**
 * 在测试宿主组件中创建并挂载组合式状态。
 * @param build 构造待测状态的工厂函数
 */
function setup<T>(build: () => T): T {
  const values: T[] = []
  const host = mount(
    defineComponent({
      /** 初始化测试宿主并收集返回值。 */
      setup() {
        values.push(build())
        return () => h('div')
      },
    }),
  )
  cleanups.push(() => host.unmount())
  const value = values[0]
  if (value === undefined) throw new Error('测试宿主未挂载')
  return value
}
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

/** 验证删除源节点及其关联观察卡支持单次撤销与重做。 */
it('删源与所有附图为一次撤销，重做不影响其他来源和边', () => {
  const state = useModelingGraph()
  const other = { ...item, id: 'other', source_node: 's', source_port: 'frame' }
  state.reset(graph([item, other]))
  const saved = state.graph.value
  state.removeSelection(['p'], [])
  expect(state.graph.value.observations).toEqual([other])
  expect(state.graph.value.edges).toEqual([])
  state.undo()
  expect(state.graph.value).toBe(saved)
  state.redo()
  expect(state.nodeIds.value).toEqual(['s', 'other'])
})

/** 验证跨工作流复制粘贴仅包含共同选中的来源与观察卡并重映射标识。 */
it('跨工作流仅复制共同选中的来源和观察，重新映射并撤销一整组', () => {
  const g = graph()
  expect(clipOf(g.nodes, g.edges, ['chart'], g.observations)).toBeNull()
  expect(
    clipOf(g.nodes, g.edges, ['p'], g.observations)?.observations,
  ).toBeUndefined()
  const clip = clipOf(g.nodes, g.edges, ['p', 'chart'], g.observations)
  if (!clip) throw new Error('应有剪贴板内容')
  writeClip(clip)
  const recovered = readClip()
  if (!recovered) throw new Error('应可恢复剪贴板')
  const state = useModelingGraph()
  const ids = state.paste(
    recovered.nodes,
    recovered.edges,
    { left: 12, top: 15 },
    recovered.observations,
  )
  expect(ids).toHaveLength(2)
  const copied = state.graph.value.observations?.[0]
  expect(copied?.source_node).toBe(ids[0])
  expect(copied?.position).toEqual({ left: 112, top: 615 })
  expect(state.graph.value.format_version).toBe('1.1')
  expect(state.graph.value.edges).toEqual([])
  state.undo()
  expect(state.graph.value.format_version).toBe('1.0')
})

/** 验证观察卡达到上限时拒绝新增但保留移动与重连能力。 */
it('32 张达到上限时批量添加原子失败，移动与重连既有卡仍然可用', () => {
  const state = useModelingGraph()
  state.reset(
    graph(Array.from({ length: 32 }, (_, i) => ({ ...item, id: 'obs' + i }))),
  )
  const original = state.graph.value
  expect(state.paste([split], [], { left: 0, top: 0 }, [item])).toEqual([])
  expect(state.setObservation(item)).toBe('')
  expect(state.graph.value).toBe(original)
  expect(state.canUndo.value).toBe(false)
  state.setObservation({ ...item, source_port: 'train' }, 'obs0')
  expect(state.graph.value.observations?.[0]?.source_port).toBe('train')
  state.removeNodes(['obs0'])
  expect(state.graph.value.nodes).toHaveLength(2)
})

/**
 * 构造带有节点与端口标识属性的 DOM 元素。
 * @param id 节点标识
 * @param port 可选端口名称
 * @param side 端口方向
 */
function host(id: string, port?: string, side = 'out'): HTMLElement {
  const outer = document.createElement('div')
  outer.dataset.nodeId = id
  if (port) {
    outer.dataset.portNode = id
    outer.dataset.portName = port
    outer.dataset.portSide = side
  }
  return outer
}
/** 验证观察卡反向连线的端口选择及非法连接错误提示。 */
it('从观察回连到切分卡身须选择端口，错误方向和观察互连给出原因', () => {
  const g = graph()
  const from = { node: 'chart', port: 'observe', side: 'in' } as const
  const output = { node: 'p', port: 'test', side: 'out' } as const
  const sources = observationSources(checked)
  expect(observerWire(g, sources, from, host('p'))).toEqual({
    existing: 'chart',
    node: 'p',
    port: '',
  })
  expect(observerWire(g, sources, from, host('s'))).toEqual({
    existing: 'chart',
    node: 's',
    port: 'frame',
  })
  expect(
    observerWire(g, sources, output, host('chart', 'observe', 'in')),
  ).toEqual({ existing: 'chart', node: 'p', port: 'test' })
  expect(
    observerWire(g, sources, from, host('p', 'frame', 'in')),
  ).toHaveProperty('reason')
  expect(observerWire(g, sources, from, host('chart'))).toHaveProperty('reason')
  expect(observerWire(g, sources, from, host('s', 'unknown'))).toHaveProperty(
    'reason',
  )
  expect(observerWire(g, sources, from, null)).toHaveProperty('reason')
  expect(observerWire(g, sources, output, host('s'))).toBeNull()
})

/** 验证计算图同一性忽略布局与名称但识别配置变更。 */
it('fallback 图同一性忽略顺序和编辑布局，但识别下游切分的真实配置变化', () => {
  const a = graph(),
    b = graph([])
  b.nodes.reverse()
  const p = b.nodes[0]
  if (!p) throw new Error('缺少切分')
  p.config = { test_ratio: 0.2, target_column: 'y' }
  p.alias = '新名称'
  p.position.left = 1000
  expect(computationShape(a)).toBe(computationShape(b))
  p.config['test_ratio'] = 0.5
  expect(computationShape(a)).not.toBe(computationShape(b))
})
/** 验证时序候选列读取当前端口并优先采用显式时间索引状态。 */
it('时序候选读取当前端口；显式无时间索引优先于静态默认', () => {
  const known = timeColumns(numeric, undefined, 'frame')
  expect(known.hasIndex).toBe(true)
  expect(known.columns.map((c) => c.key)).toEqual(['x'])
  const d = detail({
    index_head: null,
    head: [[2]],
    columns: [{ key: 'z', dtype: 'number', unit: 'V' }],
  })
  expect(timeColumns(numeric, d, 'frame').hasIndex).toBe(false)
  expect(timeColumns(numeric, d, 'frame').columns.map((c) => c.key)).toEqual([
    'z',
  ])
  expect(timeColumns(undefined, d, 'other')).toEqual({
    hasIndex: null,
    columns: [],
  })
})

/** 验证拖动、框选、端口锚点与新卡避让位置计算涵盖观察卡。 */
it('拖动、框选和端口锚点的坐标都包含观察卡', () => {
  const g = graph()
  const view = setup(() =>
    useCanvasPlacement(useNodeAnchors(), {
      graph: () => g,
      operators: () => new Map<string, ModelingOperator>(),
      snapping: () => false,
      zoom: () => 1,
    }),
  )
  const origin = view.anchorAt('chart', 'observe', 'in')
  expect(origin).not.toBeNull()
  view.moveBy(['chart', 'p'], { left: 6, top: 10 })
  expect(view.movedTo(['chart', 'missing']).get('chart')).toEqual({
    left: 106,
    top: 610,
  })
  if (!origin) throw new Error('观察锚点缺失')
  expect(view.anchorAt('chart', 'observe', 'in')).toEqual({
    left: origin.left + 6,
    top: origin.top + 10,
  })
  expect(view.inBox({ left: 98, top: 598 }, { left: 120, top: 610 })).toEqual([
    'chart',
  ])
  expect(view.anchorAt('missing', 'observe', 'in')).toBeNull()
  const occupied = [
    { id: 's', left: 0, top: 0, width: 240, height: 100 },
    { id: 'existing', left: 30, top: 130, width: 300, height: 120 },
  ]
  expect(
    observerPosition('s', occupied, { left: 0, top: 0 }).top,
  ).toBeGreaterThan(250)
})

/** 验证观察卡状态文案覆盖失败、跳过、过期与权限等场景。 */
it('卡片分别说明源失败、跳过、预算、过期与权限状态', () => {
  const state: ObserverCanvasState = {
    runLabel: '本次',
    isStale: false,
    pollError: null,
    errors: new Map(),
    check: checked,
  }
  expect(observerStatus(item, EMPTY_RUNTIME, undefined)).toContain('等待训练')
  expect(
    observerStatus(item, EMPTY_RUNTIME, { ...state, isStale: true }),
  ).toContain('重新运行')
  expect(
    observerStatus(item, EMPTY_RUNTIME, { ...state, pollError: '网络' }),
  ).toContain('网络')
  expect(
    observerStatus(
      item,
      { ...EMPTY_RUNTIME, state: 'failed', errorText: '失败原因' },
      state,
    ),
  ).toContain('失败原因')
  expect(
    observerStatus(item, { ...EMPTY_RUNTIME, state: 'skipped' }, state),
  ).toContain('跳过')
  expect(
    observerStatus(item, EMPTY_RUNTIME, {
      ...state,
      errors: new Map([['p', '没有权限']]),
    }),
  ).toContain('没有权限')
  expect(
    observerStatus(item, { ...EMPTY_RUNTIME, state: 'succeeded' }, state),
  ).toContain('没有可读取')
  expect(
    observerStatus(
      item,
      { ...EMPTY_RUNTIME, state: 'succeeded', hasResult: true },
      state,
    ),
  ).toContain('正在读取')
  expect(
    observerSource({ ...item, source_node: 's' }, [source], new Map()),
  ).toBe('源台账')
})

/** 验证重连后丢弃旧校验问题且旧图校验结果不可用于新图。 */
it('重连后丢弃旧观察错误，迟到的旧计算图不能授权新图挂载', () => {
  let readonly = false
  const { page, observers } = setup(() => {
    const page = useCanvasPage()
    return {
      page,
      observers: useCanvasObservers(
        page,
        () => null,
        () => readonly,
      ),
    }
  })
  page.graph.reset(graph())
  const old = page.graph.graph.value
  page.doc.checked.value = {
    graph: old,
    result: {
      ...checked,
      observation_issues: [{ observation_id: 'chart', message: '原来源无效' }],
    },
  }
  page.graph.setObservation({ ...item, source_port: 'train' }, 'chart')
  expect(observers.currentCheck.value?.observation_issues ?? []).toEqual([])
  page.graph.setConfig('p', { test_ratio: 0.4 })
  expect(observers.currentCheck.value).toBeUndefined()
  observers.open('s', 'frame')
  observers.apply('frame', 'missing_rate', [])
  expect(page.graph.graph.value.observations).toHaveLength(1)
  page.doc.checked.value = { graph: page.graph.graph.value, result: checked }
  observers.apply('frame', 'missing_rate', [])
  expect(page.graph.graph.value.observations).toHaveLength(2)
  expect(observers.target.value).toBeNull()
  readonly = true
  observers.open('s', 'frame')
  expect(observers.target.value).toBeNull()
})

/** 验证超出预取缓存后可见观察卡仍按需读取且同源仅请求一次。 */
it('已预取24份后，可见观察仍读取第25个来源，同源两图只读一次', async () => {
  const { page, observers } = setup(() => {
    const page = useCanvasPage()
    return {
      page,
      observers: useCanvasObservers(
        page,
        () => null,
        () => false,
      ),
    }
  })
  const g = graph([item, { ...item, id: 'again' }])
  page.graph.reset(g)
  const finished = detail({ index_head: [1], columns: [], head: [] })
  page.runner.previews.value = new Map(
    Array.from({ length: 24 }, (_, i) => [
      'cached' + i,
      { ...finished, node_id: 'cached' + i },
    ]),
  )
  const read = vi
    .spyOn(modeling, 'getModelingNodeRun')
    .mockResolvedValue({ ...finished, node_id: 'p' })
  page.runner.run.value = {
    id: 'R',
    pipeline_id: 'P',
    status: 'succeeded',
    trigger: 'manual',
    started_at: null,
    finished_at: null,
    duration_ms: 1,
    row_count: 1,
    is_source_truncated: false,
    is_keeping_frames: false,
    error_text: null,
    created_by_name: null,
    created_at: '2026-01-01T00:00:00Z',
    graph: g,
    nodes: [{ ...finished, node_id: 'p' }],
  }
  observers.visibility('chart', true)
  observers.visibility('again', true)
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]?.slice(0, 2)).toEqual(['R', 'p'])
  expect(page.runner.previews.value.has('p')).toBe(true)
  observers.visibility('chart', false)
  observers.visibility('again', false)
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(1)
})

/** 验证从面板选图仅允许绑定校验通过的具名端口并保留落点。 */
it('从左侧选择图型只可绑定当前校验允许的具名端口，保留空白处的落点', () => {
  const { page, observers } = setup(() => {
    const page = useCanvasPage()
    return {
      page,
      observers: useCanvasObservers(
        page,
        () => null,
        () => false,
      ),
    }
  })
  page.graph.reset(graph([]))
  page.doc.checked.value = { graph: page.graph.graph.value, result: checked }
  const at = { left: 200, top: 430 }
  observers.fromPalette('missing_rate', at)
  expect(observers.palette.value?.options).toHaveLength(3)
  expect(observers.target.value?.node).toBe('')
  expect(page.graph.isDirty.value).toBe(false)
  const option = observers.palette.value?.options.find(
    (o) => o.node === 'p' && o.port === 'test',
  )
  if (!option) throw new Error('缺少测试集')
  observers.selectSource(option.value)
  observers.apply('train', 'missing_rate', [])
  observers.apply('test', 'confusion_matrix', [])
  expect(page.graph.graph.value.observations).toEqual([])
  observers.apply('test', 'missing_rate', [])
  expect(page.graph.graph.value.observations).toEqual([
    expect.objectContaining({
      kind: 'missing_rate',
      source_node: 'p',
      source_port: 'test',
      position: at,
    }),
  ])
  page.graph.undo()
  expect(page.graph.graph.value.observations).toEqual([])
})

/** 验证多选步骤或拖放至不兼容端口时保留显式来源选择。 */
it('选中多个步骤或拖到不兼容的具名口时保留显式来源选择', () => {
  const { page, observers } = setup(() => {
    const page = useCanvasPage()
    return {
      page,
      observers: useCanvasObservers(
        page,
        () => null,
        () => false,
      ),
    }
  })
  page.graph.reset(graph([]))
  page.doc.checked.value = { graph: page.graph.graph.value, result: checked }
  page.selection.selectNodes(['s', 'p'])
  observers.fromPalette('missing_rate')
  expect(observers.palette.value?.value).toBe('')
  observers.fromPalette('missing_rate', { left: 50, top: 70 }, 's', 'model')
  expect(observers.palette.value?.hint).toContain('不支持')
  observers.apply('model', 'missing_rate', [])
  expect(page.graph.graph.value.observations).toEqual([])
  observers.fromPalette('missing_rate', { left: 50, top: 70 }, 'p', 'train')
  expect(observers.target.value?.port).toBe('train')
  observers.target.value = null
  expect(page.graph.isDirty.value).toBe(false)
})

/** 验证图校验返回后才预选先前选中的兼容来源端口。 */
it('校验抵达后才预选先前选中的兼容来源', async () => {
  const { page, observers } = setup(() => {
    const page = useCanvasPage()
    return {
      page,
      observers: useCanvasObservers(
        page,
        () => null,
        () => false,
      ),
    }
  })
  page.graph.reset(graph([]))
  page.selection.selectNodes(['s'])
  vi.spyOn(page.doc, 'validate').mockResolvedValue('valid')
  observers.fromPalette('missing_rate')
  expect(observers.palette.value?.options).toEqual([])
  expect(observers.palette.value?.hint).toContain('正在核对')
  page.doc.checked.value = {
    graph: page.graph.graph.value,
    result: { is_valid: true, issues: [], known_columns: {} },
  }
  expect(observers.palette.value?.hint).toContain('未返回可视化端口清单')
  expect(observers.palette.value?.options).toEqual([])
  page.doc.checked.value = { graph: page.graph.graph.value, result: checked }
  await flushPromises()
  expect(observers.target.value).toMatchObject({ node: 's', port: 'frame' })
})
