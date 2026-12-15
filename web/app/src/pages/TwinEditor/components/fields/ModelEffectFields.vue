<script setup lang="ts">
/**
 * @fileoverview 模型检查器「特效」页签：选择/上传特效包、切换材质主题与 X-Ray、
 * 配置图层显隐、绑定实时变量并进行本地模拟验证。
 */
import {
  parseAssetRef,
  type BindingPayload,
  type ModelEffect,
} from '@dt/contracts'
import type {
  TwinCamera,
  TwinModelEffect,
  TwinModelEffectVarControl,
  TwinModelRef,
} from '@dt/twin-config'
import {
  DtButton,
  DtFilePicker,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSpinner,
  DtSwitch,
  useToast,
} from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

import {
  createModelEffect,
  listModelEffects,
  parseModelEffectFile,
} from '@/api/assets'

import {
  buildCamerasFromPresets,
  defaultScalarOf,
  syncEffectVariableControls,
} from '../../scripts/effectHelpers'
import { useTwinEffectSimulation } from '../../scripts/effectSimulation'
import InspectorSection from './InspectorSection.vue'
import ModelEffectVarRow from './ModelEffectVarRow.vue'

const props = defineProps<{
  model: TwinModelRef
  cameras: readonly TwinCamera[]
  bindings: readonly BindingPayload[]
  isDirty: boolean
}>()

const emit = defineEmits<{
  'update:effect': [TwinModelEffect]
  pickPoint: [fieldKey: string]
  dropBinding: [fieldKey: string]
  importCameras: [cameras: TwinCamera[]]
}>()

const toast = useToast()
const simulation = useTwinEffectSimulation()

const effects = ref<ModelEffect[]>([])
const loading = ref(false)
const uploading = ref(false)
const error = ref('')
let abort: AbortController | null = null

const assetId = computed(() => parseAssetRef(props.model.asset))
const currentEffect = computed(
  () =>
    effects.value.find((item) => item.id === props.model.effect.effectId) ??
    null,
)
const effectOptions = computed(() => [
  { value: '', label: '未选择特效包' },
  ...effects.value.map((item) => ({
    value: item.id,
    label: `${item.name}（${item.manifest.variables.length} 变量）`,
  })),
])
const specByKey = computed(
  () =>
    new Map(
      (currentEffect.value?.manifest.variables ?? []).map((v) => [v.key, v]),
    ),
)
const hasSimulation = computed(
  () => Object.keys(simulation?.overrides.value ?? {}).length > 0,
)
const scenarioPresets = computed(() =>
  (currentEffect.value?.manifest.scenarios ?? []).filter(
    (s) => Object.keys(s.presetValues).length > 0,
  ),
)

function writeEffect(patch: Partial<TwinModelEffect>): void {
  emit('update:effect', { ...props.model.effect, ...patch })
}

async function fetchEffects(id: string | null): Promise<void> {
  abort?.abort()
  abort = null
  if (id === null) {
    effects.value = []
    return
  }
  const controller = new AbortController()
  abort = controller
  loading.value = true
  error.value = ''
  try {
    const list = await listModelEffects(id, controller.signal)
    if (!controller.signal.aborted) effects.value = list
  } catch (caught) {
    if (!controller.signal.aborted) {
      error.value =
        caught instanceof Error ? caught.message : '加载模型特效列表失败'
    }
  } finally {
    if (abort === controller) {
      abort = null
      loading.value = false
    }
  }
}

function selectEffect(effectId: string): void {
  const picked = effects.value.find((item) => item.id === effectId) ?? null
  if (picked === null) {
    writeEffect({ effectId: '', enabled: false })
    return
  }
  const variables = syncEffectVariableControls(
    picked.manifest.variables,
    props.model.effect.variables,
  )
  const theme = picked.manifest.themes.some(
    (t) => t.key === props.model.effect.theme,
  )
    ? props.model.effect.theme
    : (picked.manifest.themes[0]?.key ?? '')
  writeEffect({
    effectId: picked.id,
    enabled: true,
    theme,
    variables,
  })
}

async function onUpload(files: File[]): Promise<void> {
  const id = assetId.value
  const file = files[0]
  if (id === null || file === undefined || uploading.value) return
  uploading.value = true
  error.value = ''
  try {
    const parsed = await parseModelEffectFile(file)
    const saved = await createModelEffect(id, parsed)
    effects.value = [saved, ...effects.value]
    selectEffect(saved.id)
    toast.success(`已上传并启用特效「${saved.name}」`)
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : '上传特效文件失败'
  } finally {
    uploading.value = false
  }
}

function toggleLayer(layerKey: string, enabled: boolean): void {
  writeEffect({
    layerOverrides: {
      ...props.model.effect.layerOverrides,
      [layerKey]: enabled,
    },
  })
}

function layerEnabled(layerKey: string, defaultEnabled: boolean): boolean {
  return props.model.effect.layerOverrides[layerKey] ?? defaultEnabled
}

function updateVariable(index: number, next: TwinModelEffectVarControl): void {
  const list = [...props.model.effect.variables]
  list.splice(index, 1, next)
  writeEffect({ variables: list })
}

function syncMissingVars(): void {
  const picked = currentEffect.value
  if (picked === null) return
  writeEffect({
    variables: syncEffectVariableControls(
      picked.manifest.variables,
      props.model.effect.variables,
    ),
  })
}

function importPresets(): void {
  const picked = currentEffect.value
  if (picked === null) return
  const added = buildCamerasFromPresets(
    picked.manifest.cameraPresets,
    props.model,
    props.cameras,
  )
  if (added.length === 0) {
    toast.info('推荐视点已全部存在')
    return
  }
  emit('importCameras', added)
  toast.success(`已导入 ${added.length} 个推荐视点`)
}

watch(assetId, (id) => void fetchEffects(id), { immediate: true })
onUnmounted(() => {
  abort?.abort()
  abort = null
  simulation?.clear()
})
</script>

<template>
  <div class="effect-fields">
    <InspectorSection title="特效文件">
      <DtNotice v-if="assetId === null" intent="info">
        请先在「模型」页签选择一个三维模型素材，再挂载或上传特效包。
      </DtNotice>
      <template v-else>
        <DtSwitch
          :model-value="model.effect.enabled"
          label="启用模型特效"
          size="sm"
          :disabled="model.effect.effectId === ''"
          @update:model-value="writeEffect({ enabled: $event })"
        />
        <div
          v-if="loading"
          class="flex items-center gap-1.5 text-xs text-text-secondary"
        >
          <DtSpinner :size="14" />
          <span>读取模型特效列表…</span>
        </div>
        <DtSelect
          v-else
          :model-value="model.effect.effectId"
          :options="effectOptions"
          label="特效包"
          size="sm"
          @update:model-value="selectEffect"
        />
        <div class="flex flex-wrap items-center gap-1.5">
          <DtFilePicker
            accept=".json,.effect.json,application/json"
            :label="uploading ? '上传中…' : '上传特效文件'"
            size="sm"
            :disabled="uploading"
            @select="onUpload"
          />
          <DtButton
            v-if="currentEffect !== null"
            size="sm"
            variant="ghost"
            @click="syncMissingVars"
          >
            同步变量
          </DtButton>
        </div>
        <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      </template>
    </InspectorSection>

    <InspectorSection v-if="currentEffect !== null" title="外观主题与图层">
      <div
        v-if="currentEffect.manifest.themes.length > 0"
        class="flex flex-col gap-1.5"
      >
        <span class="text-xs text-text-secondary">材质主题</span>
        <div class="effect-fields__themes" role="group" aria-label="材质主题">
          <DtButton
            v-for="theme in currentEffect.manifest.themes"
            :key="theme.key"
            size="sm"
            variant="ghost"
            class="effect-fields__theme-btn"
            :pressed="
              (model.effect.theme || currentEffect.manifest.themes[0]?.key) ===
              theme.key
            "
            @click="writeEffect({ theme: theme.key })"
          >
            <span
              class="effect-fields__swatch"
              aria-hidden="true"
              :style="{ background: theme.swatch }"
            />
            {{ theme.label }}
          </DtButton>
        </div>
      </div>

      <DtSwitch
        v-if="currentEffect.manifest.hasXray"
        :model-value="model.effect.xray"
        label="外壳 X-Ray 透视"
        size="sm"
        @update:model-value="writeEffect({ xray: $event })"
      />

      <template v-if="currentEffect.manifest.layers.length > 0">
        <span class="text-xs text-text-secondary">特效图层</span>
        <DtSwitch
          v-for="layer in currentEffect.manifest.layers"
          :key="layer.key"
          :model-value="layerEnabled(layer.key, layer.defaultEnabled)"
          :label="layer.label"
          size="sm"
          @update:model-value="toggleLayer(layer.key, $event)"
        />
      </template>

      <DtSwitch
        :model-value="model.effect.showControls"
        label="运行态显示快捷控制条"
        size="sm"
        @update:model-value="writeEffect({ showControls: $event })"
      />

      <DtButton
        v-if="currentEffect.manifest.cameraPresets.length > 0"
        size="sm"
        variant="soft"
        icon="focus"
        @click="importPresets"
      >
        导入 {{ currentEffect.manifest.cameraPresets.length }} 个推荐视点
      </DtButton>
    </InspectorSection>

    <InspectorSection v-if="model.effect.variables.length > 0" title="变量联动">
      <ModelEffectVarRow
        v-for="(ctrl, idx) in model.effect.variables"
        :key="ctrl.key"
        :control="ctrl"
        :row-index="idx"
        :spec="specByKey.get(ctrl.key)"
        :bindings="bindings"
        :live-value="simulation?.liveValues.value?.[ctrl.key]"
        :simulated-value="simulation?.overrides.value[ctrl.key]"
        :is-dirty="isDirty"
        @update="updateVariable(idx, $event)"
        @pick="emit('pickPoint', $event)"
        @drop="emit('dropBinding', $event)"
      />
    </InspectorSection>

    <InspectorSection
      v-if="
        currentEffect !== null &&
        currentEffect.manifest.variables.length > 0 &&
        simulation !== null
      "
      title="模拟验证"
    >
      <p class="m-0 text-xs text-text-disabled">
        调整下方模拟值可直接在编辑视口预览特效，不保存且不写入设备。
      </p>
      <div v-if="scenarioPresets.length > 0" class="effect-fields__themes">
        <DtButton
          v-for="sc in scenarioPresets"
          :key="sc.key"
          class="effect-fields__theme-btn"
          size="sm"
          variant="ghost"
          :title="sc.description || undefined"
          @click="simulation.applyPreset(sc.presetValues)"
        >
          <span
            class="effect-fields__swatch"
            aria-hidden="true"
            :style="{ background: sc.color }"
          />
          {{ sc.label }}
        </DtButton>
      </div>
      <div class="flex flex-col gap-2">
        <DtNumberInput
          v-for="spec in currentEffect.manifest.variables"
          :key="spec.key"
          :model-value="
            simulation.overrides.value[spec.key] ?? defaultScalarOf(spec)
          "
          :range="{
            min: spec.min ?? 0,
            max: spec.max ?? 100,
            step: spec.step ?? 1,
          }"
          :label="spec.unit ? `${spec.label}（${spec.unit}）` : spec.label"
          size="sm"
          @update:model-value="
            simulation.setVar(spec.key, $event ?? defaultScalarOf(spec))
          "
        />
      </div>
      <DtButton
        size="sm"
        variant="ghost"
        :disabled="!hasSimulation"
        @click="simulation.clear()"
      >
        恢复实时控制
      </DtButton>
    </InspectorSection>
  </div>
</template>

<style scoped lang="scss">
.effect-fields {
  display: flex;
  flex-direction: column;
  min-width: 0;

  &__themes {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  &__theme-btn.dt-btn {
    border: 1px solid var(--border-subtle);
    &[aria-pressed='true'] {
      border-color: var(--border-focus);
    }
  }

  &__swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
  }
}
</style>
