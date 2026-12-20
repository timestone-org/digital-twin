/**
 * @fileoverview 报告编辑器顶栏工具条契约：保存与生成常驻，窄屏下报告期与试算收纳进浮层。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import ReportEditorToolbar from '@/pages/Reports/Editor/components/ReportEditorToolbar.vue'

// 报告编辑器顶栏工具条的基础测试属性。
const BASE_PROPS = {
  period: '2026-08',
  granularity: 'month' as const,
  hasTemplate: true,
  isDirty: false,
  isSaving: false,
  isTrialing: false,
  canEdit: true,
  canGenerate: true,
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证报告编辑器顶栏工具条在不同宽度下的展示与交互行为。 */
describe('ReportEditorToolbar', () => {
  /** 验证宽屏下工具条各控件全部直显并正确触发对应事件。 */
  it('宽屏下报告期、试算、保存模板与生成按钮全部直显并正常抛事件', async () => {
    const wrapper = mount(ReportEditorToolbar, {
      attachTo: document.body,
      props: { ...BASE_PROPS, maxWidth: 640 },
    })

    expect(wrapper.find('input[aria-label="报告期"]').exists()).toBe(true)
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '试算')
      ?.trigger('click')
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '保存模板')
      ?.trigger('click')
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '生成 Word')
      ?.trigger('click')

    expect(wrapper.emitted('trial')).toHaveLength(1)
    expect(wrapper.emitted('save')).toHaveLength(1)
    expect(wrapper.emitted('generate')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证窄屏下保存与生成保持常驻，报告期与试算收纳到更多浮层且仍可操作。 */
  it('窄屏下保存与生成常驻，报告期步进与试算收进更多浮层可操作', async () => {
    const wrapper = mount(ReportEditorToolbar, {
      attachTo: document.body,
      props: { ...BASE_PROPS, isDirty: true, maxWidth: 160 },
    })

    expect(
      wrapper.findAll('button').some((item) => item.text() === '保存模板'),
    ).toBe(true)
    expect(
      wrapper.findAll('button').some((item) => item.text() === '保存并生成'),
    ).toBe(true)
    expect(wrapper.find('input[aria-label="报告期"]').exists()).toBe(false)

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()

    expect(
      document.body.querySelector('input[aria-label="报告期"]'),
    ).not.toBeNull()
    document.body
      .querySelector<HTMLButtonElement>('[data-toolbar-overflow-item="trial"]')
      ?.click()
    await flushPromises()
    expect(wrapper.emitted('trial')).toHaveLength(1)
    wrapper.unmount()
  })
})
