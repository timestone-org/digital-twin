/** @fileoverview 大屏新建、导入包读取、导入与校验弹窗的业务操作与状态。 */
import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'
import { useToast } from '@dt/ui'
import type { DashboardExportPayload, UnresolvedBinding } from '@dt/contracts'

import { validateDashboard, type ValidationReport } from '@/api/dashboard'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import type { NewDashboardPayload } from './payloads'
import {
  createDashboardFrom,
  importInto,
  readExportFile,
  type CreatedDashboard,
  type ImportChoice,
} from './workbenchWrites'

/** 大屏弹窗流程的状态与操作集合。 */
export interface DashboardDialogFlow {
  busy: Ref<boolean>
  validating: Ref<boolean>
  validation: Ref<ValidationReport | null>
  /** 当前已就绪的导入包内容。 */
  payload: Ref<DashboardExportPayload | null>
  /** 最近一次创建或导入的大屏结果。 */
  created: Ref<CreatedDashboard | null>
  unresolved: ComputedRef<UnresolvedBinding[]>
  pick: (file: File) => Promise<void>
  clearPayload: () => void
  dismiss: () => void
  create: (input: NewDashboardPayload) => Promise<boolean>
  runImport: (projectId: string, choice: ImportChoice) => Promise<boolean>
  validate: (dashboardId: string) => Promise<void>
  clearValidation: () => void
}

/** 大屏弹窗流程共享的提示与状态上下文。 */
interface Context {
  toast: ReturnType<typeof useToast>
  busy: Ref<boolean>
  created: Ref<CreatedDashboard | null>
  payload: Ref<DashboardExportPayload | null>
}

/**
 * 执行大屏创建或导入任务并记录结果。
 * @param context 共享提示与状态上下文
 * @param task 创建或导入任务
 */
async function build(
  context: Context,
  task: () => Promise<CreatedDashboard>,
): Promise<boolean> {
  context.busy.value = true
  try {
    const made = await task()
    context.created.value = made
    context.toast.success(`已创建「${made.name}」`)
    return true
  } catch (caught) {
    context.toast.error(describeError(caught))
    return false
  } finally {
    context.busy.value = false
  }
}

/**
 * 将已选导入包导入指定项目。
 * @param context 共享提示与状态上下文
 * @param projectId 目标项目标识
 * @param choice 导入选项
 */
async function runImport(
  context: Context,
  projectId: string,
  choice: ImportChoice,
): Promise<boolean> {
  const packed = context.payload.value
  if (packed === null) return false
  const done = await build(context, () => importInto(projectId, packed, choice))
  if (done) context.payload.value = null
  return done
}

/** 提供大屏新建、导入与校验弹窗的状态管理与操作。 */
export function useDashboardDialogFlow(): DashboardDialogFlow {
  const context: Context = {
    toast: useToast(),
    busy: ref(false),
    created: ref<CreatedDashboard | null>(null),
    payload: ref<DashboardExportPayload | null>(null),
  }
  const files = useRacedFetch()
  const validator = useRacedFetch()
  onScopeDispose(() => {
    files.cancel()
    validator.cancel()
  })
  const validating = ref(false)
  const validation = ref<ValidationReport | null>(null)

  /**
   * 对指定大屏执行配置校验。
   * @param dashboardId 待校验的大屏标识
   */
  async function validate(dashboardId: string): Promise<void> {
    validating.value = true
    validation.value = null
    await validator.run(() => validateDashboard(dashboardId), {
      ok: (report) => {
        validation.value = report
      },
      fail: (caught) => {
        context.toast.error(describeError(caught))
      },
      settled: () => {
        validating.value = false
      },
    })
  }

  /** 清空当前大屏校验状态与结果。 */
  function clearValidation(): void {
    validator.cancel()
    validating.value = false
    validation.value = null
  }

  return {
    busy: context.busy,
    validating,
    validation,
    payload: context.payload,
    created: context.created,
    unresolved: computed(() => context.created.value?.unresolvedBindings ?? []),
    pick: (file) =>
      files.run(() => readExportFile(file), {
        ok: (payload) => {
          context.payload.value = payload
        },
        fail: (caught) => context.toast.error(describeError(caught)),
        settled: () => undefined,
      }),
    clearPayload: () => {
      files.cancel()
      context.payload.value = null
    },
    dismiss: () => {
      context.created.value = null
    },
    create: (input) => build(context, () => createDashboardFrom(input)),
    runImport: (projectId, choice) => runImport(context, projectId, choice),
    validate,
    clearValidation,
  }
}
