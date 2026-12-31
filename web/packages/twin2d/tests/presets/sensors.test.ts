/**
 * @fileoverview 校验预置传感器清单、药丸图元构成、视觉属性、无单位处理、槽位定义与归一化幂等性。
 */
import { describe, expect, it } from 'vitest'

import { TWIN_2D_DEFAULT_PLACEHOLDER } from '../../src/constants'
import { TWIN_2D_PRIM_KINDS } from '../../src/kinds'
import { normalizePrim } from '../../src/normalizePrims'
import { normalizeSlot } from '../../src/normalizeStyles'
import { TWIN_2D_PALETTE } from '../../src/presets/palette'
import {
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  TWIN_2D_SENSOR_PILLS,
  TWIN_2D_SENSOR_PLACEHOLDER,
  TWIN_2D_SENSOR_SLOTS,
  twin2dSensorIdPrefix,
  twin2dSensorPill,
  twin2dSensorSlot,
} from '../../src/presets/sensors'
import type { Twin2dSensorDef } from '../../src/presets/sensors'
import type { Twin2dBoxPrim, Twin2dPrim } from '../../src/typesPrim'

// 预置传感器的缩写、中文名、主色、单位与默认槽位基准表
const REFERENCE: readonly (readonly [
  string,
  string,
  string,
  string,
  string,
])[] = [
  ['TT', '温度', '#62ff8a', '℃', 'temperature_c'],
  ['FT', '流量', '#ff9b54', 'm³/h', 'flow_m3h'],
  ['PT', '压力', '#2fe9ff', 'kPa', 'pressure_kpa'],
  ['LT', '液位', '#7bd5ff', '%', 'level_pct'],
]

/**
 * 按标识获取预置传感器定义，缺失时抛出错误。
 * @param id 传感器缩写标识
 */
function defOf(id: string): Twin2dSensorDef {
  const found = TWIN_2D_SENSOR_DEFS.find((def) => def.id === id)
  if (found === undefined) throw new Error(`没有预置传感器 ${id}`)
  return found
}

/**
 * 按标识获取预置传感器药丸容器图元，缺失时抛出错误。
 * @param id 传感器缩写标识
 */
function pillOf(id: string): Twin2dBoxPrim {
  const prefix = twin2dSensorIdPrefix(defOf(id))
  const found = TWIN_2D_SENSOR_PILLS.find(
    (pill) => pill.id === `${prefix}-pill`,
  )
  if (found === undefined) throw new Error(`没有预置药丸 ${id}`)
  return found
}

/**
 * 递归收集图元树中的全部图元。
 * @param prims 待遍历的图元列表
 * @param seen 用于追加结果的数组
 */
function walk(prims: readonly Twin2dPrim[], seen: Twin2dPrim[]): Twin2dPrim[] {
  for (const prim of prims) {
    seen.push(prim)
    if (prim.kind === 'box') walk(prim.children, seen)
  }
  return seen
}

/** 验证预置传感器清单的条目、属性与图元标识唯一性。 */
describe('预置传感器的清单', () => {
  /** 验证预置传感器数量与标识顺序。 */
  it('刚好 4 种，缩写与文档序逐字同参考项目', () => {
    expect(TWIN_2D_SENSOR_DEFS.map((def) => def.id)).toEqual(
      REFERENCE.map(([id]) => id),
    )
  })

  /** 验证各类传感器的标签、颜色、单位与默认槽位键名。 */
  it.each(REFERENCE)(
    '%s 的中文名 / 主色 / 单位 / 默认槽位逐值',
    (id, label, color, unit, slotKey) => {
      const def = defOf(id)
      expect(def.label).toBe(label)
      expect(TWIN_2D_PALETTE[def.paletteKey]).toBe(color)
      expect(def.unit).toBe(unit)
      expect(def.slotKey).toBe(slotKey)
    },
  )

  /** 验证温度传感器主色复用系列色板而非温度语义色。 */
  it('主色是系列色板的复用，不是温度语义色', () => {
    expect(TWIN_2D_PALETTE[defOf('TT').paletteKey]).not.toBe(
      TWIN_2D_PALETTE.tempHot,
    )
    expect(TWIN_2D_PALETTE[defOf('TT').paletteKey]).toBe(
      TWIN_2D_PALETTE.wasteHeat,
    )
  })

  /** 验证四枚传感器药丸及其子图元标识互不重复。 */
  it('四枚药丸的图元 id 两两不重名，同一个节点上能一起挂', () => {
    const ids = walk(TWIN_2D_SENSOR_PILLS, []).map((prim) => prim.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(16)
  })
})

/** 验证传感器药丸仅由容器与文本图元组合而成。 */
describe('药丸只是 box + txt 的组合', () => {
  /** 验证药丸图元树仅使用 box 与 txt 两类图元。 */
  it('一个 box 套三个 txt，一个第五种 kind 都没有用到', () => {
    const kinds = new Set(walk(TWIN_2D_SENSOR_PILLS, []).map((p) => p.kind))
    expect([...kinds].sort()).toEqual(['box', 'txt'])
    for (const kind of kinds) {
      expect(TWIN_2D_PRIM_KINDS).toContain(kind)
    }
  })

  /** 验证每枚药丸均包含三个文本子图元。 */
  it('每一枚都是 1 个 box + 3 个 txt', () => {
    for (const pill of TWIN_2D_SENSOR_PILLS) {
      expect(pill.kind).toBe('box')
      expect(pill.children).toHaveLength(3)
      expect(pill.children.map((child) => child.kind)).toEqual([
        'txt',
        'txt',
        'txt',
      ])
    }
  })

  /** 验证药丸及其子图元均不接收指针事件。 */
  it('整枚都不吃指针事件（子片上放开一格就把命中判定打回来）', () => {
    for (const prim of walk(TWIN_2D_SENSOR_PILLS, [])) {
      expect(prim.pointerEvents).toBe('none')
    }
  })
})

/** 验证单枚传感器药丸的定位、外观与子文本属性。 */
describe('一枚药丸的取值', () => {
  const pill = pillOf('TT')
  const color = TWIN_2D_PALETTE.wasteHeat

  /** 验证药丸默认锚定在节点上边中点。 */
  it('落点缺省是上边中点外侧', () => {
    expect(pill.at).toEqual(TWIN_2D_SENSOR_DEFAULT_AT)
    expect(pill.at).toEqual({ kind: 'anchor', anchor: 't', dx: 0, dy: 0 })
  })

  /** 验证药丸容器的圆角、描边与外发光阴影。 */
  it('药丸底：pill 圆角、1px 主色描边、6px 主色外发光', () => {
    expect(pill.radius).toBe('pill')
    expect(pill.border.width).toBe(1)
    expect(pill.border.color).toBe(color)
    expect(pill.shadows).toEqual([
      {
        id: 'pill-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 6,
        spread: 0,
        color: `color-mix(in srgb, ${color} 55%, transparent)`,
      },
    ])
  })

  /** 验证药丸容器的填充色配置。 */
  it('底色照抄参考项目那条只活在兜底位的 var 链', () => {
    expect(pill.fills).toEqual([
      {
        kind: 'solid',
        id: 'pill-fill',
        color: 'var(--t2-fill-a, var(--surface-panel))',
        opacity: 1,
      },
    ])
  })

  /** 验证药丸内部三片文本的排列方向、间距与内边距。 */
  it('三片按基线排一行，间隙与内边距是 16px 基准下的 em 折算值', () => {
    expect(pill.layout).toEqual({
      flow: 'row',
      gap: 4.48,
      align: 'baseline',
      justify: 'start',
      wrap: false,
      pad: [1.92, 8, 1.92, 8],
    })
  })

  /** 验证缩写文本图元的数据来源与字体配置。 */
  it('缩写片：字面量、700、0.04em 字距', () => {
    const tag = pill.children[0]
    expect(tag?.kind === 'txt' ? tag.src : null).toEqual({
      kind: 'lit',
      text: 'TT',
    })
    expect(tag?.kind === 'txt' ? tag.font : null).toEqual({
      family: 'var(--font-display)',
      size: 16,
      weight: 700,
      letterSpacing: 0.64,
      color,
    })
  })

  /** 验证读数文本图元的槽位绑定、字体与文字发光。 */
  it('读数片：接槽位、等宽数字字族、0 0 5px 的同色字晕', () => {
    const value = pill.children[1]
    expect(value?.kind === 'txt' ? value.src : null).toEqual({
      kind: 'slot',
      slot: 'temperature_c',
    })
    expect(value?.kind === 'txt' ? value.font.family : '').toBe(
      'var(--font-digit)',
    )
    expect(value?.kind === 'txt' ? value.shadows : []).toEqual([
      {
        id: 'reading-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 5,
        spread: 0,
        color: 'currentColor',
      },
    ])
  })

  /** 验证单位文本图元的内容、字号、透明度与可见性。 */
  it('单位片：0.78em、透明度 .82、写的是本种的单位', () => {
    const unit = pill.children[2]
    expect(unit?.kind === 'txt' ? unit.src : null).toEqual({
      kind: 'lit',
      text: '℃',
    })
    expect(unit?.kind === 'txt' ? unit.font.size : 0).toBe(12.48)
    expect(unit?.opacity).toBe(0.82)
    expect(unit?.hidden).toBe(false)
  })

  /** 验证三片子文本均显式设置当前传感器主色。 */
  it('三片都跟着本种主色走，不靠继承', () => {
    for (const child of pill.children) {
      expect(child.kind === 'txt' ? child.font.color : '').toBe(color)
    }
  })
})

/** 验证无单位传感器药丸的单位片隐藏与自定义定位能力。 */
describe('没有单位的那一种', () => {
  const def: Twin2dSensorDef = {
    id: 'XX',
    label: '无单位',
    paletteKey: 'solar',
    unit: '',
    slotKey: 'raw',
  }

  /** 验证无单位传感器会隐藏单位文本子图元。 */
  it('单位片整片不渲染，而不是渲染成一个空 span', () => {
    const pill = twin2dSensorPill(def, TWIN_2D_SENSOR_DEFAULT_AT, 'sensor-xx')
    expect(pill.children[2]?.hidden).toBe(true)
    expect(pill.children).toHaveLength(3)
  })

  /** 验证生成药丸时可指定周长参数定位。 */
  it('落点可以换成周长参数，药丸本体不变', () => {
    const at = { kind: 'perim', t: 0.25, gap: 0, dx: 0, dy: 0 } as const
    const pill = twin2dSensorPill(def, at, 'sensor-xx')
    expect(pill.at).toEqual(at)
  })
})

/** 验证预置传感器槽位清单与默认字段配置。 */
describe('药丸的读数槽位', () => {
  /** 验证预置槽位数量与键名顺序同传感器定义一致。 */
  it('4 条，与药丸同序同 key', () => {
    expect(TWIN_2D_SENSOR_SLOTS.map((slot) => slot.key)).toEqual(
      TWIN_2D_SENSOR_DEFS.map((def) => def.slotKey),
    )
  })

  /** 验证传感器槽位默认占位符为双连字符。 */
  it('占位符是两个 ASCII 连字符，与节点侧的 em dash 有意不同', () => {
    expect(TWIN_2D_SENSOR_PLACEHOLDER).toBe('--')
    expect(TWIN_2D_SENSOR_PLACEHOLDER).not.toBe(TWIN_2D_DEFAULT_PLACEHOLDER)
    for (const slot of TWIN_2D_SENSOR_SLOTS) {
      expect(slot.placeholder).toBe('--')
    }
  })

  /** 验证温度传感器槽位的完整字段取值。 */
  it('TT 那一条逐值', () => {
    expect(twin2dSensorSlot(defOf('TT'))).toEqual({
      key: 'temperature_c',
      label: '温度',
      kind: 'live',
      dataType: 'number',
      unit: '℃',
      precision: null,
      format: 'auto',
      enumMap: {},
      placeholder: '--',
      primary: false,
      expr: null,
    })
  })
})

/** 验证预置传感器药丸与槽位经归一化处理后保持不变。 */
describe('预置药丸与槽位过一遍归一化恒等', () => {
  /** 验证单个预置传感器药丸归一化后保持不变。 */
  it.each(TWIN_2D_SENSOR_PILLS.map((pill) => [pill.id, pill] as const))(
    '%s',
    (_id, pill) => {
      expect(normalizePrim(pill, 0)).toEqual(pill)
    },
  )

  /** 验证单个预置传感器槽位归一化后保持不变。 */
  it.each(TWIN_2D_SENSOR_SLOTS.map((slot) => [slot.key, slot] as const))(
    '%s',
    (_key, slot) => {
      expect(normalizeSlot(slot)).toEqual(slot)
    },
  )
})
