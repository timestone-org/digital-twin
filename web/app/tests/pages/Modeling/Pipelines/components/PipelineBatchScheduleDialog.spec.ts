/** @fileoverview 批量定时弹窗的默认保留策略、间隔约束与权限变化。 */
import { PERMISSION_CODES } from '@dt/contracts'
import { DtCheckbox, DtModal, DtNumberInput, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PipelineBatchScheduleDialog from '@/pages/Modeling/Pipelines/components/PipelineBatchScheduleDialog.vue'
import { useAuthStore } from '@/stores/auth'

const wrappers: VueWrapper[] = []
const canPublish = ref(true)
/**
 * 挂载批量定时设置弹窗并登记待清理实例。
 * @param isBusy 是否处于批量执行忙碌状态
 */
function open(isBusy = false) {
  const wrapper = mount(PipelineBatchScheduleDialog, {
    props: { count: 2, isBusy },
    global: { stubs: { Teleport: true } },
  })
  wrappers.push(wrapper)
  return wrapper
}
/**
 * 查找弹窗中的保存并开启按钮。
 * @param wrapper 组件测试包装器
 */
function save(wrapper: VueWrapper) {
  const button = wrapper
    .findAll('button')
    .find((item) => item.text() === '保存并开启')
  if (!button) throw new Error('没有保存按钮')
  return button
}
beforeEach(() => {
  setActivePinia(createPinia())
  canPublish.value = true
  vi.spyOn(useAuthStore(), 'can').mockImplementation(
    (codes) =>
      codes.includes(PERMISSION_CODES.modelingRun) ||
      (codes.includes(PERMISSION_CODES.modelingPublish) && canPublish.value),
  )
})
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.restoreAllMocks()
})
/** 验证弹窗默认采用保留策略并将未配置项设为每天且关闭自动发布。 */
it('默认保留各项配置，未配置项采用每天且不自动发布', async () => {
  const wrapper = open()
  await save(wrapper).trigger('click')
  expect(wrapper.emitted('submit')).toEqual([
    [{ strategy: 'preserve', intervalMinutes: 1440, autoPublish: false }],
  ])
})
/** 验证无效执行间隔会禁用提交并阻止触发保存事件。 */
it.each([undefined, 0, 4, 5.5, 525601])('间隔%s无效时不提交', async (value) => {
  const wrapper = open()
  wrapper.getComponent(DtNumberInput).vm.$emit('update:modelValue', value)
  await flushPromises()
  expect(save(wrapper).attributes('disabled')).toBeDefined()
  await save(wrapper).trigger('click')
  expect(wrapper.emitted('submit')).toBeUndefined()
})
/** 验证五分钟为有效最小间隔，且仅在显式选择时切换为统一策略。 */
it('五分钟为有效下限，明确选择统一策略才替换', async () => {
  const wrapper = open()
  wrapper.getComponent(DtNumberInput).vm.$emit('update:modelValue', 5)
  wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'replace')
  await flushPromises()
  await save(wrapper).trigger('click')
  expect(wrapper.emitted('submit')).toEqual([
    [{ strategy: 'replace', intervalMinutes: 5, autoPublish: false }],
  ])
})
/** 验证外部更新选中数量不会重置用户正在编辑的定时参数。 */
it('更新所选数量不重置正在编辑的设置', async () => {
  const wrapper = open()
  wrapper.getComponent(DtNumberInput).vm.$emit('update:modelValue', 60)
  wrapper.getComponent(DtCheckbox).vm.$emit('update:modelValue', true)
  await wrapper.setProps({ count: 3 })
  await save(wrapper).trigger('click')
  expect(wrapper.emitted('submit')).toEqual([
    [{ strategy: 'preserve', intervalMinutes: 60, autoPublish: true }],
  ])
})
/** 验证失去发布权限时禁用提交并保留已勾选的自动发布状态。 */
it('失去发布权限后不将已选自动发布静默清成false', async () => {
  const wrapper = open()
  wrapper.getComponent(DtCheckbox).vm.$emit('update:modelValue', true)
  await flushPromises()
  canPublish.value = false
  await flushPromises()
  expect(save(wrapper).attributes('disabled')).toBeDefined()
  await save(wrapper).trigger('click')
  expect(wrapper.emitted('submit')).toBeUndefined()
  expect(wrapper.getComponent(DtCheckbox).props('modelValue')).toBe(true)
})
/** 验证忙碌期间锁定表单输入与关闭入口，仅保留停止后续操作按钮。 */
it('忙碌时锁定输入和关闭路径，只允许停止后续操作', async () => {
  const wrapper = open(true)
  expect(wrapper.getComponent(DtNumberInput).props('disabled')).toBe(true)
  expect(wrapper.getComponent(DtSelect).props('disabled')).toBe(true)
  expect(wrapper.getComponent(DtCheckbox).props('disabled')).toBe(true)
  wrapper.getComponent(DtModal).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(wrapper.emitted('close')).toBeUndefined()
  const stop = wrapper
    .findAll('button')
    .find((item) => item.text() === '停止后续操作')
  await stop?.trigger('click')
  expect(wrapper.emitted('stop')).toEqual([[]])
})
