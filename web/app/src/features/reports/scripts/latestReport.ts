/** @fileoverview 查询最新一份成功生成的正式报告，支持按报告期或生成时间排序。 */
import type { ReportRender } from '@dt/contracts'
import { getLatestReportRender } from '@/api/reports'

/** 最新报告的排序口径。 */
export type ReportLatestOrder = 'period' | 'created_at'

/** 最新成功报告摘要及模板信息。 */
export interface LatestReport {
  name: string
  record: ReportRender
  watermarkText?: string
}

/**
 * 获取最新一份成功生成的正式报告。
 * @param code 模板编码，空串表示查询全部模板
 * @param signal 请求中止信号
 * @param orderBy 排序口径，默认按最新报告期优先
 */
export async function findLatestReport(
  code: string,
  signal: AbortSignal,
  orderBy: ReportLatestOrder = 'period',
): Promise<LatestReport | null> {
  const result = await getLatestReportRender(
    { templateCode: code.trim() || undefined, orderBy },
    signal,
  )
  if (!result.render) return null
  return {
    name: result.template_name ?? '报告',
    record: result.render,
    watermarkText: result.watermark_text ?? '',
  }
}
