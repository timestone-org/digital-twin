/** @fileoverview 管理点位导入文件的解析、全量编码比对与预检结果。 */
import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import type {
  CollectPoint,
  CollectPointImportItemInput,
  CollectProtocol,
} from '@dt/contracts'

import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import {
  duplicatedCodes,
  parsePointCsv,
  type ParsedRow,
  type ParseResult,
} from './pointCsv'
import { checkCsvRow } from './pointCsvRow'
import { listAllPoints } from './listAllPoints'
import { parsePointWorkbook } from './pointWorkbook'

/** 预检错误行信息。 */
export interface ErrorRow {
  id: string
  line: number
  code: string
  name: string
  address: string
  error: string
}

/** 预检预览行状态。 */
export type ImportPreviewStatus =
  'new' | 'update' | 'skip' | 'error' | 'duplicate'

/** 点位导入预检的统一预览行。 */
export interface ImportPreviewRow {
  id: string
  line: number
  status: ImportPreviewStatus
  code: string
  name: string
  address: string
  dataType: string
  unit: string
  error: string | null
}

/** 点位文件预检对外暴露的状态与操作。 */
export interface CsvPreflight {
  fileName: Ref<string>
  parsed: ShallowRef<ParseResult | null>
  scanError: Ref<string | null> // 读取已有点位失败原因
  isSkippingExisting: Ref<boolean>
  isScanning: Ref<boolean>
  isReading: Ref<boolean>
  existingList: ComputedRef<CollectPoint[]>
  existingCount: ComputedRef<number>
  goodCount: ComputedRef<number>
  createCount: ComputedRef<number>
  updateCount: ComputedRef<number>
  skipCount: ComputedRef<number>
  previewRows: ComputedRef<ImportPreviewRow[]>
  errorRows: ComputedRef<ErrorRow[]>
  duplicated: ComputedRef<string[]>
  conflicting: ComputedRef<string[]>
  submittable: ComputedRef<CollectPointImportItemInput[]> // 过滤后可提交项
  isBlocked: ComputedRef<boolean> // 是否因文件内重复阻断
  reset: (sourceId: string) => Promise<void> // 重置并加载已有点位
  clearFile: () => void // 清除当前已选文件
  take: (file: File) => Promise<void> // 读取并预检文件
  cancel: () => void
}

/** 预检派生的只读计算状态集合。 */
type Derived = Pick<
  CsvPreflight,
  | 'existingList'
  | 'existingCount'
  | 'goodCount'
  | 'createCount'
  | 'updateCount'
  | 'skipCount'
  | 'previewRows'
  | 'errorRows'
  | 'duplicated'
  | 'conflicting'
  | 'submittable'
  | 'isBlocked'
>

/** 计算预检行状态。 @param hasError 是否有错误 @param isDuplicated 是否重复 @param isExisting 是否已存在 @param isSkipping 是否跳过已有 */
function rowStatus(
  hasError: boolean,
  isDuplicated: boolean,
  isExisting: boolean,
  isSkipping: boolean,
): ImportPreviewStatus {
  if (hasError) return 'error'
  if (isDuplicated) return 'duplicate'
  if (isExisting) return isSkipping ? 'skip' : 'update'
  return 'new'
}

/** 返回首个非空字符串。 @param values 候选文本列表 */
function firstNonEmpty(
  ...values: readonly (string | null | undefined)[]
): string {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') return value
  }
  return ''
}

/** 提取预览行展示字段。 @param row 解析行 @param stored 已有点位记录 */
function previewFields(
  row: ParsedRow,
  stored: CollectPoint | undefined,
): Pick<ImportPreviewRow, 'name' | 'address' | 'dataType' | 'unit'> {
  const item = row.item
  const raw = row.raw
  return {
    name: firstNonEmpty(item?.name, raw?.name, stored?.name),
    address: firstNonEmpty(item?.address, raw?.address, stored?.address),
    dataType: firstNonEmpty(item?.data_type, raw?.dataType, stored?.data_type),
    unit: firstNonEmpty(item?.unit, raw?.unit, stored?.unit),
  }
}

/** 构建统一预检预览行。 @param row 解析行 @param index 行序号 @param existing 已有编码映射 @param duplicatedSet 重复编码集合 @param isSkipping 是否跳过已有 */
function buildPreviewRow(
  row: ParsedRow,
  index: number,
  existing: ReadonlyMap<string, CollectPoint>,
  duplicatedSet: ReadonlySet<string>,
  isSkipping: boolean,
): ImportPreviewRow {
  const code = firstNonEmpty(row.item?.code, row.raw?.code)
  const stored = code ? existing.get(code) : undefined
  const status = rowStatus(
    row.error !== null,
    code !== '' && duplicatedSet.has(code),
    stored !== undefined,
    isSkipping,
  )
  const duplicateMessage =
    status === 'duplicate' ? '文件内点位编码重复，请保留唯一一条' : null
  return {
    id: `${row.line}-${index}`,
    line: row.line,
    status,
    code,
    ...previewFields(row, stored),
    error: row.error ?? duplicateMessage,
  }
}

/** 派生预检统计与预览数据。 @param parsed 解析结果 @param existing 已有编码映射 @param protocol 获取协议 @param isSkipping 是否跳过已有 */
function derive(
  parsed: ShallowRef<ParseResult | null>,
  existing: ShallowRef<Map<string, CollectPoint>>,
  protocol: () => CollectProtocol | undefined,
  isSkipping: Ref<boolean>,
): Derived {
  const rows = computed(() =>
    (parsed.value?.rows ?? []).map((row) => {
      const stored = row.item && existing.value.get(row.item.code)
      if (stored && isSkipping.value) return row
      return checkCsvRow(row, stored ?? undefined, protocol())
    }),
  )
  const good = computed(() =>
    rows.value.flatMap((row) => (row.item === null ? [] : [row.item])),
  )
  const duplicated = computed(() => duplicatedCodes(parsed.value?.rows ?? []))
  const duplicatedSet = computed(() => new Set(duplicated.value))
  const previewRows = computed<ImportPreviewRow[]>(() =>
    rows.value.map((row, index) =>
      buildPreviewRow(
        row,
        index,
        existing.value,
        duplicatedSet.value,
        isSkipping.value,
      ),
    ),
  )
  return {
    existingList: computed(() => [...existing.value.values()]),
    existingCount: computed(() => existing.value.size),
    goodCount: computed(() => good.value.length),
    createCount: computed(
      () => previewRows.value.filter((row) => row.status === 'new').length,
    ),
    updateCount: computed(
      () => previewRows.value.filter((row) => row.status === 'update').length,
    ),
    skipCount: computed(
      () => previewRows.value.filter((row) => row.status === 'skip').length,
    ),
    previewRows,
    errorRows: computed(() =>
      rows.value
        .filter((row) => row.error !== null)
        .map((row, index) => ({
          id: `${row.line}-${index}`,
          line: row.line,
          code: row.item?.code ?? row.raw?.code ?? '',
          name: row.item?.name ?? row.raw?.name ?? '',
          address: row.item?.address ?? row.raw?.address ?? '',
          error: row.error ?? '',
        })),
    ),
    duplicated,
    conflicting: computed(() =>
      (parsed.value?.rows ?? []).flatMap(({ item }) =>
        item && existing.value.has(item.code) ? [item.code] : [],
      ),
    ),
    submittable: computed(() =>
      good.value.filter(
        (item) => !isSkipping.value || !existing.value.has(item.code),
      ),
    ),
    isBlocked: computed(() => duplicated.value.length > 0),
  }
}

/** 管理点位导入文件预检流程。 @param protocol 获取当前数据源协议 */
export function useCsvPreflight(
  protocol: () => CollectProtocol | undefined,
): CsvPreflight {
  const fileName = ref('')
  const parsed = shallowRef<ParseResult | null>(null)
  const scanError = ref<string | null>(null)
  const isSkippingExisting = ref(false)
  const isScanning = ref(false)
  const isReading = ref(false)
  const existingPoints = shallowRef(new Map<string, CollectPoint>())
  const scan = useRacedFetch()
  const fileRead = useRacedFetch()

  /** 取消预检相关在途请求。 */
  function cancel(): void {
    scan.cancel()
    fileRead.cancel()
    isScanning.value = false
    isReading.value = false
  }
  onScopeDispose(cancel)

  /** 清除当前已选文件及读取状态。 */
  function clearFile(): void {
    fileRead.cancel()
    fileName.value = ''
    parsed.value = null
    isReading.value = false
  }

  /** 重置预检并加载指定数据源已有点位。 @param sourceId 数据源 ID */
  async function reset(sourceId: string): Promise<void> {
    clearFile()
    scanError.value = null
    existingPoints.value = new Map()
    isScanning.value = true
    await scan.run((signal) => scanExisting(sourceId, signal), {
      ok: (points) => {
        existingPoints.value = points
      },
      fail: (caught) => {
        scanError.value = describeError(caught)
      },
      settled: () => {
        isScanning.value = false
      },
    })
  }

  return {
    fileName,
    parsed,
    scanError,
    isSkippingExisting,
    isScanning,
    isReading,
    ...derive(parsed, existingPoints, protocol, isSkippingExisting),
    reset,
    clearFile,
    take: (file) =>
      readPointFile(file, { fileName, parsed, isReading }, fileRead),
    cancel,
  }
}

/** 解析用户选择的点位文件。 @param file 待解析文件 */
async function parseSelectedFile(file: File): Promise<ParseResult> {
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.xls')) {
    return {
      rows: [],
      fatal:
        '暂不支持旧版 .xls 二进制工作簿，请在 Excel 中另存为 .xlsx 或 CSV (UTF-8) 后重新上传。',
    }
  }
  if (lower.endsWith('.xlsx')) return parsePointWorkbook(file)
  return parsePointCsv(await file.text())
}

/** 读取并解析点位文件。 @param file 待读取文件 @param state 文件读取状态 @param reader 读取控制器 */
async function readPointFile(
  file: File,
  state: Pick<CsvPreflight, 'fileName' | 'parsed' | 'isReading'>,
  reader: RacedFetch,
): Promise<void> {
  state.fileName.value = file.name
  state.parsed.value = null
  state.isReading.value = true
  await reader.run(() => parseSelectedFile(file), {
    ok: (result) => {
      state.parsed.value = result
    },
    fail: () => {
      state.parsed.value = { rows: [], fatal: '文件读取失败，请重新选择文件' }
    },
    settled: () => {
      state.isReading.value = false
    },
  })
}

/** 加载数据源全部已有点位编码映射。 @param sourceId 数据源 ID @param signal 取消信号 */
async function scanExisting(
  sourceId: string,
  signal: AbortSignal,
): Promise<Map<string, CollectPoint>> {
  const points = await listAllPoints(sourceId, signal)
  return new Map(points.map((point) => [point.code, point]))
}
