<script setup lang="ts">
/** @fileoverview 三元组数值输入组件，用于坐标、欧拉角与方向向量编辑。 */
import type { Vec3 } from '@dt/twin-config'
import { DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{
  modelValue: Vec3
  /** 每格输入步长，缺省 0.1。 */
  step?: number
  /** 三个输入框的角标文案，缺省 X/Y/Z。 */
  axes?: readonly [string, string, string]
}>()

const emit = defineEmits<{ 'update:modelValue': [Vec3] }>()

const range = computed(() => ({ step: props.step ?? 0.1 }))
const axisLabels = computed<readonly [string, string, string]>(
  () => props.axes ?? ['X', 'Y', 'Z'],
)

/**
 * 更新指定轴向的分量值。
 * @param axis 轴向索引（0/1/2）
 * @param next 新的轴向数值
 */
function writeAxis(axis: number, next: number | undefined): void {
  const value: Vec3 = [...props.modelValue]
  value[axis] = next ?? 0
  emit('update:modelValue', value)
}
</script>

<template>
  <div class="grid grid-cols-3 gap-1.5">
    <DtNumberInput
      v-for="(axis, index) in axisLabels"
      :key="axis"
      :model-value="modelValue[index]"
      :range="range"
      :unit="axis"
      :aria-label="axis"
      size="sm"
      :steppers="false"
      @update:model-value="writeAxis(index, $event)"
    />
  </div>
</template>
