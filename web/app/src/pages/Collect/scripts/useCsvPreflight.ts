/** @fileoverview CSV 预检：全量比对编码、检查新增缺项与文件重复。 */
import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
} from 'vue'
import type {
  CollectPoint,
  CollectPointImportItemInput,
  CollectProtocol,
} from '@dt/contracts'

import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { duplicatedCodes, parsePointCsv, type ParseResult } from './pointCsv'
import { checkCsvRow } from './pointCsvRow'
import { listAllPoints } from './listAllPoints'

/** 表格里的一条「读不了」。`id` 只是给表格做键。 */
export interface ErrorRow {
  id: string
  line: number
  error: string
}

export interface CsvPreflight {
  fileName: Ref<string>
  parsed: Ref<ParseResult | null>
  /** 取不到已有点位时的原因；取到了就是 null。 */
  scanError: Ref<string | null>
  isSkippingExisting: Ref<boolean>
  isScanning: Ref<boolean>
  goodCount: ComputedRef<number>
  errorRows: ComputedRef<ErrorRow[]>
  duplicated: ComputedRef<string[]>
  conflicting: ComputedRef<string[]>
  /** 真正会提交的那些。跳过已存在时把冲突行滤掉。 */
  submittable: ComputedRef<CollectPointImportItemInput[]>
  /** 文件内撞码只能改文件：跳过开关救不了它。 */
  isBlocked: ComputedRef<boolean>
  /** 重置并重新扫一遍库里已有的编码。弹窗打开时调。 */
  reset: (sourceId: string) => Promise<void>
  /** 收下一份文件。 */
  take: (file: File) => Promise<void>
  cancel: () => void
}

/** 由「解析结果 + 库里已有编码 + 跳过开关」派生出来的那几件。 */
type Derived = Pick<
  CsvPreflight,
  | 'goodCount'
  | 'errorRows'
  | 'duplicated'
  | 'conflicting'
  | 'submittable'
  | 'isBlocked'
>

function derive(
  parsed: Ref<ParseResult | null>,
  existing: Ref<Map<string, CollectPoint>>,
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
  return {
    goodCount: computed(() => good.value.length),
    errorRows: computed(() =>
      rows.value
        .filter((row) => row.error !== null)
        .map((row) => ({
          id: String(row.line),
          line: row.line,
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
  const parsed = ref<ParseResult | null>(null)
  const scanError = ref<string | null>(null)
  const isSkippingExisting = ref(false)
  const isScanning = ref(false)
  const existingPoints = shallowRef(new Map<string, CollectPoint>())
  const scan = useRacedFetch()
  const fileRead = useRacedFetch()

  function cancel(): void {
    scan.cancel()
    fileRead.cancel()
    isScanning.value = false
  }
  onScopeDispose(cancel)

  async function reset(sourceId: string): Promise<void> {
    fileName.value = ''
    parsed.value = null
    scanError.value = null
    fileRead.cancel()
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
    ...derive(parsed, existingPoints, protocol, isSkippingExisting),
    reset,
    take: (file) => readCsvFile(file, { fileName, parsed }, fileRead),
    cancel,
  }
}

async function readCsvFile(
  file: File,
  state: Pick<CsvPreflight, 'fileName' | 'parsed'>,
  reader: RacedFetch,
): Promise<void> {
  state.fileName.value = file.name
  state.parsed.value = null
  await reader.run(async () => parsePointCsv(await file.text()), {
    ok: (result) => {
      state.parsed.value = result
    },
    fail: () => {
      state.parsed.value = { rows: [], fatal: '文件读取失败，请重新选择文件' }
    },
    settled: () => undefined,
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
