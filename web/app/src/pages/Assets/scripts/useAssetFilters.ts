/** @fileoverview 同步素材库筛选条件与路由查询参数，并延迟触发关键词检索。 */
import { ASSET_KINDS, type AssetKind } from '@dt/contracts'
import { onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import {
  useRoute,
  useRouter,
  type LocationQuery,
  type RouteLocationNormalizedLoaded,
  type Router,
} from 'vue-router'

import type { AssetLibrary } from '@/features/assets/useAssetLibrary'
import { EFFECT_PLUGIN_TAB, type AssetsTab } from './assetsView'

const SEARCH_DEBOUNCE_MS = 300 // 搜索输入延迟触发毫秒数

/** 素材库页签与搜索筛选控制器接口。 */
export interface AssetFilters {
  tab: Ref<AssetsTab>
  kind: Ref<AssetKind>
  draftKeyword: Ref<string>
  selectKind: (next: string) => void
  typeKeyword: (text: string) => void
  searchNow: () => void
  clearSearch: () => void
}

/** 规范化后的素材库筛选状态。 */
interface FilterSelection {
  tab: AssetsTab
  kind: AssetKind
  keyword: string
}

/** 从地址参数解析素材类型；特效页签或缺省时回落到有效素材类型。 @param query 路由参数 */
export function readAssetKind(query: LocationQuery | undefined): AssetKind {
  if (query === undefined) return 'image'
  if (query.kind === EFFECT_PLUGIN_TAB || query.kind === 'effect') {
    return 'model'
  }
  return ASSET_KINDS.find((item) => item === query.kind) ?? 'image'
}

/** 从共享地址读取有效筛选。 @param query 路由参数 */
function readSelection(query: LocationQuery): FilterSelection {
  if (query.kind === EFFECT_PLUGIN_TAB || query.kind === 'effect') {
    return {
      tab: EFFECT_PLUGIN_TAB,
      kind: 'model',
      keyword: typeof query.q === 'string' ? query.q.trim() : '',
    }
  }
  const kind = readAssetKind(query)
  return {
    tab: kind,
    kind,
    keyword: typeof query.q === 'string' ? query.q.trim() : '',
  }
}

/**
 * 更新筛选地址，保留同页的其他参数。
 * @param route 当前路由
 * @param router 路由操作
 * @param selection 素材筛选
 */
function writeSelection(
  route: RouteLocationNormalizedLoaded,
  router: Router,
  selection: FilterSelection,
): void {
  if (route.name !== 'assets') return
  const query = { ...route.query }
  if (selection.tab === 'image') delete query.kind
  else query.kind = selection.tab
  if (selection.keyword === '') delete query.q
  else query.q = selection.keyword
  if (selection.tab !== 'model') delete query.assetId
  void router.replace({ query })
}

/**
 * 将页签标识字符串解析为合法的素材页签值。
 * @param next 待解析的页签标识
 */
function parseNextTab(next: string): AssetsTab | null {
  if (next === EFFECT_PLUGIN_TAB || next === 'effect') return EFFECT_PLUGIN_TAB
  return ASSET_KINDS.find((item) => item === next) ?? null
}

/**
 * 将新筛选状态同步到本地响应引用并按需刷新素材列表。
 * @param refs 页面筛选响应式引用集合
 * @param next 新的筛选状态
 * @param library 素材库重载接口
 * @param pageSizeForKind 按素材类型返回目标每页条数
 */
function applySelectionState(
  refs: {
    tab: Ref<AssetsTab>
    kind: Ref<AssetKind>
    draftKeyword: Ref<string>
  },
  next: FilterSelection,
  library: Pick<AssetLibrary, 'reload'>,
  pageSizeForKind?: (kind: AssetKind) => number,
): void {
  refs.tab.value = next.tab
  refs.kind.value = next.kind
  refs.draftKeyword.value = next.keyword
  if (next.tab !== EFFECT_PLUGIN_TAB) {
    void library.reload(next.kind, next.keyword, pageSizeForKind?.(next.kind))
  }
}

/**
 * 同步素材库的类型和搜索词。
 * @param library 当前素材库
 * @param pageSizeForKind 按素材类型返回目标每页条数
 */
export function useAssetFilters(
  library: Pick<AssetLibrary, 'reload' | 'keyword'>,
  pageSizeForKind?: (kind: AssetKind) => number,
): AssetFilters {
  const route = useRoute()
  const router = useRouter()
  const initial = readSelection(route.query)
  const tab = ref<AssetsTab>(initial.tab)
  const kind = ref(initial.kind)
  const draftKeyword = ref(initial.keyword)
  let debounce: ReturnType<typeof setTimeout> | null = null
  /** 取消待执行的延迟搜索。 */
  const cancelSearch = (): void => {
    if (debounce !== null) clearTimeout(debounce)
    debounce = null
  }
  /**
   * 立即应用指定页签与当前搜索词并同步地址栏。
   * @param nextTab 目标页签
   */
  const apply = (nextTab: AssetsTab): void => {
    cancelSearch()
    if (route.name !== 'assets') return
    const next: FilterSelection = {
      tab: nextTab,
      kind: nextTab === EFFECT_PLUGIN_TAB ? kind.value : nextTab,
      keyword: draftKeyword.value.trim(),
    }
    applySelectionState(
      { tab, kind, draftKeyword },
      next,
      library,
      pageSizeForKind,
    )
    writeSelection(route, router, next)
  }
  /**
   * 切换当前选中的素材分类或插件页签。
   * @param next 目标页签标识
   */
  const selectKind = (next: string): void => {
    const parsed = parseNextTab(next)
    if (parsed !== null && parsed !== tab.value) apply(parsed)
  }
  /** 立即按当前输入关键词触发检索。 */
  const searchNow = (): void => apply(tab.value)
  /**
   * 更新搜索输入并在延迟后发起检索。
   * @param text 输入的搜索文本
   */
  const typeKeyword = (text: string): void => {
    draftKeyword.value = text
    cancelSearch()
    debounce = setTimeout(searchNow, SEARCH_DEBOUNCE_MS)
  }
  /** 清空搜索词并立即重新检索。 */
  const clearSearch = (): void => {
    draftKeyword.value = ''
    searchNow()
  }
  watch([() => route.name, () => route.query], () => {
    if (route.name !== 'assets') return cancelSearch()
    const next = readSelection(route.query)
    if (next.tab === tab.value && next.keyword === library.keyword.value) return
    cancelSearch()
    applySelectionState(
      { tab, kind, draftKeyword },
      next,
      library,
      pageSizeForKind,
    )
  })
  onMounted(() => {
    if (initial.tab !== EFFECT_PLUGIN_TAB) {
      void library.reload(
        initial.kind,
        initial.keyword,
        pageSizeForKind?.(initial.kind),
      )
    }
  })
  onUnmounted(cancelSearch)
  return {
    tab,
    kind,
    draftKeyword,
    selectKind,
    typeKeyword,
    searchNow,
    clearSearch,
  }
}
