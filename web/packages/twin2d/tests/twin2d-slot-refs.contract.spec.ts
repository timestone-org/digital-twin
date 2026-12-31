/**
 * @fileoverview 验证内置预置库中槽位键、内置图标、局部渐变与变体补丁键引用均有效且无悬空契约。
 */
import { describe, expect, it } from 'vitest'

import { TWIN_2D_SPRITE_IDS } from '../src/kinds'
import { TWIN_2D_EDGE_PRESETS } from '../src/presets/edges'
import { TWIN_2D_BUILTIN_NODE_STYLES } from '../src/presets/nodes'
import {
  TWIN_2D_SENSOR_DEFS,
  TWIN_2D_SENSOR_PILLS,
  twin2dSensorIdPrefix,
  twin2dSensorSlot,
} from '../src/presets/sensors'
import {
  twin2dSlotRefs,
  twin2dStyleScope,
  twin2dWalkPrims,
} from '../src/slotRefs'
import type { Twin2dSlotScope } from '../src/slotRefs'
import type { Twin2dNodeStyle } from '../src/types'
import type { Twin2dPrim, Twin2dPrimPatch } from '../src/typesPrim'

/** 待校验的引用类别。 */
type RefKind = 'slot' | 'sprite' | 'gradient' | 'patch-key'

/** 单处引用记录及其允许取值集合。 */
interface Ref {
  kind: RefKind
  value: string
  where: string
  allowed: ReadonlySet<string>
}

/** 扫描目标及其槽位引用作用域。 */
interface Subject {
  label: string
  scope: Twin2dSlotScope
}

/**
 * 深度优先展开图元树为线性数组。
 * @param prims 待展开的图元列表
 */
function flatten(prims: readonly Twin2dPrim[]): Twin2dPrim[] {
  return twin2dWalkPrims(prims, '').map((site) => site.prim)
}

/**
 * 批量构造引用校验记录。
 * @param kind 引用类别
 * @param values 引用值列表
 * @param where 引用所在位置说明
 * @param allowed 允许的目标值集合
 */
function refsOf(
  kind: RefKind,
  values: readonly string[],
  where: string,
  allowed: ReadonlySet<string>,
): Ref[] {
  return values.map((value) => ({ kind, value, where, allowed }))
}

/**
 * 提取图元自身引用的内置图标标识。
 * @param prim 目标图元
 */
function primSprites(prim: Twin2dPrim): string[] {
  return prim.kind === 'ico' && prim.src.kind === 'sprite' ? [prim.src.id] : []
}

/**
 * 提取矢量图元填充引用的局部渐变标识记录。
 * @param prim 目标图元
 * @param where 引用所在位置说明
 */
function primGradientRef(prim: Twin2dPrim, where: string): Ref[] {
  if (prim.kind !== 'vec' || prim.fill.kind !== 'gradient') return []
  const allowed = new Set(prim.gradients.map((one) => one.id))
  return refsOf('gradient', [prim.fill.id], where, allowed)
}

/**
 * 收集扫描目标中的全部槽位键引用记录。
 * @param subject 扫描目标
 */
function slotRefsOf(subject: Subject): Ref[] {
  const allowed = new Set(subject.scope.slots.map((slot) => slot.key))
  return twin2dSlotRefs(subject.scope).map((ref) => ({
    kind: 'slot' as const,
    value: ref.key,
    where: `${subject.label} ${ref.at}`,
    allowed,
  }))
}

/**
 * 收集图元树中的图标与局部渐变引用记录。
 * @param subject 扫描目标
 * @param sprites 允许的内置图标标识集合
 */
function treeRefs(subject: Subject, sprites: ReadonlySet<string>): Ref[] {
  return flatten(subject.scope.prims).flatMap((prim) => {
    const where = `${subject.label} 图元 ${prim.id}`
    return [
      ...refsOf('sprite', primSprites(prim), where, sprites),
      ...primGradientRef(prim, where),
    ]
  })
}

/**
 * 提取图元补丁引用的内置图标标识。
 * @param patch 图元补丁对象
 */
function patchSprites(patch: Twin2dPrimPatch): string[] {
  const src = patch.src
  return src !== undefined && src.kind === 'sprite' ? [src.id] : []
}

/**
 * 提取图元补丁引用的局部渐变标识记录。
 * @param patch 图元补丁对象
 * @param prim 目标原图元
 * @param where 引用所在位置说明
 */
function patchGradientRef(
  patch: Twin2dPrimPatch,
  prim: Twin2dPrim | undefined,
  where: string,
): Ref[] {
  const fill = patch.fill
  if (fill === undefined || fill.kind !== 'gradient') return []
  const own = prim !== undefined && prim.kind === 'vec' ? prim.gradients : []
  const allowed = new Set((patch.gradients ?? own).map((one) => one.id))
  return refsOf('gradient', [fill.id], where, allowed)
}

/**
 * 收集补丁表中的补丁键、图标与渐变引用记录。
 * @param table 图元标识到补丁对象的映射
 * @param subject 扫描目标
 * @param sprites 允许的内置图标标识集合
 */
function patchTableRefs(
  table: Readonly<Record<string, Twin2dPrimPatch>>,
  subject: Subject,
  sprites: ReadonlySet<string>,
): Ref[] {
  const byId = new Map(
    flatten(subject.scope.prims).map((prim) => [prim.id, prim]),
  )
  const primIds = new Set(byId.keys())
  return Object.entries(table).flatMap(([primId, patch]) => {
    const where = `${subject.label} 补丁 ${primId}`
    return [
      ...refsOf('patch-key', [primId], where, primIds),
      ...refsOf('sprite', patchSprites(patch), where, sprites),
      ...patchGradientRef(patch, byId.get(primId), where),
    ]
  })
}

/**
 * 收集扫描目标全部变体补丁表中的引用记录。
 * @param subject 扫描目标
 * @param sprites 允许的内置图标标识集合
 */
function variantRefs(subject: Subject, sprites: ReadonlySet<string>): Ref[] {
  return subject.scope.variants.flatMap((variant) =>
    patchTableRefs(variant.patch, subject, sprites),
  )
}

/**
 * 收集单个扫描目标的全部四类引用记录。
 * @param subject 扫描目标
 * @param sprites 允许的内置图标标识集合
 */
function collectRefs(subject: Subject, sprites: ReadonlySet<string>): Ref[] {
  return [
    ...slotRefsOf(subject),
    ...treeRefs(subject, sprites),
    ...variantRefs(subject, sprites),
  ]
}

/**
 * 过滤出目标值不在允许集合内的悬空引用描述。
 * @param refs 待检查的引用记录列表
 */
function danglingIn(refs: readonly Ref[]): string[] {
  return refs
    .filter((ref) => !ref.allowed.has(ref.value))
    .map((ref) => `${ref.where}: ${ref.kind} → ${ref.value}`)
}

const KNOWN_SPRITES: ReadonlySet<string> = new Set<string>(TWIN_2D_SPRITE_IDS) // 已知内置图标标识集合

/**
 * 将节点样式包装为扫描目标对象。
 * @param style 节点样式定义
 */
function subjectOfStyle(style: Twin2dNodeStyle): Subject {
  return { label: `样式 ${style.id}`, scope: twin2dStyleScope(style) }
}

const NODE_STYLES: readonly Twin2dNodeStyle[] = TWIN_2D_BUILTIN_NODE_STYLES // 内置节点样式清单

// 内置传感器药丸对应的扫描目标列表
const SENSOR_SUBJECTS: readonly Subject[] = TWIN_2D_SENSOR_DEFS.map(
  (def): Subject => {
    const pillId = `${twin2dSensorIdPrefix(def)}-pill`
    const pill = TWIN_2D_SENSOR_PILLS.find((one) => one.id === pillId)
    if (pill === undefined) throw new Error(`没有传感器药丸 ${pillId}`)
    return {
      label: `传感器 ${def.id}`,
      scope: {
        prims: [pill],
        primsField: 'prims',
        slots: [twin2dSensorSlot(def)],
        variants: [],
        patch: {},
      },
    }
  },
)

// 全部待扫描对象清单
const SUBJECTS: readonly Subject[] = [
  ...NODE_STYLES.map(subjectOfStyle),
  ...SENSOR_SUBJECTS,
]

// 全量引用记录汇总
const ALL_REFS: readonly Ref[] = SUBJECTS.flatMap((subject) =>
  collectRefs(subject, KNOWN_SPRITES),
)

/**
 * 统计全量引用中指定类别的条目数量。
 * @param kind 引用类别
 */
function countOf(kind: RefKind): number {
  return ALL_REFS.filter((ref) => ref.kind === kind).length
}

/** 验证预置库全部对象均不存在悬空引用。 */
describe('预置库零悬空', () => {
  /** 验证单个扫描对象的全部引用均有效。 */
  it.each(SUBJECTS)('$label 的每一处引用都指得到东西', (subject) => {
    expect(danglingIn(collectRefs(subject, KNOWN_SPRITES))).toEqual([])
  })

  /** 验证所有槽键引用均指向作用域内声明的槽位。 */
  it('槽键：`txt` 来源、显示条件、变体条件与派生算式引到的都在本样式的 slots 里', () => {
    expect(danglingIn(ALL_REFS.filter((ref) => ref.kind === 'slot'))).toEqual(
      [],
    )
  })

  /** 验证所有图标引用均属于内置图标标识集合。 */
  it('sprite id：图元与变体补丁换上去的都在 TWIN_2D_SPRITE_IDS 里', () => {
    expect(danglingIn(ALL_REFS.filter((ref) => ref.kind === 'sprite'))).toEqual(
      [],
    )
  })

  /** 验证所有局部渐变引用均定义在所属图元内。 */
  it('渐变 id：`vec` 的填充引到的都在本图元的 gradients 里', () => {
    expect(
      danglingIn(ALL_REFS.filter((ref) => ref.kind === 'gradient')),
    ).toEqual([])
  })

  /** 验证所有变体补丁键均指向真实存在的图元标识。 */
  it('补丁的键都指向真实存在的图元 id', () => {
    expect(
      danglingIn(ALL_REFS.filter((ref) => ref.kind === 'patch-key')),
    ).toEqual([])
  })

  /** 验证四类引用汇总无任何悬空项。 */
  it('四类合起来一条悬空都没有', () => {
    expect(danglingIn(ALL_REFS)).toEqual([])
  })
})

/** 验证预置连线样式集合的标识与结构边界。 */
describe('预置连线', () => {
  /** 验证五条预置连线样式的标识列表。 */
  it('5 条预置连线样式的 id 就是那五种能流', () => {
    expect(TWIN_2D_EDGE_PRESETS.map((edge) => edge.id)).toEqual([
      'waste-heat',
      'steam',
      'air',
      'solar',
      'water',
    ])
  })

  /** 验证预置连线样式不包含图元树、槽位或变体字段。 */
  it('连线样式一处槽键/图标/渐变引用都没有，四类检查与它无关', () => {
    const fields = TWIN_2D_EDGE_PRESETS.map((edge) => Object.keys(edge).sort())
    const first = fields[0] ?? []

    expect(first).not.toContain('prims')
    expect(first).not.toContain('slots')
    expect(first).not.toContain('variants')
    expect(fields.every((keys) => keys.join() === first.join())).toBe(true)
  })
})

/** 验证引用扫描器自身的覆盖面与违例检出能力。 */
describe('扫描器自检', () => {
  /** 验证扫描对象列表完整覆盖全部内置节点样式与传感器药丸。 */
  it('确实遍历到了 19 个节点样式 + 4 枚传感器，一个都没漏', () => {
    expect(NODE_STYLES.map((style) => style.id)).toEqual([
      'waste-heat-source',
      'steam-source',
      'air-source',
      'solar-source',
      'water-tank',
      'manifold',
      'bath-terminal',
      'heating-terminal',
      'ac-terminal',
      'heat-exchanger',
      'label',
      'circuit-resistor',
      'circuit-capacitor',
      'circuit-inductor',
      'circuit-diode',
      'circuit-switch',
      'circuit-ground',
      'circuit-source',
      'circuit-junction',
    ])
    expect(SUBJECTS.length).toBe(23)
  })

  /** 验证主要引用类别均采集到有效引用条目。 */
  it('三类引用各自都数出了不止一处——空转的扫描器也会「零悬空」', () => {
    expect(countOf('slot')).toBeGreaterThan(0)
    expect(countOf('sprite')).toBeGreaterThan(0)
    expect(countOf('patch-key')).toBeGreaterThan(0)
    expect(ALL_REFS.length).toBeGreaterThan(0)
  })

  /** 验证清空已知图标集合后所有图标引用均被检出为悬空。 */
  it('把已知 sprite 集合抽空，sprite 那一类整片报违例', () => {
    const empty: ReadonlySet<string> = new Set<string>()
    const refs = SUBJECTS.flatMap((subject) => collectRefs(subject, empty))
    const sprites = refs.filter((ref) => ref.kind === 'sprite')

    expect(sprites.length).toBe(countOf('sprite'))
    expect(danglingIn(sprites).length).toBe(sprites.length)
  })

  /** 验证重命名全部槽位键后所有槽键引用均被检出为悬空。 */
  it('把槽位的键整体改名，槽键那一类整片报违例', () => {
    const stripped = SUBJECTS.map((subject) => ({
      ...subject,
      scope: {
        ...subject.scope,
        slots: subject.scope.slots.map((slot) => ({
          ...slot,
          key: `x-${slot.key}`,
        })),
      },
    }))
    const refs = stripped.flatMap((subject) =>
      collectRefs(subject, KNOWN_SPRITES),
    )
    const slots = refs.filter((ref) => ref.kind === 'slot')

    expect(slots.length).toBe(countOf('slot'))
    expect(danglingIn(slots).length).toBe(slots.length)
  })

  /** 验证构造包含四类悬空引用的样本时扫描器逐条报告全部违例。 */
  it('喂一份四类全悬空的假样式，四条违例一条不少地报出来', () => {
    const bad: Subject = {
      label: '假样式',
      scope: {
        primsField: 'prims',
        slots: [],
        patch: {},
        prims: [
          {
            kind: 'vec',
            id: 'body',
            coord: 'px',
            shape: { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 },
            fill: { kind: 'gradient', id: '没这个渐变' },
            strokes: [],
            gradients: [],
            stretch: false,
            at: { kind: 'flow' },
            size: { w: 'auto', h: 'auto' },
            minWidth: null,
            maxWidth: null,
            z: 0,
            opacity: 1,
            hidden: false,
            when: { kind: 'has', slots: ['没这个槽'], mode: 'any' },
            anim: null,
            transition: null,
            rotate: 0,
            scale: 1,
            transformOrigin: '50% 50%',
            pointerEvents: 'auto',
            keepUpright: false,
          },
        ],
        variants: [
          {
            id: 'v',
            when: {
              kind: 'slot',
              slot: '也没这个槽',
              op: 'gt',
              value: 1,
              value2: null,
            },
            patch: { 没这个图元: {} },
            rootPatch: {},
          },
        ],
      },
    }

    expect(danglingIn(collectRefs(bad, KNOWN_SPRITES)).sort()).toEqual([
      '假样式 prims[0].when.slots[0]: slot → 没这个槽',
      '假样式 variants[0].when.slot: slot → 也没这个槽',
      '假样式 图元 body: gradient → 没这个渐变',
      '假样式 补丁 没这个图元: patch-key → 没这个图元',
    ])
  })
})
