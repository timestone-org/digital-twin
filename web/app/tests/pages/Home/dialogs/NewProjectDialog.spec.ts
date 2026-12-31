/**
 * @fileoverview 新建项目弹窗的渲染、关闭、提交校验与重开重置契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import NewProjectDialog from '@/pages/Home/components/NewProjectDialog.vue'

/**
 * 挂载新建项目弹窗组件。
 * @param open 弹窗是否打开
 */
function mountDialog(open: boolean) {
  return mount(NewProjectDialog, {
    props: { open, loading: false },
    global: { stubs: { Teleport: true } },
  })
}

/**
 * 点击文本包含指定关键字的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮文本关键字
 */
function clickButton(
  wrapper: ReturnType<typeof mountDialog>,
  label: string,
): void {
  const hit = wrapper
    .findAll('button')
    .find((button) => button.text().includes(label))
  expect(hit, `没有文案含「${label}」的按钮`).toBeDefined()
  void hit?.trigger('click')
}

/** 验证新建项目弹窗的显示与关闭行为。 */
describe('渲染与关闭', () => {
  /** 验证关闭状态下不渲染弹窗内容。 */
  it('关着时不渲染弹窗内容', () => {
    expect(mountDialog(false).text()).not.toContain('新建项目')
  })

  /** 验证打开状态下展示标题、名称与描述输入项。 */
  it('打开时渲染标题与两个字段', () => {
    const wrapper = mountDialog(true)

    expect(wrapper.text()).toContain('新建项目')
    expect(wrapper.text()).toContain('项目名称')
    expect(wrapper.text()).toContain('描述')
  })

  /** 验证点击取消触发关闭事件。 */
  it('点取消抛 update:open(false)', () => {
    const wrapper = mountDialog(true)

    clickButton(wrapper, '取消')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})

/** 验证新建项目提交载荷、空值禁用与表单重置。 */
describe('提交', () => {
  /** 验证提交时去除名称与描述的首尾空白。 */
  it('名字与描述都去掉首尾空白再抛出去', async () => {
    const wrapper = mountDialog(true)
    await wrapper.find('input').setValue('  园区能源  ')
    await wrapper.find('textarea').setValue('  说明  ')

    clickButton(wrapper, '创建项目')

    expect(wrapper.emitted('submit')).toEqual([
      [{ name: '园区能源', description: '说明' }],
    ])
  })

  /** 验证名称仅含空白时禁止触发提交事件。 */
  it('名字为空时提交按钮禁用，点不出 submit', async () => {
    const wrapper = mountDialog(true)
    await wrapper.find('input').setValue('   ')

    clickButton(wrapper, '创建项目')

    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  /** 验证重新打开弹窗时清空上次输入内容。 */
  it('再次打开时清空上一次的输入，不把「再建一个」变成「改上一个」', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await wrapper.find('input').setValue('第一个')

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })

    expect(wrapper.find('input').element.value).toBe('')
  })
})
