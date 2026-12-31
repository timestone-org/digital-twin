/** @fileoverview 管理协议采集页的数据源列表查询、选中详情与定时刷新。 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { CollectProtocol, CollectSource, Page } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as collect from '@/api/collect'
import { describeError, resolveFallbackPage } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { COLLECT_PROTOCOL_PAGES } from '@/features/collect/protocols'
import { useActiveSource, type ActiveSource } from './useActiveSource'

const REFRESH_MS = 10_000 // 数据源列表轮询间隔毫秒数
export const SOURCE_LIST_SIZE = 100 // 数据源列表单页数量

/** 附带当前选中详情的数据源分页结果。 */
interface SourcePage extends Page<CollectSource> {
  detail: CollectSource | null
}

/** 数据源列表流程上下文。 */
interface SourceListContext {
  protocol: CollectProtocol
  route: ReturnType<typeof useRoute>
  router: ReturnType<typeof useRouter>
  state: ReturnType<typeof createSourceState>
  selection: ActiveSource
  raced: RacedFetch
}

/** 创建数据源列表状态集合。 */
function createSourceState() {
  return {
    sources: ref<CollectSource[]>([]),
    sourcesLoading: ref(false),
    sourcesError: ref<string | null>(null),
    sourceKeyword: ref(''),
    sourceQuery: ref(''),
    sourcePage: ref(1),
    sourceTotal: ref(0),
    selectedDetail: ref<CollectSource | null>(null),
  }
}

/**
 * 加载数据源分页及不在当前页的选中详情。
 * @param query 列表查询条件
 * @param selectedId 当前选中数据源 ID
 */
async function loadSourcePage(
  query: collect.SourceQuery,
  selectedId: string | null,
): Promise<SourcePage> {
  const page = await collect.listSources(query)
  let detail = page.items.find((one) => one.id === selectedId) ?? null
  if (selectedId !== null && detail === null) {
    try {
      detail = await collect.getSource(selectedId)
    } catch (caught) {
      if (!(caught instanceof BizError && caught.status === 404)) throw caught
    }
  }
  return { ...page, detail }
}

/**
 * 判断当前路由是否仍位于所属协议页面。
 * @param ctx 列表上下文
 */
function isCurrentPage(ctx: SourceListContext): boolean {
  return ctx.route.matched.some(
    (record) => record.path === COLLECT_PROTOCOL_PAGES[ctx.protocol].path,
  )
}

/**
 * 应用数据源分页查询结果并同步选中状态。
 * @param ctx 列表上下文
 * @param page 查询返回的分页结果
 * @param selectedId 发起请求时的选中 ID
 */
function applyPage(
  ctx: SourceListContext,
  page: SourcePage,
  selectedId: string | null,
): void {
  if (!isCurrentPage(ctx)) return
  const { state, selection } = ctx
  const isCurrentSelection = selectedId === selection.activeId.value
  if (
    isCurrentSelection &&
    page.detail !== null &&
    page.detail.protocol !== ctx.protocol
  ) {
    void ctx.router.replace({
      path: COLLECT_PROTOCOL_PAGES[page.detail.protocol].path,
      query: ctx.route.query,
      hash: ctx.route.hash,
    })
    return
  }
  state.sources.value = page.items
  state.sourceTotal.value = page.total
  state.sourcesError.value = null
  if (!isCurrentSelection) return
  state.selectedDetail.value = page.detail
  if (page.detail === null) selection.reconcile(page.items.map((one) => one.id))
}

/**
 * 发起当前页数据源列表查询，落到空末页时自动回退末页重拉一次。
 * @param ctx 列表上下文
 * @param allowFallback 是否允许空末页自动回退
 */
async function loadSources(
  ctx: SourceListContext,
  allowFallback = true,
): Promise<void> {
  if (!isCurrentPage(ctx)) return
  const { state } = ctx
  const selectedId = ctx.selection.activeId.value
  state.sourcesLoading.value = true
  let fallbackPage: number | null = null
  await ctx.raced.run(
    () =>
      loadSourcePage(
        {
          protocol: ctx.protocol,
          size: SOURCE_LIST_SIZE,
          page: state.sourcePage.value,
          q: state.sourceQuery.value || undefined,
        },
        selectedId,
      ),
    {
      ok: (page) => {
        if (!isCurrentPage(ctx)) return
        const isRedirecting =
          selectedId === ctx.selection.activeId.value &&
          page.detail !== null &&
          page.detail.protocol !== ctx.protocol
        const nextPage =
          allowFallback && !isRedirecting
            ? resolveFallbackPage(
                state.sourcePage.value,
                page.items.length,
                page.total,
                SOURCE_LIST_SIZE,
              )
            : null
        if (nextPage !== null) {
          state.sourcePage.value = nextPage
          state.sourceTotal.value = page.total
          fallbackPage = nextPage
          return
        }
        applyPage(ctx, page, selectedId)
      },
      fail: (caught) => (state.sourcesError.value = describeError(caught)),
      settled: () => {
        if (fallbackPage === null) state.sourcesLoading.value = false
      },
    },
  )
  if (fallbackPage !== null) {
    await loadSources(ctx, false)
  }
}

/**
 * 注册数据源列表定时刷新与卸载清理。
 * @param ctx 列表上下文
 * @param reload 刷新数据源列表的回调
 */
function useSourceRefresh(
  ctx: SourceListContext,
  reload: () => Promise<void>,
): void {
  watch(ctx.selection.activeId, (id) => {
    if (id !== null && !ctx.state.sources.value.some((one) => one.id === id))
      void reload()
  })
  let timer: ReturnType<typeof setInterval> | null = null
  onMounted(() => {
    void reload()
    timer = setInterval(() => void reload(), REFRESH_MS)
  })
  onUnmounted(() => {
    if (timer !== null) clearInterval(timer)
    ctx.raced.cancel()
  })
}

/**
 * 管理固定协议页面的数据源列表与选中状态。
 * @param protocol 获取页面所属协议
 */
export function useSourceList(protocol: () => CollectProtocol) {
  const ctx: SourceListContext = {
    protocol: protocol(),
    route: useRoute(),
    router: useRouter(),
    state: createSourceState(),
    selection: useActiveSource(),
    raced: useRacedFetch(),
  }
  /** 刷新当前协议的数据源列表。 */
  const reload = () => loadSources(ctx)
  useSourceRefresh(ctx, reload)
  const { selectedDetail, ...state } = ctx.state
  const { activeId, select } = ctx.selection
  return {
    ...state,
    activeId,
    activeSource: computed(
      () =>
        state.sources.value.find((one) => one.id === activeId.value) ??
        (selectedDetail.value?.id === activeId.value
          ? selectedDetail.value
          : null),
    ),
    selectSource: select,
    loadSources: reload,
    searchSources: () => {
      state.sourceQuery.value = state.sourceKeyword.value.trim()
      state.sourcePage.value = 1
      void reload()
    },
    changeSourcePage: (page: number) => {
      state.sourcePage.value = page
      void reload()
    },
  }
}
