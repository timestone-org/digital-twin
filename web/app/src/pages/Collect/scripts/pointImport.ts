/** @fileoverview 批量建点与 CSV 点位导入的分批提交与结果汇总。 */
import type {
  CollectPointItemInput,
  CollectPointImportItemInput,
} from '@dt/contracts'
import { COLLECT_POINT_BATCH_MAX } from '@dt/contracts'

import * as collect from '@/api/collect'
import { newIdempotencyKey } from '@/api/idempotency'
import { describeError } from '@/composables/useAsyncList'

/** 导入提交进度。 */
export interface ImportProgress {
  /** 已提交完成的条数（含失败批）。 */
  done: number
  total: number
}

/** 单批导入失败信息。 */
export interface ImportFailure {
  /** 失败批在整份文件中的序号（从 1 开始）。 */
  batch: number
  /** 该批涉及的点位编码列表。 */
  codes: string[]
  message: string
}

/** 批量建点结果统计。 */
export interface ImportOutcome {
  created: number
  failures: ImportFailure[]
  /** 未经现场确认的寻址串数量。 */
  unverified: number
}

/** CSV 增量导入结果统计。 */
export interface CsvImportOutcome extends ImportOutcome {
  updated: number
  unchanged: number
}

/**
 * 按指定大小将列表切分为多个批次。
 * @param items 待分批的列表
 * @param size 单批最大条数
 */
export function chunk<T>(
  items: readonly T[],
  size: number = COLLECT_POINT_BATCH_MAX,
): T[][] {
  const batches: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size))
  }
  return batches
}

/**
 * 分批提交新增点位并汇总成功数与失败批。
 * @param sourceId 目标数据源 ID
 * @param items 待创建的点位列表
 * @param onProgress 每批完成后的进度回调
 */
export async function importPoints(
  sourceId: string,
  items: readonly CollectPointItemInput[],
  onProgress: (progress: ImportProgress) => void = () => undefined,
): Promise<ImportOutcome> {
  const batches = chunk(items)
  const outcome: ImportOutcome = { created: 0, failures: [], unverified: 0 }
  let done = 0
  for (const [index, batch] of batches.entries()) {
    try {
      const result = await collect.createPoints(
        { source_id: sourceId, items: batch },
        newIdempotencyKey(),
      )
      outcome.created += result.items.length
      outcome.unverified += result.address_checks.filter(
        (check) => check.status === 'unverified',
      ).length
    } catch (caught) {
      outcome.failures.push({
        batch: index + 1,
        codes: batch.map((item) => item.code),
        message: describeError(caught),
      })
    }
    done += batch.length
    onProgress({ done, total: items.length })
  }
  return outcome
}

/**
 * 分批提交 CSV 点位新增或更新并汇总结果。
 * @param sourceId 目标数据源 ID
 * @param items 待导入的点位列表
 * @param onProgress 每批完成后的进度回调
 * @param isSkippingExisting 是否跳过已存在的点位编码
 */
export async function importCsvPoints(
  sourceId: string,
  items: readonly CollectPointImportItemInput[],
  onProgress: (progress: ImportProgress) => void = () => undefined,
  isSkippingExisting = false,
): Promise<CsvImportOutcome> {
  const outcome: CsvImportOutcome = {
    created: 0,
    updated: 0,
    unchanged: 0,
    failures: [],
    unverified: 0,
  }
  let done = 0
  for (const [index, batch] of chunk(items).entries()) {
    try {
      const result = await collect.importPoints(
        {
          source_id: sourceId,
          items: batch,
          is_skipping_existing: isSkippingExisting,
        },
        newIdempotencyKey(),
      )
      outcome.created += result.created_count
      outcome.updated += result.updated_count
      outcome.unchanged += result.unchanged_count
      outcome.unverified += result.address_checks.filter(
        (check) => check.status === 'unverified',
      ).length
    } catch (caught) {
      outcome.failures.push({
        batch: index + 1,
        codes: batch.map((item) => item.code),
        message: describeError(caught),
      })
    }
    done += batch.length
    onProgress({ done, total: items.length })
  }
  return outcome
}
