<script setup lang="ts">
/** @fileoverview 视点检查器，用于配置视点名称、机位、注视点、视野与初始视点。 */
import {
  MAX_CAMERA_FOV,
  MIN_CAMERA_FOV,
  type TwinCamera,
} from '@dt/twin-config'
import { DtButton, DtInput, DtSlider, DtSwitch } from '@dt/ui'

import InspectorSection from '../fields/InspectorSection.vue'
import type { TwinFrameView } from '../../scripts/coordFrame'
import PositionField from '../fields/PositionField.vue'

const props = defineProps<{
  modelValue: TwinCamera
  /** 当前坐标基准视图。 */
  frame: TwinFrameView
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinCamera]
  captureCurrent: []
}>()

// 视野角度允许范围
const FOV_RANGE = {
  min: MIN_CAMERA_FOV,
  max: MAX_CAMERA_FOV,
  step: 1,
} as const

/**
 * 更新视点配置字段。
 * @param patch 待更新的视点字段
 */
function write(patch: Partial<TwinCamera>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}
</script>

<template>
  <div class="flex flex-col">
    <InspectorSection title="视点">
      <DtInput
        :model-value="modelValue.name"
        label="视点名称"
        size="sm"
        @update:model-value="write({ name: $event })"
      />
    </InspectorSection>

    <InspectorSection title="机位">
      <div class="flex flex-col gap-1.5">
        <span class="text-xs text-text-secondary">相机位置</span>
        <PositionField
          :model-value="modelValue.position"
          :frame="frame"
          @update:model-value="write({ position: $event })"
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <span class="text-xs text-text-secondary">注视点</span>
        <PositionField
          :model-value="modelValue.target"
          :frame="frame"
          @update:model-value="write({ target: $event })"
        />
      </div>
      <p class="text-xs text-text-disabled">
        相机位置和注视点均使用三维坐标。相机从指定位置朝向注视点。
      </p>
      <DtButton
        variant="soft"
        size="sm"
        icon="refresh-cw"
        block
        @click="emit('captureCurrent')"
      >
        使用当前机位
      </DtButton>
      <DtSlider
        :model-value="modelValue.fov"
        :range="FOV_RANGE"
        label="视野（度）"
        size="sm"
        show-value
        @update:model-value="write({ fov: $event })"
      />
    </InspectorSection>

    <InspectorSection title="初始视点">
      <DtSwitch
        :model-value="modelValue.isDefault"
        label="设为初始视点"
        size="sm"
        @update:model-value="write({ isDefault: $event })"
      />
      <p class="text-xs text-text-disabled">
        设置多个初始视点时，打开大屏将使用列表中的第一个。
      </p>
    </InspectorSection>
  </div>
</template>
