/**
 * @fileoverview 校验水箱与分集水器两个储能容器预置样式的基础属性、图元结构、矢量几何、配色、派生读数与变体行为。
 */
import { describe, expect, it } from 'vitest'

import { evalExpr, exprSlotRefs } from '../../src/expr'
import { TWIN_2D_STATUSES } from '../../src/kinds'
import { normalizeNodeStyle } from '../../src/normalizeStyles'
import { svgShapeAttrs } from '../../src/paintVec'
import { TWIN_2D_PALETTE_RGB, mixTransparent } from '../../src/presets/palette'
import { TWIN_2D_VESSEL_STYLES } from '../../src/presets/nodesVessel'
import { evalCondition } from '../../src/variants'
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
  Twin2dShadow,
  Twin2dShape,
  Twin2dStrokePass,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../../src/typesPrim'
import type { Twin2dVariantCtx } from '../../src/variants'

const ACCENT = 'var(--t2-accent)' // 节点强调色 CSS 变量
const FILL_B = 'var(--t2-fill-b)' // 节点背景色 CSS 变量
const DANGER = 'var(--state-danger)' // 报警危险色 CSS 变量

const CYL_W = 224 // 圆柱样式设计宽度
const CYL_H = 126 // 圆柱样式设计高度
const CYL_CY = CYL_H / 2 // 圆柱垂直中线坐标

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
 * 构建样式的槽位键名到定义的映射表。
 * @param style 目标节点样式
 */
function formatsOf(style: Twin2dNodeStyle): Map<string, Twin2dSlot> {
  return new Map(style.slots.map((slot) => [slot.key, slot]))
}

/**
 * 获取样式中读数派生槽位的表达式。
 * @param style 目标节点样式
 */
function readingOf(style: Twin2dNodeStyle): Twin2dExpr {
  const expr = style.slots.find((slot) => slot.key === 'reading')?.expr
  if (expr === null || expr === undefined) throw new Error('读数必须是派生槽')
  return expr
}

/**
 * 按标识获取容器预置样式，缺失时抛出错误。
 * @param id 预置样式标识
 */
function styleOf(id: string): Twin2dNodeStyle {
  const hit = TWIN_2D_VESSEL_STYLES.find((style) => style.id === id)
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
 * 获取补丁中的描边列表，未修改描边时抛出错误。
 * @param patch 图元补丁
 */
function strokesOf(patch: Twin2dPrimPatch): readonly Twin2dStrokePass[] {
  const strokes = patch.strokes
  if (strokes === undefined) throw new Error('这条补丁没有换描边')
  return strokes
}

/**
 * 获取补丁中的阴影列表，未修改阴影时抛出错误。
 * @param patch 图元补丁
 */
function shadowsOf(patch: Twin2dPrimPatch): readonly Twin2dShadow[] {
  const shadows = patch.shadows
  if (shadows === undefined) throw new Error('这条补丁没有换阴影')
  return shadows
}

/**
 * 获取变体根补丁中的阴影列表，未修改阴影时抛出错误。
 * @param variant 目标变体
 */
function rootShadowsOf(variant: Twin2dVariant): readonly Twin2dShadow[] {
  const shadows = variant.rootPatch.shadows
  if (shadows === undefined) throw new Error('这条变体没有换节点根的阴影')
  return shadows
}

/**
 * 断言并返回矢量图元唯一的描边配置。
 * @param prim 目标矢量图元
 */
function onlyStroke(prim: Twin2dVecPrim): Twin2dStrokePass {
  expect(prim.strokes).toHaveLength(1)
  const stroke = prim.strokes[0]
  if (stroke === undefined) throw new Error(`${prim.id} 没有描边`)
  return stroke
}

/**
 * 获取矢量图元的矩形几何定义，类型不匹配时抛出错误。
 * @param prim 目标矢量图元
 */
function rectOf(prim: Twin2dVecPrim): Extract<Twin2dShape, { kind: 'rect' }> {
  const shape = prim.shape
  if (shape.kind !== 'rect') throw new Error(`${prim.id} 不是矩形`)
  return shape
}

/**
 * 获取矢量图元的椭圆几何定义，类型不匹配时抛出错误。
 * @param prim 目标矢量图元
 */
function ellipseOf(
  prim: Twin2dVecPrim,
): Extract<Twin2dShape, { kind: 'ellipse' }> {
  const shape = prim.shape
  if (shape.kind !== 'ellipse') throw new Error(`${prim.id} 不是椭圆`)
  return shape
}

/**
 * 计算矢量图元在指定盒尺寸下生成的 SVG 几何属性。
 * @param style 目标节点样式
 * @param id 图元标识
 * @param boxW 目标盒宽度
 * @param boxH 目标盒高度
 */
function geometryOf(
  style: Twin2dNodeStyle,
  id: string,
  boxW: number,
  boxH: number,
): Record<string, string> {
  const prim = vecOf(style, id)
  return svgShapeAttrs(prim.shape, prim.coord, boxW, boxH)
}

/**
 * 构造仅指定运行状态的变体上下文。
 * @param status 节点运行状态
 */
function ctxWith(status: Twin2dVariantCtx['status']): Twin2dVariantCtx {
  return {
    states: new Set(),
    status,
    tags: new Map<string, string>(),
    slots: new Map<string, unknown>(),
    fields: new Map(),
  }
}

/**
 * 递归收集图元树中的全部图元标识。
 * @param prims 待遍历的图元列表
 */
function primIds(prims: readonly Twin2dPrim[]): string[] {
  const ids: string[] = []
  for (const prim of prims) {
    ids.push(prim.id)
    if (prim.kind === 'box') ids.push(...primIds(prim.children))
  }
  return ids
}

/** 验证两个储能容器预置样式的共享定义与结构完整性。 */
describe('两个储能容器预置样式', () => {
  /** 验证容器样式的标识、名称、分类、默认状态与尺寸。 */
  it('id / 名字 / 分类 / 缺省状态 / 尺寸逐值与参考项目的 builtinLibrary 对齐', () => {
    expect(TWIN_2D_VESSEL_STYLES.map((style) => style.id)).toEqual([
      'water-tank',
      'manifold',
    ])
    expect(TWIN_2D_VESSEL_STYLES.map((style) => style.name)).toEqual([
      '水箱',
      '分集水器',
    ])
    for (const style of TWIN_2D_VESSEL_STYLES) {
      expect(style.category).toBe('vessel')
      expect(style.defaultStatus).toBe('online')
    }
    expect(styleOf('water-tank').size).toEqual({ w: 196, h: 140 })
    expect(styleOf('manifold').size).toEqual({ w: CYL_W, h: CYL_H })
  })

  /** 验证水箱与分集水器各自使用不同的语义强调色变量。 */
  it('强调色走语义 token：水箱一级、分集水器二级，两者不同', () => {
    expect(styleOf('water-tank').accent).toBe('var(--accent-primary)')
    expect(styleOf('manifold').accent).toBe('var(--accent-secondary)')
  })

  /** 验证两个容器样式共享相同的四边中点端口配置。 */
  it('四个中点端口逐值，两形共用同一份', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      expect(style.ports.map((port) => port.id)).toEqual(['l', 'r', 't', 'b'])
      expect(style.ports.map((port) => port.side)).toEqual([
        'left',
        'right',
        'top',
        'bottom',
      ])
      expect(style.ports.map((port) => port.at)).toEqual([
        { kind: 'perim', t: 0.875 },
        { kind: 'perim', t: 0.375 },
        { kind: 'perim', t: 0.125 },
        { kind: 'perim', t: 0.625 },
      ])
      expect(style.ports.every((port) => port.side !== 'auto')).toBe(true)
    }
  })

  /** 验证容器样式的槽位键名、标签、单位、主槽与状态槽定义。 */
  it('六个槽位的键与顺序即 nodeValues 的行序，primary 只有温度，status 不带 enumMap', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      expect(style.slots.map((slot) => slot.key)).toEqual([
        'temperature_c',
        'target_c',
        'level_pct',
        'stored_kwh',
        'status',
        'reading',
      ])
      expect(style.slots.map((slot) => slot.label)).toEqual([
        '当前温度',
        '目标温度',
        '液位',
        '储能',
        '状态',
        '读数行（温度 · 液位）',
      ])
      expect(style.slots.map((slot) => slot.unit)).toEqual([
        '℃',
        '℃',
        '%',
        'kWh',
        '',
        '',
      ])
      expect(
        style.slots.filter((slot) => slot.primary).map((slot) => slot.key),
      ).toEqual(['temperature_c'])
      const status = style.slots[4]
      expect(status?.dataType).toBe('enum')
      expect(status?.enumMap).toEqual({})
    }
  })

  /** 验证读数派生槽位的拼接逻辑与缺失段处理。 */
  it('读数是一个派生槽：温度 · 液位，缺一段只出一段、全缺给 null', () => {
    const reading = styleOf('water-tank').slots[5]
    expect(reading?.kind).toBe('derived')
    expect(reading?.expr).toEqual({
      kind: 'join',
      of: [
        { kind: 'slot', slot: 'temperature_c' },
        { kind: 'slot', slot: 'level_pct' },
      ],
      sep: ' · ',
    })
    const style = styleOf('water-tank')
    const expr = readingOf(style)
    expect(
      evalExpr(
        expr,
        new Map<string, unknown>([
          ['temperature_c', 63.4],
          ['level_pct', 82],
        ]),
        formatsOf(style),
      ),
    ).toBe('63.4℃ · 82%')
    expect(
      evalExpr(
        expr,
        new Map<string, unknown>([['level_pct', 82]]),
        formatsOf(style),
      ),
    ).toBe('82%')
    expect(
      evalExpr(expr, new Map<string, unknown>(), formatsOf(style)),
    ).toBeNull()
  })

  /** 验证读数派生槽位按各源槽位精度与单位格式化。 */
  it('读数行逐段过槽位口径：温度一位小数带 ℃、液位取整带 %', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      const expr = readingOf(style)

      expect(
        evalExpr(
          expr,
          new Map<string, unknown>([
            ['temperature_c', 100],
            ['level_pct', 0],
          ]),
          formatsOf(style),
        ),
      ).toBe('100.0℃ · 0%')
      expect(
        evalExpr(
          expr,
          new Map<string, unknown>([
            ['temperature_c', 63.44],
            ['level_pct', 82.6],
          ]),
          formatsOf(style),
        ),
      ).toBe('63.4℃ · 83%')
    }
  })

  /** 验证文本图元与派生槽位中的所有槽位引用均已声明。 */
  it('每处槽引用都落在自己声明的槽位里（零悬空槽）', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      const keys = new Set(style.slots.map((slot) => slot.key))
      const src = txtOf(style, 'reading').src
      if (src.kind !== 'slot') throw new Error('读数必须取自槽位')
      expect(keys.has(src.slot)).toBe(true)
      for (const slot of style.slots) {
        if (slot.expr === null) continue
        for (const ref of exprSlotRefs(slot.expr))
          expect(keys.has(ref)).toBe(true)
      }
    }
  })

  /** 验证所有变体补丁目标图元均存在且变体顺序符合预期。 */
  it('每条变体的补丁都寻址到真实图元（补丁键悬空是静默失效）', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      const ids = new Set(primIds(style.prims))
      for (const variant of style.variants) {
        for (const key of Object.keys(variant.patch)) {
          expect(ids.has(key)).toBe(true)
        }
      }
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
  })

  /** 验证状态点在各可见状态与隐藏状态下的条件求值。 */
  it('状态点四档都画、`hidden` 档整枝不画', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      const dot = boxOf(style, 'status-dot')
      expect(dot.z).toBe(5)
      expect(dot.size).toEqual({ w: 7, h: 7 })
      expect(dot.radius).toBe('pill')
      const when = dot.when
      if (when === null) throw new Error('状态点必须带 when')
      for (const status of TWIN_2D_STATUSES) {
        expect(evalCondition(when, ctxWith(status))).toBe(true)
      }
      expect(evalCondition(when, ctxWith(null))).toBe(false)
    }
  })

  /** 验证两个容器预置样式经归一化处理后保持不变。 */
  it('预置数据本身已经是归一化的结果：过一遍归一化逐字不变', () => {
    for (const style of TWIN_2D_VESSEL_STYLES) {
      expect(normalizeNodeStyle(structuredClone(style))).toEqual(style)
    }
  })
})

/** 验证水箱预置样式的图元结构、外观属性与变体行为。 */
describe('水箱（tank）', () => {
  /** 验证水箱样式的图元树层级结构。 */
  it('图元树：外壳套图标与主体，主体里是标题加读数，另有管接头与状态点', () => {
    const style = styleOf('water-tank')
    expect(style.prims.map((prim) => prim.id)).toEqual([
      'frame',
      'stubs',
      'status-dot',
      'badge',
      'label-outer',
    ])
    expect(boxOf(style, 'frame').children.map((prim) => prim.id)).toEqual([
      'icon',
      'body',
    ])
    expect(boxOf(style, 'body').children.map((prim) => prim.id)).toEqual([
      'label-natural',
      'reading',
    ])
  })

  /** 验证水箱胶囊外壳的描边、圆角、布局与阴影配置。 */
  it('胶囊外壳逐值：1.5px 描边、药丸圆角、4/14 内边距、8 间距、两条发光', () => {
    const frame = boxOf(styleOf('water-tank'), 'frame')
    expect(frame.at).toEqual({ kind: 'fill', inset: [0, 0, 0, 0] })
    expect(frame.border).toEqual({
      width: 1.5,
      style: 'solid',
      color: ACCENT,
      sides: { top: true, right: true, bottom: true, left: true },
    })
    expect(frame.radius).toBe('pill')
    expect(frame.layout.flow).toBe('row')
    expect(frame.layout.gap).toBe(8)
    expect(frame.layout.align).toBe('center')
    expect(frame.layout.pad).toEqual([4, 14, 4, 14])
    expect(frame.shadows.map((shadow) => shadow.blur)).toEqual([16, 9])
    expect(frame.shadows.map((shadow) => shadow.inset)).toEqual([true, false])
    expect(frame.shadows.map((shadow) => shadow.color)).toEqual([
      mixTransparent(ACCENT, 12),
      mixTransparent(ACCENT, 26),
    ])
  })

  /** 验证水箱外壳线性渐变的倾斜角度。 */
  it('底渐变是 180°，不是 box / 方块两形的 150°', () => {
    const frame = boxOf(styleOf('water-tank'), 'frame')
    expect(frame.fills).toHaveLength(1)
    expect(frame.fills[0]).toMatchObject({ kind: 'linear', angle: 180 })
    expect(frame.fills[0]).not.toMatchObject({ angle: 150 })
  })

  /** 验证水箱外壳的过渡属性、时长与缓动函数。 */
  it('外壳过渡三属性，不含 box 一形那条 background', () => {
    expect(boxOf(styleOf('water-tank'), 'frame').transition).toEqual({
      props: ['border-color', 'box-shadow', 'transform'],
      durationMs: 180,
      easing: 'ease',
    })
  })

  /** 验证水箱图标的尺寸、最小宽度、资源标识与颜色。 */
  it('图标 30×30 并钉住最小宽（参考项目的 flex: 0 0 auto）', () => {
    const icon = icoOf(styleOf('water-tank'), 'icon')
    expect(icon.size).toEqual({ w: 30, h: 30 })
    expect(icon.minWidth).toBe(30)
    expect(icon.src).toEqual({ kind: 'sprite', id: 'ico-vsl-tank' })
    expect(icon.color).toBe(ACCENT)
  })

  /** 验证水箱主体容器的尺寸与居中列布局。 */
  it('主体撑满剩余宽并两行居中，间距 2', () => {
    const body = boxOf(styleOf('water-tank'), 'body')
    expect(body.size).toEqual({ w: '100%', h: 'auto' })
    expect(body.layout.flow).toBe('col')
    expect(body.layout.gap).toBe(2)
    expect(body.layout.align).toBe('center')
    expect(body.layout.justify).toBe('center')
  })

  /** 验证水箱标题与读数文本的数据来源、省略行为与阴影配置。 */
  it('标题走显示名并单行省略，读数走派生槽且带 .5px 字距', () => {
    const style = styleOf('water-tank')
    const title = txtOf(style, 'label-natural')
    expect(title.src).toEqual({ kind: 'label' })
    expect(title.maxWidth).toBe('100%')
    expect(title.align).toBe('center')
    expect(title.nowrap).toBe(true)
    expect(title.ellipsis).toBe(true)
    expect(title.titleAttr).toBe(true)
    expect(title.shadows).toEqual([])
    const reading = txtOf(style, 'reading')
    expect(reading.src).toEqual({ kind: 'slot', slot: 'reading' })
    expect(reading.font).toEqual({
      family: 'var(--font-digit)',
      size: 30,
      letterSpacing: 0.5,
      color: ACCENT,
    })
    expect(reading.shadows.map((shadow) => shadow.blur)).toEqual([3])
    expect(reading.shadows.map((shadow) => shadow.color)).toEqual([
      mixTransparent(ACCENT, 70),
    ])
  })

  /** 验证水箱底部管接头装饰图元的定位、尺寸、透明度与重复条纹填充。 */
  it('管接头：贴底沿外挑 5px、左右各留 24%、色带 18/2 且不吃指针', () => {
    const stubs = boxOf(styleOf('water-tank'), 'stubs')
    expect(stubs.at).toEqual({
      kind: 'abs',
      left: '24%',
      right: '24%',
      top: null,
      bottom: -5,
      tx: '0',
      ty: '0',
    })
    expect(stubs.size).toEqual({ w: 'auto', h: 5 })
    expect(stubs.opacity).toBe(0.45)
    expect(stubs.pointerEvents).toBe('none')
    expect(stubs.fills).toEqual([
      {
        kind: 'repeat',
        id: 'stubs',
        angle: 90,
        color: ACCENT,
        width: 2,
        gap: 18,
        opacity: 1,
      },
    ])
  })

  /** 验证水箱悬停变体的根节点位移、缩放与层级补丁。 */
  it('hover 抬 3px 并放大到 1.02——不是 box 的 1.025、也不是方块的 1.04', () => {
    const hover = variantOf(styleOf('water-tank'), 'hover')
    expect(hover.when).toEqual({ kind: 'state', state: 'hover' })
    expect(hover.rootPatch).toEqual({ lift: 3, scale: 1.02, z: 30 })
    expect(hover.rootPatch.scale).not.toBe(1.025)
    expect(hover.rootPatch.scale).not.toBe(1.04)
  })

  /** 验证水箱悬停变体对外壳描边与阴影的补丁且不覆盖填充。 */
  it('hover 只换描边与三重阴影，不追加径向高光', () => {
    const frame = patchOf(variantOf(styleOf('water-tank'), 'hover'), 'frame')
    expect(frame.border?.color).toBe(
      `color-mix(in srgb, ${ACCENT} 86%, var(--text-primary))`,
    )
    expect(frame.fills).toBeUndefined()
    expect(shadowsOf(frame).map((shadow) => shadow.blur)).toEqual([20, 18, 18])
    expect(shadowsOf(frame).map((shadow) => shadow.y)).toEqual([0, 8, 0])
    expect(shadowsOf(frame).map((shadow) => shadow.color)).toEqual([
      mixTransparent(ACCENT, 18),
      'rgba(0, 0, 0, 0.22)',
      mixTransparent(ACCENT, 40),
    ])
  })

  /** 验证水箱选中变体将轮廓环与外发光阴影应用到外壳图元。 */
  it('选中出一圈 2px 实色加一层外发光，落在有圆角的胶囊外壳上而不是节点根', () => {
    const selected = variantOf(styleOf('water-tank'), 'selected')
    const frame = patchOf(selected, 'frame')
    expect(selected.when).toEqual({ kind: 'state', state: 'selected' })
    expect(shadowsOf(frame).map((shadow) => shadow.spread)).toEqual([2, 0])
    expect(shadowsOf(frame).map((shadow) => shadow.color)).toEqual([
      ACCENT,
      mixTransparent(ACCENT, 45),
    ])
    expect(selected.rootPatch).toEqual({})
  })

  /** 验证水箱报警变体的状态触发、危险色描边与动画配置。 */
  it('报警转危险色、外壳呼吸、状态点脉冲', () => {
    const alarm = variantOf(styleOf('water-tank'), 'alarm')
    expect(alarm.when).toEqual({ kind: 'status', in: ['alarm'] })
    expect(patchOf(alarm, 'frame').border?.color).toBe(DANGER)
    expect(patchOf(alarm, 'frame').anim).toEqual({
      kind: 'breathe',
      durationMs: 1000,
    })
    expect(patchOf(alarm, 'status-dot').anim).toEqual({
      kind: 'pulse',
      durationMs: 1000,
    })
  })
})

/** 验证分集水器预置样式的图元叠序、矢量几何缩放、配色与变体行为。 */
describe('分集水器（cylinder）', () => {
  /** 验证分集水器样式的图元叠序与主体子图元结构。 */
  it('图元树与叠序：体身在下、端盖压两头、双管在上，图标与文字层最后', () => {
    const style = styleOf('manifold')
    expect(style.prims.map((prim) => prim.id)).toEqual([
      'frame',
      'cap-left',
      'cap-right',
      'line-warm',
      'line-cool',
      'icon',
      'body',
      'status-dot',
      'badge',
      'label-outer',
    ])
    expect(boxOf(style, 'body').children.map((prim) => prim.id)).toEqual([
      'label-natural',
      'reading',
    ])
  })

  /** 验证圆柱五枚矢量图元的定位、坐标模式、拉伸与交互属性。 */
  it('五枚 vec 一律铺满节点盒、几何走归一坐标、两轴各自拉伸且照旧可点', () => {
    const style = styleOf('manifold')
    const ids = ['frame', 'cap-left', 'cap-right', 'line-warm', 'line-cool']
    for (const id of ids) {
      const prim = vecOf(style, id)
      expect(prim.at).toEqual({ kind: 'fill', inset: [0, 0, 0, 0] })
      expect(prim.coord).toBe('unit')
      expect(prim.stretch).toBe(true)
      expect(prim.pointerEvents).toBe('auto')
      expect(onlyStroke(prim).nonScaling).toBe(true)
      expect(onlyStroke(prim).width).toBe(1.2)
    }
  })

  /** 验证默认尺寸下五枚矢量图元生成的几何属性。 */
  it('默认盒下五枚 vec 的几何逐像素等于参考取值', () => {
    const style = styleOf('manifold')
    /**
     * 获取指定图元在默认圆柱尺寸下的 SVG 几何属性。
     * @param id 图元标识
     */
    const at = (id: string): Record<string, string> =>
      geometryOf(style, id, CYL_W, CYL_H)

    expect(at('frame')).toEqual({
      x: '10',
      y: '0',
      width: '204',
      height: '126',
      rx: '0',
      ry: '0',
    })
    expect(at('cap-left')).toEqual({ cx: '10', cy: '63', rx: '10', ry: '63' })
    expect(at('cap-right')).toEqual({ cx: '214', cy: '63', rx: '10', ry: '63' })
    expect(at('line-warm')).toEqual({
      x1: '14',
      y1: '60',
      x2: '210',
      y2: '60',
    })
    expect(at('line-cool')).toEqual({
      x1: '14',
      y1: '69',
      x2: '210',
      y2: '69',
    })
  })

  /** 验证节点宽度加倍时五枚矢量图元的水平几何同步放大。 */
  it('节点放宽一倍时五枚 vec 的几何跟着变宽', () => {
    const style = styleOf('manifold')
    /**
     * 获取指定图元在双倍宽度下的 SVG 几何属性。
     * @param id 图元标识
     */
    const wide = (id: string): Record<string, string> =>
      geometryOf(style, id, CYL_W * 2, CYL_H)

    expect(wide('frame')).toEqual({
      x: '20',
      y: '0',
      width: '408',
      height: '126',
      rx: '0',
      ry: '0',
    })
    expect(wide('cap-left')).toEqual({ cx: '20', cy: '63', rx: '20', ry: '63' })
    expect(wide('cap-right')).toEqual({
      cx: '428',
      cy: '63',
      rx: '20',
      ry: '63',
    })
    expect(wide('line-warm')).toEqual({
      x1: '28',
      y1: '60',
      x2: '420',
      y2: '60',
    })
    expect(wide('line-cool')).toEqual({
      x1: '28',
      y1: '69',
      x2: '420',
      y2: '69',
    })
  })

  /** 验证圆柱端盖与体身采用不同的填充语义色。 */
  it('端盖与体身**不同色**——圆柱的立体感全在这一处', () => {
    const style = styleOf('manifold')
    const bodyFill = vecOf(style, 'frame').fill
    const capFill = vecOf(style, 'cap-left').fill
    expect(bodyFill).toEqual({ kind: 'color', color: 'var(--surface-panel)' })
    expect(capFill).toEqual({ kind: 'color', color: 'var(--surface-overlay)' })
    expect(capFill).not.toEqual(bodyFill)
    expect(vecOf(style, 'cap-right').fill).toEqual(capFill)
  })

  /** 验证圆柱体身矩形不包含圆角半径。 */
  it('体身矩形**没有圆角**：rx 恒 0，圆全靠两端的端盖压出来', () => {
    const style = styleOf('manifold')
    const rect = rectOf(vecOf(style, 'frame'))
    const drawn = geometryOf(style, 'frame', CYL_W, CYL_H)

    expect(rect.rx).toBe(0)
    expect([drawn['rx'], drawn['ry']]).toEqual(['0', '0'])
  })

  /** 验证高度变化时圆柱端盖横半径保持不变而竖半径随之缩放。 */
  it('端盖横半径**不随高走**：拉高一倍时竖半径跟着变、横半径纹丝不动', () => {
    const style = styleOf('manifold')
    const normal = geometryOf(style, 'cap-left', CYL_W, CYL_H)
    const tall = geometryOf(style, 'cap-left', CYL_W, CYL_H * 2)

    expect([normal['rx'], normal['ry']]).toEqual(['10', String(CYL_CY)])
    expect([tall['rx'], tall['ry']]).toEqual(['10', String(CYL_H)])
    expect(normal['rx']).not.toBe(normal['ry'])
  })

  /** 验证左右两端盖圆心的水平与垂直坐标位置。 */
  it('两枚端盖各压一头：圆心在 10 与 W−10、竖向都在中线上', () => {
    const style = styleOf('manifold')
    const left = geometryOf(style, 'cap-left', CYL_W, CYL_H)
    const right = geometryOf(style, 'cap-right', CYL_W, CYL_H)

    expect([left['cx'], left['cy']]).toEqual(['10', String(CYL_CY)])
    expect([right['cx'], right['cy']]).toEqual([
      String(CYL_W - 10),
      String(CYL_CY),
    ])
    expect(ellipseOf(vecOf(style, 'cap-left')).cx).not.toBe(
      ellipseOf(vecOf(style, 'cap-right')).cx,
    )
  })

  /** 验证暖冷双集管线相对垂直中线的非对称偏移位置。 */
  it('双集管线**不对称**：暖管在 cy-3、冷管在 cy+6，不是 ±3', () => {
    const style = styleOf('manifold')
    const warm = geometryOf(style, 'line-warm', CYL_W, CYL_H)
    const cool = geometryOf(style, 'line-cool', CYL_W, CYL_H)
    const warmY = Number(warm['y1'])
    const coolY = Number(cool['y1'])

    expect(warmY).toBe(CYL_CY - 3)
    expect(coolY).toBe(CYL_CY + 6)
    expect(warm['y1']).toBe(warm['y2'])
    expect(cool['y1']).toBe(cool['y2'])
    expect(CYL_CY - warmY).not.toBe(coolY - CYL_CY)
    expect(coolY - CYL_CY).not.toBe(3)
    for (const line of [warm, cool]) {
      expect([line['x1'], line['x2']]).toEqual(['14', String(CYL_W - 14)])
    }
  })

  /** 验证圆柱标题阴影使用背景色变量而非强调色。 */
  it('标题阴影取**背景色**而不是强调色，否则深色底上标题会发光', () => {
    const title = txtOf(styleOf('manifold'), 'label-natural')
    expect(title.shadows).toEqual([
      {
        id: 'title-halo',
        inset: false,
        x: 0,
        y: 0,
        blur: 4,
        spread: 0,
        color: FILL_B,
      },
    ])
    expect(title.shadows.map((shadow) => shadow.color)).not.toContain(ACCENT)
    expect(title.shadows.map((shadow) => shadow.color)).not.toContain(
      mixTransparent(ACCENT, 70),
    )
  })

  /** 验证圆柱体身、端盖与双集管线的描边颜色取值。 */
  it('四处描边色逐值取自调色板：体身 62% / 端盖 70% / 暖 60% / 冷 60%', () => {
    const style = styleOf('manifold')
    expect(onlyStroke(vecOf(style, 'frame')).color).toBe(
      `rgba(${TWIN_2D_PALETTE_RGB.water}, 0.62)`,
    )
    expect(onlyStroke(vecOf(style, 'cap-left')).color).toBe(
      `rgba(${TWIN_2D_PALETTE_RGB.water}, 0.7)`,
    )
    expect(onlyStroke(vecOf(style, 'cap-right')).color).toBe(
      `rgba(${TWIN_2D_PALETTE_RGB.water}, 0.7)`,
    )
    expect(onlyStroke(vecOf(style, 'line-warm')).color).toBe(
      `rgba(${TWIN_2D_PALETTE_RGB.steam}, 0.6)`,
    )
    expect(onlyStroke(vecOf(style, 'line-cool')).color).toBe(
      `rgba(${TWIN_2D_PALETTE_RGB.solar}, 0.6)`,
    )
  })

  /** 验证双集管线与体身端盖的线帽样式差异。 */
  it('只有双集管线是圆头，体身与端盖是平头', () => {
    const style = styleOf('manifold')
    expect(onlyStroke(vecOf(style, 'line-warm')).cap).toBe('round')
    expect(onlyStroke(vecOf(style, 'line-cool')).cap).toBe('round')
    expect(onlyStroke(vecOf(style, 'frame')).cap).toBe('butt')
    expect(onlyStroke(vecOf(style, 'cap-left')).cap).toBe('butt')
  })

  /** 验证分集水器图标的绝对定位、尺寸、层级与资源标识。 */
  it('图标贴左 7% 竖向居中、26×26 且压在 SVG 之上', () => {
    const icon = icoOf(styleOf('manifold'), 'icon')
    expect(icon.at).toEqual({
      kind: 'abs',
      left: '7%',
      right: null,
      top: '50%',
      bottom: null,
      tx: '0',
      ty: '-50%',
    })
    expect(icon.size).toEqual({ w: 26, h: 26 })
    expect(icon.z).toBe(2)
    expect(icon.src).toEqual({ kind: 'sprite', id: 'ico-vsl-manifold' })
  })

  /** 验证分集水器文字层的内缩区域、指针穿透与无间距列布局。 */
  it('文字层按 0 / 14% / 0 / 24% 内缩、不吃指针、两行无间距', () => {
    const body = boxOf(styleOf('manifold'), 'body')
    expect(body.at).toEqual({ kind: 'fill', inset: [0, '14%', 0, '24%'] })
    expect(body.pointerEvents).toBe('none')
    expect(body.z).toBe(2)
    expect(body.layout.flow).toBe('col')
    expect(body.layout.align).toBe('center')
    expect(body.layout.justify).toBe('center')
    expect(body.layout.gap).toBe(0)
  })

  /** 验证分集水器与水箱读数字距配置的差异。 */
  it('圆柱读数没有字距，罐形那一处才有 .5px', () => {
    const reading = txtOf(styleOf('manifold'), 'reading')
    expect(reading.font).toEqual({
      family: 'var(--font-digit)',
      size: 30,
      color: ACCENT,
    })
    expect(reading.font.letterSpacing).toBeUndefined()
    expect(txtOf(styleOf('water-tank'), 'reading').font.letterSpacing).toBe(0.5)
  })

  /** 验证分集水器悬停变体仅修改描边与根阴影而不位移或缩放。 */
  it('hover 把体身描边转强调色并加粗到 1.8，且不抬也不放大', () => {
    const hover = variantOf(styleOf('manifold'), 'hover')
    const stroke = strokesOf(patchOf(hover, 'frame'))[0]
    expect(stroke?.width).toBe(1.8)
    expect(stroke?.color).toBe(ACCENT)
    expect(hover.rootPatch.lift).toBeUndefined()
    expect(hover.rootPatch.scale).toBeUndefined()
    expect(rootShadowsOf(hover).map((shadow) => shadow.color)).toEqual([
      mixTransparent(ACCENT, 64),
    ])
  })

  /** 验证分集水器选中变体的描边加粗与根节点发光阴影。 */
  it('选中把体身线宽提到 2.5 并只加一层发光，没有罐形那圈 2px 实边', () => {
    const selected = variantOf(styleOf('manifold'), 'selected')
    const stroke = strokesOf(patchOf(selected, 'frame'))[0]
    expect(stroke?.width).toBe(2.5)
    expect(stroke?.color).toBe(`rgba(${TWIN_2D_PALETTE_RGB.water}, 0.62)`)
    expect(rootShadowsOf(selected)).toEqual([
      {
        id: 'halo',
        inset: false,
        x: 0,
        y: 0,
        blur: 8,
        spread: 0,
        color: ACCENT,
      },
    ])
    expect(
      rootShadowsOf(selected).map((shadow) => shadow.spread),
    ).not.toContain(2)
  })

  /** 验证分集水器报警变体仅切换危险色并保持线宽不变。 */
  it('报警只换色不加粗、不呼吸，状态点照旧脉冲', () => {
    const alarm = variantOf(styleOf('manifold'), 'alarm')
    const stroke = strokesOf(patchOf(alarm, 'frame'))[0]
    expect(stroke?.color).toBe(DANGER)
    expect(stroke?.width).toBe(1.2)
    expect(patchOf(alarm, 'frame').anim).toBeUndefined()
    expect(patchOf(alarm, 'status-dot').anim).toEqual({
      kind: 'pulse',
      durationMs: 1000,
    })
    expect(rootShadowsOf(alarm).map((shadow) => shadow.color)).toEqual([DANGER])
  })
})
