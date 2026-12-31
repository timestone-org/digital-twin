/**
 * @fileoverview 批量新建部件对话框测试：验证候选禁选、全选范围、确认结果与重新打开重置状态。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import BulkPartsDialog from '@/pages/TwinEditor/components/BulkPartsDialog.vue'

// 候选模型节点测试夹具
const CANDIDATES = [
  { name: 'Pump_01', takenBy: '一号泵' },
  { name: 'Pump_02', takenBy: null },
  { name: 'Tank_A', takenBy: null },
]

/**
 * 挂载批量新建部件对话框。
 * @param open 对话框开关状态
 */
function mountDialog(open = true) {
  return mount(BulkPartsDialog, {
    props: { open, candidates: CANDIDATES },
    global: { stubs: { Teleport: true } },
  })
}

/**
 * 勾选指定序号的复选框。
 * @param wrapper 对话框包装器
 * @param index 复选框序号
 */
async function check(
  wrapper: ReturnType<typeof mountDialog>,
  index: number,
): Promise<void> {
  const boxes = wrapper.findAll('input[type="checkbox"]')
  await boxes[index]?.setValue(true)
}

/** 候选节点列表测试。 */
describe('候选列表', () => {
  /** 验证已认领节点禁选并展示所属部件名。 */
  it('已被认领的节点禁选，并说出被谁占了', () => {
    const wrapper = mountDialog()

    expect(wrapper.text()).toContain('已属于 一号泵')
    const boxes = wrapper.findAll('input[type="checkbox"]')
    expect(boxes[1]?.attributes('disabled')).toBeDefined()
    expect(boxes[2]?.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证全选仅选中未认领节点。 */
  it('全选只覆盖可选项，不碰已认领的', async () => {
    const wrapper = mountDialog()

    await check(wrapper, 0)

    expect(wrapper.text()).toContain('建 2 个部件')
    wrapper.unmount()
  })
})

/** 批量创建确认操作测试。 */
describe('确认', () => {
  /** 验证点击确认派发选中节点列表并关闭对话框。 */
  it('上抛选中的节点名并关闭', async () => {
    const wrapper = mountDialog()

    await check(wrapper, 2)
    await wrapper.get('[data-test="bulk-confirm"]').trigger('click')

    expect(wrapper.emitted('confirm')?.[0]).toEqual([['Pump_02']])
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  /** 验证未选择节点时确认按钮禁用。 */
  it('一个都没选时确认键是禁用的', () => {
    const wrapper = mountDialog()

    const confirm = wrapper.get('[data-test="bulk-confirm"]')
    expect(confirm.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

/** 对话框重新打开状态重置测试。 */
describe('重新打开', () => {
  /** 验证再次打开对话框时清空上次勾选记录。 */
  it('清掉上一次的勾选——留着会让人以为没选却建出一堆部件', async () => {
    const wrapper = mountDialog(false)

    await wrapper.setProps({ open: true })
    await check(wrapper, 2)
    expect(wrapper.text()).toContain('建 1 个部件')

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })

    expect(wrapper.text()).toContain('建 0 个部件')
    wrapper.unmount()
  })
})

/** 无候选节点空状态测试。 */
describe('空态', () => {
  /** 验证无候选节点时提示先选择模型。 */
  it('模型还没节点时告诉用户先去选模型', () => {
    const wrapper = mount(BulkPartsDialog, {
      props: { open: true, candidates: [] },
      global: { stubs: { Teleport: true } },
    })

    expect(wrapper.text()).toContain('先在「模型与场景」中选择模型')
    wrapper.unmount()
  })
})
