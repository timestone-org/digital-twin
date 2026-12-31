/** @fileoverview 提供点位的创建、更新、删除、写值与导出操作。 */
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

/** 点位写操作依赖集合。 */
interface Deps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  sourceId: () => string
}

/** 点位写操作对外接口。 */
export interface PointOps {
  create: (item: CollectPointItemInput) => Promise<boolean>
  update: (pointId: string, input: CollectPointUpdateInput) => Promise<boolean>
  remove: (point: CollectPoint) => Promise<boolean>
  write: (
    point: CollectPoint,
    payload: { value: unknown; key: string },
  ) => Promise<boolean>
  exportCsv: (sourceCode: string) => Promise<void>
  /** 读取当前数据源下的全部点位。 */
  fetchAll: () => Promise<CollectPoint[]>
}

/**
 * 提示未经现场验证的寻址串校验结果。
 * @param deps 操作依赖
 * @param checks 寻址串校验结果列表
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

/**
 * 创建新点位并提示校验结果。
 * @param deps 操作依赖
 * @param item 新建点位数据
 */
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

/**
 * 更新指定点位并提示校验结果。
 * @param deps 操作依赖
 * @param pointId 点位 ID
 * @param input 点位更新数据
 */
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

/**
 * 经用户确认后删除指定点位。
 * @param deps 操作依赖
 * @param point 待删除点位
 */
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

/**
 * 向指定点位下发写值且失败不自动重试。
 * @param deps 操作依赖
 * @param point 目标点位
 * @param payload 写入值与幂等键
 */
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

/**
 * 导出数据源全部点位为 CSV 文件。
 * @param deps 操作依赖
 * @param sourceCode 数据源编码
 */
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
 * 创建点位写操作集合。
 * @param sourceId 获取当前数据源 ID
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
