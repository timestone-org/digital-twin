/**
 * @fileoverview 报表 API 日期参数控件：单位与格式切换、空名与越界偏移校验、生成占位符并通知 add。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { DtInput, DtSelect } from '@dt/ui'

import ApiDateParam from '@/pages/Reports/Editor/components/ApiDateParam.vue'

/** 验证 API 日期参数控件的校验与占位符生成行为。 */
describe('ApiDateParam', () => {
  /** 验证参数名与偏移校验及合法输入生成占位符。 */
  it('校验参数名和偏移范围，合法输入按单位和输出格式生成占位符', async () => {
    const wrapper = mount(ApiDateParam)
    const addButton = wrapper
      .findAll('button')
      .find((b) => b.text().trim() === '加入参数')
    const [nameInput, shiftInput] = wrapper.findAllComponents(DtInput)
    const [unitSelect, layoutSelect] = wrapper.findAllComponents(DtSelect)
    if (!addButton || !nameInput || !shiftInput || !unitSelect || !layoutSelect)
      throw new Error('missing controls')

    await addButton.trigger('click')
    expect(wrapper.text()).toContain('请填写参数名')
    expect(wrapper.emitted('add')).toBeUndefined()

    nameInput.vm.$emit('update:modelValue', 'stat_day')
    shiftInput.vm.$emit('update:modelValue', '2000')
    await addButton.trigger('click')
    expect(wrapper.text()).toContain('偏移须为 -1200 到 1200 的整数')

    unitSelect.vm.$emit('update:modelValue', 'day')
    unitSelect.vm.$emit('update:modelValue', 'invalid')
    shiftInput.vm.$emit('update:modelValue', '-1')
    layoutSelect.vm.$emit('update:modelValue', 'YYYY-MM-DD')
    await addButton.trigger('click')

    const added = wrapper.emitted('add') ?? []
    expect(added).toHaveLength(1)
    expect(added[0]).toEqual([
      'stat_day',
      expect.stringContaining('YYYY-MM-DD'),
    ])
    wrapper.unmount()
  })
})
