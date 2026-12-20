<script setup lang="ts">
/** @fileoverview 信息牌检查器，用于配置标题页脚、读数字段、外观、定位锚定、朝向与显隐规则。 */
import type { GizmoMode } from '@dt/three-core'
import {
  TWIN_BILLBOARD_MODES,
  TWIN_PANEL_ORIENTS,
  type TwinAnchor,
  type TwinBillboardMode,
  type TwinPanel,
  type TwinPanelOrient,
} from '@dt/twin-config'
import {
  DtButton,
  DtCheckbox,
  DtField,
  DtInput,
  DtNotice,
  DtSegmented,
  DtSelect,
} from '@dt/ui'
import { computed, ref } from 'vue'

import { PANEL_VARIANT_OPTIONS } from '../../scripts/panelVariants'
import InspectorSection from '../fields/InspectorSection.vue'
import InspectorTabs from '../fields/InspectorTabs.vue'
import PanelStyleFields from './PanelStyleFields.vue'
import PanelFieldList from '../fields/PanelFieldList.vue'
import type { TwinFrameView } from '../../scripts/coordFrame'
import PositionField from '../fields/PositionField.vue'
import Vec3Field from '../fields/Vec3Field.vue'
import VisibilityFields from '../fields/VisibilityFields.vue'

const props = defineProps<{
  cameras?: readonly { id: string; name: string }[]
  modelValue: TwinPanel
  anchors: readonly TwinAnchor[]
  /** 当前坐标基准视图。 */
  frame: TwinFrameView
  /** 是否处于视口位置拾取模式。 */
  picking: boolean
  /** 视口坐标轴手柄当前模式。 */
  gizmoMode: GizmoMode
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinPanel]
  requestPickPosition: []
  cancelPick: []
  'update:gizmoMode': [GizmoMode]
}>()

const tab = ref('content')
// 信息牌属性分组选项
const TABS = [
  { value: 'content', label: '内容', icon: 'type' },
  { value: 'look', label: '外观', icon: 'palette' },
  { value: 'space', label: '空间', icon: 'focus' },
] as const

// 视口手柄模式选项
const GIZMO_OPTIONS = [
  { value: 'translate', label: '平移' },
  { value: 'rotate', label: '旋转' },
] as const

/**
 * 切换视口坐标轴手柄模式。
 * @param next 选中的手柄模式标识
 */
function writeGizmoMode(next: string): void {
  const found = GIZMO_OPTIONS.find((item) => item.value === next)
  if (found !== undefined) emit('update:gizmoMode', found.value)
}

// 卡片相对锚点方位文案
const ORIENT_LABELS: Readonly<Record<TwinPanelOrient, string>> = {
  center: '居中（无引线）',
  top: '上方',
  bottom: '下方',
  left: '左侧',
  right: '右侧',
}

const FIXED_WIDTH = 240 // 关闭宽度自适应时的默认宽度

// 卡片朝向模式文案
const BILLBOARD_LABELS: Readonly<Record<TwinBillboardMode, string>> = {
  face: '面向相机',
  horizontal: '水平跟随',
  fixed: '固定朝向',
}
const billboardOptions = TWIN_BILLBOARD_MODES.map((value) => ({
  value,
  label: BILLBOARD_LABELS[value],
}))
const orientOptions = TWIN_PANEL_ORIENTS.map((value) => ({
  value,
  label: ORIENT_LABELS[value],
}))

const anchorOptions = computed(() => [
  { value: '', label: '不锚定（使用坐标定位）' },
  ...props.anchors.map((anchor, index) => ({
    value: anchor.id,
    label: anchor.name.trim() === '' ? `锚点 ${index + 1}` : anchor.name,
  })),
])

const anchored = computed(() => props.modelValue.anchorId !== '')

/** 是否锚定到已不存在的锚点。 */
const danglingAnchor = computed(
  () =>
    anchored.value &&
    !props.anchors.some((anchor) => anchor.id === props.modelValue.anchorId),
)

/**
 * 切换指定视点下是否显示当前信息牌。
 * @param id 视点标识
 * @param enabled 是否在该视点显示
 */
function toggleCamera(id: string, enabled: boolean): void {
  const ids = new Set(props.modelValue.cameraIds)
  if (enabled) ids.add(id)
  else ids.delete(id)
  write({ cameraIds: [...ids] })
}

/**
 * 更新信息牌配置字段。
 * @param patch 待更新的信息牌字段
 */
function write(patch: Partial<TwinPanel>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 切换卡片朝向模式。
 * @param next 选中的朝向模式标识
 */
function writeBillboard(next: string): void {
  const found = TWIN_BILLBOARD_MODES.find((item) => item === next)
  if (found !== undefined) write({ billboard: found })
}

/**
 * 切换卡片相对锚点的方位。
 * @param value 选中的方位标识
 */
function writeOrient(value: string): void {
  const orient = TWIN_PANEL_ORIENTS.find((item) => item === value)
  if (orient !== undefined)
    write({ style: { ...props.modelValue.style, orient } })
}

/** 切换视口位置拾取状态。 */
function togglePick(): void {
  if (props.picking) emit('cancelPick')
  else emit('requestPickPosition')
}
</script>

<template>
  <div class="min-w-0">
    <InspectorTabs v-model="tab" :options="TABS" label="信息牌属性分组" />
    <template v-if="tab === 'content'">
      <InspectorSection title="标题与页脚">
        <DtInput
          label="标题文本"
          hint="留空时隐藏标题"
          :model-value="modelValue.name"
          aria-label="标题文本"
          size="sm"
          @update:model-value="write({ name: $event })"
        />

        <DtInput
          label="副标题"
          hint="显示于标题上方，采用大写等宽字体"
          :model-value="modelValue.subtitle"
          aria-label="副标题"
          placeholder="如 COOLING LOOP / SECTOR 04"
          size="sm"
          @update:model-value="write({ subtitle: $event })"
        />

        <DtInput
          label="页脚文案"
          hint="留空时隐藏页脚"
          :model-value="modelValue.footnote"
          aria-label="页脚文案"
          placeholder="如 OPC-UA / NODE-042"
          size="sm"
          @update:model-value="write({ footnote: $event })"
        />
      </InspectorSection>
      <InspectorSection title="读数字段">
        <PanelFieldList
          :key="modelValue.id"
          :panel="modelValue"
          @update:fields="write({ fields: $event })"
        />
      </InspectorSection>
    </template>
    <PanelStyleFields
      v-else-if="tab === 'look'"
      :model-value="modelValue.style"
      :variant-options="PANEL_VARIANT_OPTIONS"
      :fixed-width="FIXED_WIDTH"
      @update:model-value="write({ style: $event })"
    />

    <template v-else>
      <InspectorSection title="定位与偏移">
        <DtSelect
          label="锚定"
          :model-value="modelValue.anchorId"
          :options="anchorOptions"
          aria-label="锚定"
          size="sm"
          @update:model-value="write({ anchorId: $event })"
        />

        <p
          v-if="anchored && !danglingAnchor"
          class="text-xs text-text-secondary"
        >
          信息牌位置由锚点确定。调整偏移可移动牌面，选择「不锚定」可编辑独立坐标。
        </p>
        <DtNotice v-if="danglingAnchor" intent="danger" icon="alert-circle">
          锚点
          {{ modelValue.anchorId }}
          不存在，暂时使用已保存的坐标与偏移。请重新选择锚点。
        </DtNotice>

        <DtField
          v-if="!anchored || danglingAnchor"
          :label="danglingAnchor ? '后备坐标' : '坐标'"
          size="sm"
        >
          <PositionField
            :model-value="modelValue.position"
            :frame="frame"
            @update:model-value="write({ position: $event })"
          />
        </DtField>
        <template v-if="!anchored">
          <DtButton
            variant="soft"
            size="sm"
            :icon="picking ? 'close' : 'magnet'"
            block
            @click="togglePick"
          >
            {{ picking ? '取消拾取' : '从视口拾取位置' }}
          </DtButton>
          <p v-if="picking" class="text-xs text-text-secondary">
            点击模型表面，将信息牌定位到所选位置。
          </p>
        </template>

        <DtCheckbox
          label="连接牌面与设备定位点"
          :model-value="modelValue.leaderToOrigin === true"
          @update:model-value="write({ leaderToOrigin: $event })"
        />
        <DtField label="偏移" hint="相对于锚点或配置坐标的位移" size="sm">
          <Vec3Field
            :model-value="modelValue.offset"
            @update:model-value="write({ offset: $event })"
          />
        </DtField>

        <DtSelect
          :model-value="modelValue.style.orient"
          :options="orientOptions"
          label="卡片相对锚点"
          aria-label="卡片相对锚点"
          hint="选择上、下、左、右可显示引线和锚点标记"
          size="sm"
          @update:model-value="writeOrient"
        />
      </InspectorSection>
      <InspectorSection title="朝向与旋转">
        <DtField
          label="朝向"
          hint="水平跟随仅绕竖直轴旋转；固定朝向支持手动设置旋转角度"
          size="sm"
        >
          <DtSegmented
            :model-value="modelValue.billboard"
            :options="billboardOptions"
            aria-label="朝向"
            size="sm"
            block
            @update:model-value="writeBillboard"
          />
        </DtField>

        <template v-if="modelValue.billboard === 'fixed'">
          <DtField label="旋转" hint="绕 X / Y / Z 轴的欧拉角，度" size="sm">
            <Vec3Field
              :model-value="modelValue.rotation"
              :step="1"
              :axes="['X°', 'Y°', 'Z°']"
              @update:model-value="write({ rotation: $event })"
            />
          </DtField>
          <DtField
            v-if="!anchored"
            label="视口操作"
            hint="在三维视口中拖动坐标轴手柄调整位置或旋转"
            size="sm"
          >
            <DtSegmented
              :model-value="gizmoMode"
              :options="GIZMO_OPTIONS"
              aria-label="视口操作"
              size="sm"
              block
              @update:model-value="writeGizmoMode"
            />
          </DtField>
        </template>
      </InspectorSection>

      <InspectorSection title="显隐">
        <DtField
          v-if="cameras?.length"
          label="显示视点"
          hint="不勾选表示所有视点都显示。切换视点时实时字段保持原绑定。"
          size="sm"
        >
          <div class="flex flex-wrap gap-2">
            <DtButton
              v-if="modelValue.cameraIds?.length"
              size="sm"
              variant="ghost"
              @click="write({ cameraIds: [] })"
              >恢复全部视点</DtButton
            >
            <DtCheckbox
              v-for="camera in cameras"
              :key="camera.id"
              :label="camera.name || camera.id"
              :model-value="modelValue.cameraIds?.includes(camera.id) ?? false"
              @update:model-value="toggleCamera(camera.id, $event)"
            />
          </div>
        </DtField>
        <DtCheckbox
          label="牌面优先显示"
          :model-value="modelValue.ignoreModelOcclusion === true"
          @update:model-value="write({ ignoreModelOcclusion: $event })"
        />
        <VisibilityFields
          :model-value="modelValue.visibility"
          @update:model-value="write({ visibility: $event })"
        />
      </InspectorSection>
    </template>
  </div>
</template>
