/**
 * @fileoverview 遍历样式或节点作用域内全部槽位引用的统一工具。
 */
import { TWIN_2D_MAX_EXPR_DEPTH } from './constants'
import type {
  Twin2dCondition,
  Twin2dExpr,
  Twin2dPrim,
  Twin2dPrimPatch,
} from './typesPrim'
import type {
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dSlot,
  Twin2dVariant,
} from './types'

/** 槽位引用记录，包含槽位键与相对作用域根的字段路径。 */
export interface Twin2dSlotRef {
  key: string
  at: string
}

/** 图元位置记录，包含图元节点与相对作用域根的字段路径。 */
export interface Twin2dPrimSite {
  prim: Twin2dPrim
  at: string
}

/** 槽位引用作用域定义。 */
export interface Twin2dSlotScope {
  /** 图元列表。 */
  prims: readonly Twin2dPrim[]
  /** 图元集合字段名。 */
  primsField: 'prims' | 'layers'
  /** 槽位定义列表。 */
  slots: readonly Twin2dSlot[]
  variants: readonly Twin2dVariant[]
  /** 节点级图元覆盖补丁表。 */
  patch: Readonly<Record<string, Twin2dPrimPatch>>
}

/**
 * 深度优先遍历并展平图元树。
 * @param prims 图元树列表
 * @param at 图元树在文档中的字段路径前缀
 */
export function twin2dWalkPrims(
  prims: readonly Twin2dPrim[],
  at: string,
): Twin2dPrimSite[] {
  return prims.flatMap((prim, index) => {
    const here = `${at}[${index}]`
    const site: Twin2dPrimSite = { prim, at: here }
    if (prim.kind !== 'box') return [site]
    return [site, ...twin2dWalkPrims(prim.children, `${here}.children`)]
  })
}

/**
 * 提取单个条件中引用的槽位键列表。
 * @param cond 显示条件或变体条件
 * @param at 条件字段路径
 */
function condRefs(
  cond: Twin2dCondition | null | undefined,
  at: string,
): Twin2dSlotRef[] {
  if (cond === null || cond === undefined) return []
  switch (cond.kind) {
    case 'slot':
      return [{ key: cond.slot, at: `${at}.slot` }]
    case 'has':
      return cond.slots.map((key, index) => ({
        key,
        at: `${at}.slots[${index}]`,
      }))
    case 'not':
      return condRefs(cond.of, `${at}.of`)
    default:
      return []
  }
}

/**
 * 提取派生表达式中引用的全部槽位键。
 * @param expr 派生槽位表达式
 * @param at 表达式字段路径
 */
export function twin2dExprSlotRefs(
  expr: Twin2dExpr,
  at: string,
): Twin2dSlotRef[] {
  return exprRefsAt(expr, at, 0)
}

/**
 * 按当前递归深度收集表达式中的槽位引用。
 * @param expr 派生槽位表达式
 * @param at 表达式字段路径
 * @param depth 当前递归深度
 */
function exprRefsAt(
  expr: Twin2dExpr,
  at: string,
  depth: number,
): Twin2dSlotRef[] {
  if (depth >= TWIN_2D_MAX_EXPR_DEPTH) return []
  switch (expr.kind) {
    case 'slot':
      return [{ key: expr.slot, at: `${at}.slot` }]
    case 'ratio':
      return [
        ...exprRefsAt(expr.num, `${at}.num`, depth + 1),
        ...exprRefsAt(expr.den, `${at}.den`, depth + 1),
      ]
    case 'scale':
      return exprRefsAt(expr.of, `${at}.of`, depth + 1)
    case 'first':
    case 'sum':
    case 'join':
      return expr.of.flatMap((item, index) =>
        exprRefsAt(item, `${at}.of[${index}]`, depth + 1),
      )
    default:
      return []
  }
}

/**
 * 提取单个图元引用的槽位键列表。
 * @param site 图元节点与字段路径
 */
function primRefs(site: Twin2dPrimSite): Twin2dSlotRef[] {
  const prim = site.prim
  const fromWhen = condRefs(prim.when, `${site.at}.when`)
  if (prim.kind !== 'txt' || prim.src.kind !== 'slot') return fromWhen
  return [...fromWhen, { key: prim.src.slot, at: `${site.at}.src.slot` }]
}

/**
 * 提取单个图元覆盖补丁引用的槽位键列表。
 * @param patch 图元覆盖补丁
 * @param at 补丁字段路径
 */
function patchRefs(patch: Twin2dPrimPatch, at: string): Twin2dSlotRef[] {
  const src = patch.src
  const fromWhen = condRefs(patch.when, `${at}.when`)
  if (src === undefined || src.kind !== 'slot') return fromWhen
  return [...fromWhen, { key: src.slot, at: `${at}.src.slot` }]
}

/**
 * 提取图元补丁表中引用的全部槽位键。
 * @param table 图元补丁映射表
 * @param at 补丁表字段路径
 */
function tableRefs(
  table: Readonly<Record<string, Twin2dPrimPatch>>,
  at: string,
): Twin2dSlotRef[] {
  return Object.entries(table).flatMap(([primId, patch]) =>
    patchRefs(patch, `${at}.${primId}`),
  )
}

/**
 * 收集作用域内所有静态可达的槽位引用。
 * @param scope 待扫描的槽位引用作用域
 */
export function twin2dSlotRefs(scope: Twin2dSlotScope): Twin2dSlotRef[] {
  const sites = twin2dWalkPrims(scope.prims, scope.primsField)
  const fromExprs = scope.slots.flatMap((slot, index) =>
    slot.expr === null
      ? []
      : twin2dExprSlotRefs(slot.expr, `slots[${index}].expr`),
  )
  const fromVariants = scope.variants.flatMap((variant, index) => [
    ...condRefs(variant.when, `variants[${index}].when`),
    ...tableRefs(variant.patch, `variants[${index}].patch`),
  ])
  return [
    ...sites.flatMap((site) => primRefs(site)),
    ...fromExprs,
    ...fromVariants,
    ...tableRefs(scope.patch, 'patch'),
  ]
}

/**
 * 构造节点样式对应的槽位引用作用域。
 * @param style 节点样式
 */
export function twin2dStyleScope(style: Twin2dNodeStyle): Twin2dSlotScope {
  return {
    prims: style.prims,
    primsField: 'prims',
    slots: style.slots,
    variants: style.variants,
    patch: {},
  }
}

/**
 * 构造节点实例对应的槽位引用作用域。
 * @param node 节点实例
 */
export function twin2dNodeScope(node: Twin2dNode): Twin2dSlotScope {
  return {
    prims: node.layers,
    primsField: 'layers',
    slots: node.slots,
    variants: [],
    patch: node.patch,
  }
}
