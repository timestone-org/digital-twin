/** @fileoverview 通过服务端单次索引查询获取最新成功生成的报告（支持按报告期或生成时间排序）。 */
import type { ReportRender } from '@dt/contracts'
import { getLatestReportRender } from '@/api/reports'

export type ReportLatestOrder = 'period' | 'created_at'

export interface LatestReport {
  name: string
  record: ReportRender
  watermarkText?: string
}

/**
 * 查询最新一份成功生成的正式报告（自动跳过失败、排队与导入任务）。
 * @param code 模板编码；空串表示跨全部模板查询
 * @param signal 中止信号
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
