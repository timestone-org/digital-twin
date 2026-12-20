/**
 * @fileoverview 诊断面板测试：验证问题列表展示与点击定位到目标实体的行为。
 */
import { collectTwinConfigIssues, normalizeTwinConfig } from '@dt/twin-config'
import type { TwinConfigIssue } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TwinDiagnosticsPanel from '@/pages/TwinEditor/components/TwinDiagnosticsPanel.vue'

// 包含四类配置问题的测试夹具
const BROKEN = normalizeTwinConfig({
  anchors: [
    { id: 'a1', name: '甲' },
    { id: 'a1', name: '乙' },
  ],
  cameras: [{ id: 'c1', name: '全景' }],
  viewpoints: { items: ['ghost'] },
  panels: [{ id: 'pl1', anchorId: 'missing', fields: [{ key: 'f1' }] }],
  flows: [{ id: 'fl1', pathAnchors: ['a1'] }],
})

const ISSUES = collectTwinConfigIssues(BROKEN) // 由测试配置生成的问题列表

/**
 * 挂载诊断面板组件。
 * @param issues 待展示的问题列表
 */
function mountPanel(issues: readonly TwinConfigIssue[] = ISSUES) {
  return mount(TwinDiagnosticsPanel, { props: { issues } })
}

/**
 * 查找指定类别的诊断行。
 * @param wrapper 已挂载的面板包装器
 * @param kind 问题类别标识
 */
function rowOf(wrapper: ReturnType<typeof mountPanel>, kind: string) {
  const row = wrapper
    .findAll('[data-test="diagnostics-row"]')
    .find((item) => item.attributes('data-kind') === kind)
  if (row === undefined) throw new Error(`缺少 ${kind} 这一条`)
  return row
}

/** 诊断面板渲染测试。 */
describe('渲染', () => {
  /** 验证无问题时展示空状态提示。 */
  it('没有问题时给一句话，不是一片空白', () => {
    const wrapper = mountPanel([])

    expect(wrapper.find('[data-test="diagnostics-empty"]').text()).toContain(
      '没有发现配置问题',
    )
    expect(wrapper.findAll('[data-test="diagnostics-row"]')).toHaveLength(0)
  })

  /** 验证每条问题各占一行。 */
  it('每条问题各占一行', () => {
    expect(mountPanel().findAll('[data-test="diagnostics-row"]')).toHaveLength(
      ISSUES.length,
    )
  })

  /** 验证诊断行包含短标签、字段路径与后果说明。 */
  it('一条问题读得出短标签、字段路径与后果', () => {
    const text = rowOf(mountPanel(), 'duplicate-id').text()

    expect(text).toContain('id 重复')
    expect(text).toContain('anchors[1].id')
    expect(text).toContain('后者会覆盖前者')
  })

  /** 验证每条诊断行均渲染警示图标。 */
  it('每条都真的画出了那个警示图标', () => {
    const rows = mountPanel().findAll('[data-test="diagnostics-row"]')

    expect(rows.every((row) => row.find('.dt-icon').exists())).toBe(true)
  })

  /** 验证四类问题的短标签互不相同。 */
  it('四类问题的短标签各不相同', () => {
    const wrapper = mountPanel()
    const kinds = [
      'duplicate-id',
      'dangling-camera',
      'dangling-anchor',
      'flow-too-short',
    ]
    const labels = kinds.map((kind) => rowOf(wrapper, kind).text().slice(0, 4))

    expect(new Set(labels).size).toBe(4)
  })
})

/** 诊断行点击定位测试。 */
describe('点一条跳过去', () => {
  /** 验证重复 id 问题定位到对应实体。 */
  it('重复 id 跳到那个实体', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'duplicate-id').trigger('click')

    expect(wrapper.emitted('focus')?.[0]).toEqual([
      { kind: 'anchors', id: 'a1' },
    ])
  })

  /** 验证悬空视点定位到视点切换段。 */
  it('悬空视点跳到视点切换段，不跳那个不存在的视点', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'dangling-camera').trigger('click')

    expect(wrapper.emitted('focus')?.[0]).toEqual([{ kind: 'viewpoints' }])
  })

  /** 验证悬空锚点定位到引用它的面板。 */
  it('悬空锚点跳到指过去的那张牌', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'dangling-anchor').trigger('click')

    expect(wrapper.emitted('focus')?.[0]).toEqual([
      { kind: 'panels', id: 'pl1' },
    ])
  })

  /** 验证过短的流路径定位到对应流。 */
  it('画不出的流跳到那条流', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'flow-too-short').trigger('click')

    expect(wrapper.emitted('focus')?.[0]).toEqual([
      { kind: 'flows', id: 'fl1' },
    ])
  })

  /** 验证未映射到实体的条目处于禁用状态且不触发定位事件。 */
  it('落不到实体上的条目不可点', async () => {
    const wrapper = mountPanel([
      {
        kind: 'duplicate-id',
        entityId: 'x',
        path: 'unknown.field',
        detail: '未映射到实体的路径',
      },
    ])
    const row = wrapper.find('[data-test="diagnostics-row"]')

    expect(row.attributes('disabled')).toBeDefined()
    await row.trigger('click')

    expect(wrapper.emitted('focus')).toBeUndefined()
  })
})
