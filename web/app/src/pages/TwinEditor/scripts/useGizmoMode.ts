/** @fileoverview 管理变换手柄模式及其随选中目标自动回落的规则。 */
import type { GizmoMode } from '@dt/three-core'
import type { TwinConfig } from '@dt/twin-config'
import { ref, watch, type Ref } from 'vue'

import type { TwinSelection } from './types'

/**
 * 判断当前选中实体是否支持旋转操作。
 * @param selection 当前选中目标
 * @param config 当前孪生配置
 */
function canRotate(
  selection: TwinSelection | null,
  config: TwinConfig | null,
): boolean {
  if (selection === null || !('kind' in selection)) return false
  if (selection.kind === 'arrows') return true
  if (selection.kind !== 'panels') return false
  const panel = config?.panels.find((item) => item.id === selection.id)
  return panel?.billboard === 'fixed'
}

/**
 * 创建随选中目标与配置联动的手柄模式状态。
 * @param selection 获取当前选中目标
 * @param config 获取当前孪生配置
 */
export function useGizmoMode(
  selection: () => TwinSelection | null,
  config: () => TwinConfig | null,
): Ref<GizmoMode> {
  const mode = ref<GizmoMode>('translate')

  watch([selection, config], ([nextSelection, nextConfig]) => {
    if (!canRotate(nextSelection, nextConfig)) mode.value = 'translate'
  })

  return mode
}
