/**
 * @fileoverview 素材库「特效」页签的状态管理：多维筛选、分页、URL 参数持久化与防竞态加载。
 */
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

export const EFFECT_PLUGIN_DEFAULT_PAGE_SIZE = 12
export const EFFECT_PLUGIN_PAGE_SIZE_OPTIONS: readonly number[] = [12, 24, 48]

const EFFECT_QUERY_KEYS = [
  'effect_q',
  'effect_category',
  'effect_source',
  'effect_status',
  'effect_page',
  'effect_size',
] as const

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

interface ParsedCatalogQuery {
  keyword: string
  category: EffectPluginCategory | ''
  source: EffectPluginSource | ''
  status: EffectPluginStatus | ''
  page: number
  size: number
}

function queryScalar(
  value: LocationQueryValue | readonly LocationQueryValue[] | undefined,
): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return ''
}

function parsePositiveInt(raw: string, fallback: number): number {
  if (!/^\d+$/.test(raw)) return fallback
  const parsed = Number.parseInt(raw, 10)
  return parsed >= 1 ? parsed : fallback
}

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

  const reload = async (): Promise<void> => {
    syncCatalogQueryToUrl(route, router, refs)
    refs.loading.value = true
    refs.error.value = ''
    await raced.run((signal) => listEffectPlugins(buildQuery(refs), signal), {
      ok: (res) => {
        refs.items.value = [...res.items]
        refs.total.value = res.total
        refs.esmEnabled.value = res.esmEnabled
      },
      fail: (caught) => {
        refs.error.value =
          caught instanceof Error ? caught.message : '加载特效列表失败'
      },
      settled: () => {
        refs.loading.value = false
        refs.hasLoaded.value = true
      },
    })
  }

  const resetPageAndReload = (): Promise<void> => {
    refs.page.value = 1
    return reload()
  }

  const setPage = (nextPage: number): void => {
    const safePage =
      Number.isFinite(nextPage) && nextPage >= 1 ? Math.trunc(nextPage) : 1
    if (safePage === refs.page.value) return
    refs.page.value = safePage
    void reload()
  }

  const setSize = (nextSize: number): void => {
    if (!EFFECT_PLUGIN_PAGE_SIZE_OPTIONS.includes(nextSize)) return
    if (nextSize === refs.size.value && refs.page.value === 1) return
    refs.size.value = nextSize
    refs.page.value = 1
    void reload()
  }

  const clearFilters = (): void => {
    refs.keyword.value = ''
    refs.category.value = ''
    refs.runtime.value = ''
    refs.source.value = ''
    refs.status.value = ''
    refs.page.value = 1
    void reload()
  }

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
