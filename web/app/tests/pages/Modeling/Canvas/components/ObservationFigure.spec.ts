/** @fileoverview 观察图组件与数据处理测试，覆盖八类图表的端口数据解析、图形渲染、明细及异常回退。 */
import type {
  ModelingNodeRun,
  ModelingObservation,
  ModelingObservationKind,
} from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { DtSelect } from '@dt/ui'
import ObservationPlot from '@/pages/Modeling/Canvas/components/ObservationPlot.vue'
import type { Plot } from '@/pages/Modeling/Canvas/scripts/observationModel'
import ObservationFigure from '@/pages/Modeling/Canvas/components/ObservationFigure.vue'
import { observationData } from '@/pages/Modeling/Canvas/scripts/observationData'
import { scatterPlot } from '@/pages/Modeling/Canvas/scripts/observationGeometry'
import { timePlot } from '@/pages/Modeling/Canvas/scripts/observationGrids'

/**
 * 构造测试用观察节点定义。
 * @param kind 观察图类型
 * @param source_port 来源端口名
 * @param columns 绑定的列名列表
 */
function observation(
  kind: ModelingObservationKind,
  source_port = 'frame',
  columns: string[] = [],
): ModelingObservation {
  return {
    id: 'v',
    kind,
    source_node: 'source',
    source_port,
    columns,
    position: { left: 0, top: 0 },
  }
}
/**
 * 构造带指定预览数据的测试节点运行详情。
 * @param preview 端口预览数据映射
 */
function detail(preview: Record<string, unknown>): ModelingNodeRun {
  return {
    node_id: 'source',
    operator: 'example',
    alias: null,
    ordinal: 0,
    status: 'succeeded',
    duration_ms: 1,
    has_preview: true,
    error_text: null,
    preview,
    is_preview_truncated: false,
    exported_ports: [],
    report: null,
    fitted: null,
  }
}
/**
 * 构造测试用数据帧预览信封。
 * @param keys 列键列表
 * @param head 预览数据行
 * @param options 附加帧字段覆盖项
 */
function frame(
  keys: string[],
  head: unknown[][],
  options: Record<string, unknown> = {},
) {
  return {
    kind: 'frame',
    shape: { rows: head.length, cols: keys.length },
    columns: keys.map((key) => ({
      key,
      name: key,
      dtype: 'number',
      unit: 'kW',
      null_ratio: 0,
    })),
    head,
    ...options,
  }
}
/**
 * 按给定参数生成观察图视图数据。
 * @param kind 观察图类型
 * @param raw 原始端口预览数据
 * @param port 来源端口名
 * @param columns 绑定的列名列表
 * @param shares 是否按行占比展示混淆矩阵
 */
function chart(
  kind: ModelingObservationKind,
  raw: unknown,
  port = 'frame',
  columns: string[] = [],
  shares = false,
) {
  return observationData(
    observation(kind, port, columns),
    detail({ [port]: raw }),
    '',
    shares,
  )
}

/** 数据帧类观察图取值与绘图范围测试。 */
describe('帧与绘图范围', () => {
  /** 验证缺失率按指定端口读取全帧统计并区分零行、零缺失与统计缺失。 */
  it('按具名测试口取全帧缺失率，并区分零行、零缺失与缺统计', () => {
    const obs = observation('missing_rate', 'test')
    const raw = frame(['p'], [[7]], {
      shape: { rows: 100, cols: 3 },
      columns: [{ key: 'p', null_ratio: 0.2 }, { key: 'q' }],
      provenance: { is_truncated: true },
    })
    const v = observationData(
      obs,
      detail({ train: frame([], []), test: raw }),
      '',
    )
    expect(v.rows).toEqual([['p', '20%', 100]])
    expect(v.summary).toContain('1 / 3')
    expect(v.summary).toContain('取数已触顶')
    expect(chart('missing_rate', frame(['p'], [])).summary).toContain('0 行')
    expect(chart('missing_rate', frame(['p'], [[0]])).summary).toContain(
      '均无缺失',
    )
    expect(chart('missing_rate', { kind: 'frame' }).plot).toBeNull()
  })
  /** 验证预测散点按实际列顺序提取配对、忽略空值并支持单点等尺绘制。 */
  it('打分散点读取实际列顺序，丢弃空对，双轴等尺且单对可画', () => {
    const raw = frame(
      ['other', 'y_pred', 'y_true'],
      [
        [5, 6, 3],
        [9, null, 7],
      ],
      { shape: { rows: 45, cols: 3 } },
    )
    const v = chart('prediction_scatter', raw, 'scored')
    expect(v.rows).toEqual([[3, 6]])
    expect(v.summary).toContain('头部摘要 2 / 45')
    const line = scatterPlot([{ x: 3, y: 6 }], 'kW').marks.find(
      (m) => m.attrs['class'] === 'guide',
    )
    expect(line?.attrs).toMatchObject({ x1: 111, y1: 135, x2: 219, y2: 27 })
    expect(
      chart(
        'prediction_scatter',
        frame(['y_true', 'y_pred'], [[null, 1]]),
        'scored',
      ).summary,
    ).toContain('0 对')
    expect(
      chart('prediction_scatter', frame(['y_true'], [[1]]), 'scored').plot,
    ).toBeNull()
  })
  /** 验证时序图排序后保留重复时刻与空值断线并校验双列单位一致。 */
  it('时序排序保留重复时刻和空值断线；两列使用同单位并可辨认', () => {
    const raw = frame(
      ['p', 'q'],
      [
        [2, 3],
        [1, null],
        [1, 4],
        [null, 5],
      ],
      { index_head: [3000, 1000, 1000, 2000] },
    )
    const v = chart('time_series', raw, 'frame', ['p', 'q'])
    expect(v.summary).toContain('重新排序')
    expect(v.rows.map((r) => r.slice(1))).toEqual([
      [1, null],
      [1, 4],
      [null, 5],
      [2, 3],
    ])
    if (v.plot?.type !== 'series') throw new Error('缺少时序')
    const marks = timePlot(v.plot).marks
    expect(marks.find((m) => m.attrs['class'] === 'trace')?.attrs['d']).toMatch(
      /M.*L.*M/,
    )
    expect(marks.some((m) => m.attrs['class'] === 'second-point')).toBe(true)
    expect(
      chart('time_series', { ...raw, index_head: null }, 'frame', ['p']).plot,
    ).toBeNull()
    expect(
      chart('time_series', { ...raw, index_head: [1000] }, 'frame', ['p']).plot,
    ).toBeNull()
    expect(
      chart('time_series', frame(['p'], [[3]], { index_head: [1] }), 'frame', [
        'p',
      ]).rows,
    ).toHaveLength(1)
    expect(
      chart(
        'time_series',
        frame(['p', 'q'], [[1, 2]], {
          columns: [
            { key: 'p', dtype: 'number', unit: 'm' },
            { key: 'q', dtype: 'number', unit: 's' },
          ],
        }),
        'frame',
        ['p', 'q'],
      ).summary,
    ).toContain('同的单位')
  })
  /** 验证相关性热力图与分位数箱线图严格区分零值、无定义与未收录项。 */
  it('统计、相关严格选择已记载数据，区分 0、无定义、未收录', () => {
    const raw = frame(
      ['left_column', 'right_column', 'correlation', 'pairs'],
      [
        ['p', 'q', 0, 10],
        ['r', 'r', null, 2],
      ],
    )
    const v = chart('correlation_heatmap', raw)
    if (v.plot?.type !== 'heat') throw new Error('缺少热力格')
    expect(v.plot.cells[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: '未收录' }),
        expect.objectContaining({ value: 0 }),
      ]),
    )
    expect(v.plot.cells[1]?.[0]).toMatchObject({
      value: 0,
      title: expect.stringContaining('10 对'),
    })
    expect(v.plot.cells[2]?.[2]).toMatchObject({ text: '无定义' })
    const stats = frame(
      [
        'column',
        'min',
        'p25',
        'median',
        'p75',
        'max',
        'unit',
        'count',
        'missing',
      ],
      [
        ['x', 3, 3, 3, 3, 3, 'm', 2, 0],
        ['y', null, null, null, null, null, 's', 0, 2],
      ],
    )
    const box = chart('quantile_box', stats)
    expect(box.rows[1]).toContain('没有有效值')
    expect(box.plot).toEqual({
      type: 'boxes',
      boxes: [{ label: 'x', unit: 'm', values: [3, 3, 3, 3, 3] }],
    })
  })
})

/** 指标输出类观察图解析与弹窗展现测试。 */
describe('指标输出和展现', () => {
  /** 验证回归评估散点标注抽样来源并区分缺失配对与零有效样本。 */
  it('评估真值对注明抽样，缺少 pairs 与零有效样本分别提示', () => {
    const raw = {
      kind: 'metrics',
      task: 'regression',
      pairs: [[1, 1]],
      pairs_truncated: true,
    }
    expect(chart('prediction_scatter', raw, 'metrics').summary).toContain(
      '跨测试段等距抽样',
    )
    expect(
      chart('prediction_scatter', { ...raw, pairs: undefined }, 'metrics')
        .summary,
    ).toContain('裁剪')
    expect(
      chart('prediction_scatter', { ...raw, pairs: [[null, 0]] }, 'metrics')
        .summary,
    ).toContain('0 对')
    expect(
      chart('prediction_scatter', { ...raw, task: 'classification' }, 'metrics')
        .plot,
    ).toBeNull()
  })
  /** 验证残差直方图与异常率严格基于全量指标并处理常量桶与阈值等号。 */
  it('残差计数和异常率都来自全量指标，含常量桶和阈值等号', () => {
    const bins = {
      kind: 'metrics',
      task: 'regression',
      residual_bins: [[2, 2, 8]],
    }
    expect(chart('residual_histogram', bins, 'metrics').rows).toEqual([
      [2, 2, 8],
    ])
    expect(
      chart(
        'residual_histogram',
        { ...bins, residual_bins: [[2, 1, 3]] },
        'metrics',
      ).plot,
    ).toBeNull()
    const anomaly = {
      kind: 'metrics',
      task: 'anomaly_detection',
      metrics: { threshold: 1, test_rows: 4, anomaly_rate: 0.25 },
    }
    const v = chart('anomaly_rate', anomaly, 'metrics')
    expect(v.rows).toEqual([
      ['异常', '25%'],
      ['正常', '75%'],
    ])
    expect(v.summary).toContain('等于阈值归正常')
  })
  /** 验证多分类混淆矩阵的占比计算、零分母处理及非法维度回退。 */
  it('混淆方阵多分类、分母为零、错误计数与维数', () => {
    const raw = {
      kind: 'metrics',
      task: 'classification',
      labels: ['甲', '乙', '丙'],
      matrix: [
        [7, 3, 0],
        [0, 0, 0],
        [1, 0, 2],
      ],
    }
    expect(chart('confusion_matrix', raw, 'metrics').summary).toContain('13 行')
    expect(chart('confusion_matrix', raw, 'metrics', [], true).rows[1]).toEqual(
      ['乙', '无定义', '无定义', '无定义'],
    )
    expect(chart('confusion_matrix', raw, 'metrics', [], true).rows[0]).toEqual(
      ['甲', '70%', '30%', '0%'],
    )
    for (const matrix of [[[1, 0]], [[1.5]], [[null]]])
      expect(
        chart('confusion_matrix', { ...raw, matrix }, 'metrics').plot,
      ).toBeNull()
  })
  /** 验证观察图与详情弹窗同步展示数据并在状态陈旧后隐藏数值。 */
  it('同源详情弹窗绘制真实 SVG 与数值表，状态转陈旧后立即隐藏数值', async () => {
    const props = {
      observation: observation('prediction_scatter', 'scored'),
      detail: detail({ scored: frame(['y_true', 'y_pred'], [[0, 2]]) }),
      sourceName: '回归',
      statusText: '',
      runLabel: 'run-17',
    }
    const wrapper = mount(ObservationFigure, {
      props,
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    expect(wrapper.get('.observation-plot').attributes('aria-label')).toBe(
      '真实值与预测值',
    )
    await wrapper.get('[data-testid="observation-expand"]').trigger('click')
    expect(wrapper.get('table').text()).toMatch(/真实值.*预测值.*0.*2/)
    expect(wrapper.text()).toContain('run-17')
    await wrapper.setProps({ statusText: '配置已变化，请重新运行' })
    expect(wrapper.find('.observation-plot').exists()).toBe(false)
    expect(wrapper.find('table').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 观察图渲染表现与查看范围切换测试。 */
describe('观察图的 SVG 和查看范围', () => {
  /** 验证缩略图与放大态的条目数切换、残差零线及常量箱线宽度。 */
  it('分项图只在缩略图显示前五项，残差零线存在，常量箱为单线', async () => {
    const bars = Array.from({ length: 7 }, (_, i) => ({
      label: '字段' + i,
      ratio: i / 10,
    }))
    const plot: Plot = { type: 'bars', bars }
    const wrapper = mount(ObservationPlot, {
      props: { plot, title: '缺失率', expanded: false },
    })
    expect(wrapper.findAll('rect.fill')).toHaveLength(5)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.findAll('rect.fill')).toHaveLength(7)
    await wrapper.setProps({
      plot: {
        type: 'histogram',
        bins: [
          { low: -2, high: 1, count: 3 },
          { low: 1, high: 1, count: 2 },
        ],
      },
    })
    expect(wrapper.findAll('rect.fill')).toHaveLength(2)
    expect(wrapper.get('line.guide').attributes('x1')).toBe(
      wrapper.get('line.guide').attributes('x2'),
    )
    await wrapper.setProps({
      plot: {
        type: 'boxes',
        boxes: [
          { label: '量一', unit: 'm', values: [7, 7, 7, 7, 7] },
          { label: '量二', unit: 's', values: [1, 2, 3, 4, 5] },
        ],
      },
    })
    expect(
      wrapper.findAll('rect.box').map((b) => Number(b.attributes('width'))),
    ).toEqual([0, 133.5])
    expect(wrapper.text()).toMatch(/量一.*m.*量二.*s/)
    wrapper.unmount()
  })
  /** 验证放大热力图支持独立切换横纵轴字段组并展示跨组相关性。 */
  it('热力放大可分别换行、列字段组并查看跨组配对', async () => {
    const keys = Array.from({ length: 10 }, (_, i) => '列' + String(i))
    const head: unknown[][] = keys.map((k) => [k, k, 1, 20])
    head.push(['列0', '列8', -0.5, 12])
    const raw = frame(
      ['left_column', 'right_column', 'correlation', 'pairs'],
      head,
    )
    const view = chart('correlation_heatmap', raw)
    if (!view.plot) throw new Error('需要热力图')
    const wrapper = mount(ObservationPlot, {
      props: { plot: view.plot, title: '相关热力', expanded: true },
    })
    const horizontal = wrapper
      .findAllComponents(DtSelect)
      .find((s) => s.props('label') === '横轴字段组')
    expect(horizontal).toBeDefined()
    horizontal?.vm.$emit('update:modelValue', '8')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('svg').text()).toContain('列0 / 列8 · -0.5 · 12 对')
    expect(wrapper.findAll('rect.negative')).toHaveLength(1)
    const vertical = wrapper
      .findAllComponents(DtSelect)
      .find((s) => s.props('label') === '纵轴字段组')
    vertical?.vm.$emit('update:modelValue', '8')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('svg').text()).toContain('列9 / 列9 · 1 · 20 对')
    wrapper.unmount()
  })
  /** 验证同时间戳保留输入顺序且缺少单位时允许单路绘制并禁止叠加。 */
  it('同一时刻保持输入次序，缺少单位时可画单路、拒绝叠加', () => {
    const raw = frame(
      ['x', 'y'],
      [
        [4, 8],
        [3, 10],
      ],
      {
        index_head: [0, 0],
        columns: [
          { key: 'x', dtype: 'number' },
          { key: 'y', dtype: 'number' },
        ],
      },
    )
    const single = chart('time_series', raw, 'frame', ['x'])
    expect(single.rows).toEqual([
      ['1970-01-01T00:00:00.000Z', 4],
      ['1970-01-01T00:00:00.000Z', 3],
    ])
    expect(single.summary).toContain('单位未记录')
    expect(chart('time_series', raw, 'frame', ['x', 'y']).plot).toBeNull()
    if (!single.plot) throw new Error('需要单序列')
    const wrapper = mount(ObservationPlot, {
      props: { plot: single.plot, expanded: false, title: 'UTC 走势' },
    })
    const dots = wrapper.findAll('circle')
    expect(dots[0]?.attributes('cx')).toBe(dots[1]?.attributes('cx'))
    expect(Number(dots[0]?.attributes('cy'))).toBeLessThan(
      Number(dots[1]?.attributes('cy')),
    )
    wrapper.unmount()
  })
})

/** 缺失数据与极端数值的回退行为测试。 */
describe('未记录与极端读数的回退', () => {
  /** 验证等待运行、节点错配、未知端口、摘要超限与未知任务均给出明确反馈。 */
  it('缺口、错节点、未知端口、预算降档和错误任务各有反馈', () => {
    const obs = observation('missing_rate')
    expect(observationData(obs, undefined, '').summary).toContain('等待')
    expect(
      observationData(obs, { ...detail({}), node_id: 'other' }, '').summary,
    ).toContain('等待')
    expect(observationData(obs, detail({}), '').summary).toContain('没有记录')
    expect(
      chart('missing_rate', { kind: 'frame', note: '摘要超过字节预算' })
        .summary,
    ).toContain('字节')
    expect(chart('missing_rate', { kind: 'model' }).plot).toBeNull()
    expect(chart('confusion_matrix', frame([], [])).plot).toBeNull()
    for (const kind of [
      'missing_rate',
      'anomaly_rate',
      'confusion_matrix',
      'residual_histogram',
    ] as const)
      expect(
        chart(kind, { kind: 'metrics', task: 'unknown' }, 'metrics').plot,
      ).toBeNull()
  })
  /** 验证极小与极大有限数值输入仍可生成有限绘图坐标。 */
  it('极小与极大有限读数均能画出有限坐标', () => {
    for (const points of [
      [{ x: 1e-150, y: 2e-150 }],
      [{ x: Number.MAX_VALUE, y: -Number.MAX_VALUE }],
      [{ x: Number.MAX_VALUE, y: Number.MAX_VALUE }],
    ]) {
      const shown = scatterPlot(points, '')
      const coords = shown.marks.flatMap((m) =>
        Object.values(m.attrs).filter(
          (v): v is number => typeof v === 'number',
        ),
      )
      expect(coords.every(Number.isFinite)).toBe(true)
    }
  })
})
