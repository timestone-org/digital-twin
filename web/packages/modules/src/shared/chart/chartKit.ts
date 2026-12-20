/**
 * @fileoverview 图表族共用的纯函数配置片段构建器，提供数值格式化、坐标轴、图例、
 * 提示框、渐变、参考线、缩放与色板解析能力。
 */
import { readArray, readNumber, readRecord, readText } from '../config'
import { NO_DATA, isPresent } from '../format'
import type { ECOption } from './echarts'
import {
  divergingStops,
  resolveColor,
  sequentialStops,
  withAlpha,
  withColor,
  type ChartTheme,
} from './theme'

/** CSS 变量名到实际色值的解析函数；取不到时返回空串。 */
export type ColorResolver = (name: string) => string

/** 可 spread 进 option 的属性袋。 */
export type OptionFragment = Record<string, unknown>

/** 图表配置生成函数签名。 */
export type ChartBuild = (
  theme: ChartTheme,
  resolve: ColorResolver,
  full: boolean,
) => ECOption

/**
 * 将小数位限制在 [0, 6] 范围内。
 * @param precision 配置的小数位
 */
function clampPrecision(precision: number | null | undefined): number {
  if (precision == null || !Number.isFinite(precision)) return 2
  return Math.min(6, Math.max(0, Math.trunc(precision)))
}

/**
 * 将数值格式化为带单位的文本；缺值时返回占位符。
 * @param value 原始数值
 * @param precision 小数位，为 null 时最多保留 2 位
 * @param unit 单位后缀
 */
export function valueText(
  value: unknown,
  precision: number | null,
  unit = '',
): string {
  if (!isPresent(value)) return NO_DATA
  const base = value.toLocaleString('en-US', {
    maximumFractionDigits: clampPrecision(precision),
    useGrouping: false,
  })
  return `${base}${unit}`
}

/**
 * 对提示框文本进行 HTML 转义；非字符串与数字类型返回空串。
 * @param raw 待转义的值
 */
export function escapeHtml(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return ''
  const table: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }
  return String(raw).replace(/[&<>"']/g, (char) => table[char] ?? char)
}

/**
 * 构建提示框基础样式。
 * @param theme 当前主题色
 * @param opts 字号配置
 */
export function tooltipStyle(
  theme: ChartTheme,
  opts: { fontSize?: number } = {},
): OptionFragment {
  return {
    backgroundColor: theme.tooltipBg || undefined,
    borderColor: theme.tooltipBorder || undefined,
    borderWidth: theme.tooltipBorder ? 1 : 0,
    textStyle: { fontSize: opts.fontSize ?? 12, ...withColor(theme.text) },
    ...(theme.cockpit
      ? {
          confine: true,
          borderRadius: 10,
          extraCssText:
            'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);',
        }
      : {}),
  }
}

/** 图例的位置与朝向覆盖。 */
export interface LegendOptions {
  bottom?: number
  top?: number
  left?: number | string
  right?: number | string
  orient?: 'horizontal' | 'vertical'
  data?: unknown[]
  selectedMode?: boolean
  fontSize?: number
}

/**
 * 构建图例样式，默认底部横向滚动。
 * @param theme 当前主题色
 * @param opts 位置、朝向与数据配置
 */
export function legendStyle(
  theme: ChartTheme,
  opts: LegendOptions = {},
): OptionFragment {
  const fragment: OptionFragment = {
    type: 'scroll',
    icon: 'roundRect',
    itemWidth: 12,
    itemHeight: 6,
    textStyle: {
      fontSize: opts.fontSize ?? 11,
      ...withColor(theme.textMuted),
    },
  }
  if (opts.orient) fragment.orient = opts.orient
  if (opts.top != null) fragment.top = opts.top
  else fragment.bottom = opts.bottom ?? 0
  if (opts.left != null) fragment.left = opts.left
  if (opts.right != null) fragment.right = opts.right
  if (opts.data) fragment.data = opts.data
  if (opts.selectedMode != null) fragment.selectedMode = opts.selectedMode
  return fragment
}

// 将刻度文字与轴名收敛在留白区域内的配置
const LABELS_INSIDE = {
  outerBoundsMode: 'same',
  outerBoundsContain: 'all',
} as const

/**
 * 构建绘图区留白配置，默认将刻度文字与轴名包含在留白之内。
 * @param opts 四边留白、图例占位与边界收束开关
 */
export function cartesianGrid(
  opts: {
    top?: number | string
    right?: number | string
    bottom?: number | string
    left?: number | string
    legend?: boolean
    /** 是否关闭自动内收留白，避免重复预留轴文字空间。 */
    labelsInside?: boolean
  } = {},
): OptionFragment {
  return {
    top: opts.top ?? 16,
    right: opts.right ?? 16,
    bottom: opts.bottom ?? (opts.legend ? 26 : 6),
    left: opts.left ?? 6,
    ...(opts.labelsInside === false ? {} : LABELS_INSIDE),
  }
}

/** 轴的字号与配色覆盖（双轴图才需要逐轴各配一份）。 */
export interface AxisTextOptions {
  name?: string
  labelFontSize?: number
  nameFontSize?: number
  labelColor?: string
  nameColor?: string
}

/**
 * 构建类目轴配置。
 * @param theme 当前主题色
 * @param data 类目列表
 * @param opts 轴文本与间隔配置
 */
export function categoryAxis(
  theme: ChartTheme,
  data: unknown[],
  opts: AxisTextOptions & {
    boundaryGap?: boolean
    inverse?: boolean
    interval?: number | 'auto'
  } = {},
): OptionFragment {
  const axisLabel: OptionFragment = {
    fontSize: opts.labelFontSize ?? 11,
    ...withColor(opts.labelColor || theme.textMuted),
  }
  if (opts.interval != null) axisLabel.interval = opts.interval
  return {
    type: 'category',
    data,
    name: opts.name,
    boundaryGap: opts.boundaryGap ?? true,
    inverse: opts.inverse,
    axisLabel,
    axisLine: theme.cockpit
      ? { show: false }
      : { lineStyle: { ...withColor(theme.axisLine) } },
    axisTick: { show: false },
    nameTextStyle: {
      fontSize: opts.nameFontSize ?? 11,
      ...withColor(opts.nameColor || theme.textMuted),
    },
  }
}

/**
 * 构建数值轴配置。
 * @param theme 当前主题色
 * @param opts 量程、分隔线与轴文本配置
 */
export function valueAxis(
  theme: ChartTheme,
  opts: AxisTextOptions & {
    min?: number | string
    max?: number | string
    dataMin?: number
    dataMax?: number
    splitLine?: boolean
    scale?: boolean
    axisLabelFormatter?: (value: number) => string
  } = {},
): OptionFragment {
  return {
    type: 'value',
    name: opts.name,
    min: opts.min,
    max: opts.max,
    ...(opts.dataMin === undefined ? {} : { dataMin: opts.dataMin }),
    ...(opts.dataMax === undefined ? {} : { dataMax: opts.dataMax }),
    scale: opts.scale,
    axisLabel: {
      fontSize: opts.labelFontSize ?? 11,
      ...withColor(opts.labelColor || theme.textMuted),
      formatter: opts.axisLabelFormatter,
    },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine:
      opts.splitLine === false
        ? { show: false }
        : { lineStyle: { ...withColor(theme.splitLine) } },
    nameTextStyle: {
      fontSize: opts.nameFontSize ?? 11,
      ...withColor(opts.nameColor || theme.textMuted),
    },
  }
}

/**
 * 判断值是否为数字 0 或可解析为 0 的非空数字字符串。
 * @param value 数据项的值
 */
function isZeroValue(value: unknown): boolean {
  if (typeof value === 'number') return value === 0
  if (typeof value === 'string' && value.trim() !== '') {
    return Number(value) === 0
  }
  return false
}

/** 数值标签的样式与取值口径。 */
export interface DataLabelOptions {
  show?: boolean
  position?: string
  formatter?: (params: { value: unknown }) => string
  color?: string
  fontSize?: number
  /** 已解析的字体栈名称。 */
  fontFamily?: string
  /** 开启后将 0 值渲染为空字符串。 */
  hideZero?: boolean
}

/**
 * 构建系列数值标签配置，缺值时显示占位符。
 * @param theme 当前主题色
 * @param opts 位置、字体与零值隐藏配置
 */
export function dataLabel(
  theme: ChartTheme,
  opts: DataLabelOptions = {},
): OptionFragment {
  const base = opts.formatter
  /**
   * 默认数值标签格式化函数。
   * @param params 数据项参数
   */
  const fallback = (params: { value: unknown }): string =>
    isPresent(params.value) ? String(params.value) : NO_DATA
  const formatter = opts.hideZero
    ? (params: { value: unknown }) =>
        isZeroValue(params.value) ? '' : (base ?? fallback)(params)
    : base
  const fragment: OptionFragment = {
    show: opts.show ?? true,
    position: opts.position ?? 'top',
    fontSize: opts.fontSize ?? 11,
    ...withColor(opts.color || theme.textMuted),
    formatter,
  }
  if (opts.fontFamily) fragment.fontFamily = opts.fontFamily
  return fragment
}

const TRANSPARENT = 'transparent' // 全透明色关键字

/**
 * 构建线性渐变色配置对象。
 * @param stops 渐变停靠点列表，元素为 `[offset, color]`
 * @param dir 渐变方向，'v' 为纵向，'h' 为横向
 */
export function linearGradient(
  stops: [number, string][],
  dir: 'v' | 'h' = 'v',
): OptionFragment {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: dir === 'h' ? 1 : 0,
    y2: dir === 'h' ? 0 : 1,
    colorStops: stops.map(([offset, color]) => ({ offset, color })),
    global: false,
  }
}

/**
 * 由主色生成顶端半透至底端全透的竖向面积渐变；主色为空时返回 undefined。
 * @param color 已解析的主色
 * @param topAlpha 顶端不透明度
 */
export function areaFade(
  color: string,
  topAlpha = 0.3,
): OptionFragment | undefined {
  const base = (color ?? '').trim()
  if (!base) return undefined
  const top = withAlpha(base, topAlpha)
  const bottom = withAlpha(base, 0)
  const usable = top.startsWith('rgba(') && bottom.startsWith('rgba(')
  const stops: [number, string][] = usable
    ? [
        [0, top],
        [1, bottom],
      ]
    : [
        [0, base],
        [1, TRANSPARENT],
      ]
  return linearGradient(stops, 'v')
}

/** 一条参考线（阈值线 / 目标线 / 基线）。 */
export interface MarkLineRef {
  /** 画在哪个刻度上。 */
  value: number
  /** 线旁文字；留空则不画 label，而不是画一行空字符串。 */
  label?: string
  /** 线与文字的颜色；留空取主题强调色。 */
  color?: string
  lineType?: 'solid' | 'dashed' | 'dotted'
  fontSize?: number
  /** 'y' 水平线（绑值轴，缺省）/ 'x' 垂直线（绑类目轴）。 */
  axis?: 'y' | 'x'
}

/**
 * 构建参考线配置对象。
 * @param theme 当前主题色
 * @param refs 一条或多条参考线定义
 */
export function markLineRef(
  theme: ChartTheme,
  refs: MarkLineRef | MarkLineRef[],
): OptionFragment {
  const items = Array.isArray(refs) ? refs : [refs]
  return {
    silent: true,
    symbol: 'none',
    data: items.map((ref) => {
      const color = ref.color || theme.accent
      return {
        [ref.axis === 'x' ? 'xAxis' : 'yAxis']: ref.value,
        label: ref.label
          ? {
              formatter: ref.label,
              fontSize: ref.fontSize ?? 10,
              ...withColor(color),
            }
          : { show: false },
        lineStyle: { type: ref.lineType ?? 'dashed', ...withColor(color) },
      }
    }),
  }
}

const ZOOM_BAND = 14 // 缩放滑块本体厚度
const ZOOM_FLOOR = 4 // 滑块贴底时的底部间距
const LEGEND_PAD = 8 // 图例字号之外的上下留白
const ZOOM_CLEAR = 8 // 滑块与图例之间的最小净空
const ZOOM_GRID_GAP = 16 // 绘图区与滑块之间的净空
const LEGEND_FONT_SIZE = 11 // 图例默认字号

/** 底部图例与横向缩放条的垂直布局位置。 */
export interface BottomBand {
  /** 横向缩放条的底部偏移量。 */
  zoom: number
  /** 绘图区的底部留白。 */
  grid: number
}

/**
 * 计算底部图例与横向缩放条共存时的缩放条及绘图区底部位置。
 * @param opts 图例开关与字号配置
 */
export function bottomBand(opts: {
  legend: boolean
  legendFontSize?: number
}): BottomBand {
  const font = Math.max(0, Math.round(opts.legendFontSize ?? LEGEND_FONT_SIZE))
  const zoom = opts.legend ? font + LEGEND_PAD + ZOOM_CLEAR : ZOOM_FLOOR
  return { zoom, grid: zoom + ZOOM_BAND + ZOOM_GRID_GAP }
}

/**
 * 生成缩放滑块本体的几何尺寸配置。
 * @param vertical 是否为纵向滑块
 * @param bottom 横向滑块底部偏移量
 */
function zoomBox(
  vertical: boolean,
  bottom: number | undefined,
): OptionFragment {
  return vertical
    ? { width: ZOOM_BAND }
    : { height: ZOOM_BAND, bottom: bottom ?? ZOOM_FLOOR }
}

/**
 * 构建滑动条与内置缩放组合配置。
 * @param theme 当前主题色
 * @param opts 朝向、初始区间、绑定轴与底部偏移量
 */
export function dataZoomSlider(
  theme: ChartTheme,
  opts: {
    orient?: 'horizontal' | 'vertical'
    start?: number
    end?: number
    xAxisIndex?: number | number[]
    yAxisIndex?: number | number[]
    /** 横向档离画布底边的距离；底部还摆着图例时要抬到图例之上（见 `bottomBand`）。 */
    bottom?: number
  } = {},
): OptionFragment[] {
  const orient = opts.orient ?? 'horizontal'
  const vertical = orient === 'vertical'
  const range = { start: opts.start ?? 0, end: opts.end ?? 100 }
  const axisBind = vertical
    ? { yAxisIndex: opts.yAxisIndex ?? 0 }
    : { xAxisIndex: opts.xAxisIndex ?? 0 }
  const box = zoomBox(vertical, opts.bottom)
  return [
    {
      type: 'slider',
      orient,
      ...axisBind,
      ...range,
      ...box,
      borderColor: theme.splitLine || undefined,
      textStyle: { fontSize: 10, ...withColor(theme.textMuted) },
    },
    { type: 'inside', orient, ...axisBind, ...range },
  ]
}

/**
 * 构建连续型视觉映射配置，未指定色阶时从主题派生。
 * @param theme 当前主题色
 * @param opts 量程、位置与色阶配置
 */
export function visualMapContinuous(
  theme: ChartTheme,
  opts: {
    min: number
    max: number
    diverging?: boolean
    orient?: 'horizontal' | 'vertical'
    left?: string | number
    right?: string | number
    top?: string | number
    bottom?: string | number
    calculable?: boolean
    dimension?: number
    colors?: string[]
  },
): OptionFragment {
  const colors =
    opts.colors ??
    (opts.diverging ? divergingStops(theme) : sequentialStops(theme))
  return {
    type: 'continuous',
    min: opts.min,
    max: opts.max,
    calculable: opts.calculable ?? true,
    dimension: opts.dimension,
    orient: opts.orient ?? 'horizontal',
    left: opts.left ?? 'center',
    right: opts.right,
    bottom: opts.top != null ? opts.bottom : (opts.bottom ?? 0),
    top: opts.top,
    itemWidth: 10,
    itemHeight: 80,
    textStyle: { fontSize: 10, ...withColor(theme.textMuted) },
    inRange: colors.length ? { color: colors } : undefined,
  }
}

/**
 * 构建图表动画开关与时长配置，默认关闭动画。
 * @param config 模块配置对象
 */
export function animationOpts(config: Record<string, unknown>): OptionFragment {
  const requested = readNumber(config.animationDuration, 600)
  const duration = requested >= 0 ? requested : 600
  return {
    animation: config.animation === true,
    animationDuration: duration,
    ...(config.animation === true ? { animationDurationUpdate: duration } : {}),
    animationEasing: 'cubicOut',
  }
}

export const TRANSPARENT_BG = { backgroundColor: 'transparent' } as const // 透明画布背景配置

/**
 * 解析自定义色板配置；未配置有效颜色时回退为主题色板。
 * @param config 模块配置对象
 * @param theme 当前主题色
 * @param resolve CSS 变量名到色值的解析函数
 */
export function resolvePalette(
  config: Record<string, unknown>,
  theme: ChartTheme,
  resolve: ColorResolver,
): string[] {
  const override = readArray(config.palette)
    .map((row) => resolveColor(readText(readRecord(row).color), resolve))
    .filter((color) => !!color)
  return override.length ? override : theme.palette
}
