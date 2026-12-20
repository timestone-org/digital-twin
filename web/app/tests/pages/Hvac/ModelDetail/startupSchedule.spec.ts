/** @fileoverview 目标达标时刻跨日倒推、瞬时达标与已错过的开机窗口。 */
import type { ModelRecommendEntry } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import StartupSchedule from '@/pages/Hvac/ModelDetail/components/StartupSchedule.vue'

const entry: ModelRecommendEntry = {
  running_set: ['A'],
  set_key: 'A',
  p10: 0,
  p50: 15,
  p90: 25,
  interval_width_minutes: 25,
  instant_probability: 0.3,
  reliability: 'reliable',
  is_dedicated: false,
  is_recommended: true,
}

/** 验证按 P50 与 P90 跨日倒推开机时间，且已过目标不给出开机时刻。 */
it('按 P50 和 P90 分别倒推到前一日，已过的目标不再给开机时间', async () => {
  const wrapper = mount(StartupSchedule, {
    props: { entries: [entry], now: new Date(2026, 11, 4, 23, 50) },
  })
  await wrapper.get('input[type="datetime-local"]').setValue('2026-12-05T00:10')
  expect(wrapper.text()).toContain('2026-12-04 23:55')
  expect(wrapper.text()).toContain('2026-12-04 23:45')
  expect(wrapper.text()).toContain('已错过')
  await wrapper.get('input[type="datetime-local"]').setValue('2026-12-04T23:40')
  expect(wrapper.text()).toContain('目标时刻已过')
  expect(wrapper.find('dl').exists()).toBe(false)
  wrapper.unmount()
})

/** 验证瞬时达标场景可直接在目标时刻开机。 */
it('瞬时达标可在目标时刻开机', async () => {
  const wrapper = mount(StartupSchedule, {
    props: {
      entries: [{ ...entry, p50: 0, p90: 0 }],
      now: new Date(2026, 11, 4, 23, 0),
    },
  })
  await wrapper.get('input[type="datetime-local"]').setValue('2026-12-05T00:10')
  expect(wrapper.findAll('dd').map((item) => item.text())).toEqual([
    '2026-12-05 00:10',
    '2026-12-05 00:10',
  ])
  wrapper.unmount()
})
