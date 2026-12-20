/** @fileoverview 绑定面板编辑动作到孪生文档态的映射。 */
import type { BindingPayload } from '@dt/contracts'

import {
  withPickedPoint,
  withRowRemoved,
} from '@/features/dashboard/bindingSlots'
import { createBinding, sortBindings } from '@/features/dashboard/editorDoc'

import type { TwinDoc } from './twinDoc'

/** 绑定编辑动作集合。 */
export interface TwinBindingActions {
  /** 写入或更新一条绑定。 */
  write: (binding: BindingPayload) => void
  /** 整批写入同一撤销帧。 */
  writeMany: (list: readonly BindingPayload[]) => void
  /** 给未绑定的槽位创建一条空绑定。 */
  bind: (fieldKey: string) => void
  /** 解除一条绑定。 */
  drop: (fieldKey: string) => void
  /** 删除数组槽的指定行并前移后续行。 */
  removeRow: (slotKey: string, rowIndex: number) => void
  /** 将选中的点位写入指定绑定。 */
  applyPickedPoint: (fieldKey: string, pointKey: string) => void
}

/**
 * 写入或替换同字段键的绑定并按规范顺序返回新列表。
 * @param bindings 原绑定列表
 * @param binding 待写入的绑定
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
 * 创建绑定编辑动作集合。
 * @param doc 孪生文档态
 * @param nodeId 所属大屏节点标识读取函数
 */
export function createTwinBindingActions(
  doc: TwinDoc,
  nodeId: () => string,
): TwinBindingActions {
  /**
   * 将新的绑定列表提交到文档态。
   * @param next 新绑定列表
   * @param slotKey 连续编辑合并用的槽位键
   */
  function commit(next: readonly BindingPayload[], slotKey?: string): void {
    if (slotKey === undefined) {
      doc.commitBindings(next)
      return
    }
    doc.commitBindings(next, `binding:${nodeId()}:${slotKey}`)
  }

  return {
    write: (binding) =>
      commit(upsert(doc.bindings.value, binding), binding.fieldKey),

    writeMany: (list) => {
      if (list.length > 0) commit(list.reduce(upsert, [...doc.bindings.value]))
    },

    bind: (fieldKey) =>
      commit(upsert(doc.bindings.value, createBinding(nodeId(), fieldKey))),

    drop: (fieldKey) =>
      commit(doc.bindings.value.filter((item) => item.fieldKey !== fieldKey)),

    removeRow: (slotKey, rowIndex) =>
      commit(withRowRemoved(doc.bindings.value, slotKey, rowIndex)),

    applyPickedPoint: (fieldKey, pointKey) => {
      const current = doc.bindings.value.find(
        (item) => item.fieldKey === fieldKey,
      )
      if (current === undefined) return
      commit(
        upsert(doc.bindings.value, withPickedPoint(current, pointKey)),
        fieldKey,
      )
    },
  }
}
