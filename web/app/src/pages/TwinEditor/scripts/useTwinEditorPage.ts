/** @fileoverview 管理孪生编辑页面的数据加载、草稿文档态与版本化保存。 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import { TWIN_CONFIG_KEY, normalizeTwinConfig } from '@dt/twin-config'
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
} from 'vue'
import type { ComputedRef, Ref } from 'vue'

import { useDashboardDoc } from '@/composables/useDashboardDoc'
import { toLayoutInput } from '@/features/dashboard/editorDoc'

import { twinPickLabel } from './pickLabel'
import { createReentrantSave } from './reentrantSave'
import { createTwinDoc, type TwinDoc } from './twinDoc'

/** 孪生编辑页面的加载、文档与保存状态接口。 */
export interface TwinEditorPage {
  doc: ComputedRef<TwinDoc | null>
  dashboard: Ref<DashboardPayload | null>
  node: ComputedRef<DashboardNodePayload | null>
  /** 孪生节点在大屏上的目标尺寸；未加载完成时为 undefined。 */
  targetSize: ComputedRef<{ width: number; height: number } | undefined>
  loading: Ref<boolean>
  saving: Ref<boolean>
  /** 加载失败或目标节点不存在时的错误信息。 */
  error: ComputedRef<string | null>
  saveError: ComputedRef<string | null>
  conflict: Ref<string | null>
  save: () => Promise<boolean>
  /** 放弃本地草稿并重新加载服务端最新数据。 */
  reload: () => Promise<void>
  dispose: () => void
}

/**
 * 从节点树提取目标节点的孪生文档态。
 * @param nodes 大屏节点列表
 * @param nodeId 目标节点 id
 */
function docOf(
  nodes: readonly DashboardNodePayload[],
  nodeId: string,
): TwinDoc | null {
  const target = nodes.find((item) => item.id === nodeId)
  if (target === undefined) return null
  return createTwinDoc({
    config: normalizeTwinConfig(target.configJson[TWIN_CONFIG_KEY]),
    bindings: target.bindings,
  })
}

/**
 * 生成包含目标节点最新孪生配置与绑定的完整节点列表。
 * @param current 当前大屏载荷
 * @param nodeId 被编辑节点 id
 * @param doc 孪生文档态
 */
function nodesWithTwin(
  current: DashboardPayload,
  nodeId: string,
  doc: TwinDoc,
): DashboardNodePayload[] {
  return current.nodes.map((item) =>
    item.id === nodeId
      ? {
          ...item,
          configJson: {
            ...item.configJson,
            [TWIN_CONFIG_KEY]: doc.config.value,
          },
          bindings: [...doc.bindings.value],
        }
      : item,
  )
}

/**
 * 将当前孪生文档保存至所属大屏节点。
 * @param file 大屏文档状态
 * @param editing 当前孪生文档态
 * @param nodeId 目标节点 id
 * @param beforeSave 保存前回调钩子
 */
async function saveTwin(
  file: ReturnType<typeof useDashboardDoc>,
  editing: TwinDoc | null,
  nodeId: string,
  beforeSave?: (doc: TwinDoc) => void,
): Promise<boolean> {
  const current = file.dashboard.value
  if (current === null || editing === null || file.conflict.value !== null)
    return false
  beforeSave?.(editing)
  const snapshot = {
    config: editing.config.value,
    bindings: editing.bindings.value,
  }
  const incomplete = snapshot.bindings.find(
    (binding) =>
      binding.sourceKind === 'opcua' && (binding.nodeKey?.trim() ?? '') === '',
  )
  if (incomplete !== undefined) {
    const label = twinPickLabel(snapshot.config, incomplete.fieldKey)
    file.error.value = `「${label}」尚未选择点位，请选择点位或解除绑定后再保存。`
    return false
  }
  editing.endMerge()
  const generation = file.resourceVersion
  const saved = await file.save({
    expectedVersion: current.rowVersion,
    nodes: toLayoutInput(nodesWithTwin(current, nodeId, editing)),
  })
  if (saved === null) return false
  if (file.resourceVersion === generation)
    editing.markSaved(
      snapshot,
      saved.nodes.find((node) => node.id === nodeId)?.bindings,
    )
  return true
}

/**
 * 创建孪生编辑页面状态与保存流程。
 * @param dashboardId 获取大屏 id
 * @param nodeId 获取目标节点 id
 * @param beforeSave 保存前回调钩子
 */
export function useTwinEditorPage(
  dashboardId: () => string,
  nodeId: () => string,
  beforeSave?: (doc: TwinDoc) => void,
): TwinEditorPage {
  const file = useDashboardDoc()
  const doc = shallowRef<TwinDoc | null>(null)
  const missing = ref(false)

  const node = computed<DashboardNodePayload | null>(
    () =>
      file.dashboard.value?.nodes.find((item) => item.id === nodeId()) ?? null,
  )

  /**
   * 重新加载指定大屏并重建目标节点文档态。
   * @param id 大屏 id
   */
  async function reload(id: string): Promise<void> {
    doc.value = null
    missing.value = false
    const loaded = await file.load(id)
    if (loaded === null) return
    const next = docOf(loaded.nodes, nodeId())
    if (next === null) missing.value = true
    doc.value = next
  }

  watch([dashboardId, nodeId], ([id]) => void reload(id), { immediate: true })
  if (getCurrentScope() !== undefined) onScopeDispose(file.dispose)

  const save = createReentrantSave(
    () => saveTwin(file, doc.value, nodeId(), beforeSave),
    () => doc.value?.isDirty.value === true,
  )

  return {
    doc: computed(() => doc.value),
    save,
    dashboard: file.dashboard,
    node,
    targetSize: computed(() => {
      const current = node.value
      return current === null
        ? undefined
        : { width: current.w, height: current.h }
    }),
    loading: file.loading,
    saving: file.saving,
    error: computed(() => {
      if (missing.value) return '当前大屏中未找到指定节点，该节点可能已被删除。'
      return doc.value === null ? file.error.value : null
    }),
    saveError: computed(() => (doc.value === null ? null : file.error.value)),
    conflict: file.conflict,
    reload: () => reload(dashboardId()),
    dispose: file.dispose,
  }
}
