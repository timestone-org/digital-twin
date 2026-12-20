/** @fileoverview 管理点位表多选状态与单条或批量归档开关操作。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { CollectPoint } from '@dt/contracts'
import { useToast } from '@dt/ui'

import * as collect from '@/api/collect'
import { describeError } from '@/composables/useAsyncList'

import { runBounded } from './runBounded'

/** 归档操作共享的状态与依赖上下文。 */
interface Ctx {
  toast: ReturnType<typeof useToast>
  reload: () => Promise<void>
  selected: Ref<Set<string>>
  batchBusy: Ref<boolean>
  rowBusy: Ref<Set<string>>
  failures: Ref<Map<string, string>>
}

/** 点位多选与归档操作对外暴露的状态及方法。 */
export interface ArchiveOps {
  selected: Ref<Set<string>>
  selectedCount: ComputedRef<number>
  batchBusy: Ref<boolean>
  /** 行内开关正在提交的点位 ID 集合。 */
  rowBusy: Ref<Set<string>>
  failures: Ref<Map<string, string>>
  toggleSelect: (id: string, isOn: boolean) => void
  selectAll: (ids: readonly string[]) => void
  clearSelection: () => void
  /** 切换单个点位的归档开关。 */
  toggleArchive: (point: CollectPoint, next: boolean) => Promise<void>
  /** 批量切换选中点位的归档开关。 */
  batchArchive: (next: boolean) => Promise<void>
}

/**
 * 切换单个点位的记录历史开关并刷新列表。
 * @param ctx 归档操作上下文
 * @param point 目标点位
 * @param next 目标开关状态
 */
async function toggleArchive(
  ctx: Ctx,
  point: CollectPoint,
  next: boolean,
): Promise<void> {
  const busy = new Set(ctx.rowBusy.value)
  busy.add(point.id)
  ctx.rowBusy.value = busy
  try {
    await collect.updatePoint(point.id, { archive_enabled: next })
    ctx.toast.success(
      next ? `已开启记录历史：${point.name}` : `已关闭记录历史：${point.name}`,
    )
    await ctx.reload()
  } catch (caught) {
    ctx.toast.error(describeError(caught))
  } finally {
    const done = new Set(ctx.rowBusy.value)
    done.delete(point.id)
    ctx.rowBusy.value = done
  }
}

/**
 * 批量切换已选中点位的记录历史开关并保留失败项。
 * @param ctx 归档操作上下文
 * @param next 目标开关状态
 */
async function batchArchive(ctx: Ctx, next: boolean): Promise<void> {
  const selection = ctx.selected.value
  const ids = [...selection]
  if (ids.length === 0 || ctx.batchBusy.value) return
  ctx.batchBusy.value = true
  try {
    const results = await runBounded(ids, (id) =>
      collect.updatePoint(id, { archive_enabled: next }),
    )
    const failed = results.filter((one) => one.status === 'rejected').length
    if (failed === 0) {
      ctx.toast.success(
        `已${next ? '开启' : '关闭'}记录历史：${ids.length} 个点位`,
      )
    } else {
      ctx.toast.error(`${ids.length - failed} 个成功，${failed} 个失败`)
    }
    if (ctx.selected.value !== selection) return
    ctx.failures.value = new Map(
      results.flatMap((result, index) => {
        const id = ids[index]
        return result.status === 'rejected' && id !== undefined
          ? [[id, describeError(result.reason)]]
          : []
      }),
    )
    ctx.selected.value = new Set(
      ids.filter((_, index) => results[index]?.status === 'rejected'),
    )
    await ctx.reload()
  } finally {
    ctx.batchBusy.value = false
  }
}

/**
 * 更新单个点位的选中状态。
 * @param ctx 归档操作上下文
 * @param id 点位 ID
 * @param isOn 是否选中
 */
function toggleSelect(ctx: Ctx, id: string, isOn: boolean): void {
  const next = new Set(ctx.selected.value)
  if (isOn) next.add(id)
  else next.delete(id)
  ctx.selected.value = next
}

/**
 * 创建点位多选与记录历史开关操作状态。
 * @param reload 变更完成后刷新列表的回调
 */
export function useArchiveOps(reload: () => Promise<void>): ArchiveOps {
  const ctx: Ctx = {
    toast: useToast(),
    reload,
    selected: ref(new Set<string>()),
    batchBusy: ref(false),
    rowBusy: ref(new Set<string>()),
    failures: ref(new Map<string, string>()),
  }
  return {
    selected: ctx.selected,
    selectedCount: computed(() => ctx.selected.value.size),
    batchBusy: ctx.batchBusy,
    rowBusy: ctx.rowBusy,
    failures: ctx.failures,
    toggleSelect: (id, isOn) => toggleSelect(ctx, id, isOn),
    selectAll: (ids) => (ctx.selected.value = new Set(ids)),
    clearSelection: () => {
      ctx.selected.value = new Set()
      ctx.failures.value = new Map()
    },
    toggleArchive: (point, next) => toggleArchive(ctx, point, next),
    batchArchive: (next) => batchArchive(ctx, next),
  }
}
