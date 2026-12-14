/**
 * @fileoverview 孪生配置与绑定的加载及版本化保存，整树替换见 ADR-0012。
 */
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

export interface TwinEditorPage {
  doc: ComputedRef<TwinDoc | null>
  dashboard: Ref<DashboardPayload | null>
  node: ComputedRef<DashboardNodePayload | null>
  /**
   * 这块孪生在大屏上占多大（设计像素）；节点还没读出来时是 undefined。
   * ⚠ 编辑视口按它留边：不留的话编辑区与大屏格子的宽高比不同，相机 aspect
   * 跟着不同，同一份配置在两边取景不一样——看起来就是「牌与模型的大小对不上」。
   */
  targetSize: ComputedRef<{ width: number; height: number } | undefined>
  loading: Ref<boolean>
  saving: Ref<boolean>
  /** 取数失败、或这张屏上根本没有这个节点。 */
  error: ComputedRef<string | null>
  saveError: ComputedRef<string | null>
  conflict: Ref<string | null>
  save: () => Promise<boolean>
  /** 丢掉本地草稿，按服务端最新的那一版重读；版本冲突后走这里。 */
  reload: () => Promise<void>
  dispose: () => void
}

/**
 * 把这个节点上的孪生配置与绑定装成一份文档态。
 * @param nodes 服务端返回的整棵节点树
 * @param nodeId 要编辑的节点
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
 * 把改动写回这个节点，其余节点原样带上。
 * ⚠ 少带一个节点就是把它删了，而界面上只会显示保存成功。
 * @param current 服务端当前这份载荷
 * @param nodeId 被编辑的节点
 * @param doc 文档态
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
 * 把这一份孪生配置写回它所在的大屏节点。
 * @param file 大屏文档态
 * @param editing 当前的孪生文档；null = 还没读出来
 * @param nodeId 节点 id
 * @param beforeSave 发送前最后改一次文档的机会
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
 * 装上一页的状态。
 * @param dashboardId 大屏 id
 * @param nodeId 要编辑的节点 id
 * @param beforeSave 发送前最后改一次文档的机会
 */
export function useTwinEditorPage(
  dashboardId: () => string,
  nodeId: () => string,
  beforeSave?: (doc: TwinDoc) => void,
): TwinEditorPage {
  const file = useDashboardDoc()
  // ⚠ 文档态与「哪个节点」绑死：切了节点必须整份重建，沿用旧的会把 A 的
  //   撤销栈接到 B 头上，一次撤销就把 B 改成 A 的内容
  // ⚠ shallowRef 不是随手写的：`ref` 会把对象里的 ComputedRef 逐个解包，
  //   `doc.value.config` 会从 ref 变成裸值，类型对不上且失去响应
  const doc = shallowRef<TwinDoc | null>(null)
  const missing = ref(false)

  const node = computed<DashboardNodePayload | null>(
    () =>
      file.dashboard.value?.nodes.find((item) => item.id === nodeId()) ?? null,
  )

  async function reload(id: string): Promise<void> {
    doc.value = null
    missing.value = false
    const loaded = await file.load(id)
    // 被更晚的一次加载取代；这一次的结果整份丢弃
    if (loaded === null) return
    const next = docOf(loaded.nodes, nodeId())
    if (next === null) missing.value = true
    doc.value = next
  }

  watch([dashboardId, nodeId], ([id]) => void reload(id), { immediate: true })
  // ⚠ 收口挂在这里而不是交给页面：页面忘了调，关页时在途的取数照样跑完写进死状态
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
