/** @fileoverview 2D 孪生编辑器选中状态管理器，分别维护画布实体多选与当前编辑样式聚焦。 */
import { computed, shallowRef } from 'vue'
import type { ComputedRef, ShallowRef } from 'vue'

import { TWIN_2D_SELECT_CANVAS } from './types'
import type { Twin2dEntityKind, Twin2dSelection } from './types'

/** 画布上可框选的实体类别。 */
export type Twin2dPickKind = Extract<
  Twin2dEntityKind,
  'nodes' | 'edges' | 'marks'
>

/** 样式编辑聚焦的类别。 */
export type Twin2dStyleKind = Extract<Twin2dEntityKind, 'styles' | 'edgeStyles'>

/** 画布上选中的同类实体集合。 */
export interface Twin2dPick {
  kind: Twin2dPickKind
  ids: readonly string[]
}

/** 当前聚焦编辑的样式标识信息。 */
export interface Twin2dStyleFocus {
  kind: Twin2dStyleKind
  id: string
}

/** 2D 孪生编辑器选中状态控制器接口。 */
export interface Twin2dEditorSelection {
  /** 当前画布选中的实体批次，未选中时为 null。 */
  pick: ComputedRef<Twin2dPick | null>
  /** 当前编辑聚焦的样式，未聚焦时为 null。 */
  styleFocus: ComputedRef<Twin2dStyleFocus | null>
  /** 当前检查器应展示的目标对象。 */
  inspect: ComputedRef<Twin2dSelection>
  /**
   * 获取指定类别当前选中的标识列表。
   * @param kind 目标实体类别
   */
  idsOf: (kind: Twin2dPickKind) => readonly string[]
  /**
   * 判断指定实体是否处于选中状态。
   * @param kind 实体类别
   * @param id 实体标识
   */
  isPicked: (kind: Twin2dPickKind, id: string) => boolean
  /**
   * 单选指定实体。
   * @param kind 实体类别
   * @param id 实体标识
   */
  select: (kind: Twin2dPickKind, id: string) => void
  /**
   * 批量选中实体，支持同类加选或替换。
   * @param kind 实体类别
   * @param ids 命中的标识列表
   * @param additive 是否加选
   */
  selectMany: (
    kind: Twin2dPickKind,
    ids: readonly string[],
    additive: boolean,
  ) => void
  /**
   * 切换指定实体的选中状态。
   * @param kind 实体类别
   * @param id 实体标识
   */
  toggle: (kind: Twin2dPickKind, id: string) => void
  /** 清空画布实体选中状态。 */
  clear: () => void
  /**
   * 聚焦编辑指定样式。
   * @param kind 样式类别
   * @param id 样式标识
   */
  focusStyle: (kind: Twin2dStyleKind, id: string) => void
  /** 清空当前样式编辑聚焦。 */
  clearStyleFocus: () => void
  /**
   * 清理已不存在的悬空选中与聚焦标识。
   * @param exists 判断实体是否仍存在的函数
   */
  prune: (exists: (kind: Twin2dEntityKind, id: string) => boolean) => void
}

const NO_IDS: readonly string[] = Object.freeze([]) // 类别不匹配时复用的空标识列表

/** 两条选中轴的响应式状态容器。 */
interface SelectionState {
  pick: ShallowRef<Twin2dPick | null>
  focus: ShallowRef<Twin2dStyleFocus | null>
}

/**
 * 更新画布实体选中状态。
 * @param state 选中状态容器
 * @param kind 实体类别
 * @param ids 选中标识列表
 */
function setPick(
  state: SelectionState,
  kind: Twin2dPickKind,
  ids: readonly string[],
): void {
  state.pick.value = ids.length === 0 ? null : { kind, ids: [...ids] }
}

/**
 * 获取指定类别当前选中的标识列表。
 * @param state 选中状态容器
 * @param kind 实体类别
 */
function pickedIds(
  state: SelectionState,
  kind: Twin2dPickKind,
): readonly string[] {
  const current = state.pick.value
  return current !== null && current.kind === kind ? current.ids : NO_IDS
}

/**
 * 切换指定实体的选中状态。
 * @param state 选中状态容器
 * @param kind 实体类别
 * @param id 实体标识
 */
function togglePick(
  state: SelectionState,
  kind: Twin2dPickKind,
  id: string,
): void {
  const current = state.pick.value
  if (current === null || current.kind !== kind) {
    setPick(state, kind, [id])
    return
  }
  const kept = current.ids.filter((item) => item !== id)
  const hit = kept.length !== current.ids.length
  setPick(state, kind, hit ? kept : [...current.ids, id])
}

/**
 * 合并或替换批量选中结果。
 * @param state 选中状态容器
 * @param kind 实体类别
 * @param ids 命中的标识列表
 * @param additive 是否加选
 */
function mergePick(
  state: SelectionState,
  kind: Twin2dPickKind,
  ids: readonly string[],
  additive: boolean,
): void {
  const current = state.pick.value
  if (!additive || current === null || current.kind !== kind) {
    setPick(state, kind, ids)
    return
  }
  const fresh = ids.filter((id) => !current.ids.includes(id))
  setPick(state, kind, [...current.ids, ...fresh])
}

/**
 * 移除两条选中轴中已不存在的悬空标识。
 * @param state 选中状态容器
 * @param exists 判断实体是否仍存在的函数
 */
function prunePick(
  state: SelectionState,
  exists: (kind: Twin2dEntityKind, id: string) => boolean,
): void {
  const current = state.pick.value
  if (current !== null) {
    const kept = current.ids.filter((id) => exists(current.kind, id))
    if (kept.length !== current.ids.length) setPick(state, current.kind, kept)
  }
  const style = state.focus.value
  if (style !== null && !exists(style.kind, style.id)) state.focus.value = null
}

/**
 * 根据画布选中结果推导检查器展示目标。
 * @param pick 当前画布选中批次
 */
function inspectOf(pick: Twin2dPick | null): Twin2dSelection {
  const last = pick?.ids.at(-1)
  if (pick === null || last === undefined) return TWIN_2D_SELECT_CANVAS
  return { kind: pick.kind, id: last }
}

/** 创建编辑器选中状态控制器实例。 */
export function createTwin2dSelection(): Twin2dEditorSelection {
  const state: SelectionState = {
    pick: shallowRef<Twin2dPick | null>(null),
    focus: shallowRef<Twin2dStyleFocus | null>(null),
  }

  return {
    pick: computed(() => state.pick.value),
    styleFocus: computed(() => state.focus.value),
    inspect: computed(() => inspectOf(state.pick.value)),
    idsOf: (kind) => pickedIds(state, kind),
    isPicked: (kind, id) => pickedIds(state, kind).includes(id),
    select: (kind, id) => setPick(state, kind, [id]),
    selectMany: (kind, ids, additive) => mergePick(state, kind, ids, additive),
    toggle: (kind, id) => togglePick(state, kind, id),
    clear: () => {
      state.pick.value = null
    },
    focusStyle: (kind, id) => {
      state.focus.value = { kind, id }
    },
    clearStyleFocus: () => {
      state.focus.value = null
    },
    prune: (exists) => prunePick(state, exists),
  }
}
