/**
 * @fileoverview 未解析绑定弹窗的明细展示、操作去向事件与关闭路径契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { UnresolvedBinding } from '@dt/contracts'

import UnresolvedBindingsDialog from '@/pages/Home/components/UnresolvedBindingsDialog.vue'

// 测试用未解析绑定明细列表
const LIST: UnresolvedBinding[] = [
  {
    nodeKey: 'src-1:PV.P',
    fieldKey: 'value',
    sourceKind: 'opcua',
    reason: '点位不存在',
  },
  {
    nodeKey: 'src-1:PV.Q',
    fieldKey: 'rows[0].value',
    sourceKind: 'archive',
    reason: '台账未登记',
  },
]

/**
 * 挂载未解析绑定弹窗组件。
 * @param list 未解析绑定明细列表
 */
function mountDialog(list: UnresolvedBinding[] = LIST) {
  return mount(UnresolvedBindingsDialog, {
    props: {
      open: true,
      count: list.length,
      list,
      dashboardName: '光伏总览',
    },
    global: { stubs: { Teleport: true } },
  })
}

/**
 * 点击文本包含指定关键字的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮文本关键字
 */
async function clickText(
  wrapper: ReturnType<typeof mountDialog>,
  label: string,
): Promise<void> {
  const hit = wrapper
    .findAll('button')
    .find((button) => button.text().includes(label))
  expect(hit, `没有文案含「${label}」的按钮`).toBeDefined()
  await hit?.trigger('click')
}

/** 验证未解析绑定摘要与明细列表展示。 */
describe('明细', () => {
  /** 验证展示未解析条数、保留提示与大屏名称。 */
  it('说清绑定是保留了而不是丢了，并给出条数与屏名', () => {
    const wrapper = mountDialog()

    expect(wrapper.text()).toContain('有 2 条绑定')
    expect(wrapper.text()).toContain('已保留原绑定')
    expect(wrapper.text()).toContain('光伏总览')
  })

  /** 验证逐条展示字段槽键、点位标识与失败原因。 */
  it('逐条列出槽键、点位身份与原因', () => {
    const wrapper = mountDialog()

    expect(wrapper.text()).toContain('rows[0].value')
    expect(wrapper.text()).toContain('src-1:PV.P')
    expect(wrapper.text()).toContain('台账未登记')
  })

  /** 验证明细为空时不渲染列表容器。 */
  it('明细为空时只留总述，不渲染空列表框', () => {
    const wrapper = mountDialog([])

    expect(wrapper.find('.dt-unresolved').exists()).toBe(false)
  })
})

/** 验证预览大屏与留在此页操作事件。 */
describe('两个去向', () => {
  /** 验证点击预览大屏触发 preview 事件。 */
  it('点去预览抛 preview', async () => {
    const wrapper = mountDialog()

    await clickText(wrapper, '预览大屏')

    expect(wrapper.emitted('preview')).toHaveLength(1)
  })

  /** 验证点击留在此页触发 dismiss 事件。 */
  it('点留在此页抛 dismiss', async () => {
    const wrapper = mountDialog()

    await clickText(wrapper, '留在此页')

    expect(wrapper.emitted('dismiss')).toHaveLength(1)
  })
})

/** 验证弹窗右上角关闭路径。 */
describe('弹窗自带的关闭路径', () => {
  /** 验证点击右上角关闭按钮触发关闭事件。 */
  it('点弹窗右上角的关闭键把 update:open(false) 转出去', async () => {
    const wrapper = mountDialog()

    await wrapper.find('[aria-label="关闭"]').trigger('click')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
