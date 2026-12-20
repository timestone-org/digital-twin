/**
 * @fileoverview 验证数组行内与对象子表单中嵌套字段的条件显示行为。
 */
import type { ConfigField } from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'

import { installConfigControls } from '@/features/dashboard/configControls'
import ConfigFieldControl from '@/features/dashboard/controls/ConfigFieldControl.vue'

// 测试用类型切换控制字段
const KIND: ConfigField = {
  key: 'kind',
  label: '类型',
  type: 'enum',
  default: 'number',
  options: [
    { value: 'number', label: '数值' },
    { value: 'boolean', label: '开关量' },
  ],
}

// 仅在开关量档位显示的条件字段
const TRUE_TEXT: ConfigField = {
  key: 'trueText',
  label: '真值文案',
  type: 'string',
  default: '运行',
  when: { key: 'kind', in: ['boolean'] },
}

// 测试用数组嵌套字段定义
const ARRAY_FIELD: ConfigField = {
  key: 'items',
  label: '指标',
  type: 'array',
  itemSchema: [KIND, TRUE_TEXT],
}

// 测试用对象嵌套字段定义
const OBJECT_FIELD: ConfigField = {
  key: 'block',
  label: '块',
  type: 'object',
  fields: [KIND, TRUE_TEXT],
}

/**
 * 收集已渲染表单中所有字段标签文本。
 * @param wrapper 已挂载的控件包装器
 */
function labels(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('.dt-field__label').map((node) => node.text())
}

/**
 * 挂载指定配置字段控件。
 * @param field 目标字段定义
 * @param value 字段初始值
 */
function mountField(field: ConfigField, value: unknown) {
  return mount(ConfigFieldControl, { props: { field, value, depth: 0 } })
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 验证数组行内字段的条件显示规则。 */
describe('数组行内的条件显示', () => {
  /** 验证条件未满足的行不显示受控字段。 */
  it('条件没满足的那一行不摆这个字段', () => {
    const wrapper = mountField(ARRAY_FIELD, [{ kind: 'number' }])

    expect(labels(wrapper)).toEqual(['类型'])
  })

  /** 验证条件满足的行显示受控字段。 */
  it('条件满足的那一行才摆', () => {
    const wrapper = mountField(ARRAY_FIELD, [{ kind: 'boolean' }])

    expect(labels(wrapper)).toEqual(['类型', '真值文案'])
  })

  /** 验证各数组行按自身取值独立计算字段显隐。 */
  it('判的是各行自己的取值，不是整块配置——两行可以各摆各的', () => {
    const wrapper = mountField(ARRAY_FIELD, [
      { kind: 'number' },
      { kind: 'boolean' },
    ])

    expect(labels(wrapper)).toEqual(['类型', '类型', '真值文案'])
  })

  /** 验证空行按控制字段默认值判断显隐。 */
  it('没填过的行按声明缺省判，不是按「什么都没有」判', () => {
    const wrapper = mountField(ARRAY_FIELD, [{}])

    expect(labels(wrapper)).toEqual(['类型'])
  })
})

/** 验证对象子表单字段的条件显示规则。 */
describe('对象子表单的条件显示', () => {
  /** 验证对象条件未满足时不显示受控字段。 */
  it('条件没满足时不摆', () => {
    const wrapper = mountField(OBJECT_FIELD, { kind: 'number' })

    expect(labels(wrapper)).toEqual(['类型'])
  })

  /** 验证对象条件满足时显示受控字段。 */
  it('条件满足时才摆', () => {
    const wrapper = mountField(OBJECT_FIELD, { kind: 'boolean' })

    expect(labels(wrapper)).toEqual(['类型', '真值文案'])
  })
})
