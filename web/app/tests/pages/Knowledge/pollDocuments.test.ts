/**
 * @fileoverview 知识库文档后台轮询的错误保留与无感刷新测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as api from '@/api/knowledge'
import { useKnowledgePage } from '@/pages/Knowledge/scripts/useKnowledgePage'

beforeEach(() => {
  vi.spyOn(api, 'listDocuments').mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
  vi.spyOn(api, 'readBase')
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 文档后台轮询相关测试。 */
describe('pollDocuments', () => {
  /** 验证后台轮询保留既有错误提示且不重复拉取库统计信息。 */
  it('保留上一次动作留下的错误，且不重读库统计', async () => {
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    page.error.value = '这份内容已经在这个库里了'
    await page.pollDocuments()
    expect(api.listDocuments).toHaveBeenCalledOnce()
    expect(api.readBase).not.toHaveBeenCalled()
    expect(page.error.value).toBe('这份内容已经在这个库里了')
  })

  /** 验证后台轮询不会触发顶栏刷新加载状态。 */
  it('后台轮询不转顶栏的刷新圈', async () => {
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    const running = page.pollDocuments()
    expect(page.isRefreshing.value).toBe(false)
    await running
  })

  /** 验证后台轮询沿用当前页码与每页条数。 */
  it('后台轮询沿用当前文档页码与每页条数', async () => {
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    page.documentPage.value = 3
    page.documentSize.value = 50
    await page.pollDocuments()
    expect(api.listDocuments).toHaveBeenCalledWith(
      'b1',
      { page: 3, size: 50 },
      expect.any(AbortSignal),
    )
  })
})
