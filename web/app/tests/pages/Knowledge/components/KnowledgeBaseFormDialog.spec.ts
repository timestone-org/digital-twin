/**
 * @fileoverview 新建知识库弹窗的防重复提交行为测试。
 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import KnowledgeBaseFormDialog from '@/pages/Knowledge/components/KnowledgeBaseFormDialog.vue'

enableAutoUnmount(afterEach)

/**
 * 挂载并打开新建知识库弹窗。
 * @param isBusy 是否处于提交中状态
 */
function open(isBusy = false) {
  return mount(KnowledgeBaseFormDialog, {
    props: { modelValue: true, isBusy, error: '' },
    global: { stubs: { teleport: true } },
  })
}

/** 知识库弹窗提交行为测试。 */
describe('提交', () => {
  /** 验证回车与表单提交同时触发时仅提交一次。 */
  it('⚠ 回车只提交一次', async () => {
    const wrapper = open()
    await wrapper.get('input').setValue('锅炉运维手册')
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([['锅炉运维手册', '']])
  })

  /** 验证处于提交中状态时不再重复提交。 */
  it('在飞时不再提交', async () => {
    const wrapper = open(true)
    await wrapper.get('input').setValue('锅炉运维手册')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })
})
