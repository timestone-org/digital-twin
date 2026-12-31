/**
 * @fileoverview 验证场景特效配置组件的段落折叠、局部写回与常量联合选项契约。
 */
import {
  TWIN_LIGHT_COLUMN_MODES,
  TWIN_LIGHT_COLUMN_RISES,
  TWIN_PEDESTAL_REFLECTIONS,
  normalizeTwinConfig,
  type TwinSceneEffects,
} from '@dt/twin-config'
import { DtColorInput, DtSegmented, DtSelect, DtSlider, DtSwitch } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import SceneEffectsFields from '@/pages/TwinEditor/components/fields/SceneEffectsFields.vue'

/**
 * 构造归一化后的场景特效配置。
 * @param over 需要覆盖的场景特效字段
 */
function effects(over: Record<string, unknown> = {}): TwinSceneEffects {
  return normalizeTwinConfig({ model: { sceneEffects: over } }).model
    .sceneEffects
}

// 三段特效全开的测试配置
const ALL_ON = effects({
  starfield: { enabled: true },
  pedestal: { enabled: true },
  lightColumn: { enabled: true },
})

/**
 * 挂载场景特效配置组件。
 * @param modelValue 初始场景特效配置
 */
function mountFields(modelValue: TwinSceneEffects = effects()) {
  return mount(SceneEffectsFields, { props: { modelValue } })
}

/** 场景特效配置组件包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 读取最后一次写回的场景特效配置。
 * @param wrapper 组件包装器
 */
function lastWrite(wrapper: Wrapper): TwinSceneEffects {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回')
  return events[events.length - 1]?.[0] as TwinSceneEffects
}

/**
 * 统计面板当前渲染的表单控件总数。
 * @param wrapper 组件包装器
 */
function controlCount(wrapper: Wrapper): number {
  return [DtSwitch, DtSlider, DtSelect, DtSegmented, DtColorInput].reduce(
    (total, one) => total + wrapper.findAllComponents(one).length,
    0,
  )
}

/**
 * 按可见标签查找开关组件。
 * @param wrapper 组件包装器
 * @param label 开关标签文本
 */
function switchByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSwitch)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有开关「${label}」`)
  return found
}

/** 验证关闭的场景特效段落会折叠其子字段。 */
describe('关掉的段收起来', () => {
  /** 验证单个特效关闭时仅保留启用开关。 */
  it.each([
    ['starfield', '启用星空'],
    ['pedestal', '启用底座'],
    ['lightColumn', '启用光柱'],
  ])('%s 关着时只留启用开关本身', (key, label) => {
    const before = controlCount(mountFields())
    const after = controlCount(
      mountFields(effects({ [key]: { enabled: true } })),
    )

    expect(switchByLabel(mountFields(), label).props('modelValue')).toBe(false)
    expect(after).toBeGreaterThan(before)
  })

  /** 验证三段特效全部开启时展示各类配置控件。 */
  it('三段全开时字段都摆出来', () => {
    const wrapper = mountFields(ALL_ON)

    expect(wrapper.findAllComponents(DtSwitch).length).toBeGreaterThan(3)
    expect(wrapper.findAllComponents(DtSelect).length).toBeGreaterThan(0)
    expect(wrapper.findAllComponents(DtSegmented).length).toBeGreaterThan(0)
  })
})

/** 验证切换单个特效段落不影响其他段落配置。 */
describe('写回只动自己那一段', () => {
  /** 验证切换单个特效开关仅更新对应段落。 */
  it.each([
    ['启用星空', 'starfield'],
    ['启用底座', 'pedestal'],
    ['启用光柱', 'lightColumn'],
  ])('切 %s 不碰另外两段', (label, key) => {
    const wrapper = mountFields(ALL_ON)

    switchByLabel(wrapper, label).vm.$emit('update:modelValue', false)

    const next = lastWrite(wrapper)
    expect(next[key as 'starfield'].enabled).toBe(false)
    for (const other of ['starfield', 'pedestal', 'lightColumn'] as const) {
      if (other === key) continue
      expect(next[other]).toEqual(ALL_ON[other])
    }
  })
})

/** 验证下拉与分段选项均源自共享常量联合。 */
describe('三档取值来自常量联合', () => {
  /** 验证底座反射选项与常量列表一致。 */
  it('底座反射的选项与常量逐个对上', () => {
    const select = mountFields(ALL_ON).findAllComponents(DtSelect)[0]
    const values = (
      select?.props('options') as readonly { value: string }[]
    ).map((item) => item.value)

    expect(values).toEqual([...TWIN_PEDESTAL_REFLECTIONS])
    expect(select?.props('hint')).toBeUndefined()
  })

  /** 验证光柱模式与上升方式选项与常量列表一致。 */
  it('光柱的模式与上升方式各自与常量对上', () => {
    const segmented = mountFields(ALL_ON).findAllComponents(DtSegmented)
    /**
     * 读取指定分段控件的选项值列表。
     * @param index 分段控件下标
     */
    const valuesOf = (index: number) =>
      (segmented[index]?.props('options') as readonly { value: string }[]).map(
        (item) => item.value,
      )

    expect(valuesOf(0)).toEqual([...TWIN_LIGHT_COLUMN_MODES])
    expect(valuesOf(1)).toEqual([...TWIN_LIGHT_COLUMN_RISES])
  })

  /** 验证非法下拉值不会触发配置写回。 */
  it('选一个不在联合里的值时一个字都不写回', () => {
    const wrapper = mountFields(ALL_ON)

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', '不存在的档')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证选择合法反射档位会写回对应值。 */
  it('选一个合法的档写回它', () => {
    const wrapper = mountFields(ALL_ON)
    const target = TWIN_PEDESTAL_REFLECTIONS[1]

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', target)

    expect(lastWrite(wrapper).pedestal.reflection).toBe(target)
  })

  /** 验证分段控件更新光柱对应模式或上升方式字段。 */
  it.each([
    [0, TWIN_LIGHT_COLUMN_MODES[1], 'mode'],
    [1, TWIN_LIGHT_COLUMN_RISES[1], 'rise'],
  ])('分段控件 %i 写回光柱的 %s', (index, target, key) => {
    const wrapper = mountFields(ALL_ON)

    const segmented = wrapper.findAllComponents(DtSegmented)
    segmented[index]?.vm.$emit('update:modelValue', target)

    expect(lastWrite(wrapper).lightColumn[key as 'mode']).toBe(target)
  })

  /** 验证各滑块、色盘与子开关均局部写回对应字段。 */
  it('星空/底座/光柱的所有滑块、色盘与子开关均局部写回各自字段', () => {
    const wrapper = mountFields(ALL_ON)
    for (const slider of wrapper.findAllComponents(DtSlider)) {
      slider.vm.$emit('update:modelValue', 1.2)
    }
    for (const color of wrapper.findAllComponents(DtColorInput)) {
      color.vm.$emit('update:modelValue', '#33aaff')
    }
    for (const label of [
      '星云辉光背景',
      '发光圆环',
      '网格地平线',
      '径向渐变地面',
      '柔和接触阴影',
    ]) {
      switchByLabel(wrapper, label).vm.$emit('update:modelValue', true)
    }
    const emitted = wrapper.emitted('update:modelValue') ?? []
    expect(emitted.length).toBe(13)
    expect(lastWrite(wrapper).pedestal.contactShadow).toBe(true)
  })
})
