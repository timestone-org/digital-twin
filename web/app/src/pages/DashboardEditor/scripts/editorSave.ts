/**
 * @fileoverview 编排大屏元数据与布局的双轴保存及用户反馈，确保元数据先于布局保存。
 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import type { useDashboardDoc } from '@/composables/useDashboardDoc'
import type { SaveOutcome } from '@/features/ai/saveTool'
import { toLayoutInput } from '@/features/dashboard/editorDoc'
import { moduleConfigIssues } from '@/features/dashboard/moduleConfigIssues'
import { clearDraft } from './editorDraft'
import type { EditorMeta } from './useEditorMeta'

/** 大屏保存编排所需的依赖集合。 */
export interface SaveDeps {
  editor: DashboardEditor
  file: ReturnType<typeof useDashboardDoc>
  meta: EditorMeta
  /** 失败提示回调。 */
  onFail: () => void
}

/**
 * 保存大屏布局并在当前文档仍有效时更新保存基线。
 * @param deps 保存依赖
 * @param snapshot 待保存的节点快照
 * @param isCurrent 判断当前编辑器会话是否仍指向本次保存目标
 */
async function saveLayout(
  deps: SaveDeps,
  snapshot: readonly DashboardNodePayload[],
  isCurrent: () => boolean,
): Promise<boolean> {
  const fresh = deps.file.dashboard.value
  if (fresh === null) return false
  const saved = await deps.file.save({
    expectedVersion: fresh.rowVersion,
    nodes: toLayoutInput(snapshot),
  })
  if (saved === null) {
    if (isCurrent()) deps.onFail()
    return false
  }
  if (isCurrent()) deps.editor.markSaved(snapshot, saved.nodes)
  return true
}

/**
 * 按元数据先行的顺序保存大屏；仅在对应内容有改动时提交。
 * @param deps 保存依赖
 */
export async function saveDashboard(deps: SaveDeps): Promise<boolean> {
  const { editor, file, meta } = deps
  if (file.dashboard.value === null || file.saving.value || file.loading.value)
    return false
  const targetId = file.dashboard.value.id
  const version = file.resourceVersion
  /** 判断当前编辑器会话是否仍指向发起保存时的大屏。 */
  const isCurrent = () =>
    file.resourceVersion === version && file.dashboard.value?.id === targetId
  editor.flush()
  const snapshot = editor.nodes.value
  const isLayoutDirty = editor.isDirty.value
  const patch = meta.toPatch()
  if (patch !== null) {
    const savedMeta = await file.saveMeta(patch)
    if (savedMeta === null) {
      if (isCurrent()) deps.onFail()
      return false
    }
    if (!isCurrent()) return !isLayoutDirty
    meta.acceptSaved(savedMeta, patch)
  }
  return isLayoutDirty ? saveLayout(deps, snapshot, isCurrent) : true
}

/** 带配置校验、提示反馈与后续清理的保存依赖。 */
interface SaveWithFeedbackDeps {
  captureThumbnail: (dashboard: DashboardPayload) => Promise<void>
  editor: DashboardEditor
  file: ReturnType<typeof useDashboardDoc>
  meta: EditorMeta
  getManifest: GetModuleManifest
  toast: {
    error: (message: string) => void
    success: (message: string) => void
  }
}

/**
 * 校验模块配置后执行保存，并统一发送成功或失败提示。
 * @param deps 保存与反馈依赖
 */
export async function saveDashboardWithFeedback(
  deps: SaveWithFeedbackDeps,
): Promise<SaveOutcome> {
  const issues = moduleConfigIssues(deps.editor.nodes.value, deps.getManifest)
  if (issues.length > 0) {
    const message = `配置无效：${issues.join('；')}`
    deps.toast.error(message)
    return { isSaved: false, message }
  }
  const failure: { message: string | null } = { message: null }
  const generation = deps.file.resourceVersion
  const done = await saveDashboard({
    editor: deps.editor,
    file: deps.file,
    meta: deps.meta,
    onFail: () => {
      failure.message =
        deps.file.conflict.value ?? deps.file.error.value ?? '保存失败'
      deps.toast.error(failure.message)
    },
  })
  if (done) {
    deps.toast.success('大屏已保存')
    const dashboard = deps.file.dashboard.value
    if (dashboard !== null && generation === deps.file.resourceVersion) {
      if (!deps.editor.isDirty.value && !deps.meta.isDirty.value)
        clearDraft(dashboard.id)
      void deps.captureThumbnail(dashboard)
    }
  }
  return { isSaved: done, message: failure.message }
}
