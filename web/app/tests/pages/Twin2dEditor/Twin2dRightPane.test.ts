/**
 * @fileoverview 右栏页签与批量摆位面板接入的契约测试。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Twin2dRightPane from '@/pages/Twin2dEditor/components/Twin2dRightPane.vue'
import type { Twin2dPick } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { TWIN_2D_SELECT_CANVAS } from '@/pages/Twin2dEditor/scripts/types'

// 包含两个方块节点的测试配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20 },
  styles: [{ id: 's1', name: '方块', size: { w: 40, h: 20 } }],
  nodes: [
    { id: 'a', styleId: 's1', x: 100, y: 40 },
    { id: 'b', styleId: 's1', x: 220, y: 90 },
  ],
})

/**
 * 挂载右栏组件。
 * @param pick 画布当前选中的实体批次
 */
function mountPane(pick: Twin2dPick | null) {
  return mount(Twin2dRightPane, {
    props: {
      config: CONFIG,
      selection: TWIN_2D_SELECT_CANVAS,
      pick,
      styleFocus: null,
      selectedPrim: '',
      bindings: [],
      isDirty: false,
    },
  })
}

/** 右栏组件包装器类型。 */
type Wrapper = ReturnType<typeof mountPane>

/**
 * 判断批量摆位面板是否被所属页签隐藏。
 * @param wrapper 已挂载的右栏组件包装器
 */
function hiddenByPane(wrapper: Wrapper): boolean {
  const panel = wrapper.find('[data-test="arrange-panel"]')
  if (!panel.exists()) return true
  return panel.element.closest('[style*="display: none"]') !== null
}

/**
 * 切换右栏页签。
 * @param wrapper 已挂载的右栏组件包装器
 * @param label 目标页签文案
 */
async function switchPane(wrapper: Wrapper, label: string): Promise<void> {
  const tab = wrapper
    .get('[data-test="right-pane-tabs"]')
    .findAll('button')
    .find((item) => item.text() === label)
  await tab?.trigger('click')
}

/** 验证右栏内批量摆位面板的显示条件、事件上抛与页签显隐联动。 */
describe('批量摆位那一段', () => {
  /** 验证选中多个节点时显示批量摆位面板。 */
  it('选中一批时摆得出来', () => {
    const wrapper = mountPane({ kind: 'nodes', ids: ['a', 'b'] })

    expect(wrapper.find('[data-test="arrange-panel"]').exists()).toBe(true)
  })

  /** 验证仅选中单个节点时不渲染批量摆位面板。 */
  it('只选一个时不占地方', () => {
    const wrapper = mountPane({ kind: 'nodes', ids: ['a'] })

    expect(wrapper.find('[data-test="arrange-panel"]').exists()).toBe(false)
  })

  /** 验证摆位结果通过 change 事件向上抛出。 */
  it('摆完的整份配置从右栏原样往上抛', async () => {
    const wrapper = mountPane({ kind: 'nodes', ids: ['a', 'b'] })

    await wrapper.find('[data-test="arrange-align-left"]').trigger('click')

    const events = wrapper.emitted<[Twin2dConfig]>('change') ?? []
    expect(events.at(-1)?.[0].nodes.map((node) => node.x)).toEqual([100, 100])
  })

  /** 验证切到绑定页时隐藏摆位面板，切回属性页后恢复显示。 */
  it('切到绑定页就跟着让开，切回来再摆出来', async () => {
    const wrapper = mountPane({ kind: 'nodes', ids: ['a', 'b'] })
    expect(hiddenByPane(wrapper)).toBe(false)

    await switchPane(wrapper, '绑定')
    expect(hiddenByPane(wrapper)).toBe(true)

    await switchPane(wrapper, '属性')
    expect(hiddenByPane(wrapper)).toBe(false)
  })
})
