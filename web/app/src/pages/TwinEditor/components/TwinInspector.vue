<script setup lang="ts">
/**
 * @fileoverview 右栏属性检查器容器，根据当前选中实体分发对应检查器并统一向外派发配置变更。
 */
import type { BindingPayload } from '@dt/contracts'
import type {
  TwinAnchor,
  TwinArrow,
  TwinCamera,
  TwinConfig,
  TwinFlowLink,
  TwinModelRef,
  TwinPanel,
  TwinPart,
  TwinRoamTour,
  TwinViewpointSwitcher,
  Vec3,
} from '@dt/twin-config'
import {
  TWIN_PART_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  flattenPartFields,
  partEffectRowFieldKey,
  partRowFieldKey,
  twinRowsOfEntity,
} from '@dt/twin-config'
import { DtEmpty } from '@dt/ui'
import { computed } from 'vue'

import type { GizmoMode, ModelAnimationEntry } from '@dt/three-core'

import type { TwinFrameView } from '../scripts/coordFrame'
import type { TwinSelection } from '../scripts/types'
import AnchorInspector from './inspector/AnchorInspector.vue'
import ArrowInspector from './inspector/ArrowInspector.vue'
import CameraInspector from './inspector/CameraInspector.vue'
import FlowInspector from './inspector/FlowInspector.vue'
import ModelInspector from './inspector/ModelInspector.vue'
import PanelInspector from './inspector/PanelInspector.vue'
import PartInspector from './inspector/PartInspector.vue'
import RoamTourInspector from './inspector/RoamTourInspector.vue'
import ViewpointsInspector from './inspector/ViewpointsInspector.vue'

const props = defineProps<{
  config: TwinConfig
  selection: TwinSelection
  /** 模型包含的节点名称列表。 */
  modelNodes: readonly string[]
  animationClips?: readonly ModelAnimationEntry[] | undefined
  picking: boolean
  /** 是否正在预览自动漫游。 */
  roamPreviewing: boolean
  /** 视口坐标轴手柄当前的操作模式。 */
  gizmoMode: GizmoMode
  /** 当前坐标基准的世界坐标原点。 */
  frameOrigin: Vec3
  /** 当前场景的全部点位绑定。 */
  bindings: readonly BindingPayload[]
  isDirty?: boolean
}>()

const emit = defineEmits<{
  patch: [Partial<TwinConfig>]
  requestPick: ['node' | 'position']
  cancelPick: []
  captureCamera: [string]
  capturePartView: [string]
  editPartDetailView: [string]
  pickPoint: [fieldKey: string]
  dropBinding: [fieldKey: string]
  previewRoam: []
  stopRoamPreview: []
  'update:gizmoMode': [GizmoMode]
  /** 从检查器里跳到另一个部件。 */
  selectPart: [partId: string]
}>()

/** 当前坐标基准视图信息。 */
const frame = computed<TwinFrameView>(() => ({
  mode: props.config.model.coordFrame,
  origin: props.frameOrigin,
}))

/** 当前选中的实体标识。 */
const selectedId = computed(() =>
  'id' in props.selection ? props.selection.id : '',
)

const part = computed(
  () => props.config.parts.find((item) => item.id === selectedId.value) ?? null,
)
/** 当前选中部件的染色规则是否已绑定点位。 */
const partTintBound = computed(() => {
  const current = part.value
  if (current === null || current.tint === null) return false
  const rows = twinRowsOfEntity(props.config, 'parts', current.id)
  const keys = new Set(props.bindings.map((item) => item.fieldKey))
  return (rows?.[TWIN_PART_BINDING_KEY] ?? []).some((row) =>
    keys.has(partRowFieldKey(row)),
  )
})

/** 当前选中部件状态效果对应的绑定字段键。 */
const partEffectField = computed(() => {
  const current = part.value
  if (current?.effect == null) return null
  const rows = twinRowsOfEntity(props.config, 'parts', current.id)
  const index = rows?.[TWIN_PART_EFFECT_BINDING_KEY]?.[0]
  return index === undefined ? null : partEffectRowFieldKey(index)
})
const partEffectBound = computed(() =>
  props.bindings.some((item) => item.fieldKey === partEffectField.value),
)

/** 为当前部件的状态效果发起点位拾取。 */
function pickEffectPoint(): void {
  if (partEffectField.value !== null) emit('pickPoint', partEffectField.value)
}

/** 当前选中部件详情字段列表的起始行偏移。 */
const partFieldRowOffset = computed(() => {
  const current = part.value
  if (current === null) return 0
  return flattenPartFields(props.config.parts).findIndex(
    (entry) => entry.partId === current.id,
  )
})

const anchor = computed(
  () =>
    props.config.anchors.find((item) => item.id === selectedId.value) ?? null,
)
const camera = computed(
  () =>
    props.config.cameras.find((item) => item.id === selectedId.value) ?? null,
)
const panel = computed(
  () =>
    props.config.panels.find((item) => item.id === selectedId.value) ?? null,
)
const arrow = computed(
  () =>
    props.config.arrows.find((item) => item.id === selectedId.value) ?? null,
)
const flow = computed(
  () => props.config.flows.find((item) => item.id === selectedId.value) ?? null,
)
/**
 * 返回替换了同标识元素的新列表。
 * @param list 原始实体列表
 * @param next 替换后的实体对象
 */
function replaced<T extends { id: string }>(
  list: readonly T[],
  next: T,
): readonly T[] {
  return list.map((item) => (item.id === next.id ? next : item))
}

/**
 * 更新模型配置。
 * @param next 新的模型配置
 */
function writeModel(next: TwinModelRef): void {
  emit('patch', { model: next })
}
/**
 * 追加导入的相机视点列表。
 * @param added 新增相机视点数组
 */
function appendCameras(added: TwinCamera[]): void {
  emit('patch', { cameras: [...props.config.cameras, ...added] })
}
/**
 * 更新视点切换配置。
 * @param next 新的视点切换配置
 */
function writeViewpoints(next: TwinViewpointSwitcher): void {
  emit('patch', { viewpoints: next })
}
/**
 * 更新自动漫游配置。
 * @param next 新的自动漫游配置
 */
function writeRoamTour(next: TwinRoamTour): void {
  emit('patch', { roamTour: next })
}
/**
 * 更新指定部件配置。
 * @param next 新的部件配置
 */
function writePart(next: TwinPart): void {
  emit('patch', { parts: [...replaced(props.config.parts, next)] })
}
/**
 * 更新指定锚点配置。
 * @param next 新的锚点配置
 */
function writeAnchor(next: TwinAnchor): void {
  emit('patch', { anchors: [...replaced(props.config.anchors, next)] })
}
/**
 * 更新指定相机视点配置。
 * @param next 新的相机视点配置
 */
function writeCamera(next: TwinCamera): void {
  emit('patch', { cameras: [...replaced(props.config.cameras, next)] })
}
/**
 * 更新指定信息牌配置。
 * @param next 新的信息牌配置
 */
function writePanel(next: TwinPanel): void {
  emit('patch', { panels: [...replaced(props.config.panels, next)] })
}
/**
 * 更新指定箭头配置。
 * @param next 新的箭头配置
 */
function writeArrow(next: TwinArrow): void {
  emit('patch', { arrows: [...replaced(props.config.arrows, next)] })
}
/**
 * 更新指定能量流配置。
 * @param next 新的能量流配置
 */
function writeFlow(next: TwinFlowLink): void {
  emit('patch', { flows: [...replaced(props.config.flows, next)] })
}
</script>

<template>
  <div class="twin-inspector">
    <ModelInspector
      v-if="selection.kind === 'model'"
      :model-value="config.model"
      :animation-clips="animationClips"
      :frame-origin="frameOrigin"
      :cameras="config.cameras"
      :bindings="bindings"
      :is-dirty="isDirty === true"
      @update:model-value="writeModel"
      @pick-point="emit('pickPoint', $event)"
      @drop-binding="emit('dropBinding', $event)"
      @import-cameras="appendCameras"
    />
    <ViewpointsInspector
      v-else-if="selection.kind === 'viewpoints'"
      :model-value="config.viewpoints"
      :cameras="config.cameras"
      @update:model-value="writeViewpoints"
    />
    <RoamTourInspector
      v-else-if="selection.kind === 'roam'"
      :model-value="config.roamTour"
      :cameras="config.cameras"
      :previewing="roamPreviewing"
      @update:model-value="writeRoamTour"
      @preview="emit('previewRoam')"
      @stop-preview="emit('stopRoamPreview')"
    />
    <PartInspector
      v-else-if="part !== null"
      :panels="config.panels"
      :model-value="part"
      :parts="config.parts"
      :node-names="modelNodes"
      :cameras="config.cameras"
      :field-row-offset="partFieldRowOffset"
      :picking="picking"
      :tint-bound="partTintBound"
      :effect-bound="partEffectBound"
      @update:model-value="writePart"
      @request-pick-node="emit('requestPick', 'node')"
      @cancel-pick="emit('cancelPick')"
      @capture-view="emit('capturePartView', part.id)"
      @edit-detail-view="emit('editPartDetailView', part.id)"
      @pick-effect-point="pickEffectPoint"
      @select-part="emit('selectPart', $event)"
    />
    <AnchorInspector
      v-else-if="anchor !== null"
      :model-value="anchor"
      :parts="config.parts"
      :frame="frame"
      :picking="picking"
      @update:model-value="writeAnchor"
      @request-pick-position="emit('requestPick', 'position')"
      @cancel-pick="emit('cancelPick')"
    />
    <CameraInspector
      v-else-if="camera !== null"
      :model-value="camera"
      :frame="frame"
      @update:model-value="writeCamera"
      @capture-current="emit('captureCamera', camera.id)"
    />
    <PanelInspector
      v-else-if="panel !== null"
      :model-value="panel"
      :cameras="config.cameras"
      :frame="frame"
      :anchors="config.anchors"
      :picking="picking"
      :gizmo-mode="gizmoMode"
      @update:model-value="writePanel"
      @request-pick-position="emit('requestPick', 'position')"
      @cancel-pick="emit('cancelPick')"
      @update:gizmo-mode="emit('update:gizmoMode', $event)"
    />
    <ArrowInspector
      v-else-if="arrow !== null"
      :model-value="arrow"
      :frame="frame"
      :picking="picking"
      :gizmo-mode="gizmoMode"
      @update:model-value="writeArrow"
      @request-pick-position="emit('requestPick', 'position')"
      @cancel-pick="emit('cancelPick')"
      @update:gizmo-mode="emit('update:gizmoMode', $event)"
    />
    <FlowInspector
      v-else-if="flow !== null"
      :model-value="flow"
      :anchors="config.anchors"
      @update:model-value="writeFlow"
    />
    <DtEmpty v-else title="所选对象已不存在" />
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/twin-inspector-grids' as grids;

.twin-inspector {
  @include grids.fields;
}
</style>
