/**
 * @fileoverview 报告可用数据来源目录与字段清单的按需加载管理。
 */
import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import type { DatasetTableSummary, ReportBody } from '@dt/contracts'
import { listDatasetColumns, listDatasetTables } from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

/** 模板中的第三方接口数据来源列表。 */
type ApiSources = NonNullable<ReportBody['api_sources']>
/** 模板中的采集点位数据来源列表。 */
type CollectSources = NonNullable<ReportBody['collect_sources']>

/** 数据来源字段描述。 */
export interface SourceColumn {
  key: string
  name: string
  dataType: string
}

/** 数据来源下拉选项。 */
export interface SourceOption {
  value: string
  label: string
}

const MAX_CATALOG_PAGES = 50 // 台账目录分页加载上限
const PAGE_SIZE = 200 // 台账目录每页条数

/** 分页拉取全部台账目录摘要。 */
async function loadCatalog(): Promise<DatasetTableSummary[]> {
  const result: DatasetTableSummary[] = []
  for (let page = 1; page <= MAX_CATALOG_PAGES; page += 1) {
    const found = await listDatasetTables({ page, size: PAGE_SIZE })
    result.push(...found.items)
    if (result.length >= found.total || !found.items.length) return result
  }
  throw new Error('台账目录超过加载上限')
}

/**
 * 提取指定第三方接口来源的字段列表。
 * @param sources 接口来源清单
 * @param source 目标来源取值
 */
function apiColumns(sources: ApiSources, source: string): SourceColumn[] {
  const found = sources.find((item) => `api:${item.code}` === source)
  return (found?.columns ?? []).map((column) => ({
    key: column.key,
    name: column.name,
    dataType: column.data_type ?? 'number',
  }))
}

/**
 * 提取指定采集来源的字段列表。
 * @param sources 采集来源清单
 * @param source 目标来源取值
 */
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

/**
 * 管理台账来源字段列表的按需加载状态。
 * @param tables 台账目录列表引用
 * @param error 错误消息引用
 */
function useColumnCache(
  tables: Ref<DatasetTableSummary[]>,
  error: Ref<string>,
) {
  const columns: Ref<Record<string, SourceColumn[]>> = ref({})
  const loading = new Set<string>()
  /**
   * 按需加载指定台账来源的字段清单。
   * @param source 来源取值
   */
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
 * 提供报告数据来源目录选项与字段查询能力。
 * @param apiSources 模板草稿中的接口来源读取函数
 * @param collectSources 模板草稿中的采集来源读取函数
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

  /** 触发台账来源目录加载。 */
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

  /**
   * 获取指定来源对应的字段列表。
   * @param source 来源取值
   */
  function columnsOf(source: string): SourceColumn[] {
    if (source.startsWith('collect:'))
      return collectColumns(collectSources(), source)
    if (source.startsWith('api:')) return apiColumns(apiSources(), source)
    return Object.hasOwn(cache.columns.value, source)
      ? (cache.columns.value[source] ?? [])
      : []
  }

  /**
   * 获取指定来源对应的显示名称。
   * @param source 来源取值
   */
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
