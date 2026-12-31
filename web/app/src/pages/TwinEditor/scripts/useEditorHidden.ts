/** @fileoverview 管理仅作用于当前编辑会话的实体临时显隐状态。 */
import type { TwinConfig } from '@dt/twin-config'
import { computed, ref, watch, type ComputedRef } from 'vue'

import {
  toggleEditorVisibility,
  withEditorVisibility,
  type EditorVisibilityTarget,
} from './editorVisibility'

/** 编辑态临时显隐状态与操作接口。 */
export interface TwinEditorHidden {
  /** 应用编辑态显隐后的配置；配置未就绪时为 null。 */
  config: ComputedRef<TwinConfig | null>
  reset: () => void
  toggle: (target: EditorVisibilityTarget) => void
}

/**
 * 创建编辑态实体临时显隐状态。
 * @param config 获取持久化文档配置
 * @param scope 获取当前编辑作用域标识
 */
export function useEditorHidden(
  config: () => TwinConfig | null,
  scope: () => string,
): TwinEditorHidden {
  const hidden = ref<ReadonlySet<string>>(new Set())

  watch(scope, () => {
    hidden.value = new Set()
  })

  return {
    reset: () => {
      hidden.value = new Set()
    },
    config: computed(() => {
      const current = config()
      return current === null
        ? null
        : withEditorVisibility(current, hidden.value)
    }),
    toggle: (target) => {
      hidden.value = toggleEditorVisibility(hidden.value, target)
    },
  }
}
