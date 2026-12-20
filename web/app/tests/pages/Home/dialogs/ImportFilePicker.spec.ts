/**
 * @fileoverview 导入文件选择弹窗的显示控制、文件选择与取消事件契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import ImportFilePicker from '@/pages/Home/components/ImportFilePicker.vue'

/**
 * 挂载导入文件选择弹窗组件。
 * @param open 弹窗是否打开
 */
function mountPicker(open = true) {
  return mount(ImportFilePicker, {
    props: { open },
    global: { stubs: { Teleport: true } },
  })
}

/** 验证文件选择弹窗渲染与事件输出。 */
describe('选文件', () => {
  /** 验证关闭状态下不渲染弹窗内容。 */
  it('关着时什么都不渲染', () => {
    expect(mountPicker(false).text()).toBe('')
  })

  /** 验证打开状态下提示支持的导出包格式。 */
  it('开着时说清只认本系统导出的包', () => {
    expect(mountPicker().text()).toContain('仅支持本系统导出的大屏包')
  })

  /** 验证选中文件后触发 pick 事件并携带该文件。 */
  it('选中一个文件就把它抛出去', async () => {
    const wrapper = mountPicker()
    const file = new File(['{}'], 'x.json', { type: 'application/json' })
    const input = wrapper.find('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [file] })

    await input.trigger('change')

    expect(wrapper.emitted('pick')).toEqual([[file]])
  })

  /** 验证未选择文件时不触发 pick 事件。 */
  it('一个文件都没选时不抛 pick', async () => {
    const wrapper = mountPicker()
    const input = wrapper.find('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [] })

    await input.trigger('change')

    expect(wrapper.emitted('pick')).toBeUndefined()
  })

  /** 验证点击取消触发关闭事件。 */
  it('点取消把 update:open(false) 抛出去', async () => {
    const wrapper = mountPicker()
    const hit = wrapper
      .findAll('button')
      .find((button) => button.text().includes('取消'))

    await hit?.trigger('click')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
