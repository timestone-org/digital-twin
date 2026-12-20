/**
 * @fileoverview 知识库来源配置弹窗在库对象引用更新时的状态保持测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import * as api from '@/api/knowledge'
import type { KnowledgeBase } from '@/api/knowledge'
import KnowledgeSourcesDialog from '@/pages/Knowledge/components/KnowledgeSourcesDialog.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
})
afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 构造测试用知识库数据对象。
 * @param over 需要覆盖的字段
 */
function base(over: Partial<KnowledgeBase> = {}): KnowledgeBase {
  return {
    id: 'b1',
    name: '库',
    description: '',
    strategy: 'hybrid',
    embeddingModel: null,
    dimensions: null,
    documentCount: 1,
    createdAt: '',
    ...over,
  }
}

/** 知识库来源配置弹窗相关测试。 */
describe('KnowledgeSourcesDialog', () => {
  /** 验证同标识知识库对象更新时不会重新拉取来源或重置表单。 */
  it('同 id 的库对象被替换时不重拉、不重置', async () => {
    const list = vi.spyOn(api, 'listSources').mockResolvedValue([])
    const wrapper = mount(KnowledgeSourcesDialog, {
      props: { modelValue: true, base: base(), sourceKinds: ['platform'] },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ base: base({ documentCount: 2 }) })
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(1)
  })
})
