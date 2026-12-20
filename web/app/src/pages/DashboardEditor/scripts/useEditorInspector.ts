/** @fileoverview 提供大屏编辑器右栏所需的卡片外观缺省与选中节点改名、层序、预设应用操作。 */
import type { CardChrome, ConfigPreset } from '@dt/contracts'
import { mergeCardChrome } from '@dt/runtime'
import { computed, type ComputedRef } from 'vue'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { isUniformType } from '@/features/dashboard/batchConfig'
import { mergeConfigBatch } from '@/features/dashboard/editorDoc'
import type { EditorActions } from './editorActions'
import type { EditorMeta } from './useEditorMeta'
import type { EditorSurface } from './useEditorSurface'

/** 节点层序调整或视口居中动作类型。 */
export type OrderKind = 'front' | 'forward' | 'backward' | 'back' | 'center'

/** 右栏检查器动作创建依赖。 */
export interface EditorInspectorDeps {
  editor: DashboardEditor
  actions: EditorActions
  surface: EditorSurface
  meta: EditorMeta
  /** 将指定节点滚动至视口中央。 */
  centerOn: (nodeId: string) => void
}

/** 右栏检查器对外暴露的状态与操作。 */
export interface EditorInspector {
  cardChrome: ComputedRef<CardChrome>
  rename: (name: string) => void
  order: (kind: OrderKind) => void
  applyPreset: (preset: ConfigPreset) => void
}

/**
 * 创建右栏检查器所需的外观状态与选中节点操作。
 * @param deps 编辑器状态、动作、画布与元数据依赖
 */
export function createEditorInspector(
  deps: EditorInspectorDeps,
): EditorInspector {
  const { editor, actions, surface, meta } = deps

  return {
    cardChrome: computed(() =>
      mergeCardChrome(meta.draft.value?.chromeJson.card, null),
    ),

    rename: (name) => {
      const nodeId = editor.selectedId.value
      if (nodeId !== null) surface.onRename(nodeId, name)
    },

    order: (kind) => {
      const nodeId = editor.selectedId.value
      if (nodeId === null) return
      if (kind === 'front') surface.onFront(nodeId)
      else if (kind === 'back') surface.onBack(nodeId)
      else if (kind === 'forward') surface.onForward(nodeId)
      else if (kind === 'backward') surface.onBackward(nodeId)
      else deps.centerOn(nodeId)
    },

    applyPreset: (preset) => {
      const node = editor.selected.value
      if (node === null) return
      const targets = editor.selectedNodes.value
      if (targets.length > 1 && isUniformType(targets)) {
        const ids = editor.selectedIds.value
        editor.apply((nodes) => mergeConfigBatch(nodes, ids, preset.config))
        return
      }
      actions.changeConfig([], { ...node.configJson, ...preset.config }, false)
    },
  }
}
