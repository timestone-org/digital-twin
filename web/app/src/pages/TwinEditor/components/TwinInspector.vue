<script setup lang="ts">
/**
 * @fileoverview 右栏检查器的分派：按当前选中挑一种检查器画出来。
 *
 * ⚠ 一律只向上发 `patch`（一段 `Partial<TwinConfig>`），不发「改第几个的哪个字段」。
 * 每种实体在这里各自把整份数组重建一遍，类型才对得上；发通用的
 * 「kind + id + 新值」会让类型在泛型索引处塌成联合，只能靠断言糊过去。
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
  /** 模型里的全部节点名；空数组 = 模型还没加载。 */
  modelNodes: readonly string[]
  animationClips?: readonly ModelAnimationEntry[] | undefined
  picking: boolean
  /** 视口里正在飞漫游预览。 */
  roamPreviewing: boolean
  /** 视口里坐标轴手柄当前的模式。 */
  gizmoMode: GizmoMode
  /** 当前坐标基准的原点（世界坐标），视口算出来的。 */
  frameOrigin: Vec3
  /** 这段孪生当前的全部绑定，含还没保存的草稿。 */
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

/**
 * 摆放坐标框要用的基准。
 * ⚠ 档位从配置读、原点从视口来：`center` 那一档的原点是模型的世界包围盒中心，
 * 配置里没有这个数，也算不出来。
 */
const frame = computed<TwinFrameView>(() => ({
  mode: props.config.model.coordFrame,
  origin: props.frameOrigin,
}))

/** 选中的实体 id；单例段没有 id。 */
const selectedId = computed(() =>
  'id' in props.selection ? props.selection.id : '',
)

const part = computed(
  () => props.config.parts.find((item) => item.id === selectedId.value) ?? null,
)
/**
 * 选中的部件已经挑好点位了吗。
 * ⚠ 按 `twinRowsOfEntity` 算行号，不按部件在 `config.parts` 里的下标：只有配了
 * 染色的部件占行，两者对不上，直接拿下标会指到别的部件那一行去。
 */
const partTintBound = computed(() => {
  const current = part.value
  if (current === null || current.tint === null) return false
  const rows = twinRowsOfEntity(props.config, 'parts', current.id)
  const keys = new Set(props.bindings.map((item) => item.fieldKey))
  return (rows?.[TWIN_PART_BINDING_KEY] ?? []).some((row) =>
    keys.has(partRowFieldKey(row)),
  )
})

/** 状态效果的点位绑定按它自己的文档序行号查找。 */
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

function pickEffectPoint(): void {
  if (partEffectField.value !== null) emit('pickPoint', partEffectField.value)
}

/**
 * 这个部件之前已有多少行摊平的详情字段，字段列表按它标行号。
 * ⚠ 数的是**摊平后**的行：按部件下标数会让多字段的部件之后整体错位。
 */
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
/** 按 id 换掉数组里的一项，整份数组重建。 */
function replaced<T extends { id: string }>(
  list: readonly T[],
  next: T,
): readonly T[] {
  return list.map((item) => (item.id === next.id ? next : item))
}

function writeModel(next: TwinModelRef): void {
  emit('patch', { model: next })
}
function appendCameras(added: TwinCamera[]): void {
  emit('patch', { cameras: [...props.config.cameras, ...added] })
}
function writeViewpoints(next: TwinViewpointSwitcher): void {
  emit('patch', { viewpoints: next })
}
function writeRoamTour(next: TwinRoamTour): void {
  emit('patch', { roamTour: next })
}
function writePart(next: TwinPart): void {
  emit('patch', { parts: [...replaced(props.config.parts, next)] })
}
function writeAnchor(next: TwinAnchor): void {
  emit('patch', { anchors: [...replaced(props.config.anchors, next)] })
}
function writeCamera(next: TwinCamera): void {
  emit('patch', { cameras: [...replaced(props.config.cameras, next)] })
}
function writePanel(next: TwinPanel): void {
  emit('patch', { panels: [...replaced(props.config.panels, next)] })
}
function writeArrow(next: TwinArrow): void {
  emit('patch', { arrows: [...replaced(props.config.arrows, next)] })
}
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
