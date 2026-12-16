/**
 * @fileoverview pie-chart 的 option：把 `SliceView[]` 铺成一组扇区、一条图例、
 * 一个提示框，以及环心那一个派生读数。颜色只从主题与已解析的 `var(--…)` 来，
 * 取不到就省掉那个键、交回 echarts 默认。
 *
 * ⚠ 逐片状态只有**图例**这一个承载面：`graphic` 组件没有注册（写了静默不渲染），
 * 而模块标题条走 `ModulePanel`。没进扇区的那几片因此只在图例上列名字 + 后缀。
 * ⚠ 没读数的那几片**也要进 `series.data`**（值给 `null`、逐项关掉标签与引线）：
 * echarts 只认「名字是系列名」或「名字在饼的原始数据里」这两条，两条都不中的图例项
 * 连图元都不建，dev 下只打一句 warn——图例上那几条状态会整片消失且零报错。
 * ⚠ `stillShowZeroSum: false`：读数全是 0 时 echarts 默认把圆等分成 N 份，
 * 画出来的「各占 1/N」是凭空造的——取值层那边算不出占比时给的是 null。
 * ⚠ 图例不许点：默认可点切换会让 echarts 按剩下的几片重新归一圆心角，而标签与
 * 提示框里的占比是取值层一次算死的，两个数当场对不上。
 * ⚠ 环心读数走 `title` 组件：它是已注册的组件里唯一能在画布正中摆一段文本的。
 * 它随实时值变，所以壳的 `partialMerge` 必须把 `title` 一起纳入替换范围，
 * 否则值刷新时环心那个数字停在第一帧上，而扇区跟着变——两个数当场对不上。
 * ⚠ 提示框的函数 formatter 返回值被 echarts 原样 `innerHTML`，拼进去的名字与单位
 * 全是编辑器里的自由输入，一律过 `escapeHtml()`；反过来 series 的标签走 canvas，
 * 不解析 HTML 实体，转义了只会把 `&` 显示成 `&amp;`。
 */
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

/** 默认圆心与图例留白。 */
const CENTER_X = '50%'
const CENTER_Y = '50%'
const CENTER_Y_WITH_LEGEND = '45%'
const SIDE_LEGEND_START = 56
const SIDE_LEGEND_CENTER_X = `${SIDE_LEGEND_START / 2}%`
const SIDE_LEGEND_DIAGRAM_RIGHT = `${100 - SIDE_LEGEND_START}%`

const MIN_CANVAS_WIDTH = 148
/** 窄幅画布给下方图例预留的高度比例。 */
const NARROW_LEGEND_HEIGHT = 42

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

/** 扇区标签与图例的字号，与 chartKit 各处缺省同值。 */
const LABEL_FONT_SIZE = 11
const CENTER_FONT_SIZE = 22

/** 提示框里读数与占比之间那个分隔。 */
const JOIN = ' · '

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/** echarts 回调参数里我们只用这一个下标，收窄成它免得把整包 params 摊进类型。 */
function indexOf(params: unknown): number {
  return readNumber(readRecord(params).dataIndex, -1)
}

/**
 * 这一片画什么颜色：逐片固定色优先，其次按**文档序**取色板。
 * ⚠ 按文档序而不是按「第几片画得出来」取色：否则前面一片一断线，后面每一片的
 * 颜色都跟着挪一格，屏上看着像换了一套配色。
 * @param view 这一片
 * @param palette 已解析的色板
 * @param resolve 变量名 → 实际色值
 */
function colorOf(
  view: SliceView,
  palette: readonly string[],
  resolve: ColorResolver,
): string {
  return resolveColor(view.color, resolve) || seriesColor(palette, view.index)
}

/**
 * 内外半径。
 * ⚠ 内半径填得不小于外半径时环带宽度为 0，整块空白且零报错，所以压到留得下
 * `PIE_MIN_RING` 的位置——画得窄比画不出来诚实。
 * @param config 该节点落库的配置
 * @param style 几何档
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
 * 扇区上那两行字：名字一行，读数与占比一行。canvas 不解析实体，不转义。
 * ⚠ 下标按**文档序**取：没读数的那几片也占着 data 的位置，跳过它们会让
 * 每一片的标签串到相邻那一片上去。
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

/** 提示框那一行。⚠ 返回值被原样 innerHTML，逐段转义。 */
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
 * 点某一片时上抛的联动值：这一片配置里写的名称，没起名就不上抛。
 * ⚠ 不上抛图例名：重名的那几片图例名带 `#1` 后缀、没起名的是「第 N 片」，
 * 前者没人猜得到，后者在上面插一片就整体挪位——配好的联动规则会静默失配。
 * @param views 这一块的全部扇区
 * @param params echarts 的图元点击回调参数
 */
export function pickedSliceValue(
  views: readonly SliceView[],
  params: unknown,
): string {
  return views[indexOf(params)]?.emitValue ?? ''
}

/**
 * 图例逐条的名字与配色。
 * ⚠ 没进扇区的那几片仍列在这里：它们是「配了但现在没有数」，而完全没配来源的
 * 那几片在取值层就整片剔掉了，两者在图例上必须长得不一样。
 * ⚠ 这一份的每个名字都得在 `series.data` 里找得到同名项，否则那一条图例不会被创建。
 * ⚠ `error` 那一档的文字取 `textMuted` 置灰——图例是这一档唯一能说话的地方。
 * @param views 这一块的全部扇区
 * @param theme 当前主题色
 * @param palette 已解析的色板
 * @param resolve 变量名 → 实际色值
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

/** 环心读数：一个数与一行小字；`none` 档或一片都画不出来时不画。 */
interface CenterReadout {
  text: string
  label: string
}

/**
 * 环心那个派生读数。
 * ⚠ 只有环形与玫瑰有心可写：实心饼上压一段文字会盖在扇区上，两边都读不清。
 * @param config 该节点落库的配置
 * @param style 几何档
 * @param numbers 画得出来的那几片的读数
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
  // 读数合计为 0 时画不出扇区且整块落空态，不挂一个 0 与空态提示叠在圆心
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

/** 环心那一段的排版：整体锚在圆心上，不随文字长度左右漂。 */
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

/** 这一帧的几何与取色，`pieSeries` 与 `buildPieOption` 共用一份。 */
interface PieLayout {
  style: PieStyle
  centerX: string
  /** 圆心的纵向位置，有图例时上提。 */
  centerY: string
  flatSideLegend: boolean
  colorOf: (view: SliceView) => string
}

/**
 * 扇区本体。
 * ⚠ 没读数的那几片以 `value: null` 占着自己的位置：名字进了原始数据，图例那一条
 * 才建得起来；`null` 不进分母、不画弧，逐项再把标签与引线关掉。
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
    // 读数全是 0 时不等分圆：那是凭空造出来的「各占 1/N」
    stillShowZeroSum: false,
    // ⚠ 一片读数都没有时 echarts 画自带的浅灰空环，深色主题下是全屏最亮的一块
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

/** 厚环侧壁沿用同一组绑定值，只有地表扇区响应指针。 */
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

/** 右侧图例的读数和状态优先于可截断的名称。 */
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

/** 右侧图例列出每片的绑定读数与状态。 */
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

/** 图例、圆心与绘图区随画布宽度一起调整。 */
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

/** 图例位置对应的圆心与绘图区。 */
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

/** 保留逐片状态，由图例在启用时展示。 */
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
      // 不切换图例，避免 ECharts 重算扇区占比。
      selectedMode: false,
    }),
    ...(layout.style === 'raised' || layout.flatSideLegend
      ? sideLegend(views, theme, layout.flatSideLegend)
      : {}),
    ...(layout.flatSideLegend ? { width: '42%', height: '84%' } : {}),
  }
}

/**
 * 一整块的 option。
 * @param config 该节点落库的配置
 * @param views 这一块的全部扇区
 * @param theme 当前主题色
 * @param resolve 变量名 → 实际色值
 */
export function buildPieOption(
  config: Record<string, unknown>,
  views: readonly SliceView[],
  theme: ChartTheme,
  resolve: ColorResolver,
): ECOption {
  const style: PieStyle = readEnum(config.chartStyle, PIE_STYLE_VALUES, 'donut')
  const palette = resolvePalette(config, theme, resolve)
  // ⚠ 缺省开着：图例是逐片四档唯一的承载面，关着等于「取不到的那几片一声不吭」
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
