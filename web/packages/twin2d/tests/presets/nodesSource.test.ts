/**
 * @fileoverview 校验四个能源源预置样式的基础属性、图元结构、端口、槽位、派生表达式与变体行为，并验证共享结构与归一化幂等性。
 */
import { describe, expect, it } from 'vitest'

import { evalExpr } from '../../src/expr'
import { formatSlotValue } from '../../src/format'
import { normalizeNodeStyle } from '../../src/normalizeStyles'
import {
  TWIN_2D_SOURCE_STYLES,
  TWIN_2D_SOURCE_STYLE_IDS,
} from '../../src/presets/nodesSource'
import { TWIN_2D_PALETTE } from '../../src/presets/palette'
import { applyVariants, evalCondition } from '../../src/variants'
import type {
  Twin2dNodeStyle,
  Twin2dSlot,
  Twin2dVariant,
} from '../../src/types'
import type {
  Twin2dBoxPrim,
  Twin2dExpr,
  Twin2dIcoPrim,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../../src/typesPrim'
import type { Twin2dVariantCtx } from '../../src/variants'

const ACCENT = 'var(--t2-accent)' // 节点强调色 CSS 变量

/**
 * 构造基于节点强调色的透明混色字符串。
 * @param percent 强调色占比百分比
 */
function mix(percent: number): string {
  return `color-mix(in srgb, ${ACCENT} ${percent}%, transparent)`
}

/**
 * 在图元树中按标识递归查找图元。
 * @param prims 待遍历的图元列表
 * @param id 目标图元标识
 */
function walk(prims: readonly Twin2dPrim[], id: string): Twin2dPrim | null {
  for (const prim of prims) {
    if (prim.id === id) return prim
    if (prim.kind === 'box') {
      const hit = walk(prim.children, id)
      if (hit !== null) return hit
    }
  }
  return null
}

/**
 * 将图元树按深度优先顺序展平为一维数组。
 * @param prims 待展平的图元列表
 */
function flatten(prims: readonly Twin2dPrim[]): Twin2dPrim[] {
  const out: Twin2dPrim[] = []
  for (const prim of prims) {
    out.push(prim)
    if (prim.kind === 'box') out.push(...flatten(prim.children))
  }
  return out
}

/**
 * 按标识获取样式中的图元，缺失时抛出错误。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function primOf(style: Twin2dNodeStyle, id: string): Twin2dPrim {
  const hit = walk(style.prims, id)
  if (hit === null) throw new Error(`预置样式 ${style.id} 里没有图元 ${id}`)
  return hit
}

/**
 * 按标识获取样式中的容器图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function boxOf(style: Twin2dNodeStyle, id: string): Twin2dBoxPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'box') throw new Error(`${id} 不是 box`)
  return prim
}

/**
 * 按标识获取样式中的文本图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function txtOf(style: Twin2dNodeStyle, id: string): Twin2dTxtPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'txt') throw new Error(`${id} 不是 txt`)
  return prim
}

/**
 * 按标识获取样式中的图标图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function icoOf(style: Twin2dNodeStyle, id: string): Twin2dIcoPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'ico') throw new Error(`${id} 不是 ico`)
  return prim
}

/**
 * 按标识获取样式中的矢量图元。
 * @param style 目标节点样式
 * @param id 图元标识
 */
function vecOf(style: Twin2dNodeStyle, id: string): Twin2dVecPrim {
  const prim = primOf(style, id)
  if (prim.kind !== 'vec') throw new Error(`${id} 不是 vec`)
  return prim
}

/**
 * 在空格式表下求值派生表达式。
 * @param expr 待求值的表达式
 * @param values 槽位取值映射
 */
function evalOf(
  expr: Twin2dExpr,
  values: ReadonlyMap<string, unknown>,
): number | string | null {
  return evalExpr(expr, values, new Map())
}

/**
 * 按键名获取样式中的槽位定义，缺失时抛出错误。
 * @param style 目标节点样式
 * @param key 槽位键名
 */
function slotOf(style: Twin2dNodeStyle, key: string): Twin2dSlot {
  const slot = style.slots.find((one) => one.key === key)
  if (slot === undefined) throw new Error(`样式 ${style.id} 没有槽位 ${key}`)
  return slot
}

/**
 * 按标识获取能源源预置样式，缺失时抛出错误。
 * @param id 预置样式标识
 */
function styleOf(id: string): Twin2dNodeStyle {
  const hit = TWIN_2D_SOURCE_STYLES.find((style) => style.id === id)
  if (hit === undefined) throw new Error(`没有预置样式 ${id}`)
  return hit
}

/**
 * 按标识获取样式中的变体定义，缺失时抛出错误。
 * @param style 目标节点样式
 * @param id 变体标识
 */
function variantOf(style: Twin2dNodeStyle, id: string): Twin2dVariant {
  const hit = style.variants.find((variant) => variant.id === id)
  if (hit === undefined) throw new Error(`${style.id} 没有变体 ${id}`)
  return hit
}

/**
 * 按图元标识获取变体补丁，缺失时抛出错误。
 * @param variant 目标变体
 * @param primId 图元标识
 */
function patchOf(variant: Twin2dVariant, primId: string): Twin2dPrimPatch {
  const patch = variant.patch[primId]
  if (patch === undefined) {
    throw new Error(`变体 ${variant.id} 没有补丁 ${primId}`)
  }
  return patch
}

/**
 * 获取补丁中的描边颜色，未修改描边时抛出错误。
 * @param patch 图元补丁
 */
function borderColorOf(patch: Twin2dPrimPatch): string {
  const border = patch.border
  if (border === undefined) throw new Error('这条补丁没有换描边')
  return border.color
}

/**
 * 构造用于条件求值的变体上下文。
 * @param over 需要覆盖的上下文字段
 */
function ctxOf(over: Partial<Twin2dVariantCtx>): Twin2dVariantCtx {
  return {
    states: new Set(),
    status: 'online',
    tags: new Map<string, string>(),
    slots: new Map<string, unknown>(),
    fields: new Map(),
    ...over,
  }
}

/**
 * 收集样式图元树中引用的全部槽位键名。
 * @param style 目标节点样式
 */
function slotRefsOf(style: Twin2dNodeStyle): string[] {
  const keys: string[] = []
  for (const prim of flatten(style.prims)) {
    if (prim.kind === 'txt' && prim.src.kind === 'slot')
      keys.push(prim.src.slot)
    const when = prim.when
    if (when !== null && when.kind === 'has') keys.push(...when.slots)
  }
  return keys
}

// 四个能源源预置样式标识列表
const SOURCE_IDS = [
  'waste-heat-source',
  'steam-source',
  'air-source',
  'solar-source',
]

// 全树图元按深度优先顺序排列的标识清单
const PRIM_IDS = [
  'frame',
  'icon',
  'glyph',
  'body',
  'label-natural',
  'readings',
  'energy-main',
  'energy-label',
  'output-value',
  'energy-unit',
  'energy-pct',
  'efficiency-value',
  'energy-tip',
  'tip-arrow',
  'tip-title',
  'tip-rows',
  'tip-row-input',
  'tip-input-label',
  'tip-input-value',
  'tip-row-output',
  'tip-output-label',
  'tip-output-value',
  'tip-row-efficiency',
  'tip-efficiency-label',
  'tip-efficiency-value',
  'status-dot',
  'badge',
  'badge-text',
  'label-outer',
]

/** 验证四个能源源预置样式的取值、结构与变体契约。 */
describe('四个能源源预置样式', () => {
  /** 验证四个能源源样式的标识、名称、分类、默认状态与尺寸。 */
  it('id / 名字 / 分类 / 缺省状态 / 尺寸逐值与参考项目的 builtinLibrary 对齐', () => {
    expect([...TWIN_2D_SOURCE_STYLE_IDS]).toEqual(SOURCE_IDS)
    expect(TWIN_2D_SOURCE_STYLES.map((style) => style.id)).toEqual(SOURCE_IDS)
    expect(TWIN_2D_SOURCE_STYLES.map((style) => style.name)).toEqual([
      '余热回收',
      '蒸汽锅炉',
      '空气能',
      '太阳能',
    ])
    for (const style of TWIN_2D_SOURCE_STYLES) {
      expect(style.category).toBe('source')
      expect(style.defaultStatus).toBe('online')
      expect(style.size).toEqual({ w: 224, h: 124 })
    }
  })

  /** 验证四个能源源样式各自使用不同的强调色。 */
  it('强调色四档：余热绿 / 蒸汽红 / 空气能橙 / 太阳青，两两不同', () => {
    expect(styleOf('waste-heat-source').accent).toBe(TWIN_2D_PALETTE.wasteHeat)
    expect(styleOf('steam-source').accent).toBe(TWIN_2D_PALETTE.steam)
    expect(styleOf('air-source').accent).toBe(TWIN_2D_PALETTE.airEnergy)
    expect(styleOf('solar-source').accent).toBe(TWIN_2D_PALETTE.solar)
    expect(TWIN_2D_SOURCE_STYLES.map((style) => style.accent)).toEqual([
      '#62ff8a',
      '#ff5c7a',
      '#ff9b54',
      '#2fe9ff',
    ])
  })

  /** 验证四个能源源样式对应的图标资源标识。 */
  it('四枚 sprite 逐值，与参考项目的 SOURCE_CLASS_ICON 同名', () => {
    expect(
      TWIN_2D_SOURCE_STYLES.map((style) => icoOf(style, 'glyph').src),
    ).toEqual([
      { kind: 'sprite', id: 'ico-src-waste-heat' },
      { kind: 'sprite', id: 'ico-src-steam' },
      { kind: 'sprite', id: 'ico-src-air-source' },
      { kind: 'sprite', id: 'ico-src-solar' },
    ])
  })

  for (const id of SOURCE_IDS) {
    /** 验证单个能源源样式的图元、槽位引用、变体补丁与端口唯一性。 */
    it(`${id} 结构完整：29 枚图元、id 全树唯一、槽引用与补丁寻址都不悬空`, () => {
      const style = styleOf(id)
      const prims = flatten(style.prims)
      expect(prims.map((prim) => prim.id)).toEqual(PRIM_IDS)
      expect(new Set(prims.map((prim) => prim.id)).size).toBe(29)
      expect(style.prims.map((prim) => prim.id)).toEqual([
        'frame',
        'energy-tip',
        'status-dot',
        'badge',
        'label-outer',
      ])

      const slotKeys = new Set(style.slots.map((slot) => slot.key))
      expect(new Set(style.slots.map((slot) => slot.key)).size).toBe(
        style.slots.length,
      )
      for (const key of slotRefsOf(style)) expect(slotKeys.has(key)).toBe(true)
      for (const slot of style.slots) {
        if (slot.expr === null) continue
        for (const ref of JSON.stringify(slot.expr).matchAll(
          /"slot":"(\w+)"/g,
        )) {
          expect(slotKeys.has(ref[1] ?? '')).toBe(true)
        }
      }

      const primIds = new Set(prims.map((prim) => prim.id))
      for (const variant of style.variants) {
        for (const target of Object.keys(variant.patch)) {
          expect(primIds.has(target)).toBe(true)
        }
      }

      const portIds = style.ports.map((port) => port.id)
      expect(new Set(portIds).size).toBe(portIds.length)
    })
  }

  /** 验证外框容器的定位、描边、圆角、布局、背景、阴影与过渡配置。 */
  it('外框逐值：1.5px 强调色描边、8 圆角、6/10 内边距、8 间距、150° 渐变与两条发光', () => {
    const frame = boxOf(styleOf('waste-heat-source'), 'frame')
    expect(frame.at).toEqual({ kind: 'fill', inset: [0, 0, 0, 0] })
    expect(frame.border).toEqual({
      width: 1.5,
      style: 'solid',
      color: ACCENT,
      sides: { top: true, right: true, bottom: true, left: true },
    })
    expect(frame.radius).toBe(8)
    expect(frame.layout.flow).toBe('row')
    expect(frame.layout.gap).toBe(8)
    expect(frame.layout.align).toBe('center')
    expect(frame.layout.pad).toEqual([6, 10, 6, 10])
    expect(frame.cursor).toBe('help')
    expect(frame.fills).toHaveLength(1)
    expect(frame.fills[0]).toMatchObject({ kind: 'linear', angle: 150 })
    expect(frame.shadows.map((shadow) => [shadow.inset, shadow.blur])).toEqual([
      [true, 14],
      [false, 8],
    ])
    expect(frame.shadows.map((shadow) => shadow.color)).toEqual([
      mix(12),
      mix(22),
    ])
    expect(frame.transition).toEqual({
      props: ['border-color', 'background', 'box-shadow', 'transform'],
      durationMs: 180,
      easing: 'ease',
    })
  })

  /** 验证图标底板与内部图标的尺寸、边框、填充与颜色配置。 */
  it('图标底板 34×34 套 26×26 图标，底色是写死的那一处而不是节点色派生', () => {
    const style = styleOf('steam-source')
    const plate = boxOf(style, 'icon')
    expect(plate.size).toEqual({ w: 34, h: 34 })
    expect(plate.layout.flow).toBe('none')
    expect(plate.layout.align).toBe('center')
    expect(plate.layout.justify).toBe('center')
    expect(plate.radius).toBe(4)
    expect(plate.border.width).toBe(1)
    expect(plate.border.color).toBe(mix(40))
    expect(plate.fills).toEqual([
      {
        kind: 'solid',
        id: 'icon-plate',
        color: 'rgba(var(--accent-primary-rgb), 0.06)',
        opacity: 1,
      },
    ])
    expect(icoOf(style, 'glyph').size).toEqual({ w: 26, h: 26 })
    expect(icoOf(style, 'glyph').color).toBe(ACCENT)
  })

  /** 验证主体区域的标题与读数行布局和显示条件。 */
  it('主体两行一列：显示名 18px/600，读数行两端分布、间距 10', () => {
    const style = styleOf('air-source')
    const body = boxOf(style, 'body')
    expect(body.size).toEqual({ w: '100%', h: 'auto' })
    expect(body.layout.flow).toBe('col')
    expect(body.layout.gap).toBe(2)
    expect(body.layout.align).toBe('stretch')

    const title = txtOf(style, 'label-natural')
    expect(title.src).toEqual({ kind: 'label' })
    expect(title.font).toEqual({
      size: 18,
      weight: 600,
      color: 'var(--text-primary)',
    })
    expect(title.nowrap).toBe(true)
    expect(title.ellipsis).toBe(true)
    expect(title.titleAttr).toBe(true)

    const readings = boxOf(style, 'readings')
    expect(readings.layout.flow).toBe('row')
    expect(readings.layout.align).toBe('baseline')
    expect(readings.layout.justify).toBe('between')
    expect(readings.layout.gap).toBe(10)
    expect(readings.when).toEqual({
      kind: 'has',
      slots: ['input_kwh', 'output_kwh', 'efficiency_pct'],
      mode: 'any',
    })
  })

  /** 验证主能量读数标签、数值与单位的排版及发光效果。 */
  it('能量三件套：「输出」大字「kWh」12px 副色，大字 28px 带 3px 字发光', () => {
    const style = styleOf('solar-source')
    const main = boxOf(style, 'energy-main')
    expect(main.layout.align).toBe('baseline')
    expect(main.layout.gap).toBe(4)
    expect(main.children.map((prim) => prim.id)).toEqual([
      'energy-label',
      'output-value',
      'energy-unit',
    ])
    expect(txtOf(style, 'energy-label').src).toEqual({
      kind: 'lit',
      text: '输出',
    })
    expect(txtOf(style, 'energy-unit').src).toEqual({
      kind: 'lit',
      text: 'kWh',
    })
    for (const id of ['energy-label', 'energy-unit']) {
      expect(txtOf(style, id).nowrap).toBe(true)
      expect(txtOf(style, id).font).toEqual({
        size: 12,
        letterSpacing: 0,
        color: 'var(--text-secondary)',
      })
    }

    const value = txtOf(style, 'output-value')
    expect(value.src).toEqual({ kind: 'slot', slot: 'output' })
    expect(value.font).toEqual({
      family: 'var(--font-digit)',
      size: 28,
      letterSpacing: 0.5,
      color: ACCENT,
    })
    expect(value.shadows).toEqual([
      {
        id: 'output-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 3,
        spread: 0,
        color: mix(70),
      },
    ])
  })

  /** 验证能效药丸容器与能效数值文本的样式配置。 */
  it('能效药丸：pill 圆角、1/6 内边距、52% 描边、14% 底、8px 外发光、digit 20px', () => {
    const style = styleOf('waste-heat-source')
    const pill = boxOf(style, 'energy-pct')
    expect(pill.radius).toBe('pill')
    expect(pill.layout.pad).toEqual([1, 6, 1, 6])
    expect(pill.border.width).toBe(1)
    expect(pill.border.color).toBe(mix(52))
    expect(pill.fills).toEqual([
      { kind: 'solid', id: 'pct-bg', color: mix(14), opacity: 1 },
    ])
    expect(pill.shadows.map((shadow) => [shadow.blur, shadow.color])).toEqual([
      [8, mix(26)],
    ])
    expect(pill.transition?.durationMs).toBe(180)

    const value = txtOf(style, 'efficiency-value')
    expect(value.src).toEqual({ kind: 'slot', slot: 'efficiency' })
    expect(value.font).toEqual({
      family: 'var(--font-digit)',
      size: 20,
      letterSpacing: 0.4,
      color: ACCENT,
    })
  })

  /** 验证悬浮提示卡的定位、层级、尺寸、背景、阴影与过渡配置。 */
  it('悬浮卡卡体逐值：abs 摆位、188 下限、z 10、三层底、三重阴影、8px 背板模糊', () => {
    const tip = boxOf(styleOf('steam-source'), 'energy-tip')
    expect(tip.at).toEqual({
      kind: 'abs',
      left: '50%',
      right: null,
      top: -10,
      bottom: null,
      tx: '-50%',
      ty: 'calc(-100% - 4px)',
    })
    expect(tip.minWidth).toBe(188)
    expect(tip.z).toBe(10)
    expect(tip.opacity).toBe(0)
    expect(tip.scale).toBe(0.96)
    expect(tip.transformOrigin).toBe('50% 100%')
    expect(tip.backdropBlur).toBe(8)
    expect(tip.radius).toBe(4)
    expect(tip.border.width).toBe(1)
    expect(tip.border.color).toBe(mix(62))
    expect(tip.layout.pad).toEqual([8, 10, 8, 10])
    expect(tip.layout.gap).toBe(6)
    expect(tip.fills.map((fill) => fill.kind)).toEqual([
      'solid',
      'radial',
      'linear',
    ])
    expect(tip.shadows.map((shadow) => [shadow.y, shadow.blur])).toEqual([
      [0, 18],
      [12, 26],
      [0, 18],
    ])
    expect(tip.shadows.map((shadow) => shadow.color)).toEqual([
      mix(14),
      'rgba(0, 0, 0, 0.48)',
      mix(30),
    ])
    expect(tip.transition).toEqual({
      props: ['opacity', 'transform'],
      durationMs: 180,
      easing: 'ease',
    })
  })

  /** 验证悬浮提示卡及其箭头均不接收指针事件。 */
  it('悬浮卡与它的小箭头一律不吃指针事件', () => {
    for (const style of TWIN_2D_SOURCE_STYLES) {
      expect(boxOf(style, 'energy-tip').pointerEvents).toBe('none')
      expect(vecOf(style, 'tip-arrow').pointerEvents).toBe('none')
    }
  })

  /** 验证悬浮提示卡标题与三行明细的排版和槽位绑定。 */
  it('悬浮卡三行：标题 220 上限，行内说明字靠左、digit 15px 读数靠右', () => {
    const style = styleOf('air-source')
    const tip = boxOf(style, 'energy-tip')
    expect(tip.children.map((prim) => prim.id)).toEqual([
      'tip-arrow',
      'tip-title',
      'tip-rows',
    ])
    const title = txtOf(style, 'tip-title')
    expect(title.maxWidth).toBe(220)
    expect(title.src).toEqual({ kind: 'label' })
    expect(title.font).toEqual({
      size: 12,
      weight: 600,
      color: 'var(--text-title)',
    })
    expect(title.titleAttr).toBe(false)

    expect(boxOf(style, 'tip-rows').children.map((prim) => prim.id)).toEqual([
      'tip-row-input',
      'tip-row-output',
      'tip-row-efficiency',
    ])
    const row = boxOf(style, 'tip-row-input')
    expect(row.layout.justify).toBe('between')
    expect(row.layout.align).toBe('baseline')
    expect(row.layout.gap).toBe(14)
    expect(txtOf(style, 'tip-input-label').src).toEqual({
      kind: 'lit',
      text: '输入能量',
    })
    expect(txtOf(style, 'tip-input-label').font).toEqual({
      size: 12,
      color: 'var(--text-secondary)',
    })
    const value = txtOf(style, 'tip-output-value')
    expect(value.src).toEqual({ kind: 'slot', slot: 'output_total' })
    expect(value.font).toEqual({
      family: 'var(--font-digit)',
      size: 15,
      weight: 400,
      color: ACCENT,
    })
    expect(value.nowrap).toBe(true)
    expect(txtOf(style, 'tip-efficiency-value').src).toEqual({
      kind: 'slot',
      slot: 'efficiency',
    })
  })

  /** 验证悬浮提示卡箭头的几何、定位、填充与描边配置。 */
  it('小箭头：8×8 转 45°，只描右下两条边，走开口折线', () => {
    const arrow = vecOf(styleOf('solar-source'), 'tip-arrow')
    expect(arrow.size).toEqual({ w: 8, h: 8 })
    expect(arrow.rotate).toBe(45)
    expect(arrow.coord).toBe('unit')
    expect(arrow.stretch).toBe(true)
    expect(arrow.shape).toEqual({
      kind: 'poly',
      points: [
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      closed: false,
    })
    expect(arrow.at).toMatchObject({ kind: 'abs', left: '50%', bottom: -5 })
    expect(arrow.fill).toEqual({
      kind: 'color',
      color: 'var(--surface-overlay)',
    })
    expect(arrow.strokes.map((pass) => [pass.width, pass.color])).toEqual([
      [1, mix(48)],
    ])
    expect(arrow.strokes[0]?.nonScaling).toBe(true)
  })

  /** 验证状态点的定位、外观与状态显示条件。 */
  it('状态点：右下 5/5、7×7 药丸、6px 同色发光、z 5，hidden 档整枝摘掉', () => {
    const style = styleOf('waste-heat-source')
    const dot = boxOf(style, 'status-dot')
    expect(dot.at).toEqual({
      kind: 'abs',
      left: null,
      right: 5,
      top: null,
      bottom: 5,
      tx: '0',
      ty: '0',
    })
    expect(dot.size).toEqual({ w: 7, h: 7 })
    expect(dot.z).toBe(5)
    expect(dot.radius).toBe('pill')
    expect(dot.fills).toEqual([
      { kind: 'solid', id: 'dot-bg', color: 'var(--t2-status)', opacity: 1 },
    ])
    expect(dot.shadows.map((shadow) => [shadow.blur, shadow.color])).toEqual([
      [6, 'var(--t2-status)'],
    ])
    const when = dot.when
    expect(when).toEqual({
      kind: 'status',
      in: ['online', 'offline', 'warning', 'alarm'],
    })
    expect(when !== null && evalCondition(when, ctxOf({ status: null }))).toBe(
      false,
    )
    expect(
      when !== null && evalCondition(when, ctxOf({ status: 'offline' })),
    ).toBe(true)
  })

  /** 验证四个能源源样式均配置四边中点双向端口。 */
  it('四边中点端口：上 .125 / 右 .375 / 下 .625 / 左 .875，侧向定死不留 auto', () => {
    for (const style of TWIN_2D_SOURCE_STYLES) {
      expect(style.ports.map((port) => [port.id, port.side, port.at])).toEqual([
        ['l', 'left', { kind: 'perim', t: 0.875 }],
        ['r', 'right', { kind: 'perim', t: 0.375 }],
        ['t', 'top', { kind: 'perim', t: 0.125 }],
        ['b', 'bottom', { kind: 'perim', t: 0.625 }],
      ])
      for (const port of style.ports) {
        expect(port.dir).toBe('both')
        expect(port.showName).toBe(false)
        expect(port.marker).toBe(null)
      }
    }
  })

  /** 验证能源源样式的槽位键名、标签、单位、主槽与占位符配置。 */
  it('槽位表：SOURCE_FIELDS 的八项逐值，加 cop 与三个派生槽', () => {
    const style = styleOf('steam-source')
    expect(style.slots.map((slot) => slot.key)).toEqual([
      'input_kwh',
      'output_kwh',
      'efficiency_pct',
      'today_kwh',
      'power_kw',
      'temperature_c',
      'flow_m3h',
      'status',
      'cop',
      'output',
      'output_total',
      'efficiency',
    ])
    expect(style.slots.map((slot) => slot.label)).toEqual([
      '输入能量',
      '输出能量',
      '能效',
      '今日产能',
      '当前功率',
      '温度',
      '流量',
      '状态',
      '性能系数',
      '输出（读数行）',
      '输出（悬浮卡）',
      '能效（合成）',
    ])
    expect(style.slots.map((slot) => slot.unit)).toEqual([
      'kWh',
      'kWh',
      '%',
      'kWh',
      'kW',
      '℃',
      'm³/h',
      '',
      '',
      '',
      'kWh',
      '%',
    ])
    expect(
      style.slots.filter((slot) => slot.primary).map((s) => s.key),
    ).toEqual(['output_kwh'])
    expect(style.slots.filter((slot) => slot.kind === 'derived').length).toBe(3)
    for (const slot of style.slots) expect(slot.placeholder).toBe('—')
  })

  /** 验证状态槽位的数据类型与枚举映射。 */
  it('状态槽的映射表键是字符串，四档与参考项目的 STATUS_LABELS 同义', () => {
    const status = styleOf('solar-source').slots.find((s) => s.key === 'status')
    expect(status?.dataType).toBe('enum')
    expect(status?.enumMap).toEqual({
      '0': '离线',
      '1': '运行',
      '2': '待机',
      '3': '报警',
    })
  })

  /** 验证主读数在不同数量级下的紧凑格式化结果。 */
  it('主读数压缩档：3300 显 3.3k、12345 显 12k、千位以下显整数', () => {
    const output = slotOf(styleOf('air-source'), 'output')

    expect(formatSlotValue(3300, output)).toBe('3.3k')
    expect(formatSlotValue(1400, output)).toBe('1.4k')
    expect(formatSlotValue(12345, output)).toBe('12k')
    expect(formatSlotValue(880, output)).toBe('880')
    expect(formatSlotValue(-3300, output)).toBe('-3.3k')
  })

  /** 验证百分比槽位与千瓦时槽位的单位间隔格式。 */
  it('能效那一槽百分号紧贴，kWh 那两槽照旧留空格', () => {
    const style = styleOf('air-source')

    expect(formatSlotValue(32, slotOf(style, 'efficiency'))).toBe('32%')
    expect(formatSlotValue(63.456, slotOf(style, 'efficiency'))).toBe('63.46%')
    expect(formatSlotValue(1234.6, slotOf(style, 'input_kwh'))).toBe(
      '1,235 kWh',
    )
  })

  /** 验证输出派生槽位在各输入缺失组合下的回退取值。 */
  it('输出兜底链：output_kwh 优先，缺了落 today_kwh，两个都没有给空', () => {
    const expr = styleOf('air-source').slots.find(
      (s) => s.key === 'output',
    )?.expr
    if (expr == null) throw new Error('output 槽没有算式')
    expect(evalOf(expr, new Map([['output_kwh', 820]]))).toBe(820)
    expect(evalOf(expr, new Map([['today_kwh', 640]]))).toBe(640)
    expect(
      evalOf(
        expr,
        new Map([
          ['output_kwh', 0],
          ['today_kwh', 640],
        ]),
      ),
    ).toBe(0)
    expect(evalOf(expr, new Map([['power_kw', 12]]))).toBe(null)
  })

  /** 验证能效派生槽位的三级回退计算与除零保护。 */
  it('能效兜底链三级：显式能效 → COP×100 → 输出÷投入×100，投入为 0 时整式为空', () => {
    const expr = styleOf('air-source').slots.find(
      (s) => s.key === 'efficiency',
    )?.expr
    if (expr == null) throw new Error('efficiency 槽没有算式')
    expect(evalOf(expr, new Map([['efficiency_pct', 88]]))).toBe(88)
    expect(evalOf(expr, new Map([['cop', 3.2]]))).toBeCloseTo(320, 10)
    expect(
      evalOf(
        expr,
        new Map([
          ['output_kwh', 90],
          ['input_kwh', 200],
        ]),
      ),
    ).toBe(45)
    expect(
      evalOf(
        expr,
        new Map([
          ['output_kwh', 90],
          ['input_kwh', 0],
        ]),
      ),
    ).toBe(null)
  })

  /** 验证悬停变体的根节点与子图元补丁取值。 */
  it('hover 的六处补丁逐值：抬 3 放大 1.025 抬 z 到 30，外壳换色叠光斑换三重阴影', () => {
    const style = styleOf('waste-heat-source')
    const hover = variantOf(style, 'hover')
    expect(hover.when).toEqual({ kind: 'state', state: 'hover' })
    expect(hover.rootPatch).toEqual({ lift: 3, scale: 1.025, z: 30 })

    const frame = patchOf(hover, 'frame')
    expect(borderColorOf(frame)).toBe(
      'color-mix(in srgb, var(--t2-accent) 86%, var(--text-primary))',
    )
    expect(frame.fills?.map((fill) => fill.kind)).toEqual(['linear', 'radial'])
    expect(frame.fills?.[1]).toMatchObject({ kind: 'radial', cx: 0.25, cy: 0 })
    expect(frame.shadows?.map((s) => [s.inset, s.y, s.blur])).toEqual([
      [true, 0, 18],
      [false, 8, 18],
      [false, 0, 18],
    ])
    expect(frame.shadows?.map((s) => s.color)).toEqual([
      mix(18),
      'rgba(0, 0, 0, 0.24)',
      mix(42),
    ])

    const icon = patchOf(hover, 'icon')
    expect(icon.scale).toBe(1.08)
    expect(borderColorOf(icon)).toBe(mix(62))
    expect(icon.fills).toEqual([
      { kind: 'solid', id: 'icon-plate', color: mix(16), opacity: 1 },
    ])
    expect(icon.shadows?.map((s) => [s.blur, s.color])).toEqual([[12, mix(34)]])

    const tip = patchOf(hover, 'energy-tip')
    expect(tip.opacity).toBe(1)
    expect(tip.scale).toBe(1)
    expect(tip.at).toEqual({
      kind: 'abs',
      left: '50%',
      right: null,
      top: -10,
      bottom: null,
      tx: '-50%',
      ty: 'calc(-100% - 8px)',
    })
  })

  /** 验证选中变体在框架图元上应用描边环与外发光阴影。 */
  it('选中：2px 实边加一层 16px 外发光，落在圆角外壳上而不是没有圆角的节点根', () => {
    const style = styleOf('solar-source')
    const selected = variantOf(style, 'selected')
    expect(selected.when).toEqual({ kind: 'state', state: 'selected' })
    expect(selected.rootPatch).toEqual({})
    const frame = patchOf(selected, 'frame')
    expect(frame.shadows).toEqual([
      {
        id: 'sel-ring',
        inset: false,
        x: 0,
        y: 0,
        blur: 0,
        spread: 2,
        color: ACCENT,
      },
      {
        id: 'sel-glow',
        inset: false,
        x: 0,
        y: 0,
        blur: 16,
        spread: 0,
        color: mix(45),
      },
    ])
  })

  /** 验证报警变体按业务状态触发并应用危险色与动画。 */
  it('报警按状态命中而不是交互态：描边转危险色，外壳呼吸、状态点脉冲', () => {
    const style = styleOf('steam-source')
    const alarm = variantOf(style, 'alarm')
    expect(alarm.when).toEqual({ kind: 'status', in: ['alarm'] })
    expect(borderColorOf(patchOf(alarm, 'frame'))).toBe('var(--state-danger)')
    expect(patchOf(alarm, 'frame').anim).toEqual({
      kind: 'breathe',
      durationMs: 1000,
    })
    expect(patchOf(alarm, 'status-dot').anim).toEqual({
      kind: 'pulse',
      durationMs: 1000,
    })
    expect(evalCondition(alarm.when, ctxOf({ status: 'alarm' }))).toBe(true)
    expect(evalCondition(alarm.when, ctxOf({ status: 'online' }))).toBe(false)
  })

  /** 验证变体顺序及常态与悬停态的补丁生效结果。 */
  it('三档交互变体加三档名位变体，文档序即覆盖序，且常态一档都不命中', () => {
    for (const style of TWIN_2D_SOURCE_STYLES) {
      expect(style.variants.map((variant) => variant.id)).toEqual([
        'hover',
        'selected',
        'alarm',
        'label-left',
        'label-right',
        'label-inside',
        'badge-shape-square',
        'badge-shape-diamond',
      ])
    }
    const style = styleOf('waste-heat-source')
    const idle = applyVariants(style.prims, style.variants, ctxOf({}))
    expect(idle.root).toEqual({})
    expect(idle.prims).toBe(style.prims)

    const hovered = applyVariants(
      style.prims,
      style.variants,
      ctxOf({ states: new Set(['hover']) }),
    )
    expect(hovered.root).toEqual({ lift: 3, scale: 1.025, z: 30 })
    const tip = walk(hovered.prims, 'energy-tip')
    expect(tip?.opacity).toBe(1)
  })

  /** 验证四个能源源样式除图标外共享完全一致的图元、槽位、端口与变体定义。 */
  it('四棵图元树除图标那一枚 sprite 外逐字相同，槽位与端口整份共享', () => {
    const shapes = TWIN_2D_SOURCE_STYLES.map((style) =>
      JSON.stringify(style.prims).replace(/"ico-src-[a-z-]+"/g, '"<sprite>"'),
    )
    expect(new Set(shapes).size).toBe(1)
    const slots = TWIN_2D_SOURCE_STYLES.map((s) => JSON.stringify(s.slots))
    expect(new Set(slots).size).toBe(1)
    const ports = TWIN_2D_SOURCE_STYLES.map((s) => JSON.stringify(s.ports))
    expect(new Set(ports).size).toBe(1)
    const variants = TWIN_2D_SOURCE_STYLES.map((s) =>
      JSON.stringify(s.variants),
    )
    expect(new Set(variants).size).toBe(1)
  })

  /** 验证四个能源源样式经归一化处理后保持不变。 */
  it('整份字面量过一遍归一化不变', () => {
    for (const style of TWIN_2D_SOURCE_STYLES) {
      const round = normalizeNodeStyle(JSON.parse(JSON.stringify(style)))
      expect(round).toEqual(style)
    }
  })
})
