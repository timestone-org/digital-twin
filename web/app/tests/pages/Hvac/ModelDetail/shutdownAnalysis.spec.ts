/** @fileoverview 关机分析通过共享选择器指定历史观测的机组范围。 */
import { DtDateTimeInput, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import * as api from '@/api/hvac'
import * as location from '@/features/hvac/locationCatalog'
import { model, STAMP } from '@/testing/modelFixtures'
import ShutdownAnalysisPanel from '@/pages/Hvac/ModelDetail/components/ShutdownAnalysisPanel.vue'

it('用共享选择器选择机组，并按所选机组请求关机分析', async () => {
  const analyze = vi
    .spyOn(api, 'getAcShutdownAnalysis')
    .mockRejectedValueOnce(new Error('暂无历史'))
  const { room, workshop } = model()
  const units = vi.spyOn(location, 'listRoomUnits').mockResolvedValue(
    ['K10', 'K09'].map((serial) => ({
      id: serial,
      serial,
      name: serial,
      room,
      workshop,
      created_at: STAMP,
      updated_at: STAMP,
    })),
  )
  const wrapper = mount(ShutdownAnalysisPanel, {
    props: { modelId: 'room-model', roomId: room.id },
  })
  try {
    await flushPromises()
    expect(units).toHaveBeenCalledWith(room.id, expect.any(AbortSignal))
    const unit = wrapper.getComponent(DtSelect)
    expect(unit.props('label')).toBe('机组')
    expect(unit.props('options')).toEqual([
      { value: '', label: '整个房间' },
      { value: 'K09', label: 'K09' },
      { value: 'K10', label: 'K10' },
    ])
    unit.vm.$emit('update:modelValue', 'K10')
    wrapper
      .getComponent(DtDateTimeInput)
      .vm.$emit('update:modelValue', '2026-12-03T01:00:00Z')
    await flushPromises()
    const submit = wrapper
      .findAll('button')
      .find((button) => button.text() === '分析提前关机')
    if (!submit) throw new Error('缺少关机分析按钮')
    await submit.trigger('click')
    await flushPromises()
    expect(analyze).toHaveBeenCalledWith(
      'room-model',
      {
        serial: 'K10',
        target_at: '2026-12-03T01:00:00Z',
        lookback_days: 7,
        margin_minutes: 10,
      },
      expect.any(AbortSignal),
    )
  } finally {
    units.mockRestore()
    wrapper.unmount()
    analyze.mockRestore()
  }
})

it('房间机组查询失败时给出原因，整个房间仍可分析', async () => {
  const units = vi
    .spyOn(location, 'listRoomUnits')
    .mockRejectedValueOnce(new Error('不可达'))
  const wrapper = mount(ShutdownAnalysisPanel, {
    props: { modelId: 'room-model', roomId: 'room-id' },
  })
  try {
    await flushPromises()
    expect(wrapper.text()).toContain('读取房间机组失败')
    expect(wrapper.findComponent(DtSelect).exists()).toBe(false)
    expect(wrapper.findComponent(DtDateTimeInput).exists()).toBe(true)
  } finally {
    wrapper.unmount()
    units.mockRestore()
  }
})
