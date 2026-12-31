<script setup lang="ts">
/** @fileoverview 默认跟随配置的预览工作面，可切换整屏运行预览。 */
import type { BindingPayload, DashboardNodePayload } from '@dt/contracts'
import type { ModelAnimationEntry, TwinPreviewAction } from '@dt/three-core'
import { computeModuleValues, type BindingValueReader } from '@dt/runtime'
import {
  TWIN_VIEW_BINDINGS,
  detailPanelOf,
  twinSceneValues,
  type TwinConfig,
  type TwinFocusView,
} from '@dt/twin-config'
import { DtButton, DtSegmented } from '@dt/ui'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { animationTestConfig, configPreviewOf } from '../scripts/configPreview'
import type { TwinSelection } from '../scripts/types'
import TwinRuntimePreview from './TwinRuntimePreview.vue'
import TwinPreviewData from './TwinPreviewData.vue'
import TwinPreviewControls from './TwinPreviewControls.vue'
import {
  applyPreviewData,
  previewDataRows,
  type PreviewSample,
} from '../scripts/previewData'
import { useTwinEffectSimulation } from '../scripts/effectSimulation'
import { roamPreviewOf } from '../scripts/previewContext'
import { useRememberedOpen } from '../scripts/rememberedOpen'
import { cardVars } from '@dt/runtime'
import { provideOverlayChrome } from '@dt/ui'
import {
  useSubEditorAppearance,
  type SubEditorAppearance,
} from '@/features/dashboard/useSubEditorAppearance'

const props = defineProps<{
  dashboard?: SubEditorAppearance | null | undefined
  node: DashboardNodePayload | null
  config: TwinConfig
  selection: TwinSelection
  animation: ModelAnimationEntry | null
  testMode: 'live' | 'play' | 'pause' | 'reset'
  bindings: readonly BindingPayload[]
  readBinding: () => BindingValueReader
}>()
const Scene = defineAsyncComponent(
  async () => (await import('@dt/three-core')).TwinScene,
)
const emit = defineEmits<{
  roamPlaying: [boolean]
  partDetailView: [change: { partId: string; view: TwinFocusView | null }]
}>()
const effectSim = useTwinEffectSimulation()
const { stage: configStage, cardChrome: previewChrome } =
  useSubEditorAppearance(() => props.dashboard)
provideOverlayChrome(() => cardVars(previewChrome.value ?? {}))
const PanelPreview = defineAsyncComponent(
  async () => (await import('@dt/three-core')).TwinPanelPreview,
)
const PREVIEW_OPEN_KEY = 'dt.twin-editor.preview' // 配置预览开合状态存储键
const partMode = ref('model')
const segmentKey = ref('')
const progress = ref({ segmentIndex: 0, percent: 0, playing: false })
const result = ref('')
const request = ref<TwinPreviewAction | null>(null)
let sequence = 0
const simulation = ref(false)
const samples = ref<Record<string, PreviewSample>>({})
const contextSelection = computed<TwinSelection>(() =>
  props.animation === null ? props.selection : { kind: 'model' },
)
const rows = computed(() =>
  previewDataRows(props.config, props.selection, props.animation?.name ?? null),
)
const part = computed(() => {
  const selection = props.selection
  return selection.kind === 'parts'
    ? props.config.parts.find((item) => item.id === selection.id)
    : undefined
})
const card = computed(() => {
  if (props.animation !== null) return null
  if (part.value !== undefined && partMode.value === 'detail')
    return detailPanelOf(part.value, props.config.panels)
  const selection = props.selection
  return selection.kind === 'panels'
    ? (props.config.panels.find((item) => item.id === selection.id) ?? null)
    : null
})
const nodes = computed(() =>
  partMode.value === 'click' ? undefined : preview.value.nodes,
)
const focusView = computed(() =>
  partMode.value === 'detail' && part.value !== undefined
    ? part.value.detail.view
    : preview.value.view,
)
const previewContext = computed(
  () =>
    `${partMode.value}:${request.value?.kind === 'detail-edit' ? 'view-editor' : partMode.value === 'detail' && focusView.value !== null}`,
)
const testLabel = computed(
  () =>
    ({ live: '配置控制', play: '播放', pause: '暂停', reset: '复位' })[
      props.testMode
    ],
)
/**
 * 发起指定类型的配置预览动作。
 * @param kind 预览动作类型
 */
function issue(kind: TwinPreviewAction['kind']): void {
  open.value = true
  mode.value = 'configure'
  request.value = { sequence: ++sequence, partId: part.value?.id ?? '', kind }
}
/**
 * 更新漫游预览进度并同步播放状态。
 * @param value 最新漫游进度状态
 */
function onProgress(value: typeof progress.value): void {
  progress.value = value
  emit('roamPlaying', value.playing)
}
/** 清除临时预览动作并结束漫游播放状态。 */
function stopTransient(): void {
  request.value = null
  result.value = ''
  emit('roamPlaying', false)
}
/** 清空模拟数据并退出模拟预览模式。 */
function clearSamples(): void {
  samples.value = {}
  simulation.value = false
}
/**
 * 更新指定预览字段的模拟采样值。
 * @param value 字段键与模拟值
 */
function writeSample(value: { key: string; value: PreviewSample }): void {
  samples.value = { ...samples.value, [value.key]: value.value }
}
/**
 * 切换当前预览的漫游分段。
 * @param value 漫游分段标识
 */
function selectSegment(value: string): void {
  segmentKey.value = value
  progress.value = { segmentIndex: 0, percent: 0, playing: false }
  issue('roam-stop')
}
/**
 * 切换部件配置预览的子视图模式。
 * @param value 目标部件预览模式
 */
function selectPartMode(value: string): void {
  if (partMode.value === value) return
  stopTransient()
  partMode.value = value
}
/**
 * 切换部件预览模式并打开配置预览面板。
 * @param value 目标部件预览模式
 */
function showPartMode(value: 'detail' | 'click'): void {
  selectPartMode(value)
  showConfiguration()
}
/** 打开配置预览面板并切回跟随配置模式。 */
function showConfiguration(): void {
  open.value = true
  mode.value = 'configure'
}
/**
 * 进入指定部件详情视图的取景编辑状态。
 * @param id 目标部件标识
 */
function editPartDetailView(id: string): void {
  if (part.value?.id !== id) return
  showPartMode('detail')
  issue('detail-edit')
}
/** 退出部件详情视图的取景编辑状态。 */
function closePartDetailEdit(): void {
  if (request.value?.kind !== 'detail-edit') return
  stopTransient()
}
defineExpose({
  showConfiguration,
  showPartMode,
  editPartDetailView,
  playRoam: () => issue('roam-play'),
  stopRoam: () => issue('roam-stop'),
})
const open = useRememberedOpen(PREVIEW_OPEN_KEY, false)
const wide = ref(false)
const mode = ref('configure')
const preview = computed(() =>
  configPreviewOf(props.config, props.selection, props.animation),
)
const config = computed(() => {
  let base = preview.value.config
  if (part.value !== undefined && partMode.value !== 'model')
    base = { ...base, parts: props.config.parts }
  if (part.value !== undefined && partMode.value === 'detail')
    base = {
      ...base,
      model: { ...base.model, autoRotate: part.value.detail.autoRotate },
    }
  if (contextSelection.value.kind === 'roam')
    base = roamPreviewOf(base, segmentKey.value)
  return animationTestConfig(
    base,
    props.animation?.name ?? null,
    props.testMode,
  )
})

const values = computed(() =>
  twinSceneValues(
    props.config,
    computeModuleValues({
      specs: TWIN_VIEW_BINDINGS,
      bindings: props.bindings,
      read: props.readBinding(),
    }).values,
  ),
)
const sceneValues = computed(() => {
  const live =
    props.testMode === 'live'
      ? values.value
      : { ...values.value, animations: {} }
  return simulation.value
    ? applyPreviewData(live, rows.value, samples.value)
    : live
})
const cardValues = computed(() =>
  part.value === undefined
    ? sceneValues.value.panels
    : sceneValues.value.partFields,
)
watch([() => props.selection, () => props.animation], () => {
  partMode.value = 'model'
  segmentKey.value = ''
  clearSamples()
  stopTransient()
})
watch([open, mode], () => {
  if (!open.value || mode.value !== 'configure') stopTransient()
})

const options = [
  { value: 'configure', label: '跟随配置' },
  { value: 'runtime', label: '整屏运行' },
]
watch(
  () => [props.selection, props.animation, props.testMode],
  () => {
    mode.value = 'configure'
  },
)
</script>
<template>
  <div
    ref="configStage"
    class="config-preview"
    :class="{ 'config-preview--wide': wide, 'config-preview--closed': !open }"
  >
    <DtButton
      v-if="!open"
      size="sm"
      variant="soft"
      icon="eye"
      aria-label="打开配置预览"
      title="打开配置预览"
      @click="open = true"
      >配置预览</DtButton
    >
    <section v-else class="config-preview__panel" aria-label="配置预览">
      <header class="flex items-center gap-1 border-b border-border-subtle p-1">
        <span class="min-w-0 flex-1 truncate text-xs" :title="preview.title">{{
          preview.title
        }}</span>
        <DtButton
          size="sm"
          variant="ghost"
          :icon="wide ? 'minimize' : 'maximize'"
          :aria-label="wide ? '缩小配置预览' : '放大配置预览'"
          :title="wide ? '缩小配置预览' : '放大配置预览'"
          @click="wide = !wide"
        />
        <DtButton
          size="sm"
          variant="ghost"
          icon="close"
          aria-label="关闭配置预览"
          title="关闭配置预览"
          @click="open = false"
        />
      </header>
      <DtSegmented
        v-model="mode"
        :options="options"
        size="sm"
        block
        aria-label="预览模式"
      />
      <TwinPreviewControls
        v-if="mode === 'configure'"
        :config="props.config"
        :selection="contextSelection"
        :part-mode="partMode"
        :segment-key="segmentKey"
        :progress="progress"
        :result="result"
        @update:part-mode="selectPartMode"
        @update:segment-key="selectSegment"
        @action="issue"
      />
      <p
        v-if="mode === 'configure' && simulation"
        class="p-2 text-xs text-state-warning"
        role="status"
      >
        模拟数据预览 · 不会保存到大屏或写入设备
      </p>
      <div
        v-if="mode === 'configure'"
        v-show="partMode !== 'detail' || part?.detail.showModel !== false"
        class="config-preview__scene"
        :style="{ aspectRatio: `${node?.w || 16} / ${node?.h || 9}` }"
      >
        <Scene
          :config="config"
          :values="sceneValues"
          :effect-simulation="effectSim?.overrides.value"
          :preview-nodes="nodes"
          :preview="{ target: preview.target ?? null, context: previewContext }"
          :preview-action="request"
          :focus-view="focusView"
          @preview-result="result = $event"
          @part-detail-view="emit('partDetailView', $event)"
          @part-detail-close="closePartDetailEdit"
          @roam-progress="onProgress"
        />
      </div>
      <div v-if="mode === 'configure' && card" class="config-preview__card">
        <header v-if="part" class="p-2 text-xs">
          <strong>{{ part.detail.title || part.name }}</strong>
          <p v-if="part.detail.subtitle">{{ part.detail.subtitle }}</p>
        </header>
        <PanelPreview
          :key="simulation ? 'simulation' : 'realtime'"
          :table-layout="
            partMode === 'detail' && part?.detail.tableLayout === true
          "
          :detail-layout="partMode === 'detail' && !!part"
          :panel="card"
          :values="cardValues"
        />
        <p v-if="!card.fields.length" class="p-2 text-xs text-text-secondary">
          尚未配置读数字段
        </p>
      </div>
      <TwinPreviewData
        v-if="mode === 'configure'"
        v-model:enabled="simulation"
        :rows="rows"
        :values="values"
        :samples="samples"
        @write="writeSample"
        @clear="clearSamples"
      />
      <TwinRuntimePreview
        v-if="mode === 'runtime'"
        :dashboard="dashboard"
        :node="node"
        :config="props.config"
        :bindings="bindings"
        :read-binding="readBinding"
      />
      <p
        v-if="testMode !== 'live'"
        class="p-1 text-xs text-state-warning"
        role="status"
      >
        临时试播 · {{ testLabel }} · 不会写入设备
      </p>
    </section>
  </div>
</template>
<style scoped lang="scss">
.config-preview {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: absolute;
  right: 12px;
  bottom: 12px;
  width: min(400px, calc(100% - 24px));
  max-height: min(640px, 80dvh, calc(100% - 24px));
  z-index: var(--z-sticky);
  &--wide {
    width: min(760px, calc(100% - 24px));
  }
  &--closed {
    width: auto;
    overflow: visible;
  }
  &__panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--surface-base);
    box-shadow: var(--fx-shadow-menu);
    animation: dt-overlay-enter var(--motion-enter) var(--motion-ease-enter);

    > :not(.config-preview__card) {
      flex-shrink: 0;
    }

    > header {
      position: sticky;
      top: 0;
      z-index: 1;
      background: var(--surface-base);
    }
  }
  &__card {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-height: 128px;
    overflow: hidden;
    border-top: 1px solid var(--border-subtle);

    > header {
      flex: none;
      overflow-wrap: anywhere;
    }
  }
  &__scene {
    flex: none;
    width: 100%;
    max-height: min(320px, 35dvh);
  }
}
</style>
