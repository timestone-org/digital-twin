/**
 * @fileoverview 场景列表组件测试：验证单例入口展示、标题高亮、选中态及点击选中事件。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import OutlineSceneList from '@/pages/TwinEditor/components/OutlineSceneList.vue'
import { TWIN_SCENE_ENTRIES } from '@/pages/TwinEditor/scripts/outlineNodes'
import type { TwinSceneEntryView } from '@/pages/TwinEditor/scripts/outlineFilter'
import type { TwinSelection } from '@/pages/TwinEditor/scripts/types'

/** 构造无高亮切片的场景入口视图列表。 */
function entryViews(): TwinSceneEntryView[] {
  return TWIN_SCENE_ENTRIES.map((entry) => ({ entry, slices: null }))
}

/**
 * 挂载场景列表组件。
 * @param entries 场景入口视图列表
 * @param selection 当前选中项
 */
function render(
  entries: readonly TwinSceneEntryView[] = entryViews(),
  selection: TwinSelection | null = null,
) {
  return mount(OutlineSceneList, { props: { entries, selection } })
}

/** 场景列表展示测试。 */
describe('展示', () => {
  /** 验证三行场景入口各自具有对应 data-key。 */
  it('三行各带自己的 data-key', () => {
    const rows = render().findAll('[data-test="outline-single"]')

    expect(rows.map((row) => row.attributes('data-key'))).toEqual([
      'model',
      'viewpoints',
      'roam',
    ])
  })

  /** 验证每行渲染标题与图标。 */
  it('每行画标题与图标', () => {
    const rows = render().findAll('[data-test="outline-single"]')

    expect(rows[0]?.text()).toContain('模型与场景')
    expect(rows.every((row) => row.find('.dt-icon').exists())).toBe(true)
  })

  /** 验证命中片段使用 mark 标签高亮。 */
  it('标题命中段包进 <mark>', () => {
    const entries = entryViews()
    const first = entries[0]
    if (first === undefined) throw new Error('缺场景行')
    first.slices = { before: '模型', match: '与场景', after: '' }

    expect(render(entries).get('[data-key="model"] mark').text()).toBe('与场景')
  })

  /** 验证仅当前选中行应用高亮样式。 */
  it('选中的那行高亮，别的行不高亮', () => {
    const rows = render(entryViews(), { kind: 'viewpoints' }).findAll(
      '[data-test="outline-single"]',
    )

    expect(rows[1]?.classes()).toContain('bg-surface-raised')
    expect(rows[0]?.classes()).not.toContain('bg-surface-raised')
  })
})

/** 场景列表选中交互测试。 */
describe('选中', () => {
  /** 验证点击场景入口派发对应选中值。 */
  it('点一行抛它自己的选中值', async () => {
    const wrapper = render()

    await wrapper.get('[data-key="roam"]').trigger('click')

    expect(wrapper.emitted('select')).toEqual([[{ kind: 'roam' }]])
  })
})
