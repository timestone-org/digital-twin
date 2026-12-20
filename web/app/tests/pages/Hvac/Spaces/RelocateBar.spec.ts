/**
 * @fileoverview 空调改派条组件的显示与交互测试。
 */
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { DtSelectOption } from '@dt/contracts'

import RelocateBar from '@/pages/Hvac/Spaces/components/RelocateBar.vue'

const FIRST: DtSelectOption[] = [{ value: 'r1', label: '注塑房' }] // 初始房间选项列表
const SECOND: DtSelectOption[] = [{ value: 'r9', label: '西装配房' }] // 切换后的房间选项列表

/** 空调改派条组件测试。 */
describe('改派条', () => {
  /** 验证改派条展示当前已选空调台数。 */
  it('报出已选台数', () => {
    const wrapper = mount(RelocateBar, {
      props: { count: 3, roomOptions: FIRST, isBusy: false },
    })
    expect(wrapper.text()).toContain('已选 3 台')
  })

  /** 验证房间选项变更后清空已选目标房间。 */
  it('换了一批房间选项就把已选目标清掉', async () => {
    const wrapper = mount(RelocateBar, {
      props: { count: 1, roomOptions: FIRST, isBusy: false },
    })
    await wrapper.find('.dt-select__trigger').trigger('click')
    await flushPromises()
    const option = document.querySelector('.dt-select-menu__item')
    option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    const submit = wrapper
      .findAll('button')
      .find((node) => node.text().includes('确认改派'))
    expect(submit?.attributes('disabled')).toBeUndefined()

    await wrapper.setProps({ roomOptions: SECOND })
    await flushPromises()
    expect(submit?.attributes('disabled')).toBeDefined()
  })

  /** 验证提交期间禁用目标房间选择器。 */
  it('提交中时不许再改目标房间', () => {
    const wrapper = mount(RelocateBar, {
      props: { count: 1, roomOptions: FIRST, isBusy: true },
    })
    expect(wrapper.find('.dt-select__trigger').attributes('disabled')).toBe('')
  })
})
