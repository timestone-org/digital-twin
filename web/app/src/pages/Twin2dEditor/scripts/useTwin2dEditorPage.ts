/**
 * @fileoverview 2D 孪生编辑器页面级数据加载与保存状态管理，负责按大屏与节点加载文档并回写保存。
 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import { computed, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import { useWorkspaceDashboard } from '@/features/workspace/useWorkspaceDashboard'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { disposeDoc } from '@/features/dashboard/docIo'

import type { Twin2dDoc } from './twin2dDoc'
import { TWIN_2D_MISSING_NODE_MESSAGE } from './twin2dNodeDoc'
import { createTwin2dReload, createTwin2dSave } from './twin2dPageIo'
import type { Twin2dPageState } from './twin2dPageIo'

/** 2D 孪生编辑器页面状态与操作契约。 */
export interface Twin2dEditorPage {
  doc: ComputedRef<Twin2dDoc | null>
  dashboard: Ref<DashboardPayload | null>
  node: ComputedRef<DashboardNodePayload | null>
  /** 目标节点在大屏上的设计尺寸，未加载完成时为空。 */
  targetSize: ComputedRef<{ width: number; height: number } | undefined>
  loading: Ref<boolean>
  saving: Ref<boolean>
  /** 加载失败或节点不存在时的提示信息。 */
  error: ComputedRef<string | null>
  /** 版本冲突提示信息。 */
  conflict: Ref<string | null>
  save: () => Promise<boolean>
  /** 重新加载最新文档并丢弃本地未保存改动。 */
  reload: () => Promise<void>
  /** 最近一次非冲突保存失败的提示信息。 */
  saveError: Ref<string | null>
  /** 释放页面资源并取消在途请求。 */
  dispose: () => void
}

/**
 * 创建 2D 孪生编辑器页面级数据加载与保存状态管理器。
 * @param dashboardId 获取当前大屏标识的回调
 * @param nodeId 获取当前编辑节点标识的回调
 */
export function useTwin2dEditorPage(
  dashboardId: () => string,
  nodeId: () => string,
): Twin2dEditorPage {
  const page: Twin2dPageState = {
    doc: shallowRef<Twin2dDoc | null>(null),
    missing: ref(false),
    loadError: ref<string | null>(null),
    saveError: ref<string | null>(null),
    file: {
      dashboard: ref<DashboardPayload | null>(null),
      loading: ref(false),
      saving: ref(false),
      error: ref<string | null>(null),
      conflict: ref<string | null>(null),
    },
  }
  const raced = useRacedFetch()
  useWorkspaceDashboard(() => page.file.dashboard.value)
  const reload = createTwin2dReload(page, raced, dashboardId, nodeId)
  const node = computed<DashboardNodePayload | null>(
    () =>
      page.file.dashboard.value?.nodes.find((item) => item.id === nodeId()) ??
      null,
  )
  watch([dashboardId, nodeId], () => void reload(), { immediate: true })

  return {
    doc: computed(() => page.doc.value),
    dashboard: page.file.dashboard,
    node,
    targetSize: computed(() =>
      node.value === null
        ? undefined
        : { width: node.value.w, height: node.value.h },
    ),
    loading: page.file.loading,
    saving: page.file.saving,
    error: computed(() =>
      page.missing.value ? TWIN_2D_MISSING_NODE_MESSAGE : page.loadError.value,
    ),
    conflict: page.file.conflict,
    save: createTwin2dSave(page, nodeId),
    reload,
    saveError: page.saveError,
    dispose: () => disposeDoc(page.file, raced.cancel),
  }
}
