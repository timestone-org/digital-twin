/** @fileoverview 验证八类报告块的组件派发、主辅图分区、告警提示与降档留痕展示。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import AxisBlock from '@/pages/Modeling/Canvas/components/AxisBlock.vue'
import BinsBlock from '@/pages/Modeling/Canvas/components/BinsBlock.vue'
import BreakdownBlock from '@/pages/Modeling/Canvas/components/BreakdownBlock.vue'
import CellsBlock from '@/pages/Modeling/Canvas/components/CellsBlock.vue'
import ColumnsBlock from '@/pages/Modeling/Canvas/components/ColumnsBlock.vue'
import FitsBlock from '@/pages/Modeling/Canvas/components/FitsBlock.vue'
import ReportBlocks from '@/pages/Modeling/Canvas/components/ReportBlocks.vue'
import RowsBlock from '@/pages/Modeling/Canvas/components/RowsBlock.vue'
import StructureBlock from '@/pages/Modeling/Canvas/components/StructureBlock.vue'
import UnknownBlock from '@/pages/Modeling/Canvas/components/UnknownBlock.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'
import { reportOf } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

/**
 * 将原始报告块列表解析为组件可用的块对象。
 * @param raw 原始报告块数组
 */
function blocksOf(raw: Record<string, unknown>[]): ReportBlock[] {
  return reportOf({ blocks: raw }).blocks
}

// 行数漏斗示例报告块
const ROWS = {
  kind: 'rows',
  zone: 'step',
  port: 'frame',
  title: '丢缺失',
  tier: 0,
  payload: {
    before: 48,
    after: 48,
    dropped: 0,
    dropped_blank: 0,
    ratio_configured: null,
    ratio_actual: 1.0,
    funnel: [
      { name: '进来', value: 48, unit: '行', note: '' },
      {
        name: '被判缺失',
        value: 0,
        unit: '行',
        note: '判据列里有一个空就丢这行',
      },
      { name: '留下', value: 48, unit: '行', note: '' },
    ],
    by_column: [],
  },
}

// 列变化示例报告块
const COLUMNS = {
  kind: 'columns',
  zone: 'step',
  port: 'frame',
  title: '新增列',
  tier: 1,
  payload: {
    added: ['ts_hour'],
    removed: [],
    kept: 5,
    dtype_before: [],
    reason: '按业务时区 UTC+08:00 从每一行的时刻造了 1 列',
  },
}

// 单元格变化示例报告块
const CELLS = {
  kind: 'cells',
  zone: 'step',
  port: 'frame',
  title: '换了多少个数',
  tier: 0,
  payload: {
    by_column: [
      {
        key: '温度',
        changed: 48,
        low: null,
        high: null,
        samples: [20.0, 20.7],
      },
    ],
    notes: [
      {
        level: 'hint',
        text: 'μ 只在训练行上学、列统计却在整帧上算，所以缩放之后界面上这一列的均值不会正好是 0',
      },
    ],
  },
}

// 拟合参数示例报告块
const FITS = {
  kind: 'fits',
  zone: 'table',
  port: 'frame',
  title: '逐列尺度',
  tier: 1,
  payload: {
    method: 'zscore',
    train_rows: 48,
    total_rows: 48,
    by_column: [
      {
        key: '温度',
        params: { center: 23.9375, scale: 2.5465356368996686, fit_rows: 48 },
        skipped_reason: '',
      },
    ],
  },
}

// 分箱分布示例报告块
const BINS = {
  kind: 'bins',
  zone: 'charts',
  port: 'frame',
  title: '判据列的空值率',
  tier: 1,
  payload: {
    by_column: [
      {
        key: '温度',
        bins: [0.0],
        low: 0.0,
        high: 1.0,
        marks: [],
        off_axis: null,
      },
    ],
    is_primary: true,
    notes: [{ level: 'hint', text: '空的格一格都没有' }],
  },
}

// 步骤区时间轴告警示例报告块
const AXIS_STEP = {
  kind: 'axis',
  zone: 'step',
  port: 'frame',
  title: '时区口径',
  tier: 0,
  payload: {
    bucket_ms: null,
    tz_offset_minutes: 480,
    actual_since: '1970-01-01T00:00:00+00:00',
    actual_until: '1970-01-02T23:00:00+00:00',
    occupancy: [],
    gaps: [],
    segments: [],
    notes: [
      {
        level: 'alert',
        text: '小时 / 星期 / 月份都按业务时区 UTC+08:00 算，不按 UTC：口径差一个时区，这几列整体偏几个小时，而每个数看着都在正常范围里',
      },
    ],
  },
}

// 分项指标示例报告块
const BREAKDOWN = {
  kind: 'breakdown',
  zone: 'charts',
  port: 'metrics',
  title: '逐折分数',
  tier: 1,
  payload: {
    label: '每折的分：回归是 R²、分类是准确率',
    unit: '',
    score_kind: 'r2',
    baseline: 1.0,
    items: [
      { name: '第 1 折', value: 1.0 },
      { name: '第 2 折', value: 0.62 },
    ],
    is_primary: true,
  },
}

// 辅图区时间轴示例报告块
const AXIS_AUX = {
  kind: 'axis',
  zone: 'charts',
  port: 'metrics',
  title: '折布局',
  tier: 1,
  payload: {
    bucket_ms: null,
    tz_offset_minutes: 0,
    actual_since: null,
    actual_until: null,
    occupancy: [],
    gaps: [],
    segments: [
      {
        name: '第 1 折',
        since: 0,
        until: 12,
        test_since: 12,
        test_until: 24,
        train_rows: 12,
        test_rows: 12,
      },
    ],
    is_primary: false,
  },
}

// 模型结构示例报告块
const STRUCTURE = {
  kind: 'structure',
  zone: 'charts',
  port: 'frame',
  title: '解释方差与载荷',
  tier: 2,
  payload: {
    importances: [],
    ranges: [],
    tree: null,
    pdp: [],
    loadings: [
      [0.001706, 0.315203, 0.949023],
      [0.845153, -0.50773, 0.167115],
    ],
    explained: [0.998972, 0.001028],
    is_primary: true,
    loading_rows: ['pc1', 'pc2'],
    loading_columns: ['温度', '负荷', '能耗'],
    cumulative: [0.998972, 1.0],
    is_loadings_cut: false,
  },
}

// 全部示例报告块集合
const ALL = [
  ROWS,
  COLUMNS,
  CELLS,
  FITS,
  BINS,
  AXIS_STEP,
  BREAKDOWN,
  AXIS_AUX,
  STRUCTURE,
]

// 报告块类型与目标组件的映射表
const VIEWS = [
  ['rows', RowsBlock],
  ['columns', ColumnsBlock],
  ['cells', CellsBlock],
  ['fits', FitsBlock],
  ['bins', BinsBlock],
  ['axis', AxisBlock],
  ['breakdown', BreakdownBlock],
  ['structure', StructureBlock],
] as const

/** 八类报告块到专用视图组件的派发契约。 */
describe('八种块各自落到自己的画法上', () => {
  const wrapper = mount(ReportBlocks, { props: { blocks: blocksOf(ALL) } })

  /** 验证每类报告块均派发到对应的专用组件。 */
  it.each(VIEWS)('%s 那一块交给它自己的件', (_kind, view) => {
    expect(wrapper.findComponent(view).exists()).toBe(true)
  })

  /** 验证所有已知类型块均未落入未知块兜底组件。 */
  it('一块都没有掉回兜底的折叠原文', () => {
    expect(wrapper.findComponent(UnknownBlock).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('还没有专门的画法')
  })

  /** 验证传入的全部报告块均被完整渲染。 */
  it('九块真 payload 全摆出来，一块都没被静默丢掉', () => {
    expect(wrapper.findAll('[data-lane] > *')).toHaveLength(ALL.length)
  })
})

/** 图区主体位与辅图格的分配契约。 */
describe('对比图分主体位与辅图格', () => {
  const wrapper = mount(ReportBlocks, {
    props: { blocks: blocksOf([BREAKDOWN, AXIS_AUX, BINS, STRUCTURE]) },
  })

  /** 验证标记为主体的图表落入主体位。 */
  it('明写了是主体图的三张独占主体那一排', () => {
    const lead = wrapper.findAll('[data-lane="lead"] > *')

    expect(lead).toHaveLength(3)
    expect(wrapper.find('[data-lane="lead"]').text()).toContain('逐折分数')
  })

  /** 验证显式标记为非主体的图表落入辅图格。 */
  it('标了不是主体的那一张落进辅图格', () => {
    const aux = wrapper.find('[data-lane="aux"]')

    expect(wrapper.findAll('[data-lane="aux"] > *')).toHaveLength(1)
    expect(aux.text()).toContain('折布局')
  })

  /** 验证未声明主体标识的图表默认落入辅图格。 */
  it('一个字没标的图不顶到主体位，落进辅图格', () => {
    const bare = { ...BINS, payload: { by_column: [] } }
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([bare]) } })

    expect(one.find('[data-lane="lead"]').exists()).toBe(false)
    expect(one.find('[data-lane="aux"]').exists()).toBe(true)
  })

  /** 验证非图表区报告块使用单排布局。 */
  it('别的区不分两排，一排摆完', () => {
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([ROWS]) } })

    expect(one.find('[data-lane="flat"]').exists()).toBe(true)
    expect(one.find('[data-lane="lead"]').exists()).toBe(false)
  })
})

/** 报告块附带告警与口径提示的展示契约。 */
describe('块上挂的那几句话', () => {
  /** 验证时间轴报告块的告警文案完整展示。 */
  it('时间轴块上的告警整条摆出来', () => {
    const wrapper = mount(ReportBlocks, {
      props: { blocks: blocksOf([AXIS_STEP]) },
    })

    expect(wrapper.text()).toContain('按业务时区 UTC+08:00 算，不按 UTC')
  })

  /** 验证分布报告块的口径提示文案正常展示。 */
  it('分布块上的口径说明也摆出来', () => {
    const wrapper = mount(ReportBlocks, { props: { blocks: blocksOf([BINS]) } })

    expect(wrapper.text()).toContain('空的格一格都没有')
  })
})

/** 降档省略与补充说明的展示契约。 */
describe('降档留痕摆在块流里', () => {
  /** 验证被省略的报告块按标题在块流末尾列出。 */
  it('丢掉的块照标题点名，摆在块之后而不是整屏顶上', () => {
    const wrapper = mount(ReportBlocks, {
      props: { blocks: blocksOf([ROWS]), dropped: ['载荷热力', '前后叠图'] },
    })
    const marks = wrapper.findAll('[data-zone], .dt-ml-blocks__gone')

    expect(marks).toHaveLength(2)
    expect(marks[0]?.attributes('data-zone')).toBe('step')
    expect(marks[1]?.text()).toContain('载荷热力')
    expect(marks[1]?.text()).toContain('部分结果未随摘要保存')
  })

  /** 验证存在降档说明时展示完整说明文本。 */
  it('降到最后一档时后端那句说明也印出来', () => {
    const wrapper = mount(ReportBlocks, {
      props: {
        blocks: [],
        note: '这一步的讲解太大，只留下了每一步都有的那几行',
      },
    })

    expect(wrapper.text()).toContain('只留下了每一步都有的那几行')
  })

  /** 验证无省略与说明时不渲染占位留痕区。 */
  it('没有留痕时那一格整个不摆，不留一个空框', () => {
    const wrapper = mount(ReportBlocks, { props: { blocks: blocksOf([ROWS]) } })

    expect(wrapper.find('.dt-ml-blocks__gone').exists()).toBe(false)
  })
})
