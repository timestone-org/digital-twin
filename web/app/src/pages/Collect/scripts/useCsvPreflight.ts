/** @fileoverview 点位文件（Excel .xlsx / CSV）预检：全量比对编码、检查新增缺项与文件重复。 */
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

/** 表格里的一条「读不了」。`id` 只是给表格做键。 */
export interface ErrorRow {
  id: string
  line: number
  code: string
  name: string
  address: string
  error: string
}

export type ImportPreviewStatus =
  'new' | 'update' | 'skip' | 'error' | 'duplicate'

/** 预检表格里的统一预览行，覆盖新增、更新、跳过、冲突与校验异常。 */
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

export interface CsvPreflight {
  fileName: Ref<string>
  parsed: ShallowRef<ParseResult | null>
  /** 取不到已有点位时的原因；取到了就是 null。 */
  scanError: Ref<string | null>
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
  /** 真正会提交的那些。跳过已存在时把冲突行滤掉。 */
  submittable: ComputedRef<CollectPointImportItemInput[]>
  /** 文件内撞码只能改文件：跳过开关救不了它。 */
  isBlocked: ComputedRef<boolean>
  /** 重置并重新扫一遍库里已有的编码。弹窗打开时调。 */
  reset: (sourceId: string) => Promise<void>
  /** 清除当前已选文件，保留已扫描的库内编码。 */
  clearFile: () => void
  /** 收下一份文件（支持 .xlsx 与 .csv）。 */
  take: (file: File) => Promise<void>
  cancel: () => void
}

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

function firstNonEmpty(
  ...values: readonly (string | null | undefined)[]
): string {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '') return value
  }
  return ''
}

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

  function cancel(): void {
    scan.cancel()
    fileRead.cancel()
    isScanning.value = false
    isReading.value = false
  }
  onScopeDispose(cancel)

  function clearFile(): void {
    fileRead.cancel()
    fileName.value = ''
    parsed.value = null
    isReading.value = false
  }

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

/** 翻完这个数据源下的全部点位编码。 */
async function scanExisting(
  sourceId: string,
  signal: AbortSignal,
): Promise<Map<string, CollectPoint>> {
  const points = await listAllPoints(sourceId, signal)
  return new Map(points.map((point) => [point.code, point]))
}
