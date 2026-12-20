/** @fileoverview 信息牌迷你趋势线与柱群图表组件，负责维护会话内数值序列并更新展示。 */
const SVG_NS = 'http://www.w3.org/2000/svg' // SVG 元素命名空间

export const SERIES_LENGTH = 24 // 迷你图保留的最近采样点数量

const CHART_WIDTH = 100 // 迷你图画布宽度
const CHART_HEIGHT = 30 // 迷你图画布高度

/** 迷你图表对外接口。 */
export interface PanelChart {
  /** 图表根元素。 */
  el: Element
  /** 推入新的归一化读数占比，`null` 表示本轮无有效读数。 */
  push: (ratio: number | null) => void
}

/**
 * 向滚动序列追加新占比，超出长度上限时移除最早采样点。
 * @param points 序列数组
 * @param ratio 归一化读数占比
 */
function rollingPush(points: number[], ratio: number | null): void {
  if (ratio === null) return
  points.push(ratio)
  if (points.length > SERIES_LENGTH) points.shift()
}

/**
 * 将采样序列转换为右对齐的折线坐标点串。
 * @param points 归一化读数占比序列
 */
function polylinePoints(points: readonly number[]): string {
  const stride = CHART_WIDTH / (SERIES_LENGTH - 1)
  return points
    .map((ratio, index) => {
      const x = CHART_WIDTH - (points.length - 1 - index) * stride
      const y = CHART_HEIGHT - ratio * CHART_HEIGHT
      return `${x.toFixed(2)},${y.toFixed(2)}`
    })
    .join(' ')
}

/**
 * 基于折线点串生成用于面积填充的闭合多边形点串。
 * @param line 折线坐标点串
 * @param count 当前有效采样点数量
 */
function areaPoints(line: string, count: number): string {
  if (count < 2) return ''
  const stride = CHART_WIDTH / (SERIES_LENGTH - 1)
  const left = CHART_WIDTH - (count - 1) * stride
  return `${left.toFixed(2)},${CHART_HEIGHT} ${line} ${CHART_WIDTH},${CHART_HEIGHT}`
}

/** 创建迷你趋势折线图实例。 */
export function createSparkline(): PanelChart {
  const box = document.createElement('div')
  box.className = 'twin-panel__spark-box'
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'twin-panel__spark')
  svg.setAttribute('viewBox', `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const area = document.createElementNS(SVG_NS, 'polygon')
  area.setAttribute('class', 'twin-panel__spark-area')
  const line = document.createElementNS(SVG_NS, 'polyline')
  line.setAttribute('class', 'twin-panel__spark-line')
  svg.append(area, line)

  box.append(svg)

  const points: number[] = []
  return {
    el: box,
    /**
     * 推入新读数占比并刷新趋势线显示。
     * @param ratio 归一化读数占比
     */
    push(ratio) {
      rollingPush(points, ratio)
      const drawn = polylinePoints(points)
      line.setAttribute('points', points.length > 1 ? drawn : '')
      area.setAttribute('points', areaPoints(drawn, points.length))
      box.dataset.empty = points.length === 0 ? 'on' : 'off'
    },
  }
}

/**
 * 更新单根柱子的高度占比变量。
 * @param bar 柱子元素
 * @param ratio 归一化读数占比
 */
function setBar(bar: HTMLElement, ratio: number | undefined): void {
  bar.style.setProperty('--tp-bar', (ratio ?? 0).toFixed(3))
}

/** 创建迷你柱群图表实例。 */
export function createMiniBars(): PanelChart {
  const wrap = document.createElement('div')
  wrap.className = 'twin-panel__bars'
  const bars: HTMLElement[] = []
  for (let index = 0; index < SERIES_LENGTH; index += 1) {
    const bar = document.createElement('i')
    wrap.append(bar)
    bars.push(bar)
  }

  const points: number[] = []
  return {
    el: wrap,
    /**
     * 推入新读数占比并刷新柱群显示。
     * @param ratio 归一化读数占比
     */
    push(ratio) {
      rollingPush(points, ratio)
      const offset = SERIES_LENGTH - points.length
      bars.forEach((bar, index) => {
        setBar(bar, index < offset ? 0 : points[index - offset])
      })
      wrap.dataset.empty = points.length === 0 ? 'on' : 'off'
    },
  }
}
