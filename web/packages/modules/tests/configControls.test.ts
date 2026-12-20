/**
 * @fileoverview 验证配置控件分发表的登记、查询、覆盖、排序、缺口列举与复位行为。
 */
import { CONFIG_FIELD_TYPES } from '@dt/contracts'
import { afterEach, describe, expect, it } from 'vitest'

import {
  __resetConfigControls,
  getConfigControl,
  listConfigControls,
  missingConfigControls,
  registerConfigControl,
} from '../src/configControls'

const STRING_CONTROL = { template: '<input />' } // 示例字符串控件组件
const NUMBER_CONTROL = { template: '<input type="number" />' } // 示例数值控件组件

afterEach(() => {
  __resetConfigControls()
})

/** 配置控件分发表契约。 */
describe('控件分发表', () => {
  /** 验证登记后可按字段类型取回同一控件组件。 */
  it('登记后按字段类型取回同一个组件', () => {
    registerConfigControl('string', STRING_CONTROL)

    expect(getConfigControl('string')).toBe(STRING_CONTROL)
  })

  /** 验证查询未登记字段类型时返回 undefined。 */
  it('没登记的档取回 undefined', () => {
    expect(getConfigControl('color')).toBeUndefined()
  })

  /** 验证同一字段类型重复登记时以后登记者为准。 */
  it('同一档后登记者生效', () => {
    registerConfigControl('string', STRING_CONTROL)
    registerConfigControl('string', NUMBER_CONTROL)

    expect(getConfigControl('string')).toBe(NUMBER_CONTROL)
  })

  /** 验证已登记字段类型列表保持登记先后顺序。 */
  it('已登记档位的顺序就是登记先后', () => {
    registerConfigControl('number', NUMBER_CONTROL)
    registerConfigControl('string', STRING_CONTROL)

    expect(listConfigControls()).toEqual(['number', 'string'])
  })

  /** 验证缺口列表正确反映尚未登记的字段类型。 */
  it('未登记档位逐一列得出来', () => {
    registerConfigControl('string', STRING_CONTROL)

    expect(missingConfigControls()).not.toContain('string')
    expect(missingConfigControls()).toContain('color')
  })

  /** 验证全部字段类型均已登记时缺口列表为空。 */
  it('闭合联合里每一档都登记后，缺口列表是空的', () => {
    for (const type of CONFIG_FIELD_TYPES) {
      registerConfigControl(type, STRING_CONTROL)
    }

    expect(missingConfigControls()).toEqual([])
  })

  /** 验证复位后分发表不包含任何已登记控件。 */
  it('复位后分发表是空的', () => {
    registerConfigControl('string', STRING_CONTROL)

    __resetConfigControls()

    expect(listConfigControls()).toEqual([])
  })
})
