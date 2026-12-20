/** @fileoverview 验证最新成功报告查询参数传递与空结果返回行为。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findLatestReport } from '@/features/reports/scripts/latestReport'

const api = vi.hoisted(() => ({
  getLatestReportRender: vi.fn(),
}))
vi.mock('@/api/reports', () => api)
beforeEach(() => vi.resetAllMocks())

/** 验证最新成功报告查询契约。 */
describe('最新成功报告', () => {
  /** 验证模板编码与排序口径透传并返回水印与记录信息。 */
  it('按模板编码和排序口径直接请求服务端最新报告接口', async () => {
    api.getLatestReportRender.mockResolvedValueOnce({
      template_id: 't1',
      template_code: 'green',
      template_name: '绿色生产月报',
      watermark_text: '内部资料',
      render: {
        id: 'r1',
        status: 'succeeded',
        kind: 'render',
        period: '2026-11',
      },
    })
    const signal = new AbortController().signal
    const result = await findLatestReport(' green ', signal, 'period')
    expect(api.getLatestReportRender).toHaveBeenCalledWith(
      { templateCode: 'green', orderBy: 'period' },
      signal,
    )
    expect(result?.record.id).toBe('r1')
    expect(result?.name).toBe('绿色生产月报')
    expect(result?.watermarkText).toBe('内部资料')
  })

  /** 验证无成功记录时返回空且支持不限定模板查询。 */
  it('无成功记录时返回 null，支持跨全部模板查询', async () => {
    api.getLatestReportRender.mockResolvedValueOnce({
      template_id: null,
      template_code: null,
      template_name: null,
      watermark_text: null,
      render: null,
    })
    const signal = new AbortController().signal
    expect(await findLatestReport('', signal, 'created_at')).toBeNull()
    expect(api.getLatestReportRender).toHaveBeenCalledWith(
      { templateCode: undefined, orderBy: 'created_at' },
      signal,
    )
  })
})
