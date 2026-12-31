/**
 * @fileoverview 绑定自检弹窗的加载中、通过、异常明细、空态与关闭路径契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import type { ValidationReport } from '@/api/dashboard'
import ValidateBindingsDialog from '@/pages/Home/components/ValidateBindingsDialog.vue'

/**
 * 挂载绑定自检弹窗组件。
 * @param loading 是否正在检查
 * @param result 自检报告结果
 */
function mountDialog(
  loading: boolean,
  result: ValidationReport | null,
): ReturnType<typeof mount> {
  return mount(ValidateBindingsDialog, {
    props: { open: true, loading, result, dashboardName: '光伏总览' },
    global: { stubs: { Teleport: true } },
  })
}

/** 验证自检弹窗在检查中、通过、异常与无结果状态下的展示。 */
describe('三态', () => {
  /** 验证检查中展示加载提示。 */
  it('在查时给转圈而不是空白', () => {
    const wrapper = mountDialog(true, null)

    expect(wrapper.text()).toContain('检查中')
  })

  /** 验证全部引用可解析时展示通过提示。 */
  it('全绿时说得出可以上线', () => {
    const wrapper = mountDialog(false, {
      dashboardId: 'd1',
      isValid: true,
      issues: [],
    })

    expect(wrapper.text()).toContain('所有绑定引用均可解析')
  })

  /** 验证存在异常时逐条展示字段路径、错误码与说明。 */
  it('有问题时逐条摆出字段路径、错误码与原因', () => {
    const wrapper = mountDialog(false, {
      dashboardId: 'd1',
      isValid: false,
      issues: [
        {
          field: 'nodes[2].bindings[0].nodeKey',
          code: 'point_missing',
          message: '点位不存在',
        },
      ],
    })

    expect(wrapper.text()).toContain('有 1 处绑定引用无法解析')
    expect(wrapper.text()).toContain('nodes[2].bindings[0].nodeKey')
    expect(wrapper.text()).toContain('point_missing')
    expect(wrapper.text()).toContain('点位不存在')
  })

  /** 验证无自检结果时展示空态提示。 */
  it('还没有结果时说明白，而不是渲染一片空', () => {
    const wrapper = mountDialog(false, null)

    expect(wrapper.text()).toContain('暂无自检结果')
  })
})

/** 验证页脚关闭按钮行为。 */
describe('关闭', () => {
  /** 验证点击关闭触发弹窗关闭事件。 */
  it('点关闭抛 update:open(false)', async () => {
    const wrapper = mountDialog(false, null)
    const hit = wrapper
      .findAll('button')
      .find((button) => button.text().includes('关闭'))

    await hit?.trigger('click')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})

/** 验证弹窗右上角关闭路径。 */
describe('弹窗自带的关闭路径', () => {
  /** 验证点击右上角关闭按钮触发关闭事件。 */
  it('点弹窗右上角的关闭键把 update:open(false) 转出去', async () => {
    const wrapper = mountDialog(false, null)

    await wrapper.find('[aria-label="关闭"]').trigger('click')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
