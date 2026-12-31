/** @fileoverview 部件状态染色表单的开关、点位提示、档位表与渐变模式测试。 */
import { normalizePartTint, type TwinPartTint } from '@dt/twin-config'
import { DtSwitch } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PartTintFields from '@/pages/TwinEditor/components/fields/PartTintFields.vue'
import TintStopRow from '@/pages/TwinEditor/components/fields/TintStopRow.vue'

/**
 * 构造测试用染色规则对象。
 * @param over 染色规则覆盖项
 */
function rule(over: Record<string, unknown> = {}): TwinPartTint {
  const built = normalizePartTint(over)
  if (built === null) throw new Error('造不出染色规则')
  return built
}

// 含两档区间的示例染色规则
const TWO_STOPS = rule({
  stops: [
    {
      id: 'a',
      match: 'range',
      from: 0,
      to: 60,
      color: '#00ff00',
      label: '正常',
    },
    { id: 'b', match: 'range', from: 60, color: '#ff0000', label: '偏高' },
  ],
})

/**
 * 挂载部件状态染色配置组件。
 * @param modelValue 初始染色规则
 * @param bound 是否已绑定状态点位
 */
function mountFields(modelValue: TwinPartTint | null, bound = true) {
  return mount(PartTintFields, { props: { modelValue, bound } })
}

/** 部件状态染色测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 读取最近一次整份写回的染色规则。
 * @param wrapper 组件挂载包装
 */
function lastWrite(wrapper: Wrapper): TwinPartTint | null {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回规则')
  const [next] = events[events.length - 1] ?? []
  return (next ?? null) as TwinPartTint | null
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

/** 验证染色功能总开关的启停与预设行为。 */
describe('开关', () => {
  /** 验证关闭时隐藏档位并提示停止取数。 */
  it('关着时不显示任何档位，只说清它不取数', () => {
    const wrapper = mountFields(null)

    expect(wrapper.text()).toContain('停止取数')
    expect(wrapper.findAll('[aria-label="命中方式"]')).toHaveLength(0)
  })

  /** 验证开启时预置两档默认规则。 */
  it('打开时预置两档，不是一张空表', async () => {
    const wrapper = mountFields(null)

    wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', true)
    await wrapper.vm.$nextTick()

    expect(lastWrite(wrapper)?.stops).toHaveLength(2)
  })

  /** 验证关闭时整份写回 null。 */
  it('关掉时整条写回 null', async () => {
    const wrapper = mountFields(TWO_STOPS)

    wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', false)
    await wrapper.vm.$nextTick()

    expect(lastWrite(wrapper)).toBeNull()
  })
})

/** 验证未绑定点位时的提示展示逻辑。 */
describe('没绑点位时的提醒', () => {
  /** 验证未绑定点位时展示警告提示。 */
  it('尚未绑定状态点位时当场说出来', () => {
    expect(mountFields(TWO_STOPS, false).text()).toContain('尚未绑定状态点位')
  })

  /** 验证已绑定点位时隐藏警告提示。 */
  it('挑过了就不再提醒', () => {
    expect(mountFields(TWO_STOPS, true).text()).not.toContain(
      '尚未绑定状态点位',
    )
  })
})

/** 验证档位表的增删、排序、禁用边界与规则说明。 */
describe('档位表', () => {
  /** 验证空档位表时展示回落色与空状态说明。 */
  it('一档都没有时说清它只会是回落色', () => {
    const wrapper = mountFields(rule({ stops: [] }))

    expect(wrapper.text()).toContain('回落色')
    expect(wrapper.text()).toContain('尚未配置档位')
  })

  /** 验证添加档位追加至末尾且生成唯一 ID。 */
  it('添加档位追加到末尾，且 id 不与现有的重名', async () => {
    const wrapper = mountFields(TWO_STOPS)

    await buttonByText(wrapper, '添加档位').trigger('click')

    const stops = lastWrite(wrapper)?.stops ?? []
    expect(stops).toHaveLength(3)
    expect(new Set(stops.map((stop) => stop.id)).size).toBe(3)
  })

  /** 验证删除操作仅移除目标档位。 */
  it('删掉一档只删它自己', async () => {
    const wrapper = mountFields(TWO_STOPS)

    await wrapper.findAll('button[aria-label="删除档位"]')[0]?.trigger('click')

    expect(lastWrite(wrapper)?.stops.map((stop) => stop.id)).toEqual(['b'])
  })

  /** 验证上移档位可调整匹配顺序。 */
  it('上移一档换到前面去', async () => {
    const wrapper = mountFields(TWO_STOPS)

    await wrapper.findAll('button[aria-label="上移档位"]')[1]?.trigger('click')

    expect(lastWrite(wrapper)?.stops.map((stop) => stop.id)).toEqual(['b', 'a'])
  })

  /** 验证首尾档位的对应移动按钮处于禁用态。 */
  it('第一档不能再上移，最后一档不能再下移', () => {
    const wrapper = mountFields(TWO_STOPS)
    const up = wrapper.findAll('button[aria-label="上移档位"]')
    const down = wrapper.findAll('button[aria-label="下移档位"]')

    expect(up[0]?.attributes('disabled')).toBeDefined()
    expect(down[1]?.attributes('disabled')).toBeDefined()
  })

  /** 验证面板展示顺序优先与区间开闭说明。 */
  it('把顺序与含不含边界写在面板上', () => {
    const wrapper = mountFields(TWO_STOPS)

    expect(wrapper.text()).toContain('按列表顺序应用首条匹配规则')
    expect(wrapper.text()).toContain('包含下界，不包含上界')
  })
})

/** 验证渐变模式的切换与区间编辑。 */
describe('渐变', () => {
  /** 验证渐变模式下展示区间配置并隐藏档位表。 */
  it('切到渐变时摆出区间与两端色，不再摆档位表', () => {
    const wrapper = mountFields(rule({ mode: 'gradient' }))

    expect(wrapper.text()).toContain('区间下端')
    expect(wrapper.findAll('button[aria-label="删除档位"]')).toHaveLength(0)
  })

  /** 验证修改区间上端仅更新上界字段。 */
  it('改区间上端只动那一项', async () => {
    const wrapper = mountFields(rule({ mode: 'gradient' }))

    await wrapper.find('input[aria-label="区间上端"]').setValue('42')

    expect(lastWrite(wrapper)?.gradient).toMatchObject({ min: 0, max: 42 })
  })

  /** 验证切换至渐变模式时保留已有档位数据。 */
  it('切成渐变不丢已配的档位', async () => {
    const wrapper = mountFields(TWO_STOPS)

    await buttonByText(wrapper, '区间渐变').trigger('click')

    expect(lastWrite(wrapper)?.mode).toBe('gradient')
    expect(lastWrite(wrapper)?.stops).toHaveLength(2)
  })
})

/** 验证单档编辑、越界移动忽略与清空上界回退。 */
describe('改一档', () => {
  /** 验证修改单档不影响其他档位配置。 */
  it('只动那一档，别的原样带走', async () => {
    const wrapper = mountFields(TWO_STOPS)
    const rows = wrapper.findAllComponents(TintStopRow)

    rows[1]?.vm.$emit('update:modelValue', {
      ...TWO_STOPS.stops[1],
      color: '#0000ff',
    })
    await wrapper.vm.$nextTick()

    const stops = lastWrite(wrapper)?.stops ?? []
    expect(stops[0]?.color).toBe('#00ff00')
    expect(stops[1]?.color).toBe('#0000ff')
  })

  /** 验证越界移动请求被忽略且不丢档位。 */
  it('挪出表外是空操作，不把档位丢掉', async () => {
    const wrapper = mountFields(TWO_STOPS)

    wrapper.findAllComponents(TintStopRow)[0]?.vm.$emit('move', -1)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证清空区间上端时写回数值 0。 */
  it('清空区间上端写回 0，不是把它删成 undefined', async () => {
    const wrapper = mountFields(rule({ mode: 'gradient' }))

    await wrapper.find('input[aria-label="区间上端"]').setValue('')

    expect(lastWrite(wrapper)?.gradient.max).toBe(0)
  })
})
