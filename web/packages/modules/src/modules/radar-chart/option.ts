/** @fileoverview 雷达图配置生成模块，将归一化逐轴视图转换为图表网格、系列、图例、提示框及联动取值。 */
import {
  animationOpts,
  escapeHtml,
  legendStyle,
  resolvePalette,
  tooltipStyle,
  TRANSPARENT_BG,
  type ColorResolver,
  type OptionFragment,
} from '../../shared/chart/chartKit'
import type { ECOption } from '../../shared/chart/echarts'
import {
  seriesColor,
  withAlpha,
  withColor,
  type ChartTheme,
} from '../../shared/chart/theme'
import {
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
} from '../../shared/config'
import {
  axisText,
  buildCompareGroup,
  drawnAxes,
  notedAxes,
  ownReadings,
  readGroupNames,
  readRadarFormat,
  type AxisReading,
  type AxisView,
  type CompareGroup,
  type DrawnAxis,
  type GroupNames,
  type RadarFormat,
} from './axes'
import {
  PERCENT_FULL,
  RADAR_AREA_OPACITY_DEFAULT,
  RADAR_AREA_OPACITY_MAX,
  RADAR_AREA_OPACITY_MIN,
  RADAR_MIN_AXES,
  RADAR_SHAPE_VALUES,
  RADAR_SPLIT_DEFAULT,
  RADAR_SPLIT_MAX,
  RADAR_SPLIT_MIN,
  RADAR_STYLE_VALUES,
  type RadarShape,
  type RadarStyle,
} from './options'

const CENTER_X = '50%' // 雷达圆心水平位置
const CENTER_Y = '50%' // 无图例时的圆心垂直位置
const CENTER_Y_WITH_LEGEND = '46%' // 有图例时的圆心垂直位置
const RADIUS = '60%' // 雷达外圈半径比例

const LABEL_FONT_SIZE = 11 // 轴名与数据标签字号

const LINE_WIDTH = 2 // 系列描边宽度
const SYMBOL_SIZE = 4 // 顶点标记大小

const SPLIT_ALPHA = 0.6 // 网格分隔线透明度

const JOIN = ' ' // 提示框内轴名与数值分隔符

/**
 * 将数值限制在闭区间内。
 * @param value 待限制的数值
 * @param low 区间下限
 * @param high 区间上限
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 从图表回调参数中读取系列下标，缺失时返回 -1。
 * @param params 图元回调参数
 */
function seriesIndexOf(params: unknown): number {
  return readNumber(readRecord(params).seriesIndex, -1)
}

/** 包含原始读数与夹取后绘图值的单轴读数。 */
interface GroupReading extends AxisReading {
  plotted: number
}

/** 雷达图中的单个系列或状态图例项定义。 */
export interface RadarGroup {
  /** 系列与图例显示名称。 */
  name: string
  /** 点击时上抛的联动值，空串表示不上抛。 */
  emitValue: string
  /** 配对读数列表，null 表示仅用于图例说明。 */
  readings: GroupReading[] | null
  /** 系列颜色。 */
  color: string
  /** 图例文字是否置灰显示。 */
  isMuted: boolean
}

/**
 * 生成夹取到各轴量程内的绘图读数列表。
 * @param readings 配对读数列表
 */
function plotted(readings: readonly AxisReading[]): GroupReading[] {
  return readings.map((item) => ({
    ...item,
    plotted: clamp(item.value, item.axis.range.min, item.axis.range.max),
  }))
}

/**
 * 构建主系列分组数据。
 * @param axes 可绘制的指标轴列表
 * @param name 主系列名称
 * @param color 主系列颜色
 */
function ownGroup(
  axes: readonly DrawnAxis[],
  name: string,
  color: string,
): RadarGroup {
  return {
    name,
    emitValue: name,
    readings: plotted(ownReadings(axes)),
    color,
    isMuted: false,
  }
}

/**
 * 构建对比组分组数据，画不全时仅保留带原因的图例项。
 * @param compare 对比组评估结果
 * @param name 对比组名称
 * @param color 对比组颜色
 */
function compareGroupOf(
  compare: CompareGroup,
  name: string,
  color: string,
): RadarGroup {
  if (compare.note !== '') {
    return {
      name: `${name}（${compare.note}）`,
      emitValue: name,
      readings: null,
      color,
      isMuted: true,
    }
  }
  return {
    name,
    emitValue: name,
    readings: plotted(compare.readings),
    color,
    isMuted: false,
  }
}

/**
 * 构建异常指标轴的状态图例项。
 * @param view 异常指标轴视图
 * @param theme 当前主题色配置
 */
function noteGroupOf(view: AxisView, theme: ChartTheme): RadarGroup {
  return {
    name: view.legendName,
    emitValue: '',
    readings: null,
    color: theme.textMuted,
    isMuted: true,
  }
}

/**
 * 组装主系列、对比组及异常轴说明所需的全部图例分组。
 * @param views 全部指标轴视图
 * @param names 主系列与对比组名称
 * @param palette 已解析的色板
 * @param theme 当前主题色配置
 */
export function buildGroups(
  views: readonly AxisView[],
  names: GroupNames,
  palette: readonly string[],
  theme: ChartTheme,
): RadarGroup[] {
  const axes = drawnAxes(views)
  const compare = buildCompareGroup(axes)
  const groups = [ownGroup(axes, names.series, seriesColor(palette, 0))]
  if (compare.isConfigured) {
    groups.push(compareGroupOf(compare, names.compare, seriesColor(palette, 1)))
  }
  return groups.concat(notedAxes(views).map((view) => noteGroupOf(view, theme)))
}

/**
 * 将可绘制指标轴转换为雷达网格指示器配置。
 * @param axes 可绘制的指标轴列表
 */
function indicatorsOf(axes: readonly DrawnAxis[]): OptionFragment[] {
  return axes.map((axis) => ({
    name: axis.name,
    min: axis.range.min,
    max: axis.range.max,
  }))
}

/**
 * 构建雷达网格与坐标轴样式配置。
 * @param config 节点配置对象
 * @param axes 可绘制的指标轴列表
 * @param theme 当前主题色配置
 * @param centerY 圆心垂直位置
 */
function radarGrid(
  config: Record<string, unknown>,
  axes: readonly DrawnAxis[],
  theme: ChartTheme,
  centerY: string,
): OptionFragment {
  const shape: RadarShape = readEnum(
    config.shape,
    RADAR_SHAPE_VALUES,
    'polygon',
  )
  return {
    shape,
    center: [CENTER_X, centerY],
    radius: RADIUS,
    splitNumber: clamp(
      Math.round(readNumber(config.splitCount, RADAR_SPLIT_DEFAULT)),
      RADAR_SPLIT_MIN,
      RADAR_SPLIT_MAX,
    ),
    indicator: indicatorsOf(axes),
    axisName: { fontSize: LABEL_FONT_SIZE, ...withColor(theme.textMuted) },
    axisLine: { lineStyle: { ...withColor(theme.axisLine) } },
    splitLine: {
      lineStyle: {
        ...withColor(
          theme.cockpit
            ? theme.splitLine
            : withAlpha(theme.splitLine, SPLIT_ALPHA),
        ),
      },
    },
    splitArea: { show: false },
  }
}

/**
 * 生成数据标签格式化函数，展示原始读数与对应单位。
 * @param group 所属系列分组
 * @param format 整块数值格式配置
 */
function labelFormatter(
  group: RadarGroup,
  format: RadarFormat,
): (params: unknown) => string {
  return (params: unknown) => {
    const index = readNumber(readRecord(params).dimensionIndex, -1)
    const reading = group.readings?.[index]
    if (reading === undefined) return ''
    return axisText(reading.value, reading.axis, format)
  }
}

/**
 * 构建单个雷达系列配置。
 * @param group 所属系列分组
 * @param style 描边或填充样式
 * @param opts 标签开关、填充不透明度与数值格式
 */
function radarSeries(
  group: RadarGroup,
  style: RadarStyle,
  opts: { showLabel: boolean; areaOpacity: number; format: RadarFormat },
): OptionFragment {
  const paint = { ...withColor(group.color) }
  return {
    type: 'radar',
    name: group.name,
    symbol: 'circle',
    symbolSize: SYMBOL_SIZE,
    itemStyle: paint,
    lineStyle: { width: LINE_WIDTH, ...paint },
    ...(style === 'area'
      ? { areaStyle: { opacity: opts.areaOpacity, ...paint } }
      : {}),
    label: opts.showLabel
      ? {
          show: true,
          fontSize: LABEL_FONT_SIZE,
          ...withColor(group.color),
          formatter: labelFormatter(group, opts.format),
        }
      : { show: false },
    data:
      group.readings === null
        ? []
        : [
            {
              name: group.name,
              value: group.readings.map((item) => item.plotted),
            },
          ],
  }
}

/**
 * 生成提示框内容格式化函数，展示分组名称与各轴读数。
 * @param groups 全部系列分组
 * @param format 整块数值格式配置
 */
function tooltipFormatter(
  groups: readonly RadarGroup[],
  format: RadarFormat,
): (params: unknown) => string {
  return (params: unknown) => {
    const group = groups[seriesIndexOf(params)]
    if (group === undefined || group.readings === null) return ''
    const rows = group.readings.map(
      (item) =>
        `${escapeHtml(item.axis.name)}${JOIN}` +
        escapeHtml(axisText(item.value, item.axis, format)),
    )
    return [escapeHtml(group.name), ...rows].join('<br/>')
  }
}

/**
 * 生成图例条目名称与配色列表。
 * @param groups 全部系列分组
 * @param theme 当前主题色配置
 */
function legendData(
  groups: readonly RadarGroup[],
  theme: ChartTheme,
): OptionFragment[] {
  return groups.map((group) => ({
    name: group.name,
    textStyle: {
      ...withColor(group.isMuted ? theme.textMuted : theme.text),
    },
    itemStyle: { ...withColor(group.color) },
  }))
}

/**
 * 解析点击图元对应的系列联动值，未命中有效系列时返回空串。
 * @param config 节点配置对象
 * @param views 全部指标轴视图
 * @param params 图元点击回调参数
 */
export function pickedGroupValue(
  config: Record<string, unknown>,
  views: readonly AxisView[],
  params: unknown,
): string {
  const names = readGroupNames(config)
  const compare = buildCompareGroup(drawnAxes(views))
  const ordered = compare.isConfigured
    ? [names.series, names.compare]
    : [names.series]
  return ordered[seriesIndexOf(params)] ?? ''
}

/**
 * 提取各系列共用的标签开关、填充不透明度与数值格式。
 * @param config 节点配置对象
 */
function seriesOptsOf(config: Record<string, unknown>): {
  showLabel: boolean
  areaOpacity: number
  format: RadarFormat
} {
  return {
    showLabel: readBoolean(config.showValueLabel, false),
    areaOpacity:
      clamp(
        readNumber(config.areaOpacity, RADAR_AREA_OPACITY_DEFAULT),
        RADAR_AREA_OPACITY_MIN,
        RADAR_AREA_OPACITY_MAX,
      ) / PERCENT_FULL,
    format: readRadarFormat(config),
  }
}

/**
 * 构建提示框与图例配置片段。
 * @param config 节点配置对象
 * @param groups 全部系列分组
 * @param theme 当前主题色配置
 */
function chromeOf(
  config: Record<string, unknown>,
  groups: readonly RadarGroup[],
  theme: ChartTheme,
): OptionFragment {
  const format = readRadarFormat(config)
  return {
    tooltip: readBoolean(config.showTooltip, true)
      ? {
          trigger: 'item',
          ...tooltipStyle(theme),
          formatter: tooltipFormatter(groups, format),
        }
      : { show: false },
    legend: readBoolean(config.showLegend, true)
      ? legendStyle(theme, {
          data: legendData(groups, theme),
          selectedMode: false,
        })
      : { show: false },
  }
}

/**
 * 生成完整的多维雷达图渲染配置。
 * @param config 节点配置对象
 * @param views 全部指标轴视图
 * @param theme 当前主题色配置
 * @param resolve 颜色变量解析函数
 */
export function buildRadarOption(
  config: Record<string, unknown>,
  views: readonly AxisView[],
  theme: ChartTheme,
  resolve: ColorResolver,
): ECOption {
  const base = { ...TRANSPARENT_BG, ...animationOpts(config) }
  const axes = drawnAxes(views)
  if (axes.length < RADAR_MIN_AXES) return base
  const groups = buildGroups(
    views,
    readGroupNames(config),
    resolvePalette(config, theme, resolve),
    theme,
  )
  const style: RadarStyle = readEnum(
    config.chartStyle,
    RADAR_STYLE_VALUES,
    'area',
  )
  const seriesOpts = seriesOptsOf(config)
  const centerY = readBoolean(config.showLegend, true)
    ? CENTER_Y_WITH_LEGEND
    : CENTER_Y
  return {
    ...base,
    ...chromeOf(config, groups, theme),
    radar: radarGrid(config, axes, theme, centerY),
    series: groups.map((group) => radarSeries(group, style, seriesOpts)),
  }
}
