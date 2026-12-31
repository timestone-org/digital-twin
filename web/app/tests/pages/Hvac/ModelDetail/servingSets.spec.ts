/** @fileoverview 服务组合的编辑、保存以及最后一个组合的保护。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as hvac from '@/api/hvac'
import ServingSetsPanel from '@/pages/Hvac/ModelDetail/components/ServingSetsPanel.vue'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import { model } from '@/testing/modelFixtures'

afterEach(() => vi.restoreAllMocks())

/** 验证编辑服务组合时支持去重且清空后禁用保存。 */
it('保存自选组合时保留原有组合并去重，移除全部时禁止保存', async () => {
  const initial = model({ serving_sets: [['K11']] })
  const updated = model({ serving_sets: [['K11'], ['K12']] })
  const save = vi.spyOn(hvac, 'saveServingSets').mockResolvedValue(updated)
  const wrapper = mount(ServingSetsPanel, { props: { model: initial } })
  /**
   * 按按钮文本点击操作按钮。
   * @param label 按钮显示文本
   */
  const click = async (label: string) => {
    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === label)
    if (!button) throw new Error(label)
    await button.trigger('click')
  }
  await click('编辑服务组合')
  await wrapper.get('button[aria-label="移除 K11"]').trigger('click')
  expect(
    wrapper
      .findAll('button')
      .find((item) => item.text() === '保存服务组合')
      ?.attributes('disabled'),
  ).toBeDefined()
  const picker = wrapper.getComponent(PlanCombination)
  picker.vm.$emit('add', ['K11'])
  picker.vm.$emit('add', ['K12'])
  picker.vm.$emit('add', ['K12'])
  await flushPromises()
  await click('保存服务组合')
  await flushPromises()
  expect(save).toHaveBeenCalledWith(initial.id, updated.serving_sets)
  expect(wrapper.emitted('saved')).toEqual([[updated]])
  wrapper.unmount()
})
