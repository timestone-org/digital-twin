/** @fileoverview 模板另存与删除弹窗的业务操作与状态。 */
import { ref, type Ref } from 'vue'
import { useConfirm, useToast } from '@dt/ui'
import type { DashboardTemplateSummary } from '@dt/contracts'

import type { DashboardSummary } from '@/api/dashboardWire'
import {
  createDashboardTemplate,
  deleteDashboardTemplate,
} from '@/api/dashboardTemplates'
import { describeError } from '@/composables/useAsyncList'

/** 另存为模板时的基本信息。 */
export interface TemplateDraft {
  name: string
  category: string
  description: string
}

/** 模板弹窗流程的状态与操作集合。 */
export interface TemplateDialogFlow {
  busy: Ref<boolean>
  save: (dashboard: DashboardSummary, draft: TemplateDraft) => Promise<boolean>
  /** 经用户确认后删除模板。 */
  drop: (template: DashboardTemplateSummary) => Promise<boolean>
}

/** 提供将大屏另存为模板及删除模板的操作。 */
export function useTemplateDialogFlow(): TemplateDialogFlow {
  const toast = useToast()
  const confirm = useConfirm()
  const busy = ref(false)

  /**
   * 将指定大屏另存为模板。
   * @param dashboard 来源大屏
   * @param draft 模板基本信息
   */
  async function save(
    dashboard: DashboardSummary,
    draft: TemplateDraft,
  ): Promise<boolean> {
    busy.value = true
    try {
      await createDashboardTemplate({
        sourceDashboardId: dashboard.id,
        name: draft.name,
        category: draft.category === '' ? undefined : draft.category,
        description: draft.description === '' ? undefined : draft.description,
      })
      toast.success(`已存为模板「${draft.name}」`)
      return true
    } catch (caught) {
      toast.error(describeError(caught))
      return false
    } finally {
      busy.value = false
    }
  }

  /**
   * 经用户确认后删除指定模板。
   * @param template 待删除的模板
   */
  async function drop(template: DashboardTemplateSummary): Promise<boolean> {
    const agreed = await confirm.ask({
      title: '删除模板',
      message:
        `删除模板「${template.name}」不会影响已通过该模板创建的大屏。` +
        '删除后将无法再使用该模板创建大屏。',
      confirmText: '删除',
      danger: true,
    })
    if (!agreed) return false
    busy.value = true
    try {
      await deleteDashboardTemplate(template.id)
      toast.success('模板已删除')
      return true
    } catch (caught) {
      toast.error(describeError(caught))
      return false
    } finally {
      busy.value = false
    }
  }

  return { busy, save, drop }
}
