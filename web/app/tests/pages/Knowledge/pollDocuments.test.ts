/**
 * @fileoverview 知识库文档后台轮询的错误保留与无感刷新测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as api from '@/api/knowledge'
import { useKnowledgePage } from '@/pages/Knowledge/scripts/useKnowledgePage'

beforeEach(() => {
  vi.spyOn(api, 'listDocuments').mockResolvedValue([])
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
})
