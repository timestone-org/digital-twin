/**
 * @fileoverview 样式面板装配契约测试，覆盖节点与连线样式轴分派、图元与变体插槽接线、事件转发及顶部预览显隐。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dPrim, Twin2dVariant } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Twin2dStylePreview from '@/pages/Twin2dEditor/components/Twin2dStylePreview.vue'
import PrimFields from '@/pages/Twin2dEditor/components/inspector/PrimFields.vue'
import StyleInspector from '@/pages/Twin2dEditor/components/inspector/StyleInspector.vue'
import StylePane from '@/pages/Twin2dEditor/components/inspector/StylePane.vue'
import VariantFields from '@/pages/Twin2dEditor/components/inspector/VariantFields.vue'
import type { Twin2dStyleFocus } from '@/pages/Twin2dEditor/scripts/editorSelection'

const NODE_FOCUS: Twin2dStyleFocus = { kind: 'styles', id: 'st' } // 节点样式焦点夹具
const EDGE_FOCUS: Twin2dStyleFocus = { kind: 'edgeStyles', id: 'wire' } // 连线样式焦点夹具

// 包含节点样式与连线样式的配置夹具
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  styles: [
    {
      id: 'st',
      name: '换热器',
      prims: [{ id: 'b1', kind: 'box', children: [{ id: 't1', kind: 'txt' }] }],
      variants: [
        { id: 'v1', when: { kind: 'status', in: ['alarm'] } },
        { id: 'v2', when: { kind: 'status', in: ['warning'] } },
      ],
    },
  ],
  edgeStyles: [{ id: 'wire', name: '我的线' }],
})

/**
 * 挂一份样式栏。
 * @param focus 正在编辑哪一份样式
 * @param selectedPrim 图元树上选中的那一枚
 */
function mountPane(focus: Twin2dStyleFocus = NODE_FOCUS, selectedPrim = '') {
  return mount(StylePane, { props: { config: CONFIG, focus, selectedPrim } })
}

/** 样式面板挂载包装类型。 */
type Wrapper = ReturnType<typeof mountPane>

/**
 * 获取最后一次合并写入的配置与合并键。
 * @param wrapper 挂好的样式栏
 */
function lastMerge(wrapper: Wrapper): [Twin2dConfig, string] {
  const last = wrapper.emitted('merge')?.at(-1)
  if (last === undefined) throw new Error('没有合并写入')
  return last as [Twin2dConfig, string]
}

/**
 * 获取最后一次单步写入的配置。
 * @param wrapper 挂好的样式栏
 */
function lastChange(wrapper: Wrapper): Twin2dConfig {
  const last = wrapper.emitted('change')?.at(-1)?.[0]
  if (last === undefined) throw new Error('没有一次性写入')
  return last as Twin2dConfig
}

/** 验证节点与连线两类样式轴的面板分派与空态回落。 */
describe('两条轴各自分派', () => {
  /** 验证节点样式焦点渲染节点样式检查器。 */
  it('节点样式那条轴画节点样式面', () => {
    const wrapper = mountPane()

    expect(wrapper.find('[data-test="style-inspector"]').exists()).toBe(true)
    expect(wrapper.attributes('data-kind')).toBe('styles')
  })

  /** 验证连线样式焦点渲染连线样式检查器。 */
  it('连线样式那条轴画连线样式面', () => {
    const wrapper = mountPane(EDGE_FOCUS)

    expect(wrapper.find('[data-test="edge-style-inspector"]').exists()).toBe(
      true,
    )
  })

  /** 验证样式不存在时展示空态占位。 */
  it('样式已经不在了就落到空态', () => {
    const wrapper = mountPane({ kind: 'styles', id: '没有这个' })

    expect(wrapper.find('[data-test="style-pane-empty"]').exists()).toBe(true)
  })
})

/** 验证图元插槽的展示筛选、合并提交与取点禁用逻辑。 */
describe('图元那个插槽', () => {
  /** 验证未选中图元时不渲染图元字段面板。 */
  it('一枚都没选时不画图元字段面', () => {
    const wrapper = mountPane()

    expect(wrapper.findComponent(PrimFields).exists()).toBe(false)
  })

  /** 验证选中嵌套图元时正确定位并传入字段面板。 */
  it('选中一枚就把它摆出来，连挂在盒里的也找得到', () => {
    const wrapper = mountPane(NODE_FOCUS, 't1')

    expect(wrapper.findComponent(PrimFields).props('modelValue')).toMatchObject(
      {
        id: 't1',
        kind: 'txt',
      },
    )
  })

  /** 验证选中标识不存在时不渲染图元字段面板。 */
  it('选中的那一枚已经不在了就不画', () => {
    const wrapper = mountPane(NODE_FOCUS, '没有这一枚')

    expect(wrapper.findComponent(PrimFields).exists()).toBe(false)
  })

  /** 验证图元编辑通过合并通道提交并携带样式与图元标识。 */
  it('改一枚图元走合并撤销，合并键带着样式与图元的身份', async () => {
    const wrapper = mountPane(NODE_FOCUS, 't1')
    const before = wrapper.findComponent(PrimFields).props('modelValue')
    const next = { ...(before as Twin2dPrim), hidden: true }

    wrapper.findComponent(PrimFields).vm.$emit('update:modelValue', next)
    await wrapper.vm.$nextTick()

    const [config, key] = lastMerge(wrapper)
    expect(key).toBe('style:st:prim:t1')
    expect(config).not.toBe(CONFIG)
  })

  /** 验证图元字段面板失焦触发合并段结束。 */
  it('图元面失焦就断段', async () => {
    const wrapper = mountPane(NODE_FOCUS, 't1')

    wrapper.findComponent(PrimFields).vm.$emit('blur')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })

  /** 验证图元字段面板未开启画布取点能力。 */
  it('不给取点那一枚键', () => {
    const wrapper = mountPane(NODE_FOCUS, 't1')

    expect(wrapper.findComponent(PrimFields).props('canPick')).not.toBe(true)
  })
})

/** 验证变体插槽的渲染、编辑、调序与增删行为。 */
describe('变体那个插槽', () => {
  /** 验证每条变体渲染对应面板并携带序号与总数。 */
  it('每一条变体一副面，座次跟着文档序', () => {
    const wrapper = mountPane()

    const rows = wrapper.findAllComponents(VariantFields)
    expect(rows).toHaveLength(2)
    expect(rows[0]?.props('order')).toBe(0)
    expect(rows[1]?.props('order')).toBe(1)
    expect(rows[0]?.props('total')).toBe(2)
  })

  /** 验证编辑变体通过合并通道提交并携带变体标识。 */
  it('改一条变体走合并撤销', async () => {
    const wrapper = mountPane()
    const row = wrapper.findAllComponents(VariantFields)[0]
    const before = row?.props('modelValue') as Twin2dVariant
    const next: Twin2dVariant = { ...before, rootPatch: { lift: 4 } }

    row?.vm.$emit('update:modelValue', next)
    await wrapper.vm.$nextTick()

    expect(lastMerge(wrapper)[1]).toBe('style:st:variant:v1')
  })

  /** 验证调序操作提交单步变更并交换顺序。 */
  it('调序落一步撤销，次序真的换了', async () => {
    const wrapper = mountPane()

    wrapper.findAllComponents(VariantFields)[0]?.vm.$emit('move', 'forward')
    await wrapper.vm.$nextTick()

    expect(
      lastChange(wrapper).styles[0]?.variants.map((item) => item.id),
    ).toEqual(['v2', 'v1'])
  })

  /** 验证点击新增变体在末尾追加条目。 */
  it('加一条变体追加在末尾', async () => {
    const wrapper = mountPane()

    await wrapper.find('[data-test="style-pane-add-variant"]').trigger('click')

    expect(lastChange(wrapper).styles[0]?.variants).toHaveLength(3)
  })

  /** 验证点击删除变体移除目标条目。 */
  it('删一条变体', async () => {
    const wrapper = mountPane()

    await wrapper.find('[data-test="style-pane-drop-v1"]').trigger('click')

    expect(
      lastChange(wrapper).styles[0]?.variants.map((item) => item.id),
    ).toEqual(['v2'])
  })
})

/** 验证子检查器事件向上原样转发。 */
describe('往上转交', () => {
  /** 验证节点样式检查器的 change 事件原样上抛。 */
  it('样式面自己那些格子的一次性改动原样上抛', async () => {
    const wrapper = mountPane()

    wrapper.getComponent(StyleInspector).vm.$emit('change', CONFIG)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('change')).toHaveLength(1)
  })

  /** 验证节点样式检查器的 pickPrim 事件原样上抛。 */
  it('图元树选中原样上抛', async () => {
    const wrapper = mountPane()

    wrapper.getComponent(StyleInspector).vm.$emit('pickPrim', 'b1')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('pickPrim')?.[0]).toEqual(['b1'])
  })
})

/** 验证顶部样式预览的展示条件与开关控制。 */
describe('顶上那张预览', () => {
  /** 验证节点样式轴展示当前样式预览。 */
  it('节点样式那条轴上摆一张，画的就是当下这一份', () => {
    const wrapper = mountPane()

    expect(wrapper.getComponent(Twin2dStylePreview).props('nodeStyle')).toEqual(
      CONFIG.styles[0],
    )
  })

  /** 验证连线样式轴隐藏节点预览。 */
  it('连线样式那条轴上不摆——预览画的是一个节点', () => {
    const wrapper = mountPane(EDGE_FOCUS)

    expect(wrapper.findComponent(Twin2dStylePreview).exists()).toBe(false)
  })

  /** 验证显式关闭 showPreview 时隐藏预览但保留检查器。 */
  it('样式编辑面那边关掉它，两张一起摆会把配置挤出屏外', () => {
    const wrapper = mount(StylePane, {
      props: {
        config: CONFIG,
        focus: NODE_FOCUS,
        selectedPrim: '',
        showPreview: false,
      },
    })

    expect(wrapper.findComponent(Twin2dStylePreview).exists()).toBe(false)
    expect(wrapper.find('[data-test="style-inspector"]').exists()).toBe(true)
  })
})
