/**
 * @fileoverview 验证部件检查器的节点关联与缺失提示、视口拾取、点击距离、显隐与状态染色契约。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinCamera, TwinPart } from '@dt/twin-config'
import { DtSelect, DtSlider } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PartInspector from '@/pages/TwinEditor/components/inspector/PartInspector.vue'

/**
 * 构造归一化后的部件测试配置。
 * @param over 需要覆盖的部件字段
 */
function makePart(over: Record<string, unknown> = {}): TwinPart {
  const part = normalizeTwinConfig({
    parts: [{ id: 'p1', name: '主机', ...over }],
  }).parts[0]
  if (part === undefined) throw new Error('造不出部件')
  return part
}

/**
 * 挂载部件检查器组件。
 * @param modelValue 当前部件配置
 * @param nodeNames 可选的模型节点名列表
 * @param picking 是否处于拾取模式
 * @param cameras 视点列表
 * @param parts 场景全部部件列表
 */
function mountPart(
  modelValue: TwinPart = makePart(),
  nodeNames: readonly string[] = ['Cube', 'Pump_01'],
  picking = false,
  cameras: readonly TwinCamera[] = [],
  parts: readonly TwinPart[] = [],
) {
  return mount(PartInspector, {
    props: {
      modelValue,
      parts: parts.length === 0 ? [modelValue] : parts,
      nodeNames,
      picking,
      cameras,
      fieldRowOffset: 0,
      tintBound: false,
      effectBound: false,
    },
  })
}

/** 部件检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountPart>

/**
 * 读取最后一次写回的部件配置。
 * @param wrapper 组件包装器
 */
function lastPart(wrapper: Wrapper): TwinPart {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回部件')
  return events[events.length - 1]?.[0] as TwinPart
}

/**
 * 按无障碍名称查找下拉组件。
 * @param wrapper 组件包装器
 * @param label 下拉无障碍标签
 */
function selectLabeled(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('ariaLabel') === label)
  if (!found) throw new Error(`没有 aria-label 为「${label}」的下拉`)
  return found
}

/**
 * 按按钮文案查找按钮包装器。
 * @param wrapper 组件包装器
 * @param text 按钮文案
 */
function buttonByText(wrapper: Wrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

/**
 * 手动输入节点名称并触发添加。
 * @param wrapper 组件包装器
 * @param name 待添加的节点名称
 */
async function typeNode(wrapper: Wrapper, name: string): Promise<void> {
  await wrapper.find('input[aria-label="输入节点名称"]').setValue(name)
  await wrapper.find('button[aria-label="添加节点名称"]').trigger('click')
}

/** 验证部件关联节点增删、列表滚动与缺失检测契约。 */
describe('关联节点', () => {
  /** 验证手动输入节点名会追加到关联列表。 */
  it('手填一个名字就追加进去', async () => {
    const wrapper = mountPart()

    await typeNode(wrapper, 'Pump_01')

    expect(lastPart(wrapper).nodes).toEqual(['Pump_01'])
  })

  /** 验证重复节点名不会被重复追加。 */
  it('已经有的名字不重复追加', async () => {
    const wrapper = mountPart(makePart({ nodes: ['Cube'] }))

    await typeNode(wrapper, 'Cube')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证从候选下拉选择节点会追加到关联列表。 */
  it('从候选下拉里挑也能追加', async () => {
    const wrapper = mountPart()

    selectLabeled(wrapper, '选择节点').vm.$emit('update:modelValue', 'Cube')
    await wrapper.vm.$nextTick()

    expect(lastPart(wrapper).nodes).toEqual(['Cube'])
  })

  /** 验证移除操作仅删除指定节点。 */
  it('删掉一条只删它自己', async () => {
    const wrapper = mountPart(makePart({ nodes: ['Cube', 'Pump_01'] }))

    await wrapper.find('button[aria-label="移除 Cube"]').trigger('click')

    expect(lastPart(wrapper).nodes).toEqual(['Pump_01'])
  })

  /** 验证已选节点较多时列表限制高度并支持内部滚动。 */
  it('节点很多时清单限制高度并在内部滚动', () => {
    const nodes = Array.from({ length: 20 }, (_, index) => `Node_${index}`)
    const wrapper = mountPart(makePart({ nodes }), nodes)
    const list = wrapper.find('ul[aria-label="已选节点名称"]')

    expect(list.classes()).toContain('max-h-56')
    expect(list.classes()).toContain('overflow-y-auto')
    expect(list.classes()).toContain('overscroll-contain')
    expect(list.findAll('li')).toHaveLength(20)
  })

  /** 验证当前模型不存在的关联节点会显示缺失提示。 */
  it('模型里没有的名字当场标出来', () => {
    const wrapper = mountPart(makePart({ nodes: ['Cube', 'Ghost'] }))

    expect(wrapper.text()).toContain('当前模型中不存在的节点')
  })

  /** 验证模型未加载时不把已配置节点误判为缺失。 */
  it('模型尚未加载时不判缺失——那是「还不知道」不是「不存在」', () => {
    const wrapper = mountPart(makePart({ nodes: ['Ghost'] }), [])

    expect(wrapper.text()).not.toContain('当前模型中不存在的节点')
    expect(wrapper.text()).toContain('模型尚未加载')
  })
})

/** 验证从视口拾取节点的操作提示与事件契约。 */
describe('从视口拾取', () => {
  /** 验证面板提示按住 Shift 可连续点选或框选节点。 */
  it('提示 Shift 可以连续点选或框选当前部件的节点', () => {
    const wrapper = mountPart()

    expect(wrapper.text()).toContain('按住 Shift 可在视口连续点选或框选节点')
  })

  /** 验证点击拾取按钮触发进入拾取模式事件。 */
  it('点一下请求进入拾取模式', async () => {
    const wrapper = mountPart()

    await buttonByText(wrapper, '从视口拾取').trigger('click')

    expect(wrapper.emitted('requestPickNode')).toHaveLength(1)
  })

  /** 验证拾取中再次点击触发取消拾取事件。 */
  it('拾取中再点是取消，不会重复请求', async () => {
    const wrapper = mountPart(makePart(), ['Cube'], true)

    await buttonByText(wrapper, '点视口里的模型…（取消）').trigger('click')

    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
    expect(wrapper.emitted('requestPickNode')).toBeUndefined()
  })
})

/** 验证点击距离阈值开关与写回契约。 */
describe('点击距离', () => {
  /** 验证三条点击距离阈值各自提供独立开关。 */
  it('三条阈值各自可以整条不配', () => {
    const wrapper = mountPart()

    for (const label of [
      '近于此距离不响应',
      '远于此距离不响应',
      '远近距离分界',
    ]) {
      expect(
        wrapper.find(`button[role="switch"][aria-label="${label}"]`).exists(),
      ).toBe(true)
    }
  })

  /** 验证启用单条阈值不影响其他未配置阈值。 */
  it('开一条阈值只动它自己，另外两条仍是「没配」', async () => {
    const wrapper = mountPart()

    await wrapper
      .find('button[role="switch"][aria-label="远近距离分界"]')
      .trigger('click')

    const next = lastPart(wrapper)
    expect(next.clickDistance.farThreshold).not.toBeNull()
    expect(next.clickDistance.min).toBeNull()
    expect(next.clickDistance.max).toBeNull()
  })

  /** 验证修改点击距离阈值保留原有点击动作配置。 */
  it('改阈值不动两档动作', async () => {
    const wrapper = mountPart(makePart({ click: { near: 'detail' } }))

    await wrapper
      .find('button[role="switch"][aria-label="远近距离分界"]')
      .trigger('click')

    expect(lastPart(wrapper).click.near).toBe('detail')
  })
})

/** 验证部件显隐配置控件与写回契约。 */
describe('显隐', () => {
  /** 验证显隐区复用共享的显隐配置控件。 */
  it('用共用的显隐件，不自己再画一套', () => {
    const wrapper = mountPart()

    expect(wrapper.text()).toContain('初始可见')
    expect(
      wrapper
        .get('button[aria-label="初始可见说明"]')
        .attributes('aria-haspopup'),
    ).toBe('dialog')
  })

  /** 验证修改显隐状态会完整保留节点等字段且不改原对象。 */
  it('改显隐回的是整份部件，节点原样带上', async () => {
    const part = makePart({ nodes: ['Cube'] })
    const wrapper = mountPart(part)

    await wrapper
      .find('button[role="switch"][aria-label="初始可见"]')
      .trigger('click')

    const next = lastPart(wrapper)
    expect(next.visibility.visible).toBe(false)
    expect(next.nodes).toEqual(['Cube'])
    expect(part.visibility.visible).toBe(true)
  })
})

/** 验证部件状态效果、外观与状态染色契约。 */
describe('外观与状态染色', () => {
  /** 验证开启状态效果会保留常态外观与状态染色配置。 */
  it('从真实开关开启状态效果，常态外观和状态染色原样保留', async () => {
    const part = makePart({
      look: { opacity: 0.5 },
      tint: { mode: 'stops' },
      nodes: ['Cube'],
    })
    const wrapper = mountPart(part)

    await wrapper
      .get('button[role="switch"][aria-label="启用状态效果"]')
      .trigger('click')

    expect(lastPart(wrapper)).toMatchObject({
      effect: { enabled: true, mode: 'point', threshold: 1, pattern: 'pulse' },
      look: { opacity: 0.5 },
      tint: part.tint,
      nodes: ['Cube'],
    })
  })

  /** 验证常态外观与状态染色控件均正常呈现。 */
  it('两段都摆出来，且各用共用的字段件', () => {
    const wrapper = mountPart()

    expect(wrapper.text()).toContain('不透明度')
    expect(wrapper.text()).toContain('按点位取色')
  })

  /** 验证修改不透明度会保留节点与显隐字段且不改原对象。 */
  it('改不透明度回的是整份部件，节点与显隐原样带上', async () => {
    const part = makePart({ nodes: ['Cube'], visible: false })
    const wrapper = mountPart(part)

    wrapper
      .findAllComponents(DtSlider)
      .find((item) => item.props('label') === '不透明度')
      ?.vm.$emit('update:modelValue', 0.25)
    await wrapper.vm.$nextTick()

    const next = lastPart(wrapper)
    expect(next.look.opacity).toBe(0.25)
    expect(next.nodes).toEqual(['Cube'])
    expect(next.visibility.visible).toBe(false)
    expect(part.look.opacity).toBe(1)
  })

  /** 验证启用状态染色会保留常态外观配置。 */
  it('打开状态染色回的是整份部件，外观原样带上', async () => {
    const wrapper = mountPart(makePart({ look: { opacity: 0.5 } }))

    await wrapper
      .find('button[role="switch"][aria-label="按点位取色"]')
      .trigger('click')

    const next = lastPart(wrapper)
    expect(next.tint).not.toBeNull()
    expect(next.look.opacity).toBe(0.5)
  })

  /** 验证未绑定点位时状态染色面板显示提示。 */
  it('把「有没有挑点位」透传给染色面板', () => {
    const tinted = makePart({ tint: { mode: 'stops' } })

    expect(mountPart(tinted).text()).toContain('尚未绑定状态点位')
  })
})
