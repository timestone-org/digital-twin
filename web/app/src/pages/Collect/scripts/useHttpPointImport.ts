/** @fileoverview 管理 HTTP JSON 点位导入的编码预检与批量提交。 */
import { ref, type Ref } from 'vue'
import type { CollectPointItemInput } from '@dt/contracts'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { importPoints, type ImportOutcome } from './pointImport'
import { listAllPoints } from './listAllPoints'

/**
 * 读取数据源全部已有点位编码集合。
 * @param sourceId 数据源 ID
 * @param signal 取消信号
 */
async function scanExisting(
  sourceId: string,
  signal: AbortSignal,
): Promise<Set<string>> {
  const points = await listAllPoints(sourceId, signal)
  return new Set(points.map((point) => point.code))
}

/** HTTP 点位导入流程上下文。 */
interface ImportContext {
  sourceId: () => string
  existing: Ref<Set<string>>
  isScanning: Ref<boolean>
  isSubmitting: Ref<boolean>
  error: Ref<string | null>
  outcome: Ref<ImportOutcome | null>
  scan: ReturnType<typeof useRacedFetch>
  submission: ReturnType<typeof useRacedFetch>
}

/**
 * 重置导入状态并重新扫描已有点位编码。
 * @param ctx 导入流程上下文
 */
async function reset(ctx: ImportContext): Promise<void> {
  cancel(ctx)
  ctx.existing.value = new Set()
  ctx.error.value = null
  ctx.outcome.value = null
  ctx.isScanning.value = true
  await ctx.scan.run((signal) => scanExisting(ctx.sourceId(), signal), {
    ok: (codes) => {
      ctx.existing.value = codes
    },
    fail: (caught) => {
      ctx.error.value = `无法读取已有点位：${describeError(caught)}`
    },
    settled: () => {
      ctx.isScanning.value = false
    },
  })
}

/**
 * 批量提交待导入的点位映射。
 * @param ctx 导入流程上下文
 * @param items 待导入点位列表
 * @param onImported 导入成功后的回调
 */
async function submit(
  ctx: ImportContext,
  items: readonly CollectPointItemInput[],
  onImported: () => void,
): Promise<void> {
  if (
    ctx.isSubmitting.value ||
    ctx.isScanning.value ||
    ctx.error.value !== null ||
    items.length === 0
  )
    return
  const target = ctx.sourceId()
  ctx.isSubmitting.value = true
  await ctx.submission.run(() => importPoints(target, items), {
    ok: (result) => {
      ctx.outcome.value = result
      if (result.created > 0) onImported()
    },
    fail: (caught) => {
      ctx.error.value = describeError(caught)
    },
    settled: () => {
      ctx.isSubmitting.value = false
    },
  })
}

/**
 * 取消预检与提交中的异步请求。
 * @param ctx 导入流程上下文
 */
function cancel(ctx: ImportContext): void {
  ctx.scan.cancel()
  ctx.submission.cancel()
  ctx.isScanning.value = false
  ctx.isSubmitting.value = false
}

/**
 * 创建 HTTP JSON 点位导入状态与操作集合。
 * @param sourceId 获取当前数据源 ID
 */
export function useHttpPointImport(sourceId: () => string) {
  const ctx: ImportContext = {
    sourceId,
    existing: ref(new Set<string>()),
    isScanning: ref(false),
    isSubmitting: ref(false),
    error: ref<string | null>(null),
    outcome: ref<ImportOutcome | null>(null),
    scan: useRacedFetch(),
    submission: useRacedFetch(),
  }
  return {
    existing: ctx.existing,
    isScanning: ctx.isScanning,
    isSubmitting: ctx.isSubmitting,
    error: ctx.error,
    outcome: ctx.outcome,
    reset: () => reset(ctx),
    submit: (items: readonly CollectPointItemInput[], onImported: () => void) =>
      submit(ctx, items, onImported),
    cancel: () => cancel(ctx),
  }
}
