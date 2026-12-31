/** @fileoverview 结果面板的节点选中、详情透传、端口标签与冻结参数读取测试。 */
import type {
  ModelingGraph,
  ModelingNodeRun,
  ModelingOperator,
} from '@dt/contracts'
import { describe, expect, it } from 'vitest'
import { computed, ref } from 'vue'

import { useResultPanel } from '@/pages/Modeling/Canvas/scripts/useResultPanel'

// 画布上的节点图测试样本
const GRAPH: ModelingGraph = {
  format_version: '1',
  nodes: [
    {
      id: 'n1',
      operator: 'split_dataset',
      alias: '',
      position: { left: 0, top: 0 },
      config: { test_ratio: 0.4 },
    },
  ],
  edges: [],
}

// 与画布参数不同的运行冻结图测试样本
const FROZEN: ModelingGraph = {
  ...GRAPH,
  nodes: GRAPH.nodes.map((one) => ({ ...one, config: { test_ratio: 0.2 } })),
}

// 数据集切分算子定义测试样本
const SPLIT: ModelingOperator = {
  code: 'split_dataset',
  name: '切分',
  description: '',
  category: 'model',
  spec_version: '1',
  icon: 'table',
  inputs: [],
  outputs: [
    {
      name: 'train',
      contract: 'frame',
      label: '训练集',
      is_required: true,
      description: '',
    },
  ],
  config_schema: {},
  fit_required: false,
  serving_enabled: false,
  serving_window_required: false,
  serving_channel: 'json',
}

// 节点运行详情测试样本
const DETAIL: ModelingNodeRun = {
  node_id: 'n1',
  operator: 'split_dataset',
  alias: null,
  ordinal: 1,
  status: 'succeeded',
  duration_ms: 3,
  has_preview: true,
  error_text: null,
  preview: { train: { kind: 'frame' } },
  is_preview_truncated: true,
  exported_ports: ['train'],
  report: { blocks: [] },
  fitted: { coef: {} },
}

/**
 * 创建绑定测试数据的结果面板实例及加载记录列表。
 * @param detail 节点运行详情样本
 * @param runGraph 运行时冻结的工作流图
 * @param errors 按节点 ID 映射的预览错误文本
 */
function panelOf(
  detail: ModelingNodeRun | undefined,
  runGraph: ModelingGraph | null = FROZEN,
  errors: ReadonlyMap<string, string> = new Map(),
) {
  const loaded: string[] = []
  const panel = useResultPanel({
    graph: ref(GRAPH),
    runGraph: () => runGraph,
    operators: computed(() => new Map([['split_dataset', SPLIT]])),
    nodeRunOf: () => detail,
    previewErrorOf: (id) => errors.get(id),
    loadPreview: (id: string) => {
      loaded.push(id)
      return Promise.resolve()
    },
  })
  return { panel, loaded }
}

/** 验证结果面板的节点切换、详情透传、端口标签与错误处理。 */
describe('结果弹窗那一摊', () => {
  /** 验证未打开任何节点时节点 ID 与详情均为空。 */
  it('没开在任何节点上时详情是空的', () => {
    const { panel } = panelOf(DETAIL)

    expect(panel.nodeId.value).toBeNull()
    expect(panel.detail.value).toBeNull()
  })

  /** 验证打开节点时会触发详情加载并同步返回详情。 */
  it('开一个节点会去拉它的详情', async () => {
    const { panel, loaded } = panelOf(DETAIL)

    await panel.open('n1')

    expect(loaded).toEqual(['n1'])
    expect(panel.detail.value).toBe(DETAIL)
  })

  /** 验证面板完整暴露报告、拟合参数、导出端口与截断标记。 */
  it('详情整份交出去，不是只交摘要', async () => {
    const { panel } = panelOf(DETAIL)

    await panel.open('n1')

    expect(panel.detail.value?.report).toEqual({ blocks: [] })
    expect(panel.detail.value?.fitted).toEqual({ coef: {} })
    expect(panel.detail.value?.exported_ports).toEqual(['train'])
    expect(panel.detail.value?.is_preview_truncated).toBe(true)
  })

  /** 验证详情尚未返回时保持为 null。 */
  it('还没拉回来时是 null，不是一份空详情', async () => {
    const { panel } = panelOf(undefined)

    await panel.open('n1')

    expect(panel.detail.value).toBeNull()
  })

  /** 验证端口显示标签取自算子声明的中文名称。 */
  it('端口标签取算子声明的中文名', async () => {
    const { panel } = panelOf(DETAIL)

    await panel.open('n1')

    expect(panel.labels.value).toEqual({ train: '训练集' })
  })

  /** 验证加载失败时将错误信息暴露给结果面板。 */
  it('没拉回来的原因交给弹窗，不让骨架一直转', async () => {
    const { panel } = panelOf(undefined, FROZEN, new Map([['n1', '没权限']]))

    await panel.open('n1')

    expect(panel.error.value).toBe('没权限')
  })

  /** 验证关闭面板后清空当前节点 ID 与端口标签。 */
  it('关掉之后不再指着任何节点', async () => {
    const { panel } = panelOf(DETAIL)

    await panel.open('n1')
    panel.close()

    expect(panel.nodeId.value).toBeNull()
    expect(panel.labels.value).toEqual({})
  })
})

/** 验证公式参数取自运行冻结图并在缺失场景下返回空对象。 */
describe('公式代实参用的那份参数', () => {
  /** 验证打开节点时读取运行冻结图中的参数而非当前画布参数。 */
  it('取的是这次运行冻结的那份，不是画布上现在那份', async () => {
    const { panel } = panelOf(DETAIL)
    await panel.open('n1')

    expect(panel.config.value).toEqual({ test_ratio: 0.2 })
  })

  /** 验证未打开节点时返回空参数对象。 */
  it('没开在任何节点上时是空的', () => {
    expect(panelOf(DETAIL).panel.config.value).toEqual({})
  })

  /** 验证缺少冻结图时返回空参数对象。 */
  it('还没跑过（没有冻结图）时是空的，不退回画布那份', async () => {
    const { panel } = panelOf(DETAIL, null)
    await panel.open('n1')

    expect(panel.config.value).toEqual({})
  })

  /** 验证冻结图不含目标节点时返回空参数对象。 */
  it('冻结图里没有这个节点时是空的', async () => {
    const { panel } = panelOf(DETAIL)
    await panel.open('n2')

    expect(panel.config.value).toEqual({})
  })
})
