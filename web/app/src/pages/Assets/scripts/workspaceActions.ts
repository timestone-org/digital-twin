/**
 * @fileoverview 统一特效工作台的后端持久化与版本变更纯异步操作。
 */
import type {
  EffectPlugin,
  EffectPluginDetail,
  EffectPluginVersion,
  ModelEffect,
} from '@dt/contracts'
import type { StageCoordTransform } from '@dt/three-core'

import { useConfirm, useToast } from '@dt/ui'
import type { ComputedRef, Ref } from 'vue'

import { createModelEffect, updateModelEffect, type Asset } from '@/api/assets'
import {
  deleteEffectPlugin,
  deleteEffectPluginVersion,
  deprecateEffectPluginVersion,
  disableEffectPluginVersion,
  publishEffectPluginVersion,
} from '@/api/effectPlugins'
import { buildV2DefinitionFromPlugin, STATUS_META } from './effectPluginHelpers'
import {
  buildV2Definition,
  type DraftCoordTransform,
  type DraftPluginSlot,
  type DraftSchemeExtras,
} from './modelEffectComposer'

export type VersionMutationAction =
  'publish' | 'deprecate' | 'disable' | 'delete'

/** 执行单插件版本生命周期动作，返回是否因删除最后版本而应关闭弹窗。 */
export async function executePluginVersionAction(
  action: VersionMutationAction,
  detail: EffectPluginDetail,
  version: EffectPluginVersion,
): Promise<{ shouldClose: boolean; message: string }> {
  if (action === 'publish') {
    await publishEffectPluginVersion(detail.id, version.version)
    return {
      shouldClose: false,
      message: `已发布 v${version.version}，现可绑定到三维模型与大屏`,
    }
  }
  if (action === 'deprecate') {
    await deprecateEffectPluginVersion(detail.id, version.version)
    return {
      shouldClose: false,
      message: `已将 v${version.version} 标记为弃用`,
    }
  }
  if (action === 'disable') {
    await disableEffectPluginVersion(detail.id, version.version)
    return { shouldClose: false, message: `已停用 v${version.version}` }
  }
  await deleteEffectPluginVersion(detail.id, version.version)
  return {
    shouldClose: detail.versions.length <= 1,
    message: `已删除 v${version.version}`,
  }
}

/** 将单插件当前参数打包成 v2 模型特效并创建到指定模型。 */
export async function persistSinglePluginAsModelEffect(params: {
  detail: EffectPlugin
  version: EffectPluginVersion
  target: Asset
  schemeName: string
  config: Readonly<Record<string, unknown>>
  coordTransform: StageCoordTransform | null
}): Promise<string> {
  const name = params.schemeName.trim() || `${params.detail.name} 方案`
  const definition = buildV2DefinitionFromPlugin({
    schemeName: name,
    description: params.detail.description,
    plugin: params.detail,
    version: params.version,
    config: params.config,
    coordTransform: params.coordTransform ?? undefined,
  })
  await createModelEffect(params.target.id, {
    name,
    description: `由特效「${params.detail.name}」生成`,
    definition,
  })
  return name
}

/** 保存新建或更新的模型特效方案（兼容 v1 元数据更新与 v2 多槽位定义）。 */
export async function persistModelEffectScheme(params: {
  assetId: string
  existingEffect: ModelEffect | null
  name: string
  description: string
  isLegacyV1: boolean
  coordTransform: DraftCoordTransform
  slots: readonly DraftPluginSlot[]
  catalogBySlug: ReadonlyMap<string, EffectPlugin>
  detailsById: ReadonlyMap<string, EffectPluginDetail>
  extras?: DraftSchemeExtras | undefined
}): Promise<ModelEffect> {
  const definition = params.isLegacyV1
    ? undefined
    : buildV2Definition({
        name: params.name,
        description: params.description,
        coordTransform: params.coordTransform,
        slots: params.slots,
        catalogBySlug: params.catalogBySlug,
        detailsById: params.detailsById,
        extras: params.extras,
      })
  if (params.existingEffect === null) {
    return createModelEffect(params.assetId, {
      name: params.name,
      description: params.description,
      definition: definition ?? {},
    })
  }
  return updateModelEffect(params.assetId, params.existingEffect.id, {
    name: params.name,
    description: params.description,
    ...(definition !== undefined ? { definition } : {}),
  })
}

/** 删除整套插件并返回提示文案。 */
export async function removePluginPackage(
  pluginId: string,
  pluginName: string,
): Promise<string> {
  await deleteEffectPlugin(pluginId)
  return `已删除特效「${pluginName}」`
}

/** 构造单插件试演模式的模型选择下拉项。 */
export function buildSingleModelOptions(
  models: readonly Asset[],
): { value: string; label: string }[] {
  return [
    { value: '', label: '标准演示台' },
    ...models.map((m) => ({ value: m.id, label: `模型：${m.name}` })),
  ]
}

/** 构造版本选择下拉项。 */
export function buildPluginVersionOptions(
  versions: readonly EffectPluginVersion[],
): { value: string; label: string }[] {
  return versions.map((v) => ({
    value: v.version,
    label: `v${v.version} · ${STATUS_META[v.status].label}`,
  }))
}

/** 根据草稿保留标记解析当前应选中的插件版本号。 */
export function resolveKeptPluginVersion(
  pluginData: EffectPluginDetail,
  currentVersion: string,
  preserveDraft: boolean,
): string {
  if (
    preserveDraft &&
    pluginData.versions.some((v) => v.version === currentVersion)
  ) {
    return currentVersion
  }
  return pluginData.latestVersion || pluginData.versions[0]?.version || ''
}

export interface SingleWorkspaceState {
  loading: Ref<boolean>
  busy: Ref<boolean>
  saving: Ref<boolean>
  error: Ref<string>
  detail: Ref<EffectPluginDetail | null>
  selectedVersionStr: Ref<string>
  modelAssets: Ref<Asset[]>
  selectedModelId: Ref<string>
  configDraft: Ref<Record<string, unknown>>
  initialConfigSnapshot: Ref<string>
  schemeName: Ref<string>
  initialSchemeSnapshot: Ref<string>
  varDraft: Ref<Record<string, number>>
  coordTransform: Ref<StageCoordTransform | null>
  appliedModel: Ref<{ id: string; name: string; schemeName: string } | null>
}

export interface SingleWorkspaceCallbacks {
  canManagePlugins: () => boolean
  canManageAssets: () => boolean
  onClose: () => void
  onChanged: () => void
  onOpenModel: (modelId: string) => void
}

/** 创建单插件版本生命周期操作（发布/弃用/停用/删除与整包删除）。 */
export function createSingleVersionMutations(
  callbacks: SingleWorkspaceCallbacks,
  state: SingleWorkspaceState,
  activeVersion: ComputedRef<EffectPluginVersion | null>,
  load: (id: string, preserveDraft?: boolean) => Promise<void>,
) {
  const toast = useToast()
  const confirm = useConfirm()
  async function runVersionAction(
    action: VersionMutationAction,
  ): Promise<void> {
    const d = state.detail.value
    const v = activeVersion.value
    if (d === null || v === null || state.busy.value) return
    if (action === 'delete') {
      const ok = await confirm.ask({
        title: '删除特效版本',
        message: `确认永久删除 ${d.name} v${v.version}？仅允许删除未被任何模型引用的版本。`,
        confirmText: '确认删除',
        danger: true,
      })
      if (!ok) return
    }
    state.busy.value = true
    state.error.value = ''
    try {
      const result = await executePluginVersionAction(action, d, v)
      toast.success(result.message)
      callbacks.onChanged()
      if (result.shouldClose) callbacks.onClose()
      else await load(d.id, action !== 'delete')
    } catch (caught) {
      state.error.value =
        caught instanceof Error ? caught.message : '版本操作失败'
    } finally {
      state.busy.value = false
    }
  }
  async function removeWholePlugin(): Promise<void> {
    const d = state.detail.value
    if (d === null || state.busy.value) return
    const ok = await confirm.ask({
      title: '删除特效',
      message: `确认永久删除特效「${d.name}」（包含全部 ${d.versions.length} 个版本与资源文件）？仅允许删除未被任何模型使用的特效。`,
      confirmText: '确认删除',
      danger: true,
    })
    if (!ok) return
    state.busy.value = true
    state.error.value = ''
    try {
      toast.success(await removePluginPackage(d.id, d.name))
      callbacks.onChanged()
      callbacks.onClose()
    } catch (caught) {
      state.error.value =
        caught instanceof Error ? caught.message : '删除特效失败'
    } finally {
      state.busy.value = false
    }
  }
  return { runVersionAction, removeWholePlugin }
}

/** 创建单插件草稿参数应用与发布保存至指定模型的动作。 */
export function createSingleModelSubmitter(
  callbacks: SingleWorkspaceCallbacks,
  state: SingleWorkspaceState,
  comp: {
    activeVersion: ComputedRef<EffectPluginVersion | null>
    selectedModelAsset: ComputedRef<Asset | null>
  },
  load: (id: string, preserveDraft?: boolean) => Promise<void>,
) {
  const toast = useToast()
  async function persistAndApply(
    d: EffectPluginDetail,
    v: EffectPluginVersion,
    target: Asset,
    isPublish: boolean,
  ): Promise<void> {
    const name = await persistSinglePluginAsModelEffect({
      detail: d,
      version: v,
      target,
      schemeName: state.schemeName.value,
      config: state.configDraft.value,
      coordTransform: state.coordTransform.value,
    })
    state.initialConfigSnapshot.value = JSON.stringify(state.configDraft.value)
    state.initialSchemeSnapshot.value = state.schemeName.value
    state.appliedModel.value = {
      id: target.id,
      name: target.name,
      schemeName: name,
    }
    toast.success(
      isPublish
        ? `已发布 v${v.version} 并保存到模型「${target.name}」的特效方案「${name}」`
        : `已保存为模型「${target.name}」的特效方案「${name}」`,
    )
    callbacks.onChanged()
  }
  return async function submitToModel(publishFirst: boolean): Promise<void> {
    const d = state.detail.value
    const v = comp.activeVersion.value
    const target = comp.selectedModelAsset.value
    if (d === null || v === null || target === null || state.saving.value)
      return
    state.saving.value = true
    state.error.value = ''
    try {
      if (publishFirst) {
        await publishEffectPluginVersion(d.id, v.version)
        await load(d.id, true)
      }
      await persistAndApply(
        state.detail.value ?? d,
        comp.activeVersion.value ?? v,
        target,
        publishFirst,
      )
    } catch (caught) {
      state.error.value =
        caught instanceof Error
          ? caught.message
          : publishFirst
            ? '发布并保存模型特效方案失败'
            : '保存模型特效方案失败'
    } finally {
      state.saving.value = false
    }
  }
}
