/** @fileoverview OPC UA 节点属性展示文案与图标映射测试。 */
import { describe, expect, it } from 'vitest'
import { isIconName } from '@dt/ui'

import {
  classLabel,
  FALLBACK_NODE_ICON,
  NODE_ICON_NAMES,
  accessLabels,
  displayValue,
  iconOfClass,
  isWritable,
  valueRankLabel,
} from '@/pages/Tools/OpcuaServerDetail/scripts/nodeFacts'

/** 验证节点图标映射规则与图标注册完整性。 */
describe('节点图标', () => {
  /** 验证已登记的节点类别映射到对应图标。 */
  it.each([
    ['object', 'layout-grid'],
    ['variable', 'activity'],
    ['property', 'table'],
  ])('%s → %s', (nodeClass, icon) => {
    expect(iconOfClass(nodeClass)).toBe(icon)
  })

  /** 验证未登记及空节点类别回退到兜底图标。 */
  it('没登记的类别走兜底，而不是返回空名字', () => {
    expect(iconOfClass('reference-type')).toBe(FALLBACK_NODE_ICON)
    expect(iconOfClass('')).toBe(FALLBACK_NODE_ICON)
  })

  /** 验证全部节点图标名称均存在于图标注册表中。 */
  it('用到的图标名全都在注册表里', () => {
    for (const name of NODE_ICON_NAMES) {
      expect(isIconName(name), `${name} 没登记进图标注册表`).toBe(true)
    }
  })

  /** 验证兜底图标包含在图标名称清单内。 */
  it('兜底图标也在名单里，漏检不了', () => {
    expect(NODE_ICON_NAMES).toContain(FALLBACK_NODE_ICON)
  })
})

/** 验证访问级别掩码的文案翻译与可写判断。 */
describe('访问级别', () => {
  /** 验证不同访问掩码对应的可读文案列表。 */
  it.each([
    [1, ['可读']],
    [2, ['可写']],
    [3, ['可读', '可写']],
    [15, ['可读', '可写', '可读历史', '可写历史']],
  ])('掩码 %i 翻成 %j', (level, labels) => {
    expect(accessLabels(level)).toEqual(labels)
  })

  /** 验证访问掩码为 0 时显示为不可读写。 */
  it('⚠ 0 是合法取值，要说「不可读写」而不是留白', () => {
    expect(accessLabels(0)).toEqual(['不可读写'])
  })

  /** 验证不同访问掩码的可写判定结果。 */
  it.each([
    [0, false],
    [1, false],
    [2, true],
    [3, true],
  ])('掩码 %i 可写 = %s', (level, writable) => {
    expect(isWritable(level)).toBe(writable)
  })
})

/** 验证值维度编号的中文文案映射。 */
describe('值维度', () => {
  /** 验证规范值维度编号对应的说明文案。 */
  it.each([
    [-3, '标量或一维数组'],
    [-2, '任意维度'],
    [-1, '标量'],
    [0, '一维或更高'],
    [1, '一维数组'],
  ])('规范取值 %i 有名字', (rank, label) => {
    expect(valueRankLabel(rank)).toBe(label)
  })

  /** 验证规范外的高维数值按 N 维数组展示。 */
  it('规范之外的维数按 N 维数组说', () => {
    expect(valueRankLabel(3)).toBe('3 维数组')
  })
})

/** 验证节点值的展示格式化行为。 */
describe('值的展示', () => {
  /** 验证未获取值与空值的展示文本可区分。 */
  it('⚠ 还没取到（undefined）与取到了空（null）必须分得开', () => {
    expect(displayValue(undefined)).toBe('—')
    expect(displayValue(null)).toBe('null')
  })

  /** 验证字符串值原样展示且不附加引号。 */
  it('字符串原样出，不加引号', () => {
    expect(displayValue('12')).toBe('12')
  })

  /** 验证数值与布尔值直接转为文本。 */
  it.each([
    [0, '0'],
    [3.5, '3.5'],
    [false, 'false'],
  ])('%s 直接转字符串', (value, text) => {
    expect(displayValue(value)).toBe(text)
  })

  /** 验证数组与对象序列化为可读 JSON 文本。 */
  it('数组与结构体 JSON 化，不许落成 [object Object]', () => {
    expect(displayValue([1, 2])).toBe('[1,2]')
    expect(displayValue({ a: 1 })).toBe('{"a":1}')
  })
})

/** 验证节点类别名称的中文翻译与兜底返回。 */
describe('节点类别', () => {
  /** 验证常见节点类别翻译为中文且未知类别原样返回。 */
  it('翻成中文，认不出的原样给回', () => {
    expect(classLabel('object')).toBe('对象')
    expect(classLabel('variable')).toBe('变量')
    expect(classLabel('property')).toBe('属性')
    expect(classLabel('method')).toBe('方法')
    expect(classLabel('view')).toBe('view')
  })
})
