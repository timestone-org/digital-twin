/** @fileoverview 知识库页面的响应式状态与公共数据刷新操作。 */
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'
import type { Ref } from 'vue'
import type { DtPaginationState } from '@dt/ui'

import { listBases, listDocuments, readBase } from '@/api/knowledge'
import type {
  KnowledgeBase,
  KnowledgeCapability,
  KnowledgeDocument,
  KnowledgeSearchResult,
} from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { RacedFetch } from '@/composables/useRacedFetch'

export const DEFAULT_DOCUMENT_PAGE_SIZE = 20 // 文档列表默认每页条数

/** 单个文件的上传进度状态。 */
export interface UploadState {
  name: string
  ratio: number
}

/** 创建知识库页面的完整状态对象。 */
export function createState() {
  const bases = shallowRef<KnowledgeBase[]>([])
  const documents = shallowRef<KnowledgeDocument[]>([])
  const documentTotal = ref(0)
  const documentPage = ref(1)
  const documentSize = ref(DEFAULT_DOCUMENT_PAGE_SIZE)
  const capability = shallowRef<KnowledgeCapability | null>(null)
  const result = shallowRef<KnowledgeSearchResult | null>(null)
  const upload = shallowRef<UploadState | null>(null)
  const selectedId = ref('')
  const query = ref('')
  const searched = ref('')
  const error = ref('')
  const isLoading = ref(false)
  const isRefreshing = ref(false)
  const isSearching = ref(false)
  const isDisposed = ref(false)
  const races = createRaces(isDisposed)

  const selected = computed<KnowledgeBase | null>(
    () => bases.value.find((one) => one.id === selectedId.value) ?? null,
  )
  const accept = computed(() =>
    (capability.value?.acceptedSuffixes ?? []).join(','),
  )
  const indexHint = computed(() => capability.value?.index.reason ?? '')
  const isEmbeddingMissing = computed(
    () => capability.value?.isEmbeddingEnabled === false,
  )
  const documentPagination = computed<DtPaginationState>(() => ({
    page: documentPage.value,
    size: documentSize.value,
    total: documentTotal.value,
  }))

  return {
    bases,
    documents,
    documentTotal,
    documentPage,
    documentSize,
    documentPagination,
    capability,
    result,
    upload,
    selectedId,
    query,
    searched,
    error,
    isLoading,
    isRefreshing,
    isSearching,
    isDisposed,
    ...races,
    selected,
    accept,
    indexHint,
    isEmbeddingMissing,
  }
}

/**
 * 创建页面各类异步请求的取消与结果管理集合。
 * @param isDisposed 页面销毁标记
 */
function createRaces(isDisposed: Ref<boolean>) {
  const races = {
    documentsRace: useRacedFetch(),
    searchesRace: useRacedFetch(),
    countsRace: useRacedFetch(),
    reloadRace: useRacedFetch(),
  }
  cancelOnDispose(isDisposed, Object.values(races))
  return races
}

/**
 * 在作用域销毁时标记失效并取消全部进行中的请求。
 * @param isDisposed 页面销毁标记
 * @param races 需取消的竞态控制器列表
 */
function cancelOnDispose(
  isDisposed: Ref<boolean>,
  races: readonly RacedFetch[],
): void {
  if (getCurrentScope() === undefined) return
  onScopeDispose(() => {
    isDisposed.value = true
    races.forEach((race) => race.cancel())
  })
}

/** 知识库页面状态类型。 */
export type KnowledgeState = ReturnType<typeof createState>

/**
 * 取消进行中的检索并重置检索结果与状态。
 * @param state 页面状态
 */
export function cancelSearch(state: KnowledgeState): void {
  state.searchesRace.cancel()
  state.result.value = null
  state.searched.value = ''
  state.isSearching.value = false
}

/**
 * 执行异步操作并将异常信息写入页面错误状态，返回是否成功。
 * @param state 页面状态
 * @param run 待执行的异步操作
 */
export async function guarded(
  state: KnowledgeState,
  run: () => Promise<void>,
): Promise<boolean> {
  state.error.value = ''
  try {
    await run()
    return true
  } catch (cause) {
    state.error.value = messageOf(cause)
    return false
  }
}

/**
 * 提取异常的可展示文案，缺省时返回通用失败提示。
 * @param cause 捕获到的异常
 */
export function messageOf(cause: unknown): string {
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : '操作失败，请重试'
}

/**
 * 重新获取当前选中知识库的文档列表，当前页超出有效范围时自动回退至末页。
 * @param state 页面状态
 * @param isQuiet 是否静默刷新而不切换刷新指示
 */
export async function refreshDocuments(
  state: KnowledgeState,
  isQuiet = false,
): Promise<void> {
  const baseId = state.selectedId.value
  if (baseId === '') {
    state.documentsRace.cancel()
    state.documents.value = []
    state.documentTotal.value = 0
    state.documentPage.value = 1
    state.isRefreshing.value = false
    return
  }
  if (!isQuiet) state.isRefreshing.value = true
  const requestedPage = state.documentPage.value
  const requestedSize = state.documentSize.value
  let shouldClamp = false
  await state.documentsRace.run(
    (signal) =>
      listDocuments(
        baseId,
        { page: requestedPage, size: requestedSize },
        signal,
      ),
    {
      ok: (result) => {
        state.documents.value = result.items
        state.documentTotal.value = result.total
        const lastPage = Math.max(1, Math.ceil(result.total / requestedSize))
        if (result.items.length === 0 && requestedPage > lastPage) {
          state.documentPage.value = lastPage
          shouldClamp = true
        }
      },
      fail: (cause) => {
        state.error.value = messageOf(cause)
      },
      settled: () => {
        if (!shouldClamp || state.isDisposed.value) {
          state.isRefreshing.value = false
        }
      },
    },
  )
  if (
    shouldClamp &&
    !state.isDisposed.value &&
    state.selectedId.value === baseId
  ) {
    await refreshDocuments(state, isQuiet)
  }
}

/**
 * 并行刷新当前文档列表与相关知识库详情。
 * @param state 页面状态
 * @param changedIds 需同步刷新的额外知识库标识
 */
export async function refreshLibrary(
  state: KnowledgeState,
  changedIds: readonly string[] = [],
): Promise<void> {
  if (state.isDisposed.value) return
  if (state.isLoading.value && changedIds.length === 0) return
  state.error.value = ''
  await Promise.all([
    refreshDocuments(state),
    refreshBaseDetails(state, changedIds),
  ])
}

/**
 * 按标识刷新知识库详情并合入现有列表。
 * @param state 页面状态
 * @param changedIds 需额外刷新的知识库标识
 */
async function refreshBaseDetails(
  state: KnowledgeState,
  changedIds: readonly string[],
): Promise<void> {
  const ids = [...new Set([state.selectedId.value, ...changedIds])].filter(
    (id) => id !== '',
  )
  if (ids.length === 0) return
  await state.countsRace.run((signal) => readBaseDetails(ids, signal), {
    ok: (rows) => {
      const details = new Map(rows.map((base) => [base.id, base]))
      state.bases.value = state.bases.value.map(
        (base) => details.get(base.id) ?? base,
      )
    },
    fail: (cause) => {
      state.error.value = `文档数未刷新：${messageOf(cause)}`
    },
    settled: () => {},
  })
}

/**
 * 按标识逐个读取知识库详情。
 * @param ids 知识库标识列表
 * @param signal 请求取消信号
 */
async function readBaseDetails(
  ids: readonly string[],
  signal: AbortSignal,
): Promise<KnowledgeBase[]> {
  const rows: KnowledgeBase[] = []
  for (const id of ids) {
    signal.throwIfAborted()
    rows.push(await readBase(id, signal))
  }
  return rows
}

/**
 * 刷新知识库列表并保留当前选中库的可见状态。
 * @param state 页面状态
 */
export async function refreshBases(state: KnowledgeState): Promise<void> {
  const selectedId = state.selectedId.value
  await readBases(state, selectedId === '' ? [] : [selectedId], (rows) => {
    const current = state.selected.value
    if (current !== null && !rows.some((base) => base.id === current.id)) {
      state.bases.value = [...rows, current]
      state.error.value = '选中库文档数未刷新，请重试'
    } else {
      state.bases.value = rows
    }
  })
}

/**
 * 读取知识库列表并交由回调处理结果。
 * @param state 页面状态
 * @param requiredIds 必须包含的知识库标识
 * @param accept 接收新列表的回调
 */
async function readBases(
  state: KnowledgeState,
  requiredIds: readonly string[],
  accept: (rows: KnowledgeBase[]) => void,
): Promise<void> {
  if (state.isDisposed.value) return
  await state.countsRace.run(
    (signal) => readVisibleBases(requiredIds, signal),
    {
      ok: accept,
      fail: (cause) => {
        state.error.value = `文档数未刷新：${messageOf(cause)}`
      },
      settled: () => {},
    },
  )
}

/**
 * 读取可见知识库列表，并补读指定且不在列表中的知识库详情。
 * @param requiredIds 必须包含的知识库标识
 * @param signal 请求取消信号
 */
async function readVisibleBases(
  requiredIds: readonly string[],
  signal: AbortSignal,
): Promise<KnowledgeBase[]> {
  const rows = [...(await listBases(signal))]
  const included = new Set(rows.map((base) => base.id))
  for (const id of new Set(requiredIds)) {
    if (included.has(id)) continue
    signal.throwIfAborted()
    rows.push(await readBase(id, signal))
  }
  return rows
}
