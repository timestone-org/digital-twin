/** @fileoverview 模型方案编排工作台模式状态：加载方案、预览定义同步与保存。 */
import { assetUrl, type ModelEffect } from '@dt/contracts'
import type { StageCoordTransform } from '@dt/three-core'
import { useToast } from '@dt/ui'
import { computed, onScopeDispose, ref, shallowRef, type Ref } from 'vue'

import { getModelEffectDefinition, type Asset } from '@/api/assets'
import { listEffectPlugins } from '@/api/effectPlugins'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { ASSET_BASE_URL } from '@/config/app'
import { buildDefaultPluginVars } from './effectPluginHelpers'
import {
  buildV2Definition,
  defaultCoordTransform,
  defaultSchemeExtras,
  parseV2Draft,
  type DraftSchemeExtras,
} from './modelEffectComposer'
import { createModelWorkspaceExtras } from './modelEffectExtras'
import { useModelSlotManager } from './useModelSlotManager'
import { persistModelEffectScheme } from './workspaceActions'

/** 模型方案模式与预览舞台之间的交互接口。 */
export interface ModelStageBridge {
  applySlotConfig: (
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ) => boolean
  setSlotVisible: (slotKey: string, visible: boolean) => boolean
  setCoordTransform: (ct: StageCoordTransform) => void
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

/** 模型方案工作台模式的回调与上下文读取接口。 */
export interface ModelWorkspaceCallbacks {
  getAsset: () => Asset | null
  getEffect: () => ModelEffect | null
  getStage: () => ModelStageBridge | null
  onSaved: (effect: ModelEffect) => void
  onClose: () => void
}

/** 模型方案工作台模式的内部响应式状态集合。 */
interface ModelWorkspaceState {
  loading: Ref<boolean>
  saving: Ref<boolean>
  error: Ref<string>
  schemeName: Ref<string>
  schemeDesc: Ref<string>
  isLegacyV1: Ref<boolean>
  legacyDefinition: Ref<Record<string, unknown> | null>
  initialSnapshot: Ref<string>
  simVars: Ref<Record<string, number>>
  extras: Ref<DraftSchemeExtras>
  slotManager: ReturnType<typeof useModelSlotManager>
}

/** 创建模型方案初始化加载逻辑。 @param callbacks 外部回调依赖 @param state 工作台内部状态 @param racedFetch 请求控制器 @param deps 快照与预览同步辅助函数 */
function createModelWorkspaceInit(
  callbacks: ModelWorkspaceCallbacks,
  state: ModelWorkspaceState,
  racedFetch: ReturnType<typeof useRacedFetch>,
  deps: {
    currentSnapshot: () => string
    rebuildStructuralDefinition: () => void
    syncSimVars: () => void
  },
) {
  return async function init(): Promise<void> {
    const asset = callbacks.getAsset()
    if (asset === null) return
    const currentEffect = callbacks.getEffect()
    state.loading.value = true
    state.error.value = ''
    state.isLegacyV1.value = false
    state.legacyDefinition.value = null
    await racedFetch.run(
      async (signal) => {
        const [catalogRes, defn] = await Promise.all([
          listEffectPlugins({ size: 200 }, signal),
          currentEffect !== null
            ? getModelEffectDefinition(asset.id, currentEffect.id, signal)
            : Promise.resolve(null),
        ])
        return { catalogRes, defn }
      },
      {
        ok: ({ catalogRes, defn }) => {
          state.slotManager.pluginsCatalog.value = [...catalogRes.items]
          if (currentEffect === null || defn === null) {
            state.schemeName.value = `${asset.name.replace(/\.[^.]+$/, '')} 特效方案`
            state.schemeDesc.value = ''
            state.simVars.value = {}
            state.extras.value = defaultSchemeExtras()
            state.slotManager.resetSlots([], defaultCoordTransform(), false)
            deps.rebuildStructuralDefinition()
            state.initialSnapshot.value = deps.currentSnapshot()
            return
          }
          state.schemeName.value = currentEffect.name
          state.schemeDesc.value = currentEffect.description
          if (defn.schemaVersion === 1) {
            state.isLegacyV1.value = true
            state.legacyDefinition.value = defn
            state.simVars.value = buildDefaultPluginVars(
              currentEffect.manifest.variables,
            )
            state.extras.value = defaultSchemeExtras()
            state.slotManager.resetSlots([], defaultCoordTransform(), false)
            deps.rebuildStructuralDefinition()
            state.initialSnapshot.value = deps.currentSnapshot()
            return
          }
          const parsed = parseV2Draft(defn)
          state.extras.value = parsed.extras
          state.slotManager.resetSlots(
            parsed.slots,
            parsed.coordTransform,
            true,
          )
          deps.syncSimVars()
          deps.rebuildStructuralDefinition()
          state.initialSnapshot.value = deps.currentSnapshot()
        },
        fail: (caught) => {
          state.error.value =
            caught instanceof Error ? caught.message : '初始化特效配置台失败'
        },
        settled: () => {
          state.loading.value = false
        },
      },
    )
  }
}

/** 创建模型方案校验与持久化保存逻辑。 @param callbacks 外部回调依赖 @param state 工作台内部状态 @param currentSnapshot 生成当前编辑快照的函数 */
function createModelWorkspaceSaver(
  callbacks: ModelWorkspaceCallbacks,
  state: ModelWorkspaceState,
  currentSnapshot: () => string,
) {
  const toast = useToast()
  return async function save(): Promise<void> {
    const asset = callbacks.getAsset()
    if (asset === null || state.saving.value) return
    const name = state.schemeName.value.trim()
    if (name === '') {
      state.error.value = '请填写特效方案名称'
      return
    }
    if (!state.isLegacyV1.value && state.slotManager.slots.value.length === 0) {
      state.error.value = '请至少添加一个已发布的特效'
      return
    }
    state.saving.value = true
    state.error.value = ''
    try {
      const saved = await persistModelEffectScheme({
        assetId: asset.id,
        existingEffect: callbacks.getEffect(),
        name,
        description: state.schemeDesc.value.trim(),
        isLegacyV1: state.isLegacyV1.value,
        coordTransform: state.slotManager.coordTransform.value,
        slots: state.slotManager.slots.value,
        catalogBySlug: state.slotManager.catalogBySlug.value,
        detailsById: state.slotManager.pluginDetailsById.value,
        extras: state.extras.value,
      })
      state.initialSnapshot.value = currentSnapshot()
      toast.success(`已保存模型特效方案「${saved.name}」`)
      callbacks.onSaved(saved)
      callbacks.onClose()
    } catch (caught) {
      state.error.value =
        caught instanceof Error ? caught.message : '保存模型特效方案失败'
    } finally {
      state.saving.value = false
    }
  }
}

/** 创建模型方案工作台的初始响应式状态。 @param slotManager 槽位管理器实例 */
function createInitialModelState(
  slotManager: ReturnType<typeof useModelSlotManager>,
): ModelWorkspaceState & {
  structuralDefinition: Ref<Record<string, unknown> | null>
} {
  return {
    loading: ref(false),
    saving: ref(false),
    error: ref(''),
    schemeName: ref(''),
    schemeDesc: ref(''),
    isLegacyV1: ref(false),
    legacyDefinition: ref<Record<string, unknown> | null>(null),
    initialSnapshot: ref(''),
    structuralDefinition: shallowRef<Record<string, unknown> | null>(null),
    simVars: ref<Record<string, number>>({}),
    extras: ref<DraftSchemeExtras>(defaultSchemeExtras()),
    slotManager,
  }
}

/** 管理模型多槽位特效编排模式的初始化、就地更新与保存。 @param callbacks 外部回调与舞台访问接口 */
export function useModelEffectWorkspace(callbacks: ModelWorkspaceCallbacks) {
  const racedFetch = useRacedFetch()

  const slotManager = useModelSlotManager({
    onStructuralChange: () => rebuildStructuralDefinition(),
    onSlotConfigChange: (slotKey, cfg) => {
      callbacks.getStage()?.applySlotConfig(slotKey, cfg)
    },
    onSlotVisibilityChange: (slotKey, visible) => {
      callbacks.getStage()?.setSlotVisible(slotKey, visible)
    },
    onVariablesSync: () => syncSimVars(),
  })
  const state = createInitialModelState(slotManager)

  /** 根据当前槽位与扩展配置重建用于预览的结构定义。 */
  function rebuildStructuralDefinition(): void {
    if (state.isLegacyV1.value) {
      state.structuralDefinition.value = state.legacyDefinition.value
      return
    }
    if (state.slotManager.slots.value.length === 0) {
      state.structuralDefinition.value = null
      return
    }
    state.structuralDefinition.value = buildV2Definition({
      name: 'workspace_preview',
      description: '',
      coordTransform: state.slotManager.coordTransform.value,
      slots: state.slotManager.slots.value,
      catalogBySlug: state.slotManager.catalogBySlug.value,
      detailsById: state.slotManager.pluginDetailsById.value,
      extras: state.extras.value,
    })
  }

  const extrasActions = createModelWorkspaceExtras({
    extras: state.extras,
    simVars: state.simVars,
    getStage: callbacks.getStage,
    onXrayChange: rebuildStructuralDefinition,
  })

  /** 将槽位聚合变量的默认值补齐到当前模拟变量中。 */
  function syncSimVars(): void {
    const defaults = buildDefaultPluginVars(
      state.slotManager.aggregatedVariables.value,
    )
    state.simVars.value = { ...defaults, ...state.simVars.value }
  }

  /** 生成用于脏检查对比的当前方案编辑快照。 */
  function currentSnapshot(): string {
    return JSON.stringify({
      name: state.schemeName.value,
      desc: state.schemeDesc.value,
      ct: slotManager.coordTransform.value,
      slots: slotManager.slots.value,
      extras: state.extras.value,
    })
  }

  const init = createModelWorkspaceInit(callbacks, state, racedFetch, {
    currentSnapshot,
    rebuildStructuralDefinition,
    syncSimVars,
  })
  const save = createModelWorkspaceSaver(callbacks, state, currentSnapshot)
  onScopeDispose(() => racedFetch.cancel())

  return {
    ...state,
    ...extrasActions,
    isDirty: computed(() =>
      state.loading.value
        ? false
        : currentSnapshot() !== state.initialSnapshot.value,
    ),
    modelUrl: computed(() => {
      const asset = callbacks.getAsset()
      return asset === null ? '' : assetUrl(ASSET_BASE_URL, 'model', asset.ref)
    }),
    modelOptions: computed(() => {
      const asset = callbacks.getAsset()
      return asset === null
        ? []
        : [{ value: asset.id, label: `模型：${asset.name}` }]
    }),
    init,
    cancel: () => racedFetch.cancel(),
    save,
  }
}
