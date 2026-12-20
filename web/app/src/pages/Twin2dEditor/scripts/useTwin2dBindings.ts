/**
 * @fileoverview 2D 孪生编辑器的绑定管理组合式，提供绑定增删改、挑点弹窗状态及实时读数接入。
 */
import type { BindingPayload, CollectPoint } from '@dt/contracts'
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import {
  withPickedPoint,
  withRowRemoved,
} from '@/features/dashboard/bindingSlots'
import { createBinding, sortBindings } from '@/features/dashboard/editorDoc'

import type { Twin2dDoc } from './twin2dDoc'
import { useTwin2dLiveValues } from './useTwin2dLiveValues'
import type { Twin2dLiveValues } from './useTwin2dLiveValues'

/** 2D 孪生编辑器绑定状态与操作接口。 */
export interface Twin2dBindings {
  /** 当前绑定列表。 */
  bindings: ComputedRef<readonly BindingPayload[]>
  /** 写入单条绑定，同键原地替换。 */
  write: (binding: BindingPayload) => void
  /** 批量写入绑定并记为一笔历史。 */
  writeMany: (list: readonly BindingPayload[]) => void
  /** 为未绑定槽位创建空绑定。 */
  bind: (fieldKey: string) => void
  /** 解除指定槽位绑定。 */
  drop: (fieldKey: string) => void
  /** 删除数组槽位的指定行。 */
  removeRow: (slotKey: string, rowIndex: number) => void
  /** 当前正在挑点的槽位键，空表示弹窗未开启。 */
  pickingFieldKey: Ref<string | null>
  /** 应用挑点弹窗选中的点位。 */
  pickPoint: (point: CollectPoint) => void
  /** 同步挑点弹窗开关状态。 */
  closePicker: (isOpen: boolean) => void
  /** 当前页面共享的实时读数状态。 */
  live: Twin2dLiveValues
}

/**
 * 插入或替换指定字段键对应的绑定记录。
 * @param bindings 当前绑定列表
 * @param binding 待写入的绑定记录
 */
function upsert(
  bindings: readonly BindingPayload[],
  binding: BindingPayload,
): BindingPayload[] {
  const existing = bindings.find((item) => item.fieldKey === binding.fieldKey)
  const merged =
    existing === undefined ? binding : { ...binding, id: existing.id }
  return sortBindings([
    ...bindings.filter((item) => item.fieldKey !== binding.fieldKey),
    merged,
  ])
}

/**
 * 创建绑定管理、挑点弹窗与实时读数接入组合式状态。
 * @param doc 当前 2D 孪生文档状态访问器
 * @param dashboardId 所属大屏标识访问器
 * @param nodeId 所属大屏节点标识访问器
 */
export function useTwin2dBindings(
  doc: () => Twin2dDoc | null,
  dashboardId: () => string,
  nodeId: () => string,
): Twin2dBindings {
  const bindings = computed<readonly BindingPayload[]>(
    () => doc()?.bindings.value ?? [],
  )
  const pickingFieldKey = ref<string | null>(null)
  const live = useTwin2dLiveValues(dashboardId, () => bindings.value)

  /**
   * 将更新后的绑定列表提交至文档态。
   * @param next 整份新绑定
   * @param slotKey 连续编辑合并所用的槽键
   */
  function commit(next: readonly BindingPayload[], slotKey?: string): void {
    const key =
      slotKey === undefined ? undefined : `binding:${nodeId()}:${slotKey}`
    doc()?.commitBindings(next, key)
  }

  /**
   * 将选中的点位写入当前挑点槽位并关闭挑点态。
   * @param point 弹窗中选中的采集点位
   */
  function pickPoint(point: CollectPoint): void {
    const fieldKey = pickingFieldKey.value
    pickingFieldKey.value = null
    const current = bindings.value.find((item) => item.fieldKey === fieldKey)
    if (fieldKey === null || current === undefined) return
    commit(
      upsert(bindings.value, withPickedPoint(current, point.node_key)),
      fieldKey,
    )
  }

  return {
    bindings,
    write: (binding) =>
      commit(upsert(bindings.value, binding), binding.fieldKey),
    writeMany: (list) => {
      if (list.length > 0) commit(list.reduce(upsert, [...bindings.value]))
    },
    bind: (fieldKey) =>
      commit(upsert(bindings.value, createBinding(nodeId(), fieldKey))),
    drop: (fieldKey) =>
      commit(bindings.value.filter((item) => item.fieldKey !== fieldKey)),
    removeRow: (slotKey, rowIndex) =>
      commit(withRowRemoved(bindings.value, slotKey, rowIndex)),
    pickingFieldKey,
    pickPoint,
    closePicker: (isOpen) => {
      if (!isOpen) pickingFieldKey.value = null
    },
    live,
  }
}
