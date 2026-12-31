/**
 * @fileoverview 变体求值工具，负责条件判定、筛选命中变体并将补丁浅合并到图元树。
 */
import { isPresent } from './format'
import { TWIN_2D_TXT_SRC_KINDS } from './kinds'
import { trimmedString } from './sanitize'
import type { Twin2dSlotValues } from './expr'
import type {
  Twin2dHasMode,
  Twin2dNodeField,
  Twin2dState,
  Twin2dStatus,
  Twin2dThresholdOp,
} from './kinds'
import type { Twin2dNode, Twin2dVariant } from './types'
import type {
  Twin2dBoxPrim,
  Twin2dCondition,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dRootPatch,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
  Twin2dVecPrim,
} from './typesPrim'

/** 变体条件求值上下文。 */
export interface Twin2dVariantCtx {
  /** 当前激活的交互态集合。 */
  states: ReadonlySet<Twin2dState>
  /** 已解析的节点状态，null 表示无状态。 */
  status: Twin2dStatus | null
  /** 节点自定义标签映射。 */
  tags: ReadonlyMap<string, string>
  /** 槽位键到实时读数的映射。 */
  slots: Twin2dSlotValues
  /** 节点闭合字段取值映射。 */
  fields: ReadonlyMap<Twin2dNodeField, string>
}

/**
 * 提取节点可供字段条件匹配的字段映射。
 * @param node 节点实例
 */
export function nodeFields(
  node: Twin2dNode,
): ReadonlyMap<Twin2dNodeField, string> {
  return new Map<Twin2dNodeField, string>([
    ['labelPos', node.labelPos],
    ['badge', node.badge],
    ['badgeShape', node.badgeShape],
  ])
}

/** 变体应用之后的图元树与节点根覆盖。 */
export interface Twin2dVariantResult {
  prims: readonly Twin2dPrim[]
  root: Twin2dRootPatch
}

// 单界数值比较操作符映射
const COMPARATORS: Partial<
  Record<Twin2dThresholdOp, (value: number, bound: number) => boolean>
> = {
  lt: (value, bound) => value < bound,
  lte: (value, bound) => value <= bound,
  gt: (value, bound) => value > bound,
  gte: (value, bound) => value >= bound,
  eq: (value, bound) => value === bound,
  neq: (value, bound) => value !== bound,
}

// 文本来源类型集合
const TXT_SRC_KINDS: ReadonlySet<string> = new Set<string>(
  TWIN_2D_TXT_SRC_KINDS,
)

/** 槽位阈值条件类型。 */
type SlotCondition = Extract<Twin2dCondition, { kind: 'slot' }>

/**
 * 判断槽位读数是否满足阈值条件。
 * @param cond 槽位条件
 * @param values 槽位读数映射
 */
function matchSlot(cond: SlotCondition, values: Twin2dSlotValues): boolean {
  const value = values.get(cond.slot)
  if (!isPresent(value) || cond.value === null) return false
  const compare = COMPARATORS[cond.op]
  if (compare !== undefined) return compare(value, cond.value)
  if (cond.value2 === null) return false
  const low = Math.min(cond.value, cond.value2)
  const high = Math.max(cond.value, cond.value2)
  return cond.op === 'between'
    ? value >= low && value <= high
    : value < low || value > high
}

/**
 * 判断原始槽位值是否存在有效数据。
 * @param raw 原始槽位读数
 */
function hasSlotValue(raw: unknown): boolean {
  return isPresent(raw) || trimmedString(raw) !== ''
}

/**
 * 判断给定槽位列表是否满足存在性条件。
 * @param slots 目标槽位键列表
 * @param mode 匹配模式
 * @param values 槽位读数映射
 */
function matchHas(
  slots: readonly string[],
  mode: Twin2dHasMode,
  values: Twin2dSlotValues,
): boolean {
  /**
   * 检查单个槽位键是否有有效值。
   * @param key 槽位键
   */
  const present = (key: string): boolean => hasSlotValue(values.get(key))
  return mode === 'all' ? slots.every(present) : slots.some(present)
}

/**
 * 判断节点闭合字段是否满足条件。
 * @param field 字段名称
 * @param test 判定方式
 * @param wanted 允许值列表
 * @param fields 节点字段映射
 */
function matchField(
  field: Twin2dNodeField,
  test: 'in' | 'present',
  wanted: readonly string[],
  fields: ReadonlyMap<Twin2dNodeField, string>,
): boolean {
  const value = fields.get(field) ?? ''
  return test === 'present' ? value !== '' : wanted.includes(value)
}

/**
 * 判断节点自定义标签是否命中目标值列表。
 * @param key 标签键
 * @param wanted 允许值列表
 * @param tags 节点标签映射
 */
function matchTag(
  key: string,
  wanted: readonly string[],
  tags: ReadonlyMap<string, string>,
): boolean {
  const value = tags.get(key)
  return value !== undefined && wanted.includes(value)
}

/**
 * 判断单条变体条件是否成立。
 * @param cond 变体条件
 * @param ctx 求值上下文
 */
export function evalCondition(
  cond: Twin2dCondition,
  ctx: Twin2dVariantCtx,
): boolean {
  switch (cond.kind) {
    case 'state':
      return ctx.states.has(cond.state)
    case 'status':
      return ctx.status !== null && cond.in.includes(ctx.status)
    case 'tag':
      return matchTag(cond.key, cond.in, ctx.tags)
    case 'slot':
      return matchSlot(cond, ctx.slots)
    case 'has':
      return matchHas(cond.slots, cond.mode, ctx.slots)
    case 'field':
      return matchField(cond.field, cond.test, cond.in, ctx.fields)
    case 'not':
      return !evalCondition(cond.of, ctx)
  }
}

/**
 * 筛选当前上下文下命中的变体列表并保持文档顺序。
 * @param variants 变体列表
 * @param ctx 求值上下文
 */
export function activeVariants(
  variants: readonly Twin2dVariant[],
  ctx: Twin2dVariantCtx,
): Twin2dVariant[] {
  return variants.filter((variant) => evalCondition(variant.when, ctx))
}

// 四种图元共有的可补丁键
const BASE_KEYS = [
  'at',
  'size',
  'minWidth',
  'maxWidth',
  'z',
  'opacity',
  'hidden',
  'when',
  'anim',
  'transition',
  'rotate',
  'scale',
  'transformOrigin',
  'pointerEvents',
  'keepUpright',
] as const

// 盒图元独有的可补丁键
const BOX_KEYS = [
  'layout',
  'fills',
  'border',
  'radius',
  'shadows',
  'backdropBlur',
  'clip',
  'cursor',
] as const

// 矢量图元独有的可补丁键
const VEC_KEYS = [
  'coord',
  'shape',
  'fill',
  'strokes',
  'gradients',
  'stretch',
] as const

// 图标图元独有的可补丁键
const ICO_KEYS = ['color'] as const

// 文本图元独有的可补丁键
const TXT_KEYS = [
  'font',
  'lineHeight',
  'align',
  'baseline',
  'nowrap',
  'ellipsis',
  'titleAttr',
  'shadows',
  'outline',
] as const

/**
 * 从补丁对象中提取指定键集合里已定义的字段。
 * @param patch 图元补丁
 * @param keys 允许提取的键列表
 */
function pickKeys<K extends keyof Twin2dPrimPatch>(
  patch: Twin2dPrimPatch,
  keys: readonly K[],
): Partial<Pick<Twin2dPrimPatch, K>> {
  const picked: Partial<Pick<Twin2dPrimPatch, K>> = {}
  for (const key of keys) {
    const value = patch[key]
    if (value !== undefined) picked[key] = value
  }
  return picked
}

/**
 * 判断来源对象是否属于文本来源类型。
 * @param src 图标或文本来源对象
 */
function isTxtSrc(src: Twin2dIcoSrc | Twin2dTxtSrc): src is Twin2dTxtSrc {
  return TXT_SRC_KINDS.has(src.kind)
}

/**
 * 提取适用于图标图元的来源补丁字段。
 * @param patch 图元补丁
 */
function icoSrcPatch(patch: Twin2dPrimPatch): { src?: Twin2dIcoSrc } {
  const src = patch.src
  if (src === undefined || isTxtSrc(src)) return {}
  return { src }
}

/**
 * 提取适用于文本图元的来源补丁字段。
 * @param patch 图元补丁
 */
function txtSrcPatch(patch: Twin2dPrimPatch): { src?: Twin2dTxtSrc } {
  const src = patch.src
  if (src === undefined || !isTxtSrc(src)) return {}
  return { src }
}

/**
 * 将补丁浅合并到盒图元上。
 * @param prim 原盒图元
 * @param patch 图元补丁
 */
function patchedBox(
  prim: Twin2dBoxPrim,
  patch: Twin2dPrimPatch,
): Twin2dBoxPrim {
  return {
    ...prim,
    ...pickKeys(patch, BASE_KEYS),
    ...pickKeys(patch, BOX_KEYS),
  }
}

/**
 * 将补丁浅合并到叶子图元上。
 * @param prim 原叶子图元
 * @param patch 图元补丁
 */
function patchedLeaf(
  prim: Twin2dVecPrim | Twin2dIcoPrim | Twin2dTxtPrim,
  patch: Twin2dPrimPatch,
): Twin2dPrim {
  const base = pickKeys(patch, BASE_KEYS)
  switch (prim.kind) {
    case 'vec':
      return { ...prim, ...base, ...pickKeys(patch, VEC_KEYS) }
    case 'ico':
      return {
        ...prim,
        ...base,
        ...pickKeys(patch, ICO_KEYS),
        ...icoSrcPatch(patch),
      }
    case 'txt':
      return {
        ...prim,
        ...base,
        ...pickKeys(patch, TXT_KEYS),
        ...txtSrcPatch(patch),
      }
  }
}

/**
 * 合并单个图元节点及其子树的补丁。
 * @param prim 图元节点
 * @param patches 按图元 id 索引的补丁表
 */
function patchedNode(
  prim: Twin2dPrim,
  patches: ReadonlyMap<string, Twin2dPrimPatch>,
): Twin2dPrim {
  const patch = patches.get(prim.id)
  if (prim.kind !== 'box') {
    return patch === undefined ? prim : patchedLeaf(prim, patch)
  }
  const children = patchedTree(prim.children, patches)
  const self = patch === undefined ? prim : patchedBox(prim, patch)
  return children === prim.children ? self : { ...self, children }
}

/**
 * 对图元列表应用补丁表。
 * @param prims 图元列表
 * @param patches 按图元 id 索引的补丁表
 */
function patchedTree(
  prims: readonly Twin2dPrim[],
  patches: ReadonlyMap<string, Twin2dPrimPatch>,
): readonly Twin2dPrim[] {
  let changed = false
  const next = prims.map((prim) => {
    const one = patchedNode(prim, patches)
    if (one !== prim) changed = true
    return one
  })
  return changed ? next : prims
}

/**
 * 按顺序合并多个命中变体的图元补丁映射。
 * @param hits 命中的变体列表
 */
function mergedPatches(
  hits: readonly Twin2dVariant[],
): ReadonlyMap<string, Twin2dPrimPatch> {
  const merged = new Map<string, Twin2dPrimPatch>()
  for (const variant of hits) {
    for (const [primId, patch] of Object.entries(variant.patch)) {
      const prev = merged.get(primId)
      merged.set(primId, prev === undefined ? patch : { ...prev, ...patch })
    }
  }
  return merged
}

/**
 * 按顺序合并多个命中变体的节点根覆盖配置。
 * @param hits 命中的变体列表
 */
function mergedRoot(hits: readonly Twin2dVariant[]): Twin2dRootPatch {
  let root: Twin2dRootPatch = {}
  for (const variant of hits) root = { ...root, ...variant.rootPatch }
  return root
}

/**
 * 应用所有命中的变体补丁并返回更新后的图元树与节点根覆盖。
 * @param prims 初始图元树
 * @param variants 变体列表
 * @param ctx 求值上下文
 */
export function applyVariants(
  prims: readonly Twin2dPrim[],
  variants: readonly Twin2dVariant[],
  ctx: Twin2dVariantCtx,
): Twin2dVariantResult {
  const hits = activeVariants(variants, ctx)
  return {
    prims: patchedTree(prims, mergedPatches(hits)),
    root: mergedRoot(hits),
  }
}
