/**
 * @fileoverview 点位表上那几个写动作：建、改、删、下发写值、导出。
 *
 * 从面板里拆出来不是为了短，是因为这几件各自都有一条**不能省的口径**，
 * 混在渲染逻辑里迟早被人顺手改掉：
 * - 寻址串校验的 `unverified` 档必须如实提示，不许当成通过。
 * - 删点位被大屏绑着时会 409，确认文案要先把这件事说清。
 * - 写值失败**绝不自动重试**，幂等键由弹窗那次意图带过来。
 *
 * 每个动作都是模块级函数、显式收一个 `deps`：composable 只负责把 toast 与
 * confirm 取出来接上，这样动作本身在测试里不需要挂组件实例。
 */
import type {
  CollectAddressCheck,
  CollectPoint,
  CollectPointItemInput,
  CollectPointUpdateInput,
} from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as collect from '@/api/collect'
import { describeError } from '@/composables/useAsyncList'
import { downloadCsv } from '@/utils/downloadJson'
import { listAllPoints } from './listAllPoints'
import { pointsToCsv } from './pointCsv'

interface Deps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  sourceId: () => string
}

export interface PointOps {
  create: (item: CollectPointItemInput) => Promise<boolean>
  update: (pointId: string, input: CollectPointUpdateInput) => Promise<boolean>
  remove: (point: CollectPoint) => Promise<boolean>
  write: (
    point: CollectPoint,
    payload: { value: unknown; key: string },
  ) => Promise<boolean>
  exportCsv: (sourceCode: string) => Promise<void>
  /** 取这个数据源下的全部点位。导出与冲突预检共用。 */
  fetchAll: () => Promise<CollectPoint[]>
}

/**
 * 校验结论如实说。
 * ⚠ `unverified` 不是「通过」：采集侧离线或超时都落这一档，静默当成通过会让
 * 一条根本读不到的寻址串看起来完全正常。
 */
function warnUnverified(
  deps: Deps,
  checks: readonly CollectAddressCheck[],
): void {
  const unverified = checks.find((check) => check.status === 'unverified')
  if (unverified === undefined) return
  deps.toast.warning(
    unverified.detail?.trim() ||
      '寻址串尚未经现场验证，请在采集启动后核对点位读数。',
  )
}

async function createPoint(
  deps: Deps,
  item: CollectPointItemInput,
): Promise<boolean> {
  try {
    const batch = await collect.createPoints({
      source_id: deps.sourceId(),
      items: [item],
    })
    warnUnverified(deps, batch.address_checks)
    deps.toast.success('点位已创建')
    return true
  } catch (caught) {
    deps.toast.error(describeError(caught))
    return false
  }
}

async function updatePoint(
  deps: Deps,
  pointId: string,
  input: CollectPointUpdateInput,
): Promise<boolean> {
  try {
    const saved = await collect.updatePoint(pointId, input)
    warnUnverified(
      deps,
      saved.address_check === null ? [] : [saved.address_check],
    )
    deps.toast.success('点位已保存')
    return true
  } catch (caught) {
    deps.toast.error(describeError(caught))
    return false
  }
}

async function removePoint(deps: Deps, point: CollectPoint): Promise<boolean> {
  const ok = await deps.confirm.ask({
    title: '删除点位',
    message:
      `删除点位「${point.name}」（${point.code}）后无法恢复。已归档的历史数据按点位编码保留。` +
      '若大屏仍引用该点位，系统将阻止直接删除并列出相关大屏。',
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return false
  try {
    await collect.deletePoint(point.id)
    deps.toast.success('点位已删除')
    return true
  } catch (caught) {
    deps.toast.error(describeError(caught))
    return false
  }
}

/** 下发写值。⚠ 失败不自动重试——超时不代表没写成功。 */
async function writeValue(
  deps: Deps,
  point: CollectPoint,
  payload: { value: unknown; key: string },
): Promise<boolean> {
  try {
    const result = await collect.writePoint(
      point.id,
      payload.value,
      payload.key,
    )
    if (result.is_written) {
      deps.toast.success(`已向「${point.name}」下发`)
      return true
    }
    deps.toast.error(
      '采集端未确认写入结果。请先核对设备实际状态，避免重复写入。',
    )
    return false
  } catch (caught) {
    deps.toast.error(describeError(caught))
    return false
  }
}

async function exportPoints(deps: Deps, sourceCode: string): Promise<void> {
  try {
    const all = await listAllPoints(deps.sourceId())
    downloadCsv(pointsToCsv(all), `${sourceCode}-点位`)
    deps.toast.success(`已导出 ${all.length} 个点位`)
  } catch (caught) {
    deps.toast.error(describeError(caught))
  }
}

/**
 * 造一套点位写动作。
 * @param sourceId 取当前数据源 id
 */
export function usePointOps(sourceId: () => string): PointOps {
  const deps: Deps = {
    toast: useToast(),
    confirm: useConfirm(),
    sourceId,
  }
  return {
    create: (item) => createPoint(deps, item),
    update: (pointId, input) => updatePoint(deps, pointId, input),
    remove: (point) => removePoint(deps, point),
    write: (point, payload) => writeValue(deps, point, payload),
    exportCsv: (sourceCode) => exportPoints(deps, sourceCode),
    fetchAll: () => listAllPoints(deps.sourceId()),
  }
}
