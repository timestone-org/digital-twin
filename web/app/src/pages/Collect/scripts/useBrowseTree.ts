/** @fileoverview 管理地址空间树的浏览、展开、勾选状态与请求取消。 */
import {
  computed,
  onBeforeUnmount,
  reactive,
  ref,
  toRaw,
  watchEffect,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'

import {
  expand,
  cancelRequests,
  loadMore,
  loadRoot,
  toggle,
  type Ctx,
  type ToggleOutcome,
} from './browseActions'
import {
  selectionStates,
  variableIndex,
  type NodeSelection,
  type TreeNode,
} from './browseTree'

export type { ToggleOutcome } from './browseActions'

/** 地址空间树对外暴露的状态与操作接口。 */
export interface BrowseTree {
  roots: Ref<TreeNode[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  nextToken: Ref<string | null>
  loadingMore: Ref<boolean>
  selected: Ref<Set<string>>
  /** 按寻址串索引的节点勾选态。 */
  states: ReadonlyMap<string, NodeSelection>
  /** 按寻址串索引的全部变量节点。 */
  index: ComputedRef<Map<string, TreeNode>>
  selectedCount: ComputedRef<number>
  /** 重新加载根节点列表。 */
  loadRoot: () => Promise<void>
  /** 展开或收起指定节点。 */
  expand: (address: string) => Promise<void>
  loadMore: (address: string | null) => Promise<void>
  /** 切换指定节点及其子变量的勾选状态。 */
  toggle: (address: string) => Promise<ToggleOutcome>
  /** 清空全部已勾选节点。 */
  clear: () => void
}

/**
 * 增量同步节点勾选态映射。
 * @param into 目标状态映射
 * @param next 最新计算的状态映射
 */
function applyStates(
  into: Map<string, NodeSelection>,
  next: ReadonlyMap<string, NodeSelection>,
): void {
  const raw = toRaw(into)
  for (const [address, state] of next) {
    if (raw.get(address) !== state) into.set(address, state)
  }
  for (const address of [...raw.keys()]) {
    if (!next.has(address)) into.delete(address)
  }
}

/**
 * 创建可浏览的地址空间树状态与操作集合。
 * @param sourceId 获取当前数据源 ID
 * @param taken 已建点位的寻址串集合
 */
export function useBrowseTree(
  sourceId: () => string,
  taken: Ref<Set<string>>,
): BrowseTree {
  const roots = ref<TreeNode[]>([])
  const selected = ref(new Set<string>())
  const states = reactive(new Map<string, NodeSelection>())
  watchEffect(() =>
    applyStates(
      states,
      selectionStates(roots.value, selected.value, taken.value),
    ),
  )
  const ctx: Ctx = {
    sourceId,
    taken,
    roots,
    loading: ref(false),
    loadingMore: ref(false),
    nextToken: ref<string | null>(null),
    error: ref<string | null>(null),
    selected,
    states,
    requests: new Map(),
  }
  watch(sourceId, () => reset(ctx), { flush: 'sync' })
  onBeforeUnmount(() => cancelRequests(ctx))
  return bindTree(ctx)
}

/**
 * 将浏览树上下文绑定为对外接口。
 * @param ctx 浏览树上下文
 */
function bindTree(ctx: Ctx): BrowseTree {
  return {
    roots: ctx.roots,
    loading: ctx.loading,
    error: ctx.error,
    nextToken: ctx.nextToken,
    loadingMore: ctx.loadingMore,
    selected: ctx.selected,
    states: ctx.states,
    index: computed(() => variableIndex(ctx.roots.value)),
    selectedCount: computed(() => ctx.selected.value.size),
    loadRoot: () => loadRoot(ctx),
    expand: (address) => expand(ctx, address),
    loadMore: (address) => loadMore(ctx, address),
    toggle: (address) => toggle(ctx, address),
    clear: () => (ctx.selected.value = new Set()),
  }
}

/**
 * 取消在途请求并重置浏览树状态。
 * @param ctx 浏览树上下文
 */
function reset(ctx: Ctx): void {
  cancelRequests(ctx)
  ctx.roots.value = []
  ctx.selected.value = new Set()
  ctx.nextToken.value = null
  ctx.loading.value = false
  ctx.loadingMore.value = false
  ctx.error.value = null
}
