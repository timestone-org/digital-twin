/**
 * @fileoverview 节点样式检查器契约测试，覆盖来源提示、恢复内置、整体字段、端口槽位与图元变体插槽。
 */
import { TWIN_2D_BUILTIN_NODE_STYLES, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ColorField from '@/pages/Twin2dEditor/components/fields/ColorField.vue'
import StyleInspector from '@/pages/Twin2dEditor/components/inspector/StyleInspector.vue'
import { twin2dNodeStyleOf } from '@/pages/Twin2dEditor/scripts/styleOps'

/** 夹具坏了要当场炸，不能悄悄退化成一个空样式。 */
function throwMissing(): never {
  throw new Error('预置库是空的')
}

// 预置内置样式夹具
const BUILTIN: Twin2dNodeStyle =
  TWIN_2D_BUILTIN_NODE_STYLES[0] ?? throwMissing()

const OWN_ID = 'mine' // 自定义样式标识

// 仅 n1 引用目标样式的连线用量配置夹具
const USAGE_CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  styles: [{ id: OWN_ID, ports: [{ id: 'p1' }, { id: 'p2' }] }],
  nodes: [
    { id: 'n1', styleId: OWN_ID },
    { id: 'n2', styleId: 'other' },
    { id: 'n3', styleId: 'other' },
  ],
  edges: [
    {
      id: 'e1',
      from: { nodeId: 'n1', portId: 'p1' },
      to: { nodeId: 'n2', portId: 'p1' },
    },
    {
      id: 'e2',
      from: { nodeId: 'n2', portId: 'p2' },
      to: { nodeId: 'n3', portId: 'p2' },
    },
  ],
})

/**
 * 按 id 取当下生效的那一份样式。
 * @param config 整份配置
 * @param id 样式 id
 */
function styleIn(config: Twin2dConfig, id: string): Twin2dNodeStyle {
  const found = twin2dNodeStyleOf(config, id)
  if (found === null) throw new Error(`${id} 解析不出样式`)
  return found
}

/**
 * 挂一份检查器。
 * @param config 整份配置
 * @param id 正在编辑的样式 id
 */
function mountInspector(config: Twin2dConfig, id: string) {
  return mount(StyleInspector, {
    props: { config, nodeStyle: styleIn(config, id), selectedPrim: '' },
  })
}

/** 样式检查器挂载包装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/** 挂载未覆盖的内置样式检查器。 */
function mountBuiltin() {
  return mountInspector(normalizeTwin2dConfig({}), BUILTIN.id)
}

/** 挂载已覆盖内置样式的检查器。 */
function mountOverride() {
  const config = normalizeTwin2dConfig({
    styles: [{ ...BUILTIN, name: '改过的' }],
  })
  return mountInspector(config, BUILTIN.id)
}

/** 构造自定义样式测试配置。 */
function ownConfig(): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [
      {
        id: OWN_ID,
        name: '我的换热器',
        category: 'exchanger',
        size: { w: 80, h: 40 },
        ports: [{ id: 'p1' }, { id: 'p2' }],
        prims: [{ id: 'shell', kind: 'box' }],
      },
    ],
  })
}

/** 挂载自定义样式检查器。 */
function mountOwn() {
  return mountInspector(ownConfig(), OWN_ID)
}

/**
 * 获取最后一次 change 事件提交的配置。
 * @param wrapper 挂好的面板
 */
function lastChange(wrapper: Wrapper): Twin2dConfig {
  const events = wrapper.emitted('change')
  if (!events?.length) throw new Error('没有抛出改动')
  return events[events.length - 1]?.[0] as Twin2dConfig
}

/**
 * 获取最后一次 merge 事件提交的配置与合并键。
 * @param wrapper 挂好的面板
 */
function lastMerge(wrapper: Wrapper): { config: Twin2dConfig; key: string } {
  const events = wrapper.emitted('merge')
  if (!events?.length) throw new Error('没有抛出合并改动')
  const frame = events[events.length - 1] ?? []
  return { config: frame[0] as Twin2dConfig, key: frame[1] as string }
}

/**
 * 获取最后一次合并提交中的目标样式。
 * @param wrapper 挂好的面板
 * @param id 样式标识
 */
function mergedStyle(wrapper: Wrapper, id: string): Twin2dNodeStyle {
  return styleIn(lastMerge(wrapper).config, id)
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

/**
 * 向数字框填入文本并提交变更。
 * @param wrapper 挂好的面板
 * @param test 目标输入框的 data-test
 * @param text 输入文本
 */
async function typeNumber(
  wrapper: Wrapper,
  test: string,
  text: string,
): Promise<void> {
  const input = wrapper.find(`[data-test="${test}"]`)
  await input.setValue(text)
  await input.trigger('change')
}

/** 验证样式来源提示、节点计数与恢复内置行为。 */
describe('来路', () => {
  /** 验证身份行显示样式标识与引用节点数。 */
  it('身份行摆出样式 id 与还有几个节点在用', () => {
    const wrapper = mountBuiltin()

    expect(wrapper.get('[data-test="style-id"]').text()).toContain(BUILTIN.id)
    expect(wrapper.get('[data-test="style-id"]').text()).toContain('0 个节点')
  })

  /** 验证内置样式提示修改后生成局部覆盖。 */
  it('内置那一份在面上说清「改一项就落一份覆盖」', () => {
    const wrapper = mountBuiltin()

    expect(wrapper.get('[data-test="style-builtin"]').text()).toContain(
      '内置样式库保持不变',
    )
  })

  /** 验证未覆盖内置样式不展示恢复内置按钮。 */
  it('内置那一份还没被覆盖过，所以不给「恢复内置」', () => {
    expect(mountBuiltin().find('[data-test="style-restore"]').exists()).toBe(
      false,
    )
  })

  /** 验证覆盖态内置样式展示恢复按钮与生效范围说明。 */
  it('覆盖那一份给「恢复内置」，并说清改动只在这张图里生效', () => {
    const wrapper = mountOverride()

    expect(wrapper.find('[data-test="style-restore"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="style-override"]').text()).toContain(
      '仅对当前图生效',
    )
  })

  /** 验证自定义样式不展示恢复内置按钮。 */
  it('自建那一份不给「恢复内置」', () => {
    const wrapper = mountOwn()

    expect(wrapper.find('[data-test="style-restore"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="style-custom"]').text()).toContain(
      '自定义样式',
    )
  })

  /** 验证恢复内置移除覆盖记录并回退至内置定义。 */
  it('「恢复内置」删掉的是本图那条覆盖，不是把预置数据写进文档', async () => {
    const wrapper = mountOverride()

    await wrapper.get('[data-test="style-restore"]').trigger('click')
    const next = lastChange(wrapper)

    expect(next.styles.some((style) => style.id === BUILTIN.id)).toBe(false)
    expect(styleIn(next, BUILTIN.id).name).toBe(BUILTIN.name)
  })
})

/** 验证样式名称、分类、尺寸、默认状态与强调色编辑。 */
describe('整体字段', () => {
  /** 验证修改样式名称携带样式标识合并键。 */
  it('改名走合并撤销，合并键带着样式 id', async () => {
    const wrapper = mountOwn()

    await wrapper.get('input[data-test="style-name"]').setValue('板换')

    expect(mergedStyle(wrapper, OWN_ID).name).toBe('板换')
    expect(lastMerge(wrapper).key).toBe(`style:${OWN_ID}:name`)
  })

  /** 验证可编辑分栏名称并提示仅用于分组。 */
  it('调色板分栏改得动，并写着它不参与渲染', async () => {
    const wrapper = mountOwn()

    await wrapper.get('input[data-test="style-category"]').setValue('vessel')

    expect(mergedStyle(wrapper, OWN_ID).category).toBe('vessel')
    expect(wrapper.text()).toContain('仅用于调色板分组')
  })

  /** 验证修改默认尺寸单轴时保留另一轴数值。 */
  it('缺省尺寸两轴各改各的，另一轴原样带着', async () => {
    const wrapper = mountOwn()

    await typeNumber(wrapper, 'style-w', '120')

    expect(mergedStyle(wrapper, OWN_ID).size).toEqual({ w: 120, h: 40 })
    expect(lastMerge(wrapper).key).toBe(`style:${OWN_ID}:size`)
  })

  /** 验证尺寸未变化时不触发合并事件。 */
  it('尺寸没变时一帧都不记', async () => {
    const wrapper = mountOwn()

    await typeNumber(wrapper, 'style-w', '80')

    expect(wrapper.emitted('merge')).toBeUndefined()
  })

  /** 验证切换默认状态提交单步变更。 */
  it('缺省状态换得了档', () => {
    const wrapper = mountOwn()

    selectBy(wrapper, 'style-status').vm.$emit('update:modelValue', 'hidden')

    expect(lastChange(wrapper).styles[0]?.defaultStatus).toBe('hidden')
  })

  /** 验证忽略无效默认状态值。 */
  it('缺省状态认不出的取值一个字都不写回', () => {
    const wrapper = mountOwn()

    selectBy(wrapper, 'style-status').vm.$emit('update:modelValue', '瞎填的')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证修改强调色通过合并事件写回。 */
  it('强调色经取色控件落到样式上', () => {
    const wrapper = mountOwn()

    wrapper.findComponent(ColorField).vm.$emit('update:modelValue', 'slategray')

    expect(mergedStyle(wrapper, OWN_ID).accent).toBe('slategray')
    expect(lastMerge(wrapper).key).toBe(`style:${OWN_ID}:accent`)
  })

  /** 验证取色控件失焦触发合并段结束。 */
  it('取色控件收手时这一段连续输入到此为止', async () => {
    const wrapper = mountOwn()

    wrapper.findComponent(ColorField).vm.$emit('blur')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('endMerge')?.length).toBeGreaterThan(0)
  })

  /** 验证编辑操作不原地修改入参配置。 */
  it('改动一个字都不落在入参那份配置上', async () => {
    const config = ownConfig()
    const wrapper = mountInspector(config, OWN_ID)

    await wrapper.get('input[data-test="style-name"]').setValue('板换')

    expect(config.styles[0]?.name).toBe('我的换热器')
  })
})

/** 验证样式端口与槽位列表编辑及连线引用计数。 */
describe('端口与槽位', () => {
  /** 验证端口列表变更通过合并通道整体提交。 */
  it('端口表整份换，走合并撤销', async () => {
    const wrapper = mountOwn()

    await wrapper.get('[data-test="port-add"]').trigger('click')

    expect(mergedStyle(wrapper, OWN_ID).ports).toHaveLength(3)
    expect(lastMerge(wrapper).key).toBe(`style:${OWN_ID}:ports`)
  })

  /** 验证槽位列表变更通过合并通道整体提交。 */
  it('槽位表整份换，走合并撤销', async () => {
    const wrapper = mountOwn()

    await wrapper.get('[data-test="slot-add"]').trigger('click')

    expect(mergedStyle(wrapper, OWN_ID).slots).toHaveLength(1)
    expect(lastMerge(wrapper).key).toBe(`style:${OWN_ID}:slots`)
  })

  /** 验证端口连线引用数仅统计使用当前样式的节点。 */
  it('引脚上挂着几条线只数用这份样式的节点', () => {
    const wrapper = mountInspector(USAGE_CONFIG, OWN_ID)

    expect(wrapper.get('[data-test="port-row-p1"]').text()).toContain(
      '有 1 条连线',
    )
    expect(wrapper.get('[data-test="port-row-p2"]').text()).toContain(
      '暂无连线引用',
    )
  })

  /** 验证无引用端口明确显示零引用提示。 */
  it('一条线都没挂的引脚也报得出 0，不落回那句通用提示', () => {
    const wrapper = mountOwn()

    expect(wrapper.get('[data-test="port-row-p1"]').text()).toContain(
      '暂无连线引用',
    )
  })
})

/** 验证图元树交互及图元、变体插槽渲染。 */
describe('图元树与变体', () => {
  /** 验证图元树变更后的新配置原样向上抛出。 */
  it('图元树摆得出来，树上改出来的整份配置原样往上抛', async () => {
    const wrapper = mountOwn()

    expect(wrapper.find('[data-test="prim-row-shell"]').exists()).toBe(true)
    await wrapper.get('[data-test="prim-remove-shell"]').trigger('click')

    expect(styleIn(lastChange(wrapper), OWN_ID).prims).toHaveLength(0)
  })

  /** 验证图元树选中事件转发为 pickPrim。 */
  it('图元树上选中的那一枚抛成 pickPrim，画布照它高亮', async () => {
    const wrapper = mountOwn()

    await wrapper.get('[data-test="prim-pick-shell"]').trigger('click')

    expect(wrapper.emitted('pickPrim')).toEqual([['shell']])
  })

  /** 验证当前选中图元标识透传至图元树高亮态。 */
  it('选中的那一枚原样喂给图元树，树上那一行跟着标出来', () => {
    const config = ownConfig()
    const wrapper = mount(StyleInspector, {
      props: {
        config,
        nodeStyle: styleIn(config, OWN_ID),
        selectedPrim: 'shell',
      },
    })

    expect(
      wrapper.get('[data-test="prim-pick-shell"]').attributes('aria-pressed'),
    ).toBe('true')
  })

  /** 验证变体插槽未提供时显示占位提示。 */
  it('变体那一段没接上时给一行占位，不装成空表', () => {
    const wrapper = mountOwn()

    expect(wrapper.find('[data-test="style-variants-empty"]').exists()).toBe(
      true,
    )
  })

  /** 验证支持通过 prim 插槽注入图元字段面板。 */
  it('图元字段面由装配层塞进图元树底下', () => {
    const config = ownConfig()
    const wrapper = mount(StyleInspector, {
      props: {
        config,
        nodeStyle: styleIn(config, OWN_ID),
        selectedPrim: 'shell',
      },
      slots: { prim: '<p data-test="prim-slot">图元字段</p>' },
    })

    expect(wrapper.find('[data-test="prim-slot"]').exists()).toBe(true)
  })

  /** 验证支持通过 variants 插槽注入变体面板并隐藏占位提示。 */
  it('变体那一段可以由装配层塞进来', () => {
    const config = normalizeTwin2dConfig({ styles: [{ id: OWN_ID }] })
    const wrapper = mount(StyleInspector, {
      props: { config, nodeStyle: styleIn(config, OWN_ID), selectedPrim: '' },
      slots: { variants: '<p data-test="variants-slot">变体面板</p>' },
    })

    expect(wrapper.find('[data-test="variants-slot"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="style-variants-empty"]').exists()).toBe(
      false,
    )
  })
})
