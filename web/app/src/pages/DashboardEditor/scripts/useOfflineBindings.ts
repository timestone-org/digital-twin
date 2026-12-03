/** @fileoverview 大屏绑定模板的下载、回填预览和单次保存。 */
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

interface OfflineBindingDeps {
  file: DashboardDoc
  editor: DashboardEditor
  isMetaDirty: () => boolean
  getManifest: GetModuleManifest
  access: () => OfflineBindingAccess
  onSaved: (count: number) => void
}

type OfflineOperation = ExportFormat | 'preview' | 'save'

/** 离线绑定只以已保存版本为准。 */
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

/** 页面切走或换屏时作废旧预览，并取消在途读取。 */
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

  function close(): void {
    read.cancel()
    open.value = false
    working.value = null
    error.value = ''
    review.value = null
  }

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

type BindingSession = ReturnType<typeof useBindingSession>

/** 共享导出和预览的忙碌态与错误出口。 */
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

/** 提交预览版本，并用服务器回包同步同一张大屏的编辑器。 */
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
  // 在途助手操作可能改了草稿。保留草稿，阻止旧草稿覆盖已保存的绑定。
  else
    file.conflict.value =
      '绑定已保存，期间大屏草稿发生改动，请重新加载后继续编辑'
  if (report) {
    session.close()
    deps.onSaved(prepared.plan.changeCount)
  }
}

function submissionError(file: DashboardDoc): string {
  return file.conflict.value ?? file.error.value ?? '绑定保存失败'
}

/** 在已保存的画布上准备、预览并提交点位绑定。 */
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
