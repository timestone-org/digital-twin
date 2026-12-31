/** @fileoverview 加载并管理参数面板所需的数据台账列表及列选项。 */
import type { DatasetColumn, DatasetTableSummary } from '@dt/contracts'
import type { Ref } from 'vue'
import { ref, shallowRef } from 'vue'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

import type { TableListState } from './schemaForm'

const TABLE_PAGE_SIZE = 200 // 台账列表单页拉取条数
const MAX_TABLE_PAGES = 10 // 台账列表最大翻页上限

/** 参数面板使用的台账列选项结构。 */
export interface LedgerColumn {
  key: string
  name: string
}

/** 参数面板使用的台账选项结构。 */
export interface LedgerTable {
  id: string
  code: string
  name: string
}

/**
 * 将台账摘要映射为下拉选项对象。
 * @param row 台账摘要记录
 */
function tableOf(row: DatasetTableSummary): LedgerTable {
  return { id: row.id, code: row.code, name: row.name }
}

/**
 * 将台账列定义映射为下拉选项对象。
 * @param row 台账列记录
 */
function columnOf(row: DatasetColumn): LedgerColumn {
  return { key: row.key, name: row.name }
}

/** 台账选项加载所需的权限依赖。 */
export interface LedgerDeps {
  canView: () => boolean
}

/** 分页拉取当前账号可见的全部台账摘要。 */
async function allTables(): Promise<DatasetTableSummary[]> {
  const rows: DatasetTableSummary[] = []
  for (let page = 1; page <= MAX_TABLE_PAGES; page += 1) {
    const got = await dataset.listDatasetTables({ page, size: TABLE_PAGE_SIZE })
    rows.push(...got.items)
    if (rows.length >= got.total || got.items.length === 0) break
  }
  return rows
}

/**
 * 创建按台账编码组织的列选项加载器。
 * @param deps 权限依赖配置
 * @param tables 已加载的台账列表引用
 */
function columnCache(
  deps: LedgerDeps,
  tables: Readonly<Ref<readonly LedgerTable[]>>,
) {
  const byCode = ref(new Map<string, readonly LedgerColumn[]>())
  const pending = new Set<string>()

  /**
   * 按台账编码加载对应列选项。
   * @param code 台账编码
   */
  async function load(code: string): Promise<void> {
    if (code === '' || !deps.canView()) return
    if (byCode.value.has(code) || pending.has(code)) return
    const table = tables.value.find((item) => item.code === code)
    if (table === undefined) return
    pending.add(code)
    try {
      const rows = await dataset.listDatasetColumns(table.id)
      byCode.value = new Map(byCode.value).set(code, rows.map(columnOf))
      // eslint-disable-next-line no-empty
    } catch {
    } finally {
      pending.delete(code)
    }
  }

  return {
    load,
    of: (code: string): readonly LedgerColumn[] => byCode.value.get(code) ?? [],
  }
}

/**
 * 管理数据台账列表及各台账列选项的加载状态与提示文案。
 * @param deps 权限依赖配置
 */
export function useLedgerOptions(deps: LedgerDeps) {
  const tables = shallowRef<readonly LedgerTable[]>([])
  const state = ref<TableListState>('loading')
  const note = ref('')
  const columns = columnCache(deps, tables)
  const listing = useRacedFetch()

  /**
   * 根据台账摘要列表更新展示状态与空提示。
   * @param rows 拉取到的台账摘要列表
   */
  function settle(rows: DatasetTableSummary[]): void {
    tables.value = rows.map(tableOf)
    state.value = rows.length === 0 ? 'empty' : 'ready'
    note.value = rows.length === 0 ? '暂无台账，请先在「数据台账」中创建。' : ''
  }

  /** 按权限状态拉取数据台账列表并更新加载状态。 */
  async function loadTables(): Promise<void> {
    if (!deps.canView()) {
      state.value = 'denied'
      note.value =
        '当前账号缺少台账查看权限（dataset:view），请手动填写台账编码。'
      return
    }
    state.value = 'loading'
    note.value = '正在加载台账列表…'
    await listing.run(allTables, {
      ok: settle,
      fail: (caught) => {
        tables.value = []
        state.value = 'failed'
        note.value = `台账列表加载失败。${describeError(caught)}`
      },
      settled: () => undefined,
    })
  }

  return {
    tables,
    state,
    note,
    loadTables,
    loadColumns: columns.load,
    columnsOf: columns.of,
  }
}
