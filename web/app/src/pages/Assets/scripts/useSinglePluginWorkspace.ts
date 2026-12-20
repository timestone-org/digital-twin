/** @fileoverview 单插件试演工作台模式状态：详情加载、版本切换、参数重置与发布应用。 */
import {
  assetUrl,
  type EffectPluginDetail,
  type EffectPluginPreset,
  type EffectPluginVersion,
} from '@dt/contracts'
import type { StageCoordTransform } from '@dt/three-core'
import { useConfirm } from '@dt/ui'
import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
} from 'vue'

import { listAssets, type Asset } from '@/api/assets'
import { getEffectPlugin } from '@/api/effectPlugins'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { ASSET_BASE_URL } from '@/config/app'
import {
  buildDefaultPluginConfig,
  buildDefaultPluginVars,
  buildPluginInstanceSpec,
} from './effectPluginHelpers'
import {
  buildPluginVersionOptions,
  buildSingleModelOptions,
  createSingleModelSubmitter,
  createSingleVersionMutations,
  resolveKeptPluginVersion,
  type SingleWorkspaceCallbacks,
  type SingleWorkspaceState,
} from './workspaceActions'

export type { SingleWorkspaceCallbacks } from './workspaceActions'

/** 创建单插件详情加载与版本草稿重置逻辑。 @param state 工作台状态 @param activeVersion 当前选中版本 @param racedFetch 请求控制器 */
function createSingleLoaders(
  state: SingleWorkspaceState,
  activeVersion: ComputedRef<EffectPluginVersion | null>,
  racedFetch: ReturnType<typeof useRacedFetch>,
) {
  /** 按指定版本清单重置参数、变量与方案名称草稿。 @param v 目标插件版本 */
  function resetFromVersion(v: EffectPluginVersion | null): void {
    if (v === null) return
    state.configDraft.value = buildDefaultPluginConfig(v.manifest)
    state.initialConfigSnapshot.value = JSON.stringify(state.configDraft.value)
    state.varDraft.value = buildDefaultPluginVars(v.manifest.variables)
    state.schemeName.value = `${state.detail.value?.name ?? '特效'} 方案`
    state.initialSchemeSnapshot.value = state.schemeName.value
  }
  /** 加载指定插件详情与可选模型列表。 @param id 插件 ID @param preserveDraft 是否保留当前参数草稿与选中版本 */
  async function load(id: string, preserveDraft = false): Promise<void> {
    state.loading.value = !preserveDraft
    state.error.value = ''
    if (!preserveDraft) state.appliedModel.value = null
    await racedFetch.run(
      (signal) =>
        Promise.all([
          getEffectPlugin(id, signal),
          listAssets('model', { limit: 100 }),
        ]),
      {
        ok: ([pluginData, models]) => {
          state.detail.value = pluginData
          state.modelAssets.value = models
          state.selectedVersionStr.value = resolveKeptPluginVersion(
            pluginData,
            state.selectedVersionStr.value,
            preserveDraft,
          )
          if (!preserveDraft) resetFromVersion(activeVersion.value)
        },
        fail: (caught) => {
          state.error.value =
            caught instanceof Error ? caught.message : '加载特效详情失败'
        },
        settled: () => {
          state.loading.value = false
        },
      },
    )
  }
  return { resetFromVersion, load }
}

/** 创建参数重置、预设应用、打开已应用模型与封面更新动作。 @param state 工作台状态 @param activeVersion 当前选中版本 @param callbacks 外部回调依赖 */
function createSingleDraftActions(
  state: SingleWorkspaceState,
  activeVersion: ComputedRef<EffectPluginVersion | null>,
  callbacks: SingleWorkspaceCallbacks,
) {
  const confirm = useConfirm()
  /** 经确认后将当前参数与模拟变量恢复为版本默认值。 */
  async function resetToDefaults(): Promise<void> {
    const v = activeVersion.value
    if (v === null) return
    const ok = await confirm.ask({
      title: '恢复默认参数',
      message:
        '确认将当前特效参数重置为版本默认值？已修改的参数将无法自动恢复。',
      confirmText: '恢复默认',
      danger: true,
    })
    if (!ok) return
    state.configDraft.value = buildDefaultPluginConfig(v.manifest)
    state.varDraft.value = buildDefaultPluginVars(v.manifest.variables)
  }
  /** 应用指定的插件预设配置与模拟变量值。 @param preset 目标预设项 */
  function applyPreset(preset: EffectPluginPreset): void {
    const base = buildDefaultPluginConfig(activeVersion.value?.manifest)
    state.configDraft.value = { ...base, ...preset.config }
    if (preset.variableValues !== undefined) {
      state.varDraft.value = {
        ...state.varDraft.value,
        ...preset.variableValues,
      }
    }
  }
  /** 跳转到已成功应用方案的目标模型并关闭工作台。 */
  function openAppliedModel(): void {
    const model = state.appliedModel.value
    if (model === null) return
    callbacks.onOpenModel(model.id)
    callbacks.onClose()
  }
  /** 更新当前查看插件的封面地址。 @param pluginId 插件 ID @param thumbnailUrl 新封面地址 */
  function handleCoverUpdated(pluginId: string, thumbnailUrl: string): void {
    if (state.detail.value?.id === pluginId) {
      state.detail.value = { ...state.detail.value, thumbnailUrl }
    }
  }
  return { resetToDefaults, applyPreset, openAppliedModel, handleCoverUpdated }
}

/** 创建单插件试演工作台的初始响应式状态。 */
function createSingleInitialState(): SingleWorkspaceState {
  return {
    loading: ref(false),
    busy: ref(false),
    saving: ref(false),
    error: ref(''),
    detail: shallowRef<EffectPluginDetail | null>(null),
    selectedVersionStr: ref(''),
    modelAssets: ref<Asset[]>([]),
    selectedModelId: ref(''),
    configDraft: ref<Record<string, unknown>>({}),
    initialConfigSnapshot: ref(''),
    schemeName: ref(''),
    initialSchemeSnapshot: ref(''),
    varDraft: ref<Record<string, number>>({}),
    coordTransform: shallowRef<StageCoordTransform | null>(null),
    appliedModel: ref<{ id: string; name: string; schemeName: string } | null>(
      null,
    ),
  }
}

/** 基于工作台状态计算选中版本、模型地址、脏状态与权限标志。 @param state 工作台状态 @param callbacks 外部回调依赖 */
function createSingleDerivedState(
  state: SingleWorkspaceState,
  callbacks: SingleWorkspaceCallbacks,
) {
  const activeVersion = computed<EffectPluginVersion | null>(() => {
    const d = state.detail.value
    return d === null
      ? null
      : (d.versions.find((v) => v.version === state.selectedVersionStr.value) ??
          d.versions[0] ??
          null)
  })
  const selectedModelAsset = computed(
    () =>
      state.modelAssets.value.find(
        (a) => a.id === state.selectedModelId.value,
      ) ?? null,
  )
  return {
    activeVersion,
    selectedModelAsset,
    selectedModelUrl: computed(() =>
      selectedModelAsset.value === null
        ? ''
        : assetUrl(ASSET_BASE_URL, 'model', selectedModelAsset.value.ref),
    ),
    modelOptions: computed(() =>
      buildSingleModelOptions(state.modelAssets.value),
    ),
    versionOptions: computed(() =>
      buildPluginVersionOptions(state.detail.value?.versions ?? []),
    ),
    activeSpec: computed(() =>
      state.detail.value === null || activeVersion.value === null
        ? null
        : buildPluginInstanceSpec(
            state.detail.value,
            activeVersion.value,
            state.configDraft.value,
          ),
    ),
    isDirty: computed(
      () =>
        !state.loading.value &&
        state.detail.value !== null &&
        (JSON.stringify(state.configDraft.value) !==
          state.initialConfigSnapshot.value ||
          state.schemeName.value !== state.initialSchemeSnapshot.value),
    ),
    canSave: computed(() => {
      const v = activeVersion.value
      return (
        callbacks.canManageAssets() &&
        selectedModelAsset.value !== null &&
        v !== null &&
        (v.status === 'published' || v.status === 'deprecated')
      )
    }),
    isDraftPublishable: computed(
      () =>
        callbacks.canManageAssets() &&
        callbacks.canManagePlugins() &&
        state.detail.value !== null &&
        state.detail.value.source !== 'builtin' &&
        selectedModelAsset.value !== null &&
        activeVersion.value?.status === 'draft',
    ),
  }
}

/** 管理单插件试演模式的全部状态、版本生命周期与一键应用到模型。 @param callbacks 权限与外部事件回调 */
export function useSinglePluginWorkspace(callbacks: SingleWorkspaceCallbacks) {
  const racedFetch = useRacedFetch()
  const state = createSingleInitialState()
  const derived = createSingleDerivedState(state, callbacks)
  const loaders = createSingleLoaders(state, derived.activeVersion, racedFetch)
  const mutations = createSingleVersionMutations(
    callbacks,
    state,
    derived.activeVersion,
    loaders.load,
  )
  const submitToModel = createSingleModelSubmitter(
    callbacks,
    state,
    {
      activeVersion: derived.activeVersion,
      selectedModelAsset: derived.selectedModelAsset,
    },
    loaders.load,
  )
  const draftActions = createSingleDraftActions(
    state,
    derived.activeVersion,
    callbacks,
  )
  onScopeDispose(() => racedFetch.cancel())

  return {
    ...state,
    ...derived,
    load: loaders.load,
    cancel: () => racedFetch.cancel(),
    selectVersion: (nextVersion: string) => {
      if (nextVersion === state.selectedVersionStr.value) return
      state.selectedVersionStr.value = nextVersion
      if (derived.activeVersion.value !== null) {
        loaders.resetFromVersion(derived.activeVersion.value)
      }
    },
    ...mutations,
    ...draftActions,
    saveToModel: () => submitToModel(false),
    publishAndSave: () => submitToModel(true),
  }
}
