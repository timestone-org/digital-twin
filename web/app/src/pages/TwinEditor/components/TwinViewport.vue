<script setup lang="ts">
/** @fileoverview 孪生编辑器三维视口，封装场景渲染、状态覆盖层与拾取提示。 */
import {
  EditorScene,
  type EditorSceneStatus,
  type ModelAnimationEntry,
  type GizmoChange,
  type GizmoMode,
  type SceneLayerValues,
  type TwinCameraPose,
  type TwinPickMode,
} from '@dt/three-core'
import type {
  TwinConfig,
  TwinDistanceRef,
  TwinNavigationMode,
  Vec3,
} from '@dt/twin-config'
import { DEFAULT_CAMERA_FOV } from '@dt/twin-config'
import { DtButton, DtNotice, DtSpinner } from '@dt/ui'
import {
  computed,
  onActivated,
  onDeactivated,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'

import { targetFrameVars } from '../scripts/targetFrame'
import { useTwinEffectSimulation } from '../scripts/effectSimulation'
import type { TwinSelection } from '../scripts/types'
import { useWorkspacePage } from '@/features/workspace/context'

const props = defineProps<{
  /** 当前归一化后的孪生配置。 */
  config: TwinConfig
  selection: TwinSelection | null
  pickMode: TwinPickMode
  /** 编辑视口当前使用的导航操作方式。 */
  navigationMode: TwinNavigationMode
  /** 自定义拾取提示文案。 */
  pickHint?: string | undefined
  /** 变换手柄的操作模式。 */
  gizmoMode?: GizmoMode
  /** 目标大屏节点的设计尺寸，用于按比例框定视口。 */
  targetSize?: { width: number; height: number } | undefined
  /** 当前缝合后的实时数据值。 */
  values?: SceneLayerValues | undefined
  dataWarning?: string
}>()

const emit = defineEmits<{
  select: [TwinSelection | null]
  pickNode: [string]
  pickPosition: [Vec3]
  modelNodes: [readonly string[]]
  modelAnimations: [readonly ModelAnimationEntry[]]
  cameraChange: [TwinCameraPose]
  status: [EditorSceneStatus]
  /** 当前坐标基准的世界坐标原点。 */
  frameOrigin: [Vec3]
  /** 漫游预览启停状态变更。 */
  roamPreview: [boolean]
  /** 实体变换手柄拖动产生的位置或朝向变更。 */
  entityTransform: [GizmoChange]
  /** 实体变换手柄拖动结束事件。 */
  entityTransformEnd: []
  /** 选中部件后通过点选或框选得到的模型节点名列表。 */
  marqueeNodes: [readonly string[]]
  /** 退出当前拾取模式。 */
  cancelPick: []
}>()

const containerRef = ref<HTMLDivElement | null>(null)
const status = ref<EditorSceneStatus>('empty')
const errorMessage = ref('')
const page = useWorkspacePage()
const effectSim = useTwinEffectSimulation()

let scene: EditorScene | null = null

const overlayMessage = computed(() =>
  status.value === 'error' ? errorMessage.value : '未选择模型',
)
const pickHint = computed(() => {
  if (props.pickMode === null) return ''
  if (props.pickHint !== undefined) return props.pickHint
  if (props.pickMode === 'node') return '点击模型部件以选择对应节点'
  return '点击模型表面或地面以获取坐标'
})

/**
 * 处理拾取模式下的快捷键退出。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  if (page?.active.value === false) return
  if (event.key === 'Escape' && props.pickMode !== null) emit('cancelPick')
}
/** 按目标大屏尺寸计算的画框变量。 */
const frameVars = computed(() => targetFrameVars(props.targetSize))
const fillStage = ref(false)

const backgroundStyle = computed(() => {
  const spec = props.config.model.background
  if (spec === '') return undefined
  return { background: spec.startsWith('--') ? `var(${spec})` : spec }
})

/**
 * 同步视口状态与错误提示文本。
 * @param next 目标场景状态
 * @param message 状态提示文案
 */
function applyStatus(next: EditorSceneStatus, message: string): void {
  status.value = next
  errorMessage.value = message
  emit('status', next)
}

/**
 * 将镜头聚焦到指定实体或部件。
 * @param selection 要对焦的目标
 */
function focus(selection: TwinSelection): void {
  scene?.focus(selection)
}

/** 获取当前镜头机位快照。 */
function snapshot(): TwinCameraPose {
  return (
    scene?.snapshot() ?? {
      position: [0, 0, 0],
      target: [0, 0, 0],
      fov: DEFAULT_CAMERA_FOV,
    }
  )
}

/**
 * 按参考系测量相机到目标的距离。
 * @param ref 距离参考系
 */
function measureDistance(ref: TwinDistanceRef): number | null {
  return scene?.measureDistance(ref) ?? null
}

onMounted(() => {
  const element = containerRef.value
  if (element === null) return
  scene = new EditorScene({
    container: element,
    config: props.config,
    on: {
      select: (value) => emit('select', value),
      pickNode: (value) => emit('pickNode', value),
      pickPosition: (value) => emit('pickPosition', value),
      modelAnimations: (value) => emit('modelAnimations', value),
      modelNodes: (value) => emit('modelNodes', value),
      cameraChange: (value) => emit('cameraChange', value),
      status: applyStatus,
      frameOrigin: (value) => emit('frameOrigin', value),
      roamPreview: (value) => emit('roamPreview', value),
      entityTransform: (change) => emit('entityTransform', change),
      entityTransformEnd: () => emit('entityTransformEnd'),
      marqueeNodes: (names) => emit('marqueeNodes', names),
      modelEffectError: (message) => effectSim?.setRuntimeError(message),
      modelEffectDiagnostics: (diagnostics) =>
        effectSim?.setRuntimeDiagnostics(diagnostics),
    },
  })
  effectSim?.registerRetry(() => scene?.retryModelEffect())
  scene.setSelection(props.selection)
  scene.setPickMode(props.pickMode)
  scene.setNavigationMode(props.navigationMode)
  if (props.values !== undefined) {
    scene.setValues(props.values, effectSim?.liveValues.value)
  }
  if (effectSim !== null) {
    scene.setEffectSimulation(effectSim.overrides.value)
  }
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  effectSim?.registerRetry(null)
  effectSim?.setRuntimeError(null)
  effectSim?.setRuntimeDiagnostics([])
  scene?.dispose()
  scene = null
})
onActivated(() => scene?.setActive(true))
onDeactivated(() => scene?.setActive(false))

watch(
  () => props.config,
  (value) => scene?.setConfig(value),
)
watch(
  () => props.selection,
  (value) => scene?.setSelection(value),
)
watch(
  () => props.pickMode,
  (value) => scene?.setPickMode(value),
)
watch(
  () => props.navigationMode,
  (value) => scene?.setNavigationMode(value),
)
watch(
  () => props.gizmoMode,
  (value) => scene?.setGizmoMode(value ?? 'translate'),
)
watch(
  [() => props.values, () => effectSim?.liveValues.value],
  ([value, modelEffects]) => {
    if (value !== undefined) scene?.setValues(value, modelEffects)
  },
)
watch(
  () => effectSim?.overrides.value,
  (overrides) => {
    if (overrides !== undefined) scene?.setEffectSimulation(overrides)
  },
)

/** 返回视口宿主容器元素。 */
function stageEl(): HTMLElement | null {
  return containerRef.value
}

defineExpose({
  isolatePart: (id: string | null) => scene?.isolatePart(id),
  restoreView: (pose: TwinCameraPose) => scene?.restoreView(pose),
  focus,
  snapshot,
  measureDistance,
  stageEl,
})
</script>

<template>
  <div class="twin-viewport__stage">
    <DtButton
      v-if="frameVars"
      class="twin-viewport__frame-toggle"
      size="sm"
      variant="soft"
      :icon="fillStage ? 'minimize' : 'maximize'"
      :pressed="fillStage"
      :title="fillStage ? '恢复大屏比例' : '使用全部编辑空间'"
      @click="fillStage = !fillStage"
      >{{ fillStage ? '恢复大屏比例' : '铺满编辑区' }}</DtButton
    >
    <div
      ref="containerRef"
      class="twin-viewport"
      :class="{
        'twin-viewport--framed': frameVars !== undefined && !fillStage,
      }"
      :style="[backgroundStyle, frameVars]"
    >
      <DtNotice
        v-if="dataWarning"
        intent="warning"
        class="twin-viewport__data-warning"
      >
        {{ dataWarning }}；视口中的静态文案不代表当前台账读数。
      </DtNotice>
      <div v-if="status === 'loading'" class="twin-viewport__overlay">
        <DtSpinner />
        <span class="twin-viewport__hint">模型加载中</span>
      </div>
      <div v-else-if="status !== 'ready'" class="twin-viewport__overlay">
        <DtNotice :intent="status === 'error' ? 'danger' : 'neutral'">
          {{ overlayMessage }}
        </DtNotice>
      </div>
      <div v-if="pickHint !== ''" class="twin-viewport__pick">
        <span>{{ pickHint }}</span>
        <DtButton
          class="twin-viewport__pick-cancel"
          variant="ghost"
          size="sm"
          @click="emit('cancelPick')"
        >
          取消
        </DtButton>
      </div>
      <div
        v-if="navigationMode === 'game' && pickHint === ''"
        class="twin-viewport__game-hint"
        data-test="game-navigation-hint"
      >
        单击视口捕获鼠标 · WASD 平移 · 空格上升 · Shift 下降 · 鼠标转向 · Esc
        释放
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.twin-viewport__data-warning {
  position: absolute;
  inset: 52px 8px auto;
  z-index: 2;
  pointer-events: none;
}

.twin-viewport__stage {
  position: relative;
  container-type: size;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--surface-sunken);
}

.twin-viewport__frame-toggle {
  position: absolute;
  z-index: var(--z-sticky);
  bottom: 12px;
  left: 12px;
}

.twin-viewport {
  position: relative;
  flex: none;
  width: 100%;
  height: 100%;
  overflow: hidden;

  &--framed {
    box-shadow: 0 0 0 1px var(--border-subtle);
    width: min(
      100cqw,
      calc(100cqh * var(--twin-frame-w) / var(--twin-frame-h))
    );
    height: min(
      100cqh,
      calc(100cqw * var(--twin-frame-h) / var(--twin-frame-w))
    );
  }

  &__overlay {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  &__hint {
    font-size: 12px;
    color: var(--text-secondary);
  }

  &__pick {
    position: absolute;
    top: 8px;
    left: 50%;
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 4px 6px 4px 12px;
    font-size: 12px;
    color: var(--text-secondary);
    background: var(--surface-sunken);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-pill);
    transform: translateX(-50%);
    pointer-events: none;
    white-space: nowrap;
  }

  &__pick-cancel {
    pointer-events: auto;
  }

  &__game-hint {
    position: absolute;
    top: 8px;
    left: 50%;
    padding: 5px 10px;
    font-size: 12px;
    color: var(--text-secondary);
    white-space: nowrap;
    pointer-events: none;
    background: var(--surface-sunken);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-pill);
    transform: translateX(-50%);
  }
}
</style>
