/**
 * @fileoverview 校验保存工具的成功回执、版本缺失处理与失败抛出契约。
 */
import { describe, expect, it, vi } from 'vitest'

import { runSaveTool } from '@/features/ai/saveTool'

/** 测试保存工具的成功返回与异常抛出行为。 */
describe('保存工具', () => {
  /** 验证保存成功时返回行版本及实时推送提示说明。 */
  it('存上了就回行版本，并说清实时推送要下一拍才认新点位', async () => {
    const found = await runSaveTool({
      save: () => Promise.resolve({ isSaved: true, message: null }),
      version: () => 12,
    })
    expect(found).toMatchObject({ ok: true, saved_version: 12 })
    expect(found.note).toContain('实时推送')
  })

  /** 验证成功回执说明保存范围为完整草稿。 */
  it('回执里挑明保存的是整份草稿', async () => {
    const found = await runSaveTool({
      save: () => Promise.resolve({ isSaved: true, message: null }),
      version: () => 1,
    })
    expect(found.note).toContain('完整草稿')
  })

  /** 验证版本缺失时返回 null。 */
  it('版本取不到时给 null，不编一个数出来', async () => {
    const found = await runSaveTool({
      save: () => Promise.resolve({ isSaved: true, message: null }),
      version: () => null,
    })
    expect(found.saved_version).toBeNull()
  })

  /** 验证冲突失败时抛出对应的冲突原因。 */
  it('冲突时抛出那句冲突原因，不静默成功', async () => {
    await expect(
      runSaveTool({
        save: () =>
          Promise.resolve({ isSaved: false, message: '版本旧了，请重新加载' }),
        version: () => 3,
      }),
    ).rejects.toThrow('版本旧了，请重新加载')
  })

  /** 验证失败且无原因说明时抛出默认失败提示。 */
  it('失败又说不出原因时也抛，不留白', async () => {
    await expect(
      runSaveTool({
        save: () => Promise.resolve({ isSaved: false, message: null }),
        version: () => null,
      }),
    ).rejects.toThrow('保存失败')
  })

  /** 验证保存动作自身抛出的错误原样向上传递。 */
  it('保存路径自己抛的照原样透出去', async () => {
    await expect(
      runSaveTool({
        save: () => Promise.reject(new Error('网络断了')),
        version: () => null,
      }),
    ).rejects.toThrow('网络断了')
  })

  /** 验证保存失败时不读取行版本。 */
  it('失败时不去问行版本——那时它还是旧的', async () => {
    const version = vi.fn(() => 3)
    await expect(
      runSaveTool({
        save: () => Promise.resolve({ isSaved: false, message: '冲突' }),
        version,
      }),
    ).rejects.toThrow('冲突')
    expect(version).not.toHaveBeenCalled()
  })
})
