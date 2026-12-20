/** @fileoverview 验证右栏顶层分页切换、选中保持状态以及检查器与绑定面板事件转发。 */
import { defineComponent } from 'vue'
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import TwinRightPane from '@/pages/TwinEditor/components/TwinRightPane.vue'
import { TWIN_SELECT_MODEL } from '@/pages/TwinEditor/scripts/types'
import type { Vec3 } from '@dt/twin-config'

const ORIGIN: Vec3 = [0, 0, 0] // 测试参考原点

// 测试锚点配置
const CONFIG = normalizeTwinConfig({
  anchors: [
    { id: 'a1', name: '进口' },
    { id: 'a2', name: '出口' },
  ],
})

/** 挂载孪生右栏组件。 */
function mountPane() {
  return mount(TwinRightPane, {
    props: {
      config: CONFIG,
      selection: TWIN_SELECT_MODEL,
      modelNodes: [],
      picking: false,
      roamPreviewing: false,
      gizmoMode: 'translate' as const,
      frameOrigin: ORIGIN,
      bindings: [],
      isDirty: false,
    },
  })
}

/**
 * 切换到指定标签页。
 * @param wrapper 右栏挂载包装器
 * @param label 目标页签文本
 */
async function openTab(
  wrapper: ReturnType<typeof mountPane>,
  label: string,
): Promise<void> {
  const tab = wrapper
    .findAll('button')
    .find((item) => item.text().trim() === label)
  await tab?.trigger('click')
}

/** 验证右栏顶层分页行为与子组件事件透传。 */
describe('顶层分页', () => {
  /** 验证从状态效果入口选择点位时定位当前部件效果槽。 */
  it('在状态效果旁选择点位时定位当前部件的效果槽', async () => {
    const wrapper = mountPane()
    await wrapper.setProps({
      config: normalizeTwinConfig({
        parts: [
          { id: 'shell', name: '外壳' },
          { id: 'fan', name: '风扇', effect: { enabled: false } },
          { id: 'pump', name: '水泵', effect: { enabled: true } },
        ],
      }),
      selection: { kind: 'parts', id: 'pump' },
    })

    await wrapper.get('[data-test="pick-part-effect-point"]').trigger('click')

    expect(wrapper.emitted('pickPoint')).toEqual([
      ['partEffectValues[1].value'],
    ])
    expect(wrapper.props('selection')).toEqual({ kind: 'parts', id: 'pump' })
  })

  /** 验证独立视角编辑按钮穿过右栏并携带当前选中部件标识。 */
  it('独立视角编辑从实际按钮穿过整个右栏，带上选中部件 id', async () => {
    const wrapper = mountPane()
    await wrapper.setProps({
      config: normalizeTwinConfig({ parts: [{ id: 'pump' }] }),
      selection: { kind: 'parts', id: 'pump' },
    })

    await wrapper.get('[data-test="part-detail-edit-view"]').trigger('click')

    expect(wrapper.emitted('editPartDetailView')).toEqual([['pump']])
    expect(wrapper.emitted('capturePartView')).toBeUndefined()
  })

  /** 验证右栏默认停留在属性页。 */
  it('默认停在属性页', () => {
    const wrapper = mountPane()

    expect(wrapper.text()).not.toContain('锚点读数')
  })

  /** 验证切换至绑定页后展示全部绑定槽。 */
  it('切到绑定页时摆出这段孪生的全部绑定槽', async () => {
    const wrapper = mountPane()

    await openTab(wrapper, '绑定')

    expect(wrapper.text()).toContain('锚点读数')
    expect(wrapper.text()).toContain('信息牌字段')
  })

  /** 验证切换选中对象后仍停留在绑定页。 */
  it('换选中不会把人从绑定页踢回属性页', async () => {
    const wrapper = mountPane()
    await openTab(wrapper, '绑定')

    await wrapper.setProps({ selection: { kind: 'anchors', id: 'a1' } })

    expect(wrapper.text()).toContain('锚点读数')
  })

  /** 验证从绑定页切回属性页可恢复显示检查器。 */
  it('切回属性页还能回到检查器', async () => {
    const wrapper = mountPane()
    await openTab(wrapper, '绑定')

    await openTab(wrapper, '属性')

    expect(wrapper.text()).not.toContain('锚点读数')
  })

  /** 验证检查器与绑定面板的全部子事件均正确透传。 */
  it('透传检查器与绑定面板的全部子事件', async () => {
    /**
     * 构造仅声明指定事件集合的替身组件。
     * @param name 替身组件标识名
     * @param emits 需声明的抛出事件列表
     */
    function makeStub(name: string, emits: string[]) {
      return defineComponent({ emits, template: `<div data-s="${name}" />` })
    }
    const InspectorStub = makeStub('insp', [
      'patch',
      'request-pick',
      'cancel-pick',
      'capture-camera',
      'capture-part-view',
      'edit-part-detail-view',
      'pick-point',
      'preview-roam',
      'stop-roam-preview',
      'update:gizmo-mode',
      'select-part',
    ])
    const BindingStub = makeStub('bind', [
      'write',
      'drop',
      'bind',
      'pick',
      'remove-row',
    ])
    const wrapper = mount(TwinRightPane, {
      props: {
        config: CONFIG,
        selection: TWIN_SELECT_MODEL,
        modelNodes: [],
        picking: false,
        roamPreviewing: false,
        gizmoMode: 'translate' as const,
        frameOrigin: ORIGIN,
        bindings: [],
        isDirty: false,
      },
      global: {
        stubs: {
          TwinInspector: InspectorStub,
          TwinBindingPane: BindingStub,
        },
      },
    })
    const insp = wrapper.getComponent(InspectorStub)
    insp.vm.$emit('patch', {})
    insp.vm.$emit('request-pick', 'node')
    insp.vm.$emit('cancel-pick')
    insp.vm.$emit('capture-camera', 'c1')
    insp.vm.$emit('capture-part-view', 'p1')
    insp.vm.$emit('edit-part-detail-view', 'p1')
    insp.vm.$emit('pick-point', 'f1')
    insp.vm.$emit('preview-roam')
    insp.vm.$emit('stop-roam-preview')
    insp.vm.$emit('update:gizmo-mode', 'rotate')
    insp.vm.$emit('select-part', 'p2')

    await openTab(wrapper, '绑定')
    const bind = wrapper.getComponent(BindingStub)
    bind.vm.$emit('write', { id: 'b1' })
    bind.vm.$emit('drop', 'f1')
    bind.vm.$emit('bind', 'f2')
    bind.vm.$emit('pick', 'f3')
    bind.vm.$emit('remove-row', 'anchors', 1)

    expect(wrapper.emitted('patch')).toHaveLength(1)
    expect(wrapper.emitted('requestPick')).toEqual([['node']])
    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
    expect(wrapper.emitted('captureCamera')).toEqual([['c1']])
    expect(wrapper.emitted('capturePartView')).toEqual([['p1']])
    expect(wrapper.emitted('previewRoam')).toHaveLength(1)
    expect(wrapper.emitted('stopRoamPreview')).toHaveLength(1)
    expect(wrapper.emitted('update:gizmoMode')).toEqual([['rotate']])
    expect(wrapper.emitted('selectPart')).toEqual([['p2']])
    expect(wrapper.emitted('writeBinding')).toHaveLength(1)
    expect(wrapper.emitted('dropBinding')).toEqual([['f1']])
    expect(wrapper.emitted('addBinding')).toEqual([['f2']])
    expect(wrapper.emitted('pickPoint')).toEqual([['f1'], ['f3']])
    expect(wrapper.emitted('removeBindingRow')).toEqual([['anchors', 1]])
  })
})
