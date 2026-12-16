<script setup lang="ts">
/**
 * @fileoverview 特效插件实时配置与试演台：在素材库里直接调节参数、拖动模拟变量、挂载真实 3D 模型查看效果并一键保存为模型特效方案。
 */
import {
  assetUrl,
  type EffectPlugin,
  type EffectPluginDetail,
  type EffectPluginPreset,
  type EffectPluginVersion,
} from '@dt/contracts'
import type {
  ModelStructureSnapshot,
  StageCoordTransform,
} from '@dt/three-core'
import {
  DtButton,
  DtModal,
  DtNotice,
  DtSegmented,
  DtSelect,
  DtSpinner,
  useConfirm,
  useToast,
} from '@dt/ui'
import { computed, ref, shallowRef, watch } from 'vue'

import { createModelEffect, listAssets, type Asset } from '@/api/assets'
import {
  deleteEffectPluginVersion,
  deprecateEffectPluginVersion,
  disableEffectPluginVersion,
  getEffectPlugin,
  publishEffectPluginVersion,
} from '@/api/effectPlugins'
import { ASSET_BASE_URL } from '@/config/app'
import {
  STATUS_META,
  buildDefaultPluginConfig,
  buildDefaultPluginVars,
  buildPluginInstanceSpec,
  buildV2DefinitionFromPlugin,
} from '../scripts/effectPluginHelpers'
import EffectConfigForm from './EffectConfigForm.vue'
import EffectPluginMetaPanel from './EffectPluginMetaPanel.vue'
import EffectPluginSaveCard from './EffectPluginSaveCard.vue'
import EffectPluginSimBar from './EffectPluginSimBar.vue'
import EffectPluginStage from './EffectPluginStage.vue'

const props = defineProps<{
  modelValue: boolean
  pluginId: string | null
  canManagePlugins: boolean
  canManageAssets: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  changed: []
}>()

const toast = useToast()
const confirm = useConfirm()

const detail = shallowRef<EffectPluginDetail | null>(null)
const selectedVersionStr = ref('')
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const rightTab = ref<'config' | 'versions' | 'info'>('config')

const configDraft = ref<Record<string, unknown>>({})
const varDraft = ref<Record<string, number>>({})
const modelAssets = ref<Asset[]>([])
const selectedModelId = ref('')
const structure = ref<ModelStructureSnapshot>({
  nodeNames: [],
  materialNames: [],
})
const stageCoordTransform = shallowRef<StageCoordTransform | null>(null)
const schemeNameDraft = ref('')
const savingScheme = ref(false)

const activeVersion = computed<EffectPluginVersion | null>(() => {
  const d = detail.value
  if (d === null) return null
  return (
    d.versions.find((v) => v.version === selectedVersionStr.value) ??
    d.versions[0] ??
    null
  )
})

const activeSpec = computed(() => {
  const d = detail.value
  const v = activeVersion.value
  if (d === null || v === null) return null
  return buildPluginInstanceSpec(d, v, configDraft.value)
})

const selectedModelAsset = computed(
  () => modelAssets.value.find((a) => a.id === selectedModelId.value) ?? null,
)

const selectedModelUrl = computed(() => {
  const m = selectedModelAsset.value
  return m === null ? '' : assetUrl(ASSET_BASE_URL, 'model', m.ref)
})

const modelOptions = computed(() => [
  { value: '', label: '默认演示舞台（标准几何体）' },
  ...modelAssets.value.map((m) => ({ value: m.id, label: `模型：${m.name}` })),
])

const versionOptions = computed(() =>
  (detail.value?.versions ?? []).map((v) => ({
    value: v.version,
    label: `v${v.version} · ${STATUS_META[v.status].label}`,
  })),
)

const canSaveToModel = computed(() => {
  const v = activeVersion.value
  return (
    props.canManageAssets &&
    selectedModelAsset.value !== null &&
    v !== null &&
    (v.status === 'published' || v.status === 'deprecated')
  )
})

function resetFromVersion(v: EffectPluginVersion | null): void {
  if (v === null) return
  configDraft.value = buildDefaultPluginConfig(v.manifest)
  varDraft.value = buildDefaultPluginVars(v.manifest.variables)
  schemeNameDraft.value = `${detail.value?.name ?? '插件'} 方案`
}

function applyPreset(preset: EffectPluginPreset): void {
  const base = buildDefaultPluginConfig(activeVersion.value?.manifest)
  configDraft.value = { ...base, ...preset.config }
  if (preset.variableValues !== undefined) {
    varDraft.value = { ...varDraft.value, ...preset.variableValues }
  }
}

async function loadDetail(id: string): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [pluginData, models] = await Promise.all([
      getEffectPlugin(id),
      listAssets('model', { limit: 100 }),
    ])
    detail.value = pluginData
    modelAssets.value = models
    selectedVersionStr.value =
      pluginData.latestVersion || pluginData.versions[0]?.version || ''
    resetFromVersion(activeVersion.value)
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : '加载特效插件详情失败'
  } finally {
    loading.value = false
  }
}

async function executeVersionMutation(
  action: 'publish' | 'deprecate' | 'disable' | 'delete',
  d: EffectPluginDetail,
  v: EffectPluginVersion,
): Promise<boolean> {
  if (action === 'publish') {
    await publishEffectPluginVersion(d.id, v.version)
    toast.success(`已发布 v${v.version}，现可绑定到三维模型与大屏`)
    return false
  }
  if (action === 'deprecate') {
    await deprecateEffectPluginVersion(d.id, v.version)
    toast.success(`已将 v${v.version} 标记为弃用`)
    return false
  }
  if (action === 'disable') {
    await disableEffectPluginVersion(d.id, v.version)
    toast.success(`已停用 v${v.version}`)
    return false
  }
  await deleteEffectPluginVersion(d.id, v.version)
  toast.success(`已删除 v${v.version}`)
  return d.versions.length <= 1
}

async function runVersionAction(
  action: 'publish' | 'deprecate' | 'disable' | 'delete',
): Promise<void> {
  const d = detail.value
  const v = activeVersion.value
  if (d === null || v === null || busy.value) return
  if (action === 'delete') {
    const ok = await confirm.ask({
      title: '删除插件版本',
      message: `确认永久删除 ${d.name} v${v.version}？仅允许删除未被任何模型引用的版本。`,
      confirmText: '确认删除',
      danger: true,
    })
    if (!ok) return
  }
  busy.value = true
  error.value = ''
  try {
    const shouldClose = await executeVersionMutation(action, d, v)
    emit('changed')
    if (shouldClose) emit('update:modelValue', false)
    else await loadDetail(d.id)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '版本操作失败'
  } finally {
    busy.value = false
  }
}

async function saveAsModelEffect(): Promise<void> {
  const d: EffectPlugin | null = detail.value
  const v = activeVersion.value
  const target = selectedModelAsset.value
  if (d === null || v === null || target === null || savingScheme.value) return
  savingScheme.value = true
  error.value = ''
  try {
    const name = schemeNameDraft.value.trim() || `${d.name} 方案`
    const definition = buildV2DefinitionFromPlugin({
      schemeName: name,
      description: d.description,
      plugin: d,
      version: v,
      config: configDraft.value,
      coordTransform: stageCoordTransform.value ?? undefined,
    })
    await createModelEffect(target.id, {
      name,
      description: `由特效插件 ${d.slug}@${v.version} 生成`,
      definition,
    })
    toast.success(`已保存为模型「${target.name}」的特效方案「${name}」`)
    emit('changed')
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : '保存模型特效方案失败'
  } finally {
    savingScheme.value = false
  }
}

watch(
  [() => props.modelValue, () => props.pluginId],
  ([open, id]) => {
    if (!open || id === null) return
    rightTab.value = 'config'
    selectedModelId.value = ''
    void loadDetail(id)
  },
  { immediate: true },
)

watch(selectedVersionStr, () => {
  if (activeVersion.value !== null) resetFromVersion(activeVersion.value)
})
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="detail ? `${detail.name} · 特效试演与配置台` : '特效试演台'"
    width="82rem"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="loading && detail === null" class="flex items-center gap-2 py-8">
      <DtSpinner />
      <span class="text-sm text-text-secondary"
        >正在加载插件信息与预览舞台…</span
      >
    </div>

    <template v-else-if="detail !== null">
      <DtNotice v-if="error !== ''" class="mb-3" intent="danger" role="alert">
        {{ error }}
      </DtNotice>

      <div class="dt-plugin-studio">
        <!-- 左侧：三维实时预览 + 挂载目标 + 变量模拟 -->
        <div class="dt-plugin-studio__left">
          <div class="flex flex-wrap items-end gap-2">
            <DtSelect
              v-model="selectedModelId"
              class="min-w-56 flex-1"
              label="预览承载对象"
              :options="modelOptions"
              size="sm"
            />
            <DtSelect
              v-if="versionOptions.length > 0"
              v-model="selectedVersionStr"
              class="w-44"
              label="预览版本"
              :options="versionOptions"
              size="sm"
            />
          </div>

          <EffectPluginStage
            :spec="activeSpec"
            :preview-spec="activeVersion?.manifest.preview"
            :model-url="selectedModelUrl"
            :config="configDraft"
            :variables="varDraft"
            @structure="structure = $event"
            @coord-transform="stageCoordTransform = $event"
          />

          <EffectPluginSimBar
            v-model="varDraft"
            :presets="activeVersion?.manifest.presets"
            :variables="activeVersion?.manifest.variables ?? []"
            @apply-preset="applyPreset"
          />
        </div>

        <!-- 右侧：动态参数表单 / 版本治理 / 插件清单 -->
        <div class="dt-plugin-studio__right">
          <DtSegmented
            v-model="rightTab"
            :options="[
              { value: 'config', label: '实时配置', icon: 'settings-2' },
              { value: 'versions', label: '版本与发布', icon: 'shield-check' },
              { value: 'info', label: '插件清单', icon: 'layers' },
            ]"
            size="sm"
            aria-label="插件配置面板"
          />

          <div class="dt-plugin-studio__scroll">
            <template v-if="rightTab === 'config'">
              <div class="mb-2 flex items-center justify-between gap-2">
                <span class="text-xs text-text-secondary">
                  修改下方参数将实时热更新左侧 3D 预览
                </span>
                <DtButton
                  size="sm"
                  variant="ghost"
                  @click="resetFromVersion(activeVersion)"
                >
                  恢复默认
                </DtButton>
              </div>

              <EffectConfigForm
                v-model="configDraft"
                :schema="activeVersion?.manifest.configSchema"
                :variables="activeVersion?.manifest.variables"
                :node-names="structure.nodeNames"
                :material-names="structure.materialNames"
              />

              <EffectPluginSaveCard
                v-if="canManageAssets"
                v-model:scheme-name="schemeNameDraft"
                class="mt-3"
                :model-name="selectedModelAsset?.name ?? null"
                :version-status="activeVersion?.status ?? null"
                :can-save="canSaveToModel"
                :saving="savingScheme"
                @save="saveAsModelEffect"
              />
            </template>

            <EffectPluginMetaPanel
              v-else
              :mode="rightTab"
              :detail="detail"
              :active-version="activeVersion"
              :can-manage-plugins="canManagePlugins"
              :busy="busy"
              @action="runVersionAction"
            />
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <DtButton
        variant="outline"
        intent="neutral"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-plugin-studio {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(20rem, 1fr);
  gap: 16px;
  min-height: 36rem;

  &__left {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }

  &__right {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    max-height: 44rem;
  }

  &__scroll {
    overflow-y: auto;
    flex: 1;
    padding-right: 4px;
  }

  &__sim,
  &__savebox {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
  }

  @media (width < 1024px) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
