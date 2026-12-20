/** @fileoverview 建模配置表单、列候选补充、结果视图状态隔离与图卡细节渲染验证。 */
import '@/testing/katexDom'
import type {
  ModelingGraph,
  ModelingNodeRun,
  ModelingOperator,
} from '@dt/contracts'
import { DtModal, DtNumberInput } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { computed, ref } from 'vue'

import ColumnPicker from '@/features/modeling-config/components/ColumnPicker.vue'
import ConfigForm from '@/features/modeling-config/components/ConfigForm.vue'
import { fieldsOf } from '@/features/modeling-config/scripts/schemaForm'
import type { FormOptions } from '@/features/modeling-config/scripts/schemaForm'
import BarList from '@/pages/Modeling/Canvas/components/BarList.vue'
import BreakdownBlock from '@/pages/Modeling/Canvas/components/BreakdownBlock.vue'
import FitsBlock from '@/pages/Modeling/Canvas/components/FitsBlock.vue'
import FormulaBlock from '@/pages/Modeling/Canvas/components/FormulaBlock.vue'
import FrameView from '@/pages/Modeling/Canvas/components/FrameView.vue'
import ModelView from '@/pages/Modeling/Canvas/components/ModelView.vue'
import ResultDialog from '@/pages/Modeling/Canvas/components/ResultDialog.vue'
import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'
import { numOf, run, varOf } from '@/pages/Modeling/Canvas/scripts/formula'
import { labelOf } from '@/pages/Modeling/Canvas/scripts/metricBands'
import { previewOf } from '@/pages/Modeling/Canvas/scripts/preview'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'
import {
  importanceRows,
  loadingsView,
} from '@/pages/Modeling/Canvas/scripts/structureParts'
import { useConfigPanel } from '@/pages/Modeling/Canvas/scripts/useConfigPanel'
import RunResultsDialog from '@/pages/Modeling/Runs/components/RunResultsDialog.vue'

// 配置表单基础选项夹具
const BASE_OPTIONS: FormOptions = {
  tables: [],
  tablesState: 'ready',
  tablesNote: '',
  columns: [],
  columnsNote: '暂无列候选',
}

/** 验证可空数值参数清空行为与列候选补充逻辑。 */
describe('可空数值参数清空与列候选兜底', () => {
  /** 验证可空数值字段清空时发出空值而不回退至默认值。 */
  it('可空数值字段清空时发出 null 而不弹回非空默认值', async () => {
    const schema = {
      properties: {
        max_duration_minutes: {
          title: '最大时长',
          anyOf: [{ type: 'number', minimum: 1 }, { type: 'null' }],
          default: 60,
        },
      },
    }
    const fields = fieldsOf(schema)
    expect(fields[0]?.isNullable).toBe(true)

    const wrapper = mount(ConfigForm, {
      props: {
        fields,
        config: { max_duration_minutes: 60 },
        options: BASE_OPTIONS,
        isReadonly: false,
      },
    })
    wrapper
      .findComponent(DtNumberInput)
      .vm.$emit('update:modelValue', undefined)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('change')?.at(-1)).toEqual([
      'max_duration_minutes',
      null,
    ])
  })

  /** 验证列选择器支持手动添加动态派生列名称。 */
  it('列选择器支持手动补充上游动态派生列', async () => {
    const wrapper = mount(ColumnPicker, {
      props: {
        modelValue: ['temp'],
        columns: [{ key: 'temp', name: '温度' }],
        label: '特征列',
        hint: '',
        note: '',
        isReadonly: false,
      },
    })
    const input = wrapper.get('input[aria-label="手动添加列名"]')
    await input.setValue('shift__day')
    await wrapper.get('button[aria-label="添加列名"]').trigger('click')

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      ['temp', 'shift__day'],
    ])
  })

  /** 验证缺乏推导列时从上游最近运行摘要提取观测列候选。 */
  it('后端未推导出列时从上游最近运行摘要补充真实观测列', () => {
    const graph = ref<ModelingGraph>({
      format_version: '1.0',
      nodes: [
        {
          id: 'src',
          operator: 'hvac_startup_source',
          alias: '',
          config: {},
          position: { left: 0, top: 0 },
        },
        {
          id: 'model',
          operator: 'linear_regression',
          alias: '',
          config: {},
          position: { left: 200, top: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          from_node: 'src',
          from_port: 'frame',
          to_node: 'model',
          to_port: 'train',
        },
      ],
    })
    const previews = ref<ReadonlyMap<string, ModelingNodeRun>>(
      new Map([
        [
          'src',
          {
            node_id: 'src',
            operator: 'hvac_startup_source',
            alias: null,
            ordinal: 0,
            status: 'succeeded',
            duration_ms: 10,
            has_preview: true,
            error_text: null,
            preview: {
              frame: {
                kind: 'frame',
                shape: { rows: 10, cols: 2 },
                columns: [
                  {
                    key: 'start_temp',
                    name: '初始温度',
                    dtype: 'number',
                    role: 'feature',
                    unit: '',
                    null_ratio: 0,
                    n_unique: 10,
                    min: 10,
                    max: 20,
                    mean: 15,
                    p50: 15,
                  },
                  {
                    key: 'duration_min',
                    name: '启动耗时',
                    dtype: 'number',
                    role: 'target',
                    unit: '',
                    null_ratio: 0,
                    n_unique: 10,
                    min: 5,
                    max: 30,
                    mean: 15,
                    p50: 14,
                  },
                ],
                index_name: 'ts',
                index_head: [],
                head: [],
                rows_truncated: false,
                cols_truncated: false,
              },
            },
            is_preview_truncated: false,
            exported_ports: [],
            report: null,
            fitted: null,
          },
        ],
      ]),
    )
    const panel = useConfigPanel({
      graph,
      operators: computed(() => new Map<string, ModelingOperator>()),
      knownColumns: ref({ model: null }),
      previews,
      setConfig: () => undefined,
      canViewLedger: () => false,
    })
    panel.nodeId.value = 'model'

    expect(panel.options.value.columns).toEqual([
      { key: 'start_temp', name: '初始温度' },
      { key: 'duration_min', name: '启动耗时' },
    ])
  })
})

/** 验证拟合参数表、双柱对比图与异常检测指标中文标签。 */
describe('拟合表、双柱对比与异常检测指标标签', () => {
  /** 验证扁平结构的拟合参数项正确渲染均值与标准差列。 */
  it('历史扁平结构的拟合参数项也能渲染出标准差与均值列', () => {
    const block: ReportBlock = {
      kind: 'fits',
      zone: 'table',
      port: 'model',
      title: '特征尺度基准',
      tier: 1,
      isPrimary: null,
      payload: {
        method: 'zscore',
        train_rows: 100,
        total_rows: 120,
        by_column: [{ key: '功率', mean: 50, std: 4.5 }],
      },
    }
    const wrapper = mount(FitsBlock, { props: { block } })
    const headers = wrapper.findAll('th').map((el) => el.text())
    const cells = wrapper.findAll('td').map((el) => el.text())

    expect(headers).toEqual(['列', '均值 μ', '标准差 σ'])
    expect(cells).toEqual(['功率', '50', '4.5'])
  })

  /** 验证含前后对比值的分项统计按双柱对比模式渲染。 */
  it('带 before/after 的分项统计按双柱对比模式渲染', () => {
    const block: ReportBlock = {
      kind: 'breakdown',
      zone: 'charts',
      port: 'metrics',
      title: '类别分布：真实 / 预测',
      tier: 1,
      isPrimary: false,
      payload: {
        label: '各类别真实占比与预测占比',
        unit: '',
        items: [
          {
            name: '正常',
            value: 0.7,
            before: 0.7,
            after: 0.65,
            truth_rows: 70,
            predicted_rows: 65,
          },
          {
            name: '异常',
            value: 0.3,
            before: 0.3,
            after: 0.35,
            truth_rows: 30,
            predicted_rows: 35,
          },
        ],
      },
    }
    const wrapper = mount(BreakdownBlock, { props: { block } })
    const bars = wrapper.findComponent(BarList)

    expect(bars.props('mode')).toBe('pairs')
    expect(bars.props('pairLabels')).toEqual(['实际占比', '预测占比'])
    expect(wrapper.text()).toContain('0.7 → 0.65')
  })

  /** 验证异常检测专属指标键映射至对应中文显示名。 */
  it('异常检测专属指标均具备中文名', () => {
    expect(labelOf('fit_rows')).toBe('拟合样本数')
    expect(labelOf('calibration_rows')).toBe('校准样本数')
    expect(labelOf('raw_threshold')).toBe('原始分阈值')
    expect(labelOf('score_scale')).toBe('分数尺度')
    expect(labelOf('calibration_quantile')).toBe('校准分位数')
  })
})

/** 验证结果视图状态隔离、端口锚点作用域、帧视图与载荷图细节。 */
describe('结果面状态隔离、锚点作用域与可视化细节', () => {
  const FRAME_A = {
    kind: 'frame',
    shape: { rows: 10, cols: 1 },
    columns: [
      {
        key: 'msg',
        name: '说明',
        dtype: 'string',
        role: 'feature',
        unit: '',
        null_ratio: 0,
        n_unique: 1,
        coerce_failed: 3,
        min: null,
        max: null,
        mean: null,
        p50: null,
      },
    ],
    index_name: 'ts',
    index_head: [],
    head: [['x'.repeat(120)]],
    rows_truncated: false,
    cols_truncated: false,
  }

  /** 验证切换节点与公式规格时重置结果弹窗锚点与公式展开状态。 */
  it('切换节点时 ResultDialog 重建 ResultView，ResultView 与 FormulaBlock 重置交互状态', async () => {
    /**
     * 按节点标识构造带双端口报告块的节点运行详情。
     * @param nodeId 节点唯一标识
     */
    const detail = (nodeId: string): ModelingNodeRun => ({
      node_id: nodeId,
      operator: 'split_dataset',
      alias: null,
      ordinal: 1,
      status: 'succeeded',
      duration_ms: 10,
      has_preview: true,
      error_text: null,
      preview: { train: FRAME_A, test: FRAME_A },
      is_preview_truncated: false,
      exported_ports: [],
      report: {
        blocks: [
          {
            kind: 'rows',
            zone: 'step',
            port: 'train',
            title: '训练段',
            tier: 0,
            payload: { before: 10, after: 8 },
          },
          {
            kind: 'breakdown',
            zone: 'charts',
            port: 'test',
            title: '测试段图',
            tier: 1,
            payload: { label: '测试', items: [{ name: '甲', value: 1 }] },
          },
        ],
        dropped: [],
        note: '',
      },
      fitted: null,
    })

    const dialog = mount(ResultDialog, {
      props: {
        detail: detail('n1'),
        labels: { train: '训练集', test: '测试集' },
        runId: 'r1',
        nodeId: 'n1',
        config: {},
        error: '',
      },
      global: { stubs: { teleport: true } },
    })
    const initialAnchors = dialog
      .findAll('.dt-ml-result__anchor')
      .map((el) => el.text())
    expect(initialAnchors).not.toContain('对比图')
    expect(initialAnchors).toEqual(['步骤概览', '计算公式', '完整数据'])

    await dialog.findAll('.dt-segmented__item')[1]?.trigger('click')
    expect(
      dialog.findAll('.dt-ml-result__anchor').map((el) => el.text()),
    ).toContain('对比图')

    await dialog.setProps({ detail: detail('n2'), nodeId: 'n2' })
    expect(
      dialog.findAll('.dt-ml-result__anchor').map((el) => el.text()),
    ).toEqual(['步骤概览', '计算公式', '完整数据'])
    dialog.unmount()

    const formula = mount(FormulaBlock, {
      props: {
        spec: {
          id: 'a',
          title: '公式 A',
          symbolic: [run(varOf('x'))],
          filled: [run(numOf(1))],
          isOpen: false,
          legend: [],
          notes: [],
          fallback: '',
        },
      },
    })
    await formula.get('button').trigger('click')
    expect(formula.text()).toContain('1')

    await formula.setProps({
      spec: {
        id: 'b',
        title: '公式 B',
        symbolic: [run(varOf('y'))],
        filled: [run(numOf(2))],
        isOpen: false,
        legend: [],
        notes: [],
        fallback: '',
      },
    })
    expect(formula.text()).toContain('y')
    expect(formula.text()).not.toContain('2')
  })

  /** 验证无端口专属报告块时指标页签默认展开展示内容。 */
  it('无端口专属块的 metrics 页签默认展开，不再呈现空白折起态', async () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: {
          labeled: FRAME_A,
          metrics: {
            kind: 'metrics',
            task: 'clustering',
            metrics: { cluster_count: 3, silhouette: 0.62 },
          },
        },
        labels: { labeled: '带簇标签数据', metrics: '聚类指标' },
        report: {
          blocks: [
            {
              kind: 'rows',
              zone: 'step',
              port: '',
              title: '聚类概览',
              tier: 0,
              payload: { before: 10, after: 10 },
            },
          ],
          dropped: [],
          note: '',
        },
      },
    })
    await wrapper.findAll('.dt-segmented__item')[1]?.trigger('click')

    expect(wrapper.text()).toContain('轮廓系数')
    expect(wrapper.text()).toContain('0.62')
  })

  /** 验证帧视图显示转型失败计数、截断超长单元格并提供悬停完整值。 */
  it('帧视图展示转型失败数、截断超长单元格并提供悬停完整值，且不写死 52rem', () => {
    const parsed = previewOf(FRAME_A)
    if (parsed.kind !== 'frame') throw new Error('预期帧摘要')
    expect(parsed.columns[0]?.coerceFailed).toBe(3)

    const wrapper = mount(FrameView, { props: { preview: parsed } })
    expect(wrapper.text()).toContain('3 格转型失败')
    const cell = wrapper.findAll('.dt-ml-frame__cell')[1]
    expect(cell?.attributes('title')).toBe('x'.repeat(120))
    expect((cell?.text() ?? '').length).toBeLessThan(100)
    expect(wrapper.html()).not.toContain('min-width: 52rem')
  })

  /** 验证模型空值超参显示破折号且载荷图视图框保留足够右侧余量。 */
  it('模型超参 null 渲染为破折号，载荷图 viewBox 为右上旋转列名留足右侧余量', () => {
    const parsed = previewOf({
      kind: 'model',
      algo: 'regression_model',
      task: 'regression',
      feature_keys: ['x'],
      hyper_params: { max_depth: null, n_estimators: 100 },
      fitted: {},
      serving_channel: 'binary',
    })
    if (parsed.kind !== 'model') throw new Error('预期模型摘要')
    const wrapper = mount(ModelView, { props: { preview: parsed } })
    expect(wrapper.text()).not.toContain('null')
    expect(wrapper.text()).toContain('—')

    const grid = loadingsView({
      loadings: [[0.5, -0.8]],
      loading_rows: ['pc1'],
      loading_columns: ['特征甲', '超长特征列名称'],
    })
    const width = Number(grid.viewBox.split(' ')[2])
    expect(width).toBeGreaterThanOrEqual(136)

    expect(
      importanceRows({ importances: [{ name: '备用名', value: 0.4 }] }),
    ).toEqual([{ name: '备用名', value: 0.4, tone: 'primary' }])
  })

  /** 验证运行结果弹窗宽度按视口宽度自适应限制。 */
  it('历史运行结果弹窗宽度按视口自适应收窄', () => {
    const wrapper = mount(RunResultsDialog, {
      props: { run: null, pipelineName: '测试' },
      global: { stubs: { teleport: true } },
    })
    expect(wrapper.findComponent(DtModal).props('width')).toBe(
      'min(76rem, 92vw)',
    )
    wrapper.unmount()
  })
})
