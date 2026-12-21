/**
 * @fileoverview 孪生编辑器顶栏测试：验证动作事件派发、按钮禁用状态、视口模式切换与诊断计数展示。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import TwinEditorToolbar from '@/pages/TwinEditor/components/TwinEditorToolbar.vue'

/** 编辑器顶栏组件属性。 */
interface ToolbarProps {
  focusMode?: boolean
  canBatch?: boolean
  isDirty: boolean
  isSaving: boolean
  canUndo: boolean
  canRedo: boolean
  issueCount: number
  navigationMode: 'orbit' | 'game'
  maxWidth?: number
}

/**
 * 挂载顶栏组件。
 * @param over 覆盖默认属性的可选配置
 */
function mountToolbar(over: Partial<ToolbarProps> = {}) {
  return mount(TwinEditorToolbar, {
    attachTo: document.body,
    props: {
      isDirty: false,
      isSaving: false,
      canUndo: false,
      canRedo: false,
      issueCount: 0,
      navigationMode: 'orbit',
      ...over,
    },
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 顶栏撤销与重做动作测试。 */
describe('撤销重做', () => {
  /** 验证工具栏不包含返回按钮。 */
  it('工具栏里没有返回键', () => {
    const wrapper = mountToolbar()

    expect(wrapper.find('[data-test="back"]').exists()).toBe(false)
  })

  /** 验证不可撤销时撤销按钮禁用且不派发事件。 */
  it('没得撤销时撤销键禁用，点不出事件', async () => {
    const wrapper = mountToolbar()

    expect(
      wrapper.find('[data-test="undo"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(wrapper.emitted('undo')).toBeUndefined()
  })

  /** 验证可撤销时点击派发 undo 事件。 */
  it('可以撤销时点了抛 undo', async () => {
    const wrapper = mountToolbar({ canUndo: true })

    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(wrapper.emitted('undo')).toHaveLength(1)
  })

  /** 验证可重做时点击派发 redo 事件。 */
  it('可以重做时点了抛 redo', async () => {
    const wrapper = mountToolbar({ canRedo: true })

    await wrapper.find('[data-test="redo"]').trigger('click')

    expect(wrapper.emitted('redo')).toHaveLength(1)
  })

  /** 验证各操作按钮均渲染图标。 */
  it('每个键都真的画出了图标', () => {
    const wrapper = mountToolbar({ issueCount: 2 })
    const keys = ['undo', 'redo', 'issues', 'save']

    for (const key of keys) {
      expect(
        wrapper.find(`[data-test="${key}"]`).find('.dt-icon').exists(),
      ).toBe(true)
    }
  })

  /** 验证撤销与重做按钮具有无障碍标签。 */
  it('撤销与重做键都带 aria-label', () => {
    const wrapper = mountToolbar()

    expect(wrapper.find('[data-test="undo"]').attributes('aria-label')).toBe(
      '撤销',
    )
    expect(wrapper.find('[data-test="redo"]').attributes('aria-label')).toBe(
      '重做',
    )
  })
})

/** 编辑视口操作模式切换测试。 */
describe('编辑视口操作模式', () => {
  /** 验证顶栏显示环绕与飞行两档模式并标出当前项。 */
  it('顶栏显示紧凑的环绕与飞行两档，并标出当前模式', () => {
    const wrapper = mountToolbar({ navigationMode: 'game' })
    const switcher = wrapper.get('[aria-label="编辑视口操作模式"]')

    expect(switcher.text()).toContain('环绕')
    expect(switcher.text()).toContain('飞行')
    expect(
      switcher
        .findAll('button')
        .map((button) => button.attributes('aria-pressed')),
    ).toEqual(['false', 'true'])
  })

  /** 验证切换操作模式仅派发 update:navigationMode 事件。 */
  it('切换只抛编辑视口模式，不改孪生文档', async () => {
    const wrapper = mountToolbar()

    await wrapper
      .get('[aria-label="编辑视口操作模式"] button:last-child')
      .trigger('click')

    expect(wrapper.emitted('update:navigationMode')).toEqual([['game']])
  })
})

/** 低分辨率下顶栏自适应收纳测试。 */
describe('低分辨率自适应收纳', () => {
  /** 验证空间不足时次要按钮收入更多菜单且点击正常触发事件。 */
  it('空间不足时次要按钮收进更多浮层，点选后照常触发对应事件', async () => {
    const wrapper = mountToolbar({ canBatch: true, maxWidth: 200 })

    expect(wrapper.find('[data-test="undo"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="save"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="focus-mode"]').exists()).toBe(false)

    await wrapper.get('[data-test="toolbar-overflow-trigger"]').trigger('click')
    await flushPromises()

    document.body
      .querySelector<HTMLButtonElement>('[data-toolbar-overflow-item="focus"]')
      ?.click()
    await flushPromises()

    expect(wrapper.emitted('toggleFocus')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证专注模式退出按钮与诊断问题计数按钮在窄宽度下仍常驻显示。 */
  it('进入专注模式后恢复导航按钮与有诊断问题时问题计数均常驻顶栏', () => {
    const wrapper = mountToolbar({
      focusMode: true,
      issueCount: 2,
      maxWidth: 160,
    })

    expect(wrapper.find('[data-test="focus-mode"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="issues"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

/** 顶栏保存按钮与状态槽测试。 */
describe('保存', () => {
  /** 验证无改动时保存按钮禁用。 */
  it('没有改动时保存键禁用', () => {
    expect(
      mountToolbar().find('[data-test="save"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证有改动时点击派发 save 事件。 */
  it('有改动时点了抛 save', async () => {
    const wrapper = mountToolbar({ isDirty: true })

    await wrapper.find('[data-test="save"]').trigger('click')

    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  /** 验证保存进行中点击不再派发 save 事件。 */
  it('保存中按钮点不动，避免重复提交', async () => {
    const wrapper = mountToolbar({ isDirty: true, isSaving: true })

    await wrapper.find('[data-test="save"]').trigger('click')

    expect(wrapper.emitted('save')).toBeUndefined()
  })

  /** 验证已保存与未保存状态共用固定状态槽位。 */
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

/** 诊断计数按钮测试。 */
describe('诊断计数', () => {
  /** 验证问题按钮文案与无障碍标签包含问题数量。 */
  it('按钮上写着问题条数', () => {
    const wrapper = mountToolbar({ issueCount: 3 })

    expect(wrapper.find('[data-test="issues"]').text()).toContain('3')
    expect(wrapper.find('[data-test="issues"]').attributes('aria-label')).toBe(
      '配置问题 3 条',
    )
  })

  /** 验证有诊断问题时点击派发 toggleIssues 事件。 */
  it('点了抛 toggleIssues', async () => {
    const wrapper = mountToolbar({ issueCount: 1 })

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.emitted('toggleIssues')).toHaveLength(1)
  })

  /** 验证零问题时点击仍派发 toggleIssues 事件。 */
  it('零问题时也能点开面板看一眼', async () => {
    const wrapper = mountToolbar()

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.emitted('toggleIssues')).toHaveLength(1)
  })
})
