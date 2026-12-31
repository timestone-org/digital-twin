/**
 * @fileoverview 图表引擎按需装配与实例创建入口，向外提供收窄后的图表实例操作接口。
 */
import type { ComposeOption } from 'echarts/core'
import type {
  BarSeriesOption,
  BoxplotSeriesOption,
  CandlestickSeriesOption,
  EffectScatterSeriesOption,
  FunnelSeriesOption,
  GaugeSeriesOption,
  GraphSeriesOption,
  HeatmapSeriesOption,
  LineSeriesOption,
  PictorialBarSeriesOption,
  PieSeriesOption,
  RadarSeriesOption,
  SankeySeriesOption,
  ScatterSeriesOption,
  SunburstSeriesOption,
  TreeSeriesOption,
  TreemapSeriesOption,
} from 'echarts/charts'
import type {
  CalendarComponentOption,
  DataZoomComponentOption,
  GridComponentOption,
  LegendComponentOption,
  MarkLineComponentOption,
  PolarComponentOption,
  RadarComponentOption,
  TitleComponentOption,
  TooltipComponentOption,
  VisualMapComponentOption,
} from 'echarts/components'

/** 图表统一的 option 类型，汇总已装配的系列与组件配置。 */
export type ECOption = ComposeOption<
  | BarSeriesOption
  | BoxplotSeriesOption
  | CandlestickSeriesOption
  | EffectScatterSeriesOption
  | FunnelSeriesOption
  | GaugeSeriesOption
  | GraphSeriesOption
  | HeatmapSeriesOption
  | LineSeriesOption
  | PictorialBarSeriesOption
  | PieSeriesOption
  | RadarSeriesOption
  | SankeySeriesOption
  | ScatterSeriesOption
  | SunburstSeriesOption
  | TreeSeriesOption
  | TreemapSeriesOption
  | CalendarComponentOption
  | DataZoomComponentOption
  | GridComponentOption
  | LegendComponentOption
  | MarkLineComponentOption
  | PolarComponentOption
  | RadarComponentOption
  | TitleComponentOption
  | TooltipComponentOption
  | VisualMapComponentOption
>

/** 单次图表配置更新选项。 */
export interface ChartUpdate {
  notMerge?: boolean
  replaceMerge?: string[]
}

/** 收窄后的图表实例操作接口。 */
export interface ChartHandle {
  setOption(option: ECOption, update: ChartUpdate): void
  /** 清空画布内容与已注册组件。 */
  clear?(): void
  /** 注册图元点击事件回调。 */
  onClick(handler: (params: unknown) => void): void
  resize(): void
  dispose(): void
}

/** 按需加载并注册图表系列、组件与渲染器。 */
async function registerOnce() {
  const [echarts, charts, components, renderers] = await Promise.all([
    import('echarts/core'),
    import('echarts/charts'),
    import('echarts/components'),
    import('echarts/renderers'),
  ])
  echarts.use([
    charts.BarChart,
    charts.BoxplotChart,
    charts.CandlestickChart,
    charts.EffectScatterChart,
    charts.FunnelChart,
    charts.GaugeChart,
    charts.GraphChart,
    charts.HeatmapChart,
    charts.LineChart,
    charts.PictorialBarChart,
    charts.PieChart,
    charts.RadarChart,
    charts.SankeyChart,
    charts.ScatterChart,
    charts.SunburstChart,
    charts.TreeChart,
    charts.TreemapChart,
    components.CalendarComponent,
    components.DataZoomComponent,
    components.GridComponent,
    components.LegendComponent,
    components.MarkLineComponent,
    components.PolarComponent,
    components.RadarComponent,
    components.TitleComponent,
    components.TooltipComponent,
    components.VisualMapComponent,
    renderers.CanvasRenderer,
  ])
  return echarts
}

let core: ReturnType<typeof registerOnce> | null = null

/** 图表实例初始化选项。 */
export interface ChartInit {
  /** 画布位图分辨率倍率。 */
  devicePixelRatio?: number
}

/**
 * 在宿主元素上创建图表实例。
 * @param host 承载画布的元素
 * @param init 实例初始化选项
 */
export async function createChart(
  host: HTMLElement,
  init: ChartInit = {},
): Promise<ChartHandle> {
  core ??= registerOnce().catch((error: unknown) => {
    core = null
    throw error
  })
  const instance = (await core).init(host, undefined, init)
  return {
    setOption: (option, update) => {
      instance.setOption(option, update)
    },
    clear: () => {
      instance.clear()
    },
    onClick: (handler) => {
      instance.on('click', handler)
    },
    resize: () => {
      instance.resize()
    },
    dispose: () => {
      instance.dispose()
    },
  }
}
