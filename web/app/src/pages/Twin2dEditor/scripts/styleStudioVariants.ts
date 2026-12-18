/**
 * @fileoverview 节点样式工作台的变体录制模式纯算子：预置变体模板、人类可读标签、
 * 预览态联动、基准图元与变体补丁的合并/最小差集回写，保证录制绝不污染基准样式。
 *
 * ⚠ 补丁合并一律转手 `@dt/twin2d` 的 `applyVariants`，不在这里另写一份浅合并；
 *   差异提取严格限定在 `Twin2dPrimPatch` 允许的键集（不含 `id` / `kind` / `children`）。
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

/** 常用状态/交互态变体快捷模板。 */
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

const STATUS_SHORT: Readonly<Record<Twin2dStatus, string>> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警',
}

const STATE_SHORT: Readonly<Record<Twin2dState, string>> = {
  hover: '悬停',
  selected: '选中',
  alarm: '报警态',
  active: '活跃',
  flipped: '镜像',
}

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

const FIELD_SHORT: Readonly<Record<Twin2dNodeField, string>> = {
  labelPos: '名称',
  badge: '角标',
  badgeShape: '角标形',
}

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

/** 恒为真的合成条件（预览节点无此内部 tag），用于录制期在画布上强制生效 rootPatch。 */
const RECORDING_ALWAYS_MATCH: Twin2dCondition = {
  kind: 'not',
  of: { kind: 'tag', key: '__studio_rec__', in: ['1'] },
}

const EMPTY_VARIANT_CTX: Twin2dVariantCtx = {
  states: new Set(),
  status: null,
  tags: new Map(),
  slots: new Map(),
  fields: new Map(),
}

/** 四种图元共有的可补丁键，顺序与 `@dt/twin2d` 的 `variants.ts` 保持一致。 */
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

const VEC_PATCH_KEYS = [
  'coord',
  'shape',
  'fill',
  'strokes',
  'gradients',
  'stretch',
] as const

const ICO_PATCH_KEYS = ['color', 'src'] as const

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
 * 推导进入录制时应同步到模拟条的状态与交互态，让 `--t2-status` 等实时语义色即时生效。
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
 * 把单条录制变体的 `patch` 浅合并进基准图元树，返回画布与检查器所见的实时生效图元树。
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
 * 构造录制态喂给画布的临时样式：图元树已叠入录制变体的 `patch`，`variants` 仅保留
 * 恒命中的 `rootPatch`，使任何条件类型（含 slot/tag/field）的变体都能所见即所得直操。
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 深度比较 JSON 风格纯值，确保未真实改动的字段不落入最小补丁。 */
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
 * 对比基准图元与录制态编辑后的图元，产出最小浅覆盖补丁（不含 `id`/`kind`/`children`）；
 * 若与基准完全一致，返回空对象 `{}`。
 * @param base 基准图元
 * @param edited 录制态改完后的图元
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
