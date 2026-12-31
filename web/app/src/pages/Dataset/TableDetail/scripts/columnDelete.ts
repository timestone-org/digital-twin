/** @fileoverview 台账列删除的两段式确认与引用冲突提示流程。 */

import type { Ref } from 'vue'
import type { DatasetColumn } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'
import type { useConfirm, useToast } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 删除列流程所需的交互与数据依赖。 */
export interface ColumnDeleteDeps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  tableId: () => string
  /** 当前列清单，用于映射显示名称。 */
  columns: Ref<DatasetColumn[]>
  reloadColumns: () => Promise<void>
}

const DEPENDENT_FIELD = /^columns\[(.+)]$/ // 引用列字段路径匹配规则

/**
 * 从删除冲突异常中提取引用目标列的列标识列表。
 * @param caught 捕获的异常对象
 */
export function referencedKeys(caught: unknown): string[] | null {
  if (
    !(caught instanceof BizError) ||
    caught.code !== ERROR_CODES.datasetColumnInUse
  ) {
    return null
  }
  return caught.details.flatMap((one) => {
    const matched = DEPENDENT_FIELD.exec(one.field)
    return matched?.[1] === undefined ? [] : [matched[1]]
  })
}

/**
 * 将列标识列表格式化为展示名称文本。
 * @param columns 当前列清单
 * @param keys 引用列标识列表
 */
function nameThem(
  columns: readonly DatasetColumn[],
  keys: readonly string[],
): string {
  return keys
    .map((key) => columns.find((one) => one.key === key)?.name ?? key)
    .map((name) => `「${name}」`)
    .join('、')
}

/**
 * 弹出列删除确认对话框。
 * @param deps 删除流程依赖
 * @param column 待删除的列
 * @param referenced 引用该列的列标识列表；为空表示初次确认
 */
function askRemove(
  deps: ColumnDeleteDeps,
  column: DatasetColumn,
  referenced: readonly string[] | null,
): Promise<boolean> {
  const head = `将删除列「${column.name}」。`
  const isBlocked = referenced !== null && referenced.length > 0
  const tail = isBlocked
    ? `以下列的公式引用了当前列，删除后将无法正常计算。请逐项修改引用关系。${nameThem(deps.columns.value, referenced ?? [])}`
    : '已录入的值将保留，但不再显示或参与计算。'
  return deps.confirm.ask({
    title: '删除列',
    message: `${head}${tail}`,
    confirmText: isBlocked ? '仍然删除' : '删除',
    danger: true,
  })
}

/**
 * 列删除成功后提示用户并刷新列清单。
 * @param deps 删除流程依赖
 */
async function afterRemoved(deps: ColumnDeleteDeps): Promise<void> {
  deps.toast.success('列已删除')
  await deps.reloadColumns()
}

/**
 * 强制删除被公式引用的列。
 * @param deps 删除流程依赖
 * @param column 待删除的列
 */
async function forceRemove(
  deps: ColumnDeleteDeps,
  column: DatasetColumn,
): Promise<void> {
  try {
    await dataset.deleteDatasetColumn(deps.tableId(), column.id, true)
  } catch (caught) {
    deps.toast.error(describeError(caught))
    return
  }
  await afterRemoved(deps)
}

/**
 * 执行列删除流程，存在引用冲突时升级为二次确认。
 * @param deps 删除流程依赖
 * @param column 待删除的列
 */
export async function removeColumn(
  deps: ColumnDeleteDeps,
  column: DatasetColumn,
): Promise<void> {
  if (!(await askRemove(deps, column, null))) return
  try {
    await dataset.deleteDatasetColumn(deps.tableId(), column.id)
  } catch (caught) {
    const referenced = referencedKeys(caught)
    if (referenced === null) {
      deps.toast.error(describeError(caught))
      return
    }
    if (await askRemove(deps, column, referenced)) {
      await forceRemove(deps, column)
    }
    return
  }
  await afterRemoved(deps)
}
