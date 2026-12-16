/**
 * @fileoverview 契约：保存状态槽始终常驻且定宽，在已保存 / 未保存 / 版本已过期间原地切换。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import EditorSaveStatus from '@/features/dashboard/EditorSaveStatus.vue'

describe('EditorSaveStatus', () => {
  it('干净时在常驻状态槽内展示已保存，不含未保存文案', () => {
    const wrapper = mount(EditorSaveStatus, { props: { isDirty: false } })
    const slot = wrapper.get('[data-test="save-status"]')

    expect(slot.attributes('role')).toBe('status')
    expect(slot.attributes('aria-live')).toBe('polite')
    expect(slot.text()).toContain('已保存')
    expect(slot.text()).not.toContain('未保存')
    expect(slot.classes()).not.toContain('dt-save-status--wide')
  })

  it('有改动时原地切换为未保存警告标签', () => {
    const wrapper = mount(EditorSaveStatus, { props: { isDirty: true } })

    expect(wrapper.get('.dt-tag').text()).toContain('未保存')
    expect(wrapper.find('.dt-save-status__saved').exists()).toBe(false)
  })

  it('版本冲突优先于未保存，且允许冲突时启用宽槽位', () => {
    const wrapper = mount(EditorSaveStatus, {
      props: { isDirty: true, hasConflict: true, allowConflict: true },
    })
    const slot = wrapper.get('[data-test="save-status"]')

    expect(slot.classes()).toContain('dt-save-status--wide')
    expect(wrapper.get('.dt-tag').text()).toBe('版本已过期')
  })
})
