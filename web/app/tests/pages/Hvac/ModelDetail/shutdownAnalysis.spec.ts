/** @fileoverview 关机分析通过共享选择器指定历史观测的机组范围。 */
import { DtDateTimeInput, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import * as api from '@/api/hvac'
import ShutdownAnalysisPanel from '@/pages/Hvac/ModelDetail/components/ShutdownAnalysisPanel.vue'

it('用共享选择器选择机组，并按所选机组请求关机分析', async () => {
  const analyze = vi
    .spyOn(api, 'getAcShutdownAnalysis')
    .mockRejectedValueOnce(new Error('暂无历史'))
  const wrapper = mount(ShutdownAnalysisPanel, {
    props: { modelId: 'room-model', serials: ['K09', 'K10'] },
  })
  try {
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
    wrapper.unmount()
    analyze.mockRestore()
  }
})
