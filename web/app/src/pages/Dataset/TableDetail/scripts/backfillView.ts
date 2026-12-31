/** @fileoverview 历史桶回填的状态文案、时间格式化与时间范围校验。 */
import type { DatasetBackfillStatus } from '@dt/contracts'
import { formatLocalMinute } from '@dt/ui'

// 回填任务状态对应的显示文案
export const BACKFILL_STATUS_LABELS: Record<DatasetBackfillStatus, string> = {
  running: '正在回填',
  done: '回填完成',
  cancelled: '已取消',
  failed: '回填失败',
}

/**
 * 获取回填状态的中文显示文案。
 * @param status 回填状态码
 */
export function backfillStatusLabel(status: string): string {
  const labels: Partial<Record<string, string>> = BACKFILL_STATUS_LABELS
  return labels[status] ?? status
}

/**
 * 将时间字符串格式化为本地分钟文本。
 * @param value 原始时间字符串
 */
export function backfillTime(value: string): string {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? formatLocalMinute(timestamp) : value
}

/**
 * 校验回填起止时间范围并返回错误文案。
 * @param since 起始时间字符串
 * @param until 结束时间字符串
 */
export function backfillRangeProblem(
  since: string,
  until: string,
): string | null {
  const start = Date.parse(since)
  const end = Date.parse(until)
  if (!Number.isFinite(start) || !Number.isFinite(end))
    return '请填写完整的起始时间与结束时间'
  if (start > end) return '起始时间不能晚于结束时间'
  return null
}
