/** @fileoverview 公式库页面的写操作状态与流程封装，涵盖新建编辑弹窗、启停、恢复出厂口径与删除。 */

import { ref, type Ref } from 'vue'
import type { DatasetFormulaDef } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as formulas from '@/api/datasetFormulas'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 写操作辅助函数共享的页面依赖集合。 */
interface Deps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  blocked: Ref<string | null>
  reload: () => Promise<void>
  busyIds: Set<string>
}

/** 公式库页面写操作控制器接口。 */
export interface FormulaOps {
  editing: Ref<DatasetFormulaDef | null>
  isFormOpen: Ref<boolean>
  blocked: Ref<string | null>
  openCreate: () => void
  openEdit: (formula: DatasetFormulaDef) => void
  toggleEnabled: (formula: DatasetFormulaDef) => Promise<void>
  restorePreset: (formula: DatasetFormulaDef) => Promise<void>
  removeFormula: (formula: DatasetFormulaDef) => Promise<void>
  afterSaved: (message: string) => Promise<void>
  dismissBlocked: () => void
}

/**
 * 提取公式被引用导致操作被拒绝时的原因文案。
 * @param caught 请求抛出的异常
 */
function inUseReason(caught: unknown): string | null {
  const isBlocked =
    caught instanceof BizError &&
    caught.code === ERROR_CODES.datasetFormulaInUse
  return isBlocked ? caught.message : null
}

/**
 * 展示写操作失败原因；存在引用拦截时保留页面级提示。
 * @param deps 页面依赖集合
 * @param caught 请求抛出的异常
 */
function reportFailure(deps: Deps, caught: unknown): void {
  const blocked = inUseReason(caught)
  if (blocked === null) {
    deps.toast.error(describeError(caught))
    return
  }
  deps.blocked.value = blocked
  deps.toast.error('操作未完成，请查看页面顶部的原因说明。')
}

/**
 * 按公式标识串行化执行写操作，防止同一公式重复触发。
 * @param deps 页面依赖集合
 * @param id 目标公式标识
 * @param task 待执行的异步操作
 */
async function runExclusive(
  deps: Deps,
  id: string,
  task: () => Promise<void>,
): Promise<void> {
  if (deps.busyIds.has(id)) return
  deps.busyIds.add(id)
  try {
    await task()
  } finally {
    deps.busyIds.delete(id)
  }
}

/**
 * 切换指定公式的启用状态并在停用前请求确认。
 * @param deps 页面依赖集合
 * @param formula 目标公式定义
 */
async function toggleEnabled(
  deps: Deps,
  formula: DatasetFormulaDef,
): Promise<void> {
  await runExclusive(deps, formula.id, async () => {
    if (formula.is_enabled && !(await askDisable(deps, formula))) return
    deps.blocked.value = null
    try {
      await formulas.updateDatasetFormula(formula.id, {
        is_enabled: !formula.is_enabled,
      })
    } catch (caught) {
      reportFailure(deps, caught)
      return
    }
    deps.toast.success(formula.is_enabled ? '已停用' : '已启用')
    await deps.reload()
  })
}

/**
 * 弹出停用公式的影响确认对话框。
 * @param deps 页面依赖集合
 * @param formula 待停用的公式定义
 */
function askDisable(deps: Deps, formula: DatasetFormulaDef): Promise<boolean> {
  return deps.confirm.ask({
    title: '停用公式',
    message:
      `停用后，台账将无法解析对「${formula.name}」的引用，` +
      '可能导致数据录入、批量导入、人工修正和重算失败。' +
      '若仍存在引用，系统将阻止停用。',
    confirmText: '停用',
    danger: true,
  })
}

/**
 * 在用户确认后将预设公式恢复为出厂定义。
 * @param deps 页面依赖集合
 * @param formula 待恢复的公式定义
 */
async function restorePreset(
  deps: Deps,
  formula: DatasetFormulaDef,
): Promise<void> {
  await runExclusive(deps, formula.id, async () => {
    const confirmed = await deps.confirm.ask({
      title: '恢复出厂口径',
      message:
        `将把「${formula.name}」的名称、分类、公式体和形参恢复为出厂设置。` +
        '引用该公式的台账列需重算后才能更新历史结果。' +
        '公式的启用状态保持不变。',
      confirmText: '恢复',
    })
    if (!confirmed) return
    deps.blocked.value = null
    try {
      await formulas.restoreDatasetFormula(formula.id)
    } catch (caught) {
      reportFailure(deps, caught)
      return
    }
    deps.toast.success('已恢复出厂口径，请重算引用该公式的台账列。')
    await deps.reload()
  })
}

/**
 * 在用户确认后删除指定公式。
 * @param deps 页面依赖集合
 * @param formula 待删除的公式定义
 */
async function removeFormula(
  deps: Deps,
  formula: DatasetFormulaDef,
): Promise<void> {
  await runExclusive(deps, formula.id, async () => {
    const confirmed = await deps.confirm.ask({
      title: '删除公式',
      message:
        `删除公式「${formula.name}」后无法恢复。` +
        '若台账列或其他公式仍在引用该公式，请先解除引用。' +
        '系统不支持强制删除公式。',
      confirmText: '删除',
      danger: true,
    })
    if (!confirmed) return
    deps.blocked.value = null
    try {
      await formulas.deleteDatasetFormula(formula.id)
    } catch (caught) {
      reportFailure(deps, caught)
      return
    }
    deps.toast.success('公式已删除')
    await deps.reload()
  })
}

/**
 * 创建公式库页面的写操作控制器。
 * @param reload 写操作完成后重新加载公式列表的函数
 */
export function useFormulaOps(reload: () => Promise<void>): FormulaOps {
  const blocked = ref<string | null>(null)
  const deps: Deps = {
    toast: useToast(),
    confirm: useConfirm(),
    blocked,
    reload,
    busyIds: new Set<string>(),
  }
  const editing = ref<DatasetFormulaDef | null>(null)
  const isFormOpen = ref(false)

  return {
    editing,
    isFormOpen,
    blocked,
    openCreate: () => {
      editing.value = null
      isFormOpen.value = true
    },
    openEdit: (formula) => {
      editing.value = formula
      isFormOpen.value = true
    },
    toggleEnabled: (formula) => toggleEnabled(deps, formula),
    restorePreset: (formula) => restorePreset(deps, formula),
    removeFormula: (formula) => removeFormula(deps, formula),
    afterSaved: async (message) => {
      blocked.value = null
      deps.toast.success(message)
      await reload()
    },
    dismissBlocked: () => (blocked.value = null),
  }
}
