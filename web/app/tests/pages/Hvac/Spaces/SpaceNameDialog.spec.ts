/**
 * @fileoverview 车间与房间命名弹窗的提交防重测试。
 */
import { describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach } from 'vitest'

import SpaceNameDialog from '@/pages/Hvac/Spaces/components/SpaceNameDialog.vue'

enableAutoUnmount(afterEach)

/**
 * 挂载命名弹窗组件并返回测试包装器。
 * @param isBusy 是否处于提交中状态
 */
function open(isBusy = false) {
  return mount(SpaceNameDialog, {
    props: {
      modelValue: true,
      title: '新建车间',
      description: '',
      initial: '东车间',
      isBusy,
      error: null,
    },
    global: { stubs: { teleport: true } },
  })
}

/** 命名弹窗提交行为测试。 */
describe('提交', () => {
  /** 验证回车触发时仅提交一次。 */
  it('⚠ 回车只提交一次', async () => {
    const wrapper = open()
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })

  /** 验证提交进行中不再重复触发提交。 */
  it('在飞时不再提交', async () => {
    const wrapper = open(true)
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })
})
