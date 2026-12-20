/**
 * @fileoverview 节点图层列表契约测试，覆盖追加图元管理、覆盖补丁增删与合并段事件。
 */
import {
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  normalizePrims,
  twin2dSensorPill,
} from '@dt/twin2d'
import type { Twin2dPrim, Twin2dPrimPatch } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PlacementField from '@/pages/Twin2dEditor/components/fields/PlacementField.vue'
import NodeLayerList from '@/pages/Twin2dEditor/components/inspector/NodeLayerList.vue'

// 温度传感器药丸夹具
const PILL = twin2dSensorPill(
  TWIN_2D_SENSOR_DEFS[0],
  TWIN_2D_SENSOR_DEFAULT_AT,
  'sensor-tt',
)

// 自定义追加图元列表夹具
const LAYERS: readonly Twin2dPrim[] = normalizePrims(
  [
    { id: 'note', kind: 'txt', src: { kind: 'lit', text: '备注' } },
    { id: 'dot', kind: 'vec', shape: { kind: 'rect' } },
  ],
  0,
)

// 含嵌套子图元的样式图元树夹具
const STYLE_PRIMS: readonly Twin2dPrim[] = normalizePrims(
  [
    {
      id: 'shell',
      kind: 'box',
      children: [
        { id: 'title', kind: 'txt', src: { kind: 'label' } },
        { id: 'glyph', kind: 'ico', src: { kind: 'none' } },
      ],
    },
  ],
  0,
)

/**
 * 挂载节点图层列表组件。
 * @param layers 追加图元列表
 * @param patch 样式图元覆盖补丁
 * @param stylePrims 样式图元树
 */
function mountList(
  layers: readonly Twin2dPrim[] = LAYERS,
  patch: Readonly<Record<string, Twin2dPrimPatch>> = {},
  stylePrims: readonly Twin2dPrim[] = STYLE_PRIMS,
) {
  return mount(NodeLayerList, { props: { layers, patch, stylePrims } })
}

/** 节点图层列表挂载包装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 获取最后一次提交的追加图元、覆盖补丁与合并键。
 * @param wrapper 挂好的面板
 */
function lastUpdate(
  wrapper: Wrapper,
): [
  readonly Twin2dPrim[],
  Readonly<Record<string, Twin2dPrimPatch>>,
  string | null,
] {
  const events = wrapper.emitted('update')
  if (!events?.length) throw new Error('没有写回图元')
  const last = events[events.length - 1]
  return [
    last?.[0] as readonly Twin2dPrim[],
    last?.[1] as Readonly<Record<string, Twin2dPrimPatch>>,
    last?.[2] as string | null,
  ]
}

/**
 * 按 data-test 查找下拉控件实例。
 * @param wrapper 挂好的面板
 * @param test 目标下拉的 data-test
 */
function selectBy(wrapper: Wrapper, test: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这个下拉`)
  return found
}

/** 验证节点追加图元的展示、编辑与删除行为。 */
describe('追加图元', () => {
  /** 验证自定义追加图元逐条展示。 */
  it('自己加的逐条摆出来', () => {
    const wrapper = mountList()

    expect(wrapper.find('[data-test="layer-row-note"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="layer-row-dot"]').exists()).toBe(true)
  })

  /** 验证传感器药丸不在追加图元列表中显示。 */
  it('传感器药丸不在这一段里露面', () => {
    const wrapper = mountList([PILL])

    expect(
      wrapper.find('[data-test="layer-row-sensor-tt-pill"]').exists(),
    ).toBe(false)
    expect(wrapper.find('[data-test="layer-empty"]').exists()).toBe(true)
  })

  /** 验证无追加图元时显示空态提示。 */
  it('一枚都没有时给一行空态', () => {
    expect(mountList([]).find('[data-test="layer-empty"]').exists()).toBe(true)
  })

  /** 验证调整图元落点携带对应合并键。 */
  it('挪落点并成一帧，键钉在这一枚上', () => {
    const wrapper = mountList()
    const field = wrapper
      .findAllComponents(PlacementField)
      .find((item) => item.attributes('data-test') === 'layer-at-note')
    if (field === undefined) throw new Error('没有 note 那一枚的摆位面')

    field.vm.$emit('update:modelValue', {
      kind: 'anchor',
      anchor: 'c',
      dx: 0,
      dy: 0,
    })

    const [layers, , mergeKey] = lastUpdate(wrapper)
    expect(layers.find((prim) => prim.id === 'note')?.at).toEqual({
      kind: 'anchor',
      anchor: 'c',
      dx: 0,
      dy: 0,
    })
    expect(mergeKey).toBe('layer-at:note')
  })

  /** 验证修改图元不透明度携带对应合并键。 */
  it('改不透明度并成一帧', async () => {
    const wrapper = mountList()

    await wrapper.find('input[data-test="layer-opacity-dot"]').setValue('0.4')

    const [layers, , mergeKey] = lastUpdate(wrapper)
    expect(layers.find((prim) => prim.id === 'dot')?.opacity).toBe(0.4)
    expect(mergeKey).toBe('layer-opacity:dot')
  })

  /** 验证清空不透明度按 1 写回。 */
  it('清空不透明度按不透明处理', async () => {
    const wrapper = mountList()

    await wrapper.find('input[data-test="layer-opacity-dot"]').setValue('')

    expect(
      lastUpdate(wrapper)[0].find((prim) => prim.id === 'dot')?.opacity,
    ).toBe(1)
  })

  /** 验证删除追加图元仅移除目标且保留药丸图元。 */
  it('删一枚只删那一枚，药丸原样留着', async () => {
    const wrapper = mountList([...LAYERS, PILL])

    await wrapper.find('[data-test="layer-remove-note"]').trigger('click')

    const [layers, , mergeKey] = lastUpdate(wrapper)
    expect(layers.map((prim) => prim.id)).toEqual(['dot', PILL.id])
    expect(mergeKey).toBeNull()
  })
})

/** 验证样式图元覆盖补丁的增删与字段修改行为。 */
describe('覆盖补丁', () => {
  /** 验证覆盖入口列出摊平后的全部样式图元。 */
  it('覆盖入口按摊平后的样式图元树列，box 的子树也在', () => {
    const options: readonly { value: string }[] = selectBy(
      mountList(),
      'patch-add',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      'shell',
      'title',
      'glyph',
    ])
  })

  /** 验证覆盖入口排除已覆盖的图元。 */
  it('覆盖入口不列已经覆盖过的那些', () => {
    const options: readonly { value: string }[] = selectBy(
      mountList(LAYERS, { title: {} }),
      'patch-add',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual(['shell', 'glyph'])
  })

  /** 验证全部图元已覆盖时隐藏新增入口。 */
  it('样式里的都覆盖过了就不摆覆盖入口', () => {
    const wrapper = mountList(LAYERS, { shell: {}, title: {}, glyph: {} })

    expect(wrapper.find('[data-test="patch-add"]').exists()).toBe(false)
  })

  /** 验证新增覆盖创建空补丁对象。 */
  it('新增一条覆盖是一条空补丁', () => {
    const wrapper = mountList()

    selectBy(wrapper, 'patch-add').vm.$emit('update:modelValue', 'title')

    expect(lastUpdate(wrapper)[1]).toEqual({ title: {} })
  })

  /** 验证重复新增已存在覆盖时不提交变更。 */
  it('重复新增同一条不写回', () => {
    const wrapper = mountList(LAYERS, { title: {} })

    selectBy(wrapper, 'patch-add').vm.$emit('update:modelValue', 'title')

    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证可将图元覆盖为强制隐藏。 */
  it('覆盖成强制隐藏', () => {
    const wrapper = mountList(LAYERS, { title: {} })

    selectBy(wrapper, 'patch-hidden-title').vm.$emit(
      'update:modelValue',
      'hide',
    )

    expect(lastUpdate(wrapper)[1]).toEqual({ title: { hidden: true } })
  })

  /** 验证可将图元覆盖为强制显示。 */
  it('覆盖成强制显示', () => {
    const wrapper = mountList(LAYERS, { title: { hidden: true } })

    selectBy(wrapper, 'patch-hidden-title').vm.$emit(
      'update:modelValue',
      'show',
    )

    expect(lastUpdate(wrapper)[1]).toEqual({ title: { hidden: false } })
  })

  /** 验证选择不覆盖时删除对应属性键。 */
  it('不覆盖那一档是把这个键整个去掉', () => {
    const wrapper = mountList(LAYERS, { title: { hidden: true, z: 3 } })

    selectBy(wrapper, 'patch-hidden-title').vm.$emit('update:modelValue', '')

    expect(lastUpdate(wrapper)[1]).toEqual({ title: { z: 3 } })
  })

  /** 验证显隐三档下拉值与补丁状态一致。 */
  it('三档回显跟着补丁走', () => {
    const wrapper = mountList(LAYERS, {
      shell: {},
      title: { hidden: true },
      glyph: { hidden: false },
    })

    expect(selectBy(wrapper, 'patch-hidden-shell').props('modelValue')).toBe('')
    expect(selectBy(wrapper, 'patch-hidden-title').props('modelValue')).toBe(
      'hide',
    )
    expect(selectBy(wrapper, 'patch-hidden-glyph').props('modelValue')).toBe(
      'show',
    )
  })

  /** 验证覆盖不透明度携带对应合并键。 */
  it('覆盖不透明度并成一帧', async () => {
    const wrapper = mountList(LAYERS, { title: {} })

    await wrapper.find('input[data-test="patch-opacity-title"]').setValue('0.3')

    expect(lastUpdate(wrapper)).toEqual([
      LAYERS,
      { title: { opacity: 0.3 } },
      'patch-opacity:title',
    ])
  })

  /** 验证清空覆盖不透明度时删除对应属性键。 */
  it('清空不透明度是把这个键整个去掉', async () => {
    const wrapper = mountList(LAYERS, { title: { opacity: 0.3, z: 2 } })

    await wrapper.find('input[data-test="patch-opacity-title"]').setValue('')

    expect(lastUpdate(wrapper)[1]).toEqual({ title: { z: 2 } })
  })

  /** 验证移除覆盖仅删除目标条目。 */
  it('撤掉整条覆盖只撤那一条', async () => {
    const wrapper = mountList(LAYERS, { title: { hidden: true }, glyph: {} })

    await wrapper.find('[data-test="patch-clear-title"]').trigger('click')

    expect(Object.keys(lastUpdate(wrapper)[1])).toEqual(['glyph'])
  })

  /** 验证无样式图元时隐藏覆盖新增入口。 */
  it('样式悬空时覆盖入口一条都不列', () => {
    const wrapper = mountList(LAYERS, {}, [])

    expect(wrapper.find('[data-test="patch-add"]').exists()).toBe(false)
  })

  /** 验证覆盖行失焦触发断段事件。 */
  it('焦点离开就断段', async () => {
    const wrapper = mountList(LAYERS, { title: {} })

    await wrapper.find('[data-test="patch-row-title"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})
