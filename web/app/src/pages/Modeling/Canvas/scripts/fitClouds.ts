/** @fileoverview 将散点云载荷转换为前端散点图面板配置。 */
import type {
  ScatterMode,
  ScatterPoint,
  ScatterSeries,
} from './scatterGeometry'
import { recordOf } from './reportBlocks'

/** 通用键值记录对象。 */
type Item = Record<string, unknown>

const CLOUD_MODES = ['pairs', 'residual'] as const // 支持的散点图模式

/** 散点图绘制模式。 */
type CloudMode = (typeof CLOUD_MODES)[number]

/** 散点图面板配置。 */
export interface CloudPanel {
  readonly key: string
  readonly mode: ScatterMode
  readonly xLabel: string
  readonly yLabel: string
  readonly series: readonly ScatterSeries[]
}

/**
 * 提取字符串值，非字符串返回空串。
 * @param value 待提取的值
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 校验字符串是否为受支持的散点图模式。
 * @param value 待校验的模式名称
 */
function isCloudMode(value: string): value is CloudMode {
  return CLOUD_MODES.some((mode) => mode === value)
}

/**
 * 提取有效的有限数值坐标点列表。
 * @param value 原始点位数据
 */
function pointsOf(value: unknown): ScatterPoint[] {
  const kept: ScatterPoint[] = []
  for (const one of Array.isArray(value) ? value : []) {
    const pair: unknown[] = Array.isArray(one) ? one : []
    const [x, y] = pair
    if (typeof x !== 'number' || typeof y !== 'number') continue
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    kept.push([x, y])
  }
  return kept
}

/**
 * 构建当前载荷包含的全部有效散点图面板配置。
 * @param payload 报告块载荷对象
 */
export function cloudPanels(payload: Item): CloudPanel[] {
  const raw = payload['clouds']
  const made: CloudPanel[] = []
  for (const [seat, one] of (Array.isArray(raw) ? raw : []).entries()) {
    const item = recordOf(one)
    const mode = textOf(item['mode'])
    const points = pointsOf(item['points'])
    if (!isCloudMode(mode) || points.length === 0) continue
    made.push({
      key: `${seat}:${textOf(item['key'])}`,
      mode,
      xLabel: textOf(item['x_label']),
      yLabel: textOf(item['y_label']),
      series: [{ name: textOf(item['name']), points, draw: 'dots' }],
    })
  }
  return made
}
