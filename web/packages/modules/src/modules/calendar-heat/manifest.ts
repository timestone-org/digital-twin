/**
 * @fileoverview 日历热力图模块清单，定义配置项、数据绑定槽、校验规则与联动能力。
 */
import type { BindingView } from '@dt/contracts'

import { defineModule } from '../../registry'
import { readTrimmedText } from '../../shared/config'
import {
  animationFields,
  chartStyleField,
  GROUP,
  titleField,
  tooltipFields,
} from '../../shared/chart/chart-config'
import {
  CALENDAR_EMPTY_TEXT,
  DAY_SERIES_FIELD,
  DAY_SLOT_KEY,
  METRIC_ITEMS_KEY,
  dayFormatterOf,
  metricRowCounts,
  metricRowLabels,
  validateTimezoneConfig,
} from './days'
import {
  CALENDAR_STYLES,
  CELL_GAP_DEFAULT,
  CELL_GAP_MAX,
  CELL_GAP_MIN,
  COLOR_SCALES,
  DAY_AGGREGATE_DEFAULT,
  DAY_AGGREGATES,
  MAX_METRICS,
} from './options'
import { CALENDAR_HEAT_PRESETS } from './presets'

// 预览用历史采样序列
const PREVIEW_POINTS = [
  { t: 1767499200000, v: 820 },
  { t: 1767844800000, v: 1180 },
  { t: 1768276800000, v: 640 },
  { t: 1768795200000, v: 1460 },
  { t: 1769313600000, v: 990 },
  { t: 1770004800000, v: 1320 },
  { t: 1770609600000, v: 460 },
  { t: 1771300800000, v: 1510 },
  { t: 1771905600000, v: 880 },
  { t: 1772510400000, v: 1240 },
]

const PREVIEW_LAST = 1240 // 预览序列末值

/**
 * 读取归档绑定的显式分桶时区。
 * @param binding 数据绑定配置
 */
function archiveTimezone(binding: BindingView): string {
  const detail = binding.detailJson
  if (
    binding.sourceKind !== 'archive' ||
    detail === null ||
    !('timezone' in detail)
  ) {
    return ''
  }
  return readTrimmedText(detail.timezone)
}

/**
 * 校验归档绑定分桶时区与模块时区的一致性。
 * @param config 模块配置
 * @param bindings 模块绑定列表
 */
function validateBindingTimezones(
  config: Record<string, unknown>,
  bindings: readonly BindingView[],
): readonly string[] {
  const zones = [
    ...new Set(
      bindings
        .map(archiveTimezone)
        .filter((zone) => zone !== '' && dayFormatterOf(zone) !== null),
    ),
  ]
  if (zones.length === 0) return []
  const moduleZone = readTrimmedText(config.timezone)
  if (moduleZone === '') {
    return [`模块时区必须显式设为点位历史分桶时区 ${zones.join('、')}`]
  }
  const mismatched = zones.filter((zone) => zone !== moduleZone)
  return mismatched.length === 0
    ? []
    : [
        `点位历史分桶时区 ${mismatched.join('、')} 必须与模块时区 ${moduleZone} 一致`,
      ]
}

export default defineModule({
  type: 'calendar-heat',
  description:
    '日历热力适合分析每日能耗、达标率或产量等长周期指标，支持日历与月日矩阵两种布局；日内趋势应选择趋势曲线。模块使用数组槽 `dayValues`，每行的 `series` 接收历史序列，并按配置的时区和逐日归并方式生成每日数值。多项指标共用色阶，因此应保持相同量纲；色阶上下限可自动计算或固定。历史取数触顶时会标明实际覆盖区间，避免将未返回日期误判为停机。',
  displayName: '日历热力',
  category: '图表',
  icon: 'calendar',
  keywords: [
    'calendar',
    'heatmap',
    'heat',
    'rili',
    'relitu',
    '日历',
    '热力',
    '热力图',
    '日历图',
    '每日',
    '长周期',
    '分布',
    '打卡',
  ],
  defaultSize: { width: 480, height: 300, minWidth: 240, minHeight: 160 },
  configPresets: CALENDAR_HEAT_PRESETS,
  validateConfig: validateTimezoneConfig,
  validateBindings: validateBindingTimezones,
  contentKeys: [
    'title',
    METRIC_ITEMS_KEY,
    'emptyText',
    'timezone',
    'minValue',
    'maxValue',
  ],
  configSchema: [
    ...titleField(),
    {
      key: METRIC_ITEMS_KEY,
      label: '指标',
      type: 'array',
      group: GROUP.data,
      help: '每项对应一个绑定行和一张日历。删除中间项会使后续绑定索引前移；多项指标共用色阶，应保持相同量纲。',
      itemLabelKey: 'name',
      minItems: 1,
      maxItems: MAX_METRICS,
      default: [
        { name: '指标 1', unit: '', dayAggregate: DAY_AGGREGATE_DEFAULT },
      ],
      span: 'full',
      itemSchema: [
        {
          key: 'name',
          group: '指标与聚合',
          label: '名称',
          type: 'string',
          span: 'half',
          default: '',
          placeholder: '留空则按「第 N 张」称呼',
          help: '用于日历标题和联动值。留空时不触发分项联动；重名项在标题中自动追加序号，联动仍使用原名称。',
        },
        {
          key: 'unit',
          group: '读数格式',
          label: '单位',
          type: 'string',
          span: 'half',
          default: '',
          placeholder: '例如：kWh',
          help: '用于标题和提示框；首尾空格保持不变。',
        },
        {
          key: 'precision',
          group: '读数格式',
          label: '小数位',
          type: 'number',
          min: 0,
          max: 6,
          step: 1,
          help: '留空时自动保留最多 2 位小数。',
        },
        {
          key: 'dayAggregate',
          group: '指标与聚合',
          label: '日聚合方式',
          type: 'enum',
          default: DAY_AGGREGATE_DEFAULT,
          options: [...DAY_AGGREGATES],
          help: '将同一自然日内的采样合成为一个值。增量数据通常选求和，累计表底选末值或最大值，瞬时量选平均；应与绑定侧的取点间隔及聚合方式保持一致。',
        },
      ],
    },
    {
      key: 'emptyText',
      label: '无数据提示',
      type: 'string',
      group: GROUP.data,
      default: CALENDAR_EMPTY_TEXT,
      span: 'half',
      help: '未配置任何数据来源时显示；已配置但取数失败时显示逐项原因。',
    },
    {
      key: 'timezone',
      label: '时区',
      type: 'string',
      group: GROUP.data,
      default: '',
      span: 'half',
      placeholder: '留空跟随浏览器本地时区',
      help: '用于确定自然日边界的 IANA 时区，例如 Asia/Shanghai。点位历史设置分桶时区时，两处必须一致；无效值会阻止渲染。',
    },
    ...chartStyleField(
      [...CALENDAR_STYLES],
      'calendar',
      '日历按周排列，便于观察工作日和周末。月日矩阵将各月排成行，便于比较不同月份的同一天。',
    ),
    {
      key: 'colorScale',
      label: '色阶',
      type: 'enum',
      group: GROUP.style,
      default: 'sequential',
      span: 'half',
      options: [...COLOR_SCALES],
      help: '顺序色阶适用于单向数值；发散色阶仅适用于具有正负方向的偏差类数据。',
    },
    {
      key: 'minValue',
      label: '色阶下限',
      type: 'number',
      group: GROUP.style,
      step: 1,
      span: 'half',
      help: '留空时按当前数据自动计算。若需跨日期比较颜色深浅，请固定上下限。',
    },
    {
      key: 'maxValue',
      label: '色阶上限',
      type: 'number',
      group: GROUP.style,
      step: 1,
      span: 'half',
      help: '留空时按当前数据自动计算；上下限颠倒时按数值顺序归一。',
    },
    {
      key: 'cellGap',
      label: '单元格间距（px）',
      type: 'number',
      group: GROUP.style,
      default: CELL_GAP_DEFAULT,
      min: CELL_GAP_MIN,
      max: CELL_GAP_MAX,
      step: 1,
      span: 'half',
      help: '使用分隔线色绘制单元格间距；设为 0 时需通过提示框识别日期边界。',
    },
    ...tooltipFields(),
    ...animationFields(),
  ],
  bindings: [
    {
      key: DAY_SLOT_KEY,
      label: '逐日序列',
      dataType: 'number',
      isArray: true,
      isEntityPinned: true,
      arrayFields: [
        {
          key: DAY_SERIES_FIELD,
          label: '历史序列',
          dataType: 'number',
          isTimeSeries: true,
        },
      ],
    },
  ],
  ownsStatusDisplay: true,
  emitsInteractions: true,
  hostClickable: true,
  bindingRowLabels: metricRowLabels,
  bindingRowCounts: metricRowCounts,
  preview: {
    config: {
      [METRIC_ITEMS_KEY]: [{ name: '每日能耗', unit: 'kWh' }],
    },
    values: {
      [DAY_SLOT_KEY]: [
        { [DAY_SERIES_FIELD]: PREVIEW_LAST, seriesPoints: PREVIEW_POINTS },
      ],
    },
  },
  component: () => import('./Component.vue'),
})
