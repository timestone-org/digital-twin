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

/** 特效工作台舞台实例对外暴露的操作句柄。 */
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

/** 统一特效工作台组合式函数的输入选项。 */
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

/**
 * 创建工作台关闭与返回模型前的未保存确认守卫。
 * @param isDirty 是否存在未保存更改
 * @param onClose 关闭工作台回调
 * @param onReturnToModel 返回模型详情回调
 */
function createWorkspaceCloseGuards(
  isDirty: ComputedRef<boolean>,
  onClose: () => void,
  onReturnToModel: () => void,
) {
  const confirm = useConfirm()
  /** 若存在未保存更改则弹窗确认是否放弃。 */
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

/**
 * 监听工作台开关、模式切换及警告列表以同步内部状态。
 * @param opts 工作台配置选项
 * @param single 单插件模式控制器
 * @param model 模型方案模式控制器
 * @param warningsDismissed 警告横幅关闭标记
 * @param rightTab 右侧面板当前页签
 */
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

/**
 * 协调单插件模式与模型方案模式，提供统一的工作台视图状态与关闭守卫。
 * @param opts 工作台配置与回调选项
 */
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

  /**
   * 更新当前模式的坐标变换并同步到预览舞台。
   * @param next 新的坐标变换或空值
   */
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
