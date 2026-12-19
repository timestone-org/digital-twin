/**
 * @fileoverview 报告可用的数据来源目录：台账（按 code 引用）、采集实时/归档来源与模板第三方 API 来源，
 * 列清单按需加载并缓存；失败不写缓存，避免一次网络抖动永久毒化下拉。
 */
import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import type { DatasetTableSummary, ReportBody } from '@dt/contracts'
import { listDatasetColumns, listDatasetTables } from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

type ApiSources = NonNullable<ReportBody['api_sources']>
type CollectSources = NonNullable<ReportBody['collect_sources']>

export interface SourceColumn {
  key: string
  name: string
  dataType: string
}

export interface SourceOption {
  value: string
  label: string
}

const MAX_CATALOG_PAGES = 50
const PAGE_SIZE = 200

async function loadCatalog(): Promise<DatasetTableSummary[]> {
  const result: DatasetTableSummary[] = []
  for (let page = 1; page <= MAX_CATALOG_PAGES; page += 1) {
    const found = await listDatasetTables({ page, size: PAGE_SIZE })
    result.push(...found.items)
    if (result.length >= found.total || !found.items.length) return result
  }
  throw new Error('台账目录超过加载上限')
}

function apiColumns(sources: ApiSources, source: string): SourceColumn[] {
  const found = sources.find((item) => `api:${item.code}` === source)
  return (found?.columns ?? []).map((column) => ({
    key: column.key,
    name: column.name,
    dataType: column.data_type ?? 'number',
  }))
}

function collectColumns(
  sources: CollectSources,
  source: string,
): SourceColumn[] {
  const found = sources.find((item) => `collect:${item.code}` === source)
  return (found?.points ?? []).map((point) => ({
    key: point.key,
    name: point.unit ? `${point.name} (${point.unit})` : point.name,
    dataType: 'number',
  }))
}

function useColumnCache(
  tables: Ref<DatasetTableSummary[]>,
  error: Ref<string>,
) {
  const columns: Ref<Record<string, SourceColumn[]>> = ref({})
  const loading = new Set<string>()
  async function ensure(source: string): Promise<void> {
    if (
      !source ||
      source.startsWith('api:') ||
      source.startsWith('collect:') ||
      Object.hasOwn(columns.value, source)
    )
      return
    const table = tables.value.find((item) => item.code === source)
    if (!table || loading.has(source)) return
    loading.add(source)
    error.value = ''
    try {
      const items = await listDatasetColumns(table.id)
      error.value = ''
      columns.value = {
        ...columns.value,
        [source]: items.map((item) => ({
          key: item.key,
          name: item.name,
          dataType: item.data_type,
        })),
      }
    } catch (caught) {
      error.value = describeError(caught)
    } finally {
      loading.delete(source)
    }
  }
  return { columns, ensure }
}

/**
 * 数据来源目录与列清单（台账 + 采集实时/归档 + 第三方 API）。
 * @param apiSources 模板当前草稿里的 API 来源
 * @param collectSources 模板当前草稿里的采集来源
 */
export function useReportSources(
  apiSources: () => ApiSources,
  collectSources: () => CollectSources = () => [],
) {
  const tables = ref<DatasetTableSummary[]>([])
  const error = ref('')
  const cache = useColumnCache(tables, error)
  const catalog = useRacedFetch()
  let started = false

  const options = computed<SourceOption[]>(() => [
    ...collectSources().map((source) => ({
      value: `collect:${source.code}`,
      label: `采集 · ${source.name}（${source.mode === 'live' ? '实时' : '归档'}）`,
    })),
    ...apiSources().map((source) => ({
      value: `api:${source.code}`,
      label: `API · ${source.name}`,
    })),
    ...tables.value.map((table) => ({
      value: table.code,
      label: `台账 · ${table.name}`,
    })),
  ])

  function start(): void {
    if (started) return
    started = true
    error.value = ''
    void catalog.run(loadCatalog, {
      ok: (items) => {
        error.value = ''
        tables.value = items
      },
      fail: (caught) => {
        started = false
        error.value = describeError(caught)
      },
      settled: () => undefined,
    })
  }

  /** @param source 来源取值 */
  function columnsOf(source: string): SourceColumn[] {
    if (source.startsWith('collect:'))
      return collectColumns(collectSources(), source)
    if (source.startsWith('api:')) return apiColumns(apiSources(), source)
    return Object.hasOwn(cache.columns.value, source)
      ? (cache.columns.value[source] ?? [])
      : []
  }

  /** @param source 来源取值 */
  function labelOf(source: string): string {
    return options.value.find((item) => item.value === source)?.label ?? source
  }

  onBeforeUnmount(() => catalog.cancel())
  return {
    options,
    error,
    start,
    ensure: cache.ensure,
    columnsOf,
    labelOf,
    tables,
  }
}
