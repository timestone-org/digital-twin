/** @fileoverview 部件从属关系表单的上级候选过滤、子件列表与校验提示测试。 */
import type { DtSelectOption } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinPart } from '@dt/twin-config'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PartParentFields from '@/pages/TwinEditor/components/fields/PartParentFields.vue'

/**
 * 由原始配置数组生成标准化部件列表。
 * @param raw 原始部件配置列表
 */
function partsOf(raw: Record<string, unknown>[]): TwinPart[] {
  return normalizeTwinConfig({ parts: raw }).parts
}

// 含多级层级与独立件的示例部件列表
const UNIT = partsOf([
  { id: 'unit', name: '机组', click: { near: 'detail' } },
  { id: 'air', name: '主机', parentId: 'unit' },
  { id: 'rotor', name: '转子', parentId: 'air' },
  { id: 'lonely', name: '独立件' },
])

/**
 * 按 ID 查找部件对象。
 * @param parts 部件列表
 * @param id 部件 ID
 */
function partNamed(parts: readonly TwinPart[], id: string): TwinPart {
  const part = parts.find((item) => item.id === id)
  if (part === undefined) throw new Error(`没有部件 ${id}`)
  return part
}

/**
 * 挂载部件从属配置组件。
 * @param modelValue 当前编辑的部件
 * @param parts 场景部件列表
 */
function mountFields(modelValue: TwinPart, parts: readonly TwinPart[] = UNIT) {
  return mount(PartParentFields, { props: { modelValue, parts } })
}

/**
 * 提取上级下拉选项的值列表。
 * @param wrapper 组件挂载包装
 */
function optionValues(wrapper: ReturnType<typeof mountFields>): string[] {
  const options: readonly DtSelectOption[] = wrapper
    .findComponent(DtSelect)
    .props('options')
  return options.map((option) => option.value)
}

/** 验证上级候选过滤与选择写回。 */
describe('上级候选', () => {
  /** 验证顶层空选项始终位于首位。 */
  it('顶层那一档永远在，排在最前', () => {
    expect(optionValues(mountFields(partNamed(UNIT, 'lonely')))[0]).toBe('')
  })

  /** 验证候选列表中不包含自身。 */
  it('不列自己', () => {
    expect(optionValues(mountFields(partNamed(UNIT, 'unit')))).not.toContain(
      'unit',
    )
  })

  /** 验证候选列表中排除自身所有后代部件。 */
  it('不列自己的后代——挂过去就成环了', () => {
    const values = optionValues(mountFields(partNamed(UNIT, 'unit')))

    expect(values).not.toContain('air')
    expect(values).not.toContain('rotor')
  })

  /** 验证非自身与非后代部件均出现在候选中。 */
  it('别的部件都在候选里', () => {
    expect(optionValues(mountFields(partNamed(UNIT, 'unit')))).toContain(
      'lonely',
    )
  })

  /** 验证选择上级后整份写回部件对象。 */
  it('挑一个上级时整份写回部件', async () => {
    const wrapper = mountFields(partNamed(UNIT, 'lonely'))

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'unit')
    await wrapper.vm.$nextTick()

    const events = wrapper.emitted('update:modelValue')
    expect((events?.[0]?.[0] as TwinPart).parentId).toBe('unit')
  })
})

/** 验证直接子件列表展示与选择事件。 */
describe('子件清单', () => {
  /** 验证点击子件项抛出对应部件 ID。 */
  it('列出直接子件，点一下抛出它的 id', async () => {
    const wrapper = mountFields(partNamed(UNIT, 'unit'))

    await wrapper.find('[data-test="part-child-air"]').trigger('click')

    expect(wrapper.emitted('selectPart')).toEqual([['air']])
  })

  /** 验证列表仅展示直接子件而不包含孙件。 */
  it('只列直接子件，不把孙件一起摊平', () => {
    const wrapper = mountFields(partNamed(UNIT, 'unit'))

    expect(wrapper.find('[data-test="part-child-rotor"]').exists()).toBe(false)
  })

  /** 验证无子件时展示空状态说明。 */
  it('没有子件时说清楚怎么挂', () => {
    expect(mountFields(partNamed(UNIT, 'lonely')).text()).toContain(
      '暂无下级部件',
    )
  })
})

/** 验证悬空上级与不可达装配栏的提示。 */
describe('两条提醒', () => {
  /** 验证上级部件不存在时展示警告提示。 */
  it('上级指到不存在的部件时说出来', () => {
    const parts = partsOf([{ id: 'a', parentId: 'ghost' }])

    expect(mountFields(partNamed(parts, 'a'), parts).text()).toContain(
      '上级部件 ghost 不存在',
    )
  })

  /** 验证有子件但未启用详情弹窗时展示提醒。 */
  it('收着子件、自己却不弹详情时说出来', () => {
    const parts = partsOf([
      { id: 'unit', name: '机组' },
      { id: 'air', name: '主机', parentId: 'unit' },
    ])

    expect(mountFields(partNamed(parts, 'unit'), parts).text()).toContain(
      '运行时无法通过该部件打开装配栏',
    )
  })

  /** 验证已启用详情弹窗时不展示装配栏提醒。 */
  it('自己弹详情就不提醒', () => {
    expect(mountFields(partNamed(UNIT, 'unit')).text()).not.toContain(
      '运行时无法通过该部件打开装配栏',
    )
  })
})
