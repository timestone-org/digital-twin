/** @fileoverview 提供已保存大屏的点位绑定模板导出、导入预览与单次提交功能。 */
import type { DashboardPayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'

import type { DashboardDoc } from '@/composables/useDashboardDoc'
import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { toLayoutInput } from '@/features/dashboard/editorDoc'
import { useWorkspacePage } from '@/features/workspace/context'
import type { OfflineBindingAccess } from './offlineBindingTypes'
import {
  buildTemplate,
  downloadTemplate,
  isReadyToApply,
  operationError,
  prepareImport,
  type ExportFormat,
  type PendingImport,
} from './offlineBindingTransfer'

/** 离线绑定操作依赖。 */
interface OfflineBindingDeps {
  file: DashboardDoc
  editor: DashboardEditor
  isMetaDirty: () => boolean
  getManifest: GetModuleManifest
  access: () => OfflineBindingAccess
  onSaved: (count: number) => void
}

/** 离线绑定当前执行的操作类型。 */
type OfflineOperation = ExportFormat | 'preview' | 'save'

/** 返回当前阻止离线绑定操作的原因，可操作时返回空字符串。 */
function blockedReason({
  file,
  editor,
  isMetaDirty,
}: OfflineBindingDeps): string {
  if (file.conflict.value !== null) return file.conflict.value
  if (file.dashboard.value === null || file.loading.value) return '请先打开大屏'
  if (file.saving.value) return '正在保存大屏'
  return editor.isDirty.value || isMetaDirty() ? '请先保存大屏草稿' : ''
}

/**
 * 管理离线绑定面板的会话状态，在切换页面或大屏时自动重置。
 * @param deps 离线绑定操作依赖
 */
function useBindingSession(deps: OfflineBindingDeps) {
  const { file } = deps
  const workspacePage = useWorkspacePage()
  const read = useRacedFetch()
  const open = ref(false)
  const working = ref<OfflineOperation | null>(null)
  const error = ref('')
  const review = shallowRef<PendingImport | null>(null)
  const blocked = computed(() => blockedReason(deps))
  const canApply = computed(
    () =>
      working.value === null &&
      blocked.value === '' &&
      isReadyToApply(review.value, file.dashboard.value),
  )

  /** 关闭面板并重置当前预览、忙碌态与错误信息。 */
  function close(): void {
    read.cancel()
    open.value = false
    working.value = null
    error.value = ''
    review.value = null
  }

  /**
   * 切换面板打开状态，提交期间阻止主动关闭。
   * @param value 目标开关状态
   */
  function setOpen(value: boolean): void {
    if (value) open.value = true
    else if (working.value !== 'save') close()
  }

  watch(
    [
      () => file.dashboard.value?.id,
      file.loading,
      () => workspacePage?.active.value,
    ],
    close,
  )
  onUnmounted(close)

  return {
    open,
    working,
    error,
    review,
    blocked,
    canApply,
    close,
    setOpen,
    read,
  }
}

/** 离线绑定会话状态与控制接口类型。 */
type BindingSession = ReturnType<typeof useBindingSession>

/**
 * 在统一忙碌态与错误处理下执行模板导出或导入预览任务。
 * @param session 离线绑定会话状态
 * @param opened 当前打开的大屏载荷
 * @param operation 当前执行的读取操作类型
 * @param run 实际异步读取任务
 * @param accept 任务成功后的结果处理回调
 */
async function readFor<T>(
  session: BindingSession,
  opened: DashboardPayload | null,
  operation: Exclude<OfflineOperation, 'save'>,
  run: (opened: DashboardPayload, signal: AbortSignal) => Promise<T>,
  accept: (result: T, opened: DashboardPayload) => void,
): Promise<void> {
  const { blocked, error, read, working } = session
  if (blocked.value !== '' || opened === null || working.value !== null) return
  working.value = operation
  error.value = ''
  await read.run((signal) => run(opened, signal), {
    ok: (result) => accept(result, opened),
    fail: (caught) => {
      error.value = operationError(caught)
    },
    settled: () => {
      working.value = null
    },
  })
}

/**
 * 提交已预览的点位绑定结果并同步编辑器保存状态。
 * @param deps 离线绑定操作依赖
 * @param session 离线绑定会话状态
 */
async function applyBindings(
  deps: OfflineBindingDeps,
  session: BindingSession,
): Promise<void> {
  const { file, editor } = deps
  const { review, canApply, working, error } = session
  const prepared = review.value
  if (prepared === null || !canApply.value) return
  const generation = file.resourceVersion
  const editorNodes = editor.nodes.value
  working.value = 'save'
  error.value = ''
  const saved = await file.save({
    expectedVersion: prepared.rowVersion,
    nodes: toLayoutInput(prepared.plan.nodes),
  })
  if (file.resourceVersion !== generation) return
  const report = review.value === prepared
  if (report) working.value = null
  if (saved === null) {
    if (report) error.value = submissionError(file)
    return
  }
  if (editor.nodes.value === editorNodes)
    editor.markSaved(editorNodes, saved.nodes)
  else
    file.conflict.value =
      '绑定已保存，期间大屏草稿发生改动，请重新加载后继续编辑'
  if (report) {
    session.close()
    deps.onSaved(prepared.plan.changeCount)
  }
}

/**
 * 提取绑定提交失败时的提示信息。
 * @param file 大屏文档状态
 */
function submissionError(file: DashboardDoc): string {
  return file.conflict.value ?? file.error.value ?? '绑定保存失败'
}

/**
 * 提供已保存大屏的绑定模板导出、导入预览与提交操作。
 * @param deps 离线绑定操作依赖
 */
export function useOfflineBindings(deps: OfflineBindingDeps) {
  const { file } = deps
  const session = useBindingSession(deps)
  return {
    open: session.open,
    working: session.working,
    error: session.error,
    review: session.review,
    blocked: session.blocked,
    canApply: session.canApply,
    setOpen: session.setOpen,
    exportTemplate: (format: ExportFormat) =>
      readFor(
        session,
        file.dashboard.value,
        format,
        (opened, signal) => buildTemplate(format, opened, deps, signal),
        downloadTemplate,
      ),
    preview: (input: File) => {
      session.review.value = null
      return readFor(
        session,
        file.dashboard.value,
        'preview',
        (opened, signal) => prepareImport(input, opened, deps, signal),
        (prepared) => {
          session.review.value = prepared
        },
      )
    },
    apply: () => applyBindings(deps, session),
  }
}
