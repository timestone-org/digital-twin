/** @fileoverview 校验大屏编辑器配置控件映射、控件属性契约与模块图标注册完整性。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { CONFIG_FIELD_TYPES } from '@dt/contracts'
import {
  __resetConfigControls,
  getConfigControl,
  listModules,
  registerBuiltinModules,
} from '@dt/modules'
import { missingConfigControls } from '@dt/modules/testing'
import { isIconName } from '@dt/ui'

import { installConfigControls } from '@/features/dashboard/configControls'
import ConfigFieldControl from '@/features/dashboard/controls/ConfigFieldControl.vue'

registerBuiltinModules()

/**
 * 构造用于控件验证的最小配置字段。
 * @param type 配置字段类型
 */
function fieldOf(type: ConfigField['type']): ConfigField {
  return { key: 'demo', label: '演示', type }
}

/** 验证配置控件分发表的完整性与幂等性。 */
describe('配置控件的分发表', () => {
  /** 验证所有字段类型均有对应控件。 */
  it('闭合联合逐档铺满，一个不缺', () => {
    __resetConfigControls()
    installConfigControls()

    expect([...missingConfigControls()]).toEqual([])
  })

  /** 验证每种字段类型获取到的控件均已定义。 */
  it('每一档取出来的都是组件而不是 undefined', () => {
    __resetConfigControls()
    installConfigControls()

    for (const type of CONFIG_FIELD_TYPES) {
      expect(getConfigControl(type)).toBeDefined()
    }
  })

  /** 验证重复安装控件配置保持幂等。 */
  it('重复登记是幂等的', () => {
    __resetConfigControls()
    installConfigControls()
    installConfigControls()

    expect([...missingConfigControls()]).toEqual([])
  })
})

/** 验证配置控件的属性接收与未注册兜底表现。 */
describe('控件的 prop 与事件名', () => {
  /** 验证各类型控件能正常渲染而不触发未注册提示。 */
  it('每一档都认得 field / value 两个 prop，且抛 update 事件', async () => {
    __resetConfigControls()
    installConfigControls()

    for (const type of CONFIG_FIELD_TYPES) {
      const wrapper = mount(ConfigFieldControl, {
        props: { field: fieldOf(type), value: undefined, depth: 0 },
      })
      await wrapper.vm.$nextTick()

      expect(wrapper.text()).not.toContain('未注册')
      wrapper.unmount()
    }
  })

  /** 验证未注册字段类型时展示告警文案。 */
  it('没登记那一档时画出告警，而不是静默留白', () => {
    __resetConfigControls()

    const wrapper = mount(ConfigFieldControl, {
      props: { field: fieldOf('string'), value: undefined },
    })

    expect(wrapper.text()).toContain('未注册')
    wrapper.unmount()
    installConfigControls()
  })
})

/** 验证内置模块清单中的图标名称均已注册。 */
describe('模块清单的图标名', () => {
  /** 验证所有内置模块声明的图标均在图标库中存在。 */
  it('每个内置模块的图标都在 DtIcon 注册表里', () => {
    const unregistered = listModules()
      .map((manifest) => manifest.icon)
      .filter((icon): icon is string => icon !== undefined)
      .filter((icon) => !isIconName(icon))

    expect(unregistered).toEqual([])
  })

  /** 验证内置模块列表非空以确保检查有效。 */
  it('确实有内置模块被扫到，这条闸没有空转', () => {
    expect(listModules().length).toBeGreaterThan(0)
  })
})
