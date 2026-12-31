/** @fileoverview 部署入口的批量启停、修订保护与删除。 */
import type { ModelDeployment } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtDataViewSelection } from '@dt/ui'
import { computed } from 'vue'
import * as modeling from '@/api/modeling'
import { useAuthStore } from '@/stores/auth'
import { useModelingBatch } from '../../scripts/useModelingBatch'
import { ModelingBatchRejected } from '../../scripts/modelingBatch'
import type {
  ModelingBatchAction,
  ModelingBatchContext,
} from '../../scripts/modelingBatch'

/**
 * 带修订校验地更新单个部署的启停状态。
 * @param row 目标部署记录
 * @param context 批次执行上下文
 * @param enabled 目标启用状态
 */
async function setEnabled(
  row: ModelDeployment,
  context: ModelingBatchContext,
  enabled: boolean,
): Promise<ModelDeployment> {
  const current =
    row.revision === undefined
      ? await context.read((signal) =>
          modeling.getModelDeployment(row.id, signal),
        )
      : row
  context.ensureActive()
  if (current.revision === undefined)
    throw new ModelingBatchRejected('服务没有返回修订号，请刷新后再操作')
  return modeling.updateModelDeployment(row.id, {
    is_enabled: enabled,
    expected_revision: current.revision,
  })
}

/**
 * 构造部署批量启用或停用操作定义。
 * @param enabled 目标启用状态
 */
function buildActivation(
  enabled: boolean,
): ModelingBatchAction<ModelDeployment> {
  return {
    label: enabled ? '批量启用服务' : '批量停用服务',
    message: enabled
      ? '启用所选部署，第三方可通过现有稳定地址调用固定模型版本。'
      : '停用所选部署，第三方对这些稳定地址的模型调用将立即被拒绝，模型版本和调用记录保留。',
    danger: !enabled,
    skip: (row) =>
      row.is_enabled === enabled ? `服务已${enabled ? '启用' : '停用'}` : null,
    action: (row, context) => setEnabled(row, context, enabled),
  }
}

/**
 * 管理已发布模型部署的批量选择、启停与删除。
 * @param rows 获取当前页部署列表
 * @param onDone 批次完成后的刷新回调
 * @param isDisabled 获取当前是否禁用批量操作
 * @param scope 获取当前列表作用域标识
 */
export function useDeploymentBatch(
  rows: () => readonly ModelDeployment[],
  onDone: () => Promise<void>,
  isDisabled: () => boolean,
  scope: () => string = () => '',
) {
  const auth = useAuthStore()
  const allowed = computed(() => auth.can([PERMISSION_CODES.modelingPublish]))
  const batch = useModelingBatch(
    rows,
    (row) => row.name,
    () => `${scope()}:${allowed.value}`,
  )
  const selection = computed<DtDataViewSelection<ModelDeployment> | undefined>(
    () =>
      allowed.value
        ? {
            selectedIds: batch.selectedIds.value,
            disabled: batch.isBusy.value || isDisabled(),
            rowLabel: (row) => `服务 ${row.name}`,
          }
        : undefined,
  )
  /**
   * 批量启用或停用当前所选部署。
   * @param enabled 目标启用状态
   */
  async function toggle(enabled: boolean): Promise<void> {
    if (!allowed.value || isDisabled()) return
    const report = await batch.run(buildActivation(enabled))
    if (report !== null) await onDone()
  }
  /** 批量删除当前所选部署。 */
  async function remove(): Promise<void> {
    if (!allowed.value || isDisabled()) return
    const report = await batch.run({
      label: '批量删除服务',
      message:
        '永久删除所选部署及其调用记录，第三方调用地址将立即返回不存在。模型版本本身保留；需要暂停调用时可以停用服务。',
      danger: true,
      action: (row) => modeling.deleteModelDeployment(row.id),
    })
    if (report !== null) await onDone()
  }
  return { batch, selection, allowed, toggle, remove }
}
