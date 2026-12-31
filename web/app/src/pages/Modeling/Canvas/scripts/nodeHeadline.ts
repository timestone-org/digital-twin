/** @fileoverview 节点卡片单行摘要模块，从输出预览中提取表格维度、模型特征数或关键指标。 */
import { grouped, niceNumber } from './numbers'
import type { Preview } from './preview'
import { portPreviewsOf } from './preview'

// 节点卡片上按优先顺序展示的指标键与短标签。
const HEADLINE_METRICS: readonly [string, string][] = [
  ['r2', 'R²'],
  ['rmse', 'RMSE'],
  ['mae', 'MAE'],
  ['accuracy', '准确率'],
  ['f1', 'F1'],
  ['precision', '精确率'],
  ['recall', '召回率'],
  ['residual_mean', '残差均值'],
  ['residual_std', '残差标准差'],
  ['residual_max_abs', '最大残差'],
  ['score_mean', '折均分'],
  ['score_worst', '最差折'],
  ['folds', '折数'],
]

const MAX_METRICS = 2 // 卡片摘要最多展示的指标数量

/**
 * 将指标键值列表格式化为单行摘要文本。
 * @param pairs 指标名与数值对列表
 */
function metricsLine(pairs: readonly [string, number | null][]): string {
  const table = new Map(pairs)
  const shown: string[] = []
  for (const [key, label] of HEADLINE_METRICS) {
    const value = table.get(key)
    if (value === undefined || value === null) continue
    shown.push(`${label} ${niceNumber(value)}`)
    if (shown.length >= MAX_METRICS) break
  }
  return shown.join(' · ')
}

/**
 * 根据单个输出预览生成节点卡片摘要文案，无可用信息时返回空串。
 * @param preview 输出预览对象
 */
export function headlineOf(preview: Preview): string {
  if (preview.kind === 'frame') {
    return `${grouped(preview.rowCount)} 行 × ${preview.colCount} 列`
  }
  if (preview.kind === 'model') {
    const features = preview.featureKeys.length
    return features === 0 ? preview.algo : `${features} 个特征`
  }
  if (preview.kind === 'metrics') return metricsLine(preview.metrics)
  return ''
}

/**
 * 从节点完整结果摘要载荷中提取首条有效卡片摘要。
 * @param payload 按端口键索引的预览载荷
 */
export function headlineFromPayload(payload: Record<string, unknown>): string {
  for (const item of portPreviewsOf(payload)) {
    const line = headlineOf(item.preview)
    if (line !== '') return line
  }
  return ''
}
