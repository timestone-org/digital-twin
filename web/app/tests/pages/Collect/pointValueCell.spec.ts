/** @fileoverview 点位表长读数的省略显示、完整提示和质量状态。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import type { PointSample } from '@dt/contracts'

import PointValueCell from '@/pages/Collect/components/PointValueCell.vue'

enableAutoUnmount(afterEach)

/**
 * 构造指定文本读数的正常采样数据。
 * @param value 采样字符串值
 */
function sample(value: string): PointSample {
  return {
    state: 'ok',
    value,
    timestampMs: Date.UTC(2026, 7, 16, 2, 0),
    quality: 'good',
  }
}

/** 验证超长读数截断显示并在悬停提示中展示最新完整值。 */
it('长读数在列宽内省略，悬停显示完整且随推送更新的读数', async () => {
  const value = 'K11+K12+K13+K14+K15+K16'
  const wrapper = mount(PointValueCell, {
    props: { sample: sample(value), unit: null, stale: true },
    attachTo: document.body,
  })
  const trigger = wrapper.get('.dt-tooltip')
  expect(trigger.classes()).toContain('min-w-0')
  expect(trigger.get('.truncate').text()).toBe(value)
  expect(wrapper.text()).toContain('陈旧')
  expect(wrapper.get('[title^="采样时间"]').text()).not.toBe('')
  await trigger.trigger('mouseenter')
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(value)
  const next = value + '+K17'
  await wrapper.setProps({ sample: sample(next) })
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(next)
  await trigger.trigger('mouseleave')
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
})

/** 验证读数失效后清除提示并在报错时仍展示失败原因。 */
it('读数失效后不残留上一个值的提示，取不到时仍能查看原因', async () => {
  const wrapper = mount(PointValueCell, {
    props: { sample: sample('K11+K12+K13+K14+K15+K16'), unit: null },
    attachTo: document.body,
  })
  await wrapper.get('.dt-tooltip').trigger('focusin')
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
  await wrapper.setProps({ sample: undefined })
  expect(wrapper.text()).toContain('未上报')
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  await wrapper.setProps({
    sample: {
      state: 'error',
      errorMessage: '暂无快照值',
    },
  })
  expect(wrapper.text()).toContain('读取失败')
  await wrapper.get('.dt-tooltip').trigger('mouseenter')
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
    '暂无快照值',
  )
})

/** 验证空读数显示占位符且坏质量标签呈危险级别。 */
it('null 读数显示为占位符「—」，bad 质量标签以 danger 级别呈现', () => {
  const wrapper = mount(PointValueCell, {
    props: {
      sample: {
        state: 'ok',
        value: null,
        timestampMs: Date.UTC(2026, 7, 16, 2, 0),
        quality: 'bad',
      },
      unit: '℃',
    },
  })
  expect(wrapper.get('.truncate').text()).toBe('—')
  expect(wrapper.findComponent({ name: 'DtTag' }).props('intent')).toBe(
    'danger',
  )
  expect(wrapper.text()).toContain('质量不可用')
})
