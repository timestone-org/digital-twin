/**
 * @fileoverview 批量配置字段行的渲染、事件派发、混合态与帮助提示测试。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { DtHelpTip } from '@dt/ui'

import type { BatchFieldState } from '@/features/dashboard/batchConfig'
import { installConfigControls } from '@/features/dashboard/configControls'
import ConfigFieldControl from '@/features/dashboard/controls/ConfigFieldControl.vue'
import BatchFieldRow from '@/pages/DashboardEditor/components/BatchFieldRow.vue'

/**
 * 构造测试用配置字段定义。
 *
 * @param over 需要覆盖的字段定义。
 */
function field(
  over: Partial<ConfigField> & Pick<ConfigField, 'type'>,
): ConfigField {
  return { key: 'demo', label: '演示字段', ...over }
}

/**
 * 构造测试用批量字段状态。
 *
 * @param over 需要覆盖的状态字段。
 */
function state(over: Partial<BatchFieldState> = {}): BatchFieldState {
  return {
    field: field({ type: 'string' }),
    value: '主值',
    isMixed: false,
    ...over,
  }
}

/**
 * 挂载 BatchFieldRow 测试组件。
 *
 * @param current 批量字段状态。
 */
function mountRow(current: BatchFieldState) {
  return mount(BatchFieldRow, { props: { state: current } })
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 验证 BatchFieldRow 的控件渲染、变更派发与混合态展示。 */
describe('批量字段行', () => {
  /** 验证标签与控件正确渲染并接收主选中值。 */
  it('画出标签与控件，控件吃主选中的值', () => {
    const wrapper = mountRow(state())

    expect(wrapper.text()).toContain('演示字段')
    expect(wrapper.findComponent(ConfigFieldControl).props('value')).toBe(
      '主值',
    )
  })

  /** 验证修改控件值时抛出包含键路径、新值与连续标记的配置事件。 */
  it('一改抛 config([键], 值, 连续标记)', async () => {
    const wrapper = mountRow(state())

    await wrapper.find('.dt-input__el').setValue('统一值')

    expect(wrapper.emitted('config')?.at(-1)).toEqual([
      ['demo'],
      '统一值',
      true,
    ])
  })

  /** 验证非混合状态下不展示混合徽标。 */
  it('不混合时没有「混合」徽标', () => {
    expect(mountRow(state()).find('[data-test="batch-mixed"]').exists()).toBe(
      false,
    )
  })

  /** 验证混合状态下展示徽标且文本控件值为空。 */
  it('混合时挂「混合」徽标，文本控件显示为空', () => {
    const wrapper = mountRow(state({ isMixed: true }))

    expect(wrapper.find('[data-test="batch-mixed"]').text()).toContain('混合')
    expect(
      wrapper.findComponent(ConfigFieldControl).props('value'),
    ).toBeUndefined()
  })

  /** 验证混合状态下布尔与枚举控件保留主选中值显示。 */
  it('混合的布尔与枚举控件摆不出「空」，仍显示主选中的值', () => {
    const boolRow = mountRow(
      state({ field: field({ type: 'boolean' }), value: true, isMixed: true }),
    )
    const enumRow = mountRow(
      state({
        field: field({
          type: 'enum',
          options: [
            { value: 'a', label: '甲' },
            { value: 'b', label: '乙' },
          ],
        }),
        value: 'b',
        isMixed: true,
      }),
    )

    expect(boolRow.findComponent(ConfigFieldControl).props('value')).toBe(true)
    expect(enumRow.findComponent(ConfigFieldControl).props('value')).toBe('b')
  })

  /** 验证字段帮助文案通过按需气泡展示而非直接平铺。 */
  it('字段的 help 收进按需气泡，不在表单里常驻铺开', () => {
    const wrapper = mountRow(
      state({ field: field({ type: 'string', help: '批量改会写到全体' }) }),
    )

    expect(wrapper.text()).not.toContain('批量改会写到全体')
    expect(wrapper.findComponent(DtHelpTip).props()).toMatchObject({
      label: '演示字段说明',
      text: '批量改会写到全体',
    })
  })
})
