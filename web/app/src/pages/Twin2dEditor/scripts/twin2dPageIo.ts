/**
 * @fileoverview 2D 孪生编辑器页面的大屏数据重新加载与保存动作工厂。
 */
import type { DashboardPayload } from '@dt/contracts'
import type { Ref, ShallowRef } from 'vue'

import { getDashboard } from '@/api/dashboard'
import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'
import { createSaver } from '@/features/dashboard/docIo'
import type { DocState } from '@/features/dashboard/docIo'
import { toLayoutInput } from '@/features/dashboard/editorDoc'

import type { Twin2dDoc } from './twin2dDoc'
import { nodesWithTwin2d, twin2dDocOf } from './twin2dNodeDoc'

/** 编辑器页面的可变状态集合。 */
export interface Twin2dPageState {
  /** 当前编辑的文档态引用。 */
  doc: ShallowRef<Twin2dDoc | null>
  /** 目标节点是否不存在。 */
  missing: Ref<boolean>
  /** 加载失败错误文案。 */
  loadError: Ref<string | null>
  /** 保存失败错误文案。 */
  saveError: Ref<string | null>
  file: DocState
}

/**
 * 创建重新加载大屏与目标节点文档态的异步动作。
 * @param page 页面可变状态
 * @param raced 请求竞态控制器
 * @param dashboardId 获取当前大屏 ID 的函数
 * @param nodeId 获取当前目标节点 ID 的函数
 */
export function createTwin2dReload(
  page: Twin2dPageState,
  raced: RacedFetch,
  dashboardId: () => string,
  nodeId: () => string,
): () => Promise<void> {
  const file = page.file
  /**
   * 将加载完成的大屏数据应用到页面状态。
   * @param loaded 服务端返回的大屏数据
   * @param forNode 发起请求时捕获的目标节点 ID
   */
  function apply(loaded: DashboardPayload, forNode: string): void {
    file.dashboard.value = loaded
    const next = twin2dDocOf(loaded.nodes, forNode)
    page.missing.value = next === null
    page.doc.value = next
  }
  return async () => {
    const forNode = nodeId()
    file.loadGeneration = (file.loadGeneration ?? 0) + 1
    file.isDisposed = false
    file.saving.value = false
    page.doc.value = null
    page.missing.value = false
    file.loading.value = true
    file.error.value = null
    page.loadError.value = null
    page.saveError.value = null
    file.conflict.value = null
    await raced.run((signal) => getDashboard(dashboardId(), signal), {
      ok: (loaded) => apply(loaded, forNode),
      fail: (caught) => {
        page.loadError.value = describeError(caught)
        file.dashboard.value = null
      },
      settled: () => {
        file.loading.value = false
      },
    })
  }
}

/**
 * 创建保存当前文档态到大屏的异步动作。
 * @param page 页面可变状态
 * @param nodeId 获取当前目标节点 ID 的函数
 */
export function createTwin2dSave(
  page: Twin2dPageState,
  nodeId: () => string,
): () => Promise<boolean> {
  const replace = createSaver(page.file)
  return async () => {
    if (page.file.saving.value) return false
    const current = page.file.dashboard.value
    const editing = page.doc.value
    if (current === null || editing === null) return false
    editing.endMerge()
    const generation = page.file.loadGeneration ?? 0
    const targetNodeId = nodeId()
    const snapshot = {
      config: editing.config.value,
      bindings: editing.bindings.value,
    }
    const saved = await replace({
      expectedVersion: current.rowVersion,
      nodes: toLayoutInput(nodesWithTwin2d(current, targetNodeId, editing)),
    })
    page.saveError.value = page.file.error.value
    page.file.error.value = null
    if (saved === null) return false
    if (
      generation === (page.file.loadGeneration ?? 0) &&
      page.doc.value === editing
    )
      editing.markSaved(
        snapshot,
        saved.nodes.find((node) => node.id === targetNodeId)?.bindings,
      )
    return true
  }
}
