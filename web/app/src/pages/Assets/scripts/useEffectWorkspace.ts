/**
 * @fileoverview 统一特效工作台协调层：整合单插件与模型方案两种模式、警告横幅与脏检查关闭守卫。
 */
import type { ModelEffect } from '@dt/contracts'
import type { StageCoordTransform } from '@dt/three-core'
import { useConfirm } from '@dt/ui'
import { computed, ref, watch, type ComputedRef } from 'vue'

import type { Asset } from '@/api/assets'
import { useModelEffectWorkspace } from './useModelEffectWorkspace'
import { useSinglePluginWorkspace } from './useSinglePluginWorkspace'

export interface WorkspaceStageHandle {
  applySlotConfig: (
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ) => boolean
  setSlotVisible: (slotKey: string, visible: boolean) => boolean
  setCoordTransform: (ct: StageCoordTransform) => void
  resetCamera: () => void
  getCameraSnapshot?: () => {
    position: [number, number, number]
    target: [number, number, number]
    fov: number
  } | null
  applyCameraPreset?: (preset: {
    position: readonly [number, number, number]
    target: readonly [number, number, number]
    fov: number
  }) => void
}

export interface WorkspaceOptions {
  mode: () => 'single' | 'model'
  modelValue: () => boolean
  pluginId: () => string | null
  asset: () => Asset | null
  effect: () => ModelEffect | null
  canManagePlugins: () => boolean
  canManageAssets: () => boolean
  securityWarnings: () => readonly string[]
  getStage: () => WorkspaceStageHandle | null
  onClose: () => void
  onChanged: () => void
  onSaved: (effect: ModelEffect) => void
  onCoverUpdated: (pluginId: string, thumbnailUrl: string) => void
  onOpenModel: (modelId: string) => void
  onReturnToModel: () => void
}

function createWorkspaceCloseGuards(
  isDirty: ComputedRef<boolean>,
  onClose: () => void,
  onReturnToModel: () => void,
) {
  const confirm = useConfirm()
  async function confirmDiscardIfDirty(): Promise<boolean> {
    if (!isDirty.value) return true
    return confirm.ask({
      title: '放弃未保存更改',
      message: '当前特效配置尚有未保存更改，关闭工作台将放弃本次修改。',
      confirmText: '放弃并关闭',
      danger: true,
    })
  }
  return {
    requestClose: async () => {
      if (await confirmDiscardIfDirty()) onClose()
    },
    requestReturnToModel: async () => {
      if (await confirmDiscardIfDirty()) onReturnToModel()
    },
  }
}

function attachWorkspaceWatchers(
  opts: WorkspaceOptions,
  single: ReturnType<typeof useSinglePluginWorkspace>,
  model: ReturnType<typeof useModelEffectWorkspace>,
  warningsDismissed: { value: boolean },
  rightTab: { value: 'config' | 'versions' | 'info' },
): void {
  watch(
    [
      opts.modelValue,
      opts.mode,
      opts.pluginId,
      () => opts.asset()?.id,
      () => opts.effect()?.id,
    ],
    ([open, currentMode, id]) => {
      if (!open) {
        single.cancel()
        model.cancel()
        model.slotManager.clearUndo()
        return
      }
      warningsDismissed.value = false
      rightTab.value = 'config'
      if (currentMode === 'single') {
        if (id === null) return
        single.selectedModelId.value = ''
        single.coordTransform.value = null
        void single.load(id)
        return
      }
      void model.init()
    },
    { immediate: true },
  )
  watch(opts.securityWarnings, () => {
    warningsDismissed.value = false
  })
}

/** 协调单插件模式与模型方案模式，提供统一的工作台视图状态与关闭守卫。 */
export function useEffectWorkspace(opts: WorkspaceOptions) {
  const rightTab = ref<'config' | 'versions' | 'info'>('config')
  const warningsDismissed = ref(false)
  const single = useSinglePluginWorkspace({
    canManagePlugins: opts.canManagePlugins,
    canManageAssets: opts.canManageAssets,
    onClose: opts.onClose,
    onChanged: opts.onChanged,
    onOpenModel: opts.onOpenModel,
  })
  const model = useModelEffectWorkspace({
    getAsset: opts.asset,
    getEffect: opts.effect,
    getStage: opts.getStage,
    onSaved: opts.onSaved,
    onClose: opts.onClose,
  })
  const isDirty = computed(() =>
    opts.modelValue()
      ? opts.mode() === 'single'
        ? single.isDirty.value
        : model.isDirty.value
      : false,
  )
  const guards = createWorkspaceCloseGuards(
    isDirty,
    opts.onClose,
    opts.onReturnToModel,
  )
  attachWorkspaceWatchers(opts, single, model, warningsDismissed, rightTab)

  function updateCoordTransform(next: StageCoordTransform | null): void {
    if (opts.mode() === 'single') {
      single.coordTransform.value = next
    } else if (next !== null) {
      model.slotManager.coordTransform.value = {
        position: [...next.position],
        rotation: [...next.rotation],
        scale: next.scale,
      }
    }
    if (next !== null) opts.getStage()?.setCoordTransform(next)
  }

  return {
    single,
    model,
    rightTab,
    visibleWarnings: computed(() =>
      warningsDismissed.value ? [] : opts.securityWarnings(),
    ),
    dismissWarnings: () => {
      warningsDismissed.value = true
    },
    isDirty,
    loading: computed(() =>
      opts.mode() === 'single' ? single.loading.value : model.loading.value,
    ),
    saving: computed(() =>
      opts.mode() === 'single' ? single.saving.value : model.saving.value,
    ),
    error: computed(() =>
      opts.mode() === 'single' ? single.error.value : model.error.value,
    ),
    updateCoordTransform,
    ...guards,
    handleCoverUpdated: (pluginId: string, thumbnailUrl: string) => {
      single.handleCoverUpdated(pluginId, thumbnailUrl)
      opts.onCoverUpdated(pluginId, thumbnailUrl)
    },
  }
}
