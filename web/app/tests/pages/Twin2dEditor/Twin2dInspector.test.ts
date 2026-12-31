/**
 * @fileoverview 右栏检查器契约测试，覆盖按选中类型分派、事件透传与切换实体重置草稿。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Twin2dInspector from '@/pages/Twin2dEditor/components/Twin2dInspector.vue'
import CanvasInspector from '@/pages/Twin2dEditor/components/inspector/CanvasInspector.vue'
import EdgeInspector from '@/pages/Twin2dEditor/components/inspector/EdgeInspector.vue'
import MarkInspector from '@/pages/Twin2dEditor/components/inspector/MarkInspector.vue'
import NodeInspector from '@/pages/Twin2dEditor/components/inspector/NodeInspector.vue'
import { TWIN_2D_SELECT_CANVAS } from '@/pages/Twin2dEditor/scripts/types'
import type { Twin2dSelection } from '@/pages/Twin2dEditor/scripts/types'

// 包含节点、连线与标注的测试配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20 },
  nodes: [
    { id: 'n1', styleId: 'circuit-resistor', label: '电阻' },
    { id: 'n2', styleId: 'circuit-resistor', label: '电容' },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } }],
  marks: [{ id: 'm1', kind: 'rect', x: 10, y: 10, w: 80, h: 40 }],
})

/**
 * 挂载右栏检查器组件。
 * @param selection 当前选中对象
 */
function mountInspector(selection: Twin2dSelection) {
  return mount(Twin2dInspector, { props: { config: CONFIG, selection } })
}

/** 右栏检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取检查器根节点标识的当前检查器类别。
 * @param wrapper 已挂载的组件包装器
 */
function kindOf(wrapper: Wrapper): string {
  return (
    wrapper.find('[data-test="twin2d-inspector"]').attributes('data-kind') ?? ''
  )
}

/** 验证不同选中类型对应的检查器分派与回退规则。 */
describe('按选中分派', () => {
  /** 验证默认选中画布时渲染画布检查器。 */
  it('没选中时是画布检查器', () => {
    const wrapper = mountInspector(TWIN_2D_SELECT_CANVAS)

    expect(wrapper.findComponent(CanvasInspector).exists()).toBe(true)
    expect(kindOf(wrapper)).toBe('canvas')
  })

  /** 验证选中节点时渲染对应节点检查器。 */
  it('选中节点时画的是那一条节点', () => {
    const wrapper = mountInspector({ kind: 'nodes', id: 'n2' })

    const inspector = wrapper.findComponent(NodeInspector)
    expect(inspector.exists()).toBe(true)
    expect(inspector.text()).toContain('n2')
    expect(wrapper.findComponent(CanvasInspector).exists()).toBe(false)
  })

  /** 验证选中连线时渲染连线检查器。 */
  it('选中连线时是连线检查器', () => {
    const wrapper = mountInspector({ kind: 'edges', id: 'e1' })

    expect(wrapper.findComponent(EdgeInspector).exists()).toBe(true)
    expect(kindOf(wrapper)).toBe('edge')
  })

  /** 验证选中标注时渲染标注检查器。 */
  it('选中标注时是标注检查器', () => {
    const wrapper = mountInspector({ kind: 'marks', id: 'm1' })

    expect(wrapper.findComponent(MarkInspector).exists()).toBe(true)
    expect(kindOf(wrapper)).toBe('mark')
  })

  /** 验证选中悬空 ID 时回退到画布检查器。 */
  it('选中的那条已经不在了就落回画布，不画空壳', () => {
    const wrapper = mountInspector({ kind: 'nodes', id: 'gone' })

    expect(wrapper.findComponent(NodeInspector).exists()).toBe(false)
    expect(wrapper.findComponent(CanvasInspector).exists()).toBe(true)
  })

  /** 验证样式类别选中不进入实体检查器并回退到画布检查器。 */
  it.each(['styles', 'edgeStyles'] as const)('%s 不走这一栏', (kind) => {
    const wrapper = mountInspector({ kind, id: 'circuit-resistor' })

    expect(wrapper.findComponent(CanvasInspector).exists()).toBe(true)
  })
})

/** 验证子检查器的变更、合并与结束合并事件原样上抛。 */
describe('三个事件原样上抛', () => {
  /** 验证一次性修改通过 change 事件抛出。 */
  it('一次性改动走 change', () => {
    const wrapper = mountInspector({ kind: 'marks', id: 'm1' })

    wrapper.findComponent(MarkInspector).vm.$emit('change', CONFIG)

    expect(wrapper.emitted('change')?.[0]).toEqual([CONFIG])
  })

  /** 验证连续输入携带合并键通过 merge 事件抛出。 */
  it('连续输入连着合并键一起上抛', () => {
    const wrapper = mountInspector({ kind: 'nodes', id: 'n1' })

    wrapper
      .findComponent(NodeInspector)
      .vm.$emit('merge', CONFIG, 'node:n1:label')

    expect(wrapper.emitted('merge')?.[0]).toEqual([CONFIG, 'node:n1:label'])
  })

  /** 验证编辑段落结束通过 endMerge 事件抛出。 */
  it('断段走 endMerge', () => {
    const wrapper = mountInspector({ kind: 'edges', id: 'e1' })

    wrapper.findComponent(EdgeInspector).vm.$emit('endMerge')

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })
})

/** 验证切换选中实体时重置检查器内部输入草稿。 */
describe('换一个实体', () => {
  /** 验证切换节点后不保留上一节点的未提交草稿。 */
  it('检查器整个换一份，上一个实体的半截草稿不带过去', async () => {
    const wrapper = mountInspector({ kind: 'nodes', id: 'n1' })
    await wrapper.find('input[data-test="tag-new-key"]').setValue('subtype')

    await wrapper.setProps({ selection: { kind: 'nodes', id: 'n2' } })

    const draft = wrapper.find('input[data-test="tag-new-key"]')
    expect((draft.element as HTMLInputElement).value).toBe('')
  })
})
