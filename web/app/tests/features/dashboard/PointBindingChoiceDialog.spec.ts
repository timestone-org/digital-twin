/** @fileoverview 校验点位绑定选择弹窗的默认选项、切换提交与取消行为。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PointBindingChoiceDialog from '@/features/dashboard/PointBindingChoiceDialog.vue'

/** 点位绑定选择弹窗行为测试。 */
describe('点位绑定选择', () => {
  /** 验证导出与复制操作使用对应默认勾选状态，支持切换提交且重开后复位。 */
  it.each(['export', 'copy'] as const)(
    '%s 使用对应默认值，可切换并提交',
    async (operation) => {
      const wrapper = mount(PointBindingChoiceDialog, {
        props: { open: true, operation, dashboardName: '总览' },
        global: { stubs: { Teleport: true } },
      })
      const checkbox = wrapper.get<HTMLInputElement>('input[type=checkbox]')
      expect(checkbox.element.checked).toBe(operation === 'copy')
      await checkbox.setValue(operation !== 'copy')
      await wrapper.get('[data-test="confirm-transfer"]').trigger('click')
      expect(wrapper.emitted('submit')).toEqual([[operation !== 'copy']])
      await wrapper.setProps({ open: false })
      await wrapper.setProps({ open: true })
      const reopened = wrapper.get<HTMLInputElement>('input[type=checkbox]')
      expect(reopened.element.checked).toBe(operation === 'copy')
      wrapper.unmount()
    },
  )

  /** 验证点击取消仅关闭弹窗且不触发提交事件。 */
  it('取消只关闭弹窗，不提交', async () => {
    const wrapper = mount(PointBindingChoiceDialog, {
      props: { open: true, operation: 'export', dashboardName: '总览' },
      global: { stubs: { Teleport: true } },
    })
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '取消')
      ?.trigger('click')
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    expect(wrapper.emitted('submit')).toBeUndefined()
    wrapper.unmount()
  })
})
