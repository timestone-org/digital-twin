/** @fileoverview 线上模型签名读取与试算调用契约测试。 */
import { beforeEach, expect, it, vi } from 'vitest'
import { requestData } from '@/api/client'
import { callOpenModel, getOpenModelSignature } from '@/api/modelingServing'

vi.mock('@/api/client', () => ({ requestData: vi.fn().mockResolvedValue({}) }))
beforeEach(() => vi.clearAllMocks())

/** 验证读取模型签名时透传取消信号。 */
it('读取公开签名只使用当前会话并携带取消信号', async () => {
  const signal = new AbortController().signal
  await getOpenModelSignature('energy-model', signal)
  expect(requestData).toHaveBeenCalledWith('/open-models/energy-model', {
    baseUrl: '/api/v1/platform',
    signal,
  })
})

/** 验证三类试算调用的动作路径与请求体。 */
it.each(['predict', 'detect', 'calculate'] as const)(
  '试算使用 %s 端点与 rows 请求体',
  async (action) => {
    const signal = new AbortController().signal
    const rows = [{ temperature: 26, label: 'A', load: null }]
    await callOpenModel('energy-model', action, rows, signal)
    expect(requestData).toHaveBeenCalledWith(
      `/open-models/energy-model:${action}`,
      {
        baseUrl: '/api/v1/platform',
        method: 'POST',
        body: { rows },
        signal,
      },
    )
  },
)
