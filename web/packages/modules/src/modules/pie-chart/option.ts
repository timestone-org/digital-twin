/** @fileoverview pie-chart 图表配置生成，输出扇区、图例、提示框及中心读数。 */
import {
  animationOpts,
  escapeHtml,
  legendStyle,
  resolvePalette,
  tooltipStyle,
  TRANSPARENT_BG,
  valueText,
  type ColorResolver,
  type OptionFragment,
} from '../../shared/chart/chartKit'
import type { ECOption } from '../../shared/chart/echarts'
import {
  resolveColor,
  seriesColor,
  withColor,
  type ChartTheme,
} from '../../shared/chart/theme'
import {
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readTrimmedText,
} from '../../shared/config'
import {
  PIE_CENTER_LABELS,
  PIE_CENTER_LABEL_FONT_SIZE_DEFAULT,
  PIE_CENTER_LABEL_FONT_SIZE_MAX,
  PIE_CENTER_LABEL_FONT_SIZE_MIN,
  PIE_CENTER_TEXT_VALUES,
  PIE_INNER_RADIUS_DEFAULT,
  PIE_LEGEND_POSITION_VALUES,
  PIE_MIN_RING,
  PIE_OUTER_RADIUS_DEFAULT,
  PIE_OUTER_RADIUS_MIN,
  PIE_RADIUS_MAX,
  PIE_RADIUS_MIN,
  PIE_STYLE_VALUES,
  SLICE_RADIUS_MAX,
  type PieCenterText,
  type PieStyle,
} from './options'
import { readPieFormat, type SliceView } from './slices'

const CENTER_X = '50%' // 默认圆心横坐标
const CENTER_Y = '50%' // 默认圆心纵坐标
const CENTER_Y_WITH_LEGEND = '45%' // 带底部图例时的圆心纵坐标
const SIDE_LEGEND_START = 56 // 右侧图例起始百分比位置
const SIDE_LEGEND_CENTER_X = `${SIDE_LEGEND_START / 2}%` // 带右侧图例时的圆心横坐标
const SIDE_LEGEND_DIAGRAM_RIGHT = `${100 - SIDE_LEGEND_START}%` // 带右侧图例时的图形右侧留白

const MIN_CANVAS_WIDTH = 148 // 窄画布布局下的参考图例宽度
const NARROW_LEGEND_HEIGHT = 42 // 窄画布下方图例高度百分比

// 右侧图例的响应式布局配置
const SIDE_LEGEND_LAYOUT = {
  legend: {
    left: `${SIDE_LEGEND_START}%`,
    width: '42%',
    height: '84%',
    top: 'middle',
    bottom: 'auto',
    padding: 5,
    itemGap: 11,
  },
  series: { right: SIDE_LEGEND_DIAGRAM_RIGHT, bottom: 0 },
  title: { left: SIDE_LEGEND_CENTER_X, top: CENTER_Y },
}

// 窄画布下方图例的响应式布局配置
const NARROW_LEGEND_LAYOUT = {
  legend: {
    left: '2%',
    width: '96%',
    height: `${NARROW_LEGEND_HEIGHT}%`,
    top: 'auto',
    bottom: 0,
    padding: 0,
    itemGap: 4,
  },
  series: { right: 0, bottom: `${NARROW_LEGEND_HEIGHT}%` },
  title: { left: CENTER_X, top: `${(100 - NARROW_LEGEND_HEIGHT) / 2}%` },
}

const LABEL_FONT_SIZE = 11 // 扇区标签字号
const CENTER_FONT_SIZE = 22 // 环心主读数字号

const JOIN = ' · ' // 读数与占比间的分隔符

/**
 * 将数值限制在指定闭区间内。
 * @param value 待限制的数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 提取图表回调参数中的数据项下标。
 * @param params 图表回调参数
 */
function indexOf(params: unknown): number {
  return readNumber(readRecord(params).dataIndex, -1)
}

/**
 * 解析扇区颜色，优先使用固定色，否则按文档序取色板。
 * @param view 扇区视图数据
 * @param palette 已解析的主题色板
 * @param resolve 主题变量解析函数
 */
function colorOf(
  view: SliceView,
  palette: readonly string[],
  resolve: ColorResolver,
): string {
  return resolveColor(view.color, resolve) || seriesColor(palette, view.index)
}

/**
 * 计算扇区的内外半径百分比配置。
 * @param config 模块配置对象
 * @param style 图表几何样式
 */
function radiusOf(
  config: Record<string, unknown>,
  style: PieStyle,
): [string, string] {
  const outer = clamp(
    readNumber(config.outerRadius, PIE_OUTER_RADIUS_DEFAULT),
    PIE_OUTER_RADIUS_MIN,
    PIE_RADIUS_MAX,
  )
  if (style === 'pie') return ['0%', `${String(outer)}%`]
  const wanted = clamp(
    readNumber(config.innerRadius, PIE_INNER_RADIUS_DEFAULT),
    PIE_RADIUS_MIN,
    PIE_RADIUS_MAX,
  )
  const inner = Math.min(wanted, Math.max(outer - PIE_MIN_RING, PIE_RADIUS_MIN))
  return [`${String(inner)}%`, `${String(outer)}%`]
}

/**
 * 创建扇区外部标签格式化函数。
 * @param views 扇区视图列表
 */
function labelFormatter(
  views: readonly SliceView[],
): (params: unknown) => string {
  return (params: unknown) => {
    const view = views[indexOf(params)]
    if (view === undefined || view.value === null) return ''
    const tail = view.shareText === '' ? '' : `${JOIN}${view.shareText}`
    return `${view.legendName}\n${view.text}${tail}`
  }
}

/**
 * 创建提示框内容格式化函数并对自由文本做转义。
 * @param views 扇区视图列表
 */
function tooltipFormatter(
  views: readonly SliceView[],
): (params: unknown) => string {
  return (params: unknown) => {
    const view = views[indexOf(params)]
    if (view === undefined) return ''
    if (view.value === null) return escapeHtml(view.legendName)
    const tail =
      view.shareText === '' ? '' : `${JOIN}${escapeHtml(view.shareText)}`
    return `${escapeHtml(view.legendName)}<br/>${escapeHtml(view.text)}${tail}`
  }
}

/**
 * 获取被点击扇区对应的联动值。
 * @param views 扇区视图列表
 * @param params 图元点击回调参数
 */
export function pickedSliceValue(
  views: readonly SliceView[],
  params: unknown,
): string {
  return views[indexOf(params)]?.emitValue ?? ''
}

/**
 * 生成图例条目名称与配色配置。
 * @param views 扇区视图列表
 * @param theme 当前主题配色
 * @param palette 已解析的主题色板
 * @param resolve 主题变量解析函数
 */
function legendData(
  views: readonly SliceView[],
  theme: ChartTheme,
  palette: readonly string[],
  resolve: ColorResolver,
): OptionFragment[] {
  return views.map((view) => ({
    name: view.legendName,
    textStyle: {
      ...withColor(view.state === 'error' ? theme.textMuted : theme.text),
    },
    itemStyle: {
      ...withColor(
        view.value === null ? theme.textMuted : colorOf(view, palette, resolve),
      ),
    },
  }))
}

/** 环心派生读数的文本与说明标签。 */
interface CenterReadout {
  text: string
  label: string
}

/**
 * 计算环心派生读数，无有效值或实心饼样式时返回 null。
 * @param config 模块配置对象
 * @param style 图表几何样式
 * @param numbers 有效扇区数值列表
 */
function centerReadout(
  config: Record<string, unknown>,
  style: PieStyle,
  numbers: readonly number[],
): CenterReadout | null {
  const mode: PieCenterText = readEnum(
    config.centerText,
    PIE_CENTER_TEXT_VALUES,
    'none',
  )
  if (mode === 'none' || style === 'pie' || numbers.length === 0) return null
  const sum = numbers.reduce((total, item) => total + item, 0)
  if (sum <= 0) return null
  const format = readPieFormat(config)
  const unit = readTrimmedText(config.centerUnit)
  if (mode === 'count') {
    return {
      text: valueText(numbers.length, 0),
      label: PIE_CENTER_LABELS[mode],
    }
  }
  const value = mode === 'sum' ? sum : Math.max(...numbers)
  return {
    text: valueText(value, format.precision, unit || format.unit),
    label: PIE_CENTER_LABELS[mode],
  }
}

/**
 * 生成环心读数标题组件配置。
 * @param readout 环心读数内容
 * @param theme 当前主题配色
 * @param centerY 圆心纵坐标
 * @param centerX 圆心横坐标
 * @param config 模块配置对象
 */
function centerTitle(
  readout: CenterReadout,
  theme: ChartTheme,
  centerY: string,
  centerX: string,
  config: Record<string, unknown>,
): OptionFragment {
  return {
    text: readout.text,
    subtext: readout.label,
    left: centerX,
    top: centerY,
    textAlign: 'center',
    textVerticalAlign: 'middle',
    textStyle: { fontSize: CENTER_FONT_SIZE, ...withColor(theme.text) },
    subtextStyle: {
      fontSize: clamp(
        readNumber(
          config.centerLabelFontSize,
          PIE_CENTER_LABEL_FONT_SIZE_DEFAULT,
        ),
        PIE_CENTER_LABEL_FONT_SIZE_MIN,
        PIE_CENTER_LABEL_FONT_SIZE_MAX,
      ),
      ...withColor(theme.textMuted),
    },
  }
}

/** 当前帧共享的几何布局与取色上下文。 */
interface PieLayout {
  style: PieStyle
  centerX: string
  centerY: string
  flatSideLegend: boolean
  colorOf: (view: SliceView) => string
}

/**
 * 生成主扇区系列配置。
 * @param config 模块配置对象
 * @param theme 当前主题配色
 * @param views 扇区视图列表
 * @param layout 几何布局与取色上下文
 */
function pieSeries(
  config: Record<string, unknown>,
  theme: ChartTheme,
  views: readonly SliceView[],
  layout: PieLayout,
): OptionFragment {
  const showLabel = readBoolean(config.showValueLabel, true)
  const radius = readNumber(config.sliceRadius, theme.cockpit ? 8 : 0)
  return {
    type: 'pie',
    radius: radiusOf(config, layout.style),
    center: [layout.flatSideLegend ? CENTER_X : layout.centerX, layout.centerY],
    ...(layout.flatSideLegend ? { right: SIDE_LEGEND_DIAGRAM_RIGHT } : {}),
    itemStyle: {
      borderRadius:
        layout.style === 'pie' ? 0 : clamp(radius, 0, SLICE_RADIUS_MAX),
    },
    ...(layout.style === 'rose' ? { roseType: 'radius' } : {}),
    avoidLabelOverlap: true,
    stillShowZeroSum: false,
    emptyCircleStyle: { ...withColor(theme.splitLine) },
    label: showLabel
      ? {
          show: true,
          position: 'outside',
          fontSize: LABEL_FONT_SIZE,
          ...withColor(theme.textMuted),
          formatter: labelFormatter(views),
        }
      : { show: false },
    labelLine: {
      show: showLabel,
      lineStyle: { ...withColor(theme.axisLine) },
    },
    data: views.map((view) => ({
      name: view.legendName,
      value: view.value,
      itemStyle: {
        ...withColor(
          view.value === null ? theme.textMuted : layout.colorOf(view),
        ),
      },
      ...(view.value === null
        ? { label: { show: false }, labelLine: { show: false } }
        : {}),
    })),
  }
}

/**
 * 生成倾斜厚环的多层叠加系列配置。
 * @param face 顶层交互扇区系列配置
 * @param views 扇区视图列表
 * @param layout 几何布局与取色上下文
 */
function raisedLayers(
  face: OptionFragment,
  views: readonly SliceView[],
  layout: PieLayout,
) {
  const data = views.map((view) => ({
    name: view.legendName,
    value: view.value,
    itemStyle: { color: layout.colorOf(view), opacity: 0.48 },
  }))
  return [
    ...['52%', '50%', '48%'].map((y) => ({
      ...face,
      center: [layout.centerX, y],
      silent: true,
      animation: false,
      data,
      label: { show: false },
      labelLine: { show: false },
      tooltip: { show: false },
      emphasis: { disabled: true },
    })),
    face,
  ]
}

/**
 * 创建右侧图例的文本格式化函数。
 * @param views 扇区视图列表
 * @param flat 是否为平面右侧图例模式
 */
function sideLegendFormatter(
  views: readonly SliceView[],
  flat: boolean,
): (name: string) => string {
  const labels = new Map(views.map((view) => [view.legendName, view]))
  return (name) => {
    const view = labels.get(name)
    if (!view) return name
    if (!flat) return view.value === null ? name : name + '    ' + view.text
    if (view.value !== null) return view.text + JOIN + name
    const suffix = `（${view.note}）`
    return view.note + JOIN + name.slice(0, -suffix.length)
  }
}

/**
 * 生成右侧图例布局与文本样式配置。
 * @param views 扇区视图列表
 * @param theme 当前主题配色
 * @param flat 是否为平面右侧图例模式
 */
function sideLegend(
  views: readonly SliceView[],
  theme: ChartTheme,
  flat: boolean,
): OptionFragment {
  return {
    orient: 'vertical',
    left: `${SIDE_LEGEND_START}%`,
    right: 4,
    top: 'middle',
    bottom: 'auto',
    itemGap: 11,
    textStyle: { fontSize: 16, ...withColor(theme.text) },
    itemWidth: 8,
    itemHeight: 8,
    icon: 'circle',
    formatter: sideLegendFormatter(views, flat),
  }
}

/**
 * 生成随容器宽度切换的图例与圆心响应式规则。
 * @param theme 当前主题配色
 * @param hasCenter 是否显示环心读数
 */
function sideLegendMedia(theme: ChartTheme, hasCenter: boolean) {
  return [
    { minWidth: 0, fontSize: 11 },
    { minWidth: 240, fontSize: 14 },
    { minWidth: 340, fontSize: 16 },
    { minWidth: 560, fontSize: 16 },
  ].map(({ minWidth, fontSize }) => {
    const narrow = minWidth === 0
    const layout = narrow ? NARROW_LEGEND_LAYOUT : SIDE_LEGEND_LAYOUT
    const legendWidth = narrow
      ? MIN_CANVAS_WIDTH
      : Math.floor((minWidth * (100 - SIDE_LEGEND_START)) / 100)
    return {
      query: { minWidth },
      option: {
        legend: {
          ...layout.legend,
          textStyle: {
            fontSize,
            ...withColor(theme.text),
            width: legendWidth - 20,
            overflow: 'truncate',
          },
        },
        series: [layout.series],
        ...(hasCenter ? { title: layout.title } : {}),
      },
    }
  })
}

/**
 * 计算图表样式与图例位置对应的圆心坐标和侧栏模式。
 * @param style 图表几何样式
 * @param showLegend 是否显示图例
 * @param configuredPosition 配置的图例位置
 */
function piePosition(
  style: PieStyle,
  showLegend: boolean,
  configuredPosition: unknown,
): Pick<PieLayout, 'centerX' | 'centerY' | 'flatSideLegend'> {
  if (style === 'raised') {
    return {
      centerX: showLegend ? SIDE_LEGEND_CENTER_X : CENTER_X,
      centerY: CENTER_Y_WITH_LEGEND,
      flatSideLegend: false,
    }
  }
  const position = readEnum(
    configuredPosition,
    PIE_LEGEND_POSITION_VALUES,
    'bottom',
  )
  const flatSideLegend = showLegend && position === 'right'
  return {
    centerX: flatSideLegend ? SIDE_LEGEND_CENTER_X : CENTER_X,
    centerY: showLegend && !flatSideLegend ? CENTER_Y_WITH_LEGEND : CENTER_Y,
    flatSideLegend,
  }
}

/**
 * 生成完整图例组件配置并禁用交互切换。
 * @param views 扇区视图列表
 * @param theme 当前主题配色
 * @param palette 已解析的主题色板
 * @param resolve 主题变量解析函数
 * @param layout 几何布局与取色上下文
 */
function pieLegend(
  views: readonly SliceView[],
  theme: ChartTheme,
  palette: readonly string[],
  resolve: ColorResolver,
  layout: PieLayout,
): OptionFragment {
  return {
    ...legendStyle(theme, {
      data: legendData(views, theme, palette, resolve),
      selectedMode: false,
    }),
    ...(layout.style === 'raised' || layout.flatSideLegend
      ? sideLegend(views, theme, layout.flatSideLegend)
      : {}),
    ...(layout.flatSideLegend ? { width: '42%', height: '84%' } : {}),
  }
}

/**
 * 构建构成环图的完整图表配置对象。
 * @param config 模块配置对象
 * @param views 扇区视图列表
 * @param theme 当前主题配色
 * @param resolve 主题变量解析函数
 */
export function buildPieOption(
  config: Record<string, unknown>,
  views: readonly SliceView[],
  theme: ChartTheme,
  resolve: ColorResolver,
): ECOption {
  const style: PieStyle = readEnum(config.chartStyle, PIE_STYLE_VALUES, 'donut')
  const palette = resolvePalette(config, theme, resolve)
  const showLegend = readBoolean(config.showLegend, true)
  const shelf = style === 'raised'
  const numbers = views
    .map((view) => view.value)
    .filter((value): value is number => value !== null)
  const readout = centerReadout(config, style, numbers)
  const layout: PieLayout = {
    style,
    ...piePosition(style, showLegend, config.legendPosition),
    colorOf: (view: SliceView) => colorOf(view, palette, resolve),
  }
  const face = pieSeries(config, theme, views, layout)
  return {
    ...TRANSPARENT_BG,
    ...animationOpts(config),
    ...(readout === null
      ? {}
      : {
          title: centerTitle(
            readout,
            theme,
            layout.centerY,
            layout.centerX,
            config,
          ),
        }),
    tooltip: readBoolean(config.showTooltip, true)
      ? {
          trigger: 'item',
          ...tooltipStyle(theme),
          formatter: tooltipFormatter(views),
        }
      : { show: false },
    legend: showLegend
      ? pieLegend(views, theme, palette, resolve, layout)
      : { show: false },
    ...(layout.flatSideLegend
      ? { media: sideLegendMedia(theme, readout !== null) }
      : {}),
    series: shelf ? raisedLayers(face, views, layout) : [face],
  }
}
