<script setup lang="ts">
/**
 * @fileoverview 变体根节点属性覆盖编辑表单，支持按项启停并编辑抬升、缩放、层级、边框色、强调色与外发光。
 */
import type { Twin2dRootPatch, Twin2dShadow } from '@dt/twin2d'
import { DtCheckbox, DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

import ColorField from '../../fields/ColorField.vue'
import ShadowList from '../../fields/ShadowList.vue'

const props = defineProps<{ modelValue: Twin2dRootPatch }>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dRootPatch]
  blur: []
}>()

const INHERITED_COLOR = 'currentColor' // 默认继承前景色
const SEED_LIFT = 3 // 启用抬升时的默认像素值
const SEED_SCALE = 1.025 // 启用缩放时的默认倍数
const SEED_Z = 30 // 启用层级时的默认值
const SCALE_RANGE = { min: 0.01, step: 0.005 } // 等比缩放输入范围
const STEP_RANGE = { step: 1 } // 抬升与层级输入步长
const SHADOW_HINT = '留空时沿用原阴影。若需移除外发光，可设置透明阴影。' // 阴影空表提示文案

const patch = computed(() => props.modelValue)

/**
 * 发出更新后的根节点覆盖对象。
 * @param next 新的覆盖对象
 */
function write(next: Twin2dRootPatch): void {
  emit('update:modelValue', next)
}

/**
 * 移除指定的根节点覆盖字段。
 * @param key 需要移除的字段名
 */
function clear(key: keyof Twin2dRootPatch): void {
  const next: Twin2dRootPatch = { ...patch.value }
  delete next[key]
  write(next)
}

/**
 * 切换抬升覆盖开关。
 * @param on 是否启用覆盖
 */
function toggleLift(on: boolean): void {
  if (on) write({ ...patch.value, lift: SEED_LIFT })
  else clear('lift')
}

/**
 * 切换等比缩放覆盖开关。
 * @param on 是否启用覆盖
 */
function toggleScale(on: boolean): void {
  if (on) write({ ...patch.value, scale: SEED_SCALE })
  else clear('scale')
}

/**
 * 切换层级覆盖开关。
 * @param on 是否启用覆盖
 */
function toggleZ(on: boolean): void {
  if (on) write({ ...patch.value, z: SEED_Z })
  else clear('z')
}

/**
 * 切换边框色覆盖开关。
 * @param on 是否启用覆盖
 */
function toggleBorder(on: boolean): void {
  if (on) write({ ...patch.value, borderColor: INHERITED_COLOR })
  else clear('borderColor')
}

/**
 * 切换强调色覆盖开关。
 * @param on 是否启用覆盖
 */
function toggleAccent(on: boolean): void {
  if (on) write({ ...patch.value, accent: INHERITED_COLOR })
  else clear('accent')
}

/**
 * 切换外发光阴影覆盖开关。
 * @param on 是否启用覆盖
 */
function toggleShadows(on: boolean): void {
  if (on) write({ ...patch.value, shadows: [] })
  else clear('shadows')
}

/**
 * 更新外发光阴影列表覆盖。
 * @param shadows 新的阴影列表
 */
function writeShadows(shadows: readonly Twin2dShadow[]): void {
  write({ ...patch.value, shadows })
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtCheckbox
      :model-value="patch.lift !== undefined"
      label="抬升"
      data-test="root-lift-on"
      @update:model-value="toggleLift"
    />
    <DtNumberInput
      v-if="patch.lift !== undefined"
      :model-value="patch.lift"
      :range="STEP_RANGE"
      label="向上抬"
      unit="px"
      hint="悬停效果同时包含位移和等比缩放时，请分别设置两个参数。"
      size="sm"
      :steppers="false"
      data-test="root-lift"
      @update:model-value="write({ ...patch, lift: $event ?? 0 })"
    />

    <DtCheckbox
      :model-value="patch.scale !== undefined"
      label="等比缩放"
      data-test="root-scale-on"
      @update:model-value="toggleScale"
    />
    <DtNumberInput
      v-if="patch.scale !== undefined"
      :model-value="patch.scale"
      :range="SCALE_RANGE"
      label="缩放倍数"
      size="sm"
      :steppers="false"
      data-test="root-scale"
      @update:model-value="write({ ...patch, scale: $event ?? 1 })"
    />

    <DtCheckbox
      :model-value="patch.z !== undefined"
      label="层号"
      data-test="root-z-on"
      @update:model-value="toggleZ"
    />
    <DtNumberInput
      v-if="patch.z !== undefined"
      :model-value="patch.z"
      :range="STEP_RANGE"
      label="目标层级"
      hint="提高悬停时的显示层级，可避免浮层被相邻节点遮挡。"
      size="sm"
      :steppers="false"
      data-test="root-z"
      @update:model-value="write({ ...patch, z: $event ?? 0 })"
    />

    <DtCheckbox
      :model-value="patch.borderColor !== undefined"
      label="边框色"
      data-test="root-border-on"
      @update:model-value="toggleBorder"
    />
    <ColorField
      v-if="patch.borderColor !== undefined"
      :model-value="patch.borderColor"
      :fallback="INHERITED_COLOR"
      label="边框色"
      data-test="root-border"
      @update:model-value="write({ ...patch, borderColor: $event })"
    />

    <DtCheckbox
      :model-value="patch.accent !== undefined"
      label="强调色"
      data-test="root-accent-on"
      @update:model-value="toggleAccent"
    />
    <ColorField
      v-if="patch.accent !== undefined"
      :model-value="patch.accent"
      :fallback="INHERITED_COLOR"
      label="强调色"
      data-test="root-accent"
      @update:model-value="write({ ...patch, accent: $event })"
    />

    <DtCheckbox
      :model-value="patch.shadows !== undefined"
      label="外发光"
      data-test="root-shadows-on"
      @update:model-value="toggleShadows"
    />
    <ShadowList
      v-if="patch.shadows !== undefined"
      :model-value="patch.shadows"
      :hint="SHADOW_HINT"
      data-test="root-shadows"
      @update:model-value="writeShadows"
    />
  </div>
</template>
