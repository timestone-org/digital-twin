/**
 * @fileoverview 画布尺寸与大屏格子对齐能力管理，提供 1:1 校验、裁切风险检测及内容裁切操作。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import type { Twin2dConfig } from '@dt/twin2d'
import { computed } from 'vue'
import type { ComputedRef } from 'vue'

import { twin2dContentFitOf, twin2dFitToContent } from './fitContent'
import type { Twin2dContentFit } from './fitContent'
import { twin2dCellOf, twin2dHostFitView, twin2dParityOf } from './hostFit'
import type { Twin2dParity } from './hostFit'

/** 画布尺寸与对齐操作集合。 */
export interface Twin2dSizing {
  /** 画布与大屏格子的 1:1 对齐状态。 */
  parity: ComputedRef<Twin2dParity | null>
  /** 当前内容的边界裁切建议。 */
  contentFit: ComputedRef<Twin2dContentFit | null>
  /** 将画布尺寸对齐到大屏格子设计尺寸。 */
  alignToCell: () => void
  /** 对齐到大屏格子是否会裁掉现有内容。 */
  alignCrops: ComputedRef<boolean>
  /** 将画布裁切到刚好包围现有内容。 */
  cropToContent: () => void
}

/**
 * 创建画布尺寸校验与大屏格子对齐能力组合式状态。
 * @param config 获取当前画布配置的回调
 * @param node 获取当前编辑大屏节点的回调
 * @param commit 提交更新后配置的回调
 */
export function useTwin2dSizing(
  config: () => Twin2dConfig | null,
  node: () => DashboardNodePayload | null,
  commit: (next: Twin2dConfig) => void,
): Twin2dSizing {
  const parity = computed<Twin2dParity | null>(() => {
    const canvas = config()?.canvas
    const at = node()
    const cell = twin2dCellOf(at)
    if (canvas === undefined || cell === null) return null
    return twin2dParityOf(cell, twin2dHostFitView(at?.configJson ?? {}), canvas)
  })

  const contentFit = computed<Twin2dContentFit | null>(() => {
    const current = config()
    return current === null ? null : twin2dContentFitOf(current)
  })

  const alignCrops = computed<boolean>(() => {
    const design = parity.value?.design
    const box = contentFit.value?.content
    if (design === undefined || box === undefined) return false
    return box.x + box.w > design.width || box.y + box.h > design.height
  })

  /** 将画布尺寸对齐到大屏格子，存在裁切风险时跳过。 */
  function alignToCell(): void {
    const current = config()
    const state = parity.value
    if (current === null || state === null || state.exact) return
    if (alignCrops.value) return
    commit({ ...current, canvas: { ...current.canvas, ...state.design } })
  }

  /** 将画布裁切到现有内容边界并同步平移内容。 */
  function cropToContent(): void {
    const current = config()
    const fit = contentFit.value
    if (current === null || fit === null) return
    const next = twin2dFitToContent(current, fit)
    if (next !== current) commit(next)
  }

  return { parity, contentFit, alignToCell, alignCrops, cropToContent }
}
