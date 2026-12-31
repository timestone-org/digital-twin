<script setup lang="ts">
/**
 * @fileoverview 部件常态外观配置组件，支持不透明度、常态色、染色浓度与自发光调整。
 */
import { DEFAULT_PART_LOOK, type TwinPartLook } from '@dt/twin-config'
import { DtColorInput, DtSlider } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{ modelValue: TwinPartLook }>()

const emit = defineEmits<{ 'update:modelValue': [TwinPartLook] }>()

// 常用语义色板
const SWATCHES = [
  '--accent-primary',
  '--state-success',
  '--state-warning',
  '--state-danger',
] as const

const UNIT_RANGE = { min: 0, max: 1, step: 0.05 } // 归一化系数范围
const GLOW_RANGE = { min: 0, max: 3, step: 0.1 } // 自发光强度范围

const hasColor = computed(() => props.modelValue.color !== '')

/**
 * 更新部件常态外观配置的局部字段。
 * @param patch 需要合并的外观配置字段
 */
function write(patch: Partial<TwinPartLook>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/** 清除常态色并复位染色浓度与自发光。 */
function clearColor(): void {
  write({
    color: '',
    blend: DEFAULT_PART_LOOK.blend,
    glow: DEFAULT_PART_LOOK.glow,
  })
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <DtSlider
      :model-value="modelValue.opacity"
      :range="UNIT_RANGE"
      label="不透明度"
      hint="按模型原有透明度乘以此系数，设为 1 时保持不变。"
      size="sm"
      show-value
      @update:model-value="write({ opacity: $event })"
    />

    <DtColorInput
      :model-value="modelValue.color"
      label="常态色"
      size="sm"
      placeholder="留空 = 保留模型原色"
      :swatches="SWATCHES"
      hint="未匹配到状态染色规则时使用该颜色。"
      @update:model-value="write({ color: $event })"
    />

    <template v-if="hasColor">
      <DtSlider
        :model-value="modelValue.blend"
        :range="UNIT_RANGE"
        label="染色浓度"
        hint="0 保留模型原色，1 完全使用配置颜色"
        size="sm"
        show-value
        @update:model-value="write({ blend: $event })"
      />

      <DtSlider
        :model-value="modelValue.glow"
        :range="GLOW_RANGE"
        label="自发光"
        hint="使用当前配置颜色增强亮度，在暗色场景中效果更明显"
        size="sm"
        show-value
        @update:model-value="write({ glow: $event })"
      />

      <button
        type="button"
        class="self-start text-xs text-text-disabled underline"
        @click="clearColor"
      >
        恢复模型原色
      </button>
    </template>

    <p v-else class="text-xs text-text-disabled">
      常态色留空时保留模型原色；设置颜色后可调整染色浓度和自发光。
    </p>
  </div>
</template>
