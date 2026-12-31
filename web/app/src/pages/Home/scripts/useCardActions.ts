/** @fileoverview 大屏卡片操作及复制、导出的点位绑定确认状态。 */
import { ref, type Ref } from 'vue'
import { useRouter, type Router } from 'vue-router'
import { useConfirm, useToast } from '@dt/ui'

import { deleteDashboard, updateDashboard } from '@/api/dashboard'
import type { DashboardSummary } from '@/api/dashboardWire'
import { duplicateDashboard, exportDashboard } from '@/api/dashboardTransfer'
import { fromExportPackage } from '@/api/dashboardTransferWire'
import { describeError } from '@/composables/useAsyncList'
import { useWorkspace, type Workspace } from '@/features/workspace/context'
import { downloadJson } from '@/utils/downloadJson'

/** 大屏卡片操作集合与当前处理状态。 */
export interface CardActions {
  transfer: Ref<{
    operation: 'export' | 'copy'
    dashboard: DashboardSummary
  } | null>
  confirmTransfer: (includePointBindings: boolean) => Promise<void>
  /** 当前正在处理的大屏标识，用于展示忙碌状态。 */
  busyDashboardId: Ref<string | null>
  busyLabel: Ref<string>
  preview: (dashboard: DashboardSummary) => void
  edit: (dashboard: DashboardSummary) => void
  duplicate: (dashboard: DashboardSummary) => Promise<void>
  rename: (dashboard: DashboardSummary, name: string) => Promise<void>
  exportOne: (dashboard: DashboardSummary) => Promise<void>
  remove: (dashboard: DashboardSummary) => Promise<void>
}

/** 卡片操作共享的提示、工作区与刷新上下文。 */
interface ActionContext {
  toast: ReturnType<typeof useToast>
  workspace: Workspace | null
  busyDashboardId: Ref<string | null>
  busyLabel: Ref<string>
  onChanged: () => Promise<void>
}

/**
 * 在指定大屏的忙碌状态下执行操作并在成功后刷新列表。
 * @param context 共享状态与刷新回调
 * @param dashboardId 目标大屏标识
 * @param label 忙碌提示文案
 * @param task 待执行的大屏操作
 */
async function withBusy(
  context: ActionContext,
  dashboardId: string,
  label: string,
  task: () => Promise<void>,
): Promise<void> {
  context.busyDashboardId.value = dashboardId
  context.busyLabel.value = label
  try {
    await task()
    await context.onChanged()
  } catch (caught) {
    context.toast.error(describeError(caught))
  } finally {
    context.busyDashboardId.value = null
  }
}

/**
 * 导出指定大屏并提示结果。
 * @param context 共享提示与状态上下文
 * @param dashboard 待导出的大屏
 * @param includePointBindings 是否包含点位绑定
 */
async function exportOne(
  context: ActionContext,
  dashboard: DashboardSummary,
  includePointBindings: boolean,
): Promise<void> {
  try {
    const packed = fromExportPackage(
      await exportDashboard(dashboard.id, { includePointBindings }),
    )
    downloadJson(packed, dashboard.name)
    context.toast.success(`已导出「${dashboard.name}」`)
  } catch (caught) {
    context.toast.error(describeError(caught))
  }
}

/**
 * 经用户确认后删除指定大屏并清理关联页签。
 * @param context 共享状态与刷新上下文
 * @param confirm 确认弹窗服务
 * @param dashboard 待删除的大屏
 */
async function remove(
  context: ActionContext,
  confirm: ReturnType<typeof useConfirm>,
  dashboard: DashboardSummary,
): Promise<void> {
  const confirmed = await confirm.ask({
    title: '删除大屏',
    message:
      `删除「${dashboard.name}」将同时移除大屏布局、${dashboard.nodeCount} 个模块及其` +
      '数据绑定。此操作不可撤销。',
    confirmText: '删除',
    danger: true,
  })
  if (!confirmed) return
  await withBusy(context, dashboard.id, '删除中…', async () => {
    await deleteDashboard(dashboard.id)
    context.workspace?.evict(
      (tab) => tab.route.params['dashboardId'] === dashboard.id,
    )
    context.toast.success('大屏已删除')
  })
}

/**
 * 打开指定大屏的预览页面。
 * @param router 路由导航实例
 * @param ctx 共享状态与提示上下文
 * @param id 目标大屏标识
 */
async function previewDashboard(
  router: Router,
  ctx: ActionContext,
  id: string,
): Promise<void> {
  ctx.busyDashboardId.value = id
  ctx.busyLabel.value = '正在打开大屏…'
  try {
    await router.push({ name: 'dashboard-view', params: { dashboardId: id } })
  } catch (error) {
    ctx.toast.error(describeError(error))
  } finally {
    if (ctx.busyDashboardId.value === id) ctx.busyDashboardId.value = null
  }
}

/**
 * 跳转至指定大屏的目标路由。
 * @param router 路由导航实例
 * @param name 目标路由名称
 * @param dashboardId 目标大屏标识
 */
function goTo(router: Router, name: string, dashboardId: string): void {
  void router.push({ name, params: { dashboardId } })
}

/**
 * 提供大屏卡片的预览、编辑、重命名、复制、导出与删除操作。
 * @param onChanged 大屏变更后的列表刷新回调
 */
export function useCardActions(onChanged: () => Promise<void>): CardActions {
  const router = useRouter()
  const confirm = useConfirm()
  const context: ActionContext = {
    toast: useToast(),
    workspace: useWorkspace(),
    busyDashboardId: ref<string | null>(null),
    busyLabel: ref('处理中…'),
    onChanged,
  }
  const transfer = ref<CardActions['transfer']['value']>(null)

  /**
   * 按当前待确认操作执行大屏导出或复制。
   * @param includePointBindings 是否包含点位绑定
   */
  async function confirmTransfer(includePointBindings: boolean): Promise<void> {
    const choice = transfer.value
    transfer.value = null
    if (choice === null) return
    const dashboard = choice.dashboard
    if (choice.operation === 'export') {
      await exportOne(context, dashboard, includePointBindings)
      return
    }
    await withBusy(context, dashboard.id, '复制中…', async () => {
      const copy = await duplicateDashboard(dashboard.id, {
        includePointBindings,
      })
      context.toast.success(`已复制为「${copy.name}」`)
    })
  }

  return {
    transfer,
    confirmTransfer,
    busyDashboardId: context.busyDashboardId,
    busyLabel: context.busyLabel,
    preview: (dashboard) =>
      void previewDashboard(router, context, dashboard.id),
    edit: (dashboard) => goTo(router, 'dashboard-editor', dashboard.id),
    duplicate: (dashboard) => {
      transfer.value = { operation: 'copy', dashboard }
      return Promise.resolve()
    },
    rename: (dashboard, name) =>
      withBusy(context, dashboard.id, '重命名中…', async () => {
        await updateDashboard(dashboard.id, { name })
        context.toast.success('大屏已重命名')
      }),
    exportOne: (dashboard) => {
      transfer.value = { operation: 'export', dashboard }
      return Promise.resolve()
    },
    remove: (dashboard) => remove(context, confirm, dashboard),
  }
}
