/** @fileoverview 解析并校验助手上下文用量数据，生成界面展示文案。 */
import type { AssistantContextUsage } from '@dt/contracts'

const TOKEN_COUNT = new Intl.NumberFormat('zh-CN') // token 数量格式化器

/**
 * 生成上下文使用率、压缩状态与辅助说明文案。
 * @param usage 当前模型上下文用量；为空表示尚未获取
 */
export function contextUsageText(usage: AssistantContextUsage | null): {
  label: string
  status: string
  detail: string
} {
  if (usage === null) {
    return {
      label: '上下文 —',
      status: '发送消息后更新',
      detail: '尚未获取当前模型的上下文用量',
    }
  }
  const status = compressionStatus(usage)
  const label = `${usage.is_estimated ? '上下文约' : '上下文'} ${Math.round(usage.percent)}%`
  const prefix = usage.is_estimated ? '估算上下文' : '模型报告用量'
  const counts = `${TOKEN_COUNT.format(usage.used_tokens)} / ${TOKEN_COUNT.format(usage.max_tokens)}`
  return { label, status, detail: `${prefix} ${counts} tokens；${status}` }
}

/**
 * 生成上下文压缩状态说明文案。
 * @param usage 当前模型上下文用量
 */
function compressionStatus(usage: AssistantContextUsage): string {
  if (usage.state === 'compressing') return '正在自动压缩…'
  if (usage.compression_count > 0)
    return `已自动压缩 ${usage.compression_count} 次`
  return '接近上限时自动压缩'
}

/**
 * 解析并校验完整的上下文用量载荷，不合法时返回 null。
 * @param data 原始上下文用量载荷
 */
export function readContextUsage(
  data: Record<string, unknown>,
): AssistantContextUsage | null {
  const {
    used_tokens,
    max_tokens,
    percent,
    is_estimated,
    state,
    compression_count,
  } = data
  if (
    !isCount(used_tokens) ||
    !isCount(max_tokens) ||
    max_tokens === 0 ||
    !isPercent(percent) ||
    typeof is_estimated !== 'boolean' ||
    !isState(state) ||
    !isCount(compression_count)
  )
    return null
  return {
    used_tokens,
    max_tokens,
    percent,
    is_estimated,
    state,
    compression_count,
  }
}

/**
 * 判断未知值是否为非负安全整数计数。
 * @param value 待校验的值
 */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * 判断未知值是否为 0 到 100 之间的有限百分比。
 * @param value 待校验的值
 */
function isPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
  )
}

/**
 * 判断未知值是否为合法的上下文压缩状态。
 * @param value 待校验的值
 */
function isState(value: unknown): value is AssistantContextUsage['state'] {
  return value === 'ready' || value === 'compressing' || value === 'compressed'
}
