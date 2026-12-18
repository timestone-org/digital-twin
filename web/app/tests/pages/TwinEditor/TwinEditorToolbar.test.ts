/**
 * @fileoverview 契约：顶栏的六个动作各抛各的事件，撤销 / 重做 / 保存按可用性禁用。
 * ⚠ 诊断计数必须写在按钮上：面板默认收着，不给数字就没人知道它有内容。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import TwinEditorToolbar from '@/pages/TwinEditor/components/TwinEditorToolbar.vue'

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

describe('撤销重做', () => {
  // ⚠ 返回入口由 AppShell 出，工具栏不自带一个——同一行上两个「返回」，
  // 点哪个都对但用户得先分辨一次
  it('工具栏里没有返回键', () => {
    const wrapper = mountToolbar()

    expect(wrapper.find('[data-test="back"]').exists()).toBe(false)
  })

  it('没得撤销时撤销键禁用，点不出事件', async () => {
    const wrapper = mountToolbar()

    expect(
      wrapper.find('[data-test="undo"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(wrapper.emitted('undo')).toBeUndefined()
  })

  it('可以撤销时点了抛 undo', async () => {
    const wrapper = mountToolbar({ canUndo: true })

    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(wrapper.emitted('undo')).toHaveLength(1)
  })

  it('可以重做时点了抛 redo', async () => {
    const wrapper = mountToolbar({ canRedo: true })

    await wrapper.find('[data-test="redo"]').trigger('click')

    expect(wrapper.emitted('redo')).toHaveLength(1)
  })

  // ⚠ 没登记的图标名不报错、只是什么都不画，只能靠这一条兜
  it('每个键都真的画出了图标', () => {
    const wrapper = mountToolbar({ issueCount: 2 })
    const keys = ['undo', 'redo', 'issues', 'save']

    for (const key of keys) {
      expect(
        wrapper.find(`[data-test="${key}"]`).find('.dt-icon').exists(),
      ).toBe(true)
    }
  })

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

describe('编辑视口操作模式', () => {
  it('顶栏显示紧凑的轨道与游戏两档，并标出当前模式', () => {
    const wrapper = mountToolbar({ navigationMode: 'game' })
    const switcher = wrapper.get('[aria-label="编辑视口操作模式"]')

    expect(switcher.text()).toContain('轨道')
    expect(switcher.text()).toContain('游戏')
    expect(
      switcher
        .findAll('button')
        .map((button) => button.attributes('aria-pressed')),
    ).toEqual(['false', 'true'])
  })

  it('切换只抛编辑视口模式，不改孪生文档', async () => {
    const wrapper = mountToolbar()

    await wrapper
      .get('[aria-label="编辑视口操作模式"] button:last-child')
      .trigger('click')

    expect(wrapper.emitted('update:navigationMode')).toEqual([['game']])
  })
})

describe('低分辨率自适应收纳', () => {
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

describe('保存', () => {
  it('没有改动时保存键禁用', () => {
    expect(
      mountToolbar().find('[data-test="save"]').attributes('disabled'),
    ).toBeDefined()
  })

  it('有改动时点了抛 save', async () => {
    const wrapper = mountToolbar({ isDirty: true })

    await wrapper.find('[data-test="save"]').trigger('click')

    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  it('保存中按钮点不动，避免重复提交', async () => {
    const wrapper = mountToolbar({ isDirty: true, isSaving: true })

    await wrapper.find('[data-test="save"]').trigger('click')

    expect(wrapper.emitted('save')).toBeUndefined()
  })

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

describe('诊断计数', () => {
  it('按钮上写着问题条数', () => {
    const wrapper = mountToolbar({ issueCount: 3 })

    expect(wrapper.find('[data-test="issues"]').text()).toContain('3')
    expect(wrapper.find('[data-test="issues"]').attributes('aria-label')).toBe(
      '配置问题 3 条',
    )
  })

  it('点了抛 toggleIssues', async () => {
    const wrapper = mountToolbar({ issueCount: 1 })

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.emitted('toggleIssues')).toHaveLength(1)
  })

  it('零问题时也能点开面板看一眼', async () => {
    const wrapper = mountToolbar()

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.emitted('toggleIssues')).toHaveLength(1)
  })
})
