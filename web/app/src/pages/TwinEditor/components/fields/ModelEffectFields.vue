<script setup lang="ts">
/** @fileoverview 模型特效配置面板，支持方案选择、上传、主题图层、变量绑定与模拟验证。 */
import {
  PERMISSION_CODES,
  parseAssetRef,
  type BindingPayload,
  type ModelEffect,
  type ModelEffectVariable,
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
  DtIconButton,
  DtNotice,
  DtSelect,
  DtSlider,
  DtSpinner,
  DtSwitch,
  useToast,
} from '@dt/ui'
import { getActivePinia } from 'pinia'
import { computed, onUnmounted, ref, watch } from 'vue'

import {
  createModelEffect,
  listModelEffects,
  parseModelEffectFile,
} from '@/api/assets'
import { useAuthStore } from '@/stores/auth'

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
  disablePedestal: []
}>()

const toast = useToast()
const simulation = useTwinEffectSimulation()
const canManageAssets = computed(() =>
  getActivePinia() === undefined
    ? true
    : useAuthStore().can([PERMISSION_CODES.assetManage]),
)

const effects = ref<ModelEffect[]>([])
const loading = ref(false)
const uploading = ref(false)
const error = ref('')
let abort: AbortController | null = null
let disposed = false

const assetId = computed(() => parseAssetRef(props.model.asset))
const currentEffect = computed(
  () =>
    effects.value.find((item) => item.id === props.model.effect.effectId) ??
    null,
)
const effectOptions = computed(() => [
  { value: '', label: '未选择特效方案' },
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
const runtimeError = computed(() => simulation?.runtimeError.value ?? null)
const brokenPlugins = computed(() =>
  (simulation?.runtimeDiagnostics.value ?? []).filter(
    (item) => item.status === 'error',
  ),
)
const hasPedestalConflict = computed(
  () =>
    props.model.effect.enabled &&
    props.model.sceneEffects.pedestal.enabled &&
    (currentEffect.value?.manifest.layers.some(
      (layer) => layer.kind === 'holoFloor',
    ) ??
      false),
)
const scenarioPresets = computed(() =>
  (currentEffect.value?.manifest.scenarios ?? []).filter(
    (s) => Object.keys(s.presetValues).length > 0,
  ),
)

/** 在新标签页打开资产的可视化特效配置页。 */
function openVisualConfig(): void {
  const id = assetId.value
  if (id === null) return
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  const url = `${base}/assets?kind=model&assetId=${encodeURIComponent(id)}`
  window.open(url, '_blank', 'noopener')
}

/** 重新拉取当前模型的特效方案列表。 */
function refreshEffects(): void {
  void fetchEffects(assetId.value)
}

/**
 * 合并并提交模型特效配置变更。
 * @param patch 特效配置补丁
 */
function writeEffect(patch: Partial<TwinModelEffect>): void {
  emit('update:effect', { ...props.model.effect, ...patch })
}

/**
 * 加载指定模型资产的特效方案列表。
 * @param id 模型资产 id
 */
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

/**
 * 切换当前启用的模型特效方案。
 * @param effectId 目标特效方案 id
 */
function selectEffect(effectId: string): void {
  const switched = effectId !== props.model.effect.effectId
  if (switched) simulation?.clear()
  const picked = effects.value.find((item) => item.id === effectId) ?? null
  if (picked === null) {
    simulation?.clear()
    writeEffect({
      effectId: '',
      enabled: false,
      theme: '',
      xray: false,
      layerOverrides: {},
      variables: [],
    })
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
    ...(switched ? { xray: false, layerOverrides: {} } : {}),
    variables,
  })
}

/**
 * 解析并上传导入的特效配置文件。
 * @param files 用户选择的文件列表
 */
async function onUpload(files: File[]): Promise<void> {
  const id = assetId.value
  const file = files[0]
  if (id === null || file === undefined || uploading.value) return
  uploading.value = true
  error.value = ''
  try {
    const parsed = await parseModelEffectFile(file)
    if (disposed || assetId.value !== id) return
    const saved = await createModelEffect(id, parsed)
    if (disposed || assetId.value !== id) return
    effects.value = [saved, ...effects.value]
    selectEffect(saved.id)
    toast.success(`已上传并启用特效「${saved.name}」`)
  } catch (caught) {
    if (!disposed && assetId.value === id) {
      error.value =
        caught instanceof Error ? caught.message : '上传特效文件失败'
    }
  } finally {
    uploading.value = false
  }
}

/**
 * 更新指定特效图层的启用状态。
 * @param layerKey 图层键名
 * @param enabled 是否启用
 */
function toggleLayer(layerKey: string, enabled: boolean): void {
  writeEffect({
    layerOverrides: {
      ...props.model.effect.layerOverrides,
      [layerKey]: enabled,
    },
  })
}

/**
 * 获取指定特效图层的当前启用状态。
 * @param layerKey 图层键名
 * @param defaultEnabled 默认启用状态
 */
function layerEnabled(layerKey: string, defaultEnabled: boolean): boolean {
  return props.model.effect.layerOverrides[layerKey] ?? defaultEnabled
}

/**
 * 更新指定索引处的变量控制配置。
 * @param index 变量索引
 * @param next 新的变量控制项
 */
function updateVariable(index: number, next: TwinModelEffectVarControl): void {
  const list = [...props.model.effect.variables]
  list.splice(index, 1, next)
  writeEffect({ variables: list })
}

/** 将当前特效方案的缺失变量同步到配置中。 */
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

/** 将特效方案自带的推荐视点导入场景相机列表。 */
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

/**
 * 计算变量模拟滑块的范围与步长。
 * @param spec 变量定义
 * @param current 当前数值
 */
function simRange(
  spec: ModelEffectVariable,
  current: number,
): { min: number; max: number; step: number } {
  const min = spec.min ?? Math.min(0, current)
  const max = spec.max ?? Math.max(100, current)
  const safeMax = max > min ? max : min + 100
  const span = safeMax - min
  const step = spec.step ?? (span <= 2 ? 0.05 : span <= 20 ? 0.5 : 1)
  return { min, max: safeMax, step }
}

/**
 * 将枚举变量定义转换为下拉选项列表。
 * @param spec 变量定义
 */
function simEnumOptions(
  spec: ModelEffectVariable,
): { value: string; label: string }[] {
  return (spec.options ?? []).map((opt) => ({
    value: String(opt.value),
    label: opt.label,
  }))
}

watch(assetId, (id) => void fetchEffects(id), { immediate: true })
onUnmounted(() => {
  disposed = true
  abort?.abort()
  abort = null
})
</script>

<template>
  <div class="effect-fields">
    <InspectorSection title="模型特效">
      <DtNotice v-if="assetId === null" intent="info">
        请先在「模型」页签选择一个三维模型素材，再启用或配置特效方案。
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
          label="特效方案"
          size="sm"
          @update:model-value="selectEffect"
        />
        <div class="flex flex-wrap items-center gap-1.5">
          <DtButton
            v-if="canManageAssets"
            size="sm"
            variant="soft"
            icon="sparkles"
            data-test="open-visual-effect-config"
            @click="openVisualConfig"
          >
            可视化配置特效
          </DtButton>
          <DtIconButton
            icon="refresh-cw"
            label="刷新特效列表"
            variant="ghost"
            size="sm"
            :disabled="loading"
            @click="refreshEffects"
          />
          <DtFilePicker
            v-if="canManageAssets"
            accept=".json,.effect.json,application/json"
            :label="uploading ? '导入中…' : '导入旧版 (.json)'"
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
        <DtNotice
          v-if="runtimeError !== null"
          intent="danger"
          data-test="model-effect-runtime-error"
        >
          特效加载异常：{{ runtimeError }}
          <DtButton
            class="mt-1"
            size="sm"
            variant="soft"
            data-test="retry-model-effect"
            @click="simulation?.retryRuntime()"
          >
            重试加载
          </DtButton>
        </DtNotice>
        <DtNotice
          v-if="brokenPlugins.length > 0"
          intent="warning"
          data-test="model-effect-broken-plugins"
        >
          {{ brokenPlugins.length }} 个特效图层运行异常已自动降级：{{
            brokenPlugins
              .map(
                (item) => `${item.key}${item.error ? `（${item.error}）` : ''}`,
              )
              .join('；')
          }}
          <DtButton
            class="mt-1"
            size="sm"
            variant="soft"
            @click="simulation?.retryRuntime()"
          >
            重新加载特效
          </DtButton>
        </DtNotice>
        <DtNotice
          v-if="hasPedestalConflict"
          intent="warning"
          data-test="pedestal-holo-conflict"
        >
          当前模型特效自带全息底座，可能与「舞台环境」底座重叠。
          <DtButton
            class="mt-1"
            size="sm"
            variant="soft"
            data-test="disable-stage-pedestal"
            @click="emit('disablePedestal')"
          >
            关闭舞台底座避让
          </DtButton>
        </DtNotice>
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
        label="外壳透视（X-Ray）"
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
        <template
          v-for="spec in currentEffect.manifest.variables"
          :key="spec.key"
        >
          <DtSwitch
            v-if="spec.kind === 'boolean'"
            :model-value="
              (simulation.overrides.value[spec.key] ?? defaultScalarOf(spec)) >=
              0.5
            "
            :label="spec.label"
            size="sm"
            @update:model-value="simulation.setVar(spec.key, $event ? 1 : 0)"
          />
          <DtSelect
            v-else-if="spec.kind === 'enum' && (spec.options?.length ?? 0) > 0"
            :model-value="
              String(
                simulation.overrides.value[spec.key] ?? defaultScalarOf(spec),
              )
            "
            :label="spec.label"
            :options="simEnumOptions(spec)"
            size="sm"
            @update:model-value="
              simulation.setVar(
                spec.key,
                Number.isFinite(Number($event))
                  ? Number($event)
                  : defaultScalarOf(spec),
              )
            "
          />
          <DtSlider
            v-else
            :model-value="
              simulation.overrides.value[spec.key] ?? defaultScalarOf(spec)
            "
            :range="
              simRange(
                spec,
                simulation.overrides.value[spec.key] ?? defaultScalarOf(spec),
              )
            "
            :label="spec.label"
            :unit="spec.unit || undefined"
            size="sm"
            @update:model-value="simulation.setVar(spec.key, $event)"
          />
        </template>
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
