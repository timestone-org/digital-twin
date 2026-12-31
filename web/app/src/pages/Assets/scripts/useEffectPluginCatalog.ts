/** @fileoverview 特效插件目录的状态管理：筛选、分页、参数同步与加载。 */
import {
  EFFECT_PLUGIN_CATEGORIES,
  EFFECT_PLUGIN_SOURCES,
  EFFECT_PLUGIN_STATUSES,
  type EffectPlugin,
  type EffectPluginCategory,
  type EffectPluginRuntime,
  type EffectPluginSource,
  type EffectPluginStatus,
} from '@dt/contracts'
import { inject, onUnmounted, ref, watch, type Ref } from 'vue'
import {
  routeLocationKey,
  routerKey,
  type LocationQuery,
  type LocationQueryValue,
  type RouteLocationNormalizedLoaded,
  type Router,
} from 'vue-router'

import { listEffectPlugins, type EffectPluginQuery } from '@/api/effectPlugins'
import { useRacedFetch } from '@/composables/useRacedFetch'

export const EFFECT_PLUGIN_DEFAULT_PAGE_SIZE = 12 // 特效插件目录默认每页条数
export const EFFECT_PLUGIN_PAGE_SIZE_OPTIONS: readonly number[] = [12, 24, 48] // 特效插件目录可选每页条数

// 特效插件目录同步至地址栏的查询参数键列表
const EFFECT_QUERY_KEYS = [
  'effect_q',
  'effect_category',
  'effect_source',
  'effect_status',
  'effect_page',
  'effect_size',
] as const

/** 特效插件目录组合式函数对外暴露的状态与操作接口。 */
export interface EffectPluginCatalogState {
  items: Ref<EffectPlugin[]>
  total: Ref<number>
  esmEnabled: Ref<boolean>
  loading: Ref<boolean>
  hasLoaded: Ref<boolean>
  error: Ref<string>
  keyword: Ref<string>
  category: Ref<EffectPluginCategory | ''>
  runtime: Ref<EffectPluginRuntime | ''>
  source: Ref<EffectPluginSource | ''>
  status: Ref<EffectPluginStatus | ''>
  page: Ref<number>
  size: Ref<number>
  reload: () => Promise<void>
  setPage: (nextPage: number) => void
  setSize: (nextSize: number) => void
  resetPageAndReload: () => Promise<void>
  clearFilters: () => void
  updateThumbnail: (pluginId: string, thumbnailUrl: string) => void
}

/** 特效插件目录内部响应式状态引用集合。 */
interface CatalogRefs {
  items: Ref<EffectPlugin[]>
  total: Ref<number>
  esmEnabled: Ref<boolean>
  loading: Ref<boolean>
  hasLoaded: Ref<boolean>
  error: Ref<string>
  keyword: Ref<string>
  category: Ref<EffectPluginCategory | ''>
  runtime: Ref<EffectPluginRuntime | ''>
  source: Ref<EffectPluginSource | ''>
  status: Ref<EffectPluginStatus | ''>
  page: Ref<number>
  size: Ref<number>
}

/** 从路由参数解析出的目录筛选与分页条件。 */
interface ParsedCatalogQuery {
  keyword: string
  category: EffectPluginCategory | ''
  source: EffectPluginSource | ''
  status: EffectPluginStatus | ''
  page: number
  size: number
}

/** 读取路由参数值中的单个字符串。 @param value 路由查询参数值 */
function queryScalar(
  value: LocationQueryValue | readonly LocationQueryValue[] | undefined,
): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return ''
}

/** 将字符串解析为不小于 1 的正整数。 @param raw 原始文本 @param fallback 解析失败时的默认值 */
function parsePositiveInt(raw: string, fallback: number): number {
  if (!/^\d+$/.test(raw)) return fallback
  const parsed = Number.parseInt(raw, 10)
  return parsed >= 1 ? parsed : fallback
}

/** 从路由查询对象解析目录筛选与分页条件。 @param query 路由查询参数 */
function readCatalogQuery(
  query: LocationQuery | undefined,
): ParsedCatalogQuery {
  const rawCategory = queryScalar(query?.effect_category)
  const rawSource = queryScalar(query?.effect_source)
  const rawStatus = queryScalar(query?.effect_status)
  const rawSize = parsePositiveInt(
    queryScalar(query?.effect_size),
    EFFECT_PLUGIN_DEFAULT_PAGE_SIZE,
  )
  return {
    keyword: queryScalar(query?.effect_q).trim(),
    category:
      EFFECT_PLUGIN_CATEGORIES.find((item) => item === rawCategory) ?? '',
    source: EFFECT_PLUGIN_SOURCES.find((item) => item === rawSource) ?? '',
    status: EFFECT_PLUGIN_STATUSES.find((item) => item === rawStatus) ?? '',
    page: parsePositiveInt(queryScalar(query?.effect_page), 1),
    size: EFFECT_PLUGIN_PAGE_SIZE_OPTIONS.includes(rawSize)
      ? rawSize
      : EFFECT_PLUGIN_DEFAULT_PAGE_SIZE,
  }
}

/** 将目录筛选状态转换为地址栏参数映射。 @param refs 目录响应式引用集合 */
function buildEffectQueryRecord(
  refs: CatalogRefs,
): Record<(typeof EFFECT_QUERY_KEYS)[number], string | undefined> {
  const trimmed = refs.keyword.value.trim()
  return {
    effect_q: trimmed === '' ? undefined : trimmed,
    effect_category:
      refs.category.value === '' ? undefined : refs.category.value,
    effect_source: refs.source.value === '' ? undefined : refs.source.value,
    effect_status: refs.status.value === '' ? undefined : refs.status.value,
    effect_page: refs.page.value <= 1 ? undefined : String(refs.page.value),
    effect_size:
      refs.size.value === EFFECT_PLUGIN_DEFAULT_PAGE_SIZE
        ? undefined
        : String(refs.size.value),
  }
}

/** 构造特效插件列表查询参数。 @param refs 目录响应式引用集合 */
function buildQuery(refs: CatalogRefs): EffectPluginQuery {
  return {
    q: refs.keyword.value || undefined,
    category: refs.category.value || undefined,
    runtime: refs.runtime.value || undefined,
    source: refs.source.value || undefined,
    status: refs.status.value || undefined,
    page: refs.page.value,
    size: refs.size.value,
  }
}

/** 将目录筛选条件同步到路由地址栏。 @param route 当前路由 @param router 路由控制器 @param refs 目录响应式引用集合 */
function syncCatalogQueryToUrl(
  route: RouteLocationNormalizedLoaded | null,
  router: Router | null,
  refs: CatalogRefs,
): void {
  if (route === null || router === null) return
  if (route.name !== undefined && route.name !== 'assets') return
  const nextEffect = buildEffectQueryRecord(refs)
  const changed = EFFECT_QUERY_KEYS.some((key) => {
    const currentRaw = queryScalar(route.query[key])
    const currentVal = currentRaw === '' ? undefined : currentRaw
    return currentVal !== nextEffect[key]
  })
  if (!changed) return
  const merged = { ...route.query }
  for (const key of EFFECT_QUERY_KEYS) {
    const val = nextEffect[key]
    if (val === undefined) delete merged[key]
    else merged[key] = val
  }
  void router.replace({ query: merged })
}

/** 将解析后的查询条件应用到目录状态并判断是否变化。 @param refs 目录响应式引用集合 @param parsed 解析后的查询条件 */
function applyParsedQuery(
  refs: CatalogRefs,
  parsed: ParsedCatalogQuery,
): boolean {
  const changed =
    parsed.keyword !== refs.keyword.value.trim() ||
    parsed.category !== refs.category.value ||
    parsed.source !== refs.source.value ||
    parsed.status !== refs.status.value ||
    parsed.page !== refs.page.value ||
    parsed.size !== refs.size.value
  if (!changed) return false
  refs.keyword.value = parsed.keyword
  refs.category.value = parsed.category
  refs.source.value = parsed.source
  refs.status.value = parsed.status
  refs.page.value = parsed.page
  refs.size.value = parsed.size
  return true
}

/** 计算末页删空时应回退的有效页码。 @param refs 目录状态 @param itemCount 当前页条数 @param total 总条数 */
function resolveFallbackPage(
  refs: CatalogRefs,
  itemCount: number,
  total: number,
): number | null {
  if (refs.page.value <= 1 || itemCount > 0 || total <= 0) return null
  const lastPage = Math.max(1, Math.ceil(total / refs.size.value))
  return lastPage < refs.page.value ? lastPage : null
}

/** 创建带末页删空回退的目录加载函数。 @param route 当前路由 @param router 路由控制器 @param refs 目录状态 @param raced 竞态控制器 */
function createCatalogReload(
  route: RouteLocationNormalizedLoaded | null,
  router: Router | null,
  refs: CatalogRefs,
  raced: ReturnType<typeof useRacedFetch>,
): () => Promise<void> {
  /** 按当前条件重新加载特效插件列表。 */
  return async function reload(): Promise<void> {
    syncCatalogQueryToUrl(route, router, refs)
    refs.loading.value = true
    refs.error.value = ''
    const fallback = ref<number | null>(null)
    await raced.run((signal) => listEffectPlugins(buildQuery(refs), signal), {
      ok: (res) => {
        const nextPage = resolveFallbackPage(refs, res.items.length, res.total)
        if (nextPage !== null) {
          fallback.value = nextPage
          return
        }
        refs.items.value = [...res.items]
        refs.total.value = res.total
        refs.esmEnabled.value = res.esmEnabled
      },
      fail: (caught) => {
        refs.error.value =
          caught instanceof Error ? caught.message : '加载特效列表失败'
      },
      settled: () => {
        if (fallback.value !== null) return
        refs.loading.value = false
        refs.hasLoaded.value = true
      },
    })
    if (fallback.value !== null) {
      refs.page.value = fallback.value
      await reload()
    }
  }
}

/** 托管特效插件目录的筛选、分页、URL 同步与防竞态加载。 */
export function useEffectPluginCatalog(): EffectPluginCatalogState {
  const route = inject(routeLocationKey, null)
  const router = inject(routerKey, null)
  const initial = readCatalogQuery(route?.query)
  const raced = useRacedFetch()

  const refs: CatalogRefs = {
    items: ref<EffectPlugin[]>([]),
    total: ref(0),
    esmEnabled: ref(true),
    loading: ref(false),
    hasLoaded: ref(false),
    error: ref(''),
    keyword: ref(initial.keyword),
    category: ref<EffectPluginCategory | ''>(initial.category),
    runtime: ref<EffectPluginRuntime | ''>(''),
    source: ref<EffectPluginSource | ''>(initial.source),
    status: ref<EffectPluginStatus | ''>(initial.status),
    page: ref(initial.page),
    size: ref(initial.size),
  }

  const reload = createCatalogReload(route, router, refs, raced)

  /** 重置到第一页并重新加载列表。 */
  const resetPageAndReload = (): Promise<void> => {
    refs.page.value = 1
    return reload()
  }

  /** 切换当前页码并重新加载。 @param nextPage 目标页码 */
  const setPage = (nextPage: number): void => {
    const safePage =
      Number.isFinite(nextPage) && nextPage >= 1 ? Math.trunc(nextPage) : 1
    if (safePage === refs.page.value) return
    refs.page.value = safePage
    void reload()
  }

  /** 调整每页条数并回到第一页重新加载。 @param nextSize 目标每页条数 */
  const setSize = (nextSize: number): void => {
    if (!EFFECT_PLUGIN_PAGE_SIZE_OPTIONS.includes(nextSize)) return
    if (nextSize === refs.size.value && refs.page.value === 1) return
    refs.size.value = nextSize
    refs.page.value = 1
    void reload()
  }

  /** 清空全部筛选条件并回到第一页重新加载。 */
  const clearFilters = (): void => {
    refs.keyword.value = ''
    refs.category.value = ''
    refs.runtime.value = ''
    refs.source.value = ''
    refs.status.value = ''
    refs.page.value = 1
    void reload()
  }

  /** 更新指定插件在当前列表中的封面地址。 @param pluginId 插件 ID @param thumbnailUrl 新封面地址 */
  const updateThumbnail = (pluginId: string, thumbnailUrl: string): void => {
    refs.items.value = refs.items.value.map((item) =>
      item.id === pluginId ? { ...item, thumbnailUrl } : item,
    )
  }

  if (route !== null) {
    watch(
      () => route.query,
      (query) => {
        if (route.name !== undefined && route.name !== 'assets') return
        if (applyParsedQuery(refs, readCatalogQuery(query))) void reload()
      },
    )
  }

  onUnmounted(raced.cancel)

  return {
    ...refs,
    reload,
    setPage,
    setSize,
    resetPageAndReload,
    clearFilters,
    updateThumbnail,
  }
}
