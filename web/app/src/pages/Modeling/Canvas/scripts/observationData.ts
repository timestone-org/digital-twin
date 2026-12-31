/** @fileoverview 将某一次训练、一个具名输出的摘要适配为观察卡片。 */
import type { ModelingNodeRun, ModelingObservation } from '@dt/contracts'

import { missingRates, scoredPairs, timeSeries } from './observationFrames'
import {
  anomaly,
  confusion,
  histogram,
  metricsScatter,
} from './observationMetrics'
import type { FigureData, Frame, Raw } from './observationModel'
import { blank, clipped, readFrame, text } from './observationModel'
import { correlations, quantiles } from './observationStatistics'
import { recordOf } from './reportBlocks'

/**
 * 将表帧输出摘要适配为观察图数据。
 *
 * @param o 观察卡片定义
 * @param f 解析后的表帧数据
 */
function fromFrame(o: ModelingObservation, f: Frame): FigureData {
  switch (o.kind) {
    case 'missing_rate':
      return missingRates(f)
    case 'prediction_scatter':
      return scoredPairs(f)
    case 'time_series':
      return timeSeries(f, o.columns)
    case 'correlation_heatmap':
      return correlations(f)
    case 'quantile_box':
      return quantiles(f)
    default:
      return blank('此图需要评估指标输出')
  }
}
/**
 * 将评估指标输出摘要适配为观察图数据。
 *
 * @param o 观察卡片定义
 * @param raw 原始输出摘要对象
 * @param shares 是否按行内占比展示混淆矩阵
 */
function fromMetrics(
  o: ModelingObservation,
  raw: Raw,
  shares: boolean,
): FigureData {
  switch (o.kind) {
    case 'prediction_scatter':
      return raw['task'] === 'regression'
        ? metricsScatter(raw)
        : blank('需要回归评估的数值对')
    case 'residual_histogram':
      return raw['task'] === 'regression'
        ? histogram(raw)
        : blank('需要回归评估的残差')
    case 'confusion_matrix':
      return raw['task'] === 'classification'
        ? confusion(raw, shares)
        : blank('需要分类评估的混淆矩阵')
    case 'anomaly_rate':
      return raw['task'] === 'anomaly_detection'
        ? anomaly(raw)
        : blank('需要异常检测的指标')
    default:
      return blank('此图需要表帧输出')
  }
}
/**
 * 按摘要类型分发并生成观察图数据及附加说明。
 *
 * @param o 观察卡片定义
 * @param raw 原始输出摘要对象
 * @param shares 是否按行内占比展示混淆矩阵
 */
function adapt(o: ModelingObservation, raw: Raw, shares: boolean): FigureData {
  const note = text(raw['note'])
  if (note) return blank(note)
  if (raw['kind'] === 'metrics') return fromMetrics(o, raw, shares)
  if (raw['kind'] !== 'frame') return blank('当前输出没有可绘制的帧或指标')
  const frame = readFrame(raw)
  if (!frame) return clipped()
  const data = fromFrame(o, frame)
  const notes = [data.summary]
  if (raw['rows_truncated'] === true || raw['cols_truncated'] === true)
    notes.push('摘要已裁剪')
  if (frame.cappedSource) notes.push('数据源取数已触顶')
  return { ...data, summary: notes.join(' · ') }
}
/**
 * 读取指定节点输出的摘要并生成观察图数据。
 *
 * @param o 观察卡片定义
 * @param detail 源节点运行详情
 * @param statusText 用于覆盖结果展示的状态提示文本
 * @param shares 是否按行内占比展示混淆矩阵
 */
export function observationData(
  o: ModelingObservation,
  detail: ModelingNodeRun | undefined,
  statusText: string,
  shares = false,
): FigureData {
  if (statusText) return blank(statusText)
  if (!detail || detail.node_id !== o.source_node)
    return blank('等待源步骤结果')
  const value = detail.preview[o.source_port]
  if (!value) return blank('此运行没有记录该输出口的结果')
  return adapt(o, recordOf(value), shares)
}
