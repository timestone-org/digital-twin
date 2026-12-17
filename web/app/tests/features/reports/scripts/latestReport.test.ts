/** @fileoverview 最新报告经服务端 /report-renders/latest 单次查询并携带水印与排序口径。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findLatestReport } from '@/features/reports/scripts/latestReport'

const api = vi.hoisted(() => ({
  getLatestReportRender: vi.fn(),
}))
vi.mock('@/api/reports', () => api)
beforeEach(() => vi.resetAllMocks())

describe('最新成功报告', () => {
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
