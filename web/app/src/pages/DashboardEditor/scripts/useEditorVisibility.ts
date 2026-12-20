/** @fileoverview 管理编辑器内节点的本地临时显隐状态并同步投影节点与布局框。 */
import type { GetModuleManifest } from '@dt/runtime'
import { computed, ref, watch, type Ref } from 'vue'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { layoutFrames } from '@/features/dashboard/editorLayout'
import {
  toggleEditorNodeVisibility,
  withEditorNodeVisibility,
} from './editorVisibility'

/**
 * 维护编辑器节点的本地临时显隐并随大屏切换重置。
 * @param editor 编辑器节点状态
 * @param getManifest 模块清单查询函数
 * @param dashboardId 当前大屏 ID 引用
 * @param reloadDocument 重新加载文档的异步函数
 */
export function useEditorVisibility(
  editor: Pick<DashboardEditor, 'nodes'>,
  getManifest: GetModuleManifest,
  dashboardId: Readonly<Ref<string>>,
  reloadDocument: () => Promise<void>,
) {
  const hidden = ref<ReadonlySet<string>>(new Set())
  const nodes = computed(() =>
    withEditorNodeVisibility(editor.nodes.value, hidden.value),
  )
  const frames = computed(() => layoutFrames(nodes.value, getManifest).frames)

  /**
   * 切换指定节点的本地显隐状态。
   * @param nodeId 节点 ID
   */
  function toggle(nodeId: string): void {
    hidden.value = toggleEditorNodeVisibility(hidden.value, nodeId)
  }

  /** 清空本地临时显隐状态并重新加载文档。 */
  function reload(): void {
    hidden.value = new Set()
    void reloadDocument()
  }

  watch(dashboardId, reload, { immediate: true })

  return { nodes, frames, toggle, reload }
}
