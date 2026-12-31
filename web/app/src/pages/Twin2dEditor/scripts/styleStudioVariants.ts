/**
 * @fileoverview 节点样式工作台的变体录制纯算子，提供预置模板、条件标签、
 * 预览态联动以及基准图元与变体补丁的合并与最小差集计算。
 */
import { TWIN_2D_STATUSES, applyVariants } from '@dt/twin2d'
import type {
  Twin2dCondition,
  Twin2dNodeField,
  Twin2dNodeStyle,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dState,
  Twin2dStatus,
  Twin2dThresholdOp,
  Twin2dVariant,
  Twin2dVariantCtx,
} from '@dt/twin2d'

import { findTwin2dPrim } from './primOps'
import type { Twin2dVariantSeed } from './styleOps'

/** 快速新建变体的常用预置模板。 */
export interface Twin2dVariantPreset {
  key: string
  label: string
  seed: Twin2dVariantSeed
}

/** 进入某条变体录制时同步给画布模拟条的状态与交互态。 */
export interface Twin2dVariantPreviewSync {
  status: Twin2dStatus | ''
  states: readonly Twin2dState[]
}

// 常用状态与交互态变体快捷模板
export const STUDIO_VARIANT_PRESETS: readonly Twin2dVariantPreset[] =
  Object.freeze([
    {
      key: 'alarm',
      label: '报警态',
      seed: { when: { kind: 'status', in: ['alarm'] } },
    },
    {
      key: 'warning',
      label: '告警态',
      seed: { when: { kind: 'status', in: ['warning'] } },
    },
    {
      key: 'offline',
      label: '离线态',
      seed: { when: { kind: 'status', in: ['offline'] } },
    },
    {
      key: 'hover',
      label: '悬停态',
      seed: { when: { kind: 'state', state: 'hover' } },
    },
    {
      key: 'selected',
      label: '选中态',
      seed: { when: { kind: 'state', state: 'selected' } },
    },
  ])

// 节点运行状态简短中文映射
const STATUS_SHORT: Readonly<Record<Twin2dStatus, string>> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警',
}

// 节点交互态简短中文映射
const STATE_SHORT: Readonly<Record<Twin2dState, string>> = {
  hover: '悬停',
  selected: '选中',
  alarm: '报警态',
  active: '活跃',
  flipped: '镜像',
}

// 阈值比较运算符简短标签映射
const OP_SHORT: Readonly<Record<Twin2dThresholdOp, string>> = {
  lt: '<',
  lte: '≤',
  gt: '>',
  gte: '≥',
  between: '区间',
  outside: '区外',
  eq: '=',
  neq: '≠',
}

// 节点字段中文名称映射
const FIELD_SHORT: Readonly<Record<Twin2dNodeField, string>> = {
  labelPos: '名称',
  badge: '角标',
  badgeShape: '角标形',
}

// 节点字段枚举值简短中文映射
const FIELD_VALUE_SHORT: Readonly<Record<string, string>> = {
  top: '上',
  bottom: '下',
  left: '左',
  right: '右',
  inside: '内',
  none: '隐',
  pill: '胶囊',
  dot: '圆点',
  square: '方形',
}

// 录制期强制命中的合成条件
const RECORDING_ALWAYS_MATCH: Twin2dCondition = {
  kind: 'not',
  of: { kind: 'tag', key: '__studio_rec__', in: ['1'] },
}

// 录制补丁合并时使用的空变体上下文
const EMPTY_VARIANT_CTX: Twin2dVariantCtx = {
  states: new Set(),
  status: null,
  tags: new Map(),
  slots: new Map(),
  fields: new Map(),
}

// 所有图元共有的可补丁键
const BASE_PATCH_KEYS = [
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

// 盒图元专属可补丁键
const BOX_PATCH_KEYS = [
  'layout',
  'fills',
  'border',
  'radius',
  'shadows',
  'backdropBlur',
  'clip',
  'cursor',
] as const

// 矢量图元专属可补丁键
const VEC_PATCH_KEYS = [
  'coord',
  'shape',
  'fill',
  'strokes',
  'gradients',
  'stretch',
] as const

const ICO_PATCH_KEYS = ['color', 'src'] as const // 图标图元专属可补丁键

// 文本图元专属可补丁键
const TXT_PATCH_KEYS = [
  'src',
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
 * 把变体条件转为顶栏胶囊用的简短中文标签。
 * @param cond 变体命中条件
 */
export function variantConditionLabel(cond: Twin2dCondition): string {
  switch (cond.kind) {
    case 'status':
      return cond.in.map((s) => STATUS_SHORT[s]).join('/') || '状态(空)'
    case 'state':
      return STATE_SHORT[cond.state]
    case 'slot':
      return `${cond.slot || '槽'} ${OP_SHORT[cond.op]} ${cond.value ?? '?'}`
    case 'has':
      return `有槽(${cond.slots.length})`
    case 'tag':
      return `${cond.key || '标签'}=${cond.in.join('/') || '?'}`
    case 'field': {
      const name = FIELD_SHORT[cond.field]
      if (cond.test === 'present') return `有${name}`
      const values = cond.in.map((v) => FIELD_VALUE_SHORT[v] ?? v).join('/')
      return values === '' ? name : `${name}=${values}`
    }
    case 'not':
      return `非(${variantConditionLabel(cond.of)})`
  }
}

/**
 * 生成变体胶囊的展示名。
 * @param variant 变体定义
 */
export function variantDisplayLabel(variant: Twin2dVariant): string {
  return variantConditionLabel(variant.when)
}

/**
 * 推导进入录制时应同步到预览条的状态与交互态。
 * @param variant 当前录制的变体
 */
export function previewForVariant(
  variant: Twin2dVariant,
): Twin2dVariantPreviewSync {
  const cond = variant.when
  if (cond.kind === 'status') {
    return { status: cond.in[0] ?? '', states: [] }
  }
  if (cond.kind === 'state') {
    return { status: '', states: [cond.state] }
  }
  if (cond.kind === 'not' && cond.of.kind === 'status') {
    const excluded = cond.of.in
    const other = TWIN_2D_STATUSES.find((s) => !excluded.includes(s)) ?? ''
    return { status: other, states: [] }
  }
  return { status: '', states: [] }
}

/**
 * 将录制变体的补丁应用到基准图元树，得到预览生效的图元树。
 * @param prims 基准图元树
 * @param variant 正在录制的变体
 */
export function applyRecordingVariantPrims(
  prims: readonly Twin2dPrim[],
  variant: Twin2dVariant,
): readonly Twin2dPrim[] {
  const forced: Twin2dVariant = { ...variant, when: RECORDING_ALWAYS_MATCH }
  return applyVariants(prims, [forced], EMPTY_VARIANT_CTX).prims
}

/**
 * 构造录制态画布使用的临时样式，使当前变体在画布上持续生效。
 * @param base 基准节点样式
 * @param variant 正在录制的变体
 */
export function recordingCanvasStyle(
  base: Twin2dNodeStyle,
  variant: Twin2dVariant,
): Twin2dNodeStyle {
  return {
    ...base,
    prims: applyRecordingVariantPrims(base.prims, variant),
    variants: [
      {
        id: variant.id,
        when: RECORDING_ALWAYS_MATCH,
        patch: {},
        rootPatch: variant.rootPatch,
      },
    ],
  }
}

/**
 * 计算单枚基准图元叠入录制变体补丁后的生效图元。
 * @param base 基准图元
 * @param patch 该图元在当前变体上的补丁
 */
export function effectivePrimForVariant(
  base: Twin2dPrim,
  patch: Twin2dPrimPatch | undefined,
): Twin2dPrim {
  if (patch === undefined || Object.keys(patch).length === 0) return base
  const synthetic: Twin2dVariant = {
    id: '__rec__',
    when: RECORDING_ALWAYS_MATCH,
    patch: { [base.id]: patch },
    rootPatch: {},
  }
  return applyVariants([base], [synthetic], EMPTY_VARIANT_CTX).prims[0] ?? base
}

/**
 * 判断值是否为非数组普通对象。
 * @param value 待判断的值
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 深度比较两个值是否相等。
 * @param a 左侧比较值
 * @param b 右侧比较值
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length && a.every((item, idx) => sameValue(item, b[idx]))
    )
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  return keysA.every(
    (key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]),
  )
}

/**
 * 提取两个对象在指定键集合内发生变化的属性。
 * @param base 基准对象
 * @param edited 编辑后对象
 * @param keys 参与比较的键列表
 */
function diffKeys<
  K extends keyof Twin2dPrimPatch,
  T extends { readonly [P in K]: Twin2dPrimPatch[P] },
>(base: T, edited: T, keys: readonly K[]): Partial<Pick<Twin2dPrimPatch, K>> {
  const picked: Partial<Pick<Twin2dPrimPatch, K>> = {}
  for (const key of keys) {
    if (!sameValue(base[key], edited[key])) {
      picked[key] = edited[key]
    }
  }
  return picked
}

/**
 * 对比基准图元与编辑后图元，产出最小差异补丁。
 * @param base 基准图元
 * @param edited 录制态编辑后的图元
 */
export function diffPrimToPatch(
  base: Twin2dPrim,
  edited: Twin2dPrim,
): Twin2dPrimPatch {
  if (base.kind !== edited.kind) return {}
  const baseDiff = diffKeys(base, edited, BASE_PATCH_KEYS)
  if (base.kind === 'box' && edited.kind === 'box') {
    return { ...baseDiff, ...diffKeys(base, edited, BOX_PATCH_KEYS) }
  }
  if (base.kind === 'vec' && edited.kind === 'vec') {
    return { ...baseDiff, ...diffKeys(base, edited, VEC_PATCH_KEYS) }
  }
  if (base.kind === 'ico' && edited.kind === 'ico') {
    return { ...baseDiff, ...diffKeys(base, edited, ICO_PATCH_KEYS) }
  }
  if (base.kind === 'txt' && edited.kind === 'txt') {
    return { ...baseDiff, ...diffKeys(base, edited, TXT_PATCH_KEYS) }
  }
  return baseDiff
}

/**
 * 把某枚图元的补丁写进变体；补丁为空对象时自动移除该图元条目，避免残留空补丁。
 * @param variant 原变体
 * @param primId 图元 id
 * @param patch 新的最小补丁
 */
export function withVariantPrimPatch(
  variant: Twin2dVariant,
  primId: string,
  patch: Twin2dPrimPatch,
): Twin2dVariant {
  const keys = Object.keys(patch)
  if (keys.length === 0) {
    if (!Object.hasOwn(variant.patch, primId)) return variant
    const rest = Object.fromEntries(
      Object.entries(variant.patch).filter(([key]) => key !== primId),
    )
    return { ...variant, patch: rest }
  }
  return {
    ...variant,
    patch: { ...variant.patch, [primId]: patch },
  }
}

/**
 * 收集图元树中所有图元的标识映射。
 * @param prims 图元树列表
 * @param out 输出映射表
 */
function collectPrimMap(
  prims: readonly Twin2dPrim[],
  out: Map<string, Twin2dPrim>,
): void {
  for (const prim of prims) {
    out.set(prim.id, prim)
    if (prim.kind === 'box') collectPrimMap(prim.children, out)
  }
}

/**
 * 对比画布直操产出的整棵图元树与基准图元树，将所有变动图元的最小差集写回当前录制变体。
 * @param basePrims 基准图元树
 * @param editedPrims 画布直操后的图元树
 * @param variant 当前录制的变体
 */
export function diffPrimsToVariant(
  basePrims: readonly Twin2dPrim[],
  editedPrims: readonly Twin2dPrim[],
  variant: Twin2dVariant,
): Twin2dVariant {
  const editedMap = new Map<string, Twin2dPrim>()
  collectPrimMap(editedPrims, editedMap)
  let next = variant
  for (const [primId, editedPrim] of editedMap) {
    const baseFound = findTwin2dPrim(basePrims, primId)
    if (baseFound === null) continue
    const patch = diffPrimToPatch(baseFound.prim, editedPrim)
    const prev = next.patch[primId]
    if (!sameValue(prev ?? {}, patch)) {
      next = withVariantPrimPatch(next, primId, patch)
    }
  }
  return next
}

/**
 * 某枚图元在当前变体上被覆盖了哪些属性键。
 * @param variant 当前变体
 * @param primId 图元 id
 */
export function patchedPrimKeys(
  variant: Twin2dVariant | null,
  primId: string,
): readonly string[] {
  if (variant === null) return []
  const one = variant.patch[primId]
  return one === undefined ? [] : Object.keys(one)
}

/**
 * 某条变体当前真实有非空覆盖补丁的图元 id 集合。
 * @param variant 变体定义
 */
export function patchedPrimIds(
  variant: Twin2dVariant | null,
): ReadonlySet<string> {
  if (variant === null) return new Set()
  return new Set(
    Object.entries(variant.patch)
      .filter(([, patch]) => Object.keys(patch).length > 0)
      .map(([id]) => id),
  )
}
