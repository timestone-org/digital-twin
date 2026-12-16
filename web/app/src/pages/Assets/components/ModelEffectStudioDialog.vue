<script setup lang="ts">
/**
 * @fileoverview 模型可视化特效配置台：支持创建/编辑 v2 多插件组合方案并在真实 GLB 上实时预览，同时兼容 v1 特效方案试演。
 */
import { assetUrl, type EffectPlugin, type ModelEffect } from '@dt/contracts'
import type { ModelStructureSnapshot } from '@dt/three-core'
import {
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSpinner,
  useToast,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  createModelEffect,
  getModelEffectDefinition,
  updateModelEffect,
  type Asset,
} from '@/api/assets'
import { listEffectPlugins } from '@/api/effectPlugins'
import { ASSET_BASE_URL } from '@/config/app'
import {
  RUNTIME_LABELS,
  buildDefaultPluginVars,
} from '../scripts/effectPluginHelpers'
import {
  buildV2Definition,
  collectVariablesForSlots,
  createPluginSlot,
  defaultCoordTransform,
  parseV2Draft,
  type DraftCoordTransform,
  type DraftPluginSlot,
} from '../scripts/modelEffectComposer'
import AssetModelViewer from './AssetModelViewer.vue'
import EffectConfigForm from './EffectConfigForm.vue'
import EffectPluginSimBar from './EffectPluginSimBar.vue'
import ModelEffectSlotsPanel from './ModelEffectSlotsPanel.vue'

const props = defineProps<{
  modelValue: boolean
  asset: Asset
  /** 为 null 表示可视化新建 v2 方案；非 null 表示编辑已有方案。 */
  effect: ModelEffect | null
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  saved: [effect: ModelEffect]
}>()

const toast = useToast()

const loading = ref(false)
const saving = ref(false)
const error = ref('')
const isLegacyV1 = ref(false)
const legacyDefinition = ref<Record<string, unknown> | null>(null)

const schemeName = ref('')
const schemeDesc = ref('')
const initialSnapshot = ref('')
const coordTransform = ref<DraftCoordTransform>(defaultCoordTransform())
const slots = ref<DraftPluginSlot[]>([])
const activeSlotKey = ref('')
const pluginsCatalog = ref<EffectPlugin[]>([])
const addPluginSlug = ref('')
const simVars = ref<Record<string, number>>({})
const structure = ref<ModelStructureSnapshot>({
  nodeNames: [],
  materialNames: [],
})

const modelUrl = computed(() =>
  assetUrl(ASSET_BASE_URL, 'model', props.asset.ref),
)

const catalogBySlug = computed(
  () => new Map(pluginsCatalog.value.map((p) => [p.slug, p])),
)

const publishedPlugins = computed(() =>
  pluginsCatalog.value.filter(
    (p) => p.status === 'published' || p.status === 'deprecated',
  ),
)

const addPluginOptions = computed(() => [
  { value: '', label: '选择已发布特效插件…' },
  ...publishedPlugins.value.map((p) => ({
    value: p.slug,
    label: `${p.name}（${RUNTIME_LABELS[p.runtime]} · v${p.latestVersion}）`,
  })),
])

const activeSlot = computed(
  () => slots.value.find((s) => s.key === activeSlotKey.value) ?? null,
)

const activePlugin = computed(() =>
  activeSlot.value === null
    ? null
    : (catalogBySlug.value.get(activeSlot.value.pluginSlug) ?? null),
)

const aggregatedVariables = computed(() =>
  collectVariablesForSlots(slots.value, catalogBySlug.value),
)

const isDirty = computed(() => {
  if (loading.value || !props.modelValue) return false
  return currentSnapshot() !== initialSnapshot.value
})

function currentSnapshot(): string {
  return JSON.stringify({
    name: schemeName.value,
    desc: schemeDesc.value,
    ct: coordTransform.value,
    slots: slots.value,
  })
}

const previewDefinition = computed<Record<string, unknown> | null>(() => {
  if (isLegacyV1.value) return legacyDefinition.value
  if (slots.value.length === 0) return null
  return buildV2Definition({
    name: schemeName.value,
    description: schemeDesc.value,
    coordTransform: coordTransform.value,
    slots: slots.value,
    catalogBySlug: catalogBySlug.value,
  })
})

function syncSimVars(): void {
  const defaults = buildDefaultPluginVars(aggregatedVariables.value)
  simVars.value = { ...defaults, ...simVars.value }
}

function addSelectedPlugin(): void {
  const plugin = catalogBySlug.value.get(addPluginSlug.value)
  if (plugin === undefined) return
  const next = createPluginSlot(plugin, slots.value)
  slots.value = [...slots.value, next]
  activeSlotKey.value = next.key
  addPluginSlug.value = ''
  syncSimVars()
}

function removeSlot(key: string): void {
  slots.value = slots.value.filter((s) => s.key !== key)
  if (activeSlotKey.value === key) {
    activeSlotKey.value = slots.value[0]?.key ?? ''
  }
}

function updateActiveSlotConfig(nextConfig: Record<string, unknown>): void {
  const key = activeSlotKey.value
  slots.value = slots.value.map((s) =>
    s.key === key ? { ...s, config: nextConfig } : s,
  )
}

function toggleSlotEnabled(key: string, enabled: boolean): void {
  slots.value = slots.value.map((s) =>
    s.key === key ? { ...s, defaultEnabled: enabled } : s,
  )
}

async function initStudio(): Promise<void> {
  loading.value = true
  error.value = ''
  isLegacyV1.value = false
  legacyDefinition.value = null
  try {
    const res = await listEffectPlugins({ size: 200 })
    pluginsCatalog.value = [...res.items]
    if (props.effect === null) {
      schemeName.value = `${props.asset.name.replace(/\.[^.]+$/, '')} 特效方案`
      schemeDesc.value = ''
      coordTransform.value = defaultCoordTransform()
      slots.value = []
      activeSlotKey.value = ''
      simVars.value = {}
      initialSnapshot.value = currentSnapshot()
      return
    }
    schemeName.value = props.effect.name
    schemeDesc.value = props.effect.description
    const defn = await getModelEffectDefinition(props.asset.id, props.effect.id)
    if (defn.schemaVersion === 1) {
      isLegacyV1.value = true
      legacyDefinition.value = defn
      simVars.value = buildDefaultPluginVars(props.effect.manifest.variables)
      initialSnapshot.value = currentSnapshot()
      return
    }
    const parsed = parseV2Draft(defn)
    slots.value = parsed.slots
    coordTransform.value = parsed.coordTransform
    activeSlotKey.value = parsed.slots[0]?.key ?? ''
    syncSimVars()
    initialSnapshot.value = currentSnapshot()
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : '初始化特效配置台失败'
  } finally {
    loading.value = false
  }
}

async function persistScheme(
  name: string,
  definition: Record<string, unknown> | undefined,
): Promise<ModelEffect> {
  const description = schemeDesc.value.trim()
  if (props.effect === null) {
    return createModelEffect(props.asset.id, {
      name,
      description,
      definition: definition ?? {},
    })
  }
  return updateModelEffect(props.asset.id, props.effect.id, {
    name,
    description,
    ...(definition !== undefined ? { definition } : {}),
  })
}

async function save(): Promise<void> {
  if (saving.value) return
  const name = schemeName.value.trim()
  if (name === '') return void (error.value = '请填写特效方案名称')
  if (!isLegacyV1.value && slots.value.length === 0) {
    return void (error.value = '请至少添加一个已发布的特效插件')
  }
  saving.value = true
  error.value = ''
  try {
    const definition = isLegacyV1.value
      ? undefined
      : buildV2Definition({
          name,
          description: schemeDesc.value,
          coordTransform: coordTransform.value,
          slots: slots.value,
          catalogBySlug: catalogBySlug.value,
        })
    const saved = await persistScheme(name, definition)
    initialSnapshot.value = currentSnapshot()
    toast.success(`已保存模型特效方案「${saved.name}」`)
    emit('saved', saved)
    emit('update:modelValue', false)
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : '保存模型特效方案失败'
  } finally {
    saving.value = false
  }
}

watch(
  [() => props.modelValue, () => props.effect?.id],
  ([open]) => {
    if (open) void initStudio()
  },
  { immediate: true },
)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="
      effect === null
        ? `可视化新建模型特效 · ${asset.name}`
        : `可视化配置特效 · ${effect.name}`
    "
    width="84rem"
    :dirty="isDirty"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="loading" class="flex items-center gap-2 py-8">
      <DtSpinner />
      <span class="text-sm text-text-secondary"
        >正在载入插件目录与模型特效…</span
      >
    </div>

    <div v-else class="flex flex-col gap-3">
      <DtNotice v-if="error !== ''" intent="danger" role="alert">
        {{ error }}
      </DtNotice>

      <div class="dt-model-studio">
        <div class="dt-model-studio__left">
          <AssetModelViewer
            :url="modelUrl"
            :inline-definition="previewDefinition"
            :simulation-vars="simVars"
            @structure="structure = $event"
          />

          <EffectPluginSimBar
            v-model="simVars"
            :variables="
              isLegacyV1
                ? (effect?.manifest.variables ?? [])
                : aggregatedVariables
            "
          />
        </div>

        <div class="dt-model-studio__right">
          <div class="dt-model-studio__panel">
            <DtInput v-model="schemeName" label="特效方案名称" size="sm" />
            <DtInput
              v-model="schemeDesc"
              label="方案说明（可选）"
              size="sm"
              placeholder="简述适用设备与联动效果"
            />
          </div>

          <DtNotice v-if="isLegacyV1" intent="info">
            该方案为存量声明式 v1 特效包（与 local16
            大屏完全兼容）。可在左侧拖动模拟变量验证效果、修改名称说明，或返回列表通过「替换」更新
            JSON 文件。
          </DtNotice>

          <template v-else>
            <ModelEffectSlotsPanel
              v-model:add-plugin-slug="addPluginSlug"
              v-model:active-slot-key="activeSlotKey"
              v-model:coord-transform="coordTransform"
              :slots="slots"
              :add-plugin-options="addPluginOptions"
              @add="addSelectedPlugin"
              @remove="removeSlot"
              @toggle="toggleSlotEnabled"
            />

            <EffectConfigForm
              v-if="activeSlot !== null && activePlugin !== null"
              :model-value="activeSlot.config"
              :schema="activePlugin.latestManifest.configSchema"
              :variables="activePlugin.latestManifest.variables"
              :node-names="structure.nodeNames"
              :material-names="structure.materialNames"
              @update:model-value="updateActiveSlotConfig"
            />
          </template>
        </div>
      </div>
    </div>

    <template #footer>
      <DtButton
        variant="outline"
        intent="neutral"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton icon="save" :loading="saving" @click="save">
        保存特效方案
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-model-studio {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(22rem, 1fr);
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
    overflow-y: auto;
    padding-right: 4px;
  }

  &__panel {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
  }

  &__slot {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-base);

    &.is-active {
      border-color: var(--border-focus);
    }
  }

  @media (width < 1024px) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
