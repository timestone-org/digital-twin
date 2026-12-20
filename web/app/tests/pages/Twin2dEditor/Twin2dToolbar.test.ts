/**
 * @fileoverview 编辑器顶栏工具栏契约测试，覆盖动作事件、禁用规则、诊断计数、对齐提示与溢出收纳。
 */
import { DtIconButton } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import Twin2dToolbar from '@/pages/Twin2dEditor/components/Twin2dToolbar.vue'

/** 工具栏组件属性接口。 */
interface ToolbarProps {
  isDirty: boolean
  isSaving: boolean
  canUndo: boolean
  canRedo: boolean
  issueCount: number
  parityText: string
  parityExact: boolean
  cropExact: boolean
  alignCrops: boolean
  maxWidth?: number
}

/**
 * 挂载顶栏工具栏组件。
 * @param over 需要覆盖的默认属性
 */
function mountToolbar(over: Partial<ToolbarProps> = {}) {
  return mount(Twin2dToolbar, {
    attachTo: document.body,
    props: {
      isDirty: false,
      isSaving: false,
      canUndo: false,
      canRedo: false,
      issueCount: 0,
      parityText: '上屏后 66%',
      parityExact: false,
      cropExact: false,
      alignCrops: false,
      ...over,
    },
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证撤销与重做按钮状态、事件、无障碍标签与图标渲染。 */
describe('撤销重做', () => {
  /** 验证工具栏不包含重复返回按钮。 */
  it('工具栏里没有返回键', () => {
    expect(mountToolbar().find('[data-test="back"]').exists()).toBe(false)
  })

  /** 验证不可撤销时撤销按钮禁用且不触发事件。 */
  it('没得撤销时撤销键禁用，点不出事件', async () => {
    const wrapper = mountToolbar()

    expect(
      wrapper.find('[data-test="undo"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(wrapper.emitted('undo')).toBeUndefined()
  })

  /** 验证可撤销时点击抛出 undo 事件。 */
  it('可以撤销时点了抛 undo', async () => {
    const wrapper = mountToolbar({ canUndo: true })

    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(wrapper.emitted('undo')).toHaveLength(1)
  })

  /** 验证不可重做时重做按钮禁用。 */
  it('没得重做时重做键禁用', () => {
    expect(
      mountToolbar().find('[data-test="redo"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证可重做时点击抛出 redo 事件。 */
  it('可以重做时点了抛 redo', async () => {
    const wrapper = mountToolbar({ canRedo: true })

    await wrapper.find('[data-test="redo"]').trigger('click')

    expect(wrapper.emitted('redo')).toHaveLength(1)
  })

  /** 验证撤销与重做按钮均带有 aria-label。 */
  it('撤销与重做键都带 aria-label', () => {
    const wrapper = mountToolbar()

    expect(wrapper.find('[data-test="undo"]').attributes('aria-label')).toBe(
      '撤销',
    )
    expect(wrapper.find('[data-test="redo"]').attributes('aria-label')).toBe(
      '重做',
    )
  })

  /** 验证主要工具栏按钮均渲染对应图标。 */
  it('每个键都真的画出了图标', () => {
    const wrapper = mountToolbar({ issueCount: 2 })

    for (const key of ['undo', 'redo', 'fit', 'issues', 'save']) {
      expect(
        wrapper.find(`[data-test="${key}"]`).find('.dt-icon').exists(),
      ).toBe(true)
    }
  })
})

/** 验证适应画布按钮始终可用且语义明确。 */
describe('适应画布', () => {
  /** 验证文档无未保存改动时适应画布按钮仍可点击。 */
  it('文档干净时也点得动', async () => {
    const wrapper = mountToolbar()

    expect(
      wrapper.find('[data-test="fit"]').attributes('disabled'),
    ).toBeUndefined()
    await wrapper.find('[data-test="fit"]').trigger('click')

    expect(wrapper.emitted('fit')).toHaveLength(1)
  })

  /** 验证适应画布按钮带有 aria-label。 */
  it('取景键带 aria-label', () => {
    expect(
      mountToolbar().find('[data-test="fit"]').attributes('aria-label'),
    ).toBe('适应画布')
  })
})

/** 验证保存按钮可用性控制与保存状态文案展示。 */
describe('保存', () => {
  /** 验证无改动时保存按钮禁用。 */
  it('没有改动时保存键禁用', () => {
    expect(
      mountToolbar().find('[data-test="save"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证有改动时点击保存抛出 save 事件。 */
  it('有改动时点了抛 save', async () => {
    const wrapper = mountToolbar({ isDirty: true })

    await wrapper.find('[data-test="save"]').trigger('click')

    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  /** 验证保存进行中按钮禁用并忽略重复点击。 */
  it('保存中按钮点不动，避免重复提交', async () => {
    const wrapper = mountToolbar({ isDirty: true, isSaving: true })

    await wrapper.find('[data-test="save"]').trigger('click')

    expect(wrapper.emitted('save')).toBeUndefined()
  })

  /** 验证保存状态槽位在已保存与未保存间切换显示。 */
  it('脏与干净共用常驻定宽状态槽，原地切换已保存与未保存', () => {
    const clean = mountToolbar()
    const dirty = mountToolbar({ isDirty: true })

    expect(clean.find('[data-test="save-status"]').exists()).toBe(true)
    expect(clean.text()).toContain('已保存')
    expect(clean.text()).not.toContain('未保存')
    expect(dirty.find('[data-test="save-status"]').exists()).toBe(true)
    expect(dirty.text()).toContain('未保存')
  })
})

/** 验证诊断问题按钮计数与切换事件。 */
describe('诊断计数', () => {
  /** 验证诊断按钮展示当前问题数量及无障碍标签。 */
  it('按钮上写着问题条数', () => {
    const wrapper = mountToolbar({ issueCount: 3 })

    expect(wrapper.find('[data-test="issues"]').text()).toContain('3')
    expect(wrapper.find('[data-test="issues"]').attributes('aria-label')).toBe(
      '配置问题 3 条',
    )
  })

  /** 验证点击诊断按钮抛出 toggleIssues 事件。 */
  it('点了抛 toggleIssues', async () => {
    const wrapper = mountToolbar({ issueCount: 1 })

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.emitted('toggleIssues')).toHaveLength(1)
  })

  /** 验证无问题时仍可点击打开诊断面板。 */
  it('零问题时也能点开面板看一眼', async () => {
    const wrapper = mountToolbar()

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.emitted('toggleIssues')).toHaveLength(1)
  })
})

/** 验证按大屏格子对齐按钮的文案、可用性与事件。 */
describe('按格子对齐', () => {
  /** 验证存在缩放差异时展示倍率文案并抛出 alignCell 事件。 */
  it('没对上时把倍率写在键面上，点了抛 alignCell', async () => {
    const wrapper = mountToolbar()
    const button = wrapper.find('[data-test="align-cell"]')

    expect(button.text()).toBe('上屏后 66%')
    await button.trigger('click')

    expect(wrapper.emitted('alignCell')).toHaveLength(1)
  })

  /** 验证已 1:1 一致时对齐按钮禁用。 */
  it('已经 1:1 时禁用，点不出事件', async () => {
    const wrapper = mountToolbar({
      parityExact: true,
      parityText: '1:1 与大屏一致',
    })
    const button = wrapper.find('[data-test="align-cell"]')

    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')

    expect(wrapper.emitted('alignCell')).toBeUndefined()
  })

  /** 验证缺少目标尺寸文案时隐藏对齐按钮。 */
  it('不知道这块在大屏上占多大时，这一枚整个不摆', () => {
    const wrapper = mountToolbar({ parityText: '' })

    expect(wrapper.find('[data-test="align-cell"]').exists()).toBe(false)
  })
})

/** 验证画布裁切到内容按钮的可用性与事件。 */
describe('画布裁到内容', () => {
  /** 验证存在留白时点击抛出 cropToContent 事件。 */
  it('还有多余空白时点了抛 cropToContent', async () => {
    const wrapper = mountToolbar()

    await wrapper.find('[data-test="crop-content"]').trigger('click')

    expect(wrapper.emitted('cropToContent')).toHaveLength(1)
  })

  /** 验证已贴合内容时裁切按钮禁用。 */
  it('已经贴着内容时禁用，点不出事件', async () => {
    const wrapper = mountToolbar({ cropExact: true })
    const button = wrapper.find('[data-test="crop-content"]')

    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')

    expect(wrapper.emitted('cropToContent')).toBeUndefined()
  })
})

/** 验证对齐会裁剪节点内容时的禁用保护。 */
describe('对齐会裁到内容时', () => {
  /** 验证会触发裁剪时禁用对齐按钮并给出提示原因。 */
  it('那一枚按不动，且提示说清为什么', async () => {
    const wrapper = mountToolbar({ alignCrops: true })
    const button = wrapper.find('[data-test="align-cell"]')

    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('title')).toContain('裁剪')
    await button.trigger('click')

    expect(wrapper.emitted('alignCell')).toBeUndefined()
  })
})

/** 验证工具栏操作按钮使用的图标语义正确。 */
describe('图标', () => {
  /** 验证适应与裁切按钮不使用搜索或吸附图标。 */
  it('适应与裁到内容不借搜索、吸附的图标', () => {
    const wrapper = mountToolbar()
    const icons: unknown[] = wrapper
      .findAllComponents(DtIconButton)
      .map((button) => button.props('icon'))

    expect(icons).toContain('maximize')
    expect(icons).not.toContain('search')
    expect(icons).not.toContain('magnet')
  })
})

/** 验证窄宽度下工具栏低优先级按钮的溢出收纳与告警角标。 */
describe('低分辨率自适应收纳', () => {
  /** 验证空间受限时核心按钮常驻且收纳菜单可触发被收纳动作。 */
  it('空间不足时撤销重做适应与保存常驻，存在比例偏差被收纳时角标标黄告警', async () => {
    const wrapper = mountToolbar({ maxWidth: 160 })

    expect(wrapper.find('[data-test="undo"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="fit"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="save"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="crop-content"]').exists()).toBe(false)
    expect(
      wrapper.get('[data-test="toolbar-overflow-badge"]').classes(),
    ).toContain('dt-toolbar-bar__badge--warning')

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()

    document.body
      .querySelector<HTMLButtonElement>(
        '[data-toolbar-overflow-item="cropContent"]',
      )
      ?.click()
    await flushPromises()

    expect(wrapper.emitted('cropToContent')).toHaveLength(1)
    wrapper.unmount()
  })
})
