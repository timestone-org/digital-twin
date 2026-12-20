<script setup lang="ts">
/** @fileoverview 立体方向箭头检查器，用于配置位置、朝向、尺寸、颜色、标签与显隐规则。 */
import type { GizmoMode } from '@dt/three-core'
import type { TwinArrow } from '@dt/twin-config'
import {
  DtButton,
  DtColorInput,
  DtField,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSegmented,
  DtSwitch,
} from '@dt/ui'
import { computed } from 'vue'

import InspectorSection from '../fields/InspectorSection.vue'
import type { TwinFrameView } from '../../scripts/coordFrame'
import PositionField from '../fields/PositionField.vue'
import Vec3Field from '../fields/Vec3Field.vue'
import VisibilityFields from '../fields/VisibilityFields.vue'

const props = defineProps<{
  modelValue: TwinArrow
  /** 当前坐标基准视图。 */
  frame: TwinFrameView
  /** 是否处于视口位置拾取模式。 */
  picking: boolean
  /** 视口坐标轴手柄当前模式。 */
  gizmoMode: GizmoMode
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinArrow]
  requestPickPosition: []
  cancelPick: []
  'update:gizmoMode': [GizmoMode]
}>()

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

const SIZE_RANGE = { min: 0.01, max: 100, step: 0.1 } // 尺寸允许范围
const DECIMALS_RANGE = { min: 0, max: 10, step: 1 } // 小数位允许范围

const isZeroDirection = computed(() =>
  props.modelValue.direction.every((axis) => axis === 0),
)

/**
 * 更新箭头配置字段。
 * @param patch 待更新的箭头字段
 */
function write(patch: Partial<TwinArrow>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 切换是否指定小数位数。
 * @param on 是否启用固定小数位
 */
function toggleDecimals(on: boolean): void {
  write({ decimals: on ? 0 : null })
}

/** 切换视口位置拾取状态。 */
function togglePick(): void {
  if (props.picking) emit('cancelPick')
  else emit('requestPickPosition')
}
</script>

<template>
  <div class="flex flex-col">
    <InspectorSection title="基本">
      <DtField label="名称" size="sm">
        <DtInput
          :model-value="modelValue.name"
          aria-label="名称"
          size="sm"
          @update:model-value="write({ name: $event })"
        />
      </DtField>

      <DtField label="位置" size="sm">
        <PositionField
          :model-value="modelValue.position"
          :frame="frame"
          @update:model-value="write({ position: $event })"
        />
      </DtField>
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
        点击三维视口，将箭头定位到所选位置。
      </p>

      <DtField
        label="方向向量"
        hint="向量仅用于确定方向，不影响箭头长度"
        size="sm"
      >
        <Vec3Field
          :model-value="modelValue.direction"
          @update:model-value="write({ direction: $event })"
        />
      </DtField>
      <DtNotice v-if="isZeroDirection" intent="warning" icon="alert-triangle">
        方向向量不能为零；保存后将使用默认方向（+Y）。
      </DtNotice>
      <DtField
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
    </InspectorSection>

    <InspectorSection title="尺寸与颜色">
      <DtNumberInput
        :model-value="modelValue.length"
        :range="SIZE_RANGE"
        label="长度"
        aria-label="长度"
        size="sm"
        :steppers="false"
        @update:model-value="write({ length: $event ?? 1 })"
      />
      <DtNumberInput
        :model-value="modelValue.width"
        :range="SIZE_RANGE"
        label="粗细"
        aria-label="粗细"
        size="sm"
        :steppers="false"
        @update:model-value="write({ width: $event ?? 1 })"
      />
      <DtColorInput
        :model-value="modelValue.color"
        label="颜色"
        hint="箭头与标签共用"
        size="sm"
        @update:model-value="write({ color: $event })"
      />
    </InspectorSection>

    <InspectorSection title="标签">
      <DtField label="标签固定文本" hint="与实时值拼在一起" size="sm">
        <DtInput
          :model-value="modelValue.labelText"
          aria-label="标签固定文本"
          size="sm"
          @update:model-value="write({ labelText: $event })"
        />
      </DtField>

      <div class="grid grid-cols-2 gap-1.5">
        <DtInput
          :model-value="modelValue.prefix"
          aria-label="数值前缀"
          placeholder="前缀"
          size="sm"
          @update:model-value="write({ prefix: $event })"
        />
        <DtInput
          :model-value="modelValue.unit"
          aria-label="单位"
          placeholder="单位"
          size="sm"
          @update:model-value="write({ unit: $event })"
        />
      </div>

      <div class="flex items-center gap-1.5">
        <DtSwitch
          :model-value="modelValue.decimals !== null"
          aria-label="指定小数位"
          size="sm"
          @update:model-value="toggleDecimals"
        />
        <span class="shrink-0 text-xs text-text-secondary">小数位</span>
        <DtNumberInput
          v-if="modelValue.decimals !== null"
          class="min-w-0 flex-1"
          :model-value="modelValue.decimals"
          :range="DECIMALS_RANGE"
          aria-label="小数位"
          size="sm"
          :steppers="false"
          @update:model-value="write({ decimals: $event ?? 0 })"
        />
        <span v-else class="min-w-0 flex-1 text-xs text-text-disabled">
          保留原始小数位
        </span>
      </div>
    </InspectorSection>

    <InspectorSection title="显隐">
      <VisibilityFields
        :model-value="modelValue.visibility"
        @update:model-value="write({ visibility: $event })"
      />
    </InspectorSection>
  </div>
</template>
