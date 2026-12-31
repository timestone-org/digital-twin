/** @fileoverview 画布局部过期、错误详情复制、双击添算子、拖拽换线、聚焦视口与聚类指标卡测试。 */
import type {
  ModelingGraph,
  ModelingGraphNode,
  ModelingOperator,
} from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import * as clipboard from '@/utils/clipboard'
import MetricsView from '@/pages/Modeling/Canvas/components/MetricsView.vue'
import ModelingNode from '@/pages/Modeling/Canvas/components/ModelingNode.vue'
import OperatorPalette from '@/pages/Modeling/Canvas/components/OperatorPalette.vue'
import { cardResultsOf } from '@/pages/Modeling/Canvas/scripts/nodeCardResults'
import { staleNodeIdsOf } from '@/pages/Modeling/Canvas/scripts/observerInputs'
import { previewOf } from '@/pages/Modeling/Canvas/scripts/preview'
import { shortcutSections } from '@/pages/Modeling/Canvas/scripts/shortcutHelp'
import { useCanvasShortcuts } from '@/pages/Modeling/Canvas/scripts/useCanvasShortcuts'
import {
  edgeOf,
  replaceVerdictOf,
} from '@/pages/Modeling/Canvas/scripts/useCanvasWiring'
import { useModelingGraph } from '@/pages/Modeling/Canvas/scripts/useModelingGraph'

/**
 * 构造测试用建模算子定义。
 * @param code 算子编码
 * @param name 算子名称
 * @param category 算子分类
 * @param inputs 输入端口二元组列表
 * @param outputs 输出端口二元组列表
 */
function makeOperator(
  code: string,
  name: string,
  category: string,
  inputs: [string, string][] = [],
  outputs: [string, string][] = [],
): ModelingOperator {
  /**
   * 将端口二元组转换为完整端口定义。
   * @param spec 端口名称与契约二元组
   */
  const port = ([pName, contract]: [string, string]) => ({
    name: pName,
    contract,
    label: pName,
    is_required: true,
    description: '',
  })
  return {
    code,
    name,
    category,
    description: name,
    spec_version: '1.0',
    icon: 'table',
    inputs: inputs.map(port),
    outputs: outputs.map(port),
    config_schema: {},
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: '',
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证画布局部过期标记与节点错误详情保留复制能力。 */
describe('画布局部过期与错误详情保留', () => {
  /** 验证配置修改仅将当前节点及下游标为过期。 */
  it('只将修改节点及其下游标为过期，未受影响的上游与旁路保持新鲜', () => {
    const base: ModelingGraph = {
      format_version: '1.0',
      nodes: [
        {
          id: 'src',
          operator: 'ledger_source',
          alias: '',
          config: { row_limit: 100 },
          position: { left: 0, top: 0 },
        },
        {
          id: 'clean',
          operator: 'fill_missing',
          alias: '',
          config: { strategy: 'mean' },
          position: { left: 200, top: 0 },
        },
        {
          id: 'eda',
          operator: 'describe_stats',
          alias: '',
          config: {},
          position: { left: 200, top: 180 },
        },
        {
          id: 'model',
          operator: 'linear_regression',
          alias: '',
          config: {},
          position: { left: 400, top: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          from_node: 'src',
          from_port: 'frame',
          to_node: 'clean',
          to_port: 'frame',
        },
        {
          id: 'e2',
          from_node: 'src',
          from_port: 'frame',
          to_node: 'eda',
          to_port: 'frame',
        },
        {
          id: 'e3',
          from_node: 'clean',
          from_port: 'frame',
          to_node: 'model',
          to_port: 'train',
        },
      ],
    }
    const edited: ModelingGraph = {
      ...base,
      nodes: base.nodes.map((node) =>
        node.id === 'clean'
          ? { ...node, config: { strategy: 'median' } }
          : node,
      ),
    }

    const stale = staleNodeIdsOf(edited, base)
    expect(stale.has('src')).toBe(false)
    expect(stale.has('eda')).toBe(false)
    expect(stale.has('clean')).toBe(true)
    expect(stale.has('model')).toBe(true)
  })

  /** 验证节点过期后仍保留失败详情并支持弹窗查看与复制。 */
  it('节点过期后仍保留失败错误，并支持弹窗查看与复制完整错误信息', async () => {
    const copySpy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
    const node: ModelingGraphNode = {
      id: 'n1',
      operator: 'linear_regression',
      alias: '线性回归',
      config: {},
      position: { left: 0, top: 0 },
    }
    const wrapper = mount(ModelingNode, {
      props: {
        node,
        spec: makeOperator('linear_regression', '线性回归', 'model'),
        runtime: {
          state: 'failed',
          errorText: '特征列 power 在上游帧中缺失，请先检查取数范围',
          headline: '',
          hasResult: false,
        },
        isSelected: false,
        isReadonly: false,
        openPorts: null,
        isStale: true,
      },
      global: { stubs: { Teleport: true } },
    })

    expect(wrapper.text()).toContain('特征列 power 在上游帧中缺失')
    const openError = wrapper.get('button[aria-label="查看完整错误信息"]')
    await openError.trigger('click')
    expect(wrapper.get('.dt-ml-node__error-full').text()).toContain(
      '特征列 power 在上游帧中缺失，请先检查取数范围',
    )
    await wrapper.get('button[aria-label="复制错误信息"]').trigger('click')
    expect(copySpy).toHaveBeenCalledWith(
      '特征列 power 在上游帧中缺失，请先检查取数范围',
    )
    wrapper.unmount()
  })
})

/** 验证算子面板计数、双击添加、快捷键适应视图与拖拽换线。 */
describe('算子面板计数、双击添加、快捷键适应与拖拽换线', () => {
  /** 验证隐藏旧版算子不计入分类总数并支持双击添加算子。 */
  it('隐藏的旧版算子不计入全部分类与取数分类总数，且支持双击添加到画布', async () => {
    const list = [
      makeOperator('ledger_source', '台账取数', 'source'),
      makeOperator('hvac_startup_source', '旧版开机取数', 'source'),
      makeOperator('deduplicate', '去重', 'preprocess'),
    ]
    const wrapper = mount(OperatorPalette, {
      props: { operators: list, isReadonly: false },
    })
    const select = wrapper.getComponent({ name: 'DtSelect' })
    expect(select.props('options')).toEqual([
      { value: '', label: '全部分类（2）' },
      { value: 'source', label: '取数（1）' },
      { value: 'preprocess', label: '预处理（1）' },
    ])

    await wrapper.get('.dt-ml-palette__operator').trigger('dblclick')
    expect(wrapper.emitted('addOperator')).toEqual([['ledger_source']])
    wrapper.unmount()
  })

  /** 验证适应视图快捷键绑定并与帮助清单文案一致。 */
  it('Cmd/Ctrl+0 绑定到适应视图并在快捷键清单中同步说明', () => {
    const fit = vi.fn()
    const wrapper = mount(
      defineComponent({
        /** 注册画布快捷键监听并返回空渲染函数。 */
        setup() {
          useCanvasShortcuts({
            removeSelected: vi.fn(),
            undo: vi.fn(),
            redo: vi.fn(),
            clearSelection: vi.fn(),
            selectAll: vi.fn(),
            copy: vi.fn(),
            paste: vi.fn(),
            duplicate: vi.fn(),
            rename: vi.fn(),
            openConfig: vi.fn(),
            fit,
            nudge: vi.fn(),
            save: vi.fn(),
            canEdit: () => true,
          })
          return () => h('div')
        },
      }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '0',
        ctrlKey: true,
        cancelable: true,
      }),
    )
    expect(fit).toHaveBeenCalledOnce()
    const texts = shortcutSections('⌘').flatMap((sec) =>
      sec.rows.map((row) => `${row.keys}:${row.desc}`),
    )
    expect(
      texts.some((line) => line.includes('⌘0') && line.includes('适应视图')),
    ).toBe(true)
    wrapper.unmount()
  })

  /** 验证替换已占用输入口连线与连续配置修改的撤销粒度。 */
  it('支持校验并一步撤销式替换已占用输入口的连线，且同一微任务多次配置合并为一步撤销', async () => {
    const ops = new Map<string, ModelingOperator>([
      ['src', makeOperator('src', '取数', 'source', [], [['out', 'frame']])],
      [
        'mid',
        makeOperator(
          'mid',
          '清洗',
          'preprocess',
          [['in', 'frame']],
          [['out', 'frame']],
        ),
      ],
    ])
    const graph = useModelingGraph()
    const a = graph.addNode('src', { left: 0, top: 0 })
    const b = graph.addNode('src', { left: 0, top: 100 })
    const c = graph.addNode('mid', { left: 200, top: 0 })
    const firstEdge = edgeOf(
      { node: a, port: 'out', side: 'out' },
      { node: c, port: 'in', side: 'in' },
    )
    graph.addEdge(firstEdge)

    const verdict = replaceVerdictOf(
      graph.graph.value,
      ops,
      { node: b, port: 'out', side: 'out' },
      { node: c, port: 'in', side: 'in' },
    )
    expect(verdict.ok).toBe(true)

    const nextEdge = edgeOf(
      { node: b, port: 'out', side: 'out' },
      { node: c, port: 'in', side: 'in' },
    )
    graph.replaceEdge(firstEdge.id, nextEdge)
    expect(graph.edgeIds.value).toEqual([nextEdge.id])
    graph.undo()
    expect(graph.edgeIds.value).toEqual([firstEdge.id])

    graph.setConfig(a, { room_id: 'r1', serial: 's1' })
    await Promise.resolve()
    graph.setConfig(a, { room_id: 'r1', serial: null })
    graph.setConfig(a, { room_id: 'r2', serial: null })
    expect(graph.graph.value.nodes[0]?.config).toEqual({
      room_id: 'r2',
      serial: null,
    })
    graph.undo()
    expect(graph.graph.value.nodes[0]?.config).toEqual({
      room_id: 'r1',
      serial: 's1',
    })
  })
})

/** 验证聚类卡片主指标展示与不适用指标过滤。 */
describe('聚类卡片主指标与无意义 N/A 过滤', () => {
  /** 验证聚类卡片优先展示簇数与轮廓系数并隐藏不适用空指标。 */
  it('聚类卡片优先展示实际簇数与轮廓系数，且评估页隐藏当前算法不适用的 null 指标', () => {
    const facts = cardResultsOf(
      {
        operator: 'clustering_analysis',
        preview: {
          metrics: {
            kind: 'metrics',
            task: 'clustering',
            metrics: {
              cluster_count: 4,
              silhouette: 0.712,
              noise_ratio: 0,
            },
          },
        },
        report: null,
        is_preview_truncated: false,
      },
      {},
    ).facts
    expect(facts).toEqual([
      { label: '实际簇数', value: '4' },
      { label: '轮廓系数', value: '0.712' },
    ])

    const parsed = previewOf({
      kind: 'metrics',
      task: 'clustering',
      metrics: {
        cluster_count: 3,
        silhouette: null,
        inertia: null,
        aic: null,
        bic: null,
        noise_rows: 0,
      },
    })
    if (parsed.kind !== 'metrics') throw new Error('预期指标摘要')
    const wrapper = mount(MetricsView, {
      props: { preview: parsed, code: 'clustering_analysis' },
    })
    expect(wrapper.text()).toContain('轮廓系数')
    expect(wrapper.text()).toContain('无定义')
    expect(wrapper.text()).not.toContain('簇内平方距离和')
    expect(wrapper.text()).not.toContain('AIC')
    expect(wrapper.text()).not.toContain('BIC')
    wrapper.unmount()
  })
})
