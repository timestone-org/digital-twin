/** @fileoverview 图表引擎的按需加载与图表实例创建入口。 */
import type { DtChartOption } from './lineOption'

/** 对外暴露的最小图表实例操作面。 */
export interface DtChartHandle {
  setOption(option: DtChartOption): void
  resize(): void
  dispose(): void
}

/** 按需加载并注册折线图所需的图表模块。 */
async function registerOnce() {
  const [echarts, charts, components, renderers] = await Promise.all([
    import('echarts/core'),
    import('echarts/charts'),
    import('echarts/components'),
    import('echarts/renderers'),
  ])
  echarts.use([
    charts.LineChart,
    components.GridComponent,
    components.LegendComponent,
    components.TooltipComponent,
    renderers.CanvasRenderer,
  ])
  return echarts
}

let core: ReturnType<typeof registerOnce> | null = null

/**
 * 在宿主元素上创建图表实例。
 * @param host 承载图表的容器元素
 */
export async function createChart(host: HTMLElement): Promise<DtChartHandle> {
  core ??= registerOnce().catch((error: unknown) => {
    core = null
    throw error
  })
  const instance = (await core).init(host)
  return {
    setOption: (option) => {
      instance.setOption(option, { notMerge: true })
    },
    resize: () => {
      instance.resize()
    },
    dispose: () => {
      instance.dispose()
    },
  }
}
