/**
 * @fileoverview 测试 2D 孪生绑定槽常量、字段键构造及归一化上限与默认值一致性。
 */
import type { BindingSpec } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_CONFIG_VERSION,
  TWIN_2D_DEFAULT_CANVAS_HEIGHT,
  TWIN_2D_DEFAULT_CANVAS_WIDTH,
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_DEFAULT_FLOW_SPEED,
  TWIN_2D_DEFAULT_GRID,
  TWIN_2D_DEFAULT_PLACEHOLDER,
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_EDGE_ROW_SLOTS,
  TWIN_2D_MAX_CANVAS_SIZE,
  TWIN_2D_MAX_EXPR_DEPTH,
  TWIN_2D_MAX_FIT_PADDING,
  TWIN_2D_MAX_FLOW_SPEED,
  TWIN_2D_MAX_GRID,
  TWIN_2D_MAX_PRIM_DEPTH,
  TWIN_2D_MAX_TAG_LENGTH,
  TWIN_2D_MIN_CANVAS_SIZE,
  TWIN_2D_MIN_FIT_PADDING,
  TWIN_2D_MIN_FLOW_SPEED,
  TWIN_2D_MIN_GRID,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_NODE_ROW_SLOTS,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_2D_STATUS_ROW_SLOTS,
  TWIN_2D_VIEW_BINDINGS,
  arrayRowFieldKey,
  edgeRowFieldKey,
  nodeRowFieldKey,
  statusRowFieldKey,
} from '../src/constants'

/**
 * 按键名查找模块绑定槽位定义。
 * @param key 绑定槽键
 */
function specOf(key: string): BindingSpec {
  const found = TWIN_2D_VIEW_BINDINGS.find((spec) => spec.key === key)
  if (found === undefined) throw new Error(`模块清单里没有绑定槽 ${key}`)
  return found
}

/**
 * 提取绑定槽声明的行内子槽键名列表。
 * @param spec 绑定槽位定义
 */
function fieldKeysOf(spec: BindingSpec): string[] {
  return (spec.arrayFields ?? []).map((field) => field.key)
}

/** 验证文档配置键、版本号与绑定槽键字面量。 */
describe('文档身份', () => {
  /** 验证配置键与配置版本默认值。 */
  it('配置键与版本是写死的字面量', () => {
    expect(TWIN_2D_CONFIG_KEY).toBe('twin2d')
    expect(TWIN_2D_CONFIG_VERSION).toBe(1)
  })

  /** 验证三个绑定槽键常量值。 */
  it('三个槽键各是自己的字面量', () => {
    expect(TWIN_2D_NODE_BINDING_KEY).toBe('nodeValues')
    expect(TWIN_2D_STATUS_BINDING_KEY).toBe('nodeStatus')
    expect(TWIN_2D_EDGE_BINDING_KEY).toBe('edgeValues')
  })
})

/** 验证视图绑定槽清单的完整性与契约属性。 */
describe('绑定槽清单', () => {
  /** 验证绑定清单键名与槽键常量一致。 */
  it('清单里的槽与槽键常量逐字一致', () => {
    expect(TWIN_2D_VIEW_BINDINGS.map((spec) => spec.key)).toEqual([
      TWIN_2D_NODE_BINDING_KEY,
      TWIN_2D_STATUS_BINDING_KEY,
      TWIN_2D_EDGE_BINDING_KEY,
    ])
  })

  /** 验证三个绑定槽均为钉实体的数组槽并包含子槽。 */
  it('三个槽都是数组槽且都钉实体、都声明了行内子槽', () => {
    for (const spec of TWIN_2D_VIEW_BINDINGS) {
      expect(spec.isArray).toBe(true)
      expect(spec.isEntityPinned).toBe(true)
      expect(fieldKeysOf(spec).length).toBeGreaterThan(0)
    }
  })

  /** 验证各槽位行内子槽清单与常量一致。 */
  it('清单声明的行内子槽与子槽常量逐字一致', () => {
    expect(fieldKeysOf(specOf(TWIN_2D_NODE_BINDING_KEY))).toEqual([
      ...TWIN_2D_NODE_ROW_SLOTS,
    ])
    expect(fieldKeysOf(specOf(TWIN_2D_STATUS_BINDING_KEY))).toEqual([
      ...TWIN_2D_STATUS_ROW_SLOTS,
    ])
    expect(fieldKeysOf(specOf(TWIN_2D_EDGE_BINDING_KEY))).toEqual([
      ...TWIN_2D_EDGE_ROW_SLOTS,
    ])
  })

  /** 验证节点状态子槽未声明 enumMap。 */
  it('节点状态的子槽刻意不声明 enumMap', () => {
    const [field] = specOf(TWIN_2D_STATUS_BINDING_KEY).arrayFields ?? []
    expect(field?.enumMap).toBeUndefined()
  })

  /** 验证三个绑定槽的数据类型均为 number。 */
  it('三个槽的 dataType 都是数值', () => {
    expect(specOf(TWIN_2D_NODE_BINDING_KEY).dataType).toBe('number')
    expect(specOf(TWIN_2D_STATUS_BINDING_KEY).dataType).toBe('number')
    expect(specOf(TWIN_2D_EDGE_BINDING_KEY).dataType).toBe('number')
  })

  /** 验证节点状态子槽的数据类型为 number。 */
  it('节点状态的子槽也是数值', () => {
    const [field] = specOf(TWIN_2D_STATUS_BINDING_KEY).arrayFields ?? []
    expect(field?.dataType).toBe('number')
  })

  /** 验证所有绑定槽均为可选绑定。 */
  it('一个槽都不是必绑', () => {
    for (const spec of TWIN_2D_VIEW_BINDINGS) {
      expect(spec.isRequired).toBeUndefined()
    }
  })
})

/** 验证数组行 fieldKey 构造函数输出格式。 */
describe('数组行 fieldKey', () => {
  /** 验证通用行字段键格式为槽键、下标与子槽组合。 */
  it('形状是 槽键[下标].子槽', () => {
    expect(arrayRowFieldKey('rows', 0, 'value')).toBe('rows[0].value')
  })

  /** 验证节点、状态和连线行键构造格式一致。 */
  it('三类的构造函数走同一套形状', () => {
    expect(nodeRowFieldKey(4)).toBe('nodeValues[4].value')
    expect(statusRowFieldKey(2)).toBe('nodeStatus[2].status')
    expect(edgeRowFieldKey(0, 'active')).toBe('edgeValues[0].active')
    expect(edgeRowFieldKey(1, 'direction')).toBe('edgeValues[1].direction')
    expect(edgeRowFieldKey(3, 'value')).toBe('edgeValues[3].value')
  })

  /** 验证构造出的行键前缀与对应槽键常量匹配。 */
  it('构造出的 fieldKey 前缀就是清单里的槽键', () => {
    expect(nodeRowFieldKey(0).startsWith(TWIN_2D_NODE_BINDING_KEY)).toBe(true)
    expect(statusRowFieldKey(0).startsWith(TWIN_2D_STATUS_BINDING_KEY)).toBe(
      true,
    )
    expect(
      edgeRowFieldKey(0, 'value').startsWith(TWIN_2D_EDGE_BINDING_KEY),
    ).toBe(true)
  })
})

/** 验证配置上限与默认值区间约束。 */
describe('上限与缺省', () => {
  /** 验证图元与表达式递归深度上限常量。 */
  it('两条递归深度是文档里的 6 与 3', () => {
    expect(TWIN_2D_MAX_PRIM_DEPTH).toBe(6)
    expect(TWIN_2D_MAX_EXPR_DEPTH).toBe(3)
  })

  /** 验证画布尺寸下限与网格尺寸范围常量。 */
  it('画布下限 200、网格 2..200', () => {
    expect(TWIN_2D_MIN_CANVAS_SIZE).toBe(200)
    expect(TWIN_2D_MIN_GRID).toBe(2)
    expect(TWIN_2D_MAX_GRID).toBe(200)
  })

  /** 验证所有默认值均处于对应最小与最大边界内。 */
  it('每个缺省都落在自己的区间内', () => {
    expect(TWIN_2D_DEFAULT_CANVAS_WIDTH).toBeGreaterThanOrEqual(
      TWIN_2D_MIN_CANVAS_SIZE,
    )
    expect(TWIN_2D_DEFAULT_CANVAS_HEIGHT).toBeGreaterThanOrEqual(
      TWIN_2D_MIN_CANVAS_SIZE,
    )
    expect(TWIN_2D_DEFAULT_CANVAS_WIDTH).toBeLessThanOrEqual(
      TWIN_2D_MAX_CANVAS_SIZE,
    )
    expect(TWIN_2D_DEFAULT_CANVAS_HEIGHT).toBeLessThanOrEqual(
      TWIN_2D_MAX_CANVAS_SIZE,
    )
    expect(TWIN_2D_DEFAULT_GRID).toBeGreaterThanOrEqual(TWIN_2D_MIN_GRID)
    expect(TWIN_2D_DEFAULT_GRID).toBeLessThanOrEqual(TWIN_2D_MAX_GRID)
    expect(TWIN_2D_DEFAULT_FIT_PADDING).toBeGreaterThanOrEqual(
      TWIN_2D_MIN_FIT_PADDING,
    )
    expect(TWIN_2D_DEFAULT_FIT_PADDING).toBeLessThanOrEqual(
      TWIN_2D_MAX_FIT_PADDING,
    )
    expect(TWIN_2D_DEFAULT_FLOW_SPEED).toBeGreaterThanOrEqual(
      TWIN_2D_MIN_FLOW_SPEED,
    )
    expect(TWIN_2D_DEFAULT_FLOW_SPEED).toBeLessThanOrEqual(
      TWIN_2D_MAX_FLOW_SPEED,
    )
  })

  /** 验证默认占位符与标签最大长度常量。 */
  it('占位符是 em dash，标签长度上限是正数', () => {
    expect(TWIN_2D_DEFAULT_PLACEHOLDER).toBe('—')
    expect(TWIN_2D_MAX_TAG_LENGTH).toBeGreaterThan(0)
  })
})
