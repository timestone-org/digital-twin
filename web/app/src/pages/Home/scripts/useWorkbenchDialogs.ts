/** @fileoverview 工作台弹窗的打开、关闭与关联大屏目标状态。 */
import { ref, type Ref } from 'vue'

import type { DashboardSummary } from '@/api/dashboardWire'
import type { WorkbenchDialogName } from './dialogs'

/** 工作台弹窗开关及目标大屏状态集合。 */
export interface WorkbenchDialogs {
  /** 当前打开的弹窗名称。 */
  openName: Ref<WorkbenchDialogName | null>
  /** 当前弹窗关联的目标大屏。 */
  target: Ref<DashboardSummary | null>
  isOpen: (name: WorkbenchDialogName) => boolean
  open: (name: WorkbenchDialogName, target?: DashboardSummary) => void
  close: () => void
}

/** 管理工作台当前打开的弹窗及其关联大屏目标。 */
export function useWorkbenchDialogs(): WorkbenchDialogs {
  const openName = ref<WorkbenchDialogName | null>(null)
  const target = ref<DashboardSummary | null>(null)

  /**
   * 判断指定弹窗当前是否打开。
   * @param name 弹窗名称
   */
  function isOpen(name: WorkbenchDialogName): boolean {
    return openName.value === name
  }

  /**
   * 打开指定弹窗并更新其关联目标大屏。
   * @param name 弹窗名称
   * @param next 可选的关联大屏
   */
  function open(name: WorkbenchDialogName, next?: DashboardSummary): void {
    target.value = next ?? null
    openName.value = name
  }

  /** 关闭当前弹窗并清空关联目标。 */
  function close(): void {
    openName.value = null
    target.value = null
  }

  return { openName, target, isOpen, open, close }
}
