/** @fileoverview 工作页签的查询生命周期：未应用的条件不应自动提交。 */
import { defineComponent, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { useTrendRefresh } from '@/features/trend/useTrendRefresh'

/** 验证切回工作页签时仅重查已完成或中断的查询并忽略草稿与失败态。 */
it('切回时只重查完成过或被中断的请求，放弃草稿与失败结果', async () => {
  const request = {
    loading: ref(false),
    dirty: ref(false),
    failure: ref<string | null>(null),
    selected: ref(['temp']),
    query: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn(),
  }
  const view = defineComponent({
    setup: () => ({ time: useTrendRefresh(request, () => '24h') }),
    template: '<span>{{time}}</span>',
  })
  const active = ref(true)
  const wrapper = mount(
    defineComponent({
      components: { TrendView: view },
      setup: () => ({ active }),
      template: '<KeepAlive><TrendView v-if="active"/></KeepAlive>',
    }),
  )
  /** 模拟离开并重新切回缓存中的趋势页签。 */
  async function switchTabs() {
    active.value = false
    await flushPromises()
    active.value = true
    await flushPromises()
  }
  await switchTabs()
  expect(request.query).not.toHaveBeenCalled()
  request.loading.value = true
  request.loading.value = false
  await flushPromises()
  expect(wrapper.text()).toMatch(/\d+:\d+:\d+/)
  await switchTabs()
  expect(request.query).toHaveBeenCalledTimes(1)
  request.dirty.value = true
  await switchTabs()
  expect(request.query).toHaveBeenCalledTimes(1)
  request.dirty.value = false
  request.loading.value = true
  request.failure.value = '读取失败'
  request.loading.value = false
  await switchTabs()
  expect(wrapper.text()).toBe('')
  expect(request.query).toHaveBeenCalledTimes(1)
  request.failure.value = null
  request.loading.value = true
  await switchTabs()
  expect(request.query).toHaveBeenCalledTimes(2)
  request.dirty.value = true
  request.selected.value = ['temp', 'pressure']
  request.loading.value = true
  await switchTabs()
  expect(request.query).toHaveBeenCalledTimes(3)
  request.loading.value = true
  request.selected.value = ['pressure']
  await switchTabs()
  expect(request.query).toHaveBeenCalledTimes(3)
  expect(request.dispose).toHaveBeenCalledTimes(7)
  wrapper.unmount()
})
