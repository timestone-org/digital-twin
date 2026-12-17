/** @fileoverview 空间配置空调芯片：可勾选时显式展示复选框，只读时展示设备图标。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import type { AcUnit } from '@dt/contracts'

import AcUnitChip from '@/pages/Hvac/Spaces/components/AcUnitChip.vue'

enableAutoUnmount(afterEach)

const UNIT: AcUnit = {
  id: 'u-1',
  serial: 'AC-01',
  name: '一号机组',
  room: { id: 'r-1', name: '洁净室' },
  workshop: { id: 'w-1', name: '一车间' },
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
}

describe('AcUnitChip', () => {
  it('可批量改派时展示显式复选框并在选中态高亮，点击触发 toggle', async () => {
    const wrapper = mount(AcUnitChip, {
      props: { unit: UNIT, isSelected: false, isSelectable: true },
    })
    const box = wrapper.get('[data-test="ac-chip-checkbox"]')
    expect(box.classes()).not.toContain('is-checked')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([[UNIT]])

    await wrapper.setProps({ isSelected: true })
    expect(wrapper.get('[data-test="ac-chip-checkbox"]').classes()).toContain(
      'is-checked',
    )
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
  })

  it('只读不可选时不渲染复选框并禁用按钮', () => {
    const wrapper = mount(AcUnitChip, {
      props: { unit: UNIT, isSelected: false, isSelectable: false },
    })
    expect(wrapper.find('[data-test="ac-chip-checkbox"]').exists()).toBe(false)
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  })
})
