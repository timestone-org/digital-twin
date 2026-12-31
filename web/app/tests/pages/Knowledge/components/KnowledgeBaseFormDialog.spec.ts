/**
 * @fileoverview 新建与编辑知识库弹窗的防重复提交及提交期关闭拦截行为测试。
 */
import { DtModal } from '@dt/ui'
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

/** 知识库弹窗提交期关闭防护测试。 */
describe('提交期关闭防护', () => {
  /** 验证提交中禁用取消与头部关闭并拦截遮罩和按键关闭。 */
  it('提交中禁用取消与头部关闭，并阻止遮罩与 Esc 触发关闭或脏提示', async () => {
    const wrapper = open(true)
    await wrapper.get('input').setValue('锅炉运维手册')

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(
      wrapper.get('button[aria-label="关闭"]').attributes('disabled'),
    ).toBeDefined()

    const cancel = wrapper
      .findAll('button')
      .find((button) => button.text() === '取消')
    expect(cancel?.attributes('disabled')).toBeDefined()
    await cancel?.trigger('click')
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await wrapper.get('.dt-modal').trigger('keydown', { key: 'Escape' })

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('.dt-modal__guard').exists()).toBe(false)
  })

  /** 验证空闲状态点击取消可正常请求关闭弹窗。 */
  it('空闲状态点击取消触发关闭事件', async () => {
    const wrapper = open(false)
    const cancel = wrapper
      .findAll('button')
      .find((button) => button.text() === '取消')

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    expect(cancel?.attributes('disabled')).toBeUndefined()
    await cancel?.trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })
})
