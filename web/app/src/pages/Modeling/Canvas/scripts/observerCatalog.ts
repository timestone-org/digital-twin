/** @fileoverview 观察图类型目录、显示文案与可用来源查询。 */
import type { ModelingGraphCheck, ModelingObservationKind } from '@dt/contracts'

export const MAX_OBSERVATIONS = 32 // 单个工作流最大观察图数量
export const OBSERVER_LIMIT_MESSAGE = '每个工作流最多可添加 32 张观察图' // 观察图数量超限提示

// 观察图类型显示名称映射
export const OBSERVER_LABELS: Record<ModelingObservationKind, string> = {
  missing_rate: '列缺失率',
  prediction_scatter: '真实值与预测值',
  residual_histogram: '残差分布',
  confusion_matrix: '混淆矩阵',
  anomaly_rate: '异常占比',
  time_series: '时序走势',
  correlation_heatmap: '相关热力图',
  quantile_box: '分位箱线图',
}

// 全部支持的观察图类型列表
export const OBSERVER_KINDS =
  Object.keys(OBSERVER_LABELS).filter(isObserverKind)

// 各观察图类型的数据来源说明
export const OBSERVER_REQUIREMENTS: Record<ModelingObservationKind, string> = {
  missing_rate: '选择取数、预处理、特征输出或切分后的数据集',
  prediction_scatter: '选择回归的测试打分、预测后处理或回归评估结果',
  residual_histogram: '选择回归评估或残差分析的指标口',
  confusion_matrix: '选择分类评估的指标口，并连接分类模型打分',
  anomaly_rate: '选择异常检测模型的指标口',
  time_series: '选择带时间索引和数值列的时序来源或切分输出',
  correlation_heatmap: '选择相关分析的输出表',
  quantile_box: '选择描述统计的输出表',
}

/**
 * 判断未知值是否为合法观察图类型。
 * @param value 待判断值
 */
export function isObserverKind(
  value: unknown,
): value is ModelingObservationKind {
  return typeof value === 'string' && Object.hasOwn(OBSERVER_LABELS, value)
}

/**
 * 基于图校验结果构建观察图来源查询器。
 * @param check 图校验结果
 */
export function observationSources(check: ModelingGraphCheck | undefined) {
  const kinds = check?.observation_kinds
  const status: 'unchecked' | 'unreported' | 'ready' = !check
    ? 'unchecked'
    : kinds === undefined
      ? 'unreported'
      : 'ready'

  /**
   * 判断指定节点端口是否支持目标观察图类型。
   * @param node 节点标识
   * @param port 端口名称
   * @param kind 观察图类型
   */
  function permits(node: string, port: string, kind: ModelingObservationKind) {
    return kinds?.[node]?.[port]?.includes(kind) ?? false
  }

  /**
   * 列出节点中支持目标观察图类型的全部端口。
   * @param node 节点标识
   * @param kind 观察图类型
   */
  function portsFor(node: string, kind: ModelingObservationKind): string[] {
    return Object.keys(kinds?.[node] ?? {}).filter((port) =>
      permits(node, port, kind),
    )
  }

  return { status, permits, portsFor }
}

/** 观察图来源查询器类型。 */
export type ObservationSources = ReturnType<typeof observationSources>
