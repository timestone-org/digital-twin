/** @fileoverview 锚点检查器的小数位、位置基准、拾取状态与读数显隐配置测试。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinAnchor } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import AnchorInspector from '@/pages/TwinEditor/components/inspector/AnchorInspector.vue'
import type { TwinFrameView } from '@/pages/TwinEditor/scripts/coordFrame'

// 默认模型原点坐标基准示例
const FRAME: TwinFrameView = { mode: 'model', origin: [0, 0, 0] }

/**
 * 构造测试用锚点配置对象。
 * @param over 锚点字段覆盖项
 */
function makeAnchor(over: Record<string, unknown> = {}): TwinAnchor {
  const anchor = normalizeTwinConfig({
    anchors: [{ id: 'a1', name: '进水温度', ...over }],
  }).anchors[0]
  if (anchor === undefined) throw new Error('造不出锚点')
  return anchor
}

/**
 * 挂载锚点检查器组件。
 * @param modelValue 初始锚点配置
 * @param picking 是否处于拾取状态
 * @param frame 当前坐标基准
 */
function mountAnchor(
  modelValue: TwinAnchor = makeAnchor(),
  picking = false,
  frame: TwinFrameView = FRAME,
) {
  return mount(AnchorInspector, { props: { modelValue, frame, picking } })
}

/** 锚点检查器测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountAnchor>

/**
 * 读取最近一次整份写回的锚点配置。
 * @param wrapper 组件挂载包装
 */
function lastAnchor(wrapper: Wrapper): TwinAnchor {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回锚点')
  return events[events.length - 1]?.[0] as TwinAnchor
}

/**
 * 按精确文案查找按钮元素。
 * @param wrapper 组件挂载包装
 * @param text 按钮文案
 */
function buttonByText(wrapper: Wrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text)
  if (!found) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

/**
 * 查找小数位数字输入框。
 * @param wrapper 组件挂载包装
 */
function decimalsInput(wrapper: Wrapper) {
  const found = wrapper.findAll('input[role="spinbutton"]')[3]
  if (!found) throw new Error('没有小数位输入框')
  return found
}

/**
 * 按文档顺序查找普通文本输入框。
 * @param wrapper 组件挂载包装
 * @param index 输入框下标
 */
function textInput(wrapper: Wrapper, index: number) {
  const found = wrapper.findAll('input[type="text"]:not([role])')[index]
  if (!found) throw new Error(`没有第 ${index} 个文本框`)
  return found
}

/** 验证小数位保留原值与固定位数切换行为。 */
describe('小数位', () => {
  /** 验证保留原始小数位时隐藏位数输入框。 */
  it('保留原始小数位时说清楚它按原值上屏，不是「定 0 位」', () => {
    const wrapper = mountAnchor()

    expect(wrapper.text()).toContain('保留原始小数位')
    expect(wrapper.findAll('input[role="spinbutton"]')).toHaveLength(3)
  })

  /** 验证开启固定小数位时写入具体位数。 */
  it('打开固定小数位给的是一个具体位数，不是 null', async () => {
    const wrapper = mountAnchor()

    await buttonByText(wrapper, '固定小数位').trigger('click')

    expect(lastAnchor(wrapper).decimals).toBe(1)
  })

  /** 验证关闭固定小数位时写回 null。 */
  it('关掉固定小数位回到 null，而不是落一个 0', async () => {
    const wrapper = mountAnchor(makeAnchor({ decimals: 2 }))

    await buttonByText(wrapper, '固定小数位').trigger('click')

    expect(lastAnchor(wrapper).decimals).toBeNull()
  })

  /** 验证设置固定位数后展示位数输入框。 */
  it('定了位数才露出位数输入框', () => {
    const wrapper = mountAnchor(makeAnchor({ decimals: 2 }))

    expect(wrapper.text()).not.toContain('保留原始小数位')
    expect(wrapper.findAll('input[role="spinbutton"]')).toHaveLength(4)
  })

  /** 验证小数位可正确设为 0。 */
  it('位数改成 0 是「定 0 位」，不许被当成没配', async () => {
    const wrapper = mountAnchor(makeAnchor({ decimals: 2 }))

    await decimalsInput(wrapper).setValue('0')

    expect(lastAnchor(wrapper).decimals).toBe(0)
  })
})

/** 验证坐标基准显示、拾取事件与数组更新。 */
describe('位置', () => {
  /** 验证坐标读数按当前基准换算并显示原点说明。 */
  it('坐标按当前基准显示，并把基准原点写在下面', () => {
    const wrapper = mountAnchor(makeAnchor({ position: [12, 4, -25] }), false, {
      mode: 'center',
      origin: [10, 0, -30],
    })

    const shown = ['X', 'Y', 'Z'].map((axis) => {
      const found = wrapper.find(`input[aria-label="${axis}"]`)
      return (found.element as HTMLInputElement).value
    })

    expect(shown).toEqual(['2', '4', '5'])
    expect(wrapper.text()).toContain('0 在模型中心')
    expect(wrapper.text()).toContain('10 / 0 / -30')
  })

  /** 验证原点与世界原点重合时隐藏基准说明。 */
  it('基准原点就在世界原点上时不多那行提示', () => {
    const wrapper = mountAnchor()

    expect(wrapper.text()).not.toContain('0 在模型')
  })

  /** 验证未拾取时点击按钮触发请求拾取事件。 */
  it('点一下请求从视口拾取', async () => {
    const wrapper = mountAnchor()

    await buttonByText(wrapper, '从视口拾取位置').trigger('click')

    expect(wrapper.emitted('requestPickPosition')).toHaveLength(1)
  })

  /** 验证拾取中点击按钮触发取消拾取事件。 */
  it('拾取中再点是取消', async () => {
    const wrapper = mountAnchor(makeAnchor(), true)

    await buttonByText(wrapper, '点模型表面放置…（取消）').trigger('click')

    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
    expect(wrapper.emitted('requestPickPosition')).toBeUndefined()
  })

  /** 验证修改单轴坐标时返回新数组且不改原对象。 */
  it('改一个分量也整份换新数组', async () => {
    const anchor = makeAnchor({ position: [1, 2, 3] })
    const wrapper = mountAnchor(anchor)

    await wrapper.find('input[aria-label="X"]').setValue('9')

    expect(lastAnchor(wrapper).position).toEqual([9, 2, 3])
    expect(anchor.position).toEqual([1, 2, 3])
  })
})

/** 验证前缀说明与单位修改整份写回。 */
describe('读数', () => {
  /** 验证前缀留空时展示仅显示数值说明。 */
  it('前缀留空时说明只显示数值', () => {
    const wrapper = mountAnchor()

    expect(wrapper.text()).toContain('留空时仅显示数值')
  })

  /** 验证修改单位时保留其余字段并整份写回。 */
  it('改单位回的是整份锚点，其余字段原样带上', async () => {
    const anchor = makeAnchor({ label: '进水', decimals: 2 })
    const wrapper = mountAnchor(anchor)

    await textInput(wrapper, 2).setValue('℃')

    const next = lastAnchor(wrapper)
    expect(next.unit).toBe('℃')
    expect(next.label).toBe('进水')
    expect(next.decimals).toBe(2)
    expect(anchor.unit).toBe('')
  })
})

/** 验证显隐设置复用共享显隐组件。 */
describe('显隐', () => {
  /** 验证显隐区域包含初始可见配置与帮助提示。 */
  it('用共用的显隐件', () => {
    const wrapper = mountAnchor()

    expect(wrapper.text()).toContain('初始可见')
    expect(
      wrapper
        .get('button[aria-label="初始可见说明"]')
        .attributes('aria-haspopup'),
    ).toBe('dialog')
  })
})
